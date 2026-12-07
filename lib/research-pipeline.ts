import { buildGroundingMaterial, checkGrounding, type GroundingSources } from './explanation-grounding';
import { noteCallers, type ResearchSummary } from './explanation-verification';
import { capOpenPoint } from './open-points';
import {
  checkFindings,
  parseFindings,
  renumberFindings,
  type Finding,
  type FindingSource,
  type ReadAtRev,
  type ResearchPr,
  type ResearchModel,
  type ResearchTopic,
  type RunResearch,
} from './research-findings';
import { researcherMessage, researcherSystem } from './research-prompt';

/**
 * The research step (research design Q2, Q5), between planning and writing, behind the "Research before writing"
 * setting (Off by default). Each planned topic with open questions gets one researcher call, 3 at a time, all within a
 * 2-minute limit. Each call's findings are parsed and their citations checked in code before writers see them. When
 * research is unavailable, fails or runs out of time, writing goes on with whatever findings exist (possibly none), and
 * the verification note says so. Research never blocks the explanation; cancellation still cancels.
 */

export type ResearchMode = 'automatic' | 'off';
/** The setting as saved: anything but Automatic is Off. */
export const researchMode = (value: unknown): ResearchMode => (value === 'automatic' ? 'automatic' : 'off');

/** The research tools, injected: the clone, the MCP server and the researcher call live elsewhere. */
export interface ResearchDeps {
  runResearch: RunResearch;
  readAtRev: ReadAtRev;
}

let registered: ResearchDeps | undefined;
/** The research tools register here once they can run; until then research is unavailable. */
export function registerResearchDeps(deps: ResearchDeps | undefined) {
  registered = deps;
}
export const registeredResearchDeps = () => registered;

export const RESEARCH_CONCURRENCY = 3;
export const RESEARCH_TIMEOUT_MS = 120_000;

/** Tool uses per researcher call (research design Q2): a small plan gets fewer, a large one more. */
export function researchBudget(topics: number): number {
  return topics <= 1 ? 10 : topics <= 5 ? 15 : 25;
}

export interface ResearchTopicInput extends ResearchTopic {
  openQuestions?: string[];
}

export type ResearchEvent =
  | { type: 'start'; topics: number }
  | { type: 'progress'; done: number; topics: number; lookups: number }
  | { type: 'finish'; summary: ResearchSummary };

export interface ResearchRequest {
  topics: readonly ResearchTopicInput[];
  pr: ResearchPr;
  deps: ResearchDeps | undefined;
  /** The explanation's provider, model and effort: each researcher runs on them. */
  model?: ResearchModel;
  signal?: AbortSignal;
  timeoutMs?: number;
  concurrency?: number;
  /** The first new finding's number: past the ids that kept sections carry (lib/research-findings.ts `nextFindingNumber`). */
  firstNumber?: number;
  onEvent?: (event: ResearchEvent) => void;
}

export interface ResearchOutcome {
  /** Checked facts and author claims per topic id, ids unique across the explanation. */
  findings: Map<string, Finding[]>;
  /** Their cited lines per topic id: grounding material for that topic's writer. */
  sources: Map<string, FindingSource[]>;
  /** Open questions, including uncited facts: the overview's open points, never prose. */
  openQuestions: Finding[];
  summary: ResearchSummary;
}

const emptyOutcome = (summary: ResearchSummary): ResearchOutcome => ({
  findings: new Map(),
  sources: new Map(),
  openQuestions: [],
  summary,
});

const isUnavailable = (error: unknown) => error instanceof Error && error.name === 'ResearchUnavailableError';

/** "Research · N topics · M lookups", and what happened, for the Activity row. */
export function researchActivityNote(summary: ResearchSummary, running = false): string {
  if (!running && summary.skipped && (summary.skipped !== 'timeout' || !summary.topics))
    return summary.skipped === 'no-questions'
      ? 'No open questions'
      : summary.skipped === 'unavailable'
        ? 'Unavailable; written without research'
        : summary.skipped === 'timeout'
          ? 'Timed out; written without research'
          : 'Failed; written without research';
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return [
    plural(running ? summary.planned : summary.topics, 'topic'),
    plural(summary.lookups, 'lookup'),
    !running && plural(summary.kept, 'finding'),
    !running && summary.dropped > 0 && `${summary.dropped} dropped`,
    summary.skipped === 'timeout' && 'stopped at 2 min',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Runs research for the planned topics and checks what it returns. Throws only when `signal` cancels. */
export async function runTopicResearch(request: ResearchRequest): Promise<ResearchOutcome> {
  const signal = request.signal;
  signal?.throwIfAborted();
  const topics = request.topics.filter((topic) => topic.openQuestions?.length);
  const base: ResearchSummary = { topics: 0, planned: topics.length, lookups: 0, kept: 0, dropped: 0, downgraded: 0 };
  const finish = (outcome: ResearchOutcome) => {
    request.onEvent?.({ type: 'finish', summary: outcome.summary });
    return outcome;
  };
  if (!request.deps) return finish(emptyOutcome({ ...base, skipped: 'unavailable' }));
  if (!topics.length) return finish(emptyOutcome({ ...base, skipped: 'no-questions' }));
  const deps = request.deps;
  request.onEvent?.({ type: 'start', topics: topics.length });

  // The limit covers the calls and their checks; the caller's signal still cancels everything.
  const limit = new AbortController();
  const timeoutMs = request.timeoutMs ?? RESEARCH_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const timer = setTimeout(() => limit.abort(new Error('Research ran past its time limit')), timeoutMs);
  const stop = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
  const maxLookups = researchBudget(request.topics.length);
  // Read through a function: the limit can pass during any await.
  const stopped = () => stop.aborted;
  const results = new Map<
    string,
    { findings: Finding[]; sources: FindingSource[]; downgraded: number; dropped: number }
  >();
  const callers: string[] = [];
  let lookups = 0;
  let unavailable = 0;
  let failed = 0;

  const researchOne = async (topic: ResearchTopicInput) => {
    const questions = topic.openQuestions ?? [];
    const raw = await deps.runResearch(topic, questions, {
      pr: request.pr,
      signal: stop,
      maxLookups,
      systemPrompt: researcherSystem(maxLookups),
      content: researcherMessage(topic, questions, request.pr),
      model: request.model,
      deadline,
    });
    if (stopped()) return;
    lookups += Number.isSafeInteger(raw.lookups) && raw.lookups > 0 ? raw.lookups : 0;
    callers.push(...noteCallers(raw.callersChecked));
    const parsed = parseFindings(raw.output, topic.id);
    const checked = await checkFindings(parsed.findings, { readAtRev: deps.readAtRev, pr: request.pr, revs: raw.revs });
    if (stopped()) return;
    results.set(topic.id, {
      findings: checked.findings,
      sources: checked.sources,
      downgraded: checked.counts.downgraded,
      dropped: checked.counts.dropped + parsed.rejected,
    });
    request.onEvent?.({ type: 'progress', done: results.size, topics: topics.length, lookups });
  };

  let next = 0;
  const worker = async () => {
    while (next < topics.length && !stop.aborted) {
      const topic = topics[next++];
      try {
        await researchOne(topic);
      } catch (error) {
        if (stopped()) return;
        if (isUnavailable(error)) unavailable++;
        else failed++;
        console.warn(`[research] ${topic.id}: ${error instanceof Error ? error.message.slice(0, 180) : 'failed'}`);
      }
    }
  };
  const limitReached = new Promise<void>((resolve) => stop.addEventListener('abort', () => resolve(), { once: true }));
  try {
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(request.concurrency ?? RESEARCH_CONCURRENCY, topics.length) }, worker)),
      limitReached,
    ]);
  } finally {
    clearTimeout(timer);
    if (!limit.signal.aborted) limit.abort();
  }
  signal?.throwIfAborted();

  // Topics in plan order, ids renumbered across them.
  const done = topics.flatMap((topic) => {
    const result = results.get(topic.id);
    return result ? [{ topic, result }] : [];
  });
  const numbered = renumberFindings(
    done.map(({ result }) => result),
    request.firstNumber
  );
  const outcome = emptyOutcome({ ...base, topics: done.length, lookups });
  const timedOut = done.length < topics.length && unavailable + failed + done.length < topics.length;
  done.forEach(({ topic, result }, index) => {
    const { findings, sources } = numbered[index];
    outcome.summary.kept += findings.length;
    outcome.summary.dropped += result.dropped;
    outcome.summary.downgraded += result.downgraded;
    const stated = findings.filter((finding) => finding.kind !== 'open-question');
    const ids = new Set(stated.map((finding) => finding.id));
    if (stated.length) {
      outcome.findings.set(topic.id, stated);
      outcome.sources.set(
        topic.id,
        sources.filter((source) => ids.has(source.id))
      );
    }
    outcome.openQuestions.push(...findings.filter((finding) => finding.kind === 'open-question'));
  });
  const named = noteCallers(callers);
  if (named.length) outcome.summary.callers = named;
  if (timedOut) outcome.summary.skipped = 'timeout';
  else if (!done.length) outcome.summary.skipped = unavailable && !failed ? 'unavailable' : 'failed';
  return finish(outcome);
}

/** The findings material a section's grounding check reads: its topic's cited lines, with ids and kinds. */
export function findingMaterial(sources: readonly FindingSource[] | undefined): GroundingSources['findings'] {
  return (sources ?? []).map((source) => ({ id: source.id, kind: source.kind, path: source.path, text: source.text }));
}

export const MAX_OPEN_POINTS = 6;

/**
 * The overview's "Open points a reviewer may want to raise", from research's open questions. They are questions, not
 * facts, but their names are still checked: a point naming code the sources do not show is left out. No finding
 * references; at most six; no repeats.
 */
export function openPoints(questions: readonly Finding[], sources: GroundingSources): string[] {
  // A point is a question, not a fact citing a finding: every finding's lines may show the names it asks about.
  const material = buildGroundingMaterial({
    ...sources,
    findings: (sources.findings ?? []).map((finding) => ({ path: finding.path, text: finding.text })),
  });
  const out: string[] = [];
  for (const question of questions) {
    const text = capOpenPoint(question.claim.replace(/\s*\[F\d+(?:\s*,\s*F\d+)*\]/g, '').trim());
    if (!text || out.includes(text) || checkGrounding(text, material).length) continue;
    out.push(text);
    if (out.length >= MAX_OPEN_POINTS) break;
  }
  return out;
}

/**
 * The findings material for one section: every checked finding id in the explanation with its kind, so a reference in
 * any section is checked (an unknown id or an open question fails), plus this section's own cited lines, which ground
 * names only in sentences that reference them. Other sections' lines are not given.
 */
export function sectionFindingMaterial(
  all: readonly { id: string; kind: FindingSource['kind'] }[],
  own: readonly FindingSource[] | undefined
): NonNullable<GroundingSources['findings']> {
  const lines = findingMaterial(own) ?? [];
  const seen = new Set(lines.map((line) => line.id));
  return [
    ...lines,
    ...all
      .filter((finding) => !seen.has(finding.id))
      .map((finding) => ({ id: finding.id, kind: finding.kind, text: '' })),
  ];
}

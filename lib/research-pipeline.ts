import { buildGroundingMaterial, checkGrounding, type GroundingSources } from './explanation-grounding';
import { fileCategory } from './file-categories';
import {
  cachedAnswers,
  recordAnswers,
  type CacheContext,
  type CachedTopicAnswer,
  type FindingsCache,
} from './research-cache';
import { noteCallers, type ResearchSummary } from './explanation-verification';
import { capOpenPoint } from './open-points';
import {
  checkFindings,
  parseFindings,
  renumberFindings,
  type BlobIds,
  type Finding,
  type FindingSource,
  type ReadAtRev,
  type ResearchPr,
  type ResearchModel,
  type ResearchTopic,
  type RunResearch,
  MAX_FINDINGS_PER_TOPIC,
} from './research-findings';
import { researcherMessage, researcherMessageAll, researcherSystem } from './research-prompt';

/**
 * The research step (research design Q2, Q5), between planning and writing, behind the "Research before writing"
 * setting (Automatic by default). Its cost scales with the PR (`researchTier`):
 * - tiny PRs, and PRs that change only docs, config or tests, skip it;
 * - small PRs get one researcher call for every topic's open questions, with 6 lookups;
 * - medium and large PRs get one call per topic with open questions, 3 at a time.
 * Before any call, the findings cache (lib/research-cache.ts) answers the questions the previous run at the same
 * commits answered (Regenerate, retries); only the rest go to the model, and a topic it answers whole makes no call.
 * All of it runs
 * within a 2-minute limit. Each call's findings, and every reused one, are checked in code before writers see them.
 * When research is unavailable, fails or runs out of time, writing goes on with whatever findings exist (possibly
 * none), and the verification note says so. Research never blocks the explanation; cancellation still cancels.
 */

export type ResearchMode = 'automatic' | 'off';
/** The setting as saved: only an explicit Off is Off. Unset (or anything else) is Automatic, the default. */
export const researchMode = (value: unknown): ResearchMode => (value === 'off' ? 'off' : 'automatic');

/** The research tools, injected: the clone, the MCP server and the researcher call live elsewhere. */
export interface ResearchDeps {
  runResearch: RunResearch;
  readAtRev: ReadAtRev;
  /** Blob ids at a pinned PR's commits, for the findings cache. Without it (or `cache`), nothing is reused. */
  blobIds?: BlobIds;
  cache?: FindingsCache;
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

/** Under this many changed lines, a PR skips research (and its planner is not asked for open questions). */
export const TINY_CHANGE_LINES = 40;
/** Under this many changed lines, in at most `SMALL_CHANGE_TOPICS` topics, one call researches every topic. */
export const SMALL_CHANGE_LINES = 400;
export const SMALL_CHANGE_TOPICS = 3;
/** The small PR's one call: about 6 lookups in all. */
export const SMALL_CHANGE_LOOKUPS = 6;

/** The PR's size, as the tier reads it: every changed file, and its added plus deleted lines. */
export interface ResearchChange {
  lines: number;
  paths: readonly string[];
}

export type ResearchTier =
  | { kind: 'skip'; reason: 'docs-only' | 'no-questions' | 'tiny' }
  | { kind: 'combined'; lookups: number }
  | { kind: 'per-topic'; lookups: number };

/** Every changed file is documentation, configuration, tests, generated or agent guidance: nothing to research. */
export const onlyDocsConfigOrTests = (paths: readonly string[]) =>
  paths.length > 0 && paths.every((path) => fileCategory(path) !== 'implementation');

/**
 * How much research a PR gets, by one cheap deterministic rule, checked in this order:
 * 1. only docs, config or tests changed: skip;
 * 2. the plan has no open questions: skip;
 * 3. fewer than 40 changed lines: skip (tiny, "the change is small"). Lines only, so the planner can be told before
 *    planning (src/main.ts asks it for no open questions then);
 * 4. fewer than 400 changed lines in at most 3 topics: one call for every topic, 6 lookups (small);
 * 5. otherwise one call per topic, with `researchBudget` lookups each (medium and large).
 * Without the change's size (`change` undefined), every plan is researched per topic.
 */
export function researchTier(change: ResearchChange | undefined, topics: number, questions: number): ResearchTier {
  if (change && onlyDocsConfigOrTests(change.paths)) return { kind: 'skip', reason: 'docs-only' };
  if (!questions) return { kind: 'skip', reason: 'no-questions' };
  if (change && change.lines < TINY_CHANGE_LINES) return { kind: 'skip', reason: 'tiny' };
  if (change && change.lines < SMALL_CHANGE_LINES && topics <= SMALL_CHANGE_TOPICS)
    return { kind: 'combined', lookups: SMALL_CHANGE_LOOKUPS };
  return { kind: 'per-topic', lookups: researchBudget(topics) };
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
  /** The PR's size, for `researchTier`. Without it, every topic with questions is researched on its own. */
  change?: ResearchChange;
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
const SKIPPED_NOTE: Record<NonNullable<ResearchSummary['skipped']>, string> = {
  'no-questions': 'No open questions',
  unavailable: 'Unavailable; written without research',
  timeout: 'Timed out; written without research',
  failed: 'Failed; written without research',
  tiny: 'Skipped: a small change',
  'docs-only': 'Skipped: only docs, config or tests changed',
  'single-pass': 'Needs “Write sections in parallel”; written without research',
  local: 'Needs a PR; local changes are written without research',
};

export function researchActivityNote(summary: ResearchSummary, running = false): string {
  if (!running && summary.skipped && !summary.topics) return SKIPPED_NOTE[summary.skipped];
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const reused = summary.reused ?? 0;
  const fresh = (running ? summary.planned : summary.topics) - reused;
  return [
    plural(running ? summary.planned : summary.topics, 'topic'),
    // "3 reused from the last run · 1 new (6 lookups)" once the previous run at this commit answered a topic.
    reused > 0 && `${reused} reused from the last run`,
    reused > 0 && fresh > 0 && `${fresh} new (${plural(summary.lookups, 'lookup')})`,
    !reused && plural(summary.lookups, 'lookup'),
    !running && plural(summary.kept, 'finding'),
    !running && summary.dropped > 0 && `${summary.dropped} dropped`,
    !running && summary.failed && `${summary.failed} failed`,
    summary.skipped === 'timeout' && 'stopped at 2 min',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** One researcher call's topics and the questions it asks for each. */
interface ResearchJob {
  topics: { topic: ResearchTopicInput; questions: string[] }[];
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
  const tier = researchTier(request.change, request.topics.length, topics.length);
  if (tier.kind === 'skip' && tier.reason !== 'no-questions')
    return finish(emptyOutcome({ ...base, skipped: tier.reason }));
  if (!request.deps) return finish(emptyOutcome({ ...base, skipped: 'unavailable' }));
  if (tier.kind === 'skip') return finish(emptyOutcome({ ...base, skipped: 'no-questions' }));
  const deps = request.deps;
  request.onEvent?.({ type: 'start', topics: topics.length });

  // The limit covers the cache, the calls and their checks; the caller's signal still cancels everything.
  const limit = new AbortController();
  const timeoutMs = request.timeoutMs ?? RESEARCH_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const timer = setTimeout(() => limit.abort(new Error('Research ran past its time limit')), timeoutMs);
  const stop = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
  const maxLookups = tier.lookups;
  // Read through a function: the limit can pass during any await.
  const stopped = () => stop.aborted;
  const cacheContext: CacheContext | undefined =
    deps.cache && deps.blobIds
      ? { cache: deps.cache, blobIds: deps.blobIds, readAtRev: deps.readAtRev, pr: request.pr, signal: stop }
      : undefined;
  /** What the cache answered per topic, and what new calls found. */
  const reused = new Map<string, CachedTopicAnswer>();
  const results = new Map<string, { findings: Finding[]; sources: FindingSource[] }>();
  /** Topics the cache answered whole: they make no call. */
  const answeredWhole = new Set<string>();
  const callers: string[] = [];
  const writes: Promise<void>[] = [];
  let lookups = 0;
  let calls = 0;
  let dropped = 0;
  let downgraded = 0;
  let unavailable = 0;
  let failed = 0;
  const progress = () =>
    request.onEvent?.({
      type: 'progress',
      done: new Set([...answeredWhole, ...results.keys()]).size,
      topics: topics.length,
      lookups,
    });

  const researchJob = async (job: ResearchJob) => {
    const one = job.topics.length === 1 && tier.kind === 'per-topic';
    const topic: ResearchTopicInput = one
      ? job.topics[0].topic
      : {
          id: job.topics.map(({ topic: t }) => t.id).join('+'),
          title: job.topics.map(({ topic: t }) => t.title).join('; '),
          narrativeBrief: 'Every topic of this pull request, each with its own open questions.',
          files: [...new Set(job.topics.flatMap(({ topic: t }) => t.files))],
        };
    const asked = job.topics.flatMap(({ topic: t, questions }) =>
      questions.map((question) => ({ topicId: t.id, files: t.files, question }))
    );
    const questions = asked.map((item) => item.question);
    const raw = await deps.runResearch(topic, questions, {
      pr: request.pr,
      signal: stop,
      maxLookups,
      systemPrompt: researcherSystem(maxLookups),
      content: one ? researcherMessage(topic, questions, request.pr) : researcherMessageAll(job.topics, request.pr),
      model: request.model,
      deadline,
    });
    if (stopped()) return;
    calls++;
    lookups += Number.isSafeInteger(raw.lookups) && raw.lookups > 0 ? raw.lookups : 0;
    callers.push(...noteCallers(raw.callersChecked));
    // The cap is per real topic, applied below: a combined call may return up to the cap for each of its topics.
    const parsed = parseFindings(raw.output, topic.id, Infinity);
    // Each finding goes to the topic of the question it answers; without one, to the first topic whose files it
    // cites, else the first topic. Past the cap for its topic, it is left out.
    const perTopic = new Map<string, number>();
    let capped = parsed.capped;
    const kept = parsed.findings.filter((finding) => {
      const byQuestion = finding.question !== undefined ? asked[finding.question - 1]?.topicId : undefined;
      const byFile = job.topics.find(({ topic: t }) =>
        finding.citations.some((citation) => t.files.includes(citation.path))
      )?.topic.id;
      finding.topicId = byQuestion ?? byFile ?? job.topics[0].topic.id;
      const count = (perTopic.get(finding.topicId) ?? 0) + 1;
      perTopic.set(finding.topicId, count);
      if (count <= MAX_FINDINGS_PER_TOPIC) return true;
      capped++;
      return false;
    });
    const checked = await checkFindings(kept, { readAtRev: deps.readAtRev, pr: request.pr, revs: raw.revs });
    if (stopped()) return;
    dropped += checked.counts.dropped + parsed.rejected + capped;
    downgraded += checked.counts.downgraded;
    for (const { topic: t } of job.topics) {
      const findings = checked.findings.filter((finding) => finding.topicId === t.id);
      const ids = new Set(findings.map((finding) => finding.id));
      results.set(t.id, { findings, sources: checked.sources.filter((source) => ids.has(source.id)) });
    }
    // A question with a finding the check dropped is not cached as answered. A malformed finding or a duplicate id
    // names no question we can trust, so then none of the call's questions are. A finding past the cap does not.
    const unsure = new Set<number>(parsed.rejected ? asked.map((_, index) => index + 1) : []);
    for (const verdict of checked.verdicts) {
      if (verdict.outcome !== 'dropped') continue;
      const finding = kept.find((item) => item.id === verdict.id);
      if (finding?.question !== undefined && asked[finding.question - 1]?.topicId === finding.topicId)
        unsure.add(finding.question);
      else
        asked.forEach((item, index) => {
          if (item.topicId === finding?.topicId) unsure.add(index + 1);
        });
    }
    if (cacheContext)
      writes.push(
        recordAnswers(cacheContext, asked, checked.findings, unsure).catch((error: unknown) => {
          console.warn(`[research] Could not cache findings: ${error instanceof Error ? error.message : 'failed'}`);
        })
      );
    progress();
  };

  let jobs: ResearchJob[] = [];
  const work = async () => {
    // The cache first: only questions it cannot answer go to the model.
    if (cacheContext) {
      try {
        const answers = await cachedAnswers(
          cacheContext,
          topics.map((topic) => ({ id: topic.id, files: topic.files, questions: topic.openQuestions ?? [] }))
        );
        if (stopped()) return;
        for (const [id, answer] of answers) reused.set(id, answer);
      } catch (error) {
        if (stopped()) return;
        console.warn(`[research] Findings cache: ${error instanceof Error ? error.message.slice(0, 180) : 'failed'}`);
      }
    }
    const open = topics.flatMap((topic) => {
      const answered = reused.get(topic.id)?.answered ?? new Set<number>();
      const questions = (topic.openQuestions ?? []).filter((_, index) => !answered.has(index));
      if (!questions.length) answeredWhole.add(topic.id);
      return questions.length ? [{ topic, questions }] : [];
    });
    if (answeredWhole.size) progress();
    jobs =
      tier.kind === 'combined' ? (open.length ? [{ topics: open }] : []) : open.map((item) => ({ topics: [item] }));
    let next = 0;
    const worker = async () => {
      while (next < jobs.length && !stop.aborted) {
        const job = jobs[next++];
        try {
          await researchJob(job);
        } catch (error) {
          if (stopped()) return;
          if (isUnavailable(error)) unavailable += job.topics.length;
          else failed += job.topics.length;
          const ids = job.topics.map(({ topic }) => topic.id).join(', ');
          console.warn(`[research] ${ids}: ${error instanceof Error ? error.message.slice(0, 180) : 'failed'}`);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(request.concurrency ?? RESEARCH_CONCURRENCY, jobs.length) }, worker)
    );
    // New findings are cached before the step ends, so the next run can reuse them.
    await Promise.all(writes);
  };
  const limitReached = new Promise<void>((resolve) => stop.addEventListener('abort', () => resolve(), { once: true }));
  try {
    await Promise.race([work(), limitReached]);
  } finally {
    clearTimeout(timer);
    if (!limit.signal.aborted) limit.abort();
  }
  signal?.throwIfAborted();

  // Topics in plan order, cached findings first, ids renumbered across them.
  const done = topics.flatMap((topic) => {
    const fromCache = reused.get(topic.id);
    const fresh = results.get(topic.id);
    // A topic whose remaining call failed still keeps the findings reused for its other questions.
    if (!answeredWhole.has(topic.id) && !fresh && !fromCache?.findings.length) return [];
    return [
      {
        topic,
        result: {
          findings: [...(fromCache?.findings ?? []), ...(fresh?.findings ?? [])],
          sources: [...(fromCache?.sources ?? []), ...(fresh?.sources ?? [])],
        },
      },
    ];
  });
  const numbered = renumberFindings(
    done.map(({ result }) => result),
    request.firstNumber
  );
  const outcome = emptyOutcome({ ...base, topics: done.length, lookups, dropped, downgraded });
  if (answeredWhole.size) outcome.summary.reused = done.filter(({ topic }) => answeredWhole.has(topic.id)).length;
  if (calls) outcome.summary.calls = calls;
  // Topics whose call never finished: the limit stopped them. A topic partly answered from the cache still counts.
  const asked = jobs.reduce((sum, job) => sum + job.topics.length, 0);
  const timedOut = asked - results.size - unavailable - failed > 0;
  if (unavailable + failed) outcome.summary.failed = unavailable + failed;
  done.forEach(({ topic }, index) => {
    const { findings, sources } = numbered[index];
    outcome.summary.kept += findings.length;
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
  // Every fresh call failed: the note says so, even when the cache answered part of a topic.
  else if (!done.length || (asked > 0 && !results.size))
    outcome.summary.skipped = unavailable && !failed ? 'unavailable' : 'failed';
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

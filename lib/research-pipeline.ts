import { buildGroundingMaterial, checkGrounding, type GroundingSources } from './explanation-grounding';
import { fileCategory } from './file-categories';
import {
  cachedAnswers,
  recordAnswers,
  type CacheContext,
  type CachedTopicAnswer,
  type FindingsCache,
} from './research-cache';
import { noteCallers, WEB_REFUSAL_REASONS, type ResearchSummary } from './explanation-verification';
import { capOpenPoint, MAX_OPEN_POINTS } from './open-points';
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
import { topicImpactSection, type ImpactLookups, type ImpactMap } from './impact-map';
import { researcherMessage, researcherMessageAll, researcherSystem } from './research-prompt';
import { isExternalQuestion, type QuestionCoverage, type TypedQuestion } from './research-questions';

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

/**
 * Cross-file research (the impact map, typed questions, lookups by risk, what research covered): on unless the
 * internal switch says `off` (src/main.ts reads GNOSIS_CROSS_FILE_RESEARCH), so one build can run both ways. The
 * comprehension eval's `--cross-file` comparison sets it per arm.
 */
export const crossFileResearchEnabled = (value: string | undefined) => value?.trim().toLowerCase() !== 'off';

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
  /**
   * The impact map's lookups on the PR's research clone (lib/impact-lookups.ts), for cross-file research. `release`
   * lets the clone be evicted again. Unavailable says why, and the map falls back to the PR's own files.
   */
  impactLookups?: (
    pr: ResearchPr,
    signal?: AbortSignal
  ) => Promise<{ lookups: ImpactLookups; release: () => void } | { unavailable: string }>;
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
  /** Cross-file research: the same questions typed (lib/research-questions.ts), one per entry of `openQuestions`. */
  typedQuestions?: TypedQuestion[];
  /** Cross-file research: what its lookups are allocated by (`allocateLookups`). */
  risk?: TopicRisk;
}

// ── Budget by risk (cross-file research) ─────────────────────────────────────────────────────────────────────────

/** What a topic's research budget is allocated by. */
export interface TopicRisk {
  /** Hunks a reviewer should look at closely: a critical topic, or a public API change. */
  lookClosely: boolean;
  /** Uses outside the diff the impact map found for its symbols: callers, implementers, readers, dependents. */
  outside: number;
  /** Only tests, docs or generated files, or a test or docs topic: nothing to research. */
  choreOrTests: boolean;
}

const QUIET_CATEGORIES = new Set(['tests', 'docs', 'generated', 'agent']);

/**
 * A planned topic's risk, from what is known before research: a test or docs topic, or one of only tests, docs or
 * generated files, is chore or tests; a critical topic, or one that changes the public API, looks closely (look-closely
 * hunk tags come from the writers, after research); `outside` is the impact map's count for its files (lib/impact-map.ts `topicImpactSignals`).
 */
export function topicRisk(input: {
  files: readonly string[];
  importance?: string;
  slideType?: string;
  /** Files whose public API the PR changes. */
  apiFiles?: ReadonlySet<string>;
  outside: number;
}): TopicRisk {
  const choreOrTests =
    input.slideType === 'test' ||
    input.slideType === 'docs' ||
    (input.files.length > 0 && input.files.every((file) => QUIET_CATEGORIES.has(fileCategory(file))));
  const lookClosely =
    input.importance === 'critical' ||
    input.files.some((file) => input.apiFiles?.has(file) ?? false);
  return { lookClosely, outside: input.outside, choreOrTests };
}

/** A small PR's one call when a topic is risky: a little more than SMALL_CHANGE_LOOKUPS. */
export const SMALL_RISKY_LOOKUPS = 8;
/** A researched topic's lookups never go below this. */
export const MIN_TOPIC_LOOKUPS = 4;

const risky = (risk: TopicRisk | undefined) => !!risk && !risk.choreOrTests && (risk.lookClosely || risk.outside > 0);

export type LookupPlan =
  | { kind: 'skip' }
  | { kind: 'combined'; lookups: number; topics: string[] }
  | { kind: 'per-topic'; lookups: Map<string, number> };

/**
 * Lookups by risk, within the tier's overall bound (pure):
 * - chore- or test-only topics get none, and make no call;
 * - small PRs (one combined call): SMALL_CHANGE_LOOKUPS, or SMALL_RISKY_LOOKUPS when a topic is risky;
 * - per-topic: a routine topic gets the tier's lookups B, a risky one (look closely, or uses outside the diff) half as
 *   many again. The sum never passes what the tier spends today, B for each topic with questions: routine topics give
 *   way first, down to MIN_TOPIC_LOOKUPS, then risky ones.
 */
export function allocateLookups(
  tier: ResearchTier,
  topics: readonly { id: string; questions: number; risk?: TopicRisk }[]
): LookupPlan {
  if (tier.kind === 'skip') return { kind: 'skip' };
  const asked = topics.filter((topic) => topic.questions > 0);
  const eligible = asked.filter((topic) => !topic.risk?.choreOrTests);
  if (!eligible.length) return { kind: 'skip' };
  if (tier.kind === 'combined')
    return {
      kind: 'combined',
      lookups: eligible.some((topic) => risky(topic.risk)) ? SMALL_RISKY_LOOKUPS : SMALL_CHANGE_LOOKUPS,
      topics: eligible.map((topic) => topic.id),
    };
  const base = tier.lookups;
  const bound = asked.length * base;
  const high = eligible.filter((topic) => risky(topic.risk));
  const routine = eligible.filter((topic) => !risky(topic.risk));
  let riskyLookups = base + Math.ceil(base / 2);
  let routineLookups = base;
  const sum = () => high.length * riskyLookups + routine.length * routineLookups;
  if (sum() > bound && routine.length)
    routineLookups = Math.max(MIN_TOPIC_LOOKUPS, Math.floor((bound - high.length * riskyLookups) / routine.length));
  if (sum() > bound && high.length)
    riskyLookups = Math.max(MIN_TOPIC_LOOKUPS, Math.floor((bound - routine.length * routineLookups) / high.length));
  return {
    kind: 'per-topic',
    lookups: new Map([
      ...high.map((topic) => [topic.id, riskyLookups] as const),
      ...routine.map((topic) => [topic.id, routineLookups] as const),
    ]),
  };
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
  /**
   * Cross-file research: typed questions with their recipes, lookups by risk (`allocateLookups`), each topic's part of
   * the impact map in its researcher's message, and what research covered per question (`coverage`).
   */
  crossFile?: { impact?: ImpactMap };
  /**
   * Web lookups (lib/research-web-filter.ts): a call with an external question gets them when the provider can run
   * checked ones. When it cannot, `reason` says why, for Activity and the verification note. Absent: no web lookups.
   */
  web?: { available: true } | { available: false; reason: string };
  onEvent?: (event: ResearchEvent) => void;
}

/**
 * A question as the findings cache keys it: an external question researched with web lookups gets its own key, so an
 * answer found without the web is not reused for a run that has it, and the other way round.
 */
export const cacheQuestion = (question: string, web: boolean) =>
  web && isExternalQuestion(question) ? `${question} (web)` : question;

export interface ResearchOutcome {
  /** Checked facts and author claims per topic id, ids unique across the explanation. */
  findings: Map<string, Finding[]>;
  /** Their cited lines per topic id: grounding material for that topic's writer. */
  sources: Map<string, FindingSource[]>;
  /** Open questions, including uncited facts: the overview's open points, never prose. */
  openQuestions: Finding[];
  summary: ResearchSummary;
  /** Cross-file research: per topic id, what research did with each question (lib/research-questions.ts). */
  coverage?: Map<string, QuestionCoverage[]>;
}

const emptyOutcome = (summary: ResearchSummary): ResearchOutcome => ({
  findings: new Map(),
  sources: new Map(),
  openQuestions: [],
  summary,
});

/** A topic's questions typed: its typed list, else each free-form question as `other`. */
const typedOf = (topic: ResearchTopicInput): TypedQuestion[] =>
  (topic.openQuestions ?? []).map((question, index) => topic.typedQuestions?.[index] ?? { kind: 'other', target: '', question });

/** Every question of every topic, not researched yet. */
const notResearched = (topics: readonly ResearchTopicInput[]) =>
  new Map(
    topics.map((topic) => [
      topic.id,
      typedOf(topic).map((question): QuestionCoverage => ({ kind: question.kind, target: question.target, status: 'not-researched' })),
    ])
  );

const isUnavailable = (error: unknown) => error instanceof Error && error.name === 'ResearchUnavailableError';

/** "Research · N topics · M lookups", and what happened, for the Activity row. */
const SKIPPED_NOTE: Record<NonNullable<ResearchSummary['skipped']>, string> = {
  'no-questions': 'No open questions',
  unavailable: 'Unavailable; written without research',
  timeout: 'Timed out; written without research',
  failed: 'Failed; written without research',
  tiny: 'Skipped: a small change',
  'docs-only': 'Skipped: only docs, config or tests changed',
  'chore-only': 'Skipped: the open questions are all about tests or chores',
  'single-pass': 'Needs “Write sections in parallel”; written without research',
  local: 'Needs a PR; local changes are written without research',
};

/** "web: 2 searches, 3 pages, 1 refused (“x” names something in this repository)". */
function webActivity(web: NonNullable<ResearchSummary['web']>): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  // Every reason, so a reader can see what the public-names check refused and why.
  const refused = web.refused
    ? `, ${web.refused} refused by the public-names check${web.refusals?.length ? `: ${web.refusals.join('; ')}` : ''}`
    : '';
  return `web: ${web.searches} ${web.searches === 1 ? 'search' : 'searches'}, ${plural(web.pages, 'page')}${refused}`;
}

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
    !running && summary.web && webActivity(summary.web),
    !running && summary.webSkipped && `no web lookups: ${summary.webSkipped}`,
    summary.skipped === 'timeout' && 'stopped at 2 min',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** One researcher call's topics and the questions it asks for each. */
interface ResearchJob {
  /** Each topic's questions, with their indexes in the topic's list. */
  topics: { topic: ResearchTopicInput; questions: string[]; indexes: number[] }[];
  /** The call's tool uses. */
  lookups: number;
}

/** Runs research for the planned topics and checks what it returns. Throws only when `signal` cancels. */
export async function runTopicResearch(request: ResearchRequest): Promise<ResearchOutcome> {
  const signal = request.signal;
  signal?.throwIfAborted();
  const topics = request.topics.filter((topic) => topic.openQuestions?.length);
  const base: ResearchSummary = { topics: 0, planned: topics.length, lookups: 0, kept: 0, dropped: 0, downgraded: 0 };
  const crossFile = request.crossFile;
  const finish = (outcome: ResearchOutcome) => {
    if (crossFile && !outcome.coverage) outcome.coverage = notResearched(topics);
    request.onEvent?.({ type: 'finish', summary: outcome.summary });
    return outcome;
  };
  const tier = researchTier(request.change, request.topics.length, topics.length);
  if (tier.kind === 'skip' && tier.reason !== 'no-questions')
    return finish(emptyOutcome({ ...base, skipped: tier.reason }));
  if (!request.deps) return finish(emptyOutcome({ ...base, skipped: 'unavailable' }));
  if (tier.kind === 'skip') return finish(emptyOutcome({ ...base, skipped: 'no-questions' }));
  // Cross-file research allocates lookups by risk, and a topic given none makes no call. Otherwise every topic gets the
  // tier's.
  const plan: LookupPlan = crossFile
    ? allocateLookups(
        tier,
        topics.map((topic) => ({ id: topic.id, questions: topic.openQuestions?.length ?? 0, risk: topic.risk }))
      )
    : tier.kind === 'combined'
      ? { kind: 'combined', lookups: tier.lookups, topics: topics.map((topic) => topic.id) }
      : { kind: 'per-topic', lookups: new Map(topics.map((topic) => [topic.id, tier.lookups])) };
  const funded = (id: string) =>
    plan.kind === 'combined' ? plan.topics.includes(id) : plan.kind === 'per-topic' && (plan.lookups.get(id) ?? 0) > 0;
  // Every topic with questions is chore or tests: cross-file research gives them no lookups.
  if (!topics.some((topic) => funded(topic.id))) return finish(emptyOutcome({ ...base, skipped: 'chore-only' }));
  const deps = request.deps;
  request.onEvent?.({ type: 'start', topics: topics.length });
  /** Cross-file research: per topic, what happened to each of its questions. */
  const coverage = crossFile ? notResearched(topics) : undefined;
  const cover = (topicId: string, index: number, status: QuestionCoverage['status'], id?: string) => {
    const item = coverage?.get(topicId)?.[index];
    if (!item) return;
    if (status === 'answered') {
      item.status = 'answered';
      if (id && !item.ids?.includes(id)) item.ids = [...(item.ids ?? []), id];
    } else if (item.status === 'not-researched') item.status = status;
  };
  /** Fresh checked findings that answer a question: their ids change when the step numbers them. */
  const answeredBy = new Map<Finding, { topicId: string; index: number }>();

  // The limit covers the cache, the calls and their checks; the caller's signal still cancels everything.
  const limit = new AbortController();
  const timeoutMs = request.timeoutMs ?? RESEARCH_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const timer = setTimeout(() => limit.abort(new Error('Research ran past its time limit')), timeoutMs);
  const stop = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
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
  const webOn = request.web?.available === true;
  const web = { searches: 0, pages: 0, refused: 0, refusals: new Set<string>(), used: false };
  let webSkipped: string | undefined;
  const progress = () =>
    request.onEvent?.({
      type: 'progress',
      done: new Set([...answeredWhole, ...results.keys()]).size,
      topics: topics.length,
      lookups,
    });

  const researchJob = async (job: ResearchJob) => {
    const maxLookups = job.lookups;
    const one = job.topics.length === 1 && tier.kind === 'per-topic';
    const topic: ResearchTopicInput = one
      ? job.topics[0].topic
      : {
          id: job.topics.map(({ topic: t }) => t.id).join('+'),
          title: job.topics.map(({ topic: t }) => t.title).join('; '),
          narrativeBrief: 'Every topic of this pull request, each with its own open questions.',
          files: [...new Set(job.topics.flatMap(({ topic: t }) => t.files))],
        };
    const asked = job.topics.flatMap(({ topic: t, questions, indexes }) =>
      questions.map((question, at) => ({ topicId: t.id, files: t.files, question, index: indexes[at] }))
    );
    const questions = asked.map((item) => item.question);
    // Cross-file research: one system prompt for every call (the recipes, no budget), so the calls share the prompt
    // cache; the budget and the topic's part of the impact map go in the message.
    const impactOf = (t: ResearchTopicInput) => (crossFile ? topicImpactSection(crossFile.impact, t.files) : '');
    const extra = crossFile ? { lookups: maxLookups } : undefined;
    // Web lookups only for a call that asks an external question, and only when the provider can run checked ones.
    const external = questions.some(isExternalQuestion);
    const withWeb = external && webOn;
    if (external && request.web && !request.web.available) webSkipped ??= request.web.reason;
    const raw = await deps.runResearch(topic, questions, {
      pr: request.pr,
      signal: stop,
      maxLookups,
      ...(withWeb ? { web: true } : {}),
      systemPrompt: crossFile
        ? researcherSystem(undefined, { typed: true, web: withWeb })
        : researcherSystem(maxLookups, { web: withWeb }),
      content: one
        ? researcherMessage(topic, questions, request.pr, { ...extra, impact: impactOf(job.topics[0].topic) })
        : researcherMessageAll(
            job.topics.map((item) => ({ ...item, impact: impactOf(item.topic) })),
            request.pr,
            extra
          ),
      model: request.model,
      deadline,
    });
    if (stopped()) return;
    // Every question the call asked was researched: open until a checked finding answers it.
    for (const item of asked) cover(item.topicId, item.index, 'open');
    calls++;
    lookups += Number.isSafeInteger(raw.lookups) && raw.lookups > 0 ? raw.lookups : 0;
    if (raw.web) {
      web.used = true;
      web.searches += raw.web.searches;
      web.pages += raw.web.pages.length;
      web.refused += raw.web.refused;
      for (const reason of raw.web.refusals ?? [])
        if (web.refusals.size < WEB_REFUSAL_REASONS) web.refusals.add(reason.slice(0, 300));
    }
    if (raw.webSkipped) webSkipped ??= raw.webSkipped;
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
    const checked = await checkFindings(kept, {
      readAtRev: deps.readAtRev,
      pr: request.pr,
      revs: raw.revs,
      ...(raw.web ? { webPages: raw.web.pages } : {}),
    });
    if (stopped()) return;
    // A checked fact or author claim answers its question; its id is set once the step numbers the findings.
    if (coverage)
      for (const finding of checked.findings) {
        const item = finding.question !== undefined ? asked[finding.question - 1] : undefined;
        if (!item || item.topicId !== finding.topicId || finding.kind === 'open-question') continue;
        cover(item.topicId, item.index, 'answered');
        answeredBy.set(finding, { topicId: item.topicId, index: item.index });
      }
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
        recordAnswers(
          cacheContext,
          // The same key the step reads with: a call that fell back without the web is found next time.
          asked.map((item) => ({ ...item, question: cacheQuestion(item.question, webOn) })),
          checked.findings,
          unsure
        ).catch((error: unknown) => {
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
          topics.map((topic) => ({
            id: topic.id,
            files: topic.files,
            questions: (topic.openQuestions ?? []).map((question) => cacheQuestion(question, webOn)),
          }))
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
      // Researched before: open until a cached fact answers it (an earlier run may have found nothing).
      for (const index of answered) cover(topic.id, index, 'open');
      const indexes = (topic.openQuestions ?? []).flatMap((_, index) => (answered.has(index) ? [] : [index]));
      const questions = indexes.map((index) => (topic.openQuestions ?? [])[index]);
      if (!questions.length) answeredWhole.add(topic.id);
      // A topic the plan gives no lookups makes no call: its questions stay not researched.
      return questions.length && funded(topic.id) ? [{ topic, questions, indexes }] : [];
    });
    if (answeredWhole.size) progress();
    jobs =
      plan.kind === 'combined'
        ? open.length
          ? [{ topics: open, lookups: plan.lookups }]
          : []
        : open.map((item) => ({
            topics: [item],
            lookups: plan.kind === 'per-topic' ? (plan.lookups.get(item.topic.id) ?? tier.lookups) : tier.lookups,
          }));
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
  if (coverage) {
    // The answering findings' ids as numbered: each topic's findings keep their order when renumbered.
    done.forEach(({ topic, result }, index) =>
      result.findings.forEach((finding, at) => {
        const id = numbered[index].findings[at]?.id;
        if (!id) return;
        const answered = answeredBy.get(finding);
        if (answered) cover(answered.topicId, answered.index, 'answered', id);
        // A cached fact or author claim answers the questions the cache says it does.
        else if (finding.kind !== 'open-question')
          for (const question of reused.get(topic.id)?.questionsOf?.get(finding.id) ?? [])
            cover(topic.id, question, 'answered', id);
      })
    );
    outcome.coverage = coverage;
  }
  if (answeredWhole.size) outcome.summary.reused = done.filter(({ topic }) => answeredWhole.has(topic.id)).length;
  if (calls) outcome.summary.calls = calls;
  if (web.used)
    outcome.summary.web = {
      searches: web.searches,
      pages: web.pages,
      refused: web.refused,
      ...(web.refusals.size ? { refusals: [...web.refusals] } : {}),
    };
  if (webSkipped) outcome.summary.webSkipped = webSkipped;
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

export { MAX_OPEN_POINTS };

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

import type { GroundingStats } from './explanation-grounding-pass';
import { MEANING_ISSUES, meaningTotal, type MeaningCounts } from './prose-meaning-checks';

/** The excerpt check's counts (lib/explanation-excerpt-relevance.ts): trims and drops summed over every pass. */
export interface ExcerptCounts {
  kept: number;
  trimmed: number;
  dropped: number;
}

/**
 * The verification note: one quiet, deterministic line at the end of the overview that says what the explanation read
 * and what Gnosis checked. Code builds it from saved facts; no model writes it. With research, it says what research
 * did from its counts (lib/research-pipeline.ts), or why it was skipped.
 */

/** Distinct refusal reasons a research summary keeps for Activity. */
export const WEB_REFUSAL_REASONS = 20;

/** What research did, from its counts. */
export interface ResearchSummary {
  /** Topics researched to the end (their findings were checked). */
  topics: number;
  /** Topics planned for research: more than `topics` when the time limit stopped some. */
  planned: number;
  lookups: number;
  kept: number;
  dropped: number;
  /** Facts without a citation that became open questions. */
  downgraded: number;
  /** Symbols whose callers research looked up. */
  callers?: string[];
  /** Topics answered whole from the previous run at the same commits, with no research call (lib/research-cache.ts). */
  reused?: number;
  /** Researcher calls made. */
  calls?: number;
  /** Topics whose research call failed or was unavailable, partly answered ones included. */
  failed?: number;
  /**
   * What web lookups did, for external questions: searches the check allowed, pages read, and queries or addresses it
   * refused, with each distinct reason (at most WEB_REFUSAL_REASONS). Absent when no call had web lookups.
   */
  web?: { searches: number; pages: number; refused: number; refusals?: string[] };
  /** Why external questions were researched without the web: the provider cannot run checked web lookups. */
  webSkipped?: string;
  /**
   * Why research did not run, or stopped early. `tiny` and `docs-only` are the PR-size rule
   * (lib/research-pipeline.ts `researchTier`); `single-pass` means the setting is on but sections are not written in
   * parallel, so there was no plan to research; `local` means local changes, with no PR commits to research at.
   */
  skipped?:
    | 'unavailable'
    | 'timeout'
    | 'failed'
    | 'no-questions'
    | 'chore-only'
    | 'tiny'
    | 'docs-only'
    | 'single-pass'
    | 'local';
}
export interface ExplanationVerification {
  /** The commits read. Absent for a local working tree (`worktree`). */
  head?: string;
  base?: string;
  /** A local explanation of the working tree. */
  worktree?: boolean;
  /** What the writers were given beside the diff. */
  context: { definitions?: boolean; fileContents?: boolean; importedFiles?: number };
  /** The grounding check's counts (lib/explanation-grounding-pass.ts). */
  grounding: GroundingStats;
  /** The excerpt check's counts. Absent before it existed. */
  excerpts?: ExcerptCounts;
  /** Research ran (setting Automatic); `researchRun` says what it did. Absent or false: no research step. */
  research?: boolean;
  researchRun?: ResearchSummary;
  /** The writer could search the web, or read GitHub (the single-pass writer's tools). */
  web?: boolean;
  github?: boolean;
  /** Local tool mode: the writer could read the tree and run commands, tests included. */
  tools?: boolean;
}

/**
 * What the writers could reach beyond their sources, from the tools they ran with. Local tool mode allows WebFetch and
 * WebSearch too (src/main.ts LOCAL_REVIEW_TOOLS), on both the planned and the single-pass path.
 */
export function writerAccess(run: {
  localTools: boolean;
  webTools: boolean;
  githubTools: boolean;
  webSources: number;
}): Pick<ExplanationVerification, 'web' | 'github' | 'tools'> {
  return {
    ...(run.webTools || run.localTools || run.webSources > 0 ? { web: true } : {}),
    ...(run.githubTools ? { github: true } : {}),
    ...(run.localTools ? { tools: true } : {}),
  };
}

/** The longest verification note: the exported snapshot's limit (lib/explanation-snapshot.ts), and the tab's too. */
export const VERIFICATION_MAX = 2000;

const short = (sha: string) => sha.slice(0, 7);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function contextText(context: ExplanationVerification['context']): string {
  const parts = ['the diff'];
  if (context.definitions) parts.push('the enclosing definitions');
  else if (context.fileContents) parts.push('the changed files around it');
  if (context.importedFiles) parts.push(plural(context.importedFiles, 'imported file'));
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

function groundingText(grounding: GroundingStats, removedIn?: string): string {
  if (!grounding.checked) return 'Named code was not checked';
  const parts: string[] = [];
  if (grounding.removed)
    parts.push(
      `${plural(grounding.removed, 'claim')} removed that we couldn't trace to the code${removedIn ? ` (from ${removedIn})` : ''}`
    );
  if (grounding.rewritten) parts.push(`${plural(grounding.rewritten, 'section')} corrected from the code`);
  const flagged = meaningTotal(grounding.meaningFlagged);
  if (flagged) parts.push(`${plural(flagged, 'rewrite')} flagged for a possible meaning change`);
  const dropped = anchorDropsText(grounding.dropped);
  if (dropped) parts.push(dropped);
  return parts.length ? `Named code checked against it: ${parts.join(', ')}` : 'All named code traced to the source';
}

/** What the exact anchor checks dropped (lib/anchor-checks.ts), for Activity and the note; nothing when none was. */
export function anchorDropsText(count: number | undefined): string | undefined {
  if (!count) return undefined;
  return `${count} code ${count === 1 ? 'reference' : 'references'} dropped that didn't match the change`;
}

/** "Code excerpts: 2 kept, 1 trimmed, 1 dropped", or nothing when the explanation met none. */
export function excerptsText(counts: ExcerptCounts | undefined): string | undefined {
  if (!counts || counts.kept + counts.dropped === 0) return undefined;
  return `Code excerpts: ${counts.kept} kept, ${counts.trimmed} trimmed, ${counts.dropped} dropped`;
}

const SKIPPED: Record<NonNullable<ResearchSummary['skipped']>, string> = {
  unavailable: 'Research was unavailable, so it was skipped',
  timeout: 'Research was skipped: it ran past its 2-minute limit',
  failed: 'Research was skipped: it failed',
  'no-questions': 'Research was skipped: the plan left no open questions',
  'chore-only': 'Research was skipped: its open questions were all about tests or chores',
  tiny: 'Research was skipped: the change is small',
  'docs-only': 'Research was skipped: only docs, config or tests changed',
  'single-pass': 'Research was skipped: it needs “Write sections in parallel”',
  local: 'Research needs a PR; local changes are written without it',
};

/**
 * "Researched N topics with M lookups; K findings kept, D dropped; callers checked for …". `stops: false` leaves out
 * what stopped research (its failures and time limit), for a note beside a "Can't tell" item that says it.
 */
export function researchText(r: ResearchSummary, { stops = true }: { stops?: boolean } = {}): string {
  if (r.skipped && !r.topics) return SKIPPED[r.skipped];
  const topics = r.planned > r.topics ? `${r.topics} of ${plural(r.planned, 'topic')}` : plural(r.topics, 'topic');
  const reused = r.reused ?? 0;
  const parts = [
    reused >= r.topics && reused > 0
      ? `Researched ${topics}, all reused from the previous run at this commit with no new lookups`
      : reused > 0
        ? `Researched ${topics} (${reused} reused from the previous run at this commit, ${r.topics - reused} new) with ${plural(r.lookups, 'lookup')}`
        : `Researched ${topics} with ${plural(r.lookups, 'lookup')}`,
    `${plural(r.kept, 'finding')} kept, ${r.dropped} dropped${r.downgraded ? `, ${r.downgraded} uncited ${r.downgraded === 1 ? 'fact' : 'facts'} left as open points` : ''}`,
  ];
  if (r.callers?.length) parts.push(`callers checked for ${r.callers.join(', ')}`);
  if (r.web)
    parts.push(
      `web lookups for external questions: ${r.web.searches} ${r.web.searches === 1 ? 'search' : 'searches'}, ${plural(r.web.pages, 'page')} read${r.web.refused ? `, ${r.web.refused} refused by the public-names check` : ''}`
    );
  if (r.webSkipped) parts.push(`no web lookups (${r.webSkipped})`);
  if (r.failed && stops)
    parts.push(
      `research ${r.skipped === 'unavailable' ? 'was unavailable' : 'failed'} for ${plural(r.failed, 'topic')}`
    );
  if (r.skipped === 'timeout' && stops) parts.push('stopped at the 2-minute limit');
  return parts.join('; ');
}

/** Where the note shows beside section 0's "Can't tell" items (lib/explanation-cant-tell.ts `explanationVerificationNote`). */
export interface VerificationNoteOptions {
  /** A "Can't tell" item already says research did not finish: the note leaves that out. */
  researchInCantTell?: boolean;
  /** Where the grounding check removed claims, in words ("“A” and the overview"). */
  removedIn?: string;
}

/** The note's text: commits read, context given, grounding results, and what was not done. */
export function verificationNote(v: ExplanationVerification, options: VerificationNoteOptions = {}): string {
  const commits = v.worktree
    ? `Read the working tree${v.base ? ` against base ${short(v.base)}` : ''}`
    : v.head
      ? `Read head ${short(v.head)}${v.base ? ` against base ${short(v.base)}` : ''}`
      : 'Read the change';
  const consulted = [v.github && 'GitHub', v.web && 'web'].filter(Boolean).join(' and ');
  const notDone = [
    consulted && `the writer could consult ${consulted} sources`,
    v.tools && 'the writer could use local tools, tests included',
    !v.research && 'no research step',
    v.research && !v.researchRun && 'no research step',
    !v.tools && 'tests not run',
  ]
    .filter(Boolean)
    .join('; ');
  return [
    `${commits}, with ${contextText(v.context)}.`,
    v.research && v.researchRun && !(options.researchInCantTell && v.researchRun.skipped && !v.researchRun.topics)
      ? `${researchText(v.researchRun, { stops: !options.researchInCantTell })}.`
      : '',
    `${groundingText(v.grounding, options.removedIn)}.`,
    excerptsText(v.excerpts) ? `${excerptsText(v.excerpts)}.` : '',
    notDone ? `${notDone.charAt(0).toUpperCase()}${notDone.slice(1)}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** A saved note, checked when read: anything malformed reads as no note. */
export function readVerification(value: unknown): ExplanationVerification | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Partial<ExplanationVerification>;
  const g = v.grounding as Partial<GroundingStats> | undefined;
  const count = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined);
  if (!g || !v.context || typeof v.context !== 'object') return undefined;
  const grounding = {
    checked: count(g.checked),
    grounded: count(g.grounded),
    rewritten: count(g.rewritten),
    removed: count(g.removed),
    ungrounded: count(g.ungrounded),
  };
  if (Object.values(grounding).some((n) => n === undefined)) return undefined;
  // Grounding rewrites flagged for a possible meaning change, by reason (lib/prose-meaning-checks.ts); absent before.
  const flaggedCounts = g.meaningFlagged && typeof g.meaningFlagged === 'object' ? g.meaningFlagged : undefined;
  const meaningFlagged = Object.fromEntries(
    MEANING_ISSUES.flatMap((issue) => {
      const n = count(flaggedCounts?.[issue]);
      return n ? [[issue, n]] : [];
    })
  ) as MeaningCounts;
  const e = v.excerpts as Partial<ExcerptCounts> | undefined;
  const excerpts = e && { kept: count(e.kept), trimmed: count(e.trimmed), dropped: count(e.dropped) };
  const sha = (s: unknown) => (typeof s === 'string' && /^[0-9a-f]{7,64}$/i.test(s) ? s : undefined);
  return {
    ...(sha(v.head) ? { head: sha(v.head) } : {}),
    ...(sha(v.base) ? { base: sha(v.base) } : {}),
    ...(v.worktree === true ? { worktree: true } : {}),
    context: {
      definitions: v.context.definitions === true,
      fileContents: v.context.fileContents === true,
      importedFiles: count(v.context.importedFiles) ?? 0,
    },
    grounding: {
      ...(grounding as GroundingStats),
      ...(meaningTotal(meaningFlagged) ? { meaningFlagged } : {}),
      // Items the exact anchor checks dropped (lib/anchor-checks.ts); absent before.
      ...(count(g.dropped) ? { dropped: count(g.dropped) } : {}),
    },
    ...(excerpts && Object.values(excerpts).every((n) => n !== undefined)
      ? { excerpts: excerpts as ExcerptCounts }
      : {}),
    research: v.research === true,
    ...(readResearch(v.researchRun) ? { researchRun: readResearch(v.researchRun) } : {}),
    ...(v.web === true ? { web: true } : {}),
    ...(v.github === true ? { github: true } : {}),
    ...(v.tools === true ? { tools: true } : {}),
  };
}

const SKIP_REASONS = new Set(Object.keys(SKIPPED));
/** A symbol name as the note shows it: plain identifier characters only, at most five. */
export const noteCallers = (names: readonly unknown[] | undefined): string[] =>
  [...new Set((names ?? []).filter((n): n is string => typeof n === 'string' && /^[\w$.:#]{1,80}$/.test(n)))].slice(
    0,
    5
  );

function readResearch(value: unknown): ResearchSummary | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const r = value as Partial<ResearchSummary>;
  const count = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined);
  const counts = {
    topics: count(r.topics),
    planned: count(r.planned),
    lookups: count(r.lookups),
    kept: count(r.kept),
    dropped: count(r.dropped),
    downgraded: count(r.downgraded),
  };
  if (Object.values(counts).some((n) => n === undefined)) return undefined;
  const callers = noteCallers(Array.isArray(r.callers) ? r.callers : undefined);
  return {
    ...(counts as Omit<ResearchSummary, 'callers' | 'skipped'>),
    ...(callers.length ? { callers } : {}),
    ...(count(r.reused) ? { reused: count(r.reused) } : {}),
    ...(count(r.calls) ? { calls: count(r.calls) } : {}),
    ...(count(r.failed) ? { failed: count(r.failed) } : {}),
    ...(readWeb(r.web) ? { web: readWeb(r.web) } : {}),
    ...(typeof r.webSkipped === 'string' && r.webSkipped.length <= 200 ? { webSkipped: r.webSkipped } : {}),
    ...(typeof r.skipped === 'string' && SKIP_REASONS.has(r.skipped) ? { skipped: r.skipped } : {}),
  };
}

function readWeb(value: unknown): ResearchSummary['web'] {
  if (!value || typeof value !== 'object') return undefined;
  const w = value as Record<string, unknown>;
  const count = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined);
  const searches = count(w.searches);
  const pages = count(w.pages);
  const refused = count(w.refused);
  if (searches === undefined || pages === undefined || refused === undefined) return undefined;
  const refusals = (Array.isArray(w.refusals) ? w.refusals : [])
    .filter((reason): reason is string => typeof reason === 'string' && reason.length <= 300)
    .slice(0, WEB_REFUSAL_REASONS);
  return {
    searches,
    pages,
    refused,
    ...(refusals.length ? { refusals } : {}),
  };
}

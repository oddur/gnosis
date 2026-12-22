// No Node imports: the Claude stream parser (lib/providers/claude-events.ts) uses this, and browser fixtures replay it.

/**
 * Token usage of one model call, as the CLI reported it. A field the CLI did not report is undefined: it is never
 * estimated. `input` is every prompt token, cached or not, so `cacheRead / input` is the share read from the cache.
 */
export interface ModelUsage {
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
}

/** What a model call was for, so a run's usage can be read per pass. */
export type ModelCallKind =
  | 'planner'
  | 'single-shot'
  | 'writer'
  | 'writer-compaction'
  | 'text-edit'
  | 'grounding'
  | 'overview'
  | 'brief'
  | 'brief-tighten'
  | 'research'
  | 'symbol-notes'
  | 'schema'
  | 'smart-imports'
  | 'diagram-intents'
  | 'diagram-generate'
  | 'diagram-fix'
  | 'diagram-shorten'
  | 'diagram-format'
  | 'diagram-review'
  | 'diagram-repair'
  | 'diagram-fallback'
  | 'illustration-review'
  | 'illustration-repair'
  | 'narrative-check'
  | 'chat'
  | 'suggestion'
  | 'briefing'
  | 'exploration'
  | 'conflict'
  | 'conflict-suggest'
  | 'since-review'
  | 'other';

/** A reported token count as a whole number, at most Number.MAX_SAFE_INTEGER; undefined when it isn't a count. */
export const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Math.round(value), Number.MAX_SAFE_INTEGER)
    : undefined;

const hasAny = (usage: ModelUsage) =>
  usage.input !== undefined ||
  usage.cacheRead !== undefined ||
  usage.cacheWrite !== undefined ||
  usage.output !== undefined;

/**
 * Claude's `usage` (a `result` event, or a message's): `input_tokens` excludes the cache, so the total input adds the
 * cache reads and writes that were reported. Undefined when it reports nothing.
 */
export function claudeUsage(raw: unknown): ModelUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const uncached = count(r.input_tokens);
  const cacheRead = count(r.cache_read_input_tokens);
  const cacheWrite = count(r.cache_creation_input_tokens);
  const output = count(r.output_tokens);
  const usage: ModelUsage = {
    ...(uncached !== undefined ? { input: uncached + (cacheRead ?? 0) + (cacheWrite ?? 0) } : {}),
    ...(cacheRead !== undefined ? { cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWrite } : {}),
    ...(output !== undefined ? { output } : {}),
  };
  return hasAny(usage) ? usage : undefined;
}

/**
 * Codex's `turn.completed` usage: `input_tokens` already includes the cached input (and, in recent versions, the
 * `cache_write_input_tokens` it reports). Undefined when it reports nothing.
 */
export function codexUsage(raw: unknown): ModelUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const input = count(r.input_tokens);
  const cacheRead = count(r.cached_input_tokens);
  // Recent Codex only; older versions report no cache writes.
  const cacheWrite = count(r.cache_write_input_tokens);
  const output = count(r.output_tokens);
  const usage: ModelUsage = {
    ...(input !== undefined ? { input } : {}),
    ...(cacheRead !== undefined ? { cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWrite } : {}),
    ...(output !== undefined ? { output } : {}),
  };
  return hasAny(usage) ? usage : undefined;
}

/** The sum of the usages, field by field; a field stays undefined when no usage reported it. */
export function addUsage(a: ModelUsage | undefined, b: ModelUsage | undefined): ModelUsage | undefined {
  if (!a) return b && { ...b };
  if (!b) return { ...a };
  const sum = (x?: number, y?: number) => (x === undefined ? y : y === undefined ? x : x + y);
  const out: ModelUsage = {};
  for (const key of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) {
    const value = sum(a[key], b[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Calls and their summed usage, for a run or one kind of call. */
export interface UsageTotals {
  calls: number;
  /** Calls whose CLI reported no usage at all. */
  unreported: number;
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  /**
   * Share of input tokens read from the cache, 0 to 1, over the calls that reported both their input and their cache
   * reads. Undefined when none did.
   */
  cachedShare?: number;
}

interface Tally {
  calls: number;
  unreported: number;
  usage?: ModelUsage;
  /** Input and cache reads of the calls that reported both, for the cached share. */
  pairedInput: number;
  pairedCacheRead: number;
}

const emptyTally = (): Tally => ({ calls: 0, unreported: 0, pairedInput: 0, pairedCacheRead: 0 });

function tally(into: Tally, usage: ModelUsage | undefined) {
  into.calls++;
  if (!usage || !hasAny(usage)) {
    into.unreported++;
    return;
  }
  into.usage = addUsage(into.usage, usage);
  if (usage.input !== undefined && usage.cacheRead !== undefined) {
    into.pairedInput += usage.input;
    into.pairedCacheRead += usage.cacheRead;
  }
}

function totals(from: Tally): UsageTotals {
  return {
    calls: from.calls,
    unreported: from.unreported,
    ...from.usage,
    ...(from.pairedInput > 0 ? { cachedShare: Math.min(1, from.pairedCacheRead / from.pairedInput) } : {}),
  };
}

/** One run's usage: the whole run, and each kind of call. Holds numbers only, never prompt text. */
export interface RunUsageSummary {
  total: UsageTotals;
  byKind: Partial<Record<ModelCallKind, UsageTotals>>;
}

/** Collects the usage of every model call in one run. `id` names the run in the usage history. */
export function createRunUsage(id: string = globalThis.crypto.randomUUID()) {
  const all = emptyTally();
  const kinds = new Map<ModelCallKind, Tally>();
  /** Calls started and not yet reported, and who waits for them to finish. */
  let pending = 0;
  const waiting = new Set<() => void>();
  const record = (kind: ModelCallKind, usage: ModelUsage | undefined) => {
    tally(all, usage);
    let entry = kinds.get(kind);
    if (!entry) kinds.set(kind, (entry = emptyTally()));
    tally(entry, usage);
  };
  return {
    id,
    record,
    /** A call starts: the returned function records it once it ends (only the first report counts). */
    begin(kind: ModelCallKind): (usage: ModelUsage | undefined) => void {
      pending++;
      let done = false;
      return (usage) => {
        if (done) return;
        done = true;
        record(kind, usage);
        if (--pending === 0) for (const resolve of [...waiting]) resolve();
      };
    },
    /** Resolves once every started call has reported (at once when none is running). */
    settled(): Promise<void> {
      if (!pending) return Promise.resolve();
      return new Promise((resolve) => {
        const done = () => {
          waiting.delete(done);
          resolve();
        };
        waiting.add(done);
      });
    },
    summary(): RunUsageSummary {
      return {
        total: totals(all),
        byKind: Object.fromEntries(
          [...kinds].map(([kind, entry]) => [kind, totals(entry)])
        ) as RunUsageSummary['byKind'],
      };
    },
  };
}
export type RunUsage = ReturnType<typeof createRunUsage>;

/** "412k", "1.2M", "2.0B", "940": token counts for one line of text. */
export function formatTokens(value: number): string {
  // Settings › Usage sums 90 days: 1,959M reads as 2B, 1,450M as 1.5B. Decimals follow the rounded value.
  if (Math.round(value / 1_000_000) >= 1_000) {
    const billions = value / 1_000_000_000;
    return `${billions.toFixed(Math.round(billions * 10) / 10 >= 10 ? 0 : 1).replace(/\.0$/, '')}B`;
  }
  // 999,500 rounds to 1,000k: it reads as 1M.
  if (Math.round(value / 1_000) >= 1_000)
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(Math.round(value));
}

/**
 * The run's one quiet Activity line: "Input 412k tokens · 61% from cache". Without cache figures, only the input;
 * without any reported input, nothing.
 */
export function usageLine(total: UsageTotals): string | undefined {
  if (total.input === undefined) return undefined;
  const share = total.cachedShare !== undefined ? ` · ${Math.round(total.cachedShare * 100)}% from cache` : '';
  return `Input ${formatTokens(total.input)} tokens${share}`;
}

/**
 * What a model call was for, as the reader sees it: the feature whose entry point started it (lib/model-usage-scope.ts
 * `withUsageFeature`). A call made outside any feature is `other`.
 */
export const USAGE_FEATURES = [
  'explanation',
  'briefing',
  'chat',
  'file-chat',
  'draw',
  'write-brief',
  'exploration',
  'conflict',
  'symbol-notes',
  'imports',
  'research',
  'cross-check',
  'schema',
  'since-review',
  'other',
] as const;
export type UsageFeature = (typeof USAGE_FEATURES)[number];

/** How a model call ended. `imported`: a summary row read from the old rolling log, one per run and kind of call. */
export type ModelCallOutcome = 'ok' | 'failed' | 'cancelled' | 'imported';

/** Where a call's work belongs: a GitHub PR, or a local worktree. Never a PR title. */
export interface UsageTarget {
  /** `owner/name`. */
  repo?: string;
  prNumber?: number;
  /** The worktree's absolute path, for local work. */
  worktree?: string;
}

/**
 * One model call, as the usage history stores it (src/model-usage-store.ts): numbers, ids and names only. Never the
 * prompt, the answer or a PR title. A token figure the CLI did not report is undefined, stored as NULL, never 0.
 */
export interface ModelCallRecord extends UsageTarget, ModelUsage {
  /** When the call started, in ms. */
  at: number;
  provider: string;
  model: string;
  effort?: string;
  feature: UsageFeature;
  kind: ModelCallKind;
  /** The run the call belongs to (`createRunUsage`), if any. */
  runId?: string;
  durationMs?: number;
  outcome: ModelCallOutcome;
}

/** How a run ended. `stopped`: a cross-check that stopped at the provider's usage limit. */
export type RunStatus = 'completed' | 'failed' | 'cancelled' | 'stopped';
export const RUN_STATUSES = new Set<RunStatus>(['completed', 'failed', 'cancelled', 'stopped']);

/** One run's status, stored beside its calls' rows. */
export interface ModelRunRecord {
  runId: string;
  feature: UsageFeature;
  /** When the run ended, in ms. */
  at: number;
  status: RunStatus;
}

/** The target of a review url: a GitHub PR's repository and number, or a local review's worktree. */
export function usageTarget(url: string | undefined): UsageTarget {
  if (!url) return {};
  const pr = /github\.com\/([^/\s]+)\/([^/\s#?]+)\/pull\/(\d+)/.exec(url);
  if (pr) return { repo: `${pr[1]}/${pr[2]}`, prNumber: Number(pr[3]) };
  if (url.startsWith('local:')) {
    const body = url.slice('local:'.length);
    const hash = body.lastIndexOf('#');
    const worktree = hash < 0 ? body : body.slice(0, hash);
    return worktree ? { worktree } : {};
  }
  return {};
}

/** The app-data key of the old rolling log of explanation runs (#777): imported into the usage history once, then removed. */
export const LEGACY_USAGE_LOG_KEY = 'model-usage-log';

/** One run in the old rolling log: read only to import it. */
interface LegacyUsageLogEntry {
  run: 'explanation' | 'cross-check';
  at: string;
  provider: string;
  model: string;
  status?: unknown;
  byKind: Record<string, unknown>;
}

function isLegacyEntry(value: unknown): value is LegacyUsageLogEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    (v.run === 'explanation' || v.run === 'cross-check') &&
    typeof v.at === 'string' &&
    Number.isFinite(Date.parse(v.at)) &&
    typeof v.provider === 'string' &&
    typeof v.model === 'string' &&
    !!v.byKind &&
    typeof v.byKind === 'object'
  );
}

/**
 * The old rolling log (`{ runs }`) as usage rows: one `imported` summary row per run and kind of call, its tokens
 * summed, under a run id of its own. The log kept neither each call nor its outcome, so those stay unknown. A run or
 * kind that does not read as one is skipped.
 */
export function legacyUsageRows(saved: unknown): ModelCallRecord[] {
  const runs = saved && typeof saved === 'object' ? (saved as { runs?: unknown }).runs : undefined;
  if (!Array.isArray(runs)) return [];
  const rows: ModelCallRecord[] = [];
  runs.forEach((run: unknown, index) => {
    if (!isLegacyEntry(run)) return;
    const at = Date.parse(run.at);
    for (const [kind, totals] of Object.entries(run.byKind)) {
      if (!totals || typeof totals !== 'object' || !/^[a-z-]{1,40}$/.test(kind)) continue;
      const t = totals as Record<string, unknown>;
      const usage: ModelUsage = {};
      for (const key of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) {
        const value = count(t[key]);
        if (value !== undefined) usage[key] = value;
      }
      rows.push({
        at,
        provider: run.provider,
        model: run.model,
        feature: run.run === 'cross-check' ? 'cross-check' : 'explanation',
        kind: kind as ModelCallKind,
        runId: `imported-${at}-${index}`,
        outcome: 'imported',
        ...usage,
      });
    }
  });
  return rows;
}

/** The old log's runs' statuses, under the run ids legacyUsageRows gives them. */
export function legacyUsageRuns(saved: unknown): ModelRunRecord[] {
  const runs = saved && typeof saved === 'object' ? (saved as { runs?: unknown }).runs : undefined;
  if (!Array.isArray(runs)) return [];
  return runs.flatMap((run: unknown, index): ModelRunRecord[] => {
    if (!isLegacyEntry(run) || !RUN_STATUSES.has(run.status as RunStatus)) return [];
    const at = Date.parse(run.at);
    return [{ runId: `imported-${at}-${index}`, feature: run.run === 'cross-check' ? 'cross-check' : 'explanation', at, status: run.status as RunStatus }];
  });
}

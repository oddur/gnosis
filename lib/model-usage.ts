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
  | 'other';

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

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

/** Collects the usage of every model call in one run. */
export function createRunUsage() {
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

/** "412k", "1.2M", "940": token counts for one line of text. */
export function formatTokens(value: number): string {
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

/** One run in the rolling usage log (diagnostics export). Numbers and model ids only: no prompt text, no PR. */
export interface UsageLogEntry {
  /** What ran: an explanation, or the prose cross-check that runs after one is saved. */
  run: 'explanation' | 'cross-check';
  at: string;
  provider: string;
  model: string;
  /** `stopped`: a cross-check that stopped at the provider's usage limit. */
  status: 'completed' | 'failed' | 'cancelled' | 'stopped';
  durationMs?: number;
  total: UsageTotals;
  byKind: RunUsageSummary['byKind'];
}

/** How many runs the log keeps. */
export const USAGE_LOG_LIMIT = 20;

/** The log with `entry` added, newest last, capped to `limit` runs. Entries that do not read as a run are dropped. */
export function appendUsageLog(log: unknown, entry: UsageLogEntry, limit = USAGE_LOG_LIMIT): UsageLogEntry[] {
  const runs = Array.isArray(log) ? log.filter(isUsageLogEntry) : [];
  return [...runs, entry].slice(-limit);
}

/** The diagnostics export's `modelUsage`: the saved log (`{ runs }`) read back, oldest first, capped. */
export function usageDiagnostics(saved: unknown): { limit: number; runs: UsageLogEntry[] } {
  const runs = saved && typeof saved === 'object' ? (saved as { runs?: unknown }).runs : undefined;
  return {
    limit: USAGE_LOG_LIMIT,
    runs: Array.isArray(runs) ? runs.filter(isUsageLogEntry).slice(-USAGE_LOG_LIMIT) : [],
  };
}

function isUsageLogEntry(value: unknown): value is UsageLogEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.run === 'string' &&
    typeof v.at === 'string' &&
    typeof v.provider === 'string' &&
    typeof v.model === 'string' &&
    typeof v.status === 'string' &&
    !!v.total &&
    typeof v.total === 'object' &&
    !!v.byKind &&
    typeof v.byKind === 'object'
  );
}

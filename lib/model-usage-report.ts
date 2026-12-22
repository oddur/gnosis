// No Node imports: Settings › Usage (components/UsageReportSettings.tsx) reads these types and helpers in the renderer.

/** The periods Settings › Usage offers, in days. 30 is the default. */
export const USAGE_PERIODS = [7, 30, 90] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];
export const DEFAULT_USAGE_PERIOD: UsagePeriod = 30;
export const isUsagePeriod = (value: unknown): value is UsagePeriod => USAGE_PERIODS.includes(value as UsagePeriod);

/**
 * Calls and their summed tokens over one group of rows. A token sum is undefined when no call in the group reported
 * that figure: unknown is never 0. The cache share is over the `cacheCalls` calls that reported both their input and
 * their cache reads, never over the others.
 */
export interface UsageReportTotals {
  calls: number;
  failed: number;
  cancelled: number;
  input?: number;
  cacheRead?: number;
  output?: number;
  /** Calls that reported both their input and their cache reads: the calls the cache share is over. */
  cacheCalls: number;
  cachedShare?: number;
}

export interface UsageReportGroup extends UsageReportTotals {
  /** The feature, kind, model or repository. Calls with none group under `''`. */
  key: string;
}

/**
 * One local day of input. `cached` and `uncached` split the input of the calls that reported cache figures;
 * `unsplit` is input from calls that reported no cache figure, so its split is unknown. Undefined: no call reported it.
 */
export interface UsageReportDay {
  /** Local midnight, in ms. */
  start: number;
  cached?: number;
  uncached?: number;
  unsplit?: number;
}

/** How a run ended, as the usage history recorded it. A run still going has none yet. */
export type UsageRunStatus = 'completed' | 'failed' | 'cancelled' | 'stopped';

/** One explanation or briefing run, its calls' totals summed. */
export interface UsageReportRun extends UsageReportTotals {
  runId: string;
  feature: 'explanation' | 'briefing';
  /** When its first call started, in ms. */
  at: number;
  status?: UsageRunStatus;
  repo?: string;
  prNumber?: number;
  worktree?: string;
  /**
   * Looked up when the report is read, never stored with the usage: the PR's title, the saved explanation it opens and
   * its number of sections, when Gnosis still has them.
   */
  title?: string;
  reviewId?: string;
  sections?: number;
}

export interface UsageReport {
  days: UsagePeriod;
  /** Local midnight of the period's first day, in ms. */
  since: number;
  /** Rows the whole usage history holds, any period: Clear has something to remove. */
  stored: number;
  totals: UsageReportTotals;
  daily: UsageReportDay[];
  byFeature: UsageReportGroup[];
  byKind: UsageReportGroup[];
  byModel: UsageReportGroup[];
  byRepo: UsageReportGroup[];
  /** The 10 explanation and briefing runs with the most input tokens, most first. */
  topRuns: UsageReportRun[];
}

/** The export's error when the usage history could not be read, as against the file not being written. */
export const USAGE_READ_FAILED = 'USAGE_READ_FAILED';

/** How many runs the report lists. */
export const USAGE_TOP_RUNS = 10;

/**
 * Local midnight of each day in the period, oldest first, and the end of today: `days + 1` times. Days are calendar
 * days in local time, so one across a daylight saving change is 23 or 25 hours long.
 */
export function usageDayBounds(now: number, days: number): number[] {
  const today = new Date(now);
  const [year, month, date] = [today.getFullYear(), today.getMonth(), today.getDate()];
  // Each from its own date parts: where a clock change skips midnight, that day starts at the first time it has, and
  // the days around it still start at midnight.
  const bounds: number[] = [];
  for (let offset = days - 1; offset >= -1; offset--) bounds.push(new Date(year, month, date - offset).getTime());
  return bounds;
}

/** A group's share of the period's input, 0 to 1; undefined when either is unknown. */
export function inputShare(group: { input?: number }, total: { input?: number }): number | undefined {
  if (group.input === undefined || !total.input) return undefined;
  return group.input / total.input;
}

/** The columns of an exported row, in order: the usage history's own fields, never prompt or answer text. */
export const USAGE_CSV_COLUMNS = [
  'time',
  'provider',
  'model',
  'effort',
  'feature',
  'kind',
  'repository',
  'pr',
  'worktree',
  'run',
  'input',
  'cache_read',
  'cache_write',
  'output',
  'duration_ms',
  'outcome',
] as const;

/** One stored call as the export writes it. NULL figures stay empty, never 0. */
export type UsageCsvRow = Record<(typeof USAGE_CSV_COLUMNS)[number], string | number | null>;

/**
 * One CSV field: quoted when it holds a comma, a quote or a line break, its quotes doubled. Text a spreadsheet would
 * read as a formula (`=`, `+`, `-`, `@`, a tab or a carriage return first) gets a leading `'`. Numbers are written as is.
 */
export function csvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The export: a header line, then one line per call, CRLF line ends as RFC 4180 has them. */
export function usageCsv(rows: Iterable<UsageCsvRow>): string {
  const lines = [USAGE_CSV_COLUMNS.join(',')];
  for (const row of rows) lines.push(USAGE_CSV_COLUMNS.map((column) => csvField(row[column])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/** What the report reads from the saved explanations' index: never stored with the usage. */
export interface UsageReviewEntry {
  id: string;
  prTitle?: string;
  prUrl?: string;
  sections?: number;
}

/** The GitHub PR a run's rows name, as a URL; undefined for a worktree's run. */
export const usageRunUrl = (run: { repo?: string; prNumber?: number }) =>
  run.repo && run.prNumber ? `https://github.com/${run.repo}/pull/${run.prNumber}` : undefined;

/**
 * Names each run from the saved explanations, as the report is read. An explanation run's id is its saved
 * explanation's id (src/main.ts `runBackgroundGeneration`): that one gives its title, its sections and the link. A run
 * whose explanation is gone, or one from before ids matched, takes the title of its PR's latest explanation and opens
 * the PR's Explanation instead.
 */
export function nameUsageRuns(runs: readonly UsageReportRun[], index: readonly UsageReviewEntry[]): UsageReportRun[] {
  const byId = new Map(index.map((entry) => [entry.id, entry]));
  const byUrl = new Map<string, UsageReviewEntry>();
  // The index is newest first: the first entry for a PR is its latest.
  for (const entry of index) if (entry.prUrl && !byUrl.has(entry.prUrl.toLowerCase())) byUrl.set(entry.prUrl.toLowerCase(), entry);
  return runs.map((run) => {
    const own = byId.get(run.runId);
    const url = usageRunUrl(run);
    const latest = url ? byUrl.get(url.toLowerCase()) : undefined;
    const title = own?.prTitle || latest?.prTitle;
    return {
      ...run,
      ...(title ? { title } : {}),
      ...(own ? { reviewId: own.id } : {}),
      ...(own && typeof own.sections === 'number' ? { sections: own.sections } : {}),
    };
  });
}

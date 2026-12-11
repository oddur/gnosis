import type { DatabaseSync } from 'node:sqlite';
import {
  count,
  legacyUsageRows,
  legacyUsageRuns,
  RUN_STATUSES,
  USAGE_FEATURES,
  type ModelCallOutcome,
  type ModelCallRecord,
  type ModelRunRecord,
  type RunStatus,
} from '../lib/model-usage';
import {
  USAGE_TOP_RUNS,
  usageCsv,
  usageDayBounds,
  type UsageCsvRow,
  type UsagePeriod,
  type UsageReport,
  type UsageReportDay,
  type UsageReportGroup,
  type UsageReportRun,
  type UsageReportTotals,
} from '../lib/model-usage-report';

/**
 * The usage history: one row per model call, in workbench.sqlite, written by its worker (src/app-data-worker.ts).
 * Numbers, ids and names only: never prompt text, answer text or a PR title. A token figure the CLI did not report is
 * NULL, never 0. Rows older than USAGE_RETENTION_DAYS are pruned.
 */
export const MODEL_USAGE_MIGRATION = 'model-usage-v1';
export const USAGE_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How many runs the diagnostics export lists. */
export const USAGE_DIAGNOSTIC_RUNS = 20;

/**
 * Creates the tables and their indexes, and imports the old rolling log once. Runs inside the caller's transaction.
 * The import never fails the migration: a row or run that can't be stored is skipped, and the skips are logged once.
 * Returns how many rows were imported.
 */
export function migrateModelUsage(db: DatabaseSync, legacyLog: unknown): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS model_usage(
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT,
      feature TEXT NOT NULL, kind TEXT NOT NULL, repo TEXT, pr_number INTEGER, worktree TEXT, run_id TEXT,
      input INTEGER, cache_read INTEGER, cache_write INTEGER, output INTEGER, duration_ms INTEGER,
      outcome TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS model_usage_at ON model_usage(at);
    CREATE INDEX IF NOT EXISTS model_usage_feature_at ON model_usage(feature, at);
    CREATE TABLE IF NOT EXISTS model_usage_runs(
      run_id TEXT PRIMARY KEY, feature TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS model_usage_runs_at ON model_usage_runs(at);
  `);
  let imported = 0;
  let skipped = 0;
  // A failed statement rolls back alone; the migration's transaction goes on.
  for (const row of legacyUsageRows(legacyLog))
    try {
      insertModelUsage(db, [row]);
      imported++;
    } catch {
      skipped++;
    }
  for (const run of legacyUsageRuns(legacyLog))
    try {
      insertModelRuns(db, [run]);
    } catch {
      skipped++;
    }
  if (skipped) console.warn(`Skipped ${skipped} entries of the old usage log that could not be imported.`);
  return imported;
}

const OUTCOMES = new Set<ModelCallOutcome>(['ok', 'failed', 'cancelled', 'imported']);
const FEATURES = new Set<string>(USAGE_FEATURES);
const text = (value: unknown, max: number) => typeof value === 'string' && value.length > 0 && value.length <= max;
const optionalText = (value: unknown, max: number) => value === undefined || text(value, max);
/** A token figure or duration as stored: a whole number, or NULL when it is unknown or not a count. */
const figure = (value: unknown) => count(value) ?? null;

/** Why a row from main can't be stored, or undefined when it can. */
export function usageRowProblem(row: unknown): string | undefined {
  if (!row || typeof row !== 'object') return 'not a row';
  const r = row as Record<string, unknown>;
  if (typeof r.at !== 'number' || !Number.isFinite(r.at)) return 'no time';
  if (!text(r.provider, 40) || !text(r.model, 200) || !optionalText(r.effort, 40)) return 'no model';
  if (typeof r.feature !== 'string' || !FEATURES.has(r.feature)) return 'unknown feature';
  if (!text(r.kind, 40)) return 'no kind';
  if (!optionalText(r.repo, 300) || !optionalText(r.worktree, 4096) || !optionalText(r.runId, 100)) return 'bad target';
  if (r.prNumber !== undefined && !(typeof r.prNumber === 'number' && Number.isSafeInteger(r.prNumber) && r.prNumber > 0))
    return 'bad PR number';
  if (typeof r.outcome !== 'string' || !OUTCOMES.has(r.outcome as ModelCallOutcome)) return 'unknown outcome';
  return undefined;
}

/** Stores the rows. Runs inside the caller's transaction; a row that can't be stored throws. */
export function insertModelUsage(db: DatabaseSync, rows: readonly ModelCallRecord[]): void {
  if (!rows.length) return;
  const insert = db.prepare(
    `INSERT INTO model_usage(at,provider,model,effort,feature,kind,repo,pr_number,worktree,run_id,input,cache_read,
      cache_write,output,duration_ms,outcome) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  for (const row of rows) {
    const problem = usageRowProblem(row);
    if (problem) throw new Error(`Invalid usage row: ${problem}`);
    insert.run(
      Math.round(row.at),
      row.provider,
      row.model,
      row.effort ?? null,
      row.feature,
      row.kind,
      row.repo ?? null,
      row.prNumber ?? null,
      row.worktree ?? null,
      row.runId ?? null,
      // A figure that isn't a count is stored as unknown; the call is still recorded.
      figure(row.input),
      figure(row.cacheRead),
      figure(row.cacheWrite),
      figure(row.output),
      figure(row.durationMs),
      row.outcome
    );
  }
}

/** Why a run's status can't be stored, or undefined when it can. */
export function runProblem(run: unknown): string | undefined {
  if (!run || typeof run !== 'object') return 'not a run';
  const r = run as Record<string, unknown>;
  if (!text(r.runId, 100)) return 'no run id';
  if (typeof r.feature !== 'string' || !FEATURES.has(r.feature)) return 'unknown feature';
  if (typeof r.at !== 'number' || !Number.isFinite(r.at)) return 'no time';
  if (typeof r.status !== 'string' || !RUN_STATUSES.has(r.status as RunStatus)) return 'unknown status';
  return undefined;
}

/** Stores how runs ended. Runs inside the caller's transaction; a run that can't be stored throws. */
export function insertModelRuns(db: DatabaseSync, runs: readonly ModelRunRecord[]): void {
  const insert = db.prepare('INSERT OR REPLACE INTO model_usage_runs(run_id,feature,at,status) VALUES (?,?,?,?)');
  for (const run of runs) {
    const problem = runProblem(run);
    if (problem) throw new Error(`Invalid usage run: ${problem}`);
    insert.run(run.runId, run.feature, Math.round(run.at), run.status);
  }
}

/** Removes rows and runs older than the retention period, as of `now`. Returns how many rows were removed. */
export function pruneModelUsage(db: DatabaseSync, now: number, days = USAGE_RETENTION_DAYS): number {
  const before = now - days * DAY_MS;
  db.prepare('DELETE FROM model_usage_runs WHERE at < ?').run(before);
  return Number(db.prepare('DELETE FROM model_usage WHERE at < ?').run(before).changes);
}

export function clearModelUsage(db: DatabaseSync): void {
  db.exec('DELETE FROM model_usage; DELETE FROM model_usage_runs');
}

/** The calls stored and the table's size on disk, with its indexes. */
export function modelUsageSize(db: DatabaseSync): { calls: number; bytes: number } {
  // Real calls only: summary rows imported from the old log are not calls.
  const { calls } = db.prepare("SELECT COUNT(*) AS calls FROM model_usage WHERE outcome <> 'imported'").get() as { calls: number };
  let bytes: number;
  try {
    const row = db
      .prepare(
        "SELECT SUM(pgsize) AS bytes FROM dbstat WHERE name IN ('model_usage','model_usage_at','model_usage_feature_at','model_usage_runs','sqlite_autoindex_model_usage_runs_1','model_usage_runs_at')"
      )
      .get() as { bytes: number | null };
    bytes = row.bytes ?? 0;
  } catch {
    // SQLite without the dbstat table: about 100 bytes a row, with the indexes.
    bytes = calls * 100;
  }
  return { calls, bytes };
}

/**
 * Calls and their summed tokens. `calls` counts real calls, never imported summary rows. A token sum is undefined when
 * no call reported that figure. The cache share is over the calls that reported both their input and their cache reads.
 */
export interface UsageHistoryTotals {
  calls: number;
  failed: number;
  cancelled: number;
  /** Calls that reported no figures at all. */
  unreported: number;
  /** Summary rows imported from the old log (their calls were not kept). */
  imported: number;
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  cachedShare?: number;
}

const TOTALS_SQL = `
  SUM(outcome<>'imported') AS calls,
  SUM(outcome='failed') AS failed,
  SUM(outcome='cancelled') AS cancelled,
  SUM(outcome<>'imported' AND input IS NULL AND cache_read IS NULL AND cache_write IS NULL AND output IS NULL) AS unreported,
  SUM(outcome='imported') AS imported,
  SUM(input) AS input, SUM(cache_read) AS cache_read, SUM(cache_write) AS cache_write, SUM(output) AS output,
  SUM(CASE WHEN input IS NOT NULL AND cache_read IS NOT NULL THEN input END) AS paired_input,
  SUM(CASE WHEN input IS NOT NULL AND cache_read IS NOT NULL THEN cache_read END) AS paired_read`;

interface TotalsRow {
  calls: number | null;
  failed: number | null;
  cancelled: number | null;
  unreported: number | null;
  imported: number | null;
  input: number | null;
  cache_read: number | null;
  cache_write: number | null;
  output: number | null;
  paired_input: number | null;
  paired_read: number | null;
}

function totals(row: TotalsRow): UsageHistoryTotals {
  return {
    calls: row.calls ?? 0,
    failed: row.failed ?? 0,
    cancelled: row.cancelled ?? 0,
    unreported: row.unreported ?? 0,
    imported: row.imported ?? 0,
    ...(row.input !== null ? { input: row.input } : {}),
    ...(row.cache_read !== null ? { cacheRead: row.cache_read } : {}),
    ...(row.cache_write !== null ? { cacheWrite: row.cache_write } : {}),
    ...(row.output !== null ? { output: row.output } : {}),
    ...(row.paired_input ? { cachedShare: Math.min(1, (row.paired_read ?? 0) / row.paired_input) } : {}),
  };
}

/** Totals since `since`, grouped by a column, largest input first. */
export function usageTotalsBy(
  db: DatabaseSync,
  column: 'feature' | 'kind',
  since: number
): (UsageHistoryTotals & { key: string })[] {
  const rows = db
    .prepare(`SELECT ${column} AS key, ${TOTALS_SQL} FROM model_usage WHERE at >= ? GROUP BY ${column} ORDER BY SUM(input) DESC, key`)
    .all(since) as unknown as (TotalsRow & { key: string })[];
  return rows.map((row) => ({ key: row.key, ...totals(row) }));
}

/** One run in the diagnostics export: its calls' totals, per kind, and the features they ran under. */
export interface UsageRunDiagnostics extends UsageHistoryTotals {
  runId: string;
  at: string;
  /** How the run ended, when it was recorded: `stopped` is a cross-check stopped at the usage limit. */
  status?: RunStatus;
  durationMs: number;
  features: string[];
  providers: string[];
  models: string[];
  byKind: Record<string, UsageHistoryTotals>;
  repo?: string;
  prNumber?: number;
  worktree?: string;
}

export interface UsageDiagnostics {
  source: 'usage-history';
  retentionDays: number;
  /** Whether repositories, PR numbers and worktrees are included: only when the reader opted in. */
  includesTargets: boolean;
  byKind: Record<string, UsageHistoryTotals>;
  byFeature: Record<string, UsageHistoryTotals>;
  /** The last runs, oldest first. */
  runs: UsageRunDiagnostics[];
}

const split = (value: string | null) => (value ? value.split(',').filter(Boolean).sort() : []);

/**
 * The diagnostics export's `modelUsage`: totals per kind and per feature over the retained history, and the last runs.
 * Repositories, PR numbers and worktree paths are left out unless `includeTargets`.
 */
export function modelUsageDiagnostics(db: DatabaseSync, options: { includeTargets: boolean; now: number }): UsageDiagnostics {
  const since = options.now - USAGE_RETENTION_DAYS * DAY_MS;
  const keyed = (rows: (UsageHistoryTotals & { key: string })[]) =>
    Object.fromEntries(rows.map(({ key, ...rest }) => [key, rest]));
  const runs = db
    .prepare(
      `SELECT run_id, MIN(at) AS started, MAX(at + COALESCE(duration_ms,0)) AS ended,
        GROUP_CONCAT(DISTINCT feature) AS features, GROUP_CONCAT(DISTINCT provider) AS providers,
        GROUP_CONCAT(DISTINCT model) AS models, MAX(repo) AS repo, MAX(pr_number) AS pr_number,
        MAX(worktree) AS worktree, (SELECT status FROM model_usage_runs r WHERE r.run_id = model_usage.run_id) AS status,
        ${TOTALS_SQL}
       FROM model_usage WHERE run_id IS NOT NULL AND at >= ? GROUP BY run_id ORDER BY MAX(at) DESC LIMIT ?`
    )
    .all(since, USAGE_DIAGNOSTIC_RUNS) as unknown as (TotalsRow & {
    run_id: string;
    started: number;
    ended: number;
    features: string | null;
    providers: string | null;
    models: string | null;
    repo: string | null;
    pr_number: number | null;
    worktree: string | null;
    status: string | null;
  })[];
  const kinds = db.prepare(
    `SELECT kind AS key, ${TOTALS_SQL} FROM model_usage WHERE run_id = ? AND at >= ? GROUP BY kind ORDER BY kind`
  );
  return {
    source: 'usage-history',
    retentionDays: USAGE_RETENTION_DAYS,
    includesTargets: options.includeTargets,
    byKind: keyed(usageTotalsBy(db, 'kind', since)),
    byFeature: keyed(usageTotalsBy(db, 'feature', since)),
    runs: runs.reverse().map((run) => ({
      runId: run.run_id,
      at: new Date(run.started).toISOString(),
      ...(run.status && RUN_STATUSES.has(run.status as RunStatus) ? { status: run.status as RunStatus } : {}),
      durationMs: Math.max(0, run.ended - run.started),
      features: split(run.features),
      providers: split(run.providers),
      models: split(run.models),
      ...totals(run),
      byKind: keyed(
        (kinds.all(run.run_id, since) as unknown as (TotalsRow & { key: string })[]).map((row) => ({ key: row.key, ...totals(row) }))
      ),
      ...(options.includeTargets && run.repo ? { repo: run.repo } : {}),
      ...(options.includeTargets && run.pr_number !== null ? { prNumber: run.pr_number } : {}),
      ...(options.includeTargets && run.worktree ? { worktree: run.worktree } : {}),
    })),
  };
}

// ── Settings › Usage (lib/model-usage-report.ts) ──
// The cache share is over `cache_calls` exactly: real calls that reported both figures, never imported summary rows.

const REPORT_TOTALS_SQL = `
  COALESCE(SUM(outcome<>'imported'),0) AS calls,
  COALESCE(SUM(outcome='failed'),0) AS failed,
  COALESCE(SUM(outcome='cancelled'),0) AS cancelled,
  SUM(input) AS input, SUM(cache_read) AS cache_read, SUM(output) AS output,
  COALESCE(SUM(outcome<>'imported' AND input IS NOT NULL AND cache_read IS NOT NULL),0) AS cache_calls,
  SUM(CASE WHEN outcome<>'imported' AND input IS NOT NULL AND cache_read IS NOT NULL THEN input END) AS paired_input,
  SUM(CASE WHEN outcome<>'imported' AND input IS NOT NULL AND cache_read IS NOT NULL THEN cache_read END) AS paired_read`;

interface ReportTotalsRow {
  calls: number;
  failed: number;
  cancelled: number;
  input: number | null;
  cache_read: number | null;
  output: number | null;
  cache_calls: number;
  paired_input: number | null;
  paired_read: number | null;
}

function reportTotals(row: ReportTotalsRow): UsageReportTotals {
  return {
    calls: row.calls,
    failed: row.failed,
    cancelled: row.cancelled,
    ...(row.input !== null ? { input: row.input } : {}),
    ...(row.cache_read !== null ? { cacheRead: row.cache_read } : {}),
    ...(row.output !== null ? { output: row.output } : {}),
    cacheCalls: row.cache_calls,
    ...(row.paired_input ? { cachedShare: Math.min(1, (row.paired_read ?? 0) / row.paired_input) } : {}),
  };
}

/** What each table groups by: for repositories, a repository, else `local` for a worktree's calls, else `''`. */
const GROUP_KEYS = {
  feature: 'feature',
  kind: 'kind',
  model: 'model',
  repo: "COALESCE(repo, CASE WHEN worktree IS NOT NULL THEN 'local' ELSE '' END)",
} as const;

/** Totals in [since, until) grouped by `by`, most input first (unknown input last), then by name. */
export function usageReportGroups(
  db: DatabaseSync,
  by: keyof typeof GROUP_KEYS,
  since: number,
  until: number
): UsageReportGroup[] {
  const rows = db
    .prepare(
      `SELECT ${GROUP_KEYS[by]} AS key, ${REPORT_TOTALS_SQL} FROM model_usage WHERE at >= ? AND at < ?
       GROUP BY 1 ORDER BY SUM(input) IS NULL, SUM(input) DESC, key`
    )
    .all(since, until) as unknown as (ReportTotalsRow & { key: string })[];
  return rows.map((row) => ({ key: row.key, ...reportTotals(row) }));
}

/**
 * Input per local day between the bounds (`usageDayBounds`): cached, uncached, and input whose split is unknown. Each
 * row is compared against the day bounds themselves, so a day of any length, in any time zone, gets exactly its rows.
 * Imported summary rows are not calls the cache share counts, so their input shows as unsplit, as the share has it.
 */
export function usageReportDaily(db: DatabaseSync, bounds: readonly number[]): UsageReportDay[] {
  const days: UsageReportDay[] = bounds.slice(0, -1).map((start) => ({ start }));
  if (!days.length) return days;
  const split = "u.cache_read IS NOT NULL AND u.outcome <> 'imported'";
  const sums = db
    .prepare(
      `WITH b(day, lo, hi) AS (
         SELECT CAST(j.key AS INTEGER), j.value, (SELECT n.value FROM json_each(?1) n WHERE n.key = j.key + 1)
         FROM json_each(?1) j)
       SELECT b.day AS day,
        SUM(CASE WHEN ${split} THEN MIN(u.cache_read, u.input) END) AS cached,
        SUM(CASE WHEN ${split} THEN u.input - MIN(u.cache_read, u.input) END) AS uncached,
        SUM(CASE WHEN NOT (${split}) THEN u.input END) AS unsplit
       FROM b JOIN model_usage u ON u.at >= b.lo AND u.at < b.hi
       WHERE b.hi IS NOT NULL AND u.input IS NOT NULL GROUP BY b.day`
    )
    .all(JSON.stringify(bounds)) as { day: number; cached: number | null; uncached: number | null; unsplit: number | null }[];
  for (const sum of sums) {
    const day = days[sum.day];
    if (!day) continue;
    for (const key of ['cached', 'uncached', 'unsplit'] as const) {
      const value = sum[key];
      if (value !== null) day[key] = value;
    }
  }
  return days;
}

/** The explanation and briefing runs in [since, until) with the most input, most first. Imported runs are left out. */
export function usageReportTopRuns(db: DatabaseSync, since: number, until: number, limit = USAGE_TOP_RUNS): UsageReportRun[] {
  const rows = db
    .prepare(
      `SELECT u.run_id AS run_id, MIN(u.at) AS started, MAX(u.repo) AS repo, MAX(u.pr_number) AS pr_number,
        MAX(u.worktree) AS worktree, r.status AS status,
        COALESCE(r.feature, MAX(CASE WHEN u.feature IN ('explanation','briefing') THEN u.feature END)) AS run_feature,
        ${REPORT_TOTALS_SQL}
       FROM model_usage u LEFT JOIN model_usage_runs r ON r.run_id = u.run_id
       WHERE u.run_id IS NOT NULL AND u.at >= ? AND u.at < ? AND u.outcome <> 'imported'
       GROUP BY u.run_id HAVING run_feature IN ('explanation','briefing')
       ORDER BY SUM(u.input) IS NULL, SUM(u.input) DESC, started DESC LIMIT ?`
    )
    .all(since, until, limit) as unknown as (ReportTotalsRow & {
    run_id: string;
    started: number;
    repo: string | null;
    pr_number: number | null;
    worktree: string | null;
    status: string | null;
    run_feature: 'explanation' | 'briefing';
  })[];
  return rows.map((row) => ({
    runId: row.run_id,
    feature: row.run_feature,
    at: row.started,
    ...(row.status && RUN_STATUSES.has(row.status as RunStatus) ? { status: row.status as RunStatus } : {}),
    ...(row.repo ? { repo: row.repo } : {}),
    ...(row.pr_number !== null ? { prNumber: row.pr_number } : {}),
    ...(row.worktree ? { worktree: row.worktree } : {}),
    ...reportTotals(row),
  }));
}

/** Settings › Usage: the period's totals, daily input, the four tables and the top runs, as of `now`. */
export function usageReport(db: DatabaseSync, options: { days: UsagePeriod; now: number }): UsageReport {
  const bounds = usageDayBounds(options.now, options.days);
  const since = bounds[0];
  const until = bounds[bounds.length - 1];
  const totals = db
    .prepare(`SELECT ${REPORT_TOTALS_SQL} FROM model_usage WHERE at >= ? AND at < ?`)
    .get(since, until) as unknown as ReportTotalsRow;
  const { stored } = db.prepare('SELECT COUNT(*) AS stored FROM model_usage').get() as { stored: number };
  return {
    days: options.days,
    since,
    stored,
    totals: reportTotals(totals),
    daily: usageReportDaily(db, bounds),
    byFeature: usageReportGroups(db, 'feature', since, until),
    byKind: usageReportGroups(db, 'kind', since, until),
    byModel: usageReportGroups(db, 'model', since, until),
    byRepo: usageReportGroups(db, 'repo', since, until),
    topRuns: usageReportTopRuns(db, since, until),
  };
}

interface StoredRow {
  at: number;
  provider: string;
  model: string;
  effort: string | null;
  feature: string;
  kind: string;
  repo: string | null;
  pr_number: number | null;
  worktree: string | null;
  run_id: string | null;
  input: number | null;
  cache_read: number | null;
  cache_write: number | null;
  output: number | null;
  duration_ms: number | null;
  outcome: string;
}

/** The period's calls as CSV (`usageCsv`): the stored fields, oldest first. */
export function usageReportCsv(db: DatabaseSync, options: { days: UsagePeriod; now: number }): string {
  const bounds = usageDayBounds(options.now, options.days);
  const rows = db
    .prepare(
      `SELECT at, provider, model, effort, feature, kind, repo, pr_number, worktree, run_id, input, cache_read,
        cache_write, output, duration_ms, outcome FROM model_usage WHERE at >= ? AND at < ? ORDER BY at, id`
    )
    .iterate(bounds[0], bounds[bounds.length - 1]) as Iterable<StoredRow>;
  function* lines(): Iterable<UsageCsvRow> {
    for (const row of rows)
      yield {
        time: new Date(row.at).toISOString(),
        provider: row.provider,
        model: row.model,
        effort: row.effort,
        feature: row.feature,
        kind: row.kind,
        repository: row.repo,
        pr: row.pr_number,
        worktree: row.worktree,
        run: row.run_id,
        input: row.input,
        cache_read: row.cache_read,
        cache_write: row.cache_write,
        output: row.output,
        duration_ms: row.duration_ms,
        outcome: row.outcome,
      };
  }
  return usageCsv(lines());
}

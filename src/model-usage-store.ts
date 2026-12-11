import type { DatabaseSync } from 'node:sqlite';
import {
  legacyUsageRows,
  USAGE_FEATURES,
  type ModelCallOutcome,
  type ModelCallRecord,
} from '../lib/model-usage';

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

/** Creates the table and its indexes, and imports the old rolling log once. Runs inside the caller's transaction. */
export function migrateModelUsage(db: DatabaseSync, legacyLog: unknown): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS model_usage(
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT,
      feature TEXT NOT NULL, kind TEXT NOT NULL, repo TEXT, pr_number INTEGER, worktree TEXT, run_id TEXT,
      input INTEGER, cache_read INTEGER, cache_write INTEGER, output INTEGER, duration_ms INTEGER,
      outcome TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS model_usage_at ON model_usage(at);
    CREATE INDEX IF NOT EXISTS model_usage_feature_at ON model_usage(feature, at);
  `);
  const rows = legacyUsageRows(legacyLog);
  insertModelUsage(db, rows);
  return rows.length;
}

const OUTCOMES = new Set<ModelCallOutcome>(['ok', 'failed', 'cancelled', 'imported']);
const FEATURES = new Set<string>(USAGE_FEATURES);
const text = (value: unknown, max: number) => typeof value === 'string' && value.length > 0 && value.length <= max;
const optionalText = (value: unknown, max: number) => value === undefined || text(value, max);
const tokens = (value: unknown) =>
  value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);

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
  if (![r.input, r.cacheRead, r.cacheWrite, r.output, r.durationMs].every(tokens)) return 'bad figures';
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
      row.input ?? null,
      row.cacheRead ?? null,
      row.cacheWrite ?? null,
      row.output ?? null,
      row.durationMs ?? null,
      row.outcome
    );
  }
}

/** Removes rows older than the retention period, as of `now`. Returns how many were removed. */
export function pruneModelUsage(db: DatabaseSync, now: number, days = USAGE_RETENTION_DAYS): number {
  const result = db.prepare('DELETE FROM model_usage WHERE at < ?').run(now - days * DAY_MS);
  return Number(result.changes);
}

export function clearModelUsage(db: DatabaseSync): void {
  db.exec('DELETE FROM model_usage');
}

/** The calls stored and the table's size on disk, with its indexes. */
export function modelUsageSize(db: DatabaseSync): { calls: number; bytes: number } {
  const { calls } = db.prepare('SELECT COUNT(*) AS calls FROM model_usage').get() as { calls: number };
  let bytes: number;
  try {
    const row = db
      .prepare("SELECT SUM(pgsize) AS bytes FROM dbstat WHERE name IN ('model_usage','model_usage_at','model_usage_feature_at')")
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
        MAX(worktree) AS worktree, ${TOTALS_SQL}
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
  })[];
  const kinds = db.prepare(`SELECT kind AS key, ${TOTALS_SQL} FROM model_usage WHERE run_id = ? GROUP BY kind ORDER BY kind`);
  return {
    source: 'usage-history',
    retentionDays: USAGE_RETENTION_DAYS,
    includesTargets: options.includeTargets,
    byKind: keyed(usageTotalsBy(db, 'kind', since)),
    byFeature: keyed(usageTotalsBy(db, 'feature', since)),
    runs: runs.reverse().map((run) => ({
      runId: run.run_id,
      at: new Date(run.started).toISOString(),
      durationMs: Math.max(0, run.ended - run.started),
      features: split(run.features),
      providers: split(run.providers),
      models: split(run.models),
      ...totals(run),
      byKind: keyed(
        (kinds.all(run.run_id) as unknown as (TotalsRow & { key: string })[]).map((row) => ({ key: row.key, ...totals(row) }))
      ),
      ...(options.includeTargets && run.repo ? { repo: run.repo } : {}),
      ...(options.includeTargets && run.pr_number !== null ? { prNumber: run.pr_number } : {}),
      ...(options.includeTargets && run.worktree ? { worktree: run.worktree } : {}),
    })),
  };
}

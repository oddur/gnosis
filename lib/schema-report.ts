/**
 * The schema diff's report for one migration folder (docs: site "Schema diff"): which earlier migrations make up the
 * prior state, within caps, and the reports from either reader. Pure apart from the reads it is given; the main
 * process's service (src/schema-diff-service.ts) does the IO and the worker (src/pg-schema-worker.ts) the parsing.
 */
import type { DialectGuess, MigrationReport, SchemaChangedFile } from './schema-diff';
import { compareMigrationNames, fileName, isRollbackMigration } from './schema-diff';
import { analyzeFolder, type FolderChange } from './schema-model';
import type { MigrationOps, SchemaDialect } from './schema-ops';
import { linkRoutines, POSTGRES_RULES } from './schema-dialects/postgres';

/** At most this many earlier migrations, and this many bytes of them, are read for the prior state. */
export const PRIOR_CAPS = { files: 300, bytes: 5_000_000 };
/** Model calls per PR, changed files first. */
export const MODEL_CALL_CAP = 20;

export const NEEDS_PROVIDER = 'Schema view needs an AI provider for this database.';
export const POSTGRES_ONLY = 'Schema view supports Postgres migrations for now.';

export interface FolderListingEntry {
  path: string;
  size?: number;
  /** The blob SHA, when the listing gives it: reads by SHA are cached across PRs. */
  sha?: string;
}

export interface PriorFile {
  path: string;
  text: string;
  sha?: string;
}

export interface PriorCollection {
  files: PriorFile[];
  /** False when the folder could not be listed: every changed table is then partly known. */
  known: boolean;
  notes: string[];
}

const compareNames = compareMigrationNames;

/**
 * The earlier migrations at the base: `.sql` files in the folder that sort before the last changed migration, and are
 * not changed by the PR. Past the caps, the most recent are kept (nearest the change) and a note says how many.
 */
export async function collectPrior(
  listing: (readonly FolderListingEntry[] & { truncated?: boolean }) | undefined,
  changed: readonly SchemaChangedFile[],
  read: (entry: FolderListingEntry) => Promise<string | null>,
  caps = PRIOR_CAPS
): Promise<PriorCollection> {
  if (!listing) return { files: [], known: false, notes: [] };
  // A listing GitHub cut short may miss earlier migrations: the state it gives is not the whole prior state.
  if (listing.truncated) {
    const partial = await collectPrior([...listing], changed, read, caps);
    return { ...partial, known: false, notes: [...partial.notes, 'The folder listing was cut short: the prior state may miss earlier migrations.'] };
  }
  const changedPaths = new Set(changed.flatMap((file) => [file.path, ...(file.previousPath ? [file.previousPath] : [])]));
  const last = changed.filter((file) => !isRollbackMigration(file.path)).map((file) => fileName(file.path)).sort(compareNames).at(-1) ?? '';
  const candidates = listing
    .filter((entry) => /\.sql$/i.test(entry.path) && !isRollbackMigration(entry.path) && !changedPaths.has(entry.path) && compareNames(fileName(entry.path), last) < 0)
    .sort((a, b) => compareNames(fileName(a.path), fileName(b.path)));
  const notes: string[] = [];
  let chosen = candidates;
  if (candidates.length > caps.files) {
    chosen = candidates.slice(-caps.files);
    notes.push(
      `Read the ${caps.files} most recent of ${candidates.length} earlier migrations: tables created before them show only what later migrations did.`
    );
  }
  const files: PriorFile[] = [];
  let bytes = 0;
  let unreadable = 0;
  let cut = 0;
  // Newest first, so a byte cap keeps the migrations nearest the change.
  for (let i = chosen.length - 1; i >= 0; i--) {
    const entry = chosen[i];
    if (entry.size !== undefined && bytes + entry.size > caps.bytes) {
      cut = i + 1;
      break;
    }
    const text = await read(entry);
    if (text === null) {
      unreadable++;
      continue;
    }
    if (bytes + text.length > caps.bytes) {
      cut = i + 1;
      break;
    }
    bytes += text.length;
    files.push({ path: entry.path, text, ...(entry.sha ? { sha: entry.sha } : {}) });
  }
  if (cut)
    notes.push(
      `Read the ${files.length} most recent earlier migrations (${Math.round(caps.bytes / 1_000_000)} MB cap); ${cut} older ones were left out: tables they created show only what later migrations did.`
    );
  if (unreadable) notes.push(`${unreadable} earlier ${unreadable === 1 ? 'migration' : 'migrations'} could not be read.`);
  return { files: files.reverse(), known: true, notes };
}

export interface ChangedTexts {
  path: string;
  previousPath?: string;
  status: MigrationReport['status'];
  /** The old version's text (null when added or unreadable). */
  before: string | null;
  /** The new version's text (null when removed or unreadable). */
  after: string | null;
}

export const reportStatus = (status: string): MigrationReport['status'] =>
  status === 'added' || status === 'removed' || status === 'renamed' ? status : status === 'deleted' ? 'removed' : 'modified';

/** A report that shows only one quiet line: an unsupported or unreadable migration. */
export function quietReport(path: string, status: MigrationReport['status'], message: string, dialect?: DialectGuess, extra: Partial<MigrationReport> = {}): MigrationReport {
  return {
    path,
    status,
    unsupported: message,
    ...(dialect ? { dialect } : {}),
    summary: [],
    risks: [],
    tables: [],
    context: [],
    edges: [],
    enums: [],
    operations: [],
    notes: [],
    parseErrors: [],
    ...extra,
  };
}

/** Changed files in name order, as the replay meets them. */
const byName = <T extends { path: string }>(files: readonly T[]) => [...files].sort((a, b) => compareNames(fileName(a.path), fileName(b.path)));

/**
 * Reports for a Postgres folder. `read` reads one file's operations (the worker caches it by contents); calls to
 * routines are linked across the folder in replay order.
 */
export function postgresReports(
  dialect: Pick<SchemaDialect, 'read'>,
  input: { prior: readonly PriorFile[]; priorKnown: boolean; changed: readonly ChangedTexts[]; notes: readonly string[]; guess?: DialectGuess }
): MigrationReport[] {
  const prior = input.prior.map((file) => dialect.read(file.path, file.text));
  const changed = byName(input.changed);
  const after = changed.map((file) => (file.after !== null ? dialect.read(file.path, file.after) : undefined));
  const before = changed.map((file) => (file.before !== null ? dialect.read(file.previousPath ?? file.path, file.before) : undefined));
  // Link calls in replay order: earlier migrations, then the changed ones' new versions.
  const sequence = [...prior.map((ops) => ({ ops, kind: 'prior' as const })), ...after.flatMap((ops, i) => (ops ? [{ ops, kind: 'after' as const, i }] : []))].sort((a, b) =>
    compareNames(fileName(a.ops.path), fileName(b.ops.path))
  );
  const linked = linkRoutines(sequence.map((step) => step.ops));
  const linkedPrior: MigrationOps[] = [];
  const linkedAfter = new Map<number, MigrationOps>();
  sequence.forEach((step, n) => {
    if (step.kind === 'prior') linkedPrior.push(linked[n]);
    else linkedAfter.set(step.i, linked[n]);
  });
  const changes: FolderChange[] = changed.map((file, i) => ({
    path: file.path,
    status: file.status,
    ...(before[i] ? { before: linkRoutines([...linkedPrior, before[i]]).at(-1) } : {}),
    ...(linkedAfter.get(i) ? { after: linkedAfter.get(i) } : {}),
  }));
  return analyzeFolder({ prior: linkedPrior, priorKnown: input.priorKnown, changed: changes, notes: [...input.notes], rules: POSTGRES_RULES, reader: 'postgres' }).map((report) =>
    input.guess ? { ...report, dialect: input.guess } : report
  );
}

/** Reports from operations a model extracted and code verified: generic rules only, plus the verified engine notes. */
export function modelReports(input: {
  prior: readonly MigrationOps[];
  priorKnown: boolean;
  changed: readonly { path: string; status: MigrationReport['status']; before?: MigrationOps; after?: MigrationOps }[];
  notes: readonly string[];
  guess?: DialectGuess;
}): MigrationReport[] {
  return analyzeFolder({ prior: [...input.prior], priorKnown: input.priorKnown, changed: byName(input.changed), notes: [...input.notes], reader: 'model' }).map((report) =>
    input.guess ? { ...report, dialect: input.guess } : report
  );
}

/** The tables a set of operations touches or references, for the model path's cheap prior filter. */
export function touchedTables(files: readonly MigrationOps[]): string[] {
  const names = new Set<string>();
  for (const file of files)
    for (const op of file.ops) {
      if ('table' in op && typeof op.table === 'string') names.add(op.table);
      if (op.op === 'create-index') names.add(op.index.table);
      if (op.op === 'rename-table') names.add(op.to);
      if (op.op === 'add-constraint' && op.constraint.references) names.add(op.constraint.references.table);
      if (op.op === 'add-column' && op.column.references) names.add(op.column.references.table);
      if (op.op === 'uncertain') for (const table of op.tables) names.add(table);
    }
  return [...names];
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Earlier files that name any of the tables, as a word (quoted any way): the only ones the model path extracts. */
export function mentioningFiles(prior: readonly PriorFile[], tables: readonly string[]): PriorFile[] {
  const words = [...new Set(tables.map((table) => table.slice(table.lastIndexOf('.') + 1)).filter(Boolean))];
  if (!words.length) return [];
  const pattern = new RegExp(`(?<![\\w$])(?:${words.map(escape).join('|')})(?![\\w$])`, 'i');
  return prior.filter((file) => pattern.test(file.text));
}

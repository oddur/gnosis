/**
 * Schema diff for Postgres `.sql` migrations (docs: site "Schema diff"). The shapes the analysis returns, shared by the
 * worker (src/pg-schema-worker.ts), the main process's service (src/schema-diff-service.ts), the cards
 * (components/SchemaDiffCards.tsx) and the explanation writer's context. Everything here is derived by code from the
 * parsed SQL (lib/pg-schema.ts): no model calls and no guesses. What code cannot know is said as a note.
 */

/** How a row or table changed in this migration. `same` rows are shown for context. */
export type SchemaChange = 'added' | 'removed' | 'changed' | 'renamed' | 'same';

/** One field of a column that changed: `old → new`. Absent `before`/`after` means "none" (no default, for example). */
export interface FieldChange {
  field: 'type' | 'nullability' | 'default' | 'generated' | 'identity';
  before?: string;
  after?: string;
}

export interface SchemaColumnRow {
  kind: 'column';
  name: string;
  /** Set when renamed in this migration. */
  previousName?: string;
  change: SchemaChange;
  type: string;
  notNull: boolean;
  default?: string;
  generated?: string;
  identity?: 'always' | 'by default';
  primaryKey?: boolean;
  /** The changed fields, for `changed` (and for `renamed` when other fields also changed). */
  fields?: FieldChange[];
  /** A foreign key on this column alone: the referenced table key (`schema.table`) and columns. */
  references?: { table: string; columns: string[] };
  /** The statement's 1-based line in the migration's new version (old version for removed rows), when it touched this row. */
  line?: number;
}

/** A constraint, index, unique or foreign key row under the columns. */
export interface SchemaObjectRow {
  kind: 'primary' | 'unique' | 'check' | 'foreign' | 'exclude' | 'index';
  name: string;
  previousName?: string;
  change: SchemaChange;
  /** Short text, such as `UNIQUE (a, b)`, `btree (created_at) WHERE deleted_at IS NULL` or `(account_id) → wallet.account (id)`. */
  label: string;
  /** For `changed`: the label before. */
  previousLabel?: string;
  /** Foreign keys: the referenced table key. */
  references?: string;
  /** Set when the constraint was added NOT VALID, or an index built CONCURRENTLY. */
  flags?: string[];
  line?: number;
}

export interface SchemaTableCard {
  /** `schema.name` after this migration (before, for a dropped table). */
  key: string;
  schema: string;
  name: string;
  /** Set when the table was renamed or moved schema in this migration: its key before. */
  previousKey?: string;
  change: 'added' | 'removed' | 'changed' | 'renamed' | 'same';
  /**
   * `full`: every column before this PR is known (created in a replayed migration). `partial`: only what replayed
   * migrations did to it is known: the card says "columns before this PR unknown".
   */
  known: 'full' | 'partial';
  columns: SchemaColumnRow[];
  objects: SchemaObjectRow[];
  /** Partitioning: `RANGE (created_at)` on a parent; the parent key and bound on a partition. */
  partitionBy?: string;
  partitionOf?: { parent: string; bound: string };
  /** Partition change in this migration, such as "attached to wallet.entry" or "partitioned by RANGE (day)". */
  partitionChange?: string;
  /** Why parts of this table's state are uncertain, such as "dynamic SQL in DO block (2026-10-05-00001-Name.sql:12)". */
  uncertain?: string[];
  /** Line of the statement that created, dropped or renamed the table, for its header. */
  line?: number;
}

/** A table shown greyed for foreign key context: only the columns the edges use, plus its key columns. */
export interface SchemaContextTable {
  key: string;
  schema: string;
  name: string;
  columns: { name: string; type?: string }[];
  /** Whether this context table references a card (`referencing`) or a card references it (`referenced`). */
  role: 'referenced' | 'referencing';
  /** The table is not in the replayed state, so only the referenced columns are known. */
  unknown?: boolean;
}

export interface SchemaEdge {
  /** The referencing table and columns. */
  from: string;
  fromColumns: string[];
  /** The referenced table and columns. */
  to: string;
  toColumns: string[];
  change: 'added' | 'removed' | 'same';
  name?: string;
}

export interface SchemaEnumChange {
  key: string;
  change: 'added' | 'removed' | 'changed' | 'renamed' | 'same';
  previousKey?: string;
  values: { value: string; change: 'added' | 'removed' | 'renamed' | 'same'; previous?: string }[];
  line?: number;
}

export type RiskRule =
  | 'drop-table'
  | 'drop-column'
  | 'add-column-not-null'
  | 'add-column-volatile-default'
  | 'alter-column-type'
  | 'set-not-null'
  | 'index-blocks-writes'
  | 'concurrent-index-in-transaction'
  | 'constraint-validates'
  | 'rename'
  | 'enum-value-in-transaction'
  | 'unbatched-update'
  /** A model's note about the database engine (the model path). */
  | 'engine-note';

export interface RiskNote {
  rule: RiskRule;
  /** `warning` for a lock, a failure or lost data; `note` for something to check. */
  severity: 'warning' | 'note';
  /** One short sentence: what happens. */
  message: string;
  line: number;
  table?: string;
  /**
   * `engine`: a model's judgement about this database engine (the model path), shown with an "engine note" label.
   * Absent: a rule in code.
   */
  source?: 'engine';
}

/** A statement that does not change tables: shown under the cards as "Also runs". */
export interface NonSchemaOperation {
  kind:
    | 'function'
    | 'procedure'
    | 'do'
    | 'update'
    | 'insert'
    | 'delete'
    | 'merge'
    | 'copy'
    | 'comment'
    | 'grant'
    | 'view'
    | 'trigger'
    | 'sequence'
    | 'extension'
    | 'call'
    | 'other';
  /** `wallet.seal_ranges(p_sealed int)` for a function, the target table for DML, the statement type otherwise. */
  label: string;
  /** For DML: the table key. */
  target?: string;
  line: number;
}

export interface MigrationParseError {
  line: number;
  message: string;
}

/** The SQL dialect a migration folder is written in, with the signals that say so (lib/schema-dialect-detect.ts). */
export interface DialectGuess {
  dialect: 'postgres' | 'mysql' | 'sqlite' | 'sqlserver' | 'unknown';
  confidence: 'high' | 'medium' | 'low';
  /** What was seen, such as "`$$` body", "`ENGINE=`", "docker-compose image postgres". */
  signals: string[];
}

export interface MigrationReport {
  path: string;
  /** The folder's dialect. Cards and risk notes show only for a confident Postgres folder. */
  dialect?: DialectGuess;
  /**
   * Set when the schema view cannot read this migration (another or an unclear dialect): one quiet line to show, and
   * the raw diff stays. Every other list is then empty.
   */
  unsupported?: string;
  /**
   * With `unsupported`: the model reader could read this migration, but model calls need the reader's go-ahead (Changes
   * asks before spending them). Requesting again with `allowModel` reads it.
   */
  needsModel?: boolean;
  /** With `unsupported`: a pause or a failed read that may pass. Not cached; the line offers Retry. */
  retryable?: boolean;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  /** One line per change, deterministic: "Creates table `wallet.ledger` (4 columns)". */
  summary: string[];
  risks: RiskNote[];
  tables: SchemaTableCard[];
  context: SchemaContextTable[];
  edges: SchemaEdge[];
  enums: SchemaEnumChange[];
  operations: NonSchemaOperation[];
  /**
   * What the prior state rests on, and what could not be known: "prior state unknown", "Read the 300 most recent of
   * 412 earlier migrations", "state uncertain after 2026-01-02-x.sql: dynamic SQL".
   */
  notes: string[];
  parseErrors: MigrationParseError[];
  /**
   * Model path: statements whose extracted operations failed the code check and were dropped. The card says "N
   * statements couldn't be verified", each a link to its lines.
   */
  unverified?: { line: number; endLine?: number; reason: string }[];
  /** Which reader produced this report: Postgres's parser, or a model whose answer code verified. */
  reader?: 'postgres' | 'model';
}

export interface SchemaReport {
  files: MigrationReport[];
}

/** A changed file as the PR lists it. */
export interface SchemaChangedFile {
  path: string;
  previousPath?: string;
  /** As the PR lists it: `added`, `modified`, `removed` or `deleted`, `renamed`. */
  status: string;
}

/**
 * The renderer's request: the PR or worktree, its revisions, and every changed migration file in it (other files in
 * the same folder change the order a migration replays in).
 */
export interface SchemaReportRequest {
  url: string;
  baseRepo?: string;
  headRepo?: string;
  /** The comparison base the prior state is read at. */
  baseSha: string;
  headSha: string;
  files: SchemaChangedFile[];
  /** The reader agreed to model calls for a migration Postgres's parser cannot read. */
  allowModel?: boolean;
}

/** The request as IPC delivered it, checked: strings of sane length and at most 500 files. Throws otherwise. */
export function readSchemaReportRequest(raw: unknown): SchemaReportRequest {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const text = (v: unknown, max = 4096) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined);
  const url = text(value.url);
  const baseSha = text(value.baseSha, 200);
  const headSha = text(value.headSha, 200);
  if (!url || !baseSha || !headSha || !Array.isArray(value.files) || value.files.length > 500)
    throw new Error('The migration revision is missing. Reopen the file.');
  const files = value.files.map((file: unknown) => {
    const f = file && typeof file === 'object' ? (file as Record<string, unknown>) : {};
    const path = text(f.path);
    const status = text(f.status, 40);
    if (!path || !status) throw new Error('The migration revision is missing. Reopen the file.');
    const previousPath = text(f.previousPath);
    return { path, status, ...(previousPath ? { previousPath } : {}) };
  });
  const baseRepo = text(value.baseRepo, 300);
  const headRepo = text(value.headRepo, 300);
  return {
    url,
    baseSha,
    headSha,
    files,
    ...(baseRepo ? { baseRepo } : {}),
    ...(headRepo ? { headRepo } : {}),
    ...(value.allowModel === true ? { allowModel: true } : {}),
  };
}

const MIGRATION_FOLDER = /(^|\/)[^/]*(migrat|schema|ddl|flyway|liquibase)[^/]*\//i;
/** A raw Postgres migration: a `.sql` file in a folder named for migrations or schema. */
export const isMigrationPath = (path: string) => /\.sql$/i.test(path) && MIGRATION_FOLDER.test(path);

/** The folder a migration replays in: files are ordered by name within it. */
export const migrationFolder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** A Flyway-style version (`V1`, `V1.1`, `V1_1__`): its numbers, or undefined for any other name. */
const flywayVersion = (name: string) => /^[VRU](\d+(?:[._]\d+)*)__/i.exec(name)?.[1].split(/[._]/);

/** Digit strings as numbers, without a size limit (timestamps). */
function compareDigits(p: string, q: string): number {
  const m = p.replace(/^0+(?=\d)/, '');
  const n = q.replace(/^0+(?=\d)/, '');
  if (m.length !== n.length) return m.length - n.length;
  return m < n ? -1 : m > n ? 1 : 0;
}

/**
 * Migration order. A Flyway version is a tuple of numbers (V1 < V1.1 = V1_1 < V2 < V10); otherwise digit runs compare as
 * numbers (0001 < 0010, timestamps) and the rest as text, case-insensitively.
 */
export function compareMigrationNames(a: string, b: string): number {
  const va = flywayVersion(a);
  const vb = flywayVersion(b);
  if (va && vb) {
    for (let i = 0; i < Math.min(va.length, vb.length); i++) {
      const order = compareDigits(va[i], vb[i]);
      if (order) return order;
    }
    if (va.length !== vb.length) return va.length - vb.length;
    return compareNatural(a.slice(a.indexOf('__')), b.slice(b.indexOf('__')));
  }
  return compareNatural(a, b);
}

function compareNatural(a: string, b: string): number {
  const parts = (name: string) => name.toLowerCase().match(/\d+|\D+/g) ?? [];
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i];
    const q = y[i];
    if (/^\d/.test(p) && /^\d/.test(q)) {
      const order = compareDigits(p, q) || p.length - q.length;
      if (order) return order;
    } else if (p !== q) return p < q ? -1 : 1;
  }
  return x.length - y.length || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * A migration that undoes another, never replayed: a `.down.sql` or `-down.sql` file, a file named only by its version
 * and `_down` (`0003_down.sql`), Flyway's `U<version>__`, or any file in a folder named `undo`, `rollback`, `revert` or
 * `down`. A word inside a forward migration's name (`0042_revert_soft_delete`, `0003_shut_down`) never counts.
 */
export function isRollbackMigration(path: string): boolean {
  const name = fileName(path);
  if (/\.down\.sql$/i.test(name) || /-down\.sql$/i.test(name) || /^[\d._-]+_down\.sql$/i.test(name)) return true;
  if (/^U\d+(?:[._]\d+)*__/.test(name)) return true;
  return path.split('/').slice(0, -1).some((folder) => /^(?:undo|rollback|revert|down)$/i.test(folder));
}

/** Whether a report has anything worth a card or note. */
export const hasSchemaContent = (report: MigrationReport) =>
  report.tables.length > 0 ||
  report.risks.length > 0 ||
  report.enums.length > 0 ||
  report.operations.length > 0 ||
  report.parseErrors.length > 0;

/** "Also runs: procedure `wallet.seal_ranges(p_sealed int)`, 2 backfills, 1 DO block". */
export function operationsLine(operations: readonly NonSchemaOperation[]): string {
  const named = operations.filter((op) => ['function', 'procedure', 'view', 'trigger', 'sequence', 'extension'].includes(op.kind));
  const counted = new Map<string, number>();
  const COUNT_LABEL: Partial<Record<NonSchemaOperation['kind'], [string, string]>> = {
    update: ['backfill', 'backfills'],
    insert: ['insert', 'inserts'],
    delete: ['delete', 'deletes'],
    merge: ['merge', 'merges'],
    copy: ['copy', 'copies'],
    do: ['DO block', 'DO blocks'],
    comment: ['comment', 'comments'],
    grant: ['grant', 'grants'],
    call: ['call', 'calls'],
    other: ['other statement', 'other statements'],
  };
  for (const op of operations) if (COUNT_LABEL[op.kind]) counted.set(op.kind, (counted.get(op.kind) ?? 0) + 1);
  const parts = [
    ...named.map((op) => `${op.kind} \`${op.label}\``),
    ...[...counted].map(([kind, n]) => {
      const [one, many] = COUNT_LABEL[kind as NonSchemaOperation['kind']] ?? ['statement', 'statements'];
      return `${n} ${n === 1 ? one : many}`;
    }),
  ];
  return parts.length ? `Also runs: ${parts.join(', ')}` : '';
}

const columnText = (column: SchemaColumnRow) =>
  `${column.name} ${column.type}${column.notNull ? ' NOT NULL' : ''}${column.default ? ` DEFAULT ${column.default}` : ''}`;

/**
 * A compact text version of the reports, for the explanation writer (lib/context-builder.ts `<schema_diff>`) and as
 * the cards' text alternative. Derived by code, so the grounding check accepts its names (lib/explanation-grounding.ts).
 */
export function schemaReportText(reports: readonly MigrationReport[], limit = 6_000): string {
  const out: string[] = [];
  for (const report of reports) {
    if (report.unsupported) continue;
    out.push(`File ${report.path}:`);
    for (const line of report.summary) out.push(`- ${line.replace(/`/g, '')}`);
    for (const risk of report.risks)
      if (risk.source !== 'engine') out.push(`- Risk (line ${risk.line}): ${risk.message.replace(/`/g, '')}`);
    for (const table of report.tables) {
      const changed = table.columns.filter((c) => c.change !== 'same');
      const objects = table.objects.filter((o) => o.change !== 'same');
      if (!changed.length && !objects.length && table.change === 'same') continue;
      const head = `${table.change === 'same' ? 'changed' : table.change} table ${table.key}${table.previousKey ? ` (was ${table.previousKey})` : ''}${table.known === 'partial' ? ' [columns before this PR unknown]' : ''}`;
      out.push(`  ${head}`);
      for (const column of table.change === 'added' ? table.columns : changed) {
        const fields = column.fields?.map((f) => `${f.field} ${f.before ?? 'none'} -> ${f.after ?? 'none'}`).join('; ');
        out.push(
          `    ${column.change} column ${column.previousName ? `${column.previousName} -> ` : ''}${columnText(column)}${fields ? ` (${fields})` : ''}`
        );
      }
      for (const object of objects)
        out.push(`    ${object.change} ${object.kind} ${object.name}: ${object.label}${object.previousLabel ? ` (was ${object.previousLabel})` : ''}`);
      if (table.partitionChange) out.push(`    ${table.partitionChange}`);
      for (const note of table.uncertain ?? []) out.push(`    uncertain: ${note}`);
    }
    for (const type of report.enums)
      out.push(`  ${type.change} enum ${type.key}: ${type.values.map((v) => `${v.change === 'same' ? '' : `${v.change} `}${v.value}`).join(', ')}`);
    const also = operationsLine(report.operations);
    if (also) out.push(`  ${also.replace(/`/g, '')}`);
    for (const note of report.notes) out.push(`  Note: ${note}`);
    for (const error of report.parseErrors) out.push(`  Not parsed (line ${error.line}): ${error.message}`);
  }
  const text = out.join('\n');
  return text.length > limit ? `${text.slice(0, limit)}\n[schema diff cut at ${limit} characters]` : text;
}

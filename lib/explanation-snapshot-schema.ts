import type {
  FieldChange,
  MigrationReport,
  NonSchemaOperation,
  RiskNote,
  RiskRule,
  SchemaColumnRow,
  SchemaContextTable,
  SchemaEdge,
  SchemaEnumChange,
  SchemaObjectRow,
  SchemaReport,
  SchemaTableCard,
} from './schema-diff';
import { hasSchemaContent } from './schema-diff';

/**
 * A section's schema view in an explanation snapshot (lib/explanation-snapshot.ts `SnapshotSection.schema`): the
 * migration reports the Explanation tab's schema card shows (components/SchemaDiagramCard.tsx), as data the exported
 * reader draws with the same cards (components/SchemaDiffCards.tsx).
 *
 * `snapshotSchemaReports` picks them at export time as the tab does: the section's own migrations, each with something
 * to show. Everything in them was derived by code; from the model path (`reader: 'model'`) only the changes code
 * verified are there, as the tab shows them, and a model's engine notes, which code did not check, are left out. A
 * read that may pass on a retry, or that waits for the reader's go-ahead to call a model, has nothing to show yet.
 *
 * `validateSnapshotSchema` rebuilds reports read from a snapshot from their known fields, as the rest of the snapshot is
 * rebuilt, and throws on anything malformed.
 */

/** What the tab shows of a report, for an export: undefined when it shows nothing (SchemaDiagramCard's rule). */
export function exportedSchemaReport(report: MigrationReport): MigrationReport | undefined {
  if (report.retryable) return undefined;
  const risks = report.risks.filter((risk) => risk.source !== 'engine');
  const kept: MigrationReport = { ...report, risks };
  delete kept.needsModel;
  delete kept.retryable;
  if (!kept.unsupported && !hasSchemaContent(kept) && !kept.notes.length) return undefined;
  return kept;
}

/** The reports of a section's migrations, in the section's order, as its schema card shows them. */
export function snapshotSchemaReports(reports: readonly (SchemaReport | undefined)[], files: readonly { reportPath: string }[][]): MigrationReport[] {
  return reports.flatMap((report, i) =>
    (files[i] ?? []).flatMap(({ reportPath }) => {
      const found = report?.files.find((file) => file.path === reportPath);
      const kept = found && exportedSchemaReport(found);
      return kept ? [kept] : [];
    })
  );
}

class SchemaInvalid extends Error {}
const fail = (message: string): never => {
  throw new SchemaInvalid(message);
};
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const object = (v: unknown, what: string) => (isObject(v) ? v : fail(`${what} is not an object`));
function text(v: unknown, what: string, limit = 2000): string {
  if (typeof v !== 'string') return fail(`${what} is not text`);
  if (v.length > limit) return fail(`${what} is too long`);
  return v;
}
const optionalText = (v: unknown, what: string, limit?: number) => (v === undefined ? undefined : text(v, what, limit));
function list(v: unknown, what: string, limit: number): unknown[] {
  if (!Array.isArray(v)) return fail(`${what} is not a list`);
  if (v.length > limit) return fail(`${what} has too many items`);
  return v;
}
const texts = (v: unknown, what: string, limit: number, length?: number) => list(v, what, limit).map((item) => text(item, what, length));
function line(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > 10_000_000) return fail(`${what} is not a line`);
  return v;
}
const optionalLine = (v: unknown, what: string) => (v === undefined ? undefined : line(v, what));
function oneOf<T extends string>(v: unknown, values: readonly T[], what: string): T {
  return (values as readonly unknown[]).includes(v) ? (v as T) : fail(`${what} is unknown`);
}
const defined = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

/** Limits of a report in a snapshot: far beyond any migration's, so anything near them is malformed. */
const LIMITS = { lines: 2000, tables: 500, rows: 2000, edges: 2000, values: 2000, name: 1000, label: 4000 } as const;

const TABLE_CHANGES = ['added', 'removed', 'changed', 'renamed', 'same'] as const;
const VALUE_CHANGES = ['added', 'removed', 'renamed', 'same'] as const;
const FIELDS = ['type', 'nullability', 'default', 'generated', 'identity'] as const;
const OBJECT_KINDS = ['primary', 'unique', 'check', 'foreign', 'exclude', 'index'] as const;
const RULES: readonly RiskRule[] = [
  'drop-table',
  'drop-column',
  'add-column-not-null',
  'add-column-volatile-default',
  'alter-column-type',
  'set-not-null',
  'index-blocks-writes',
  'concurrent-index-in-transaction',
  'constraint-validates',
  'rename',
  'enum-value-in-transaction',
  'unbatched-update',
];
const OPERATIONS: readonly NonSchemaOperation['kind'][] = [
  'function',
  'procedure',
  'do',
  'update',
  'insert',
  'delete',
  'merge',
  'copy',
  'comment',
  'grant',
  'view',
  'trigger',
  'sequence',
  'extension',
  'call',
  'other',
];

function field(v: unknown): FieldChange {
  const value = object(v, 'column change');
  return defined({
    field: oneOf(value.field, FIELDS, 'column change field'),
    before: optionalText(value.before, 'column change before', LIMITS.label),
    after: optionalText(value.after, 'column change after', LIMITS.label),
  });
}

function column(v: unknown): SchemaColumnRow {
  const value = object(v, 'column');
  if (value.kind !== 'column') fail('column kind is unknown');
  const references = value.references === undefined ? undefined : object(value.references, 'column reference');
  return defined({
    kind: 'column' as const,
    name: text(value.name, 'column name', LIMITS.name),
    previousName: optionalText(value.previousName, 'column name', LIMITS.name),
    change: oneOf(value.change, TABLE_CHANGES, 'column change'),
    type: text(value.type, 'column type', LIMITS.name),
    notNull: value.notNull === true,
    default: optionalText(value.default, 'column default', LIMITS.label),
    generated: optionalText(value.generated, 'column generated', LIMITS.label),
    identity: value.identity === undefined ? undefined : oneOf(value.identity, ['always', 'by default'] as const, 'column identity'),
    primaryKey: value.primaryKey === true ? true : undefined,
    fields: value.fields === undefined ? undefined : list(value.fields, 'column changes', FIELDS.length).map(field),
    references: references && {
      table: text(references.table, 'referenced table', LIMITS.name),
      columns: texts(references.columns, 'referenced columns', LIMITS.rows, LIMITS.name),
    },
    line: optionalLine(value.line, 'column line'),
  });
}

function schemaObject(v: unknown): SchemaObjectRow {
  const value = object(v, 'schema object');
  return defined({
    kind: oneOf(value.kind, OBJECT_KINDS, 'schema object kind'),
    name: text(value.name, 'schema object name', LIMITS.name),
    previousName: optionalText(value.previousName, 'schema object name', LIMITS.name),
    change: oneOf(value.change, TABLE_CHANGES, 'schema object change'),
    label: text(value.label, 'schema object', LIMITS.label),
    previousLabel: optionalText(value.previousLabel, 'schema object', LIMITS.label),
    references: optionalText(value.references, 'schema object reference', LIMITS.name),
    flags: value.flags === undefined ? undefined : texts(value.flags, 'schema object flags', 20, 100),
    line: optionalLine(value.line, 'schema object line'),
  });
}

function table(v: unknown): SchemaTableCard {
  const value = object(v, 'table');
  const partitionOf = value.partitionOf === undefined ? undefined : object(value.partitionOf, 'partition');
  return defined({
    key: text(value.key, 'table key', LIMITS.name),
    schema: text(value.schema, 'table schema', LIMITS.name),
    name: text(value.name, 'table name', LIMITS.name),
    previousKey: optionalText(value.previousKey, 'table key', LIMITS.name),
    change: oneOf(value.change, TABLE_CHANGES, 'table change'),
    known: oneOf(value.known, ['full', 'partial'] as const, 'table state'),
    columns: list(value.columns, 'table columns', LIMITS.rows).map(column),
    objects: list(value.objects, 'table objects', LIMITS.rows).map(schemaObject),
    partitionBy: optionalText(value.partitionBy, 'partitioning', LIMITS.label),
    partitionOf: partitionOf && {
      parent: text(partitionOf.parent, 'partition parent', LIMITS.name),
      bound: text(partitionOf.bound, 'partition bound', LIMITS.label),
    },
    partitionChange: optionalText(value.partitionChange, 'partition change', LIMITS.label),
    uncertain: value.uncertain === undefined ? undefined : texts(value.uncertain, 'table notes', 100, LIMITS.label),
    line: optionalLine(value.line, 'table line'),
  });
}

function contextTable(v: unknown): SchemaContextTable {
  const value = object(v, 'related table');
  return defined({
    key: text(value.key, 'table key', LIMITS.name),
    schema: text(value.schema, 'table schema', LIMITS.name),
    name: text(value.name, 'table name', LIMITS.name),
    columns: list(value.columns, 'related columns', LIMITS.rows).map((c) => {
      const columnValue = object(c, 'related column');
      return defined({ name: text(columnValue.name, 'column name', LIMITS.name), type: optionalText(columnValue.type, 'column type', LIMITS.name) });
    }),
    role: oneOf(value.role, ['referenced', 'referencing'] as const, 'related table role'),
    unknown: value.unknown === true ? true : undefined,
  });
}

function edge(v: unknown): SchemaEdge {
  const value = object(v, 'foreign key');
  return defined({
    from: text(value.from, 'foreign key table', LIMITS.name),
    fromColumns: texts(value.fromColumns, 'foreign key columns', LIMITS.rows, LIMITS.name),
    to: text(value.to, 'foreign key table', LIMITS.name),
    toColumns: texts(value.toColumns, 'foreign key columns', LIMITS.rows, LIMITS.name),
    change: oneOf(value.change, ['added', 'removed', 'same'] as const, 'foreign key change'),
    name: optionalText(value.name, 'foreign key name', LIMITS.name),
  });
}

function enumChange(v: unknown): SchemaEnumChange {
  const value = object(v, 'enum');
  return defined({
    key: text(value.key, 'enum key', LIMITS.name),
    change: oneOf(value.change, TABLE_CHANGES, 'enum change'),
    previousKey: optionalText(value.previousKey, 'enum key', LIMITS.name),
    values: list(value.values, 'enum values', LIMITS.values).map((item) => {
      const entry = object(item, 'enum value');
      return defined({
        value: text(entry.value, 'enum value', LIMITS.name),
        change: oneOf(entry.change, VALUE_CHANGES, 'enum value change'),
        previous: optionalText(entry.previous, 'enum value', LIMITS.name),
      });
    }),
    line: optionalLine(value.line, 'enum line'),
  });
}

function risk(v: unknown): RiskNote {
  const value = object(v, 'risk note');
  // A model's engine note is never in a snapshot: code did not check it.
  if (value.source !== undefined) fail('risk note is not from code');
  return defined({
    rule: oneOf(value.rule, RULES, 'risk rule'),
    severity: oneOf(value.severity, ['warning', 'note'] as const, 'risk severity'),
    message: text(value.message, 'risk note', LIMITS.label),
    line: line(value.line, 'risk line'),
    table: optionalText(value.table, 'risk table', LIMITS.name),
  });
}

function operation(v: unknown): NonSchemaOperation {
  const value = object(v, 'statement');
  return defined({
    kind: oneOf(value.kind, OPERATIONS, 'statement kind'),
    label: text(value.label, 'statement', LIMITS.label),
    target: optionalText(value.target, 'statement target', LIMITS.name),
    line: line(value.line, 'statement line'),
  });
}

function report(v: unknown): MigrationReport {
  const value = object(v, 'schema report');
  // Waiting on a retry or on the reader's go-ahead: never exported.
  if (value.retryable !== undefined || value.needsModel !== undefined) fail('schema report is not final');
  const dialect = value.dialect === undefined ? undefined : object(value.dialect, 'dialect');
  const built: MigrationReport = defined({
    path: text(value.path, 'migration path', 1000),
    dialect: dialect && {
      dialect: oneOf(dialect.dialect, ['postgres', 'mysql', 'sqlite', 'sqlserver', 'unknown'] as const, 'dialect'),
      confidence: oneOf(dialect.confidence, ['high', 'medium', 'low'] as const, 'dialect confidence'),
      signals: texts(dialect.signals, 'dialect signals', 50, 300),
    },
    unsupported: optionalText(value.unsupported, 'schema note', LIMITS.label),
    status: oneOf(value.status, ['added', 'modified', 'removed', 'renamed'] as const, 'migration status'),
    summary: texts(value.summary, 'schema summary', LIMITS.lines, LIMITS.label),
    risks: list(value.risks, 'risk notes', LIMITS.lines).map(risk),
    tables: list(value.tables, 'tables', LIMITS.tables).map(table),
    context: list(value.context, 'related tables', LIMITS.tables).map(contextTable),
    edges: list(value.edges, 'foreign keys', LIMITS.edges).map(edge),
    enums: list(value.enums, 'enums', LIMITS.tables).map(enumChange),
    operations: list(value.operations, 'statements', LIMITS.lines).map(operation),
    notes: texts(value.notes, 'schema notes', LIMITS.lines, LIMITS.label),
    parseErrors: list(value.parseErrors, 'parse errors', LIMITS.lines).map((e) => {
      const error = object(e, 'parse error');
      return { line: line(error.line, 'parse error line'), message: text(error.message, 'parse error', LIMITS.label) };
    }),
    unverified:
      value.unverified === undefined
        ? undefined
        : list(value.unverified, 'unverified statements', LIMITS.lines).map((u) => {
            const item = object(u, 'unverified statement');
            return defined({
              line: line(item.line, 'unverified line'),
              endLine: optionalLine(item.endLine, 'unverified line'),
              reason: text(item.reason, 'unverified reason', LIMITS.label),
            });
          }),
    reader: value.reader === undefined ? undefined : oneOf(value.reader, ['postgres', 'model'] as const, 'schema reader'),
  });
  // A report the card would show nothing for is not one the export made.
  if (!built.unsupported && !hasSchemaContent(built) && !built.notes.length) fail('schema report shows nothing');
  return built;
}

/** Reports read from a snapshot, rebuilt from their known fields. Throws on anything malformed. */
export function validateSnapshotSchema(reports: readonly unknown[]): MigrationReport[] {
  return reports.map(report);
}

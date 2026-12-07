/**
 * The shared schema model (no database specifics): replays neutral operations (lib/schema-ops.ts) into an in-memory
 * schema, diffs the state before and after a migration into table cards with foreign key context, writes the change
 * summary, and runs the generic risk rules. A dialect's own rules plug in as functions. Pure.
 *
 * Identity: every table, column, constraint, index and type gets an id when created, kept through renames, so a rename
 * is known, never guessed from names. Replaying the same prior state twice (a modified migration's old and new
 * versions) gives each run its own id prefix; the diff pairs what both runs created by name.
 */
import type {
  FieldChange,
  MigrationReport,
  NonSchemaOperation,
  RiskNote,
  SchemaColumnRow,
  SchemaContextTable,
  SchemaEdge,
  SchemaEnumChange,
  SchemaObjectRow,
  SchemaTableCard,
} from './schema-diff';
import { compareMigrationNames } from './schema-diff';
import type { ColumnSpec, ConstraintSpec, MigrationOps, RiskRuleFn, SchemaOp } from './schema-ops';

// ── State ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ColumnState extends Omit<ColumnSpec, 'references' | 'primaryKey' | 'unique'> {
  id: string;
}
export interface ConstraintState extends ConstraintSpec {
  id: string;
  name: string;
}
export interface TableState {
  id: string;
  key: string;
  columns: ColumnState[];
  constraints: ConstraintState[];
  partitionBy?: string;
  partitionOf?: { parent: string; bound: string };
  /** Every column is known: the table was created in a replayed migration. */
  known: boolean;
  uncertain: string[];
}
export interface IndexState {
  id: string;
  /** `schema.name` (the table's schema) or `name`. */
  key: string;
  name: string;
  table: string;
  columns: string[];
  unique: boolean;
  method?: string;
  where?: string;
  flags?: string[];
}
export interface TypeState {
  id: string;
  key: string;
  values: string[];
}
export interface SchemaState {
  tables: Map<string, TableState>;
  indexes: Map<string, IndexState>;
  types: Map<string, TypeState>;
  /** Uncertainty about the whole state: "dynamic SQL in a.sql line 4". */
  uncertain: string[];
  /** The id prefix of this replay run, and its counter. */
  prefix: string;
  next: number;
}

export const emptyState = (prefix = 'p'): SchemaState => ({
  tables: new Map(),
  indexes: new Map(),
  types: new Map(),
  uncertain: [],
  prefix,
  next: 0,
});

export function cloneState(state: SchemaState, prefix = state.prefix): SchemaState {
  return {
    tables: new Map([...state.tables].map(([key, table]) => [key, structuredClone(table)])),
    indexes: new Map([...state.indexes].map(([key, index]) => [key, structuredClone(index)])),
    types: new Map([...state.types].map(([key, type]) => [key, structuredClone(type)])),
    uncertain: [...state.uncertain],
    prefix,
    next: prefix === state.prefix ? state.next : 0,
  };
}

const newId = (state: SchemaState) => `${state.prefix}${state.next++}`;
const schemaOf = (key: string) => (key.includes('.') ? key.slice(0, key.lastIndexOf('.')) : '');
const nameOf = (key: string) => key.slice(key.lastIndexOf('.') + 1);
const withSchema = (schema: string, name: string) => (schema ? `${schema}.${name}` : name);
/** A key as shown: without Postgres's default `public.` schema. */
export const displayKey = (key: string) => (key.startsWith('public.') ? key.slice(7) : key);

/** Where an object was touched: object id to the first line, for click-to-code. */
export type Trace = Map<string, number>;

interface ApplyContext {
  /** The file's name, for uncertainty notes. */
  file: string;
  trace?: Trace;
}

const touch = (ctx: ApplyContext, id: string, line: number) => {
  if (ctx.trace && !ctx.trace.has(id)) ctx.trace.set(id, line);
};

/** The table, or a partly known one for a table no replayed migration created (its earlier columns unknown). */
function tableFor(state: SchemaState, key: string): TableState {
  let table = state.tables.get(key);
  if (!table) {
    table = { id: newId(state), key, columns: [], constraints: [], known: false, uncertain: [] };
    state.tables.set(key, table);
  }
  return table;
}

function columnFor(state: SchemaState, table: TableState, name: string): ColumnState {
  let column = table.columns.find((c) => c.name === name);
  if (!column) {
    // A column of a partly known table, first seen here: its type is unknown.
    column = { id: newId(state), name, type: '' };
    table.columns.push(column);
  }
  return column;
}

function constraintName(table: string, spec: ConstraintSpec) {
  if (spec.name) return spec.name;
  const base = nameOf(table);
  const cols = spec.columns.join('_');
  if (spec.kind === 'primary') return `${base}_pkey`;
  if (spec.kind === 'unique') return `${base}_${cols}_key`;
  if (spec.kind === 'foreign') return `${base}_${cols}_fkey`;
  if (spec.kind === 'exclude') return `${base}_${cols || 'excl'}_excl`;
  return `${base}_${cols ? `${cols}_` : ''}check`;
}

function addConstraint(state: SchemaState, table: TableState, spec: ConstraintSpec, ctx: ApplyContext, line: number) {
  const name = constraintName(table.key, spec);
  const existing = table.constraints.findIndex((c) => c.name === name);
  const constraint: ConstraintState = { ...spec, name, id: existing >= 0 ? table.constraints[existing].id : newId(state) };
  if (existing >= 0) table.constraints[existing] = constraint;
  else table.constraints.push(constraint);
  touch(ctx, constraint.id, line);
  if (spec.kind === 'primary')
    for (const name of spec.columns) {
      const column = table.columns.find((c) => c.name === name);
      if (column) column.notNull = true;
    }
}

function addColumn(state: SchemaState, table: TableState, spec: ColumnSpec, ctx: ApplyContext, line: number) {
  const { references, primaryKey, unique, ...rest } = spec;
  const column: ColumnState = { ...rest, id: newId(state), ...(primaryKey ? { notNull: true } : {}) };
  table.columns.push(column);
  touch(ctx, column.id, line);
  if (primaryKey) addConstraint(state, table, { kind: 'primary', columns: [spec.name] }, ctx, line);
  if (unique) addConstraint(state, table, { kind: 'unique', columns: [spec.name] }, ctx, line);
  if (references)
    addConstraint(
      state,
      table,
      { kind: 'foreign', name: references.name, columns: [spec.name], references: { table: references.table, columns: references.columns } },
      ctx,
      line
    );
}

function dropTable(state: SchemaState, key: string, cascade: boolean) {
  state.tables.delete(key);
  for (const [indexKey, index] of state.indexes) if (index.table === key) state.indexes.delete(indexKey);
  if (cascade)
    for (const table of state.tables.values())
      table.constraints = table.constraints.filter((c) => c.references?.table !== key);
  for (const table of state.tables.values()) if (table.partitionOf?.parent === key) table.partitionOf = undefined;
}

function renameTable(state: SchemaState, from: string, to: string) {
  const table = state.tables.get(from);
  if (!table) return;
  state.tables.delete(from);
  table.key = to;
  state.tables.set(to, table);
  for (const index of state.indexes.values()) if (index.table === from) index.table = to;
  for (const other of state.tables.values()) {
    for (const c of other.constraints) if (c.references?.table === from) c.references.table = to;
    if (other.partitionOf?.parent === from) other.partitionOf.parent = to;
  }
}

/** Replays one operation. Never throws: what the state cannot hold becomes a partly known table. */
export function applyOp(state: SchemaState, input: SchemaOp, ctx: ApplyContext) {
  // State keeps no reference into the operation: a cached file's operations replay the same way every time.
  const op = structuredClone(input);
  const line = op.line;
  switch (op.op) {
    case 'create-table': {
      // IF NOT EXISTS does nothing to a table that exists, known or partly known.
      if (op.ifNotExists && state.tables.has(op.table)) return;
      const previous = state.tables.get(op.table);
      const table: TableState = {
        id: newId(state),
        key: op.table,
        columns: [],
        constraints: [],
        known: !op.columnsUnknown,
        uncertain: [],
        ...(op.partitionBy ? { partitionBy: op.partitionBy } : {}),
        ...(op.partitionOf ? { partitionOf: op.partitionOf } : {}),
      };
      if (previous) dropTable(state, op.table, false);
      state.tables.set(op.table, table);
      touch(ctx, table.id, line);
      // A partition or child copies its parent's columns; an unknown parent leaves the columns unknown.
      for (const source of [...(op.partitionOf ? [op.partitionOf.parent] : []), ...(op.copiesFrom ?? [])]) {
        const parent = state.tables.get(source);
        if (!parent?.known) table.known = false;
        for (const column of parent?.columns ?? [])
          if (!table.columns.some((c) => c.name === column.name)) table.columns.push({ ...structuredClone(column), id: newId(state) });
      }
      for (const column of op.columns) {
        const inherited = table.columns.findIndex((c) => c.name === column.name);
        if (inherited >= 0) table.columns.splice(inherited, 1);
        addColumn(state, table, column, ctx, line);
      }
      for (const constraint of op.constraints ?? []) addConstraint(state, table, constraint, ctx, line);
      return;
    }
    case 'drop-table': {
      const table = state.tables.get(op.table);
      if (table) touch(ctx, table.id, line);
      dropTable(state, op.table, !!op.cascade);
      return;
    }
    case 'rename-table': {
      const target = state.tables.get(op.to);
      const source = state.tables.get(op.table);
      // A name already taken: Postgres would refuse, unless the source is one replay never saw. Either way the target's
      // state can't be known from here, and it is never overwritten by an unknown table.
      if (target && target !== source && (!source || !source.known)) {
        touch(ctx, target.id, line);
        const where = `renamed onto from ${op.table.slice(op.table.lastIndexOf('.') + 1)}, a table replay never saw (${ctx.file} line ${line})`;
        if (!target.uncertain.includes(where)) target.uncertain.push(where);
        if (source && !source.columns.length && !source.constraints.length) state.tables.delete(op.table);
        return;
      }
      const table = tableFor(state, op.table);
      touch(ctx, table.id, line);
      renameTable(state, op.table, op.to);
      return;
    }
    case 'add-column': {
      const table = tableFor(state, op.table);
      touch(ctx, table.id, line);
      if (op.ifNotExists && table.columns.some((c) => c.name === op.column.name)) return;
      table.columns = table.columns.filter((c) => c.name !== op.column.name);
      addColumn(state, table, op.column, ctx, line);
      return;
    }
    case 'drop-column': {
      const table = tableFor(state, op.table);
      touch(ctx, table.id, line);
      const column = table.columns.find((c) => c.name === op.column);
      if (column) touch(ctx, column.id, line);
      table.columns = table.columns.filter((c) => c.name !== op.column);
      // Postgres and most engines drop the constraints and indexes on a dropped column.
      table.constraints = table.constraints.filter((c) => !c.columns.includes(op.column));
      for (const [key, index] of state.indexes)
        if (index.table === table.key && index.columns.includes(op.column)) state.indexes.delete(key);
      return;
    }
    case 'rename-column': {
      const table = tableFor(state, op.table);
      touch(ctx, table.id, line);
      const column = columnFor(state, table, op.column);
      touch(ctx, column.id, line);
      column.name = op.to;
      for (const c of table.constraints) c.columns = c.columns.map((name) => (name === op.column ? op.to : name));
      for (const other of state.tables.values())
        for (const c of other.constraints)
          if (c.references?.table === table.key)
            c.references.columns = c.references.columns.map((name) => (name === op.column ? op.to : name));
      for (const index of state.indexes.values())
        if (index.table === table.key) index.columns = index.columns.map((name) => (name === op.column ? op.to : name));
      return;
    }
    case 'alter-column': {
      const table = tableFor(state, op.table);
      touch(ctx, table.id, line);
      const column = columnFor(state, table, op.column);
      touch(ctx, column.id, line);
      if (op.type !== undefined) column.type = op.type;
      if (op.notNull !== undefined) column.notNull = op.notNull;
      if (op.default === null) delete column.default;
      else if (op.default !== undefined) column.default = op.default;
      if (op.generated === null) delete column.generated;
      if (op.identity === null) delete column.identity;
      else if (op.identity) {
        column.identity = op.identity;
        column.notNull = true;
      }
      return;
    }
    case 'add-constraint': {
      const table = tableFor(state, op.table);
      touch(ctx, table.id, line);
      addConstraint(state, table, op.constraint, ctx, line);
      return;
    }
    case 'drop-constraint': {
      const table = tableFor(state, op.table);
      touch(ctx, table.id, line);
      const constraint = table.constraints.find((c) => c.name === op.name);
      if (constraint) touch(ctx, constraint.id, line);
      table.constraints = table.constraints.filter((c) => c.name !== op.name);
      return;
    }
    case 'rename-constraint': {
      const table = tableFor(state, op.table);
      const constraint = table.constraints.find((c) => c.name === op.name);
      touch(ctx, table.id, line);
      if (!constraint) return;
      touch(ctx, constraint.id, line);
      constraint.name = op.to;
      return;
    }
    case 'validate-constraint': {
      const table = tableFor(state, op.table);
      const constraint = table.constraints.find((c) => c.name === op.name);
      touch(ctx, table.id, line);
      if (!constraint) return;
      touch(ctx, constraint.id, line);
      constraint.flags = constraint.flags?.filter((flag) => flag !== 'NOT VALID');
      if (!constraint.flags?.length) delete constraint.flags;
      return;
    }
    case 'create-index': {
      const key = withSchema(schemaOf(op.index.table), op.index.name);
      if (op.ifNotExists && state.indexes.has(key)) return;
      const table = tableFor(state, op.index.table);
      touch(ctx, table.id, line);
      const index: IndexState = {
        id: newId(state),
        key,
        name: op.index.name,
        table: op.index.table,
        columns: op.index.columns,
        unique: !!op.index.unique,
        ...(op.index.method ? { method: op.index.method } : {}),
        ...(op.index.where ? { where: op.index.where } : {}),
        ...(op.index.flags?.length ? { flags: op.index.flags } : {}),
      };
      state.indexes.set(key, index);
      touch(ctx, index.id, line);
      return;
    }
    case 'drop-index': {
      const index = findIndex(state, op.index);
      if (!index) return;
      const table = state.tables.get(index.table);
      if (table) touch(ctx, table.id, line);
      touch(ctx, index.id, line);
      state.indexes.delete(index.key);
      return;
    }
    case 'rename-index': {
      const index = findIndex(state, op.index);
      if (index) {
        touch(ctx, index.id, line);
        const table = state.tables.get(index.table);
        if (table) touch(ctx, table.id, line);
        state.indexes.delete(index.key);
        index.name = op.to;
        index.key = withSchema(schemaOf(index.key), op.to);
        state.indexes.set(index.key, index);
        return;
      }
      // ALTER INDEX … RENAME also renames a constraint's index, and with it the constraint.
      for (const table of state.tables.values()) {
        const constraint = table.constraints.find((c) => c.name === nameOf(op.index));
        if (constraint && (!schemaOf(op.index) || schemaOf(op.index) === schemaOf(table.key))) {
          touch(ctx, table.id, line);
          touch(ctx, constraint.id, line);
          constraint.name = op.to;
          return;
        }
      }
      return;
    }
    case 'attach-partition': {
      const parent = tableFor(state, op.table);
      const child = tableFor(state, op.child);
      touch(ctx, parent.id, line);
      touch(ctx, child.id, line);
      child.partitionOf = { parent: op.table, bound: op.bound };
      return;
    }
    case 'detach-partition': {
      const parent = tableFor(state, op.table);
      const child = tableFor(state, op.child);
      touch(ctx, parent.id, line);
      touch(ctx, child.id, line);
      delete child.partitionOf;
      return;
    }
    case 'create-enum': {
      const type: TypeState = { id: newId(state), key: op.type, values: [...op.values] };
      state.types.set(op.type, type);
      touch(ctx, type.id, line);
      return;
    }
    case 'add-enum-value': {
      let type = state.types.get(op.type);
      if (!type) {
        type = { id: newId(state), key: op.type, values: [] };
        state.types.set(op.type, type);
      }
      touch(ctx, type.id, line);
      if (type.values.includes(op.value)) return;
      const anchor = op.before ?? op.after;
      const at = anchor ? type.values.indexOf(anchor) : -1;
      if (at < 0) type.values.push(op.value);
      else type.values.splice(op.before ? at : at + 1, 0, op.value);
      return;
    }
    case 'rename-enum-value': {
      const type = state.types.get(op.type);
      if (!type) return;
      touch(ctx, type.id, line);
      type.values = type.values.map((value) => (value === op.from ? op.to : value));
      return;
    }
    case 'rename-type': {
      const type = state.types.get(op.type);
      if (!type) return;
      touch(ctx, type.id, line);
      state.types.delete(op.type);
      type.key = op.to;
      state.types.set(op.to, type);
      return;
    }
    case 'drop-type': {
      const type = state.types.get(op.type);
      if (type) touch(ctx, type.id, line);
      state.types.delete(op.type);
      return;
    }
    case 'uncertain': {
      if (!op.tables.length) {
        state.uncertain.push(`${ctx.file} line ${line}: ${op.reason}`);
        return;
      }
      const where = `${op.reason} (${ctx.file} line ${line})`;
      for (const key of op.tables) {
        const table = tableFor(state, key);
        touch(ctx, table.id, line);
        if (!table.uncertain.includes(where)) table.uncertain.push(where);
      }
      return;
    }
    case 'transaction':
    case 'run':
      return;
  }
}

function findIndex(state: SchemaState, key: string): IndexState | undefined {
  const direct = state.indexes.get(key);
  if (direct) return direct;
  if (key.includes('.')) return undefined;
  return [...state.indexes.values()].find((index) => index.name === key);
}

// ── Risk rules ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RiskContext {
  /** The state before this operation. */
  state: SchemaState;
  /** Whether the table existed before this file: in the prior state, or at least not created earlier in this file. */
  existing(table: string): boolean;
  /** Whether this column was added earlier in this file. */
  addedHere(table: string, column: string): boolean;
  column(table: string, column: string): ColumnState | undefined;
  /** Inside an explicit transaction block in this file. */
  inTransaction: boolean;
}

const code = (text: string) => `\`${text}\``;
const columnKey = (table: string, column: string) => `${displayKey(table)}.${column}`;

/** Type text as a family and size, for narrowing checks: `varchar(20)` is `{ base: 'varchar', size: [20] }`. */
export function typeShape(type: string): { base: string; size: number[]; array: boolean } {
  const array = /\[\]$/.test(type.trim());
  const text = type
    .trim()
    .replace(/\[\]$/, '')
    .toLowerCase();
  const match = /^([a-z_][\w .]*?)\s*(?:\(([^)]*)\))?$/.exec(text);
  const base = (match?.[1] ?? text)
    .replace(/^character varying$/, 'varchar')
    .replace(/^character$/, 'char')
    .replace(/^int$|^int4$/, 'integer')
    .replace(/^int8$/, 'bigint')
    .replace(/^int2$/, 'smallint')
    .replace(/^decimal$/, 'numeric')
    .replace(/^float8$/, 'double precision')
    .replace(/^float4$/, 'real')
    .replace(/^bool$/, 'boolean');
  const size = (match?.[2] ?? '')
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  return { base, size, array };
}

const INTEGER_WIDTH: Record<string, number> = { tinyint: 1, smallint: 2, mediumint: 3, integer: 4, bigint: 8 };
const FLOAT_WIDTH: Record<string, number> = { real: 4, 'double precision': 8 };
const TEXTUAL = new Set(['text', 'varchar', 'char', 'nvarchar', 'nchar', 'longtext', 'mediumtext', 'tinytext', 'clob']);

/** Whether changing `from` to `to` can lose or reject values: a smaller size or a narrower family. */
export function narrows(from: string, to: string): boolean {
  if (!from || !to) return false;
  const a = typeShape(from);
  const b = typeShape(to);
  if (a.array !== b.array) return false;
  if (a.base in INTEGER_WIDTH && b.base in INTEGER_WIDTH) return INTEGER_WIDTH[b.base] < INTEGER_WIDTH[a.base];
  if (a.base in FLOAT_WIDTH && b.base in FLOAT_WIDTH) return FLOAT_WIDTH[b.base] < FLOAT_WIDTH[a.base];
  if (a.base === 'numeric' && b.base === 'numeric') {
    if (!b.size.length) return false;
    if (!a.size.length) return true;
    const [ap, as = 0] = a.size;
    const [bp, bs = 0] = b.size;
    return bs < as || bp - bs < ap - as;
  }
  if (TEXTUAL.has(a.base) && TEXTUAL.has(b.base)) {
    const unbounded = (shape: typeof a) => !shape.size.length || ['text', 'longtext', 'clob'].includes(shape.base);
    if (unbounded(b)) return false;
    if (unbounded(a)) return true;
    return b.size[0] < a.size[0];
  }
  if (a.base in INTEGER_WIDTH && (b.base === 'numeric' || b.base in FLOAT_WIDTH)) return false;
  if ((a.base === 'numeric' || a.base in FLOAT_WIDTH) && b.base in INTEGER_WIDTH) return true;
  if ((a.base === 'timestamptz' || a.base === 'timestamp' || a.base === 'datetime') && b.base === 'date') return true;
  if (TEXTUAL.has(a.base) && !TEXTUAL.has(b.base) && b.base !== 'json' && b.base !== 'jsonb') return true;
  return false;
}

/** The rules every dialect shares: lost data, broken names, failing NOT NULL, narrowing, whole-table updates. */
export const GENERIC_RULES: RiskRuleFn[] = [
  (op, ctx) => {
    if (op.op !== 'drop-table' || !ctx.existing(op.table)) return;
    return { rule: 'drop-table', severity: 'warning', message: `Drops ${code(displayKey(op.table))}: its data is lost.`, line: op.line, table: op.table };
  },
  (op, ctx) => {
    if (op.op !== 'drop-column' || !ctx.existing(op.table) || ctx.addedHere(op.table, op.column)) return;
    return {
      rule: 'drop-column',
      severity: 'warning',
      message: `Drops ${code(columnKey(op.table, op.column))}: its data is lost.`,
      line: op.line,
      table: op.table,
    };
  },
  (op, ctx) => {
    if (op.op !== 'add-column' || !ctx.existing(op.table)) return;
    const c = op.column;
    if (!(c.notNull || c.primaryKey) || c.default !== undefined || c.generated || c.identity) return;
    if (op.ifNotExists && ctx.column(op.table, c.name)) return;
    return {
      rule: 'add-column-not-null',
      severity: 'warning',
      message: `Adds ${code(columnKey(op.table, c.name))} NOT NULL with no default: fails if ${code(displayKey(op.table))} has rows.`,
      line: op.line,
      table: op.table,
    };
  },
  (op, ctx) => {
    if (op.op !== 'alter-column' || op.type === undefined || !ctx.existing(op.table) || ctx.addedHere(op.table, op.column)) return;
    const before = ctx.column(op.table, op.column)?.type;
    if (!before || !narrows(before, op.type)) return;
    return {
      rule: 'alter-column-type',
      severity: 'warning',
      message: `Narrows ${code(columnKey(op.table, op.column))} from ${code(before)} to ${code(op.type)}: fails if a value doesn't fit.`,
      line: op.line,
      table: op.table,
    };
  },
  (op, ctx) => {
    if ((op.op !== 'rename-table' && op.op !== 'rename-column') || !ctx.existing(op.table)) return;
    if (op.op === 'rename-column' && ctx.addedHere(op.table, op.column)) return;
    const old = op.op === 'rename-table' ? displayKey(op.table) : columnKey(op.table, op.column);
    const now = op.op === 'rename-table' ? displayKey(op.to) : op.to;
    return {
      rule: 'rename',
      severity: 'warning',
      message: `Renames ${code(old)} to ${code(now)}: code that still uses the old name breaks.`,
      line: op.line,
      table: op.table,
    };
  },
  (op, ctx) => {
    if (op.op !== 'run' || op.operation.kind !== 'update' || !op.operation.wholeTable || !op.operation.target) return;
    if (!ctx.existing(op.operation.target)) return;
    return {
      rule: 'unbatched-update',
      severity: 'warning',
      message: `Updates every row of ${code(displayKey(op.operation.target))} in one statement: long locks and bloat on a big table. Batch it.`,
      line: op.line,
      table: op.operation.target,
    };
  },
];

/** Runs the rules over one file's operations, each against the state before it. Applies the operations to `state`. */
export function replayWithRisks(
  state: SchemaState,
  file: MigrationOps,
  rules: readonly RiskRuleFn[],
  trace?: Trace
): RiskNote[] {
  const createdIds = new Set<string>();
  const addedColumnIds = new Set<string>();
  let inTransaction = false;
  const notes: RiskNote[] = [];
  const ctx: RiskContext = {
    state,
    existing: (key) => {
      const table = state.tables.get(key);
      return !table || !createdIds.has(table.id);
    },
    addedHere: (key, column) => {
      const found = state.tables.get(key)?.columns.find((c) => c.name === column);
      return !!found && addedColumnIds.has(found.id);
    },
    column: (key, column) => state.tables.get(key)?.columns.find((c) => c.name === column),
    get inTransaction() {
      return inTransaction;
    },
  };
  const fileName = file.path.slice(file.path.lastIndexOf('/') + 1);
  for (const op of file.ops) {
    for (const rule of rules) {
      const found = rule(op, ctx);
      if (found) notes.push(...(Array.isArray(found) ? found : [found]));
    }
    if (op.op === 'transaction') inTransaction = op.state === 'begin';
    const before = new Set(state.tables.values());
    const beforeColumns = new Set([...state.tables.values()].flatMap((t) => t.columns.map((c) => c.id)));
    applyOp(state, op, { file: fileName, trace });
    if (op.op === 'create-table') {
      const created = state.tables.get(op.table);
      if (created && !before.has(created)) createdIds.add(created.id);
    }
    if (op.op === 'add-column' || op.op === 'create-table')
      for (const table of state.tables.values())
        for (const column of table.columns) if (!beforeColumns.has(column.id)) addedColumnIds.add(column.id);
  }
  return notes;
}

// ── Diff ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const columnFields = (column: ColumnState): Record<FieldChange['field'], string | undefined> => ({
  type: column.type || undefined,
  nullability: column.notNull ? 'NOT NULL' : 'NULL',
  default: column.default,
  generated: column.generated,
  identity: column.identity ? `GENERATED ${column.identity.toUpperCase()} AS IDENTITY` : undefined,
});

function fieldChanges(before: ColumnState, after: ColumnState): FieldChange[] {
  const a = columnFields(before);
  const b = columnFields(after);
  const out: FieldChange[] = [];
  for (const field of ['type', 'nullability', 'default', 'generated', 'identity'] as const) {
    // An unknown type before (a partly known table) is not a change.
    // An unknown type before (a column of a partly known table) changes only when the migration sets one.
    if (field === 'type' && !before.type) {
      if (after.type) out.push({ field, before: 'unknown', after: after.type });
      continue;
    }
    if (field === 'nullability' && !before.type && !before.notNull && !after.notNull) continue;
    if (a[field] !== b[field]) out.push({ field, ...(a[field] ? { before: a[field] } : {}), ...(b[field] ? { after: b[field] } : {}) });
  }
  return out;
}

/** Pairs items by id, then what both runs created, by name. */
function pair<T extends { id: string }>(before: readonly T[], after: readonly T[], name: (item: T) => string) {
  const pairs: [T | undefined, T | undefined][] = [];
  const unmatched = new Map(after.map((item) => [item.id, item]));
  const afterById = new Map(after.map((item) => [item.id, item]));
  const leftovers: T[] = [];
  for (const item of before) {
    const match = afterById.get(item.id);
    if (match) {
      pairs.push([item, match]);
      unmatched.delete(item.id);
    } else leftovers.push(item);
  }
  for (const item of leftovers) {
    const match = [...unmatched.values()].find((candidate) => name(candidate) === name(item));
    if (match) {
      pairs.push([item, match]);
      unmatched.delete(match.id);
    } else pairs.push([item, undefined]);
  }
  for (const item of unmatched.values()) pairs.push([undefined, item]);
  return pairs;
}

function constraintLabel(c: ConstraintState): string {
  const cols = `(${c.columns.join(', ')})`;
  if (c.kind === 'primary') return `PRIMARY KEY ${cols}`;
  if (c.kind === 'unique') return `UNIQUE ${cols}`;
  if (c.kind === 'check') return `CHECK (${c.expr ?? '…'})`;
  if (c.kind === 'exclude') return `EXCLUDE ${c.expr ?? cols}`;
  return `${cols} → ${displayKey(c.references?.table ?? '?')} (${c.references?.columns.join(', ') || '…'})`;
}

function indexLabel(index: IndexState): string {
  return `${index.unique ? 'UNIQUE ' : ''}${index.method ? `${index.method} ` : ''}(${index.columns.join(', ')})${index.where ? ` WHERE ${index.where}` : ''}`;
}

type Objectish = { id: string; name: string; row: Omit<SchemaObjectRow, 'change' | 'line'> };
const objectsOf = (state: SchemaState, table: TableState | undefined): Objectish[] =>
  table
    ? [
        ...table.constraints.map((c) => ({
          id: c.id,
          name: c.name,
          row: {
            kind: c.kind,
            name: c.name,
            label: constraintLabel(c),
            ...(c.references ? { references: c.references.table } : {}),
            ...(c.flags?.length ? { flags: c.flags } : {}),
          },
        })),
        ...[...state.indexes.values()]
          .filter((index) => index.table === table.key)
          .map((index) => ({
            id: index.id,
            name: index.name,
            row: { kind: 'index' as const, name: index.name, label: indexLabel(index), ...(index.flags?.length ? { flags: index.flags } : {}) },
          })),
      ]
    : [];

const singleColumnFk = (table: TableState | undefined, column: string) =>
  table?.constraints.find((c) => c.kind === 'foreign' && c.columns.length === 1 && c.columns[0] === column)?.references;
const inPrimaryKey = (table: TableState | undefined, column: string) =>
  !!table?.constraints.some((c) => c.kind === 'primary' && c.columns.includes(column));

function columnRow(
  before: ColumnState | undefined,
  after: ColumnState | undefined,
  tables: { before?: TableState; after?: TableState },
  line: number | undefined
): SchemaColumnRow | undefined {
  const shown = (after ?? before) as ColumnState;
  const table = after ? tables.after : tables.before;
  const references = singleColumnFk(table, shown.name);
  const base = {
    kind: 'column' as const,
    name: shown.name,
    type: shown.type,
    notNull: !!shown.notNull,
    ...(shown.default !== undefined ? { default: shown.default } : {}),
    ...(shown.generated ? { generated: shown.generated } : {}),
    ...(shown.identity ? { identity: shown.identity } : {}),
    ...(inPrimaryKey(table, shown.name) ? { primaryKey: true } : {}),
    ...(references ? { references: { table: references.table, columns: references.columns } } : {}),
    ...(line !== undefined ? { line } : {}),
  };
  if (!before) return { ...base, change: 'added' };
  if (!after) return { ...base, change: 'removed' };
  const fields = fieldChanges(before, after);
  if (before.name !== after.name)
    return { ...base, change: 'renamed', previousName: before.name, ...(fields.length ? { fields } : {}) };
  if (fields.length) return { ...base, change: 'changed', fields };
  return { ...base, change: 'same' };
}

function tableCard(
  before: { state: SchemaState; table?: TableState },
  after: { state: SchemaState; table?: TableState },
  trace: Trace,
  priorKnown: boolean,
  /** Placeholders for what one version changes and replay never saw: id to the name they had then. */
  seeded: ReadonlyMap<string, string> = new Map()
): SchemaTableCard {
  const tb = before.table;
  const ta = after.table;
  const shown = (ta ?? tb) as TableState;
  /** A table only one version's placeholder holds existed before, unknown: a change, never a new or dropped table. */
  const placeholder = (!tb && !!ta && seeded.has(ta.id)) || (!ta && !!tb && seeded.has(tb.id));
  const lineOf = (id: string | undefined) => (id === undefined ? undefined : trace.get(id));
  const columns = pair(tb?.columns ?? [], ta?.columns ?? [], (c) => c.name).flatMap(([b, a]) => {
    // A placeholder column existed before with an unknown type, under the name it was seeded with.
    const seededName = a && !b ? seeded.get(a.id) : undefined;
    const known = seededName !== undefined ? { id: a?.id ?? '', name: seededName, type: '' } : b;
    const row = columnRow(known, a, { before: tb, after: ta }, lineOf(a?.id ?? b?.id) ?? lineOf(b?.id));
    return row ? [row] : [];
  });
  const objects = pair(objectsOf(before.state, tb), objectsOf(after.state, ta), (o) => o.name).map(([b, a]): SchemaObjectRow => {
    const line = lineOf(a?.id) ?? lineOf(b?.id);
    const row = (a ?? b) as Objectish;
    const change: SchemaObjectRow['change'] = !b ? 'added' : !a ? 'removed' : b.name !== a.name ? 'renamed' : b.row.label !== a.row.label || JSON.stringify(b.row.flags) !== JSON.stringify(a.row.flags) ? 'changed' : 'same';
    return {
      ...row.row,
      change,
      ...(change === 'renamed' && b ? { previousName: b.name } : {}),
      ...(change === 'changed' && b ? { previousLabel: b.row.label } : {}),
      ...(line !== undefined ? { line } : {}),
    };
  });
  const change: SchemaTableCard['change'] = placeholder
    ? 'changed'
    : !tb
    ? 'added'
    : !ta
      ? 'removed'
      : tb.key !== ta.key
        ? 'renamed'
        : columns.some((c) => c.change !== 'same') || objects.some((o) => o.change !== 'same')
          ? 'changed'
          : 'same';
  let partitionChange: string | undefined;
  if (tb && ta) {
    if (!tb.partitionOf && ta.partitionOf) partitionChange = `Attached to ${displayKey(ta.partitionOf.parent)} ${ta.partitionOf.bound}`;
    else if (tb.partitionOf && !ta.partitionOf) partitionChange = `Detached from ${displayKey(tb.partitionOf.parent)}`;
    else if (tb.partitionBy !== ta.partitionBy && ta.partitionBy) partitionChange = `Partitioned by ${ta.partitionBy}`;
  }
  const uncertain = [...new Set([...(ta?.uncertain ?? []), ...(!ta ? (tb?.uncertain ?? []) : [])])];
  const line = lineOf(ta?.id) ?? lineOf(tb?.id);
  return {
    key: shown.key,
    schema: schemaOf(shown.key),
    name: nameOf(shown.key),
    ...(tb && ta && tb.key !== ta.key ? { previousKey: tb.key } : {}),
    change,
    // A table this PR creates is fully known; one it changes is known if a replayed migration created it.
    known: placeholder || (!!ta && seeded.has(ta.id)) || (!!tb && seeded.has(tb.id)) ? 'partial' : !tb ? 'full' : tb.known && priorKnown ? 'full' : 'partial',
    columns,
    objects,
    ...(shown.partitionBy ? { partitionBy: shown.partitionBy } : {}),
    ...(shown.partitionOf ? { partitionOf: shown.partitionOf } : {}),
    ...(partitionChange ? { partitionChange } : {}),
    ...(uncertain.length ? { uncertain } : {}),
    ...(line !== undefined ? { line } : {}),
  };
}

const MAX_CONTEXT = 8;

/** Greyed tables the cards' foreign keys reach, or that reach the cards, with the edges between them. */
function foreignKeyContext(
  cards: SchemaTableCard[],
  before: SchemaState,
  after: SchemaState
): { context: SchemaContextTable[]; edges: SchemaEdge[] } {
  const onCards = new Set(cards.map((card) => card.key));
  const edges: SchemaEdge[] = [];
  // Edges in both states are unchanged; only-after are added; only-before are removed.
  const idsBefore = new Set([...before.tables.values()].flatMap((t) => t.constraints.map((c) => c.id)));
  const idsAfter = new Set([...after.tables.values()].flatMap((t) => t.constraints.map((c) => c.id)));
  for (const table of after.tables.values())
    for (const c of table.constraints)
      if (c.kind === 'foreign' && c.references && (onCards.has(table.key) || onCards.has(c.references.table)))
        edges.push({
          from: table.key,
          fromColumns: c.columns,
          to: c.references.table,
          toColumns: c.references.columns,
          change: idsBefore.has(c.id) ? 'same' : 'added',
          name: c.name,
        });
  for (const table of before.tables.values())
    for (const c of table.constraints)
      if (c.kind === 'foreign' && c.references && !idsAfter.has(c.id)) {
        const from = cards.find((card) => card.previousKey === table.key)?.key ?? table.key;
        if (!onCards.has(from) && !onCards.has(c.references.table)) continue;
        edges.push({ from, fromColumns: c.columns, to: c.references.table, toColumns: c.references.columns, change: 'removed', name: c.name });
      }
  const context = new Map<string, SchemaContextTable>();
  for (const edge of edges) {
    for (const [key, columns, role] of [
      [edge.to, edge.toColumns, 'referenced'],
      [edge.from, edge.fromColumns, 'referencing'],
    ] as const) {
      if (onCards.has(key)) continue;
      if (!context.has(key) && context.size >= MAX_CONTEXT) continue;
      const table = after.tables.get(key) ?? before.tables.get(key);
      const entry = context.get(key) ?? {
        key,
        schema: schemaOf(key),
        name: nameOf(key),
        columns: [],
        role,
        ...(table ? {} : { unknown: true }),
      };
      for (const name of columns)
        if (!entry.columns.some((c) => c.name === name)) {
          const type = table?.columns.find((c) => c.name === name)?.type;
          entry.columns.push({ name, ...(type ? { type } : {}) });
        }
      context.set(key, entry);
    }
  }
  const shownTables = new Set([...onCards, ...context.keys()]);
  return {
    context: [...context.values()],
    edges: edges.filter((edge) => shownTables.has(edge.from) && shownTables.has(edge.to)),
  };
}

function enumChanges(before: SchemaState, after: SchemaState, trace: Trace): SchemaEnumChange[] {
  const touched = (type: TypeState) => trace.has(type.id);
  return pair([...before.types.values()].filter(touched), [...after.types.values()].filter(touched), (t) => t.key).map(([b, a]) => {
    const shown = (a ?? b) as TypeState;
    const values: SchemaEnumChange['values'] = [];
    if (a && b) {
      // Renamed values keep their position: Postgres renames in place.
      const renamed = new Map<number, string>();
      if (a.values.length === b.values.length)
        a.values.forEach((value, i) => {
          if (!b.values.includes(value) && !a.values.includes(b.values[i])) renamed.set(i, b.values[i]);
        });
      a.values.forEach((value, i) => {
        const previous = renamed.get(i);
        values.push(previous ? { value, change: 'renamed', previous } : { value, change: b.values.includes(value) ? 'same' : 'added' });
      });
      for (const value of b.values)
        if (!a.values.includes(value) && ![...renamed.values()].includes(value)) values.push({ value, change: 'removed' });
    } else for (const value of shown.values) values.push({ value, change: a ? 'added' : 'removed' });
    const line = trace.get(shown.id);
    const change: SchemaEnumChange['change'] = !b ? 'added' : !a ? 'removed' : b.key !== a.key ? 'renamed' : values.some((v) => v.change !== 'same') ? 'changed' : 'same';
    return {
      key: shown.key,
      change,
      ...(b && a && b.key !== a.key ? { previousKey: b.key } : {}),
      values,
      ...(line !== undefined ? { line } : {}),
    };
  });
}

// ── Summary ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const list = (names: string[]) => names.map(code).join(', ');

/** One line per change, in statement order; consecutive changes of one kind to one table share a line. */
export function summarize(ops: readonly SchemaOp[]): string[] {
  const lines: { key: string; names: string[]; render: (names: string[]) => string }[] = [];
  const push = (key: string, name: string, render: (names: string[]) => string) => {
    const last = lines.at(-1);
    if (last?.key === key) last.names.push(name);
    else lines.push({ key, names: [name], render });
  };
  for (const [i, op] of ops.entries()) {
    switch (op.op) {
      case 'create-table': {
        const what = op.partitionOf ? `partition ${code(displayKey(op.table))} of ${code(displayKey(op.partitionOf.parent))}` : `table ${code(displayKey(op.table))}`;
        const cols = op.columnsUnknown ? '' : ` (${op.columns.length} ${op.columns.length === 1 ? 'column' : 'columns'})`;
        push(`ct:${i}`, op.table, () => `Creates ${what}${cols}${op.partitionBy ? `, partitioned by ${op.partitionBy}` : ''}`);
        break;
      }
      case 'drop-table':
        push('dt', displayKey(op.table), (names) => `Drops ${names.length === 1 ? 'table' : 'tables'} ${list(names)}`);
        break;
      case 'rename-table':
        push(`rt:${i}`, op.to, () => `Renames table ${code(displayKey(op.table))} to ${code(displayKey(op.to))}`);
        break;
      case 'add-column':
        push(`ac:${op.table}`, op.column.name, (names) => `Adds ${names.length === 1 ? 'column' : 'columns'} ${list(names)} to ${code(displayKey(op.table))}`);
        break;
      case 'drop-column':
        push(`dc:${op.table}`, op.column, (names) => `Drops ${names.length === 1 ? 'column' : 'columns'} ${list(names)} from ${code(displayKey(op.table))}`);
        break;
      case 'rename-column':
        push(`rc:${i}`, op.to, () => `Renames ${code(columnKey(op.table, op.column))} to ${code(op.to)}`);
        break;
      case 'alter-column': {
        const what = [
          op.type !== undefined ? `type to ${code(op.type)}` : '',
          op.notNull === true ? 'NOT NULL' : op.notNull === false ? 'nullable' : '',
          op.default === null ? 'no default' : op.default !== undefined ? `default ${code(op.default)}` : '',
          op.identity === null ? 'no identity' : op.identity ? 'identity' : '',
          op.generated === null ? 'not generated' : '',
        ].filter(Boolean);
        if (what.length) push(`al:${i}`, op.column, () => `Sets ${code(columnKey(op.table, op.column))} ${what.join(', ')}`);
        break;
      }
      case 'add-constraint': {
        const kind = { primary: 'primary key', unique: 'unique constraint', check: 'check', foreign: 'foreign key', exclude: 'exclusion constraint' }[op.constraint.kind];
        const target = op.constraint.references ? ` → ${code(displayKey(op.constraint.references.table))}` : '';
        push(`ak:${i}`, op.constraint.name ?? '', () => `Adds ${kind}${op.constraint.name ? ` ${code(op.constraint.name)}` : ''} on ${code(displayKey(op.table))}${target}${op.constraint.flags?.length ? ` (${op.constraint.flags.join(', ')})` : ''}`);
        break;
      }
      case 'drop-constraint':
        push(`dk:${op.table}`, op.name, (names) => `Drops ${names.length === 1 ? 'constraint' : 'constraints'} ${list(names)} on ${code(displayKey(op.table))}`);
        break;
      case 'rename-constraint':
        push(`rk:${i}`, op.to, () => `Renames constraint ${code(op.name)} to ${code(op.to)}`);
        break;
      case 'validate-constraint':
        push(`vk:${op.table}`, op.name, (names) => `Validates ${list(names)} on ${code(displayKey(op.table))}`);
        break;
      case 'create-index':
        push(`ci:${op.index.table}`, op.index.name, (names) => `Adds ${op.index.unique && names.length === 1 ? 'unique index' : names.length === 1 ? 'index' : 'indexes'} ${list(names)} on ${code(displayKey(op.index.table))}${names.length === 1 && op.index.flags?.length ? ` (${op.index.flags.join(', ')})` : ''}`);
        break;
      case 'drop-index':
        push('di', displayKey(op.index), (names) => `Drops ${names.length === 1 ? 'index' : 'indexes'} ${list(names)}`);
        break;
      case 'rename-index':
        push(`ri:${i}`, op.to, () => `Renames index ${code(displayKey(op.index))} to ${code(op.to)}`);
        break;
      case 'attach-partition':
        push(`ap:${i}`, op.child, () => `Attaches ${code(displayKey(op.child))} to ${code(displayKey(op.table))} ${op.bound}`);
        break;
      case 'detach-partition':
        push(`dp:${i}`, op.child, () => `Detaches ${code(displayKey(op.child))} from ${code(displayKey(op.table))}`);
        break;
      case 'create-enum':
        push(`ce:${i}`, op.type, () => `Creates enum ${code(displayKey(op.type))} (${op.values.map((v) => `'${v}'`).join(', ')})`);
        break;
      case 'add-enum-value':
        push(`ev:${op.type}`, `'${op.value}'`, (names) => `Adds ${names.length === 1 ? 'value' : 'values'} ${names.join(', ')} to enum ${code(displayKey(op.type))}`);
        break;
      case 'rename-enum-value':
        push(`rv:${i}`, op.to, () => `Renames value '${op.from}' to '${op.to}' in enum ${code(displayKey(op.type))}`);
        break;
      case 'rename-type':
        push(`ry:${i}`, op.to, () => `Renames type ${code(displayKey(op.type))} to ${code(displayKey(op.to))}`);
        break;
      case 'drop-type':
        push('dy', displayKey(op.type), (names) => `Drops ${names.length === 1 ? 'type' : 'types'} ${list(names)}`);
        break;
      case 'uncertain':
        push(`un:${i}`, '', () => `${op.reason}${op.tables.length ? ` on ${list(op.tables.map(displayKey))}` : ''}: its effect can't be known from the SQL`);
        break;
      case 'transaction':
      case 'run':
        break;
    }
  }
  return lines.map((line) => line.render(line.names));
}

// ── One folder ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Adds what a migration changes before creating it (an ALTER of a table no replayed migration created, a column of
 * such a table) to the state as partly known, so both sides of the diff start from it: an ALTER reads as a change to
 * an existing table, never as a new one.
 */
function seedReferenced(state: SchemaState, ops: readonly SchemaOp[]): Map<string, string> {
  /** What was seeded: id to the name it was seeded under. */
  const seeded = new Map<string, string>();
  const created = new Set<string>();
  const createdColumns = new Set<string>();
  const seedTable = (key: string) => {
    if (!created.has(key) && !state.tables.has(key)) seeded.set(tableFor(state, key).id, key);
  };
  const seedColumn = (key: string, column: string) => {
    seedTable(key);
    const table = state.tables.get(key);
    if (table && !table.known && !createdColumns.has(`${key}\u0000${column}`) && !table.columns.some((c) => c.name === column))
      seeded.set(columnFor(state, table, column).id, column);
  };
  for (const op of ops) {
    switch (op.op) {
      case 'create-table':
        created.add(op.table);
        break;
      case 'rename-table':
        if (!state.tables.has(op.to)) seedTable(op.table);
        created.add(op.to);
        break;
      case 'add-column':
        seedTable(op.table);
        createdColumns.add(`${op.table}\u0000${op.column.name}`);
        break;
      case 'drop-column':
      case 'alter-column':
        seedColumn(op.table, op.column);
        break;
      case 'rename-column':
        seedColumn(op.table, op.column);
        createdColumns.add(`${op.table}\u0000${op.to}`);
        break;
      case 'drop-table':
      case 'add-constraint':
      case 'drop-constraint':
      case 'rename-constraint':
      case 'validate-constraint':
      case 'attach-partition':
      case 'detach-partition':
        seedTable(op.table);
        break;
      case 'create-index':
        seedTable(op.index.table);
        break;
      default:
        break;
    }
  }
  return seeded;
}

export interface FolderChange {
  path: string;
  status: MigrationReport['status'];
  /** The file's old version (modified, renamed or removed migrations). */
  before?: MigrationOps;
  /** Its new version (absent when removed). */
  after?: MigrationOps;
}

export interface FolderInput {
  /** Earlier migrations at the base, in order, as a dialect read them. */
  prior: MigrationOps[];
  /** Whether the prior migrations could be read. False: every changed table is partly known. */
  priorKnown: boolean;
  /** The PR's changed migrations in this folder, in name order. */
  changed: FolderChange[];
  /** Notes for every report in the folder: caps, unreadable folders. */
  notes: string[];
  /** The dialect's own rules, run after the generic ones. */
  rules?: readonly RiskRuleFn[];
  reader?: MigrationReport['reader'];
}

const nameOfPath = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Replays the prior migrations and each changed one in name order, and reports what each changed migration does to
 * the tables it touches. Earlier changed migrations in the same folder are part of a later one's prior state.
 */
export function analyzeFolder(input: FolderInput): MigrationReport[] {
  const rules = [...GENERIC_RULES, ...(input.rules ?? [])];
  const state = emptyState('p');
  const reports: MigrationReport[] = [];
  const steps = [
    ...input.prior.map((file) => ({ name: nameOfPath(file.path), prior: file })),
    ...input.changed.map((change) => ({ name: nameOfPath(change.path), change })),
  ].sort((a, b) => compareMigrationNames(a.name, b.name) || ('change' in a ? 1 : -1));
  const priorErrors: string[] = [];
  for (const step of steps) {
    if ('prior' in step) {
      replayWithRisks(state, step.prior, []);
      if (step.prior.errors.length) priorErrors.push(`${step.name} line ${step.prior.errors[0].line}`);
      continue;
    }
    const change = (step as { change: FolderChange }).change;
    // Tables and columns a version changes but no replayed migration created: partly known, each version in its own
    // state, so one version's placeholders never meet the other's IF NOT EXISTS.
    const beforeState = cloneState(state, 'b');
    const afterState = cloneState(state, 'a');
    const seeded = new Map([
      ...(change.before && change.status !== 'added' ? seedReferenced(beforeState, change.before.ops) : []),
      ...(change.after ? seedReferenced(afterState, change.after.ops) : []),
    ]);
    const beforeTrace: Trace = new Map();
    const afterTrace: Trace = new Map();
    if (change.before && change.status !== 'added') replayWithRisks(beforeState, change.before, [], beforeTrace);
    const risks = change.after ? replayWithRisks(afterState, change.after, rules, afterTrace) : [];
    // Lines refer to the new version; a removed migration's to its old one.
    const trace = change.after ? afterTrace : beforeTrace;
    const touchedIds = new Set([...beforeTrace.keys(), ...afterTrace.keys()]);
    const tablesBefore = [...beforeState.tables.values()].filter((t) => touchedIds.has(t.id));
    const tablesAfter = [...afterState.tables.values()].filter((t) => touchedIds.has(t.id));
    // Tables a changed object belongs to count as touched too (an index dropped by name).
    const cards = pair(tablesBefore, tablesAfter, (t) => t.key).map(([b, a]) =>
      tableCard({ state: beforeState, table: b }, { state: afterState, table: a }, trace, input.priorKnown, seeded)
    );
    const { context, edges } = foreignKeyContext(cards, beforeState, afterState);
    const file = change.after ?? change.before;
    const notes = [...input.notes];
    if (!input.priorKnown) notes.push('Prior state unknown: the earlier migrations in this folder could not be read.');
    if (priorErrors.length)
      notes.push(`Some earlier statements could not be parsed (${priorErrors.slice(0, 3).join(', ')}${priorErrors.length > 3 ? ', …' : ''}): tables they change may be off.`);
    for (const reason of afterState.uncertain) notes.push(`State uncertain after ${reason}`);
    const operations: NonSchemaOperation[] = (file?.ops ?? []).flatMap((op) =>
      op.op === 'run'
        ? [{ kind: op.operation.kind, label: op.operation.label, ...(op.operation.target ? { target: op.operation.target } : {}), line: op.line }]
        : []
    );
    const engine: RiskNote[] = (file?.engineNotes ?? []).map((note) => ({ rule: 'engine-note', severity: 'note', message: note.message, line: note.line, source: 'engine' }));
    reports.push({
      path: change.path,
      status: change.status,
      summary: summarize(file?.ops ?? []),
      risks: [...risks, ...engine].sort((a, b) => a.line - b.line),
      tables: cards,
      context,
      edges,
      enums: enumChanges(beforeState, afterState, new Map([...beforeTrace, ...afterTrace])),
      operations,
      notes,
      parseErrors: file?.errors ?? [],
      ...(file?.unverified?.length ? { unverified: file.unverified } : {}),
      ...(input.reader ? { reader: input.reader } : {}),
    });
    // A later migration in the folder starts from this one's new version.
    if (change.after) replayWithRisks(state, change.after, []);
  }
  return reports;
}

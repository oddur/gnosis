/**
 * The Postgres dialect of the schema diff: Postgres's own parser (libpg-query, lib/pg-parse.ts) turns a migration into
 * neutral operations (lib/schema-ops.ts), and the Postgres-only risk rules below read what only Postgres has: locks
 * taken by CREATE INDEX, CONCURRENTLY, NOT VALID, table rewrites, SET NOT NULL scans and enum ADD VALUE. Exact: no
 * model and no guesses. A statement it cannot map is listed as an "other statement"; one whose effect depends on data
 * (a DO block or dynamic SQL) marks the tables it names, or the whole state, uncertain.
 */
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment -- Postgres's parse tree is protobuf JSON (PgNode): every field is read with a check or a default. */
import { parseMigration, type ParsedStatement, type PgNode, type PgParser } from '../pg-parse';
import type { NonSchemaOperation, RiskNote } from '../schema-diff';
import { displayKey, type RiskContext } from '../schema-model';
import type { ColumnSpec, ConstraintSpec, MigrationOps, RiskRuleFn, SchemaDialect, SchemaOp } from '../schema-ops';

// ── Names and types ─────────────────────────────────────────────────────────────────────────────────────────────────

const str = (node: PgNode | undefined): string => (node?.String?.sval as string | undefined) ?? '';
const names = (list: PgNode[] | undefined) => (list ?? []).map(str).filter(Boolean);

const TYPE_NAMES: Record<string, string> = {
  int8: 'bigint',
  int4: 'integer',
  int2: 'smallint',
  float8: 'double precision',
  float4: 'real',
  bool: 'boolean',
  bpchar: 'char',
  varchar: 'varchar',
  numeric: 'numeric',
  timestamptz: 'timestamptz',
  timestamp: 'timestamp',
  timetz: 'timetz',
  time: 'time',
  interval: 'interval',
  bit: 'bit',
  varbit: 'varbit',
};
const SERIAL: Record<string, string> = { serial: 'integer', serial4: 'integer', bigserial: 'bigint', serial8: 'bigint', smallserial: 'smallint', serial2: 'smallint' };

/** A type as text: `varchar(20)`, `numeric(12, 2)`, `wallet.entry_kind[]`. */
export function typeText(typeName: PgNode | undefined): string {
  if (!typeName) return '';
  const parts = names(typeName.names);
  const catalog = parts.length === 2 && parts[0] === 'pg_catalog';
  const base = catalog ? (TYPE_NAMES[parts[1]] ?? parts[1]) : parts.join('.');
  const mods = (typeName.typmods as PgNode[] | undefined)?.map((mod) => expr(mod)) ?? [];
  const bounds = (typeName.arrayBounds as PgNode[] | undefined)?.length ?? 0;
  return `${base}${mods.length ? `(${mods.join(', ')})` : ''}${'[]'.repeat(bounds)}`;
}

// ── Expressions ─────────────────────────────────────────────────────────────────────────────────────────────────────

const SVF: Record<string, string> = {
  SVFOP_CURRENT_DATE: 'CURRENT_DATE',
  SVFOP_CURRENT_TIME: 'CURRENT_TIME',
  SVFOP_CURRENT_TIME_N: 'CURRENT_TIME',
  SVFOP_CURRENT_TIMESTAMP: 'CURRENT_TIMESTAMP',
  SVFOP_CURRENT_TIMESTAMP_N: 'CURRENT_TIMESTAMP',
  SVFOP_LOCALTIME: 'LOCALTIME',
  SVFOP_LOCALTIME_N: 'LOCALTIME',
  SVFOP_LOCALTIMESTAMP: 'LOCALTIMESTAMP',
  SVFOP_LOCALTIMESTAMP_N: 'LOCALTIMESTAMP',
  SVFOP_CURRENT_ROLE: 'CURRENT_ROLE',
  SVFOP_CURRENT_USER: 'CURRENT_USER',
  SVFOP_USER: 'USER',
  SVFOP_SESSION_USER: 'SESSION_USER',
  SVFOP_CURRENT_CATALOG: 'CURRENT_CATALOG',
  SVFOP_CURRENT_SCHEMA: 'CURRENT_SCHEMA',
};

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** An expression as short SQL text. Nodes it does not know read as `…`: text for display, never re-run. */
export function expr(node: PgNode | undefined): string {
  if (!node) return '';
  const [type] = Object.keys(node);
  const n = node[type] as PgNode;
  switch (type) {
    case 'A_Const': {
      if (n.isnull) return 'NULL';
      if (n.ival) return String(n.ival.ival ?? 0);
      if (n.fval) return String(n.fval.fval);
      if (n.sval) return quote(String(n.sval.sval ?? ''));
      if (n.boolval) return n.boolval.boolval ? 'true' : 'false';
      if (n.bsval) return String(n.bsval.bsval);
      return '0';
    }
    case 'Integer':
      return String(n.ival ?? 0);
    case 'String':
      return String(n.sval ?? '');
    case 'TypeCast':
      return `${expr(n.arg)}::${typeText(n.typeName)}`;
    case 'ColumnRef':
      return (n.fields as PgNode[]).map((field) => (field.A_Star ? '*' : str(field))).join('.');
    case 'ParamRef':
      return `$${n.number ?? 0}`;
    case 'FuncCall': {
      const name = names(n.funcname).filter((part, i, all) => !(part === 'pg_catalog' && all.length > 1)).join('.');
      const args = n.agg_star ? '*' : ((n.args as PgNode[] | undefined) ?? []).map(expr).join(', ');
      return `${name}(${args})`;
    }
    case 'SQLValueFunction':
      return SVF[n.op as string] ?? '…';
    case 'A_Expr': {
      const op = names(n.name).join('');
      const left = expr(n.lexpr);
      const right = Array.isArray(n.rexpr) ? (n.rexpr as PgNode[]).map(expr).join(', ') : expr(n.rexpr);
      switch (n.kind) {
        case 'AEXPR_IN':
          return `${left} ${op === '<>' ? 'NOT IN' : 'IN'} (${n.rexpr?.List ? (n.rexpr.List.items as PgNode[]).map(expr).join(', ') : right})`;
        case 'AEXPR_OP_ANY':
          return `${left} ${op} ANY (${right})`;
        case 'AEXPR_OP_ALL':
          return `${left} ${op} ALL (${right})`;
        case 'AEXPR_LIKE':
          return `${left} ${op === '!~~' ? 'NOT LIKE' : 'LIKE'} ${right}`;
        case 'AEXPR_ILIKE':
          return `${left} ${op === '!~~*' ? 'NOT ILIKE' : 'ILIKE'} ${right}`;
        case 'AEXPR_DISTINCT':
          return `${left} IS DISTINCT FROM ${right}`;
        case 'AEXPR_NOT_DISTINCT':
          return `${left} IS NOT DISTINCT FROM ${right}`;
        case 'AEXPR_BETWEEN':
        case 'AEXPR_NOT_BETWEEN': {
          const items = (n.rexpr?.List?.items as PgNode[] | undefined) ?? [];
          return `${left} ${n.kind === 'AEXPR_NOT_BETWEEN' ? 'NOT BETWEEN' : 'BETWEEN'} ${expr(items[0])} AND ${expr(items[1])}`;
        }
        default:
          return n.lexpr ? `${left} ${op} ${right}` : `${op}${right}`;
      }
    }
    case 'BoolExpr': {
      const args = ((n.args as PgNode[] | undefined) ?? []).map((arg) => {
        const text = expr(arg);
        return arg.BoolExpr ? `(${text})` : text;
      });
      if (n.boolop === 'NOT_EXPR') return `NOT ${args[0]}`;
      return args.join(n.boolop === 'OR_EXPR' ? ' OR ' : ' AND ');
    }
    case 'NullTest':
      return `${expr(n.arg)} IS ${n.nulltesttype === 'IS_NOT_NULL' ? 'NOT ' : ''}NULL`;
    case 'BooleanTest':
      return `${expr(n.arg)} IS ${String(n.booltesttype ?? '').replace(/^IS_/, '').replace(/_/g, ' ')}`;
    case 'A_ArrayExpr':
      return `ARRAY[${((n.elements as PgNode[] | undefined) ?? []).map(expr).join(', ')}]`;
    case 'List':
      return ((n.items as PgNode[] | undefined) ?? []).map(expr).join(', ');
    case 'CoalesceExpr':
      return `COALESCE(${((n.args as PgNode[] | undefined) ?? []).map(expr).join(', ')})`;
    case 'MinMaxExpr':
      return `${n.op === 'IS_LEAST' ? 'LEAST' : 'GREATEST'}(${((n.args as PgNode[] | undefined) ?? []).map(expr).join(', ')})`;
    case 'RowExpr':
      return `ROW(${((n.args as PgNode[] | undefined) ?? []).map(expr).join(', ')})`;
    case 'CollateClause':
      return `${expr(n.arg)} COLLATE ${names(n.collname).join('.')}`;
    case 'SubLink':
      return '(subquery)';
    case 'CaseExpr':
      return 'CASE …';
    default:
      return '…';
  }
}

/** Functions whose value differs per row: a default that calls one writes every row when its column is added. */
const VOLATILE = new Set(['random', 'gen_random_uuid', 'uuid_generate_v1', 'uuid_generate_v1mc', 'uuid_generate_v4', 'clock_timestamp', 'timeofday', 'nextval', 'statement_timestamp', 'txid_current', 'setseed', 'uuidv7', 'uuidv4']);

function callsVolatile(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(callsVolatile);
  const record = node as PgNode;
  if (record.FuncCall) {
    const name = names(record.FuncCall.funcname).at(-1) ?? '';
    if (VOLATILE.has(name)) return true;
  }
  return Object.values(record).some(callsVolatile);
}

// ── Statements to operations ────────────────────────────────────────────────────────────────────────────────────

interface Reader {
  /** The schema an unqualified name lands in: `search_path`'s first entry, else `public`. */
  schema: string;
  file: string;
}

const relKey = (reader: Reader, range: PgNode | undefined) =>
  range ? `${(range.schemaname as string | undefined) ?? reader.schema}.${range.relname as string}` : '';
const listKey = (reader: Reader, list: string[]) => (list.length > 1 ? list.join('.') : `${reader.schema}.${list[0] ?? ''}`);
/** A dropped or renamed object named by a list (`DROP TABLE a.b`). */
const objectKey = (reader: Reader, node: PgNode | undefined) => listKey(reader, names(node?.List?.items ?? (node ? [node] : [])));

function columnSpec(reader: Reader, def: PgNode, table: string): { column: ColumnSpec; constraints: ConstraintSpec[]; meta: Record<string, unknown> } {
  const raw = names(def.typeName?.names);
  const serial = raw.length === 1 ? SERIAL[raw[0]] : undefined;
  const column: ColumnSpec = { name: def.colname as string, type: serial ?? typeText(def.typeName) };
  const constraints: ConstraintSpec[] = [];
  const meta: Record<string, unknown> = {};
  if (serial) {
    column.notNull = true;
    column.default = `nextval(${quote(`${table.slice(table.lastIndexOf('.') + 1)}_${def.colname as string}_seq`)})`;
    column.volatileDefault = true;
    meta.serial = true;
  }
  for (const wrapped of (def.constraints as PgNode[] | undefined) ?? []) {
    const c = wrapped.Constraint as PgNode;
    switch (c.contype) {
      case 'CONSTR_NOTNULL':
        column.notNull = true;
        break;
      case 'CONSTR_NULL':
        column.notNull = false;
        break;
      case 'CONSTR_DEFAULT':
        column.default = expr(c.raw_expr);
        if (callsVolatile(c.raw_expr)) column.volatileDefault = true;
        break;
      case 'CONSTR_IDENTITY':
        column.identity = c.generated_when === 'a' ? 'always' : 'by default';
        column.notNull = true;
        break;
      case 'CONSTR_GENERATED':
        column.generated = expr(c.raw_expr);
        if (c.generated_kind !== 'v') meta.storedGenerated = true;
        break;
      case 'CONSTR_PRIMARY':
        column.primaryKey = true;
        column.notNull = true;
        if (c.conname) constraints.push({ kind: 'primary', name: c.conname as string, columns: [column.name] });
        break;
      case 'CONSTR_UNIQUE':
        if (c.conname) constraints.push({ kind: 'unique', name: c.conname as string, columns: [column.name] });
        else column.unique = true;
        break;
      case 'CONSTR_FOREIGN':
        column.references = {
          table: relKey(reader, c.pktable),
          columns: names(c.pk_attrs),
          ...(c.conname ? { name: c.conname as string } : {}),
        };
        break;
      case 'CONSTR_CHECK':
        constraints.push({ kind: 'check', ...(c.conname ? { name: c.conname as string } : {}), columns: [column.name], expr: expr(c.raw_expr), ...(c.skip_validation ? { flags: ['NOT VALID'] } : {}) });
        break;
    }
  }
  // A named primary key goes through `constraints`, so the column does not add an unnamed one too.
  if (constraints.some((c) => c.kind === 'primary')) delete column.primaryKey;
  return { column, constraints, meta };
}

function constraintSpec(reader: Reader, c: PgNode): ConstraintSpec | undefined {
  const name = c.conname as string | undefined;
  const flags = c.skip_validation ? ['NOT VALID'] : undefined;
  const base = { ...(name ? { name } : {}), ...(flags ? { flags } : {}) };
  switch (c.contype) {
    case 'CONSTR_PRIMARY':
      return { kind: 'primary', ...base, columns: names(c.keys) };
    case 'CONSTR_UNIQUE':
      return { kind: 'unique', ...base, columns: names(c.keys) };
    case 'CONSTR_CHECK':
      return { kind: 'check', ...base, columns: [], expr: expr(c.raw_expr) };
    case 'CONSTR_FOREIGN':
      return { kind: 'foreign', ...base, columns: names(c.fk_attrs), references: { table: relKey(reader, c.pktable), columns: names(c.pk_attrs) } };
    case 'CONSTR_EXCLUSION':
      return { kind: 'exclude', ...base, columns: [], expr: `USING ${(c.access_method as string | undefined) ?? 'gist'}` };
    default:
      return undefined;
  }
}

function partitionBound(bound: PgNode | undefined): string {
  if (!bound) return '';
  if (bound.is_default) return 'DEFAULT';
  const list = (items: PgNode[] | undefined) => (items ?? []).map(expr).join(', ');
  if (bound.strategy === 'l') return `FOR VALUES IN (${list(bound.listdatums)})`;
  if (bound.strategy === 'h') return `FOR VALUES WITH (MODULUS ${bound.modulus ?? 0}, REMAINDER ${bound.remainder ?? 0})`;
  return `FOR VALUES FROM (${list(bound.lowerdatums)}) TO (${list(bound.upperdatums)})`;
}

function partitionSpec(spec: PgNode | undefined): string | undefined {
  if (!spec) return undefined;
  const strategy = String(spec.strategy ?? '').replace('PARTITION_STRATEGY_', '');
  const params = ((spec.partParams as PgNode[] | undefined) ?? []).map((param) => {
    const p = param.PartitionElem as PgNode;
    return (p.name as string | undefined) ?? expr(p.expr);
  });
  return `${strategy} (${params.join(', ')})`;
}

const TABLE_DDL =
  /\b(?:ALTER|DROP|CREATE(?:\s+(?:UNLOGGED|TEMP|TEMPORARY))?)\s+TABLE\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?((?:"[^"]+"|[\w$%]+)(?:\.(?:"[^"]+"|[\w$%]+))?)/gi;
const INDEX_DDL = /\bCREATE\s+(?:UNIQUE\s+)?INDEX\b[^;]*?\bON\s+(?:ONLY\s+)?((?:"[^"]+"|[\w$%]+)(?:\.(?:"[^"]+"|[\w$%]+))?)/gi;
const OTHER_DDL = /\b(?:ALTER|DROP|CREATE)\s+(?:TYPE|DOMAIN|SCHEMA)\b|\bRENAME\b|\bATTACH\s+PARTITION\b/i;

/** What a procedural body may do to tables: the ones it names, and whether it builds SQL at run time. */
export function bodyEffects(reader: Reader, body: string): { tables: string[]; dynamic: boolean; ddl: boolean } {
  const plain = body.replace(/--[^\n]*/g, ' ');
  const tables = new Set<string>();
  let placeholder = false;
  let ddl = false;
  for (const pattern of [TABLE_DDL, INDEX_DDL])
    for (const match of plain.matchAll(pattern)) {
      ddl = true;
      const name = match[1].replace(/"/g, '');
      if (/[%$]/.test(name) || /^(?:format|quote_ident)$/i.test(name)) placeholder = true;
      else tables.add(name.includes('.') ? name.toLowerCase() : `${reader.schema}.${name.toLowerCase()}`);
    }
  if (OTHER_DDL.test(plain)) ddl = true;
  // EXECUTE runs SQL built at run time; `EXECUTE FUNCTION`/`PROCEDURE` in a trigger definition does not.
  const dynamic = /\bEXECUTE\b(?!\s+(?:FUNCTION|PROCEDURE)\b)/i.test(plain) && (placeholder || !tables.size || /\|\||format\s*\(/i.test(plain));
  return { tables: [...tables], dynamic: dynamic || placeholder, ddl };
}

const bodyOf = (options: PgNode[] | undefined) => {
  const as = options?.find((o) => o.DefElem?.defname === 'as')?.DefElem?.arg as PgNode | undefined;
  return as?.List ? names(as.List.items).join('\n') : str(as);
};

function routineLabel(n: PgNode): string {
  const name = names(n.funcname).join('.');
  const params = ((n.parameters as PgNode[] | undefined) ?? [])
    .map((p) => p.FunctionParameter as PgNode)
    .filter((p) => p.mode !== 'FUNC_PARAM_TABLE')
    .map((p) => `${p.mode === 'FUNC_PARAM_OUT' ? 'OUT ' : p.mode === 'FUNC_PARAM_INOUT' ? 'INOUT ' : ''}${p.name ? `${p.name as string} ` : ''}${typeText(p.argType)}`);
  return `${name}(${params.join(', ')})`;
}

const routineKey = (reader: Reader, funcname: PgNode[] | undefined) => listKey(reader, names(funcname));

const run = (kind: NonSchemaOperation['kind'], label: string, target?: string, wholeTable?: boolean) =>
  ({ op: 'run', operation: { kind, label, ...(target ? { target } : {}), ...(wholeTable ? { wholeTable } : {}) } }) as const;

/** Every function a statement calls, by key: `linkRoutines` keeps the ones an earlier migration defined. */
function calledFunctions(reader: Reader, node: unknown, found = new Set<string>()): Set<string> {
  if (!node || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    for (const item of node) calledFunctions(reader, item, found);
    return found;
  }
  const record = node as PgNode;
  if (record.FuncCall) found.add(routineKey(reader, record.FuncCall.funcname));
  for (const value of Object.values(record)) calledFunctions(reader, value, found);
  return found;
}

type OpBody = SchemaOp extends infer T ? (T extends SchemaOp ? Omit<T, 'line' | 'endLine'> : never) : never;

function alterTable(reader: Reader, n: PgNode): OpBody[] {
  const table = relKey(reader, n.relation);
  if (n.objtype && n.objtype !== 'OBJECT_TABLE') {
    if (n.objtype === 'OBJECT_INDEX') return [];
    return [run('other', `ALTER ${String(n.objtype).replace('OBJECT_', '').toLowerCase()} ${displayKey(table)}`)];
  }
  const ops: OpBody[] = [];
  for (const wrapped of (n.cmds as PgNode[] | undefined) ?? []) {
    const cmd = wrapped.AlterTableCmd as PgNode;
    const column = cmd.name as string;
    switch (cmd.subtype) {
      case 'AT_AddColumn': {
        const { column: spec, constraints, meta } = columnSpec(reader, cmd.def.ColumnDef as PgNode, table);
        ops.push({ op: 'add-column', table, column: spec, ...(cmd.missing_ok ? { ifNotExists: true } : {}), meta: { ...meta, columnFk: !!spec.references } });
        for (const constraint of constraints) ops.push({ op: 'add-constraint', table, constraint, meta: { onNewColumn: true } });
        break;
      }
      case 'AT_DropColumn':
        ops.push({ op: 'drop-column', table, column, ...(cmd.missing_ok ? { ifExists: true } : {}) });
        break;
      case 'AT_AlterColumnType': {
        const def = cmd.def.ColumnDef as PgNode;
        ops.push({ op: 'alter-column', table, column, type: typeText(def.typeName), ...(def.raw_default ? { using: expr(def.raw_default) } : {}) });
        break;
      }
      case 'AT_SetNotNull':
        ops.push({ op: 'alter-column', table, column, notNull: true });
        break;
      case 'AT_DropNotNull':
        ops.push({ op: 'alter-column', table, column, notNull: false });
        break;
      case 'AT_ColumnDefault':
        ops.push({ op: 'alter-column', table, column, default: cmd.def ? expr(cmd.def) : null });
        break;
      case 'AT_DropExpression':
        ops.push({ op: 'alter-column', table, column, generated: null });
        break;
      case 'AT_AddIdentity': {
        const c = cmd.def?.Constraint as PgNode | undefined;
        ops.push({ op: 'alter-column', table, column, identity: c?.generated_when === 'a' ? 'always' : 'by default' });
        break;
      }
      case 'AT_DropIdentity':
        ops.push({ op: 'alter-column', table, column, identity: null });
        break;
      case 'AT_AddConstraint': {
        const c = cmd.def.Constraint as PgNode;
        const constraint = constraintSpec(reader, c);
        if (constraint)
          ops.push({ op: 'add-constraint', table, constraint, meta: { notValid: !!c.skip_validation, usingIndex: (c.indexname as string | undefined) ?? undefined } });
        break;
      }
      case 'AT_DropConstraint':
        ops.push({ op: 'drop-constraint', table, name: column, ...(cmd.missing_ok ? { ifExists: true } : {}) });
        break;
      case 'AT_ValidateConstraint':
        ops.push({ op: 'validate-constraint', table, name: column });
        break;
      case 'AT_AttachPartition': {
        const p = cmd.def.PartitionCmd as PgNode;
        ops.push({ op: 'attach-partition', table, child: relKey(reader, p.name), bound: partitionBound(p.bound) });
        break;
      }
      case 'AT_DetachPartition':
      case 'AT_DetachPartitionFinalize': {
        const p = cmd.def.PartitionCmd as PgNode;
        ops.push({ op: 'detach-partition', table, child: relKey(reader, p.name) });
        break;
      }
      default:
        // Storage, ownership, triggers, RLS and the like: no change to columns, keys or indexes.
        break;
    }
  }
  return ops;
}

function statementOps(reader: Reader, statement: ParsedStatement): OpBody[] {
  const n = statement.node;
  switch (statement.type) {
    case 'CreateStmt': {
      const table = relKey(reader, n.relation);
      if (n.relation?.relpersistence === 't') return [run('other', `temporary table ${displayKey(table)}`)];
      const columns: ColumnSpec[] = [];
      const constraints: ConstraintSpec[] = [];
      const copies: string[] = [];
      for (const element of (n.tableElts as PgNode[] | undefined) ?? []) {
        if (element.ColumnDef) {
          const spec = columnSpec(reader, element.ColumnDef as PgNode, table);
          columns.push(spec.column);
          constraints.push(...spec.constraints);
        } else if (element.Constraint) {
          const spec = constraintSpec(reader, element.Constraint as PgNode);
          if (spec) constraints.push(spec);
        } else if (element.TableLikeClause) copies.push(relKey(reader, element.TableLikeClause.relation));
      }
      const parents = ((n.inhRelations as PgNode[] | undefined) ?? []).map((r) => relKey(reader, r.RangeVar));
      const partitionOf = n.partbound && parents[0] ? { parent: parents[0], bound: partitionBound(n.partbound) } : undefined;
      if (!partitionOf) copies.push(...parents);
      const partitionBy = partitionSpec(n.partspec);
      return [
        {
          op: 'create-table',
          table,
          columns,
          ...(constraints.length ? { constraints } : {}),
          ...(n.if_not_exists ? { ifNotExists: true } : {}),
          ...(partitionBy ? { partitionBy } : {}),
          ...(partitionOf ? { partitionOf } : {}),
          ...(copies.length ? { copiesFrom: copies } : {}),
        },
      ];
    }
    case 'CreateTableAsStmt': {
      const target = n.into?.rel as PgNode | undefined;
      const key = relKey(reader, target);
      if (n.objtype === 'OBJECT_MATVIEW') return [run('view', `materialized view ${displayKey(key)}`)];
      if (target?.relpersistence === 't') return [run('other', `temporary table ${displayKey(key)}`)];
      return [{ op: 'create-table', table: key, columns: [], columnsUnknown: true, ...(n.if_not_exists ? { ifNotExists: true } : {}) }];
    }
    case 'AlterTableStmt':
      return alterTable(reader, n);
    case 'RenameStmt': {
      const table = relKey(reader, n.relation);
      switch (n.renameType) {
        case 'OBJECT_TABLE':
          return [{ op: 'rename-table', table, to: `${table.slice(0, table.lastIndexOf('.'))}.${n.newname as string}` }];
        case 'OBJECT_COLUMN':
          return n.relationType === 'OBJECT_TABLE' || !n.relationType ? [{ op: 'rename-column', table, column: n.subname as string, to: n.newname as string }] : [];
        case 'OBJECT_TABCONSTRAINT':
          return [{ op: 'rename-constraint', table, name: n.subname as string, to: n.newname as string }];
        case 'OBJECT_INDEX':
          return [{ op: 'rename-index', index: n.relation?.schemaname ? table : (n.relation?.relname as string), to: n.newname as string }];
        case 'OBJECT_TYPE':
        {
          const from = objectKey(reader, n.object);
          return [{ op: 'rename-type', type: from, to: `${from.slice(0, from.lastIndexOf('.') + 1)}${n.newname as string}` }];
        }
        default:
          return [run('other', `rename ${String(n.renameType).replace('OBJECT_', '').toLowerCase()}`)];
      }
    }
    case 'AlterObjectSchemaStmt':
      if (n.objectType === 'OBJECT_TABLE') {
        const table = relKey(reader, n.relation);
        return [{ op: 'rename-table', table, to: `${n.newschema as string}.${n.relation?.relname as string}` }];
      }
      return [run('other', `set schema of ${String(n.objectType).replace('OBJECT_', '').toLowerCase()}`)];
    case 'IndexStmt': {
      const table = relKey(reader, n.relation);
      const columns = ((n.indexParams as PgNode[] | undefined) ?? []).map((param) => {
        const e = param.IndexElem as PgNode;
        const text = (e.name as string | undefined) ?? `(${expr(e.expr)})`;
        return `${text}${e.ordering === 'SORTBY_DESC' ? ' DESC' : ''}`;
      });
      const name = (n.idxname as string | undefined) ?? `${n.relation?.relname as string}_${columns.map((c) => c.replace(/\W+/g, '')).join('_')}_${n.unique ? 'key' : 'idx'}`.replace(/_+/g, '_');
      const include = names(((n.indexIncludingParams as PgNode[] | undefined) ?? []).map((p) => ({ String: { sval: p.IndexElem?.name } })));
      const flags = [...(n.concurrent ? ['CONCURRENTLY'] : []), ...(include.length ? [`INCLUDE (${include.join(', ')})`] : [])];
      return [
        {
          op: 'create-index',
          index: {
            name,
            table,
            columns,
            ...(n.unique ? { unique: true } : {}),
            ...(n.accessMethod && n.accessMethod !== 'btree' ? { method: n.accessMethod as string } : {}),
            ...(n.whereClause ? { where: expr(n.whereClause) } : {}),
            ...(flags.length ? { flags } : {}),
          },
          ...(n.if_not_exists ? { ifNotExists: true } : {}),
          meta: { concurrent: !!n.concurrent, only: n.relation?.inh === undefined || n.relation?.inh === false },
        },
      ];
    }
    case 'DropStmt': {
      const objects = (n.objects as PgNode[] | undefined) ?? [];
      const ifExists = !!n.missing_ok;
      switch (n.removeType) {
        case 'OBJECT_TABLE':
          return objects.map((o) => ({ op: 'drop-table', table: objectKey(reader, o), ...(ifExists ? { ifExists } : {}), ...(n.behavior === 'DROP_CASCADE' ? { cascade: true } : {}) }));
        case 'OBJECT_INDEX':
          return objects.map((o) => {
            const parts = names(o.List?.items);
            return { op: 'drop-index', index: parts.length > 1 ? parts.join('.') : parts[0], ...(ifExists ? { ifExists } : {}), meta: { concurrent: !!n.concurrent } };
          });
        case 'OBJECT_TYPE':
        case 'OBJECT_DOMAIN':
          return objects.map((o) => ({ op: 'drop-type', type: listKey(reader, names(o.TypeName?.names)), ...(ifExists ? { ifExists } : {}) }));
        case 'OBJECT_FUNCTION':
        case 'OBJECT_PROCEDURE':
          return [run('other', `drop ${n.removeType === 'OBJECT_FUNCTION' ? 'function' : 'procedure'}`)];
        default:
          return [run('other', `drop ${String(n.removeType).replace('OBJECT_', '').toLowerCase()}`)];
      }
    }
    case 'CreateEnumStmt':
      return [{ op: 'create-enum', type: listKey(reader, names(n.typeName)), values: names(n.vals) }];
    case 'AlterEnumStmt': {
      const type = listKey(reader, names(n.typeName));
      if (n.oldVal) return [{ op: 'rename-enum-value', type, from: n.oldVal as string, to: n.newVal as string }];
      const anchor = n.newValNeighbor as string | undefined;
      return [{ op: 'add-enum-value', type, value: n.newVal as string, ...(anchor ? (n.newValIsAfter ? { after: anchor } : { before: anchor }) : {}) }];
    }
    case 'CompositeTypeStmt':
      return [run('other', `type ${displayKey(relKey(reader, n.typevar))}`)];
    case 'CreateDomainStmt':
      return [run('other', `domain ${displayKey(listKey(reader, names(n.domainname)))}`)];
    case 'CreateFunctionStmt': {
      const effects = bodyEffects(reader, bodyOf(n.options));
      const routine = { key: routineKey(reader, n.funcname), ...(effects.ddl || effects.dynamic ? { tables: effects.tables, dynamic: effects.dynamic } : {}) };
      return [{ ...run(n.is_procedure ? 'procedure' : 'function', displayKey(routineLabel(n))), meta: { routine } }];
    }
    case 'DoStmt': {
      const body = str(((n.args as PgNode[] | undefined) ?? []).find((a) => a.DefElem?.defname === 'as')?.DefElem?.arg);
      const effects = bodyEffects(reader, body);
      const ops: OpBody[] = [run('do', 'DO block')];
      if (effects.dynamic) ops.push({ op: 'uncertain', tables: [], reason: 'dynamic SQL in a DO block' });
      else if (effects.tables.length) ops.push({ op: 'uncertain', tables: effects.tables, reason: 'changed in a DO block' });
      else if (effects.ddl) ops.push({ op: 'uncertain', tables: [], reason: 'schema change in a DO block' });
      return ops;
    }
    case 'CallStmt': {
      const key = routineKey(reader, n.funccall?.funcname);
      return [{ ...run('call', displayKey(key)), meta: { calls: [key] } }];
    }
    case 'SelectStmt': {
      const calls = [...calledFunctions(reader, n)];
      return [{ ...run('other', 'SELECT'), ...(calls.length ? { meta: { calls } } : {}) }];
    }
    case 'InsertStmt': {
      const target = relKey(reader, n.relation);
      return [run('insert', displayKey(target), target)];
    }
    case 'UpdateStmt': {
      const target = relKey(reader, n.relation);
      return [run('update', displayKey(target), target, !n.whereClause)];
    }
    case 'DeleteStmt': {
      const target = relKey(reader, n.relation);
      return [run('delete', displayKey(target), target, !n.whereClause)];
    }
    case 'TruncateStmt':
      return ((n.relations as PgNode[] | undefined) ?? []).map((r) => {
        const target = relKey(reader, r.RangeVar);
        return run('delete', `truncate ${displayKey(target)}`, target, true);
      });
    case 'MergeStmt': {
      const target = relKey(reader, n.relation);
      return [run('merge', displayKey(target), target)];
    }
    case 'CopyStmt':
      return [run('copy', n.relation ? displayKey(relKey(reader, n.relation)) : 'COPY', n.relation ? relKey(reader, n.relation) : undefined)];
    case 'CommentStmt':
      return [run('comment', String(n.objtype ?? '').replace('OBJECT_', '').toLowerCase())];
    case 'GrantStmt':
    case 'GrantRoleStmt':
    case 'AlterDefaultPrivilegesStmt':
    case 'AlterOwnerStmt':
      return [run('grant', statement.type === 'GrantStmt' ? (n.is_grant ? 'grant' : 'revoke') : 'privileges')];
    case 'ViewStmt':
      return [run('view', displayKey(relKey(reader, n.view)))];
    case 'CreateTrigStmt':
      return [run('trigger', `${n.trigname as string} on ${displayKey(relKey(reader, n.relation))}`)];
    case 'CreateSeqStmt':
    case 'AlterSeqStmt':
      return [run('sequence', displayKey(relKey(reader, n.sequence)))];
    case 'CreateExtensionStmt':
      return [run('extension', n.extname as string)];
    case 'CreateSchemaStmt':
      return [run('other', `schema ${n.schemaname as string}`)];
    case 'VariableSetStmt':
      if (n.name === 'search_path') {
        const first = ((n.args as PgNode[] | undefined) ?? []).map(expr)[0]?.replace(/^'|'$/g, '');
        if (first && n.kind === 'VAR_SET_VALUE') reader.schema = first.replace(/"/g, '');
        else if (n.kind === 'VAR_SET_DEFAULT' || n.kind === 'VAR_RESET') reader.schema = 'public';
      }
      return [];
    case 'TransactionStmt': {
      const kind = String(n.kind);
      if (kind === 'TRANS_STMT_BEGIN' || kind === 'TRANS_STMT_START') return [{ op: 'transaction', state: 'begin' }];
      if (['TRANS_STMT_COMMIT', 'TRANS_STMT_ROLLBACK', 'TRANS_STMT_COMMIT_PREPARED', 'TRANS_STMT_ROLLBACK_PREPARED', 'TRANS_STMT_PREPARE'].includes(kind))
        return [{ op: 'transaction', state: 'end' }];
      return [];
    }
    case 'VariableShowStmt':
    case 'LockStmt':
    case 'VacuumStmt':
    case 'ClusterStmt':
    case 'ReindexStmt':
    case 'CheckPointStmt':
    case 'NotifyStmt':
      return [run('other', statement.type.replace(/Stmt$/, '').toUpperCase())];
    default:
      return [run('other', statement.type.replace(/Stmt$/, ''))];
  }
}

const lineCount = (text: string) => text.split('\n').length;

/** The Postgres reader: one file at a time, so a file's operations can be cached by its contents. */
export function createPostgresDialect(parser: PgParser): SchemaDialect {
  return {
    id: 'postgres',
    read(path, text) {
      const parsed = parseMigration(parser, text);
      const reader: Reader = { schema: 'public', file: path.slice(path.lastIndexOf('/') + 1) };
      const ops: SchemaOp[] = [];
      for (const statement of parsed.statements) {
        const endLine = statement.line + lineCount(statement.text) - 1;
        for (const body of statementOps(reader, statement)) ops.push({ ...body, line: statement.line, ...(endLine > statement.line ? { endLine } : {}) } as SchemaOp);
      }
      return { path, ops, errors: parsed.errors };
    },
  };
}

interface RoutineMeta {
  key: string;
  tables?: string[];
  dynamic?: boolean;
}

/**
 * Links calls to the routines earlier statements in the folder defined (files in replay order): a call of one whose
 * body changes tables makes them uncertain, or the whole state when it builds SQL at run time. A routine defined again
 * without DDL is forgotten. Returns new files; the input stays as read (and cached).
 */
export function linkRoutines(files: readonly MigrationOps[]): MigrationOps[] {
  const routines = new Map<string, RoutineMeta>();
  return files.map((file) => {
    const ops: SchemaOp[] = [];
    for (const op of file.ops) {
      ops.push(op);
      const routine = op.meta?.routine as RoutineMeta | undefined;
      if (routine) {
        if (routine.tables || routine.dynamic) routines.set(routine.key, routine);
        else routines.delete(routine.key);
      }
      for (const key of (op.meta?.calls as string[] | undefined) ?? []) {
        const effects = routines.get(key);
        if (!effects) continue;
        const name = displayKey(key);
        ops.push(
          effects.dynamic || !effects.tables?.length
            ? { op: 'uncertain', tables: [], reason: `dynamic SQL in ${name}`, line: op.line }
            : { op: 'uncertain', tables: effects.tables, reason: `changed by ${name}`, line: op.line }
        );
      }
    }
    return { ...file, ops };
  });
}

// ── Postgres risk rules ─────────────────────────────────────────────────────────────────────────────────────────────

const code = (text: string) => `\`${text}\``;
const col = (table: string, column: string) => code(`${displayKey(table)}.${column}`);

/** Type changes Postgres makes without rewriting the table (binary coercible, or a looser limit). */
function rewriteFree(from: string, to: string): boolean {
  const shape = (type: string) => {
    const match = /^([a-z_ .]+?)(?:\((\d+)(?:,\s*(\d+))?\))?(\[\])?$/.exec(type.trim().toLowerCase());
    return { base: match?.[1] ?? type, n: match?.[2] ? Number(match[2]) : undefined, s: match?.[3] ? Number(match[3]) : undefined, array: !!match?.[4] };
  };
  const a = shape(from);
  const b = shape(to);
  if (a.array !== b.array) return false;
  if (a.base === b.base && a.n === b.n && a.s === b.s) return true;
  const text = new Set(['varchar', 'text']);
  if (text.has(a.base) && text.has(b.base)) return b.base === 'text' || b.n === undefined || (a.base === 'varchar' && a.n !== undefined && b.n >= a.n);
  if (a.base === 'numeric' && b.base === 'numeric') return b.n === undefined || (a.n !== undefined && b.n >= a.n && (b.s ?? 0) === (a.s ?? 0));
  if ((a.base === 'varbit' || a.base === 'bit varying') && a.base === b.base) return b.n === undefined || (a.n !== undefined && b.n >= a.n);
  if (a.base === 'cidr' && b.base === 'inet') return true;
  return false;
}

/** A valid `CHECK (column IS NOT NULL)` lets Postgres 12+ skip the scan of SET NOT NULL. */
const provenNotNull = (ctx: RiskContext, table: string, column: string) =>
  !!ctx.state.tables
    .get(table)
    ?.constraints.some((c) => c.kind === 'check' && !c.flags?.includes('NOT VALID') && new RegExp(`^\\(?"?${column}"? IS NOT NULL\\)?$`, 'i').test(c.expr ?? ''));

export const POSTGRES_RULES: RiskRuleFn[] = [
  // Adding a column with a volatile default, a stored generated column or identity writes every row.
  (op, ctx) => {
    if (op.op !== 'add-column' || !ctx.existing(op.table)) return;
    if (op.ifNotExists && ctx.column(op.table, op.column.name)) return;
    const why = op.column.volatileDefault
      ? 'a volatile default'
      : op.column.generated && op.meta?.storedGenerated
        ? 'a stored generated value'
        : op.column.identity
          ? 'identity values'
          : undefined;
    if (!why) return;
    return {
      rule: 'add-column-volatile-default',
      severity: 'warning',
      message: `Adds ${col(op.table, op.column.name)} with ${why}: rewrites all of ${code(displayKey(op.table))} under an exclusive lock.`,
      line: op.line,
      table: op.table,
    };
  },
  (op, ctx): RiskNote | undefined => {
    if (op.op !== 'alter-column' || op.type === undefined || !ctx.existing(op.table) || ctx.addedHere(op.table, op.column)) return;
    const before = ctx.column(op.table, op.column)?.type;
    if (!before)
      return {
        rule: 'alter-column-type',
        severity: 'note',
        message: `Changes the type of ${col(op.table, op.column)} to ${code(op.type)}; the type before is unknown, so it may rewrite the table.`,
        line: op.line,
        table: op.table,
      };
    if (!op.using && rewriteFree(before, op.type)) return;
    return {
      rule: 'alter-column-type',
      severity: 'warning',
      message: `Changes ${col(op.table, op.column)} from ${code(before)} to ${code(op.type)}: rewrites ${code(displayKey(op.table))} under an exclusive lock.`,
      line: op.line,
      table: op.table,
    };
  },
  (op, ctx) => {
    if (op.op !== 'alter-column' || op.notNull !== true || !ctx.existing(op.table) || ctx.addedHere(op.table, op.column)) return;
    if (ctx.column(op.table, op.column)?.notNull || provenNotNull(ctx, op.table, op.column)) return;
    return {
      rule: 'set-not-null',
      severity: 'warning',
      message: `Sets ${col(op.table, op.column)} NOT NULL: scans all of ${code(displayKey(op.table))} while holding an exclusive lock.`,
      line: op.line,
      table: op.table,
    };
  },
  (op, ctx) => {
    if (op.op === 'create-index') {
      if (op.meta?.concurrent || op.meta?.only || !ctx.existing(op.index.table)) return;
      if (op.ifNotExists && [...ctx.state.indexes.values()].some((index) => index.name === op.index.name)) return;
      return {
        rule: 'index-blocks-writes',
        severity: 'warning',
        message: `Builds index ${code(op.index.name)} without CONCURRENTLY: blocks writes to ${code(displayKey(op.index.table))} until it finishes.`,
        line: op.line,
        table: op.index.table,
      };
    }
    // A new column that is UNIQUE or the primary key builds its index under the same lock.
    if (op.op === 'add-column' && (op.column.unique || op.column.primaryKey) && ctx.existing(op.table)) {
      if (op.ifNotExists && ctx.column(op.table, op.column.name)) return;
      return {
        rule: 'index-blocks-writes',
        severity: 'warning',
        message: `Adds ${col(op.table, op.column.name)} with ${op.column.primaryKey ? 'a primary key' : 'a unique index'}: builds the index while blocking writes to ${code(displayKey(op.table))}.`,
        line: op.line,
        table: op.table,
      };
    }
    if (op.op === 'add-constraint' && (op.constraint.kind === 'unique' || op.constraint.kind === 'primary') && !op.meta?.usingIndex) {
      if (!ctx.existing(op.table)) return;
      return {
        rule: 'index-blocks-writes',
        severity: 'warning',
        message: `Adds ${op.constraint.kind === 'primary' ? 'a primary key' : 'a unique constraint'} on ${code(displayKey(op.table))}: builds its index while blocking writes. Build the index CONCURRENTLY first and add the constraint USING INDEX.`,
        line: op.line,
        table: op.table,
      };
    }
    return;
  },
  (op, ctx) => {
    if (!ctx.inTransaction || !op.meta?.concurrent || (op.op !== 'create-index' && op.op !== 'drop-index')) return;
    return {
      rule: 'concurrent-index-in-transaction',
      severity: 'warning',
      message: `${op.op === 'create-index' ? 'CREATE' : 'DROP'} INDEX CONCURRENTLY inside a transaction block fails.`,
      line: op.line,
      ...(op.op === 'create-index' ? { table: op.index.table } : {}),
    };
  },
  (op, ctx) => {
    if (op.op !== 'add-constraint' || (op.constraint.kind !== 'foreign' && op.constraint.kind !== 'check')) return;
    if (op.meta?.notValid || op.meta?.onNewColumn || !ctx.existing(op.table)) return;
    return {
      rule: 'constraint-validates',
      severity: 'warning',
      message: `Adds ${op.constraint.kind === 'foreign' ? 'foreign key' : 'check'}${op.constraint.name ? ` ${code(op.constraint.name)}` : ''} without NOT VALID: checks every row of ${code(displayKey(op.table))} while holding a lock. Add it NOT VALID, then VALIDATE.`,
      line: op.line,
      table: op.table,
    };
  },
  (op, ctx) => {
    if (op.op !== 'add-enum-value' || !ctx.inTransaction) return;
    return {
      rule: 'enum-value-in-transaction',
      severity: 'note',
      message: `ALTER TYPE ${code(displayKey(op.type))} ADD VALUE inside a transaction fails before PostgreSQL 12; on 12 and later the new value can't be used until the transaction commits.`,
      line: op.line,
    };
  },
];

/**
 * The dialect boundary of the schema diff: the operations a migration performs, in a form no database owns. A dialect
 * adapter (lib/schema-dialects/postgres.ts with Postgres's parser, lib/schema-dialects/model.ts with a model whose
 * answer code verifies) turns SQL text into these; the model, replay, diff, cards and generic risk rules
 * (lib/schema-model.ts) read only these.
 *
 * Names are keys: `schema.name` when the dialect knows the schema, else `name`, as the database folds them (Postgres
 * lower-cases unquoted names). Types are text, normalized by the dialect (`bigint`, `varchar(20)`, `numeric(12, 2)`).
 */
import type { MigrationParseError, NonSchemaOperation, RiskNote } from './schema-diff';

export interface ColumnSpec {
  name: string;
  type: string;
  notNull?: boolean;
  default?: string;
  /** The default gives each row its own value (`random()`, a sequence): adding the column writes every row. */
  volatileDefault?: boolean;
  /** A generated column's expression. */
  generated?: string;
  identity?: 'always' | 'by default';
  primaryKey?: boolean;
  unique?: boolean;
  /** A foreign key on this column alone. */
  references?: { table: string; columns: string[]; name?: string };
}

export interface ConstraintSpec {
  /** The name; generated as the database would when absent. */
  name?: string;
  kind: 'primary' | 'unique' | 'check' | 'foreign' | 'exclude';
  columns: string[];
  /** A check's expression, as text. */
  expr?: string;
  references?: { table: string; columns: string[] };
  /** Shown on the row, such as `NOT VALID`. */
  flags?: string[];
}

export interface IndexSpec {
  name: string;
  table: string;
  /** Column names, or expressions as text. */
  columns: string[];
  unique?: boolean;
  /** Access method, such as `gin`, when not the default. */
  method?: string;
  /** A partial index's condition. */
  where?: string;
  flags?: string[];
}

interface Located {
  /** 1-based line of the statement in its file. */
  line: number;
  /** Its last line, when known. */
  endLine?: number;
  /** Dialect-specific facts its own risk rules read, such as Postgres's `concurrent`. Shared code never reads them. */
  meta?: Record<string, unknown>;
}

export type SchemaOp = Located &
  (
    | {
        op: 'create-table';
        table: string;
        columns: ColumnSpec[];
        constraints?: ConstraintSpec[];
        ifNotExists?: boolean;
        /** `RANGE (created_at)` for a partitioned parent. */
        partitionBy?: string;
        partitionOf?: { parent: string; bound: string };
        /** Tables whose columns it copies (`INHERITS`, `LIKE`). */
        copiesFrom?: string[];
        /** Its columns come from a query (`CREATE TABLE … AS`): unknown. */
        columnsUnknown?: boolean;
      }
    | { op: 'drop-table'; table: string; ifExists?: boolean; cascade?: boolean }
    | { op: 'rename-table'; table: string; to: string }
    | { op: 'add-column'; table: string; column: ColumnSpec; ifNotExists?: boolean }
    | { op: 'drop-column'; table: string; column: string; ifExists?: boolean }
    | { op: 'rename-column'; table: string; column: string; to: string }
    | {
        op: 'alter-column';
        table: string;
        column: string;
        type?: string;
        /** The conversion expression (`USING …`). */
        using?: string;
        notNull?: boolean;
        /** A new default; null drops it. */
        default?: string | null;
        volatileDefault?: boolean;
        /** Null drops the generation expression. */
        generated?: null;
        /** Null drops identity. */
        identity?: 'always' | 'by default' | null;
      }
    | { op: 'add-constraint'; table: string; constraint: ConstraintSpec }
    | { op: 'drop-constraint'; table: string; name: string; ifExists?: boolean }
    | { op: 'rename-constraint'; table: string; name: string; to: string }
    | { op: 'validate-constraint'; table: string; name: string }
    | { op: 'create-index'; index: IndexSpec; ifNotExists?: boolean }
    /** `index` is `schema.name` or `name`. */
    | { op: 'drop-index'; index: string; ifExists?: boolean }
    | { op: 'rename-index'; index: string; to: string }
    | { op: 'attach-partition'; table: string; child: string; bound: string }
    | { op: 'detach-partition'; table: string; child: string }
    | { op: 'create-enum'; type: string; values: string[] }
    | { op: 'add-enum-value'; type: string; value: string; before?: string; after?: string }
    | { op: 'rename-enum-value'; type: string; from: string; to: string }
    | { op: 'rename-type'; type: string; to: string }
    | { op: 'drop-type'; type: string; ifExists?: boolean }
    /** An explicit transaction block in the file. */
    | { op: 'transaction'; state: 'begin' | 'end' }
    /**
     * What replay cannot know: a conditional or dynamic change. Named tables become uncertain; with none, the whole
     * state is uncertain from here on.
     */
    | { op: 'uncertain'; tables: string[]; reason: string }
    /** A statement that does not change tables. `wholeTable`: an UPDATE or DELETE with no WHERE. */
    | { op: 'run'; operation: Omit<NonSchemaOperation, 'line'> & { wholeTable?: boolean } }
  );

export type SchemaOpKind = SchemaOp['op'];

/** One migration file as a dialect read it. */
export interface MigrationOps {
  path: string;
  ops: SchemaOp[];
  errors: MigrationParseError[];
  /** Model path: engine-specific notes that passed verification, shown labelled as model judgement. */
  engineNotes?: { line: number; message: string }[];
  /** Model path: statements whose extraction failed verification, dropped. */
  unverified?: { line: number; endLine?: number; reason: string }[];
}

/** A dialect adapter: SQL text in, neutral operations out. */
export interface SchemaDialect {
  id: string;
  read(path: string, text: string): MigrationOps;
}

/** A risk rule: looks at one operation with the state before it. */
export type RiskRuleFn = (op: SchemaOp, ctx: import('./schema-model').RiskContext) => RiskNote | RiskNote[] | undefined;

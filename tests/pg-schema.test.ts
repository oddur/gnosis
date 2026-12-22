import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { parseMigration, type PgParser } from '../lib/pg-parse';
import { createPostgresDialect, linkRoutines } from '../lib/schema-dialects/postgres';
import { postgresReports } from '../lib/schema-report';
import type { MigrationReport, RiskRule } from '../lib/schema-diff';
import { loadParser } from './fixtures/pg-migrations/fixture-report';

// Postgres's parser (libpg-query) behind the dialect boundary: the wrapper, replay across many files, the diff, and
// every Postgres and generic risk rule with a case that fires and one that must not.
let parser: PgParser;
before(async () => {
  parser = await loadParser();
});

const pg = () => createPostgresDialect(parser);

/** One migration's report, on top of earlier migrations (in name order). */
function report(after: string, prior: string[] = [], options: { before?: string; priorKnown?: boolean } = {}): MigrationReport {
  const files = prior.map((text, i) => ({ path: `db/migrations/00${i}_prior.sql`, text }));
  return postgresReports(pg(), {
    prior: files,
    priorKnown: options.priorKnown ?? true,
    notes: [],
    changed: [
      {
        path: 'db/migrations/99_change.sql',
        status: options.before === undefined ? 'added' : 'modified',
        before: options.before ?? null,
        after,
      },
    ],
  })[0];
}
const rules = (r: MigrationReport) => r.risks.map((risk) => risk.rule);
const has = (r: MigrationReport, rule: RiskRule) => rules(r).includes(rule);

void test('the wrapper gives each statement its first line, after comments, and skips psql meta-commands', () => {
  const sql = "-- header\n\\set ON_ERROR_STOP on\nCREATE TABLE a (id int);\n\n/* note */ ALTER TABLE a\n  ADD COLUMN b text;\n";
  const parsed = parseMigration(parser, sql);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.statements.map((s) => [s.type, s.line]),
    [
      ['CreateStmt', 3],
      ['AlterTableStmt', 5],
    ]
  );
  assert.equal(parsed.statements[1].text, 'ALTER TABLE a\n  ADD COLUMN b text');
});

void test('lines stay right after multi-byte text, and a $$ body stays one statement', () => {
  const sql = "COMMENT ON TABLE a IS 'é ü 🙂';\nDO $$ BEGIN PERFORM 1; PERFORM 2; END $$;\nCREATE TABLE b (id int);";
  const parsed = parseMigration(parser, sql);
  assert.deepEqual(
    parsed.statements.map((s) => [s.type, s.line]),
    [
      ['CommentStmt', 1],
      ['DoStmt', 2],
      ['CreateStmt', 3],
    ]
  );
});

void test('a statement that does not parse is an error with its line; the rest still count', () => {
  const parsed = parseMigration(parser, 'CREATE TABLE a (id int);\nALTER TABLE a ADD COLUMN;\nCREATE TABLE b (id int);\n');
  assert.deepEqual(parsed.errors.map((e) => e.line), [2]);
  assert.deepEqual(parsed.statements.map((s) => s.type), ['CreateStmt', 'CreateStmt']);
});

void test('replay across files: creates, alters, renames, drops, enums, partitions and schema-qualified names', () => {
  const prior = [
    "CREATE SCHEMA app; CREATE TYPE app.state AS ENUM ('new', 'done');\nCREATE TABLE app.job (id bigint PRIMARY KEY, state app.state NOT NULL DEFAULT 'new', note text);",
    'ALTER TABLE app.job ADD COLUMN owner_id bigint;\nALTER TABLE app.job RENAME COLUMN note TO detail;\nCREATE TABLE app.tmp (x int);\nDROP TABLE app.tmp;',
    'CREATE TABLE app.event (id bigint NOT NULL, at date NOT NULL) PARTITION BY RANGE (at);\nCREATE TABLE app.event_2026 PARTITION OF app.event FOR VALUES FROM (\'2026-01-01\') TO (\'2027-01-01\');',
    'SET search_path TO app;\nCREATE TABLE owner (id bigint PRIMARY KEY);',
  ];
  const r = report(
    "ALTER TABLE app.job ADD CONSTRAINT job_owner_fk FOREIGN KEY (owner_id) REFERENCES app.owner (id) NOT VALID;\nALTER TYPE app.state ADD VALUE 'failed' AFTER 'new';\nALTER TABLE app.job RENAME TO task;\nALTER TABLE app.event DETACH PARTITION app.event_2026;",
    prior
  );
  const task = r.tables.find((t) => t.key === 'app.task');
  assert.ok(task, 'the renamed table');
  assert.equal(task.previousKey, 'app.job');
  assert.equal(task.known, 'full');
  assert.deepEqual(
    task.columns.map((c) => c.name),
    ['id', 'state', 'detail', 'owner_id'],
    'every column, with the earlier rename'
  );
  assert.ok(task.objects.some((o) => o.kind === 'foreign' && o.change === 'added' && o.flags?.includes('NOT VALID')));
  assert.equal(r.tables.find((t) => t.key === 'app.event_2026')?.partitionChange, 'Detached from app.event');
  assert.deepEqual(r.enums[0].values.map((v) => `${v.value}:${v.change}`), ['new:same', 'failed:added', 'done:same']);
  assert.ok(!r.tables.some((t) => t.key === 'app.tmp'), 'a table created and dropped earlier is gone');
  // The owner table came from search_path: context for the new foreign key, greyed.
  assert.deepEqual(r.context.map((t) => [t.key, t.role]), [['app.owner', 'referenced']]);
  assert.ok(r.edges.some((e) => e.from === 'app.task' && e.to === 'app.owner' && e.change === 'added'));
});

void test('the diff marks added, removed, changed and renamed columns, with old → new fields', () => {
  const r = report(
    'ALTER TABLE t ADD COLUMN c int;\nALTER TABLE t DROP COLUMN b;\nALTER TABLE t ALTER COLUMN a TYPE bigint, ALTER COLUMN a SET DEFAULT 0;\nALTER TABLE t RENAME COLUMN d TO e;',
    ['CREATE TABLE t (a int, b text, d text);']
  );
  const t = r.tables[0];
  const row = (name: string) => t.columns.find((c) => c.name === name);
  assert.equal(row('c')?.change, 'added');
  assert.equal(row('c')?.line, 1);
  assert.equal(row('b')?.change, 'removed');
  assert.equal(row('b')?.line, 2, 'a removed row jumps to its DROP');
  assert.deepEqual(row('a')?.fields, [
    { field: 'type', before: 'integer', after: 'bigint' },
    { field: 'default', after: '0' },
  ]);
  assert.equal(row('e')?.change, 'renamed');
  assert.equal(row('e')?.previousName, 'd');
});

void test('a table no replayed migration created is partly known, and the prior state can be unknown', () => {
  const partial = report('ALTER TABLE legacy ADD COLUMN c int;');
  assert.equal(partial.tables[0].known, 'partial');
  const unknown = report('ALTER TABLE t ADD COLUMN c int;', ['CREATE TABLE t (a int);'], { priorKnown: false });
  assert.equal(unknown.tables[0].known, 'partial');
  assert.ok(unknown.notes.some((note) => /prior state unknown/i.test(note)));
});

void test('a modified migration diffs its old version against its new one', () => {
  const r = report('CREATE TABLE t (a int, b text);', [], { before: 'CREATE TABLE t (a int);' });
  assert.equal(r.tables[0].change, 'changed');
  assert.deepEqual(r.tables[0].columns.map((c) => `${c.name}:${c.change}`), ['a:same', 'b:added']);
});

void test('DO blocks and dynamic SQL make tables, or the whole state, uncertain', () => {
  const named = report("DO $$ BEGIN IF NOT EXISTS (SELECT 1) THEN ALTER TABLE t ADD COLUMN c int; END IF; END $$;", ['CREATE TABLE t (a int);']);
  assert.match(named.tables[0].uncertain?.[0] ?? '', /changed in a DO block \(99_change\.sql line 1\)/);
  const dynamic = report("DO $$ BEGIN EXECUTE format('ALTER TABLE %I ADD c int', 't'); END $$;");
  assert.ok(dynamic.notes.some((note) => /^State uncertain after 99_change\.sql line 1: dynamic SQL/.test(note)));
  // A procedure with DDL makes the tables it names uncertain when a later migration calls it, not when it is defined.
  const proc = "CREATE PROCEDURE grow() LANGUAGE plpgsql AS $$ BEGIN ALTER TABLE t ADD COLUMN z int; END $$;";
  assert.equal(report(proc, ['CREATE TABLE t (a int);']).tables.length, 0);
  const called = report('CALL grow();', ['CREATE TABLE t (a int);', proc]);
  assert.match(called.tables[0].uncertain?.[0] ?? '', /changed by grow/);
  // A plain notice is not a schema change.
  assert.deepEqual(report("DO $$ BEGIN RAISE NOTICE 'x'; END $$;").notes, []);
});

void test('linkRoutines leaves the files it read unchanged', () => {
  const files = [pg().read('a.sql', "CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN EXECUTE 'x'; END $$;"), pg().read('b.sql', 'SELECT f();')];
  const linked = linkRoutines(files);
  assert.equal(files[1].ops.length, 1);
  assert.equal(linked[1].ops.at(-1)?.op, 'uncertain');
});

void test('non-schema statements are listed: routines, backfills, DO blocks, comments and grants', () => {
  const r = report(
    "CREATE OR REPLACE PROCEDURE wallet.seal_ranges(p_sealed int) LANGUAGE plpgsql AS $$ BEGIN NULL; END $$;\nUPDATE t SET a = 1 WHERE a IS NULL;\nINSERT INTO t VALUES (1);\nDO $$ BEGIN NULL; END $$;\nCOMMENT ON TABLE t IS 'x';\nGRANT SELECT ON t TO reader;",
    ['CREATE TABLE t (a int);']
  );
  assert.deepEqual(
    r.operations.map((op) => `${op.kind}:${op.label}`),
    ['procedure:wallet.seal_ranges(p_sealed integer)', 'update:t', 'insert:t', 'do:DO block', 'comment:table', 'grant:grant']
  );
});

// ── Risk rules: each fires on an existing table, and stays quiet where it would be a false alarm ──

const T = 'CREATE TABLE t (id bigint PRIMARY KEY, a int, s varchar(50), note text);';

void test('drop table and drop column: data is lost, unless created in this same file', () => {
  assert.ok(has(report('DROP TABLE t;', [T]), 'drop-table'));
  assert.ok(has(report('ALTER TABLE t DROP COLUMN a;', [T]), 'drop-column'));
  assert.ok(!has(report('CREATE TABLE scratch (x int);\nDROP TABLE scratch;'), 'drop-table'));
  assert.ok(!has(report('ALTER TABLE t ADD COLUMN tmp int;\nALTER TABLE t DROP COLUMN tmp;', [T]), 'drop-column'));
  // A table not in the prior state counts as existing: it may come from another folder.
  assert.ok(has(report('DROP TABLE elsewhere;'), 'drop-table'));
});

void test('ADD COLUMN NOT NULL without a default fails on rows; a volatile default rewrites the table', () => {
  assert.ok(has(report('ALTER TABLE t ADD COLUMN b int NOT NULL;', [T]), 'add-column-not-null'));
  assert.ok(!has(report("ALTER TABLE t ADD COLUMN b int NOT NULL DEFAULT 0;", [T]), 'add-column-not-null'));
  assert.ok(!has(report('CREATE TABLE n (id int);\nALTER TABLE n ADD COLUMN b int NOT NULL;'), 'add-column-not-null'));
  assert.ok(has(report('ALTER TABLE t ADD COLUMN u uuid NOT NULL DEFAULT gen_random_uuid();', [T]), 'add-column-volatile-default'));
  assert.ok(has(report('ALTER TABLE t ADD COLUMN n bigserial;', [T]), 'add-column-volatile-default'));
  assert.ok(!has(report('ALTER TABLE t ADD COLUMN at timestamptz NOT NULL DEFAULT now();', [T]), 'add-column-volatile-default'), 'now() is stable');
  assert.ok(!has(report('ALTER TABLE t ADD COLUMN at timestamptz NOT NULL DEFAULT now();', [T]), 'add-column-not-null'));
});

void test('ALTER COLUMN TYPE: a rewrite, a narrowing, or nothing for a binary-coercible change', () => {
  const rewrite = report('ALTER TABLE t ALTER COLUMN a TYPE bigint;', [T]);
  assert.deepEqual(rules(rewrite), ['alter-column-type']);
  assert.match(rewrite.risks[0].message, /rewrites/);
  const narrow = report('ALTER TABLE t ALTER COLUMN s TYPE varchar(20);', [T]);
  assert.ok(narrow.risks.some((r) => /Narrows/.test(r.message)));
  assert.deepEqual(rules(report('ALTER TABLE t ALTER COLUMN s TYPE varchar(80);', [T])), [], 'a longer varchar is free');
  assert.deepEqual(rules(report('ALTER TABLE t ALTER COLUMN s TYPE text;', [T])), [], 'varchar to text is free');
  assert.ok(report('ALTER TABLE n ALTER COLUMN v TYPE numeric(10, 2);', ['CREATE TABLE n (v numeric(12, 2));']).risks.some((r) => /Narrows/.test(r.message)));
  assert.equal(report('ALTER TABLE unknown_t ALTER COLUMN x TYPE int;').risks[0].severity, 'note', 'the type before is unknown');
  assert.deepEqual(rules(report('CREATE TABLE n (a int);\nALTER TABLE n ALTER COLUMN a TYPE bigint;')), [], 'a table created here');
});

void test('SET NOT NULL scans under a lock, unless the column is new, already NOT NULL, or a valid CHECK proves it', () => {
  assert.ok(has(report('ALTER TABLE t ALTER COLUMN a SET NOT NULL;', [T]), 'set-not-null'));
  assert.ok(!has(report('ALTER TABLE t ALTER COLUMN id SET NOT NULL;', [T]), 'set-not-null'));
  assert.ok(!has(report('ALTER TABLE t ADD COLUMN b int;\nALTER TABLE t ALTER COLUMN b SET NOT NULL;', [T]), 'set-not-null'));
  assert.ok(
    !has(report('ALTER TABLE t ALTER COLUMN a SET NOT NULL;', [T, 'ALTER TABLE t ADD CONSTRAINT a_nn CHECK (a IS NOT NULL) NOT VALID;\nALTER TABLE t VALIDATE CONSTRAINT a_nn;']), 'set-not-null')
  );
  assert.ok(has(report('ALTER TABLE t ALTER COLUMN a SET NOT NULL;', [T, 'ALTER TABLE t ADD CONSTRAINT a_nn CHECK (a IS NOT NULL) NOT VALID;']), 'set-not-null'), 'not validated yet');
});

void test('CREATE INDEX without CONCURRENTLY blocks writes on an existing table only', () => {
  assert.ok(has(report('CREATE INDEX t_a_idx ON t (a);', [T]), 'index-blocks-writes'));
  assert.ok(!has(report('CREATE INDEX CONCURRENTLY t_a_idx ON t (a);', [T]), 'index-blocks-writes'));
  assert.ok(!has(report('CREATE TABLE n (a int);\nCREATE INDEX n_a_idx ON n (a);'), 'index-blocks-writes'));
  assert.ok(!has(report('CREATE INDEX t_a_idx ON ONLY t (a);', [T]), 'index-blocks-writes'), 'ON ONLY builds no index on partitions');
  assert.ok(has(report('ALTER TABLE t ADD CONSTRAINT t_a_key UNIQUE (a);', [T]), 'index-blocks-writes'));
  assert.ok(!has(report('ALTER TABLE t ADD CONSTRAINT t_a_key UNIQUE USING INDEX t_a_idx;', [T]), 'index-blocks-writes'));
  assert.ok(has(report('ALTER TABLE t ADD COLUMN code text UNIQUE;', [T]), 'index-blocks-writes'), 'a new unique column builds an index');
  assert.ok(!has(report('CREATE TABLE n (a int);\nALTER TABLE n ADD COLUMN code text UNIQUE;'), 'index-blocks-writes'));
});

void test('CREATE INDEX CONCURRENTLY inside a transaction block fails', () => {
  assert.ok(has(report('BEGIN;\nCREATE INDEX CONCURRENTLY t_a_idx ON t (a);\nCOMMIT;', [T]), 'concurrent-index-in-transaction'));
  assert.ok(!has(report('BEGIN;\nALTER TABLE t ADD COLUMN b int;\nCOMMIT;\nCREATE INDEX CONCURRENTLY t_b_idx ON t (b);', [T]), 'concurrent-index-in-transaction'));
});

void test('FOREIGN KEY and CHECK without NOT VALID take a long lock on an existing table', () => {
  assert.ok(has(report('ALTER TABLE t ADD CONSTRAINT t_a_check CHECK (a > 0);', [T]), 'constraint-validates'));
  assert.ok(has(report('ALTER TABLE t ADD CONSTRAINT t_fk FOREIGN KEY (a) REFERENCES u (id);', [T]), 'constraint-validates'));
  assert.ok(!has(report('ALTER TABLE t ADD CONSTRAINT t_fk FOREIGN KEY (a) REFERENCES u (id) NOT VALID;', [T]), 'constraint-validates'));
  assert.ok(!has(report('CREATE TABLE n (a int);\nALTER TABLE n ADD CONSTRAINT n_check CHECK (a > 0);'), 'constraint-validates'));
  assert.ok(!has(report('ALTER TABLE t ADD COLUMN u_id bigint REFERENCES u (id);', [T]), 'constraint-validates'), 'a new, empty column');
});

void test('renaming a column or table breaks code that uses the old name; not for one created here', () => {
  assert.ok(has(report('ALTER TABLE t RENAME COLUMN a TO b;', [T]), 'rename'));
  assert.ok(has(report('ALTER TABLE t RENAME TO t2;', [T]), 'rename'));
  assert.ok(!has(report('CREATE TABLE n (a int);\nALTER TABLE n RENAME COLUMN a TO b;'), 'rename'));
  assert.ok(!has(report('ALTER TABLE t RENAME CONSTRAINT t_pkey TO t_pk;', [T]), 'rename'));
});

void test('ALTER TYPE … ADD VALUE inside a transaction is a note; outside one, nothing', () => {
  const inside = report("BEGIN;\nALTER TYPE s ADD VALUE 'c';\nCOMMIT;", ["CREATE TYPE s AS ENUM ('a');"]);
  assert.deepEqual(inside.risks.map((r) => [r.rule, r.severity, r.line]), [['enum-value-in-transaction', 'note', 2]]);
  assert.deepEqual(report("ALTER TYPE s ADD VALUE 'c';", ["CREATE TYPE s AS ENUM ('a');"]).risks, []);
});

void test('an UPDATE with no WHERE over an existing table is unbatched; with a WHERE, or on a new table, it is not', () => {
  assert.ok(has(report('UPDATE t SET a = 0;', [T]), 'unbatched-update'));
  assert.ok(!has(report('UPDATE t SET a = 0 WHERE a IS NULL;', [T]), 'unbatched-update'));
  assert.ok(!has(report('CREATE TABLE n (a int);\nUPDATE n SET a = 0;'), 'unbatched-update'));
});

void test('each risk note names its statement line', () => {
  const r = report('ALTER TABLE t ADD COLUMN b int;\n\nDROP TABLE t;', [T]);
  assert.deepEqual(r.risks.map((risk) => [risk.rule, risk.line]), [['drop-table', 3]]);
});

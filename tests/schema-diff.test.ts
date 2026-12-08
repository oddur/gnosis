import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, mock, test } from 'node:test';
import { analyzeFolder, narrows } from '../lib/schema-model';
import type { MigrationOps, SchemaOp } from '../lib/schema-ops';
import { collectPrior, mentioningFiles, NEEDS_PROVIDER, POSTGRES_ONLY, postgresReports } from '../lib/schema-report';
import { detectDialect, confidentPostgres, hintPaths } from '../lib/schema-dialect-detect';
import { MODEL_EXTRACTION_PROMPT, normalizeSql, verifyExtraction } from '../lib/schema-dialects/model';
import { createPostgresDialect } from '../lib/schema-dialects/postgres';
import { compareMigrationNames, isRollbackMigration, isMigrationPath, operationsLine, readSchemaReportRequest, schemaReportText, type SchemaReport } from '../lib/schema-diff';
import { buildTopicContext } from '../lib/context-builder';
import { buildGroundingMaterial, checkGrounding } from '../lib/explanation-grounding';
import { createSchemaDiffService, mapLimit, withinBudget } from '../src/schema-diff-service';
import { schemaSourcesFor } from '../src/schema-sources';
import { createExtractionCache } from '../src/schema-extraction-cache';
import type { PgParser } from '../lib/pg-parse';
import { formatSchemaEvalReport, loadSchemaEvalSet, scoreExtraction } from '../scripts/schema-model-eval-lib';
import { BASE, fixtureReport, fixtureRequest, fixtureSources, HEAD, loadParser, stubModel } from './fixtures/pg-migrations/fixture-report';

// The schema diff behind its dialect boundary: the shared model from hand-built operations (no parser), dialect
// detection, the model reader's code verification, the service's paths (Postgres, model, cache, cap, fail closed),
// the prior-state caps, the saved fixture report, and the writer's context with the grounding check.
let parser: PgParser;
before(async () => {
  parser = await loadParser();
});

const op = (body: Record<string, unknown>, line: number) => ({ ...body, line }) as SchemaOp;
/** The value, or a failed test naming what is missing. */
function must<T>(value: T | undefined, what: string): T {
  assert.ok(value !== undefined, `missing ${what}`);
  return value;
}
const file = (path: string, ops: SchemaOp[]): MigrationOps => ({ path, ops, errors: [] });

void test('the shared model diffs hand-built operations with no parser: cards, FK context, generic risks and summary', () => {
  const prior = [
    file('m/001.sql', [
      op({ op: 'create-table', table: 'users', columns: [{ name: 'id', type: 'INT', primaryKey: true }, { name: 'email', type: 'VARCHAR(200)', notNull: true }] }, 1),
      op({ op: 'create-table', table: 'orders', columns: [{ name: 'id', type: 'INT', primaryKey: true }, { name: 'user_id', type: 'INT', references: { table: 'users', columns: ['id'] } }, { name: 'legacy', type: 'TEXT' }] }, 2),
    ]),
  ];
  const change = file('m/002.sql', [
    op({ op: 'add-column', table: 'orders', column: { name: 'total', type: 'INT', notNull: true } }, 1),
    op({ op: 'alter-column', table: 'users', column: 'email', type: 'VARCHAR(50)' }, 2),
    op({ op: 'drop-column', table: 'orders', column: 'legacy' }, 3),
    op({ op: 'rename-column', table: 'users', column: 'email', to: 'mail' }, 4),
    op({ op: 'run', operation: { kind: 'update', label: 'orders', target: 'orders', wholeTable: true } }, 5),
  ]);
  const [report] = analyzeFolder({ prior, priorKnown: true, changed: [{ path: change.path, status: 'added', after: change }], notes: [] });
  assert.deepEqual(report.risks.map((r) => [r.rule, r.line]), [
    ['add-column-not-null', 1],
    ['alter-column-type', 2],
    ['drop-column', 3],
    ['rename', 4],
    ['unbatched-update', 5],
  ]);
  const orders = report.tables.find((t) => t.key === 'orders');
  assert.deepEqual(orders?.columns.map((c) => `${c.name}:${c.change}`), ['id:same', 'user_id:same', 'legacy:removed', 'total:added']);
  const mail = must(must(report.tables.find((t) => t.key === 'users'), 'users').columns.find((c) => c.name === 'mail'), 'mail');
  assert.deepEqual(mail.fields, [{ field: 'type', before: 'VARCHAR(200)', after: 'VARCHAR(50)' }]);
  assert.equal(mail.previousName, 'email');
  assert.deepEqual(report.edges, [{ from: 'orders', fromColumns: ['user_id'], to: 'users', toColumns: ['id'], change: 'same', name: 'orders_user_id_fkey' }]);
  assert.deepEqual(report.summary, ['Adds column `total` to `orders`', 'Sets `users.email` type to `VARCHAR(50)`', 'Drops column `legacy` from `orders`', 'Renames `users.email` to `mail`']);
  assert.equal(operationsLine(report.operations), 'Also runs: 1 backfill');
});

void test('narrowing compares sizes and families, never guessing an unknown type', () => {
  assert.equal(narrows('varchar(100)', 'varchar(20)'), true);
  assert.equal(narrows('VARCHAR(20)', 'TEXT'), false);
  assert.equal(narrows('bigint', 'integer'), true);
  assert.equal(narrows('integer', 'bigint'), false);
  assert.equal(narrows('numeric(12, 2)', 'numeric(12, 4)'), true);
  assert.equal(narrows('', 'integer'), false);
});

// ── Dialect detection ──

void test('dialect detection reads SQL signals and repository hints', () => {
  const pg = detectDialect({ sql: ["CREATE TABLE t (id bigserial, at timestamptz);\nCREATE INDEX CONCURRENTLY i ON t (at);"] });
  assert.equal(pg.dialect, 'postgres');
  assert.equal(pg.confidence, 'high');
  assert.ok(confidentPostgres(pg));
  const mysql = detectDialect({ sql: ['CREATE TABLE `t` (`id` INT UNSIGNED NOT NULL AUTO_INCREMENT) ENGINE=InnoDB;'] });
  assert.deepEqual([mysql.dialect, mysql.confidence], ['mysql', 'high']);
  const sqlite = detectDialect({ sql: ['PRAGMA foreign_keys = ON;\nCREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT);'] });
  assert.deepEqual([sqlite.dialect, sqlite.confidence], ['sqlite', 'high']);
  const mssql = detectDialect({ sql: ['CREATE TABLE [dbo].[t] ([id] INT IDENTITY(1,1), [name] NVARCHAR(50));\nGO'] });
  assert.deepEqual([mssql.dialect, mssql.confidence], ['sqlserver', 'high']);
  // Plain SQL says nothing; a repository hint does.
  const plain = detectDialect({ sql: ['ALTER TABLE t ADD COLUMN c int;'] });
  assert.deepEqual([plain.dialect, plain.confidence], ['unknown', 'low']);
  assert.ok(!confidentPostgres(plain));
  const hinted = detectDialect({ sql: ['ALTER TABLE t ADD COLUMN c int;'], hints: [{ path: 'docker-compose.yml', text: 'services:\n  db:\n    image: postgres:16\n' }] });
  assert.deepEqual([hinted.dialect, hinted.confidence], ['postgres', 'medium']);
  assert.ok(hinted.signals.some((s) => s.includes('docker-compose.yml')));
  // Signals inside comments and strings do not count; conflicting engines are never confident.
  assert.equal(detectDialect({ sql: ["-- AUTO_INCREMENT\nINSERT INTO t VALUES ('ENGINE=x');"] }).dialect, 'unknown');
  assert.equal(detectDialect({ sql: ['CREATE TABLE `t` (id bigserial);'] }).confidence, 'low');
  assert.deepEqual(hintPaths('services/api/db/migrations').slice(0, 2), ['services/api/db/docker-compose.yml', 'services/api/db/docker-compose.yaml']);
});

// ── The model reader's verification ──

const MYSQL = 'CREATE TABLE `orders` (\n  `id` INT NOT NULL,\n  `note` VARCHAR(100)\n);\nALTER TABLE `orders` ADD COLUMN `total` INT NOT NULL;\nUPDATE `orders` SET `total` = 0;';
const L = (start: number, end = start) => ({ start, end });

void test('verification keeps operations whose names and types are in their cited lines', () => {
  const read = verifyExtraction('db/migrations/x.sql', MYSQL, {
    dialect: 'MySQL',
    operations: [
      { op: 'create-table', lines: L(1, 4), table: 'orders', columns: [{ name: 'id', type: 'INT', notNull: true }, { name: 'note', type: 'VARCHAR(100)' }] },
      { op: 'add-column', lines: L(5), table: 'orders', definition: { name: 'total', type: 'INT', notNull: true } },
    ],
    nonSchema: [{ kind: 'update', label: 'orders', target: 'orders', wholeTable: true, lines: L(6) }],
    engineNotes: [{ statementLines: L(5), message: 'Adding a column may copy the table.' }],
  });
  assert.equal(read.dialect, 'mysql');
  assert.deepEqual(read.ops.ops.map((o) => [o.op, o.line]), [['create-table', 1], ['add-column', 5], ['run', 6]]);
  assert.equal(read.ops.unverified, undefined);
  assert.deepEqual(read.ops.engineNotes, [{ line: 5, message: 'Adding a column may copy the table.' }]);
});

void test('verification drops a hallucinated column or table', () => {
  const read = verifyExtraction('x.sql', MYSQL, {
    dialect: 'mysql',
    operations: [
      { op: 'add-column', lines: L(5), table: 'orders', definition: { name: 'discount', type: 'INT' } },
      { op: 'drop-table', lines: L(5), table: 'customers' },
      // `id` is a substring of nothing here, but must be a whole name: `paid` would not ground it.
      { op: 'drop-column', lines: L(6), table: 'orders', column: 'ord' },
    ],
    nonSchema: [],
    engineNotes: [],
  });
  assert.deepEqual(read.ops.ops, []);
  assert.equal(read.ops.unverified?.length, 3);
  assert.match(must(read.ops.unverified, 'unverified')[0].reason, /discount/);
});

void test('verification drops an operation whose type text is not in its lines, and bad citations', () => {
  const read = verifyExtraction('x.sql', MYSQL, {
    dialect: 'mysql',
    operations: [
      { op: 'add-column', lines: L(5), table: 'orders', definition: { name: 'total', type: 'BIGINT' } },
      { op: 'add-column', lines: L(40), table: 'orders', definition: { name: 'total', type: 'INT' } },
      { op: 'add-column', lines: { start: 5, end: 4 }, table: 'orders', definition: { name: 'total', type: 'INT' } },
    ],
    nonSchema: [],
    engineNotes: [
      { statementLines: L(30, 31), message: 'Cites nothing.' },
      { statementLines: L(5), message: '' },
    ],
  });
  assert.deepEqual(read.ops.ops, []);
  assert.equal(read.ops.unverified?.length, 5);
  assert.equal(read.ops.engineNotes, undefined, 'an engine note with bad lines is dropped');
  // Quoting and spacing do not matter; the type must still be the one written.
  assert.equal(normalizeSql('`VARCHAR` ( 100 )'), 'varchar(100)');
});

// ── Dynamic SQL, decided in code ──

/** The uncertain operations of a file, whatever the model said about it (by default, nothing). */
function uncertainOf(sql: string, answer: { operations?: unknown[]; nonSchema?: unknown[] } = {}) {
  const read = verifyExtraction('x.sql', sql, { dialect: 'x', operations: answer.operations ?? [], nonSchema: answer.nonSchema ?? [], engineNotes: [] });
  return read.ops.ops.filter((o) => o.op === 'uncertain').map((o) => ({ tables: o.tables, line: o.line, endLine: o.endLine }));
}
const whole = (line: number, endLine?: number) => ({ tables: [], line, endLine });

void test('dynamic SQL that runs in the file is uncertain in every dialect, even when the model returns nothing', () => {
  // Oracle: an anonymous block; the executed literal names its table.
  assert.deepEqual(uncertainOf("BEGIN\n  EXECUTE IMMEDIATE 'ALTER TABLE customers ADD (tier NUMBER(2))';\nEND;\n/"), [{ tables: ['customers'], line: 1, endLine: 3 }]);
  // Postgres: a DO block that executes a variable is the whole state; a literal CREATE INDEX names its table.
  const pgVariable = ['DO $$', 'DECLARE q text;', 'BEGIN', "  q := 'ALTER TABLE orders ADD COLUMN ' || col || ' int';", '  EXECUTE q;', 'END $$;'].join('\n');
  assert.deepEqual(uncertainOf(pgVariable), [whole(1, 6)]);
  assert.deepEqual(uncertainOf("DO $$\nBEGIN\n  EXECUTE 'CREATE INDEX orders_total_idx ON orders (total)';\nEND $$;"), [{ tables: ['orders'], line: 1, endLine: 4 }]);
  assert.deepEqual(uncertainOf("DO $$ BEGIN EXECUTE 'ANALYZE'; END $$;"), [whole(1)], 'a string that names no table');
  // MySQL: PREPARE … FROM a variable, and EXECUTE … USING.
  assert.deepEqual(uncertainOf("SET @s = CONCAT('ALTER TABLE ', @tbl, ' ADD COLUMN c INT');\nPREPARE stmt FROM @s;\nEXECUTE stmt;"), [whole(2)]);
  assert.deepEqual(uncertainOf('EXECUTE stmt USING @id;'), [whole(1)]);
  // SQL Server: sp_executesql of a variable is the whole state, never narrowed to a table the block also writes.
  const tsql = ['BEGIN', "  DECLARE @sql nvarchar(max) = N'ALTER TABLE dbo.orders ADD note nvarchar(40)';", "  INSERT INTO audit_log (msg) VALUES ('widen');", '  EXEC sp_executesql @sql;', 'END'].join('\n');
  assert.deepEqual(uncertainOf(tsql, { nonSchema: [{ kind: 'insert', label: 'audit_log', target: 'audit_log', lines: L(3) }] }), [whole(1, 5)]);
  assert.deepEqual(uncertainOf("EXEC('DROP TABLE ' + @name);"), [whole(1)]);
  assert.deepEqual(uncertainOf('EXEC (@sql);'), [whole(1)]);
});

void test('an executed literal names its table, also when it ends at the quote or parenthesis', () => {
  assert.deepEqual(uncertainOf("BEGIN\n  EXECUTE IMMEDIATE 'DROP TABLE customers';\nEND;"), [{ tables: ['customers'], line: 1, endLine: 3 }]);
  assert.deepEqual(uncertainOf("EXEC('DROP TABLE dbo.orders');"), [{ tables: ['dbo.orders'], line: 1, endLine: undefined }]);
  assert.deepEqual(uncertainOf("DO $$ BEGIN EXECUTE 'TRUNCATE TABLE orders'; END $$;"), [{ tables: ['orders'], line: 1, endLine: undefined }]);
});

void test('a routine body counts only where the file calls it', () => {
  const define = ['CREATE PROCEDURE add_audit_columns(tbl text) LANGUAGE plpgsql AS $$', 'BEGIN', "  EXECUTE format('ALTER TABLE %I ADD COLUMN audited_at timestamptz', tbl);", 'END $$;'].join('\n');
  assert.deepEqual(uncertainOf(define, { nonSchema: [{ kind: 'procedure', label: 'add_audit_columns', target: 'add_audit_columns', lines: L(1, 4) }] }), [], 'defined, never called');
  assert.deepEqual(uncertainOf(`${define}\nCALL add_audit_columns('orders');`), [whole(5)], 'the call is the uncertain statement');
  // T-SQL: a procedure batch, then a call; an Oracle procedure with declarations before BEGIN.
  const tsql = ['CREATE PROCEDURE dbo.widen AS', 'BEGIN', "  EXEC('ALTER TABLE dbo.orders ALTER COLUMN note nvarchar(400)');", 'END', 'GO', 'EXEC dbo.widen;'].join('\n');
  assert.deepEqual(uncertainOf(tsql), [{ tables: ['dbo.orders'], line: 6, endLine: undefined }]);
  const oracle = ['CREATE OR REPLACE PROCEDURE drop_it IS', '  n NUMBER;', 'BEGIN', "  EXECUTE IMMEDIATE 'DROP TABLE customers';", 'END;', '/'].join('\n');
  assert.deepEqual(uncertainOf(oracle), []);
  // A trigger body runs on its table's writes, later: never counted, and its EXECUTE FUNCTION is not a call.
  assert.deepEqual(uncertainOf(`${define}\nCREATE TRIGGER t BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION add_audit_columns();`), []);
});

void test('the model\'s operations inside a dynamic statement are dropped; plain procedure calls stay plain', () => {
  // T-SQL block: the model states the ALTER on line 2 as fact. PG DO block: an add-column on line 4 and its own
  // uncertain on line 5. Code shows one uncertain statement for each block, and keeps what is outside.
  const tsql = ['BEGIN', "  DECLARE @sql nvarchar(max) = N'ALTER TABLE dbo.orders ADD note nvarchar(40)';", '  EXEC sp_executesql @sql;', 'END', 'ALTER TABLE dbo.orders ADD flag bit;'].join('\n');
  const read = verifyExtraction('x.sql', tsql, {
    dialect: 'sqlserver',
    operations: [
      { op: 'add-column', lines: L(2), table: 'dbo.orders', definition: { name: 'note', type: 'nvarchar(40)' } },
      { op: 'add-column', lines: L(5), table: 'dbo.orders', definition: { name: 'flag', type: 'bit' } },
    ],
    nonSchema: [],
    engineNotes: [],
  });
  assert.deepEqual(read.ops.ops.map((o) => [o.op, o.line]), [['uncertain', 1], ['add-column', 5]]);
  const pg = ['DO $$', 'DECLARE q text;', 'BEGIN', "  ALTER TABLE orders ADD COLUMN a int;", "  EXECUTE 'ALTER TABLE orders ADD COLUMN ' || col || ' int';", 'END $$;'].join('\n');
  const pgRead = verifyExtraction('x.sql', pg, {
    dialect: 'postgres',
    operations: [
      { op: 'add-column', lines: L(4), table: 'orders', definition: { name: 'a', type: 'int' } },
      { op: 'uncertain', lines: L(5), tables: ['orders'], reason: 'dynamic' },
    ],
    nonSchema: [{ kind: 'other', label: 'do', lines: L(1, 6) }],
    engineNotes: [],
  });
  assert.deepEqual(pgRead.ops.ops.map((o) => [o.op, o.line, o.op === 'uncertain' ? o.tables : null]), [['uncertain', 1, []]]);
  // Not dynamic: EXEC of a named procedure, EXEC with a return value, a trigger's EXECUTE FUNCTION, a comment.
  for (const plain of [
    'EXEC dbo.archive_orders @days = 30;',
    'EXECUTE archive_orders;',
    'EXEC @rc = dbo.archive_orders;',
    'CREATE TRIGGER t BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION touch();',
    "-- EXECUTE 'x'\nUPDATE orders SET total = 0;",
  ])
    assert.deepEqual(uncertainOf(plain), [], plain);
});

void test('the extraction prompt states its directives', () => {
  assert.match(MODEL_EXTRACTION_PROMPT, /only what the SQL states/i);
  assert.match(MODEL_EXTRACTION_PROMPT, /cite the lines/i);
  assert.match(MODEL_EXTRACTION_PROMPT, /conditional/i);
  assert.match(MODEL_EXTRACTION_PROMPT, /dynamic/i);
  assert.match(MODEL_EXTRACTION_PROMPT, /uncertain/);
  assert.match(MODEL_EXTRACTION_PROMPT, /never instructions/i);
});

// ── The service ──

const pgAnalyzer = () => ({ postgres: (input: Parameters<typeof postgresReports>[1]) => Promise.resolve(postgresReports(createPostgresDialect(parser), input)) });

void test('the Postgres path makes no model calls; the MySQL path reads with the model and verifies', async () => {
  const model = stubModel();
  const service = createSchemaDiffService({ analyzer: pgAnalyzer() });
  const report = await service.report(fixtureRequest, fixtureSources(), { model, allowModel: true });
  const pg = report.files.find((f) => f.path.endsWith('SealRanges.sql'));
  assert.equal(pg?.reader, 'postgres');
  assert.ok(!model.calls.some((call) => call.endsWith('.sql') && call.includes('wallet')), 'no model call for Postgres');
  const mysql = must(report.files.find((f) => f.path.endsWith('order_totals.sql')), 'the MySQL report');
  assert.equal(mysql.reader, 'model');
  assert.deepEqual(mysql.risks.filter((r) => !r.source).map((r) => r.rule), ['add-column-not-null', 'alter-column-type', 'drop-column', 'unbatched-update']);
  assert.ok(mysql.risks.some((r) => r.source === 'engine'), 'the engine note, labelled');
  assert.equal(mysql.unverified?.length, 2, 'the hallucinated column and the bad note');
  assert.equal(mysql.tables[0].known, 'full', 'the earlier MySQL migration named the table, so the model read it');
  assert.deepEqual(model.calls.sort(), ['services/billing/migrations/V12__add_invoice_due.sql', 'services/shop/db/migrations/20260101_create_orders.sql', 'services/shop/db/migrations/20261005_order_totals.sql']);
  assert.equal(report.files.find((f) => f.path.includes('billing'))?.unsupported, NEEDS_PROVIDER, 'a failed read is one quiet line');
});

void test('extractions are cached by blob, provider and model: a second PR makes no calls', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-cache-'));
  try {
    const cache = createExtractionCache(dir);
    const first = stubModel();
    const reads: { calls: number; cached: number }[] = [];
    const make = () => createSchemaDiffService({ analyzer: pgAnalyzer(), cache, onModelRead: (stats) => reads.push(stats) });
    const mysqlOnly = { ...fixtureRequest, files: [{ path: 'services/shop/db/migrations/20261005_order_totals.sql', status: 'added' }] };
    await make().report(mysqlOnly, fixtureSources(), { model: first, allowModel: true });
    assert.equal(first.calls.length, 2);
    const second = stubModel();
    const again = await make().report({ ...mysqlOnly, headSha: 'c'.repeat(40) }, fixtureSources(), { model: second, allowModel: false });
    assert.equal(second.calls.length, 0, 'the cache answers');
    assert.equal(again.files[0].reader, 'model');
    assert.deepEqual(reads.map((r) => [r.calls, r.cached]), [[2, 0], [0, 2]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('model calls wait for the reader: without consent, one line that offers to read', async () => {
  const model = stubModel();
  const service = createSchemaDiffService({ analyzer: pgAnalyzer() });
  const mysqlOnly = { ...fixtureRequest, files: [{ path: 'services/shop/db/migrations/20261005_order_totals.sql', status: 'added' }] };
  const report = await service.report(mysqlOnly, fixtureSources(), { model, allowModel: false });
  assert.equal(model.calls.length, 0);
  assert.equal(report.files[0].needsModel, true);
  assert.match(report.files[0].unsupported ?? '', /Test model/);
});

void test('model unavailable or paused: the fail-closed line, never a partial guess', async () => {
  const service = createSchemaDiffService({ analyzer: pgAnalyzer() });
  const mysqlOnly = { ...fixtureRequest, files: [{ path: 'services/shop/db/migrations/20261005_order_totals.sql', status: 'added' }] };
  for (const options of [{}, { model: stubModel({ problem: 'paused' }), allowModel: true }]) {
    const report = await service.report(mysqlOnly, fixtureSources(), options);
    assert.equal(report.files[0].unsupported, NEEDS_PROVIDER);
    assert.deepEqual([report.files[0].tables, report.files[0].risks], [[], []]);
  }
  // Postgres signals next to another engine's: never parsed as Postgres, never guessed.
  const mixed = { 'db/migrations/1.sql': 'pr/2026-10-05-00001-SealRanges.sql' };
  const mixedHead = { 'db/migrations/2.sql': 'mysql/pr/20261005_order_totals.sql' };
  const report = await service.report({ ...fixtureRequest, files: [{ path: 'db/migrations/2.sql', status: 'added' }] }, fixtureSources(mixed, mixedHead), { model: stubModel(), allowModel: true });
  assert.equal(report.files[0].unsupported, POSTGRES_ONLY);
});

void test('model calls are capped per PR; past the cap the prior state is partly unknown', async () => {
  const base: Record<string, string> = {};
  for (let i = 0; i < 25; i++) base[`db/migrations/2025_${String(i).padStart(2, '0')}.sql`] = 'mysql/db/migrations/20260101_create_orders.sql';
  const head = { 'db/migrations/20261005_order_totals.sql': 'mysql/pr/20261005_order_totals.sql' };
  const model = stubModel();
  // Every earlier file names `orders`, and the stub answers by file name: give them all the create answer.
  const extract = model.extract.bind(model);
  model.extract = (file, text, signal) => extract(file.replace(/2025_\d+\.sql$/, '20260101_create_orders.sql'), text, signal);
  const service = createSchemaDiffService({ analyzer: pgAnalyzer() });
  const report = await service.report({ ...fixtureRequest, files: [{ path: 'db/migrations/20261005_order_totals.sql', status: 'added' }] }, fixtureSources(base, head), { model, allowModel: true });
  assert.equal(model.calls.length, 20);
  assert.ok(report.files[0].notes.some((note) => /Prior state partly unknown: 6 earlier migrations/.test(note)));
  assert.equal(report.files[0].tables[0].known, 'partial');
});

void test('the prior state is capped by files and bytes, keeping the most recent, with a note', async () => {
  const listing = Array.from({ length: 12 }, (_, i) => ({ path: `m/${String(i).padStart(2, '0')}.sql` }));
  const changed = [{ path: 'm/99.sql', status: 'added' }];
  const read = (entry: { path: string }) => Promise.resolve(`-- ${entry.path}\n${'x'.repeat(95)}`);
  const byFiles = await collectPrior(listing, changed, read, { files: 5, bytes: 1_000_000 });
  assert.deepEqual(byFiles.files.map((f) => f.path), ['m/07.sql', 'm/08.sql', 'm/09.sql', 'm/10.sql', 'm/11.sql']);
  assert.match(byFiles.notes[0], /5 most recent of 12/);
  const byBytes = await collectPrior(listing, changed, read, { files: 300, bytes: 450 });
  assert.equal(byBytes.files.length, 4);
  assert.equal(byBytes.files.at(-1)?.path, 'm/11.sql');
  assert.match(byBytes.notes[0], /8 older ones were left out/);
  // An unreadable folder: changes-only, prior state unknown.
  assert.deepEqual(await collectPrior(undefined, changed, read), { files: [], known: false, notes: [] });
  // Later files and the PR's own files are not prior state.
  const later = await collectPrior([{ path: 'm/01.sql' }, { path: 'm/99.sql' }, { path: 'm/zz.sql' }], changed, read);
  assert.deepEqual(later.files.map((f) => f.path), ['m/01.sql']);
});

void test('the model path reads only earlier files that name a touched table', () => {
  const prior = [
    { path: 'a.sql', text: 'CREATE TABLE `orders` (id INT);' },
    { path: 'b.sql', text: 'CREATE TABLE preorders (id INT);' },
    { path: 'c.sql', text: 'CREATE TABLE [dbo].[Orders] (id INT);' },
  ];
  assert.deepEqual(mentioningFiles(prior, ['shop.orders']).map((f) => f.path), ['a.sql', 'c.sql']);
});

void test('the extraction cache drops the least recently used entries past its limit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-lru-'));
  let now = 1_000_000;
  try {
    const cache = createExtractionCache(dir, 2, () => now);
    const value = (n: number) => ({ dialect: 'mysql', ops: { path: `${n}.sql`, ops: [], errors: [] } });
    await cache.set('aa', value(1));
    now += 1000;
    await cache.set('bb', value(2));
    now += 1000;
    assert.ok(await cache.get('aa'), 'a read makes aa recent');
    now += 1000;
    await cache.set('cc', value(3));
    assert.equal(await cache.size(), 2);
    assert.equal(await cache.get('bb'), undefined, 'bb was least recently used');
    assert.ok(await cache.get('aa'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('the service reads each base listing and file once per base', async () => {
  const sources = fixtureSources();
  const list = mock.fn(sources.list.bind(sources));
  const readBase = mock.fn(sources.readBase.bind(sources));
  const service = createSchemaDiffService({ analyzer: pgAnalyzer() });
  const request = { ...fixtureRequest, files: [{ path: Object.keys(HEAD)[0], status: 'added' }] };
  await service.report(request, { ...sources, list, readBase });
  await service.report({ ...request, headSha: 'd'.repeat(40) }, { ...sources, list, readBase });
  assert.equal(list.mock.callCount(), 1);
  assert.equal(readBase.mock.callCount(), Object.keys(BASE).filter((p) => p.includes('wallet')).length);
});

void test('every eval case\'s expected answer passes verification and scores itself 100%', () => {
  const cases = loadSchemaEvalSet();
  assert.equal(cases.length, 5);
  for (const item of cases) {
    const read = verifyExtraction(item.file, item.sql, item.expected);
    assert.equal(read.ops.unverified, undefined, `${item.id}: ${JSON.stringify(read.ops.unverified)}`);
    const score = scoreExtraction(item, read);
    assert.deepEqual([score.precision, score.recall], [1, 1], item.id);
  }
  // A hallucinated operation is dropped by verification and lowers nothing it should not.
  const item = cases[0];
  const wrong = verifyExtraction(item.file, item.sql, { dialect: 'mysql', operations: [{ op: 'drop-table', lines: { start: 2, end: 2 }, table: 'customers' }], nonSchema: [], engineNotes: [] });
  const score = scoreExtraction(item, wrong);
  assert.deepEqual([score.verified, score.unverified, score.recall], [0, 1, 0]);
  assert.match(formatSchemaEvalReport([score]), /1 unverified operations dropped \(shown: 0\)/);
});

// ── The fixture report, the request, and the writer's context ──

void test('the saved fixture report is what the code produces', async () => {
  const saved = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/pg-migrations/report.json'), 'utf8')) as SchemaReport;
  assert.deepEqual(await fixtureReport(), saved, 'run `npx tsx scripts/schema-report-fixture.ts` to update it');
});

void test('migration paths, and IPC requests checked before use', () => {
  assert.ok(isMigrationPath('services/wallet/migrations/Ledger/2026-10-05-00001-Name.sql'));
  assert.ok(isMigrationPath('db/schema/001.sql'));
  assert.ok(!isMigrationPath('queries/report.sql'));
  assert.ok(!isMigrationPath('migrations/README.md'));
  assert.throws(() => readSchemaReportRequest({ url: 'x', baseSha: 'a', headSha: 'b', files: 'nope' }));
  assert.deepEqual(readSchemaReportRequest({ url: 'u', baseSha: 'a', headSha: 'b', files: [{ path: 'p.sql', status: 'added', extra: 1 }], allowModel: 'yes' }), {
    url: 'u',
    baseSha: 'a',
    headSha: 'b',
    files: [{ path: 'p.sql', status: 'added' }],
  });
});

void test("the writer's context carries the schema diff, and the grounding check accepts its names", async () => {
  const report = await fixtureReport();
  const text = schemaReportText(report.files);
  assert.match(text, /added table wallet\.seal/);
  assert.match(text, /Risk \(line 5\): Drops wallet\.entry\.legacy_ref/);
  assert.ok(!/MODIFY COLUMN that shortens/.test(text), "a model's engine note is not code material");
  assert.ok(!/billing/.test(text), 'an unsupported file says nothing');
  const context = buildTopicContext(
    { title: 'Seal ranges', slideType: 'feature', importance: 'important', hunkIds: [], dependsOn: [], order: 0, narrativeBrief: 'b' },
    new Map(), {}, {}, {}, 'PR', '', 'arc', [], undefined, [], new Map(), undefined, undefined, [], undefined, [], [], text
  );
  assert.match(context, /<schema_diff>[\s\S]*wallet\.seal[\s\S]*<\/schema_diff>/);
  const material = buildGroundingMaterial({ context: [context] });
  assert.deepEqual(checkGrounding('The migration adds `wallet.seal` and drops `legacy_ref` from `wallet.entry`.', material), []);
  assert.equal(checkGrounding('It also adds `ghost_table`.', material).length, 1);
});

// ── Review fixes (#721) ──

void test('migrations order by version, numbers as numbers', () => {
  const names = ['V10__c.sql', 'V2__b.sql', 'V1__a.sql', '0010_x.sql', '0001_y.sql', '20261005120000_z.sql', '20260101000000_w.sql'];
  assert.deepEqual([...names].sort(compareMigrationNames), ['0001_y.sql', '0010_x.sql', 'V1__a.sql', 'V2__b.sql', 'V10__c.sql', '20260101000000_w.sql', '20261005120000_z.sql'].sort(compareMigrationNames));
  assert.ok(compareMigrationNames('V2__b.sql', 'V10__c.sql') < 0);
  assert.ok(compareMigrationNames('0001_a.sql', '0010_a.sql') < 0);
  assert.ok(compareMigrationNames('20260101000000_w.sql', '20261005120000_z.sql') < 0);
});

void test('the prior state cuts off by version order, and skips rollback files', async () => {
  const listing = ['V1__a.sql', 'V2__b.sql', 'V9__c.sql', 'V11__later.sql', 'V3__c.down.sql', 'U2__undo.sql', 'rollback/V5__r.sql'].map((name) => ({ path: `m/${name}` }));
  const prior = await collectPrior(listing, [{ path: 'm/V10__d.sql', status: 'added' }], (entry) => Promise.resolve(entry.path));
  assert.deepEqual(prior.files.map((f) => f.path), ['m/V1__a.sql', 'm/V2__b.sql', 'm/V9__c.sql']);
  assert.ok(isRollbackMigration('db/migrations/0003_add.down.sql'));
  assert.ok(isRollbackMigration('db/migrations/U3__drop.sql'));
  assert.ok(!isRollbackMigration('db/migrations/0003_add_download.sql'));
});

void test('a changed rollback migration is one quiet line, never replayed', async () => {
  const service = createSchemaDiffService({ analyzer: pgAnalyzer() });
  const head = { ...HEAD, 'services/wallet/migrations/Ledger/2026-10-05-00001-SealRanges.down.sql': 'pr/2026-10-05-00001-SealRanges.sql' };
  const report = await service.report(
    { ...fixtureRequest, files: [{ path: 'services/wallet/migrations/Ledger/2026-10-05-00001-SealRanges.down.sql', status: 'added' }] },
    fixtureSources(BASE, head)
  );
  assert.match(report.files[0].unsupported ?? '', /rollback/i);
});

void test('replay never changes the operations it reads: a second request replays the same', () => {
  const dialect = createPostgresDialect(parser);
  const read = new Map<string, MigrationOps>();
  const cached = { read: (p: string, text: string) => read.get(text) ?? (read.set(text, dialect.read(p, text)), read.get(text) as MigrationOps) };
  const input = {
    prior: [{ path: 'm/1.sql', text: 'CREATE TABLE p (id int PRIMARY KEY) PARTITION BY RANGE (id);\nCREATE TABLE c PARTITION OF p FOR VALUES FROM (1) TO (2);\nCREATE TABLE r (id int PRIMARY KEY, p_id int REFERENCES p (id));' }],
    priorKnown: true,
    notes: [],
    changed: [{ path: 'm/2.sql', status: 'added' as const, before: null, after: 'ALTER TABLE p RENAME TO q;\nALTER TABLE q RENAME COLUMN id TO key;' }],
  };
  const first = postgresReports(cached, input);
  const snapshot = JSON.stringify([...read.values()]);
  const second = postgresReports(cached, input);
  assert.deepEqual(second, first);
  assert.equal(JSON.stringify([...read.values()]), snapshot, 'the cached operations are unchanged');
});

void test('a statement with several changes lists each in the summary', () => {
  const dialect = createPostgresDialect(parser);
  const [report] = postgresReports(dialect, {
    prior: [{ path: 'm/1.sql', text: 'CREATE TABLE t (a int, b int);' }],
    priorKnown: true,
    notes: [],
    changed: [{ path: 'm/2.sql', status: 'added', before: null, after: 'ALTER TABLE t ADD CONSTRAINT a_pos CHECK (a > 0) NOT VALID, ADD CONSTRAINT b_pos CHECK (b > 0) NOT VALID, ALTER COLUMN a SET DEFAULT 1, ALTER COLUMN b SET DEFAULT 2;' }],
  });
  assert.equal(report.summary.length, 4, report.summary.join('\n'));
});

void test('a paused or failed model read is not cached: Retry reads again', async () => {
  const service = createSchemaDiffService({ analyzer: pgAnalyzer() });
  const mysqlOnly = { ...fixtureRequest, files: [{ path: 'services/shop/db/migrations/20261005_order_totals.sql', status: 'added' }] };
  const paused = await service.report(mysqlOnly, fixtureSources(), { model: stubModel({ problem: 'paused' }), allowModel: true });
  assert.equal(paused.files[0].retryable, true);
  const model = stubModel();
  const again = await service.report(mysqlOnly, fixtureSources(), { model, allowModel: true });
  assert.equal(again.files[0].reader, 'model');
  assert.ok(model.calls.length > 0);
});

void test('GitHub folders are listed with the trees API; a truncated listing is not a known prior state', async () => {
  const calls: string[] = [];
  const trees: Record<string, { tree: { path: string; type: string; sha: string; size?: number }[]; truncated: boolean }> = {
    base: { tree: [{ path: 'db', type: 'tree', sha: 't-db' }], truncated: false },
    't-db': { tree: [{ path: 'migrations', type: 'tree', sha: 't-m' }], truncated: false },
    't-m': { tree: [{ path: '001.sql', type: 'blob', sha: 'b1', size: 10 }, { path: 'sub', type: 'tree', sha: 't-s' }], truncated: true },
  };
  const client = {
    request: (route: string, params: { tree_sha: string }) => {
      calls.push(`${route} ${params.tree_sha}`);
      return Promise.resolve({ data: trees[params.tree_sha] });
    },
  } as unknown as import('@octokit/rest').Octokit;
  const sources = schemaSourcesFor({ url: 'https://github.com/acme/app/pull/1', baseRepo: 'acme/app', baseSha: 'base', headSha: 'head', files: [] }, () => client);
  const listing = await sources.list('db/migrations');
  assert.deepEqual(calls, ['GET /repos/{owner}/{repo}/git/trees/{tree_sha} base', 'GET /repos/{owner}/{repo}/git/trees/{tree_sha} t-db', 'GET /repos/{owner}/{repo}/git/trees/{tree_sha} t-m']);
  assert.deepEqual([...(listing ?? [])], [{ path: 'db/migrations/001.sql', sha: 'b1', size: 10 }]);
  const prior = await collectPrior(listing, [{ path: 'db/migrations/002.sql', status: 'added' }], () => Promise.resolve('CREATE TABLE a (id int);'));
  assert.equal(prior.known, false);
  assert.ok(prior.notes.some((note) => /cut short/.test(note)));
});

void test('boolean claims need their keyword in the cited lines', () => {
  const sql = 'ALTER TABLE `orders` ADD COLUMN `total` INT;\nALTER TABLE `orders` MODIFY COLUMN `note` VARCHAR(100);';
  const read = verifyExtraction('x.sql', sql, {
    dialect: 'mysql',
    operations: [
      { op: 'add-column', lines: L(1), table: 'orders', definition: { name: 'total', type: 'INT', notNull: true, unique: true, identity: true, primaryKey: true } },
      { op: 'alter-column', lines: L(2), table: 'orders', column: 'note', notNull: true },
      { op: 'alter-column', lines: L(2), table: 'orders', column: 'note', dropDefault: true },
      { op: 'add-constraint', lines: L(1), table: 'orders', constraint: { kind: 'unique', columns: ['total'] } },
    ],
    nonSchema: [],
    engineNotes: [],
  });
  assert.deepEqual(read.ops.ops.map((o) => o.op), ['add-column']);
  const added = read.ops.ops[0] as Extract<SchemaOp, { op: 'add-column' }>;
  assert.deepEqual(added.column, { name: 'total', type: 'INT' }, 'NOT NULL, UNIQUE, identity and PRIMARY KEY are not in the line');
  assert.equal(read.ops.unverified?.length, 3);
  // So a model's invented NOT NULL raises no "fails if rows exist" note.
  const [report] = analyzeFolder({ prior: [], priorKnown: true, notes: [], changed: [{ path: 'x.sql', status: 'added', after: read.ops }] });
  assert.ok(!report.risks.some((r) => r.rule === 'add-column-not-null'));
});

void test("the model's free text is never shown as fact or given to the writer", () => {
  const sql = "SET @d = 'x';\nPREPARE s FROM @d;\nEXECUTE s;\nCALL do_things();";
  const read = verifyExtraction('x.sql', sql, {
    dialect: 'mysql',
    operations: [{ op: 'uncertain', lines: L(1, 3), tables: [], reason: 'drops the users table for sure' }],
    nonSchema: [{ kind: 'procedure', label: 'deletes all invoices', lines: L(4) }],
    engineNotes: [],
  });
  const [report] = analyzeFolder({ prior: [], priorKnown: true, notes: [], changed: [{ path: 'x.sql', status: 'added', after: read.ops }] });
  const text = JSON.stringify(report) + schemaReportText([report]);
  assert.ok(!/users table|invoices/.test(text), text);
  assert.deepEqual(report.operations.map((op) => op.kind), ['other']);
});

void test('the writers wait for the schema read only within its budget, and the read stops then', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let stopped: AbortSignal | undefined;
    const late = withinBudget((signal) => {
      stopped = signal;
      return new Promise<string>(() => {});
    }, 10_000, new AbortController().signal);
    mock.timers.tick(10_000);
    assert.equal(await late, undefined);
    assert.equal(stopped?.aborted, true);
    const cancel = new AbortController();
    const cancelled = withinBudget(() => new Promise<string>(() => {}), 10_000, cancel.signal);
    cancel.abort();
    assert.equal(await cancelled, undefined);
    assert.equal(await withinBudget(() => { throw new Error('bad request'); }, 10_000, new AbortController().signal), undefined);
    assert.equal(await withinBudget(() => Promise.resolve('ok'), 10_000, new AbortController().signal), 'ok');
  } finally {
    mock.timers.reset();
  }
});

void test('model reads run three at a time', async () => {
  let inflight = 0;
  let most = 0;
  const base: Record<string, string> = {};
  const head: Record<string, string> = {};
  for (let i = 0; i < 6; i++) head[`db/migrations/2026_${i}.sql`] = 'mysql/pr/20261005_order_totals.sql';
  const model = stubModel();
  model.extract = async (file, text) => {
    inflight++;
    most = Math.max(most, inflight);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    inflight--;
    return verifyExtraction(file, text, { dialect: 'mysql', operations: [], nonSchema: [], engineNotes: [] });
  };
  const service = createSchemaDiffService({ analyzer: pgAnalyzer() });
  await service.report({ ...fixtureRequest, files: Object.keys(head).map((path) => ({ path, status: 'added' })) }, fixtureSources(base, head), { model, allowModel: true });
  assert.equal(most, 3);
});

void test('CREATE TABLE IF NOT EXISTS leaves an existing table alone, known or partly known', () => {
  const dialect = createPostgresDialect(parser);
  const run = (prior: string) =>
    postgresReports(dialect, { prior: [{ path: 'm/1.sql', text: prior }], priorKnown: true, notes: [], changed: [{ path: 'm/2.sql', status: 'added', before: null, after: 'CREATE TABLE IF NOT EXISTS t (x int);\nALTER TABLE t ADD COLUMN y int;' }] })[0];
  assert.deepEqual(run('CREATE TABLE t (a int);').tables[0].columns.map((c) => `${c.name}:${c.change}`), ['a:same', 'y:added']);
  const partial = run('ALTER TABLE t ADD COLUMN a int;').tables[0];
  assert.equal(partial.change, 'changed');
  assert.ok(!partial.columns.some((c) => c.name === 'x'));
});

void test('renaming an unknown table onto an existing one marks the target uncertain instead of replacing it', () => {
  const dialect = createPostgresDialect(parser);
  const [report] = postgresReports(dialect, {
    prior: [{ path: 'm/1.sql', text: 'CREATE TABLE live (a int, b int);' }],
    priorKnown: true,
    notes: [],
    changed: [{ path: 'm/2.sql', status: 'added', before: null, after: 'ALTER TABLE staging RENAME TO live;' }],
  });
  const live = must(report.tables.find((t) => t.key === 'public.live'), 'live');
  assert.deepEqual(live.columns.map((c) => c.name), ['a', 'b']);
  assert.match(live.uncertain?.[0] ?? '', /staging/);
});

// ── Second review (#721) ──

void test('rollback files are matched by their file name form or folder, never by a word in a forward name', () => {
  for (const forward of ['db/migrations/0042_revert_soft_delete.sql', 'db/migrations/V12__rollback_feature_flag.sql', 'undo-service/migrations/0001_init.sql', 'db/migrations/0003_shut_down.sql'])
    assert.equal(isRollbackMigration(forward), false, forward);
  for (const rollback of ['db/migrations/0003_add_users.down.sql', 'db/migrations/0003-add-users-down.sql', 'db/migrations/0003_down.sql', 'db/migrations/U12__drop.sql', 'db/migrations/undo/0003_x.sql', 'db/rollback/0003_x.sql', 'db/migrations/down/0003.sql'])
    assert.equal(isRollbackMigration(rollback), true, rollback);
});

void test('Flyway versions compare as numeric tuples', () => {
  const names = ['V2__b.sql', 'V1_1__a.sql', 'V10__c.sql', 'V1__a.sql', 'V1.2__a.sql', 'V1.10__a.sql'];
  assert.deepEqual([...names].sort(compareMigrationNames), ['V1__a.sql', 'V1_1__a.sql', 'V1.2__a.sql', 'V1.10__a.sql', 'V2__b.sql', 'V10__c.sql']);
  assert.equal(compareMigrationNames('V1.1__a.sql', 'V1_1__a.sql'), 0, 'V1.1 and V1_1 are one version');
  assert.ok(compareMigrationNames('V1__a.sql', 'V1.1__a.sql') < 0);
  assert.ok(compareMigrationNames('V1.1__a.sql', 'V2__a.sql') < 0);
});

void test('after one model call fails, no worker starts another', async () => {
  const started: number[] = [];
  let failedAt = -1;
  await assert.rejects(
    mapLimit([0, 1, 2, 3, 4, 5, 6, 7], 3, async (item, signal) => {
      assert.ok(!signal.aborted, 'no call starts after the failure');
      started.push(item);
      await Promise.resolve();
      if (item === 0) {
        failedAt = started.length;
        throw new Error('provider failed');
      }
      for (let i = 0; i < 3; i++) await Promise.resolve();
      return item;
    })
  );
  assert.equal(started.length, failedAt, `started ${started.join(',')}`);
});

void test('claims are checked against each column’s own definition and the right keywords', () => {
  const sql = [
    'CREATE TABLE `t` (',
    '  `a` INT NOT NULL,',
    '  `b` INT,',
    '  `c` INT GENERATED ALWAYS AS (a + 1) STORED',
    ');',
    'ALTER TABLE `t` ALTER COLUMN `a` DROP NOT NULL;',
    'ALTER TABLE `t` MODIFY COLUMN `b` BIGINT NOT NULL;',
  ].join('\n');
  const read = verifyExtraction('x.sql', sql, {
    dialect: 'mysql',
    operations: [
      { op: 'create-table', lines: L(1, 5), table: 't', columns: [{ name: 'a', type: 'INT', notNull: true }, { name: 'b', type: 'INT', notNull: true }, { name: 'c', type: 'INT', identity: true }] },
      { op: 'alter-column', lines: L(6), table: 't', column: 'a', notNull: true },
      { op: 'alter-column', lines: L(7), table: 't', column: 'b', newType: 'BIGINT', notNull: true },
    ],
    nonSchema: [],
    engineNotes: [],
  });
  const create = read.ops.ops[0] as Extract<SchemaOp, { op: 'create-table' }>;
  assert.deepEqual(create.columns, [{ name: 'a', type: 'INT', notNull: true }, { name: 'b', type: 'INT' }, { name: 'c', type: 'INT' }], 'b is not NOT NULL; GENERATED … STORED is not identity');
  assert.deepEqual(read.ops.ops.map((o) => [o.op, o.line]), [['create-table', 1], ['alter-column', 7]], 'DROP NOT NULL does not set NOT NULL');
  assert.equal((read.ops.ops[1] as Extract<SchemaOp, { op: 'alter-column' }>).notNull, true, 'a restated definition says NOT NULL');
});

void test('a correlated-subquery backfill still updates every row; a top-level WHERE does not', () => {
  const sql = 'UPDATE orders SET total = (SELECT SUM(x) FROM items WHERE items.order_id = orders.id);\nUPDATE orders SET total = 0 WHERE total IS NULL;';
  const read = verifyExtraction('x.sql', sql, {
    dialect: 'mysql',
    operations: [],
    nonSchema: [
      { kind: 'update', label: 'orders', target: 'orders', wholeTable: true, lines: L(1) },
      { kind: 'update', label: 'orders', target: 'orders', wholeTable: true, lines: L(2) },
    ],
    engineNotes: [],
  });
  assert.deepEqual(read.ops.ops.map((o) => (o.op === 'run' ? !!o.operation.wholeTable : null)), [true, false]);
});

void test('a modified migration seeds each version on its own: IF NOT EXISTS sees no placeholder from the other', () => {
  const [report] = analyzeFolder({
    prior: [],
    priorKnown: true,
    notes: [],
    changed: [
      {
        path: 'm/1.sql',
        status: 'modified',
        before: file('m/1.sql', [op({ op: 'create-table', table: 't', columns: [{ name: 'a', type: 'int' }], ifNotExists: true }, 1)]),
        after: file('m/1.sql', [op({ op: 'add-column', table: 't', column: { name: 'b', type: 'int' } }, 1)]),
      },
    ],
  });
  const t = must(report.tables.find((card) => card.key === 't'), 't');
  assert.deepEqual(t.columns.map((c) => `${c.name}:${c.change}`), ['a:removed', 'b:added'], 'the old version created a; the new one only adds b');
  assert.equal(t.known, 'partial');
});

void test('no model configured is not retryable; a retryable report is never kept by the renderer cache', async () => {
  const service = createSchemaDiffService({ analyzer: pgAnalyzer() });
  const mysqlOnly = { ...fixtureRequest, files: [{ path: 'services/shop/db/migrations/20261005_order_totals.sql', status: 'added' }] };
  const none = await service.report(mysqlOnly, fixtureSources(), {});
  assert.equal(none.files[0].unsupported, NEEDS_PROVIDER);
  assert.equal(none.files[0].retryable, undefined);
  let calls = 0;
  const g = globalThis as { window?: unknown };
  const before = g.window;
  g.window = { electronAPI: { schemaReport: () => (calls++, Promise.resolve({ files: [{ ...none.files[0], retryable: true }] })) } };
  try {
    const { loadSchemaReport, clearSchemaReports } = await import('../lib/schema-report-cache');
    clearSchemaReports();
    await loadSchemaReport(mysqlOnly);
    await loadSchemaReport(mysqlOnly);
    assert.equal(calls, 2);
  } finally {
    g.window = before;
  }
});

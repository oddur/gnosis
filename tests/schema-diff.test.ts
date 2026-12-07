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
import { isMigrationPath, operationsLine, readSchemaReportRequest, schemaReportText, type SchemaReport } from '../lib/schema-diff';
import { buildTopicContext } from '../lib/context-builder';
import { buildGroundingMaterial, checkGrounding } from '../lib/explanation-grounding';
import { createSchemaDiffService } from '../src/schema-diff-service';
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

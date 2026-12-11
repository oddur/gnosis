import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRunUsage, type ModelCallRecord } from '../lib/model-usage';
import {
  beginModelCall,
  outcomeOf,
  setModelCallSink,
  withoutRunUsage,
  withRunUsage,
  withUsageFeature,
} from '../lib/model-usage-scope';
import { providerFor, providerWithin, type LLMProvider } from '../lib/provider';
import { claudeProvider } from '../lib/providers/claude';
import { setBinaryOverride } from '../lib/providers/shared';
import { createAppDataStore } from '../src/app-data-store';
import { assertPerf, perfBudget } from './perf-budget';
import {
  clearModelUsage,
  insertModelRuns,
  insertModelUsage,
  migrateModelUsage,
  modelUsageDiagnostics,
  modelUsageSize,
  pruneModelUsage,
  usageTotalsBy,
  USAGE_RETENTION_DAYS,
} from '../src/model-usage-store';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-11T12:00:00Z');
const memory = () => {
  const db = new DatabaseSync(':memory:');
  migrateModelUsage(db, undefined);
  return db;
};
const row = (over: Partial<ModelCallRecord> = {}): ModelCallRecord => ({
  at: NOW,
  provider: 'claude',
  model: 'claude-opus-5-5',
  feature: 'explanation',
  kind: 'writer',
  outcome: 'ok',
  ...over,
});
/** Collects the rows the provider layer writes, for one test. */
function capture() {
  const rows: ModelCallRecord[] = [];
  setModelCallSink((r) => rows.push(r));
  after(() => setModelCallSink(undefined));
  return rows;
}

void test('the migration creates the usage table, its columns and its indexes', () => {
  const db = memory();
  const columns = (db.prepare('PRAGMA table_info(model_usage)').all() as { name: string; notnull: number }[]).map(
    (c) => `${c.name}${c.notnull ? '!' : ''}`
  );
  assert.deepEqual(columns, [
    'id',
    'at!',
    'provider!',
    'model!',
    'effort',
    'feature!',
    'kind!',
    'repo',
    'pr_number',
    'worktree',
    'run_id',
    'input',
    'cache_read',
    'cache_write',
    'output',
    'duration_ms',
    'outcome!',
  ]);
  const indexes = (db.prepare('PRAGMA index_list(model_usage)').all() as { name: string }[]).map((i) => i.name).sort();
  assert.deepEqual(indexes, ['model_usage_at', 'model_usage_feature_at']);
  const runColumns = (db.prepare('PRAGMA table_info(model_usage_runs)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(runColumns, ['run_id', 'feature', 'at', 'status']);
  const columnsOf = (index: string) =>
    (db.prepare(`PRAGMA index_info(${index})`).all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(columnsOf('model_usage_at'), ['at']);
  assert.deepEqual(columnsOf('model_usage_feature_at'), ['feature', 'at']);
  // Running it again changes nothing.
  migrateModelUsage(db, undefined);
});

void test('a call writes one row when it settles: ok, failed or cancelled, with whatever usage it reported', () => {
  const rows = capture();
  const run = createRunUsage('run-1');
  const target = { repo: 'acme/api', prNumber: 42 };
  withUsageFeature('explanation', target, () =>
    withRunUsage(run, () => {
      beginModelCall({ usageKind: 'writer', provider: 'claude', model: 'm', effort: 'high' })({ input: 100, cacheRead: 60, output: 5 });
      const failed = beginModelCall({ usageKind: 'planner', provider: 'claude', model: 'm' });
      failed({ output: 3 }, new Error('Credit balance is too low'));
      failed({ output: 99 }, new Error('reported twice'));
      const controller = new AbortController();
      const cancelled = beginModelCall({ usageKind: 'writer', provider: 'codex', model: 'gpt', signal: controller.signal });
      controller.abort();
      cancelled(undefined, new Error('Cancelled'));
    })
  );
  assert.equal(rows.length, 3, 'one row per call, the first report only');
  assert.deepEqual(
    rows.map(({ at, durationMs, ...rest }) => (assert.ok(at > 0 && durationMs !== undefined && durationMs >= 0), rest)),
    [
      { provider: 'claude', model: 'm', effort: 'high', feature: 'explanation', kind: 'writer', ...target, runId: 'run-1', input: 100, cacheRead: 60, output: 5, outcome: 'ok' },
      { provider: 'claude', model: 'm', feature: 'explanation', kind: 'planner', ...target, runId: 'run-1', output: 3, outcome: 'failed' },
      { provider: 'codex', model: 'gpt', feature: 'explanation', kind: 'writer', ...target, runId: 'run-1', outcome: 'cancelled' },
    ]
  );
  // The run's totals for its Activity line come from the same reports.
  assert.equal(run.summary().total.calls, 3);
  assert.equal(run.summary().total.input, 100);
  // Unknown figures are stored as NULL, never 0.
  const db = memory();
  insertModelUsage(db, rows);
  const stored = db.prepare('SELECT input, cache_read, cache_write, output, outcome FROM model_usage ORDER BY id').all();
  assert.deepEqual(
    stored.map((r) => ({ ...r })),
    [
      { input: 100, cache_read: 60, cache_write: null, output: 5, outcome: 'ok' },
      { input: null, cache_read: null, cache_write: null, output: 3, outcome: 'failed' },
      { input: null, cache_read: null, cache_write: null, output: null, outcome: 'cancelled' },
    ]
  );
  const [writer] = usageTotalsBy(db, 'kind', 0).filter((t) => t.key === 'writer');
  assert.equal(writer.calls, 2);
  assert.equal(writer.unreported, 1);
  assert.equal(writer.cancelled, 1);
  assert.equal(writer.cacheWrite, undefined, 'a figure no call reported stays unknown');
  assert.equal(writer.cachedShare, 0.6);
});

void test('the providers write a row for each call: generate and quick, ok, failed and cancelled', async () => {
  setBinaryOverride('claude', path.resolve('tests/fixtures/claude.mjs'));
  after(() => setBinaryOverride('claude', ''));
  const rows = capture();
  await withUsageFeature('chat', { repo: 'acme/api', prNumber: 7 }, async () => {
    await claudeProvider.generate({ model: 'claude-opus-5-5', thinking: false, isolated: true, systemPrompt: 'Test', content: '{}', usageKind: 'chat' });
    await claudeProvider.quick({ model: 'claude-opus-5-5', systemPrompt: 'Test', content: '{}', usageKind: 'smart-imports' });
    await assert.rejects(claudeProvider.quick({ model: 'claude-opus-5-5', systemPrompt: 'Test', content: 'quick-error', usageKind: 'smart-imports' }));
    await assert.rejects(
      claudeProvider.generate({ model: 'claude-opus-5-5', thinking: false, isolated: true, systemPrompt: 'Test', content: '{}', usageKind: 'chat', signal: AbortSignal.abort() })
    );
  });
  assert.deepEqual(
    rows.map((r) => [r.feature, r.kind, r.outcome, r.repo, r.prNumber, r.provider, r.model, r.input]),
    [
      ['chat', 'chat', 'ok', 'acme/api', 7, 'claude', 'claude-opus-5-5', 100],
      ['chat', 'smart-imports', 'ok', 'acme/api', 7, 'claude', 'claude-opus-5-5', 100],
      ['chat', 'smart-imports', 'failed', 'acme/api', 7, 'claude', 'claude-opus-5-5', 100],
      ['chat', 'chat', 'cancelled', 'acme/api', 7, 'claude', 'claude-opus-5-5', undefined],
    ]
  );
  assert.equal(rows[1].effort, 'low');
});

void test('the feature comes from the scope: `other` without one, kept by withoutRunUsage, set by providerFor', async () => {
  const rows = capture();
  const fake: LLMProvider = {
    name: 'claude',
    models: [],
    generate: (options) => {
      beginModelCall({ ...options, provider: 'claude' })(undefined);
      return Promise.resolve('');
    },
    quick: (options) => {
      beginModelCall({ ...options, provider: 'claude' })(undefined);
      return Promise.resolve('');
    },
  };
  const call = (kind: 'writer' | 'schema') => fake.generate({ model: 'claude-opus-5-5', thinking: false, systemPrompt: '', content: '', usageKind: kind });
  await call('writer');
  const run = createRunUsage('run-2');
  await withUsageFeature('briefing', { repo: 'acme/api', prNumber: 3 }, () =>
    withRunUsage(run, async () => {
      await call('writer');
      // Side work: recorded under the feature, not in the run.
      await withoutRunUsage(() => call('schema'));
      // A nested feature keeps the PR and the run.
      await withUsageFeature('research', undefined, () => call('writer'));
      // A new target replaces the PR.
      await withUsageFeature('chat', { worktree: '/tmp/wt' }, () => call('writer'));
    })
  );
  assert.deepEqual(
    rows.map((r) => [r.feature, r.kind, r.repo ?? r.worktree ?? null, r.prNumber ?? null, r.runId ?? null]),
    [
      ['other', 'writer', null, null, null],
      ['briefing', 'writer', 'acme/api', 3, 'run-2'],
      ['briefing', 'schema', 'acme/api', 3, null],
      ['research', 'writer', 'acme/api', 3, 'run-2'],
      ['chat', 'writer', '/tmp/wt', null, 'run-2'],
    ]
  );
  assert.equal(run.summary().total.calls, 3, 'withoutRunUsage keeps the call out of the run’s totals');
});

void test('providerFor sets its feature; providerWithin keeps the caller’s, else its fallback', async () => {
  setBinaryOverride('claude', path.resolve('tests/fixtures/claude.mjs'));
  after(() => setBinaryOverride('claude', ''));
  const rows = capture();
  const ask = (provider: LLMProvider) => provider.quick({ model: 'claude-opus-5-5', systemPrompt: 'Test', content: '{}', usageKind: 'writer' });
  await ask(providerWithin('claude', 'explanation'));
  await withUsageFeature('briefing', { repo: 'acme/api', prNumber: 5 }, async () => {
    await ask(providerWithin('claude', 'explanation'));
    await ask(providerFor('claude', 'imports'));
    await ask(providerFor('claude', 'draw', { repo: 'acme/web', prNumber: 9 }));
  });
  assert.deepEqual(
    rows.map((r) => [r.feature, r.repo ?? null, r.prNumber ?? null]),
    [
      ['explanation', null, null],
      ['briefing', 'acme/api', 5],
      ['imports', 'acme/api', 5],
      ['draw', 'acme/web', 9],
    ]
  );
});

void test('pruning removes rows older than 90 days, as of the clock it is given', () => {
  const db = memory();
  insertModelUsage(db, [
    row({ at: NOW - USAGE_RETENTION_DAYS * DAY - 1 }),
    row({ at: NOW - USAGE_RETENTION_DAYS * DAY }),
    row({ at: NOW - DAY }),
  ]);
  assert.equal(pruneModelUsage(db, NOW), 1);
  assert.equal(modelUsageSize(db).calls, 2);
  // A day later, the row that was exactly 90 days old goes too.
  assert.equal(pruneModelUsage(db, NOW + DAY), 1);
  assert.equal(pruneModelUsage(db, NOW + DAY), 0);
  assert.equal(modelUsageSize(db).calls, 1);
  insertModelRuns(db, [{ runId: 'old', feature: 'explanation', at: NOW - 100 * DAY, status: 'completed' }]);
  pruneModelUsage(db, NOW);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM model_usage_runs').get() as { n: number }).n, 0);
});

void test('a row that is not one is refused: no prompt-sized text, no unknown feature or outcome', () => {
  const db = memory();
  assert.throws(() => insertModelUsage(db, [row({ feature: 'secret' as never })]), /unknown feature/);
  assert.throws(() => insertModelUsage(db, [row({ outcome: 'done' as never })]), /unknown outcome/);
  assert.throws(() => insertModelUsage(db, [row({ model: 'x'.repeat(201) })]), /no model/);
  assert.throws(() => insertModelUsage(db, [row({ prNumber: 0 })]), /bad PR number/);
  assert.equal(modelUsageSize(db).calls, 0);
});

void test('a figure that is not a count is stored as unknown, and the call is kept; fractions are rounded', () => {
  const db = memory();
  insertModelUsage(db, [row({ input: 1.6, cacheRead: -1, cacheWrite: Number.NaN, output: 1e300, durationMs: 12.4 })]);
  assert.deepEqual(
    { ...db.prepare('SELECT input, cache_read, cache_write, output, duration_ms FROM model_usage').get() },
    { input: 2, cache_read: null, cache_write: null, output: Number.MAX_SAFE_INTEGER, duration_ms: 12 }
  );
});

void test('how a call ended: cancelled by its signal or by Gnosis; failed by an error, a timeout or a limit', () => {
  const aborted = (reason?: unknown) => {
    const controller = new AbortController();
    controller.abort(reason);
    return controller.signal;
  };
  assert.equal(outcomeOf(undefined, aborted()), 'ok');
  assert.equal(outcomeOf(new Error('GNOSIS_CANCELLED'), undefined), 'cancelled');
  assert.equal(outcomeOf(new Error('anything'), aborted()), 'cancelled');
  assert.equal(outcomeOf(new Error('Write Brief cancelled.'), aborted(new Error('Write Brief cancelled.'))), 'cancelled');
  assert.equal(outcomeOf(Object.assign(new Error('x'), { name: 'AbortError' }), undefined), 'cancelled');
  assert.equal(outcomeOf(new Error('GNOSIS_CANCELLED'), aborted(new DOMException('The operation timed out.', 'TimeoutError'))), 'failed');
  assert.equal(outcomeOf(new Error('GNOSIS_CANCELLED'), aborted(new Error('Briefing output exceeded its limit.'))), 'failed');
  assert.equal(outcomeOf(new Error('Credit balance is too low'), undefined), 'failed');
  assert.equal(outcomeOf('weird', undefined), 'failed');
});

void test('the import never fails the migration: what can’t be stored is skipped, the rest is imported', () => {
  const db = new DatabaseSync(':memory:');
  const at = '2026-12-10T00:00:00Z';
  const imported = migrateModelUsage(db, {
    runs: [
      { run: 'explanation', at, provider: 'p'.repeat(500), model: 'm', status: 'completed', byKind: { writer: { input: 5 } } },
      { run: 'explanation', at, provider: 'claude', model: 'm', status: 'weird', byKind: { writer: { input: 1e300, output: -4 }, 'BAD KIND': { input: 1 } } },
      { run: 'cross-check', at, provider: 'claude', model: 'm', status: 'stopped', byKind: { 'narrative-check': { output: 7 } } },
    ],
  });
  assert.equal(imported, 2);
  assert.deepEqual(
    db.prepare('SELECT kind, input, output FROM model_usage ORDER BY id').all().map((r) => ({ ...r })),
    [
      { kind: 'writer', input: Number.MAX_SAFE_INTEGER, output: null },
      { kind: 'narrative-check', input: null, output: 7 },
    ]
  );
  // The run whose status isn't one keeps its rows, without a status.
  assert.deepEqual(db.prepare('SELECT feature, status FROM model_usage_runs').all().map((r) => ({ ...r })), [
    { feature: 'explanation', status: 'completed' },
    { feature: 'cross-check', status: 'stopped' },
  ]);
});

void test('diagnostics: totals per kind and per feature and the last runs; repositories and PRs only when asked', () => {
  const db = memory();
  const rows: ModelCallRecord[] = [];
  for (let i = 0; i < 25; i++)
    rows.push(
      row({ at: NOW - (25 - i) * 60_000, runId: `run-${i}`, kind: 'planner', input: 100, cacheRead: 50, output: 10, durationMs: 1000, repo: 'acme/api', prNumber: i + 1 }),
      row({ at: NOW - (25 - i) * 60_000 + 1000, runId: `run-${i}`, kind: 'writer', feature: 'research', input: 200, output: 20, durationMs: 2000, repo: 'acme/api', prNumber: i + 1, outcome: i === 24 ? 'failed' : 'ok' })
    );
  rows.push(row({ feature: 'chat', kind: 'chat', worktree: '/Users/me/wt', outcome: 'cancelled' }));
  // Older than the retention period: not counted.
  rows.push(row({ at: NOW - 91 * DAY, feature: 'chat', kind: 'chat', input: 1_000_000 }));
  insertModelUsage(db, rows);
  insertModelRuns(db, [{ runId: 'run-24', feature: 'cross-check', at: NOW, status: 'stopped' }]);
  const plain = modelUsageDiagnostics(db, { includeTargets: false, now: NOW });
  assert.equal(plain.source, 'usage-history');
  assert.equal(plain.retentionDays, 90);
  assert.equal(plain.includesTargets, false);
  assert.deepEqual(Object.keys(plain.byKind).sort(), ['chat', 'planner', 'writer']);
  assert.deepEqual(plain.byKind.planner, { calls: 25, failed: 0, cancelled: 0, unreported: 0, imported: 0, input: 2500, cacheRead: 1250, output: 250, cachedShare: 0.5 });
  assert.deepEqual(plain.byKind.chat, { calls: 1, failed: 0, cancelled: 1, unreported: 1, imported: 0 });
  assert.deepEqual(Object.keys(plain.byFeature).sort(), ['chat', 'explanation', 'research']);
  assert.equal(plain.byFeature.research.failed, 1);
  assert.equal(plain.runs.length, 20);
  assert.equal(plain.runs[0].runId, 'run-5', 'oldest first, the last 20');
  assert.equal(plain.runs[19].runId, 'run-24');
  const last = plain.runs[19];
  assert.deepEqual(last.features, ['explanation', 'research']);
  assert.deepEqual(last.models, ['claude-opus-5-5']);
  assert.equal(last.calls, 2);
  assert.equal(last.input, 300);
  assert.equal(last.durationMs, 3000);
  assert.deepEqual(Object.keys(last.byKind), ['planner', 'writer']);
  assert.equal(last.byKind.writer.failed, 1);
  assert.equal(last.status, 'stopped', 'a run keeps how it ended');
  assert.equal(plain.runs[18].status, undefined);
  const text = JSON.stringify(plain);
  assert.doesNotMatch(text, /acme|\/Users\/me|prNumber|"repo"|worktree/, 'no repository, PR or path by default');
  const opted = modelUsageDiagnostics(db, { includeTargets: true, now: NOW });
  assert.equal(opted.includesTargets, true);
  assert.equal(opted.runs[19].repo, 'acme/api');
  assert.equal(opted.runs[19].prNumber, 25);
});

void test('clear empties the usage history', () => {
  const db = memory();
  insertModelUsage(db, [row(), row()]);
  assert.equal(modelUsageSize(db).calls, 2);
  assert.ok(modelUsageSize(db).bytes > 0);
  clearModelUsage(db);
  assert.equal(modelUsageSize(db).calls, 0);
});

void test('saved work: the old log is imported once and removed; rows are written, read, pruned and cleared', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-usage-'));
  // Saved work from before the usage history: its tables, its migrations, and the old rolling log.
  const seed = new DatabaseSync(path.join(dir, 'workbench.sqlite'));
  seed.exec(
    'CREATE TABLE records (name TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(name,id)); CREATE TABLE migrations (id TEXT PRIMARY KEY)'
  );
  for (const id of ['legacy-state-v1', 'legacy-stores-v1']) seed.prepare('INSERT INTO migrations VALUES (?)').run(id);
  const legacy = {
    runs: [
      { run: 'explanation', at: new Date(NOW - DAY).toISOString(), provider: 'claude', model: 'claude-opus-5-5', status: 'completed', total: {}, byKind: { writer: { calls: 3, unreported: 0, input: 900, cacheRead: 600, output: 30 } } },
      // Can't be stored: skipped, and saved work still opens.
      { run: 'explanation', at: new Date(NOW - DAY).toISOString(), provider: 'x'.repeat(100), model: 'm', status: 'completed', total: {}, byKind: { planner: { input: 1 } } },
    ],
  };
  seed.prepare("INSERT INTO records VALUES ('model-usage-log','header',?)").run(JSON.stringify(legacy));
  seed.close();
  let store = createAppDataStore();
  try {
    await store.open(dir);
    assert.ok(!store.names().includes('model-usage-log'), 'the old log is removed');
    let report = await store.usageDiagnostics(false, NOW);
    assert.deepEqual(report.byKind.writer, { calls: 0, failed: 0, cancelled: 0, unreported: 0, imported: 1, input: 900, cacheRead: 600, output: 30, cachedShare: 600 / 900 });
    assert.equal(report.runs.length, 1);
    assert.equal(report.runs[0].status, 'completed');
    store.recordRun({ runId: 'run-x', feature: 'chat', at: NOW, status: 'cancelled' });
    store.recordUsage(row({ at: NOW - 100 * DAY, kind: 'chat', feature: 'chat' }));
    store.recordUsage(row({ input: 10 }));
    // A row the worker refuses is dropped alone.
    store.recordUsage(row({ feature: 'nope' as never }));
    await store.flush();
    assert.equal((await store.usageSize()).calls, 2, 'the imported summary row is not a call');
    assert.equal(await store.pruneUsage(NOW), 1);
    await store.close();
    // Opened again: nothing is imported twice.
    store = createAppDataStore();
    await store.open(dir);
    report = await store.usageDiagnostics(false, NOW);
    assert.equal(report.byKind.writer.imported, 1);
    assert.equal(report.byKind.writer.calls, 1);
    // Rows queued before a Clear are not written after it.
    store.recordUsage(row());
    assert.deepEqual(await store.clearUsage(), { calls: 0, bytes: (await store.usageSize()).bytes });
    await store.flush();
    assert.equal((await store.usageSize()).calls, 0);
    // Usage rows are not saved work: once closed, a late row is dropped quietly, and closing again does not fail.
    await store.close();
    const lost = store.lostWrites();
    store.recordUsage(row());
    store.recordRun({ runId: 'late', feature: 'chat', at: NOW, status: 'completed' });
    await store.flush();
    await store.close();
    assert.equal(store.lostWrites(), lost, 'not counted as lost saved work');
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('performance: 20k rows insert, and summing 90 days stays fast', () => {
  const db = memory();
  const features = ['explanation', 'briefing', 'chat', 'draw', 'research'] as const;
  const kinds = ['planner', 'writer', 'grounding', 'chat', 'diagram-review'] as const;
  const rows: ModelCallRecord[] = Array.from({ length: 20_000 }, (_, i) =>
    row({
      at: NOW - Math.floor((i / 20_000) * 90 * DAY),
      feature: features[i % features.length],
      kind: kinds[(i >> 2) % kinds.length],
      runId: `run-${Math.floor(i / 25)}`,
      repo: 'acme/api',
      prNumber: (i % 300) + 1,
      input: 100_000 + i,
      cacheRead: i % 3 ? 60_000 : undefined,
      output: 2_000,
      durationMs: 30_000,
    })
  );
  let started = performance.now();
  db.exec('BEGIN');
  insertModelUsage(db, rows);
  db.exec('COMMIT');
  const insertMs = performance.now() - started;
  started = performance.now();
  const since = NOW - 90 * DAY;
  const byFeature = usageTotalsBy(db, 'feature', since);
  const byKind = usageTotalsBy(db, 'kind', since);
  const sumMs = performance.now() - started;
  started = performance.now();
  modelUsageDiagnostics(db, { includeTargets: false, now: NOW });
  const diagnosticsMs = performance.now() - started;
  assert.equal(byFeature.reduce((sum, t) => sum + t.calls, 0), 20_000);
  assert.equal(byKind.length, kinds.length);
  assertPerf('usage history: insert 20k rows', insertMs, perfBudget(1_000));
  assertPerf('usage history: sum 90 days by feature and kind (20k rows)', sumMs, perfBudget(150));
  assertPerf('usage history: diagnostics (20k rows)', diagnosticsMs, perfBudget(400));
});

void test('a final save that fails on usage rows alone never holds back a close', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-usage-close-'));
  const store = createAppDataStore();
  try {
    await store.open(dir);
    const db = new DatabaseSync(path.join(dir, 'workbench.sqlite'));
    db.exec("CREATE TRIGGER fail_usage BEFORE INSERT ON model_usage BEGIN SELECT RAISE(ABORT,'simulated disk failure'); END");
    db.close();
    store.recordUsage(row());
    await assert.rejects(store.flush(), /simulated disk failure/);
    // Only the usage row is left: the close drops it and succeeds, so quitting does not ask about unsaved work.
    await store.close();
    await store.close();
  } finally {
    await store.close().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('the size of the usage history counts calls, never imported summary rows', () => {
  const db = memory();
  insertModelUsage(db, [row(), row({ outcome: 'imported' })]);
  assert.equal(modelUsageSize(db).calls, 1);
});

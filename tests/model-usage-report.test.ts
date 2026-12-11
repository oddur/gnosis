// Day bounds are local days: a fixed zone with a daylight saving change makes them the same on every machine.
process.env.TZ = 'Europe/Berlin';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ModelCallRecord } from '../lib/model-usage';
import { csvField, inputShare, nameUsageRuns, USAGE_CSV_COLUMNS, usageDayBounds } from '../lib/model-usage-report';
import { createAppDataStore } from '../src/app-data-store';
import { insertModelRuns, insertModelUsage, migrateModelUsage, usageReport, usageReportCsv } from '../src/model-usage-store';
import { assertPerf, perfBudget } from './perf-budget';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Noon on Friday 11 December 2026, Berlin time. */
const NOW = Date.parse('2026-12-11T12:00:00+01:00');
/** Local midnight that starts today. */
const TODAY = Date.parse('2026-12-11T00:00:00+01:00');
const memory = () => {
  const db = new DatabaseSync(':memory:');
  migrateModelUsage(db, undefined);
  return db;
};
const row = (over: Partial<ModelCallRecord> = {}): ModelCallRecord => ({
  at: NOW - HOUR,
  provider: 'claude',
  model: 'claude-opus-5-5',
  feature: 'explanation',
  kind: 'writer',
  outcome: 'ok',
  ...over,
});

void test('a period is whole local days: today and the days before it, each from local midnight', () => {
  const week = usageDayBounds(NOW, 7);
  assert.equal(week.length, 8, 'seven days and the end of today');
  assert.equal(week[0], TODAY - 6 * DAY);
  assert.equal(week[6], TODAY);
  assert.equal(week[7], TODAY + DAY);
  // Across the end of daylight saving time (25 October 2026 in Berlin), that day is 25 hours long.
  const quarter = usageDayBounds(NOW, 90);
  assert.equal(quarter.length, 91);
  const lengths = quarter.slice(1).map((bound, index) => (bound - quarter[index]) / HOUR);
  assert.deepEqual(new Set(lengths), new Set([24, 25]));
  const longDay = quarter[lengths.indexOf(25)];
  assert.equal(new Date(longDay).toISOString(), '2026-10-24T22:00:00.000Z', 'local midnight of 25 October');
});

void test('the period includes its first midnight and stops at the end of today', () => {
  const db = memory();
  const since = TODAY - 6 * DAY;
  insertModelUsage(db, [
    row({ at: since - 1, input: 1 }),
    row({ at: since, input: 10 }),
    row({ at: TODAY + DAY - 1, input: 100 }),
    // Clock skew: a row from tomorrow is not in today's report.
    row({ at: TODAY + DAY, input: 1000 }),
  ]);
  const report = usageReport(db, { days: 7, now: NOW });
  assert.equal(report.since, since);
  assert.equal(report.totals.calls, 2);
  assert.equal(report.totals.input, 110);
  assert.equal(report.daily.length, 7);
  assert.equal(report.daily[0].uncached, undefined, 'a row with no cache figure is not uncached');
  assert.equal(report.daily[0].unsplit, 10);
  assert.equal(report.daily[6].unsplit, 100);
  // Calls in one hour are summed together; the hour each side of midnight goes to its own day.
  insertModelUsage(db, [
    row({ at: TODAY - 30 * 60_000, input: 1_000, cacheRead: 400 }),
    row({ at: TODAY - 20 * 60_000, input: 1_000, cacheRead: 600 }),
    row({ at: TODAY + 30 * 60_000, input: 7, cacheRead: 7 }),
  ]);
  const split = usageReport(db, { days: 7, now: NOW }).daily;
  assert.deepEqual([split[5].cached, split[5].uncached], [1000, 1000]);
  assert.deepEqual([split[6].cached, split[6].uncached, split[6].unsplit], [7, 0, 100]);
  db.exec("DELETE FROM model_usage WHERE input IN (1000, 7)");
  // The same rows over 30 days take in the one before the week.
  assert.equal(usageReport(db, { days: 30, now: NOW }).totals.input, 111);
});

void test('unknown figures stay unknown: never summed as 0, and a group with none shows none', () => {
  const db = memory();
  insertModelUsage(db, [
    row({ feature: 'chat', kind: 'chat', outcome: 'cancelled' }),
    row({ feature: 'chat', kind: 'chat', outcome: 'failed', output: 5 }),
  ]);
  const report = usageReport(db, { days: 30, now: NOW });
  assert.equal(report.totals.calls, 2);
  assert.equal(report.totals.input, undefined);
  assert.equal(report.totals.output, 5);
  assert.equal(report.totals.cachedShare, undefined);
  assert.equal(report.totals.failed, 1);
  assert.equal(report.totals.cancelled, 1);
  assert.equal(inputShare(report.byFeature[0], report.totals), undefined, 'no share of an unknown total');
  assert.ok(report.daily.every((day) => day.cached === undefined && day.uncached === undefined && day.unsplit === undefined));
});

void test('the cache share is over the calls that reported cache figures only', () => {
  const db = memory();
  insertModelUsage(db, [
    row({ input: 1000, cacheRead: 800 }),
    row({ input: 1000, cacheRead: 200 }),
    // No cache figure: its input counts, but not toward the share.
    row({ input: 5000 }),
    // Cache reads without the input: not paired, so not counted either.
    row({ cacheRead: 999 }),
  ]);
  const { totals, daily } = usageReport(db, { days: 7, now: NOW });
  assert.equal(totals.input, 7000);
  assert.equal(totals.cacheCalls, 2);
  assert.equal(totals.cachedShare, 0.5);
  const today = daily[6];
  assert.deepEqual({ cached: today.cached, uncached: today.uncached, unsplit: today.unsplit }, { cached: 1000, uncached: 1000, unsplit: 5000 });
});

void test('imported summary rows count toward the tokens, never toward the cache share or its calls', () => {
  const db = memory();
  insertModelUsage(db, [
    row({ input: 1000, cacheRead: 500 }),
    // A summary row from the old log, with a very different share: the share's calls can't include it, so nor can the share.
    row({ input: 9000, cacheRead: 0, outcome: 'imported' }),
  ]);
  const report = usageReport(db, { days: 7, now: NOW });
  assert.equal(report.totals.calls, 1);
  assert.equal(report.totals.input, 10_000);
  assert.equal(report.totals.cacheCalls, 1);
  assert.equal(report.totals.cachedShare, 0.5);
  assert.equal(report.byFeature[0].cachedShare, 0.5, 'groups agree with the totals');
  assert.equal(report.stored, 2, 'the history holds both rows');
});

void test('where a clock change skips midnight, that day starts when it can and the others at midnight', () => {
  // Chile starts daylight saving time at midnight: Sunday 6 September 2026 begins at 01:00.
  const zone = process.env.TZ;
  process.env.TZ = 'America/Santiago';
  try {
    const bounds = usageDayBounds(Date.parse('2026-09-06T12:00:00-03:00'), 7);
    assert.equal(new Date(bounds[5]).toISOString(), '2026-09-05T04:00:00.000Z', 'Saturday from midnight, UTC−4');
    assert.equal(new Date(bounds[6]).toISOString(), '2026-09-06T04:00:00.000Z', 'Sunday from 01:00, UTC−3');
    assert.equal(new Date(bounds[7]).toISOString(), '2026-09-07T03:00:00.000Z', 'Monday from midnight, UTC−3');
    // Asked on the day after, the days before still start at their own midnight, not at 01:00.
    const later = usageDayBounds(Date.parse('2026-09-07T12:00:00-03:00'), 7);
    assert.equal(new Date(later[4]).toISOString(), '2026-09-05T04:00:00.000Z');
  } finally {
    process.env.TZ = zone;
  }
});

void test('a half-hour clock change keeps every row in its own local day', () => {
  // Lord Howe Island moves its clocks by 30 minutes: on Sunday 4 October 2026, 02:00 becomes 02:30 (UTC+10:30 to +11).
  const zone = process.env.TZ;
  process.env.TZ = 'Australia/Lord_Howe';
  try {
    const db = memory();
    insertModelUsage(db, [
      // Ten past midnight on the Tuesday after: half an hour off any whole hour counted from the first midnight.
      row({ at: Date.parse('2026-10-06T00:10:00+11:00'), input: 5 }),
      row({ at: Date.parse('2026-10-05T23:50:00+11:00'), input: 7 }),
    ]);
    const { daily } = usageReport(db, { days: 7, now: Date.parse('2026-10-10T12:00:00+11:00') });
    assert.equal(new Date(daily[0].start).toISOString(), '2026-10-03T13:30:00.000Z', 'Sunday from midnight, UTC+10:30');
    assert.equal(daily[1].unsplit, 7, 'Monday');
    assert.equal(daily[2].unsplit, 5, 'Tuesday');
  } finally {
    process.env.TZ = zone;
  }
});

void test('the daily chart shows imported input as unsplit, as the cache share leaves it out', () => {
  const db = memory();
  insertModelUsage(db, [row({ input: 100, cacheRead: 40 }), row({ input: 900, cacheRead: 0, outcome: 'imported' })]);
  const today = usageReport(db, { days: 7, now: NOW }).daily[6];
  assert.deepEqual([today.cached, today.uncached, today.unsplit], [40, 60, 900]);
});

void test('each table groups by its column, most input first, with unknown input last', () => {
  const db = memory();
  insertModelUsage(db, [
    row({ feature: 'explanation', kind: 'writer', model: 'opus', repo: 'acme/api', prNumber: 1, input: 600, cacheRead: 300, output: 6 }),
    row({ feature: 'explanation', kind: 'planner', model: 'opus', repo: 'acme/api', prNumber: 2, input: 100, cacheRead: 0 }),
    row({ feature: 'chat', kind: 'chat', model: 'sonnet', repo: 'acme/web', prNumber: 3, input: 300 }),
    row({ feature: 'file-chat', kind: 'chat', model: 'gpt', worktree: '/Users/me/wt', input: 0 }),
    row({ feature: 'other', kind: 'schema', model: 'gpt' }),
  ]);
  const report = usageReport(db, { days: 30, now: NOW });
  const keys = (groups: { key: string; input?: number }[]) => groups.map((g) => [g.key, g.input ?? null]);
  assert.deepEqual(keys(report.byFeature), [['explanation', 700], ['chat', 300], ['file-chat', 0], ['other', null]]);
  assert.deepEqual(keys(report.byKind), [['writer', 600], ['chat', 300], ['planner', 100], ['schema', null]]);
  assert.deepEqual(keys(report.byModel), [['opus', 700], ['sonnet', 300], ['gpt', 0]]);
  assert.deepEqual(keys(report.byRepo), [['acme/api', 700], ['acme/web', 300], ['local', 0], ['', null]], 'worktrees group as local');
  const [explanation] = report.byFeature;
  assert.equal(explanation.calls, 2);
  assert.equal(explanation.cachedShare, 300 / 700);
  assert.equal(inputShare(explanation, report.totals), 0.7);
  assert.equal(report.byModel[2].calls, 2);
});

void test('top runs: explanation and briefing runs by run id, most input first, at most 10', () => {
  const db = memory();
  const rows: ModelCallRecord[] = [];
  for (let i = 0; i < 12; i++)
    rows.push(
      row({ runId: `run-${i}`, kind: 'planner', repo: 'acme/api', prNumber: i + 1, input: 100 * (i + 1), cacheRead: 50 * (i + 1), at: NOW - 3 * HOUR + i }),
      row({ runId: `run-${i}`, kind: 'writer', repo: 'acme/api', prNumber: i + 1, input: 100, output: 7, at: NOW - 2 * HOUR })
    );
  // Research inside an explanation run is part of the run.
  rows.push(row({ runId: 'run-11', feature: 'research', kind: 'research', input: 5, at: NOW - HOUR }));
  // A briefing run, recorded with its feature.
  rows.push(row({ runId: 'brief-1', feature: 'briefing', kind: 'writer', repo: 'acme/web', prNumber: 9, input: 1150 }));
  // A cross-check run and a chat run are not explanations, however large.
  rows.push(row({ runId: 'check-1', feature: 'cross-check', kind: 'narrative-check', input: 1e6 }));
  rows.push(row({ runId: 'chat-1', feature: 'chat', kind: 'chat', input: 1e6 }));
  // Imported summary rows from the old log are left out: they name no PR to open.
  rows.push(row({ runId: 'imported-1', kind: 'writer', input: 1e6, outcome: 'imported' }));
  insertModelUsage(db, rows);
  insertModelRuns(db, [
    { runId: 'run-11', feature: 'explanation', at: NOW, status: 'completed' },
    { runId: 'run-10', feature: 'explanation', at: NOW, status: 'cancelled' },
    { runId: 'brief-1', feature: 'briefing', at: NOW, status: 'failed' },
  ]);
  const { topRuns } = usageReport(db, { days: 7, now: NOW });
  assert.equal(topRuns.length, 10);
  assert.deepEqual(
    topRuns.slice(0, 4).map((run) => [run.runId, run.feature, run.input, run.status ?? null]),
    [
      ['run-11', 'explanation', 1305, 'completed'],
      ['run-10', 'explanation', 1200, 'cancelled'],
      ['brief-1', 'briefing', 1150, 'failed'],
      ['run-9', 'explanation', 1100, null],
    ]
  );
  const first = topRuns[0];
  assert.equal(first.calls, 3);
  assert.equal(first.repo, 'acme/api');
  assert.equal(first.prNumber, 12);
  assert.equal(first.at, NOW - 3 * HOUR + 11, 'when its first call started');
  assert.equal(first.cacheCalls, 1);
  assert.equal(first.cachedShare, 600 / 1200);
  assert.ok(!topRuns.some((run) => ['check-1', 'chat-1', 'imported-1'].includes(run.runId)));
});

void test('runs are named from the saved explanations when read: their own, else their PR’s latest title', () => {
  const runs = [
    { runId: 'review-a', feature: 'explanation' as const, at: NOW, repo: 'acme/api', prNumber: 1, calls: 1, failed: 0, cancelled: 0, cacheCalls: 0 },
    { runId: 'uuid-b', feature: 'explanation' as const, at: NOW, repo: 'Acme/API', prNumber: 2, calls: 1, failed: 0, cancelled: 0, cacheCalls: 0 },
    { runId: 'uuid-c', feature: 'briefing' as const, at: NOW, worktree: '/tmp/wt', calls: 1, failed: 0, cancelled: 0, cacheCalls: 0 },
  ];
  const named = nameUsageRuns(runs, [
    { id: 'newer', prTitle: 'Newer title', prUrl: 'https://github.com/acme/api/pull/2' },
    { id: 'review-a', prTitle: 'Bounded queue', prUrl: 'https://github.com/acme/api/pull/1', sections: 6 },
    { id: 'older', prTitle: 'Older title', prUrl: 'https://github.com/acme/api/pull/2' },
  ]);
  assert.deepEqual(
    named.map((run) => [run.title ?? null, run.reviewId ?? null, run.sections ?? null]),
    [
      ['Bounded queue', 'review-a', 6],
      ['Newer title', null, null],
      [null, null, null],
    ]
  );
});

void test('CSV: the stored fields per call in the period, oldest first; empty for unknown, quoted when needed', () => {
  const db = memory();
  insertModelUsage(db, [
    row({ at: NOW - 2 * HOUR, repo: 'acme/api', prNumber: 4, runId: 'r1', input: 10, cacheRead: 4, output: 2, durationMs: 1500, effort: 'high' }),
    row({ at: NOW - HOUR, feature: 'chat', kind: 'chat', worktree: '/Users/me/my "work", tree\nnext', outcome: 'failed' }),
    row({ at: NOW - 40 * DAY, input: 1 }),
  ]);
  const csv = usageReportCsv(db, { days: 30, now: NOW });
  const lines = csv.split('\r\n');
  assert.equal(lines[0], USAGE_CSV_COLUMNS.join(','));
  assert.equal(lines.at(-1), '', 'ends with a line break');
  assert.equal(
    lines[1],
    `${new Date(NOW - 2 * HOUR).toISOString()},claude,claude-opus-5-5,high,explanation,writer,acme/api,4,,r1,10,4,,2,1500,ok`
  );
  // A line break inside a quoted field is kept as is: CRLF separates rows only.
  assert.ok(csv.includes(',"/Users/me/my ""work"", tree\nnext",,,,,,,failed\r\n'));
  assert.equal(csv.split('\r\n').length - 2, 2, 'the row from 40 days ago is outside the period');
  assert.doesNotMatch(csv, /prompt|answer|title/i);
});

void test('CSV fields: numbers as is, formulas defused, quotes doubled', () => {
  assert.equal(csvField(null), '');
  assert.equal(csvField(undefined), '');
  assert.equal(csvField(0), '0');
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvField('-1+2'), "'-1+2");
  assert.equal(csvField('@sum'), "'@sum");
});

void test('saved work: the report and the CSV are read through the worker, queued rows first', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-usage-report-'));
  const store = createAppDataStore();
  try {
    await store.open(dir);
    store.recordUsage(row({ at: Date.now(), input: 42, cacheRead: 21 }));
    const report = await store.usageReport(7);
    assert.equal(report.totals.calls, 1);
    assert.equal(report.totals.cachedShare, 0.5);
    assert.equal(report.daily.length, 7);
    const csv = await store.usageCsv(7);
    assert.equal(csv.split('\r\n').length, 3);
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('performance: the 90-day report over 20k rows', () => {
  const db = memory();
  const features = ['explanation', 'briefing', 'chat', 'draw', 'research'] as const;
  const kinds = ['planner', 'writer', 'grounding', 'chat', 'diagram-review'] as const;
  const rows: ModelCallRecord[] = Array.from({ length: 20_000 }, (_, i) =>
    row({
      at: NOW - Math.floor((i / 20_000) * 89 * DAY),
      feature: features[i % features.length],
      kind: kinds[(i >> 2) % kinds.length],
      model: i % 7 ? 'claude-opus-5-5' : 'gpt-6.2',
      runId: `run-${Math.floor(i / 25)}`,
      repo: `acme/repo-${i % 12}`,
      prNumber: (i % 300) + 1,
      input: 100_000 + i,
      cacheRead: i % 3 ? 60_000 : undefined,
      output: 2_000,
      durationMs: 30_000,
    })
  );
  db.exec('BEGIN');
  insertModelUsage(db, rows);
  db.exec('COMMIT');
  const started = performance.now();
  const report = usageReport(db, { days: 90, now: NOW });
  const reportMs = performance.now() - started;
  assert.equal(report.totals.calls, 20_000);
  assert.equal(report.topRuns.length, 10);
  assert.equal(report.daily.length, 90);
  // The panel opens in under 200 ms with 20k rows: this read is most of it (the IPC and the render are the rest).
  assertPerf('usage report: 90 days over 20k rows', reportMs, perfBudget(120));
  const csvStarted = performance.now();
  const csv = usageReportCsv(db, { days: 90, now: NOW });
  assertPerf('usage report: CSV of 20k rows', performance.now() - csvStarted, perfBudget(400));
  assert.equal(csv.split('\r\n').length, 20_002);
});

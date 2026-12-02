import test from 'node:test';
import assert from 'node:assert/strict';
import type { Octokit } from '@octokit/rest';
import {
  checkEstimate,
  checkProgress,
  checksRemaining,
  estimateDuration,
  formatMinutes,
  historyJobKey,
  jobDurations,
  progressText,
  type CheckHistory,
  type HistoryJob,
} from '../lib/check-estimates';
import { checkHistoryRequests } from '../lib/use-check-history';
import { HISTORY_TTL, readCheckHistory, type HistoryStore } from '../src/check-history-service';
import type { PrCheck, PrChecks } from '../lib/pr-checks';

const MIN = 60_000;
const T0 = Date.parse('2026-11-30T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const job = (name: string, minutes: number, conclusion: string | null = 'success', start = T0): HistoryJob => ({
  name,
  status: 'completed',
  conclusion,
  startedAt: iso(start),
  completedAt: iso(start + minutes * MIN),
});
const check = (extra: Partial<PrCheck> = {}): PrCheck => ({
  id: 'check:1',
  databaseId: 1,
  kind: 'check',
  name: 'Browser (windows-latest 3/5)',
  provider: 'GitHub Actions',
  required: true,
  status: 'in_progress',
  conclusion: null,
  url: 'https://github.com/o/r/actions/runs/9/job/1',
  startedAt: iso(T0),
  completedAt: null,
  workflowRun: { id: 9, workflowId: 77, event: 'pull_request' },
  ...extra,
});

void test('shard suffixes share one history key; other numbers stay', () => {
  assert.equal(historyJobKey('Browser (windows-latest 3/5)'), 'Browser (windows-latest N/5)');
  assert.equal(historyJobKey('Browser (windows-latest 5/5)'), 'Browser (windows-latest N/5)');
  assert.equal(historyJobKey('Unit tests 1 / 4'), 'Unit tests N/4');
  assert.equal(historyJobKey('Node 20'), 'Node 20');
  // Not a shard: the index is past the total.
  assert.equal(historyJobKey('Ratio 7/3'), 'Ratio 7/3');
});

void test('only successful, completed jobs with times give samples, one per run and key, newest run first', () => {
  const durations = jobDurations([
    [job('Build', 5), job('Test 1/2', 9), job('Test 2/2', 11)],
    [job('Build', 6, 'failure'), job('Test 1/2', 8, 'cancelled'), job('Test 2/2', 30, 'timed_out')],
    [job('Build', 7), { ...job('Test 1/2', 10), startedAt: null }, { ...job('Lint', 2), status: 'in_progress' }],
  ]);
  assert.deepEqual(durations, {
    Build: [5 * MIN, 7 * MIN],
    'Test 1/2': [9 * MIN],
    'Test 2/2': [11 * MIN],
    // The pooled key has one sample per run: the mean of that run's shards, not one per shard.
    'Test N/2': [10 * MIN],
  });
});

void test('a shard is estimated from its own runs, and from its pooled shards only when it has too few', () => {
  const runs = [1, 2, 3].map(() => [job('Test 1/2', 4), job('Test 2/2', 12)]);
  const history: CheckHistory = { '77': { checkedAt: T0, branch: jobDurations(runs) } };
  const long = check({ name: 'Test 2/2' });
  assert.deepEqual(checkEstimate(long, history), { expectedMs: 12 * MIN, samples: 3, source: 'branch' });
  assert.equal(checkProgress(long, checkEstimate(long, history), T0 + 13 * MIN)?.kind, 'running', 'not overdue');
  // A new shard 3/3 with no runs of its own uses the pooled runs of every 3-way shard.
  const pooled = jobDurations([1, 2, 3].map(() => [job('Test 1/3', 6), job('Test 2/3', 6)]));
  history['77'] = { checkedAt: T0, branch: pooled };
  assert.deepEqual(checkEstimate(check({ name: 'Test 3/3' }), history), {
    expectedMs: 6 * MIN,
    samples: 3,
    source: 'branch',
  });
});

void test('the estimate weighs recent runs more and needs three samples', () => {
  assert.equal(estimateDuration([]), undefined);
  assert.equal(estimateDuration([8 * MIN, 8 * MIN]), undefined, 'two samples are not enough');
  assert.equal(estimateDuration([8 * MIN, 8 * MIN, 8 * MIN]), 8 * MIN);
  // 10, 9, 9 (newest first): weights 1, 0.7, 0.49.
  const weighted = estimateDuration([10 * MIN, 9 * MIN, 9 * MIN]) ?? 0;
  assert.equal(Math.round(weighted), Math.round(((10 + 9 * 0.7 + 9 * 0.49) / (1 + 0.7 + 0.49)) * MIN));
  assert.ok(weighted > 9.33 * MIN, 'closer to the newest run than the plain mean');
  // Only the last ten count: an old outlier past ten is dropped.
  assert.equal(estimateDuration([...Array<number>(10).fill(8 * MIN), 80 * MIN]), 8 * MIN);
});

void test('a wide spread uses the median, so one outlier does not move the estimate', () => {
  // Range 16 − 8 = 8 min is more than half the 8 min median.
  assert.equal(estimateDuration([16 * MIN, 8 * MIN, 8 * MIN, 9 * MIN, 8 * MIN]), 8 * MIN);
  assert.equal(
    estimateDuration([4 * MIN, 12 * MIN, 8 * MIN, 9 * MIN]),
    8.5 * MIN,
    'even count: mean of the middle two'
  );
});

void test('the head branch gives the estimate; the default branch fills in below three samples', () => {
  const history: CheckHistory = {
    '77': {
      checkedAt: T0,
      branch: { 'Browser (windows-latest N/5)': [6 * MIN, 6 * MIN] },
      defaultBranch: { 'Browser (windows-latest N/5)': [9 * MIN, 9 * MIN, 9 * MIN] },
    },
  };
  assert.deepEqual(checkEstimate(check(), history), { expectedMs: 9 * MIN, samples: 3, source: 'default' });
  history['77'] = { checkedAt: T0, branch: { 'Browser (windows-latest N/5)': [6 * MIN, 6 * MIN, 6 * MIN] } };
  assert.deepEqual(checkEstimate(check(), history), { expectedMs: 6 * MIN, samples: 3, source: 'branch' });
  assert.equal(checkEstimate(check({ workflowRun: { id: 9, workflowId: 78, event: 'push' } }), history), undefined);
  assert.equal(
    checkEstimate(check({ kind: 'status', workflowRun: undefined }), history),
    undefined,
    'an external status has no estimate'
  );
  assert.equal(
    checkEstimate(check({ workflowRun: undefined }), history),
    undefined,
    'a non-Actions check run has none'
  );
});

void test('progress counts down from the job start, then turns overdue past 1.5 times the estimate', () => {
  const estimate = { expectedMs: 8 * MIN, samples: 5, source: 'branch' as const };
  const running = checkProgress(check(), estimate, T0 + 2 * MIN);
  assert.deepEqual(running, { kind: 'running', remainingMs: 6 * MIN, fraction: 0.25, expectedMs: 8 * MIN });
  assert.equal(progressText(running), '~6 min left');
  const later = checkProgress(check(), estimate, T0 + 2 * MIN + 1000);
  assert.equal(later?.kind, 'running');
  assert.ok(later);
  assert.equal(progressText(later), '~6 min left', 'rounds up');
  const late = checkProgress(check(), estimate, T0 + 10 * MIN);
  assert.deepEqual(late, { kind: 'running', remainingMs: 0, fraction: 1, expectedMs: 8 * MIN });
  assert.equal(progressText(late), 'almost done (usually 8 min)');
  assert.equal(checkProgress(check(), estimate, T0 + 12 * MIN)?.kind, 'running', 'exactly 1.5 times is not overdue');
  const overdue = checkProgress(check(), estimate, T0 + 13 * MIN);
  assert.deepEqual(overdue, { kind: 'overdue', expectedMs: 8 * MIN });
  assert.equal(progressText(overdue), 'taking longer than usual (usually 8 min)');
});

void test('a queued job gets no countdown, and neither do other checks without an estimate', () => {
  const estimate = { expectedMs: 8 * MIN, samples: 5, source: 'branch' as const };
  assert.equal(checkProgress(check({ status: 'queued', startedAt: null }), estimate, T0), undefined);
  assert.equal(checkProgress(check({ status: 'queued' }), estimate, T0), undefined);
  assert.equal(checkProgress(check(), undefined, T0), undefined, 'no estimate, no progress');
  assert.equal(checkProgress(check({ startedAt: null }), estimate, T0), undefined);
  assert.equal(checkProgress(check({ status: 'completed', conclusion: 'success' }), estimate, T0), undefined);
  assert.equal(
    checkProgress(check({ kind: 'status', workflowRun: undefined, status: 'queued' }), estimate, T0),
    undefined
  );
});

void test('the header shows the longest time left, or that every estimated job runs long', () => {
  const estimate = (minutes: number) => ({ expectedMs: minutes * MIN, samples: 3, source: 'branch' as const });
  const now = T0 + 2 * MIN;
  assert.equal(
    checksRemaining(
      [
        { check: check(), estimate: estimate(8) },
        { check: check(), estimate: estimate(14) },
        { check: check(), estimate: estimate(1) }, // overdue
        { check: check({ status: 'queued', startedAt: null }), estimate: estimate(30) },
        { check: check() },
      ],
      now
    ),
    '~12 min left'
  );
  assert.equal(checksRemaining([{ check: check(), estimate: estimate(1) }], now), 'taking longer than usual');
  assert.equal(checksRemaining([{ check: check() }], now), undefined);
  assert.equal(formatMinutes(65 * MIN), '1 h 5 min');
  assert.equal(formatMinutes(120 * MIN), '2 h');
  assert.equal(formatMinutes(10_000), '1 min');
});

void test('history is requested for the unfinished Actions jobs of each workflow, per PR head branch and repo', () => {
  const snapshot = (checks: PrCheck[]): PrChecks => ({
    url: 'https://github.com/o/r/pull/1',
    headSha: 'a',
    checkedAt: T0,
    checks,
  });
  const member = { url: 'https://github.com/o/r/pull/1', headBranch: 'feature', headRepo: 'fork/r' } as never;
  const values = {
    'https://github.com/o/r/pull/1': snapshot([
      check(),
      check({ id: 'check:2', name: 'Lint', workflowRun: { id: 10, workflowId: 5, event: 'push' }, status: 'queued' }),
      check({ id: 'check:3', workflowRun: { id: 11, workflowId: 6, event: 'push' }, status: 'completed' }),
      check({ id: 'status:4', kind: 'status', workflowRun: undefined }),
    ]),
  };
  assert.deepEqual(checkHistoryRequests({ kind: 'pr', members: [member] }, values), [
    {
      url: 'https://github.com/o/r/pull/1',
      headSha: 'a',
      branch: 'feature',
      headRepo: 'fork/r',
      workflows: [
        { id: 5, jobs: ['Lint'] },
        { id: 77, jobs: ['Browser (windows-latest 3/5)'] },
      ],
    },
  ]);
  assert.deepEqual(checkHistoryRequests({ kind: 'local', members: [member] }, values), []);
});

type FakeRun = number | { id: number; repo?: string; conclusion?: string };
/** A fake GitHub client: answers the runs, jobs and repository reads from tables, and records each request. */
function fakeGitHub(options: {
  runs: Record<string, FakeRun[]>;
  jobs: Record<number, HistoryJob[]>;
  fail?: boolean;
  failDefault?: boolean;
  defaultBranch?: string;
}) {
  const calls: string[] = [];
  const client = {
    actions: {
      listWorkflowRuns: (params: { workflow_id: number; branch: string; status: string; page?: number }) => {
        calls.push(`runs ${params.workflow_id} ${params.branch} ${params.status}`);
        if (options.fail) return Promise.reject(new Error('API rate limit exceeded'));
        const runs = options.runs[`${params.workflow_id}:${params.branch}`] ?? [];
        return Promise.resolve({
          data: {
            total_count: runs.length,
            workflow_runs: runs.slice(((params.page ?? 1) - 1) * 30, (params.page ?? 1) * 30).map((run, index) => {
              const spec = typeof run === 'number' ? { id: run } : run;
              return {
                id: spec.id,
                head_branch: params.branch,
                head_repository: { full_name: spec.repo ?? 'o/r' },
                conclusion: spec.conclusion ?? 'success',
                created_at: iso(T0 - index * MIN),
              };
            }),
          },
        });
      },
      listJobsForWorkflowRun: (params: { run_id: number; filter: string }) => {
        calls.push(`jobs ${params.run_id} ${params.filter}`);
        const jobs = options.jobs[params.run_id] ?? [];
        return Promise.resolve({
          data: {
            total_count: jobs.length,
            jobs: jobs.map((j) => ({
              name: j.name,
              status: j.status,
              conclusion: j.conclusion,
              started_at: j.startedAt,
              completed_at: j.completedAt,
            })),
          },
        });
      },
    },
    repos: {
      get: () => {
        calls.push('repo');
        if (options.failDefault) return Promise.reject(new Error('Server error'));
        return Promise.resolve({ data: { default_branch: options.defaultBranch ?? 'main' } });
      },
    },
  };
  return { client: client as unknown as Octokit, calls };
}
const memoryStore = (): HistoryStore & { entries: Map<string, unknown> } => {
  const entries = new Map<string, unknown>();
  return { entries, get: (key) => entries.get(key), set: (key, value) => entries.set(key, value) };
};
const request = {
  url: 'https://github.com/o/r/pull/1',
  headSha: 'a'.repeat(40),
  branch: 'feature',
  headRepo: 'o/r',
  workflows: [{ id: 77, jobs: ['Build', 'Test 1/2'] }],
};

void test('history reads the head branch once an hour and makes no request in between', async () => {
  const { client, calls } = fakeGitHub({
    runs: { '77:feature': [3, 2, 1] },
    jobs: {
      3: [job('Build', 5), job('Test 1/2', 9)],
      2: [job('Build', 6), job('Test 1/2', 10)],
      1: [job('Build', 7), job('Test 1/2', 11), job('Test 2/2', 9, 'failure')],
    },
  });
  const store = memoryStore();
  let now = T0;
  const read = () => readCheckHistory(client, request, { now: () => now, store });
  const first = await read();
  assert.deepEqual(first['77'], {
    checkedAt: T0,
    branch: {
      Build: [5 * MIN, 6 * MIN, 7 * MIN],
      'Test 1/2': [9 * MIN, 10 * MIN, 11 * MIN],
      'Test N/2': [9 * MIN, 10 * MIN, 11 * MIN],
    },
  });
  assert.deepEqual(calls, ['runs 77 feature completed', 'jobs 3 latest', 'jobs 2 latest', 'jobs 1 latest']);
  calls.length = 0;
  now = T0 + HISTORY_TTL - 1;
  assert.deepEqual(await read(), first, 'within the hour the saved history answers');
  assert.deepEqual(calls, []);
  now = T0 + HISTORY_TTL;
  await read();
  assert.equal(calls[0], 'runs 77 feature completed', 'after an hour it reads again');
});

void test('cancelled runs and runs from another head repository are left out before their jobs are read', async () => {
  const { client, calls } = fakeGitHub({
    runs: {
      '77:feature': [
        5,
        { id: 4, conclusion: 'cancelled' },
        { id: 3, repo: 'someone/r' },
        { id: 2, conclusion: 'failure' },
        { id: 1, conclusion: 'skipped' },
      ],
    },
    jobs: { 5: [job('Build', 5)], 2: [job('Build', 6), job('Test 1/2', 3, 'failure')] },
  });
  const history = await readCheckHistory(
    client,
    { ...request, workflows: [{ id: 77, jobs: ['Build'] }] },
    { now: () => T0, store: memoryStore() }
  );
  assert.deepEqual(history['77']?.branch, { Build: [5 * MIN, 6 * MIN] });
  assert.deepEqual(
    calls.filter((call) => call.startsWith('jobs')),
    ['jobs 5 latest', 'jobs 2 latest']
  );
});

void test("other forks' runs on the same branch name don't use up the history: it reads more pages", async () => {
  const others = Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, repo: 'someone/r' }));
  const { client, calls } = fakeGitHub({
    runs: { '77:feature': [...others, 3, 2, 1] },
    jobs: { 3: [job('Build', 5)], 2: [job('Build', 5)], 1: [job('Build', 5)] },
  });
  const history = await readCheckHistory(
    client,
    { ...request, workflows: [{ id: 77, jobs: ['Build'] }] },
    { now: () => T0, store: memoryStore() }
  );
  assert.deepEqual(history['77']?.branch, { Build: [5 * MIN, 5 * MIN, 5 * MIN] });
  assert.equal(calls.filter((call) => call.startsWith('runs')).length, 2);
});

void test('reads at the same time share one request', async () => {
  const { client, calls } = fakeGitHub({ runs: { '77:feature': [1] }, jobs: { 1: [job('Build', 5)] } });
  const store = memoryStore();
  await Promise.all([
    readCheckHistory(client, request, { now: () => T0, store }),
    readCheckHistory(client, request, { now: () => T0, store }),
  ]);
  assert.equal(calls.filter((call) => call.startsWith('runs 77 feature')).length, 1);
});

void test('a requested job with too few runs on the head branch falls back to the default branch', async () => {
  const { client, calls } = fakeGitHub({
    runs: { '77:feature': [9, 8, 7], '77:main': [3, 2, 1], '78:feature': [], '78:main': [4] },
    jobs: {
      // Build has three runs on the branch; Test 1/2 only ever failed there.
      9: [job('Build', 4), job('Test 1/2', 2, 'failure')],
      8: [job('Build', 4), job('Test 1/2', 2, 'failure')],
      7: [job('Build', 4)],
      3: [job('Build', 8), job('Test 1/2', 9)],
      2: [job('Build', 8), job('Test 1/2', 9)],
      1: [job('Build', 8), job('Test 1/2', 9)],
      4: [job('Lint', 1)],
    },
  });
  const store = memoryStore();
  const history = await readCheckHistory(
    client,
    { ...request, workflows: [...request.workflows, { id: 78, jobs: ['Lint'] }] },
    { now: () => T0, store }
  );
  assert.deepEqual(history['77']?.branch, { Build: [4 * MIN, 4 * MIN, 4 * MIN] });
  assert.deepEqual(history['77'].defaultBranch?.['Test 1/2'], [9 * MIN, 9 * MIN, 9 * MIN]);
  assert.deepEqual(history['78'], { checkedAt: T0, branch: {}, defaultBranch: { Lint: [1 * MIN] } });
  assert.equal(calls.filter((call) => call === 'repo').length, 1, 'the default branch name is read once');
  assert.equal(checkEstimate(check({ name: 'Build' }), history)?.source, 'branch');
  assert.deepEqual(checkEstimate(check({ name: 'Test 1/2' }), history), {
    expectedMs: 9 * MIN,
    samples: 3,
    source: 'default',
  });
});

void test('a head branch with enough runs of every requested job does not read the default branch', async () => {
  const { client, calls } = fakeGitHub({
    runs: { '77:feature': [3, 2, 1] },
    // Lint has one run, but nobody asked about it.
    jobs: { 3: [job('Build', 5), job('Lint', 1)], 2: [job('Build', 5)], 1: [job('Build', 5)] },
  });
  const history = await readCheckHistory(
    client,
    { ...request, workflows: [{ id: 77, jobs: ['Build'] }] },
    { now: () => T0, store: memoryStore() }
  );
  assert.equal(history['77']?.defaultBranch, undefined);
  assert.ok(!calls.includes('repo'));
});

void test('a fork branch named like the default branch still falls back to the base repository', async () => {
  const { client } = fakeGitHub({
    runs: { '77:main': [{ id: 9, repo: 'fork/r' }, 3, 2, 1] },
    jobs: { 9: [job('Build', 2)], 3: [job('Build', 8)], 2: [job('Build', 8)], 1: [job('Build', 8)] },
  });
  const history = await readCheckHistory(
    client,
    { ...request, branch: 'main', headRepo: 'fork/r', workflows: [{ id: 77, jobs: ['Build'] }] },
    { now: () => T0, store: memoryStore() }
  );
  assert.deepEqual(history['77']?.branch, { Build: [2 * MIN] }, "the fork's own runs only");
  assert.deepEqual(history['77'].defaultBranch, { Build: [8 * MIN, 8 * MIN, 8 * MIN] }, "the base repository's runs");
});

void test('a failed default-branch read keeps the head branch history', async () => {
  const { client } = fakeGitHub({ runs: { '77:feature': [1] }, jobs: { 1: [job('Build', 5)] }, failDefault: true });
  const history = await readCheckHistory(client, request, { now: () => T0, store: memoryStore() });
  assert.deepEqual(history['77'], { checkedAt: T0, branch: { Build: [5 * MIN] } });
});

void test('a failed read gives no estimate and saves nothing, so the next read tries again', async () => {
  const { client, calls } = fakeGitHub({ runs: {}, jobs: {}, fail: true });
  const store = memoryStore();
  assert.deepEqual(await readCheckHistory(client, request, { now: () => T0, store }), {});
  assert.equal(store.entries.size, 0);
  await readCheckHistory(client, request, { now: () => T0, store });
  assert.equal(calls.length, 2);
});

void test('history rejects a URL that is not a GitHub pull request', async () => {
  const { client } = fakeGitHub({ runs: {}, jobs: {} });
  await assert.rejects(readCheckHistory(client, { ...request, url: 'file:///tmp/worktree' }, { store: memoryStore() }));
});

// Check details read one GraphQL query per workflow run, cache every job of it, and keep REST fallbacks (#431).
import test from 'node:test';
import assert from 'node:assert/strict';
import { githubCacheFor } from '../lib/github-client';
import { githubPriority, withGitHubPriority } from '../lib/github-scheduler';
import { createGitHubClientPool } from './cache-test-pool';
import { createCheckDetailsPreloader } from '../src/check-details-preloader';
import {
  cachedCheckDetails,
  cachedCheckLog,
  prefetchCheckLog,
  readCheckDetails,
  readCheckLog,
  readPrChecks,
} from '../src/pr-checks-service';

const sha = 'a'.repeat(40);
let prNumber = 0;
const jobUrl = (repo: string, run: number, job: number) =>
  `https://github.com/o/${repo}/actions/runs/${run}/job/${job}`;
interface Job {
  id: number;
  run: number;
  name: string;
  status?: string;
  conclusion?: string | null;
  steps?: number;
  annotations?: number;
  /** A check from another provider, without an Actions job URL. */
  external?: boolean;
}
interface Scenario {
  repo: string;
  jobs: Job[];
  /** What the run query reports for a job, when it differs from the check list (a newer state). */
  live?: Record<number, Partial<Job>>;
  listPermission?: string | null;
  runPermission?: string | null;
  runHead?: string;
  /** Run ids GraphQL does not resolve. */
  missingRuns?: number[];
  /** Jobs the run query leaves out, as past its first 100. */
  hidden?: number[];
}
const started = '2026-11-20T10:00:00Z',
  finished = '2026-11-20T10:02:00Z';
function harness(scenario: Scenario) {
  const url = `https://github.com/o/${scenario.repo}/pull/${++prNumber}`;
  const calls: { path: string; kind: string; priority: string }[] = [];
  const state = (job: Job) => ({ ...job, ...scenario.live?.[job.id] });
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  const pool = createGitHubClientPool({
    fetch: ((address: string, init: RequestInit) => {
      const path = new URL(address).pathname + new URL(address).search;
      const body =
        typeof init.body === 'string'
          ? (JSON.parse(init.body) as { query: string; variables?: { runUrl?: string } })
          : undefined;
      const kind = path !== '/graphql' ? 'rest' : body?.query.includes('resource(url:') ? 'run' : 'list';
      calls.push({ path, kind, priority: githubPriority() });
      const respond = (response: Response) => {
        Object.defineProperty(response, 'url', { value: address });
        return Promise.resolve(response);
      };
      if (kind === 'list')
        return respond(
          json({
            data: {
              p0: {
                viewerPermission: scenario.listPermission ?? null,
                pullRequest: {
                  headRefOid: sha,
                  commits: {
                    nodes: [
                      {
                        commit: {
                          oid: sha,
                          statusCheckRollup: {
                            contexts: {
                              pageInfo: { hasNextPage: false, endCursor: null },
                              nodes: [
                                ...scenario.jobs.map((job) => ({
                                  __typename: 'CheckRun',
                                  id: `CR_${job.id}`,
                                  databaseId: job.id,
                                  name: job.name,
                                  status: (job.status ?? 'completed').toUpperCase(),
                                  conclusion:
                                    job.status && job.status !== 'completed'
                                      ? null
                                      : (job.conclusion ?? 'failure').toUpperCase(),
                                  isRequired: true,
                                  detailsUrl: job.external
                                    ? `https://ci.example/${job.id}`
                                    : jobUrl(scenario.repo, job.run, job.id),
                                  url: job.external
                                    ? `https://ci.example/${job.id}`
                                    : jobUrl(scenario.repo, job.run, job.id),
                                  startedAt: started,
                                  completedAt: job.status && job.status !== 'completed' ? null : finished,
                                  checkSuite: { app: { name: 'GitHub Actions' } },
                                })),
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          })
        );
      if (kind === 'run') {
        const runId = Number(/\/actions\/runs\/(\d+)$/.exec(body?.variables?.runUrl ?? '')?.[1]);
        if (scenario.missingRuns?.includes(runId))
          return respond(json({ data: { rateLimit: { cost: 1 }, resource: null } }));
        const jobs = scenario.jobs.filter((job) => job.run === runId && !scenario.hidden?.includes(job.id)).map(state);
        return respond(
          json({
            data: {
              rateLimit: { cost: 1 },
              resource: {
                __typename: 'WorkflowRun',
                databaseId: runId,
                runAttempt: 2,
                checkSuite: {
                  app: { slug: 'github-actions' },
                  commit: { oid: scenario.runHead ?? sha },
                  repository: { viewerPermission: scenario.runPermission ?? null },
                  checkRuns: {
                    nodes: jobs.map((job) => {
                      const running = !!job.status && job.status !== 'completed';
                      const steps = Array.from({ length: Math.min(job.steps ?? 2, 100) }, (_, i) => ({
                        number: i + 1,
                        name: `Step ${i + 1}`,
                        status: running && i === 1 ? 'IN_PROGRESS' : 'COMPLETED',
                        conclusion: running && i === 1 ? null : 'SUCCESS',
                        startedAt: started,
                        completedAt: running && i === 1 ? null : finished,
                      }));
                      const annotations = Array.from({ length: Math.min(job.annotations ?? 1, 50) }, (_, i) => ({
                        path: 'src/main.ts',
                        location: { start: { line: 12 + i }, end: { line: 14 + i } },
                        annotationLevel: 'FAILURE',
                        title: `Type mismatch ${i}`,
                        message: 'Expected string',
                      }));
                      return {
                        databaseId: job.id,
                        name: job.name,
                        status: (job.status ?? 'completed').toUpperCase(),
                        conclusion: running ? null : (job.conclusion ?? 'failure').toUpperCase(),
                        startedAt: started,
                        completedAt: running ? null : finished,
                        title: `${job.name} failed`,
                        summary: 'One failure',
                        text: null,
                        steps: { totalCount: job.steps ?? 2, nodes: steps },
                        annotations: { totalCount: job.annotations ?? 1, nodes: annotations },
                      };
                    }),
                  },
                },
              },
            },
          })
        );
      }
      const run = /\/check-runs\/(\d+)$/.exec(path),
        notes = /\/check-runs\/(\d+)\/annotations/.exec(path),
        actions = /\/actions\/jobs\/(\d+)$/.exec(path);
      const find = (id: string) => scenario.jobs.find((job) => job.id === Number(id));
      if (run) {
        const job = find(run[1]);
        if (!job) throw Error(`Unexpected ${path}`);
        return respond(
          json({
            id: job.id,
            name: job.name,
            status: job.status ?? 'completed',
            conclusion: job.conclusion ?? 'failure',
            head_sha: sha,
            app: { slug: job.external ? 'depot' : 'github-actions' },
            html_url: job.external ? `https://ci.example/${job.id}` : jobUrl(scenario.repo, job.run, job.id),
            output: { title: `${job.name} failed`, summary: 'One failure', text: '' },
            started_at: started,
            completed_at: finished,
          })
        );
      }
      if (notes)
        return respond(
          json(
            Array.from({ length: find(notes[1])?.annotations ?? 1 }, (_, i) => ({
              path: 'src/main.ts',
              start_line: 12 + i,
              end_line: 14 + i,
              annotation_level: 'failure',
              title: `Type mismatch ${i}`,
              message: 'Expected string',
            }))
          )
        );
      if (actions) {
        const job = find(actions[1]);
        if (!job) throw Error(`Unexpected ${path}`);
        return respond(
          json({
            id: job.id,
            run_id: job.run,
            run_attempt: 2,
            status: job.status ?? 'completed',
            conclusion: job.conclusion ?? 'failure',
            started_at: started,
            completed_at: finished,
            steps: Array.from({ length: job.steps ?? 2 }, (_, i) => ({
              number: i + 1,
              name: `Step ${i + 1}`,
              status: 'completed',
              conclusion: 'success',
              started_at: started,
              completed_at: finished,
            })),
          })
        );
      }
      if (path === `/repos/o/${scenario.repo}`) return respond(json({ permissions: { push: true } }));
      if (path.endsWith('/logs'))
        return respond(
          new Response(null, { status: 302, headers: { location: 'https://logs.blob.core.windows.net/job' } })
        );
      throw Error(`Unexpected ${path}`);
    }) as typeof fetch,
  });
  const client = pool.client('fixture');
  const select = (id: number) => ({ url, headSha: sha, id: `check:${id}` });
  const count = (kind?: string, match?: string) =>
    calls.filter((call) => (!kind || call.kind === kind) && (!match || call.path.includes(match))).length;
  return { client, url, select, calls, count, list: () => readPrChecks(client, { url, headSha: sha }) };
}
const failing = (repo: string, extra: Partial<Scenario> = {}): Scenario => ({
  repo,
  listPermission: 'WRITE',
  jobs: [
    { id: 11, run: 9, name: 'Tests / macOS' },
    { id: 12, run: 9, name: 'Tests / Linux' },
    { id: 13, run: 9, name: 'Lint', conclusion: 'success' },
  ],
  ...extra,
});

void test('the first check of an uncached run makes one request; its other jobs then need none', async () => {
  const h = harness(failing('one'));
  await h.list();
  const before = h.calls.length;
  const detail = await readCheckDetails(h.client, h.select(11));
  assert.deepEqual(
    h.calls.slice(before).map((call) => call.kind),
    ['run'],
    'One GraphQL request for the run'
  );
  assert.equal(h.count('rest'), 0, 'No checks.get, annotations, job or repos.get read');
  assert.equal(detail.title, 'Tests / macOS failed');
  assert.deepEqual(detail.state, {
    status: 'completed',
    conclusion: 'failure',
    startedAt: started,
    completedAt: finished,
  });
  assert.deepEqual(detail.annotations, [
    {
      path: 'src/main.ts',
      startLine: 12,
      endLine: 14,
      level: 'failure',
      title: 'Type mismatch 0',
      message: 'Expected string',
    },
  ]);
  assert.deepEqual(detail.job, {
    id: 11,
    runId: 9,
    attempt: 2,
    status: 'completed',
    canRerun: true,
    steps: [1, 2].map((number) => ({
      name: `Step ${number}`,
      number,
      status: 'completed',
      conclusion: 'success',
      startedAt: started,
      completedAt: finished,
    })),
  });
  const after = h.calls.length;
  for (const id of [11, 12, 13])
    assert.ok(cachedCheckDetails(h.client, h.select(id), undefined, true), `check:${id} is cached`);
  const sibling = await readCheckDetails(h.client, h.select(12));
  assert.equal(h.calls.length, after, 'A job of a cached run opens with no request');
  assert.equal(sibling.job?.id, 12);
  assert.equal(sibling.title, 'Tests / Linux failed');
});

void test('opening two jobs of one run together shares one request', async () => {
  const h = harness(failing('together'));
  await h.list();
  const [a, b] = await Promise.all([
    readCheckDetails(h.client, h.select(11)),
    readCheckDetails(h.client, h.select(12)),
  ]);
  assert.equal(h.count('run'), 1);
  assert.equal(h.count('rest'), 0);
  assert.equal(a.job?.id, 11);
  assert.equal(b.job?.id, 12);
});

void test('rerun permission is read once per repository, never per check', async () => {
  // Neither GraphQL query knows the permission: REST reads it once for the repository.
  const h = harness({
    repo: 'perm',
    listPermission: null,
    jobs: [
      { id: 21, run: 9, name: 'A' },
      { id: 22, run: 10, name: 'B' },
      { id: 23, run: 11, name: 'C', annotations: 60 },
    ],
  });
  await h.list();
  for (const id of [21, 22, 23]) assert.equal((await readCheckDetails(h.client, h.select(id))).job?.canRerun, true);
  assert.equal(
    h.calls.filter((call) => call.path === '/repos/o/perm').length,
    1,
    'One repos.get for three checks in three runs'
  );
  // A read-only viewer from the check list: no rerun, and no repos.get either.
  const viewer = harness({ ...failing('viewer'), listPermission: 'READ' });
  await viewer.list();
  assert.equal((await readCheckDetails(viewer.client, viewer.select(11))).job?.canRerun, false);
  assert.equal(viewer.calls.filter((call) => call.path === '/repos/o/viewer').length, 0);
});

void test('jobs with more annotations or steps than one query reads, and jobs past the first 100, read REST', async () => {
  const h = harness({
    ...failing('fallback'),
    jobs: [
      { id: 31, run: 9, name: 'Many annotations', annotations: 60 },
      { id: 32, run: 9, name: 'Many steps', steps: 120 },
      { id: 33, run: 9, name: 'Past 100' },
      { id: 34, run: 9, name: 'Plain' },
    ],
    hidden: [33],
  });
  await h.list();
  const many = await readCheckDetails(h.client, h.select(31));
  assert.equal(h.count('run'), 1);
  assert.equal(many.annotations.length, 60, 'Every annotation, from REST');
  assert.equal(h.count('rest', '/check-runs/31/annotations'), 1);
  assert.equal((await readCheckDetails(h.client, h.select(32))).job?.steps.length, 120, 'Every step, from REST');
  assert.equal(h.count('rest', '/actions/jobs/32'), 1);
  assert.equal((await readCheckDetails(h.client, h.select(33))).title, 'Past 100 failed');
  assert.equal(h.calls.filter((call) => call.path === '/repos/o/fallback/check-runs/33').length, 1);
  assert.equal(h.count('run'), 1, 'The run was read once');
  const before = h.calls.length;
  await readCheckDetails(h.client, h.select(34));
  assert.equal(h.calls.length, before, 'A complete job of the run came from the run query');
});

void test('checks of other providers never query a run, and a run GraphQL cannot resolve reads REST for that repository', async () => {
  const other = harness({ ...failing('other'), jobs: [{ id: 71, run: 0, name: 'Depot', external: true }] });
  await other.list();
  const external = await readCheckDetails(other.client, other.select(71));
  assert.equal(external.job, undefined);
  assert.equal(external.annotations.length, 1);
  assert.equal(other.count('run'), 0);
  assert.deepEqual(
    other.calls.filter((call) => call.kind === 'rest').map((call) => call.path.split('?')[0]),
    ['/repos/o/other/check-runs/71', '/repos/o/other/check-runs/71/annotations']
  );
  const h = harness({
    ...failing('missing'),
    jobs: [
      { id: 41, run: 9, name: 'A' },
      { id: 42, run: 10, name: 'B' },
    ],
    missingRuns: [9],
  });
  await h.list();
  assert.equal((await readCheckDetails(h.client, h.select(41))).job?.steps.length, 2);
  assert.equal(h.count('run'), 1);
  assert.equal(h.calls.filter((call) => call.path === '/repos/o/missing/check-runs/41').length, 1);
  await readCheckDetails(h.client, h.select(42));
  assert.equal(h.count('run'), 1, 'The repository reads REST for a while, without asking GraphQL again');
  assert.equal(h.calls.filter((call) => call.path === '/repos/o/missing/check-runs/42').length, 1);
});

void test('the run query is newer than the snapshot: a queued job shows running, and a new snapshot reads again', async () => {
  const scenario = failing('newer', {
    jobs: [
      { id: 51, run: 9, name: 'Build', status: 'queued' },
      { id: 52, run: 9, name: 'Test', status: 'queued' },
    ],
    live: { 51: { status: 'in_progress' }, 52: { status: 'in_progress' } },
  });
  const h = harness(scenario);
  await h.list();
  const detail = await readCheckDetails(h.client, h.select(51));
  assert.equal(detail.state?.status, 'in_progress', 'The job state replaces the snapshot');
  assert.equal(detail.state.conclusion, null);
  assert.equal(detail.job?.status, 'in_progress');
  assert.deepEqual(
    detail.job.steps.map((step) => [step.status, step.completedAt]),
    [
      ['completed', finished],
      ['in_progress', null],
    ]
  );
  const runs = h.count('run');
  await readCheckDetails(h.client, h.select(52));
  assert.equal(h.count('run'), runs, 'A running sibling is fresh for 15 s');
  // The check list moves on: both jobs now completed. Saved details of the old state are not used.
  scenario.jobs = scenario.jobs.map((job) => ({ ...job, status: 'completed', conclusion: 'success' }));
  scenario.live = undefined;
  await readPrChecks(h.client, { url: h.url, headSha: sha }, { force: true });
  assert.equal(cachedCheckDetails(h.client, h.select(52)), undefined, 'A new job state misses the old details');
  const done = await readCheckDetails(h.client, h.select(52));
  assert.equal(done.state?.status, 'completed');
  assert.equal(h.count('run'), runs + 1, 'One request for the run again');
});

void test('running jobs revalidate after 15 s or a revalidation mark; completed jobs stay', async () => {
  const h = harness(
    failing('ttl', {
      jobs: [
        { id: 61, run: 9, name: 'Build', status: 'in_progress' },
        { id: 62, run: 9, name: 'Lint' },
      ],
    })
  );
  await h.list();
  await readCheckDetails(h.client, h.select(61));
  assert.equal(h.count('run'), 1);
  await readCheckDetails(h.client, h.select(61));
  await readCheckDetails(h.client, h.select(62));
  assert.equal(h.count('run'), 1, 'Fresh within the TTL');
  const now = Date.now;
  Date.now = () => now() + 16_000;
  try {
    await readCheckDetails(h.client, h.select(61));
    assert.equal(h.count('run'), 2, 'A running job reads its run again after 15 s');
    await readCheckDetails(h.client, h.select(62));
    assert.equal(h.count('run'), 2, 'A completed job does not');
  } finally {
    Date.now = now;
  }
  githubCacheFor(h.client)?.revalidate();
  await readCheckDetails(h.client, h.select(61));
  assert.equal(h.count('run'), 3, 'A revalidation mark reads a running job again');
});

void test('a run on another commit is rejected, as checks.get was', async () => {
  const h = harness(failing('moved', { runHead: 'b'.repeat(40) }));
  await h.list();
  await assert.rejects(readCheckDetails(h.client, h.select(11)), /different commit/);
  assert.equal(cachedCheckDetails(h.client, h.select(12)), undefined);
});

void test('the background preloader reads failed jobs of one run with one request, at background priority', async () => {
  const h = harness(failing('preload'));
  const snapshot = await h.list();
  assert.ok(snapshot);
  const reads: string[] = [];
  const loader = createCheckDetailsPreloader({
    canRun: () => true,
    fresh: (s, check) => !!cachedCheckDetails(h.client, { url: s.url, headSha: s.headSha, id: check.id }, check, true),
    read: (s, check) => {
      reads.push(check.id);
      return withGitHubPriority('background', () =>
        readCheckDetails(h.client, { url: s.url, headSha: s.headSha, id: check.id })
      );
    },
    publish() {},
  });
  loader.setTargets([snapshot]);
  loader.observe(snapshot);
  await loader.tick();
  assert.deepEqual(reads, ['check:11'], 'The first failed job loads the run; the others are then fresh');
  assert.equal(h.count('run'), 1);
  assert.equal(h.calls.find((call) => call.kind === 'run')?.priority, 'background');
});

void test('selecting a completed job starts its log read without checks.get, and Load log joins it', async () => {
  const h = harness(failing('logs'));
  await h.list();
  const original = globalThis.fetch;
  let downloads = 0;
  globalThis.fetch = (() => {
    downloads++;
    return Promise.resolve(new Response('FAIL line 12'));
  }) as unknown as typeof fetch;
  try {
    const before = h.calls.length;
    const prefetch = prefetchCheckLog(h.client, h.select(11));
    const [log] = await Promise.all([
      readCheckLog(h.client, h.select(11)),
      readCheckDetails(h.client, h.select(11)),
      prefetch,
    ]);
    assert.equal(log.text, 'FAIL line 12');
    assert.equal(downloads, 1, 'The reader joined the prefetch');
    assert.deepEqual(
      h.calls
        .slice(before)
        .map((call) => call.kind + ' ' + (call.kind === 'rest' ? call.path : ''))
        .sort(),
      ['rest /repos/o/logs/actions/jobs/11/logs', 'run '],
      'The log and the details start together: one log request and one run query'
    );
    assert.equal(cachedCheckLog(h.client, h.select(11))?.text, 'FAIL line 12');
    await prefetchCheckLog(h.client, h.select(11));
    assert.equal(downloads, 1, 'A kept log is not read again');
  } finally {
    globalThis.fetch = original;
  }
});

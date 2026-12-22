import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubClientPool, githubCacheFor, GitHubBackoffError } from '../lib/github-client';
import { createPrStatusService, PR_STATUS_MAX_STALE_MS } from '../src/pr-status-service';
import { readPrChecks } from '../src/pr-checks-service';
import { createQueueSignalsService } from '../src/queue-signals-service';
import type { PrChecks } from '../lib/pr-checks';
import type { QueueSignals } from '../lib/queue-signals';
import type { PrMetadata } from '../lib/types';
import { getPrMetadata, getReviewStatus, summarizeReviews } from '../lib/github';
import { readPrStatusGraph } from '../lib/pr-metadata-graphql';
import { graphPr } from './fake-pr-graphql';
import { requestBarrier } from './request-barrier';

const url = 'https://github.com/o/r/pull/1';
const head = 'a'.repeat(40);
const otherHead = 'b'.repeat(40);
const savedAt = 1_000_000;
function harness() {
  const calls: string[] = [];
  const pool = createGitHubClientPool({
    fetch: ((input: string, init: RequestInit) => {
      calls.push(`${init.method ?? 'GET'} ${new URL(input).pathname}`);
      return Promise.resolve(
        new Response(JSON.stringify({ id: 1 }), { status: 201, headers: { 'content-type': 'application/json' } })
      );
    }) as typeof fetch,
  });
  const client = pool.client('one');
  const cache = githubCacheFor(client);
  assert.ok(cache);
  return { calls, client, cache };
}
const core = {
  labels: ['bug'],
  isDraft: false,
  baseBranch: 'main',
  commitCount: 2,
  requestedReviewers: ['maya'],
  requestedTeams: [],
  autoMerge: null,
  milestone: null,
  reviewSummary: { approved: 1, changesRequested: 0, commented: 0 },
};
const saved = (headSha = head) => ({ url, headSha, baseSha: 'c'.repeat(40), checkedAt: savedAt, core });
const checks = (headSha: string): PrChecks => ({
  url,
  headSha,
  checkedAt: savedAt,
  checks: [
    {
      id: 'check:1',
      databaseId: 1,
      kind: 'check',
      provider: 'GitHub Actions',
      required: true,
      name: 'test',
      status: 'completed',
      conclusion: 'failure',
      url: null,
      startedAt: null,
      completedAt: null,
    },
  ],
});
const signals = (headSha: string): QueueSignals => ({
  url,
  headSha,
  checkedAt: savedAt,
  comments: 0,
  checks: { state: 'failure', total: 1, passed: 0, failed: 1 },
});
function service(now: () => number) {
  return createPrStatusService({
    metadata: () => Promise.reject(new Error('Saved reads must not contact GitHub')),
    reviews: () => Promise.reject(new Error('Saved reads must not contact GitHub')),
    checks: readPrChecks,
    signals: createQueueSignalsService(now),
    now,
  });
}

void test('cached status is served without requests for the same head', async () => {
  const h = harness();
  h.cache.set(`pr-status:v1:${url}`, saved());
  h.cache.set(`pr-checks:v2:${url}@${head}`, checks(head));
  h.cache.set(`queue-signals:v6:${url}@${head}`, signals(head));
  const status = await service(() => savedAt + 60_000).cached(h.client, url, head);
  assert.equal(h.calls.length, 0);
  assert.ok(status);
  assert.equal(status.stale, true);
  assert.equal(status.mergeable, null);
  assert.equal(status.mergeableState, null);
  assert.equal(status.headSha, head);
  assert.equal(status.checkedAt, savedAt);
  assert.deepEqual(status.labels, ['bug']);
  assert.deepEqual(status.reviewSummary, core.reviewSummary);
  assert.equal(status.ciChecks.length, 1);
  assert.equal(status.ciConclusion, 'failure');
  assert.equal(status.signals?.headSha, head);
});

void test('cached status is refused for another head, after a write, and past 24 hours', async () => {
  const h = harness();
  h.cache.set(`pr-status:v1:${url}`, saved());
  assert.equal(await service(() => savedAt).cached(h.client, url, otherHead), undefined, 'Another head');
  assert.equal(
    await service(() => savedAt + PR_STATUS_MAX_STALE_MS).cached(h.client, url, head),
    undefined,
    'Older than 24 hours'
  );
  assert.ok(await service(() => savedAt + PR_STATUS_MAX_STALE_MS - 1).cached(h.client, url, head));
  await h.client.request('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', {
    owner: 'o',
    repo: 'r',
    issue_number: 1,
    body: 'Done',
  });
  assert.deepEqual(h.calls, ['POST /repos/o/r/issues/1/comments']);
  assert.equal(await service(() => savedAt).cached(h.client, url, head), undefined, 'A write marks it stale');
});

void test('stale CI comes only from same-head snapshots', async () => {
  const h = harness();
  h.cache.set(`pr-status:v1:${url}`, saved());
  h.cache.set(`pr-checks:v2:${url}@${otherHead}`, checks(otherHead));
  h.cache.set(`queue-signals:v6:${url}@${otherHead}`, signals(otherHead));
  const status = await service(() => savedAt).cached(h.client, url, head);
  assert.ok(status);
  assert.deepEqual(status.ciChecks, []);
  assert.equal(status.ciConclusion, 'neutral');
  assert.equal(status.signals, undefined);
  assert.equal(status.checkSnapshot, undefined);
  assert.equal(h.calls.length, 0);
});

void test('concurrent status reads share one fetch and an account change discards the save', async () => {
  const h = harness();
  let reads = 0;
  let release!: () => void;
  const metadata = {
    headSha: head,
    baseSha: 'c'.repeat(40),
    mergeable: true,
    mergeableState: 'clean',
    ...core,
  } as unknown as PrMetadata;
  const status = createPrStatusService({
    metadata: () => {
      reads++;
      return new Promise((resolve) => {
        release = () => resolve(metadata);
      });
    },
    reviews: () => Promise.resolve(core.reviewSummary),
    checks: () => Promise.resolve(undefined),
    signals: () => Promise.resolve([]),
    now: () => savedAt,
  });
  const first = status.read(h.client, url);
  const second = status.read(h.client, url);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(reads, 1);
  assert.deepEqual(a, b);
  assert.equal(a.status.mergeable, true);
  assert.equal(a.status.stale, undefined);
  assert.ok(await status.cached(h.client, url, head), 'A completed read saves the core');

  h.cache.clear();
  const third = status.read(h.client, url);
  await new Promise((resolve) => setImmediate(resolve));
  h.cache.clear();
  release();
  await third;
  assert.equal(reads, 2);
  assert.equal(h.cache.get(`pr-status:v1:${url}`, (_v): _v is unknown => true), undefined);
  assert.equal(await status.cached(h.client, url, head), undefined);
});

/** A status service whose four reads record their start order and wait for `release`. */
function speculation(reportedHead: string) {
  const h = harness();
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const metadata = { headSha: reportedHead, baseSha: 'c'.repeat(40), mergeable: true, mergeableState: 'clean', ...core };
  const status = createPrStatusService({
    metadata: async () => {
      started.push('metadata');
      await gate;
      return metadata as unknown as PrMetadata;
    },
    reviews: () => {
      started.push('reviews');
      return Promise.resolve(core.reviewSummary);
    },
    checks: (_client, target) => {
      started.push(`checks:${target.headSha}`);
      return Promise.resolve(checks(target.headSha));
    },
    signals: (_client, requests) => {
      started.push(`signals:${requests[0].headSha}`);
      return Promise.resolve([signals(requests[0].headSha)]);
    },
    now: () => savedAt,
  });
  return { h, started, release, status };
}

void test('starts checks and signals with the expected head', async () => {
  const { h, started, release, status } = speculation(head);
  const read = status.read(h.client, url, false, head);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started.sort(), ['checks:' + head, 'metadata', 'reviews', 'signals:' + head].sort());
  release();
  const result = await read;
  assert.equal(started.length, 4, 'An unchanged head needs no second stage');
  assert.equal(result.status.headSha, head);
  assert.equal(result.status.checkSnapshot?.headSha, head);
  assert.equal(result.status.signals?.headSha, head);
});

void test('discards speculative results when the head moved', async () => {
  const { h, started, release, status } = speculation(otherHead);
  const read = status.read(h.client, url, false, head);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const result = await read;
  assert.deepEqual(started.slice(4).sort(), [`checks:${otherHead}`, `signals:${otherHead}`]);
  assert.equal(result.status.headSha, otherHead);
  assert.equal(result.status.checkSnapshot?.headSha, otherHead, 'Checks are never labelled with the old head');
  assert.equal(result.status.signals?.headSha, otherHead);
});

void test('a failed speculative read does not fail a moved-head status', async () => {
  const h = harness();
  const status = createPrStatusService({
    metadata: () => Promise.resolve({ headSha: otherHead, baseSha: 'c'.repeat(40), ...core } as unknown as PrMetadata),
    reviews: () => Promise.resolve(core.reviewSummary),
    checks: (_client, target) => Promise.resolve(checks(target.headSha)),
    signals: (_client, requests) =>
      requests[0].headSha === head ? Promise.reject(new Error('old head')) : Promise.resolve([signals(otherHead)]),
    now: () => savedAt,
  });
  const result = await status.read(h.client, url, false, head);
  assert.equal(result.status.signals?.headSha, otherHead);
});

const pullUrl = (n: number) => `https://github.com/o/r/pull/${n}`;
const pull = (overrides: Record<string, unknown> = {}) => ({
  headRefOid: head,
  baseRefOid: 'c'.repeat(40),
  isDraft: true,
  baseRefName: 'release',
  commits: { totalCount: 7 },
  labels: { nodes: [{ name: 'bug' }, { name: 'ui' }] },
  reviewRequests: {
    nodes: [
      { requestedReviewer: { __typename: 'User', login: 'maya' } },
      { requestedReviewer: { __typename: 'Bot', login: 'helper' } },
      { requestedReviewer: { __typename: 'Team', name: 'Platform' } },
    ],
  },
  autoMergeRequest: { mergeMethod: 'SQUASH' },
  milestone: { title: 'v2', dueOn: null },
  latestOpinionatedReviews: { nodes: [{ state: 'APPROVED', author: { login: 'ana' } }] },
  latestReviews: {
    nodes: [
      { state: 'COMMENTED', author: { login: 'ana' } },
      { state: 'COMMENTED', author: { login: 'li' } },
    ],
  },
  ...overrides,
});
/** Answers each aliased PR from `respond`, optionally after `gate`. */
function preloadHarness(respond: (alias: number) => unknown, gate?: Promise<void>) {
  const queries: string[] = [];
  const pool = createGitHubClientPool({
    fetch: (async (_input: string, init: RequestInit) => {
      const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as { query: string };
      queries.push(body.query);
      if (gate) await gate;
      const aliases = [...body.query.matchAll(/\bp(\d+): repository/g)].map((match) => Number(match[1]));
      const data = Object.fromEntries(aliases.map((i) => [`p${i}`, { pullRequest: respond(i) }]));
      return new Response(JSON.stringify({ data: { rateLimit: { cost: 1 }, ...data } }), {
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch,
  });
  const client = pool.client('one');
  const cache = githubCacheFor(client);
  assert.ok(cache);
  return { queries, client, cache };
}

void test('preload saves cores from one query for 25 PRs', async () => {
  const h = preloadHarness(() => pull());
  const status = service(() => savedAt);
  const targets = Array.from({ length: 25 }, (_, i) => ({ url: pullUrl(i + 1), headSha: head }));
  assert.equal((await status.preload(h.client, targets)).length, 25);
  assert.equal(h.queries.length, 1);
  assert.match(h.queries[0], /commits \{ totalCount \}/);
  await assert.rejects(status.preload(h.client, [...targets, { url: pullUrl(26), headSha: head }]));
  h.cache.set(`pr-checks:v2:${pullUrl(25)}@${head}`, { ...checks(head), url: pullUrl(25) });
  h.cache.set(`queue-signals:v6:${pullUrl(25)}@${head}`, { ...signals(head), url: pullUrl(25) });
  const saved = await status.cached(h.client, pullUrl(25), head);
  assert.ok(saved);
  assert.deepEqual(
    {
      labels: saved.labels,
      isDraft: saved.isDraft,
      baseBranch: saved.baseBranch,
      commitCount: saved.commitCount,
      requestedReviewers: saved.requestedReviewers,
      requestedTeams: saved.requestedTeams,
      autoMerge: saved.autoMerge,
      milestone: saved.milestone,
      reviewSummary: saved.reviewSummary,
    },
    {
      labels: ['bug', 'ui'],
      isDraft: true,
      baseBranch: 'release',
      commitCount: 7,
      requestedReviewers: ['maya', 'helper'],
      requestedTeams: ['Platform'],
      autoMerge: { method: 'squash' },
      milestone: { title: 'v2', dueOn: null },
      reviewSummary: { approved: 1, changesRequested: 0, commented: 1 },
    }
  );
  assert.equal(saved.mergeable, null, 'A preloaded copy never reports mergeability');
  assert.equal(saved.ciConclusion, 'failure');
  assert.deepEqual(status.saved(h.client, pullUrl(25)), {
    headSha: head,
    baseSha: 'c'.repeat(40),
    checkedAt: savedAt,
    revalidate: false,
  });
});

void test('preload skips a head mismatch', async () => {
  const h = preloadHarness((i) => (i === 0 ? pull({ headRefOid: otherHead }) : i === 1 ? null : pull()));
  const status = service(() => savedAt);
  const saved = await status.preload(h.client, [1, 2, 3].map((n) => ({ url: pullUrl(n), headSha: head })));
  assert.deepEqual(saved, [pullUrl(3)]);
  assert.equal(status.saved(h.client, pullUrl(1)), undefined, 'A copy for another head is never saved');
  assert.equal(status.saved(h.client, pullUrl(2)), undefined);
});

void test('preload never overwrites a newer copy or saves after a write', async () => {
  const h = preloadHarness(() => pull());
  h.cache.set(`pr-status:v1:${pullUrl(1)}`, { ...saved(), url: pullUrl(1), checkedAt: savedAt + 1 });
  assert.deepEqual(await service(() => savedAt).preload(h.client, [{ url: pullUrl(1), headSha: head }]), []);
  assert.equal(service(() => savedAt).saved(h.client, pullUrl(1))?.checkedAt, savedAt + 1);

  let release!: () => void;
  const gated = preloadHarness(
    () => pull(),
    new Promise<void>((resolve) => (release = resolve))
  );
  const status = service(() => savedAt);
  const loading = status.preload(gated.client, [{ url: pullUrl(1), headSha: head }]);
  await new Promise((resolve) => setImmediate(resolve));
  // A write invalidates the account's cache while the query is in flight.
  gated.cache.invalidate(() => false);
  release();
  assert.deepEqual(await loading, []);
  assert.equal(status.saved(gated.client, pullUrl(1)), undefined);
});

void test('cached waits briefly for an in-flight preload', async (t) => {
  // The wait is capped by a timer; it is fake, so the test moves it instead of waiting.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  let release!: () => void;
  const h = preloadHarness(
    () => pull(),
    new Promise<void>((resolve) => (release = resolve))
  );
  const status = service(() => savedAt);
  const loading = status.preload(h.client, [{ url: pullUrl(1), headSha: head }]);
  const opened = status.cached(h.client, pullUrl(1), head);
  await turn();
  release();
  assert.ok(await opened, 'A click during a hover prefetch opens from the new saved copy');
  await loading;

  const stuck = preloadHarness(() => pull(), new Promise<void>(() => {}));
  void status.preload(stuck.client, [{ url: pullUrl(1), headSha: head }]);
  let answered = false;
  const waiting = status.cached(stuck.client, pullUrl(1), head).finally(() => { answered = true; });
  await turn();
  t.mock.timers.tick(249);
  await turn();
  assert.equal(answered, false, 'It waits for the preload');
  t.mock.timers.tick(1);
  assert.equal(await waiting, undefined, 'After 250 ms it answers without the stuck preload');
});

void test('a later comment never replaces an approval or a request for changes; a dismissal clears it', () => {
  const r = (login: string, state: string, canPush?: boolean) => ({ login, state, canPush });
  // A request for changes, then a reply in the thread (an empty COMMENTED review).
  assert.deepEqual(summarizeReviews([r('marijnz', 'CHANGES_REQUESTED'), r('marijnz', 'COMMENTED')]), {
    approved: 0,
    changesRequested: 1,
    commented: 0,
  });
  // An approval, then a comment by the same reviewer.
  assert.deepEqual(summarizeReviews([r('evans', 'APPROVED'), r('evans', 'COMMENTED')]), {
    approved: 1,
    changesRequested: 0,
    commented: 0,
  });
  assert.deepEqual(summarizeReviews([r('ana', 'APPROVED'), r('ana', 'DISMISSED')]), {
    approved: 0,
    changesRequested: 0,
    commented: 0,
  });
  assert.deepEqual(summarizeReviews([r('ana', 'CHANGES_REQUESTED'), r('Ana', 'APPROVED')]).changesRequested, 0);
  // The author's own reply is a comment, not an opinion.
  assert.deepEqual(
    summarizeReviews([r('marijnz', 'CHANGES_REQUESTED'), r('author', 'COMMENTED'), r('li', 'COMMENTED'), r('li', 'PENDING')]),
    { approved: 0, changesRequested: 1, commented: 2 }
  );
  // Opinions of reviewers without write access do not count (klanggames/seed#24325 shape).
  assert.deepEqual(summarizeReviews([r('daniil', 'CHANGES_REQUESTED', true), r('kirill', 'CHANGES_REQUESTED', false)]), {
    approved: 0,
    changesRequested: 1,
    commented: 0,
  });
  assert.equal(summarizeReviews([r('kirill', 'APPROVED', false)]).approved, 0);
});

/** A GitHub stand-in that applies `latestOpinionatedReviews(writersOnly:true)` and `latestReviews` to a history. */
function reviewHistoryGraph(history: { login: string; state: string; canPush: boolean }[]) {
  const latest = new Map<string, { login: string; state: string; canPush: boolean }>();
  const opinionated = new Map<string, { login: string; state: string; canPush: boolean }>();
  for (const review of history) {
    latest.set(review.login, review);
    if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) opinionated.set(review.login, review);
  }
  const nodes = (reviews: { login: string; state: string }[]) => ({
    nodes: reviews.map(({ login, state }) => ({ state, author: { login } })),
  });
  return {
    latestOpinionatedReviews: nodes([...opinionated.values()].filter((review) => review.canPush)),
    latestReviews: nodes([...latest.values()]),
  };
}

void test('both status paths read the reviews that count, with more than 100 reviews and non-writers', async () => {
  // 101 reviews. The only request for changes is first, which a `reviews(last:100)` read would miss.
  const first = [
    { login: 'pawel', state: 'CHANGES_REQUESTED', canPush: true },
    ...Array.from({ length: 100 }, (_, i) => ({ login: i % 2 ? 'author' : 'pawel', state: 'COMMENTED', canPush: true })),
  ];
  // 101 reviews. The only request for changes is last, which a `listReviews` first page would miss.
  const last = [
    ...Array.from({ length: 100 }, (_, i) => ({ login: i % 2 ? 'author' : 'pawel', state: 'COMMENTED', canPush: true })),
    { login: 'pawel', state: 'CHANGES_REQUESTED', canPush: true },
    { login: 'kirill', state: 'APPROVED', canPush: false },
  ];
  for (const history of [first, last]) {
    const graph = reviewHistoryGraph(history);
    const queries: string[] = [];
    const octokit = {
      graphql: (query: string) => {
        queries.push(query);
        return Promise.resolve({ repository: { pullRequest: graph } });
      },
    } as unknown as Parameters<typeof getReviewStatus>[0];
    const fresh = await getReviewStatus(octokit, 'o', 'r', 1);
    assert.deepEqual(fresh, { approved: 0, changesRequested: 1, commented: 1 });
    assert.match(queries[0], /latestOpinionatedReviews\(first:100,writersOnly:true\)/);
    assert.doesNotMatch(queries[0], /\breviews\(/);

    const h = preloadHarness(() => pull(graph));
    const status = service(() => savedAt);
    await status.preload(h.client, [{ url: pullUrl(1), headSha: head }]);
    assert.doesNotMatch(h.queries[0], /\breviews\(/);
    h.cache.set(`pr-checks:v1:${pullUrl(1)}@${head}`, { ...checks(head), url: pullUrl(1) });
    h.cache.set(`queue-signals:v6:${pullUrl(1)}@${head}`, { ...signals(head), url: pullUrl(1) });
    assert.deepEqual((await status.cached(h.client, pullUrl(1), head))?.reviewSummary, fresh);
  }
});

void test('a fresh read reports the merge, and the saved copy for the unchanged head says merged too', async () => {
  const h = harness();
  const merged = { headSha: head, baseSha: 'c'.repeat(40), mergeable: null, mergeableState: 'unknown', merged: true, state: 'closed', updatedAt: '2026-11-14T09:06:41Z', ...core } as unknown as PrMetadata;
  const status = createPrStatusService({
    metadata: () => Promise.resolve(merged),
    reviews: () => Promise.resolve(core.reviewSummary),
    checks: () => Promise.resolve(undefined),
    signals: () => Promise.resolve([]),
    now: () => savedAt,
  });
  const result = await status.read(h.client, url, false, head);
  assert.deepEqual(result.status.lifecycle, { state: 'closed', merged: true, updatedAt: '2026-11-14T09:06:41Z' });
  assert.deepEqual((await status.cached(h.client, url, head))?.lifecycle, result.status.lifecycle);
  // A copy saved before lifecycles existed claims nothing.
  h.cache.set(`pr-status:v1:${url}`, saved());
  assert.equal((await status.cached(h.client, url, head))?.lifecycle, undefined);
});

void test('a preloaded copy carries the GraphQL state', async () => {
  const h = preloadHarness((i) => pull(i === 0 ? { state: 'MERGED', updatedAt: '2026-11-14T09:06:41Z' } : { state: 'OPEN', updatedAt: '2026-11-13T00:00:00Z' }));
  const status = service(() => savedAt);
  await status.preload(h.client, [1, 2].map((n) => ({ url: pullUrl(n), headSha: head })));
  assert.match(h.queries[0], /state updatedAt headRefOid/);
  assert.deepEqual((await status.cached(h.client, pullUrl(1), head))?.lifecycle, { state: 'closed', merged: true, updatedAt: '2026-11-14T09:06:41Z' });
  assert.equal((await status.cached(h.client, pullUrl(2), head))?.lifecycle?.state, 'open');
});

/** A GitHub stand-in for whole status reads: it records each request, how many run at once, and answers by shape. */
function statusGraph(options: { head?: string; labels?: number; pullError?: boolean; together?: number[] } = {}) {
  const reported = options.head ?? head;
  const requests: string[] = [];
  const hold = requestBarrier(options.together ?? []);
  const rest = {
    number: 1,
    title: 'Status',
    user: { login: 'author' },
    base: { ref: 'release', sha: 'c'.repeat(40), repo: { full_name: 'o/r' } },
    head: { ref: 'feature', sha: reported, repo: { full_name: 'o/r' } },
    state: 'open',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-02T00:00:00Z',
    html_url: url,
    labels: Array.from({ length: options.labels ?? 2 }, (_, i) => ({ name: i ? `label-${i}` : 'bug' })),
    mergeable: true,
    mergeable_state: 'clean',
    draft: true,
    commits: 7,
    requested_reviewers: [{ login: 'maya' }],
    requested_teams: [{ name: 'Platform' }],
    auto_merge: { merge_method: 'squash' },
    milestone: null,
  };
  const graph = graphPr(rest);
  // GitHub's connections stop at 100 nodes; the count says there are more.
  const labels = { totalCount: graph.labels.totalCount, nodes: graph.labels.nodes.slice(0, 100) };
  const status = {
    ...graph,
    labels,
    latestOpinionatedReviews: { nodes: [{ state: 'APPROVED', author: { login: 'ana' } }] },
    latestReviews: { nodes: [{ state: 'COMMENTED', author: { login: 'li' } }] },
  };
  const signalsOf = (headRefOid: string) => ({
    headRefOid,
    state: 'OPEN',
    isDraft: true,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: null,
    baseRefName: 'release',
    baseRefOid: 'c'.repeat(40),
    baseRef: { compare: { behindBy: 0 } },
    mergeQueue: null,
    mergeQueueEntry: null,
    comments: { totalCount: 0 },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { totalCount: 1, checkRunCountsByState: [{ state: 'FAILURE', count: 1 }], statusContextCountsByState: [] } } } }] },
  });
  const pool = createGitHubClientPool({
    fetch: (async (input: string, init: RequestInit) => {
      await hold();
      const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      if (init.method !== 'POST') {
        requests.push('rest pulls.get');
        return json(rest);
      }
      const query = (JSON.parse(typeof init.body === 'string' ? init.body : '{}') as { query: string }).query;
      const pullData = options.pullError ? null : { pullRequest: status };
      const pullErrors = options.pullError ? [{ message: 'Something went wrong', path: ['pull', 'pullRequest', 'headRepository'] }] : [];
      if (query.includes('contexts(first:100')) {
        requests.push('checks');
        return json({ data: { p0: { pullRequest: { headRefOid: reported, commits: { nodes: [{ commit: { oid: reported, statusCheckRollup: null } }] } } } } });
      }
      if (query.includes('checkRunCountsByState')) {
        const withPull = query.includes('pull: repository');
        requests.push(withPull ? 'signals+pull' : 'signals');
        const data = { rateLimit: { cost: 1 }, p0: { pullRequest: signalsOf(reported) }, ...(withPull ? { pull: pullData } : {}) };
        return json(withPull && options.pullError ? { data, errors: pullErrors } : { data });
      }
      if (query.includes('pull: repository')) {
        requests.push('pull');
        return json(options.pullError ? { data: { rateLimit: { cost: 1 }, pull: pullData }, errors: pullErrors } : { data: { rateLimit: { cost: 1 }, pull: pullData } });
      }
      requests.push('reviews');
      return json({ data: { repository: { pullRequest: status } } });
    }) as typeof fetch,
  });
  const client = pool.client('status');
  const service = createPrStatusService({
    metadata: getPrMetadata,
    reviews: getReviewStatus,
    checks: readPrChecks,
    signals: createQueueSignalsService(() => savedAt),
    pull: readPrStatusGraph,
    now: () => savedAt,
  });
  return { client, service, requests };
}

void test('opening a PR with its head reads the whole status in two requests at once', { timeout: 5_000 }, async () => {
  // Both responses are held until both requests have started.
  const g = statusGraph({ together: [2] });
  const { status, metadata } = await g.service.read(g.client, url, false, head);
  assert.deepEqual(g.requests.sort(), ['checks', 'signals+pull']);
  assert.equal(metadata.source, 'graphql');
  assert.equal(metadata.headSha, head);
  assert.deepEqual(
    {
      labels: status.labels,
      isDraft: status.isDraft,
      baseBranch: status.baseBranch,
      commitCount: status.commitCount,
      requestedReviewers: status.requestedReviewers,
      requestedTeams: status.requestedTeams,
      autoMerge: status.autoMerge,
      mergeable: status.mergeable,
      mergeableState: status.mergeableState,
      reviewSummary: status.reviewSummary,
    },
    {
      labels: ['bug', 'label-1'],
      isDraft: true,
      baseBranch: 'release',
      commitCount: 7,
      requestedReviewers: ['maya'],
      requestedTeams: ['Platform'],
      autoMerge: { method: 'squash' },
      mergeable: true,
      mergeableState: 'clean',
      reviewSummary: { approved: 1, changesRequested: 0, commented: 1 },
    }
  );
  assert.equal(status.signals?.headSha, head);
  assert.equal(status.checkSnapshot?.headSha, head);
  assert.ok(await g.service.cached(g.client, url, head), 'The read saves the core');
});

void test('a status read without a head reads the PR in one request, then checks and signals together', async () => {
  const g = statusGraph();
  const { status } = await g.service.read(g.client, url, true);
  assert.equal(g.requests[0], 'pull');
  assert.deepEqual(g.requests.slice(1).sort(), ['checks', 'signals']);
  assert.equal(status.signals?.headSha, head);
  assert.deepEqual(status.reviewSummary, { approved: 1, changesRequested: 0, commented: 1 });
});

void test('a PR read GraphQL cannot answer exactly falls back to REST and the reviews query, never a guess', async () => {
  // An error under the PR read: nothing in it is trusted. The signals from the same query still count.
  const failed = statusGraph({ pullError: true });
  const read = await failed.service.read(failed.client, url, false, head);
  assert.deepEqual(failed.requests.slice(2).sort(), ['rest pulls.get', 'reviews']);
  assert.equal(read.metadata.source, 'rest');
  assert.deepEqual(read.status.reviewSummary, { approved: 1, changesRequested: 0, commented: 1 });
  assert.equal(read.status.signals?.headSha, head);
  assert.equal(failed.requests.length, 4);

  // More than 100 labels: only REST lists them all. The reviews in the answer are still exact.
  const many = statusGraph({ labels: 101 });
  const { metadata, status } = await many.service.read(many.client, url, false, head);
  assert.deepEqual(many.requests.slice(2), ['rest pulls.get']);
  assert.equal(metadata.source, 'rest');
  assert.equal(status.labels.length, 101);
  assert.deepEqual(status.reviewSummary, { approved: 1, changesRequested: 0, commented: 1 });
});

void test('a moved head reads checks and signals again for the head GitHub reports', async () => {
  const g = statusGraph({ head: otherHead });
  const { status } = await g.service.read(g.client, url, false, head);
  assert.deepEqual(g.requests.slice(0, 2).sort(), ['checks', 'signals+pull']);
  assert.deepEqual(g.requests.slice(2).sort(), ['checks', 'signals']);
  assert.equal(status.headSha, otherHead);
  assert.equal(status.signals?.headSha, otherHead, 'Signals never describe the old head');
  assert.equal(status.checkSnapshot?.headSha, otherHead);
});

void test('a rate-limited PR read stops the status read instead of fanning out to REST', async () => {
  const h = harness();
  const started: string[] = [];
  const status = createPrStatusService({
    metadata: () => (started.push('metadata'), Promise.reject(new Error('not reached'))),
    reviews: () => (started.push('reviews'), Promise.reject(new Error('not reached'))),
    checks: () => Promise.resolve(undefined),
    signals: () => Promise.resolve([]),
    pull: () => Promise.reject(new GitHubBackoffError(savedAt + 60_000)),
    now: () => savedAt,
  });
  await assert.rejects(status.read(h.client, url, true), GitHubBackoffError);
  assert.deepEqual(started, []);
});

void test('a rate-limited signals query stops the opened status read instead of fanning out to REST', async () => {
  const h = harness();
  const started: string[] = [];
  const status = createPrStatusService({
    metadata: () => (started.push('metadata'), Promise.reject(new Error('not reached'))),
    reviews: () => (started.push('reviews'), Promise.reject(new Error('not reached'))),
    checks: () => Promise.resolve(undefined),
    signals: (_client, _requests, options) => {
      options.withPull?.({ pullRequest: null, failed: true, limited: new GitHubBackoffError(savedAt + 60_000) });
      return Promise.resolve([]);
    },
    pull: () => Promise.reject(new Error('not reached')),
    now: () => savedAt,
  });
  await assert.rejects(status.read(h.client, url, false, head), GitHubBackoffError);
  assert.deepEqual(started, []);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubClientPool } from '../lib/github-client';
import { createQueueSignalsService } from '../src/queue-signals-service';
import { QUEUE_SIGNALS_TTL, overviewStatusOptions, overviewStatusPriority, viewerReview } from '../lib/queue-signals';
const request = { url: 'https://github.com/example/repo/pull/1', headSha: 'abc123' };
function harness() {
  let now = 1_000_000,
    calls = 0,
    fail = false;
  let response: unknown = {
    p0: {
      pullRequest: {
        headRefOid: 'abc123',
        state: 'OPEN',
        isDraft: false,
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'BEHIND',
        reviewDecision: 'APPROVED',
        baseRefName: 'feature/base',
        baseRefOid: 'base123',
        baseRef: { compare: { behindBy: 3 } },
        mergeQueue: null,
        mergeQueueEntry: null,
        comments: { totalCount: 4 },
        reviews: { nodes: [{ id: 'R1', url: request.url+'#pullrequestreview-1', submittedAt: '2026-11-01T10:00:00Z', state: 'APPROVED', author: { login: 'reviewer' }, commit: { oid: 'previous-head' } }] },
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  state: 'SUCCESS',
                  contexts: {
                    totalCount: 130,
                    checkRunCountsByState: [{ state: 'SUCCESS', count: 125 }],
                    statusContextCountsByState: [{ state: 'SUCCESS', count: 5 }],
                  },
                },
              },
            },
          ],
        },
      },
    },
  };
  const queries: string[] = [];
  const pool = createGitHubClientPool({
    now: () => now,
    sleep: ms => { now += ms; return Promise.resolve(); },
    fetch: ((_url, init) => {
      calls++;
      queries.push(typeof init?.body === 'string' ? init.body : '');
      return Promise.resolve(
        new Response(JSON.stringify(fail ? { message: 'rate limited' } : { data: response }), {
          status: fail ? 429 : 200,
          headers: { 'content-type': 'application/json', ...(fail ? { 'retry-after': '600' } : {}) },
        })
      );
    }) as typeof fetch,
  });
  return {
    get: createQueueSignalsService(() => now),
    client: pool.client('fixture'),
    other: () => pool.client('other'),
    calls: () => calls,
    queries,
    advance: (ms = QUEUE_SIGNALS_TTL + 1) => {
      now += ms;
    },
    fail: () => {
      fail = true;
    },
    respond: (value: unknown) => {
      response = value;
    },
  };
}
void test('queue reads coalesce, cache across service instances, and count over 100 checks including commit statuses', async () => {
  const h = harness();
  const [a, b] = await Promise.all([h.get(h.client, [request]), h.get(h.client, [request])]);
  assert.deepEqual(a, b);
  assert.deepEqual(a[0].checks, { state: 'success', passed: 130, skipped: 0, total: 130, failed: 0, running: 0 });
  assert.equal(a[0].comments, 4);
  assert.equal(a[0].latestReview?.headSha, 'previous-head');
  assert.equal(a[0].latestReview.url, request.url+'#pullrequestreview-1');
  assert.match(h.queries[0], /commit \{ oid \}/);
  assert.equal(a[0].readiness?.mergeState, 'BEHIND');
  assert.equal(a[0].readiness.behindBy, 3);
  assert.match(h.queries[0], /mergeStateStatus reviewDecision/);
  assert.equal(h.calls(), 1);
  await h.get(h.client, [request]);
  assert.equal(h.calls(), 1);
  const restarted = createQueueSignalsService(() => 1_000_000);
  await restarted(h.client, [request]);
  assert.equal(h.calls(), 1);
  await h.get(h.other(), [request]);
  assert.equal(h.calls(), 2, 'Credentials do not share snapshots');
});
void test('cached-only reads never request GitHub, including stale snapshots; explicit refresh bypasses freshness', async () => {
  const h = harness();
  assert.deepEqual(await h.get(h.client, [request], { cachedOnly: true }), []);
  assert.equal(h.calls(), 0);
  const original = await h.get(h.client, [request]);
  await h.get(h.client, [request], { force: true });
  assert.equal(h.calls(), 2);
  h.advance();
  // The cache stores JSON, so fields set to `undefined` are absent, as after a restart.
  assert.deepEqual(await h.get(h.client, [request], { cachedOnly: true }), JSON.parse(JSON.stringify(original)));
  assert.equal(h.calls(), 2);
  h.fail();
  await h.get(h.client, [request], { force: true });
  const calls = h.calls();
  await h.get(h.client, [request], { force: true });
  assert.equal(h.calls(), calls, 'Explicit refresh still respects the retry deadline');
});
void test('visible rows use one batch and snapshots never cross commit revisions', async () => {
  const h = harness();
  const next = { ...request, url: 'https://github.com/example/other/pull/2', headSha: 'def456' };
  const values = await h.get(h.client, [request, next]);
  assert.equal(values.length, 1);
  assert.match(h.queries[0], /p0:/);
  assert.match(h.queries[0], /p1:/);
  assert.equal(h.calls(), 1);
  assert.deepEqual(await h.get(h.client, [{ ...request, headSha: 'newsha' }]), []);
  await assert.rejects(
    h.get(
      h.client,
      Array.from({ length: 26 }, () => request)
    )
  );
  await assert.rejects(h.get(h.client, [{ ...request, url: 'https://evil.example/pull/1' }]));
});
void test('rate limiting preserves dated snapshots without retry traffic', async () => {
  const h = harness();
  const [original] = await h.get(h.client, [request]);
  h.advance();
  h.fail();
  assert.deepEqual(await h.get(h.client, [request]), [JSON.parse(JSON.stringify(original))]);
  assert.equal(h.calls(), 2);
  await h.get(h.client, [request]);
  assert.equal(h.calls(), 2);
  h.advance();
  await h.get(h.client, [request]);
  assert.equal(h.calls(), 2, 'Shared Retry-After gate outlasts the service cooldown');
});
void test('a PR with no check rollup is neutral, never reported as passing', async () => {
  const h = harness();
  h.respond({ p0: { pullRequest: { headRefOid: 'abc123', comments: { totalCount: 0 }, commits: { nodes: [] } } } });
  assert.deepEqual((await h.get(h.client, [request]))[0].checks, { state: 'neutral', passed: 0, skipped: 0, total: 0, failed: 0, running: 0 });
});

void test('skipped checks are separate from successful checks', async () => {
  const h = harness();
  h.respond({
    p0: {
      pullRequest: {
        headRefOid: 'abc123',
        comments: { totalCount: 0 },
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  state: 'SUCCESS',
                  contexts: {
                    totalCount: 3,
                    checkRunCountsByState: [
                      { state: 'SUCCESS', count: 1 },
                      { state: 'SKIPPED', count: 1 },
                      { state: 'NEUTRAL', count: 1 },
                    ],
                    statusContextCountsByState: [],
                  },
                },
              },
            },
          ],
        },
      },
    },
  });
  assert.deepEqual((await h.get(h.client, [request]))[0].checks, { state: 'success', passed: 1, skipped: 2, total: 3, failed: 0, running: 0 });
});

void test('active PR statuses refresh sooner and share their result with visible queue rows', async () => {
  const h = harness();
  await h.get(h.client, [request]);
  h.advance(30_000);
  await h.get(h.client, [request]);
  assert.equal(h.calls(), 1, 'The queue keeps its two-minute cadence');
  await h.get(h.client, [request], { active: true });
  assert.equal(h.calls(), 2, 'The active PR refreshes after thirty seconds');
  await h.get(h.client, [request]);
  assert.equal(h.calls(), 2, 'The queue reuses the active PR refresh');
});

void test('a head mismatch signals a targeted metadata refresh without publishing checks for the wrong revision', async () => {
  const h = harness();
  const changed: string[] = [];
  const read = createQueueSignalsService(() => 1_000_000, (_client, url, sha) => changed.push(`${url}@${sha}`));
  assert.deepEqual(await read(h.client, [{ ...request, headSha: 'oldsha' }]), []);
  assert.deepEqual(changed, [`${request.url}@abc123`]);
});

void test('signals carry each writer’s latest opinion, which a newer comment by the author does not hide', async () => {
  const h = harness();
  const base = (await h.get(h.client, [request]))[0];
  assert.equal(base.opinions, undefined, 'A response without opinions claims none');
  assert.match(
    h.queries[0],
    /latestOpinionatedReviews\(first:100,writersOnly:true\) \{ nodes \{ url submittedAt state author \{ login \} commit \{ oid \} \} \}/
  );
  const second = { ...request, headSha: 'def456' };
  const review = (n: number, login: string, state: string, oid: string | null = 'def456') => ({
    id: `R${n}`,
    url: `${request.url}#pullrequestreview-${n}`,
    submittedAt: `2026-11-0${n}T10:00:00Z`,
    state,
    author: { login },
    commit: oid ? { oid } : null,
  });
  h.respond({
    p0: {
      pullRequest: {
        headRefOid: 'def456',
        state: 'OPEN',
        isDraft: false,
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'BLOCKED',
        reviewDecision: null,
        baseRefName: 'main',
        baseRefOid: 'base',
        baseRef: null,
        mergeQueue: null,
        mergeQueueEntry: null,
        comments: { totalCount: 0, nodes: [] },
        // The newest review is the author's own reply in a thread (klanggames/seed#37045 shape).
        reviews: { nodes: [review(4, 'author', 'COMMENTED')] },
        latestOpinionatedReviews: {
          nodes: [
            review(1, 'marijnz', 'CHANGES_REQUESTED', null),
            review(2, 'evans', 'APPROVED'),
            review(3, 'ana', 'DISMISSED'),
            null,
          ],
        },
        commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
      },
    },
  });
  const [value] = await h.get(h.client, [second]);
  assert.equal(value.latestReview?.author, 'author');
  assert.deepEqual(value.opinions, [
    {
      url: `${request.url}#pullrequestreview-1`,
      author: 'marijnz',
      state: 'CHANGES_REQUESTED',
      submittedAt: '2026-11-01T10:00:00Z',
      headSha: null,
    },
    {
      url: `${request.url}#pullrequestreview-2`,
      author: 'evans',
      state: 'APPROVED',
      submittedAt: '2026-11-02T10:00:00Z',
      headSha: 'def456',
    },
  ]);
  const calls = h.calls();
  const restarted = createQueueSignalsService(() => 1_000_000);
  assert.deepEqual((await restarted(h.client, [second]))[0].opinions, value.opinions, 'Saved signals keep the opinions');
  assert.equal(h.calls(), calls);
});
void test('signals carry GitHub’s comment total, recent authors, the head author and unresolved thread ids', async () => {
  const h = harness();
  const pr = (patch: Record<string, unknown>) => ({
    headRefOid: 'abc123', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    reviewDecision: null, baseRefName: 'main', baseRefOid: 'base', baseRef: null, mergeQueue: null, mergeQueueEntry: null,
    commits: { nodes: [{ commit: { author: { user: { login: 'me' } }, committer: { user: null }, statusCheckRollup: null } }] },
    ...patch,
  });
  // The klanggames/seed#27707 shape: 4 conversation comments, 24 in GitHub's list.
  h.respond({ p0: { pullRequest: pr({
    totalCommentsCount: 24,
    comments: { totalCount: 4, nodes: [
      { id: 'C1', createdAt: '2026-11-01T10:00:00Z', isMinimized: false, author: { __typename: 'Bot', login: 'github-actions' } },
      { id: 'C2', createdAt: '2026-11-01T11:00:00Z', isMinimized: true, author: { __typename: 'User', login: 'jan' } },
    ] },
    reviews: { nodes: [
      { id: 'R1', url: `${request.url}#pullrequestreview-1`, submittedAt: '2026-11-01T09:00:00Z', state: 'CHANGES_REQUESTED', author: { __typename: 'User', login: 'jan' }, commit: null },
      { id: 'R2', url: `${request.url}#pullrequestreview-2`, submittedAt: '2026-11-01T12:00:00Z', state: 'COMMENTED', author: { __typename: 'User', login: 'me' }, commit: { oid: 'abc123' } },
    ] },
    reviewThreads: { totalCount: 3, nodes: [{ id: 'T1', isResolved: false }, { id: 'T2', isResolved: true }, { id: 'T3', isResolved: false }] },
  }) } });
  const [value] = await h.get(h.client, [request]);
  assert.equal(value.comments, 24, 'Issue comments plus review comments, as in GitHub’s PR list');
  assert.equal(value.latestReview?.url, `${request.url}#pullrequestreview-2`, 'The newest review is the last node');
  assert.deepEqual(value.activity?.recent?.map((e) => [e.kind, e.author, e.automated, e.minimized, e.state ?? null]), [
    ['comment', 'github-actions', true, false, null],
    ['comment', 'jan', false, true, null],
    ['review', 'jan', false, false, 'CHANGES_REQUESTED'],
    ['review', 'me', false, false, 'COMMENTED'],
  ]);
  assert.deepEqual(value.activity.head, { author: 'me', committer: null });
  assert.deepEqual(value.threads, { unresolved: ['T1', 'T3'], complete: true });
  assert.match(h.queries[0], /totalCommentsCount/);
  assert.match(h.queries[0], /reviewThreads\(first:100\) \{ totalCount nodes \{ id isResolved \} \}/);
  // Without `totalCommentsCount`, the conversation count still shows.
  h.respond({ p0: { pullRequest: pr({ comments: { totalCount: 4, nodes: [] }, reviews: { nodes: [] }, reviewThreads: { totalCount: 101, nodes: [] } }) } });
  const [fallback] = await h.get(h.client, [request], { force: true });
  assert.equal(fallback.comments, 4);
  assert.equal(fallback.threads?.complete, false, 'Past the first 100 threads');
});
void test('signals carry your own latest review with its commit, and when the head was committed', async () => {
  const h = harness();
  const base = (await h.get(h.client, [request]))[0];
  assert.equal(base.mine, undefined, 'A response without it claims nothing');
  // One object field and one scalar: no connection, so no added rate-limit cost.
  assert.match(h.queries[0], /viewerLatestReview \{ url submittedAt state author \{ login \} commit \{ oid \} \}/);
  assert.match(h.queries[0], /commits\(last:1\) \{ nodes \{ commit \{(\\n|\s)+committedDate/);
  const pr = (patch: Record<string, unknown>) => ({
    headRefOid: 'abc123', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED', baseRefName: 'main', baseRefOid: 'base', baseRef: null, mergeQueue: null, mergeQueueEntry: null,
    comments: { totalCount: 0, nodes: [] },
    // Someone else reviewed after you: `latestReview` is theirs.
    reviews: { nodes: [{ id: 'R9', url: `${request.url}#pullrequestreview-9`, submittedAt: '2026-11-19T13:00:00Z', state: 'COMMENTED', author: { login: 'other' }, commit: { oid: 'abc123' } }] },
    commits: { nodes: [{ commit: { committedDate: '2026-11-16T08:59:59Z', statusCheckRollup: null } }] },
    ...patch,
  });
  h.respond({ p0: { pullRequest: pr({
    viewerLatestReview: { url: `${request.url}#pullrequestreview-5`, submittedAt: '2026-11-19T12:47:19Z', state: 'APPROVED', author: { login: 'me' }, commit: { oid: 'abc123' } },
  }) } });
  const [value] = await h.get(h.client, [request], { force: true });
  assert.deepEqual(value.mine, { url: `${request.url}#pullrequestreview-5`, author: 'me', state: 'APPROVED', submittedAt: '2026-11-19T12:47:19Z', headSha: 'abc123' });
  assert.equal(value.headCommittedAt, '2026-11-16T08:59:59Z');
  assert.equal(viewerReview(value, 'ME')?.headSha, 'abc123');
  assert.equal(viewerReview(value, 'other')?.state, 'COMMENTED');
  // A pending review is not submitted: none to compare with.
  h.respond({ p0: { pullRequest: pr({ viewerLatestReview: { url: `${request.url}#pullrequestreview-6`, submittedAt: null, state: 'PENDING', author: { login: 'me' }, commit: { oid: 'abc123' } } }) } });
  const [pending] = await h.get(h.client, [request], { force: true });
  assert.equal(pending.mine, null);
  assert.equal(viewerReview(pending, 'me'), undefined);
  // Without `mine` (older saved status), your newest opinion or latest review still counts. Dismissed ones do not.
  const opinion = { url: 'u1', author: 'me', state: 'APPROVED', submittedAt: '2026-11-18T10:00:00Z', headSha: 'old' };
  assert.equal(viewerReview({ opinions: [opinion], latestReview: { ...opinion, url: 'u2', state: 'COMMENTED', submittedAt: '2026-11-19T10:00:00Z', headSha: 'new' } }, 'me')?.url, 'u2');
  assert.equal(viewerReview({ opinions: [{ ...opinion, state: 'DISMISSED' }] }, 'me'), undefined);
});

void test('the Overview reads status at visible priority while shown in a visible window, and at background priority otherwise', () => {
  assert.equal(overviewStatusPriority(true, true), 'visible');
  assert.equal(overviewStatusPriority(true, false), 'background', 'a hidden window');
  assert.equal(overviewStatusPriority(false, true), 'background', 'another tab, or only resolving the lane filter');
  assert.equal(overviewStatusPriority(false, false), 'background');
  // Visible reads are `active`, which main runs at foreground priority inside the automatic budget; background reads
  // carry no options, like the queue rows' own reads.
  assert.deepEqual(overviewStatusOptions('visible'), { active: true });
  assert.deepEqual(overviewStatusOptions('background'), {});
});
void test('held fork runs and the author association come from the same read (#595, #596)', async () => {
  const h = harness();
  h.respond({
    p0: {
      pullRequest: {
        headRefOid: 'abc123',
        authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
        comments: { totalCount: 0 },
        commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { totalCount: 3, checkRunCountsByState: [{ state: 'ACTION_REQUIRED', count: 2 }, { state: 'SUCCESS', count: 1 }], statusContextCountsByState: [] } } } }] },
      },
    },
  });
  const [value] = await h.get(h.client, [request]);
  // A scalar on the PR: no connection, so no added rate-limit cost.
  assert.match(h.queries[0], /baseRefOid authorAssociation/);
  assert.equal(value.authorAssociation, 'FIRST_TIME_CONTRIBUTOR');
  assert.equal(value.checks.awaitingApproval, 2);
  assert.equal(value.checks.failed, 2, 'Still counted as failed, as before');
  h.respond({ p0: { pullRequest: { headRefOid: 'abc123', comments: { totalCount: 0 }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } } } });
  const [none] = await h.get(h.client, [request], { force: true });
  assert.equal(none.checks.awaitingApproval, undefined, 'None held: absent');
  assert.equal(none.authorAssociation, undefined);
});
void test('a PR read rides along in the signals query, from main only, and its failure never costs the signals', async () => {
  const h = harness();
  await h.get(h.client, [request]);
  assert.equal(h.calls(), 1);
  const answers: unknown[] = [];
  // Fresh saved signals answer without a request; the caller reads the PR another way, from REST's ETag cache.
  await h.get(h.client, [request], { withPull: (answer) => answers.push(answer) });
  assert.equal(h.calls(), 1);
  assert.equal(answers.length, 0);
  // Saved signals past their freshness are read again, and the one query carries the PR read.
  h.advance();
  const [value] = await h.get(h.client, [request], { withPull: (answer) => answers.push(answer) });
  assert.equal(h.calls(), 2);
  assert.match(h.queries[1], /pull: repository\(owner:\\"example\\",name:\\"repo\\"\) \{ pullRequest\(number:1\)/);
  assert.match(h.queries[1], /latestReviews\(first:100\)/);
  assert.deepEqual(answers, [{ pullRequest: null, failed: false }]);
  assert.equal(value.headSha, 'abc123');

  // An option sent over IPC cannot hold a function, so it adds nothing to the query.
  await h.get(h.client, [request], { force: true, withPull: 'injected' as unknown as () => void });
  assert.doesNotMatch(h.queries[2], /pull: repository/);

  // GitHub nulls a field of the PR read with an error: that read fails, the signals stand.
  const base = { p0: { pullRequest: { headRefOid: 'abc123', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main', baseRefOid: 'b', baseRef: null, mergeQueue: null, mergeQueueEntry: null, comments: { totalCount: 2 }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } } } };
  const pool = createGitHubClientPool({
    fetch: (() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ data: { ...base, pull: { pullRequest: { title: 'x', headRepository: null } } }, errors: [{ message: 'Bad', path: ['pull', 'pullRequest', 'headRepository'] }] }),
          { headers: { 'content-type': 'application/json' } }
        )
      )) as typeof fetch,
  });
  const failed: { failed: boolean }[] = [];
  const [signals] = await createQueueSignalsService(() => 1_000_000)(pool.client('partial'), [request], { withPull: (answer) => failed.push(answer) });
  assert.equal(signals.comments, 2);
  assert.deepEqual(failed.map((answer) => answer.failed), [true]);
});
void test('a plain read of the same PR and head joins a read that carries the PR read', async () => {
  const h = harness();
  const answers: unknown[] = [];
  const [carrying, plain] = await Promise.all([
    h.get(h.client, [request], { withPull: (answer) => answers.push(answer) }),
    h.get(h.client, [request]),
  ]);
  assert.equal(h.calls(), 1);
  assert.deepEqual(carrying, plain);
  assert.equal(answers.length, 1);
});
void test('a rate limit tells the PR read, so its caller stops instead of reading REST', async () => {
  const h = harness();
  h.fail();
  const answers: { failed: boolean; limited?: Error }[] = [];
  await h.get(h.client, [request], { withPull: (answer) => answers.push(answer) });
  assert.equal(answers.length, 1);
  assert.equal(answers[0].failed, true);
  assert.ok(answers[0].limited);
});

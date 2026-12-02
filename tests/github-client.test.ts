import { githubCachedResponses } from '../lib/github-client';
import { flushCaches, closeCaches } from './cache-test-pool';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createGitHubClientPool,
  githubRateLimit,
  GitHubBackoffError,
  fetchGitHubLogin,
  githubCacheFor,
} from './cache-test-pool';
import { withGitHubPriority } from '../lib/github-scheduler';
import { waitUntil } from './wait-until';

function harness(respond: (url: string, headers: Headers) => Response) {
  let now = 1_000_000;
  const calls: string[] = [];
  const pool = createGitHubClientPool({
    now: () => now,
    // Burst delays advance the fixed clock, so long request loops never sleep in real time.
    sleep: (ms) => {
      now += ms;
      return Promise.resolve();
    },
    fetch: ((url: string, init: RequestInit) => {
      calls.push(url);
      return Promise.resolve(respond(url, new Headers(init.headers)));
    }) as typeof fetch,
  });
  return {
    pool,
    calls,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
/** Let Octokit's async hooks reach fetch. Fails rather than hangs if the condition never holds. */
async function settle(done: () => boolean) {
  for (let i = 0; i < 50 && !done(); i++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(done(), 'Expected requests did not start');
}
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

void test('unavailable reads cool down across callers, including forced refresh, without blocking other PRs', async () => {
  let unavailable = true;
  const h = harness(url => url.includes('/pulls/1') && unavailable
    ? json({ message: 'Service Unavailable' }, 503, { 'retry-after': '60' })
    : json({ ok: true }));
  const client = h.pool.client('one');
  for (let i = 0; i < 12; i++)
    await assert.rejects(client.request('GET /repos/o/r/pulls/1', { headers: { 'cache-control': 'no-cache' } }));
  assert.equal(h.calls.length, 1, 'A failing read must not be sent on every mount or refresh');
  await client.request('GET /repos/o/r/pulls/2');
  assert.equal(h.calls.length, 2, 'Other PRs remain usable');
  await assert.rejects(h.pool.client('two').request('GET /repos/o/r/pulls/1'));
  assert.equal(h.calls.length, 3, 'Cooldowns are account scoped');
  h.advance(60_000);
  await assert.rejects(client.request('GET /repos/o/r/pulls/1'));
  assert.equal(h.calls.length, 3, 'Honor Retry-After with a clock-skew cushion');
  h.advance(1001);
  unavailable = false;
  assert.equal((await client.request('GET /repos/o/r/pulls/1')).status, 200);
});

void test('repeated server failures back off progressively and successful reads reset the cooldown', async () => {
  let status = 502;
  const h = harness(() => json({ message: 'Bad Gateway' }, status));
  const client = h.pool.client('one');
  const read = () => client.request('GET /repos/o/r/pulls/1', { headers: { 'cache-control': 'no-cache' } });
  await assert.rejects(read());
  h.advance(30_000);
  await assert.rejects(read());
  h.advance(30_000);
  await assert.rejects(read());
  assert.equal(h.calls.length, 2, 'Second failure gets a longer cooldown');
  h.advance(30_000);
  status = 200;
  await read();
  status = 504;
  await assert.rejects(read());
  h.advance(30_000);
  status = 200;
  await read();
  assert.equal(h.calls.length, 5, 'Successful reads reset successive failure counts');
});

void test('all consumers share authenticated requests and a primary cooldown, including queued requests', async () => {
  let limited = true;
  const h = harness((_url, headers) => {
    assert.equal(headers.get('authorization'), 'token fixture');
    return limited
      ? json({ message: 'API rate limit exceeded' }, 403, {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-limit': '5000',
          'x-ratelimit-reset': '1100',
        })
      : json({ login: 'reviewer' });
  });
  const a = h.pool.client('fixture'),
    b = h.pool.client('fixture');
  assert.equal(a, b);
  const results = await Promise.allSettled([a.users.getAuthenticated(), b.repos.get({ owner: 'o', repo: 'r' })]);
  assert.ok(results.every((r) => r.status === 'rejected' && r.reason instanceof GitHubBackoffError));
  assert.equal(h.calls.length, 2, 'Both reads start together, before either response arrives');
  await assert.rejects(b.users.getAuthenticated(), GitHubBackoffError);
  assert.equal(h.calls.length, 2);
  h.advance(101_001);
  limited = false;
  assert.equal((await b.users.getAuthenticated()).data.login, 'reviewer');
  assert.equal(h.calls.length, 3);
});

void test('secondary limits honor Retry-After and escalate repeated throttling without replaying writes', async () => {
  const h = harness(() => json({ message: 'You have exceeded a secondary rate limit' }, 429, { 'retry-after': '120' }));
  const client = h.pool.client('fixture');
  await assert.rejects(
    client.issues.createComment({ owner: 'o', repo: 'r', issue_number: 1, body: 'Comment' }),
    GitHubBackoffError
  );
  assert.equal(h.calls.length, 1);
  h.advance(120_000);
  await assert.rejects(client.users.getAuthenticated(), GitHubBackoffError);
  assert.equal(h.calls.length, 1, 'The server deadline includes a clock-skew cushion');
  h.advance(1001);
  await assert.rejects(client.users.getAuthenticated(), GitHubBackoffError);
  assert.equal(h.calls.length, 2);
  assert.ok((h.pool.backoff('fixture')?.retryAt ?? 0) >= 1_241_001);
});

void test('plain permission errors are not cooldowns, and HTTP-date Retry-After is respected', async () => {
  const h = harness(() => json({ message: 'Resource not accessible' }, 403));
  await assert.rejects(h.pool.client('fixture').users.getAuthenticated(), /Resource not accessible/);
  assert.equal(h.pool.backoff('fixture'), undefined);
  const error = { status: 429, response: { headers: { 'retry-after': new Date(1_120_000).toUTCString() } } };
  assert.equal(githubRateLimit(error, 1_000_000)?.retryAt, 1_121_000);
});

void test('conditional reads reuse 304 bodies, coalesce callers, and isolate accounts and representations', async () => {
  const h = harness((_url, headers) =>
    headers.has('if-none-match')
      ? new Response(null, { status: 304, headers: { etag: '"v1"' } })
      : json({ value: headers.get('authorization'), accept: headers.get('accept') }, 200, { etag: '"v1"' })
  );
  const client = h.pool.client('one');
  const [a, b] = await Promise.all([client.request('GET /test'), client.request('GET /test')]);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(a.data, b.data);
  h.advance(60_001);
  assert.deepEqual((await client.request('GET /test')).data, a.data);
  await h.pool.client('two').request('GET /test');
  const diff = await client.request('GET /test', { headers: { accept: 'application/vnd.github.diff' } });
  assert.equal((diff.data as { accept: string }).accept, 'application/vnd.github.diff');
  assert.equal(h.calls.length, 4);
  await client.request('POST /test', { data: {} });
  const reread = await client.request('GET /test');
  assert.deepEqual(reread.data, a.data);
  assert.equal(h.calls.length, 6);
});

void test('successful last-quota responses stop later requests; background refresh reserves foreground budget', async () => {
  const h = harness(() =>
    json({}, 200, { 'x-ratelimit-remaining': '50', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '1100' })
  );
  await h.pool.client('fixture').request('GET /test');
  assert.match(h.pool.backoff('fixture', true)?.reason ?? '', /preserve your API allowance/);
  assert.equal(h.pool.backoff('fixture'), undefined);
  const empty = harness(() =>
    json({}, 200, { 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '1100' })
  );
  await empty.pool.client('fixture').request('GET /test');
  await assert.rejects(empty.pool.client('fixture').request('GET /another'), GitHubBackoffError);
  assert.equal(empty.calls.length, 1);
  assert.match(empty.pool.backoff('fixture', true)?.reason ?? '', /API limit was reached/);
});

void test('cooldowns and verified usernames survive restart without storing credentials', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-github-budget-'));
  const file = path.join(dir, 'budget.json');
  try {
    const h = harness(() =>
      json({ message: 'API rate limit exceeded' }, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1100' })
    );
    await flushCaches();
    await h.pool.setStorage(file);
    h.pool.rememberLogin('secret-token', 'reviewer');
    await assert.rejects(h.pool.client('secret-token').users.getAuthenticated(), GitHubBackoffError);
    await flushCaches();
    assert.equal(fs.readFileSync(file, 'utf8').includes('secret-token'), false);
    const restart = harness(() => json({ login: 'reviewer' }));
    await flushCaches();
    await restart.pool.setStorage(file);
    assert.equal(restart.pool.savedLogin('secret-token'), 'reviewer');
    await assert.rejects(restart.pool.client('secret-token').users.getAuthenticated(), GitHubBackoffError);
    assert.equal(restart.calls.length, 0);
    assert.equal(restart.pool.savedLogin('different-token'), undefined);
  } finally {
    await closeCaches();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('loadBudget restores login and cooldown without the cache', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-github-budget-'));
  const file = path.join(dir, 'budget.json');
  try {
    const h = harness(() =>
      json({ message: 'API rate limit exceeded' }, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1100' })
    );
    await h.pool.loadBudget(file);
    h.pool.rememberLogin('secret-token', 'reviewer');
    await assert.rejects(h.pool.client('secret-token').users.getAuthenticated(), GitHubBackoffError);
    await h.pool.flushStorage();
    // Startup restores these with saved data, while the cache is still opening.
    const restart = harness(() => json({ login: 'reviewer' }));
    await restart.pool.loadBudget(file);
    assert.equal(restart.pool.savedLogin('secret-token'), 'reviewer');
    await assert.rejects(restart.pool.client('secret-token').users.getAuthenticated(), GitHubBackoffError);
    assert.equal(restart.calls.length, 0);
    assert.equal(fs.existsSync(path.join(dir, 'github-cache.sqlite')), false, 'The cache was not opened');
  } finally {
    await closeCaches();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('failed username lookups never become an authenticated unknown account', async () => {
  const h = harness(() =>
    json({ message: 'API rate limit exceeded' }, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1100' })
  );
  await assert.rejects(fetchGitHubLogin('fixture', h.pool), GitHubBackoffError);
  assert.equal(h.pool.savedLogin('fixture'), undefined);
  const invalid = harness(() => json({ message: 'Bad credentials' }, 401));
  await assert.rejects(fetchGitHubLogin('fixture', invalid.pool), /Bad credentials/);
  assert.equal(invalid.pool.savedLogin('fixture'), undefined);
  const valid = harness(() => json({ login: 'reviewer' }));
  assert.equal(await fetchGitHubLogin('fixture', valid.pool), 'reviewer');
  assert.equal(valid.pool.savedLogin('fixture'), 'reviewer');
});

void test('GraphQL reads retain REST cache and HTTP-200 rate limits enter the shared cooldown', async () => {
  let limited = false;
  const h = harness((url, headers) => {
    if (url.endsWith('/graphql'))
      return limited
        ? json({ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }, 200, {
            'x-ratelimit-resource': 'graphql',
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': '1100',
          })
        : json({ data: { viewer: { login: 'me' } } });
    return headers.has('if-none-match')
      ? new Response(null, { status: 304 })
      : json({ value: 'cached' }, 200, { etag: '"v1"' });
  });
  const client = h.pool.client('one');
  await client.request('GET /test');
  await client.request('POST /graphql', { query: 'query { viewer { login } }' });
  assert.deepEqual((await client.request('GET /test')).data, { value: 'cached' });
  limited = true;
  await assert.rejects(client.request('POST /graphql', { query: 'query { viewer { login } }' }), GitHubBackoffError);
  const count = h.calls.length;
  await assert.rejects(client.request('POST /graphql', { query: 'query { viewer { login } }' }), GitHubBackoffError);
  assert.equal(h.calls.length, count);
});

void test('fresh responses survive restart; stale responses revalidate and refresh their saved age', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-github-cache-'));
  const file = path.join(dir, 'budget.json');
  const respond = (_url: string, headers: Headers) =>
    headers.has('if-none-match')
      ? new Response(null, { status: 304, headers: { etag: '"v1"', 'cache-control': 'private, max-age=60' } })
      : json({ value: 'saved' }, 200, { etag: '"v1"', 'cache-control': 'private, max-age=60' });
  try {
    const original = harness(respond);
    await flushCaches();
    await original.pool.setStorage(file);
    await original.pool.client('secret-token').request('GET /test');
    await flushCaches();
    const content =
      fs.readFileSync(path.join(dir, 'github-cache.sqlite'), 'utf8') +
      fs.readFileSync(path.join(dir, 'github-cache.sqlite-wal'), 'utf8');
    assert.equal(content.includes('secret-token'), false);
    assert.equal(content.includes('authorization'), false);
    // Windows exposes only the writable bit, not POSIX owner/group permissions.
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(dir, 'github-cache.sqlite')).mode & 0o777, 0o600);
    }
    const restart = harness(respond);
    await flushCaches();
    await restart.pool.setStorage(file);
    const client = restart.pool.client('secret-token');
    const first = await client.request('GET /test');
    assert.deepEqual(first.data, { value: 'saved' });
    assert.equal(restart.calls.length, 0);
    (first.data as { value: string }).value = 'modified';
    assert.deepEqual((await client.request('GET /test')).data, { value: 'saved' });
    restart.advance(60_001);
    assert.deepEqual((await client.request('GET /test')).data, { value: 'saved' });
    assert.equal(restart.calls.length, 1);
    const again = harness(respond);
    again.advance(60_001);
    await flushCaches();
    await again.pool.setStorage(file);
    await again.pool.client('secret-token').request('GET /test');
    assert.equal(again.calls.length, 0, 'A 304 refreshes the persisted freshness window');
    await again.pool.client('another-token').request('GET /test');
    assert.equal(again.calls.length, 1, 'Credentials never share saved response data');
    await again.pool
      .client('secret-token')
      .request('GET /test', { headers: { accept: 'application/vnd.github.diff' } });
    await again.pool.client('secret-token').request('GET /test', { headers: { 'x-github-api-version': '2099-01-01' } });
    assert.equal(again.calls.length, 3, 'Representations and API versions have separate cache entries');
  } finally {
    await closeCaches();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('explicit refresh bypasses fresh reads and writes and sign-out invalidate persisted responses', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-github-invalidate-'));
  const file = path.join(dir, 'budget.json');
  try {
    let value = 1;
    const h = harness(() => json({ value }, 200, { etag: '"v1"' }));
    await flushCaches();
    await h.pool.setStorage(file);
    const client = h.pool.client('one');
    await client.request('GET /test');
    value = 2;
    assert.deepEqual((await client.request('GET /test', { headers: { 'cache-control': 'no-cache' } })).data, {
      value: 2,
    });
    assert.equal(h.calls.length, 2);
    value = 3;
    githubCacheFor(client)?.revalidate();
    assert.deepEqual((await client.request('GET /test')).data, { value: 3 });
    assert.equal(h.calls.length, 3, 'Queue refresh can invalidate freshness while retaining validators');
    await client.request('POST /test', { data: {} });
    const restart = harness(() => json({ value: 3 }, 200, { etag: '"v2"' }));
    await flushCaches();
    await restart.pool.setStorage(file);
    assert.deepEqual((await restart.pool.client('one').request('GET /test')).data, { value: 3 });
    assert.equal(restart.calls.length, 1);
    restart.pool.forget('one');
    const signedIn = harness(() => json({ value: 4 }));
    await flushCaches();
    await signedIn.pool.setStorage(file);
    assert.deepEqual((await signedIn.pool.client('one').request('GET /test')).data, { value: 4 });
    assert.equal(signedIn.calls.length, 1);
  } finally {
    await closeCaches();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('cache respects no-store, revalidation, expiry, and permissions errors without stale fallback', async () => {
  const noStore = harness(() => json({}, 200, { etag: '"private"', 'cache-control': 'no-store' }));
  await noStore.pool.client('one').request('GET /test');
  await noStore.pool.client('one').request('GET /test');
  assert.equal(noStore.calls.length, 2);
  let allowed = true;
  const h = harness(() =>
    allowed ? json({}, 200, { etag: '"v1"', 'cache-control': 'no-cache' }) : json({ message: 'Forbidden' }, 403)
  );
  const client = h.pool.client('one');
  await client.request('GET /test');
  await client.request('GET /test');
  assert.equal(h.calls.length, 2);
  allowed = false;
  await assert.rejects(client.request('GET /test'), /Forbidden/);
  await assert.rejects(client.request('GET /test'), /Forbidden/);
});

void test('fresh cached data remains readable during backoff without sending requests', async () => {
  const h = harness((url) =>
    url.endsWith('/limited')
      ? json({ message: 'Rate limit exceeded' }, 429, { 'retry-after': '120' })
      : json({ value: 'saved' }, 200, { etag: '"v1"' })
  );
  const client = h.pool.client('one');
  await client.request('GET /test');
  await assert.rejects(client.request('GET /limited'), GitHubBackoffError);
  assert.deepEqual((await client.request('GET /test')).data, { value: 'saved' });
  assert.equal(h.calls.length, 2);
  await assert.rejects(client.request('GET /test', { headers: { 'cache-control': 'no-cache' } }), GitHubBackoffError);
  assert.equal(h.calls.length, 2);
});

void test('corrupt persisted responses are ignored and oversized responses are not retained', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-github-corrupt-'));
  const file = path.join(dir, 'budget.json');
  try {
    fs.writeFileSync(path.join(dir, 'github-cache.json'), '{invalid');
    const h = harness(() => json({ value: 'x'.repeat(1_000_001) }, 200, { etag: '"large"' }));
    await flushCaches();
    await h.pool.setStorage(file);
    await h.pool.client('one').request('GET /test');
    await h.pool.client('one').request('GET /test');
    assert.equal(h.calls.length, 2);
    assert.deepEqual(githubCachedResponses(h.pool.client('one')), []);
  } finally {
    await closeCaches();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('cache entry count is bounded and validators expire after a week', async () => {
  const h = harness((_url, headers) => {
    assert.equal(headers.has('if-none-match'), false);
    return json({ value: 'saved' }, 200, { etag: '"v1"' });
  });
  const client = h.pool.client('one');
  for (let i = 0; i < 2001; i++) await client.request(`GET /entry/${i}`);
  await client.request('GET /entry/2000');
  assert.equal(h.calls.length, 2001);
  await client.request('GET /entry/0');
  assert.equal(h.calls.length, 2002, 'The oldest entry was evicted');
  h.advance(7 * 24 * 60 * 60_000);
  await client.request('GET /entry/2000');
  assert.equal(h.calls.length, 2003, 'Old validators are not retained indefinitely');
});

void test('sign-out prevents an already-running read from repopulating the persisted cache', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-github-inflight-'));
  const file = path.join(dir, 'budget.json');
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pool = createGitHubClientPool({
    fetch: (async () => {
      started();
      await gate;
      return json({ value: 'old' }, 200, { etag: '"v1"' });
    }) as typeof fetch,
  });
  try {
    await flushCaches();
    await pool.setStorage(file);
    const pending = pool.client('one').request('GET /test');
    await entered;
    pool.forget('one');
    release();
    await pending;
    const restart = harness(() => json({ value: 'new' }));
    await flushCaches();
    await restart.pool.setStorage(file);
    assert.deepEqual((await restart.pool.client('one').request('GET /test')).data, { value: 'new' });
    assert.equal(restart.calls.length, 1);
  } finally {
    release();
    await closeCaches();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('failed writes invalidate cached reads without being replayed', async () => {
  let value = 1;
  const h = harness((url) =>
    url.endsWith('/write') ? json({ message: 'Service unavailable' }, 503) : json({ value }, 200, { etag: '"v1"' })
  );
  const client = h.pool.client('one');
  await client.request('GET /test');
  value = 2;
  await assert.rejects(client.request('POST /write', { data: {} }), /Service unavailable/);
  assert.deepEqual((await client.request('GET /test')).data, { value: 2 });
  assert.equal(h.calls.length, 3);
});

void test('fresh cache hits bypass a blocked network request', async () => {
  let release!: () => void;
  let started!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pool = createGitHubClientPool({
    fetch: (async (url: string) => {
      if (url.endsWith('/slow')) {
        started();
        await barrier;
      }
      return json({ value: 'saved' });
    }) as typeof fetch,
  });
  const client = pool.client('fixture');
  await client.request('GET /cached');
  const slow = client.request('GET /slow');
  await entered;
  let served = false;
  const cached = client.request('GET /cached').then(() => {
    served = true;
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(served, true, 'Fresh local reads must not wait for network work');
  } finally {
    release();
    await Promise.all([slow, cached]);
  }
});

void test('comment writes invalidate their PR without evicting unrelated PRs', async () => {
  const h = harness(() => json({ value: 'saved' }));
  const client = h.pool.client('fixture');
  await client.request('GET /repos/o/r/pulls/1');
  await client.request('GET /repos/o/r/pulls/2');
  await client.request('POST /repos/o/r/issues/1/comments', { body: 'Comment' });
  await client.request('GET /repos/o/r/pulls/2');
  assert.equal(h.calls.length, 3, 'Unrelated PR stays fresh');
  await client.request('GET /repos/o/r/pulls/1');
  assert.equal(h.calls.length, 4, 'Written PR is revalidated');
});

void test('interactive and foreground reads start while background reads are in flight', async () => {
  const order: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pool = createGitHubClientPool({
    fetch: (async (url: string) => {
      const path = new URL(url).pathname;
      order.push(path);
      if (path.endsWith('/background')) await blocked;
      return json({});
    }) as typeof fetch,
  });
  const client = pool.client('fixture');
  // Separate resources, so automatic pacing lets both background reads start.
  const background = [
    withGitHubPriority('background', () => client.request('GET /background')),
    withGitHubPriority('background', () => client.request('GET /search/background')),
  ];
  await settle(() => order.length === 2);
  const foreground = client.request('GET /foreground');
  const interactive = withGitHubPriority('interactive', () => client.request('GET /interactive'));
  await settle(() => order.length === 4);
  assert.deepEqual(order, ['/background', '/search/background', '/foreground', '/interactive']);
  release();
  await Promise.all([...background, foreground, interactive]);
});

void test('background budget reservations are enforced by the shared scheduler', async () => {
  const h = harness(() =>
    json({}, 200, {
      'x-ratelimit-resource': 'core',
      'x-ratelimit-remaining': '50',
      'x-ratelimit-limit': '5000',
      'x-ratelimit-reset': '1100',
    })
  );
  const client = h.pool.client('fixture');
  await client.request('GET /budget');
  await assert.rejects(
    withGitHubPriority('background', () => client.request('GET /background')),
    GitHubBackoffError
  );
  await client.request('GET /foreground');
  assert.equal(h.calls.length, 2);
});

void test('primary limits pause their own resource without blocking other GitHub APIs', async () => {
  const h = harness((url) =>
    url.includes('/search/')
      ? json({ message: 'API rate limit exceeded' }, 403, {
          'x-ratelimit-resource': 'search',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-limit': '30',
          'x-ratelimit-reset': '1100',
        })
      : json({ value: 'available' })
  );
  const client = h.pool.client('fixture');
  await assert.rejects(client.request('GET /search/issues'), GitHubBackoffError);
  assert.deepEqual((await client.request('GET /repos/o/r/pulls/1')).data, { value: 'available' });
  await assert.rejects(client.request('GET /search/issues'), GitHubBackoffError);
  assert.equal(h.calls.length, 2);
});

void test('preloads pace early without blocking cached or interactive reads', async () => {
  let now = 1_000_000;
  const calls: string[] = [];
  let release!: () => void;
  const pool = createGitHubClientPool({ now: () => now,
    sleep: ms => new Promise<void>(resolve => { release = () => { now += ms; resolve(); }; }),
    fetch: ((url: string) => {
      calls.push(url);
      return Promise.resolve(json({ ok: true }, 200, { 'x-ratelimit-resource': 'core', 'x-ratelimit-remaining': '4000',
        'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '4600' }));
    }) as typeof fetch,
  });
  const client = pool.client('one');
  await withGitHubPriority('background', () => client.request('GET /first-preload'));
  let completed = false;
  const waiting = withGitHubPriority('background', () => client.request('GET /second-preload')).then(() => { completed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, 'Preloads must pace before the low-budget threshold');
  await withGitHubPriority('background', () => client.request('GET /first-preload'));
  assert.equal(calls.length, 1, 'Cached reads remain immediate');
  await client.request('GET /user-request');
  assert.equal(calls.length, 2, 'The scheduler is free for interactive work during pacing');
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- the pending request changes this flag
  for (let i = 0; i < 60 && !completed; i++) {
    release();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(completed, true, 'The same background request resumes without being restarted by its caller');
  await waiting;
  assert.equal(calls.length, 3);
});

void test('a click promotes a paced preload and cancellation stops a waiting request', async () => {
  let wake!: () => void;
  const calls: string[] = [];
  const pool = createGitHubClientPool({ now: () => 1_000_000,
    sleep: () => new Promise<void>(resolve => { wake = resolve; }),
    fetch: ((url: string) => {
      calls.push(url);
      return Promise.resolve(json({}, 200, { 'x-ratelimit-resource': 'core', 'x-ratelimit-remaining': '4000',
        'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '4600' }));
    }) as typeof fetch,
  });
  const client = pool.client('one');
  await withGitHubPriority('background', () => client.request('GET /seed'));
  const preload = withGitHubPriority('background', () => client.request('GET /wanted'));
  await new Promise(resolve => setImmediate(resolve));
  const clicked = withGitHubPriority('interactive', () => client.request('GET /wanted'));
  await new Promise(resolve => setImmediate(resolve));
  wake();
  await Promise.all([preload, clicked]);
  assert.equal(calls.length, 2, 'Promotion bypasses speculative pacing and shares the download');
  const controller = new AbortController();
  const waiting = withGitHubPriority('background', () => client.request('GET /cancelled', { request: { signal: controller.signal } }));
  const cancelled = assert.rejects(waiting, /cancelled/);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort(new Error('cancelled'));
  wake();
  await cancelled;
  assert.equal(calls.length, 2, 'No request after cancellation');
});

void test('background work preserves ten percent of the standard REST allowance', async () => {
  const h = harness(() => json({}, 200, { 'x-ratelimit-resource': 'core', 'x-ratelimit-remaining': '500',
    'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '4600' }));
  const client = h.pool.client('one');
  await client.request('GET /seed');
  assert.ok(h.pool.backoff('one', true, ['core']));
  await assert.rejects(withGitHubPriority('background', () => client.request('GET /background')), GitHubBackoffError);
  await client.request('GET /user-request');
  assert.equal(h.calls.length, 2);
});

void test('automatic downloads cannot spend more than a fifth of an hourly allowance', async () => {
  let now = 1_000_000;
  let requests = 0;
  const pool = createGitHubClientPool({ now: () => now,
    sleep: ms => { now += ms; return Promise.resolve(); },
    fetch: (() => {
      requests++;
      return Promise.resolve(json({}, 200, { 'x-ratelimit-resource': 'core', 'x-ratelimit-remaining': String(5000 - requests),
        'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '4600' }));
    }) as typeof fetch,
  });
  const start = now;
  const client = pool.client('one');
  for (let i = 0; i < 1000; i++) {
    await withGitHubPriority('background', () => client.request(`GET /preload/${i}`));
  }
  assert.ok(now - start >= 3_500_000, `Preloading spent 1000 requests in just ${now - start}ms`);
  await assert.rejects(withGitHubPriority('background', () => client.request('GET /preload/over-budget')), GitHubBackoffError);
  assert.equal(requests, 1000);
  await withGitHubPriority('interactive', () => client.request('GET /opened'));
  assert.equal(requests, 1001, 'User work is not subject to the speculative cap');
});

void test('immutable Git file contents survive navigation past HTTP freshness without another request', async () => {
  const h = harness(() => json({ content: 'saved code' }, 200, { etag: '"source"' }));
  const client = h.pool.client('one');
  const route = `/repos/o/r/contents/src/file.ts?ref=${'a'.repeat(40)}`;
  await client.request(`GET ${route}`);
  h.advance(120_000);
  await client.request(`GET ${route}`);
  assert.equal(h.calls.length, 1, 'The same immutable source must not be downloaded or revalidated again');
  await client.request(`GET ${route}`, { headers: { 'cache-control': 'no-cache' } });
  assert.equal(h.calls.length, 2, 'Explicit refresh still revalidates');
});

void test('automatic allowance survives restart, resets by time, and is isolated by resource and account', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-auto-budget-'));
  const file = path.join(dir, 'budget.json');
  const response = () => json({ saved: true }, 200, {
    'x-ratelimit-resource': 'search', 'x-ratelimit-limit': '5', 'x-ratelimit-remaining': '4', 'x-ratelimit-reset': '1100',
  });
  try {
    const first = harness(response);
    await first.pool.setStorage(file);
    await withGitHubPriority('background', () => first.pool.client('secret').request('GET /search/issues'));
    assert.ok(first.pool.backoff('secret', true, ['search']));
    assert.equal(first.pool.backoff('secret', true, ['core']), undefined);
    await flushCaches();
    const restart = harness(response);
    await restart.pool.setStorage(file);
    const read = () => withGitHubPriority('background', () => restart.pool.client('secret').request('GET /search/new'));
    await assert.rejects(read(), GitHubBackoffError);
    await withGitHubPriority('background', () => restart.pool.client('secret').request('GET /search/issues'));
    assert.equal(restart.calls.length, 0, 'Cached data remains instant at the automatic limit');
    await withGitHubPriority('interactive', () => restart.pool.client('secret').request('GET /search/clicked'));
    await withGitHubPriority('background', () => restart.pool.client('other').request('GET /search/new'));
    assert.equal(restart.calls.length, 2);
    restart.advance(60_001);
    await read();
    assert.equal(restart.calls.length, 3);
    assert.equal(fs.readFileSync(file, 'utf8').includes('secret'), false);
  } finally { await closeCaches(); fs.rmSync(dir, { recursive: true, force: true }); }
});

void test('automatic foreground refreshes share the budget; requested foreground generation does not', async () => {
  const h = harness(() => json({}, 200, {
    'x-ratelimit-resource': 'core', 'x-ratelimit-limit': '5', 'x-ratelimit-remaining': '4', 'x-ratelimit-reset': '1100',
  }));
  const client = h.pool.client('one');
  await withGitHubPriority('foreground', () => client.request('GET /refresh'), { automatic: true });
  await assert.rejects(withGitHubPriority('foreground', () => client.request('GET /automatic'), { automatic: true }), GitHubBackoffError);
  await withGitHubPriority('foreground', () => client.request('GET /explanation'));
  assert.equal(h.calls.length, 2);
});

void test('GraphQL automatic usage accounts for observed point cost, not just request count', async () => {
  let remaining = 1000;
  const h = harness(() => json({ data: {} }, 200, {
    'x-ratelimit-resource': 'graphql', 'x-ratelimit-limit': '1000', 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-reset': '1100',
  }));
  const client = h.pool.client('one');
  const read = () => client.request('POST /graphql', { query: 'query { viewer { login } }' });
  await read();
  remaining = 800;
  await withGitHubPriority('background', read);
  await assert.rejects(withGitHubPriority('background', read), GitHubBackoffError);
  assert.equal(h.calls.length, 2);
  await withGitHubPriority('interactive', read);
  assert.equal(h.calls.length, 3);
});

void test('immutable caching never freezes branches, commit status, or explicit no-cache responses', async () => {
  const h = harness(() => json({ value: 'data' }));
  const client = h.pool.client('one');
  const paths = ['/repos/o/r/contents/file.ts?ref=main', `/repos/o/r/commits/${'a'.repeat(40)}/check-runs`];
  for (const path of paths) await client.request(`GET ${path}`);
  h.advance(120_000);
  for (const path of paths) await client.request(`GET ${path}`);
  assert.equal(h.calls.length, 4);
  const noCache = harness(() => json({}, 200, { 'cache-control': 'no-cache' }));
  const read = () => noCache.pool.client('one').request(`GET /repos/o/r/contents/file.ts?ref=${'a'.repeat(40)}`);
  await read(); await read();
  assert.equal(noCache.calls.length, 2);
});

void test('the first automatic GraphQL query charges its reported cost', async () => {
  const h = harness(() => json({ data: { rateLimit: { cost: 200 } } }, 200, {
    'x-ratelimit-resource': 'graphql', 'x-ratelimit-limit': '1000', 'x-ratelimit-remaining': '800', 'x-ratelimit-reset': '1100',
  }));
  const read = () => h.pool.client('one').request('POST /graphql', { query: 'query { rateLimit { cost } }' });
  await withGitHubPriority('foreground', () => withGitHubPriority('foreground', read), { automatic: true });
  await assert.rejects(withGitHubPriority('foreground', () => withGitHubPriority('foreground', read), { automatic: true }), GitHubBackoffError);
  assert.equal(h.calls.length, 1, 'Nested service priorities must not discard automatic accounting');
});

void test('interactive reads and 304 revalidations never sleep', async () => {
  let now = 1_000_000;
  const sleeps: number[] = [];
  const calls: string[] = [];
  const pool = createGitHubClientPool({
    now: () => now,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    fetch: ((url: string, init: RequestInit) => {
      calls.push(url);
      return Promise.resolve(
        new Headers(init.headers).has('if-none-match')
          ? new Response(null, { status: 304, headers: { etag: '"v1"' } })
          : json({ ok: true }, 200, { etag: '"v1"' })
      );
    }) as typeof fetch,
  });
  const client = pool.client('one');
  const read = (i: number) => withGitHubPriority('interactive', () => client.request(`GET /read/${i}`));
  await Promise.all(Array.from({ length: 10 }, (_, i) => read(i)));
  now += 60_001;
  assert.deepEqual((await read(0)).data, { ok: true });
  assert.equal(calls.length, 11);
  assert.deepEqual(sleeps, []);
});

void test('a burst beyond sixty starts is delayed, not rejected', async () => {
  const sleeps: number[] = [];
  let calls = 0;
  const pool = createGitHubClientPool({
    now: () => 1_000_000,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    fetch: (() => {
      calls++;
      return Promise.resolve(json({ ok: true }));
    }) as typeof fetch,
  });
  const client = pool.client('one');
  const results = await Promise.all(
    Array.from({ length: 61 }, (_, i) => withGitHubPriority('interactive', () => client.request(`GET /burst/${i}`)))
  );
  assert.equal(results.length, 61);
  assert.equal(calls, 61);
  assert.deepEqual(sleeps, [100], 'Only the sixty-first start waits, for one refill');
});

void test('concurrent automatic reads cannot double the pacing rate', async () => {
  let now = 1_000_000;
  const calls: string[] = [];
  let waits = 0;
  const pool = createGitHubClientPool({
    now: () => now,
    // The pacing loop rechecks on every turn; only the clock lets it through.
    sleep: () => {
      waits++;
      return new Promise((resolve) => setImmediate(resolve));
    },
    fetch: ((url: string) => {
      calls.push(url);
      return Promise.resolve(json({ ok: true }));
    }) as typeof fetch,
  });
  const client = pool.client('one');
  const reads = ['/first', '/second'].map((route) =>
    withGitHubPriority('background', () => client.request(`GET ${route}`))
  );
  // The first read has started and the second has gone round the pacing loop several times, held by the clock.
  await settle(() => calls.length >= 1 && waits >= 5);
  assert.equal(calls.length, 1, 'The second slot does not start a second automatic read in the same interval');
  now += 3_600;
  await Promise.all(reads);
  assert.equal(calls.length, 2);
});

void test('automatic reads in flight count against the background reserve', async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: string[] = [];
  const pool = createGitHubClientPool({
    now: () => 1_000_000,
    fetch: (async (url: string) => {
      calls.push(new URL(url).pathname);
      if (url.endsWith('/slow')) await blocked;
      // 501 remaining leaves exactly one request above the 500-request reserve.
      return json({}, 200, {
        'x-ratelimit-resource': 'core',
        'x-ratelimit-remaining': '501',
        'x-ratelimit-limit': '5000',
        'x-ratelimit-reset': '4600',
      });
    }) as typeof fetch,
  });
  const client = pool.client('one');
  await client.request('GET /seed');
  const slow = withGitHubPriority('background', () => client.request('GET /slow'));
  await settle(() => calls.length === 2);
  await assert.rejects(
    withGitHubPriority('foreground', () => client.request('GET /automatic'), { automatic: true }),
    GitHubBackoffError
  );
  await client.request('GET /requested');
  assert.deepEqual(calls, ['/seed', '/slow', '/requested']);
  release();
  await slow;
});

void test('budget writes are debounced off the request path and flushed on demand', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-budget-debounce-'));
  const file = path.join(dir, 'budget.json');
  try {
    const h = harness(() => json({ ok: true }));
    await h.pool.setStorage(file);
    await withGitHubPriority('background', () => h.pool.client('secret').request('GET /preload'));
    assert.equal(fs.existsSync(file), false, 'The request completes before the budget is written');
    await h.pool.flushStorage();
    const saved = Object.values(JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, {
      automatic: Record<string, { spent: number }>;
    }>);
    assert.equal(saved[0]?.automatic.core.spent, 1);
  } finally {
    await closeCaches();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('a secondary limit is written without waiting for the debounce', async (t) => {
  // The debounce is a timer; with fake timers it never fires, so only an immediate write can reach the file.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-budget-secondary-'));
  const file = path.join(dir, 'budget.json');
  try {
    const h = harness(() => json({ message: 'secondary rate limit' }, 429, { 'retry-after': '60' }));
    await h.pool.setStorage(file);
    await assert.rejects(h.pool.client('secret').request('GET /limited'), GitHubBackoffError);
    // The write is real file I/O: wait until it lands. waitUntil polls on real timers, so the fake ones don't stop it.
    const read = () => {
      try {
        const saved = Object.values(JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { blockedUntil: number }>);
        return saved[0]?.blockedUntil ?? 0;
      } catch {
        return 0; // Not written yet.
      }
    };
    const blockedUntil = await waitUntil(() => read() || undefined, 'the secondary limit in the budget file', () => ({
      file: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : 'missing',
    }));
    assert.equal(blockedUntil, 1_061_000);
  } finally {
    await closeCaches();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('automaticUsage reports spent and limit', async () => {
  const h = harness(() => json({ data: { rateLimit: { cost: 3 } } }, 200, {
    'x-ratelimit-resource': 'graphql', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4990', 'x-ratelimit-reset': '9999999',
  }));
  const client = h.pool.client('one');
  assert.deepEqual(h.pool.automaticUsage('one', 'graphql'), { spent: 0, limit: 1000 });
  await withGitHubPriority('background', () => client.request('POST /graphql', { query: 'query { rateLimit { cost } }' }));
  assert.deepEqual(h.pool.automaticUsage('one', 'graphql'), { spent: 3, limit: 1000 }, 'GraphQL spend is in points');
  await client.request('POST /graphql', { query: 'query { rateLimit { cost } viewer { login } }' });
  assert.equal(h.pool.automaticUsage('one', 'graphql').spent, 3, 'Requested reads are not automatic');
  assert.equal(h.pool.automaticUsage('two', 'graphql').spent, 0, 'Each credential has its own budget');
  h.advance(3_600_001);
  assert.equal(h.pool.automaticUsage('one', 'graphql').spent, 0, 'A new window starts empty');
});

void test('cache change hook fires on set, delete and clear, not on eviction', async () => {
  const { createGitHubCache } = await import('../lib/github-cache');
  const pool = createGitHubClientPool();
  assert.equal(typeof pool.onCacheChange, 'function', 'the client pool exposes the hook');
  const cache = createGitHubCache(() => 1000);
  const changes: { scope: string; id: string; value?: unknown }[] = [];
  const stop = cache.onChange((change) => changes.push(change));
  const scope = cache.scope('a'.repeat(64));
  const value = { response: { url: 'u', data: [1] } };
  scope.set('one', value);
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].value, value);
  // Without `owned` the cache stores serialized text and hands listeners the caller's object; the search
  // indexer copies what it keeps. An owned value is frozen and shared.
  const owned = { response: { url: 'o', data: [2] } };
  scope.set('owned', owned, true);
  assert.equal(changes[1].value, owned);
  assert.ok(Object.isFrozen(changes[1].value));
  scope.delete('owned');
  changes.splice(1, 2);
  scope.delete('one');
  assert.deepEqual(changes[1], { scope: 'a'.repeat(64), id: changes[0].id });
  scope.set('two', 2);
  scope.revalidate();
  scope.invalidate(() => true);
  assert.equal(changes.length, 3, 'revalidation is not a change');
  // The memory cap evicts the oldest entries without firing.
  for (let i = 0; i < 2100; i++) scope.set(`bulk${i}`, i);
  assert.equal(changes.length, 3 + 2100);
  assert.equal(changes.some((change) => change.value === undefined && change.id !== '*' && changes.indexOf(change) > 2), false);
  scope.clear();
  assert.deepEqual(changes.at(-1), { scope: 'a'.repeat(64), id: '*' });
  stop();
  scope.set('after', 1);
  assert.equal(changes.at(-1)?.id, '*');
});


void test('a caller may change a cached response without changing the cache', async () => {
  const h = harness(() => json({ items: [{ name: 'saved' }] }, 200, { etag: '"v1"' }));
  const client = h.pool.client('one');
  type Items = { items: { name: string }[] };
  const downloaded = (await client.request('GET /repos/o/r/pulls/1')).data as Items;
  downloaded.items[0].name = 'changed by the first caller';
  downloaded.items.push({ name: 'added' });
  const hit = (await client.request('GET /repos/o/r/pulls/1')).data as Items;
  assert.equal(h.calls.length, 1, 'The second read is a memory hit');
  assert.deepEqual(hit, { items: [{ name: 'saved' }] });
  hit.items[0].name = 'changed by the second caller';
  const again = (await client.request('GET /repos/o/r/pulls/1')).data as Items;
  assert.deepEqual(again, { items: [{ name: 'saved' }] });
  const [cached] = githubCachedResponses(client);
  assert.ok(Object.isFrozen(cached.data), 'The cache keeps the value it owns frozen');
  assert.notEqual(again, cached.data, 'Each caller receives its own copy');
});

void test('a 304 shares the saved data', async () => {
  let saved = false;
  const h = harness((_url, headers) =>
    saved && headers.get('if-none-match') === '"v1"'
      ? new Response(null, { status: 304, headers: { etag: '"v1"', 'cache-control': 'max-age=60' } })
      : json({ items: [{ name: 'saved' }] }, 200, { etag: '"v1"', 'cache-control': 'max-age=0' })
  );
  const client = h.pool.client('one');
  await client.request('GET /repos/o/r/pulls/1');
  saved = true;
  const before = githubCachedResponses(client)[0].data;
  const revalidated = await client.request('GET /repos/o/r/pulls/1');
  assert.equal(h.calls.length, 2);
  assert.equal(revalidated.status, 200);
  assert.deepEqual(revalidated.data, { items: [{ name: 'saved' }] });
  const after = githubCachedResponses(client);
  assert.equal(after.length, 1);
  assert.equal(after[0].data, before, 'The revalidated entry keeps the frozen saved data');
  (revalidated.data as { items: unknown[] }).items.length = 0;
  assert.deepEqual(after[0].data, { items: [{ name: 'saved' }] }, 'The caller changed only its copy');
  await client.request('GET /repos/o/r/pulls/1');
  assert.equal(h.calls.length, 2, 'The 304 renewed the freshness window');
});

void test('paginate over a cached total_count response', async () => {
  // Pagination reads the response URL, which a constructed Response lacks.
  const h = harness((url) =>
    Object.defineProperty(json({ total_count: 2, check_runs: [{ id: 1 }, { id: 2 }] }, 200, { etag: '"v1"' }), 'url', {
      value: url,
    })
  );
  const client = h.pool.client('one');
  const read = () => client.paginate(client.checks.listForRef, { owner: 'o', repo: 'r', ref: 'main', per_page: 100 });
  // Pagination deletes `total_count` and replaces `data` in place, so it must never see the cached value.
  assert.deepEqual(await read(), [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(await read(), [{ id: 1 }, { id: 2 }]);
  assert.equal(h.calls.length, 1, 'The second read is a memory hit');
  assert.deepEqual(githubCachedResponses(client)[0].data, { total_count: 2, check_runs: [{ id: 1 }, { id: 2 }] });
});

const predicted = <T>(label: string, read: () => Promise<T>) =>
  withGitHubPriority('foreground', read, { automatic: false, predicted: label });

void test('predictions stop at six percent of the hourly allowance, unpaced, and are counted by destination', async () => {
  let now = 1_000_000;
  let requests = 0;
  const pool = createGitHubClientPool({ now: () => now,
    sleep: ms => { now += ms; return Promise.resolve(); },
    fetch: (() => {
      requests++;
      return Promise.resolve(json({}, 200, { 'x-ratelimit-resource': 'core', 'x-ratelimit-remaining': String(5000 - requests),
        'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '4600' }));
    }) as typeof fetch,
  });
  const client = pool.client('one');
  const start = now;
  for (let i = 0; i < 300; i++) await predicted(i < 200 ? 'pr-tab:changes' : 'pr-tab:checks', () => client.request(`GET /predict/${i}`));
  assert.ok(now - start < 60_000, `Predictions are not paced: 300 took ${now - start}ms`);
  assert.deepEqual(pool.predictedUsage('one', 'core'), { spent: 300, limit: 300 });
  assert.ok(pool.predictedBackoff('one', ['core']), 'The renderer is told to stop');
  await assert.rejects(predicted('pr-tab:changes', () => client.request('GET /predict/over')), /Predictions paused/);
  assert.equal(requests, 300);
  assert.deepEqual(pool.predictedSpend('one'), { core: { 'pr-tab:changes': 200, 'pr-tab:checks': 100 } });
  assert.equal(pool.automaticUsage('one', 'core').spent, 0, 'Predictions are not charged to the automatic budget');
  await withGitHubPriority('background', () => client.request('GET /queue'));
  await withGitHubPriority('interactive', () => client.request('GET /opened'));
  assert.equal(requests, 302, 'Queue and user work keep their own budgets');
  now += 3_600_001;
  await predicted('pr-tab:changes', () => client.request('GET /predict/next-hour'));
  assert.equal(requests, 303, 'The predicted share resets after an hour');
});

void test('predictions stop at twice the background reserve, before queue work does', async () => {
  const h = harness(() => json({}, 200, { 'x-ratelimit-resource': 'core', 'x-ratelimit-remaining': '900',
    'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '4600' }));
  const client = h.pool.client('one');
  await client.request('GET /seed');
  assert.ok(h.pool.predictedBackoff('one', ['core']));
  assert.equal(h.pool.backoff('one', true, ['core']), undefined, 'Queue work still has its reserve');
  await assert.rejects(predicted('pr-tab:changes', () => client.request('GET /predict')), GitHubBackoffError);
  await withGitHubPriority('background', () => client.request('GET /queue'));
  assert.equal(h.calls.length, 2);
});

void test('predictions only read: no writes, no search, no LFS', async () => {
  const h = harness(() => json({}));
  const client = h.pool.client('one');
  await assert.rejects(predicted('pr-open', () => client.request('POST /repos/o/r/issues/1/comments', { body: 'x' })), /only read/);
  await assert.rejects(predicted('pr-open', () => client.request('GET /search/issues?q=x')), /only read/);
  await assert.rejects(predicted('pr-open', () => client.request('POST https://github.com/o/r.git/info/lfs/objects/batch', { operation: 'download' })), /only read/);
  assert.equal(h.calls.length, 0);
});

void test('predicted GraphQL spend counts query points', async () => {
  let remaining = 5000;
  const h = harness(() => json({ data: { rateLimit: { cost: 3 } } }, 200, {
    'x-ratelimit-resource': 'graphql', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-reset': '1100',
  }));
  const client = h.pool.client('one');
  remaining = 4997;
  await predicted('pr-open', () => client.request('POST /graphql', { query: 'query { viewer { login } }' }));
  assert.equal(h.pool.predictedUsage('one', 'graphql').spent, 3);
  assert.deepEqual(h.pool.predictedSpend('one'), { graphql: { 'pr-open': 3 } });
});

void test('on battery or near the predicted cap, predictions turn light before they stop', async () => {
  const { predictionStateFor, predictedLimit } = await import('../lib/github-budget');
  const limit = predictedLimit('core');
  assert.equal(limit, 300);
  const state = (input: Partial<Parameters<typeof predictionStateFor>[0]>) =>
    predictionStateFor({ enabled: true, allowed: true, battery: false, thermal: 'nominal', usage: [{ spent: 0, limit }], ...input });
  assert.deepEqual(state({}), { off: false, paused: false, battery: false, hot: false, light: false, amount: 'normal' });
  assert.equal(state({ battery: true }).light, true, 'On battery: one amount lower');
  assert.equal(state({ battery: true }).amount, 'light');
  assert.equal(state({ battery: true }).paused, false, 'Battery does not stop predictions');
  assert.equal(state({ usage: [{ spent: 224, limit }] }).light, false);
  assert.equal(state({ usage: [{ spent: 0, limit }, { spent: 225, limit }] }).light, true, '75% of either resource');
  assert.equal(state({ allowed: false }).paused, true, 'At the cap, the reserve, on backoff, hidden or idle');
  assert.deepEqual([state({ enabled: false }).off, state({ enabled: false }).paused], [true, true], 'The setting or GNOSIS_PREDICT');
  assert.equal(state({ thermal: 'serious' }).hot, true);
  assert.equal(state({ thermal: 'fair' }).hot, false);
  // Battery and the near-cap reduction step the chosen amount down one level, never below Light.
  const near = [{ spent: 0, limit }, { spent: 225, limit }];
  assert.deepEqual((['light', 'normal', 'eager'] as const).map((amount) => state({ amount }).amount), ['light', 'normal', 'eager']);
  assert.deepEqual((['light', 'normal', 'eager'] as const).map((amount) => state({ amount, battery: true }).amount), ['light', 'light', 'normal']);
  assert.deepEqual((['light', 'normal', 'eager'] as const).map((amount) => state({ amount, usage: near }).amount), ['light', 'light', 'normal']);
  assert.equal(state({ amount: 'eager', battery: true, usage: near }).amount, 'normal', 'Both together still step down once');
  // Spend per resource is passed on for Settings.
  const usage = { core: { spent: 12, limit }, graphql: { spent: 3, limit } };
  assert.deepEqual(state({ usage }).usage, usage);
});

void test('the predicted hourly budget follows Settings › Preloading and scales with the real limit', async () => {
  const { predictedLimit } = await import('../lib/github-budget');
  assert.deepEqual([3, 6, 10, 15].map((percent) => predictedLimit('core', undefined, true, percent / 100)), [150, 300, 500, 750]);
  const enterprise = { limit: 15000, remaining: 15000, reset: 0 };
  assert.deepEqual([3, 6, 10, 15].map((percent) => predictedLimit('graphql', enterprise, true, percent / 100)), [450, 900, 1500, 2250]);
  assert.equal(predictedLimit('search', enterprise, true, 0.15), 0, 'Never search');
  let remaining = 5000;
  const h = harness(() => json({}, 200, {
    'x-ratelimit-resource': 'core', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-reset': '1100',
  }));
  const client = h.pool.client('one');
  await client.request('GET /first');
  assert.equal(h.pool.predictedUsage('one', 'core').limit, 300, 'Default 6%');
  h.pool.setPredictedPercent(3);
  assert.equal(h.pool.predictedUsage('one', 'core').limit, 150);
  h.pool.setPredictedPercent(15);
  assert.equal(h.pool.predictedUsage('one', 'core').limit, 750);
  h.pool.setPredictedPercent(42);
  assert.equal(h.pool.predictedUsage('one', 'core').limit, 300, 'An invalid share falls back to 6%');
  // Spend up to the 3% cap; predictions then stop until the hour ends.
  h.pool.setPredictedPercent(3);
  for (let i = 0; i < 150; i++) await predicted('pr-tab:changes', () => client.request(`GET /predict/${i}`));
  assert.ok(h.pool.predictedBackoff('one', ['core']), 'At 3%, the 151st predicted request waits');
  h.pool.setPredictedPercent(10);
  assert.equal(h.pool.predictedBackoff('one', ['core']), undefined, 'A larger share applies at once');
  // The reserve rule is unchanged: twice the background reserve (2 × 500 on 5,000) stops predictions at any share.
  remaining = 999;
  await client.request('GET /user-read');
  h.pool.setPredictedPercent(15);
  assert.ok(h.pool.predictedBackoff('one', ['core']), 'Stops at twice the background reserve');
});

void test('a 304 to an automatic conditional read is not charged to the automatic share', async () => {
  const h = harness((_url, headers) =>
    headers.get('if-none-match') === 'W/"feed"'
      ? new Response(null, { status: 304, headers: { 'x-poll-interval': '60' } })
      : new Response('[]', { status: 200, headers: { 'content-type': 'application/json', etag: 'W/"feed"' } }));
  const client = h.pool.client('one');
  const read = (etag?: string) => withGitHubPriority('background', () => client.request('GET /notifications', {
    headers: etag ? { 'if-none-match': etag } : {}, request: { cache: 'no-store' },
  }), { automatic: true });
  await read();
  assert.equal(h.pool.automaticUsage('one', 'core').spent, 1, 'a 200 is charged');
  h.advance(60_000);
  await assert.rejects(read('W/"feed"'), (error: { status?: number }) => error.status === 304, 'the caller sees the 304');
  assert.equal(h.pool.automaticUsage('one', 'core').spent, 1, 'the 304 is free');
});

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { cleanup } from '../src/cleanup';
import { SHELL, harness, type Harness } from './fakes';

/** The browser sign-in (src/web-signin.ts) against a fake GitHub: start, callback, exchange, and every refusal. */

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
const APP_STATE = 'app-state-0123456789abcdef';
const USER = { id: 4242, login: 'octo' };

async function start(h: Harness, overrides: Record<string, string | null> = {}) {
  const pair = pkce();
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries({
    challenge: pair.challenge,
    state: APP_STATE,
    redirect: 'gnosis',
    ...overrides,
  }))
    if (value !== null) params.set(name, value);
  const response = await h.call('GET', `/api/auth/web/start?${params}`);
  const location = response.headers.get('Location');
  const nonce = location ? (new URL(location).searchParams.get('state') ?? '') : '';
  return { response, location, nonce, ...pair };
}

const callback = (h: Harness, query: Record<string, string>) =>
  h.call('GET', `/api/auth/web/callback?${new URLSearchParams(query)}`);

/** The gnosis:// link the callback page opens, read from its fallback link. */
async function returnLink(response: Response) {
  const html = await response.text();
  const href = /<a id="return" href="([^"]+)"/.exec(html)?.[1]?.replace(/&amp;/g, '&');
  return { html, href, url: href ? new URL(href) : undefined };
}

/** Start, approve on GitHub, and come back: the handoff code and the verifier that goes with it. */
async function approved(h: Harness, user = USER) {
  const started = await start(h);
  const page = await callback(h, { code: h.github.authorizeWeb(user), state: started.nonce });
  assert.equal(page.status, 200);
  const { url } = await returnLink(page);
  return { ...started, code: url?.searchParams.get('code') ?? '' };
}

const exchange = (h: Harness, code: string, verifier: string, headers?: Record<string, string>) =>
  h.call('POST', '/api/auth/web/exchange', { json: { code, verifier }, headers });

const rows = (h: Harness) => h.db.row<{ n: number }>('SELECT COUNT(*) AS n FROM web_signins')?.n;

void test('start, callback and exchange sign in with no scopes, and no token is stored or put in a URL', async () => {
  const h = harness();
  const started = await start(h);
  assert.equal(started.response.status, 302);
  const authorize = new URL(started.location ?? '');
  assert.equal(`${authorize.origin}${authorize.pathname}`, 'https://github.com/login/oauth/authorize');
  assert.equal(authorize.searchParams.get('client_id'), h.ctx.env.GITHUB_CLIENT_ID);
  assert.equal(authorize.searchParams.get('redirect_uri'), `${SHELL}/api/auth/web/callback`);
  assert.equal(authorize.searchParams.get('scope'), '');
  // GitHub gets the Worker's nonce, never the app's state or challenge.
  assert.match(started.nonce, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!started.location?.includes(APP_STATE) && !started.location?.includes(started.challenge));
  assert.equal(started.response.headers.get('Cache-Control'), 'no-store');

  const page = await callback(h, { code: h.github.authorizeWeb(USER), state: started.nonce });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('Cache-Control'), 'no-store');
  assert.equal(page.headers.get('Referrer-Policy'), 'no-referrer');
  const csp = page.headers.get('Content-Security-Policy') ?? '';
  assert.match(csp, /^default-src 'none';/);
  assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|\*/);
  const { html, url } = await returnLink(page);
  assert.ok(csp.includes('img-src data:;'));
  assert.ok(html.includes('href="data:image/svg+xml;base64,'));
  assert.equal(`${url?.protocol}//${url?.host}`, 'gnosis://share-signin');
  assert.equal(url?.searchParams.get('state'), APP_STATE);
  const code = url?.searchParams.get('code') ?? '';
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);

  // The GitHub token was used once for GET /user, revoked, and kept nowhere.
  const [githubToken] = h.github.issuedTokens();
  assert.deepEqual(h.github.revoked, [githubToken]);
  assert.ok(!html.includes(githubToken));
  assert.ok(!h.db.dump().includes(githubToken));
  // Only the handoff code's hash is stored.
  assert.ok(!h.db.dump().includes(code));

  const done = await exchange(h, code, started.verifier);
  assert.equal(done.status, 200);
  const session = (await done.json()) as {
    status: string;
    accessToken: string;
    refreshToken: string;
    accessTokenExpiresAt: string;
    account: unknown;
  };
  assert.equal(session.status, 'signed_in');
  assert.deepEqual(session.account, USER);
  assert.match(session.accessToken, /^gs1\./);
  assert.ok(session.refreshToken && session.accessTokenExpiresAt);
  assert.ok(
    !html.includes(session.accessToken) && !html.includes(session.refreshToken),
    'no session token in the page'
  );
  assert.equal((await h.call('GET', '/api/me/links', { token: session.accessToken })).status, 200);
  assert.equal(rows(h), 0, 'the sign-in is gone once exchanged');
});

void test('a callback with a wrong or spent state is refused before GitHub is asked', async () => {
  const h = harness();
  const started = await start(h);
  const tokenCalls = () =>
    h.github.calls.filter((call) => call.url === 'https://github.com/login/oauth/access_token').length;
  for (const state of [
    '',
    'not-a-nonce',
    'A'.repeat(43),
    `${started.nonce.slice(0, -1)}${started.nonce.endsWith('A') ? 'B' : 'A'}`,
  ]) {
    const page = await callback(h, { code: h.github.authorizeWeb(USER), state });
    assert.equal(page.status, 400, state);
    assert.equal((await returnLink(page)).href, undefined, 'no way back to the app');
  }
  assert.equal(tokenCalls(), 0);

  assert.equal((await callback(h, { code: h.github.authorizeWeb(USER), state: started.nonce })).status, 200);
  // The same nonce again (a reload after it worked, or a replay): GitHub isn't asked, and the page sends nothing to
  // the app, neither a code nor an error.
  const again = await callback(h, { code: h.github.authorizeWeb(USER), state: started.nonce });
  assert.equal((await returnLink(again)).href, undefined);
  assert.equal(tokenCalls(), 1);
});

void test('a wrong verifier is refused and spends the code', async () => {
  const h = harness();
  const { code, verifier } = await approved(h);
  const wrong = await exchange(h, code, pkce().verifier);
  assert.equal(wrong.status, 400);
  assert.equal(((await wrong.json()) as { error: string }).error, 'invalid_code');
  // The right verifier no longer helps: the code worked once.
  assert.equal((await exchange(h, code, verifier)).status, 400);
});

void test('a handoff code works once', async () => {
  const h = harness();
  const { code, verifier } = await approved(h);
  assert.equal((await exchange(h, code, verifier)).status, 200);
  const reused = await exchange(h, code, verifier);
  assert.equal(reused.status, 400);
  assert.equal(((await reused.json()) as { error: string }).error, 'invalid_code');
});

void test('a handoff code expires after 10 minutes, and a sign-in GitHub returns late is refused', async () => {
  const h = harness();
  const { code, verifier } = await approved(h);
  h.clock.now += 10 * 60 * 1000 + 1;
  assert.equal((await exchange(h, code, verifier)).status, 400);

  const late = await start(h);
  h.clock.now += 10 * 60 * 1000 + 1;
  const page = await callback(h, { code: h.github.authorizeWeb(USER), state: late.nonce });
  assert.equal(page.status, 400);
  // The app hears why at once, and gets no code.
  const { url } = await returnLink(page);
  assert.equal(url?.searchParams.get('error'), 'expired');
  assert.equal(url?.searchParams.get('state'), APP_STATE);
  assert.equal(url?.searchParams.get('code'), null);
});

void test('a failure after GitHub returns sends the app the reason, never a code', async () => {
  const h = harness();
  const started = await start(h);
  // A code GitHub doesn't accept.
  const page = await callback(h, { code: 'not-a-real-code', state: started.nonce });
  assert.equal(page.status, 502);
  const { url } = await returnLink(page);
  assert.equal(url?.searchParams.get('error'), 'github_error');
  assert.equal(url?.searchParams.get('state'), APP_STATE);
  assert.equal(url?.searchParams.get('code'), null);
  assert.equal(rows(h), 0);
});

void test('a deleted or banned account is saved only after the verifier matches', async () => {
  const h = harness();
  const first = await approved(h);
  const session = (await (await exchange(h, first.code, first.verifier)).json()) as { accessToken: string };
  assert.equal((await h.call('DELETE', '/api/me', { token: session.accessToken })).status, 204);
  const deletedAt = () => h.db.row<{ deleted_at: number | null }>('SELECT deleted_at FROM accounts')?.deleted_at;
  assert.notEqual(deletedAt(), null);

  // GitHub came back, and a wrong verifier was tried: the deleted account stays deleted.
  const second = await approved(h);
  assert.notEqual(deletedAt(), null, 'the callback restores nothing');
  assert.equal((await exchange(h, second.code, pkce().verifier)).status, 400);
  assert.notEqual(deletedAt(), null, 'nor does a wrong verifier');
  const third = await approved(h);
  assert.equal((await exchange(h, third.code, third.verifier)).status, 200);
  assert.equal(deletedAt(), null, 'signing in again restores it, as the device flow does');

  h.db.db.exec('UPDATE accounts SET banned = 1');
  const banned = await approved(h);
  const refused = await exchange(h, banned.code, banned.verifier);
  assert.equal(refused.status, 403);
  assert.equal(((await refused.json()) as { error: string }).error, 'banned');
});

void test('the app can ask whether browser sign-in is set up', async () => {
  const ready = await harness().call('GET', '/api/auth/methods');
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { web: true });
  const noSecret = await harness({ GITHUB_CLIENT_SECRET: undefined }).call('GET', '/api/auth/methods');
  assert.deepEqual(await noSecret.json(), { web: false });
});

void test('start refuses any return other than gnosis, and bad PKCE or state', async () => {
  const h = harness();
  const refusals: Record<string, string | null>[] = [
    { redirect: 'https://evil.example/steal' },
    { redirect: 'gnosis-dev' },
    { redirect: 'GNOSIS' },
    { redirect: null },
    { challenge: 'short' },
    { challenge: null },
    { state: 'short' },
    { state: 'has spaces in it, sadly' },
  ];
  for (const overrides of refusals) {
    const { response, location } = await start(h, overrides);
    assert.equal(response.status, 400, JSON.stringify(overrides));
    assert.equal(location, null);
    assert.match(response.headers.get('Content-Type') ?? '', /^text\/html/);
    assert.equal((await returnLink(response)).href, undefined, 'an invalid start gets no way back to the app');
  }
  assert.equal(rows(h), 0);
});

void test('exchange refuses malformed input', async () => {
  const h = harness();
  const { code } = await approved(h);
  assert.equal((await exchange(h, code, 'short')).status, 400);
  assert.equal((await exchange(h, 'x', pkce().verifier)).status, 400);
  assert.equal((await h.call('POST', '/api/auth/web/exchange', { body: 'code=x' })).status, 415);
});

void test('cancelling on GitHub sends the app back with the error, and drops the sign-in', async () => {
  const h = harness();
  const started = await start(h);
  const page = await callback(h, { error: 'access_denied', state: started.nonce });
  assert.equal(page.status, 200);
  const { url } = await returnLink(page);
  assert.equal(url?.searchParams.get('error'), 'denied');
  assert.equal(url?.searchParams.get('state'), APP_STATE);
  assert.equal(url?.searchParams.get('code'), null);
  assert.equal(rows(h), 0);
});

void test('start and exchange are rate limited per client address', async () => {
  const h = harness();
  for (let index = 0; index < 30; index++) assert.equal((await start(h)).response.status, 302);
  const limited = (await start(h)).response;
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) > 0);
  assert.equal((await returnLink(limited)).url?.searchParams.get('error'), 'rate_limited', 'the app hears why');
  assert.equal((await start(h, {})).response.status, 429);

  const other = harness();
  const { verifier } = await approved(other);
  for (let index = 0; index < 30; index++)
    assert.equal((await exchange(other, randomBytes(32).toString('base64url'), verifier)).status, 400);
  assert.equal((await exchange(other, randomBytes(32).toString('base64url'), verifier)).status, 429);
  assert.equal(
    (await exchange(other, randomBytes(32).toString('base64url'), verifier, { 'CF-Connecting-IP': '198.51.100.9' }))
      .status,
    400
  );
});

void test('without the client secret, browser sign-in fails closed before GitHub', async () => {
  const h = harness({ GITHUB_CLIENT_SECRET: undefined });
  const { response, location } = await start(h);
  assert.equal(response.status, 500);
  assert.equal(location, null);
  assert.equal((await returnLink(response)).url?.searchParams.get('error'), 'misconfigured', 'the app hears why');
  assert.equal(rows(h), 0);
});

void test('the hourly cleanup drops sign-ins past their lifetime', async () => {
  const h = harness();
  await start(h);
  await approved(h);
  assert.equal(rows(h), 2);
  h.clock.now += 19 * 60 * 1000;
  await cleanup(h.ctx);
  assert.equal(rows(h), 2, 'kept while a code may still be exchanged');
  h.clock.now += 60 * 1000 + 1;
  await cleanup(h.ctx);
  assert.equal(rows(h), 0);
});

void test('an unexpected failure after GitHub returns is still a page that sends the app "failed"', async () => {
  const h = harness();
  const started = await start(h);
  const code = h.github.authorizeWeb(USER);
  // D1 fails once the sign-in is claimed: saving who signed in throws something that isn't an HttpError.
  const prepare = h.db.prepare.bind(h.db);
  h.db.prepare = (query: string) => {
    if (query.startsWith('UPDATE web_signins SET github_id')) throw new Error('D1 is unavailable');
    return prepare(query);
  };
  const page = await callback(h, { code, state: started.nonce });
  assert.equal(page.status, 500);
  assert.match(page.headers.get('Content-Type') ?? '', /^text\/html/);
  const { url } = await returnLink(page);
  assert.equal(url?.searchParams.get('error'), 'failed');
  assert.equal(url?.searchParams.get('state'), APP_STATE);
});

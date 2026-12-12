import assert from 'node:assert/strict';
import { test } from 'node:test';
import { harness } from './fakes';

void test('the device flow signs in with no scopes, and the GitHub token is revoked and never stored', async () => {
  const h = harness();
  const start = await h.call('POST', '/api/auth/device');
  assert.equal(start.status, 200);
  const { deviceCode, userCode, verificationUri } = (await start.json()) as Record<string, string>;
  assert.ok(deviceCode && userCode);
  assert.equal(verificationUri, 'https://github.com/login/device');
  const codeCall = h.github.calls.find((call) => call.url === 'https://github.com/login/device/code');
  assert.equal(new URLSearchParams(codeCall?.body).get('scope'), '');

  // Not approved yet: the app keeps polling.
  const pending = await h.call('POST', '/api/auth/device/token', { json: { deviceCode } });
  assert.equal(pending.status, 202);
  assert.deepEqual(await pending.json(), { status: 'pending', interval: 5 });

  h.github.approve(deviceCode, { id: 42, login: 'octo' });
  const done = await h.call('POST', '/api/auth/device/token', { json: { deviceCode } });
  assert.equal(done.status, 200);
  const session = (await done.json()) as {
    accessToken: string;
    refreshToken: string;
    account: { id: number; login: string };
  };
  assert.deepEqual(session.account, { id: 42, login: 'octo' });
  assert.match(session.accessToken, /^gs1\./);

  const [githubToken] = h.github.issuedTokens();
  assert.deepEqual(h.github.revoked, [githubToken]);
  assert.ok(!h.db.dump().includes(githubToken), 'the GitHub token is not in the database');
  assert.ok(!JSON.stringify(session).includes(githubToken), 'nor in the answer');
  assert.deepEqual(h.db.row('SELECT id, login, banned FROM accounts'), { id: 42, login: 'octo', banned: 0 });

  const me = await h.call('GET', '/api/me/links', { token: session.accessToken });
  assert.equal(me.status, 200);
});

void test('a denied or failed sign-in gives no session', async () => {
  const h = harness();
  const { deviceCode } = (await (await h.call('POST', '/api/auth/device')).json()) as { deviceCode: string };
  h.github.denied.add(deviceCode);
  assert.equal((await h.call('POST', '/api/auth/device/token', { json: { deviceCode } })).status, 403);
  assert.equal((await h.call('POST', '/api/auth/device/token', { json: { deviceCode: 'bad code!' } })).status, 400);
  assert.equal((await h.call('POST', '/api/auth/device/token', { body: 'deviceCode=x' })).status, 415);
  assert.equal(h.db.row<{ n: number }>('SELECT COUNT(*) AS n FROM accounts')?.n, 0);
});

void test('access tokens must be signed, unexpired and of the right type', async () => {
  const h = harness();
  const session = await h.signIn();
  const ok = (token: string) => h.call('GET', '/api/me/links', { token }).then((response) => response.status);
  assert.equal(await ok(session.accessToken), 200);
  assert.equal((await h.call('GET', '/api/me/links')).status, 401);
  // A refresh token is not an access token.
  assert.equal(await ok(session.refreshToken), 401);
  // A changed payload breaks the signature.
  const [prefix, body, mac] = session.accessToken.split('.');
  const forged = Buffer.from(
    JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), sub: 7 })
  ).toString('base64url');
  assert.equal(await ok(`${prefix}.${forged}.${mac}`), 401);
  // Signed with another secret.
  const other = harness({ SESSION_SECRET: 'another-secret-another-secret-another-secret' });
  const foreign = await other.signIn();
  assert.equal(await ok(foreign.accessToken), 401);
  // An hour later the access token has expired.
  h.clock.now += 60 * 60 * 1000 + 1;
  assert.equal(await ok(session.accessToken), 401);
});

void test('a refresh token gives a new pair until it expires', async () => {
  const h = harness();
  const session = await h.signIn();
  h.clock.now += 2 * 60 * 60 * 1000;
  const refreshed = await h.call('POST', '/api/auth/refresh', { json: { refreshToken: session.refreshToken } });
  assert.equal(refreshed.status, 200);
  const next = (await refreshed.json()) as { accessToken: string };
  assert.equal((await h.call('GET', '/api/me/links', { token: next.accessToken })).status, 200);
  assert.equal(
    (await h.call('POST', '/api/auth/refresh', { json: { refreshToken: session.accessToken } })).status,
    401
  );
  h.clock.now += 31 * 24 * 60 * 60 * 1000;
  assert.equal(
    (await h.call('POST', '/api/auth/refresh', { json: { refreshToken: session.refreshToken } })).status,
    401
  );
});

void test('signing out ends every session, and a banned account is refused', async () => {
  const h = harness();
  const a = await h.signIn();
  const b = await h.signIn();
  assert.equal((await h.call('POST', '/api/auth/sign-out', { token: a.accessToken })).status, 204);
  assert.equal((await h.call('GET', '/api/me/links', { token: b.accessToken })).status, 401);
  assert.equal((await h.call('POST', '/api/auth/refresh', { json: { refreshToken: b.refreshToken } })).status, 401);

  const c = await h.signIn();
  h.db.db.exec('UPDATE accounts SET banned = 1');
  assert.equal((await h.call('GET', '/api/me/links', { token: c.accessToken })).status, 403);
  assert.equal((await h.call('POST', '/api/auth/refresh', { json: { refreshToken: c.refreshToken } })).status, 403);
  await assert.rejects(h.signIn(), /403/);
});

void test('starting a sign-in is rate limited per client address, without storing the address', async () => {
  const h = harness();
  for (let index = 0; index < 30; index++) assert.equal((await h.call('POST', '/api/auth/device')).status, 200);
  const limited = await h.call('POST', '/api/auth/device');
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) > 0);
  assert.equal(
    (await h.call('POST', '/api/auth/device', { headers: { 'CF-Connecting-IP': '198.51.100.1' } })).status,
    200
  );
  assert.ok(!h.db.dump().includes('203.0.113.7'));
});

void test('a missing session secret fails closed', async () => {
  const h = harness({ SESSION_SECRET: 'short' });
  const response = await h.call('POST', '/api/auth/device');
  assert.equal(response.status, 500);
  assert.equal(((await response.json()) as { error: string }).error, 'misconfigured');
});

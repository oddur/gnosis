import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decryptPayload, encryptPayload, generateShareKey } from '../../../lib/share-crypto';
import { cleanup } from '../src/cleanup';
import { LIMITS } from '../src/env';
import { CONTENT, envelope, harness, storedSize, type Harness } from './fakes';

const DAY = 24 * 60 * 60 * 1000;

async function create(h: Harness, token: string, body: Record<string, unknown> = {}) {
  const response = await h.call('POST', '/api/links', { token, json: { envelope: envelope(), ...body } });
  assert.equal(response.status, 201, await response.clone().text());
  return (await response.json()) as { id: string; version: number; deleteToken: string; expiresAt: string | null };
}

const bytesUsed = (h: Harness, id: number) =>
  h.db.row<{ bytes_used: number }>('SELECT bytes_used FROM accounts WHERE id = ?', id)?.bytes_used;

void test('an encrypted snapshot goes up and comes back; the server holds only the envelope', async () => {
  const h = harness();
  const session = await h.signIn();
  const key = await generateShareKey();
  const snapshot = { format: 'gnosis-explanation', meta: { title: 'Secret refactor of billing' } };
  const sealed = await encryptPayload(snapshot, key);
  const created = await h.call('POST', '/api/links', { token: session.accessToken, json: { envelope: sealed } });
  assert.equal(created.status, 201);
  const { id, version, deleteToken, expiresAt } = (await created.json()) as {
    id: string;
    version: number;
    deleteToken: string;
    expiresAt: null;
  };
  assert.match(id, /^[0-9A-Za-z]{22}$/);
  assert.equal(version, 1);
  assert.match(deleteToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(expiresAt, null);

  const meta = (await (await h.call('GET', `/api/links/${id}`)).json()) as {
    latest: number;
    versions: { n: number; size: number }[];
    preview: null;
  };
  assert.equal(meta.latest, 1);
  assert.equal(meta.preview, null);
  assert.equal(meta.versions[0].size, JSON.stringify(sealed).length);

  // The content origin reads it the same way.
  const blob = await h.call('GET', `/api/links/${id}/versions/1`, { origin: CONTENT });
  assert.equal(blob.status, 200);
  assert.equal(blob.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await decryptPayload(await blob.json(), key), snapshot);
  assert.ok(
    !h.db.dump().includes('billing') &&
      ![...h.r2.objects.values()].some((bytes) => new TextDecoder().decode(bytes).includes('billing'))
  );
  assert.ok(!h.db.dump().includes(deleteToken), 'only a hash of the delete token is kept');
});

void test('ids are random and unguessable', async () => {
  const h = harness();
  const session = await h.signIn();
  const ids = new Set<string>();
  for (let index = 0; index < 50; index++) ids.add((await create(h, session.accessToken)).id);
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^[0-9A-Za-z]{22}$/);
  for (const bad of ['short', 'x'.repeat(23), '../../etc', 'aaaaaaaaaaaaaaaaaaaaa%2F'])
    assert.equal((await h.call('GET', `/api/links/${bad}`)).status, 404);
});

void test('input is validated strictly', async () => {
  const h = harness();
  const { accessToken: token } = await h.signIn();
  const post = (json: unknown) =>
    h
      .call('POST', '/api/links', { token, json })
      .then(async (response) => [response.status, ((await response.json()) as { error: string }).error]);
  assert.deepEqual(await post({}), [400, 'bad_envelope']);
  assert.deepEqual(await post({ envelope: { ...envelope(), v: 2 } }), [400, 'bad_envelope']);
  assert.deepEqual(await post({ envelope: { ...envelope(), extra: 'x' } }), [400, 'bad_envelope']);
  assert.deepEqual(await post({ envelope: { ...envelope(), iv: 'short' } }), [400, 'bad_envelope']);
  assert.deepEqual(await post({ envelope: { ...envelope(), ct: 'has spaces and +/' } }), [400, 'bad_envelope']);
  assert.deepEqual(await post({ envelope: envelope(), expiresInDays: 14 }), [400, 'bad_expiry']);
  assert.deepEqual(await post({ envelope: envelope(), preview: { title: 'two\nlines' } }), [400, 'bad_preview']);
  assert.deepEqual(await post({ envelope: envelope(), preview: { title: 'x'.repeat(201) } }), [400, 'bad_preview']);
  assert.deepEqual(await post({ envelope: envelope(), preview: { title: 'ok', summary: 'y'.repeat(301) } }), [
    400,
    'bad_preview',
  ]);
  assert.deepEqual(await post({ envelope: envelope(), preview: { title: 'ok', body: 'smuggled' } }), [
    400,
    'bad_preview',
  ]);
  assert.deepEqual(await post({ envelope: envelope(), preview: { title: 'bidi \u202e' } }), [400, 'bad_preview']);
  assert.deepEqual(await post([1]), [400, 'bad_request']);
  const notJson = await h.call('POST', '/api/links', {
    token,
    body: '{',
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(notJson.status, 400);
  assert.equal(h.r2.objects.size, 0);
});

void test('a version over 10 MB is refused, by its declared length before the body is read', async () => {
  const h = harness();
  const { accessToken: token } = await h.signIn();
  // Exactly at the limit is fine (base64url never has a length of 4n + 1, so step around those).
  const exact = LIMITS.versionBytes - storedSize(0);
  const fits = exact % 4 === 1 ? exact - 1 : exact;
  assert.equal(storedSize(fits) <= LIMITS.versionBytes, true);
  assert.equal((await h.call('POST', '/api/links', { token, json: { envelope: envelope(fits) } })).status, 201);
  // Just over.
  const over = await h.call('POST', '/api/links', {
    token,
    json: { envelope: envelope((exact + 1) % 4 === 1 ? exact + 2 : exact + 1) },
  });
  assert.equal(over.status, 413);

  // A declared length past the limit is refused without reading a byte.
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      controller.enqueue(new Uint8Array(1024));
    },
  });
  const declared = await h.call('POST', '/api/links', {
    token,
    body: stream,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(LIMITS.versionBytes + LIMITS.requestOverheadBytes + 1),
    },
  });
  assert.equal(declared.status, 413);
  assert.ok(pulled <= 1, `read ${pulled} chunks`);

  // A body that declares no length is counted as it streams, and cut off past the limit.
  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 1024 * 1024;
      controller.enqueue(new Uint8Array(1024 * 1024).fill(65));
    },
  });
  const streamed = await h.call('POST', '/api/links', {
    token,
    body: endless,
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(streamed.status, 413);
  assert.ok(sent < 2 * LIMITS.versionBytes);
});

void test('only the owner can add versions or delete; others get 403', async () => {
  const h = harness();
  const owner = await h.signIn({ id: 1, login: 'owner' });
  const other = await h.signIn({ id: 2, login: 'other' });
  const { id } = await create(h, owner.accessToken);
  assert.equal(
    (await h.call('PUT', `/api/links/${id}/versions`, { token: other.accessToken, json: { envelope: envelope() } }))
      .status,
    403
  );
  assert.equal((await h.call('DELETE', `/api/links/${id}`, { token: other.accessToken })).status, 403);
  assert.equal((await h.call('PUT', `/api/links/${id}/versions`, { json: { envelope: envelope() } })).status, 401);
  assert.equal((await h.call('DELETE', `/api/links/${id}`)).status, 401);
  const list = (await (await h.call('GET', '/api/me/links', { token: other.accessToken })).json()) as {
    links: unknown[];
  };
  assert.deepEqual(list.links, []);
  const added = await h.call('PUT', `/api/links/${id}/versions`, {
    token: owner.accessToken,
    json: { envelope: envelope(68) },
  });
  assert.equal(added.status, 201);
  assert.deepEqual(await added.json(), { version: 2, pruned: [] });
  // Writes are not open on the content origin.
  assert.equal(
    (
      await h.call('PUT', `/api/links/${id}/versions`, {
        token: owner.accessToken,
        json: { envelope: envelope() },
        origin: CONTENT,
      })
    ).status,
    404
  );
  assert.equal((await h.call('DELETE', `/api/links/${id}`, { token: owner.accessToken, origin: CONTENT })).status, 405);
  assert.equal(
    (await h.call('POST', '/api/links', { token: owner.accessToken, json: { envelope: envelope() }, origin: CONTENT }))
      .status,
    404
  );
});

void test('the newest 20 versions are kept; adding the 21st prunes the oldest from D1 and R2', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken);
  for (let n = 2; n <= 20; n++) {
    const response = await h.call('PUT', `/api/links/${id}/versions`, {
      token: session.accessToken,
      json: { envelope: envelope(64 + n * 4) },
    });
    assert.deepEqual(await response.json(), { version: n, pruned: [] });
  }
  assert.equal(h.r2.keys(`links/${id}/`).length, 20);
  const response = await h.call('PUT', `/api/links/${id}/versions`, {
    token: session.accessToken,
    json: { envelope: envelope(64) },
  });
  assert.deepEqual(await response.json(), { version: 21, pruned: [1] });
  const meta = (await (await h.call('GET', `/api/links/${id}`)).json()) as {
    latest: number;
    versions: { n: number; size: number }[];
  };
  assert.equal(meta.latest, 21);
  assert.deepEqual(
    meta.versions.map((version) => version.n),
    Array.from({ length: 20 }, (_, index) => index + 2)
  );
  assert.ok(!h.r2.objects.has(`links/${id}/1`));
  assert.equal(h.r2.keys(`links/${id}/`).length, 20);
  assert.equal((await h.call('GET', `/api/links/${id}/versions/1`)).status, 404);
  // The account's usage is exactly what is kept.
  assert.equal(
    bytesUsed(h, session.account.id),
    meta.versions.reduce((sum, version) => sum + version.size, 0)
  );
});

void test('an account holds at most 1 GB; pruning counts toward the room', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken);
  const size = storedSize(64);
  h.db.db.prepare('UPDATE accounts SET bytes_used = ?').run(LIMITS.accountBytes - size + 1);
  const refused = await h.call('POST', '/api/links', { token: session.accessToken, json: { envelope: envelope() } });
  assert.equal(refused.status, 413);
  assert.equal(((await refused.json()) as { error: string }).error, 'quota_exceeded');
  assert.equal(
    (await h.call('PUT', `/api/links/${id}/versions`, { token: session.accessToken, json: { envelope: envelope() } }))
      .status,
    413
  );
  h.db.db.prepare('UPDATE accounts SET bytes_used = ?').run(LIMITS.accountBytes - size);
  assert.equal(
    (await h.call('POST', '/api/links', { token: session.accessToken, json: { envelope: envelope() } })).status,
    201
  );
});

void test('writes are rate limited per account per hour', async () => {
  const h = harness({ WRITES_PER_HOUR: '3' });
  const a = await h.signIn({ id: 1, login: 'a' });
  const b = await h.signIn({ id: 2, login: 'b' });
  for (let index = 0; index < 3; index++) await create(h, a.accessToken);
  const limited = await h.call('POST', '/api/links', { token: a.accessToken, json: { envelope: envelope() } });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) <= 3600);
  await create(h, b.accessToken);
  h.clock.now += 60 * 60 * 1000;
  // The access token expired with the hour too; a refresh gives a new one.
  await create(h, (await h.signIn({ id: 1, login: 'a' })).accessToken);
});

void test('a link expires on read at once, and the cleanup deletes its blobs', async () => {
  const h = harness();
  const session = await h.signIn();
  const week = await create(h, session.accessToken, { expiresInDays: 7, preview: { title: 'Weekly' } });
  const kept = await create(h, session.accessToken);
  assert.equal(week.expiresAt, new Date(h.clock.now + 7 * DAY).toISOString());
  h.clock.now += 7 * DAY - 1;
  assert.equal((await h.call('GET', `/api/links/${week.id}/versions/1`)).status, 200);
  h.clock.now += 1;
  const { accessToken } = await h.signIn();
  const meta = await h.call('GET', `/api/links/${week.id}`);
  assert.equal(meta.status, 410);
  assert.deepEqual(await meta.json(), {
    id: week.id,
    deleted: true,
    reason: 'expired',
    error: 'expired',
    message: 'This link has expired.',
  });
  assert.equal((await h.call('GET', `/api/links/${week.id}/versions/1`)).status, 410);
  assert.equal(
    (await h.call('PUT', `/api/links/${week.id}/versions`, { token: accessToken, json: { envelope: envelope() } }))
      .status,
    410
  );
  // Not cleaned up yet: the blob is still in R2, but no one can read it.
  assert.equal(h.r2.keys(`links/${week.id}/`).length, 1);

  assert.deepEqual(await cleanup(h.ctx), { expired: 1, swept: 0, failed: 0 });
  assert.deepEqual(h.r2.keys(`links/${week.id}/`), []);
  assert.equal(h.r2.keys(`links/${kept.id}/`).length, 1);
  assert.deepEqual(h.db.row('SELECT owner_id, preview_title, deleted_reason FROM links WHERE id = ?', week.id), {
    owner_id: null,
    preview_title: null,
    deleted_reason: 'expired',
  });
  assert.equal(bytesUsed(h, session.account.id), storedSize(64));
  assert.deepEqual(
    ((await (await h.call('GET', `/api/links/${week.id}`)).json()) as { reason: string }).reason,
    'expired'
  );
  assert.deepEqual(await cleanup(h.ctx), { expired: 0, swept: 0, failed: 0 });
});

void test('deleting a link removes every version; it then reads "deleted by its owner"', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken, { preview: { title: 'Gone soon' } });
  await h.call('PUT', `/api/links/${id}/versions`, { token: session.accessToken, json: { envelope: envelope() } });
  h.r2.objects.set(`links/${id}/99`, new Uint8Array(3)); // a blob whose record was never written
  const deleted = await h.call('DELETE', `/api/links/${id}`, { token: session.accessToken });
  assert.equal(deleted.status, 204);
  assert.deepEqual(h.r2.keys(`links/${id}/`), []);
  const meta = await h.call('GET', `/api/links/${id}`);
  assert.equal(meta.status, 410);
  assert.deepEqual(await meta.json(), {
    id,
    deleted: true,
    reason: 'owner',
    error: 'deleted',
    message: 'This link was deleted by its owner.',
  });
  assert.equal((await h.call('GET', `/api/links/${id}/versions/1`)).status, 410);
  assert.equal((await h.call('DELETE', `/api/links/${id}`, { token: session.accessToken })).status, 410);
  assert.equal(bytesUsed(h, session.account.id), 0);
  assert.equal(h.db.row<{ n: number }>('SELECT COUNT(*) AS n FROM versions')?.n, 0);
});

void test('the delete token deletes a link without a session; a wrong one does not', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id, deleteToken } = await create(h, session.accessToken);
  const wrong = 'A'.repeat(43);
  assert.equal((await h.call('DELETE', `/api/links/${id}`, { headers: { 'X-Delete-Token': wrong } })).status, 403);
  assert.equal((await h.call('DELETE', `/api/links/${id}`, { headers: { 'X-Delete-Token': 'short' } })).status, 403);
  assert.equal(
    (await h.call('DELETE', `/api/links/${id}`, { headers: { 'X-Delete-Token': deleteToken } })).status,
    204
  );
  assert.deepEqual(h.r2.keys(), []);
});

void test('the owner’s list has each link’s versions, size and view count; readers never see the count', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken, {
    preview: { title: 'Queue to SQLite', summary: 'Moves the queue.' },
  });
  await h.call('PUT', `/api/links/${id}/versions`, { token: session.accessToken, json: { envelope: envelope(68) } });
  for (let index = 0; index < 3; index++) await h.call('GET', `/api/links/${id}/versions/2`, { origin: CONTENT });
  await h.call('GET', `/api/links/${id}`); // metadata is not a view
  const list = (await (await h.call('GET', '/api/me/links', { token: session.accessToken })).json()) as {
    bytesUsed: number;
    bytesLimit: number;
    links: { id: string; versions: number; latest: number; bytes: number; views: number; preview: unknown }[];
  };
  assert.equal(list.bytesLimit, LIMITS.accountBytes);
  assert.equal(list.links.length, 1);
  assert.deepEqual(
    { ...list.links[0], createdAt: undefined, updatedAt: undefined },
    {
      id,
      createdAt: undefined,
      updatedAt: undefined,
      expiresAt: null,
      expired: false,
      preview: { title: 'Queue to SQLite', summary: 'Moves the queue.' },
      versions: 2,
      latest: 2,
      bytes: storedSize(64) + storedSize(68),
      views: 3,
    }
  );
  assert.equal(list.bytesUsed, storedSize(64) + storedSize(68));
  const meta = await (await h.call('GET', `/api/links/${id}`)).text();
  assert.ok(!/views|view_count/i.test(meta));
});

void test('deleting the account deletes all its links and ends its sessions', async () => {
  const h = harness();
  const session = await h.signIn({ id: 5, login: 'leaver' });
  const stay = await h.signIn({ id: 6, login: 'stayer' });
  const a = await create(h, session.accessToken, { preview: { title: 'A' } });
  const b = await create(h, session.accessToken);
  const c = await create(h, stay.accessToken);
  assert.equal((await h.call('DELETE', '/api/me', { token: session.accessToken })).status, 204);
  assert.deepEqual(h.r2.keys(), [`links/${c.id}/1`]);
  for (const id of [a.id, b.id]) assert.equal((await h.call('GET', `/api/links/${id}`)).status, 410);
  // The row stays as a tombstone: no login, no usage, its session epoch raised.
  assert.deepEqual(h.db.row('SELECT login, bytes_used, session_epoch FROM accounts WHERE id = 5'), {
    login: '',
    bytes_used: 0,
    session_epoch: 1,
  });
  assert.ok(!h.db.dump().includes('leaver'));
  assert.equal((await h.call('GET', '/api/me/links', { token: session.accessToken })).status, 401);
  assert.equal(
    (await h.call('POST', '/api/auth/refresh', { json: { refreshToken: session.refreshToken } })).status,
    401
  );
});

void test('a report is stored for review and rate limited; it changes nothing by itself', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken);
  const report = await h.call('POST', `/api/report/${id}`, {
    json: { reason: 'Contains leaked credentials' },
    origin: CONTENT,
  });
  assert.equal(report.status, 202);
  assert.deepEqual(h.db.row('SELECT link_id, reason FROM reports'), {
    link_id: id,
    reason: 'Contains leaked credentials',
  });
  assert.equal((await h.call('GET', `/api/links/${id}`)).status, 200);
  assert.equal((await h.call('POST', `/api/report/${id}`, { json: { reason: '   ' } })).status, 400);
  assert.equal((await h.call('POST', `/api/report/${id}`, { json: { reason: 'x'.repeat(2001) } })).status, 400);
  assert.equal((await h.call('POST', `/api/report/${'z'.repeat(22)}`, { json: { reason: 'spam' } })).status, 404);
  for (let index = 0; index < 6; index++) await h.call('POST', `/api/report/${id}`, { json: { reason: 'again' } });
  assert.equal((await h.call('POST', `/api/report/${id}`, { json: { reason: 'again' } })).status, 429);
});

void test('API responses carry no-store and a sandbox policy; CORS only for listed origins', async () => {
  const h = harness({ ALLOWED_ORIGINS: 'https://app.example' });
  const response = await h.call('GET', `/api/links/${'a'.repeat(22)}`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.match(response.headers.get('Content-Security-Policy') ?? '', /sandbox/);
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  const preflight = await h.call('OPTIONS', '/api/links', { headers: { Origin: 'https://app.example' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://app.example');
  assert.equal((await h.call('OPTIONS', '/api/links', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal(
    (await harness().call('OPTIONS', '/api/links', { headers: { Origin: 'https://app.example' } })).status,
    403
  );
});

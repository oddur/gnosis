import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanup } from '../src/cleanup';
import { LIMITS } from '../src/env';
import { SWEEP_BATCH } from '../src/links';
import { envelope, harness, storedSize, type Harness } from './fakes';

/** Races, partial failures and the cron's bounded work. Races run a second request at a chosen await (FakeR2.afterNextPut). */

async function create(h: Harness, token: string, body: Record<string, unknown> = {}) {
  const response = await h.call('POST', '/api/links', { token, json: { envelope: envelope(), ...body } });
  assert.equal(response.status, 201, await response.clone().text());
  return (await response.json()) as { id: string };
}

const put = (h: Harness, token: string, id: string, ctLength = 64) =>
  h.call('PUT', `/api/links/${id}/versions`, { token, json: { envelope: envelope(ctLength) } });

const bytesUsed = (h: Harness, id: number) =>
  h.db.row<{ bytes_used: number }>('SELECT bytes_used FROM accounts WHERE id = ?', id)?.bytes_used;

const keptBytes = (h: Harness, id: string) =>
  h.db.row<{ total: number }>('SELECT COALESCE(SUM(size), 0) AS total FROM versions WHERE link_id = ?', id)?.total;

void test('a deleted account’s old tokens never work again, even after the same user signs in anew', async () => {
  const h = harness();
  const old = await h.signIn({ id: 77, login: 'returner' });
  await create(h, old.accessToken);
  assert.equal((await h.call('DELETE', '/api/me', { token: old.accessToken })).status, 204);
  const fresh = await h.signIn({ id: 77, login: 'returner' });
  assert.equal((await h.call('POST', '/api/auth/refresh', { json: { refreshToken: old.refreshToken } })).status, 401);
  assert.equal((await h.call('GET', '/api/me/links', { token: old.accessToken })).status, 401);
  const list = await h.call('GET', '/api/me/links', { token: fresh.accessToken });
  assert.equal(list.status, 200);
  assert.deepEqual(((await list.json()) as { links: unknown[] }).links, []);
  assert.equal((await h.call('POST', '/api/auth/refresh', { json: { refreshToken: fresh.refreshToken } })).status, 200);
});

void test('two versions added at once at 20 versions keep exactly the newest 20, and the usage matches', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken);
  for (let n = 2; n <= 20; n++) await put(h, session.accessToken, id);
  // The first PUT has read the 20 versions and written its blob; the second runs to the end right then.
  let second: Response | undefined;
  h.r2.afterNextPut = async () => {
    second = await put(h, session.accessToken, id, 68);
  };
  const first = await put(h, session.accessToken, id, 72);
  assert.equal(first.status, 201);
  assert.equal(second?.status, 201);
  const versions = h.db.db
    .prepare('SELECT n FROM versions WHERE link_id = ? ORDER BY n')
    .all(id)
    .map((row) => row.n);
  assert.deepEqual(
    versions,
    Array.from({ length: 20 }, (_, index) => index + 3)
  );
  assert.deepEqual(h.r2.keys(`links/${id}/`).length, 20);
  assert.ok(!h.r2.objects.has(`links/${id}/1`) && !h.r2.objects.has(`links/${id}/2`));
  assert.equal(bytesUsed(h, session.account.id), keptBytes(h, id));
  assert.equal(h.db.row<{ p: number }>('SELECT blobs_pending AS p FROM links WHERE id = ?', id)?.p, 0);
});

void test('a version racing a delete adds nothing and leaves no blob', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken);
  // The PUT has allocated version 2 and written its blob; the DELETE runs to the end right then.
  h.r2.afterNextPut = () => h.call('DELETE', `/api/links/${id}`, { token: session.accessToken });
  const raced = await put(h, session.accessToken, id);
  assert.equal(raced.status, 410);
  assert.equal(((await raced.json()) as { error: string }).error, 'deleted');
  assert.deepEqual(h.r2.keys(`links/${id}/`), []);
  assert.equal(h.db.row<{ n: number }>('SELECT COUNT(*) AS n FROM versions WHERE link_id = ?', id)?.n, 0);
  assert.equal(bytesUsed(h, session.account.id), 0);
});

void test('two deletes at once: one writes the tombstone, and the usage stays right', async () => {
  const h = harness();
  const session = await h.signIn();
  const keep = await create(h, session.accessToken);
  const { id } = await create(h, session.accessToken);
  const [a, b] = await Promise.all([
    h.call('DELETE', `/api/links/${id}`, { token: session.accessToken }),
    h.call('DELETE', `/api/links/${id}`, { token: session.accessToken }),
  ]);
  for (const response of [a, b]) assert.ok([204, 410].includes(response.status));
  assert.equal(h.db.row<{ n: number }>("SELECT COUNT(*) AS n FROM links WHERE deleted_reason = 'owner'")?.n, 1);
  assert.equal(bytesUsed(h, session.account.id), keptBytes(h, keep.id));
});

void test('a failed R2 delete leaves the link flagged, and the cron sweeps its blobs', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken);
  h.r2.failDeletes = 1;
  assert.equal((await h.call('DELETE', `/api/links/${id}`, { token: session.accessToken })).status, 204);
  assert.equal(h.r2.keys(`links/${id}/`).length, 1);
  assert.equal(h.db.row<{ p: number }>('SELECT blobs_pending AS p FROM links WHERE id = ?', id)?.p, 1);
  assert.deepEqual(await cleanup(h.ctx), { expired: 0, swept: 1, failed: 0 });
  assert.deepEqual(h.r2.keys(`links/${id}/`), []);
  assert.equal(h.db.row<{ p: number }>('SELECT blobs_pending AS p FROM links WHERE id = ?', id)?.p, 0);

  // A prune whose R2 delete fails: the version rows are gone, the blob stays until the cron sweeps it.
  const live = await create(h, session.accessToken);
  for (let n = 2; n <= LIMITS.versions; n++) await put(h, session.accessToken, live.id);
  h.r2.failDeletes = 1;
  assert.deepEqual(((await (await put(h, session.accessToken, live.id)).json()) as { pruned: number[] }).pruned, [1]);
  assert.ok(h.r2.objects.has(`links/${live.id}/1`));
  assert.equal((await h.call('GET', `/api/links/${live.id}/versions/1`)).status, 404);
  assert.deepEqual(await cleanup(h.ctx), { expired: 0, swept: 1, failed: 0 });
  assert.ok(!h.r2.objects.has(`links/${live.id}/1`));
  assert.equal(h.r2.keys(`links/${live.id}/`).length, LIMITS.versions);
});

void test('when the records fail to save, the blob just written is deleted', async () => {
  const h = harness();
  const session = await h.signIn();
  h.db.failNextBatch = true;
  assert.equal(
    (await h.call('POST', '/api/links', { token: session.accessToken, json: { envelope: envelope() } })).status,
    500
  );
  assert.deepEqual(h.r2.keys(), []);
  const { id } = await create(h, session.accessToken);
  h.db.failNextBatch = true;
  assert.equal((await put(h, session.accessToken, id)).status, 500);
  assert.deepEqual(h.r2.keys(), [`links/${id}/1`]);
  assert.equal(bytesUsed(h, session.account.id), storedSize(64));
});

void test('the cron does a bounded batch, skips a failing link, and finishes the rest on later runs', async () => {
  const h = harness();
  const session = await h.signIn();
  const count = SWEEP_BATCH + 5;
  for (let index = 0; index < count; index++) await create(h, session.accessToken, { expiresInDays: 7 });
  h.db.db.exec("INSERT INTO rate_limits (key, window, count) VALUES ('old', 1, 1)");
  h.clock.now += 8 * 24 * 60 * 60 * 1000;
  h.r2.failDeletes = 1;
  const first = await cleanup(h.ctx);
  assert.equal(first.expired, SWEEP_BATCH);
  assert.equal(h.db.row<{ n: number }>('SELECT COUNT(*) AS n FROM rate_limits')?.n, 0);
  // One link's blob delete failed; it is still flagged, and every other expired link's blobs are gone.
  assert.equal(h.r2.keys().length, count - SWEEP_BATCH + 1);
  const second = await cleanup(h.ctx);
  assert.deepEqual(second, { expired: 5, swept: 1, failed: 0 });
  assert.deepEqual(h.r2.keys(), []);
  assert.equal(h.db.row<{ n: number }>('SELECT COUNT(*) AS n FROM links WHERE blobs_pending = 1')?.n, 0);
});

void test('deleting an account with many links sweeps a batch now and leaves the rest to the cron', async () => {
  const h = harness();
  const session = await h.signIn();
  const count = SWEEP_BATCH + 3;
  for (let index = 0; index < count; index++)
    await create(h, session.accessToken, { preview: { title: `Link ${index}` } });
  assert.equal((await h.call('DELETE', '/api/me', { token: session.accessToken })).status, 204);
  // Every link reads as deleted at once, with no preview left.
  assert.equal(h.db.row<{ n: number }>('SELECT COUNT(*) AS n FROM links WHERE deleted_at IS NULL')?.n, 0);
  assert.ok(!h.db.dump().includes('Link 0'));
  assert.equal(h.r2.keys().length, 3);
  assert.deepEqual(await cleanup(h.ctx), { expired: 0, swept: 3, failed: 0 });
  assert.deepEqual(h.r2.keys(), []);
});

void test('a link removed after a report reads as removed everywhere', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken);
  h.db.db.prepare("UPDATE links SET deleted_at = 1, deleted_reason = 'removed', owner_id = NULL WHERE id = ?").run(id);
  const meta = await h.call('GET', `/api/links/${id}`);
  assert.equal(meta.status, 410);
  assert.deepEqual(await meta.json(), {
    id,
    deleted: true,
    reason: 'removed',
    error: 'removed',
    message: 'This link was removed.',
  });
  const blob = await h.call('GET', `/api/links/${id}/versions/1`);
  assert.equal(blob.status, 410);
  assert.deepEqual(await blob.json(), { error: 'removed', message: 'This link was removed.' });
});

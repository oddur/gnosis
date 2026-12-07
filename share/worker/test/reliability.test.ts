import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanup } from '../src/cleanup';
import { LIMITS } from '../src/env';
import { calls, envelope, harness, storedSize, type Harness } from './fakes';

/** Races, partial failures and the cron's bounded work. Races run a second request at a chosen await (FakeR2.afterNextPut). */

async function create(h: Harness, token: string, body: Record<string, unknown> = {}) {
  const response = await h.call('POST', '/api/links', { token, json: { envelope: envelope(), ...body } });
  assert.equal(response.status, 201, await response.clone().text());
  return (await response.json()) as { id: string; deleteToken: string };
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

void test('each cron run stays within the batch and the free plan’s 50 subrequests, and later runs finish the rest', async () => {
  const h = harness();
  const session = await h.signIn();
  for (let index = 0; index < 12; index++) await create(h, session.accessToken, { expiresInDays: 7 });
  const flagged = [];
  for (let index = 0; index < 12; index++) flagged.push((await create(h, session.accessToken)).id);
  h.db.db.exec('UPDATE links SET blobs_pending = 1 WHERE expires_at IS NULL');
  h.db.db.exec("INSERT INTO rate_limits (key, window, count) VALUES ('old', 1, 1)");
  h.clock.now += 8 * 24 * 60 * 60 * 1000;
  const runs = [];
  for (let run = 0; run < 8; run++) {
    calls.d1 = calls.r2 = 0;
    const result = await cleanup(h.ctx);
    assert.ok(calls.d1 + calls.r2 <= 50, `run ${run}: ${calls.d1 + calls.r2} subrequests`);
    assert.ok(result.expired + result.swept <= 10);
    runs.push(result);
  }
  assert.equal(h.db.row<{ n: number }>('SELECT COUNT(*) AS n FROM rate_limits')?.n, 0);
  // Purges take at most half the batch, so sweeps get a share from the first run.
  assert.ok(runs[0].expired <= 5 && runs[0].swept > 0);
  assert.equal(
    runs.reduce((sum, run) => sum + run.expired, 0),
    12
  );
  assert.equal(h.db.row<{ n: number }>('SELECT COUNT(*) AS n FROM links WHERE blobs_pending = 1')?.n, 0);
  assert.equal(h.r2.keys().length, 12);

  // A paid plan's limit, set in wrangler.toml, lets one run do far more.
  const paid = harness({ SWEEP_BATCH: '100', SUBREQUEST_LIMIT: '1000' });
  const owner = await paid.signIn();
  for (let index = 0; index < 30; index++) await create(paid, owner.accessToken, { expiresInDays: 7 });
  paid.clock.now += 8 * 24 * 60 * 60 * 1000;
  assert.equal((await cleanup(paid.ctx)).expired, 30);
});

void test('a link that keeps failing goes to the back and cannot starve the others', async () => {
  const h = harness({ SWEEP_BATCH: '1' });
  const session = await h.signIn();
  const stuck = await create(h, session.accessToken);
  const other = await create(h, session.accessToken);
  h.db.db.prepare('UPDATE links SET blobs_pending = 1 WHERE id IN (?, ?)').run(stuck.id, other.id);
  // The stuck link is first in line, and every sweep of it fails.
  h.db.db.prepare('UPDATE links SET sweep_attempted_at = 5 WHERE id = ?').run(other.id);
  h.r2.broken.add(`links/${stuck.id}/`);
  assert.deepEqual(await cleanup(h.ctx), { expired: 0, swept: 0, failed: 1 });
  h.clock.now += 1;
  assert.deepEqual(await cleanup(h.ctx), { expired: 0, swept: 1, failed: 0 });
  assert.equal(h.db.row<{ p: number }>('SELECT blobs_pending AS p FROM links WHERE id = ?', other.id)?.p, 0);
  assert.equal(h.db.row<{ p: number }>('SELECT blobs_pending AS p FROM links WHERE id = ?', stuck.id)?.p, 1);

  // The same for expiry: a purge that keeps failing does not hold up the next expired link.
  const e = harness({ SWEEP_BATCH: '2' });
  const owner = await e.signIn();
  const first = await create(e, owner.accessToken, { expiresInDays: 7 });
  const second = await create(e, owner.accessToken, { expiresInDays: 30 });
  e.clock.now += 31 * 24 * 60 * 60 * 1000;
  e.db.failNextBatch = true;
  assert.equal((await cleanup(e.ctx)).failed, 1);
  const failing = e.db.row<{ id: string }>('SELECT id FROM links WHERE sweep_attempted_at IS NOT NULL')?.id;
  const waiting = failing === first.id ? second.id : first.id;
  const reason = (id: string) =>
    e.db.row<{ r: string | null }>('SELECT deleted_reason AS r FROM links WHERE id = ?', id)?.r;
  // One purge per run (half of SWEEP_BATCH = 2): the one that has not failed goes next.
  e.clock.now += 1;
  await cleanup(e.ctx);
  assert.equal(reason(waiting), 'expired');
  assert.equal(reason(failing ?? ''), null);
  e.clock.now += 1;
  await cleanup(e.ctx);
  assert.equal(reason(failing ?? ''), 'expired');
});

void test('a sweep does not clear a flag raised while it ran', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken);
  for (let n = 2; n <= LIMITS.versions; n++) await put(h, session.accessToken, id);
  h.db.db.prepare('UPDATE links SET blobs_pending = 1 WHERE id = ?').run(id);
  // Mid-sweep, a new version prunes version 1, and its R2 delete fails: that blob is now flagged.
  h.r2.beforeNextList = async () => {
    h.r2.failDeletes = 1;
    await put(h, session.accessToken, id);
  };
  await cleanup(h.ctx);
  assert.equal(h.db.row<{ p: number }>('SELECT blobs_pending AS p FROM links WHERE id = ?', id)?.p, 1);
  await cleanup(h.ctx);
  assert.ok(!h.r2.objects.has(`links/${id}/1`));
  assert.equal(h.db.row<{ p: number }>('SELECT blobs_pending AS p FROM links WHERE id = ?', id)?.p, 0);
});

void test('a flagged live link with nothing to delete is cleared', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken);
  h.db.db.prepare('UPDATE links SET blobs_pending = 1 WHERE id = ?').run(id);
  assert.deepEqual(await cleanup(h.ctx), { expired: 0, swept: 1, failed: 0 });
  assert.equal(h.db.row<{ p: number }>('SELECT blobs_pending AS p FROM links WHERE id = ?', id)?.p, 0);
  assert.deepEqual(h.r2.keys(), [`links/${id}/1`]);
});

void test('a create that fails part way leaves a row the cron purges with its blob', async () => {
  const h = harness();
  const session = await h.signIn();
  h.db.failNextBatch = true;
  h.r2.failDeletes = 1;
  assert.equal(
    (await h.call('POST', '/api/links', { token: session.accessToken, json: { envelope: envelope() } })).status,
    500
  );
  const row = h.db.row<{ id: string; ready: number }>('SELECT id, ready FROM links');
  const id = row?.id ?? '';
  assert.equal(row?.ready, 0);
  assert.equal(h.r2.keys().length, 1);
  // Readers and the owner never see it.
  assert.equal((await h.call('GET', `/api/links/${id}`)).status, 404);
  assert.equal((await h.call('GET', `/e/${id}`)).status, 200);
  const list = (await (await h.call('GET', '/api/me/links', { token: session.accessToken })).json()) as {
    links: unknown[];
  };
  assert.deepEqual(list.links, []);
  // Not while it may still be in flight; then it is purged.
  assert.deepEqual((await cleanup(h.ctx)).expired, 0);
  h.clock.now += 11 * 60 * 1000;
  assert.deepEqual((await cleanup(h.ctx)).expired, 1);
  assert.deepEqual(h.r2.keys(), []);
});

void test('when D1 commits but the answer is lost, the version stays with its blob', async () => {
  const h = harness();
  const session = await h.signIn();
  h.db.failAfterNextBatch = true;
  const created = await h.call('POST', '/api/links', { token: session.accessToken, json: { envelope: envelope() } });
  assert.equal(created.status, 201);
  const { id } = (await created.json()) as { id: string };
  assert.equal((await h.call('GET', `/api/links/${id}/versions/1`)).status, 200);
  h.db.failAfterNextBatch = true;
  const added = await put(h, session.accessToken, id);
  assert.equal(added.status, 201);
  assert.equal((await h.call('GET', `/api/links/${id}/versions/2`)).status, 200);
  assert.equal(bytesUsed(h, session.account.id), keptBytes(h, id));
});

void test('a version pushed out by 20 newer ones added at the same time gets 409', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id } = await create(h, session.accessToken);
  // Version 2 has its blob written; 20 more versions land before its record does.
  h.r2.afterNextPut = async () => {
    for (let index = 0; index < LIMITS.versions; index++) await put(h, session.accessToken, id);
  };
  const late = await put(h, session.accessToken, id);
  assert.equal(late.status, 409);
  assert.equal(((await late.json()) as { error: string }).error, 'version_pruned');
  assert.ok(!h.r2.objects.has(`links/${id}/2`));
  assert.equal(h.r2.keys(`links/${id}/`).length, LIMITS.versions);
});

void test('writes to a removed link get the removed code', async () => {
  const h = harness();
  const session = await h.signIn();
  const { id, deleteToken } = (await create(h, session.accessToken)) as { id: string; deleteToken: string };
  h.db.db.prepare("UPDATE links SET deleted_at = 1, deleted_reason = 'removed' WHERE id = ?").run(id);
  for (const response of [
    await put(h, session.accessToken, id),
    await h.call('DELETE', `/api/links/${id}`, { token: session.accessToken }),
    await h.call('DELETE', `/api/links/${id}`, { headers: { 'X-Delete-Token': deleteToken } }),
  ]) {
    assert.equal(response.status, 410);
    assert.equal(((await response.json()) as { error: string }).error, 'removed');
  }
});

void test('a banned account can still delete itself and its links, and stays banned', async () => {
  const h = harness();
  const session = await h.signIn({ id: 9, login: 'banned' });
  const { id } = await create(h, session.accessToken);
  h.db.db.exec('UPDATE accounts SET banned = 1');
  assert.equal((await h.call('GET', '/api/me/links', { token: session.accessToken })).status, 403);
  assert.equal((await h.call('DELETE', `/api/links/${id}`, { token: session.accessToken })).status, 403);
  assert.equal((await h.call('DELETE', '/api/me', { token: session.accessToken })).status, 204);
  assert.deepEqual(h.r2.keys(), []);
  assert.equal((await h.call('GET', `/api/links/${id}`)).status, 410);
  await assert.rejects(h.signIn({ id: 9, login: 'banned' }), /403/);
});

void test('deleting an account with many links stays within 50 subrequests and leaves the rest to the cron', async () => {
  const h = harness();
  const session = await h.signIn();
  const count = 25;
  for (let index = 0; index < count; index++)
    await create(h, session.accessToken, { preview: { title: `Link ${index}` } });
  calls.d1 = calls.r2 = 0;
  assert.equal((await h.call('DELETE', '/api/me', { token: session.accessToken })).status, 204);
  assert.ok(calls.d1 + calls.r2 <= 50, `${calls.d1 + calls.r2} subrequests`);
  // Every link reads as deleted at once, with no preview left.
  assert.equal(h.db.row<{ n: number }>('SELECT COUNT(*) AS n FROM links WHERE deleted_at IS NULL')?.n, 0);
  assert.ok(!h.db.dump().includes('Link 0'));
  assert.ok(h.r2.keys().length > 0);
  for (let run = 0; run < 5 && h.r2.keys().length; run++) await cleanup(h.ctx);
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

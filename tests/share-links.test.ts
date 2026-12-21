import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildExplanationSnapshot, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import { GITHUB_DEVICE_PAGE, createShareClient } from '../lib/share-client';
import { decryptPayload, importShareKey, parseShareFragment } from '../lib/share-crypto';
import { checkShareOptions, createShareService, type StoredShareLink } from '../src/share-service';
import { prOfUrl, shareCommentBody, shareCommentHint } from '../lib/share-comment';
import { exportFixtureReview } from './fixtures/explanation-export';

/**
 * Share link in the main process (src/share-service.ts, lib/share-client.ts) against a fake gnosis.to that follows the
 * Worker's API (share/worker/README.md): sign-in polling, the session kept encrypted, a link that is encrypted before
 * it leaves and whose key never reaches the server, and failures that make no link.
 */
const ORIGIN = 'https://share.test';
const renderers: SnapshotRenderers = {
  mermaid: (_source, dark) => Promise.resolve(`<svg viewBox="0 0 10 10" data-theme="${dark ? 'dark' : 'light'}"></svg>`),
  theme: () => 'gnosis-github-dark',
  diff: (file) => Promise.resolve(file.hunks.map(() => '<pre data-diff=""><code></code></pre>')),
};
const snapshot = () => buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: 'renderer', now: new Date('2026-11-20T12:00:00Z') }, renderers);

const href = (input: RequestInfo | URL) => (input instanceof Request ? input.url : input instanceof URL ? input.href : input);

interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** The Worker's API, in memory. `polls` scripts the device-token answers; tokens are counters. */
function fakeWorker(polls: ('pending' | 'slow_down' | 'signed_in' | 'denied' | 'expired' | 'network' | 'server_error' | 'rate_limited')[] = ['signed_in']) {
  // The service's clock too (setup): a new pair expires an hour after it is made.
  const clock = { now: Date.UTC(2026, 11, 7, 12) };
  const requests: Recorded[] = [];
  const access = new Set<string>();
  const refresh = new Set<string>();
  const links = new Map<string, { envelope: unknown; preview: unknown; expiresInDays: unknown }>();
  const deleted: { id: string; by: 'owner' | 'token' }[] = [];
  const deleteTokens = new Map<string, string>();
  let next = 0;
  let createStatus = 201;
  // Refuses the owner's delete as gnosis.to would for another account's link, or one it can't find for this account.
  let refuseOwner: 403 | 404 | undefined;
  // Holds the next create's answer until the test releases it.
  let gate: { reached: () => void; open: Promise<void> } | undefined;
  const session = () => {
    next++;
    const pair = { accessToken: `access-${next}`, refreshToken: `refresh-${next}` };
    access.add(pair.accessToken);
    refresh.add(pair.refreshToken);
    return { ...pair, accessTokenExpiresAt: new Date(clock.now + 60 * 60 * 1000).toISOString(), account: { id: 1001, login: 'octo' } };
  };
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  const error = (status: number, code: string) => json({ error: code, message: code }, status);
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(href(input));
    const headers: Partial<Record<string, string>> = Object.fromEntries(new Headers(init?.headers).entries());
    const body = typeof init?.body === 'string' ? init.body : '';
    const method = init?.method ?? 'GET';
    requests.push({ method, url: url.href, headers: { ...headers } as Record<string, string>, body });
    const bearer = headers.authorization?.replace(/^Bearer /, '');
    const authed = !!bearer && access.has(bearer);
    const route = `${method} ${url.pathname}`;
    if (route === 'POST /api/auth/device')
      return json({ deviceCode: 'device-secret-1', userCode: 'WXYZ-1234', verificationUri: GITHUB_DEVICE_PAGE, expiresIn: 900, interval: 5 });
    if (route === 'POST /api/auth/device/token') {
      const answer = polls.shift() ?? 'pending';
      if (answer === 'network') throw new TypeError('fetch failed');
      if (answer === 'server_error') return error(503, 'server_error');
      if (answer === 'rate_limited') return new Response(JSON.stringify({ error: 'rate_limited', message: 'slow' }), { status: 429, headers: { 'Retry-After': '30' } });
      if (answer === 'denied') return error(403, 'denied');
      if (answer === 'expired') return error(410, 'expired');
      if (answer === 'signed_in') return json({ status: 'signed_in', ...session() });
      return json({ status: answer, interval: answer === 'slow_down' ? 10 : 5 }, 202);
    }
    if (route === 'POST /api/auth/refresh') {
      const token = (JSON.parse(body) as { refreshToken: string }).refreshToken;
      if (!refresh.delete(token)) return error(401, 'unauthorized');
      return json(session());
    }
    if (route === 'POST /api/auth/sign-out') {
      if (!authed) return error(401, 'unauthorized');
      access.clear();
      refresh.clear();
      return new Response(null, { status: 204 });
    }
    if (route === 'POST /api/links') {
      if (gate) {
        const held = gate;
        gate = undefined;
        held.reached();
        await held.open;
        if (!bearer || !access.has(bearer)) return error(401, 'unauthorized');
      }
      if (!authed) return error(401, 'unauthorized');
      if (createStatus !== 201) return error(createStatus, createStatus === 413 ? 'too_large' : 'server_error');
      const id = `L${String(++next).padStart(21, '0')}`;
      const input = JSON.parse(body) as { envelope: unknown; preview: unknown; expiresInDays: unknown };
      links.set(id, input);
      const deleteToken = 'd'.repeat(42) + String(next % 10);
      deleteTokens.set(id, deleteToken);
      return json({ id, version: 1, deleteToken, expiresAt: input.expiresInDays ? new Date(Date.UTC(2026, 11, 14)).toISOString() : null }, 201);
    }
    if (route === 'GET /api/me/links') {
      if (!authed) return error(401, 'unauthorized');
      return json({
        account: { id: 1001, login: 'octo' },
        bytesUsed: 0,
        bytesLimit: 1e9,
        links: [...links].map(([id, link]) => ({
          id,
          createdAt: new Date(Date.UTC(2026, 11, 7, 12)).toISOString(),
          updatedAt: new Date(Date.UTC(2026, 11, 7, 12)).toISOString(),
          expiresAt: null,
          expired: false,
          preview: link.preview,
          versions: 1,
          latest: 1,
          bytes: 100,
          views: 3,
        })),
      });
    }
    const remove = /^DELETE \/api\/links\/(\w+)$/.exec(route);
    if (remove) {
      const id = remove[1];
      if (!links.has(id)) return error(404, 'not_found');
      if (authed && refuseOwner) return error(refuseOwner, refuseOwner === 403 ? 'forbidden' : 'not_found');
      if (authed) deleted.push({ id, by: 'owner' });
      else if (headers['x-delete-token'] && headers['x-delete-token'] === deleteTokens.get(id)) deleted.push({ id, by: 'token' });
      else return error(401, 'unauthorized');
      links.delete(id);
      return new Response(null, { status: 204 });
    }
    return error(404, 'not_found');
  };
  return {
    fetch: fetcher,
    clock,
    requests,
    links,
    deleted,
    access,
    refuseOwner: (status: 403 | 404 | undefined) => {
      refuseOwner = status;
    },
    hold: () => {
      let release = () => {};
      let reached = () => {};
      const arrived = new Promise<void>((resolve) => (reached = resolve));
      gate = { reached, open: new Promise<void>((resolve) => (release = resolve)) };
      return { arrived, release };
    },
    revokeAll: () => {
      access.clear();
      refresh.clear();
    },
    failCreate: (status: number) => {
      createStatus = status;
    },
  };
}

/** A keychain stand-in: the file holds a reversible, but not plain, form of the text. */
const encryption = {
  available: () => true,
  encrypt: (text: string) => Buffer.from(Buffer.from(text, 'utf8').toString('base64').split('').reverse().join(''), 'utf8'),
  decrypt: (data: Buffer) => Buffer.from(data.toString('utf8').split('').reverse().join(''), 'base64').toString('utf8'),
};

function setup(worker = fakeWorker(), overrides: { linksFile?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-'));
  const clock = worker.clock;
  const waits: number[] = [];
  const service = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: worker.fetch }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(dir, 'share-session.enc'),
    linksFile: overrides.linksFile ?? path.join(dir, 'share-links.enc'),
    version: '9.9.9',
    now: () => clock.now,
    // The clock moves by each wait at once: no real time passes.
    wait: (ms) => {
      waits.push(ms);
      clock.now += ms;
      return Promise.resolve();
    },
  });
  return { dir, clock, waits, service, worker };
}

async function signIn(context: ReturnType<typeof setup>) {
  const prompt = await context.service.beginSignIn();
  return context.service.completeSignIn(prompt.id);
}

void test('sign-in shows the code, polls at the interval gnosis.to asks for, and keeps the session encrypted', async () => {
  const context = setup(fakeWorker(['pending', 'slow_down', 'signed_in']));
  assert.deepEqual(await context.service.status(), { signedIn: false, login: null });
  const prompt = await context.service.beginSignIn();
  assert.equal(prompt.userCode, 'WXYZ-1234');
  assert.equal(prompt.verificationUri, GITHUB_DEVICE_PAGE);
  // The device code stays in the main process.
  assert.equal(JSON.stringify(prompt).includes('device-secret'), false);
  const result = await context.service.completeSignIn(prompt.id);
  assert.deepEqual(result, { signedIn: true, login: 'octo' });
  // 5 s, 5 s, then slower after slow_down.
  assert.deepEqual(context.waits, [5000, 5000, 10000]);
  assert.deepEqual(await context.service.status(), { signedIn: true, login: 'octo' });
  const stored = fs.readFileSync(path.join(context.dir, 'share-session.enc'), 'utf8');
  assert.equal(stored.includes('access-') || stored.includes('refresh-'), false, 'the tokens are not stored in plain text');
  // No call carried a GitHub token: the sign-in asked gnosis.to only.
  assert.ok(context.worker.requests.every((request) => request.url.startsWith(ORIGIN)));
});

void test('a declined or expired sign-in, and a cancelled one, end without a session', async () => {
  const denied = setup(fakeWorker(['pending', 'denied']));
  await assert.rejects(signIn(denied), /cancelled on GitHub/);
  assert.deepEqual(await denied.service.status(), { signedIn: false, login: null });

  const expired = setup(fakeWorker(Array.from({ length: 400 }, () => 'pending' as const)));
  await assert.rejects(signIn(expired), (error: Error) => /expired/.test(error.message));
  assert.equal((await expired.service.status()).signedIn, false);

  const cancelled = setup(fakeWorker([]));
  const prompt = await cancelled.service.beginSignIn();
  const completion = cancelled.service.completeSignIn(prompt.id);
  cancelled.service.cancelSignIn(prompt.id);
  await assert.rejects(completion, /cancelled/);
  await assert.rejects(cancelled.service.completeSignIn(prompt.id), /no longer active/);
});

void test('a sign-in that would send the user anywhere but GitHub’s device page is refused', async () => {
  const worker = fakeWorker();
  const client = createShareClient({
    origin: ORIGIN,
    fetch: (input, init) =>
      href(input).endsWith('/api/auth/device')
        ? Promise.resolve(Response.json({ deviceCode: 'x', userCode: 'Y', verificationUri: 'https://evil.example/login', expiresIn: 900, interval: 5 }))
        : worker.fetch(input, init),
  });
  await assert.rejects(client.startDevice(), /incomplete sign-in code/);
});

void test('a link is encrypted before it leaves; the key is only in the link and in this device’s encrypted list', async () => {
  const context = setup();
  await signIn(context);
  const value = await snapshot();
  const result = await context.service.createLink(value, { expiresInDays: null, preview: null }, ['klang/engine']);
  assert.match(result.url, new RegExp(`^${ORIGIN}/e/${result.id}#key=[A-Za-z0-9_-]{43}$`));
  const keyText = parseShareFragment(new URL(result.url).hash).get('key') ?? '';

  // What the server got: ciphertext that the link's key opens, the version stamped here, no preview, no expiry.
  const stored = context.worker.links.get(result.id);
  assert.ok(stored);
  assert.equal(stored.preview, null);
  assert.equal(stored.expiresInDays, null);
  const opened = (await decryptPayload(stored.envelope, await importShareKey(keyText))) as typeof value;
  assert.equal(opened.meta.title, value.meta.title);
  assert.equal(opened.meta.gnosisVersion, '9.9.9');
  assert.equal(JSON.stringify(stored).includes(value.meta.title), false, 'no plaintext title on the server');
  // The key reached no request.
  for (const request of context.worker.requests) assert.equal(JSON.stringify(request).includes(keyText), false, `${request.method} ${request.url}`);

  // This device keeps the key, the delete token and the title, encrypted.
  const links: StoredShareLink[] = await context.service.storedLinks();
  assert.deepEqual(
    links.map(({ id, key, title, repos, expiresAt }) => ({ id, key, title, repos, expiresAt })),
    [{ id: result.id, key: keyText, title: value.meta.title, repos: ['klang/engine'], expiresAt: null }]
  );
  assert.match(links[0].deleteToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(fs.readFileSync(path.join(context.dir, 'share-links.enc'), 'utf8').includes(keyText), false, 'the key is not stored in plain text');

  // Opted-in preview text and an expiry go as asked.
  const withPreview = await context.service.createLink(value, { expiresInDays: 7, preview: { title: '  Queue   limits ', summary: 'One line.' } }, []);
  const sent = context.worker.links.get(withPreview.id);
  assert.ok(sent);
  assert.deepEqual(sent.preview, { title: 'Queue limits', summary: 'One line.' });
  assert.equal(sent.expiresInDays, 7);
  assert.equal(withPreview.expiresAt, Date.UTC(2026, 11, 14));
});

void test('options are checked: only the Worker’s expiries, and preview text of one line within its limits', () => {
  assert.deepEqual(checkShareOptions({ expiresInDays: 30, preview: null }), { expiresInDays: 30, preview: null });
  assert.deepEqual(checkShareOptions({}), { expiresInDays: null, preview: null });
  assert.throws(() => checkShareOptions({ expiresInDays: 5 }), /7, 30 or 90/);
  assert.throws(() => checkShareOptions({ preview: { title: '' } }), /preview title/);
  assert.throws(() => checkShareOptions({ preview: { title: 'x'.repeat(201) } }), /preview title/);
  assert.deepEqual(checkShareOptions({ preview: { title: 'a\nb' } }).preview, { title: 'a b' });
});

void test('no link without a confirmed upload: a refused upload, a link too large, or a key that can’t be saved', async () => {
  const context = setup();
  await signIn(context);
  const value = await snapshot();

  context.worker.failCreate(500);
  await assert.rejects(context.service.createLink(value, {}, []), /gnosis.to had a problem/);
  context.worker.failCreate(413);
  await assert.rejects(context.service.createLink(value, {}, []), /up to 10 MB/);
  assert.deepEqual(await context.service.storedLinks(), []);
  context.worker.failCreate(201);

  // Not signed in: nothing is uploaded.
  const signedOut = setup();
  const before = signedOut.worker.requests.length;
  await assert.rejects(signedOut.service.createLink(value, {}, []), /Sign in to gnosis.to/);
  assert.equal(signedOut.worker.requests.length, before);

  // The list of keys can't be read (its folder is a file): it fails before anything is uploaded. Windows reports a
  // missing file there instead (ENOENT), which reads as an empty list; the save then fails closed after the upload.
  if (process.platform === 'win32') return;
  const blocked = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-')), 'not-a-folder');
  fs.writeFileSync(blocked, '');
  const unreadable = setup(fakeWorker(), { linksFile: path.join(blocked, 'share-links.enc') });
  await signIn(unreadable);
  const uploads = () => unreadable.worker.requests.filter((request) => request.url.endsWith('/api/links')).length;
  await assert.rejects(unreadable.service.createLink(value, {}, []), /Could not read/);
  assert.equal(uploads(), 0);
});

void test('a list of keys the keychain can’t open is set aside, not deleted; sharing works again and says so once', async () => {
  const context = setup();
  await signIn(context);
  const file = path.join(context.dir, 'share-links.enc');
  fs.writeFileSync(file, 'not something the keychain wrote');
  const value = await snapshot();
  const first = await context.service.createLink(value, {}, []);
  assert.match(first.notice ?? '', /set aside/);
  const aside = fs.readdirSync(context.dir).filter((name) => name.startsWith('share-links.enc.unreadable-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(context.dir, aside[0]), 'utf8'), 'not something the keychain wrote', 'kept as it was');
  assert.deepEqual((await context.service.storedLinks()).map((link) => link.id), [first.id]);
  const second = await context.service.createLink(value, {}, []);
  assert.equal(second.notice, undefined, 'told once');
});

void test('an expired access token is refreshed once; a refused refresh signs out', async () => {
  const context = setup();
  await signIn(context);
  const value = await snapshot();
  // An hour later the access token has expired: the service refreshes before the upload.
  context.clock.now += 2 * 60 * 60 * 1000;
  context.worker.access.clear();
  await context.service.createLink(value, {}, []);
  assert.ok(context.worker.requests.some((request) => request.url.endsWith('/api/auth/refresh')));

  // gnosis.to revoked everything: the refresh is refused, and the user must sign in again.
  const revoked = setup();
  await signIn(revoked);
  revoked.clock.now += 2 * 60 * 60 * 1000;
  revoked.worker.revokeAll();
  await assert.rejects(revoked.service.createLink(value, {}, []), /Sign in to gnosis.to again/);
  assert.deepEqual(await revoked.service.status(), { signedIn: false, login: null });
  assert.equal(revoked.worker.links.size, 0);
});

void test('Settings › Shared links: titles and keys from this device, views from gnosis.to, Copy link and Delete', async () => {
  const context = setup();
  await signIn(context);
  const value = await snapshot();
  const first = await context.service.createLink(value, {}, ['klang/engine']);
  const second = await context.service.createLink(value, {}, []);
  // A link of this account that another device made: gnosis.to lists it, with no title and no key here.
  context.worker.links.set('X00000000000000000000A', { envelope: {}, preview: null, expiresInDays: null });

  const list = await context.service.listLinks();
  assert.equal(list.signedIn, true);
  assert.equal(list.login, 'octo');
  const byId = new Map(list.rows.map((row) => [row.id, row]));
  assert.equal(byId.get(first.id)?.title, value.meta.title);
  assert.deepEqual(byId.get(first.id)?.repos, ['klang/engine']);
  assert.equal(byId.get(first.id)?.views, 3);
  assert.equal(byId.get(first.id)?.hasKey, true);
  assert.equal(byId.get('X00000000000000000000A')?.hasKey, false);
  assert.equal(byId.get('X00000000000000000000A')?.title, 'Untitled link');
  // The rows carry no key; Copy link asks for the URL, rebuilt from the key kept here.
  assert.equal(JSON.stringify(list).includes(parseShareFragment(new URL(first.url).hash).get('key') ?? '?'), false);
  assert.equal(await context.service.linkUrl(first.id), first.url);
  await assert.rejects(context.service.linkUrl('X00000000000000000000A'), /not on this device/);

  // Delete, signed in: gone from gnosis.to and from this device.
  await context.service.deleteLink(first.id);
  assert.equal(context.worker.links.has(first.id), false);
  assert.deepEqual(context.worker.deleted.at(-1), { id: first.id, by: 'owner' });
  assert.equal((await context.service.listLinks()).rows.some((row) => row.id === first.id), false);

  // Signed out: this device's links still list, without views, and Delete uses the link's delete token.
  await context.service.signOut();
  const offline = await context.service.listLinks();
  assert.equal(offline.signedIn, false);
  assert.deepEqual(offline.rows.map((row) => [row.id, row.views]), [[second.id, null]]);
  await context.service.deleteLink(second.id);
  assert.deepEqual(context.worker.deleted.at(-1), { id: second.id, by: 'token' });
  assert.deepEqual((await context.service.listLinks()).rows, []);
});

void test('a link gnosis.to no longer has is forgotten on Delete; one with no token here needs sign-in', async () => {
  const context = setup();
  await signIn(context);
  const made = await context.service.createLink(await snapshot(), {}, []);
  context.worker.links.delete(made.id);
  await context.service.deleteLink(made.id);
  assert.deepEqual(await context.service.storedLinks(), []);
  await context.service.signOut();
  await assert.rejects(context.service.deleteLink('X00000000000000000000A'), /Sign in to gnosis.to/);
});

void test('sign out ends the session on gnosis.to and here; the links and their keys stay', async () => {
  const context = setup();
  await signIn(context);
  await context.service.createLink(await snapshot(), {}, []);
  await context.service.signOut();
  assert.deepEqual(await context.service.status(), { signedIn: false, login: null });
  assert.equal(fs.existsSync(path.join(context.dir, 'share-session.enc')), false);
  assert.ok(context.worker.requests.some((request) => request.url.endsWith('/api/auth/sign-out')));
  assert.equal((await context.service.storedLinks()).length, 1);
});

void test('a dropped connection or a busy gnosis.to doesn’t end sign-in: it polls less often, as long as it was asked', async () => {
  const flaky = setup(fakeWorker(['network', 'server_error', 'signed_in']));
  assert.deepEqual(await signIn(flaky), { signedIn: true, login: 'octo' });
  assert.deepEqual(flaky.waits, [5000, 10000, 20000]);

  const limited = setup(fakeWorker(['rate_limited', 'signed_in']));
  assert.deepEqual(await signIn(limited), { signedIn: true, login: 'octo' });
  assert.deepEqual(limited.waits, [5000, 30000], 'Retry-After: 30');
});

void test('a saved sign-in the keychain can’t open says so; Reset, or a new sign-in, replaces it', async () => {
  const context = setup();
  fs.writeFileSync(path.join(context.dir, 'share-session.enc'), 'not something the keychain wrote');
  const locked = await context.service.status();
  assert.equal(locked.signedIn, false);
  assert.match(locked.error ?? '', /Could not unlock/);
  // A new sign-in writes over it without reading it.
  await signIn(context);
  assert.deepEqual(await context.service.status(), { signedIn: true, login: 'octo' });

  const reset = setup();
  fs.writeFileSync(path.join(reset.dir, 'share-session.enc'), 'garbage');
  await reset.service.resetSignIn();
  assert.deepEqual(await reset.service.status(), { signedIn: false, login: null });
  assert.equal(fs.existsSync(path.join(reset.dir, 'share-session.enc')), false);
});

void test('sign out refreshes an expired access token first, so gnosis.to ends every session', async () => {
  const context = setup();
  await signIn(context);
  context.clock.now += 2 * 60 * 60 * 1000;
  context.worker.access.clear();
  await context.service.signOut();
  const signOut = context.worker.requests.find((request) => request.url.endsWith('/api/auth/sign-out'));
  assert.equal(signOut?.headers.authorization, 'Bearer access-2', 'with the refreshed token');
  assert.ok(context.worker.requests.findIndex((request) => request.url.endsWith('/api/auth/refresh')) < context.worker.requests.indexOf(signOut));
  assert.equal(context.worker.access.size, 0, 'every session ended');
  assert.deepEqual(await context.service.status(), { signedIn: false, login: null });

  // Offline: still signed out here.
  const offline = setup();
  await signIn(offline);
  offline.worker.revokeAll();
  offline.clock.now += 2 * 60 * 60 * 1000;
  await offline.service.signOut();
  assert.deepEqual(await offline.service.status(), { signedIn: false, login: null });
});

void test('refreshes don’t race: a refused token that was already replaced uses the new pair, and one refresh serves all', { timeout: 30_000 }, async (t) => {
  const context = setup();
  t.after(() => {
    const routes = context.worker.requests.map(({ url }) => new URL(url).pathname);
    t.diagnostic(`Refresh test requests: ${routes.join(' → ')}`);
  });
  await signIn(context);
  const value = await snapshot();
  const refreshes = () => context.worker.requests.filter((request) => request.url.endsWith('/api/auth/refresh')).length;
  // gnosis.to stops taking access-1. The first upload's answer is held; the second refreshes and succeeds meanwhile.
  context.worker.access.delete('access-1');
  const gate = context.worker.hold();
  const held = context.service.createLink(value, {}, []);
  try {
    // Encryption can finish in either order. The first upload must own the gate before we start the second.
    await Promise.race([gate.arrived, held.then(() => assert.fail('First upload bypassed the worker gate'))]);
    await context.service.createLink(value, {}, []);
    assert.equal(refreshes(), 1);
  } finally {
    gate.release();
  }
  // The held upload is refused with access-1 now: it takes the pair already stored instead of refreshing again.
  await held;
  assert.equal(refreshes(), 1, 'no second refresh');

  // Two uploads that both find the token expired share one refresh.
  context.clock.now += 2 * 60 * 60 * 1000;
  await Promise.all([context.service.createLink(value, {}, []), context.service.createLink(value, {}, [])]);
  assert.equal(refreshes(), 2);
});

void test('a refreshed pair that can’t be saved is kept for this session, not lost', { skip: process.platform === 'win32' }, async () => {
  const context = setup();
  await signIn(context);
  const value = await snapshot();
  context.clock.now += 2 * 60 * 60 * 1000;
  // The folder can't be written now: the refreshed pair can't be saved.
  fs.chmodSync(context.dir, 0o500);
  try {
    await assert.rejects(context.service.createLink(value, {}, []), /Could not save the shared links/);
    // The key couldn't be saved: the new link was deleted again with its delete token.
    assert.equal(context.worker.links.size, 0);
    assert.equal(context.worker.deleted.at(-1)?.by, 'token');
    // The refresh token was spent; the new pair still works, without another refresh.
    const refreshes = context.worker.requests.filter((request) => request.url.endsWith('/api/auth/refresh')).length;
    assert.equal(refreshes, 1);
    assert.deepEqual(await context.service.status(), { signedIn: true, login: 'octo' });
  } finally {
    fs.chmodSync(context.dir, 0o700);
  }
  await context.service.createLink(value, {}, []);
  assert.equal(context.worker.requests.filter((request) => request.url.endsWith('/api/auth/refresh')).length, 1, 'the kept pair is used');
});

void test('refused again after a refresh: the session is forgotten and the dialog reads signed out', async () => {
  const context = setup();
  await signIn(context);
  context.worker.access.clear();
  context.worker.failCreate(401);
  await assert.rejects(context.service.createLink(await snapshot(), {}, []), /Sign in to gnosis.to again/);
  assert.deepEqual(await context.service.status(), { signedIn: false, login: null });
});

void test('a sign-in that can’t be saved is not kept in memory: still signed out', { skip: process.platform === 'win32' }, async () => {
  const context = setup();
  fs.chmodSync(context.dir, 0o500);
  try {
    await assert.rejects(signIn(context), /Could not save/);
    assert.deepEqual(await context.service.status(), { signedIn: false, login: null });
  } finally {
    fs.chmodSync(context.dir, 0o700);
  }
});

void test('Delete can delete the PR comment that posted the link too; if only that fails, the link stays deleted', async () => {
  const deletedComments: unknown[] = [];
  let failComment = false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-'));
  const linksFile = path.join(dir, 'share-links.enc');
  const worker = fakeWorker();
  // A new service per step reads the list again, after the test wrote a comment into it.
  const service = () =>
    createShareService({
      client: createShareClient({ origin: ORIGIN, fetch: worker.fetch }),
      linkOrigin: ORIGIN,
      encryption,
      sessionFile: path.join(dir, 'share-session.enc'),
      linksFile,
      version: '9.9.9',
      now: () => worker.clock.now,
      wait: (ms) => {
        worker.clock.now += ms;
        return Promise.resolve();
      },
      deleteComment: (comment) => {
        if (failComment) return Promise.reject(new Error('GitHub said no'));
        deletedComments.push(comment);
        return Promise.resolve();
      },
    });
  const first = service();
  await first.completeSignIn((await first.beginSignIn()).id);
  const value = await snapshot();
  // A link with the comment that posted it, as the PR comment option records it.
  const withComment = async () => {
    const made = await service().createLink(value, {}, ['klang/engine']);
    const list = JSON.parse(encryption.decrypt(fs.readFileSync(linksFile))) as StoredShareLink[];
    fs.writeFileSync(linksFile, encryption.encrypt(JSON.stringify(list.map((link) => (link.id === made.id ? { ...link, comment: { repo: 'klang/engine', pr: 120, id: 77 } } : link)))));
    return made.id;
  };

  const kept = await withComment();
  assert.equal((await service().listLinks()).rows.find((row) => row.id === kept)?.hasComment, true);
  assert.deepEqual(await service().deleteLink(kept), {}, 'not asked: the comment stays');
  assert.deepEqual(deletedComments, []);

  const failing = await withComment();
  failComment = true;
  assert.match((await service().deleteLink(failing, { deleteComment: true })).commentError ?? '', /link was deleted, but the PR comment couldn’t be/);
  assert.equal(worker.links.has(failing), false, 'the link is deleted all the same');
  failComment = false;

  const both = await withComment();
  assert.deepEqual(await service().deleteLink(both, { deleteComment: true }), {});
  assert.deepEqual(deletedComments, [{ repo: 'klang/engine', pr: 120, id: 77 }]);
});

void test('Copy link copies in the main process; the renderer never gets a key', async () => {
  const copied: string[] = [];
  const worker = fakeWorker();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-'));
  const service = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: worker.fetch }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(dir, 'share-session.enc'),
    linksFile: path.join(dir, 'share-links.enc'),
    version: '9.9.9',
    now: () => worker.clock.now,
    wait: (ms) => {
      worker.clock.now += ms;
      return Promise.resolve();
    },
    copyText: (text) => copied.push(text),
  });
  await service.completeSignIn((await service.beginSignIn()).id);
  const made = await service.createLink(await snapshot(), {}, []);
  await service.copyLink(made.id);
  assert.deepEqual(copied, [made.url]);
  await assert.rejects(service.copyLink('X00000000000000000000A'), /not on this device/);
});

void test('Delete falls back to the delete token when the session is refused, lapsed or doesn’t find the link', async () => {
  const context = setup();
  await signIn(context);
  const value = await snapshot();
  // The session lapsed and can't be refreshed: the delete token still deletes it.
  const lapsed = await context.service.createLink(value, {}, []);
  context.worker.revokeAll();
  context.clock.now += 2 * 60 * 60 * 1000;
  await context.service.deleteLink(lapsed.id);
  assert.deepEqual(context.worker.deleted.at(-1), { id: lapsed.id, by: 'token' });
  assert.deepEqual(await context.service.storedLinks(), []);
});

void test('a list of links the keychain can’t open: gnosis.to’s links still list and delete, and the list says why', async () => {
  const context = setup();
  await signIn(context);
  const made = await context.service.createLink(await snapshot(), {}, []);
  // A fresh service, so nothing is cached, over a links file it can't read.
  fs.writeFileSync(path.join(context.dir, 'share-links.enc'), 'not something the keychain wrote');
  const fresh = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: context.worker.fetch }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(context.dir, 'share-session.enc'),
    linksFile: path.join(context.dir, 'share-links.enc'),
    version: '9.9.9',
    now: () => context.clock.now,
  });
  const list = await fresh.listLinks();
  assert.match(list.localError ?? '', /Could not unlock/);
  assert.deepEqual(list.rows.map((row) => [row.id, row.hasKey]), [[made.id, false]]);
  assert.deepEqual(await fresh.deleteLink(made.id), {});
  assert.equal(context.worker.links.has(made.id), false);
  assert.equal(fs.readFileSync(path.join(context.dir, 'share-links.enc'), 'utf8'), 'not something the keychain wrote', 'the unreadable file is left alone');
});

void test('a link of this account that gnosis.to doesn’t list is marked, never forgotten; views must be a count', async () => {
  const context = setup();
  await signIn(context);
  const made = await context.service.createLink(await snapshot(), {}, []);
  assert.equal((await context.service.storedLinks())[0].owner, 1001);
  context.worker.links.delete(made.id);
  // Just made: it may not be listed yet, so it isn't flagged.
  assert.equal((await context.service.listLinks()).rows[0].notFound, undefined);
  context.clock.now += 11 * 60 * 1000;
  const row = (await context.service.listLinks()).rows[0];
  assert.deepEqual([row.id, row.notFound, row.hasKey], [made.id, true, true]);
  assert.equal((await context.service.storedLinks()).length, 1, 'the key is kept');

  // A listed link kept without an owner gets this account's.
  const unowned = await context.service.createLink(await snapshot(), {}, []);
  const file = path.join(context.dir, 'share-links.enc');
  const list = JSON.parse(encryption.decrypt(fs.readFileSync(file))) as StoredShareLink[];
  fs.writeFileSync(file, encryption.encrypt(JSON.stringify(list.map(({ owner: _owner, ...link }) => link))));
  const fresh = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: context.worker.fetch }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(context.dir, 'share-session.enc'),
    linksFile: file,
    version: '9.9.9',
    now: () => context.clock.now,
  });
  await fresh.listLinks();
  const owners = new Map((await fresh.storedLinks()).map((link) => [link.id, link.owner]));
  assert.equal(owners.get(unowned.id), 1001);
  assert.equal(owners.get(made.id), undefined, 'not listed: no owner is guessed');

  const client = createShareClient({
    origin: ORIGIN,
    fetch: () => Promise.resolve(Response.json({ links: [1, -1, 2.5, '3', null].map((views, i) => ({ id: `V${String(i).padStart(21, '0')}`, views })) })),
  });
  assert.deepEqual((await client.listLinks('t')).map((link) => link.views), [1, null, null, null, null]);
});

void test('Delete falls back to the delete token when gnosis.to refuses the owner (403) or doesn’t find the link (404)', async () => {
  for (const status of [403, 404] as const) {
    const context = setup();
    await signIn(context);
    const made = await context.service.createLink(await snapshot(), {}, []);
    context.worker.refuseOwner(status);
    await context.service.deleteLink(made.id);
    assert.deepEqual(context.worker.deleted.at(-1), { id: made.id, by: 'token' }, String(status));
    assert.equal(context.worker.links.has(made.id), false);
    assert.deepEqual(await context.service.storedLinks(), []);
  }
});

void test('the PR comment holds the full link and one muted line; the option warns by the repository’s privacy', () => {
  const url = `https://gnosis.to/e/L000000000000000000001#key=${'k'.repeat(43)}`;
  const body = shareCommentBody(url);
  assert.ok(body.includes(url), 'the full link, key included');
  assert.match(body, /<sub>[^<]*Gnosis[^<]*<\/sub>/, 'one muted line naming Gnosis');
  assert.equal(body.split('\n').filter(Boolean).length, 2);
  assert.equal(/\p{Extended_Pictographic}/u.test(body), false, 'no emoji');
  assert.equal(shareCommentHint(true).confirm, false, 'private: a hint');
  assert.equal(shareCommentHint(false).confirm, true, 'public: a confirmation');
  assert.match(shareCommentHint(false).text, /public/);
  assert.equal(shareCommentHint(null).confirm, true, 'unknown: treated as public');
  assert.deepEqual(prOfUrl('https://github.com/klang/engine/pull/120'), { repo: 'klang/engine', number: 120 });
  assert.equal(prOfUrl('https://github.com/klang/engine/issues/120'), null);
  assert.deepEqual(prOfUrl('https://github.com/klang/engine/pull/120/files?w=1#diff-1'), { repo: 'klang/engine', number: 120 });
  assert.equal(prOfUrl('https://github.com/klang/engine/pull/120x'), null);
});

void test('posting a made link as a PR comment sends the full link and keeps the comment id with it', async () => {
  let lookupFails = false;
  const posts: { prUrl: string; body: string }[] = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-'));
  const worker = fakeWorker();
  const service = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: worker.fetch }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(dir, 'share-session.enc'),
    linksFile: path.join(dir, 'share-links.enc'),
    version: '9.9.9',
    now: () => worker.clock.now,
    wait: (ms) => {
      worker.clock.now += ms;
      return Promise.resolve();
    },
    postComment: (prUrl, body) => {
      posts.push({ prUrl, body });
      return Promise.resolve({ commentId: 77 });
    },
    // The PR already has a comment with the second link (a post whose answer was lost).
    findComment: (_prUrl, needle) => (lookupFails ? Promise.reject(new Error('GitHub is down')) : Promise.resolve(needle.includes(lost.id) ? 88 : undefined)),
  });
  await service.completeSignIn((await service.beginSignIn()).id);
  const made = await service.createLink(await snapshot(), {}, ['klang/engine']);
  const lost = await service.createLink(await snapshot(), {}, ['klang/engine']);
  // Only links this device made, so never before the upload was confirmed; only GitHub PRs.
  await assert.rejects(service.postLinkComment('X00000000000000000000A', 'https://github.com/klang/engine/pull/120'), /not on this device/);
  await assert.rejects(service.postLinkComment(made.id, 'https://example.com/pull/1'), /not of a GitHub PR/);
  assert.equal(posts.length, 0);
  assert.deepEqual(await service.postLinkComment(made.id, 'https://github.com/klang/engine/pull/120'), { commentId: 77 });
  assert.equal(posts.length, 1);
  assert.ok(posts[0].body.includes(made.url), 'the full link');
  assert.deepEqual((await service.storedLinks()).find((link) => link.id === made.id)?.comment, { repo: 'klang/engine', pr: 120, id: 77 });
  assert.equal((await service.listLinks()).rows.find((row) => row.id === made.id)?.hasComment, true);
  // Posted already: never twice.
  assert.deepEqual(await service.postLinkComment(made.id, 'https://github.com/klang/engine/pull/120'), { commentId: 77 });
  assert.equal(posts.length, 1);
  // Another repository's PR is refused.
  await assert.rejects(service.postLinkComment(made.id, 'https://github.com/other/repo/pull/1'), /not of this PR’s repository/);
  // A retry adopts the comment that a lost answer had posted, rather than posting again.
  assert.deepEqual(await service.postLinkComment(lost.id, 'https://github.com/klang/engine/pull/120', { retry: true }), { commentId: 88 });
  assert.equal(posts.length, 1);
  // Repository names compare without case.
  const cased = await service.createLink(await snapshot(), {}, ['Klang/Engine']);
  await service.postLinkComment(cased.id, 'https://github.com/klang/engine/pull/120');
  assert.equal(posts.length, 2);
  // A retry whose check fails posts nothing.
  lookupFails = true;
  const unsure = await service.createLink(await snapshot(), {}, ['klang/engine']);
  await assert.rejects(service.postLinkComment(unsure.id, 'https://github.com/klang/engine/pull/120', { retry: true }), /Couldn’t check whether the comment was already posted/);
  assert.equal(posts.length, 2);
});

void test('a posted comment whose id can’t be kept says so, rather than failing quietly', { skip: process.platform === 'win32' }, async () => {
  const worker = fakeWorker();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-'));
  const service = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: worker.fetch }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(dir, 'share-session.enc'),
    linksFile: path.join(dir, 'share-links.enc'),
    version: '9.9.9',
    now: () => worker.clock.now,
    wait: (ms) => {
      worker.clock.now += ms;
      return Promise.resolve();
    },
    postComment: () => Promise.resolve({ commentId: 77 }),
  });
  await service.completeSignIn((await service.beginSignIn()).id);
  const made = await service.createLink(await snapshot(), {}, ['klang/engine']);
  fs.chmodSync(dir, 0o500);
  try {
    await assert.rejects(service.postLinkComment(made.id, 'https://github.com/klang/engine/pull/120'), /comment was posted, but Gnosis couldn’t keep its id/);
  } finally {
    fs.chmodSync(dir, 0o700);
  }
});

void test('Attach to PR writes the summary with this device’s link and key, and remembers the artifact for the PR', async () => {
  const worker = fakeWorker();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-'));
  const writes: { prUrl: string; body: string; explained: { headSha: string }; allowOlder?: boolean; known?: boolean }[] = [];
  const deletedArtifacts: { repo: string; pr: number; number: number }[] = [];
  let answer: 'ok' | 'unavailable' = 'ok';
  const service = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: worker.fetch }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(dir, 'share-session.enc'),
    linksFile: path.join(dir, 'share-links.enc'),
    version: '9.9.9',
    now: () => worker.clock.now,
    wait: (ms) => {
      worker.clock.now += ms;
      return Promise.resolve();
    },
    deleteArtifact: (artifact) => {
      deletedArtifacts.push(artifact);
      return Promise.resolve();
    },
    publishArtifact: (input) => {
      writes.push(input);
      if (answer === 'unavailable') return Promise.resolve({ ok: false, code: 'unavailable', message: 'Turn on the preview.' });
      return Promise.resolve({ ok: true, created: !input.known, number: 3, url: 'https://github.com/klang/engine/pull/121/artifacts/3', headSha: input.explained.headSha, attachedAt: 5 });
    },
  });
  await service.completeSignIn((await service.beginSignIn()).id);
  // One PR of the fixture, at a full commit: what Attach to PR accepts.
  const head = 'a'.repeat(40);
  const base = exportFixtureReview();
  const single = await buildExplanationSnapshot(
    { ...base, headSha: head, snapshot: base.snapshot && { ...base.snapshot, subject: { ...base.snapshot.subject, kind: 'pr', members: [] } } },
    { code: 'none', gnosisVersion: 'renderer', now: new Date('2026-11-20T12:00:00Z') },
    renderers
  );
  const prUrl = 'https://github.com/klang/engine/pull/121';
  const made = await service.createLink(single, {}, ['klang/engine']);
  assert.equal(await service.attachedArtifact(prUrl), null);
  // A stack, another PR, or a link this device doesn't have are refused before GitHub is asked.
  await assert.rejects(service.attachArtifact(made.id, prUrl, await snapshot(), {}), /one PR/);
  await assert.rejects(service.attachArtifact(made.id, 'https://github.com/klang/engine/pull/7', single, {}), /one PR/);
  await assert.rejects(service.attachArtifact('X00000000000000000000A', prUrl, single, {}), /not on this device/);
  assert.equal(writes.length, 0);
  const result = await service.attachArtifact(made.id, prUrl, single, { stats: { files: 2, additions: 12, deletions: 2 }, allowOlder: 'yes', model: 'Claude Opus' });
  assert.equal(result.ok, true);
  assert.equal(writes.length, 1);
  assert.ok(writes[0].body.includes(made.url), 'the full link, key included');
  assert.match(writes[0].body, /2 files changed, \+12 −2/);
  assert.equal(writes[0].explained.headSha, head);
  assert.equal(writes[0].allowOlder, false, 'only a real true allows the older commit');
  assert.equal(writes[0].known, false, 'no artifact known on this PR yet');
  assert.match(writes[0].body, /Written with Claude Opus/);
  assert.deepEqual(await service.attachedArtifact(prUrl), { number: 3, url: 'https://github.com/klang/engine/pull/121/artifacts/3', headSha: head, attachedAt: 5 });
  // An update with a new link: GitHub is told the artifact is known, and the memory moves to the new link.
  const again = await service.createLink(single, {}, ['klang/engine']);
  await service.attachArtifact(again.id, prUrl, single, {});
  assert.equal(writes[1].known, true);
  const rows = (await service.listLinks()).rows;
  assert.equal(rows.find((row) => row.id === made.id)?.hasArtifact, undefined);
  assert.equal(rows.find((row) => row.id === again.id)?.hasArtifact, true);
  // A failure is an answer, and the link stays.
  answer = 'unavailable';
  const refused = await service.attachArtifact(again.id, prUrl, single, {});
  assert.deepEqual(refused, { ok: false, code: 'unavailable', message: 'Turn on the preview.' });
  assert.ok((await service.storedLinks()).some((link) => link.id === again.id));
});

void test('deleting a link with an attached PR artifact: delete it too, or keep it and its memory', async () => {
  const worker = fakeWorker();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-'));
  const deletedArtifacts: { repo: string; pr: number; number: number }[] = [];
  let deleteFails = false;
  const service = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: worker.fetch }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(dir, 'share-session.enc'),
    linksFile: path.join(dir, 'share-links.enc'),
    version: '9.9.9',
    now: () => worker.clock.now,
    wait: (ms) => {
      worker.clock.now += ms;
      return Promise.resolve();
    },
    publishArtifact: (input) => Promise.resolve({ ok: true, created: !input.known, number: 9, url: 'https://github.com/klang/engine/pull/121/artifacts/9', headSha: input.explained.headSha, attachedAt: 5 }),
    deleteArtifact: (artifact) => {
      if (deleteFails) return Promise.reject(new Error('GitHub is down'));
      deletedArtifacts.push(artifact);
      return Promise.resolve();
    },
  });
  await service.completeSignIn((await service.beginSignIn()).id);
  const base = exportFixtureReview();
  const single = await buildExplanationSnapshot(
    { ...base, headSha: 'a'.repeat(40), snapshot: base.snapshot && { ...base.snapshot, subject: { ...base.snapshot.subject, kind: 'pr', members: [] } } },
    { code: 'none', gnosisVersion: 'renderer', now: new Date('2026-11-20T12:00:00Z') },
    renderers
  );
  const prUrl = 'https://github.com/klang/engine/pull/121';
  // Kept: the link goes, the artifact stays, and the dialog can still offer Update.
  const kept = await service.createLink(single, {}, ['klang/engine']);
  await service.attachArtifact(kept.id, prUrl, single, {});
  assert.deepEqual(await service.deleteLink(kept.id, { deleteArtifact: false }), {});
  assert.deepEqual(deletedArtifacts, []);
  assert.equal((await service.attachedArtifact(prUrl))?.number, 9, 'remembered after the link is gone');
  // Deleted too: by number, and forgotten.
  const gone = await service.createLink(single, {}, ['klang/engine']);
  await service.attachArtifact(gone.id, prUrl, single, {});
  assert.deepEqual(await service.deleteLink(gone.id, { deleteArtifact: true }), {});
  assert.deepEqual(deletedArtifacts, [{ repo: 'klang/engine', pr: 121, number: 9 }]);
  assert.equal(await service.attachedArtifact(prUrl), null);
  // A failed artifact delete keeps the link deleted and says so; the artifact is still remembered.
  const failing = await service.createLink(single, {}, ['klang/engine']);
  await service.attachArtifact(failing.id, prUrl, single, {});
  deleteFails = true;
  const answer = await service.deleteLink(failing.id, { deleteArtifact: true });
  assert.match(answer.artifactError ?? '', /artifact/);
  assert.equal(worker.links.has(failing.id), false);
  assert.equal((await service.attachedArtifact(prUrl))?.number, 9);
});

void test('an attached-artifacts list the keychain can’t open is set aside, and attaching works again', async () => {
  const worker = fakeWorker();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-share-'));
  const service = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: worker.fetch }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(dir, 'share-session.enc'),
    linksFile: path.join(dir, 'share-links.enc'),
    version: '9.9.9',
    now: () => worker.clock.now,
    wait: (ms) => {
      worker.clock.now += ms;
      return Promise.resolve();
    },
    publishArtifact: (input) => Promise.resolve({ ok: true, created: !input.known, number: 4, url: 'https://github.com/klang/engine/pull/121/artifacts/4', headSha: input.explained.headSha, attachedAt: 5 }),
  });
  await service.completeSignIn((await service.beginSignIn()).id);
  fs.writeFileSync(path.join(dir, 'share-links-artifacts.enc'), 'not something the keychain made');
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (text: string) => warnings.push(text);
  try {
    const prUrl = 'https://github.com/klang/engine/pull/121';
    assert.equal(await service.attachedArtifact(prUrl), null);
    assert.ok(warnings.some((text) => text.includes('setting it aside')), 'logged');
    assert.ok(fs.readdirSync(dir).some((name) => name.startsWith('share-links-artifacts.enc.unreadable-')), 'set aside, not deleted');
    const base = exportFixtureReview();
    const single = await buildExplanationSnapshot(
      { ...base, headSha: 'a'.repeat(40), snapshot: base.snapshot && { ...base.snapshot, subject: { ...base.snapshot.subject, kind: 'pr', members: [] } } },
      { code: 'none', gnosisVersion: 'renderer', now: new Date('2026-11-20T12:00:00Z') },
      renderers
    );
    const made = await service.createLink(single, {}, ['klang/engine']);
    assert.equal((await service.attachArtifact(made.id, prUrl, single, {})).ok, true);
    assert.equal((await service.attachedArtifact(prUrl))?.number, 4, 'remembered in a new list');
  } finally {
    console.warn = warn;
  }
});

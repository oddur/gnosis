import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildExplanationSnapshot, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import { readerTemplate } from '../lib/explanation-export-html';
import { createShareClient } from '../lib/share-client';
import { registerExplanationExport } from '../src/explanation-export';
import { createShareService } from '../src/share-service';
import { createUsageTracker, type UsageEvent } from '../src/usage-events';
import { exportFixtureReview } from './fixtures/explanation-export';

/**
 * Anonymous usage events for sharing and export (src/usage-events.ts): each fires with its props while analytics is
 * on, nothing is sent while it is off, and no event carries a link id, URL, title, PR or repository.
 */
const ORIGIN = 'https://share.test';
const PR_URL = 'https://github.com/klang/engine/pull/120';
const renderers: SnapshotRenderers = {
  mermaid: () => Promise.resolve('<svg viewBox="0 0 10 10"></svg>'),
  theme: () => 'gnosis-github-dark',
  diff: (file) => Promise.resolve(file.hunks.map(() => '<pre data-diff=""><code></code></pre>')),
};
const snapshot = () => buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: 'renderer', now: new Date('2026-11-20T12:00:00Z') }, renderers);
const encryption = {
  available: () => true,
  encrypt: (text: string) => Buffer.from(Buffer.from(text, 'utf8').toString('base64').split('').reverse().join(''), 'utf8'),
  decrypt: (data: Buffer) => Buffer.from(data.toString('utf8').split('').reverse().join(''), 'base64').toString('utf8'),
};

/** gnosis.to's API, as little of it as the events need: sign-in (both flows), create and delete. */
function fakeGnosisTo() {
  let next = 0;
  const live = new Set<string>();
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  const session = () => ({
    accessToken: `access-${++next}`,
    refreshToken: `refresh-${next}`,
    accessTokenExpiresAt: new Date(Date.UTC(2026, 11, 12, 13)).toISOString(),
    account: { id: 1001, login: 'octo' },
  });
  const fetcher: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const route = `${init?.method ?? 'GET'} ${url.pathname}`;
    if (route === 'POST /api/auth/device')
      return Promise.resolve(json({ deviceCode: 'device-1', userCode: 'WXYZ-1', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 5 }));
    if (route === 'POST /api/auth/device/token') return Promise.resolve(json({ status: 'signed_in', ...session() }));
    if (route === 'GET /api/auth/methods') return Promise.resolve(json({ web: true }));
    if (route === 'POST /api/auth/web/exchange') return Promise.resolve(json({ status: 'signed_in', ...session() }));
    if (route === 'POST /api/links') {
      const { expiresInDays } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { expiresInDays: number | null };
      const id = `L${String(++next).padStart(21, '0')}`;
      live.add(id);
      return Promise.resolve(
        json({ id, version: 1, deleteToken: 'd'.repeat(43), expiresAt: expiresInDays ? new Date(Date.UTC(2026, 11, 19)).toISOString() : null }, 201)
      );
    }
    // A link it no longer has is `not_found`, as the Worker answers.
    if (/^DELETE \/api\/links\/\w+$/.test(route))
      return Promise.resolve(live.delete(url.pathname.split('/').at(-1) ?? '') ? new Response(null, { status: 204 }) : json({ error: 'not_found', message: 'x' }, 404));
    return Promise.resolve(json({ error: 'not_found', message: 'x' }, 404));
  };
  return fetcher;
}

function setup(t: TestContext, analytics: { on: boolean }, options: { commentDeleteFails?: boolean } = {}) {
  const sent: { name: string; props?: Record<string, unknown> }[] = [];
  const track = createUsageTracker(
    () => analytics.on,
    (name, props) => {
      sent.push({ name, props });
      return Promise.resolve();
    }
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const opened: string[] = [];
  const clock = { now: Date.UTC(2026, 11, 12, 12) };
  const service = createShareService({
    client: createShareClient({ origin: ORIGIN, fetch: fakeGnosisTo() }),
    linkOrigin: ORIGIN,
    encryption,
    sessionFile: path.join(dir, 'share-session.enc'),
    linksFile: path.join(dir, 'share-links.enc'),
    version: '9.9.9',
    now: () => clock.now,
    wait: (ms) => {
      clock.now += ms;
      return Promise.resolve();
    },
    openBrowser: (url) => {
      opened.push(url);
      return Promise.resolve();
    },
    postComment: () => Promise.resolve({ commentId: 77 }),
    deleteComment: () => (options.commentDeleteFails ? Promise.reject(new Error('GitHub said no')) : Promise.resolve()),
    track,
  });
  return { sent, track, service, opened, dir };
}

/** Signs in both ways, makes links, posts a comment, deletes and exports: every event once or more. */
async function useSharing(context: ReturnType<typeof setup>) {
  const { service } = context;
  await service.completeSignIn((await service.beginSignIn()).id);
  const web = await service.beginWebSignIn();
  const state = new URL(context.opened.at(-1) ?? '').searchParams.get('state') ?? '';
  assert.ok(service.receiveWebSignIn({ code: 'c'.repeat(43), state }));
  await service.completeWebSignIn(web.id);

  const value = await snapshot();
  const week = await service.createLink(value, { expiresInDays: 7, preview: { title: 'Queue limits' }, comment: true }, ['klang/engine']);
  const forever = await service.createLink(value, { expiresInDays: null, preview: null }, ['klang/engine']);
  await service.postLinkComment(week.id, PR_URL);
  await service.deleteLink(week.id, { deleteComment: true });
  await service.deleteLink(forever.id);

  // Export as HTML, plain and encrypted, through its IPC handler.
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
  fs.writeFileSync(path.join(context.dir, 'explanation-reader.html'), readerTemplate('/* reader */', '/* styles */'));
  let n = 0;
  registerExplanationExport({
    ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler) } as never,
    dialog: { showSaveDialog: () => Promise.resolve({ canceled: false, filePath: path.join(context.dir, `out-${++n}.html`) }) } as never,
    windowOf: () => null,
    readerDir: context.dir,
    version: '9.9.9',
    isPrivateRepo: () => Promise.resolve(true),
    kdfIterations: 1000,
    track: context.track,
  });
  const exportHtml = handlers.get('export-explanation-html');
  assert.ok(exportHtml);
  await exportHtml({ sender: {} }, value);
  await exportHtml({ sender: {} }, value, { passphrase: 'orbit maple sincere unwind gravy tadpole' });
  return { title: value.meta.title, ids: [week.id, forever.id], urls: [week.url, forever.url] };
}

void test('with analytics on, each sharing and export action sends its event with its props', async (t) => {
  const context = setup(t, { on: true });
  await useSharing(context);
  assert.deepEqual(context.sent, [
    { name: 'share_signin', props: { method: 'code' } },
    { name: 'share_signin', props: { method: 'browser' } },
    { name: 'share_link_created', props: { expiry: 7, preview: true, commentRequested: true } },
    { name: 'share_link_created', props: { expiry: 'never', preview: false, commentRequested: false } },
    { name: 'share_comment_posted', props: undefined },
    { name: 'share_link_deleted', props: { withComment: true } },
    { name: 'share_link_deleted', props: { withComment: false } },
    { name: 'export_html', props: { encrypted: false } },
    { name: 'export_html', props: { encrypted: true } },
  ]);
});

void test('no event carries a link id, URL, title, PR or repository', async (t) => {
  const context = setup(t, { on: true });
  const { title, ids, urls } = await useSharing(context);
  const text = JSON.stringify(context.sent);
  for (const secret of [title, ...ids, ...urls, ORIGIN, 'klang', 'engine', 'github.com', 'Queue limits', 'octo'])
    assert.ok(!text.includes(secret), `an event carries ${secret}`);
  for (const event of context.sent)
    for (const value of Object.values(event.props ?? {})) assert.ok(['boolean', 'number'].includes(typeof value) || ['code', 'browser', 'never'].includes(String(value)));
});

void test('share_link_deleted counts only a real delete, and withComment only a comment that was deleted', async (t) => {
  const context = setup(t, { on: true }, { commentDeleteFails: true });
  const { service } = context;
  await service.completeSignIn((await service.beginSignIn()).id);
  const link = await service.createLink(await snapshot(), {}, ['klang/engine']);
  await service.postLinkComment(link.id, PR_URL);
  context.sent.length = 0;
  // The comment can't be deleted: the link is, so the event goes without the comment.
  assert.ok((await service.deleteLink(link.id, { deleteComment: true })).commentError);
  assert.deepEqual(context.sent, [{ name: 'share_link_deleted', props: { withComment: false } }]);
  // gnosis.to no longer has it: nothing more is sent.
  await service.deleteLink(link.id);
  assert.equal(context.sent.length, 1);
});

void test('with analytics off, nothing is sent, and the preference is read at each event', async (t) => {
  const analytics = { on: false };
  const context = setup(t, analytics);
  await useSharing(context);
  assert.deepEqual(context.sent, []);
  // Turned on later: the next event goes.
  analytics.on = true;
  context.track({ name: 'share_comment_posted' });
  assert.deepEqual(context.sent, [{ name: 'share_comment_posted', props: undefined }]);
});

void test('a send that fails, or a preference that can’t be read, never reaches the caller', () => {
  const events: UsageEvent[] = [{ name: 'export_html', props: { encrypted: false } }];
  const rejecting = createUsageTracker(
    () => true,
    () => Promise.reject(new Error('offline'))
  );
  const throwing = createUsageTracker(
    () => {
      throw new Error('preferences unreadable');
    },
    () => assert.fail('nothing is sent')
  );
  for (const event of events) {
    assert.doesNotThrow(() => rejecting(event));
    assert.doesNotThrow(() => throwing(event));
  }
});

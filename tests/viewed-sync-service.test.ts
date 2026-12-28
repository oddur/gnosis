import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import type { Octokit } from '@octokit/rest';
import { createViewedSyncGitHub, createViewedSyncService, viewedSyncName, type ViewedSyncGitHub } from '../src/viewed-sync-service';
import type { StateStorage, RowPatch } from '../src/app-data-store';
import { isViewedAccessError } from '../lib/viewed-sync';
import type { GitHubViewedState, ViewedPull, ViewedReport, ViewedSyncStatus, ViewedWrite } from '../lib/viewed-sync';
import { drain } from './fake-timers';

const URL = 'https://github.com/o/r/pull/7';
const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

/** Moves the fake clock forward `ms`, in steps, running every timer and the promises after it. */
async function advance(ms: number, stepMs = 100) {
  await drain();
  for (let left = ms; left > 0; left -= stepMs) {
    mock.timers.tick(Math.min(stepMs, left));
    await drain();
  }
}

function memoryStorage() {
  const states = new Map<string, unknown>();
  const storage: StateStorage = {
    read: (name) => structuredClone(states.get(name)),
    take: (name) => states.get(name),
    write: (name, value) => void states.set(name, value),
    patch(name: string, change: RowPatch) {
      const state = (states.get(name) as { entries: Record<string, unknown> } | undefined) ?? { entries: {} };
      for (const [id, value] of Object.entries(change.put ?? {})) state.entries[id] = structuredClone(value);
      for (const id of change.remove ?? []) Reflect.deleteProperty(state.entries, id);
      states.set(name, state);
    },
    flush: async () => {},
  };
  return { storage, states };
}

/** GitHub's side, in memory: the Viewed states, what was read and written, and failures to inject. */
function fakeGitHub() {
  const fake = {
    head: HEAD,
    states: new Map<string, GitHubViewedState>(),
    reads: 0,
    heads: 0,
    writes: [] as ViewedWrite[][],
    failRead: undefined as unknown,
    failWrite: undefined as unknown,
    refuse: undefined as ((path: string) => unknown) | undefined,
    client: undefined as unknown as ViewedSyncGitHub,
  };
  fake.client = {
    read: async () => {
      fake.reads++;
      if (fake.failRead) throw fake.failRead as Error;
      return { id: 'PR_7', headSha: fake.head, files: new Map(fake.states) };
    },
    head: async () => {
      fake.heads++;
      return fake.head;
    },
    write: async (id, batch) => {
      assert.equal(id, 'PR_7');
      assert.ok(batch.length <= 40, 'at most 40 writes per request');
      fake.writes.push([...batch]);
      if (fake.failWrite) throw fake.failWrite as Error;
      const accepted: string[] = [];
      const refused: { path: string; error: unknown }[] = [];
      for (const write of batch) {
        const error = fake.refuse?.(write.path);
        if (error) refused.push({ path: write.path, error });
        else {
          fake.states.set(write.path, write.viewed ? 'VIEWED' : 'UNVIEWED');
          accepted.push(write.path);
        }
      }
      return { accepted, refused };
    },
  };
  return fake;
}

function setup(
  options: { enabled?: () => boolean; storage?: ReturnType<typeof memoryStorage>; viewer?: () => string | null; now?: () => number } = {}
) {
  const github = fakeGitHub();
  const memory = options.storage ?? memoryStorage();
  const pulls: ViewedPull[] = [];
  const statuses: ViewedSyncStatus[] = [];
  const service = createViewedSyncService({
    github: () => github.client,
    viewer: options.viewer ?? (() => 'Reader'),
    storage: memory.storage,
    enabled: options.enabled ?? (() => true),
    pull: (value) => pulls.push(value),
    status: (value) => statuses.push(value),
    ...(options.now ? { now: options.now } : {}),
  });
  return { github, memory, pulls, statuses, service };
}

const key = (path: string, change = 'c1') => JSON.stringify([URL, path, change]);
function report(files: Record<string, boolean>, view = false, headSha = HEAD, change = 'c1'): ViewedReport {
  return {
    url: URL,
    baseSha: BASE,
    headSha,
    view,
    files: Object.entries(files).map(([path, viewed]) => ({ path, key: key(path, change), viewed })),
  };
}
const written = (github: ReturnType<typeof fakeGitHub>) => github.writes.flat();

void test('opening a PR reads GitHub, pulls GitHub’s Viewed marks, and writes Gnosis’s after a 1 s debounce', async () => {
  const { github, pulls, service } = setup();
  github.states.set('a.ts', 'VIEWED');
  github.states.set('b.ts', 'UNVIEWED');
  github.states.set('c.ts', 'UNVIEWED');
  service.report(report({ 'a.ts': false, 'b.ts': true, 'c.ts': false }, true));
  await drain();
  assert.equal(github.reads, 1);
  // GitHub's Viewed reaches Gnosis, named by the change it was decided for. Nothing agreed: a Viewed side wins.
  assert.deepEqual(pulls, [{ url: URL, headSha: HEAD, files: [{ path: 'a.ts', key: key('a.ts'), viewed: true }] }]);
  await advance(900);
  assert.equal(github.writes.length, 0, 'the write waits for more changes');
  await advance(100);
  assert.equal(github.heads, 1, 'the head is checked just before writing');
  assert.deepEqual(written(github), [{ path: 'b.ts', viewed: true }]);
  assert.ok(!written(github).some((write) => !write.viewed), 'never an unmark without an agreement');
});

void test('a run of changes within 1 s is one write; 95 files go out as 40, 40 and 15', async () => {
  const { github, service } = setup();
  const files = Object.fromEntries(Array.from({ length: 95 }, (_, i) => [`f${i}.ts`, false]));
  for (const path of Object.keys(files)) github.states.set(path, 'UNVIEWED');
  service.report(report(files, true));
  await drain();
  // The reader marks a folder file by file, each change inside the debounce of the one before.
  for (const path of Object.keys(files)) {
    files[path] = true;
    service.report(report(files));
    await advance(10, 10);
  }
  assert.equal(github.writes.length, 0);
  await advance(1_000);
  assert.deepEqual(github.writes.map((batch) => batch.length), [40, 40, 15]);
  assert.equal(github.heads, 1);
});

void test('reads wait 10 s per 100 files, and a view inside the wait reads once it ends', async () => {
  const { github, service } = setup();
  const files = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`f${i}.ts`, false]));
  service.report(report(files, true));
  await drain();
  assert.equal(github.reads, 1);
  await advance(5_000);
  service.report(report(files, true));
  service.report(report(files, true));
  await drain();
  assert.equal(github.reads, 1, '150 files: at most one read per 20 s');
  await advance(14_900);
  assert.equal(github.reads, 1);
  await advance(100);
  assert.equal(github.reads, 2, 'the views inside the wait made one read when it ended');
  await advance(60_000);
  assert.equal(github.reads, 2, 'no view, no read');
});

void test('a GitHub echo that disagrees with a write is ignored for 30 s', async () => {
  const { github, pulls, service } = setup();
  github.states.set('a.ts', 'UNVIEWED');
  service.report(report({ 'a.ts': true }, true));
  await advance(1_000);
  assert.deepEqual(written(github), [{ path: 'a.ts', viewed: true }]);
  // GitHub answers from before the write.
  github.states.set('a.ts', 'UNVIEWED');
  await advance(10_000);
  service.report(report({ 'a.ts': true }, true));
  await advance(2_000);
  assert.equal(github.reads, 2);
  assert.deepEqual(pulls, [], 'the stale read does not unmark Gnosis');
  assert.equal(github.writes.length, 1, 'nor is it written again');
  // After 30 s, an UNVIEWED read is the user's own change on GitHub after the agreed Viewed.
  await advance(20_000);
  service.report(report({ 'a.ts': true }, true));
  await drain();
  assert.deepEqual(pulls, [{ url: URL, headSha: HEAD, files: [{ path: 'a.ts', key: key('a.ts'), viewed: false }] }]);
});

void test('errors back off from 1 to 5 minutes and never change Gnosis’s marks', async () => {
  const { github, pulls, statuses, service, memory } = setup();
  github.states.set('a.ts', 'UNVIEWED');
  github.states.set('b.ts', 'VIEWED');
  github.failWrite = Object.assign(new Error('Bad gateway'), { status: 502 });
  service.report(report({ 'a.ts': true, 'b.ts': true }, true));
  await advance(1_000);
  assert.equal(github.writes.length, 1);
  const agreedBefore = structuredClone(memory.states.get(viewedSyncName('reader')));
  // Each retry comes exactly when its back-off ends: 1, 2, 4, then 5 minutes at most.
  for (const minutes of [1, 2, 4, 5, 5]) {
    const count: number = github.writes.length;
    await advance(minutes * 60_000 - 1_000, 1_000);
    assert.equal(github.writes.length, count, `no retry before ${minutes} min`);
    await advance(1_000, 1_000);
    assert.equal(github.writes.length, count + 1, `a retry after ${minutes} min`);
  }
  assert.ok(statuses.some((status) => status.backoffUntil !== undefined));
  assert.deepEqual(pulls, [], 'a failed write changes no Gnosis mark');
  assert.deepEqual(memory.states.get(viewedSyncName('reader')), agreedBefore, 'nor the agreement');
  // Recovered: the same write goes through, and the back-off clears.
  github.failWrite = undefined;
  const done = github.writes.length;
  await advance(300_000, 1_000);
  assert.equal(github.writes.length, done + 1);
  assert.equal(github.states.get('a.ts'), 'VIEWED');
  assert.equal(service.status().backoffUntil, undefined);
});

void test('a failed or rate-limited read backs off and changes nothing', async () => {
  const { github, pulls, service } = setup();
  github.states.set('a.ts', 'VIEWED');
  github.failRead = Object.assign(new Error('API rate limit exceeded'), { status: 403 });
  service.report(report({ 'a.ts': false }, true));
  await drain();
  assert.equal(github.reads, 1);
  assert.deepEqual(pulls, []);
  assert.equal(github.writes.length, 0);
  await advance(59_000);
  assert.equal(github.reads, 1);
  github.failRead = undefined;
  await advance(1_100);
  assert.equal(github.reads, 2, 'the read is tried again when the back-off ends');
  assert.equal(pulls.length, 1);
});

void test('without access, writes stop for the repository and the prompt is asked for; marks stay', async () => {
  const { github, pulls, statuses, service } = setup();
  github.states.set('a.ts', 'UNVIEWED');
  github.states.set('b.ts', 'UNVIEWED');
  github.refuse = () => ({ errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] });
  service.report(report({ 'a.ts': true, 'b.ts': false }, true));
  await advance(1_000);
  assert.equal(github.writes.length, 1);
  assert.deepEqual(statuses.at(-1), { needsAccess: ['o/r'] });
  assert.equal(service.status().backoffUntil, undefined, 'a refusal is not retried in a loop');
  service.report(report({ 'a.ts': true, 'b.ts': true }));
  await advance(10 * 60_000, 1_000);
  assert.equal(github.writes.length, 1, 'no more writes for the repository');
  assert.deepEqual(pulls, []);
  // A new sign-in tries again.
  github.refuse = undefined;
  service.accessChanged();
  await advance(1_000);
  assert.deepEqual(statuses.at(-1), { needsAccess: [] });
  assert.equal(github.states.get('a.ts'), 'VIEWED');
  assert.equal(github.states.get('b.ts'), 'VIEWED');
});

void test('the setting off reads and writes nothing', async () => {
  let on = false;
  const { github, pulls, service } = setup({ enabled: () => on });
  github.states.set('a.ts', 'VIEWED');
  service.report(report({ 'a.ts': false, 'b.ts': true }, true));
  await advance(60_000, 1_000);
  assert.equal(github.reads + github.heads + github.writes.length, 0);
  assert.deepEqual(pulls, []);
  on = true;
  service.settingsChanged();
  // The report sent while off is replayed: the renderer does not send an unchanged PR again.
  await advance(1_000);
  assert.equal(github.reads, 1);
  assert.equal(pulls.length, 1);
  // Turned off with a write pending: it is dropped.
  github.states.set('c.ts', 'UNVIEWED');
  service.report(report({ 'a.ts': true, 'b.ts': true, 'c.ts': true }));
  on = false;
  service.settingsChanged();
  const before = github.writes.length;
  await advance(5_000);
  assert.equal(github.writes.length, before);
});

void test('a view at another head than GitHub’s does not sync, and a head that moves before a write stops it', async () => {
  const { github, pulls, service } = setup();
  github.states.set('a.ts', 'VIEWED');
  github.states.set('b.ts', 'UNVIEWED');
  github.head = 'c'.repeat(40);
  service.report(report({ 'a.ts': false, 'b.ts': true }, true));
  await advance(5_000);
  assert.equal(github.reads, 1);
  assert.deepEqual(pulls, [], 'Gnosis shows an older head: nothing pulled');
  assert.equal(github.writes.length, 0, 'nor written');

  // In step after a read, then GitHub moves on while the write waits.
  github.head = HEAD;
  await advance(15_000);
  service.report(report({ 'a.ts': true, 'b.ts': true }, true));
  await drain();
  github.head = 'd'.repeat(40);
  await advance(1_000);
  assert.equal(github.heads, 1);
  assert.equal(github.writes.length, 0, 'the new head may change the file: nothing marked');
});

void test('after a rebase that kept a file’s change, GitHub’s DISMISSED is marked Viewed again; a changed file is not', async () => {
  const { github, service } = setup();
  github.states.set('same.ts', 'VIEWED');
  github.states.set('edited.ts', 'VIEWED');
  service.report(report({ 'same.ts': true, 'edited.ts': true }, true));
  await advance(2_000);
  assert.equal(github.writes.length, 0, 'already agreed');
  // Force push: GitHub dismisses both. Gnosis keeps same.ts's mark (same change), edited.ts has a new change.
  const head = 'e'.repeat(40);
  github.head = head;
  github.states.set('same.ts', 'DISMISSED');
  github.states.set('edited.ts', 'DISMISSED');
  await advance(10_000);
  service.report({
    url: URL,
    baseSha: BASE,
    headSha: head,
    view: true,
    files: [
      { path: 'same.ts', key: key('same.ts'), viewed: true },
      { path: 'edited.ts', key: key('edited.ts', 'c2'), viewed: false },
    ],
  });
  await advance(1_000);
  assert.deepEqual(written(github), [{ path: 'same.ts', viewed: true }]);
});

void test('a Gnosis unmark after an agreed Viewed unmarks GitHub; agreements survive a restart', async () => {
  const memory = memoryStorage();
  const first = setup({ storage: memory });
  first.github.states.set('a.ts', 'VIEWED');
  first.service.report(report({ 'a.ts': true }, true));
  await advance(1_000);
  first.service.dispose();

  const second = setup({ storage: memory });
  second.github.states.set('a.ts', 'VIEWED');
  second.service.report(report({ 'a.ts': false }, true));
  await advance(1_000);
  assert.deepEqual(written(second.github), [{ path: 'a.ts', viewed: false }]);
  assert.deepEqual(second.pulls, []);
});

void test('reports sent before the login is known sync once it is', async () => {
  let login: string | null = null;
  const { github, pulls, service } = setup({ viewer: () => login });
  github.states.set('a.ts', 'VIEWED');
  service.report(report({ 'a.ts': false }, true));
  await advance(5_000);
  assert.equal(github.reads, 0);
  login = 'Reader';
  service.settingsChanged();
  await drain();
  assert.equal(github.reads, 1);
  assert.deepEqual(pulls.map((pull) => pull.files.map((file) => file.path)), [['a.ts']]);
});

void test('turning the sync off clears the needs-access note', async () => {
  let on = true;
  const { github, statuses, service } = setup({ enabled: () => on });
  github.states.set('a.ts', 'UNVIEWED');
  github.refuse = () => ({ errors: [{ type: 'FORBIDDEN' }] });
  service.report(report({ 'a.ts': true }, true));
  await advance(1_000);
  assert.deepEqual(statuses.at(-1), { needsAccess: ['o/r'] });
  on = false;
  service.settingsChanged();
  assert.deepEqual(statuses.at(-1), { needsAccess: [] });
});

void test('a refused alias keeps GitHub’s error type, so a SAML or scope refusal stops writes', async () => {
  const client = {
    graphql: () =>
      Promise.reject(
        Object.assign(new Error('Request failed'), {
          data: { w0: null, w1: { clientMutationId: null } },
          errors: [{ type: 'FORBIDDEN', path: ['w0'], message: 'Resource protected by organization SAML enforcement.' }],
        })
      ),
  } as unknown as Octokit;
  const result = await createViewedSyncGitHub(client).write('PR_7', [
    { path: 'a.ts', viewed: true },
    { path: 'b.ts', viewed: true },
  ]);
  assert.deepEqual(result.accepted, ['b.ts']);
  assert.equal(result.refused[0].path, 'a.ts');
  assert.ok(isViewedAccessError(result.refused[0].error));
});

void test('a PR GitHub refuses or no longer has stops alone; other PRs keep syncing without a back-off', async () => {
  const { github, statuses, service } = setup();
  const OTHER = 'https://github.com/o/gone/pull/9';
  const read = github.client.read.bind(github.client);
  for (const failure of [Object.assign(new Error('Could not resolve to a PullRequest'), { errors: [{ type: 'NOT_FOUND' }] }), Object.assign(new Error('Resource protected by organization SAML enforcement.'), { errors: [{ type: 'FORBIDDEN' }] })]) {
    github.client.read = (target) => (target.repo === 'gone' ? Promise.reject(failure) : read(target));
    service.report({ url: OTHER, baseSha: BASE, headSha: HEAD, view: true, files: [{ path: 'x.ts', key: 'k', viewed: true }] });
    await drain();
    assert.equal(service.status().backoffUntil, undefined, 'no back-off for one PR');
  }
  assert.deepEqual(statuses.at(-1), { needsAccess: ['o/gone'] });
  github.states.set('a.ts', 'UNVIEWED');
  service.report(report({ 'a.ts': true }, true));
  await advance(1_000);
  assert.deepEqual(written(github), [{ path: 'a.ts', viewed: true }]);
});

void test('a read asked for during a back-off still runs when the back-off timer fires a moment early', async () => {
  let skew = 0;
  const { github, service } = setup({ now: () => Date.now() - skew });
  github.failRead = Object.assign(new Error('Bad gateway'), { status: 502 });
  service.report(report({ 'a.ts': false }, true));
  await drain();
  assert.equal(github.reads, 1);
  github.failRead = undefined;
  // The service's clock runs half a second behind the timers: when the back-off timer fires, it is not over yet.
  skew = 500;
  await advance(60_000);
  await advance(1_500);
  assert.equal(github.reads, 2);
});

void test('a mark changed while its write is in flight is written again once GitHub answers', async () => {
  const { github, service } = setup();
  github.states.set('x.ts', 'UNVIEWED');
  service.report(report({ 'x.ts': false }, true));
  await drain();
  // GitHub answers the first write only when the test says so.
  const write = github.client.write.bind(github.client);
  let answer: (() => void) | undefined;
  github.client.write = (id, batch) =>
    answer ? write(id, batch) : new Promise((resolve) => (answer = () => void write(id, batch).then(resolve)));
  service.report(report({ 'x.ts': true }));
  await advance(1_000);
  assert.ok(answer, 'the mark is in flight');
  // Unticked before GitHub answered.
  service.report(report({ 'x.ts': false }));
  await drain();
  answer();
  await advance(1_000);
  assert.deepEqual(written(github), [
    { path: 'x.ts', viewed: true },
    { path: 'x.ts', viewed: false },
  ]);
  assert.equal(github.states.get('x.ts'), 'UNVIEWED');
});

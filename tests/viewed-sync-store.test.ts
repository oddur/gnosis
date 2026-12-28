import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import { createAppDataStore } from '../src/app-data-store';
import { createViewedSyncService, viewedSyncName, type ViewedSyncGitHub } from '../src/viewed-sync-service';
import type { GitHubViewedState, ViewedPull, ViewedReport, ViewedWrite } from '../lib/viewed-sync';

const URL = 'https://github.com/o/r/pull/7';
const HEAD = 'a'.repeat(40);
const report: ViewedReport = {
  url: URL,
  baseSha: 'b'.repeat(40),
  headSha: HEAD,
  view: true,
  files: [{ path: 'a.ts', key: JSON.stringify([URL, 'a.ts', 'c1']), viewed: true }],
};
const github = (state: GitHubViewedState): ViewedSyncGitHub => ({
  read: () => Promise.resolve({ id: 'PR_7', headSha: HEAD, files: new Map([['a.ts', state]]) }),
  head: () => Promise.resolve(HEAD),
  write: () => Promise.reject(new Error('no writes in this test')),
});
/** Every promise the service started has settled: its reads answer at once. */
const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

void test('the agreed Viewed state is saved through the app’s real store and read after a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-viewed-sync-'));
  let store = createAppDataStore();
  try {
    await store.open(dir);
    const first = createViewedSyncService({ github: () => github('VIEWED'), viewer: () => 'Reader', storage: store, enabled: () => true, pull: () => {}, status: () => {} });
    // Both sides read Viewed: agreed.
    first.report(report);
    await drain();
    first.dispose();
    await store.close();

    store = createAppDataStore();
    await store.open(dir);
    const pulls: ViewedPull[] = [];
    const second = createViewedSyncService({ github: () => github('UNVIEWED'), viewer: () => 'Reader', storage: store, enabled: () => true, pull: (value) => pulls.push(value), status: () => {} });
    // GitHub now reads UNVIEWED after the agreed Viewed: the user unmarked it there, so Gnosis follows. Without the
    // saved agreement this would read as a first sync and mark GitHub again.
    second.report(report);
    await drain();
    second.dispose();
    assert.deepEqual(pulls.map((pull) => pull.files), [[{ path: 'a.ts', key: report.files[0].key, viewed: false }]]);
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('agreements made this session survive the sync turning off and on, and other paths keep theirs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-viewed-sync-'));
  let store = createAppDataStore();
  try {
    await store.open(dir);
    // The service's 1 s debounce runs on fake timers; the store saves on microtasks and its worker.
    mock.timers.enable({ apis: ['setTimeout'] });
    const states = new Map<string, GitHubViewedState>([
      ['a.ts', 'VIEWED'],
      ['b.ts', 'VIEWED'],
    ]);
    const writes: ViewedWrite[] = [];
    const client: ViewedSyncGitHub = {
      read: () => Promise.resolve({ id: 'PR_7', headSha: HEAD, files: new Map(states) }),
      head: () => Promise.resolve(HEAD),
      write: (_id, batch) => {
        writes.push(...batch);
        for (const write of batch) states.set(write.path, write.viewed ? 'VIEWED' : 'UNVIEWED');
        return Promise.resolve({ accepted: batch.map((write) => write.path), refused: [] });
      },
    };
    let on = true;
    const pulls: ViewedPull[] = [];
    const service = createViewedSyncService({ github: () => client, viewer: () => 'Reader', storage: store, enabled: () => on, pull: (value) => pulls.push(value), status: () => {} });
    const files = (a: boolean) => [
      { path: 'a.ts', key: JSON.stringify([URL, 'a.ts', 'c1']), viewed: a },
      { path: 'b.ts', key: JSON.stringify([URL, 'b.ts', 'c1']), viewed: true },
    ];
    // Both Viewed on both sides: the first agreements of this session, a state the store has never held.
    service.report({ ...report, files: files(true) });
    await drain();
    on = false;
    service.settingsChanged();
    // Unmarked in Gnosis while the sync is off, then turned back on.
    service.report({ ...report, view: false, files: files(false) });
    on = true;
    service.settingsChanged();
    await drain();
    mock.timers.tick(1_000);
    await drain();
    await drain();
    assert.deepEqual(writes, [{ path: 'a.ts', viewed: false }], 'the unmark is pushed, not pulled back');
    assert.deepEqual(pulls, []);
    service.dispose();
    await store.close();
    mock.timers.reset();

    store = createAppDataStore();
    await store.open(dir);
    const saved = store.read(viewedSyncName('reader')) as { entries: Record<string, { files: Record<string, [number, string]> }> };
    assert.deepEqual(Object.keys(saved.entries[URL].files).sort(), ['a.ts', 'b.ts']);
    assert.equal(saved.entries[URL].files['a.ts'][0], 0);
    assert.equal(saved.entries[URL].files['b.ts'][0], 1);
  } finally {
    mock.timers.reset();
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

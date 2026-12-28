import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAppDataStore } from '../src/app-data-store';
import { createViewedSyncService, type ViewedSyncGitHub } from '../src/viewed-sync-service';
import type { GitHubViewedState, ViewedPull, ViewedReport } from '../lib/viewed-sync';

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

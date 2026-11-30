import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { blobSha } from '../src/local-work-changes';
import { createLocalViewedStore } from '../src/local-viewed-store';
import { lastViewedVersion } from '../lib/since-viewed';
import { syntaxContentsPlan } from '../lib/syntax-contents';
import { changeContentKey, fileRevisionKey, type PrChanges } from '../lib/pr-changes';
import type { LocalViewedListed, LocalViewedSave } from '../lib/local-viewed';

const sha = (text: string) => blobSha(Buffer.from(text, 'utf8'));
const url = 'local:/src/engine-wt/carry#worktree';
const tempDirectory = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-local-viewed-'));

void test('the viewed-versions store keeps text by its blob SHA, once, and only text that hashes to it', async () => {
  const directory = tempDirectory();
  try {
    const store = createLocalViewedStore({ directory });
    const text = 'export const a = 1;\n';
    const entry = { content: 'c1', url, path: 'a.ts', sha: sha(text), at: 0 };
    assert.equal(await store.record(entry, text), true);
    assert.equal(await store.read(sha(text)), text);
    // The same bytes viewed under another path and worktree are the same blob.
    assert.equal(await store.record({ ...entry, content: 'c2', url: 'local:/other#worktree', path: 'b.ts' }, text), true);
    assert.deepEqual(await store.stats(), { blobs: 1, bytes: Buffer.byteLength(text), entries: 2 });
    // Text that is not the bytes the SHA names is never kept: the entry is, without text.
    const wrong = { ...entry, content: 'c3', sha: sha('something else\n') };
    assert.equal(await store.record(wrong, text), false);
    assert.equal(await store.read(wrong.sha), undefined);
    assert.equal((await store.history(url)).find((item) => item.content === 'c3')?.kept, false);
    // Not a SHA at all: nothing is recorded.
    assert.equal(await store.record({ ...entry, content: 'c4', sha: '../../etc/passwd' }, text), false);
    assert.equal(await store.read('../../etc/passwd'), undefined);
    // A blob altered on disk is forgotten rather than shown.
    fs.writeFileSync(path.join(directory, 'blobs', sha(text)), 'tampered');
    assert.equal(await store.read(sha(text)), undefined);
    assert.equal((await store.stats()).blobs, 0);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

void test('the store stays under its size cap, evicting the least recently used blob, and survives a restart', async () => {
  const directory = tempDirectory();
  try {
    let clock = 0;
    const now = () => ++clock;
    const store = createLocalViewedStore({ directory, maxBytes: 25, now });
    const one = 'a'.repeat(10),
      two = 'b'.repeat(10),
      three = 'c'.repeat(10);
    await store.record({ content: '1', url, path: 'one', sha: sha(one), at: 0 }, one);
    await store.record({ content: '2', url, path: 'two', sha: sha(two), at: 0 }, two);
    // Reading one makes it the most recently used: two goes first.
    assert.equal(await store.read(sha(one)), one);
    await store.record({ content: '3', url, path: 'three', sha: sha(three), at: 0 }, three);
    assert.equal(await store.read(sha(two)), undefined);
    assert.equal(await store.read(sha(one)), one);
    assert.equal(await store.read(sha(three)), three);
    assert.equal(fs.existsSync(path.join(directory, 'blobs', sha(two))), false, 'the evicted blob leaves the disk');
    // The newest blob always stays, even past the cap on its own (the per-file limit is far below the cap): the rest go.
    const big = 'd'.repeat(30);
    assert.equal(await store.record({ content: '4', url, path: 'big', sha: sha(big), at: 0 }, big), true);
    assert.equal((await store.stats()).bytes <= 30, true);
    // A second store over the same folder reads the saved index.
    const again = createLocalViewedStore({ directory, maxBytes: 25, now });
    const history = await again.history(url);
    assert.deepEqual(history.map((item) => item.content), ['4', '3', '2', '1']);
    assert.deepEqual(history.map((item) => item.kept), [true, false, false, false]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

void test('the store keeps at most its entry cap, oldest out first, and a large file is never stored', async () => {
  const directory = tempDirectory();
  try {
    let clock = 0;
    const store = createLocalViewedStore({ directory, maxEntries: 2, maxBlob: 5, now: () => ++clock });
    for (const content of ['a', 'b', 'c']) await store.record({ content, url, path: content, sha: sha(content), at: 0 }, content);
    assert.deepEqual((await store.history(url)).map((item) => item.content), ['c', 'b']);
    assert.equal(await store.record({ content: 'd', url, path: 'd', sha: sha('too large'), at: 0 }, 'too large'), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

void test('the version viewed last is the newest one still marked, kept, and not the one shown', () => {
  const fileKey = fileRevisionKey(url, 'a.ts', 'b', 'h');
  const version = (content: string, at: number, kept = true): LocalViewedListed => ({ content, url, path: 'a.ts', sha: content.padEnd(40, '0'), at, kept });
  const marks = { aliases: { [fileKey]: 'v3' }, marks: { v1: true, v2: true } };
  assert.equal(lastViewedVersion(marks, fileKey, [version('v1', 1), version('v2', 2)])?.sha, version('v2', 2).sha);
  // Unmarked since: v2 no longer counts.
  assert.equal(lastViewedVersion({ ...marks, marks: { v1: true, v2: false } }, fileKey, [version('v1', 1), version('v2', 2)])?.at, 1);
  // Its text was evicted: nothing to compare with it.
  assert.equal(lastViewedVersion(marks, fileKey, [version('v1', 1, false)]), undefined);
  // Viewed now: nothing since.
  assert.equal(lastViewedVersion({ ...marks, marks: { v1: true, v3: true } }, fileKey, [version('v1', 1)]), undefined);
  // The same bytes as shown now (the reader undid the edit under another key): nothing changed.
  assert.equal(lastViewedVersion(marks, fileKey, [version('v1', 1)], version('v1', 1).sha), undefined);
});

void test('a worktree file reads its old side whenever it deletes lines; a PR file only for hunks that only delete', () => {
  const patch = '@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n const b = 2;';
  const file = { path: 'a.ts', status: 'modified' as const, additions: 1, deletions: 1, changeId: 'x', patch };
  assert.equal(syntaxContentsPlan({ url: 'https://github.com/o/r/pull/1' }, file)?.both, false);
  assert.equal(syntaxContentsPlan({ url }, file)?.both, true);
  assert.equal(syntaxContentsPlan({ url }, { ...file, patch: '@@ -1,1 +1,2 @@\n const a = 1;\n+const b = 2;' })?.both, false);
});

void test('marking a worktree file Viewed keeps its version; an edit then finds it for since-viewed and carry-over', async () => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) },
  });
  const { setLocalViewedApi, loadLocalViewed, localViewedVersions } = await import('../lib/local-viewed');
  const saved: LocalViewedSave[] = [];
  setLocalViewedApi({
    getLocalViewedHistory: () => Promise.resolve([]),
    saveLocalViewed: (entry) => {
      saved.push(entry);
      return Promise.resolve(true);
    },
  });
  const progress = await import('../lib/file-view-progress');
  const listing = (changeId: string, blob: string): PrChanges => ({
    version: 1,
    url,
    comparisonBase: 'b',
    fetchedAt: 0,
    metadata: { baseSha: 'b', headSha: 'h' } as PrChanges['metadata'],
    files: [{ path: 'a.ts', status: 'modified', additions: 1, deletions: 1, changeId, blobSha: blob, patch: '@@ -1 +1 @@\n-a\n+b' }],
  });
  const revision = fileRevisionKey(url, 'a.ts', 'b', 'h');
  await loadLocalViewed(url);
  progress.registerChangeProgress(listing('v1', '1'.repeat(40)));
  await progress.markFileViewed(revision, true);
  await progress.markSymbolsViewed(revision, ['function:f'], true, { 'function:f': 'v1:print' });
  // Main is asked to keep the bytes this listing pinned, under the version's content key.
  assert.deepEqual(saved[0], { content: changeContentKey(url, 'a.ts', 'v1'), url, path: 'a.ts', sha: '1'.repeat(40), baseSha: 'b', headSha: 'h' });
  assert.equal(localViewedVersions(url, ['a.ts']).length, 1);
  // The file is edited: the same revision key, a new change id and blob.
  progress.registerChangeProgress(listing('v2', '2'.repeat(40)));
  assert.equal(progress.isFileViewed(revision), false, 'an edit opens the file again');
  assert.equal(progress.viewedRevisionFor(revision)?.sha, '1'.repeat(40), 'since-viewed compares with the version viewed');
  // The tick made in v1 is an earlier tick of v2, with its print: carry-over keeps it where the symbol reads the same.
  assert.equal(progress.earlierTicks(revision, ['function:f']).get('function:f')?.print, 'v1:print');
  // Viewed again now: nothing since.
  await progress.markFileViewed(revision, true);
  assert.equal(progress.viewedRevisionFor(revision), undefined);
  setLocalViewedApi(undefined);
});

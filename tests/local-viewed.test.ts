import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { blobSha } from '../src/local-work-changes';
import { createLocalViewedStore } from '../src/local-viewed-store';
import { lastViewedVersion } from '../lib/since-viewed';
import { chatContextKey, chatFileReason, explanationListing } from '../lib/local-explanation';
import { syntaxContentsPlan } from '../lib/syntax-contents';
import { changeContentKey, fileRevisionKey, type PrChanges } from '../lib/pr-changes';
import type { LocalViewedListed, LocalViewedSave } from '../lib/local-viewed';

const b = (text: string) => Buffer.from(text, 'utf8');
const sha = (text: string) => blobSha(b(text));
const url = 'local:/src/engine-wt/carry#worktree';
const tempDirectory = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-local-viewed-'));

void test('the viewed-versions store keeps text by its blob SHA, once, and only text that hashes to it', async () => {
  const directory = tempDirectory();
  try {
    const store = createLocalViewedStore({ directory });
    const text = 'export const a = 1;\n';
    const entry = { content: 'c1', url, path: 'a.ts', sha: sha(text), at: 0 };
    assert.equal(await store.record(entry, b(text)), true);
    assert.equal(await store.read(sha(text)), text);
    // The same bytes viewed under another path and worktree are the same blob.
    assert.equal(await store.record({ ...entry, content: 'c2', url: 'local:/other#worktree', path: 'b.ts' }, b(text)), true);
    assert.deepEqual(await store.stats(), { blobs: 1, bytes: Buffer.byteLength(text), entries: 2 });
    // Text that is not the bytes the SHA names is never kept: the entry is, without text.
    const wrong = { ...entry, content: 'c3', sha: sha('something else\n') };
    assert.equal(await store.record(wrong, b(text)), false);
    assert.equal(await store.read(wrong.sha), undefined);
    assert.equal((await store.history(url)).find((item) => item.content === 'c3')?.kept, false);
    // Not a SHA at all: nothing is recorded.
    assert.equal(await store.record({ ...entry, content: 'c4', sha: '../../etc/passwd' }, b(text)), false);
    assert.equal(await store.read('../../etc/passwd'), undefined);
    // A blob altered on disk is forgotten rather than shown, and leaves the disk.
    fs.writeFileSync(path.join(directory, 'blobs', sha(text)), 'tampered');
    assert.equal(await store.read(sha(text)), undefined);
    assert.equal((await store.stats()).blobs, 0);
    assert.equal(fs.existsSync(path.join(directory, 'blobs', sha(text))), false);
    // Bytes are kept as read: a UTF-8 BOM stays in the blob (its SHA is of the raw bytes); the text read back drops it,
    // as the worktree reader's text does.
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), b('const a = 1;\n')]);
    assert.equal(await store.record({ ...entry, content: 'bom', sha: blobSha(bom) }, bom), true);
    assert.equal(await store.read(blobSha(bom)), 'const a = 1;\n');
    // Not text: not kept.
    const binary = Buffer.from([0, 1, 2]);
    assert.equal(await store.record({ ...entry, content: 'bin', sha: blobSha(binary) }, binary), false);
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
    await store.record({ content: '1', url, path: 'one', sha: sha(one), at: 0 }, b(one));
    await store.record({ content: '2', url, path: 'two', sha: sha(two), at: 0 }, b(two));
    // Reading one makes it the most recently used: two goes first.
    assert.equal(await store.read(sha(one)), one);
    await store.record({ content: '3', url, path: 'three', sha: sha(three), at: 0 }, b(three));
    assert.equal(await store.read(sha(two)), undefined);
    assert.equal(await store.read(sha(one)), one);
    assert.equal(await store.read(sha(three)), three);
    assert.equal(fs.existsSync(path.join(directory, 'blobs', sha(two))), false, 'the evicted blob leaves the disk');
    // The newest blob always stays, even past the cap on its own (the per-file limit is far below the cap): the rest go.
    const big = 'd'.repeat(30);
    assert.equal(await store.record({ content: '4', url, path: 'big', sha: sha(big), at: 0 }, b(big)), true);
    assert.equal((await store.stats()).bytes <= 30, true);
    // A second store over the same folder reads the saved index (saved in a batch: flushed here, as on quit).
    await store.flush();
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
    for (const content of ['a', 'b', 'c']) await store.record({ content, url, path: content, sha: sha(content), at: 0 }, b(content));
    assert.deepEqual((await store.history(url)).map((item) => item.content), ['c', 'b']);
    assert.equal(await store.record({ content: 'd', url, path: 'd', sha: sha('too large'), at: 0 }, b('too large')), false);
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
  // The tick is read back under the key it was written with, and a refresh that lists the same content keeps it.
  assert.equal(progress.isSymbolViewed(revision, 'function:f'), true);
  progress.registerChangeProgress(listing('v1', '1'.repeat(40)));
  assert.equal(progress.isSymbolViewed(revision, 'function:f'), true);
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

void test('the store reconciles its folder with the index: orphan blobs count, strangers and missing blobs go', async () => {
  const directory = tempDirectory();
  try {
    const store = createLocalViewedStore({ directory });
    const text = 'kept\n';
    await store.record({ content: 'k', url, path: 'k.ts', sha: sha(text), at: 0 }, b(text));
    await store.flush();
    // A crash after a blob was written and before the index: the blob is on disk, unnamed.
    const orphan = 'orphan\n';
    fs.writeFileSync(path.join(directory, 'blobs', sha(orphan)), orphan);
    fs.writeFileSync(path.join(directory, 'blobs', 'not-a-blob'), 'x');
    // The index names a blob that is gone.
    const index = JSON.parse(fs.readFileSync(path.join(directory, 'index.json'), 'utf8')) as { blobs: Record<string, unknown> };
    index.blobs['f'.repeat(40)] = { size: 3, used: 1 };
    fs.writeFileSync(path.join(directory, 'index.json'), JSON.stringify(index));
    const again = createLocalViewedStore({ directory });
    assert.deepEqual(await again.stats(), { blobs: 2, bytes: Buffer.byteLength(text) + Buffer.byteLength(orphan), entries: 1 });
    assert.equal(await again.read(sha(orphan)), orphan);
    assert.equal(fs.existsSync(path.join(directory, 'blobs', 'not-a-blob')), false);
    // A damaged index: every blob on disk is counted back in, so the cap still holds.
    fs.writeFileSync(path.join(directory, 'index.json'), '{');
    assert.equal((await createLocalViewedStore({ directory }).stats()).blobs, 2);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

void test('a read does not rewrite the index at once; its use is saved later', async () => {
  const directory = tempDirectory();
  try {
    let clock = 0;
    // The save waits on this scheduler, so the test runs it when it chooses: no timers, the same on every system.
    const scheduled: (() => void)[] = [];
    const store = createLocalViewedStore({
      directory,
      now: () => ++clock,
      schedule: (run) => {
        scheduled.push(run);
        return () => scheduled.splice(scheduled.indexOf(run), 1);
      },
    });
    const text = 'a\n';
    await store.record({ content: 'a', url, path: 'a.ts', sha: sha(text), at: 0 }, b(text));
    // Records batch too: flush first, so the index is on disk.
    await store.flush();
    assert.equal(scheduled.length, 0, 'flush cancels the batch it saved');
    const file = path.join(directory, 'index.json');
    const before = fs.readFileSync(file, 'utf8');
    assert.equal(await store.read(sha(text)), text);
    assert.equal(await store.read(sha(text)), text);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'reads leave the index as it is');
    assert.equal(scheduled.length, 1, 'two reads schedule one save');
    scheduled.shift()?.();
    // The save runs in the store's queue: anything queued after it sees it done.
    await store.stats();
    assert.notEqual(fs.readFileSync(file, 'utf8'), before, 'the use is saved once, later');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

void test('chat: a worktree context key follows its state; an explanation uses only its own listing; the whole file is checked', () => {
  const listing = { url, comparisonBase: 'b', metadata: { headSha: 'h' }, local: { state: 's1' } };
  assert.notEqual(chatContextKey(listing), chatContextKey({ ...listing, local: { state: 's2' } }), 'an edit is another context');
  assert.equal(chatContextKey({ url: 'https://github.com/o/r/pull/1', comparisonBase: 'b', metadata: { headSha: 'h' } }), 'https://github.com/o/r/pull/1:b:h');
  assert.equal(explanationListing(listing, 's1'), listing);
  assert.equal(explanationListing(listing, 's0'), undefined, 'the worktree moved since the explanation');
  assert.equal(explanationListing(listing, undefined), undefined);
  assert.equal(explanationListing(undefined, 's1'), undefined);
  const withheld = new Map([['.env', 'Secret-like file name (.env*)']]);
  assert.equal(chatFileReason(withheld, '.env', 'A=1'), 'Secret-like file name (.env*)');
  // A modified file whose added lines are clean can still hold a key in its unchanged lines.
  assert.match(chatFileReason(withheld, 'config.ts', `const key = '-----BEGIN RSA PRIVATE KEY-----';`) ?? '', /private key/i);
  assert.equal(chatFileReason(withheld, 'config.ts', 'const a = 1;'), undefined);
});

void test('a worktree explanation diff reads the listing it was written from, pinned to the bytes each file had', async () => {
  const { reviewDiffSource } = await import('../lib/review-threads');
  const review = {
    prUrl: url,
    baseSha: 'b',
    headSha: 'h',
    slides: [],
    local: { files: [{ path: 'a.ts', changeId: 'v2', blobSha: '2'.repeat(40) }, { path: 'gone.ts', changeId: 'g' }] },
  } as unknown as import('../lib/types').ReviewGuide;
  assert.deepEqual(reviewDiffSource(review, 'a.ts'), { url, path: 'a.ts', previousPath: undefined, baseSha: 'b', headSha: 'h', blobSha: '2'.repeat(40) });
  // A file without explained bytes (an explanation saved before pins, a file the listing could not hash) gets no
  // source: its diff shows the lines it saved, never today's bytes under old hunks. A deleted file has no new bytes.
  assert.equal(reviewDiffSource(review, 'gone.ts'), undefined);
  const deleted = { ...review, changedFiles: [{ filename: 'gone.ts', status: 'deleted', additions: 0, deletions: 1 }] } as typeof review;
  assert.deepEqual(reviewDiffSource(deleted, 'gone.ts'), { url, path: 'gone.ts', previousPath: undefined, baseSha: 'b', headSha: 'h' });
});

void test('a pinned worktree topic falls back to its saved lines once its bytes or listing are gone; Changes never does', async () => {
  const { pinnedTopicLost } = await import('../lib/local-explanation');
  const pinned = { url, expectedBlobSha: '2'.repeat(40) };
  assert.equal(pinnedTopicLost(pinned, true, { read: true }), true);
  assert.equal(pinnedTopicLost(pinned, true, { structure: true }), true);
  assert.equal(pinnedTopicLost(pinned, true, {}), false);
  // Changes (not a topic) keeps its errors and Refresh; a PR topic and an unpinned one are not worktree pins.
  assert.equal(pinnedTopicLost(pinned, false, { read: true }), false);
  assert.equal(pinnedTopicLost({ url: 'https://github.com/o/r/pull/1', expectedBlobSha: 'x' }, true, { read: true }), false);
  assert.equal(pinnedTopicLost({ url }, true, { read: true }), false);
});

void test('explanation chat never sends the files the explanation left out, nor ones that look like secrets', async () => {
  const { explanationChatFiles } = await import('../lib/local-explanation');
  const file = (path: string, extra: Record<string, unknown> = {}) => ({ path, status: 'modified' as const, patch: '@@ -1 +1 @@\n-a\n+b', blobSha: '1'.repeat(40), ...extra });
  const files = [file('kept.ts'), file('excluded.ts'), file('renamed.ts', { status: 'renamed', previousPath: 'old-name.ts' }), file('.env', { status: 'added' }), file('private.ts', { patch: '@@ -1 +1 @@\n+-----BEGIN RSA PRIVATE KEY-----' })];
  assert.deepEqual(explanationChatFiles(files, ['excluded.ts', 'old-name.ts']).map((f) => f.path), ['kept.ts']);
});

void test('Viewed marks batch the index: a burst of records writes it once, later, and flush writes it now', async () => {
  const directory = tempDirectory();
  try {
    const store = createLocalViewedStore({ directory, saveDelayMs: 60_000 });
    for (const content of ['a', 'b', 'c']) await store.record({ content, url, path: content, sha: sha(content), at: 0 }, b(content));
    assert.equal(fs.existsSync(path.join(directory, 'index.json')), false, 'not saved per mark');
    // The blobs are on disk at once: a crash now loses only the batch, and the next load counts them back in.
    assert.equal((await createLocalViewedStore({ directory }).stats()).blobs, 3);
    await store.flush();
    assert.equal(Object.keys((JSON.parse(fs.readFileSync(path.join(directory, 'index.json'), 'utf8')) as { viewed: object }).viewed).length, 3);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

void test('a stray entry in the blob folder does not stop the load', async () => {
  const directory = tempDirectory();
  try {
    fs.mkdirSync(path.join(directory, 'blobs', 'e'.repeat(40)), { recursive: true });
    fs.writeFileSync(path.join(directory, 'blobs', sha('ok')), 'ok');
    const store = createLocalViewedStore({ directory });
    assert.equal((await store.stats()).blobs, 1);
    assert.equal(fs.existsSync(path.join(directory, 'blobs', 'e'.repeat(40))), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

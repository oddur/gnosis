import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  VIEWED_INDEX_KEY,
  VIEWED_KEY_PREFIX,
  openViewedStore,
  parseViewed,
  serializeViewed,
  snapshotSectionViewed,
  toggleSnapshotSection,
  viewedIds,
  type ViewedSnapshot,
  type ViewedStorage,
} from '../lib/explanation-snapshot-viewed';

const snapshot = (change: Partial<ViewedSnapshot['meta']> = {}): ViewedSnapshot => ({
  meta: { repo: 'klang/secret-engine', prs: [{ number: 120 }], headSha: '4f2c9e1a', exportedAt: '2026-12-01T10:00:00.000Z', ...change },
  overview: { summary: 'Commands wait for a free queue slot.' },
  sections: [
    { id: 'slide-1', stableId: 'sa', title: 'Bound work before it reaches the worker', narrative: 'The queue limits work.', files: [{ path: 'src/command-queue.ts' }, { path: 'src/worker.ts' }] },
    { id: 'slide-2', title: 'Adapt batches without changing order', narrative: 'Batches adapt.', files: [{ path: 'src/worker.ts' }] },
    { id: 'slide-3', title: 'Verify cancellation and recovery', narrative: 'Tests.', files: [] },
  ],
});

/** A storage in memory, recording what is written. */
function memoryStorage() {
  const items = new Map<string, string>();
  const storage: ViewedStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
  return { items, storage };
}

void test('the storage key is stable for a snapshot and differs between snapshots', async () => {
  const a = await viewedIds(snapshot());
  assert.equal((await viewedIds(snapshot())).key, a.key, 'the same snapshot opens with the same key');
  assert.ok(a.key.startsWith(VIEWED_KEY_PREFIX));
  assert.notEqual((await viewedIds(snapshot({ exportedAt: '2026-12-02T10:00:00.000Z' }))).key, a.key, 'another export');
  assert.notEqual((await viewedIds(snapshot({ headSha: 'b1' }))).key, a.key, 'another commit');
  // Ids: one per section, one per path (a file two sections show is one file, as in the tab), all distinct.
  assert.equal(a.sections.length, 3);
  assert.deepEqual([...a.files.keys()], ['src/command-queue.ts', 'src/worker.ts']);
  const all = [...a.sections, ...a.files.values()];
  assert.equal(new Set(all).size, all.length);
  // Ids are keyed by the snapshot's text: the same path in another snapshot has another id.
  assert.notEqual((await viewedIds(snapshot({ exportedAt: '2026-12-02T10:00:00.000Z' }))).files.get('src/worker.ts'), a.files.get('src/worker.ts'));
});

void test('nothing readable is stored: no title, path, repo or text', async () => {
  const value = snapshot();
  const ids = await viewedIds(value);
  const { items, storage } = memoryStorage();
  const store = openViewedStore(ids, () => storage);
  assert.equal(store.kind, 'local');
  store.save(toggleSnapshotSection(ids, new Set(), 1, ['src/command-queue.ts', 'src/worker.ts'], true).add(ids.sections[2]));
  assert.deepEqual([...items.keys()].sort(), [ids.key, VIEWED_INDEX_KEY].sort(), 'the entry and the index, and the probe is gone');
  const written = [...items].flat().join('\n');
  const readable = [
    value.meta.repo,
    'secret-engine',
    value.meta.headSha ?? '',
    ...value.sections.flatMap((section) => [section.id, section.title, section.narrative, ...section.files.flatMap((file) => [file.path, file.path.split('/').pop() ?? ''])]),
  ];
  for (const text of readable) assert.equal(written.includes(text), false, `"${text}" is not stored`);
  assert.equal(written.includes('command-queue'), false);
  // Read back: the same marks.
  assert.deepEqual([...openViewedStore(ids, () => storage).load()].sort(), [...ids.files.values(), ids.sections[2]].sort());
});

void test('marks read back only as well-formed ids of this snapshot', async () => {
  const ids = await viewedIds(snapshot());
  const known = new Set([...ids.sections, ...ids.files.values()]);
  const one = ids.sections[0];
  assert.deepEqual([...parseViewed(serializeViewed([one, 'zzzz', 'src/worker.ts']), known)], [one]);
  for (const text of [null, '', 'not json', '[]', '{"v":2,"ids":[]}', `{"v":1,"ids":"${one}"}`, `{"v":1,"ids":[1,null,{}]}`])
    assert.equal(parseViewed(text, known).size, 0, String(text));
});

void test('without storage, or when it fails, marks stay in memory and nothing throws', async () => {
  const ids = await viewedIds(snapshot());
  const blocked = openViewedStore(ids, () => {
    throw new DOMException('The document is sandboxed', 'SecurityError');
  });
  assert.equal(blocked.kind, 'memory');
  assert.equal(blocked.load().size, 0);
  blocked.save(new Set([ids.sections[0]]));
  assert.equal(openViewedStore(ids, () => undefined).kind, 'memory');
  // A storage that refuses every write (a full quota, some private windows).
  const refusing = openViewedStore(ids, () => ({ getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {} }));
  assert.equal(refusing.kind, 'memory');
  // One that fails later goes on in memory.
  const { storage } = memoryStorage();
  let full = false;
  const later = openViewedStore(ids, () => ({ ...storage, setItem: (key, value) => (full ? (() => { throw new Error('full'); })() : storage.setItem(key, value)) }));
  assert.equal(later.kind, 'local');
  later.save(new Set([ids.sections[1]]));
  full = true;
  later.save(new Set([ids.sections[0]]));
  assert.equal(later.kind, 'memory');
  assert.equal(storage.getItem(ids.key), null, 'a failed retry leaves no stale marks behind');
});

void test('a section reads viewed from its files, or from its own mark without files', async () => {
  const ids = await viewedIds(snapshot());
  const paths = ['src/command-queue.ts', 'src/worker.ts'];
  let marks = new Set<string>();
  assert.equal(snapshotSectionViewed(ids, marks, 1, paths), 'none');
  marks.add(ids.files.get('src/worker.ts') ?? '');
  assert.equal(snapshotSectionViewed(ids, marks, 1, paths), 'some');
  // Section 2 shows only worker.ts: viewed with it, as the tab's sections share a file's mark.
  assert.equal(snapshotSectionViewed(ids, marks, 2, ['src/worker.ts']), 'all');
  marks = toggleSnapshotSection(ids, marks, 1, paths, true);
  assert.equal(snapshotSectionViewed(ids, marks, 1, paths), 'all');
  marks = toggleSnapshotSection(ids, marks, 1, paths, false);
  assert.equal(marks.size, 0, 'unmarking a section unmarks its files');
  marks = toggleSnapshotSection(ids, marks, 3, [], true);
  assert.equal(snapshotSectionViewed(ids, marks, 3, []), 'all');
  assert.deepEqual([...marks], [ids.sections[2]]);
});

void test('two tabs of one snapshot keep the changes of both', async () => {
  const ids = await viewedIds(snapshot());
  const { storage } = memoryStorage();
  const [a, b] = [openViewedStore(ids, () => storage), openViewedStore(ids, () => storage)];
  a.load();
  b.load();
  const [one, two, three] = ids.sections;
  a.save(new Set([one, two]));
  // B never saw A's marks: its own change goes over them, and A's stay.
  assert.deepEqual([...b.save(new Set([three]))].sort(), [one, two, three].sort());
  // A unmarks one of its own: B's mark stays, and A's removal holds.
  assert.deepEqual([...a.save(new Set([two]))].sort(), [two, three].sort());
  assert.deepEqual([...openViewedStore(ids, () => storage).load()].sort(), [two, three].sort());
});

void test('the least recently used snapshots lose their marks beyond the limit, and a full storage evicts and retries', async () => {
  const { items, storage } = memoryStorage();
  const stores = await Promise.all(
    [0, 1, 2, 3].map(async (n) => {
      const ids = await viewedIds(snapshot({ exportedAt: `2026-12-0${n + 1}T10:00:00.000Z` }));
      return { ids, store: openViewedStore(ids, () => storage, 3) };
    })
  );
  for (const { ids, store } of stores.slice(0, 3)) store.save(new Set([ids.sections[0]]));
  // Opening the first again makes it the most recent: the second is now the oldest.
  stores[0].store.load();
  stores[3].store.save(new Set([stores[3].ids.sections[0]]));
  assert.deepEqual(JSON.parse(items.get(VIEWED_INDEX_KEY) ?? '[]'), [stores[2].ids.key, stores[0].ids.key, stores[3].ids.key]);
  assert.equal(items.has(stores[1].ids.key), false, 'the oldest is evicted');
  // A quota error: older snapshots go, then the write succeeds.
  let quota = 0;
  const tight: ViewedStorage = {
    ...storage,
    setItem: (key, value) => {
      if (key !== VIEWED_INDEX_KEY && !items.has(key) && quota-- > 0) throw new DOMException('full', 'QuotaExceededError');
      storage.setItem(key, value);
    },
  };
  const ids = await viewedIds(snapshot({ exportedAt: '2026-12-09T10:00:00.000Z' }));
  const store = openViewedStore(ids, () => tight);
  quota = 1;
  store.save(new Set([ids.sections[1]]));
  assert.equal(store.kind, 'local', 'it stays in storage after the retry');
  assert.equal(items.has(ids.key), true);
  assert.equal(items.has(stores[2].ids.key), false, 'the oldest made room');
});

void test('without WebCrypto, ids are plain and never stored', async () => {
  const ids = await viewedIds(snapshot(), null);
  assert.equal(ids.persistent, false);
  const { items, storage } = memoryStorage();
  const store = openViewedStore(ids, () => storage);
  assert.equal(store.kind, 'memory');
  assert.deepEqual([...store.save(new Set([ids.sections[0]]))], [ids.sections[0]], 'marks still work in memory');
  assert.equal(items.size, 0, 'nothing is written');
});

void test('ids are 16 bytes of HMAC-SHA-256: opaque, and not a digest of the label alone', async () => {
  const ids = await viewedIds(snapshot());
  for (const id of [...ids.sections, ...ids.files.values()]) assert.match(id, /^[A-Za-z0-9_-]{22}$/);
  assert.match(ids.key, /^gnosis\.reader\.viewed\.v1\.[A-Za-z0-9_-]{22}$/);
  const { createHash } = await import('node:crypto');
  const plain = createHash('sha256').update('file\u0000src/worker.ts').digest('base64url').slice(0, 22);
  assert.notEqual(ids.files.get('src/worker.ts'), plain, 'a guessed path does not hash to its id');
});

void test('another tab: a store in memory ignores it, and a removal keeps the marks of this page and writes them back once', async () => {
  const ids = await viewedIds(snapshot());
  const [one, two] = ids.sections;
  const memory = openViewedStore(ids, () => undefined);
  assert.deepEqual([...memory.external(null, new Set([one]))], [one], 'memory mode ignores storage events');
  const { items, storage } = memoryStorage();
  const store = openViewedStore(ids, () => storage);
  store.load();
  store.save(new Set([one]));
  // Another tab's change is followed.
  assert.deepEqual([...store.external(serializeViewed([one, two]), new Set([one]))].sort(), [one, two].sort());
  // Cleared or removed while this page has marks: they stay, and go back into storage once.
  items.delete(ids.key);
  assert.deepEqual([...store.external(null, new Set([one, two]))].sort(), [one, two].sort());
  assert.deepEqual([...openViewedStore(ids, () => storage).load()].sort(), [one, two].sort(), 'written back');
  items.delete(ids.key);
  assert.deepEqual([...store.external(null, new Set([one, two]))].sort(), [one, two].sort(), 'still shown');
  assert.equal(items.has(ids.key), false, 'written back only once');
  // Removed while this page has none: nothing to keep.
  assert.equal(store.external(null, new Set()).size, 0);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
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

void test('the storage key is stable for a snapshot and differs between snapshots', () => {
  const a = viewedIds(snapshot());
  assert.equal(viewedIds(snapshot()).key, a.key, 'the same snapshot opens with the same key');
  assert.ok(a.key.startsWith(VIEWED_KEY_PREFIX));
  assert.notEqual(viewedIds(snapshot({ exportedAt: '2026-12-02T10:00:00.000Z' })).key, a.key, 'another export');
  assert.notEqual(viewedIds(snapshot({ headSha: 'b1' })).key, a.key, 'another commit');
  // Ids: one per section, one per path (a file two sections show is one file, as in the tab), all distinct.
  assert.equal(a.sections.length, 3);
  assert.deepEqual([...a.files.keys()], ['src/command-queue.ts', 'src/worker.ts']);
  const all = [...a.sections, ...a.files.values()];
  assert.equal(new Set(all).size, all.length);
  // Ids are salted with the snapshot's text: the same path in another snapshot has another id.
  assert.notEqual(viewedIds(snapshot({ exportedAt: '2026-12-02T10:00:00.000Z' })).files.get('src/worker.ts'), a.files.get('src/worker.ts'));
});

void test('nothing readable is stored: no title, path, repo or text', () => {
  const value = snapshot();
  const ids = viewedIds(value);
  const { items, storage } = memoryStorage();
  const store = openViewedStore(ids, () => storage);
  assert.equal(store.kind, 'local');
  store.save(toggleSnapshotSection(ids, new Set(), 1, ['src/command-queue.ts', 'src/worker.ts'], true).add(ids.sections[2]));
  assert.equal(items.size, 1, 'one entry, and the probe is gone');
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

void test('marks read back only as well-formed ids of this snapshot', () => {
  const ids = viewedIds(snapshot());
  const known = new Set([...ids.sections, ...ids.files.values()]);
  const one = ids.sections[0];
  assert.deepEqual([...parseViewed(serializeViewed([one, 'zzzz', 'src/worker.ts']), known)], [one]);
  for (const text of [null, '', 'not json', '[]', '{"v":2,"ids":[]}', `{"v":1,"ids":"${one}"}`, `{"v":1,"ids":[1,null,{}]}`])
    assert.equal(parseViewed(text, known).size, 0, String(text));
});

void test('without storage, or when it fails, marks stay in memory and nothing throws', () => {
  const ids = viewedIds(snapshot());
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
  full = true;
  later.save(new Set([ids.sections[0]]));
  assert.equal(later.kind, 'memory');
});

void test('a section reads viewed from its files, or from its own mark without files', () => {
  const ids = viewedIds(snapshot());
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

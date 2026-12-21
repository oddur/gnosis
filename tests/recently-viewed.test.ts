import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecentlyViewed, homeVisit, searchRecent } from '../lib/recently-viewed';
import type { HomeLocation } from '../lib/navigation-history';
import { DEFAULT_QUEUE_FILTERS } from '../lib/queue-filters';
const location = (viewId: string, tab: HomeLocation['tab'] = 'summary'): HomeLocation => ({
  account: 'alice',
  filters: DEFAULT_QUEUE_FILTERS,
  savedView: false,
  savedQuery: '',
  viewId,
  viewName: viewId,
  muted: false,
  item: null,
  tab,
  selected: null,
  scroll: 0,
});
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
void test('recent destinations deduplicate visits, preserve the latest tab and survive a new store', async () => {
  const disk = new Map<string, unknown>();
  const create = () =>
    createRecentlyViewed(
      (key) => disk.get(key),
      (key, value) => {
        disk.set(key, structuredClone(value));
        return Promise.resolve();
      }
    );
  const store = create();
  store.scope('alice');
  store.record(homeVisit(location('First')));
  store.record(homeVisit(location('Second')));
  store.record(homeVisit(location('First', 'changes')));
  assert.deepEqual(
    store.snapshot().entries.map((e) => e.title),
    ['First', 'Second']
  );
  await settle();
  const restored = create();
  restored.scope('alice');
  assert.deepEqual(restored.snapshot(), store.snapshot());
  store.scope('bob');
  assert.equal(store.snapshot().entries.length, 0);
  store.scope('alice');
  assert.equal(store.snapshot().entries.length, 2);
  store.clear();
  store.record(homeVisit(location('First', 'changes')));
  // An explicit visit after an account switch can populate an empty list.
  store.clear();
  store.record(homeVisit(location('First', 'changes')));
  assert.equal(store.snapshot().entries.length, 0);
  store.record(homeVisit(location('Third')));
  assert.equal(store.snapshot().entries[0].title, 'Third');
});
void test('account switches preserve pending writes, bounded history and recoverable storage failure', async () => {
  let fail = true;
  const store = createRecentlyViewed(
    () => undefined,
    () => fail ? Promise.reject(Error('disk full')) : Promise.resolve()
  );
  store.scope('alice');
  for (let i = 0; i < 30; i++) store.record(homeVisit(location(String(i))));
  store.scope('bob');
  store.scope('alice');
  assert.equal(store.snapshot().entries.length, 24);
  await settle();
  assert.match(store.snapshot().error, /Could not save/);
  fail = false;
  store.retry();
  await settle();
  assert.equal(store.snapshot().error, '');
});

void test('To reply has its own history and recent destination', async () => {
  const { locationKey } = await import('../lib/navigation-history');
  const home: HomeLocation = { ...location(''), viewId: null, viewName: undefined };
  const response: HomeLocation = { ...home, filters: { ...home.filters, involvement: 'response' } };
  assert.notEqual(locationKey({ page: 'home', home }), locationKey({ page: 'home', home: response }));
  assert.equal(homeVisit(response).title, 'To reply');
  assert.notEqual(homeVisit(home).id, homeVisit(response).id);
  assert.equal(locationKey({ page: 'home', home: response }), locationKey({ page: 'home', home: { ...response, filters: { ...response.filters, repo: 'o/r' } } }));
});
void test('Muted PRs names the visit even when it was opened from another list', () => {
  const visit = homeVisit({ ...location('Saved reviews'), savedView: true, muted: true });
  assert.equal(visit.title, 'Muted PRs');
  assert.equal(visit.id, `queue:Muted PRs:${DEFAULT_QUEUE_FILTERS.repo}`);
});

void test('recent search includes the last workspace tab and saved reviews keep their own identity', () => {
  const saved = homeVisit({ ...location('First'), savedView: true, viewName: 'Saved reviews' });
  assert.notEqual(saved.id, homeVisit(location('First')).id);
  const review = homeVisit({ ...location('Second', 'checks'), item: {
    attention: 'other', subject: { id: 'batch', title: 'Reuse the response', kind: 'stack', members: [], edges: [], warnings: [] },
  } });
  assert.deepEqual(searchRecent([saved, review], '  CHECKS '), [review]);
  assert.deepEqual(searchRecent([saved, review], 'saved'), [saved]);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flushPendingFilters } from '../lib/filter-flush';

/** A store hold that logs its release, like `workbenchStore.hold()`. */
const holdOf = (log: string[], name: string) => () => {
  log.push(`release ${name}`);
};
/** Lets settled promises run their callbacks. */
const drain = () => new Promise((resolve) => setImmediate(resolve));

// The queue page hidden by <Activity> within 300 ms of a filter edit: the debounced save was cancelled with its effect,
// so the cleanup writes the edit, and the hold it took is released once the write lands, not before and not never.
void test('hidden right after an edit: the edit is written, and its hold released once the write lands', async () => {
  const log: string[] = [];
  const pending: { current: { query: string } | null } = { current: { query: 'bug' } };
  const hold: { current: (() => void) | null } = { current: holdOf(log, 'edit') };
  let land!: () => void;
  flushPendingFilters(pending, hold, (filters) => {
    log.push(`write ${filters.query}`);
    return new Promise<void>((resolve) => (land = resolve));
  });
  assert.equal(pending.current, null, 'the edit is no longer pending: showing the page again does not save it twice');
  assert.equal(hold.current, null);
  await drain();
  assert.deepEqual(log, ['write bug'], 'the store stays held while the write is on its way');
  land();
  await drain();
  assert.deepEqual(log, ['write bug', 'release edit']);
});

void test('an edit made after the page shows again keeps its own hold when the earlier write lands', async () => {
  const log: string[] = [];
  const pending: { current: { query: string } | null } = { current: { query: 'one' } };
  const hold: { current: (() => void) | null } = { current: holdOf(log, 'first') };
  let land!: () => void;
  flushPendingFilters(pending, hold, () => new Promise<void>((resolve) => (land = resolve)));
  // Shown again, the reader edits: the page takes a new hold (HomePage's holdForFilters).
  hold.current = holdOf(log, 'second');
  pending.current = { query: 'two' };
  land();
  await drain();
  assert.deepEqual(log, ['release first'], "only the flushed edit's hold is released");
  assert.ok(hold.current, 'the new edit still holds the store');
  assert.deepEqual(pending.current, { query: 'two' });
});

void test('a failed write still releases the hold; with nothing pending the hold goes at once', async () => {
  const log: string[] = [];
  flushPendingFilters({ current: { query: 'x' } }, { current: holdOf(log, 'failed') }, () =>
    Promise.reject(Error('disk'))
  );
  flushPendingFilters({ current: { query: 'y' } }, { current: holdOf(log, 'threw') }, () => {
    throw Error('no bridge');
  });
  flushPendingFilters({ current: null }, { current: holdOf(log, 'idle') }, () => {
    log.push('unexpected write');
    return Promise.resolve();
  });
  assert.deepEqual(log, ['release idle']);
  await drain();
  assert.deepEqual([...log].sort(), ['release failed', 'release idle', 'release threw']);
});

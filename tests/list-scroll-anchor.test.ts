import test from 'node:test';
import assert from 'node:assert/strict';
import { restorableAnchor } from '../lib/use-list-order';

void test('a reorder restores the anchor row when the list has not scrolled since it was taken', () => {
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 400 }, 400, ['a', 'b', 'c']), true);
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 400 }, 400.5, ['c', 'b', 'a']), true, 'sub-pixel scroll is the same place');
});

void test('a scroll the anchor has not seen yet wins: restoring would move another row under the pointer', () => {
  // scrollIntoView moved the list 105px (one row) and its scroll event had not been dispatched when the queue re-rendered.
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 2664 }, 2769, ['a', 'b', 'c']), false);
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 400 }, 0, ['a', 'b']), false);
});

void test('an anchor row that left the list is not restored', () => {
  assert.equal(restorableAnchor({ id: 'gone', scrollTop: 10 }, 10, ['a', 'b']), false);
});

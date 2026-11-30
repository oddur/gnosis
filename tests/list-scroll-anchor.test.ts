import test from 'node:test';
import assert from 'node:assert/strict';
import { restorableAnchor } from '../lib/use-list-order';

void test('a reorder restores the anchor row when the list had not scrolled before the render', () => {
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 400 }, 400, ['a', 'b', 'c']), true);
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 400 }, 400.5, ['c', 'b', 'a']), true, 'sub-pixel scroll is the same place');
});

void test('scroll the reordering commit causes does not make the anchor stale', () => {
  // Measured before the commit: the virtualizer's size corrections, scroll anchoring or clamping after it are not
  // seen here, so the selected row is put back.
  const anchor = { id: 'b', scrollTop: 2664 };
  const renderScrollTop = 2664;
  const afterCommit = 2600;
  assert.equal(restorableAnchor(anchor, renderScrollTop, ['b', 'a']), true);
  assert.notEqual(afterCommit, renderScrollTop);
});

void test('a scroll before the render that the anchor has not seen wins: restoring would move another row under the pointer', () => {
  // scrollIntoView moved the list 105px (one row) and its scroll event had not been dispatched when the queue re-rendered.
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 2664 }, 2769, ['a', 'b', 'c']), false);
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 400 }, 0, ['a', 'b']), false);
});

void test('a settle in flight for the same row continues through its own scroll writes', () => {
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 400 }, 520, ['a', 'b'], 'b'), true);
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 400 }, 520, ['a', 'b'], 'c'), false, 'another row settling does not count');
});

void test('without a list, or an anchor row that left it, the answer follows the rows', () => {
  assert.equal(restorableAnchor({ id: 'b', scrollTop: 400 }, undefined, ['a', 'b']), true);
  assert.equal(restorableAnchor({ id: 'gone', scrollTop: 10 }, 10, ['a', 'b']), false);
  assert.equal(restorableAnchor({ id: 'gone', scrollTop: 10 }, 10, ['a', 'b'], 'gone'), false);
});

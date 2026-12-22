import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawerLayout } from '../lib/terminal-client';

void test('existing drawers keep their height and expanded state, with a bottom dock', () => {
  assert.deepEqual(drawerLayout({ height: 282, expanded: true }), {
    height: 282, width: 400, expanded: true, right: false,
  });
});

void test('the two terminal docks remember independent sizes and reject malformed preferences', () => {
  assert.deepEqual(drawerLayout({ height: 196.2, width: 389.8, right: true }), {
    height: 196, width: 390, expanded: false, right: true,
  });
  assert.deepEqual(drawerLayout(null), drawerLayout());
  assert.deepEqual(drawerLayout({ height: Infinity, width: 12, right: 'false', expanded: 1 }), drawerLayout());
  assert.deepEqual(drawerLayout({ height: 12, width: '420' }), drawerLayout());
});

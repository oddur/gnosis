import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pinnedByBox } from '../lib/pinned-bars';

const line = 366.28125;
const viewBottom = 642;

void test('a bar straddling the pinning line is pinned; one below or above it is not', () => {
  assert.equal(pinnedByBox({ top: line - 11, bottom: line + 27 }, line, viewBottom), true);
  assert.equal(pinnedByBox({ top: line + 40, bottom: line + 78 }, line, viewBottom), false);
  assert.equal(pinnedByBox({ top: line - 60, bottom: line - 22 }, line, viewBottom), false);
});

void test('a pinned bar at rest, 1px above the line, reads as pinned', () => {
  assert.equal(pinnedByBox({ top: line - 1, bottom: line + 37 }, line, viewBottom), true);
});

void test('the macOS resize dump: a bar 0.11px above the line is not pinned, though the observer marked it', () => {
  assert.equal(pinnedByBox({ top: 328.171875, bottom: 366.171875 }, line, viewBottom), false);
});

void test('a bar below the view is not pinned', () => {
  assert.equal(pinnedByBox({ top: viewBottom + 1, bottom: viewBottom + 39 }, viewBottom + 2, viewBottom), false);
});

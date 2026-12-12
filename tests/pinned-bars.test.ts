import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pinnedByBox } from '../lib/pinned-bars';

const line = 366.28125;
const viewBottom = 642;

void test('a bar straddling the pinning line is pinned; one below or above it is not', () => {
  assert.equal(pinnedByBox({ top: line - 1 - 10, bottom: line + 27 }, line, viewBottom), true);
  assert.equal(pinnedByBox({ top: line + 40, bottom: line + 78 }, line, viewBottom), false);
  assert.equal(pinnedByBox({ top: line - 60, bottom: line - 22 }, line, viewBottom), false);
});

void test('an edge within a pixel of the line is a tie: the bar keeps its mark', () => {
  // The macOS resize dump: the bar's bottom 0.11px above the line, marked pinned by the observer.
  assert.equal(pinnedByBox({ top: 328.171875, bottom: 366.171875 }, line, viewBottom), undefined);
  assert.equal(pinnedByBox({ top: line - 38 + 0.5, bottom: line + 0.5 }, line, viewBottom), undefined);
  assert.equal(pinnedByBox({ top: line + 0.4, bottom: line + 38.4 }, line, viewBottom), undefined);
});

void test('a bar a whole pixel or more from the line is read by its box', () => {
  assert.equal(pinnedByBox({ top: line - 39, bottom: line - 1 }, line, viewBottom), false);
  assert.equal(pinnedByBox({ top: line - 1, bottom: line + 37 }, line, viewBottom), true);
});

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

void test('a pinned bar at rest, 1px above the line, still reads as pinned, also snapped a little closer', () => {
  assert.equal(pinnedByBox({ top: line - 1, bottom: line + 37 }, line, viewBottom), true);
  assert.equal(pinnedByBox({ top: line - 0.9, bottom: line + 37.1 }, line, viewBottom), true);
});

void test('an edge within half a pixel of the line is a tie: the bar keeps its mark', () => {
  // The macOS resize dump: the bar's bottom 0.11px above the line, marked pinned by the observer.
  assert.equal(pinnedByBox({ top: 328.171875, bottom: 366.171875 }, line, viewBottom), undefined);
  assert.equal(pinnedByBox({ top: line - 37.6, bottom: line + 0.4 }, line, viewBottom), undefined);
  assert.equal(pinnedByBox({ top: line + 0.4, bottom: line + 38.4 }, line, viewBottom), undefined);
});

void test('a bar half a pixel or more past the line is read by its box', () => {
  assert.equal(pinnedByBox({ top: line - 38.5, bottom: line - 0.5 }, line, viewBottom), false);
  assert.equal(pinnedByBox({ top: line + 0.5, bottom: line + 38.5 }, line, viewBottom), false);
});

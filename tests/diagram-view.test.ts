import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_SCALE,
  READABLE_SCALE,
  clampOffset,
  expandedView,
  fitScale,
  fitView,
  keyAction,
  minScale,
  panBy,
  previewLayout,
  svgSize,
  wheelZoomFactor,
  zoomAt,
} from '../lib/diagram-view';

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≈ ${expected}`);

void test('a small diagram previews at natural size, centered, in a box as tall as its content', () => {
  const { height, view } = previewLayout({ width: 200, height: 60 }, 800);
  assert.equal(height, 92); // 60 + 2 × 16 padding
  assert.deepEqual(view, { scale: 1, x: 300, y: 16 });
});

void test('a diagram slightly wider than the column fits its width while labels stay readable', () => {
  // 800 − 32 padding = 768 of room for 900 → 0.8533…, just above the readable floor.
  const { height, view } = previewLayout({ width: 900, height: 400 }, 800);
  near(view.scale, 768 / 900);
  assert.ok(view.scale >= READABLE_SCALE);
  assert.equal(view.x, 16);
  assert.equal(height, Math.ceil(400 * (768 / 900) + 32));
});

void test('a very wide diagram shows at natural size from the left instead of shrinking its text', () => {
  const { height, view } = previewLayout({ width: 2400, height: 500 }, 800);
  assert.equal(view.scale, 1);
  assert.equal(view.x, 16);
  assert.equal(view.y, 16);
  assert.equal(height, 532);
});

void test('a tall diagram is never cut off: the box takes its full height', () => {
  const { height, view } = previewLayout({ width: 300, height: 1800 }, 800);
  assert.equal(view.scale, 1);
  assert.equal(height, 1832);
  assert.equal(view.x, 250);
});

void test('fit shows the whole diagram, never above natural size', () => {
  near(fitScale({ width: 1000, height: 500 }, { width: 532, height: 1000 }), 0.5);
  near(fitScale({ width: 100, height: 100 }, { width: 1000, height: 1000 }), 1);
  const view = fitView({ width: 1000, height: 500 }, { width: 532, height: 1000 });
  near(view.x, 16);
  near(view.y, 375);
});

void test('the expanded view fits the whole diagram only when its labels stay readable', () => {
  const box = { width: 1000, height: 600 };
  near(expandedView({ width: 1100, height: 500 }, box).scale, 968 / 1100);
  // Whole fit 568/1400 is too small; width fit 968/1000 is readable, anchored at the top.
  const tall = expandedView({ width: 1000, height: 1400 }, box);
  near(tall.scale, 0.968);
  assert.equal(tall.y, 16);
  // Neither is readable: natural size from the top-left.
  assert.deepEqual(expandedView({ width: 3000, height: 3000 }, box), { scale: 1, x: 16, y: 16 });
});

void test('offsets keep art reachable: large art pans to its far edge, art that fits stays centered', () => {
  // 1000 of art in a 400 box: from 16 (left edge in) to 400 − 1000 − 16 = −616 (right edge in).
  assert.equal(clampOffset(100, 1000, 400), 16);
  assert.equal(clampOffset(-900, 1000, 400), -616);
  assert.equal(clampOffset(-300, 1000, 400), -300);
  // 100 of art in a 400 box fits: it stays centered at 150 whatever the requested offset, so there is nothing to pan.
  assert.equal(clampOffset(-50, 100, 400), 150);
  assert.equal(clampOffset(500, 100, 400), 150);
  // Exactly filling the box (art + padding) also counts as fitting.
  assert.equal(clampOffset(-40, 368, 400), 16);
});

void test('zooming keeps the point under the pointer still and stays within limits', () => {
  const art = { width: 1000, height: 1000 };
  const box = { width: 400, height: 400 };
  const view = { scale: 1, x: -200, y: -200 };
  const next = zoomAt(view, 2, { x: 200, y: 200 }, art, box);
  // Art point (400, 400) sat under (200, 200); after doubling it is at −600 + 800 = 200.
  assert.deepEqual(next, { scale: 2, x: -600, y: -600 });
  assert.equal(zoomAt(view, 100, { x: 0, y: 0 }, art, box).scale, MAX_SCALE);
  assert.equal(zoomAt(view, 0.01, { x: 0, y: 0 }, art, box).scale, minScale(art, box));
  near(minScale(art, box), 0.25);
});

void test('panning stops at the edges', () => {
  const art = { width: 1000, height: 100 };
  const box = { width: 400, height: 132 };
  const view = { scale: 1, x: 16, y: 16 };
  assert.deepEqual(panBy(view, 50, 0, art, box), view);
  assert.deepEqual(panBy(view, -100, 0, art, box), { scale: 1, x: -84, y: 16 });
  // A box exactly as tall as the art has no vertical travel.
  assert.deepEqual(panBy(view, 0, -40, art, box), view);
  // Art narrower than the box stays centered: a sideways pan does nothing.
  const narrow = { width: 200, height: 100 };
  assert.deepEqual(panBy({ scale: 1, x: 100, y: 16 }, -60, 0, narrow, box), { scale: 1, x: 100, y: 16 });
});

void test('keys: arrows pan against their direction, + and − zoom, 0 resets, others pass', () => {
  assert.deepEqual(keyAction('ArrowRight', false), { pan: { dx: -48, dy: 0 } });
  assert.deepEqual(keyAction('ArrowUp', true), { pan: { dx: 0, dy: 192 } });
  assert.deepEqual(keyAction('+', false), { zoom: 1.25 });
  assert.deepEqual(keyAction('=', false), { zoom: 1.25 });
  assert.deepEqual(keyAction('-', false), { zoom: 0.8 });
  assert.deepEqual(keyAction('0', false), { reset: true });
  assert.equal(keyAction('a', false), undefined);
  assert.equal(keyAction('Enter', false), undefined);
});

void test('wheel zoom: up zooms in, down zooms out, one mouse notch is about one step', () => {
  assert.ok(wheelZoomFactor(-100) > 1);
  assert.ok(wheelZoomFactor(100) < 1);
  near(wheelZoomFactor(-100), Math.exp(0.25));
  // Line-mode deltas (3 lines) are a notch too; large deltas are capped.
  near(wheelZoomFactor(-3, 1), Math.exp(48 / 400));
  near(wheelZoomFactor(-5000), Math.exp(0.25));
});

void test('svgSize reads the viewBox, with a fallback', () => {
  assert.deepEqual(svgSize('<svg id="m" style="max-width: 524px;" viewBox="0 0 524.5 70">'), { width: 524.5, height: 70 });
  assert.deepEqual(svgSize('<svg viewBox="-8 -8 100,40">'), { width: 100, height: 40 });
  assert.deepEqual(svgSize("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 300 120'>"), { width: 300, height: 120 });
  assert.deepEqual(svgSize('<svg width="10">'), { width: 640, height: 480 });
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_TEXT_SHARE,
  EXPLANATION_SPLIT_KEY,
  MAX_TEXT_SHARE,
  MIN_CODE_WIDTH,
  MIN_TEXT_SHARE,
  MIN_TEXT_WIDTH,
  availableWidth,
  clampShare,
  parseTextShare,
  readTextShare,
  shareFromWidth,
  textWidth,
  textWidthBounds,
  writeTextShare,
} from '../lib/explanation-split';

void test('the default share is the old 2fr / 3fr split', () => {
  assert.equal(DEFAULT_TEXT_SHARE, 0.4);
  // A 2,000px document: 1,912px between the columns' padding and gap.
  assert.equal(availableWidth(2000), 1912);
  assert.equal(textWidth(DEFAULT_TEXT_SHARE, 1912), Math.round(1912 * 0.4));
  assert.equal(availableWidth(40), 0);
});

void test('a share is clamped to its range, and anything else is the default', () => {
  assert.equal(clampShare(0.5), 0.5);
  assert.equal(clampShare(0.05), MIN_TEXT_SHARE);
  assert.equal(clampShare(0.95), MAX_TEXT_SHARE);
  assert.equal(clampShare(Number.NaN), DEFAULT_TEXT_SHARE);
  assert.equal(clampShare(Number.POSITIVE_INFINITY), DEFAULT_TEXT_SHARE);
});

void test('on a wide window the shares bound the prose column', () => {
  assert.deepEqual(textWidthBounds(1912), { min: Math.round(1912 * 0.25), max: Math.round(1912 * 0.7) });
  assert.equal(textWidth(0.1, 1912), Math.round(1912 * 0.25));
  assert.equal(textWidth(0.9, 1912), Math.round(1912 * 0.7));
});

void test('near the stacking width the pixel floors win, and the prose keeps its floor if both cannot fit', () => {
  // An 850px reader: 762px to share. A quarter is too narrow for prose, 70% too little for a split diff.
  assert.deepEqual(textWidthBounds(762), { min: MIN_TEXT_WIDTH, max: 762 - MIN_CODE_WIDTH });
  assert.equal(textWidth(MIN_TEXT_SHARE, 762), MIN_TEXT_WIDTH);
  assert.equal(textWidth(MAX_TEXT_SHARE, 762), 762 - MIN_CODE_WIDTH);
  assert.deepEqual(textWidthBounds(500), { min: MIN_TEXT_WIDTH, max: MIN_TEXT_WIDTH });
});

void test('a dragged width becomes a share that gives the same width back', () => {
  for (const width of [478, 600, 777, 1338]) {
    const share = shareFromWidth(width, 1912);
    assert.ok(Math.abs(textWidth(share, 1912) - width) <= 1, `${width}px`);
  }
  // The share follows the window: the same share on a narrower window is a narrower column.
  assert.equal(textWidth(shareFromWidth(800, 1912), 1200), Math.round(1200 * shareFromWidth(800, 1912)));
  assert.equal(shareFromWidth(5000, 1912), MAX_TEXT_SHARE);
  assert.equal(shareFromWidth(300, 0), DEFAULT_TEXT_SHARE);
});

void test('the saved share reads back clamped, and a reset forgets it', () => {
  assert.equal(parseTextShare(null), DEFAULT_TEXT_SHARE);
  assert.equal(parseTextShare(''), DEFAULT_TEXT_SHARE);
  assert.equal(parseTextShare('wide'), DEFAULT_TEXT_SHARE);
  assert.equal(parseTextShare('0.55'), 0.55);
  assert.equal(parseTextShare('3'), MAX_TEXT_SHARE);
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  };
  writeTextShare(0.62, storage);
  assert.equal(saved.get(EXPLANATION_SPLIT_KEY), '0.62');
  assert.equal(readTextShare(storage), 0.62);
  writeTextShare(undefined, storage);
  assert.equal(saved.has(EXPLANATION_SPLIT_KEY), false);
  assert.equal(readTextShare(storage), DEFAULT_TEXT_SHARE);
  // Storage that throws (disabled, full) leaves the default split working.
  const broken = {
    getItem: () => {
      throw Error('denied');
    },
    setItem: () => {
      throw Error('full');
    },
    removeItem: () => {},
  };
  assert.equal(readTextShare(broken), DEFAULT_TEXT_SHARE);
  assert.doesNotThrow(() => writeTextShare(0.5, broken));
});

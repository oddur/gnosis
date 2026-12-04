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
  saveTextShare,
  separatorWidth,
  shareFromWidth,
  subscribeTextShare,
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

void test('every split follows a saved share: from this window, and from another through the storage event', () => {
  const store = new Map<string, string>();
  const storage = {
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  const globals = globalThis as { window?: EventTarget };
  const hadWindow = 'window' in globals;
  const previous = globals.window;
  globals.window = new EventTarget();
  try {
    const heard: number[][] = [[], []];
    const stop = heard.map((list) => subscribeTextShare((share) => list.push(share)));
    saveTextShare(0.55, storage);
    assert.equal(store.get(EXPLANATION_SPLIT_KEY), '0.55');
    saveTextShare(undefined, storage);
    assert.equal(store.has(EXPLANATION_SPLIT_KEY), false);
    const storageEvent = (key: string | null, newValue: string | null) =>
      Object.assign(new Event('storage'), { key, newValue });
    globals.window.dispatchEvent(storageEvent(EXPLANATION_SPLIT_KEY, '0.6'));
    globals.window.dispatchEvent(storageEvent('another-key', '0.3'));
    // Storage cleared in another window: back to the default.
    globals.window.dispatchEvent(storageEvent(null, null));
    for (const list of heard) assert.deepEqual(list, [0.55, DEFAULT_TEXT_SHARE, 0.6, DEFAULT_TEXT_SHARE]);
    // A split that left hears nothing more; the last one to leave stops listening to storage.
    stop[0]();
    saveTextShare(0.3, storage);
    stop[1]();
    globals.window.dispatchEvent(storageEvent(EXPLANATION_SPLIT_KEY, '0.65'));
    assert.deepEqual(heard[0], [0.55, DEFAULT_TEXT_SHARE, 0.6, DEFAULT_TEXT_SHARE]);
    assert.deepEqual(heard[1], [0.55, DEFAULT_TEXT_SHARE, 0.6, DEFAULT_TEXT_SHARE, 0.3]);
  } finally {
    if (hadWindow) globals.window = previous;
    else delete globals.window;
  }
});

void test('a resize keeps the separator\'s width until it shows, hides or is refreshed', () => {
  // Shows at once on the first measure.
  assert.equal(separatorWidth(0, 1200), 1200);
  // A resize while it shows keeps the width it rendered with: no render, so no ARIA change per step.
  assert.equal(separatorWidth(1200, 1160), 1200);
  assert.equal(separatorWidth(1200, 1240), 1200);
  // Hides at once when the document has no room, and stays hidden while it has none.
  assert.equal(separatorWidth(1200, 0), 0);
  assert.equal(separatorWidth(0, 0), 0);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { READING_LINE, readingSectionPosition } from '../lib/explanation-reading';

/** A 586px-high document at `top` 100 that scrolls `scrollHeight`, with sections at these tops in the viewport. */
const page = (scrollTop: number, scrollHeight: number, tops: number[]) => ({
  scroller: { scrollTop, scrollHeight, clientHeight: 586, getBoundingClientRect: () => ({ top: 100, bottom: 686 }) },
  sections: tops.map((top) => ({ getBoundingClientRect: () => ({ top, bottom: top + 1 }) })),
});

void test('the Explanation tab reads the section whose top has passed the reading line', () => {
  const { scroller, sections } = page(1000, 4000, [-1500, -200, 100 + READING_LINE, 400, 900]);
  assert.equal(readingSectionPosition(scroller, sections), 2);
  const before = page(0, 4000, [100 + READING_LINE + 1, 900, 1800]);
  assert.equal(readingSectionPosition(before.scroller, before.sections), -1, 'none before the first section');
});

void test('at the end of the document, a short last section is read once its top shows', () => {
  // 4000 − 586 = 3414 is the end. The last section's top (500) never reaches the line at 180.
  const tops = [-2000, -400, 120, 500];
  const end = page(3414, 4000, tops);
  assert.equal(readingSectionPosition(end.scroller, end.sections), 3);
  // Within a rounding of the end counts too, as the exported reader does (lib/reader-navigation.ts `atScrollEnd`).
  const rounded = page(3412.5, 4000, tops);
  assert.equal(readingSectionPosition(rounded.scroller, rounded.sections), 3);
  // Short of the end, the line decides.
  const short = page(3300, 4000, tops);
  assert.equal(readingSectionPosition(short.scroller, short.sections), 2);
  // A last section below the view is not read, even at the end.
  const below = page(3414, 4000, [-2000, -400, 120, 686]);
  assert.equal(readingSectionPosition(below.scroller, below.sections), 2);
});

void test('a document too short to scroll reads by the line alone', () => {
  const { scroller, sections } = page(0, 586, [100, 300, 500]);
  assert.equal(readingSectionPosition(scroller, sections), 0);
});

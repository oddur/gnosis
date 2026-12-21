import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  landingAnchorPosition,
  landingCorrection,
  READING_LINE,
  readingSectionPosition,
} from '../lib/explanation-reading';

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

void test('a landing hold makes up what scroll anchoring missed, as far as the reader sees', () => {
  // Inside the held section: content above it grew 90px, and anchoring scrolled 0, 30 or all 90 of it.
  assert.equal(landingCorrection(90, 0, false), 90);
  assert.equal(landingCorrection(90, 30, false), 60);
  assert.equal(landingCorrection(90, 90, false), 0);
  // Anchoring also followed 40px of growth inside the section, above its anchor near the reader's line: that stays.
  assert.equal(landingCorrection(90, 130, false), 0);
  // Anchoring went the other way: never more than the change.
  assert.equal(landingCorrection(90, -20, false), 90);
  assert.equal(landingCorrection(-60, -10, false), -50);
  assert.equal(landingCorrection(-60, 15, false), -60);
  // The section's start shows, as a jump to it lands: the start is the reader's place, so an overshoot is undone too.
  assert.equal(landingCorrection(176, 377, true), -201);
  assert.equal(landingCorrection(90, 30, true), 60);
  assert.equal(landingCorrection(0.5, 0, true), 0, 'under a pixel is nothing');
  assert.equal(landingCorrection(0, 80, true), 0, 'no change above, nothing to make up');
});

void test('a landing holds the section whose start it left a fraction of a pixel below the view top (#808)', () => {
  // From the macOS dump: the drag left topic 8 at +0.203px below a document whose top sat at a fractional offset.
  const tops = [-6994, -6483, -5990, -5329, -4036, -3105, -2174, -931, 0.203125, 59239, 178902];
  assert.equal(
    landingAnchorPosition(tops.length, (i) => tops[i], 0),
    8
  );
  // A section more than a pixel below is not at the top yet: the one above it is.
  assert.equal(
    landingAnchorPosition(tops.length, (i) => tops[i] + 2, 0),
    7
  );
  // Above the first section, the first is held.
  assert.equal(
    landingAnchorPosition(tops.length, (i) => tops[i] + 7000, 0),
    0
  );
});

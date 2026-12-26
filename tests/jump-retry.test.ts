import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JUMP_CEILING_MS, SETTLE_HOLD_MS, STREAM_HOLD_MS, firstShownLine, jumpOutOfTime, jumpPhase, lineInView, lookForLine, streamHolds, waitsForReveal, type LineLook, type LineRead } from '../lib/jump-retry';

/** A jump to a line retries until the line is rendered and still in view (#447): a slow render never ends it early. */

/** Runs looks over `reads`, one per frame `ms` apart, and returns each action. */
const run = (reads: LineRead[], ms = 16) => {
  let look: LineLook = { still: 0 };
  return reads.map((read, i) => {
    const next = lookForLine(look, read, i * ms);
    look = next.look;
    return next.action;
  });
};

void test('a line not rendered yet is waited for, however many frames that takes', () => {
  const actions = run([...Array<LineRead>(500).fill(undefined), { top: 300, inView: true }, { top: 300, inView: true }]);
  assert.ok(actions.slice(0, 500).every((action) => action === 'wait'));
  assert.deepEqual(actions.slice(500), ['hold', 'landed']);
});

void test('a rendered line out of view is scrolled to, then lands once it holds still in view', () => {
  assert.deepEqual(
    run([
      { top: 4000, inView: false },
      { top: 310, inView: true },
      { top: 300, inView: true },
      { top: 300, inView: true },
    ]),
    ['scroll', 'hold', 'hold', 'landed']
  );
});

void test('a line pushed out of view again by late rows above it is scrolled to again', () => {
  assert.deepEqual(
    run([
      { top: 300, inView: true },
      { top: 1900, inView: false },
      { top: 300, inView: true },
      { top: 300, inView: true },
    ]),
    ['hold', 'scroll', 'hold', 'landed']
  );
});

void test('a line does not land while the layout above it in the view is still to change, and is followed when that pushes it out', () => {
  // The review panel's jump fell short at the stream's end: the files above the line were placeholders. They drew a
  // few hundred milliseconds after the line held still, and the stream placed the rows after them frames later, which
  // pushed the line 1,800px below the view after the jump had landed.
  assert.deepEqual(
    run([
      { top: 300, inView: true, settlingAbove: true },
      { top: 300, inView: true, settlingAbove: true },
      { top: 300, inView: true, settlingAbove: true },
      { top: 2134, inView: false },
      { top: 300, inView: true },
      { top: 300, inView: true },
    ]),
    ['hold', 'hold', 'hold', 'scroll', 'hold', 'landed']
  );
});

void test('a line held for the layout above it lands after SETTLE_HOLD_MS even if that layout never comes to rest', () => {
  const settling = { top: 300, inView: true, settlingAbove: true };
  const frames = Math.ceil(SETTLE_HOLD_MS / 16) + 3;
  const actions = run(Array<LineRead>(frames).fill(settling));
  const landed = actions.indexOf('landed');
  // It would have landed on the second frame (16 ms): it holds from there for SETTLE_HOLD_MS, far short of the ceiling.
  assert.ok(actions.slice(0, landed).every((action) => action === 'hold'));
  assert.equal(landed, Math.ceil(SETTLE_HOLD_MS / 16) + 1);
  assert.ok(SETTLE_HOLD_MS < JUMP_CEILING_MS / 5);
  // The bound counts from the first held frame, across a push out of view and the scroll back.
  const pushed = run([settling, settling, { top: 2000, inView: false }, ...Array<LineRead>(frames).fill(settling)]);
  assert.equal(pushed.indexOf('landed'), Math.ceil(SETTLE_HOLD_MS / 16) + 1);
});

void test('it gives up only at the ceiling, and lands if the line holds still right then', () => {
  assert.equal(lookForLine({ still: 0 }, undefined, JUMP_CEILING_MS - 1).action, 'wait');
  assert.equal(lookForLine({ still: 0 }, undefined, JUMP_CEILING_MS).action, 'over');
  assert.equal(lookForLine({ still: 0 }, { top: 0, inView: false }, JUMP_CEILING_MS).action, 'over');
  assert.equal(lookForLine({ top: 5, still: 1 }, { top: 90, inView: true }, JUMP_CEILING_MS).action, 'over');
  assert.equal(lookForLine({ top: 90, still: 1 }, { top: 90, inView: true }, JUMP_CEILING_MS).action, 'landed');
  assert.equal(jumpOutOfTime(JUMP_CEILING_MS - 1), false);
});

void test('the stream holds a file for STREAM_HOLD_MS from the request, and at least that long once placed', () => {
  // Placed at once: STREAM_HOLD_MS from the request, as before.
  assert.equal(streamHolds({ asked: 1000, placedAt: 1000 }, 1000 + STREAM_HOLD_MS - 1), true);
  assert.equal(streamHolds({ asked: 1000, placedAt: 1000 }, 1000 + STREAM_HOLD_MS), false);
  // Placed just before STREAM_HOLD_MS: still a whole STREAM_HOLD_MS after placing.
  const late = { asked: 0, placedAt: STREAM_HOLD_MS - 1 };
  assert.equal(streamHolds(late, 2 * STREAM_HOLD_MS - 2), true);
  assert.equal(streamHolds(late, 2 * STREAM_HOLD_MS - 1), false);
});

void test('a line is in view inside the view, or, taller than the view, with its top in view or filling it', () => {
  const view = { top: 100, bottom: 600 };
  assert.equal(lineInView({ top: 200, bottom: 220 }, view), true);
  assert.equal(lineInView({ top: 90, bottom: 110 }, view), false, 'cut off at the top');
  assert.equal(lineInView({ top: 590, bottom: 610 }, view), false, 'cut off at the bottom');
  assert.equal(lineInView({ top: 700, bottom: 720 }, view), false);
  assert.equal(lineInView({ top: 150, bottom: 2000 }, view), true, 'taller, its top in view');
  assert.equal(lineInView({ top: 50, bottom: 2000 }, view), true, 'taller, filling the view');
  assert.equal(lineInView({ top: 50, bottom: 400 }, view), false, 'shorter than the view, its top cut off');
  assert.equal(lineInView({ top: -2000, bottom: 50 }, view), false, 'taller, but above the view');
});

void test('the stream keeps holding a file a slow machine has not rendered, then holds it a while once placed', () => {
  assert.equal(streamHolds({ asked: 0 }, 10_000), true);
  assert.equal(streamHolds({ asked: 0, placedAt: 10_000 }, 10_000 + STREAM_HOLD_MS - 1), true);
  assert.equal(streamHolds({ asked: 0, placedAt: 10_000 }, 10_000 + STREAM_HOLD_MS), false);
  // Never past the ceiling.
  assert.equal(streamHolds({ asked: 0 }, JUMP_CEILING_MS), false);
  assert.equal(streamHolds({ asked: 0, placedAt: JUMP_CEILING_MS - 10 }, JUMP_CEILING_MS), false);
});

void test('a released hold no longer holds, even inside its time', () => {
  assert.equal(streamHolds({ asked: 0, released: true }, 0), false);
  assert.equal(streamHolds({ asked: 0, placedAt: 0, released: true }, STREAM_HOLD_MS - 1), false);
});

void test('an eased jump lands exactly once it holds its place, and best-effort on a place never exact', () => {
  const base = { moving: false, still: 0, placed: 0, settleFrames: 30, elapsed: 0 };
  assert.equal(jumpPhase({ ...base, moving: true, placed: 40 }), 'on', 'still scrolling');
  assert.equal(jumpPhase({ ...base, still: 2, placed: 3 }), 'landed');
  assert.equal(jumpPhase({ ...base, placed: 29 }), 'on');
  assert.equal(jumpPhase({ ...base, placed: 30 }), 'best', 'reached but never exact: lands as best it can, as before');
  // No place found yet (its slice not rendered): it waits, however many frames, up to the ceiling only.
  assert.equal(jumpPhase({ ...base, elapsed: JUMP_CEILING_MS - 1 }), 'on');
  assert.equal(jumpPhase({ ...base, elapsed: JUMP_CEILING_MS }), 'over');
  assert.equal(jumpPhase({ ...base, placed: 5, elapsed: JUMP_CEILING_MS }), 'on', 'a place found settles by frames, not time');
});

void test('a jump to a range goes to its first line that shows, not a hidden one before it', () => {
  const lines = [
    { number: 37, box: true },
    { number: 35, box: false },
    { number: 36, box: true },
  ];
  assert.deepEqual(firstShownLine(lines, (l) => l.box), { number: 36, box: true, shown: true });
  // None shows: the first, as not shown, so the jump waits for a render instead of scrolling to it.
  assert.deepEqual(firstShownLine(lines, () => false), { number: 35, box: false, shown: false });
  assert.equal(firstShownLine([] as { number: number }[], () => true), undefined);
});

void test('a jump waits for its reveal while the read it needs goes on, then a few frames, and never past the ceiling', () => {
  const base = { pending: true, reading: false, framesWaited: 0, maxFrames: 10, elapsed: 0 };
  // Nothing asked, or the lines already rendered: no wait.
  assert.equal(waitsForReveal({ ...base, pending: false, reading: true }), false);
  // A read going on: waited for, however many frames, until the ceiling.
  assert.equal(waitsForReveal({ ...base, reading: true, framesWaited: 500, elapsed: JUMP_CEILING_MS - 1 }), true);
  assert.equal(waitsForReveal({ ...base, reading: true, elapsed: JUMP_CEILING_MS }), false);
  // The read ended (with lines or an error): a few frames for the lines to render, then the jump goes on.
  assert.equal(waitsForReveal({ ...base, framesWaited: 9 }), true);
  assert.equal(waitsForReveal({ ...base, framesWaited: 10 }), false);
});

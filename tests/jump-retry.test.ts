import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JUMP_CEILING_MS, STREAM_HOLD_MS, jumpOutOfTime, lookForLine, streamHolds, type LineLook, type LineRead } from '../lib/jump-retry';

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

void test('it gives up only at the ceiling, and lands if the line holds still right then', () => {
  assert.equal(lookForLine({ still: 0 }, undefined, JUMP_CEILING_MS - 1).action, 'wait');
  assert.equal(lookForLine({ still: 0 }, undefined, JUMP_CEILING_MS).action, 'over');
  assert.equal(lookForLine({ still: 0 }, { top: 0, inView: false }, JUMP_CEILING_MS).action, 'over');
  assert.equal(lookForLine({ top: 5, still: 1 }, { top: 90, inView: true }, JUMP_CEILING_MS).action, 'over');
  assert.equal(lookForLine({ top: 90, still: 1 }, { top: 90, inView: true }, JUMP_CEILING_MS).action, 'landed');
  assert.equal(jumpOutOfTime(JUMP_CEILING_MS - 1), false);
});

void test('the stream holds a file it has placed in time for STREAM_HOLD_MS from the request, as before', () => {
  const hold = { asked: 1000, placedAt: 1200 };
  assert.equal(streamHolds(hold, 1000 + STREAM_HOLD_MS - 1), true);
  assert.equal(streamHolds(hold, 1000 + STREAM_HOLD_MS), false);
});

void test('the stream keeps holding a file a slow machine has not rendered, then holds it a while once placed', () => {
  assert.equal(streamHolds({ asked: 0 }, 10_000), true);
  assert.equal(streamHolds({ asked: 0, placedAt: 10_000 }, 10_000 + STREAM_HOLD_MS - 1), true);
  assert.equal(streamHolds({ asked: 0, placedAt: 10_000 }, 10_000 + STREAM_HOLD_MS), false);
  // Never past the ceiling.
  assert.equal(streamHolds({ asked: 0 }, JUMP_CEILING_MS), false);
  assert.equal(streamHolds({ asked: 0, placedAt: JUMP_CEILING_MS - 10 }, JUMP_CEILING_MS), false);
});

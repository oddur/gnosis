import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TERMINAL_QUIET_MS,
  TERMINAL_REFRESH_GAP_MS,
  createQuietRefresh,
  type QuietRefreshTimers,
} from '../lib/terminal-refresh';

/** A clock the test moves: timers fire in order as it passes their time. */
function fakeClock() {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const clock: QuietRefreshTimers & { advance(ms: number): void; pending(): number } = {
    now: () => now,
    set(callback, ms) {
      timers.set(++next, { at: now + ms, callback });
      return next;
    },
    clear: (id) => void timers.delete(id as number),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= end)
          .sort((a, b) => a[1].at - b[1].at)
          .at(0);
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].callback();
      }
      now = end;
    },
    pending: () => timers.size,
  };
  return clock;
}

void test('the check runs once the terminal has been quiet for 1.5 s', () => {
  const clock = fakeClock();
  let runs = 0;
  const refresh = createQuietRefresh(() => runs++, { timers: clock });
  refresh.output();
  clock.advance(TERMINAL_QUIET_MS - 1);
  assert.equal(runs, 0);
  clock.advance(1);
  assert.equal(runs, 1);
  clock.advance(60_000);
  assert.equal(runs, 1, 'nothing new printed, nothing checked');
  assert.equal(clock.pending(), 0);
});

void test('output that keeps coming keeps pushing the check back', () => {
  const clock = fakeClock();
  let runs = 0;
  const refresh = createQuietRefresh(() => runs++, { timers: clock });
  for (let i = 0; i < 20; i++) {
    refresh.output();
    clock.advance(1_000);
  }
  assert.equal(runs, 0, 'a build printing every second never counts as quiet');
  clock.advance(500);
  assert.equal(runs, 1);
});

void test('checks are at most 5 s apart, however often the terminal goes quiet', () => {
  const clock = fakeClock();
  const at: number[] = [];
  const refresh = createQuietRefresh(() => at.push(clock.now()), { timers: clock });
  // A prompt every 2 s: quiet for 1.5 s each time.
  for (let i = 0; i < 10; i++) {
    refresh.output();
    clock.advance(2_000);
  }
  clock.advance(10_000);
  assert.ok(at.length >= 2);
  for (let i = 1; i < at.length; i++)
    assert.ok(at[i] - at[i - 1] >= TERMINAL_REFRESH_GAP_MS, `${at[i - 1]} → ${at[i]}`);
  assert.equal(at[0], TERMINAL_QUIET_MS);
});

void test('a disposed refresh never runs', () => {
  const clock = fakeClock();
  let runs = 0;
  const refresh = createQuietRefresh(() => runs++, { timers: clock });
  refresh.output();
  refresh.dispose();
  refresh.output();
  clock.advance(10_000);
  assert.equal(runs, 0);
  assert.equal(clock.pending(), 0);
});

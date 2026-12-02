import test from 'node:test';
import assert from 'node:assert/strict';
import { serialize } from 'node:v8';
import { groupSubjects, type QueueItem, type ReviewMember, type WorkbenchQueue } from '../lib/workbench';
import { stampQueue } from '../lib/workbench-revision';
import { applyQueueDelta, queueDelta } from '../lib/workbench-delta';
import {
  correlateInteractions, mainLoopReport, mainSpan, noteMainPhase, noteSystemSleep, noteSystemWake, recordMainSpan, resetMainLoopReport, startMainLoopMonitor,
  type DelayHistogram, type MainLoopHost, type MainLoopProfiler, type Profile,
} from '../src/main-blocking';

const member = (n: number, updatedAt = '2026-11-15T09:00:00Z'): ReviewMember => ({
  number: n, repo: 'owner/repo', baseRepo: 'owner/repo', headRepo: 'owner/repo', url: `https://github.com/owner/repo/pull/${n}`,
  title: `PR ${n}`, description: `Change ${n}. `.repeat(300), author: 'alice', role: 'watched', baseBranch: 'main', headBranch: `pr-${n}`,
  baseSha: 'base', headSha: `head-${n}`, merged: false, state: 'open', createdAt: '2026-11-01T12:00:00Z', updatedAt, labels: [],
  mergeable: true, isDraft: false, commitCount: 1, requestedReviewers: [], requestedTeams: [], mergeableState: 'clean', autoMerge: null, milestone: null,
});
const item = (n: number, updatedAt?: string): QueueItem => ({ subject: groupSubjects([member(n, updatedAt)])[0], attention: 'other' });
const queueOf = (items: QueueItem[]): WorkbenchQueue =>
  stampQueue({ items, starredItems: items.slice(0, 3), warnings: [], remaining: 0, filters: undefined, sync: { status: 'idle', checkedAt: 1 } }, []);

void test('a delta names unchanged rows by revision and rebuilds the same snapshot', () => {
  const before = queueOf(Array.from({ length: 540 }, (_, i) => item(i + 1)));
  const rows = Array.from({ length: 540 }, (_, i) => item(i + 1, i % 90 === 0 ? '2026-11-15T09:05:00Z' : undefined));
  const after = queueOf([rows[5], ...rows.filter((_, i) => i !== 5)]);
  const delta = queueDelta(before, after);
  assert.ok(delta);
  assert.equal(delta.items.filter((entry) => typeof entry !== 'string').length, 6, 'Only the six changed rows travel');
  // The receiver holds its own copy of the base, as the renderer store does.
  const held = structuredClone(before);
  const rebuilt = applyQueueDelta(held, structuredClone(delta));
  assert.ok(rebuilt);
  assert.deepEqual(rebuilt, after);
  assert.equal(rebuilt.items[2], held.items[1], 'Unchanged rows keep the receiver’s objects');
  const full = serialize(after).length;
  const small = serialize(delta).length;
  assert.ok(small * 10 < full, `The delta is a small part of the snapshot: ${small} of ${full} bytes`);
  // A receiver that holds another revision, or lacks a named row, reads a full snapshot instead.
  assert.equal(applyQueueDelta({ ...held, revision: 'other' }, delta), undefined);
  assert.equal(applyQueueDelta({ ...held, items: held.items.slice(2), starredItems: [] }, delta), undefined);
  assert.equal(queueDelta({ ...before, revision: undefined }, after), undefined);
});

void test('a change to a field outside the rows, such as the briefing budget, changes the revision and travels in the delta', () => {
  const rows = Array.from({ length: 20 }, (_, i) => item(i + 1));
  const budget = { limit: 10, used: 3, remaining: 7, resetsAt: '2026-11-16T23:00:00Z', repositories: {} };
  const before = queueOf(rows);
  const changes: [string, (queue: WorkbenchQueue) => WorkbenchQueue][] = [
    ['briefingBudget', (queue) => ({ ...queue, briefingBudget: budget })],
    ['remaining', (queue) => ({ ...queue, remaining: 4 })],
    ['warnings', (queue) => ({ ...queue, warnings: ['GitHub rate limit reached.'] })],
    ['savedViews', (queue) => ({ ...queue, savedViews: { views: [], counts: {} } as unknown as WorkbenchQueue['savedViews'] })],
    ['snoozedPrs', (queue) => ({ ...queue, snoozedPrs: [{ url: 'https://github.com/owner/repo/pull/1' }] as unknown as WorkbenchQueue['snoozedPrs'] })],
  ];
  for (const [field, change] of changes) {
    const after = stampQueue(change({ ...before, revision: undefined, parts: undefined }), []);
    assert.notEqual(after.revision, before.revision, `${field} changes the revision, so main never answers “same”`);
    const delta = queueDelta(before, after);
    assert.ok(delta);
    const rebuilt = applyQueueDelta(structuredClone(before), structuredClone(delta));
    assert.deepEqual(rebuilt?.[field as keyof WorkbenchQueue], after[field as keyof WorkbenchQueue], `${field} reaches the window`);
  }
});

let origins = 0;
/**
 * A stand-in event loop for the main-process monitor. Time moves only when the test says: `idle` turns the loop every
 * 25 ms, and `block` holds it for a while and then turns it once, as a busy or suspended process does. Its histogram
 * records each turn's delay past the interval, the way Node's does, including the gap since its last sample when it is
 * enabled again without a reset.
 */
function fakeLoop(profiles: Profile[] = []) {
  // Each loop has its own time range, so spans another test recorded never overlap this one's tasks.
  const timeOrigin = 1_000_000_000 * ++origins;
  let mono = 0;
  let wall = 1_800_000_000_000;
  const ticks = new Map<number, () => void>();
  const delays: number[] = [];
  let enabled = false;
  let sampledAt = 0;
  const histogram: DelayHistogram = {
    enable: () => { enabled = true; },
    disable: () => { enabled = false; },
    reset: () => { delays.length = 0; sampledAt = mono; },
    percentile: () => 0,
    get mean() { return 0; },
    get max() { return Math.max(0, ...delays) * 1e6; },
  };
  const profiler: MainLoopProfiler = { start() {}, stop: () => profiles.shift(), close() {} };
  const host: MainLoopHost = {
    now: () => mono,
    timeOrigin,
    wall: () => wall,
    every(ms, tick) {
      ticks.set(ms, tick);
      return () => ticks.delete(ms);
    },
    histogram: () => histogram,
    profiler: () => profiler,
    gc: false,
  };
  const turn = () => {
    if (enabled) {
      delays.push(Math.max(0, mono - sampledAt - 25));
      sampledAt = mono;
    }
    ticks.get(25)?.();
  };
  const pass = (ms: number) => { mono += ms; wall += ms; };
  return {
    host,
    epoch: () => timeOrigin + mono,
    now: () => mono,
    /** Time passes without the loop turning: blocking work, or a suspended process. */
    pass,
    idle(ms: number) {
      for (let i = 0; i < ms / 25; i++) { pass(25); turn(); }
    },
    block(ms: number) { pass(ms); turn(); },
    /** The loop turns now: the detector and the histogram see the time since their last turn. */
    turn,
    /** The wall clock moves on alone, as when the monotonic clock stops during a Mac's sleep. */
    jumpWall(ms: number) { wall += ms; },
  };
}

void test('main long tasks are detected, named by the spans inside them, and matched to delayed inputs', () => {
  const loop = fakeLoop();
  const stop = startMainLoopMonitor({ host: loop.host });
  try {
    resetMainLoopReport();
    loop.idle(50);
    noteMainPhase('cache-open');
    mainSpan('busy work', () => {
      // Many short parses, each under the 10 ms span threshold, add up inside one long task.
      for (let i = 0; i < 20; i++) {
        const start = loop.epoch();
        loop.pass(3);
        recordMainSpan('cache parse', start);
      }
      loop.pass(90);
    });
    loop.turn();
    loop.idle(50);
    const { longTasks, eventLoopDelay } = mainLoopReport();
    assert.equal(longTasks.length, 1, JSON.stringify(longTasks));
    const [task] = longTasks;
    assert.equal(task.duration, 150 - 25, 'The gap past the detector interval');
    assert.deepEqual(task.spans, [{ name: 'busy work', duration: 150 }]);
    assert.deepEqual(task.work, [{ name: 'busy work', ms: 150, count: 1 }, { name: 'cache parse', ms: 60, count: 20 }], 'Short work is summed by name');
    assert.equal(task.phase?.after, 'cache-open', 'The task names the startup phase it ran in');
    assert.equal(eventLoopDelay.max, 125);
    const [delayed, quick] = correlateInteractions(
      [
        { at: task.at + 10, inputDelay: 120 },
        { at: task.at + 10, inputDelay: 10 },
      ],
      longTasks
    );
    assert.equal(delayed.mainBlocked?.[0].at, task.at);
    assert.equal(quick.mainBlocked, undefined);
  } finally {
    stop();
  }
});

void test('sleep and a locked screen are never long tasks or the maximum event-loop delay', () => {
  const loop = fakeLoop();
  const stop = startMainLoopMonitor({ host: loop.host });
  try {
    resetMainLoopReport();
    loop.idle(50);
    // A suspended process does not turn its event loop: the clock moves on while the loop stands still.
    noteSystemSleep('suspend');
    loop.pass(400);
    noteSystemWake('suspend');
    loop.idle(75);
    // Locked, then asleep, then awake but still locked: nothing is measured until the screen unlocks.
    noteSystemSleep('lock-screen');
    noteSystemSleep('suspend');
    loop.pass(300);
    noteSystemWake('suspend');
    loop.idle(50);
    // A locked Mac can defer timers: the loop turns late while still locked.
    loop.block(300);
    noteSystemWake('lock-screen');
    loop.idle(75);
    const { longTasks, eventLoopDelay } = mainLoopReport();
    assert.deepEqual(longTasks, [], 'No long task while asleep or locked');
    assert.equal(eventLoopDelay.max, 0, 'The delay histogram skips the sleep and the lock');
    assert.equal(eventLoopDelay.sleeps, 2, 'Each wake starts the histogram again');
    // Awake again, real blocking is measured as before.
    loop.block(160);
    loop.idle(50);
    const after = mainLoopReport();
    assert.deepEqual(after.longTasks.map((task) => task.duration), [135], 'Blocking after waking is a long task');
    assert.equal(after.eventLoopDelay.max, 135);
  } finally {
    stop();
  }
});

void test('without a suspend event, a wall-clock jump is treated as sleep, not as a long task', () => {
  const loop = fakeLoop();
  const stop = startMainLoopMonitor({ host: loop.host });
  try {
    resetMainLoopReport();
    loop.idle(50);
    // The monotonic clock may stop while a Mac sleeps; the wall clock does not.
    loop.jumpWall(10 * 60_000);
    loop.idle(50);
    const { longTasks, eventLoopDelay } = mainLoopReport();
    assert.deepEqual(longTasks, []);
    assert.equal(eventLoopDelay.sleeps, 1, 'The jump counts as one sleep');
  } finally {
    stop();
  }
});

void test('the sampler names the functions inside a long task that no span covers', () => {
  // CPU samples every 5 ms while unnamedPeriodicWork, called from a timer, blocks the loop from 100 ms to 280 ms.
  const frame = (id: number, functionName: string, children?: number[]) => ({
    id, callFrame: { functionName, url: 'file:///app/main.js', lineNumber: id, columnNumber: 0 }, ...(children ? { children } : {}),
  });
  const samples = Array.from({ length: 36 }, () => 3);
  const profile: Profile = {
    nodes: [frame(1, '(root)', [2]), frame(2, 'listOnTimeout', [3]), frame(3, 'unnamedPeriodicWork')],
    startTime: 0,
    // Profile times are microseconds; the monitor lines its end up with the moment it stopped the profiler.
    endTime: 330_000,
    samples,
    timeDeltas: samples.map((_, i) => (i ? 5_000 : 100_000)),
  };
  const loop = fakeLoop([profile]);
  const stop = startMainLoopMonitor({ sampler: true, host: loop.host });
  try {
    resetMainLoopReport();
    loop.idle(100);
    loop.block(180);
    loop.idle(50);
    assert.equal(loop.now(), 330);
    const task = mainLoopReport().longTasks.find((t) => t.duration >= 150);
    assert.ok(task, 'The block is a long task');
    assert.deepEqual(task.spans, [], 'No span names it');
    assert.ok(task.profile, 'The sampler describes it');
    assert.equal(task.profile.samples, 36);
    assert.deepEqual(task.profile.self, [{ name: 'unnamedPeriodicWork main.js:4:1', ms: 180 }]);
    assert.deepEqual(task.profile.total.map((fn) => fn.name).sort(), ['listOnTimeout main.js:3:1', 'unnamedPeriodicWork main.js:4:1'], 'Callers count too');
  } finally {
    stop();
  }
});

void test('the real monitor, sampler and histogram start, report and stop', () => {
  // The logic is covered above with a stand-in loop; this checks the real clocks, histogram and inspector wire up.
  const stop = startMainLoopMonitor({ sampler: true });
  try {
    resetMainLoopReport();
    noteSystemSleep('suspend');
    noteSystemWake('suspend');
    const { eventLoopDelay, longTasks } = mainLoopReport();
    assert.equal(eventLoopDelay.sleeps, 1);
    assert.ok(Number.isFinite(eventLoopDelay.max) && Number.isFinite(eventLoopDelay.samplesFor));
    assert.ok(Array.isArray(longTasks));
  } finally {
    stop();
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import type { Octokit } from '@octokit/rest';
import { assertPerf, perfBudget } from './perf-budget';
import { setTimedSink } from '../lib/perf-trace';
import { createWorkbenchService, type WorkbenchPreferences } from '../src/workbench-service';
import { createMemoryStorage } from '../src/app-data-store';
import { mutedPrsName } from '../src/muted-pr-store';
import { groupSubjects, type ReviewMember, type WorkbenchQueue } from '../lib/workbench';
import { stampQueue } from '../lib/workbench-revision';
import { queueDelta } from '../lib/workbench-delta';
import { DEFAULT_CLAUDE_MODEL } from '../lib/models';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import {
  correlateInteractions, mainLoopReport, mainSpan, noteMainPhase, noteSystemSleep, noteSystemWake, recordMainSpan, resetMainLoopReport, startMainLoopMonitor,
  type DelayHistogram, type MainLoopHost, type MainLoopProfiler, type Profile,
} from '../src/main-blocking';

/**
 * The monitor on the real clocks, with a detector whose turns the test can wait for. The detector closes a measuring
 * window on each turn, so waiting for a turn after a piece of work measures that work on its own, however late the
 * runner fires the detector's timer.
 */
function watchedMonitor() {
  let turns = 0;
  let waiting: { after: number; resolve: () => void }[] = [];
  const host: MainLoopHost = {
    now: () => performance.now(),
    timeOrigin: performance.timeOrigin,
    wall: () => Date.now(),
    every(ms, tick) {
      // Not unref'd: a test awaits its turns. The monitor's stop clears it.
      const timer = setInterval(() => {
        tick();
        turns++;
        const ready = waiting.filter((w) => turns > w.after);
        waiting = waiting.filter((w) => turns <= w.after);
        for (const w of ready) w.resolve();
      }, ms);
      return () => clearInterval(timer);
    },
    histogram: () => monitorEventLoopDelay({ resolution: 10 }),
    profiler: () => {
      throw new Error('This test runs no sampler.');
    },
    gc: true,
  };
  const stop = startMainLoopMonitor({ host });
  /** Resolves after the detector's next turn, which measures everything that ran before it. */
  const turned = () => new Promise<void>((resolve) => waiting.push({ after: turns, resolve }));
  return { stop, turned };
}

/**
 * Main's share of background sync on a large queue (#345): 540 PRs with 4 KB descriptions and 649 muted PRs. For each
 * change main builds the queue for the broadcast and answers the window's read with a delta, serialized for IPC. The
 * main event loop must not block for 100 ms or more while this repeats.
 */
const now = Date.now();
const member = (n: number, description = 4_000): ReviewMember => ({
  number: n, repo: `owner/repo${n % 20}`, headRepo: `owner/repo${n % 20}`, baseRepo: `owner/repo${n % 20}`,
  url: `https://github.com/owner/repo${n % 20}/pull/${n}`, title: `PR ${n}`, description: `PR ${n} description. `.repeat(description / 20),
  author: n % 3 ? 'author' : 'me', role: 'watched', baseBranch: 'main', headBranch: `feature-${n}`, baseSha: 'b'.repeat(40),
  headSha: n.toString(16).padStart(40, '0'), merged: false, state: 'open', createdAt: new Date(now - 86_400_000).toISOString(),
  updatedAt: new Date(now - n * 60_000).toISOString(), labels: ['bug'], mergeable: null, isDraft: false, commitCount: 3,
  requestedReviewers: ['me'], requestedTeams: [], mergeableState: null, autoMerge: null, milestone: null,
});

void test('background changes on a large queue never block the main event loop for 100 ms', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-main-sync-'));
  const { stop, turned } = watchedMonitor();
  try {
    const subjects = groupSubjects(Array.from({ length: 540 }, (_, i) => member(i + 1)));
    const muted = Array.from({ length: 649 }, (_, i) => ({ seq: i, member: member(10_000 + i), mutedAt: new Date(now).toISOString() }));
    const storage = createMemoryStorage(
      new Map([
        ['workbench:me', JSON.stringify({ account: 'me', subjects, overrides: [], briefs: {}, day: '', used: 0 })],
        [mutedPrsName('me'), JSON.stringify({ entries: Object.fromEntries(muted.map((entry) => [entry.member.url, entry])) })],
      ])
    );
    const prefs: WorkbenchPreferences = { provider: 'claude', model: DEFAULT_CLAUDE_MODEL, watchedRepos: ['owner/repo1'], autoBriefings: false, briefingDailyLimit: 10 };
    const service = createWorkbenchService({
      directory: () => directory,
      storage,
      auth: () => ({ login: 'me', token: 'token' }),
      busy: () => true,
      client: () => {
        throw new Error('No GitHub requests.');
      },
      history: () => [],
      preferences: () => ({ ...prefs }),
    });
    let held: WorkbenchQueue = service.snapshot();
    const sizes: number[] = [];
    // The detector has measured the setup; the report starts after it.
    await turned();
    resetMainLoopReport();
    for (let round = 1; round <= 15; round++) {
      // Six PRs changed on GitHub; main stamps the queue it builds.
      const at = new Date(now + round * 1000).toISOString();
      const changed: WorkbenchQueue = stampQueue({
        ...held,
        revision: undefined,
        items: held.items.map((item, i) =>
          i % 90 === round % 90 ? { ...item, revision: undefined, subject: { ...item.subject, members: item.subject.members.map((m) => ({ ...m, updatedAt: at })) } } : item
        ),
      }, [], { reuseMembers: true });
      mainSpan('sync change', () => {
        service.snapshot();
        const delta = queueDelta(held, changed);
        assert.ok(delta);
        sizes.push(v8.serialize(delta).length);
      });
      held = changed;
      // Each change is measured on its own: the detector turns between them, as the sync's changes arrive apart.
      await turned();
    }
    const { longTasks, eventLoopDelay } = mainLoopReport();
    const worst = Math.max(0, ...longTasks.map((t) => t.duration));
    console.log(`main event loop during 15 changes: longest block ${worst} ms, p99 ${eventLoopDelay.p99} ms; delta ${Math.max(...sizes)} bytes`);
    assertPerf('main event loop: longest block during 15 sync changes', worst, perfBudget(100), { detail: JSON.stringify(longTasks) });
    assert.ok(Math.max(...sizes) < 200_000, 'Each change sends a small delta, not the whole queue');
    assert.ok(v8.serialize(held).length > 2_000_000, 'The full queue is the large payload the delta replaces');
  } finally {
    stop();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

/**
 * Discovery on a large queue (#345). After every batch of five PR reads, discovery regroups the whole queue into stacks
 * and saves its progress. A heavy user's export showed a 355 ms main-process block every 12-30 s that no span named:
 * the regrouping was quadratic in the queue's size. Between batches the main event loop must stay responsive.
 */
void test('discovery batches on a queue of 3,000 PRs never block the main event loop for 100 ms', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-main-discovery-'));
  const { stop, turned } = watchedMonitor();
  try {
    // Stacks of up to four PRs across 30 repositories, as a monorepo team's queue has.
    const saved = Array.from({ length: 3000 }, (_, i): ReviewMember => {
      const n = i + 1, repo = `owner/repo${n % 30}`;
      return { ...member(n, 500), repo, headRepo: repo, baseRepo: repo, url: `https://github.com/${repo}/pull/${n}`, author: 'author',
        role: 'review-requested', baseBranch: n % 4 && n > 30 ? `feature-${n - 30}` : 'main' };
    });
    const subjects = groupSubjects(saved);
    assert.ok(subjects.some((subject) => subject.kind === 'stack' && subject.members.length >= 3), 'The queue holds stacks');
    const storage = createMemoryStorage(new Map([['workbench:me', JSON.stringify({ account: 'me', subjects, overrides: [], briefs: {}, day: '', used: 0 })]]));
    // Fifteen PRs changed on GitHub: three batches of reads.
    const changed = saved.slice(0, 15);
    const later = new Date(now + 60_000).toISOString();
    const pull = (m: ReviewMember) => ({
      title: m.title, body: m.description, user: { login: m.author }, html_url: m.url, state: 'open', merged: false, draft: false,
      base: { ref: m.baseBranch, sha: m.baseSha, repo: { full_name: m.repo, archived: false } },
      head: { ref: m.headBranch, sha: m.headSha, repo: { full_name: m.repo } }, created_at: m.createdAt, updated_at: later,
      labels: [], mergeable: null, commits: 3, requested_reviewers: [{ login: 'me' }], requested_teams: [], mergeable_state: null,
      auto_merge: null, milestone: null, comments: 0, review_comments: 0, assignees: [],
    });
    // Each read answers after a network turn, as GitHub does, so batches run in separate tasks.
    // timing-ok: latency of the fake GitHub; no check waits on it
    const network = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 5));
    const found = (q: string) => (q.includes('review-requested') ? changed : []);
    const client = {
      search: {
        issuesAndPullRequests: ({ q }: { q: string }) => network({ data: { total_count: found(q).length, incomplete_results: false,
          items: found(q).map((m) => ({ number: m.number, title: m.title, html_url: m.url, repository_url: `https://api.github.com/repos/${m.repo}`,
            user: { login: m.author }, updated_at: later, draft: false, state: 'open', pull_request: {} })) } }),
      },
      pulls: {
        get: ({ owner, repo, pull_number }: { owner: string; repo: string; pull_number: number }) =>
          network({ data: pull(changed.find((m) => m.url === `https://github.com/${owner}/${repo}/pull/${pull_number}`) ?? changed[0]) }),
        list: () => network({ data: [] }),
      },
    } as unknown as Octokit;
    const prefs: WorkbenchPreferences = { provider: 'claude', model: DEFAULT_CLAUDE_MODEL, watchedRepos: [], autoBriefings: false, briefingDailyLimit: 10 };
    const service = createWorkbenchService({
      directory: () => directory, storage, auth: () => ({ login: 'me', token: 'token' }), busy: () => true,
      client: () => client, history: () => [], preferences: () => ({ ...prefs }),
    });
    service.snapshot();
    await turned();
    resetMainLoopReport();
    await service.queue(true);
    const { longTasks } = mainLoopReport();
    const worst = Math.max(0, ...longTasks.map((t) => t.duration));
    const durations = longTasks.map((t) => t.duration).sort((a, b) => a - b);
    console.log(`main event loop during a discovery of 15 changed PRs in a queue of 3,000: ${durations.length} long tasks, ` +
      `median ${durations[durations.length >> 1] ?? 0} ms, longest ${worst} ms`);
    const updated = service.snapshot().items.flatMap((item) => item.subject.members).find((m) => m.url === changed[0].url);
    assert.equal(updated?.updatedAt, later, 'Discovery saved the changed PRs');
    // The regression this guards regrouped the whole queue after every batch: median 421 ms, every batch over 350 ms.
    // A shared two-core runner adds the odd GC or scheduling stall to an otherwise quiet run, so check that blocking is
    // rare and short, not that no single task ever crosses the line.
    const over = durations.filter((d) => d >= perfBudget(100));
    assertPerf(`main event loop: tasks of ${perfBudget(100)} ms or more during discovery`, over.length, 1, { unit: 'tasks', detail: JSON.stringify(longTasks) });
    assertPerf('main event loop: longest block during discovery', worst, perfBudget(250), { detail: JSON.stringify(longTasks) });
  } finally {
    stop();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

/**
 * Every queue broadcast makes each window list activity. Listing activity built the whole queue again, so each change
 * cost main two queue builds (#345). With the broadcast's queue it builds none.
 */
void test('listing activity with the queue a broadcast just built builds no other queue', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-main-activity-'));
  const labels: string[] = [];
  try {
    const subjects = groupSubjects(Array.from({ length: 300 }, (_, i) => member(i + 1, 200)));
    const storage = createMemoryStorage(new Map([['workbench:me', JSON.stringify({ account: 'me', subjects, overrides: [], briefs: {}, day: '', used: 0 })]]));
    const prefs: WorkbenchPreferences = { provider: 'claude', model: DEFAULT_CLAUDE_MODEL, watchedRepos: [], autoBriefings: false, briefingDailyLimit: 10 };
    const service = createWorkbenchService({
      directory: () => directory, storage, auth: () => ({ login: 'me', token: 'token' }), busy: () => true,
      client: () => { throw new Error('No GitHub requests.'); }, history: () => [], preferences: () => ({ ...prefs }),
    });
    setTimedSink((label) => labels.push(label));
    const broadcast = service.snapshot();
    labels.length = 0;
    const listed = service.activity(broadcast);
    assert.deepEqual(labels.filter((label) => label === 'view'), [], 'The broadcast queue is reused');
    assert.deepEqual(service.activity(), listed, 'The same tasks as building the queue');
    assert.equal(labels.filter((label) => label === 'view').length, 1);
  } finally {
    setTimedSink(undefined);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// The main-loop monitor's own rules, on a stand-in loop whose time moves only when the test says.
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
    const { eventLoopDelay } = mainLoopReport();
    assert.equal(eventLoopDelay.sleeps, 1);
    assert.ok(Number.isFinite(eventLoopDelay.max) && Number.isFinite(eventLoopDelay.samplesFor));
  } finally {
    stop();
  }
});

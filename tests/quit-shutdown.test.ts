import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  createPrepareQuit,
  createQuitGate,
  stopForQuit,
  type QuitParticipant,
  type QuitTimers,
} from '../src/quit-shutdown';
import { createChildProcessRegistry } from '../lib/child-processes';
import { createActivityService } from '../src/activity-service';

/** A clock the test moves: `fire` runs the deadline timer, if one is set. */
function fakeTimers() {
  const timers = new Map<number, { callback: () => void; ms: number }>();
  let next = 0;
  const api: QuitTimers & { fire(): void; set(): number[] } = {
    setTimeout(callback, ms) {
      timers.set(++next, { callback, ms });
      return next;
    },
    clearTimeout(timer) {
      timers.delete(timer as number);
    },
    fire() {
      for (const [id, { callback }] of [...timers]) {
        timers.delete(id);
        callback();
      }
    },
    set: () => [...timers.values()].map((timer) => timer.ms),
  };
  return api;
}

/** A worker owner whose stop settles when the test says it exited. */
function fakeWorker(name: string, log: string[]) {
  let exit = () => {};
  const participant: QuitParticipant & { exit(): void } = {
    name,
    stop: () => {
      log.push(`stop ${name}`);
      return new Promise<void>((resolve) => {
        exit = resolve;
      });
    },
    kill: () => log.push(`kill ${name}`),
    exit: () => exit(),
  };
  return participant;
}

/** Lets every settled promise run its callbacks. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

void test('every worker is asked to stop; one that exits in time is not killed, a hung one is killed at the deadline', async () => {
  const log: string[] = [];
  const timers = fakeTimers();
  const prompt = fakeWorker('prompt', log);
  const hung = fakeWorker('hung', log);
  const done = stopForQuit([prompt, hung], { deadlineMs: 2_000, timers, log: () => {} });
  assert.deepEqual(log, ['stop prompt', 'stop hung'], 'both are asked at once, in parallel');
  assert.deepEqual(timers.set(), [2_000], 'one deadline for all of them');
  prompt.exit();
  await flush();
  assert.deepEqual(log, ['stop prompt', 'stop hung'], 'nothing is killed before the deadline');
  timers.fire();
  const result = await done;
  assert.deepEqual(log, ['stop prompt', 'stop hung', 'kill hung']);
  assert.deepEqual(result, { stopped: ['prompt'], killed: ['hung'] });
});

void test('when every worker exits in time, the deadline is cleared and nothing is killed', async () => {
  const log: string[] = [];
  const timers = fakeTimers();
  const a = fakeWorker('a', log);
  const b = fakeWorker('b', log);
  const done = stopForQuit([a, b], { timers });
  a.exit();
  b.exit();
  assert.deepEqual(await done, { stopped: ['a', 'b'], killed: [] });
  assert.deepEqual(timers.set(), [], 'the deadline timer is cleared');
  assert.ok(!log.some((line) => line.startsWith('kill')));
});

void test('a stop that throws is killed at once and does not hold up the others; a kill that throws is logged', async () => {
  const log: string[] = [];
  const warnings: string[] = [];
  const timers = fakeTimers();
  const healthy = fakeWorker('healthy', log);
  const throwing: QuitParticipant = {
    name: 'throwing',
    stop: () => {
      throw new Error('boom');
    },
    kill: () => {
      log.push('kill throwing');
      throw new Error('kill failed');
    },
  };
  const rejecting: QuitParticipant = { name: 'rejecting', stop: () => Promise.reject(new Error('no')) };
  const done = stopForQuit([throwing, rejecting, healthy], { timers, log: (message) => warnings.push(message) });
  await flush();
  assert.deepEqual(log, ['kill throwing', 'stop healthy'], 'killed without waiting for the deadline');
  healthy.exit();
  assert.deepEqual(await done, { stopped: ['healthy'], killed: ['throwing', 'rejecting'] });
  assert.ok(warnings.some((line) => line.includes('Could not end throwing')));
});

void test('the quit gate holds the first quit, prepares once, and quits once; later quits pass', async () => {
  let prepared = 0;
  let quits = 0;
  let finish: (proceed: boolean) => void = () => {};
  const gate = createQuitGate({
    prepare: () => {
      prepared++;
      return new Promise<boolean>((resolve) => {
        finish = resolve;
      });
    },
    quit: () => quits++,
  });
  const held = () => {
    let prevented = false;
    gate.beforeQuit({ preventDefault: () => (prevented = true) });
    return prevented;
  };
  assert.ok(held(), 'the first quit is held');
  assert.ok(held(), 'a second Cmd+Q while preparing is held too');
  assert.equal(prepared, 1, 'prepare runs once, however many quits ask');
  finish(true);
  await flush();
  assert.equal(quits, 1, 'the gate quits again exactly once');
  assert.ok(gate.isOpen());
  assert.equal(held(), false, 'the quit it started passes, so quitting never loops');
  assert.equal(prepared, 1);
});

void test('a quit the user cancels leaves the gate shut, and the next quit prepares again', async () => {
  const answers = [false, true];
  let quits = 0;
  const gate = createQuitGate({ prepare: () => Promise.resolve(answers.shift() ?? true), quit: () => quits++ });
  gate.beforeQuit({ preventDefault: () => {} });
  await flush();
  assert.equal(quits, 0);
  assert.equal(gate.isOpen(), false);
  gate.beforeQuit({ preventDefault: () => {} });
  await flush();
  assert.equal(quits, 1);
});

void test('a prepare that throws still lets the app quit', async () => {
  let quits = 0;
  const gate = createQuitGate({
    prepare: () => Promise.reject(new Error('broken')),
    quit: () => quits++,
    log: () => {},
  });
  gate.beforeQuit({ preventDefault: () => {} });
  await flush();
  assert.equal(quits, 1);
});

/** The real preparation, with a save the test finishes and a worker whose stop the deadline ends. */
function preparation(log: string[]) {
  const timers = fakeTimers();
  const worker = fakeWorker('worker', log);
  let finishSave: (saved: boolean) => void = () => {};
  const prepare = createPrepareQuit({
    refuse: () => log.push('refuse new work'),
    allow: () => log.push('allow new work'),
    save: () => {
      log.push('save started');
      return new Promise<boolean>((resolve) => {
        finishSave = (saved) => {
          log.push(saved ? 'saved' : 'kept open');
          resolve(saved);
        };
      });
    },
    stop: () => {
      const stopping = stopForQuit([worker], { timers, log: () => {} });
      timers.fire();
      return stopping;
    },
  });
  return { prepare, finishSave: (saved: boolean) => finishSave(saved) };
}

void test('saves finish before any worker is stopped or killed, and new work is refused from the start', async () => {
  const log: string[] = [];
  const { prepare, finishSave } = preparation(log);
  const gate = createQuitGate({ prepare, quit: () => log.push('quit') });
  gate.beforeQuit({ preventDefault: () => {} });
  assert.ok(gate.isPreparing());
  await flush();
  assert.deepEqual(log, ['refuse new work', 'save started'], 'no worker is touched while the save runs');
  finishSave(true);
  await flush();
  assert.deepEqual(log, ['refuse new work', 'save started', 'saved', 'stop worker', 'kill worker', 'quit']);
  assert.ok(!gate.isPreparing() && gate.isOpen());
});

void test('Keep open: nothing is stopped, new work is allowed again, and the app stays up', async () => {
  const log: string[] = [];
  const { prepare, finishSave } = preparation(log);
  const gate = createQuitGate({ prepare, quit: () => log.push('quit') });
  gate.beforeQuit({ preventDefault: () => {} });
  await flush();
  finishSave(false);
  await flush();
  assert.deepEqual(log, ['refuse new work', 'save started', 'kept open', 'allow new work']);
  assert.ok(!gate.isOpen() && !gate.isPreparing());
});

void test('an update restart that joins a running quit installs; the gate does not quit as well', async () => {
  const log: string[] = [];
  let finish: (proceed: boolean) => void = () => {};
  const gate = createQuitGate({
    prepare: () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    quit: () => log.push('quit'),
  });
  gate.beforeQuit({ preventDefault: () => {} });
  const update = gate.prepare().then((ready) => ready && log.push('quitAndInstall'));
  finish(true);
  await update;
  await flush();
  assert.deepEqual(log, ['quitAndInstall']);
});

/** A child process: `exit` is what the test emits when it ends. */
class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  signals: (NodeJS.Signals | undefined)[] = [];
  constructor(readonly pid: number | undefined) {
    super();
  }
  kill(signal?: NodeJS.Signals) {
    this.signals.push(signal);
    return true;
  }
  end() {
    this.exitCode = 0;
    this.emit('exit', 0, null);
  }
}

void test('child processes get SIGTERM, then SIGKILL at the deadline; one that exits is not killed', async () => {
  const processes = createChildProcessRegistry({ platform: 'darwin' });
  const prompt = new FakeChild(1);
  const stubborn = new FakeChild(2);
  processes.trackChild(prompt);
  processes.trackChild(stubborn);
  processes.trackChild(new FakeChild(undefined)); // A binary that wasn't found: nothing to stop.
  assert.equal(processes.size(), 2);
  const timers = fakeTimers();
  const done = stopForQuit([{ name: 'child processes', stop: () => processes.stop(), kill: () => processes.kill() }], {
    timers,
    log: () => {},
  });
  assert.deepEqual(prompt.signals, ['SIGTERM']);
  assert.deepEqual(stubborn.signals, ['SIGTERM']);
  prompt.end();
  await flush();
  assert.equal(processes.size(), 1);
  timers.fire();
  await done;
  assert.deepEqual(prompt.signals, ['SIGTERM'], 'an exited process is not killed');
  assert.deepEqual(stubborn.signals, ['SIGTERM', 'SIGKILL']);
});

void test('a process group is signalled as a group; a process started while quitting is stopped at once', () => {
  const sent: [number, NodeJS.Signals][] = [];
  const processes = createChildProcessRegistry({ platform: 'linux', signal: (pid, name) => sent.push([pid, name]) });
  const group = new FakeChild(7);
  processes.trackChild(group, { group: true });
  void processes.stop();
  assert.deepEqual(sent, [[-7, 'SIGTERM']]);
  assert.deepEqual(group.signals, [], 'the group signal reached it');
  processes.kill();
  assert.deepEqual(sent, [
    [-7, 'SIGTERM'],
    [-7, 'SIGKILL'],
  ]);
  const late = new FakeChild(8);
  processes.trackChild(late);
  assert.deepEqual(late.signals, ['SIGTERM'], 'refused: asked to exit as it starts');
});

/** A Windows registry whose taskkill calls the test answers. */
function windowsRegistry() {
  const calls: { pid: number; force: boolean; done: (confirmed: boolean) => void }[] = [];
  const processes = createChildProcessRegistry({
    platform: 'win32',
    killTree: (pid, force, done) => calls.push({ pid, force, done }),
  });
  return { processes, calls, sent: () => calls.map(({ pid, force }) => `${pid}${force ? ' /F' : ''}`) };
}

void test('on Windows a process tree gets taskkill /T first, and taskkill /T /F at the deadline', () => {
  const { processes, sent } = windowsRegistry();
  const proc = new FakeChild(42);
  processes.trackChild(proc);
  void processes.stop();
  assert.deepEqual(sent(), ['42'], 'a graceful tree stop first');
  assert.deepEqual(proc.signals, [], 'never a plain kill, which would stop only a shim');
  processes.kill();
  assert.deepEqual(sent(), ['42', '42 /F']);
});

void test('on Windows a shim that exits before its tree stop is confirmed still gets the forced tree kill', async () => {
  const { processes, calls, sent } = windowsRegistry();
  const shim = new FakeChild(7);
  processes.trackChild(shim, { tree: true });
  void processes.stop();
  calls[0].done(false);
  shim.end();
  await flush();
  assert.equal(processes.size(), 1, 'the process behind the shim may still run');
  processes.kill();
  assert.deepEqual(sent(), ['7', '7 /F']);
  await flush();
  assert.equal(processes.size(), 0);
});

void test('on Windows a confirmed tree stop, or a process started without a shim, is done when it exits', async () => {
  const { processes, calls } = windowsRegistry();
  const shim = new FakeChild(7);
  const direct = new FakeChild(8);
  processes.trackChild(shim, { tree: true });
  processes.trackChild(direct);
  const stopping = processes.stop();
  shim.end();
  calls[0].done(true);
  direct.end();
  await stopping;
  assert.equal(processes.size(), 0);
});

void test('quitting cancels every active task that can be cancelled, even when one cancel throws', () => {
  const activities = createActivityService();
  const cancelled: string[] = [];
  const start = (id: string, cancel?: () => void) =>
    activities.start({ id, kind: 'exploration', title: id, detail: '' } as Parameters<typeof activities.start>[0], {
      cancel,
    });
  start('a', () => {
    throw new Error('gone');
  });
  start('b', () => cancelled.push('b'));
  start('c');
  start('d', () => cancelled.push('d'));
  activities.finish('d', 'completed', 'done');
  activities.cancelAll();
  assert.deepEqual(cancelled, ['b']);
});

void test('the child process stop settles once every process has exited, one started while quitting too', async () => {
  const processes = createChildProcessRegistry({ platform: 'darwin' });
  const first = new FakeChild(1);
  processes.trackChild(first);
  let settled = false;
  const stopping = processes.stop().then(() => (settled = true));
  const late = new FakeChild(2);
  processes.trackChild(late);
  first.end();
  await flush();
  assert.equal(settled, false, 'the late process is still running');
  late.end();
  await stopping;
  assert.equal(processes.size(), 0);
});

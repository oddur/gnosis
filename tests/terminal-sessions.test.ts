import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { listedWorktree, type LocalWorkSnapshot } from '../lib/local-work';
import {
  TERMINAL_BATCH_MS,
  TERMINAL_DISPOSE_MS,
  TERMINAL_WRITE_LIMIT,
  createTerminalSessions,
  quitStopsQuestion,
  removedWorktreeNotice,
  removedWorktrees,
  type TerminalHost,
  type TerminalSpawn,
} from '../lib/terminal-sessions';

const snapshot: LocalWorkSnapshot = {
  refreshing: false,
  checkedAt: 0,
  repos: [
    {
      repo: 'klang/engine',
      clonePath: '/src/engine',
      remote: 'origin',
      worktrees: [
        { path: '/src/engine', main: true, detached: false },
        { path: '/src/engine-wt/feature', branch: 'feature', main: false, detached: false },
        {
          path: '/src/engine-wt/gone',
          branch: 'gone',
          main: false,
          detached: false,
          prunable: 'gitdir file points to non-existent location',
        },
      ],
    },
  ],
};
const known = (repo: unknown, folder: unknown) =>
  listedWorktree(snapshot, repo, folder, (value) => path.posix.resolve(value));

/** A fake PTY host and clock: spawns, writes and kills are recorded; timers run when the test says. */
function setup() {
  const spawned: { id: string; options: TerminalSpawn }[] = [];
  const writes: { id: string; data: string }[] = [];
  const resizes: { id: string; cols: number; rows: number }[] = [];
  const kills: string[] = [];
  const sent: { owner: number; channel: string; payload: unknown }[] = [];
  const started: { pid: number; exited: Promise<void> }[] = [];
  const pending = new Map<number, () => void>();
  let timer = 0;
  const host: TerminalHost = {
    spawn: (id, options) => spawned.push({ id, options }),
    write: (id, data) => writes.push({ id, data }),
    resize: (id, cols, rows) => resizes.push({ id, cols, rows }),
    kill: (id) => kills.push(id),
  };
  let next = 0;
  const sessions = createTerminalSessions({
    host,
    worktree: known,
    shell: () => ({ file: '/bin/zsh', args: ['-l'] }),
    env: () => ({ TERM_PROGRAM: 'gnosis' }),
    send: (owner: number, channel: string, payload: unknown) => sent.push({ owner, channel, payload }),
    started: (pid, exited) => started.push({ pid, exited }),
    newId: () => `t${++next}`,
    timers: {
      set: (callback, ms) => {
        assert.ok(ms === TERMINAL_BATCH_MS || ms === TERMINAL_DISPOSE_MS, `timer of ${ms} ms`);
        pending.set(++timer, callback);
        return timer;
      },
      clear: (id) => pending.delete(id as number),
    },
  });
  const flush = () => {
    const due = [...pending.values()];
    pending.clear();
    due.forEach((callback) => callback());
  };
  return { sessions, spawned, writes, resizes, kills, sent, started, flush };
}

void test('a terminal opens only in a worktree Local work lists, never a conflict, PR-action or unknown folder', () => {
  const { sessions, spawned } = setup();
  const opened = sessions.open(1, 'klang/engine', '/src/engine-wt/feature/');
  assert.equal(opened.title, 'Terminal 1');
  assert.deepEqual(spawned[0].options, {
    file: '/bin/zsh',
    args: ['-l'],
    cwd: '/src/engine-wt/feature',
    env: { TERM_PROGRAM: 'gnosis' },
    cols: 80,
    rows: 24,
  });
  for (const [repo, folder] of [
    ['klang/engine', '/tmp/gnosis-conflicts/restack-1'],
    ['klang/engine', '/src/engine-wt/gone'],
    ['klang/engine', '/src/engine-wt/feature/../../../etc'],
    ['klang/other', '/src/engine-wt/feature'],
    ['klang/engine', 42],
    [undefined, '/src/engine'],
  ])
    assert.throws(
      () => sessions.open(1, repo, folder),
      /not listed under Local work|Invalid worktree/,
      `${String(repo)} ${String(folder)}`
    );
  assert.equal(spawned.length, 1, 'nothing else was spawned');
  assert.throws(() => sessions.list('klang/engine', '/etc'), /not listed/);
  assert.throws(
    () => sessions.attach(1, 'klang/engine', '/src/engine', opened.id),
    /closed/,
    'a terminal attaches only in its own worktree'
  );
});

void test('at most four terminals per worktree, numbered by the lowest free number', () => {
  const { sessions } = setup();
  const ids = [1, 2, 3, 4].map(() => sessions.open(1, 'klang/engine', '/src/engine').id);
  assert.throws(() => sessions.open(1, 'klang/engine', '/src/engine'), /4 terminals/);
  assert.equal(
    sessions.open(1, 'klang/engine', '/src/engine-wt/feature').title,
    'Terminal 1',
    'another worktree counts apart'
  );
  sessions.close('klang/engine', '/src/engine', ids[1]);
  assert.equal(sessions.open(1, 'klang/engine', '/src/engine').title, 'Terminal 2');
});

void test('writes: from the owning window only, at most 64 KiB, and never to an exited shell', () => {
  const { sessions, writes, resizes, kills } = setup();
  const { id } = sessions.open(7, 'klang/engine', '/src/engine');
  assert.equal(sessions.write(7, id, 'ls\r'), true);
  assert.equal(sessions.write(8, id, 'rm -rf ~\r'), false, 'another window');
  assert.equal(sessions.write(7, id, 'x'.repeat(TERMINAL_WRITE_LIMIT)), true, 'exactly the limit');
  assert.equal(sessions.write(7, id, 'x'.repeat(TERMINAL_WRITE_LIMIT + 1)), false, 'over the limit');
  assert.equal(sessions.write(7, id, { toString: () => 'ls' }), false, 'not a string');
  assert.equal(sessions.write(7, 'nope', 'ls'), false);
  assert.deepEqual(
    writes.map((write) => write.data.length),
    [3, TERMINAL_WRITE_LIMIT]
  );
  // Sizes are clamped; nonsense is refused.
  assert.equal(sessions.resize(7, id, 100_000, 0), true);
  assert.equal(sessions.resize(7, id, '80', 24), false);
  assert.equal(sessions.resize(8, id, 80, 24), false);
  assert.deepEqual(resizes, [{ id, cols: 1000, rows: 1 }]);
  sessions.events.exit(id, 0);
  assert.equal(sessions.write(7, id, 'ls\r'), false);
  assert.equal(sessions.close('klang/engine', '/src/engine-wt/feature', id), false, 'only in its own worktree');
  assert.throws(() => sessions.close('klang/engine', '/tmp/elsewhere', id), /not listed/);
  assert.equal(sessions.close('klang/engine', '/src/engine', id), true, 'any window may close it');
  assert.deepEqual(kills, [], 'an exited shell is not killed again');
});

void test('output is batched to the owner, kept in the ring, and replayed to the window that attaches next', () => {
  const { sessions, sent, flush } = setup();
  const { id } = sessions.open(1, 'klang/engine', '/src/engine');
  sessions.events.data(id, 'hello ');
  sessions.events.data(id, 'world\r\n');
  assert.equal(sent.length, 0, 'held for one batch');
  flush();
  assert.deepEqual(sent, [{ owner: 1, channel: 'terminal-output', payload: { id, data: 'hello world\r\n', end: 13 } }]);
  // A window reopened: it takes over, and its snapshot already holds what was pending for the old one.
  sessions.events.data(id, 'pending');
  const attach = sessions.attach(2, 'klang/engine', '/src/engine', id);
  assert.deepEqual(attach, { data: 'hello world\r\npending', end: 20, replay: false, exited: false });
  // A later attach replays output a screen already answered: its queries must not be answered again.
  assert.equal(sessions.attach(2, 'klang/engine', '/src/engine', id).replay, true);
  flush();
  assert.equal(sent.length, 1, 'the pending batch is not sent twice');
  sessions.events.data(id, '$ ');
  flush();
  assert.deepEqual(sent.at(-1), { owner: 2, channel: 'terminal-output', payload: { id, data: '$ ', end: 22 } });
  assert.equal(sessions.write(1, id, 'ls'), false, 'the old window no longer owns it');
  // The exit flushes what is left first.
  sessions.events.data(id, 'bye');
  sessions.events.exit(id, 3);
  assert.deepEqual(
    sent.slice(-2).map((entry) => entry.channel),
    ['terminal-output', 'terminal-exit']
  );
  assert.deepEqual(sessions.list('klang/engine', '/src/engine'), [{ id, title: 'Terminal 1', exitCode: 3 }]);
  assert.equal(sessions.running(), 0);
});

void test('every shell is tracked until it exits, so quitting stops it; closing a worktree ends its shells', async () => {
  const { sessions, started, kills } = setup();
  const a = sessions.open(1, 'klang/engine', '/src/engine').id;
  const b = sessions.open(1, 'klang/engine', '/src/engine-wt/feature').id;
  sessions.events.spawned(a, 101);
  sessions.events.spawned(b, 102);
  assert.deepEqual(
    started.map((entry) => entry.pid),
    [101, 102]
  );
  sessions.events.exit(a, 0);
  await started[0].exited;
  assert.equal(sessions.runningIn('/src/engine-wt/feature'), 1);
  let gone = false;
  void started[1].exited.then(() => (gone = true));
  sessions.closeFolder('/src/engine-wt/feature');
  assert.deepEqual(kills, [b]);
  await Promise.resolve();
  assert.equal(gone, false, 'closed is not exited: still tracked, so the deadline can still kill it');
  sessions.events.exit(b, null);
  await started[1].exited;
  assert.deepEqual(sessions.places(), [{ repo: 'klang/engine', folder: '/src/engine' }]);
  // The host died: every shell it ran is reported ended.
  const c = sessions.open(1, 'klang/engine', '/src/engine-wt/feature').id;
  sessions.hostExited();
  assert.equal(sessions.list('klang/engine', '/src/engine-wt/feature')[0].exitCode, null);
  assert.equal(sessions.write(1, c, 'ls'), false);
});

void test('a shell closed before it started is still tracked and killed; dispose settles on the real exits', async () => {
  const { sessions, started, kills } = setup();
  const a = sessions.open(1, 'klang/engine', '/src/engine').id;
  const b = sessions.open(1, 'klang/engine', '/src/engine').id;
  sessions.events.spawned(b, 202);
  sessions.close('klang/engine', '/src/engine', a);
  sessions.events.spawned(a, 201);
  assert.deepEqual(
    started.map((entry) => entry.pid),
    [202, 201],
    'the late spawn is tracked'
  );
  assert.deepEqual(kills, [a, a], 'and asked to end again');
  let disposed = false;
  const disposing = sessions.dispose().then(() => (disposed = true));
  assert.deepEqual(kills, [a, a, b]);
  sessions.events.exit(a, null);
  await Promise.resolve();
  assert.equal(disposed, false, 'b has not exited');
  // The host itself ended: whatever it ran is gone.
  sessions.hostExited();
  await disposing;
});

void test('ending every terminal never waits forever: at the deadline what is left is force-killed', async () => {
  const forced: number[] = [];
  const timers = new Map<number, { ms: number; callback: () => void }>();
  let next = 0;
  const tracked: Promise<void>[] = [];
  const sessions = createTerminalSessions({
    // A host that never reports an exit, as when a shell ignores its kill.
    host: { spawn: () => {}, write: () => {}, resize: () => {}, kill: () => {} },
    worktree: known,
    shell: () => ({ file: 'powershell.exe', args: [] }),
    env: () => ({}),
    send: () => {},
    started: (_pid, exited) => tracked.push(exited),
    forceKill: (pid) => forced.push(pid),
    newId: () => `t${++next}`,
    timers: {
      set: (callback, ms) => {
        timers.set(++next, { ms, callback });
        return next;
      },
      clear: (id) => void timers.delete(id as number),
    },
  });
  const a = sessions.open(1, 'klang/engine', '/src/engine').id;
  sessions.events.spawned(a, 401);
  let settled: { forced: number[] } | undefined;
  const disposing = sessions.dispose().then((result) => (settled = result));
  await Promise.resolve();
  assert.equal(settled, undefined, 'it waits for the exit first');
  const deadline = [...timers.values()].find((timer) => timer.ms === TERMINAL_DISPOSE_MS);
  assert.ok(deadline, 'with a deadline');
  deadline.callback();
  assert.deepEqual(await disposing, { forced: [401] });
  assert.deepEqual(forced, [401], 'the shell left is force-killed');
  await tracked[0];
  assert.deepEqual(await sessions.dispose(), { forced: [] }, 'nothing left: it settles at once');
});

void test('every window hears a busy worktree and an exit, without the output; batches never copy the ring', () => {
  const broadcasts: { channel: string; payload: unknown }[] = [];
  const pending: (() => void)[] = [];
  const sessions = createTerminalSessions({
    host: { spawn: () => {}, write: () => {}, resize: () => {}, kill: () => {} },
    worktree: known,
    shell: () => ({ file: '/bin/sh', args: [] }),
    env: () => ({}),
    send: () => {},
    broadcast: (channel: string, payload: unknown) => broadcasts.push({ channel, payload }),
    newId: () => 't1',
    timers: { set: (callback) => pending.push(callback), clear: () => {} },
  });
  sessions.open(1, 'klang/engine', '/src/engine');
  sessions.events.data('t1', 'secret output');
  pending.splice(0).forEach((callback) => callback());
  sessions.events.exit('t1', 0);
  assert.deepEqual(broadcasts, [
    { channel: 'terminal-activity', payload: { folder: '/src/engine' } },
    { channel: 'terminal-exit', payload: { id: 't1', exitCode: 0 } },
  ]);
});

void test('a worktree counts as removed only when its repository listed cleanly without it', () => {
  const same = (a: string, b: string) => path.posix.resolve(a) === path.posix.resolve(b);
  const places = [
    { repo: 'klang/engine', folder: '/src/engine-wt/feature' },
    { repo: 'klang/engine', folder: '/src/engine-wt/gone' },
    { repo: 'klang/engine', folder: '/src/engine-wt/deleted' },
    { repo: 'klang/unlinked', folder: '/src/unlinked' },
  ];
  assert.deepEqual(removedWorktrees(snapshot, places, same), ['/src/engine-wt/gone', '/src/engine-wt/deleted']);
  const failed = { ...snapshot, repos: [{ ...snapshot.repos[0], worktrees: [], error: 'git failed' }] };
  assert.deepEqual(removedWorktrees(failed, places, same), [], 'a listing that failed proves nothing');
  // Their terminals close without a question, and a notification says so.
  assert.equal(
    removedWorktreeNotice('/src/engine-wt/feature-x', 2),
    'Closed 2 terminals: worktree feature-x was removed'
  );
  assert.equal(removedWorktreeNotice('C:\\src\\gone\\', 1), 'Closed 1 terminal: worktree gone was removed');
});

void test('quitting asks about running terminals, alone or with generating reviews', () => {
  assert.equal(quitStopsQuestion(0, 0), undefined);
  assert.match(quitStopsQuestion(0, 1)?.message ?? '', /a terminal is running/);
  assert.match(quitStopsQuestion(0, 2)?.detail ?? '', /Their shells .* stopped/);
  const both = quitStopsQuestion(1, 3);
  assert.match(both?.message ?? '', /a review is generating and 3 terminals are running/);
  assert.match(both?.detail ?? '', /review will be cancelled/);
});

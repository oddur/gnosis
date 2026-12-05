import test from 'node:test';
import assert from 'node:assert/strict';
import { commandRunner, createAfterClose, focusUnclaimed } from '../lib/after-close';

void test('a palette command runs once after close, never after a later opening, and reports failures', async () => {
  const reports: string[] = [];
  const after = createAfterClose((message) => reports.push(message));
  const dialog = {};
  let runs = 0;
  after.opened();
  after.set(dialog, () => void runs++);
  after.closed();
  after.opened();
  after.closed();
  await after.run(dialog);
  assert.equal(runs, 0, 'Opening again drops the stale command');
  after.opened();
  after.set(dialog, () => void runs++);
  after.closed();
  await after.run(dialog);
  await after.run(dialog);
  assert.equal(runs, 1, 'A normal close, then the hand-back, runs it once');
  after.opened();
  after.set(dialog, () => Promise.reject(new Error('Picker unavailable')));
  after.closed();
  await after.run(dialog);
  await after.now(() => Promise.reject(new Error('No dialog')));
  assert.deepEqual(reports, ['Picker unavailable', 'No dialog']);
  await after.run(null);
});

void test('a late focus hand-back never runs a dropped command or another opening’s command', async () => {
  const after = createAfterClose(() => undefined);
  const ran: string[] = [];
  // Opening 1 picks "edit labels" and closes; its element unmounts, and Radix's timer for it has not fired yet.
  const first = {};
  after.opened();
  after.set(first, () => void ran.push('labels'));
  after.closed();
  // The palette opens again in a new element before that timer: the reader changed their mind.
  const second = {};
  after.opened();
  await after.run(first);
  assert.equal(ran.join(), '', 'The late timer runs nothing, and nothing runs behind the open palette');
  // Opening 2 picks "edit assignees"; a late or repeated hand-back for opening 1 never runs it.
  after.set(second, () => void ran.push('assignees'));
  after.closed();
  await after.run(first);
  assert.equal(ran.join(), '', 'Another element’s hand-back never runs this command');
  await after.run(second);
  assert.equal(ran.join(), 'assignees', 'Its own hand-back does');
});

void test('a closed palette hands focus back only while nothing holds it, never from a picker opened since', () => {
  const body = { id: 'body' } as unknown as Element;
  const pickerInput = { id: 'assignees-search' } as unknown as Element;
  assert.equal(focusUnclaimed({ activeElement: body, body }), true, 'Focus fell to the page with the dialog');
  assert.equal(focusUnclaimed({ activeElement: null, body }), true);
  assert.equal(focusUnclaimed({ activeElement: pickerInput, body }), false, 'Another picker took focus after the close');
});

void test('a command that runs after close waits while another palette action runs, like any command', () => {
  let busy = true;
  const ran: string[] = [];
  const set: string[] = [];
  let closed = 0;
  const runCommand = commandRunner({
    busy: () => busy,
    run: () => ran.push('run'),
    afterClose: { set: () => set.push('set') },
    close: () => closed++,
  });
  runCommand({ perform: () => undefined, afterClose: true });
  runCommand({ perform: () => undefined });
  assert.deepEqual([ran, set, closed], [[], [], 0], 'Nothing starts while busy');
  busy = false;
  runCommand({ perform: () => undefined, afterClose: true });
  runCommand({ perform: () => undefined });
  assert.deepEqual([ran, set, closed], [['run'], ['set'], 1]);
});

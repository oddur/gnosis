import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import {
  findBarKey,
  findCountLabel,
  findFold,
  findShortcut,
  parseFindCommand,
  parseFindState,
  streamFindNotes,
  streamFindPlan,
  type FindBarState,
  type FindSearchOptions,
} from '../lib/find-in-page';
import {
  createFindController,
  createFindStore,
  FIND_DEBOUNCE_MS,
  FIND_LATE_LIMIT_MS,
  FIND_PARTIAL_NOTE,
  FIND_READY_LIMIT_MS,
  type FindClock,
} from '../lib/find-controller';
import { forwardWorkspaceShortcuts } from '../src/window-workspace-navigation';

const key = (key: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing: boolean }> = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

void test('⌘F opens on macOS, Ctrl+F elsewhere; the other modifier, Alt or Shift does not', () => {
  const closed = { mac: true, open: false, inTerminal: false };
  assert.equal(findShortcut(key('f', { metaKey: true }), closed), 'open');
  assert.equal(findShortcut(key('F', { metaKey: true }), closed), 'open', 'Caps Lock reports a capital');
  assert.equal(findShortcut(key('f', { ctrlKey: true }), closed), undefined, 'Ctrl+F on a Mac moves the caret in a field');
  assert.equal(findShortcut(key('f', { metaKey: true, altKey: true }), closed), undefined);
  assert.equal(findShortcut(key('f', { metaKey: true, shiftKey: true }), closed), undefined);
  assert.equal(findShortcut(key('f', { metaKey: true, isComposing: true }), closed), undefined);
  const windows = { mac: false, open: false, inTerminal: false };
  assert.equal(findShortcut(key('f', { ctrlKey: true }), windows), 'open');
  assert.equal(findShortcut(key('f', { metaKey: true }), windows), undefined);
});

void test('In the terminal, Ctrl+F stays the shell’s on Windows and Linux; ⌘F on a Mac still opens the bar', () => {
  assert.equal(findShortcut(key('f', { ctrlKey: true }), { mac: false, open: false, inTerminal: true }), undefined);
  assert.equal(findShortcut(key('f', { metaKey: true }), { mac: true, open: false, inTerminal: true }), 'open');
});

void test('⌘G and ⇧⌘G step only while the bar is open, so ⇧⌘G keeps regenerating the explanation otherwise', () => {
  assert.equal(findShortcut(key('g', { metaKey: true }), { mac: true, open: true, inTerminal: false }), 'next');
  assert.equal(findShortcut(key('G', { metaKey: true, shiftKey: true }), { mac: true, open: true, inTerminal: false }), 'previous');
  assert.equal(findShortcut(key('G', { metaKey: true, shiftKey: true }), { mac: true, open: false, inTerminal: false }), undefined);
  assert.equal(findShortcut(key('g', { ctrlKey: true }), { mac: false, open: true, inTerminal: false }), undefined, 'Windows and Linux step with Enter');
});

void test('In the bar: Enter and ⇧Enter step, Esc closes, ⌘F selects, ⌘G steps on a Mac', () => {
  assert.equal(findBarKey(key('Enter'), true), 'next');
  assert.equal(findBarKey(key('Enter', { shiftKey: true }), true), 'previous');
  assert.equal(findBarKey(key('Enter', { isComposing: true }), true), undefined, 'Enter that ends an IME composition');
  assert.equal(findBarKey(key('Escape'), false), 'close');
  assert.equal(findBarKey(key('f', { metaKey: true }), true), 'select');
  assert.equal(findBarKey(key('f', { ctrlKey: true }), false), 'select');
  assert.equal(findBarKey(key('g', { metaKey: true }), true), 'next');
  assert.equal(findBarKey(key('G', { metaKey: true, shiftKey: true }), true), 'previous');
  assert.equal(findBarKey(key('a'), true), undefined);
});

void test('The count: n of N, "+" when matching text was left out, and nothing without a query', () => {
  assert.equal(findCountLabel('', { active: 1, total: 2 }, false), '');
  assert.equal(findCountLabel('x', undefined, false), '');
  assert.equal(findCountLabel('x', { active: 3, total: 12 }, false), '3 of 12');
  assert.equal(findCountLabel('x', { active: 3, total: 12 }, true), '3 of 12+');
  assert.equal(findCountLabel('x', { active: 0, total: 0 }, false), 'No matches');
});

const file = (path: string, patch?: string, viewed = false, previousPath?: string) => ({ file: { path, patch, previousPath }, viewed });
const lines = (n: number, text = 'line') => Array.from({ length: n }, (_, i) => `+${text} ${i}`).join('\n');

void test('Stream plan: files match by their lines or path; folded viewed files are counted, open ones searched', () => {
  const files = [
    file('src/a.ts', '@@ -1 +1 @@\n-old\n+const needle = 1;'),
    file('src/b.ts', '@@ -1 +1 @@\n+nothing here'),
    file('src/needle.ts', '@@ -1 +1 @@\n+x'),
    file('src/c.ts', '+needle', true),
    file('src/d.ts', '+x', false, 'src/old-needle.ts'),
  ];
  const plan = streamFindPlan(files, { text: 'NEEDLE', matchCase: false });
  assert.deepEqual(plan.mount, [0, 2, 4]);
  assert.deepEqual(plan.content, [0]);
  assert.equal(plan.more, 0);
  assert.equal(plan.foldedViewed, 1, 'The viewed file matches in its lines, which show folded');
  assert.deepEqual(streamFindNotes(plan, 0), ['1 matching file in Changes is folded. Expand it to search the lines.']);
  // The reader opened the viewed file: its lines show, so it is searched like the others.
  const open = streamFindPlan(files, { text: 'NEEDLE', matchCase: false }, 0, new Set([3]), undefined, new Set([3]));
  assert.deepEqual(open.mount, [0, 2, 3, 4]);
  assert.deepEqual(open.content, [0, 3]);
  assert.equal(open.foldedViewed, 0);
  assert.deepEqual(streamFindPlan(files, { text: 'NEEDLE', matchCase: true }).mount, [], 'Match case');
  assert.deepEqual(streamFindPlan(files, { text: '', matchCase: false }).mount, []);
});

void test('Stream plan: text is matched as Chromium matches it, accents and case ignored unless Match case is on', () => {
  const files = [file('src/menu.ts', '@@ -1 +1 @@\n+const name = "Café";'), file('src/other.ts', '+x')];
  assert.deepEqual(streamFindPlan(files, { text: 'cafe', matchCase: false }).content, [0], '"cafe" finds "Café"');
  assert.deepEqual(streamFindPlan(files, { text: 'CAFÉ', matchCase: false }).content, [0]);
  assert.deepEqual(streamFindPlan(files, { text: 'cafe', matchCase: true }).content, [], 'Match case compares the text as it is');
  assert.deepEqual(streamFindPlan(files, { text: 'Café', matchCase: true }).content, [0]);
  // A decomposed é (e and a combining accent) folds the same as the composed one.
  assert.equal(findFold('Cafe\u0301'), findFold('Café'));
});

void test('Stream notes: files whose match is only in a collapsed section are named', () => {
  const plan = { mount: [0, 1], content: [0, 1], more: 0, unsearched: 0, foldedViewed: 0 };
  assert.deepEqual(streamFindNotes(plan, 0, 1), ['1 file in Changes matches only in a collapsed section. Expand it to search the lines.']);
  assert.deepEqual(streamFindNotes(plan, 0, 2), ['2 files in Changes match only in collapsed sections. Expand them to search the lines.']);
  assert.deepEqual(streamFindNotes(plan, 0, 0), []);
});

void test('Stream plan: the budget starts at the file in view, wraps to the top, and counts what it leaves out', () => {
  const files = Array.from({ length: 10 }, (_, i) => file(`f${i}.ts`, lines(10, 'hit')));
  const plan = streamFindPlan(files, { text: 'hit', matchCase: false }, 6, new Set(), { files: 3, lines: 1000 });
  assert.deepEqual(plan.mount, [6, 7, 8], 'From the file in view on, in stream order');
  assert.equal(plan.more, 7);
  const wrapped = streamFindPlan(files, { text: 'hit', matchCase: false }, 8, new Set(), { files: 4, lines: 1000 });
  assert.deepEqual(wrapped.mount, [0, 1, 8, 9]);
  const byLines = streamFindPlan(files, { text: 'hit', matchCase: false }, 0, new Set(), { files: 100, lines: 25 });
  assert.deepEqual(byLines.mount, [0, 1], 'Ten lines each, within 25 lines');
  const big = [file('big.ts', lines(5000, 'hit'))];
  assert.deepEqual(streamFindPlan(big, { text: 'hit', matchCase: false }, 0, new Set(), { files: 3, lines: 100 }).mount, [0], 'One file always mounts');
});

void test('Stream plan: files without a loaded patch are named as not searched, unless they are mounted and open', () => {
  const files = [file('a.ts'), file('b.ts'), file('needle.ts'), file('c.ts', undefined, true), file('d.ts', undefined, true)];
  const plan = streamFindPlan(files, { text: 'needle', matchCase: false }, 0, new Set([1, 3, 4]), undefined, new Set([4]));
  assert.deepEqual(plan.mount, [2], 'Its path still matches');
  assert.equal(plan.unsearched, 3, 'a.ts, needle.ts and c.ts (viewed, folded); b.ts is mounted, d.ts is mounted and open');
  assert.deepEqual(streamFindNotes(plan, 0), ['3 files in Changes are not loaded. Only their names are searched.']);
  assert.deepEqual(streamFindNotes({ mount: [], content: [], more: 1, unsearched: 0, foldedViewed: 1 }, 1), [
    '1 more file in Changes matches. Type more to narrow the search.',
    '2 matching files in Changes are folded. Expand them to search the lines.',
  ]);
});

void test('⌘W, ⌘T and ⌘1–9 in the find bar go to the page’s tabs, and the menu does not get them', () => {
  const bar = new EventEmitter();
  const sent: unknown[] = [];
  const page = { isDestroyed: () => false, send: (channel: string, action: unknown) => sent.push([channel, action]) };
  forwardWorkspaceShortcuts(bar as unknown as WebContents, page as unknown as WebContents);
  let prevented = 0;
  const event = { preventDefault: () => prevented++ };
  const input = { type: 'keyDown', key: 'w', meta: true, control: false, alt: false, shift: false, isComposing: false, isAutoRepeat: false };
  bar.emit('before-input-event', event, input);
  bar.emit('before-input-event', event, { ...input, key: '3' });
  bar.emit('before-input-event', event, { ...input, key: 'a' });
  bar.emit('before-input-event', event, { ...input, type: 'keyUp' });
  assert.equal(prevented, 2);
  assert.deepEqual(sent, [
    ['workspace-shortcut', 'close'],
    ['workspace-shortcut', 3],
  ]);
});

void test('Main passes on only well-formed commands and states', () => {
  assert.deepEqual(parseFindCommand({ type: 'query', text: 'a', matchCase: false }), { type: 'query', text: 'a', matchCase: false });
  assert.deepEqual(parseFindCommand({ type: 'step', forward: false, extra: 1 }), { type: 'step', forward: false });
  assert.deepEqual(parseFindCommand({ type: 'close' }), { type: 'close' });
  assert.equal(parseFindCommand({ type: 'query', text: 'x'.repeat(501), matchCase: false }), undefined);
  assert.equal(parseFindCommand({ type: 'step' }), undefined);
  assert.equal(parseFindCommand('close'), undefined);
  assert.deepEqual(parseFindState({ label: '1 of 2', notes: ['a', 3], dark: true }), { label: '1 of 2', notes: ['a'], dark: true });
  assert.equal(parseFindState({ label: 1, notes: [], dark: true }), undefined);
});

/** A clock the test steps by hand. */
function fakeClock() {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const frames = new Map<number, () => void>();
  const clock: FindClock = {
    now: () => now,
    setTimeout: (run, ms) => {
      timers.set(++next, { at: now + ms, run });
      return next;
    },
    clearTimeout: (id) => timers.delete(id as number),
    frame: (run) => {
      frames.set(++next, run);
      return next;
    },
    cancelFrame: (id) => frames.delete(id as number),
  };
  return {
    clock,
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at))
        if (timer.at <= now && timers.has(id)) {
          timers.delete(id);
          timer.run();
        }
    },
    frame() {
      const due = [...frames];
      frames.clear();
      for (const [, run] of due) run();
    },
  };
}

function harness() {
  const time = fakeClock();
  const store = createFindStore();
  const searches: { text: string; options: FindSearchOptions; resolve: (id: number) => void }[] = [];
  const states: FindBarState[] = [];
  let stops = 0;
  const controller = createFindController(
    {
      search: (text, options) => new Promise<number>((resolve) => searches.push({ text, options, resolve })),
      stop: () => stops++,
      state: (state) => states.push(state),
    },
    { dark: () => false, store, clock: time.clock }
  );
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  return { time, store, searches, states, controller, settle, stops: () => stops };
}

void test('Typing searches once after a pause, as a new session; older results are dropped', async () => {
  const h = harness();
  h.controller.open();
  h.controller.command({ type: 'query', text: 'ne', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS - 1);
  h.controller.command({ type: 'query', text: 'needle', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS - 1);
  assert.equal(h.searches.length, 0, 'Still typing');
  h.time.advance(1);
  assert.equal(h.searches.length, 1);
  assert.deepEqual(h.searches[0].options, { forward: true, newSession: true, matchCase: false });
  assert.equal(h.searches[0].text, 'needle');
  assert.equal(h.store.get()?.text, 'needle', 'The query is in effect for the stream');
  h.searches[0].resolve(7);
  await h.settle();
  h.controller.result({ requestId: 6, activeMatchOrdinal: 1, matches: 99, finalUpdate: true });
  assert.equal(h.states.at(-1)?.label ?? '', '', 'A result of an older request');
  h.controller.result({ requestId: 7, activeMatchOrdinal: 1, matches: 3, finalUpdate: true });
  assert.equal(h.states.at(-1)?.label, '1 of 3');
  assert.equal(h.controller.settled(), true);
});

void test('A result that arrives before its request id is kept', async () => {
  const h = harness();
  h.controller.open();
  h.controller.command({ type: 'query', text: 'x', matchCase: true });
  h.time.advance(FIND_DEBOUNCE_MS);
  h.controller.result({ requestId: 3, activeMatchOrdinal: 2, matches: 5, finalUpdate: true });
  h.searches[0].resolve(3);
  await h.settle();
  assert.equal(h.states.at(-1)?.label, '2 of 5');
});

void test('Enter steps from the active match; a query still waiting runs instead', async () => {
  const h = harness();
  h.controller.open();
  h.controller.command({ type: 'query', text: 'x', matchCase: false });
  h.controller.command({ type: 'step', forward: true });
  assert.equal(h.searches.length, 1, 'The step ran the query at once');
  assert.equal(h.searches[0].options.newSession, true);
  h.searches[0].resolve(1);
  await h.settle();
  let steps = 0;
  h.store.onStep(() => steps++);
  h.controller.command({ type: 'step', forward: false });
  h.controller.step(true);
  assert.deepEqual(
    h.searches.slice(1).map((search) => search.options),
    [
      { forward: false, newSession: false, matchCase: false },
      { forward: true, newSession: false, matchCase: false },
    ]
  );
  assert.equal(steps, 2, 'Each step lets the stream give up a held scroll position');
});

void test('The search waits for the stream to mount its matching files, up to a limit', async () => {
  const h = harness();
  let ready = false;
  h.store.register({ ready: () => ready, notes: () => ['note'], more: () => true });
  h.controller.open();
  h.controller.command({ type: 'query', text: 'x', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS);
  h.time.frame();
  assert.equal(h.searches.length, 0);
  assert.match(String(h.controller.settled()), /mount/);
  ready = true;
  h.time.frame();
  assert.equal(h.searches.length, 1, 'Searched once the files mounted');
  h.searches[0].resolve(1);
  await h.settle();
  h.controller.result({ requestId: 1, activeMatchOrdinal: 1, matches: 4, finalUpdate: true });
  assert.deepEqual(h.states.at(-1), { label: '1 of 4+', notes: ['note'], dark: false });

  ready = false;
  h.controller.command({ type: 'query', text: 'xy', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS);
  h.time.frame();
  assert.equal(h.searches.length, 1);
  h.time.advance(FIND_READY_LIMIT_MS);
  assert.equal(h.searches.length, 2, 'Past the limit it searches what is there');
});

void test('A query typed while an older one waits for the stream is searched with its own plan', async () => {
  const h = harness();
  // The stream is ready once it has planned and mounted for the query in effect.
  let planned: string | undefined;
  h.store.register({ ready: () => planned === h.store.get()?.text, notes: () => [] });
  h.controller.open();
  h.controller.command({ type: 'query', text: 'foo', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS);
  assert.equal(h.store.get()?.text, 'foo');
  assert.match(String(h.controller.settled()), /mount/, 'foo waits for the stream');
  // "bar" is typed while foo waits; then foo's files mount.
  h.controller.command({ type: 'query', text: 'bar', matchCase: false });
  planned = 'foo';
  h.time.frame();
  h.time.advance(FIND_READY_LIMIT_MS);
  assert.equal(h.searches.length, 0, "foo's wait ended with it: nothing searched bar with foo's plan");
  h.time.advance(FIND_DEBOUNCE_MS);
  assert.equal(h.store.get()?.text, 'bar', 'bar is in effect, so the stream plans for it');
  h.time.frame();
  assert.equal(h.searches.length, 0, "bar waits for its own plan");
  planned = 'bar';
  h.time.frame();
  assert.deepEqual(
    h.searches.map((search) => search.text),
    ['bar']
  );
  h.searches[0].resolve(1);
  await h.settle();
  h.controller.result({ requestId: 1, activeMatchOrdinal: 1, matches: 2, finalUpdate: true });
  assert.equal(h.states.at(-1)?.label, '1 of 2');
  assert.equal(h.controller.settled(), true);
});

void test('A search the time limit ran before the stream was ready shows "+" and a note, and runs again once it is', async () => {
  const h = harness();
  let ready = false;
  h.store.register({ ready: () => ready, notes: () => [] });
  h.controller.open();
  h.controller.command({ type: 'query', text: 'x', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS);
  h.time.advance(FIND_READY_LIMIT_MS);
  assert.equal(h.searches.length, 1, 'Past the limit it searches what is there');
  h.searches[0].resolve(1);
  await h.settle();
  h.controller.result({ requestId: 1, activeMatchOrdinal: 1, matches: 2, finalUpdate: true });
  assert.deepEqual(h.states.at(-1), { label: '1 of 2+', notes: [FIND_PARTIAL_NOTE], dark: false });
  assert.match(String(h.controller.settled()), /runs again/);
  h.time.frame();
  assert.equal(h.searches.length, 1, 'Not ready yet');
  ready = true;
  h.time.frame();
  assert.equal(h.searches.length, 2, 'Searched again once the stream was ready');
  assert.deepEqual(h.searches[1].options, { forward: true, newSession: true, matchCase: false });
  h.searches[1].resolve(2);
  await h.settle();
  h.controller.result({ requestId: 2, activeMatchOrdinal: 1, matches: 5, finalUpdate: true });
  assert.deepEqual(h.states.at(-1), { label: '1 of 5', notes: [], dark: false });
  assert.equal(h.controller.settled(), true);

  // A stream that never gets ready: it stops watching after a while, and the count keeps its "+" and note.
  ready = false;
  h.controller.command({ type: 'query', text: 'xy', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS);
  h.time.advance(FIND_READY_LIMIT_MS);
  h.searches[2].resolve(3);
  await h.settle();
  h.controller.result({ requestId: 3, activeMatchOrdinal: 0, matches: 0, finalUpdate: true });
  assert.deepEqual(h.states.at(-1), { label: 'No matches', notes: [FIND_PARTIAL_NOTE], dark: false }, 'Never "No matches" without a note');
  h.time.advance(FIND_LATE_LIMIT_MS);
  h.time.frame();
  assert.equal(h.searches.length, 3);
  assert.equal(h.controller.settled(), true);
  assert.deepEqual(h.states.at(-1)?.notes, [FIND_PARTIAL_NOTE]);
});

void test("A query's first search leaves held scroll positions alone; only steps give them up", async () => {
  const h = harness();
  let steps = 0;
  h.store.onStep(() => steps++);
  h.controller.open();
  h.controller.command({ type: 'query', text: 'x', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS);
  assert.equal(h.searches.length, 1);
  assert.equal(steps, 0, 'The first search is not a step');
  h.searches[0].resolve(1);
  await h.settle();
  h.controller.result({ requestId: 1, activeMatchOrdinal: 1, matches: 3, finalUpdate: true });
  h.controller.step(true);
  assert.equal(steps, 1);
});

void test('Enter after a stream showed with the query in effect, or after no matches, runs the query again', async () => {
  const h = harness();
  let ready = true;
  h.store.register({ ready: () => ready, notes: () => [] });
  h.controller.open();
  h.controller.command({ type: 'query', text: 'far', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS);
  h.searches[0].resolve(1);
  await h.settle();
  h.controller.result({ requestId: 1, activeMatchOrdinal: 1, matches: 2, finalUpdate: true });
  const version = h.store.get()?.version;
  // A stream showed and has files to mount for the query: Enter waits for them and searches anew.
  ready = false;
  h.controller.command({ type: 'step', forward: true });
  assert.notEqual(h.store.get()?.version, version, 'The query is put in effect again, so the stream plans for it');
  assert.equal(h.searches.length, 1, 'It waits for the stream');
  ready = true;
  h.time.frame();
  assert.equal(h.searches.length, 2);
  assert.equal(h.searches[1].options.newSession, true);
  h.searches[1].resolve(2);
  await h.settle();
  h.controller.result({ requestId: 2, activeMatchOrdinal: 0, matches: 0, finalUpdate: true });
  // Nothing to step from: Enter searches anew.
  h.controller.command({ type: 'step', forward: true });
  assert.equal(h.searches.length, 3);
  assert.equal(h.searches[2].options.newSession, true);
});

void test('Esc closes: the search stops, the query leaves the stream, and an empty field clears', () => {
  const h = harness();
  h.controller.open();
  h.controller.command({ type: 'query', text: 'x', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS);
  h.controller.command({ type: 'close' });
  assert.equal(h.stops(), 1);
  assert.equal(h.store.get(), undefined);
  assert.equal(h.controller.isOpen(), false);
  assert.equal(h.controller.settled(), true);
  h.controller.step(true);
  assert.equal(h.searches.length, 1, 'No step with the bar closed');
  h.controller.open();
  assert.equal(h.searches.length, 2, 'Opening again searches the kept query again');
  h.controller.command({ type: 'query', text: '', matchCase: false });
  assert.equal(h.stops(), 2);
  assert.equal(h.states.at(-1)?.label, '');
});

void test('A step that lands elsewhere, as Chromium does when the DOM under its match changed, steps on to the next match', async () => {
  const h = harness();
  h.controller.open();
  h.controller.command({ type: 'query', text: 'x', matchCase: false });
  h.time.advance(FIND_DEBOUNCE_MS);
  h.searches[0].resolve(1);
  await h.settle();
  h.controller.result({ requestId: 1, activeMatchOrdinal: 2, matches: 3, finalUpdate: true });
  assert.equal(h.states.at(-1)?.label, '2 of 3');
  h.controller.command({ type: 'step', forward: true });
  h.searches[1].resolve(2);
  await h.settle();
  // Chromium lost its place and started over at the top.
  h.controller.result({ requestId: 2, activeMatchOrdinal: 1, matches: 3, finalUpdate: true });
  assert.equal(h.states.at(-1)?.label, '2 of 3', 'The bar does not show the wrong match');
  assert.notEqual(h.controller.settled(), true, 'Not settled while it steps on');
  assert.equal(h.searches.length, 3);
  assert.deepEqual(h.searches[2].options, { forward: true, newSession: false, matchCase: false });
  h.searches[2].resolve(3);
  await h.settle();
  h.controller.result({ requestId: 3, activeMatchOrdinal: 2, matches: 3, finalUpdate: true });
  h.searches[3].resolve(4);
  await h.settle();
  h.controller.result({ requestId: 4, activeMatchOrdinal: 3, matches: 3, finalUpdate: true });
  assert.equal(h.states.at(-1)?.label, '3 of 3');
  assert.equal(h.controller.settled(), true);
  assert.equal(h.searches.length, 4);

  // Backward from 1 wraps to the last; a total that changed is taken as it is.
  h.controller.command({ type: 'step', forward: false });
  h.controller.command({ type: 'step', forward: false });
  h.searches[4].resolve(5);
  h.searches[5].resolve(6);
  await h.settle();
  h.controller.result({ requestId: 6, activeMatchOrdinal: 1, matches: 5, finalUpdate: true });
  assert.equal(h.states.at(-1)?.label, '1 of 5');
  assert.equal(h.searches.length, 6);
});

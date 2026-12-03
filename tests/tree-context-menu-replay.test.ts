import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createContextMenuReplay } from '../lib/tree-context-menu-replay';

// Pierre's tree drops a right-click while `data-is-scrolling` is set; lib/tree-context-menu-replay.ts sends it again to the
// same row once the attribute clears. A shadow tree as Pierre draws it: a host, a list that carries the scrolling flag,
// and row buttons with `data-item-path`.
const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const { document, MouseEvent, KeyboardEvent } = dom.window;
const g = globalThis as Record<string, unknown>;
for (const key of ['Element', 'MutationObserver', 'MouseEvent'])
  Object.defineProperty(g, key, { value: (dom.window as unknown as Record<string, unknown>)[key], configurable: true });

/** MutationObserver callbacks run as a microtask; this resolves after the ones queued so far. */
const afterQueuedMicrotasks = () => new Promise<void>((resolve) => queueMicrotask(resolve));

function setup() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  const list = document.createElement('div');
  root.append(list);
  const row = (path: string, top: number) => {
    const button = document.createElement('button');
    button.setAttribute('data-item-path', path);
    button.getBoundingClientRect = () => ({ left: 10, top, right: 210, bottom: top + 30, width: 200, height: 30, x: 10, y: top, toJSON: () => ({}) });
    list.append(button);
    return button;
  };
  const replay = createContextMenuReplay();
  const captured: boolean[] = [];
  host.addEventListener('contextmenu', (event) => captured.push(replay.capture(event)), true);
  const opened: { path: string | null; x: number; y: number }[] = [];
  root.addEventListener('contextmenu', (event) => {
    // Pierre's row handler: ignored while scrolling.
    if (list.hasAttribute('data-is-scrolling')) return;
    const target = event.target as Element;
    const { clientX, clientY } = event as globalThis.MouseEvent;
    opened.push({ path: target.getAttribute('data-item-path'), x: clientX, y: clientY });
  });
  const rightClick = (target: Element, x: number, y: number) =>
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, button: 2, clientX: x, clientY: y }));
  const teardown = () => {
    replay.dispose();
    host.remove();
  };
  return { list, row, replay, captured, opened, rightClick, teardown };
}

void test('a right-click while the tree is not scrolling is left to Pierre', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  assert.equal(t.rightClick(a, 35, 110), true);
  await afterQueuedMicrotasks();
  assert.deepEqual(t.captured, [false]);
  assert.deepEqual(t.opened, [{ path: 'src/a.ts', x: 35, y: 110 }]);
  t.teardown();
});

void test('a right-click while the tree scrolls opens the menu once the scroll ends, at the same point in the row', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  t.list.setAttribute('data-is-scrolling', '');
  assert.equal(t.rightClick(a, 35, 110), false, 'the system menu must not open');
  assert.deepEqual(t.captured, [true]);
  assert.deepEqual(t.opened, []);
  // The scroll moved the row up 40 px before it ended.
  a.getBoundingClientRect = () => ({ left: 10, top: 60, right: 210, bottom: 90, width: 200, height: 30, x: 10, y: 60, toJSON: () => ({}) });
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.deepEqual(t.opened, [{ path: 'src/a.ts', x: 35, y: 70 }]);
  assert.deepEqual(t.captured, [true, false], 'the replay is not held again');
  t.teardown();
});

void test('another scroll event keeps the right-click waiting until the flag clears', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  t.list.setAttribute('data-is-scrolling', '');
  await afterQueuedMicrotasks();
  assert.deepEqual(t.opened, []);
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.equal(t.opened.length, 1);
  t.teardown();
});

void test('a recycled row gets the replay; a row no longer drawn gets nothing', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  a.remove();
  t.row('src/a.ts', 40);
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.deepEqual(t.opened, [{ path: 'src/a.ts', x: 35, y: 50 }]);

  const b = t.row('src/b.ts', 200);
  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(b, 35, 210);
  b.remove();
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.equal(t.opened.length, 1);
  t.teardown();
});

void test('a later pointer press or key press cancels the pending right-click; a held modifier does not', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  dom.window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control' }));
  dom.window.dispatchEvent(new dom.window.Event('pointerdown'));
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.deepEqual(t.opened, []);

  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  dom.window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control' }));
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.equal(t.opened.length, 1, 'a held modifier keeps it');

  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  dom.window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.equal(t.opened.length, 1, 'a key press cancels it');
  t.teardown();
});

void test('dispose drops a pending right-click', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  t.replay.dispose();
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.deepEqual(t.opened, []);
  t.teardown();
});

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { JSDOM } from 'jsdom';
import { MAX_WAIT_MS, createContextMenuReplay } from '../lib/tree-context-menu-replay';

// Pierre's tree drops a right-click while `data-is-scrolling` is set; lib/tree-context-menu-replay.ts sends it again to the
// same row once the attribute clears. A shadow tree as Pierre draws it: a host, a list that carries the scrolling flag,
// and row buttons with `data-item-path`.
const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const { document, MouseEvent, KeyboardEvent } = dom.window;
// jsdom has no PointerEvent; Chromium's right-click is one.
class PointerEvent extends MouseEvent {
  pointerId: number;
  pointerType: string;
  isPrimary: boolean;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
    this.pointerType = init.pointerType ?? '';
    this.isPrimary = init.isPrimary ?? false;
  }
}
Object.defineProperty(dom.window, 'PointerEvent', { value: PointerEvent, configurable: true });
const g = globalThis as Record<string, unknown>;
for (const key of ['Element', 'MutationObserver', 'MouseEvent'])
  Object.defineProperty(g, key, { value: (dom.window as unknown as Record<string, unknown>)[key], configurable: true });

/** MutationObserver callbacks run as a microtask; this resolves after the ones queued so far. */
const afterQueuedMicrotasks = () => new Promise<void>((resolve) => queueMicrotask(resolve));
const box = (top: number, height = 30, left = 10, width = 200) =>
  () => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) });

function setup() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  const list = document.createElement('div');
  root.append(list);
  const row = (path: string, top: number) => {
    const button = document.createElement('button');
    button.setAttribute('data-item-path', path);
    button.getBoundingClientRect = box(top);
    list.append(button);
    return button;
  };
  const replay = createContextMenuReplay();
  const captured: boolean[] = [];
  host.addEventListener('contextmenu', (event) => captured.push(replay.capture(event)), true);
  const opened: { path: string | null; x: number; y: number; event: Event }[] = [];
  root.addEventListener('contextmenu', (event) => {
    // Pierre's row handler: ignored while scrolling.
    if ((event.target as Element).closest('[data-is-scrolling]')) return;
    const target = event.target as Element;
    const { clientX, clientY } = event as globalThis.MouseEvent;
    opened.push({ path: target.getAttribute('data-item-path'), x: clientX, y: clientY, event });
  });
  const rightClick = (target: Element, x: number, y: number) =>
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, button: 2, clientX: x, clientY: y }));
  const teardown = () => {
    replay.dispose();
    host.remove();
  };
  const at = (entries: typeof opened) => entries.map(({ path, x, y }) => ({ path, x, y }));
  return { root, list, row, replay, captured, opened, rightClick, teardown, at };
}

void test('a right-click while the tree is not scrolling is left to Pierre', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  assert.equal(t.rightClick(a, 35, 110), true);
  await afterQueuedMicrotasks();
  assert.deepEqual(t.captured, [false]);
  assert.deepEqual(t.at(t.opened), [{ path: 'src/a.ts', x: 35, y: 110 }]);
  t.teardown();
});

void test('a right-click while the tree scrolls opens the menu once the scroll ends, at the same point in the row', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  t.list.setAttribute('data-is-scrolling', '');
  assert.equal(t.rightClick(a, 35, 110), false, 'the system menu must not open');
  assert.deepEqual(t.captured, [true]);
  assert.deepEqual(t.opened, []);
  // The scroll moved the row up 25 px, less than its height, before it ended.
  a.getBoundingClientRect = box(75);
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.deepEqual(t.at(t.opened), [{ path: 'src/a.ts', x: 35, y: 85 }]);
  assert.deepEqual(t.captured, [true, false], 'the replay is not held again');
  t.teardown();
});

void test('the replay is the same kind of event, with the same buttons and keys', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  t.list.setAttribute('data-is-scrolling', '');
  a.dispatchEvent(new PointerEvent('contextmenu', {
    bubbles: true, cancelable: true, composed: true, button: 2, buttons: 2, clientX: 35, clientY: 110, screenX: 135, screenY: 210,
    ctrlKey: true, shiftKey: true, altKey: true, metaKey: true, pointerId: 7, pointerType: 'mouse', isPrimary: true,
  }));
  a.getBoundingClientRect = box(90);
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  const event = t.opened[0]?.event as PointerEvent;
  assert.ok(event instanceof PointerEvent);
  assert.deepEqual(
    { button: event.button, buttons: event.buttons, x: event.clientX, y: event.clientY, screenX: event.screenX, screenY: event.screenY,
      keys: [event.ctrlKey, event.shiftKey, event.altKey, event.metaKey], pointer: [event.pointerId, event.pointerType, event.isPrimary] },
    { button: 2, buttons: 2, x: 35, y: 100, screenX: 135, screenY: 200, keys: [true, true, true, true], pointer: [7, 'mouse', true] }
  );
  t.teardown();
});

void test('another scroll event keeps the right-click waiting until the flag clears', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  t.list.setAttribute('data-is-scrolling', '');
  // Rows recycled while it scrolls.
  t.row('src/c.ts', 300);
  await afterQueuedMicrotasks();
  assert.deepEqual(t.opened, []);
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.equal(t.opened.length, 1);
  t.teardown();
});

void test('a recycled row gets the replay; a row gone, parked, scrolled past or out of view gets nothing', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  a.remove();
  const parked = t.row('src/a.ts', 100);
  parked.setAttribute('data-item-parked', 'true');
  t.row('src/a.ts', 80);
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.deepEqual(t.at(t.opened), [{ path: 'src/a.ts', x: 35, y: 90 }], 'the drawn row, not the parked one');

  const send = async (prepare: (b: HTMLElement) => void) => {
    const b = t.row('src/b.ts', 200);
    t.list.setAttribute('data-is-scrolling', '');
    t.rightClick(b, 35, 210);
    prepare(b);
    t.list.removeAttribute('data-is-scrolling');
    await afterQueuedMicrotasks();
    b.remove();
  };
  await send((b) => b.remove());
  await send((b) => b.setAttribute('data-item-parked', 'true'));
  await send((b) => { b.getBoundingClientRect = box(160); });
  // The scroll viewport ends at 205: the point 10 px into the row at 200 is below it.
  t.list.setAttribute('data-file-tree-virtualized-scroll', 'true');
  t.list.getBoundingClientRect = box(0, 205);
  await send(() => {});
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
  for (const key of ['Control', 'AltGraph', 'CapsLock', 'Fn', 'OS', 'Super'])
    dom.window.dispatchEvent(new KeyboardEvent('keydown', { key }));
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.equal(t.opened.length, 1, 'held modifiers keep it');

  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  dom.window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.equal(t.opened.length, 1, 'a key press cancels it');
  t.teardown();
});

void test('a replaced list, the wait backstop and dispose each drop a pending right-click', async () => {
  const t = setup();
  const a = t.row('src/a.ts', 100);
  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  // Pierre remounts its list: the scrolling one is gone; the hold ends.
  t.list.remove();
  const fresh = document.createElement('div');
  t.root.append(fresh);
  await afterQueuedMicrotasks();
  // Were it still held, putting the old list back without its flag would replay now.
  fresh.remove();
  t.root.append(t.list);
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.deepEqual(t.opened, []);

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    t.list.setAttribute('data-is-scrolling', '');
    t.rightClick(a, 35, 110);
    mock.timers.tick(MAX_WAIT_MS);
    t.list.removeAttribute('data-is-scrolling');
    await afterQueuedMicrotasks();
    assert.deepEqual(t.opened, []);
  } finally {
    mock.timers.reset();
  }

  t.list.setAttribute('data-is-scrolling', '');
  t.rightClick(a, 35, 110);
  t.replay.dispose();
  t.list.removeAttribute('data-is-scrolling');
  await afterQueuedMicrotasks();
  assert.deepEqual(t.opened, []);
  t.teardown();
});

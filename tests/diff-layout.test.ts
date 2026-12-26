import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  diffLayoutShortcutMap,
  followScrollAnchor,
  nextDiffLayout,
  unifiedLineIndex,
  type DiffLayout,
} from '../lib/diff-layout';
import { createShortcutListener, isShortcutSuppressed } from '../lib/use-keyboard-shortcuts';

interface FakeTarget {
  tagName: string;
  type?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}
const div: FakeTarget = { tagName: 'DIV', closest: () => null };

function key(key: string, init: { meta?: boolean; ctrl?: boolean; repeat?: boolean; path?: FakeTarget[] } = {}) {
  const event = {
    key,
    metaKey: !!init.meta,
    ctrlKey: !!init.ctrl,
    altKey: false,
    repeat: !!init.repeat,
    isComposing: false,
    defaultPrevented: false,
    composedPath: () => init.path ?? [div],
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event;
}

function setup(layout: DiffLayout | undefined, modal = false) {
  const chosen: DiffLayout[] = [];
  const view = layout ? { layout, choose: (next: DiffLayout) => chosen.push(next) } : undefined;
  const map = diffLayoutShortcutMap(
    () => view,
    () => modal
  );
  const listener = createShortcutListener(() => map);
  const press = (event: ReturnType<typeof key>) => {
    listener(event as unknown as KeyboardEvent);
    return event.defaultPrevented;
  };
  return { chosen, press };
}

void test('d toggles the layout, and u and s choose one', () => {
  assert.equal(nextDiffLayout('d', 'unified'), 'split');
  assert.equal(nextDiffLayout('d', 'split'), 'unified');
  assert.equal(nextDiffLayout('u', 'split'), 'unified');
  assert.equal(nextDiffLayout('s', 'unified'), 'split');
  assert.equal(nextDiffLayout('x', 'unified'), undefined);

  const unified = setup('unified');
  assert.equal(unified.press(key('d')), true, 'A handled key does not also type or scroll');
  assert.equal(unified.press(key('s')), true);
  assert.equal(unified.press(key('u')), true);
  assert.deepEqual(unified.chosen, ['split', 'split', 'unified']);
  const split = setup('split');
  split.press(key('d'));
  assert.deepEqual(split.chosen, ['unified']);
});

void test('layout keys leave modified, repeated and other keys alone', () => {
  const { chosen, press } = setup('unified');
  assert.equal(press(key('d', { meta: true })), false, '⌘D stays free for the system and menus');
  assert.equal(press(key('d', { ctrl: true })), false);
  assert.equal(press(key('D')), false);
  assert.equal(press(key('d', { repeat: true })), false, 'Holding the key does not switch back and forth');
  assert.equal(press(key('x')), false);
  assert.deepEqual(chosen, []);
});

void test('layout keys keep their default action without a diff on screen or while a modal is open', () => {
  const none = setup(undefined);
  assert.equal(none.press(key('d')), false);
  const modal = setup('unified', true);
  assert.equal(modal.press(key('d')), false);
  assert.equal(modal.press(key('s')), false);
  assert.deepEqual(modal.chosen, []);
});

void test('layout keys never fire while typing or inside a dialog', () => {
  const textarea: FakeTarget = { tagName: 'TEXTAREA' };
  const input: FakeTarget = { tagName: 'INPUT' };
  const editor: FakeTarget = { tagName: 'DIV', isContentEditable: true, closest: () => null };
  const inDialog: FakeTarget = {
    tagName: 'BUTTON',
    closest: (selector: string) => (selector.includes('[role="dialog"]') ? {} : null),
  };
  // A comment editor inside a diff's shadow root is retargeted at its host; the composed path still has it.
  const host: FakeTarget = { tagName: 'DIFFS-CONTAINER', closest: () => null };
  const { chosen, press } = setup('unified');
  for (const path of [[textarea], [input], [editor], [inDialog], [textarea, host]]) {
    assert.equal(isShortcutSuppressed(key('d', { path }) as unknown as KeyboardEvent), true);
    assert.equal(press(key('d', { path })), false);
    assert.equal(press(key('u', { path })), false);
  }
  assert.deepEqual(chosen, []);
  assert.equal(isShortcutSuppressed(key('d') as unknown as KeyboardEvent), false);
  // A focused checkbox suppresses keys unless the map lets checkboxes through (V on the Explanation); text never does.
  const checkbox = { tagName: 'INPUT', type: 'checkbox' };
  const text = { tagName: 'INPUT', type: 'text' };
  assert.equal(isShortcutSuppressed(key('v', { path: [checkbox] }) as unknown as KeyboardEvent), true);
  assert.equal(isShortcutSuppressed(key('v', { path: [checkbox] }) as unknown as KeyboardEvent, { checkboxes: true }), false);
  for (const path of [[text], [textarea], [editor]])
    assert.equal(isShortcutSuppressed(key('v', { path }) as unknown as KeyboardEvent, { checkboxes: true }), true);
  const composing = { ...key('d'), isComposing: true };
  assert.equal(isShortcutSuppressed(composing as unknown as KeyboardEvent), true);
});

void test("Pierre's line index identifies the same line in both layouts", () => {
  assert.equal(unifiedLineIndex('12,7'), 12);
  assert.equal(unifiedLineIndex('0,0'), 0);
  assert.equal(unifiedLineIndex('4'), 4);
  assert.equal(unifiedLineIndex(''), undefined);
  assert.equal(unifiedLineIndex(null), undefined);
  assert.equal(unifiedLineIndex('x,1'), undefined);
});

/** A page with stepped frames and a ResizeObserver the test delivers to, around one scroller with two children. */
function followPage() {
  const frames = new Map<number, () => void>();
  let id = 0;
  const observers: { callback: ResizeObserverCallback; targets: Set<unknown> }[] = [];
  const saved = {
    raf: globalThis.requestAnimationFrame,
    caf: globalThis.cancelAnimationFrame,
    ro: globalThis.ResizeObserver,
  };
  globalThis.requestAnimationFrame = (run: FrameRequestCallback) => {
    frames.set(++id, () => run(0));
    return id;
  };
  globalThis.cancelAnimationFrame = (frame: number) => void frames.delete(frame);
  globalThis.ResizeObserver = class {
    entry: { callback: ResizeObserverCallback; targets: Set<unknown> };
    constructor(callback: ResizeObserverCallback) {
      this.entry = { callback, targets: new Set() };
      observers.push(this.entry);
    }
    observe(target: unknown) {
      this.entry.targets.add(target);
    }
    unobserve() {}
    disconnect() {
      this.entry.targets.clear();
    }
  };
  type Child = { height: number; getBoundingClientRect: () => { height: number } };
  const children: Child[] = [500, 800].map((height) => {
    const element: Child = { height, getBoundingClientRect: () => ({ height: element.height }) };
    return element;
  });
  const scroller = {
    children,
    scrollTop: 100,
    clientHeight: 400,
    scrollHeight: 2000,
    isConnected: true,
    slicesDrawing: false,
    getBoundingClientRect: () => ({ top: 0, bottom: 400, height: 400 }),
    querySelectorAll: () => [
      ...(scroller.slicesDrawing
        ? [
            {
              getBoundingClientRect: () => ({ top: 200, bottom: 300 }),
              getClientRects: () => [{}],
              checkVisibility: () => true,
            },
          ]
        : []),
      // A slice of a collapsed file: not rendered, so not waited for.
      { getBoundingClientRect: () => ({ top: 0, bottom: 0 }), getClientRects: () => [], checkVisibility: () => false },
    ],
    addEventListener() {},
    removeEventListener() {},
  };
  const deliver = (targets: Child[]) => {
    for (const observer of observers) {
      const entries = targets
        .filter((target) => observer.targets.has(target))
        .map((target) => ({
          target,
          borderBoxSize: [{ blockSize: target.height }],
          contentRect: { height: target.height },
        }));
      if (entries.length)
        observer.callback(entries as unknown as ResizeObserverEntry[], observer as unknown as ResizeObserver);
    }
  };
  return {
    scroller,
    children,
    /** Runs the frame's callbacks, then, as a rendering does after layout, delivers the size changes. */
    frame(resized: Child[] = []) {
      const due = [...frames.values()];
      frames.clear();
      for (const run of due) run();
      deliver(resized);
    },
    /** The first rendering after observe() reports every observed element. */
    initial: () => deliver(children),
    restore() {
      globalThis.requestAnimationFrame = saved.raf;
      globalThis.cancelAnimationFrame = saved.caf;
      globalThis.ResizeObserver = saved.ro;
    },
  };
}

void test('followScrollAnchor untilSettled ends once the layout has changed and come to rest, not after a time', () => {
  const page = followPage();
  try {
    let target = 100;
    const follow = followScrollAnchor(page.scroller as unknown as HTMLElement, () => target, 60_000, {
      untilSettled: true,
    });
    page.initial();
    // Nothing has changed height yet: the switch may not have rendered, so it keeps following.
    page.frame();
    page.frame();
    assert.equal(follow.active(), true, 'no change yet: it keeps following');
    // The layout switch renders: the first child grows by 300px, and the anchor moves with it. A slice of a large
    // diff near the view has not drawn yet.
    page.scroller.slicesDrawing = true;
    page.children[0].height = 800;
    target = 400;
    page.frame([page.children[0]]);
    assert.equal(page.scroller.scrollTop, 400, 'it puts the reader back');
    page.frame();
    page.frame();
    assert.equal(follow.active(), true, 'a slice near the view is still drawing');
    // It draws, and a child below grows: a frame reads the change, so it keeps following for one more.
    page.scroller.slicesDrawing = false;
    page.children[1].height = 900;
    page.frame([page.children[1]]);
    assert.equal(follow.active(), true, 'the last frame saw a change');
    page.frame();
    page.frame();
    assert.equal(follow.active(), true, 'two frames at rest are not enough');
    page.frame();
    assert.equal(follow.active(), false, 'in place, nothing drawing, and three renderings with no change: it ends');
  } finally {
    page.restore();
  }
});

void test('followScrollAnchor without untilSettled follows while its time lasts', () => {
  const page = followPage();
  try {
    const follow = followScrollAnchor(page.scroller as unknown as HTMLElement, () => 100, 60_000);
    page.children[0].height = 900;
    for (let i = 0; i < 5; i++) page.frame([page.children[0]]);
    for (let i = 0; i < 5; i++) page.frame();
    assert.equal(follow.active(), true);
    follow();
    assert.equal(follow.active(), false);
  } finally {
    page.restore();
  }
});

void test("heightsUnsettled: settled once the parts near the view are drawn, unskipped and delivered at their heights", async () => {
  const { heightsUnsettled } = await import('../lib/diff-heights');
  const view = { top: 100, bottom: 700 };
  const part = (name: string, top: number, height: number, more: Partial<import('../lib/diff-heights').HeightPart> = {}) => ({
    name,
    top,
    bottom: top + height,
    width: 800,
    rendered: true,
    skipped: false,
    drawing: false,
    height,
    delivered: height,
    ...more,
  });
  assert.equal(heightsUnsettled(view, [part('a', 0, 400), part('b', 400, 400)]), undefined);
  // A part seen for the first time waits for its first delivery; one whose height changed waits for that delivery.
  assert.match(heightsUnsettled(view, [part('a', 0, 400, { delivered: undefined })]) ?? '', /a has not had its first resize/);
  assert.match(heightsUnsettled(view, [part('a', 0, 900, { delivered: 480 })]) ?? '', /a is 900px tall, and the resize from 480px/);
  // A slice or diff host that has not drawn yet, within a viewport of the view.
  assert.match(heightsUnsettled(view, [part('slice', 1200, 300, { drawing: true })]) ?? '', /slice has not drawn its diff yet/);
  // A content-visibility placeholder waits while the browser has said it draws the part's contents, or has said
  // nothing yet; one the browser says it skips is done, wherever its box is (a thin band at the view's edge, say).
  assert.match(heightsUnsettled(view, [part('group', 650, 480, { skipped: true, reported: false })]) ?? '', /group shows its placeholder height, and the browser has said it draws/);
  assert.match(heightsUnsettled(view, [part('group', 750, 480, { skipped: true })]) ?? '', /group shows its placeholder height, and the browser has not said/);
  assert.equal(heightsUnsettled(view, [part('group', -380, 480.4, { skipped: true, reported: true })]), undefined);
  assert.equal(heightsUnsettled(view, [part('group', 300, 480, { skipped: true, reported: true })]), undefined);
  // Drawn: what the browser said no longer matters.
  assert.equal(heightsUnsettled(view, [part('group', 300, 480, { reported: false })]), undefined);
  // Far from the view, hidden, or inside skipped content: nothing to wait for.
  assert.equal(heightsUnsettled(view, [part('far', 1400, 300, { drawing: true, delivered: undefined })]), undefined);
  assert.equal(heightsUnsettled(view, [part('above', -900, 300, { drawing: true })]), undefined);
  assert.equal(heightsUnsettled(view, [part('hidden', 200, 300, { rendered: false, delivered: undefined, drawing: true })]), undefined);
  // A part with no box has nothing to lay out, and ResizeObserver says nothing about it.
  assert.equal(heightsUnsettled(view, [part('empty', 200, 0, { width: 0, delivered: undefined })]), undefined);
  // A change under half a pixel is rounding, not a resize.
  assert.equal(heightsUnsettled(view, [part('a', 0, 400.3, { delivered: 400 })]), undefined);
  // The reason names the first part with its detail, and counts the others.
  assert.equal(
    heightsUnsettled(view, [part('a', 0, 400, { delivered: undefined, detail: () => 'at 0..400' }), part('b', 400, 400, { drawing: true }), part('c', 800, 400, { drawing: true })]),
    'a has not had its first resize delivered yet [at 0..400] (and 2 more parts not settled)'
  );
});

void test('placeholderUnsettled: a skipped part waits on what the browser said of it, not on where its box is', async () => {
  const { placeholderUnsettled } = await import('../lib/diff-heights');
  assert.equal(placeholderUnsettled('group', true), undefined, 'skipped by the browser: not drawn, nothing to wait for');
  assert.match(placeholderUnsettled('group', false) ?? '', /the browser has said it draws its contents/);
  assert.match(placeholderUnsettled('group', undefined) ?? '', /the browser has not said whether it draws its contents/);
});

void test('readerLineCorrection scrolls by how far the reader’s line moved inside its row, unless the position is held', async () => {
  const { readerLineCorrection } = await import('../lib/diff-layout');
  // A slice above the line drew 180px taller than its estimate: the line moved down in its row, so the view follows it.
  assert.equal(readerLineCorrection(400, 580, false), 180);
  // A slice above it drew shorter.
  assert.equal(readerLineCorrection(400, 340, false), -60);
  // Growth below the line leaves it where it was in its row.
  assert.equal(readerLineCorrection(400, 400, false), 0);
  assert.equal(readerLineCorrection(400, 400.6, false), 0, 'under a pixel is rounding');
  // The reader scrolling, a jump's hold or a layout switch's follow keeps the position: nothing to correct.
  assert.equal(readerLineCorrection(400, 580, true), 0);
  // A line no longer rendered, or none noted, gives no correction.
  assert.equal(readerLineCorrection(400, undefined, false), 0);
  assert.equal(readerLineCorrection(undefined, 580, false), 0);
});

/** A diff (`block`) in `page`'s scroller, its top above the view, with one line 20 px into the view. */
function keptLinePage(page: ReturnType<typeof followPage>) {
  const line = {
    top: 20,
    isConnected: true,
    dataset: { line: '5', lineType: 'context' },
    closest: () => null,
    getBoundingClientRect: () => ({ top: line.top, height: 20 }),
  };
  const host = { getBoundingClientRect: () => ({ bottom: 500 }), shadowRoot: { querySelectorAll: () => [line] } };
  const scroller = Object.assign(page.scroller, { className: 'commit-diff-stream' });
  const block = {
    closest: () => scroller,
    getBoundingClientRect: () => ({ top: -100, bottom: 500 }),
    querySelectorAll: () => [host],
  };
  return { line, block: block as unknown as HTMLElement };
}

void test('keepDiffLineInView keeps the line at the top of the view as lines open above it', async () => {
  const { keepDiffLineInView } = await import('../lib/diff-layout');
  const page = followPage();
  try {
    const { line, block } = keptLinePage(page);
    keepDiffLineInView(block);
    line.top = 70;
    page.frame();
    assert.equal(page.scroller.scrollTop, 150);
  } finally {
    page.restore();
  }
});

void test('keepDiffLineInView gives way to a jump: none while one is on its way, and one taking off ends it (#683)', async () => {
  const { keepDiffLineInView } = await import('../lib/diff-layout');
  const { beginJump, jumpEnds, jumpTakesOff } = await import('../lib/tree-symbol-sync');
  const page = followPage();
  try {
    const { line, block } = keptLinePage(page);
    // A jump on its way: its own aim follows the lines that open; the reader's old line is not put back.
    let jump = beginJump();
    jumpTakesOff(jump);
    keepDiffLineInView(block);
    line.top = 70;
    page.frame();
    assert.equal(page.scroller.scrollTop, 100);
    jumpEnds(jump, 'landed');
    // Kept, then a jump takes off: the jump's scroll is not fought.
    line.top = 20;
    keepDiffLineInView(block);
    jump = beginJump();
    jumpTakesOff(jump);
    line.top = 70;
    page.frame();
    page.frame();
    assert.equal(page.scroller.scrollTop, 100);
    jumpEnds(jump, 'landed');
  } finally {
    page.restore();
  }
});

void test('a scroller is followed while something noted on it is active, and forgets what has stopped', async () => {
  const { noteFollower, scrollerFollowed } = await import('../lib/diff-layout');
  const scroller = {} as Element;
  const other = {} as Element;
  assert.equal(scrollerFollowed(scroller), false);
  let holding = true;
  noteFollower(scroller, () => holding);
  assert.equal(scrollerFollowed(scroller), true);
  assert.equal(scrollerFollowed(other), false, 'only the scroller it was noted on');
  holding = false;
  assert.equal(scrollerFollowed(scroller), false);
  holding = true;
  assert.equal(scrollerFollowed(scroller), false, 'a follower that stopped is forgotten');
  // Noting another forgets the stopped ones too, though nobody asked about the scroller in between.
  const busy = {} as Element;
  let first = true;
  noteFollower(busy, () => first);
  first = false;
  noteFollower(busy, () => false);
  first = true;
  assert.equal(scrollerFollowed(busy), false, 'noting a follower forgets the stopped ones');
});

void test('layoutPendingAbove: what is still to draw or be placed above a line moves it', async () => {
  const { layoutPendingAbove } = await import('../lib/diff-heights');
  // The view starts at 200; the jumped-to line is at 500.
  const top = 200;
  const y = 500;
  const tiled = [{ index: 0, top: -300, bottom: 150 }, { index: 1, top: 150, bottom: 400 }, { index: 2, top: 400, bottom: 900 }];
  assert.equal(layoutPendingAbove(top, y, [], tiled), false, 'drawn and placed: at rest');
  // A placeholder in the view above the line.
  assert.equal(layoutPendingAbove(top, y, [{ top: 300, bottom: 300, drawing: true }], tiled), true);
  // Below the line, or drawn: it moves nothing above it.
  assert.equal(layoutPendingAbove(top, y, [{ top: 600, bottom: 700, drawing: true }], tiled), false);
  assert.equal(layoutPendingAbove(top, y, [{ top: 300, bottom: 400, drawing: false }], tiled), false);
  // A slice above the view's top in a row across the top edge: its growth pushes the line, and no one makes up for it.
  assert.equal(layoutPendingAbove(top, y, [{ top: 120, bottom: 140, drawing: true, row: { top: 150, bottom: 400 } }], tiled), true);
  assert.equal(layoutPendingAbove(top, y, [{ top: 60, bottom: 90, drawing: true, row: { top: -300, bottom: 250 } }], tiled), true);
  // ...but in a row wholly above the view, the virtualizer keeps the view in place.
  assert.equal(layoutPendingAbove(top, y, [{ top: 60, bottom: 90, drawing: true, row: { top: -300, bottom: 150 } }], tiled), false);
  // A row drawn taller than the stream has placed the next one for: they overlap until the next render.
  assert.equal(layoutPendingAbove(top, y, [], [{ index: 1, top: 150, bottom: 2100 }, { index: 2, top: 400, bottom: 900 }]), true);
  // Rows apart only because rows between them are not mounted are not compared.
  assert.equal(layoutPendingAbove(top, y, [], [{ index: 1, top: 150, bottom: 400 }, { index: 5, top: 2000, bottom: 2400 }]), false);
});

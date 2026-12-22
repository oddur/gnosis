import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { JSDOM } from 'jsdom';
import type * as ReactModule from 'react';

// `CloseWhenHidden` (components/PrActionControls.tsx, #542): an action popover closes when React <Activity> hides its
// workspace or the window loses focus, and never because its owner closed it normally.
const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const g = globalThis as Record<string, unknown>;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver'])
  Object.defineProperty(g, key, { value: (dom.window as unknown as Record<string, unknown>)[key], configurable: true });
g.IS_REACT_ACT_ENVIRONMENT = true;

let React: typeof ReactModule;
let createRoot: typeof import('react-dom/client').createRoot;
let createPortal: typeof import('react-dom').createPortal;
let CloseWhenHidden: typeof import('../components/PrActionControls').CloseWhenHidden;
before(async () => {
  React = await import('react');
  ({ createRoot } = await import('react-dom/client'));
  ({ createPortal } = await import('react-dom'));
  ({ CloseWhenHidden } = await import('../components/PrActionControls'));
});
/**
 * Resolves after every microtask queued so far. The watcher queues its close check as a microtask during the commit;
 * microtasks run in order, so one queued after the commit runs after it. A deterministic order, not a delay.
 */
const afterQueuedMicrotasks = () => new Promise<void>((resolve) => queueMicrotask(resolve));

/**
 * A popover's watcher inside an Activity, as a PR workspace has it, and its content in a portal on the body, as the
 * real menu content is (DropdownMenu.Portal). The portal is rendered outside the Activity here: React 19.2 also hides
 * host nodes inside a portal of a hidden Activity, so content inside it would read hidden even without the watcher.
 * Outside it, only CloseWhenHidden hides the content, which is what the display check tests.
 */
function setup() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const closes: number[] = [];
  const content = { current: null as HTMLDivElement | null };
  const render = async (open: boolean, mode: 'visible' | 'hidden' = 'visible') => {
    React.act(() => {
      root.render(
        <>
          <React.Activity mode={mode}>
            <CloseWhenHidden open={open} onClose={() => closes.push(1)} content={content} />
          </React.Activity>
          {open && createPortal(<div id="popup" ref={(node) => { content.current = node; }} />, document.body)}
        </>
      );
    });
    await afterQueuedMicrotasks();
  };
  return {
    render,
    closes,
    unmount: () => {
      React.act(() => {
        root.unmount();
      });
    },
  };
}

void test('a normal close never calls onClose', async () => {
  const { render, closes, unmount } = setup();
  await render(true);
  await render(false);
  assert.equal(closes.length, 0, 'The owner closed it: nothing to undo, no cancel after a merge or a step card');
  await render(true);
  await render(false);
  assert.equal(closes.length, 0);
  unmount();
});

void test('a hidden workspace closes its open popover, and hides it at once', async () => {
  const { render, closes, unmount } = setup();
  await render(true);
  const popup = document.getElementById('popup') as HTMLElement;
  await render(true, 'hidden');
  assert.equal(closes.length, 1);
  assert.equal(popup.style.display, 'none', 'Hidden in the same commit, so it never paints without its control');
  unmount();
});

void test('the window losing focus closes an open popover, and only an open one', async () => {
  const { render, closes, unmount } = setup();
  await render(true);
  window.dispatchEvent(new Event('blur'));
  assert.equal(closes.length, 1);
  await render(false);
  window.dispatchEvent(new Event('blur'));
  assert.equal(closes.length, 1, 'A closed popover does not listen');
  unmount();
});

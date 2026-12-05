import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLivePages, flushLivePages, type Page } from './live-pages';

/** A page that answers a round trip at once, or never, and records that it was asked. */
function page(name: string, { answers = true, destroyed = false, crashed = false } = {}) {
  const asked: string[] = [];
  const value: Page & { name: string; asked: string[] } = {
    name,
    asked,
    isDestroyed: () => destroyed,
    isCrashed: () => crashed,
    executeJavaScript: (code) => {
      asked.push(code);
      return answers ? Promise.resolve(0) : new Promise(() => {});
    },
  };
  return value;
}

/** A backstop that never fires: a flush that settles proves it did not wait on it. */
const never = new Promise(() => {});

void test('a suite that destroyed its window and exits at once does not wait on that page or the backstop', async () => {
  const tracker = createLivePages<ReturnType<typeof page>>();
  const destroyedWindow = page('destroyed window, page not yet destroyed', { answers: false });
  const live = page('live');
  // win.destroy() marks the page before the suite's next call, app.exit (tests/electron-test-shim.ts).
  tracker.markClosing(destroyedWindow);
  await flushLivePages([destroyedWindow, live], tracker, never);
  assert.deepEqual(destroyedWindow.asked, [], 'A page whose window was destroyed is not asked');
  assert.deepEqual(live.asked, ['0'], 'A live page still gets its round trip');
});

void test('only live pages are round-tripped: destroyed, crashed and closing pages are skipped', async () => {
  const tracker = createLivePages<ReturnType<typeof page>>();
  const pages = [
    page('destroyed', { answers: false, destroyed: true }),
    page('crashed', { answers: false, crashed: true }),
    page('closing', { answers: false }),
    page('live'),
  ];
  tracker.markClosing(pages[2]);
  assert.deepEqual(
    tracker.live(pages).map(({ name }) => name),
    ['live']
  );
  assert.equal(tracker.isClosing(pages[2]), true);
  assert.equal(tracker.isClosing(pages[3]), false);
  await flushLivePages(pages, tracker, never);
  assert.deepEqual(
    pages.map(({ asked }) => asked.length),
    [0, 0, 0, 1]
  );
});

void test('a live page that never answers is ended by the backstop', async () => {
  const tracker = createLivePages<ReturnType<typeof page>>();
  const hung = page('hung', { answers: false });
  let release = () => {};
  const backstop = new Promise<void>((resolve) => (release = resolve));
  const flushed = flushLivePages([hung], tracker, backstop);
  release();
  await flushed;
  assert.deepEqual(hung.asked, ['0']);
});

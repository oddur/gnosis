import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

void test('Quick zoom presses keep every step: one save after the keys stop, and a stale echo does not undo them', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const saves: { size?: number }[] = [];
  const resolvers: (() => void)[] = [];
  const page = new EventTarget();
  Object.assign(globalThis, {
    window: Object.assign(page, {
      electronAPI: {
        saveTerminalFont: (patch: { size?: number }) => {
          saves.push(patch);
          return new Promise<void>((resolve) => resolvers.push(resolve));
        },
      },
    }),
  });
  const store = await import('../lib/terminal-font-store');
  const size = () => store.currentTerminalFont().size;
  /** What main broadcasts after a save: preferences with a terminal font size. */
  const echo = (value: number) =>
    page.dispatchEvent(Object.assign(new Event('gnosis-preferences-changed'), { detail: { terminalFont: { size: value } } }));
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  store.zoomTerminalFont('in');
  store.zoomTerminalFont('in');
  assert.equal(size(), 15, 'applied at once');
  assert.equal(saves.length, 0, 'not saved while the keys go on');
  mock.timers.tick(store.ZOOM_SAVE_DELAY_MS);
  await settle();
  assert.deepEqual(saves, [{ size: 15 }], 'one save, of the terminal font size only');

  // An older size arrives while the save runs, and another press follows: neither step is lost.
  echo(14);
  assert.equal(size(), 15);
  store.zoomTerminalFont('in');
  assert.equal(size(), 16);
  resolvers.shift()?.();
  await settle();
  echo(15);
  assert.equal(size(), 16, 'the echo of the first save does not undo the second press');
  mock.timers.tick(store.ZOOM_SAVE_DELAY_MS);
  await settle();
  assert.deepEqual(saves.at(-1), { size: 16 });
  resolvers.shift()?.();
  await settle();

  // Saved: preferences rule again, so a change from another window applies.
  echo(18);
  assert.equal(size(), 18);
  store.zoomTerminalFont('reset');
  assert.equal(size(), 13);
  mock.timers.reset();
});

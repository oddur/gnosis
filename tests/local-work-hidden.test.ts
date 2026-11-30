import test from 'node:test';
import assert from 'node:assert/strict';

// Two windows share localStorage. A fake one, and a window that dispatches `storage` events.
const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  },
  window: new EventTarget(),
});

void test('hidden worktrees: a write keeps the other window’s entries, and its writes are picked up', async () => {
  const { hiddenWorktrees, setWorktreeHidden, subscribeHiddenWorktrees } = await import('../lib/use-local-work');
  const { worktreeKey } = await import('../lib/local-work');
  let notified = 0;
  const stop = subscribeHiddenWorktrees(() => notified++);
  setWorktreeHidden('o/r', '/a', true);
  assert.deepEqual([...hiddenWorktrees()], [worktreeKey('o/r', '/a')]);
  // Another window hides /b: its storage event reaches this one.
  store.set('gnosis-local-work-hidden:v1', JSON.stringify([worktreeKey('o/r', '/a'), worktreeKey('o/r', '/b')]));
  const event = Object.assign(new Event('storage'), { key: 'gnosis-local-work-hidden:v1' });
  (globalThis as unknown as { window: EventTarget }).window.dispatchEvent(event);
  assert.ok(hiddenWorktrees().has(worktreeKey('o/r', '/b')));
  // Another window writes without this one hearing of it: this window's next write still keeps it.
  store.set('gnosis-local-work-hidden:v1', JSON.stringify([worktreeKey('o/r', '/a'), worktreeKey('o/r', '/b'), worktreeKey('o/r', '/c')]));
  setWorktreeHidden('o/r', '/a', false);
  assert.deepEqual(JSON.parse(store.get('gnosis-local-work-hidden:v1') ?? '[]'), [worktreeKey('o/r', '/b'), worktreeKey('o/r', '/c')]);
  assert.ok(notified >= 3);
  stop();
});

void test('collapsed repositories: saved per repository, case-insensitively, and shared with other windows', async () => {
  const { collapsedRepos, setRepoCollapsed, subscribeCollapsedRepos } = await import('../lib/use-local-work');
  let notified = 0;
  const stop = subscribeCollapsedRepos(() => notified++);
  setRepoCollapsed('Klang/Engine', true);
  assert.deepEqual([...collapsedRepos()], ['klang/engine']);
  assert.deepEqual(JSON.parse(store.get('gnosis-local-work-collapsed:v1') ?? '[]'), ['klang/engine']);
  // Another window collapses klang/tools: its storage event reaches this one.
  store.set('gnosis-local-work-collapsed:v1', JSON.stringify(['klang/engine', 'klang/tools']));
  const event = Object.assign(new Event('storage'), { key: 'gnosis-local-work-collapsed:v1' });
  (globalThis as unknown as { window: EventTarget }).window.dispatchEvent(event);
  assert.ok(collapsedRepos().has('klang/tools'));
  // A write starts from what is saved now: expanding one keeps the other window's choice.
  store.set('gnosis-local-work-collapsed:v1', JSON.stringify(['klang/engine', 'klang/tools', 'o/third']));
  setRepoCollapsed('klang/engine', false);
  assert.deepEqual(JSON.parse(store.get('gnosis-local-work-collapsed:v1') ?? '[]'), ['klang/tools', 'o/third']);
  // Other keys do not touch it.
  store.set('gnosis-local-work-collapsed:v1', '[]');
  (globalThis as unknown as { window: EventTarget }).window.dispatchEvent(Object.assign(new Event('storage'), { key: 'other' }));
  assert.ok(collapsedRepos().has('o/third'));
  assert.ok(notified >= 3);
  stop();
});

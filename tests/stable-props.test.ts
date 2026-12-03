import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedProps, withStableCallbacks } from '../lib/stable-props';

/** Memoized sections keep their function props' identity across the page's renders (lib/stable-props.ts). */

void test('withStableCallbacks keeps one proxy per key that calls the latest function', () => {
  const calls: string[] = [];
  type Props = { title: string; onOpen?: (id: string) => void; items: number[] };
  const items = [1];
  const proxies = new Map<string, (...args: never[]) => unknown>();
  const latest = { current: { title: 'a', onOpen: (id: string) => calls.push(`first ${id}`), items } as Props };
  const first = withStableCallbacks(latest.current, latest, proxies);
  // A new closure in the next render: the same proxy, and it calls the new one.
  latest.current = { title: 'a', onOpen: (id: string) => calls.push(`second ${id}`), items };
  const second = withStableCallbacks(latest.current, latest, proxies);
  assert.equal(second.onOpen, first.onOpen);
  assert.deepEqual(changedProps(first, second), []);
  second.onOpen?.('x');
  assert.deepEqual(calls, ['second x']);
  // Values pass through as they are: a new value is a change.
  latest.current = { title: 'b', onOpen: latest.current.onOpen, items: [1] };
  const third = withStableCallbacks(latest.current, latest, proxies);
  assert.deepEqual(changedProps(second, third), ['title', 'items']);
  // A function that goes away is undefined, so what shows only with it hides; it comes back as the same proxy.
  latest.current = { title: 'b', items: third.items };
  const fourth = withStableCallbacks(latest.current, latest, proxies);
  assert.equal(fourth.onOpen, undefined);
  assert.deepEqual(changedProps(third, fourth), ['onOpen']);
  latest.current = { title: 'b', onOpen: () => {}, items: third.items };
  assert.equal(withStableCallbacks(latest.current, latest, proxies).onOpen, first.onOpen);
  assert.deepEqual(changedProps(undefined, fourth), ['(first render)']);
});

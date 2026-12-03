import { useInsertionEffect, useRef } from 'react';

type Callback = (...args: never[]) => unknown;

/**
 * `props` with each function replaced by a proxy kept per key, which calls that key's latest function: a memoized
 * component then renders again only when a value changes, not when its parent made new closures. A key whose function
 * goes away is undefined again, and comes back as the same proxy.
 */
export function withStableCallbacks<P extends object>(
  props: P,
  latest: { current: P },
  proxies: Map<string, Callback>
): P {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (typeof value !== 'function') {
      out[key] = value;
      continue;
    }
    let proxy = proxies.get(key);
    if (!proxy) {
      proxy = (...args: never[]) => (latest.current as Record<string, Callback | undefined>)[key]?.(...args);
      proxies.set(key, proxy);
    }
    out[key] = proxy;
  }
  return out as P;
}

/** The keys whose values differ between two prop objects, by identity: what made a memoized component render. */
export function changedProps(previous: object | undefined, next: object): string[] {
  if (!previous) return ['(first render)'];
  const before = previous as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !Object.is(before[key], after[key]));
}

/**
 * withStableCallbacks for a component's props, across its renders. Only for event callbacks: a proxy calls the props
 * committed last (updated before any layout effect runs), so a function the component calls while it renders would see
 * the last commit's. Data a render reads must come as values, which the memo compares.
 */
export function useStableCallbacks<P extends object>(props: P): P {
  const latest = useRef(props);
  useInsertionEffect(() => {
    latest.current = props;
  });
  const proxies = useRef(new Map<string, Callback>());
  return withStableCallbacks(props, latest, proxies.current);
}

/** Whether two sets hold the same members. */
export function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

/** Whether two lists hold, in order, items whose own fields are the same values (one level deep). */
export function sameItems<T extends object>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, index) => item === b[index] || changedProps(item, b[index]).length === 0);
}

/**
 * `value`, or the one this hook returned last while `same` says they are equal: a value rebuilt every render (a set of
 * viewed files, a list of drafts) keeps its identity until its contents change, so a memoized view renders only then.
 */
export function useHeld<T>(value: T, same: (a: T, b: T) => boolean): T {
  const held = useRef<{ value: T }>(undefined);
  if (held.current && same(held.current.value, value)) return held.current.value;
  held.current = { value };
  return value;
}

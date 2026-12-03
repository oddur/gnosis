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

import { createElement, lazy, useState, type ComponentProps, type ComponentType } from 'react';

/*
 * Components loaded on first use, with no preloaders: a part that only lazy-loads a component (an illustration's map
 * explorer) imports this, not lib/lazy-screen.ts, which brings the diff and inspection caches with it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches React.lazy's own constraint
export type AnyComponent = ComponentType<any>;
export type LazyScreen<C extends AnyComponent> = ComponentType<ComponentProps<C>> & { preload: () => Promise<unknown> };

/**
 * A component loaded on first use. Once loaded it renders directly: React.lazy suspends on its
 * first render even when the import has finished, which would show a fallback after a preload.
 */
export function lazyComponent<C extends AnyComponent>(loader: () => Promise<C>): LazyScreen<C> {
  let loading: Promise<{ default: C }> | undefined;
  let loaded: C | undefined;
  const load = () => {
    loading ??= loader().then((component) => {
      loaded = component;
      return { default: component };
    });
    // A failed load can be retried, for example after a dropped dev-server connection.
    loading.catch(() => (loading = undefined));
    return loading;
  };
  const Lazy = lazy(load);
  // Each instance keeps the type it mounted with, so resolving never remounts its content.
  const Screen = (props: ComponentProps<C>) => createElement(useState(() => loaded ?? Lazy)[0], props);
  return Object.assign(Screen, { preload: () => load().catch(() => {}) });
}


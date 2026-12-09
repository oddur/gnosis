import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { JSDOM } from 'jsdom';
import type * as ReactModule from 'react';
import { emptyGraph, type DependencyGraph, type DependencyGraphRequest } from '../lib/dependency-graph';

// The renderer's dependency graphs (lib/dependency-graph-cache.ts) in a DOM: a view keeps its graph when the cache lets
// the entry go while the view is open.
const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const g = globalThis as Record<string, unknown>;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node'])
  Object.defineProperty(g, key, { value: (dom.window as unknown as Record<string, unknown>)[key], configurable: true });
g.IS_REACT_ACT_ENVIRONMENT = true;

let React: typeof ReactModule;
let createRoot: typeof import('react-dom/client').createRoot;
let cache: typeof import('../lib/dependency-graph-cache');
const reads: string[] = [];

before(async () => {
  React = await import('react');
  ({ createRoot } = await import('react-dom/client'));
  cache = await import('../lib/dependency-graph-cache');
  (dom.window as unknown as { electronAPI: unknown }).electronAPI = {
    dependencyGraph: (request: DependencyGraphRequest): Promise<DependencyGraph> => {
      reads.push(request.headSha);
      return Promise.resolve(emptyGraph([request.headSha]));
    },
  };
});
after(() => dom.window.close());

const request = (headSha: string): DependencyGraphRequest => ({ url: 'https://github.com/acme/app/pull/7', baseSha: 'base', headSha, files: [] });

void test('an open view keeps its graph when the cache lets it go', async () => {
  const states: (string | undefined)[] = [];
  function View({ tick }: { tick: number }) {
    const state = cache.useDependencyGraph(request('h0'));
    states.push(`${tick}:${state?.status === 'ready' ? state.graph.notes[0] : state?.status}`);
    return null;
  }
  await cache.loadDependencyGraph(request('h0'));
  const host = document.createElement('div');
  const root = createRoot(host);
  await React.act(async () => root.render(React.createElement(View, { tick: 0 })));
  assert.equal(states.at(-1), '0:h0');
  // Sixteen other graphs push h0 out of the cache.
  for (let i = 1; i <= 16; i++) await cache.loadDependencyGraph(request(`h${i}`));
  const before = reads.length;
  await React.act(async () => root.render(React.createElement(View, { tick: 1 })));
  assert.equal(states.at(-1), '1:h0', `still ready: ${states.join(', ')}`);
  assert.equal(reads.length, before, 'not read again');
  await React.act(async () => root.unmount());
});

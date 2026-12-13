import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { JSDOM } from 'jsdom';
import type * as ReactModule from 'react';

// Settings › Review's research rows (components/ResearchSettings.tsx) in a DOM: the Automatic / Off switch, and the
// research clones' size with Clear.
const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const g = globalThis as Record<string, unknown>;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MouseEvent', 'Event'])
  Object.defineProperty(g, key, { value: (dom.window as unknown as Record<string, unknown>)[key], configurable: true });
g.IS_REACT_ACT_ENVIRONMENT = true;

let React: typeof ReactModule;
let act: typeof ReactModule.act;
let createRoot: typeof import('react-dom/client').createRoot;
let settings: typeof import('../components/ResearchSettings');

before(async () => {
  React = await import('react');
  act = React.act;
  ({ createRoot } = await import('react-dom/client'));
  settings = await import('../components/ResearchSettings');
});

/** Runs a step inside act and lets its effects, microtasks included, settle. */
const run = (step: () => unknown) =>
  act(async () => {
    await step();
  });

function api(bytes: number) {
  const calls: string[] = [];
  let size = bytes;
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    researchClonesSize: () => {
      calls.push('size');
      return Promise.resolve(size);
    },
    clearResearchClones: () => {
      calls.push('clear');
      size = 0;
      return Promise.resolve(size);
    },
  };
  return calls;
}

async function mount(props: { mode: 'automatic' | 'off'; parallel: boolean; changes: string[] }) {
  document.body.innerHTML = '';
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const { ResearchSettings } = settings;
  await run(() =>
    root.render(
      <ResearchSettings mode={props.mode} parallel={props.parallel} onChange={(next) => props.changes.push(next)} />
    )
  );
  return root;
}

const toggle = () => document.querySelector<HTMLButtonElement>('[role=switch][aria-label="Research before writing"]');
const clearButton = () => [...document.querySelectorAll('button')].find((button) => button.textContent === 'Clear');

void test('the research row switches between Automatic and Off', async () => {
  api(0);
  const changes: string[] = [];
  const root = await mount({ mode: 'off', parallel: true, changes });
  assert.equal(toggle()?.getAttribute('aria-checked'), 'false');
  assert.match(document.body.textContent, /Research before writing/);
  assert.match(document.body.textContent, /^Research before writingOff\./);
  // The cost rule: under 40 lines skips, under 400 makes one call; reuse is the previous run at the same commit.
  assert.match(document.body.textContent, /under 40 changed lines/);
  assert.match(document.body.textContent, /under 400 lines in up to 3 sections makes one extra model call/);
  assert.match(document.body.textContent, /same commit/);
  await run(() => toggle()?.click());
  assert.deepEqual(changes, ['automatic']);
  await run(() => root.unmount());

  const on = await mount({ mode: 'automatic', parallel: true, changes });
  assert.equal(toggle()?.getAttribute('aria-checked'), 'true');
  await run(() => toggle()?.click());
  assert.deepEqual(changes, ['automatic', 'off']);
  await run(() => on.unmount());
});

void test('without parallel sections the switch is off and disabled, and says why', async () => {
  api(0);
  const root = await mount({ mode: 'automatic', parallel: false, changes: [] });
  assert.equal(toggle()?.getAttribute('aria-checked'), 'false');
  assert.equal(toggle()?.disabled, true);
  assert.match(document.body.textContent, /needs “Write sections in parallel”/);
  await run(() => root.unmount());
});

void test('the clones row shows their size, and Clear empties them', async () => {
  const calls = api(Math.round(1.5 * 1024 ** 3));
  const root = await mount({ mode: 'off', parallel: true, changes: [] });
  assert.match(document.body.textContent, /Research clones1\.5 GB on disk, up to 5 GB\./);
  assert.match(document.body.textContent, /research answers/);
  assert.equal(clearButton()?.disabled, false);
  await run(() => clearButton()?.click());
  assert.deepEqual(calls, ['size', 'clear']);
  assert.match(document.body.textContent, /0B on disk/);
  assert.equal(clearButton()?.disabled, true);
  await run(() => root.unmount());
  assert.equal(settings.cloneSize(300 * 1024 * 1024), '300.0MB');
});

async function mountWeb(props: { enabled: boolean; parallel: boolean; changes: boolean[] }) {
  document.body.innerHTML = '';
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const { SinglePassWebSetting } = settings;
  await run(() =>
    root.render(
      <SinglePassWebSetting enabled={props.enabled} parallel={props.parallel} onChange={(next) => props.changes.push(next)} />
    )
  );
  return root;
}
const webToggle = () => document.querySelector<HTMLButtonElement>('[role=switch][aria-label="Web search and context"]');

void test('the single-pass web setting applies only to one-pass writing; with parallel sections research does the web', async () => {
  const changes: boolean[] = [];
  const single = await mountWeb({ enabled: true, parallel: false, changes });
  assert.equal(webToggle()?.getAttribute('aria-checked'), 'true');
  assert.equal(webToggle()?.disabled, false);
  assert.match(document.body.textContent, /one pass/);
  await run(() => webToggle()?.click());
  assert.deepEqual(changes, [false]);
  await run(() => single.unmount());

  const parallel = await mountWeb({ enabled: true, parallel: true, changes });
  assert.equal(webToggle()?.getAttribute('aria-checked'), 'false');
  assert.equal(webToggle()?.disabled, true);
  assert.match(document.body.textContent, /Research before writing/);
  await run(() => parallel.unmount());
});

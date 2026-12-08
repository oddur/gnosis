import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { JSDOM } from 'jsdom';
import type * as ReactModule from 'react';
import type { ExplanationSetup } from '../lib/explanation-options';
import type { GenerateReviewRequest } from '../lib/types';

// "Regenerate with different settings…" in the setup form (components/ExplanationSetupDialog.tsx), in a DOM: it opens
// on the explanation's own settings, reads Regenerate with a change summary, and leaves Remember off.
const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const g = globalThis as Record<string, unknown>;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'MouseEvent', 'Event', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'])
  Object.defineProperty(g, key, { value: (dom.window as unknown as Record<string, unknown>)[key], configurable: true });
g.IS_REACT_ACT_ENVIRONMENT = true;

let React: typeof ReactModule;
let act: typeof ReactModule.act;
let createRoot: typeof import('react-dom/client').createRoot;
let form: typeof import('../components/ExplanationSetupDialog');
let options: typeof import('../lib/explanation-options');

before(async () => {
  // File icons are bundled by Vite (import.meta.glob); the form's file rows only need a name here.
  const { createRequire } = await import('node:module');
  const path = await import('node:path');
  const require = createRequire(__filename);
  const icons = path.resolve(__dirname, '../lib/file-icons.ts');
  require.cache[icons] = { id: icons, filename: icons, loaded: true, exports: { fileIcon: () => ({ name: 'file', light: '', dark: '' }) } } as unknown as NodeJS.Module;
  React = await import('react');
  act = React.act;
  ({ createRoot } = await import('react-dom/client'));
  form = await import('../components/ExplanationSetupDialog');
  options = await import('../lib/explanation-options');
});

const run = (step: () => unknown) =>
  act(async () => {
    await step();
  });

const request: GenerateReviewRequest = {
  prUrl: 'https://github.com/org/repo/pull/1',
  provider: 'claude',
  model: 'claude-opus-5-5',
  instructions: '',
  previousReviewId: 'saved-review',
};

/** The setup main answers for an explanation written as a Bugfix with Sonnet 5.5, whose noise followed the repository. */
function setup(): ExplanationSetup {
  const { normalizeExplanationOptions, explanationFile } = options;
  const written = normalizeExplanationOptions({ shape: 'bugfix', provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high', reduceNoise: 'conservative', diagrams: 'off' });
  return {
    title: 'Keep worker commands in order',
    repository: 'org/repo',
    restored: true,
    written,
    defaulted: ['focusedSections'],
    writtenShape: { shape: 'bugfix', source: 'user' },
    options: { ...written, reduceNoise: 'aggressive' },
    files: ['src/queue.ts', 'CHANGELOG.md'].map((path) =>
      explanationFile({ filename: path, status: 'modified', additions: 4, deletions: 1 }, path, '#1 Queue')
    ),
  };
}

async function mount(focus: import('../components/ExplanationSetupDialog').ExplanationSetupFocus | undefined, started: GenerateReviewRequest[]) {
  document.body.innerHTML = '';
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    platform: 'darwin',
    loadPreferences: () => Promise.resolve({}),
    getExplanationSetup: () => Promise.resolve(setup()),
    onExplanationSetupUpdate: () => () => undefined,
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const requests = [request];
  await run(() =>
    root.render(
      <form.ExplanationSetupForm
        requests={requests}
        focus={focus}
        onGenerate={(value) => {
          started.push(value);
          return Promise.resolve();
        }}
      />
    )
  );
  // The setup arrives over IPC: one more turn for it to render.
  await run(() => undefined);
  return root;
}

const summary = () => document.querySelector('[data-regenerate-summary]')?.textContent ?? '';
const submit = () =>
  [...document.querySelectorAll('button')].find((b) => ['Regenerate', 'Generate explanation'].includes(b.textContent.trim()));

void test('opens on the explanation’s own settings, reads Regenerate, and says nothing changes', async () => {
  const started: GenerateReviewRequest[] = [];
  const root = await mount('settings', started);
  assert.equal(document.querySelector('[aria-label="Explanation shape"]')?.textContent, 'Bugfix');
  assert.match(document.querySelector('[aria-label="Explanation model"]')?.textContent ?? '', /Sonnet 5\.5/);
  // Its own Reduce noise level, not the repository's newer one.
  assert.equal(document.querySelector('.explanation-noise-switch [aria-checked=true]')?.textContent, 'Conservative');
  assert.equal(submit()?.textContent.trim(), 'Regenerate');
  assert.match(summary(), /Same settings/);
  assert.match(document.querySelector('[data-setup-defaulted]')?.textContent ?? '', /focused sections/);
  const remember = document.querySelector<HTMLInputElement>('.explanation-remember input');
  assert.equal(remember?.checked, false, 'Remember stays off, so trying settings never changes the repository’s');
  // A change shows in the summary.
  const off = [...document.querySelectorAll<HTMLButtonElement>('.explanation-noise-switch [role=radio]')].find((b) => b.textContent === 'Off');
  await run(() => off?.click());
  assert.match(summary(), /Reduce noise Conservative → Off/);
  assert.equal(submit()?.textContent.trim(), 'Regenerate');
  await run(() => submit()?.click());
  assert.equal(started.length, 1);
  assert.equal(started[0].rememberExplanationOptions, false);
  const sent = started[0].explanationOptions;
  assert.ok(sent);
  assert.equal(sent.reduceNoise, 'off');
  assert.equal(sent.model, 'claude-sonnet-5-5');
  await run(() => root.unmount());
});

void test('an out-of-date notice follows the repository and names the change', async () => {
  const root = await mount('regenerate', []);
  assert.equal(document.querySelector('.explanation-noise-switch [aria-checked=true]')?.textContent, 'Aggressive');
  assert.match(summary(), /Reduce noise Conservative → Aggressive/);
  assert.equal(submit()?.textContent.trim(), 'Regenerate');
  await run(() => root.unmount());
});

void test('a new explanation keeps Generate explanation and shows no summary', async () => {
  const root = await mount(undefined, []);
  assert.equal(submit()?.textContent.trim(), 'Generate explanation');
  assert.equal(document.querySelector('[data-regenerate-summary]'), null);
  assert.equal(document.querySelector<HTMLInputElement>('.explanation-remember input')?.checked, false);
  await run(() => root.unmount());
});

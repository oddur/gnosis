import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { JSDOM } from 'jsdom';
import type * as ReactModule from 'react';
import type { OnboardingState } from '../lib/onboarding';
import type { Preferences } from '../lib/types';

// lib/use-onboarding.ts in a DOM: starting setup before the saved setup has loaded must not replace a setup the
// user paused with Finish later.
const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const g = globalThis as Record<string, unknown>;
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'CustomEvent'])
  Object.defineProperty(g, key, { value: (dom.window as unknown as Record<string, unknown>)[key], configurable: true });
g.IS_REACT_ACT_ENVIRONMENT = true;

let React: typeof ReactModule;
let createRoot: typeof import('react-dom/client').createRoot;
let onboarding: typeof import('../lib/use-onboarding');
let setup: typeof import('../lib/onboarding');

before(async () => {
  React = await import('react');
  ({ createRoot } = await import('react-dom/client'));
  onboarding = await import('../lib/use-onboarding');
  setup = await import('../lib/onboarding');
});
after(() => dom.window.close());

const prefs = {
  watchedRepos: [],
  guestMode: false,
  firstRunSeen: true,
  prInactivityDays: 30,
  ignoreDependabotPrs: true,
  autoBriefings: false,
  provider: 'claude',
  model: 'claude-opus-5-5',
  instructions: '',
  proactiveMode: false,
} as unknown as Preferences;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Mounts the hook with a controllable loadOnboarding, recording every save and the account it was saved for. */
async function mount(loads: Promise<OnboardingState>[], login: string | null = 'me') {
  const saves: OnboardingState[] = [];
  const accounts: (string | null)[] = [];
  let loadCalls = 0;
  (dom.window as unknown as { electronAPI: unknown }).electronAPI = {
    loadOnboarding: () => loads[Math.min(loadCalls++, loads.length - 1)],
    saveOnboarding: (state: OnboardingState, account: string | null) => {
      saves.push(state);
      accounts.push(account);
      return Promise.resolve();
    },
  };
  let hook!: ReturnType<typeof onboarding.useOnboarding>;
  function Probe({ account }: { account: string | null }) {
    hook = onboarding.useOnboarding(prefs, account, undefined, false);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await React.act(async () => root.render(React.createElement(Probe, { account: login })));
  return {
    saves,
    accounts,
    hook: () => hook,
    loadCalls: () => loadCalls,
    signIn: (account: string) => React.act(async () => root.render(React.createElement(Probe, { account }))),
    unmount: () => React.act(async () => root.unmount()),
  };
}

const pausedSetup = (): OnboardingState => ({
  draft: { ...setup.initialSetup(prefs), step: 'repositories', goals: ['review', 'authored'], repositories: ['acme/app'] },
  paused: true,
});

void test('starting setup before the saved setup loads resumes the paused setup', async () => {
  const load = deferred<OnboardingState>();
  const view = await mount([load.promise]);
  await React.act(async () => view.hook().start());
  // Nothing is written, and setup stays closed, while the saved setup is still loading.
  assert.equal(view.saves.length, 0);
  assert.equal(view.hook().open, false);
  const saved = pausedSetup();
  await React.act(async () => load.resolve(saved));
  assert.equal(view.hook().open, true);
  assert.equal(view.saves.length, 1);
  const written = view.saves[0];
  assert.equal(written.paused, false);
  assert.equal(written.draft?.step, saved.draft?.step);
  assert.deepEqual(written.draft?.goals, saved.draft?.goals);
  assert.deepEqual(written.draft?.repositories, saved.draft?.repositories);
  assert.equal(view.loadCalls(), 1);
  await view.unmount();
});

void test('a failed load never writes over the saved setup, and the next start retries it', async () => {
  const failed = deferred<OnboardingState>();
  const retry = deferred<OnboardingState>();
  const view = await mount([failed.promise, retry.promise]);
  await React.act(async () => view.hook().start());
  await React.act(async () => failed.reject(new Error('disk unavailable')));
  assert.equal(view.saves.length, 0);
  assert.equal(view.hook().open, false);
  assert.ok(view.hook().error);
  await React.act(async () => view.hook().start());
  assert.equal(view.loadCalls(), 2);
  const saved = pausedSetup();
  await React.act(async () => retry.resolve(saved));
  assert.equal(view.hook().open, true);
  assert.equal(view.saves.length, 1);
  assert.deepEqual(view.saves[0].draft?.repositories, saved.draft?.repositories);
  await view.unmount();
});

// A deep link to setup (target.onboarding === 'setup') can run start while the GitHub login is still settling.
void test('a start made while the account changes resumes the new account setup', async () => {
  const before = deferred<OnboardingState>();
  const after = deferred<OnboardingState>();
  const view = await mount([before.promise, after.promise], null);
  await React.act(async () => view.hook().start());
  await view.signIn('me');
  await React.act(async () => before.resolve({}));
  assert.equal(view.saves.length, 0);
  assert.equal(view.hook().open, false);
  const saved = pausedSetup();
  await React.act(async () => after.resolve(saved));
  assert.equal(view.hook().open, true);
  assert.equal(view.saves.length, 1);
  assert.deepEqual(view.accounts, ['me']);
  assert.deepEqual(view.saves[0].draft?.repositories, saved.draft?.repositories);
  await view.unmount();
});

void test('a save made before the saved setup loads is kept, and does not lose the saved setup', async () => {
  const load = deferred<OnboardingState>();
  const view = await mount([load.promise, load.promise]);
  // The walkthrough and notification steps save on their own, before the read has returned.
  await React.act(async () => view.hook().tourStep(3));
  await React.act(async () => view.hook().desktopOutcome('notifications', 'completed'));
  const saved = { ...pausedSetup(), desktop: { prompt: 'started' as const } };
  await React.act(async () => load.resolve(saved));
  const state = view.hook().state;
  assert.equal(state.tourStep, 3);
  assert.equal(state.paused, true);
  assert.deepEqual(state.draft?.repositories, saved.draft?.repositories);
  assert.deepEqual([state.desktop?.prompt, state.desktop?.notifications], ['started', 'completed']);
  // The last write puts the saved setup back next to the newer answers.
  const last = view.saves[view.saves.length - 1];
  assert.equal(last.tourStep, 3);
  assert.deepEqual(last.draft?.repositories, saved.draft?.repositories);
  // Starting setup now resumes the paused setup.
  await React.act(async () => view.hook().start());
  assert.equal(view.hook().open, true);
  assert.deepEqual(view.saves.at(-1)?.draft?.repositories, saved.draft?.repositories);
  await view.unmount();
});

void test('a write held before the load does not leak into the next account', async () => {
  const first = deferred<OnboardingState>();
  const second = deferred<OnboardingState>();
  const view = await mount([first.promise, second.promise], 'a');
  await React.act(async () => view.hook().tourStep(3));
  await view.signIn('b');
  await React.act(async () => first.resolve(pausedSetup()));
  await React.act(async () => second.resolve({}));
  assert.equal(view.hook().state.tourStep, undefined);
  assert.equal(view.hook().state.draft, undefined);
  assert.equal(view.saves.length, 0);
  await view.unmount();
});

void test('switching accounts and back before Resume resumes the first account paused setup', async () => {
  const saved = pausedSetup();
  const reload = deferred<OnboardingState>();
  const view = await mount([Promise.resolve(saved), deferred<OnboardingState>().promise, reload.promise], 'a');
  assert.equal(view.hook().state.paused, true);
  await view.signIn('b');
  await view.signIn('a');
  // Resume before A's setup has loaded again: it waits for it.
  await React.act(async () => view.hook().start());
  assert.equal(view.saves.length, 0);
  await React.act(async () => reload.resolve(saved));
  assert.equal(view.hook().open, true);
  assert.equal(view.saves.length, 1);
  assert.deepEqual(view.accounts, ['a']);
  assert.equal(view.saves[0].draft?.step, saved.draft?.step);
  assert.deepEqual(view.saves[0].draft?.repositories, saved.draft?.repositories);
  await view.unmount();
});

void test('a failed load writes nothing, and the retry resumes the paused setup with the held write', async () => {
  const failed = deferred<OnboardingState>();
  const retry = deferred<OnboardingState>();
  const view = await mount([failed.promise, retry.promise]);
  await React.act(async () => view.hook().tourStep(3));
  await React.act(async () => failed.reject(new Error('disk unavailable')));
  assert.equal(view.saves.length, 0);
  await React.act(async () => view.hook().start());
  assert.equal(view.saves.length, 0);
  const saved = pausedSetup();
  await React.act(async () => retry.resolve(saved));
  assert.equal(view.hook().open, true);
  assert.equal(view.hook().state.tourStep, 3);
  assert.deepEqual(view.hook().state.draft?.repositories, saved.draft?.repositories);
  assert.ok((view.saves.length as number) > 0);
  assert.ok(view.saves.every((state) => state.tourStep === 3 && state.draft?.repositories.includes('acme/app')));
  await view.unmount();
});

void test('a dismissed notification prompt stays dismissed after a held answer', async () => {
  const load = deferred<OnboardingState>();
  const view = await mount([load.promise]);
  await React.act(async () => view.hook().startDesktop());
  await React.act(async () => load.resolve({ completed: true, desktop: { prompt: 'dismissed' } }));
  assert.equal(view.hook().state.desktop?.prompt, 'dismissed');
  assert.equal(view.saves.length, 1);
  assert.equal(view.saves[0].desktop?.prompt, 'dismissed');
  await view.unmount();
});

void test('a start made before an A → B → A switch waits for A to load again', async () => {
  const first = deferred<OnboardingState>();
  const reload = deferred<OnboardingState>();
  const view = await mount([first.promise, deferred<OnboardingState>().promise, reload.promise], 'a');
  await React.act(async () => view.hook().start());
  await view.signIn('b');
  await view.signIn('a');
  await React.act(async () => first.resolve({}));
  assert.equal(view.saves.length, 0);
  assert.equal(view.hook().open, false);
  const saved = pausedSetup();
  await React.act(async () => reload.resolve(saved));
  assert.equal(view.hook().open, true);
  assert.deepEqual(view.saves[0].draft?.repositories, saved.draft?.repositories);
  await view.unmount();
});

void test('the empty queue offers a sample and local work even when AI is unavailable', async (t) => {
  const { GettingStarted } = await import('../components/GettingStarted');
  const host = document.createElement('main');
  const root = createRoot(host);
  t.after(() => React.act(() => root.unmount()));
  Object.assign(dom.window, { electronAPI: { checkCliInstalled: async () => ({ installed: false }) } });
  const steps: string[] = [];
  const render = (localMode: boolean, hasQueueItems: boolean) => React.act(async () => {
    root.render(<GettingStarted provider="claude" localMode={localMode} settingsOpen={false}
      hasQueueItems={hasQueueItems} prForm={localMode ? null : <input aria-label="Pull request URL" />}
      onSignIn={() => steps.push('sign in')} onLocal={() => steps.push('local')}
      onOpenPr={() => steps.push('PR')} onSettings={() => steps.push('settings')}
      onRepositories={() => steps.push('repositories')} onDismiss={() => steps.push('dismiss')} />);
  });
  await render(false, false);
  assert.match(host.querySelector('summary')!.textContent, /needs setup/);
  assert.ok(host.querySelector('.getting-started-actions input'));
  const sample = [...host.querySelectorAll('button')].find(button => button.textContent.includes('Take a guided review'));
  assert.ok(sample && !sample.disabled);
  assert.match(host.textContent, /Welcome to Gnosis/);
  assert.ok(host.querySelector('.sample-list'));
  assert.equal(host.querySelector('.example-review'), null);
  assert.deepEqual(steps, []);
  await render(true, false);
  const primary = host.querySelector<HTMLButtonElement>('.getting-started-actions > button');
  assert.ok(primary);
  primary.click();
  assert.deepEqual(steps, ['local']);
  await render(false, true);
  assert.equal(host.querySelector('.sample-list'), null);
  assert.match(host.querySelector('h2')!.textContent, /Choose a pull request/);
});

void test('the sample keeps only a valid step and clears it on skip or completion', async () => {
  const { savedGuideStep, saveGuideStep } = await import('../lib/sample-guide');
  const descriptor = Object.getOwnPropertyDescriptor(dom.window, 'localStorage')!;
  const storage = new JSDOM('', { url: 'https://example.test' });
  try {
    assert.equal(savedGuideStep(), 1);
    saveGuideStep(3); // Storage can be unavailable.
    Object.defineProperty(dom.window, 'localStorage', { configurable: true, value: storage.window.localStorage });
    for (const stage of [2, 3, 4, 5] as const) {
      saveGuideStep(stage);
      assert.equal(savedGuideStep(), stage);
    }
    saveGuideStep('complete');
    assert.equal(savedGuideStep(), 1);
    saveGuideStep(4);
    saveGuideStep(null);
    assert.equal(storage.window.localStorage.length, 0);
  } finally {
    Object.defineProperty(dom.window, 'localStorage', descriptor);
    storage.window.close();
  }
});

void test('the sample guide offers setup only once the saved setup shows it is not completed', async () => {
  const load = deferred<OnboardingState>();
  const view = await mount([load.promise]);
  assert.equal(view.hook().offerSetup, true, 'setup is offered until the saved setup has loaded');
  await React.act(async () => load.resolve({ completed: true, draft: setup.initialSetup(prefs) }));
  assert.equal(view.hook().offerSetup, false, 'a completed setup finishes the guide instead');
  await view.unmount();
  const paused = await mount([Promise.resolve(pausedSetup())]);
  assert.equal(paused.hook().offerSetup, true);
  await paused.unmount();
});

void test('a failed setup load offers setup, and start retries the load', async () => {
  const failed = deferred<OnboardingState>();
  const retry = deferred<OnboardingState>();
  const view = await mount([failed.promise, retry.promise]);
  await React.act(async () => failed.reject(new Error('disk unavailable')));
  assert.equal(view.hook().offerSetup, true, 'a failed load offers setup');
  await React.act(async () => view.hook().start());
  assert.equal(view.loadCalls(), 2, 'start reads the saved setup again');
  await React.act(async () => retry.resolve({ completed: true }));
  await view.unmount();
});

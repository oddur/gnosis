import { JSDOM } from 'jsdom';
import { linkDestination, listenForWorkspaceLinks, tabLink } from '../lib/workspace-links';
import { prRef } from '../lib/deep-link';
import { member as fixtureMember } from './notification-fixtures';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import {
  initialWorkspaceTabs,
  newWorkspaceTab,
  reduceWorkspaceTabs as reduce,
  workspaceShortcut,
  saveWorkspaceTabs,
  restoreWorkspaceTabs,
  sameTabChrome,
  workspaceOpensSubject,
} from '../lib/workspace-tabs';
import { DEFAULT_QUEUE_FILTERS } from '../lib/queue-filters';
import type { AppLocation } from '../lib/navigation-history';
import type { QueueItem } from '../lib/workbench';
import { retainTabPrs, tabPrUrls } from '../lib/inspection-retention';
import { attachWorkspaceShortcuts } from '../src/window-workspace-navigation';
import { isReviewStateKey } from '../lib/review-state';
const home: AppLocation = {
  page: 'home',
  home: {
    account: 'maya',
    filters: DEFAULT_QUEUE_FILTERS,
    savedView: false,
    savedQuery: '',
    viewId: null,
    muted: false,
    item: null,
    tab: 'summary',
    selected: null,
    scroll: 250,
  },
};
void test('background opens do not change focus; close returns to last used tab and can reopen', () => {
  let s = initialWorkspaceTabs(newWorkspaceTab('a'));
  s = reduce(s, { type: 'open', tab: newWorkspaceTab('b'), background: true });
  assert.equal(s.active, 'a');
  s = reduce(s, { type: 'open', tab: newWorkspaceTab('c') });
  s = reduce(s, { type: 'activate', id: 'b' });
  s = reduce(s, { type: 'record', id: 'b', location: home });
  s = reduce(s, { type: 'close', id: 'b', replacement: newWorkspaceTab('d') });
  assert.equal(s.active, 'c');
  s = reduce(s, { type: 'reopen' });
  assert.equal(s.active, 'b');
  assert.deepEqual(s.tabs.at(-1)?.initial, { kind: 'location', location: home });
  assert.equal(reduce(s, { type: 'activate', id: 'missing' }), s);
});
void test('last tab becomes a fresh queue, with closed tab still available', () => {
  let s = initialWorkspaceTabs(newWorkspaceTab('a'));
  s = reduce(s, { type: 'close', id: 'a', replacement: newWorkspaceTab('b') });
  assert.equal(s.active, 'b');
  assert.equal(s.tabs.length, 1);
  assert.equal(s.closed[0].id, 'a');
});
void test('location updates are immutable and repeat reports do not render-loop', () => {
  const s = initialWorkspaceTabs(newWorkspaceTab('a'));
  const next = reduce(s, { type: 'record', id: 'a', location: home });
  assert.equal(s.tabs[0].location, undefined);
  assert.equal(next.tabs[0].location, home);
  assert.equal(reduce(next, { type: 'record', id: 'a', location: { ...home, home: { ...home.home } } }), next);
  const moved = reduce(next, { type: 'record', id: 'a', location: { ...home, home: { ...home.home, scroll: 600 } } });
  assert.equal(moved.tabs[0].location?.page, 'home');
});
void test('restored tabs are scoped to an account and malformed entries are rejected', () => {
  let s = initialWorkspaceTabs(newWorkspaceTab('a'));
  s = reduce(s, { type: 'record', id: 'a', location: home });
  const data = saveWorkspaceTabs(s);
  assert.equal(restoreWorkspaceTabs(data, 'maya')?.active, 'a');
  assert.equal(restoreWorkspaceTabs(data, 'other'), undefined);
  assert.equal(restoreWorkspaceTabs({ version: 1, tabs: [null, { id: 'bad id' }] }, 'maya'), undefined);
  assert.equal(restoreWorkspaceTabs({ ...data, tabs: [...data.tabs, ...data.tabs] }, 'maya')?.tabs.length, 1);
  assert.equal(isReviewStateKey('gnosis-workspace-tabs:v1:maya'), true);
});
void test('persisted tabs omit code, descriptions and draft payloads', () => {
  const target = newWorkspaceTab('a', {
    kind: 'home',
    subject: {
      subject: {
        id: 'stack',
        kind: 'stack',
        title: 'Title',
        members: [{ url: 'https://github.com/a/b/pull/1', number: 1, repo: 'a/b', description: 'PRIVATE BODY' }],
        edges: [],
        warnings: [],
      },
      attention: 'other',
    } as never,
  });
  const serialized = JSON.stringify(saveWorkspaceTabs(initialWorkspaceTabs(target)));
  assert.ok(!serialized.includes('PRIVATE BODY'));
  assert.ok(serialized.includes('https://github.com/a/b/pull/1'));
});
void test('tab shortcuts leave editing, IME, native quit and modified combinations alone', () => {
  const k = (key: string, extras = {}) => ({
    key,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    repeat: false,
    ...extras,
  });
  assert.equal(workspaceShortcut(k('T', { shiftKey: true })), 'reopen');
  assert.equal(workspaceShortcut(k('w')), 'close');
  assert.equal(workspaceShortcut(k('q')), undefined);
  assert.equal(workspaceShortcut(k('Tab', { metaKey: false, ctrlKey: true })), 'next');
  assert.equal(workspaceShortcut(k('w', { isComposing: true })), undefined);
  assert.equal(workspaceShortcut(k('t', { altKey: true })), undefined);
});
void test('native tab accelerators suppress Close Window and forward exactly once', () => {
  const contents = new EventEmitter() as EventEmitter & { send: (channel: string, action: unknown) => void; isDestroyed: () => boolean };
  const actions: unknown[] = [];
  contents.send = (channel, action) => actions.push([channel, action]);
  contents.isDestroyed = () => false;
  attachWorkspaceShortcuts({ webContents: contents } as unknown as BrowserWindow);
  let prevented = 0;
  const event = { preventDefault: () => prevented++ };
  const input = {
    type: 'keyDown',
    key: 'w',
    meta: true,
    control: false,
    alt: false,
    shift: false,
    isComposing: false,
    isAutoRepeat: false,
  };
  contents.emit('before-input-event', event, input);
  contents.emit('before-input-event', event, { ...input, type: 'keyUp' });
  assert.equal(prevented, 1);
  assert.deepEqual(actions, [['workspace-shortcut', 'close']]);
});

void test('close others is atomic, bounded and keeps the requested inactive tab', () => {
  let state = initialWorkspaceTabs(newWorkspaceTab('a'));
  for (let i = 0; i < 30; i++)
    state = reduce(state, { type: 'open', tab: newWorkspaceTab(`other-${i}`), background: true });
  state = reduce(state, { type: 'close-others', id: 'other-7' });
  assert.equal(state.active, 'other-7');
  assert.equal(state.tabs.length, 1);
  assert.equal(state.closed.length, 20);
  assert.equal(reduce(state, { type: 'reopen' }).tabs.length, 2);
});
void test('scroll metadata does not invalidate tab chrome; title, status and order do', () => {
  const state = reduce(initialWorkspaceTabs(newWorkspaceTab('a')), { type: 'record', id: 'a', location: home });
  const scrolled = reduce(state, {
    type: 'record',
    id: 'a',
    location: { page: 'home', home: { ...home.home, scroll: 900 } },
  });
  assert.equal(sameTabChrome(state, scrolled), true);
  assert.equal(sameTabChrome(state, reduce(state, { type: 'status', id: 'a', status: 'error' })), false);
});
void test('invalid saved entries do not discard valid neighbouring tabs', () => {
  const valid = saveWorkspaceTabs(initialWorkspaceTabs(newWorkspaceTab('good'))).tabs[0];
  const state = restoreWorkspaceTabs(
    {
      version: 1,
      tabs: [{ ...valid, id: 'bad', home: 'broken' }, valid, { ...valid, id: 'bad2', destination: [] }],
      active: 'bad',
    },
    'maya'
  );
  assert.deepEqual(
    state?.tabs.map((tab) => tab.id),
    ['good']
  );
  assert.equal(state.active, 'good');
});
void test('recovery replaces only the failed tab without creating another queue', () => {
  const state = initialWorkspaceTabs(newWorkspaceTab('failed'));
  const next = reduce(state, { type: 'replace', id: 'failed', tab: newWorkspaceTab('queue') });
  assert.equal(next.tabs.length, 1);
  assert.equal(next.active, 'queue');
});

void test('moving a tab across the strip preserves its workspace, selection and saved order', () => {
  let state = initialWorkspaceTabs(newWorkspaceTab('a'));
  for (const id of ['b', 'c', 'd']) state = reduce(state, { type: 'open', tab: newWorkspaceTab(id), background: true });
  const original = state.tabs[0];
  const moved = reduce(state, { type: 'move', id: 'a', offset: 3 });
  assert.deepEqual(
    moved.tabs.map((tab) => tab.id),
    ['b', 'c', 'd', 'a']
  );
  assert.equal(moved.active, 'a');
  assert.equal(moved.tabs[3], original);
  assert.deepEqual(
    restoreWorkspaceTabs(saveWorkspaceTabs(moved), 'maya')?.tabs.map((tab) => tab.id),
    ['b', 'c', 'd', 'a']
  );
  assert.deepEqual(
    reduce(moved, { type: 'move', id: 'a', offset: -3 }).tabs.map((tab) => tab.id),
    ['a', 'b', 'c', 'd']
  );
});

void test('a closed tab’s PRs leave the inspection caches unless another open tab has shown them (#355)', () => {
  const at = (...urls: string[]): AppLocation => ({
    page: 'home',
    home: {
      ...home.home,
      item: { attention: 'other', subject: { members: urls.map((url) => ({ url })) } } as unknown as QueueItem,
    },
  });
  const a = 'https://github.com/o/r/pull/1', b = 'https://github.com/o/r/pull/2', c = 'https://github.com/o/r/pull/3';
  assert.deepEqual(tabPrUrls({ location: home }), []);
  assert.deepEqual(tabPrUrls({ location: at(a, b) }), [a, b]);
  let state = retainTabPrs(new Map(), [{ id: 'queue', location: home }, { id: 'one', location: at(a) }, { id: 'two', location: at(b) }]);
  // Tab "one" moves on to c; it has shown a and c.
  state = retainTabPrs(state.next, [{ id: 'queue', location: home }, { id: 'one', location: at(c) }, { id: 'two', location: at(b) }]);
  assert.deepEqual(state.forget, []);
  state = retainTabPrs(state.next, [{ id: 'queue', location: at(c) }, { id: 'two', location: at(b) }]);
  assert.deepEqual(state.forget, [a], 'c stays: the queue tab shows it');
  assert.deepEqual(retainTabPrs(state.next, [{ id: 'queue', location: home }]).forget, [b]);
});

void test('a tab opened onto a PR, stack or explanation defers its queue; a tab opened onto a list does not (#355)', () => {
  const item = { attention: 'other', subject: { id: 'pr', members: [{ url: 'https://github.com/o/r/pull/1' }] } } as unknown as QueueItem;
  const saved = { id: 't', title: 'T', label: 'T', detail: '', section: 'all' };
  const homeWithoutItem: Omit<typeof home.home, 'item'> = home.home;
  assert.equal(workspaceOpensSubject({ kind: 'home', subject: item }), true);
  assert.equal(workspaceOpensSubject({ kind: 'home', url: 'https://github.com/o/r/pull/1' }), true);
  assert.equal(workspaceOpensSubject({ kind: 'review', reviewId: 'r1' }), true);
  assert.equal(workspaceOpensSubject({ kind: 'restore', account: 'maya', saved: { ...saved, home: { ...homeWithoutItem, subjectId: 'pr' } } }), true);
  assert.equal(workspaceOpensSubject({ kind: 'restore', account: 'maya', saved: { ...saved, reviewId: 'r1' } }), true);
  assert.equal(workspaceOpensSubject({ kind: 'location', location: { ...home, home: { ...home.home, item } } }), true);
  assert.equal(workspaceOpensSubject({ kind: 'home', section: 'all' }), false);
  assert.equal(workspaceOpensSubject({ kind: 'restore', account: 'maya', saved: { ...saved, home: homeWithoutItem } }), false);
  assert.equal(workspaceOpensSubject({ kind: 'location', location: home }), false);
});

void test('Settings reuses one tab and returns to the last review without changing restored tabs', () => {
  const review = newWorkspaceTab('review', { kind: 'review', reviewId: 'read-me' });
  let state = reduce(initialWorkspaceTabs(newWorkspaceTab('queue')), { type: 'open', tab: review });
  const saved = saveWorkspaceTabs(state);
  state = reduce(state, { type: 'settings' });
  const settings = state.active;
  assert.equal(state.tabs.length, 3);
  assert.equal(state.tabs.at(-1)?.section, 'settings');
  assert.deepEqual(saveWorkspaceTabs(state), saved);
  state = reduce(state, { type: 'activate', id: 'queue' });
  state = reduce(state, { type: 'settings' });
  assert.equal(state.active, settings);
  assert.equal(state.tabs.length, 3);
  state = reduce(state, { type: 'close', id: settings, replacement: newWorkspaceTab('unused') });
  assert.equal(state.active, 'queue');
  assert.equal(state.closed.length, 0);
  assert.equal(state.tabs[1], review);
});

void test('closing other tabs keeps Settings out of the review history', () => {
  const state = reduce(initialWorkspaceTabs(newWorkspaceTab('a')), { type: 'settings' });
  const kept = reduce(state, { type: 'close-others', id: state.active });
  assert.equal(restoreWorkspaceTabs(saveWorkspaceTabs(kept), 'maya'), undefined);
  assert.equal(reduce(kept, { type: 'reopen' }).active, 'a');
  assert.equal(reduce(state, { type: 'close-others', id: 'a' }).closed.length, 0);
});

void test('modified PR links open fresh workspace tabs without invoking the plain click handler', () => {
  const pr = fixtureMember(12);
  const item: QueueItem = {
    attention: 'other',
    subject: { kind: 'pr', id: pr.url, title: pr.title, members: [pr], edges: [], warnings: [] },
  };
  const dom = new JSDOM(`<a href="${pr.url}/files"><span>changes</span></a>
    <button data-pr-link="${pr.url}"><svg><path /></svg></button>
    <button data-pr-link="${pr.url}/files" data-pr-file="src/a.ts">Open Changes</button>
    <a href="https://github.com/o/r/pull/42/checks?check_run_id=73">checks</a>`);
  const doc = dom.window.document;
  const state = initialWorkspaceTabs({ ...newWorkspaceTab('source'), location: { page: 'home', home: { ...home.home, item } } });
  let current = state;
  const dispose = listenForWorkspaceLinks(doc, (target, background) => {
    current = reduce(current, { type: 'open', tab: newWorkspaceTab(String(current.tabs.length), target), background });
  }, () => current, () => ({ items: [item] }));
  let ordinary = 0;
  doc.body.addEventListener('click', () => ordinary++);
  const click = (selector: string, init: MouseEventInit) => {
    const event = new dom.window.MouseEvent(init.button === 1 ? 'auxclick' : 'click', { bubbles: true, cancelable: true, ...init });
    doc.querySelector(selector)!.dispatchEvent(event);
    assert.ok(event.defaultPrevented);
    const target = current.tabs.at(-1)?.initial;
    assert.ok(target?.kind === 'home');
    return target;
  };
  const files = click('span', { metaKey: true });
  assert.equal(files.subject, item);
  assert.equal(files.open?.tab, 'changes');
  assert.equal(click('path', { ctrlKey: true }).subject, item);
  assert.deepEqual(click('[data-pr-file]', { button: 1 }).open?.file, { url: pr.url, path: 'src/a.ts' });
  assert.equal(current.active, 'source');
  assert.equal(current.tabs.length, 4);
  const checks = click('a:last-child', { metaKey: true, shiftKey: true });
  assert.equal(checks.url, 'https://github.com/o/r/pull/42');
  assert.equal(checks.open?.tab, 'checks');
  assert.equal(checks.open.check, '73');
  assert.equal(current.active, '4');
  assert.equal(ordinary, 0);
  dispose();
  doc.querySelector('button')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, metaKey: true }));
  assert.equal(ordinary, 1);
  dom.window.close();
});

void test('ordinary clicks, selection, unrelated links and disabled controls stay with their own handlers', () => {
  const url = fixtureMember(5).url;
  const dom = new JSDOM(`<button data-pr-link="${url}">title</button>
    <button disabled data-pr-link="${url}">busy</button><div>row background</div>
    <a href="https://github.com.example/o/r/pull/5">other host</a>
    <a href="https://github.com/o/r/issues/5">issue</a>`);
  const doc = dom.window.document;
  const opened: unknown[] = [];
  const dispose = listenForWorkspaceLinks(doc, target => opened.push(target), () => initialWorkspaceTabs(newWorkspaceTab('a')), () => ({ items: [] }));
  doc.body.addEventListener('click', e => e.preventDefault());
  for (const init of [{}, { shiftKey: true }, { altKey: true, metaKey: true }, { button: 2, ctrlKey: true }]) {
    doc.querySelector('button')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, ...init }));
  }
  for (const el of doc.querySelectorAll('div, a, :disabled')) {
    el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
  }
  assert.deepEqual(opened, []);
  dispose();
  dom.window.close();
});

void test('a new tab from an Overview action keeps its thread, check, focus and tab', () => {
  // A plain click opens these targets through openTarget; Cmd-click must land in the same place, not on a GitHub URL.
  const pr = fixtureMember(14);
  const item: QueueItem = {
    attention: 'other',
    subject: { kind: 'pr', id: pr.url, title: pr.title, members: [pr], edges: [], warnings: [] },
  };
  const ref = prRef(pr.url)!;
  const queue = { items: [item] };
  const unviewed = linkDestination({ kind: 'pr', pr: ref, tab: 'changes', focus: 'unviewed-file' }, queue);
  assert.ok(unviewed.kind === 'home');
  assert.equal(unviewed.subject, item);
  assert.equal(unviewed.open?.tab, 'changes');
  assert.equal(unviewed.open.focus, 'unviewed-file');
  const merge = linkDestination({ kind: 'pr', pr: ref, focus: 'merge' }, queue);
  assert.ok(merge.kind === 'home');
  assert.equal(merge.open?.focus, 'merge');
  const thread = linkDestination({ kind: 'pr', pr: ref, tab: 'feedback', threadId: 'T1' }, queue);
  assert.ok(thread.kind === 'home');
  assert.equal(thread.open?.threadId, 'T1');
  assert.equal(thread.open.tab, 'summary');
  const check = linkDestination({ kind: 'pr', pr: ref, tab: 'checks', check: '73' }, queue);
  assert.ok(check.kind === 'home');
  assert.equal(check.open?.check, '73');
  const notes = linkDestination({ kind: 'pr', pr: ref, tab: 'notes' }, queue);
  assert.ok(notes.kind === 'home');
  assert.equal(notes.open?.tab, 'brief');
  // Through tabLink, as the Overview's buttons use it: Cmd-click opens that destination in a background tab.
  const dom = new JSDOM();
  const opened: [unknown, boolean][] = [];
  const props = tabLink({ open: (target, background) => opened.push([target, background]) }, () => linkDestination({ kind: 'pr', pr: ref, focus: 'merge' }, queue));
  props.onClickCapture!(new dom.window.MouseEvent('click', { metaKey: true }));
  assert.equal(opened.length, 1);
  const [target, background] = opened[0] as [{ kind: string; open?: { focus?: string } }, boolean];
  assert.equal(target.open?.focus, 'merge');
  assert.equal(background, true);
  dom.window.close();
});

void test('a disabled control with a tab link opens nothing', () => {
  const dom = new JSDOM('<button disabled>busy</button><button aria-disabled="true">pending</button><button>ready</button>');
  const opened: unknown[] = [];
  const props = tabLink({ open: (target) => opened.push(target) }, { kind: 'home', url: fixtureMember(3).url });
  for (const button of dom.window.document.querySelectorAll('button')) {
    const click = new dom.window.MouseEvent('click', { metaKey: true, cancelable: true });
    Object.defineProperty(click, 'currentTarget', { value: button });
    props.onClickCapture!(click);
    const middle = new dom.window.MouseEvent('auxclick', { button: 1, cancelable: true });
    Object.defineProperty(middle, 'currentTarget', { value: button });
    props.onAuxClickCapture!(middle);
  }
  assert.equal(opened.length, 2, 'only the enabled control opens, once per gesture');
  dom.window.close();
});

void test('search hits keep their exact destination and only close the picker on a tab gesture', () => {
  const dom = new JSDOM();
  const destination = { kind: 'review', reviewId: 'review', slideId: 'slide', filePath: 'file.ts', line: 42 } as const;
  const opened: unknown[] = [];
  let closed = 0;
  const props = tabLink({ open: (...args) => opened.push(args) }, destination, () => closed++);
  props.onClickCapture!(new dom.window.MouseEvent('click'));
  assert.equal(closed, 0);
  props.onClickCapture!(new dom.window.MouseEvent('click', { metaKey: true }));
  props.onAuxClickCapture!(new dom.window.MouseEvent('auxclick', { button: 1, shiftKey: true }));
  assert.deepEqual(opened, [[destination, true], [destination, false]]);
  assert.equal(closed, 2);
  dom.window.close();
});

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { act, type ReactNode } from 'react';
import { postTriageReply, useTriageComposer } from '../lib/use-triage-composer';
import type { SessionStep } from '../lib/guided-session';

const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://gnosis.test' });
const globals = globalThis as Record<string, unknown>;
for (const name of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node',
  'navigator', 'Event', 'getComputedStyle', 'DOMParser', 'MutationObserver', 'DocumentFragment', 'CustomEvent'])
  Object.defineProperty(globals, name, { value: Reflect.get(dom.window, name), configurable: true });
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.ResizeObserver = class { observe() {} disconnect() {} };
globals.requestAnimationFrame = () => 1;
globals.cancelAnimationFrame = () => {};

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function mount(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const host = document.body.appendChild(document.createElement('main'));
  const root = createRoot(host);
  t.after(() => {
    act(() => root.unmount());
    host.remove();
  });
  return { host, render: (node: ReactNode) => act(() => root.render(node)) };
}

void test('Triage keeps failed drafts scoped to their author, target and action, including during navigation', async (t) => {
  const { render } = await mount(t);
  let editor!: ReturnType<typeof useTriageComposer>;
  function Probe({ user = 'me', url = 'pr1', head = 'a', thread = '1' }) {
    editor = useTriageComposer(user, url, head, thread);
    return null;
  }
  render(<Probe />);
  const text = 'تعديل 日本語 🌱'.repeat(100);
  act(() => {
    editor.edit('reply', { text, resolve: true });
    editor.edit('changes', { text: 'Needs tests' });
  });
  assert.equal(editor.draft('approve').text, undefined);
  const pending = deferred();
  let calls = 0;
  let submissions!: Promise<unknown[]>;
  act(() => {
    submissions = Promise.all(Array.from({ length: 10 }, () => editor.submit('reply', () => {
      calls++;
      return pending.promise;
    }, String)));
  });
  assert.equal(calls, 1);
  render(<Probe thread="2" head="b" />);
  assert.deepEqual(editor.draft('reply'), {});
  assert.deepEqual(editor.draft('changes'), {});
  assert.equal(editor.busy, 'reply');
  render(<Probe url="pr2" />);
  assert.equal(editor.busy, undefined);
  assert.deepEqual(editor.draft('reply'), {});
  await act(async () => {
    pending.reject(new Error('offline'));
    assert.ok((await submissions).every((result) => result === undefined));
  });
  assert.equal(editor.error, undefined);
  render(<Probe user="other" />);
  assert.deepEqual(editor.draft('reply'), {});
  render(<Probe />);
  assert.match(editor.error!, /offline/);
  assert.deepEqual(editor.draft('reply'), { text, resolve: true });
  await act(async () => { assert.ok(await editor.submit('reply', async () => {}, String)); });
  assert.equal(editor.error, undefined);
  assert.deepEqual(editor.draft('reply'), {});
  assert.equal(editor.draft('changes').text, 'Needs tests');
});

void test('retry after a posted reply resolves only the thread, even across repeated failures', async () => {
  const writes: string[] = [];
  let retry!: () => Promise<boolean>;
  const resolved = await postTriageReply(
    async () => writes.push('post'),
    async () => {
      writes.push('resolve');
      if (writes.length < 4) throw Error('offline');
    },
    (_, next) => { retry = next; }
  );
  assert.equal(resolved, false);
  assert.equal(await retry(), false);
  assert.equal(await retry(), true);
  assert.deepEqual(writes, ['post', 'resolve', 'resolve', 'resolve']);
  await assert.rejects(postTriageReply(async () => { throw Error('denied'); }, async () => assert.fail(), () => assert.fail()), /denied/);
});

void test('held Triage action keys and IME confirmation do not write or skip a PR', async (t) => {
  const { host, render } = await mount(t);
  const { GuidedSession } = await import('../components/GuidedSession');
  const url = 'https://github.com/o/r/pull/1';
  const step = { id: 'one', kind: 'review', title: 'Review', urls: [url], row: {},
    member: { url, repo: 'o/r', author: 'sam', number: 1, title: 'Review', headSha: 'head' } } as SessionStep;
  let actions = 0;
  const count = () => { actions++; };
  render(<GuidedSession step={step} gone={false} read login="me" now={0} list={null} done={null} since={[]}
    stack={[]} previews={[]} rereviewLines={{}} outcome={undefined} depthContext={() => ({})}
    replies={{ [url]: { author: 'sam', threadId: 't', text: 'Why?' } }}
    statusOf={() => undefined} about={() => undefined} renderAction={() => null} renderPrAction={() => null}
    renderIdentity={() => null} onOpenMember={count} onOpen={count} onMove={count} onAdvance={count} onOutcome={count}
    approve={async () => count()} reply={async () => { count(); return false; }} />);
  const body = host.querySelector<HTMLElement>('[data-guided-session]')!;
  const key = (target: HTMLElement, key: string, init: KeyboardEventInit) => {
    act(() => { target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key, ...init })); });
  };
  key(body, 'a', { repeat: true });
  key(body, 's', { repeat: true });
  key(body, 's', { isComposing: true });
  const type = (input: HTMLTextAreaElement, value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(input.value, value);
  };
  const reply = host.querySelector('textarea')!;
  type(reply, '日本語');
  key(reply, 'Enter', { ctrlKey: true, isComposing: true });
  assert.equal(actions, 0);
  const review = () => host.querySelector<HTMLTextAreaElement>('[data-session-approve] textarea')!;
  key(body, 'x', {});
  type(review(), 'Please add coverage');
  key(review(), 'Escape', { isComposing: true });
  assert.equal(review().value, 'Please add coverage');
  act(() => host.querySelector<HTMLButtonElement>('[data-session-approve-now]')!.click());
  assert.equal(review().value, '', 'Switching to approval must not send a change request as approval text');
  assert.equal(actions, 0);
  type(review(), 'Looks good');
  act(() => host.querySelector<HTMLButtonElement>('[data-session-changes]')!.click());
  assert.equal(review().value, 'Please add coverage');
  assert.equal(reply.value, '日本語');
  key(body, 'j', { repeat: true });
  assert.equal(actions, 1);
});

function pointerTarget(el: HTMLElement) {
  const captured = new Set<number>();
  el.setPointerCapture = (id) => { captured.add(id); };
  el.releasePointerCapture = (id) => { captured.delete(id); };
  el.hasPointerCapture = (id) => captured.has(id);
  return (type: string, pointerId: number, x = 60, y = 60) => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
    Object.assign(event, { pointerId, isPrimary: true });
    if (type === 'lostpointercapture') captured.delete(pointerId);
    act(() => { el.dispatchEvent(event); });
  };
}

void test('both panel orientations release capture on interruption and the next drag commits once', async (t) => {
  const { host, render } = await mount(t);
  const { PanelResizeHandle } = await import('../components/PanelResizeHandle');
  for (const edge of ['top', 'start', 'end'] as const) {
    const commits: number[] = [];
    const moves: number[] = [];
    render(<PanelResizeHandle key={edge} edge={edge} size={300} step={16} largeStep={64} label="Resize"
      min={150} max={450} onChange={(v) => moves.push(v)} onCommit={(v) => commits.push(v)} />);
    const handle = host.querySelector<HTMLElement>('[role=separator]')!;
    const send = pointerTarget(handle);
    const expected = edge === 'top' ? 350 : edge === 'start' ? 330 : 270;
    for (const end of ['pointercancel', 'lostpointercapture', 'blur', 'pointerup']) {
      const count = commits.length;
      send('pointerdown', 1);
      send('pointerdown', 2);
      send('pointermove', 2, 0, 0);
      send('pointerup', 2);
      assert.equal(moves.length, count);
      send('pointermove', 1, 30, 10);
      if (end === 'blur') act(() => { window.dispatchEvent(new Event('blur')); });
      else send(end, 1, 30, 10);
      send('pointermove', 1, 5, 5);
      send('pointerup', 1);
      assert.equal(handle.hasPointerCapture(1), false);
      assert.equal(document.documentElement.hasAttribute('data-panel-resizing'), false);
      assert.equal(commits.length, count + 1);
      assert.equal(commits.at(-1), expected);
      assert.equal(moves.length, count + 1);
    }
    act(() => { handle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true })); });
    assert.equal(commits.at(-1), 150);
  }
});

void test('a second primary pointer cannot take over a diagram or select an entity', async (t) => {
  const { host, render } = await mount(t);
  const { DiagramCanvas } = await import('../components/DiagramCanvas');
  const { DiagramViewport } = await import('../components/DiagramViewport');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"><g data-d2-entity="a"/></svg>';
  const selected: string[] = [];
  render(<><DiagramCanvas svg={svg} mode="expanded" source="example" />
    <DiagramViewport svg={svg} onEntitySelect={(id) => selected.push(id)} /></>);
  document.elementFromPoint = () => host.querySelector('.mermaid-fullscreen [data-d2-entity]');
  const viewports = host.querySelectorAll<HTMLElement>('.mermaid-fullscreen,.diagram-canvas-viewport');
  assert.equal(viewports.length, 2);
  for (const el of viewports) {
    const send = pointerTarget(el);
    send('pointerdown', 1);
    send('pointerdown', 2);
    send('pointerup', 2);
    assert.ok(el.hasPointerCapture(1) && !el.hasPointerCapture(2));
    assert.deepEqual(selected, []);
    act(() => { window.dispatchEvent(new Event('blur')); });
    assert.equal(el.hasPointerCapture(1), false);
    send('pointerdown', 3);
    send('pointerup', 3);
  }
  assert.deepEqual(selected, ['a']);
});

void test('clipboard denial offers retry and an older completion cannot replace newer feedback', async (t) => {
  const { host, render } = await mount(t);
  const { CopyIconButton } = await import('../components/CopyIconButton');
  const first = deferred();
  const writes: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (text: string) => {
      writes.push(text);
      if (writes.length === 1) return first.promise;
      if (writes.length === 2) throw Error('denied');
    },
  } });
  render(<CopyIconButton text="full-sha" subject="commit" variant="ghost" />);
  const button = host.querySelector('button')!;
  await act(async () => button.click());
  await act(async () => button.click());
  assert.match(button.title, /try again/i);
  await act(async () => first.resolve());
  assert.match(button.title, /try again/i);
  await act(async () => button.click());
  assert.match(button.title, /copied/i);
  assert.deepEqual(writes, ['full-sha', 'full-sha', 'full-sha']);
});

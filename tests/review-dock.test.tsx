import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, Activity } from 'react';
import { createRoot } from 'react-dom/client';
import { writeSessionDraft } from '../lib/session-drafts';
import { Dialog } from 'radix-ui';
import { DockClose, DockTabs, ReviewDockProvider, useDockAction, useDockReader, useReviewDock } from '../components/ReviewDock';

void test('the dock follows the active reader, preserves its position and locks during submission', async (t) => {
  const dom = new JSDOM('<main></main>');
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.querySelector('main')!);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
  });
  const anchors: string[] = [];
  let dock!: NonNullable<ReturnType<typeof useReviewDock>>;
  let target = '';
  function Reader({ name, file }: { name: string; file: string }) {
    const current = useDockReader({ current: { preservePosition: () => anchors.push(name) } })!;
    useDockAction('chat', true, () => {
      target = file;
      current.select('chat');
    }, { draftId: name });
    useDockAction('threads', name === 'changes', () => current.select('threads'), { count: 2, draftId: 'reply' });
    useDockAction('progress', name === 'topic', () => current.select('progress'));
    return null;
  }
  function Panel({ blocked }: { blocked?: string }) {
    dock = useReviewDock()!;
    useDockAction('review', true, () => dock.select('review'), { count: 3, blocked });
    return dock.panel === null ? null : <DockTabs current={dock.panel ?? 'review'} fallback="Review only" />;
  }
  const render = (tab: string, file = 'one', blocked?: string) => act(async () => {
    root.render(
      <ReviewDockProvider>
        <Activity mode={tab === 'topic' ? 'visible' : 'hidden'}><Reader name="topic" file={file} /></Activity>
        <Activity mode={tab === 'changes' ? 'visible' : 'hidden'}><Reader name="changes" file={file} /></Activity>
        <Panel blocked={blocked} />
      </ReviewDockProvider>
    );
  });
  const button = (key: string) => document.querySelector<HTMLButtonElement>(`[data-dock-panel="${key}"]`);
  const click = (key: string) => act(async () => button(key)!.click());
  await render('topic');
  assert.equal(button('review')?.querySelector('span')?.textContent, '3');
  await click('chat');
  writeSessionDraft('topic', 'Another question');
  await click('progress');
  assert.ok(button('chat')?.querySelector('.dock-draft'));
  assert.equal(button('progress')?.getAttribute('aria-pressed'), 'true');
  await click('review');
  dock.lock(true);
  await click('chat');
  assert.equal(dock.panel, 'review');
  assert.deepEqual(anchors, ['topic', 'topic', 'topic']);
  dock.lock(false);
  assert.equal(button('threads'), null);
  await render('changes');
  assert.equal(button('progress'), null);
  assert.equal(button('chat')?.querySelector('.dock-draft'), null);
  await click('threads');
  assert.equal(button('threads')?.getAttribute('aria-pressed'), 'true');
  assert.equal(button('threads')?.querySelector('span')?.textContent, '2');
  writeSessionDraft('reply', 'Does this cover cancellation?');
  await render('changes', 'two', 'Sign in');
  await click('chat');
  assert.ok(button('threads')?.querySelector('.dock-draft'));
  assert.equal(target, 'two');
  assert.equal(anchors.at(-1), 'changes');
  assert.equal(button('review')?.disabled, true);
  await click('review');
  assert.equal(dock.panel, 'chat');
  await render('changes', 'two');
  await click('review');
  await render('conversation');
  assert.equal(document.querySelector('main')?.textContent, 'Review only');
  await act(async () => dock.select(null));
  assert.equal(document.querySelector('main')?.textContent, '');
});

void test('the dock close target accepts focus and respects the submission lock', async (t) => {
  const dom = new JSDOM('<main></main>');
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.querySelector('main')!);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
  });
  const changes: boolean[] = [];
  const close = { current: null as HTMLButtonElement | null };
  const render = (submitting: boolean) => act(async () => {
    root.render(
      <Dialog.Root open onOpenChange={open => changes.push(open)}>
        <Dialog.Close asChild disabled={submitting}>
          <DockClose ref={close} aria-label="Close" />
        </Dialog.Close>
      </Dialog.Root>
    );
  });
  await render(true);
  assert.ok(close.current?.disabled);
  close.current.click();
  assert.deepEqual(changes, []);
  await render(false);
  close.current.focus();
  assert.equal(document.activeElement, close.current);
  await act(async () => close.current?.click());
  assert.deepEqual(changes, [false]);
});

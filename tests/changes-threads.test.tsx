import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ChangesThreads } from '../components/ChangesThreads';
import { DockTabs, ReviewDockProvider, useDockAction, useRequiredDock } from '../components/ReviewDock';
import type { PrChanges } from '../lib/pr-changes';
import type { GitHubReviewThread } from '../lib/review-threads';
import { useSessionDraft } from '../lib/session-drafts';

void test('the Changes index restores the filter, selected thread, draft and both scroll positions', async t => {
  const dom = new JSDOM('<main></main>');
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const root = createRoot(document.querySelector('main')!);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
  });
  const file = { path: 'queue.ts', changeId: 'v1', additions: 2, deletions: 1, status: 'modified' as const };
  const url = 'https://github.com/o/r/pull/42';
  const metadata = { url, headSha: 'head', baseSha: 'base' } as PrChanges['metadata'];
  const snapshot: PrChanges = { version: 1, url, metadata, files: [file], comparisonBase: 'base', fetchedAt: 0 };
  const threads: GitHubReviewThread[] = [1, 2, 3].map(line => ({
    id: `t${line}`, path: file.path, line, startLine: null, diffSide: 'RIGHT', isResolved: line === 2,
    isOutdated: false, viewerCanResolve: true, viewerCanUnresolve: false, comments: [],
  }));
  const discussion = {
    discussions: { [url]: { data: { headSha: 'head', baseSha: 'base', threads } } },
    refresh: async () => {}, replace: () => {},
  };
  const jumps: (number | undefined)[] = [];
  function Reply({ id }: { id: string }) {
    const [value, set] = useSessionDraft(`thread-reply:${id}`, '');
    return <button id="reply" onClick={() => set('Draft')}>{id} {value}</button>;
  }
  function Workspace() {
    const dock = useRequiredDock();
    useDockAction('chat', true, () => dock.select('chat'));
    return <>
      <ChangesThreads open={dock.panel !== 'chat'} entries={[{ key: file.path, snapshot, file }]} snapshots={[snapshot]}
        discussion={discussion} account="" onToggle={() => dock.select('threads')} onJump={(_, __, line) => jumps.push(line)}
        renderThread={thread => <Reply id={thread.id} />} />
      {dock.panel === 'chat' && <DockTabs current="chat" />}
    </>;
  }
  const el = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const click = (selector: string) => act(async () => el(selector).click());
  await act(async () => root.render(<ReviewDockProvider><Workspace /></ReviewDockProvider>));
  await click('.thread-filters button:nth-child(2)');
  assert.equal(document.querySelectorAll('.thread-index button').length, 2);
  await click('[aria-label="Next thread"]');
  assert.deepEqual(jumps, [3]);
  await click('#reply');
  for (const [selector, top] of [['.thread-index', 18], ['.changes-threads-list', 73]] as const) {
    el(selector).scrollTop = top;
    el(selector).dispatchEvent(new dom.window.Event('scroll'));
  }
  await click('[data-dock-panel=chat]');
  assert.equal(document.querySelector('.changes-threads'), null);
  assert.ok(el('[data-dock-panel=threads] .dock-draft'));
  await click('[data-dock-panel=threads]');
  assert.equal(el('#reply').textContent, 't3 Draft');
  assert.equal(el('.thread-index').scrollTop, 18);
  assert.equal(el('.changes-threads-list').scrollTop, 73);
  assert.equal(document.querySelectorAll('.thread-index button').length, 2);
  assert.deepEqual(jumps, [3], 'returning to Threads leaves the diff alone');
  await click('.thread-index button');
  assert.equal(el('#reply').textContent.trim(), 't1');
  await click('[aria-label="Previous thread"]');
  assert.equal(el('#reply').textContent, 't3 Draft');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { ActivityTask, ActivityStep } from '../lib/activity';
import type { ReviewGuide } from '../lib/types';
import { liveContent, livePlaceholders, useLiveExplanation } from '../components/useLiveExplanation';

function task(reviewId: string, ...states: ActivityStep['status'][]): ActivityTask {
  const subtasks = states.map((status, index) => {
    const id = `topic-${index + 1}`;
    return { id, title: id, slideId: id, status };
  });
  return {
    id: 'review:' + reviewId,
    reviewId,
    kind: 'review',
    title: 'Commands',
    detail: 'Writing topics',
    status: 'running',
    canCancel: true,
    canRetry: false,
    updatedAt: '',
    steps: [{ id: 'topics', title: 'Write topics', status: 'running', subtasks }],
  };
}

function draft(id: string, ready: number[]): ReviewGuide {
  return {
    reviewId: id,
    draft: { completed: ready.length, total: 3 },
    slides: [1, 2, 3].map((n) => ({
      id: `topic-${n}`,
      slideNumber: n,
      ...(ready.includes(n) ? { narrative: 'Ready' } : { draftStatus: 'queued' }),
    })),
  } as ReviewGuide;
}

void test('draft content follows completed identities, including diagrams, independent of status-only changes', () => {
  const first = liveContent(task('a', 'queued', 'done', 'running'));
  assert.deepEqual(first.ready, ['topic-2']);
  const changed = task('a', 'running', 'done', 'failed');
  assert.equal(first.revision, liveContent(changed).revision);
  assert.notEqual(first.revision, liveContent(task('a', 'done', 'running', 'failed')).revision);
  assert.equal(liveContent(task('a', 'running')).revision, undefined);
  const updated = livePlaceholders(draft('a', [2]), liveContent(changed).topics, false);
  assert.deepEqual(
    updated.slides.map((s) => s.draftStatus),
    ['writing', undefined, 'failed']
  );
  const stopped = livePlaceholders(updated, [], true);
  assert.deepEqual(
    stopped.slides.map((s) => s.draftStatus),
    ['failed', undefined, 'failed']
  );
  assert.equal(stopped.slides[1], updated.slides[1]);
  changed.steps?.push({
    id: 'diagrams',
    title: 'Draw diagrams',
    status: 'done',
    subtasks: [{ id: 'map', title: 'Workers', status: 'warning' }],
  });
  assert.notEqual(first.revision, liveContent(changed).revision);
});

void test('the mounted tab opens live work, coalesces updates, ignores stale replies and can retry a miss', async (t) => {
  const dom = new JSDOM('<!doctype html><body><main></main></body>');
  const globals = globalThis as Record<string, unknown>;
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const calls: string[] = [];
  const replies: ((review: ReviewGuide | null) => void)[] = [];
  Object.assign(window, {
    electronAPI: {
      loadDraftReview: (id: string) => {
        calls.push(id);
        return new Promise<ReviewGuide | null>((resolve) => replies.push(resolve));
      },
    },
  });
  const root = createRoot(document.querySelector('main')!);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
  });
  let current!: ReturnType<typeof useLiveExplanation>;
  const visible = () => current.draft;
  function Probe({ value, active }: { value: ActivityTask; active: boolean }) {
    current = useLiveExplanation(value.reviewId, value, active, false);
    return null;
  }
  const render = (value: ActivityTask, active = true) =>
    act(async () => root.render(<Probe value={value} active={active} />));
  await render(task('a', 'done'), false);
  await render(task('a', 'running'));
  assert.deepEqual(calls, []);
  await render(task('a', 'running', 'done'));
  await render(task('a', 'done', 'done'));
  await render(task('a', 'done', 'done', 'done'));
  assert.deepEqual(calls, ['a']);
  await act(async () => replies[0](draft('a', [2])));
  assert.deepEqual(calls, ['a', 'a']);
  assert.equal(visible()?.slides[1].narrative, 'Ready');
  await render(task('b', 'done'));
  await act(async () => replies[1](draft('a', [1, 2, 3])));
  assert.equal(visible()?.reviewId, undefined);
  await act(async () => replies[2](null));
  assert.ok(current.error);
  await act(async () => current.retry());
  await act(async () => replies[3](draft('b', [1])));
  assert.equal(visible()?.reviewId, 'b');
  assert.equal(current.error, undefined);
  await render(task('b', 'done', 'failed'));
  assert.equal(visible()?.slides[1].draftStatus, 'failed');
  assert.deepEqual(calls, ['a', 'a', 'b', 'b']);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActivityStatus, ActivityTask } from '../lib/activity';
import { activityLists, activityStatus } from '../lib/activity-inspector';

function task(status: ActivityStatus, id: string = status): ActivityTask {
  return {
    id, status, kind: 'review', title: 'Review', detail: 'Generating topics',
    updatedAt: '2026-10-22T09:00:00Z', canCancel: false, canRetry: false,
  };
}

void test('Activity filters account for every state without changing the source order', () => {
  const tasks = [task('cancelled'), task('paused'), task('failed'), task('queued'), task('running'), task('completed')];
  const lists = activityLists(Object.freeze(tasks));
  const ids = (list: ActivityTask[]) => list.map(t => t.id);
  assert.deepEqual(ids(lists.All), ['running', 'failed', 'paused', 'queued', 'completed', 'cancelled']);
  assert.deepEqual(ids(lists.Active), ['running', 'paused', 'queued']);
  assert.deepEqual(ids(lists.Failed), ['failed']);
  assert.deepEqual(ids(lists.Finished), ['completed', 'cancelled']);
});

void test('newer work leads its group and routine preparation stays last', () => {
  const preload = { ...task('running', 'preload'), kind: 'preload' as const };
  const newer = { ...task('running', 'newer'), updatedAt: '2026-10-22T09:02:00Z' };
  const older = task('running', 'older');
  const failure = task('failed');
  const lists = activityLists([preload, older, failure, newer]);
  assert.deepEqual(lists.All, [newer, older, failure, preload]);
  assert.deepEqual(lists.Active, [newer, older, preload]);
});

void test('compact labels respect progress units, unknown totals, warnings and failures', () => {
  const running = task('running');
  assert.equal(activityStatus({ ...running, progress: { completed: 3, total: 5 } }), '3 / 5 topics');
  assert.equal(activityStatus({ ...running, progress: { completed: 0, total: 8, unit: 'PRs' } }), '0 / 8 PRs');
  assert.equal(activityStatus({ ...running, progress: { completed: 0, total: 0 } }), 'Running');
  assert.equal(activityStatus({ ...task('paused'), progress: { completed: 1, total: 2 } }), 'Paused');
  assert.equal(activityStatus({ ...task('completed'), warnings: ['Skipped'] }), 'Warning');
  assert.equal(activityStatus({ ...task('failed'), warnings: ['Skipped'] }), 'Failed');
});

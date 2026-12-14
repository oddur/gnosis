import { isActiveTask, type ActivityTask } from './activity';

export const activityFilters = ['All', 'Active', 'Failed', 'Finished'] as const;
export type ActivityFilter = (typeof activityFilters)[number];

const order = { running: 0, failed: 1, paused: 2, queued: 3, completed: 4, cancelled: 5 };

/** A pause can resume, and a failure needs attention. Neither belongs in Finished. */
export function activityLists(tasks: readonly ActivityTask[]) {
  const all = [...tasks].sort(
    (a, b) =>
      Number(a.kind === 'preload') - Number(b.kind === 'preload') ||
      order[a.status] - order[b.status] ||
      b.updatedAt.localeCompare(a.updatedAt)
  );
  return {
    All: all,
    Active: all.filter(isActiveTask),
    Failed: all.filter((task) => task.status === 'failed'),
    Finished: all.filter((task) => task.status === 'completed' || task.status === 'cancelled'),
  };
}

const labels = {
  running: 'Running',
  failed: 'Failed',
  paused: 'Paused',
  queued: 'Queued',
  completed: 'Complete',
  cancelled: 'Cancelled',
};

export function activityStatus(task: ActivityTask) {
  if (task.status === 'failed') return labels.failed;
  if (task.warnings?.length) return 'Warning';
  const p = task.progress;
  if (task.status === 'running' && p && p.total > 0) {
    return `${p.completed} / ${p.total} ${p.unit ?? 'topics'}`;
  }
  return labels[task.status];
}

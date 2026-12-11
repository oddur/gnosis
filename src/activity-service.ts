import { ACTIVITY_RETENTION_MS, isActiveTask, sanitizeSteps, type ActivityAction, type ActivityTask } from '../lib/activity';

interface Actions {
  cancel?: () => void;
  retry?: () => Promise<unknown>;
}
export function createActivityService(now = () => Date.now(), changed: () => void = () => {}) {
  const tasks = new Map<string, { task: ActivityTask; actions: Actions }>();
  const stamp = () => new Date(now()).toISOString();
  return {
    start(task: Omit<ActivityTask, 'status' | 'updatedAt' | 'canCancel' | 'canRetry'>, actions: Actions) {
      changed();
      const started = stamp();
      tasks.set(task.id, {
        task: { startedAt: started, ...task, status: 'running', updatedAt: started, canCancel: !!actions.cancel, canRetry: false },
        actions,
      });
    },
    update(id: string, detail: string, progress?: ActivityTask['progress']) {
      changed();
      const entry = tasks.get(id);
      if (entry?.task.status === 'running') Object.assign(entry.task, { detail, progress, updatedAt: stamp() });
    },
    /** Structured stages; kept through pauses and the final status so failures stay explained. */
    steps(id: string, steps: ActivityTask['steps']) {
      const entry = tasks.get(id);
      if (!entry) return;
      changed();
      entry.task.steps = sanitizeSteps(steps);
      entry.task.updatedAt = stamp();
    },
    finish(id: string, status: 'completed' | 'failed' | 'cancelled', detail: string, warnings?: string[]) {
      changed();
      const entry = tasks.get(id);
      if (entry)
        Object.assign(entry.task, {
          status,
          detail,
          warnings,
          progress: undefined,
          updatedAt: stamp(),
          canCancel: false,
          canRetry: (status !== 'completed' || !!warnings?.length) && !!entry.actions.retry,
        });
    },
    /** The run's token usage line, set once its model calls are counted (after `finish`). */
    usage(id: string, line: string) {
      const entry = tasks.get(id);
      if (!entry) return;
      changed();
      entry.task.usage = line;
    },
    pause(id: string, detail: string) {
      changed();
      const entry = tasks.get(id);
      if (entry)
        Object.assign(entry.task, {
          status: 'paused',
          detail,
          progress: undefined,
          updatedAt: stamp(),
          canCancel: false,
          canRetry: false,
        });
    },
    /** An automatic retry keeps completed work and the user's cancel action. */
    wait(id: string, detail: string) {
      changed();
      const entry = tasks.get(id);
      if (entry && isActiveTask(entry.task))
        Object.assign(entry.task, { status: 'paused', detail, updatedAt: stamp(), canCancel: !!entry.actions.cancel });
    },
    resume(id: string) {
      changed();
      const entry = tasks.get(id);
      if (entry?.task.status === 'paused')
        Object.assign(entry.task, { status: 'running', updatedAt: stamp(), canCancel: !!entry.actions.cancel });
    },
    list(): ActivityTask[] {
      for (const [id, { task }] of tasks)
        if (
          (task.status === 'completed' || task.status === 'cancelled') &&
          now() - Date.parse(task.updatedAt) > ACTIVITY_RETENTION_MS
        )
          tasks.delete(id);
      return [...tasks.values()].map(({ task }) => ({ ...task, ...(task.steps ? { steps: structuredClone(task.steps) } : {}) }));
    },
    /** Cancels every active task that can be cancelled, for quitting. One whose cancel throws doesn't stop the rest. */
    cancelAll() {
      for (const { task, actions } of tasks.values())
        if (isActiveTask(task) && actions.cancel)
          try {
            actions.cancel();
          } catch (error) {
            console.warn(`[activity] Could not cancel ${task.id}:`, error);
          }
    },
    /** Remove failed tasks. Active work and other results stay. */
    clearFailed() {
      let removed = false;
      for (const [id, { task }] of tasks)
        if (task.status === 'failed') {
          tasks.delete(id);
          removed = true;
        }
      if (removed) changed();
    },
    async act(id: string, action: ActivityAction) {
      changed();
      const entry = tasks.get(id);
      if (!entry) throw new Error('This task is no longer available.');
      if (action === 'dismiss' && !isActiveTask(entry.task)) {
        tasks.delete(id);
        return;
      }
      if (action === 'cancel' && entry.task.canCancel) {
        entry.actions.cancel?.();
        return;
      }
      if (action === 'retry' && entry.task.canRetry && entry.actions.retry) {
        entry.task.canRetry = false;
        try {
          await entry.actions.retry();
          if (tasks.get(id) === entry) tasks.delete(id);
        } catch (error) {
          entry.task.canRetry = true;
          throw error;
        }
        return;
      }
      throw new Error('This action is no longer available for this task.');
    },
  };
}
export type ActivityService = ReturnType<typeof createActivityService>;

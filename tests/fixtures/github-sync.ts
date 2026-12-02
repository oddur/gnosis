import type { GitHubSyncEvent, GitHubSyncInterest, GitHubSyncUpdate } from '../../lib/github-sync';
import type { QueueItem } from '../../lib/workbench';
export function installSyncFixture(mocks: Record<string, unknown>, items: QueueItem[]) {
  const subscriptions = new Map<string, GitHubSyncInterest>();
  const receivers = new Set<(event: GitHubSyncEvent) => void>();
  const queueListeners = new Set<() => void>();
  const activityListeners = new Set<() => void>();
  const counts = { queue: 0, snapshot: 0, activity: 0 };
  const originalQueue = mocks.workbenchQueue as () => Promise<unknown>;
  const originalActivity = mocks.listActivity as () => Promise<unknown>;
  Object.assign(mocks, {
    githubSyncVersion: 1,
    watchGitHub: (id: string, interest: GitHubSyncInterest | null) => {
      if (interest) subscriptions.set(id, interest);
      else subscriptions.delete(id);
    },
    onGitHubSync: (callback: (event: GitHubSyncEvent) => void) => {
      receivers.add(callback);
      return () => receivers.delete(callback);
    },
    onWorkbenchChanged: (callback: () => void) => {
      queueListeners.add(callback);
      return () => queueListeners.delete(callback);
    },
    onActivityChanged: (callback: () => void) => {
      activityListeners.add(callback);
      return () => activityListeners.delete(callback);
    },
    workbenchQueue: () => {
      counts.queue++;
      return originalQueue();
    },
    workbenchSnapshot: () => {
      counts.snapshot++;
      return originalQueue();
    },
    listActivity: () => {
      counts.activity++;
      return originalActivity();
    },
  });
  /**
   * Background sync under the test's control. While paused, every delivery below (`github-sync` events and main's
   * `workbench-changed` and activity broadcasts) waits here, in order: `step()` delivers the oldest, `resume()` all of
   * them and stops pausing. A test that aims a click pauses first, so no update lands between aiming and clicking
   * unless the test delivers it.
   */
  const held: (() => void)[] = [];
  let paused = false;
  const deliver = (send: () => void) => {
    if (paused) held.push(send);
    else send();
  };
  const emit = (update: GitHubSyncUpdate) =>
    deliver(() => {
      for (const [id, interest] of subscriptions)
        if (interest.kind === update.kind && interest.targets.some((target) => target.url === update.url))
          receivers.forEach((callback) => callback({ account: 'oddur', subscriptionId: id, updates: [update] }));
    });
  const changed = () => deliver(() => queueListeners.forEach((callback) => callback()));
  Object.assign(window, {
    syncFixture: {
      subscriptions,
      /** Renderer listeners on `github-sync`: preload adds one `ipcRenderer` listener for each. */
      receivers,
      counts,
      emit,
      pause: () => {
        paused = true;
      },
      /** Delivers the oldest held update; returns how many are still held. */
      step: () => {
        held.shift()?.();
        return held.length;
      },
      resume: () => {
        paused = false;
        while (held.length) held.shift()?.();
      },
      /** How many updates are held. */
      held: () => held.length,
      pauseChecks: () => deliver(() => {
        for (const [id, interest] of subscriptions)
          if (interest.kind === 'checks')
            receivers.forEach((callback) =>
              callback({
                account: 'oddur',
                subscriptionId: id,
                updates: [],
                failures: interest.targets.map((target) => ({
                  kind: 'checks',
                  url: target.url,
                  message: 'Background updates paused to preserve your API allowance',
                  retryAt: Date.now() + 600_000,
                })),
              })
            );
      }),
      rename: () => {
        items[1].subject.title = 'Updated through background sync';
        items[1].subject.members[0].title = items[1].subject.title;
        changed();
      },
      revision: () => {
        const member = items[1].subject.members[0];
        emit({ kind: 'metadata', url: member.url, value: { ...member, headSha: 'new-head' } });
      },
      checks: () => {
        const member = items[1].subject.members[0];
        emit({
          kind: 'checks',
          url: member.url,
          value: {
            url: member.url,
            headSha: member.headSha,
            checkedAt: Date.now() + 1_000,
            checks: [
              {
                id: 'check:100',
                databaseId: 100,
                name: 'Live check completed',
                status: 'completed',
                conclusion: 'success',
                kind: 'check',
                provider: 'GitHub Actions',
                required: true,
                startedAt: null,
                completedAt: null,
                url: '',
              },
            ],
          },
        });
      },
      activity: () => deliver(() => activityListeners.forEach((callback) => callback())),
      /** Main's `workbench-changed` broadcast: the queue reads its saved snapshot again. */
      changed,
    },
  });
}

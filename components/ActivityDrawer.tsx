import { useWorkspaceNavigation } from '../lib/workspace-navigation';
import { tabLink } from '../lib/workspace-links';
import { GitHubSyncStatus, type GitHubSyncStatusProps } from './GitHubSyncStatus';
import { useIntent } from '../lib/use-predictions';
import { reviewIntent } from '../lib/navigation-graph';
import { inspectionData } from '../lib/inspection-cache';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, ChevronRight, Cpu, GitPullRequest, Loader2, Pin, PinOff, RotateCcw, X } from 'lucide-react';
import { isActiveTask, type ActivityAction, type ActivityTask } from '../lib/activity';
import { activityCapsule, failedTasksLabel, seenKeys } from '../lib/activity-capsule';
import { TaskRows, TaskStatusGlyph } from './TaskRows';
import { explanationRows, taskRowStatus, useElapsed } from './ExplanationBuild';
import { PROVIDERS } from '../lib/models';
import { createActivityCompletionTracker } from '../lib/activity-notifications';
import { toast } from './ui/toast';
import { activityFilters, activityLists, activityStatus, type ActivityFilter } from '../lib/activity-inspector';
import { prRef } from '../lib/deep-link';
import { timeAgo } from '../lib/utils';
import { isMac } from '../lib/platform';

const kindLabels = {
  review: 'Explanation',
  briefing: 'Briefing',
  exploration: 'Interactive explanation',
  github: 'GitHub update',
  preload: 'Preloading',
  'file-chat': 'File question',
  'pr-action': 'GitHub action',
  schema: 'Schema',
};
const completedLabels: Partial<Record<ActivityTask['kind'], string>> = {
  review: 'Explanation ready',
  briefing: 'Briefing ready',
  exploration: 'Interactive explanation ready',
  'file-chat': 'Answer ready',
  schema: 'Schema changes read',
};
const openLabels = {
  review: 'Open guided review',
  briefing: 'Open briefing',
  exploration: 'Open interactive explanation',
};
/** Task fields the drawer shows. Equal tasks keep their previous objects, so idle updates render nothing. */
function sameTask(a: ActivityTask | undefined, b: ActivityTask | undefined) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.id === b.id && a.status === b.status && a.title === b.title && a.detail === b.detail && a.updatedAt === b.updatedAt &&
    a.progress?.completed === b.progress?.completed && a.progress?.total === b.progress?.total && a.progress?.unit === b.progress?.unit &&
    JSON.stringify(a) === JSON.stringify(b);
}
const sameTasks = (a: ActivityTask[], b: ActivityTask[]) => a.length === b.length && a.every((task, index) => sameTask(task, b[index]));
function Progress({ task }: { task: ActivityTask }) {
  const progress = task.progress;
  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.max(0, (progress.completed / progress.total) * 100))
      : undefined;
  return (
    <div
      className={`activity-progress ${percent === undefined ? 'indeterminate' : ''}`}
      role="progressbar"
      aria-label={`${task.title}: ${task.detail}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={
        progress ? `${progress.completed} of ${progress.total} ${progress.unit ?? 'topics'} complete` : task.detail
      }
    >
      <span style={percent === undefined ? undefined : { width: `${percent}%` }} />
    </div>
  );
}
const SEEN_KEY = 'gnosis-activity-seen';
function readSeen() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(saved) ? saved.filter((key): key is string => typeof key === 'string') : []);
  } catch {
    return new Set<string>();
  }
}
const mac = isMac;
export const ACTIVITY_SHORTCUT = { keys: () => (mac() ? '⌘⇧A' : 'Ctrl+Shift+A'), aria: () => (mac() ? 'Meta+Shift+A' : 'Control+Shift+A') };
const isActivityShortcut = (event: KeyboardEvent) =>
  event.shiftKey && !event.altKey && (mac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && event.key.toLowerCase() === 'a';

/** An explanation's elapsed time, which keeps ticking only while it runs. */
function Elapsed({ task }: { task: ActivityTask }) {
  const elapsed = useElapsed(task.status === 'running' && task.startedAt ? task : undefined);
  return <span className="activity-elapsed">{elapsed ?? timeAgo(task.updatedAt)}</span>;
}

// Keep the workspace inset and drawer mode in sync without a :has() selector
// on the shell, which can invalidate the whole diff on every DOM insertion.
export function useActivityDock() {
  const [pinned, setPinned] = useState(false);
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1080px)').matches);
  const docked = pinned && wide;
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1080px)');
    const update = () => setWide(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return { pinned, wide, docked, setPinned };
}

/**
 * Background work, shown as a capsule in the title bar while something runs or a result is unseen,
 * and as Task Rows in a panel below it. The panel opens from the capsule, the account menu,
 * ⌘⇧A / Ctrl+Shift+A, and every "View activity" action.
 */
export const ActivityDrawer = memo(function ActivityDrawer({
  dock,
  syncStatus,
  onOpen,
  onOpenPr,
  open,
  onOpenChange: setOpen,
  capsuleTarget,
}: {
  dock: ReturnType<typeof useActivityDock>;
  syncStatus?: GitHubSyncStatusProps;
  onOpen: (task: ActivityTask) => Promise<void>;
  onOpenPr?: (url: string) => Promise<void>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The title bar's trailing cluster; the capsule renders there, before Search. */
  capsuleTarget?: HTMLElement | null;
}) {
  const { pinned, wide, docked, setPinned } = dock;
  const [remoteTasks, setRemoteTasks] = useState<ActivityTask[]>([]);
  const [preloadTask, setPreloadState] = useState<ActivityTask>();
  const setTasks = useCallback((next: ActivityTask[]) => setRemoteTasks(previous => sameTasks(previous, next) ? previous : next), []);
  const setPreloadTask = useCallback((next: ActivityTask | undefined) => setPreloadState(previous => sameTask(previous, next) ? previous : next), []);
  const openRef = useRef(open);
  openRef.current = open;
  const tasks = preloadTask ? [...remoteTasks, preloadTask] : remoteTasks;
  const [newCompletions] = useState(createActivityCompletionTracker);
  const onOpenRef = useRef(onOpen);
  useEffect(() => {
    onOpenRef.current = onOpen;
  }, [onOpen]);
  const [error, setError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const [pending, setPending] = useState<Set<string>>(new Set());
  const pendingActions = useRef(new Set<string>());
  const refreshRequest = useRef<Promise<void> | null>(null);
  const refreshVersion = useRef(0);
  const alive = useRef(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const headingId = useId();
  const [seen, setSeen] = useState(readSeen);
  const refresh = useCallback(
    (force = false): Promise<void> => {
      // Local preparation stays observable even while backend activity is busy.
      if (alive.current) setPreloadTask(inspectionData.activity());
      if (refreshRequest.current && !force) return refreshRequest.current;
      const version = ++refreshVersion.current;
      const request = (async () => {
        try {
          const next = await window.electronAPI.listActivity();
          if (alive.current && version === refreshVersion.current) {
            setTasks(next);
            const conflictWorkspace = document.querySelector<HTMLElement>('.conflict-workspace');
            const activeConflict = conflictWorkspace ? { url: conflictWorkspace.dataset.conflictUrl, id: conflictWorkspace.dataset.conflictId } : undefined;
            for (const task of newCompletions(next, activeConflict)) {
              if (task.kind === 'pr-action') {
                toast.add({ title: task.title, description: task.detail, type: task.status === 'failed' ? 'error' : 'success' });
                continue;
              }
              // "Explanation ready" goes through main's notification router: one surface, by window focus.
              if (task.kind === 'review') continue;
              const id = toast.add({
                title: 'Interactive explanation ready',
                description: `${task.title} · ${task.detail}`,
                type: 'success',
                actionProps: {
                  children: 'Open interactive explanation',
                  onClick: () => {
                    toast.update(id, { actionProps: { children: 'Opening…', disabled: true } });
                    void onOpenRef
                      .current(task)
                      .then(() => toast.close(id))
                      .catch((e: unknown) => {
                        toast.update(id, {
                          type: 'error',
                          title: 'Could not open result',
                          description: e instanceof Error ? e.message : String(e),
                          actionProps: { children: undefined },
                        });
                      });
                  },
                },
              });
            }
            setRefreshError('');
          }
        } catch {
          if (alive.current && version === refreshVersion.current)
            setRefreshError('Could not refresh activity. Retrying…');
        }
      })().finally(() => {
        if (refreshRequest.current === request) refreshRequest.current = null;
      });
      refreshRequest.current = request;
      return request;
    },
    [newCompletions, setTasks, setPreloadTask]
  );
  useEffect(() => {
    alive.current = true;
    void refresh();
    // Preload progress arrives often. Show it at most four times a second while open, once a second while closed.
    let preloadTimer: ReturnType<typeof setTimeout> | undefined;
    const stopPreload = inspectionData.subscribe(() => {
      preloadTimer ??= setTimeout(() => {
        preloadTimer = undefined;
        setPreloadTask(inspectionData.activity());
      }, openRef.current ? 250 : 1000);
    });
    const stop = window.electronAPI.githubSyncVersion === 1 ? window.electronAPI.onActivityChanged?.(() => void refresh()) : undefined;
    const timer = setInterval(() => void refresh(), stop ? 60_000 : 2000);
    return () => {
      alive.current = false;
      refreshVersion.current++;
      refreshRequest.current = null;
      clearInterval(timer);
      clearTimeout(preloadTimer);
      stop?.();
      stopPreload();
    };
  }, [refresh, setPreloadTask]);
  const close = useCallback(() => {
    setOpen(false);
    const target = trigger.current ?? returnFocus.current;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, [setOpen]);
  useEffect(() => {
    if (open) {
      const active = document.activeElement;
      returnFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
      closeButton.current?.focus();
      void refresh();
    }
  }, [open, refresh]);
  // A result hidden by a filter should still announce itself in the title bar.
  const markSeen = useCallback((visible: ActivityTask[]) => {
    const keys = seenKeys(visible);
    setSeen((previous) => {
      if (keys.every((key) => previous.has(key))) return previous;
      // Keep only keys for tasks still listed, so the set stays small.
      const next = new Set([...previous].filter((key) => tasks.some((task) => key.startsWith(task.id + '@'))));
      for (const key of keys) next.add(key);
      try {
        sessionStorage.setItem(SEEN_KEY, JSON.stringify([...next]));
      } catch {
        /* Seen state is a courtesy; the capsule still works without storage. */
      }
      return next;
    });
  }, [tasks]);
  // A click elsewhere closes the panel, like other popovers in the title bar.
  useEffect(() => {
    if (!open || docked) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target || panel.current?.contains(target) || trigger.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-radix-popper-content-wrapper], [role=dialog], .app-toasts')) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open, setOpen, docked]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!isActivityShortcut(event) || event.isComposing) return;
      event.preventDefault();
      if (openRef.current) close();
      else setOpen(true);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [close, setOpen]);
  async function act(task: ActivityTask, action: InspectorAction) {
    if (pendingActions.current.has(task.id)) return false;
    pendingActions.current.add(task.id);
    setPending(new Set(pendingActions.current));
    setError('');
    try {
      if (action === 'pr') {
        if (!onOpenPr || !task.prUrl) return false;
        await onOpenPr(task.prUrl);
        if (alive.current && !docked) setOpen(false);
      } else if (action === 'open') {
        await onOpen(task);
        if (alive.current && !docked) close();
      } else {
        await window.electronAPI.activityAction(task.id, action);
        if (alive.current) await refresh(true);
      }
      return true;
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      pendingActions.current.delete(task.id);
      if (alive.current) setPending(new Set(pendingActions.current));
    }
  }
  const [clearing, setClearing] = useState(false);
  /** Failed rows leave Activity. Briefing failures stay on their PRs, with Retry. */
  async function clearFailed() {
    setClearing(true);
    setError('');
    try {
      await window.electronAPI.clearFailedActivity?.();
      if (alive.current) await refresh(true);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current) setClearing(false);
    }
  }
  const running = tasks.filter((t) => t.status === 'running');
  const queued = tasks.filter((t) => t.status === 'queued').length;
  const failed = tasks.filter((t) => t.status === 'failed').length;
  const ready = tasks.filter((t) => t.status === 'completed' && t.kind !== 'github').length;
  const updated = tasks.filter((t) => t.status === 'completed' && t.kind === 'github' && !t.warnings?.length).length;
  const warnings = tasks.filter((t) => !!t.warnings?.length).length;
  const paused = tasks.filter((t) => t.status === 'paused').length;
  const summary =
    [
      running.length && `${running.length} running`,
      queued && `${queued} queued`,
      paused && `${paused} paused`,
      failed && `${failed} failed`,
      ready && `${ready} ready`,
      updated && `GitHub updated`,
      warnings && `${warnings} with warnings`,
    ]
      .filter(Boolean)
      .join(' · ') || 'No active tasks';
  const capsule = useMemo(() => activityCapsule(tasks, seen), [tasks, seen]);
  const capsuleLabel = `Activity: ${capsule.label || summary}`;
  return (
    <>
      {capsuleTarget &&
        (capsule.visible || open) &&
        createPortal(
          <button
            ref={trigger}
            className="activity-trigger activity-capsule"
            data-tone={capsule.visible ? capsule.tone : 'idle'}
            aria-expanded={open}
            aria-controls="activity-drawer"
            aria-label={capsuleLabel}
            aria-keyshortcuts={ACTIVITY_SHORTCUT.aria()}
            title={`${capsuleLabel} (${ACTIVITY_SHORTCUT.keys()})`}
            onClick={() => (open ? close() : setOpen(true))}
          >
            {capsule.running > 0 && (
              <span className="activity-capsule-part" data-tone="running">
                <TaskStatusGlyph status="running" />
                <span>{capsule.running}<span className="activity-capsule-word"> running</span></span>
              </span>
            )}
            {capsule.queued > 0 && (
              <span className="activity-capsule-part" data-tone={capsule.running ? 'muted' : 'running'}>
                <TaskStatusGlyph status="queued" />
                <span>{capsule.queued}<span className="activity-capsule-word"> queued</span></span>
              </span>
            )}
            {capsule.unseenFailed > 0 && (
              <span className="activity-capsule-part" data-tone="failed">
                <TaskStatusGlyph status="failed" />
                {capsule.running || capsule.queued ? capsule.unseenFailed : failedTasksLabel(capsule.unseenFailed)}
              </span>
            )}
            {capsule.unseenReady > 0 && (
              <span className="activity-capsule-part" data-tone="ready">
                <TaskStatusGlyph status="done" />
                {capsule.running || capsule.queued || capsule.unseenFailed ? capsule.unseenReady : `${capsule.unseenReady} ready`}
              </span>
            )}
            {capsule.running > 0 && capsule.seenFailed > 0 && !capsule.unseenFailed && (
              <span className="activity-capsule-part activity-capsule-word" data-tone="muted">
                {failedTasksLabel(capsule.seenFailed)}
              </span>
            )}
            {!capsule.visible && <span className="activity-capsule-part">Activity</span>}
          </button>,
          capsuleTarget
        )}
      {/* Phase changes and results are announced once, never each progress tick. */}
      <span className="sr-only" role="status">
        {capsule.visible ? capsule.label : ''}
      </span>
      {open && (
        <section
          ref={panel}
          id="activity-drawer"
          className="activity-drawer"
          aria-labelledby={headingId}
          data-pinned={docked || undefined}
          onKeyDown={(e) => {
            if (['j', 'k', 'ArrowDown', 'ArrowUp'].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
              const toggles = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.activity-toggle'));
              const current = (e.target as Element).closest('.activity-task')?.querySelector<HTMLButtonElement>('.activity-toggle');
              const index = current ? toggles.indexOf(current) : toggles.findIndex(button => button.ariaExpanded === 'true');
              const next = index + (e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1);
              const button = toggles[Math.max(0, Math.min(next, toggles.length - 1))];
              if (button) {
                e.preventDefault();
                e.stopPropagation();
                if (button.ariaExpanded !== 'true') button.click();
                button.focus();
              }
            }
            if (e.key === 'Escape') {
              e.stopPropagation();
              close();
            }
          }}
        >
          <header>
            <h2 id={headingId}>Activity</h2>
            <span className="activity-summary sr-only">{summary}</span>
            {failed > 0 && window.electronAPI.clearFailedActivity && (
              <button className="activity-clear" disabled={clearing} onClick={() => void clearFailed()}>
                Clear failed
              </button>
            )}
            {wide && (
              <button type="button" className="workbench-icon" aria-label="Pin activity" aria-pressed={pinned}
                title={pinned ? 'Unpin activity' : 'Pin beside the workspace'} onClick={() => setPinned(value => !value)}>
                {pinned ? <PinOff size={15} aria-hidden="true" /> : <Pin size={15} aria-hidden="true" />}
              </button>
            )}
            <button ref={closeButton} className="workbench-icon" aria-label="Close activity" onClick={close}>
              <X size={15} />
            </button>
          </header>
          {(error || refreshError) && (
            <p className="activity-error" role="alert">
              {error || refreshError}
            </p>
          )}
          <ActivityInspector markSeen={markSeen} tasks={tasks} pending={pending} act={act} canOpenPr={!!onOpenPr} />
          {syncStatus && <GitHubSyncStatus {...syncStatus} />}
        </section>
      )}
    </>
  );
});

type InspectorAction = ActivityAction | 'open' | 'pr';

function ActivityInspector({
  markSeen,
  tasks,
  pending,
  act,
  canOpenPr,
}: {
  markSeen: (visible: ActivityTask[]) => void;
  tasks: ActivityTask[];
  pending: Set<string>;
  act: (task: ActivityTask, action: InspectorAction) => Promise<boolean>;
  canOpenPr: boolean;
}) {
  const tabs = useWorkspaceNavigation();
  const [filter, setFilter] = useState<ActivityFilter>('All');
  // undefined follows the first available task. null means the reader explicitly folded the row.
  const [selected, setSelected] = useState<string | null>();
  const lists = useMemo(() => activityLists(tasks), [tasks]);
  const visible = lists[filter];
  useEffect(() => markSeen(visible), [markSeen, visible]);
  const expanded = selected === null ? null : visible.find((task) => task.id === selected)?.id ?? visible[0]?.id;
  const list = useRef<HTMLDivElement>(null);
  const filters = useRef<HTMLDivElement>(null);
  const openIntent = useIntent('activity');
  const models = useMemo(
    () => new Map(Object.values(PROVIDERS).flatMap((p) => p.models.map((m) => [m.id as string, `${p.label} · ${m.label}`] as const))),
    []
  );
  // Polling can reorder rows. Keep the open task, including when the initial list arrived asynchronously.
  useEffect(() => {
    if (expanded !== selected) setSelected(expanded);
  }, [expanded, selected]);

  // Folding a tall task above the selection can move the newly opened row out of view.
  useLayoutEffect(() => {
    const row = list.current?.querySelector<HTMLElement>('.activity-task[data-expanded]');
    if (!row || !list.current) return;
    const target = row.offsetHeight > list.current.clientHeight ? row.querySelector('.activity-toggle') : row;
    target?.scrollIntoView({ block: 'nearest' });
  }, [expanded]);

  function choose(next: ActivityFilter) {
    setFilter(next);
    setSelected(lists[next][0]?.id);
    list.current?.scrollTo(0, 0);
  }
  async function run(task: ActivityTask, action: InspectorAction) {
    const ok = await act(task, action);
    if (!ok) return;
    if (action === 'retry') {
      // A retry can replace a failed review with a new task ID. Don't strand it behind Failed.
      setFilter('All');
      setSelected(task.id);
    }
    if ((action === 'dismiss' || action === 'retry') && document.activeElement === document.body) {
      filters.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll: true });
    }
  }

  return (
    <>
      <div className="activity-filters" role="group" aria-label="Filter activity" ref={filters}>
        {activityFilters.map((name) => (
          <button key={name} type="button" aria-pressed={filter === name} onClick={() => choose(name)}>
            {name} <span>{lists[name].length}</span>
          </button>
        ))}
      </div>
      <div className="activity-list" ref={list}>
        {!tasks.length ? (
          <p className="activity-empty">No activity yet. GitHub updates and AI generation appear here.</p>
        ) : !visible.length ? (
          <div className="activity-empty">
            {filter === 'Failed' ? 'No failed tasks.' : filter === 'Active' ? 'No active tasks.' : 'No finished tasks.'}
            <button type="button" onClick={() => choose('All')}>Show all tasks</button>
          </div>
        ) : (
          <ol className="activity-rows" aria-label="Background tasks">
            {visible.map((task) => {
              const open = expanded === task.id;
              const busy = pending.has(task.id);
              const active = isActiveTask(task);
              const pr = task.prUrl && canOpenPr ? prRef(task.prUrl) : undefined;
              const prefix = pr && `#${pr.number} `;
              const title = prefix && task.title.startsWith(prefix) ? task.title.slice(prefix.length) : task.title;
              const model = task.model && (models.get(task.model) ?? task.model);
              const explanation = task.kind === 'review' && (!!task.steps?.length || active);
              const retry = () => void run(task, 'retry');
              const steps = open && explanation ? explanationRows(task, { onRetry: retry, pending: busy }) : undefined;
              const stepError = steps?.some((step) => step.error || step.subtasks?.some((topic) => topic.error));
              const failed = task.status === 'failed';
              const status = failed ? 'failed' : taskRowStatus(task);
              const result = task.status === 'completed' && (task.kind === 'review' || task.kind === 'exploration' || task.kind === 'briefing')
                ? openLabels[task.kind] : undefined;
              const detail = task.status === 'completed' ? completedLabels[task.kind] ?? task.detail : task.detail;
              return (
                <li key={task.id} className="activity-task" data-status={status === 'warning' ? status : task.status}
                  data-task-id={task.id} data-expanded={open || undefined}>
                  <h3>
                    <button className="activity-toggle" type="button" data-pr-link={pr ? task.prUrl : undefined} title={task.title} aria-expanded={open}
                      onClick={() => setSelected(open ? null : task.id)}>
                      <TaskStatusGlyph status={status} />
                      <span className="activity-name">
                        <span className="activity-title">{title}</span>
                        <span className="activity-kind">
                          {kindLabels[task.kind]}{pr && ` · ${pr.owner}/${pr.repo} #${pr.number}`}
                        </span>
                      </span>
                      <span className="activity-timing">
                        <span>{activityStatus(task)}</span>
                        <Elapsed task={task} />
                      </span>
                      <ChevronRight className="activity-chevron" size={14} aria-hidden="true" />
                    </button>
                  </h3>
                  {open && (
                    <div className="activity-inspection">
                      {steps && <TaskRows rows={steps} className="task-subrows" label="Explanation steps" />}
                      {failed && !stepError && <p className="activity-task-error">{task.detail}</p>}
                      {!failed && !(explanation && task.status === 'running') && (
                        <p className="activity-task-status">{detail}</p>
                      )}
                      {task.kind === 'preload' && task.progress && (
                        <p className="activity-task-status tabular-nums">
                          {task.progress.completed} prepared · {task.progress.total - task.progress.completed} pending
                        </p>
                      )}
                      {((task.status === 'running' && (!explanation || !!task.progress?.total)) ||
                        (task.kind === 'preload' && task.status === 'paused')) && <Progress task={task} />}
                      {!!task.warnings?.length && (
                        <details className="activity-failure">
                          <summary>What could not be updated</summary>
                          {task.warnings.map((warning) => <p key={warning}>{warning}</p>)}
                        </details>
                      )}
                      {model && <span className="activity-model"><Cpu size={14} aria-hidden="true" />{model}</span>}
                      {task.usage && !active && <p className="activity-task-usage tabular-nums">{task.usage}</p>}
                      <div className="activity-actions">
                        {task.canCancel && (
                          <button disabled={busy} className="activity-cancel" onClick={() => void run(task, 'cancel')}>Cancel</button>
                        )}
                        {task.canRetry && (
                          <button disabled={busy} className="activity-primary" onClick={retry}>
                            <RotateCcw size={14} aria-hidden="true" />Retry
                          </button>
                        )}
                        {result && (
                          <button disabled={busy} className="activity-primary" onClick={() => void run(task, 'open')}
                            data-pr-link={task.kind === 'briefing' ? task.prUrl : undefined}
                            {...tabLink(busy ? null : tabs,
                              task.reviewId && task.kind !== 'briefing' ? { kind: 'review', reviewId: task.reviewId, slideId: task.slideId, explore: task.kind === 'exploration' } : undefined)}
                            {...openIntent.handlers(task.reviewId && task.kind !== 'exploration' ? reviewIntent(task.reviewId) : null)}>
                            <ArrowUpRight size={14} aria-hidden="true" />{result}
                          </button>
                        )}
                        {pr && (
                          <button disabled={busy} data-pr-link={task.prUrl} onClick={() => void run(task, 'pr')}>
                            <GitPullRequest size={14} aria-hidden="true" />View PR
                          </button>
                        )}
                        {busy && <Loader2 size={12} className="animate-spin" aria-label="Working" />}
                        {!active && (
                          <button className="activity-dismiss" disabled={busy} aria-label={`Dismiss ${task.title}`}
                            onClick={() => void run(task, 'dismiss')}>Dismiss</button>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </>
  );
}

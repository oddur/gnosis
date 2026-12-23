import { Activity, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FindInPage } from '../components/FindInPage';
import { RepositorySettingsProvider } from '../components/RepositorySettingsProvider';
import { RecentlyViewedContext } from '../components/RecentlyViewed';
import { ActivityDrawer, ACTIVITY_SHORTCUT, useActivityDock } from '../components/ActivityDrawer';
import type { GitHubSyncStatusProps } from '../components/GitHubSyncStatus';
import { WorkspaceErrorBoundary } from '../components/WorkspaceErrorBoundary';
import { WorkspaceTabs } from '../components/WorkspaceTabs';
import { ActivityMenuContext, TitlebarRoot, TitlebarScope, useWindowChrome } from '../components/AppTitlebar';
import { LoadingState } from '../components/LoadingState';
import { toast, Toaster } from '../components/ui/toast';
import { createRecentlyViewed, type RecentVisit } from '../lib/recently-viewed';
import { readReviewState, reviewStateQuitting, scheduleReviewStateWrite, writeReviewState } from '../lib/renderer-review-state';
import { keepSavedQueue } from '../lib/saved-queue';
import { onQueueSignals, publishQueueSignals, signalStamp, signalValues } from '../lib/queue-signal-store';
import { useFileFilterSync } from '../lib/use-raw-file-filters';
import { WorkspaceDraftBoundary, retainWorkspaceDrafts } from '../lib/session-drafts';
import { CommandCenter } from '../lib/command-center';
import { useDiffLayoutShortcuts } from '../lib/use-diff-layout-shortcuts';
import { useQuietChangesShortcut } from '../lib/quiet-changes';
import { listenForWorkspaceLinks } from '../lib/workspace-links';
import { hasVisibleModal, WorkspaceNavigation } from '../lib/workspace-navigation';
import {
  SETTINGS_TAB_ID,
  initialWorkspaceTabs,
  newWorkspaceTab,
  reduceWorkspaceTabs,
  workspaceShortcut,
  saveWorkspaceTabs,
  restoreWorkspaceTabs,
  type WorkspaceTarget,
  type WorkspaceTabEntry,
  type WorkspaceTabsState,
} from '../lib/workspace-tabs';
import type { AppLocation } from '../lib/navigation-history';
import type { ActivityTask } from '../lib/activity';
import { ReviewWorkspace, type WorkspaceController } from './ReviewWorkspace';
import type { SettingsSection, SettingsCloseGuard } from '../components/SettingsDialog';
import { PrSummary, SettingsDialog } from './lazy-screens';
import './workspace-tabs.css';
import { useWorkspaceListings } from '../lib/use-workspace-listings';
import { workbenchStore } from '../lib/workbench-store';
import { SnoozePickerHost } from '../components/SnoozePicker';
import { OpenInEditorDialog } from '../components/OpenInEditorDialog';
import { PrWorktreeFlow } from '../components/PrWorktreeFlow';
import { WorktreeRemoveDialog } from '../components/WorktreeRemoveDialog';
import { isOverviewTab, workspaceTabTitle } from '../lib/workspace-listings';
import { dedupeRestoredOverviews, defaultHomeTab } from '../lib/home-tab';
import { linkErrorNotice, linkSupport, prLinkBlock, prMetadataItem, queueItemFor, routeDeepLink, type LinkAction, type LinkNotice } from '../lib/deep-link-routing';
import type { OpenExplanationRequest } from '../lib/open-explanation';
import { formatDeepLink, githubUrl, parseDeepLinkError, parseDeepLinkTarget, prRef, prUrl, targetFromLocation, type DeepLinkTarget } from '../lib/deep-link';
import type { DeepLinkDelivery } from './deep-link-service';
import type { QueueItem } from '../lib/workbench';
import { startInteractionMonitor } from '../lib/interaction-latency';
import { useNotificationToasts } from '../lib/use-notification-toasts';
import { retainTabPrs } from '../lib/inspection-retention';
import { forgetDiscussions } from '../lib/review-discussion-cache';
import { typedInTerminal } from '../lib/terminal-keys';

// Record slow clicks and key presses for the diagnostics export (#345). It only observes; it adds no work to input.
startInteractionMonitor();

/** A new tab. `others` are the window's other tabs: a home tab shows the Overview by default only if none of them does. */
const newTab = (target?: WorkspaceTarget, others: readonly WorkspaceTabEntry[] = []): WorkspaceTabEntry => ({
  ...newWorkspaceTab(crypto.randomUUID(), target),
  homeDefault: defaultHomeTab(others),
});
/** A PR link that arrived signed out is kept this long and opens once GitHub is connected. */
const SIGNED_OUT_HOLD_MS = 10 * 60_000;
const storageKey = (account: string) => `gnosis-workspace-tabs:v1:${account}`;
let savedQueue: ReturnType<typeof keepSavedQueue> | undefined;
/** Shows the queue saved at the end of the last session, once per window, and keeps that copy current. */
function startSavedQueue() {
  savedQueue ??= keepSavedQueue(workbenchStore, { read: readReviewState, write: writeReviewState,
    schedule: scheduleReviewStateWrite, quitting: reviewStateQuitting },
    { signals: { read: signalValues, publish: publishQueueSignals, stamp: signalStamp, subscribe: onQueueSignals } });
  return savedQueue.account;
}
/** Diff layout keys and commands need the command center, so they live inside it. */
function DiffLayoutShortcuts() {
  useDiffLayoutShortcuts();
  useQuietChangesShortcut();
  return null;
}

export function App() {
  useFileFilterSync();
  useWindowChrome();
  const [titlebarLeading, setTitlebarLeading] = useState<HTMLDivElement | null>(null);
  const [titlebarTrailing, setTitlebarTrailing] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    window.electronAPI.perfMark?.('first-render');
    // A restored PR tab opens its summary first.
    void PrSummary.preload();
  }, []);
  // Before the first render: the saved queue and its account let the saved tabs open without waiting for main.
  const [savedAccount] = useState(startSavedQueue);
  const [recentlyViewed] = useState(() => createRecentlyViewed(readReviewState, writeReviewState));
  const [state, setState] = useState<WorkspaceTabsState>(() => initialWorkspaceTabs(newTab()));
  const [account, setAccount] = useState<string>();
  const listings = useWorkspaceListings(state.tabs, account);
  const [visited, setVisited] = useState<Set<string>>(() => new Set());
  const activityDock = useActivityDock();
  const [activityOpen, setActivityOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<GitHubSyncStatusProps>();
  // Queue pages publish on every change they see; only a different status re-renders the drawer.
  const publishSync = useCallback((next: GitHubSyncStatusProps | undefined) => setSyncStatus(previous =>
    previous?.onRefresh === next?.onRefresh && previous?.sync?.status === next?.sync?.status &&
    previous?.sync?.checkedAt === next?.sync?.checkedAt && previous?.sync?.retryAt === next?.sync?.retryAt ? previous : next), []);
  const controllers = useRef(new Map<string, WorkspaceController>());
  const latest = useRef(state);
  latest.current = state;
  const currentAccount = useRef(account);
  currentAccount.current = account;
  const writes = useRef(Promise.resolve());
  const storageError = useRef(false);
  const focusTab = useRef(false);
  const persist = useCallback((key: string, value: WorkspaceTabsState) => {
    const saved = saveWorkspaceTabs(value);
    writes.current = writes.current
      .then(async () => {
        await writeReviewState(storageKey(key), saved);
        storageError.current = false;
      })
      .catch(() => {
        if (storageError.current) return;
        storageError.current = true;
        toast.add({
          type: 'error',
          title: 'Could not save open tabs',
          description: 'Your current tabs remain open. They may not restore after a restart.',
          actionProps: {
            children: 'Retry',
            onClick: () => {
              storageError.current = false;
              // A toast can outlive an account switch; never retry an old snapshot over a newer save.
              if (currentAccount.current) persist(currentAccount.current, latest.current);
            },
          },
        });
      });
  }, []);
  const scopeAccount = useCallback(
    (key: string, resume?: WorkspaceTarget) => {
      if (currentAccount.current === key) return;
      if (currentAccount.current) persist(currentAccount.current, latest.current);
      currentAccount.current = key;
      workbenchStore.reset(key);
      recentlyViewed.scope(key);
      let next: WorkspaceTabsState;
      try {
        const restored = restoreWorkspaceTabs(readReviewState(storageKey(key)), key);
        // Tabs saved before the Overview existed, or by the duplicate-Overview bug, restore one Overview at most.
        next = restored ? dedupeRestoredOverviews(restored) : initialWorkspaceTabs(newTab());
      } catch {
        next = initialWorkspaceTabs(newTab());
      }
      if (resume) {
        const resumedTab = newTab(resume, next.tabs);
        next =
          next.tabs.length === 1 && !next.tabs[0].initial
            ? initialWorkspaceTabs(resumedTab)
            : reduceWorkspaceTabs(next, { type: 'open', tab: resumedTab });
      }
      latest.current = next;
      setState(next);
      setVisited(new Set([next.active]));
      setAccount(key);
      setActivityOpen(false);
    },
    [recentlyViewed, persist]
  );
  // The saved copy's account opens its saved tabs at once. Main's answer below switches if the account changed.
  useLayoutEffect(() => {
    if (savedAccount) scopeAccount(savedAccount);
  }, [savedAccount, scopeAccount]);
  useEffect(() => {
    let live = true;
    void window.electronAPI
      .getAuthState()
      .then((auth) => {
        if (live) scopeAccount(auth.authenticated ? (auth.login ?? 'local') : 'local');
      })
      .catch(() => {
        if (live) scopeAccount('local');
      });
    return () => {
      live = false;
    };
  }, [scopeAccount]);
  useEffect(() => {
    if (!account) return;
    // Quit runs a pending save at once.
    return scheduleReviewStateWrite(() => persist(account, latest.current), 500);
  }, [state, account, persist]);
  useEffect(() => {
    const save = () => {
      if (currentAccount.current) persist(currentAccount.current, latest.current);
    };
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, [persist]);
  const change = useCallback(
    (action: Parameters<typeof reduceWorkspaceTabs>[1]) => setState((old) => reduceWorkspaceTabs(old, action)),
    []
  );
  const activate = useCallback(
    (id: string) => {
      focusTab.current = true;
      setVisited((old) => new Set([...old, id]));
      change({ type: 'activate', id });
    },
    [change]
  );
  const open = useCallback(
    (target?: WorkspaceTarget, background = false, title?: string) => {
      const tab = newTab(target);
      if (title) tab.title = title;
      if (!background) focusTab.current = true;
      if (!background) setVisited((old) => new Set([...old, tab.id]));
      // Decided against the tabs this opens beside, so two quick new tabs cannot both take the Overview.
      setState((old) =>
        reduceWorkspaceTabs(old, { type: 'open', tab: { ...tab, homeDefault: defaultHomeTab(old.tabs) }, background })
      );
    },
    [change]
  );
  useEffect(() => listenForWorkspaceLinks(document, open, () => latest.current, () => workbenchStore.getQueue()), [open]);
  const [settingsRequest, requestSection] = useState<{ section: SettingsSection }>({ section: 'appearance' });
  const settingsGuard = useRef<SettingsCloseGuard | null>(null);
  const openSettings = useCallback((section: SettingsSection = 'appearance') => {
    requestSection({ section });
    focusTab.current = true;
    change({ type: 'settings' });
  }, [change]);
  const closeTab = useCallback(
    (id: string) => {
      focusTab.current =
        latest.current.active === id ||
        document.activeElement?.closest('.workspace-tab')?.querySelector('[role=tab]')?.id === `workspace-tab-${id}`;
      change({ type: 'close', id, replacement: newTab() });
    },
    [change]
  );
  const close = useCallback((id: string) => {
    if (id === SETTINGS_TAB_ID && settingsGuard.current)
      settingsGuard.current(() => closeTab(id), () => activate(id));
    else closeTab(id);
  }, [activate, closeTab]);
  const reopen = useCallback(() => {
    focusTab.current = true;
    change({ type: 'reopen' });
  }, [change]);
  const tabIds = state.tabs.map((tab) => tab.id).join(',');
  const retainedIds = [...state.tabs, ...state.closed].map((tab) => tab.id).join(',');
  useEffect(() => {
    if (account) retainWorkspaceDrafts(account, retainedIds.split(','));
  }, [account, retainedIds]);
  // A closed tab's PRs leave the renderer's inspection and discussion caches unless another open tab has shown them
  // (#355).
  const tabPrs = useRef<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  useEffect(() => {
    const { next, forget } = retainTabPrs(tabPrs.current, state.tabs);
    tabPrs.current = next;
    if (!forget.length) return;
    forgetDiscussions(forget);
    void import('../lib/inspection-cache').then((module) => module.forgetInspection(forget)).catch(() => {});
  }, [state.tabs]);
  useLayoutEffect(() => {
    setVisited((old) => new Set([...old].filter((id) => state.tabs.some((tab) => tab.id === id)).concat(state.active)));
    if (focusTab.current) {
      focusTab.current = false;
      const frame = requestAnimationFrame(() =>
        document.getElementById(`workspace-tab-${state.active}`)?.focus({ preventScroll: true })
      );
      return () => cancelAnimationFrame(frame);
    }
  }, [state.active, tabIds]);
  const openQueue = useCallback(() => open(), [open]);
  const move = useCallback((id: string, offset: number) => change({ type: 'move', id, offset }), [change]);
  const closeOthers = useCallback(
    (id: string) => {
      const finish = () => {
        focusTab.current = true;
        change({ type: 'close-others', id });
      };
      if (id !== SETTINGS_TAB_ID && settingsGuard.current)
        settingsGuard.current(finish, () => activate(SETTINGS_TAB_ID));
      else finish();
    },
    [activate, change]
  );
  const reportStatus = useCallback(
    (id: string, status?: 'opening' | 'error') => change({ type: 'status', id, status }),
    [change]
  );
  const register = useCallback((id: string, controller: WorkspaceController) => {
    controllers.current.set(id, controller);
    return () => {
      if (controllers.current.get(id) === controller) controllers.current.delete(id);
    };
  }, []);
  const record = useCallback(
    (id: string, location: AppLocation, title?: string) => change({ type: 'record', id, location, title }),
    [change]
  );
  useEffect(() => {
    const perform = (action: NonNullable<ReturnType<typeof workspaceShortcut>>) => {
      if (hasVisibleModal()) return;
      const s = latest.current;
      if (action === 'new') open();
      else if (action === 'close') close(s.active);
      else if (action === 'reopen') reopen();
      else if (typeof action === 'number')
        activate(s.tabs[action === 9 ? s.tabs.length - 1 : Math.min(action - 1, s.tabs.length - 1)].id);
      else
        activate(
          s.tabs[
            (s.tabs.findIndex((t) => t.id === s.active) + (action === 'next' ? 1 : s.tabs.length - 1)) % s.tabs.length
          ].id
        );
    };
    const key = (event: KeyboardEvent) => {
      const action = workspaceShortcut(event);
      if (action === undefined || hasVisibleModal() || typedInTerminal(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      perform(action);
    };
    const stop = window.electronAPI.onWorkspaceShortcut(perform);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      if (typeof stop === 'function') stop();
    };
  }, [activate, open, close, reopen]);
  useEffect(() => {
    const failed = (event: Event) => {
      const { message, retry } = (event as CustomEvent<{ message: string; retry: () => Promise<void> }>).detail;
      toast.add({
        type: 'error',
        title: 'Could not save review progress',
        description: message,
        actionProps: { children: 'Retry', onClick: () => void retry().catch(() => {}) },
      });
    };
    window.addEventListener('gnosis-storage-error', failed);
    return () => window.removeEventListener('gnosis-storage-error', failed);
  }, []);
  const controller = () => controllers.current.get(latest.current.active);
  const refreshQueue = useCallback(() => workbenchStore.refresh().catch(() => {}), []);
  const openActivity = useCallback(async (task: ActivityTask) => {
    const active = controllers.current.get(latest.current.active);
    if (active) return active.openActivity(task);
    // Settings has no review controller. Leave it intact and open the result in a workspace tab.
    if (task.kind === 'briefing') {
      const queue = workbenchStore.getQueue();
      const subject = [...queue.items, ...(queue.starredItems ?? [])].find(item => item.subject.id === task.subjectId);
      if (!subject) throw new Error('This briefing is no longer in the queue.');
      open({ kind: 'home', subject });
    } else if (task.reviewId) {
      open({ kind: 'review', reviewId: task.reviewId, slideId: task.slideId, explore: task.kind === 'exploration' });
    } else throw new Error('This task has no saved review.');
  }, [open]);
  // "Open Gnosis at this exact place": notification clicks and the tray, through main's ready handshake.
  const openTarget = useCallback(async (target: DeepLinkTarget, subject?: QueueItem) => {
    if (target.kind === 'settings') {
      openSettings(target.section);
      return;
    }
    if (target.kind === 'activity') {
      setActivityOpen(true);
      return;
    }
    const route = routeDeepLink(target, latest.current, workbenchStore.getQueue());
    // A PR outside the queue whose metadata was already read opens without reading it again.
    if (subject && route.destination.kind === 'home')
      route.destination = { kind: 'home', subject, ...(route.destination.open ? { open: route.destination.open } : {}) };
    if (route.tab.kind === 'new' || (route.tab.kind === 'active' && latest.current.active === SETTINGS_TAB_ID)) {
      open(route.destination);
      return;
    }
    const id = route.tab.kind === 'reuse' ? route.tab.id : latest.current.active;
    const existing = controllers.current.get(id);
    if (!existing) {
      // A restored tab that was never shown has no controller yet.
      const tab = newTab(route.destination, latest.current.tabs.filter((other) => other.id !== id));
      change({ type: 'replace', id, tab });
      activate(tab.id);
      return;
    }
    if (id !== latest.current.active) activate(id);
    await existing.navigate(route.destination);
  }, [open, change, activate, openSettings]);
  const openActivityPr = useCallback(async (url: string) => {
    const pr = prRef(url);
    if (!pr) throw new Error('This task has no pull request.');
    const subject = queueItemFor(url, workbenchStore.getQueue()) ? undefined :
      prMetadataItem(pr, await window.electronAPI.getPrMetadata(url));
    await openTarget({ kind: 'pr', pr }, subject);
  }, [openTarget]);
  useNotificationToasts(openTarget);
  const runLinkAction = useCallback((action: LinkAction) => {
    if ('url' in action) void window.electronAPI.openExternal(action.url);
    else if ('target' in action) void openTarget(action.target).catch(() => {});
    else void controllers.current.get(latest.current.active)?.navigate(action.destination);
  }, [openTarget]);
  const notice = useCallback((type: 'error' | 'info', value: LinkNotice) => {
    const action = value.action;
    toast.add({
      type,
      title: value.title,
      description: value.description,
      ...(action ? { actionProps: { children: action.label, onClick: () => runLinkAction(action) } } : {}),
    });
  }, [runLinkAction]);
  // A PR link that arrived signed out, replayed once GitHub is connected.
  const heldLink = useRef<{ item: DeepLinkDelivery; at: number } | undefined>(undefined);
  /** One delivery from main: a refusal, or a target from a link, a notification or the tray. */
  const openLink = useCallback(async (item: DeepLinkDelivery) => {
    if (item.error !== undefined) {
      notice('error', linkErrorNotice(parseDeepLinkError(item.error) ?? { code: 'malformed' }));
      return;
    }
    const target = parseDeepLinkTarget(item.target);
    if (!target) {
      notice('error', linkErrorNotice({ code: 'bad-parameter' }));
      return;
    }
    const support = linkSupport(target, item.source);
    if (!support.supported) {
      notice('info', support);
      return;
    }
    const next = support.target;
    let subject: QueueItem | undefined;
    // A conflicts target (the menu bar, a notification) opens its PR as a PR link would, on the Conflicts view.
    if (next.kind === 'pr' || next.kind === 'conflicts') {
      const queue = workbenchStore.getQueue();
      const signedIn = !!currentAccount.current && currentAccount.current !== 'local';
      const block = prLinkBlock({ kind: 'pr', pr: next.pr }, { signedIn, mutedUrls: new Set((queue.mutedPrs ?? []).map((muted) => muted.member.url.toLowerCase())) });
      if (block) {
        if (!signedIn) heldLink.current = { item: { id: item.id, source: item.source, target: next }, at: Date.now() };
        notice('error', block);
        return;
      }
      const url = prUrl(next.pr);
      if (!queueItemFor(url, queue)) {
        // Read the PR before opening a tab, so a PR that is gone or private shows why instead of an empty tab.
        try {
          subject = prMetadataItem(next.pr, await window.electronAPI.getPrMetadata(url));
        } catch (error) {
          notice('error', {
            title: `Could not open ${next.pr.owner}/${next.pr.repo}#${next.pr.number}`,
            description: error instanceof Error ? error.message : String(error),
            action: { label: 'Open on GitHub', url: githubUrl(next) ?? url },
          });
          return;
        }
      }
    }
    await openTarget(next, subject);
    if (support.note) notice('info', support.note);
  }, [openTarget, notice]);
  // Every Resolve conflicts… action (lib/open-conflict-workspace.ts) opens the PR's Conflicts view (#445 item 8): in the
  // tab showing the PR, else a new tab. A PR outside the queue is read first, as a link to it is.
  useEffect(() => {
    const resolve = (event: Event) => {
      const url = (event as CustomEvent<unknown>).detail;
      const pr = typeof url === 'string' ? prRef(url) : undefined;
      if (!pr || typeof url !== 'string') return;
      void (async () => {
        let subject: QueueItem | undefined;
        if (!queueItemFor(url, workbenchStore.getQueue())) subject = prMetadataItem(pr, await window.electronAPI.getPrMetadata(url));
        await openTarget({ kind: 'conflicts', pr }, subject);
      })().catch((error: unknown) =>
        toast.add({ type: 'error', title: 'Could not open Resolve conflicts', description: error instanceof Error ? error.message : String(error) })
      );
    };
    window.addEventListener('gnosis-resolve-conflicts', resolve);
    return () => window.removeEventListener('gnosis-resolve-conflicts', resolve);
  }, [openTarget]);
  // Settings › Usage opens a run's saved explanation, or its PR's Explanation when that one is gone (lib/open-explanation.ts).
  useEffect(() => {
    const opened = (event: Event) => {
      const request = (event as CustomEvent<OpenExplanationRequest | undefined>).detail;
      if (request && 'reviewId' in request) {
        void openTarget({ kind: 'review', reviewId: request.reviewId }).catch((error: unknown) =>
          toast.add({ type: 'error', title: 'Could not open the explanation', description: error instanceof Error ? error.message : String(error) })
        );
        return;
      }
      const url = request && 'url' in request ? request.url : undefined;
      const pr = typeof url === 'string' ? prRef(url) : undefined;
      if (!pr || typeof url !== 'string') return;
      void (async () => {
        let subject: QueueItem | undefined;
        if (!queueItemFor(url, workbenchStore.getQueue())) subject = prMetadataItem(pr, await window.electronAPI.getPrMetadata(url));
        await openTarget({ kind: 'pr', pr, tab: 'explanation' }, subject);
      })().catch((error: unknown) =>
        toast.add({ type: 'error', title: 'Could not open the explanation', description: error instanceof Error ? error.message : String(error) })
      );
    };
    window.addEventListener('gnosis-open-explanation', opened);
    return () => window.removeEventListener('gnosis-open-explanation', opened);
  }, [openTarget]);
  useEffect(() => {
    if (!account) return;
    const api = window.electronAPI;
    let live = true;
    const run = (item: DeepLinkDelivery) =>
      void openLink(item).catch((error: unknown) =>
        toast.add({
          type: 'error',
          title: item.target?.kind === 'review' ? 'Could not open saved review' : 'Could not open this PR',
          description: error instanceof Error ? error.message : String(error),
          actionProps: { children: 'Retry', onClick: () => run(item) },
        })
      );
    const stop = api.onDeepLink?.((item) => run(item));
    // Tabs are restored once the account is scoped; an earlier open would be overwritten.
    void api.takeDeepLinks?.().then((items) => { if (live && Array.isArray(items)) for (const item of items) run(item); }).catch(() => {});
    const held = heldLink.current;
    if (held && account !== 'local') {
      heldLink.current = undefined;
      if (Date.now() - held.at < SIGNED_OUT_HOLD_MS) run(held.item);
    }
    return () => {
      live = false;
      if (typeof stop === 'function') stop();
    };
  }, [account, openLink]);
  const copyViewLink = useCallback(() => {
    const location = latest.current.tabs.find((tab) => tab.id === latest.current.active)?.location;
    const target = location ? targetFromLocation(location) : undefined;
    if (!target) {
      toast.add({ type: 'error', title: 'Nothing to link to here' });
      return;
    }
    void navigator.clipboard.writeText(formatDeepLink(target, window.electronAPI.linkScheme ?? 'gnosis')).then(
      () => toast.add({ type: 'success', title: 'Copied Gnosis link' }),
      () => toast.add({ type: 'error', title: 'Could not copy the link' })
    );
  }, []);
  // The PR in the active workspace: an event for it shows nothing while this window has focus.
  const activeLocation = state.tabs.find((tab) => tab.id === state.active)?.location;
  const activeItem = activeLocation?.page === 'home' ? activeLocation.home.item : null;
  const activeUrl = activeItem?.subject.kind === 'pr' ? activeItem.subject.members[0]?.url : undefined;
  useEffect(() => {
    window.electronAPI.notificationContext?.(activeUrl);
  }, [activeUrl]);
  // The Overview is one place: the sidebar's Overview goes to the tab already showing it instead of making another.
  const focusOverview = useCallback(() => {
    const s = latest.current;
    const tab = s.tabs.find((entry) => entry.id !== s.active && isOverviewTab(entry));
    if (!tab) return false;
    activate(tab.id);
    return true;
  }, [activate]);
  const navigation = useMemo(() => ({ open, openTarget, focusOverview, openSettings }), [open, openTarget, focusOverview, openSettings]);
  const startSetup = (onboarding: 'setup' | 'tour' | 'desktop') => {
    const start = () => change({ type: 'replace', id: SETTINGS_TAB_ID, tab: newTab({ kind: 'home', onboarding }) });
    if (settingsGuard.current) settingsGuard.current(start, () => activate(SETTINGS_TAB_ID));
    else start();
  };
  const activityMenu = useMemo(() => ({ open: () => setActivityOpen(true), shortcut: ACTIVITY_SHORTCUT.keys() }), []);
  const recentNavigation = useMemo(
    () => ({
      store: recentlyViewed,
      open: async (visit: RecentVisit) => {
        await controllers.current.get(latest.current.active)?.openRecent(visit);
      },
    }),
    [recentlyViewed]
  );
  return (
    <RepositorySettingsProvider>
      <ActivityMenuContext.Provider value={activityMenu}>
      <RecentlyViewedContext.Provider value={recentNavigation}>
        <WorkspaceNavigation.Provider value={navigation}>
          <CommandCenter
            navigate={async (target) => {
              if (target.kind === 'home' && target.settings) openSettings(target.settings as SettingsSection);
              else if (target.kind === 'activity') setActivityOpen(true);
              else if (latest.current.active === SETTINGS_TAB_ID) open(target);
              else await controller()?.navigate(target);
            }}
            commands={[
              { id: 'tabs:new', label: 'New tab', keywords: 'open workspace review', perform: () => open() },
              { id: 'tabs:reopen', label: 'Reopen closed tab', perform: reopen },
              { id: 'links:copy-view', label: 'Copy Gnosis link to this view', keywords: 'share deep link gnosis:// url', perform: copyViewLink },
              ...state.tabs.map((tab) => ({
                id: `tabs:${tab.id}`,
                label: `Switch to ${workspaceTabTitle(tab, listings[tab.id])}`,
                keywords: `open tab ${tab.label} ${tab.detail}`,
                perform: () => activate(tab.id),
              })),
            ]}
          >
            <DiffLayoutShortcuts />
            <OpenInEditorDialog />
            {/* Open in worktree (docs/local-work.md): one flow and one removal dialog for every tab. The tab on screen
                switches the PR's Changes to Local branch once the worktree is listed. */}
            <PrWorktreeFlow
              onOpened={(result, pr) =>
                window.dispatchEvent(
                  new CustomEvent('gnosis-pr-worktree-opened', { detail: { url: pr.url, repo: result.repo, path: result.path } })
                )
              }
            />
            <WorktreeRemoveDialog />
            <a
              href="#main-content"
              className="sr-only focus:not-sr-only focus:fixed focus:top-12 focus:left-3 focus:z-[100] focus:bg-background focus:p-3"
            >
              Skip to content
            </a>
            <div className="workspace-shell">
              <WorkspaceTabs
                state={state}
                listings={listings}
                activate={activate}
                close={close}
                open={openQueue}
                reopen={reopen}
                move={move}
                closeOthers={closeOthers}
                leadingRef={setTitlebarLeading}
                trailingRef={setTitlebarTrailing}
              />
              <TitlebarRoot leading={titlebarLeading} trailing={titlebarTrailing}>
              <div id="main-content" data-activity-pinned={activityOpen && activityDock.docked || undefined} tabIndex={-1}>
                {!account ? (
                  <LoadingState title="Opening workspace…" />
                ) : (
                  state.tabs.map((tab) => (
                    <TitlebarScope key={tab.id} active={state.active === tab.id}>
                    <div
                      data-workspace-active={state.active === tab.id}
                      className="workspace-panel"
                      id={`workspace-panel-${tab.id}`}
                      role="tabpanel"
                      aria-labelledby={`workspace-tab-${tab.id}`}
                      hidden={state.active !== tab.id}
                      inert={state.active !== tab.id}
                    >
                      {tab.id === SETTINGS_TAB_ID ? (
                        <WorkspaceErrorBoundary onRetry={refreshQueue} onQueue={() => closeTab(tab.id)}>
                          <Suspense fallback={<LoadingState title="Opening settings…" />}>
                            <SettingsDialog
                              open
                              workspaceActive={state.active === tab.id}
                              closeGuard={settingsGuard}
                              request={settingsRequest}
                              onOpenChange={visible => { if (!visible) closeTab(tab.id); }}
                              onReplayOnboarding={() => startSetup('setup')}
                              onShowWalkthrough={() => startSetup('tour')}
                              onDesktopSetup={() => startSetup('desktop')}
                            />
                          </Suspense>
                        </WorkspaceErrorBoundary>
                      ) : visited.has(tab.id) && (
                        <Activity mode={state.active === tab.id ? 'visible' : 'hidden'}>
                          <WorkspaceDraftBoundary value={`workspace:${account}:${tab.id}`}>
                            <WorkspaceErrorBoundary
                              onRetry={refreshQueue}
                              onQueue={() => {
                                // Tabs share one queue snapshot, so read it again before replacing the failed tab.
                                void refreshQueue().finally(() =>
                                  change({
                                    type: 'replace',
                                    id: tab.id,
                                    tab: newTab(undefined, latest.current.tabs.filter((other) => other.id !== tab.id)),
                                  })
                                );
                              }}
                            >
                              <ReviewWorkspace
                                id={tab.id}
                                initial={tab.initial}
                                firstTab={state.tabs[0]?.id === tab.id}
                                homeDefault={tab.homeDefault}
                                recentlyViewed={recentlyViewed}
                                register={register}
                                onLocation={record}
                                onStatus={reportStatus}
                                onAccount={scopeAccount}
                                setActivityOpen={setActivityOpen}
                                onSyncStatus={publishSync}
                              />
                            </WorkspaceErrorBoundary>
                          </WorkspaceDraftBoundary>
                        </Activity>
                      )}
                    </div>
                    </TitlebarScope>
                  ))
                )}
              </div>
              </TitlebarRoot>
            </div>
            <ActivityDrawer
              dock={activityDock}
              syncStatus={syncStatus}
              open={activityOpen}
              onOpenChange={setActivityOpen}
              onOpen={openActivity}
              onOpenPr={openActivityPr}
              capsuleTarget={titlebarTrailing}
            />
            <SnoozePickerHost />
            <Toaster />
            <FindInPage />
          </CommandCenter>
        </WorkspaceNavigation.Provider>
      </RecentlyViewedContext.Provider>
      </ActivityMenuContext.Provider>
    </RepositorySettingsProvider>
  );
}

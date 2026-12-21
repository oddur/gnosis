import { useRenderSpan } from '../../lib/perf-spans';
import { tabLink } from '../../lib/workspace-links';
import { useWorkspaceNavigation, activeWorkspaceRoot } from '../../lib/workspace-navigation';
import { ExplanationSetupDialog, type ExplanationSetupFocus, type ExplanationStartFocus } from '../../components/ExplanationSetupDialog';
import type { GenerateReviewRequest } from '../../lib/types';
import type { FeedbackRequest, ResponseIntent } from '../../lib/feedback';
import type { PrLanding } from '../../components/PrSummary';
import { ResponseFilterStatus } from '../../components/ResponseFilterStatus';
import { needsResponse } from '../../lib/response-needed';
import { LoadingState, LoadingIndicator } from '../../components/LoadingState';
import { SubjectIcon } from '../../components/SubjectIcon';
import { useSettingsShortcut } from '../../lib/use-settings-shortcut';
import { preferencesUpdated, useRepositorySettings } from '../../lib/use-repository-settings';
import { normalizeEffort } from '../../lib/effort';
import { mergePrStatus } from '../../lib/merge-pr-status';
import { useEntrySelection } from '../../lib/use-entry-selection';
import { runSelectionTasks, type SelectionModifiers } from '../../lib/entry-selection';
import { queueSelectionGroups } from '../../components/QueueSelectionActions';
import { toast } from '../../components/ui/toast';
import { watchGitHub } from '../../lib/watch-github';
import { useOnboarding } from '../../lib/use-onboarding';
import { OnboardingSetup } from '../../components/OnboardingSetup';
import { DesktopSetupDialog } from '../../components/DesktopSetup';
import { GuidedTour } from '../../components/GuidedTour';
import { offerMenubarTourStop } from '../../lib/desktop-setup';
import { focusStackPr, resolveWorkspace, matchingStackMembers } from '../../lib/stack-workspace';
import { freshPr, itemWithLifecycle, lifecycleOf } from '../../lib/pr-lifecycle';
import { PrListSortControl } from '../../components/PrListSortControl';
import { normalizePrListSort, sortQueueItems, sortSavedReviews, type PrListSort } from '../../lib/pr-list-sort';
import { useListOrder, useListScrollAnchor } from '../../lib/use-list-order';
import { useHeldQueueLayout } from '../../lib/held-queue-layout';
import { useCachedQueueSignals, useMergeFilter } from '../../lib/use-queue-signals';
import { MergeFilterStatus } from '../../components/MergeFilterStatus';
import { conflictStateFor, countUnsettled } from '../../lib/merge-conflicts';
import { signalValue } from '../../lib/queue-signal-store';
import { PrReadContext, type ViewedPr } from '../../lib/pr-read-context';
import { SearchableSelect } from '../../components/SearchableSelect';
import { applyTheme } from '../../lib/theme';
import { normalizePrInactivityDays } from '../../lib/pr-inactivity';
import type { GitHubSyncStatusProps } from '../../components/GitHubSyncStatus';
import { PrFreshness } from '../../components/PrFreshness';
import { useFocusRefresh } from '../../lib/use-focus-refresh';
import { inspectionData } from '../../lib/inspection-cache';
import { createRowIntent, type RowIntent } from '../../lib/row-intent';
import { flushPendingFilters } from '../../lib/filter-flush';
import { useViewSync } from '../../lib/use-view-sync';
import { sectionPatch, type SidebarSection } from '../../lib/saved-view-sync';
import { setPredictionAccount, currentPreloadSettings, onPreloadSettings, predictor } from '../../lib/predictions';
import { openIntent as openPrediction, predictableMembers } from '../../lib/navigation-graph';
import { usePredictions } from '../../lib/use-predictions';
import type { Prediction } from '../../lib/navigation-predictor';
import { openRows } from '../../lib/pr-open-targets';
import { EntryActions } from '../../components/EntryActions';
import { starAction, prEntryActionGroups, type PrGenerationActionsFor } from '../../components/PrEntryActions';
import { HiddenPrs } from '../../components/HiddenPrs';
import { runSnooze } from '../../components/SnoozePicker';
import { backLine } from '../../lib/snooze';
import { canSnooze, openSnoozePicker, setSnoozeAccount } from '../../lib/snooze-picker';
import { isMutedReview, type MutePrRequest } from '../../lib/muted-prs';
import { setDiscussionAccount } from '../../lib/review-discussion-cache';
import { explanationItem, matchesExplanation, type ExplanationDestination } from '../../lib/explanation-workspace';
import { rememberCommandDestination } from '../../lib/command-recents';
import { useCommandCenter, useCommandScope } from '../../lib/command-center';
import type { SearchDestination } from '../../lib/command-search';
import { useSessionDraft } from '../../lib/session-drafts';
import type { VirtualItem } from '@tanstack/react-virtual';
import { VirtualReviewQueue, VirtualSavedReviews } from '../../components/VirtualReviewQueue';
import { SavedPreview, SavedRow, type SavedRowActions } from '../../components/SavedReviews';
import { canRead, groupSavedReviews, matchingSaved, savedFilters, savedLibrary, type SavedFilter } from '../../lib/saved-library';
import { openedVersion } from '../../lib/use-since-read';
import { reviewStateVersion, subscribeReviewState } from '../../lib/renderer-review-state';
import { QueueRow, type QueueRowActions } from '../../components/QueueRow';
import { useReviewHistory, useWorkbenchQueue, useWorkbenchStatus, workbenchStore } from '../../lib/workbench-store';
import { registerSettled } from '../../lib/test-settled';
import { conflictIcon as ConflictIcon, workbenchIcons, workspaceSections } from '../../lib/interface-icons';
import { WorkbenchIcon } from '../../components/WorkbenchIcon';
import { PrLabels } from '../../components/PrLabels';
import type { PrReadingPosition, PrReviewRequest } from '../../components/PrSummary';
import { LocalWorkspace, PrSummary, SettingsDialog, prefetchScreens } from '../lazy-screens';
import { publishQueueSignals } from '../../lib/use-queue-signals';
import { QueueSidebar, SidebarDestination } from '../../components/QueueSidebar';
import { LocalWorkNav, LocalWorkRefresh, type LocalWorkTarget } from '../../components/LocalWorkNav';
import { stackTopMember, worktreePrFor, type WorktreePr } from '../../lib/pr-worktree';
import { requestPrWorktree } from '../../lib/pr-worktree-flow';
import { isLocalUrl } from '../../lib/local-url';
import { drawerState, setDrawerState } from '../../lib/terminal-client';
import { isShortcut, shortcutLabel } from '../../components/PrActions';
import { typedInTerminal } from '../../lib/terminal-keys';
import { isShortcutSuppressed } from '../../lib/use-keyboard-shortcuts';
import { refreshLocalWork, useLocalWork } from '../../lib/use-local-work';
import { linkPrWorktrees, linkedPrForWorktree, shownScope, type PrScope } from '../../lib/local-pr-link';
import { LocalPrLinksContext, LocalPrLinksRefContext, type LocalPrLinks } from '../../components/LocalPrBadge';
import { SavedViewsNav, SaveViewControls } from '../../components/SavedQueueViews';
import type { QueueViewAction } from '../../lib/saved-views';
import { Popover } from 'radix-ui';
import { QueueFilterPanel } from '../../components/QueueFilterPanel';
import {
  DEFAULT_QUEUE_FILTERS,
  normalizeQueueFilters,
  matchesQueueFilters,
  activeQueueFilterCount,
  describeQueueFilters,
  countBriefings,
  tallyBriefings,
  mergeFilterCandidates,
  withLaneUrls,
  type QueueFilters,
} from '../../lib/queue-filters';
import { OverviewPage } from '../../components/OverviewPage';
import { overviewActionGroups, type OverviewActionGroup, type OverviewLane, type OverviewModel } from '../../lib/overview';
import { useOverview } from '../../lib/use-overview';
import { actionGroupKey, groupQueueItems, parseCollapsedGroups, toggleCollapsedGroup, QUEUE_COLLAPSED_GROUPS_KEY } from '../../lib/queue-groups';
import { QueueGroupControl } from '../../components/QueueGroupControl';
import { homeTabPreference, rememberHomeTab, restoredTool, type HomeTab } from '../../lib/home-tab';
import { notificationSettings } from '../../lib/notification-settings';
import { BriefingStatusChips, type BriefingBudgetSummary } from '../../components/BriefingStatusChips';
import { Activity, Suspense, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { conversationTab, type HomeLocation, type WorkspaceTab } from '../../lib/navigation-history';
import {
  Sun,
  Moon,
  AlignLeft,
  ChevronsDownUp,
  PanelRight,
  ChevronsUpDown,
  ArrowDown,
  ArrowUp,
  BookOpen,
  ChevronDown,
  ArrowRight,
  Plus,
  Layers,
  RefreshCw,
  Search,
  Upload,
  X,
  FolderGit2,
  AlertCircle,
  Inbox,
  Trash2,
  Download,
  Link2,
  SlidersHorizontal,
  Star,
  VolumeX,
  AlarmClock,
} from 'lucide-react';
import { GitHubAuthDialog } from '../../components/GitHubAuthDialog';
import { TeamRequestsNote } from '../../components/TeamRequestsNote';
import { GITHUB_SIGN_IN_EVENT, type GitHubSignInRequest } from '../../lib/use-github-access';
import { pullRequestLink } from '../../lib/open-review';
import { SampleReviewDialog } from '../../components/SampleReview';
import { GettingStarted } from '../../components/GettingStarted';
import { TitlebarScope, WorkspaceMenu, useTitlebarActive } from '../../components/AppTitlebar';
import type { SettingsSection } from '../../components/SettingsDialog';
import { applyCodeFont } from '../../lib/code-font';
import { initialPreferences } from '../../lib/startup-preferences';
import { OpenReviewDialog, type ReviewTask } from '../../components/OpenReviewDialog';
import { UpdateBanner } from '../../components/UpdateBanner';
import { Button } from '../../components/ui/button';
import { LazyMarkdown as Markdown } from '../../components/LazyMarkdown';
import { PROVIDERS, normalizeModelSelection } from '../../lib/models';
import { explanationModel } from '../../lib/explanation-options';
import { timeAgo } from '../../lib/utils';
import { githubFailureMessage } from '../../lib/github-feedback';
import { useKeyboardShortcuts } from '../../lib/use-keyboard-shortcuts';
import { queueItemFor } from '../../lib/deep-link-routing';
import { useTriageCount, useTriageDay } from '../../lib/triage-store';
import { useStatusNow } from '../../lib/status-clock';
import { sectionTotal, type QueueSection } from '../../lib/workspace-listings';
import { SubjectSignalWords } from '../../components/QueueMetadata';
import { triageDayStart } from '../../lib/triage';
import {
  briefingModel,
  fingerprint,
  type QueueItem,
  type ReviewSubject,
  type WorkbenchQueue,
} from '../../lib/workbench';
import type { Preferences, PrStatus, ReviewGuide, ReviewHistoryEntry } from '../../lib/types';
import { isMac, rendererPlatform } from '../../lib/platform';

interface Props {
  onAccount?: (account: string, resume?: import('../../lib/workspace-tabs').WorkspaceTarget) => void;
  navigationRestoration?: { location: HomeLocation; nonce: number };
  /**
   * What this tab shows when nothing names a list. The window decides it from its other tabs, so a new or restored tab
   * shows the Overview by default only when no other tab does. Without it, the home tab preference.
   */
  homeDefault?: HomeTab;
  onNavigationChange?: (location: HomeLocation, mutedUrls?: Set<string>) => void;
  onReviewReady: (review: ReviewGuide, slideId?: string) => void;
  onReviewOriginChange?: (origin: { name: string; reviews: { id: string; title: string }[] }) => void;
  explanationDestination?: ExplanationDestination;
  onShowActivity?: () => void;
  onSyncStatus?: (status: GitHubSyncStatusProps | undefined) => void;
  prefillPrUrl?: string;
  prefillReviewId?: string;
  /** The option the prefilled setup focuses: "Change" on the standalone review page's shape line focuses Shape. */
  prefillFocus?: ExplanationStartFocus;
  initialSubjectId?: string;
  /** The tab is opening onto a PR: the queue renders while it shows, but is not kept behind the PR (#355). */
  deferQueue?: boolean;
  /** The workspace shows another page (a local review): a deferred queue does not render behind it. */
  hidden?: boolean;
  commandDestination?: { destination: Extract<SearchDestination, { kind: 'home' }>; nonce: number };
}
/** Each workspace tab shows its own saved view over the shared queue. */
function withOwnView(queue: WorkbenchQueue, own: string | null | undefined): WorkbenchQueue {
  if (!queue.savedViews || own === undefined) return queue;
  const id = queue.savedViews.views.some(view => view.id === own) ? own : null;
  return id === (queue.savedViews.activeId ?? null) ? queue : { ...queue, savedViews: { ...queue.savedViews, activeId: id } };
}
const NO_READ_STATES: NonNullable<WorkbenchQueue['readStates']> = {};
/** Scrolling the queue records its position this long after the last scroll event. */
const SCROLL_RECORD_MS = 150;
const NO_ITEMS: QueueItem[] = [];
/** Saves collapsed queue groups on this computer, and returns them. Storage may be unavailable; the state stays. */
function persistCollapsedGroups(value: Record<string, string[]>) {
  try { localStorage.setItem(QUEUE_COLLAPSED_GROUPS_KEY, JSON.stringify(value)); } catch { /* the session keeps it */ }
  return value;
}
/**
 * The Review queue's views (#690): the lists that were sidebar entries of their own (Review requests, Needs my response,
 * Updated PRs) are views of the one queue, chosen above its rows. Their routes, deep links, saved tabs and command
 * palette entries are unchanged (`section` in lib/command-search.ts).
 */
const QUEUE_VIEWS = [
  { id: 'all', label: 'All', title: 'Everything in your queue' },
  { id: 'requested', label: 'To review', title: 'PRs you were asked to review' },
  { id: 'response', label: 'To reply', title: 'Your PRs with changes requested or unresolved feedback from others' },
  { id: 'updated', label: 'Changed since explanation', title: 'PRs whose content or stack changed since a saved AI explanation' },
] as const satisfies readonly { id: SidebarSection; label: string; title: string }[];
const QUEUE_VIEW_IDS: readonly string[] = [...QUEUE_VIEWS.map((view) => view.id), 'other'];

let queuePainted = false;
/** The first frame that shows queue rows or the empty state. Other screens load after it. */
function markQueuePainted() {
  if (queuePainted) return;
  queuePainted = true;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    window.electronAPI.perfMark?.('queue-painted');
    prefetchScreens();
  }));
}
/** A sidebar destination's count. The icon rail shows it as a badge, unless it is zero. */
function NavCount({ value }: { value: number }) {
  return <span className="nav-count" data-zero={value === 0 || undefined}>{value}</span>;
}
/**
 * The sidebar's Triage count: the open steps as this window's page counts them (lib/triage-store.ts,
 * `publishTriageCount`), else as the day on disk has them, for the day it is now. Its own component, so the status
 * clock's tick (which notices the morning boundary) re-renders only the count, never the page. Before anything has
 * counted the new day it shows no number.
 */
function TriageNavCount({ account }: { account: string | null }) {
  const day = useTriageDay(account);
  const counted = useTriageCount(account);
  const today = triageDayStart(useStatusNow() || Date.now());
  const open = counted?.day === today ? counted.open : day?.day === today ? day.open : undefined;
  return open === undefined ? null : <NavCount value={open} />;
}

export function HomePage({ onAccount, navigationRestoration, homeDefault, onNavigationChange, onReviewOriginChange, onReviewReady, prefillPrUrl, prefillReviewId, prefillFocus, initialSubjectId, deferQueue, hidden, commandDestination, explanationDestination, onShowActivity, onSyncStatus }: Props) {
  useRenderSpan('queue page render');
  const tabs = useWorkspaceNavigation();
  const repositories = useRepositorySettings();
  // Row menus show each repository's notification level: re-render them when a level changes.
  const notificationLevels = JSON.stringify([
    repositories.notificationLevel?.('')?.level,
    Object.entries(repositories.settings).map(([repo, settings]) => [repo, settings.notifications]),
  ]);
  const [feedbackRequest, setFeedbackRequest] = useState<FeedbackRequest>();
  /** Where a deep link or notification lands inside the opened PR. */
  const [landing, setLanding] = useState<PrLanding & { subjectId: string }>();
  const [responseUnavailable, setResponseUnavailable] = useState(0);
  const [overviewTab, setOverviewTabState] = useState<WorkspaceTab>('summary');
  // Every route into a PR tab, including restored sessions, links and notifications, passes here: Feedback opens
  // Conversation (#418).
  const setOverviewTab = useCallback((tab: WorkspaceTab) => setOverviewTabState(conversationTab(tab)), []);
  // The Conflicts view (#445 item 8) opens only for the PR a Resolve conflicts action or an in-app target named. It never
  // carries over to another PR, a restored tab or a history entry: those open on Summary, and nothing is prepared.
  const [conflictsSubject, setConflictsSubject] = useState<string>();
  const [reviewRequest, setReviewRequest] = useState<PrReviewRequest>();
  const commandCenter = useCommandCenter();
  const handledCommand = useRef<number>(0);
  const [auth, setAuth] = useState<{ authenticated: boolean; login: string | null } | null>(null);
  useEffect(() => { if (auth) setDiscussionAccount(auth.authenticated ? auth.login ?? '' : ''); }, [auth]);
  useEffect(() => { if (auth) setSnoozeAccount(auth.authenticated ? auth.login ?? null : null); }, [auth]);
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const storeQueue = useWorkbenchQueue();
  // The browser checks wait until the page has committed the store's newest queue: the store publishes in a transition,
  // so a check that nothing re-renders must not read before the render it is about.
  const committedQueue = useRef(storeQueue);
  const shownHidden = useRef(hidden);
  shownHidden.current = hidden;
  useLayoutEffect(() => {
    committedQueue.current = storeQueue;
  });
  useEffect(
    () =>
      registerSettled('queue-shown', () =>
        shownHidden.current || committedQueue.current === workbenchStore.getQueue() ? true : 'the newest workbench queue has not rendered yet'
      ),
    []
  );
  const history = useReviewHistory();
  const storeStatus = useWorkbenchStatus();
  // Until the window knows who is signed in, rows read saved status for the account the shown queue belongs to.
  const shownAccount = useSyncExternalStore(workbenchStore.subscribe, workbenchStore.getShownAccount);
  // Reading saved status only: actions and GitHub reads still wait for the window's own account.
  const statusAccount = auth ? auth.login : shownAccount && shownAccount !== 'local' ? shownAccount : null;
  // The saved view this tab shows. It starts from the view that was active when the queue first loaded.
  const [ownViewState, setOwnViewId] = useState<string | null | undefined>(undefined);
  const ownViewId = ownViewState === undefined ? storeQueue.savedViews?.activeId : ownViewState;
  useEffect(() => {
    if (ownViewState === undefined && storeQueue.savedViews) setOwnViewId(storeQueue.savedViews.activeId ?? null);
  }, [ownViewState, storeQueue.savedViews]);
  const queue = useMemo(() => withOwnView(storeQueue, ownViewId), [storeQueue, ownViewId]);
  const [loading, setLoading] = useState(() => !(workbenchStore.getStatus().loaded && workbenchStore.getQueue().items.length));
  useEffect(() => { if (storeStatus.loaded && storeQueue.items.length) setLoading(false); }, [storeStatus.loaded, storeQueue.items.length]);
  useEffect(() => { if (!loading) markQueuePainted(); }, [loading]);
  const [refreshing, setRefreshing] = useState(false);
  const [queueFailed, setQueueFailed] = useState(false);
  const [initializationFailed, setInitializationFailed] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const onboarding = useOnboarding(!loading && !initializing ? prefs : null, auth?.login ?? null, queue.savedViews, history.length === 0);
  const initializationPending = useRef(false);
  const initialized = useRef(false);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState<QueueFilters>(DEFAULT_QUEUE_FILTERS);
  // The Overview lane filter (#390) needs PR status, so the Overview resolves each lane's PRs for matching here.
  const [laneUrls, setLaneUrls] = useState<Readonly<Record<OverviewLane, string[]>>>();
  const matchFilters = useMemo(() => withLaneUrls(filters, laneUrls), [filters, laneUrls]);
  const onOverviewModel = useCallback((model: OverviewModel) => {
    setLaneUrls(previous => previous && JSON.stringify(previous) === JSON.stringify(model.urls) ? previous : model.urls);
  }, []);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [savedSortOverride, setSavedSortOverride] = useState<PrListSort>();
  const [savedQuery, setSavedQuery] = useSessionDraft('queue-saved-query', '');
  const [viewBusy, setViewBusy] = useState(false);
  const viewBusyRef = useRef(false);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const enqueueWrite = <T,>(task: () => Promise<T>): Promise<T> => {
    const result = writes.current.then(task);
    writes.current = result.catch(() => {});
    return result;
  };
  const activeQueueView = queue.savedViews?.views.find((view) => view.id === queue.savedViews?.activeId);
  const filtersLoaded = useRef(false);
  const pendingFilters = useRef<QueueFilters | null>(null);
  /** Filter saves scheduled or on their way, and whether the last one failed (for the browser checks' settled key). */
  const filterSaves = useRef(0);
  const filterSaveFailed = useRef(false);
  const filterVersion = useRef(0);
  // Unsaved filter edits hold the shared store, so a read from before the edit cannot replace it.
  const filterHold = useRef<(() => void) | null>(null);
  const holdForFilters = () => { filterHold.current ??= workbenchStore.hold(); };
  const releaseFilters = () => { filterHold.current?.(); filterHold.current = null; };
  useEffect(() => {
    if (filtersLoaded.current || !storeStatus.loaded) return;
    setFilters(normalizeQueueFilters(storeQueue.filters));
    filtersLoaded.current = true;
  }, [storeStatus.loaded, storeQueue.filters]);
  // Tools › Snoozed and Tools › Muted PRs replace the list, and so does the Overview (#390), the default home tab.
  // `setMutedOpen(false)` closes any of them. A link, saved view or restored list opens that list instead.
  const [tool, setTool] = useState<'muted' | 'snoozed' | 'overview' | 'triage' | null>(() => {
    if (navigationRestoration) return restoredTool(navigationRestoration.location, homeDefault ?? homeTabPreference());
    const destination = commandDestination?.destination;
    if (destination?.section === 'overview' || destination?.section === 'triage') return destination.section;
    if (destination && (destination.section || destination.viewId || destination.repo || destination.filters || destination.settings)) return null;
    return (homeDefault ?? homeTabPreference()) === 'overview' ? 'overview' : null;
  });
  const mutedOpen = tool === 'muted', snoozedOpen = tool === 'snoozed', overviewOpen = tool === 'overview', triageOpen = tool === 'triage';
  // Mounted once shown, then kept behind the queue, so switching home tabs is instant. A lane filter needs its lanes.
  // Triage is the same page in its other form (components/OverviewPage.tsx, `page`), on the same lanes and status.
  const overviewMounted = useRef(false);
  if (overviewOpen || triageOpen || filters.lane) overviewMounted.current = true;
  // The queue stays mounted behind a PR once the reader has had it on screen. A tab opened onto a PR renders it the
  // first time the reader goes back to it (#355).
  const queueMounted = useRef(false);
  // A tile, its count or "All N" opens the whole queue grouped by Action, scrolled to that lane's group.
  const [revealGroup, setRevealGroup] = useState<{ key: string; nonce: number }>();
  const showLane = (lane: OverviewLane | OverviewActionGroup) => {
    setTool(null);
    setSavedView(false);
    setSelected(null);
    const key = actionGroupKey(lane);
    // The plain queue is the list it opens; its group opens if it was collapsed.
    setCollapsedGroups(current => persistCollapsedGroups(toggleCollapsedGroup(current, 'section:all', key, true)));
    setRevealGroup({ key, nonce: Date.now() });
    const patch = { ...DEFAULT_QUEUE_FILTERS, sort: filters.sort, briefingScope: filters.briefingScope, groupBy: 'action' as const };
    if (activeQueueView) void viewAction({ type: 'activate', id: null, filters: patch }).catch(() => {});
    else updateFilters(patch);
  };
  // Collapsed groups, per list: a saved view, or a sidebar list. Saved on this computer.
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, string[]>>(() => {
    try { return parseCollapsedGroups(localStorage.getItem(QUEUE_COLLAPSED_GROUPS_KEY)); } catch { return {}; }
  });
  const openOverview = () => {
    rememberHomeTab('overview');
    setTool('overview');
    setSelected(null);
    closeSubject();
    setError('');
  };
  // Triage (lib/triage.ts): the guided session's list and card. Not a home tab choice: the Overview's preview leads to it.
  const openTriage = () => {
    setTool('triage');
    setSelected(null);
    closeSubject();
    setError('');
  };
  const setMutedOpen = (open: boolean) => setTool(open ? 'muted' : null);
  const [snoozeBusy, setSnoozeBusy] = useState(false);
  const [muteBusy, setMuteBusy] = useState(false);
  const [muteError, setMuteError] = useState('');
  const muteBusyRef = useRef(false);
  const [savedView, setSavedView] = useSessionDraft('queue-saved-view', false);
  const [starBusy, setStarBusy] = useState(false);
  /** Counts the reader's own star changes: those reorder the queue at once, while sync's are held (#549). */
  const [readerStars, setReaderStars] = useState(0);
  const [starError, setStarError] = useState('');
  const starBusyRef = useRef(false);
  const starredUrls = useMemo(
    () => new Set(queue.starredPrs?.map((entry) => entry.member.url) ?? []),
    [queue.starredPrs]
  );
  const changeStars = async (members: ReviewSubject['members'], starred: boolean) => {
    if (starBusyRef.current) return;
    starBusyRef.current = true;
    setStarBusy(true);
    setStarError('');
    const release = workbenchStore.hold();
    try {
      const next = await enqueueWrite(() => window.electronAPI.workbenchStarPrs({ members, starred }));
      workbenchStore.apply(next);
      setReaderStars((count) => count + 1);
      setError('');
    } catch (error) {
      const message = `Could not save starred PRs: ${error instanceof Error ? error.message : String(error)}. Your stars have not changed. Try the star action again.`;
      setError(message);
      setStarError(message);
    } finally {
      release();
      starBusyRef.current = false;
      setStarBusy(false);
    }
  };
  const mutedUrls = useMemo(() => new Set(queue.mutedPrs?.map(entry => entry.member.url) ?? []), [queue.mutedPrs]);
  const visibleHistory = useMemo(() => history.filter(entry => !isMutedReview(entry, mutedUrls)), [history, mutedUrls]);
  // Muting saves the full PRs. Unmuting sends URLs; the main process restores the saved PRs.
  // `stay`: the caller keeps the reader where they are (the guided session moves on by itself). True once saved.
  const changeMutes = async (request: MutePrRequest, { stay = false, undoing = false } = {}): Promise<boolean> => {
    const muted = request.muted;
    if (muteBusyRef.current) return false;
    muteBusyRef.current = true; setMuteBusy(true); setMuteError('');
    const release = workbenchStore.hold();
    try {
      const { unmuteUndo, ...next } = await enqueueWrite(() => window.electronAPI.workbenchMutePrs(request));
      // Unmuting changes the saved-review revision, so the store reads saved reviews again.
      workbenchStore.apply(next); setError('');
      if (muted && 'members' in request) {
        if (!stay) {
          closeSubject(); setSelected(null);
          requestAnimationFrame(() => activeWorkspaceRoot().querySelector<HTMLButtonElement>('[title="Muted PRs"]')?.focus());
        }
        const urls = request.members.map(member => member.url);
        const id = toast.add({ type: 'success', title: urls.length === 1 ? `Muted #${request.members[0].number}` : `Muted ${urls.length} PRs`,
          actionProps: { children: 'Undo', onClick: () => { toast.close(id); void changeMutes({ muted: false, urls }, { undoing: true }); } } });
      } else if (!muted && unmuteUndo && !undoing) {
        const count = request.urls.length;
        const id = toast.add({ type: 'success', title: `Unmuted ${count} ${count === 1 ? 'PR' : 'PRs'}`,
          actionProps: { children: 'Undo', onClick: () => { toast.close(id); void changeMutes({ muted: true, undo: unmuteUndo }); } } });
      }
      return true;
    } catch (error) {
      const message = `Could not ${muted ? 'mute' : 'unmute'} PRs: ${error instanceof Error ? error.message : String(error)}. Nothing changed. Try again.`;
      setMuteError(message); setError(message);
      return false;
    } finally { release(); muteBusyRef.current = false; setMuteBusy(false); }
  };
  // Tools › Snoozed: Unsnooze returns PRs to the queue; Mute instead turns "not now" into "not mine".
  const changeSnoozes = async (urls: string[], mute = false) => {
    if (snoozeBusy || !urls.length) return;
    setSnoozeBusy(true);
    const number = queue.snoozedPrs?.find(entry => entry.member.url === urls[0])?.member.number;
    const name = urls.length === 1 && number ? `#${number}` : `${urls.length} PRs`;
    try {
      await runSnooze({ action: 'unsnooze', urls, ...(mute ? { mute: true } : {}) }, { title: mute ? `Muted ${name} instead` : `Unsnoozed ${name}` });
    } finally { setSnoozeBusy(false); }
  };
  const section = savedView
    ? 'saved'
    : filters.involvement === 'response' ? 'response'
    : filters.starredOnly
      ? 'starred'
      : filters.attention !== 'all'
        ? filters.attention
        : filters.kind === 'stack'
          ? 'stacks'
          : 'all';
  const query = section === 'saved' ? savedQuery : filters.query;
  const repo = filters.repo;
  const filterCount = activeQueueFilterCount(filters);
  const updateFilters = (patch: Partial<QueueFilters>) => {
    if (viewBusyRef.current) return;
    filterVersion.current++;
    filtersLoaded.current = true;
    holdForFilters();
    setFilters((current) => {
      const next = normalizeQueueFilters({ ...current, ...('repo' in patch ? { repos: undefined } : {}), ...patch });
      pendingFilters.current = next;
      filterSaveFailed.current = false;
      return next;
    });
  };
  const viewAction = async (action: QueueViewAction) => {
    if (viewBusyRef.current) return;
    viewBusyRef.current = true;
    setViewBusy(true);
    filterVersion.current++;
    const pending = pendingFilters.current;
    pendingFilters.current = null;
    const release = workbenchStore.hold();
    try {
      const result = await enqueueWrite(async () => {
        if (pending) await window.electronAPI.workbenchSetFilters(pending);
        return window.electronAPI.workbenchViewAction(action);
      });
      setOwnViewId(result.savedViews?.activeId ?? null);
      workbenchStore.apply(result);
      releaseFilters();
      setFilters(normalizeQueueFilters(result.filters));
      filtersLoaded.current = true;
      if (
        action.type === 'activate' ||
        action.type === 'create' ||
        action.type === 'duplicate' ||
        (action.type === 'delete' && action.id === queue.savedViews?.activeId)
      ) {
        setSavedView(false);
        setMutedOpen(false);
        setSelected(null);
      }
      setError('');
    } catch (error) {
      if (pending) pendingFilters.current = pending;
      setError(error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      release();
      viewBusyRef.current = false;
      setViewBusy(false);
    }
  };
  const setQuery = (value: string) => (section === 'saved' ? setSavedQuery(value) : updateFilters({ query: value }));
  const setRepo = (value: string) => updateFilters({ repo: value });
  const resetFilters = () => {
    updateFilters({ ...DEFAULT_QUEUE_FILTERS, sort: filters.sort, briefingScope: filters.briefingScope, groupBy: filters.groupBy });
    setSavedView(false);
  };
  const [selected, setSelected] = useState<string | null>(
    () => {
      if (initialSubjectId) return initialSubjectId;
      try { return localStorage.getItem('gnosis-queue-selection'); } catch { return null; }
    }
  );
  const appliedInitialSubject = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (initialSubjectId && appliedInitialSubject.current !== initialSubjectId) { appliedInitialSubject.current = initialSubjectId; setSelected(initialSubjectId); closeSubject(); }
  }, [initialSubjectId]);
  const [showMemberStatus, setShowMemberStatus] = useState(false);
  const stackMembersId = useId();
  const [briefingFiltersOpen, setBriefingFiltersOpen] = useState(false);
  const briefingFilterId = useId();
  const [dense, setDense] = useState(() => {
    try { return localStorage.getItem('gnosis-queue-density') === 'dense'; } catch { return false; }
  });
  const toggleDensity = () => {
    setDense(!dense);
    try { localStorage.setItem('gnosis-queue-density', dense ? 'compact' : 'dense'); } catch { /* Optional preference. */ }
  };
  const [showSummaries, setShowSummaries] = useState(() => {
    try { return localStorage.getItem('gnosis-queue-summaries') === 'true'; } catch { return false; }
  });
  const toggleSummaries = () => {
    setShowSummaries(!showSummaries);
    try { localStorage.setItem('gnosis-queue-summaries', String(!showSummaries)); } catch { /* Optional preference. */ }
  };
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [settings, setSettings] = useState(false);
  // The dialog loads on first open and then stays mounted, so closing it keeps its exit animation.
  const [settingsMounted, setSettingsMounted] = useState(false);
  useEffect(() => { if (settings) setSettingsMounted(true); }, [settings]);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('queue');
  const [sampleOpen, setSampleOpen] = useState(false);
  const [showGettingStarted, setShowGettingStarted] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  // "Sign in again" in the merge section opens the GitHub account dialog and starts sign-in there, asking for the new
  // scopes. The dialog clears `authStart` once it has begun.
  // A personal access token opens on the token form instead: signing in again with it would not change its scopes.
  const [authStart, setAuthStart] = useState<false | 'sign-in' | 'token'>(false);
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<GitHubSignInRequest | undefined>).detail;
      if (detail?.start) setAuthStart('sign-in');
      else if (detail?.token) setAuthStart('token');
      setAuthOpen(true);
    };
    window.addEventListener(GITHUB_SIGN_IN_EVENT, open);
    return () => window.removeEventListener(GITHUB_SIGN_IN_EVENT, open);
  }, []);
  const connectionRequired = !!auth && !!prefs && prefs.firstRunSeen && !auth.authenticated && !prefs.guestMode && !onboarding.open;
  const [reviewTask, setReviewTask] = useState<ReviewTask>();
  const pickerInput = useRef<HTMLInputElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const [urlError, setUrlError] = useState('');
  const [url, setUrl] = useState(prefillPrUrl ?? '');
  const [showUrl, setShowUrl] = useState(!!prefillPrUrl);
  // The page stays mounted behind saved reviews, so a later re-review must apply its URL here.
  const appliedPrefill = useRef(prefillPrUrl);
  useEffect(() => {
    if (appliedPrefill.current === prefillPrUrl) return;
    appliedPrefill.current = prefillPrUrl;
    if (prefillPrUrl) { setUrlError(''); setUrl(prefillPrUrl); setShowUrl(true); }
  }, [prefillPrUrl]);
  const [pendingStarts, setPendingStarts] = useState<Set<string>>(new Set());
  const startingReviews = useRef(new Set<string>());
  const [summaryErrors, setSummaryErrors] = useState<Record<string, string>>({});
  const [openingPr, setOpeningPr] = useState(false);
  const [openedItem, setOpenedItem] = useState<QueueItem | null>(null);
  // Local work (docs/local-work.md): the worktree open in the workspace, and whether the sidebar section is shown.
  const [worktree, setWorktree] = useState<LocalWorkTarget | null>(null);
  // The sidebar reports whether the Local work list is on screen; the collapsed rail is not (lib/sidebar-layout.ts).
  const [localWorkShown, setLocalWorkShown] = useState(false);
  const localWork = useLocalWork(localWorkShown);
  /** Every way back to the queue, the Overview or a view also leaves an open worktree. */
  function closeSubject() {
    setOpenedItem(null);
    setWorktree(null);
  }
  // Opening a PR or stack leaves the worktree.
  useEffect(() => { if (openedItem) setWorktree(null); }, [openedItem]);
  // Phase 3: the scope the open PR's Changes shows, for the subject it was chosen on. Another PR shows the PR scope.
  const [prScope, setPrScope] = useState<{ subjectId: string; scope: PrScope }>();
  // Activity does not hide portaled content, and updates to the hidden queue wait until it is shown.
  // So when a PR opens, hide the open filter popover at once and close it.
  if (filtersOpen && openedItem) setFiltersOpen(false);
  const filterPopover = useRef<HTMLElement | null>(null);
  const hasOpenedItem = !!openedItem || !!worktree;
  useLayoutEffect(() => {
    if (filterPopover.current?.isConnected) filterPopover.current.style.display = hasOpenedItem ? 'none' : '';
  }, [hasOpenedItem]);
  useEffect(() => { if (!openedItem) setFeedbackRequest(undefined); }, [openedItem?.subject.id]);
  const [readBusy, setReadBusy] = useState(false);
  const readAccount = useRef(auth?.login);
  readAccount.current = auth?.login;
  const readVisit = useRef<{ id: string | undefined; manual: Set<string> }>({ id: undefined, manual: new Set() });
  const visitId = openedItem ? `${auth?.login}:${openedItem.subject.id}` : undefined;
  if (readVisit.current.id !== visitId) readVisit.current = { id: visitId, manual: new Set() };
  const changeRead = async (urls: string[], read: boolean, displayed?: ViewedPr[]) => {
    const account = auth?.login;
    if (!account) return;
    const receipts = urls.flatMap(url => {
      const receipt = queue.readStates?.[url];
      return receipt ? [{ ...receipt, headSha: displayed?.find(pr => pr.url === url)?.headSha ?? receipt.headSha }] : [];
    });
    if (!receipts.length) return;
    // Reserve manual intent before the asynchronous write, so content loading
    // later in this visit cannot undo it.
    if (!read) urls.forEach(url => readVisit.current.manual.add(url));
    setReadBusy(true);
    try {
      const result = await enqueueWrite(() => window.electronAPI.workbenchMarkPrRead({ account, receipts, read }));
      if (alive.current && readAccount.current === account && result.readStates) workbenchStore.patch(previous => ({ ...previous, readStates: result.readStates, savedViews: result.savedViews,
        items: previous.items.map(item => ({ ...item, unreadUrls: item.subject.members.filter(m => result.readStates?.[m.url]?.unread.length).map(m => m.url) })),
        starredItems: previous.starredItems?.map(item => ({ ...item, unreadUrls: item.subject.members.filter(m => result.readStates?.[m.url]?.unread.length).map(m => m.url) })),
      }));
    } catch (error) {
      setError(`Could not save unread progress: ${error instanceof Error ? error.message : String(error)}. Try marking the PR again.`);
    } finally { setReadBusy(false); }
  };
  const [positions] = useSessionDraft('queue-reading-positions', () => new Map<string, PrReadingPosition>());
  useEffect(() => {
    if (openedItem) rememberCommandDestination(auth?.login ?? 'local', `subject:${openedItem.subject.id}`);
  }, [openedItem?.subject.id, auth?.login]);
  const readingPositions = useRef(positions);
  const [requestedReviews, setRequestedReviews] = useState<Record<string, string>>({});
  const [parentUrl, setParentUrl] = useState('');
  const [childUrl, setChildUrl] = useState('');
  const [grouping, setGrouping] = useState(false);
  const [statusErrors, setStatusErrors] = useState<Record<string, string>>({});
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [savedSummary, setSavedSummary] = useState<{ id: string; summary: string; focus: string } | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  // Publish attachment so the virtualizer measures the remounted queue before paint.
  const [queueScrollElement, setQueueScrollElement] = useState<HTMLElement | null>(null);
  const queueMeasurements = useRef<VirtualItem[]>([]);
  const [visibleQueueIds, setVisibleQueueIds] = useState<string[]>([]);
  const updateVisibleQueueIds = useCallback((ids: string[]) => {
    setVisibleQueueIds(previous => previous.length === ids.length && previous.every((id, i) => id === ids[i]) ? previous : ids);
  }, []);
  const [queueScrollOffset] = useSessionDraft('queue-scroll', () => ({ current: 0 }));
  const pendingRowFocus = useRef<string | null>(null);
  const attachedQueue = useRef<HTMLElement | null>(null);
  const attachQueueScroll = useCallback((element: HTMLElement | null) => {
    // Activity detaches refs before hiding a tab. Capture even a pending scroll event.
    if (!element && attachedQueue.current) queueScrollOffset.current = attachedQueue.current.scrollTop;
    attachedQueue.current = element;
    setQueueScrollElement(element);
    if (element) element.scrollTop = queueScrollOffset.current;
  }, []);
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const [statuses, setStatuses] = useState<Partial<Record<string, PrStatus>>>({});
  const cachedStatuses = useRef(new Map<string, PrStatus>());
  const lastStatusAttempt = useRef(0);
  const [statusRefreshing, setStatusRefreshing] = useState(false);
  const alive = useRef(true);
  // Filters that depend on age use one clock per minute, so memoized lists stay stable between ticks.
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const login = auth?.login;
  const allItems = useMemo(() => [...queue.items, ...(queue.starredItems ?? [])], [queue.items, queue.starredItems]);
  const itemsById = useMemo(() => {
    const byId = new Map<string, QueueItem>();
    for (const item of allItems) if (!byId.has(item.subject.id)) byId.set(item.subject.id, item);
    return byId;
  }, [allItems]);
  const briefingBody = useRef<HTMLDivElement>(null);
  const selectedItem = useMemo(() => {
    const item = selected ? itemsById.get(selected) : undefined;
    // A briefing that finishes or pauses, or a conflict that is resolved, moves its row out of the filter; its open panel stays.
    return item && matchesQueueFilters(item, { ...matchFilters, briefing: 'all', merge: 'all' }, clock, login) ? item : undefined;
  }, [itemsById, selected, matchFilters, login, clock]);
  useEffect(() => {
    setParentUrl('');
    setChildUrl('');
    if (briefingBody.current) briefingBody.current.scrollTop = 0;
  }, [selectedItem?.subject.id]);
  const workspaceItems = useMemo(() => {
    const result = [...allItems];
    const ids = new Set(result.map(item => item.subject.id));
    for (const stack of queue.stacks ?? []) if (!ids.has(stack.id)) { ids.add(stack.id); result.push({ subject: stack, attention: 'other' }); }
    for (const entry of visibleHistory) if (entry.snapshot?.subject.kind === 'stack' && !ids.has(entry.snapshot.subject.id)) {
      ids.add(entry.snapshot.subject.id);
      result.push({ subject: entry.snapshot.subject, attention: 'other', review: entry });
    }
    return result;
  }, [allItems, queue.stacks, visibleHistory]);
  const summarySource = useMemo(() => {
    const source = openedItem && resolveWorkspace(openedItem, workspaceItems);
    return source && {
      ...source,
      review:
        visibleHistory.find((entry) => entry.id === requestedReviews[source.subject.id]) ??
        visibleHistory.find(
          (entry) =>
            entry.snapshot?.subject.id === source.subject.id ||
            (!entry.snapshot && entry.prUrl === source.subject.members[0].url)
        ) ??
        (source.review && matchesExplanation(source.review, source.subject) ? source.review : undefined),
    };
  }, [openedItem, workspaceItems, visibleHistory, requestedReviews]);
  // A merged or closed PR leaves the queue, so `resolveWorkspace` keeps the copy taken when it opened, or the
  // one a saved tab restored. The status read and the metadata watch are the fresh source: they win over that copy,
  // including its title, draft flag, base and head, so signals and checks follow the new head.
  const summaryItem = useMemo(
    () => summarySource && itemWithLifecycle(summarySource, url => freshPr(statuses[url])),
    [summarySource, statuses]
  );
  // PRs whose head branch is checked out in a linked clone's worktree (docs/local-work.md, phase 3).
  const workspaceMembers = useMemo(() => workspaceItems.flatMap((item) => item.subject.members), [workspaceItems]);
  const prLinks = useMemo(() => linkPrWorktrees(localWork, workspaceMembers), [localWork, workspaceMembers]);
  const summaryLink = summaryItem?.subject.kind === 'pr' && summaryItem.subject.members.length === 1 ? prLinks.get(summaryItem.subject.members[0].url) : undefined;
  const summaryScope = shownScope(prScope, summaryItem?.subject.id, !!summaryLink);
  /**
   * Opens a linked PR on its Worktree tab (Open in worktree): its row's badge, its worktree in the sidebar, Go to
   * worktree, and the end of Open in worktree. The PR's Changes tab stays the PR as GitHub has it.
   */
  const openLocalPr = (url: string, scope: PrScope = 'branch') => {
    const parent = workspaceItems.find((item) => item.subject.members.some((member) => member.url === url));
    const member = parent?.subject.members.find((m) => m.url === url);
    if (!parent || !member) return false;
    const item = parent.subject.kind === 'stack' ? focusStackPr(parent, member) : parent;
    setError(''); setFeedbackRequest(undefined); setWorktree(null);
    setSelected(parent.subject.id);
    setOpenedItem(item);
    setOverviewTab('worktree');
    setPrScope({ subjectId: item.subject.id, scope });
    return true;
  };
  const openLocalPrRef = useRef(openLocalPr);
  openLocalPrRef.current = openLocalPr;
  const localPrLinks = useMemo<LocalPrLinks>(() => ({ links: prLinks, open: (url) => void openLocalPrRef.current(url) }), [prLinks]);
  const localPrLinksRef = useRef(localPrLinks);
  localPrLinksRef.current = localPrLinks;
  // Open in worktree (docs/local-work.md): only the tab on screen answers, so one request opens one thing.
  const worktreeTabShown = useTitlebarActive();
  /**
   * A worktree with its terminal drawer open: its PR's Worktree tab when it has a PR, else its own page. The shells are
   * the worktree's, so the same ones show in either place.
   */
  const openWorktreeTerminal = (target: LocalWorkTarget) => {
    setDrawerState(target.path, { ...drawerState(target.path), open: true });
    const url = linkedPrForWorktree(prLinks, target.repo, target.path);
    if (url && openLocalPr(url)) return;
    if (worktree?.path === target.path && !summaryItem) return;
    queueMounted.current = true;
    setError(''); setFeedbackRequest(undefined);
    setOpenedItem(null);
    setWorktree(target);
  };
  /** A worktree Open in worktree just made or found: the PR's Worktree tab once Local work lists it. */
  const [pendingWorktree, setPendingWorktree] = useState<{ url: string; repo: string; path: string }>();
  useEffect(() => {
    if (!pendingWorktree || !localWork) return;
    if (prLinks.has(pendingWorktree.url) && openLocalPr(pendingWorktree.url, 'branch')) {
      setPendingWorktree(undefined);
      return;
    }
    // Listed but not linked (a PR the workbench does not hold): the worktree on its own page.
    const listed = localWork.repos.some((repo) => repo.worktrees.some((entry) => entry.path === pendingWorktree.path));
    if (listed) {
      setPendingWorktree(undefined);
      closeSubject();
      setWorktree({ repo: pendingWorktree.repo, path: pendingWorktree.path });
    }
  }, [pendingWorktree, prLinks, localWork]);
  const worktreeEvents = useRef({ openWorktreeTerminal, setPendingWorktree, openLocalPr, prLinks, shown: worktreeTabShown });
  worktreeEvents.current = { openWorktreeTerminal, setPendingWorktree, openLocalPr, prLinks, shown: worktreeTabShown };
  useEffect(() => {
    const go = (event: Event) => {
      const current = worktreeEvents.current;
      const pr = (event as CustomEvent<WorktreePr>).detail;
      // Go to worktree: the PR has one, and this tab shows the PR's Worktree tab.
      if (current.shown && pr && current.prLinks.has(pr.url) && current.openLocalPr(pr.url, 'branch')) event.preventDefault();
    };
    const opened = (event: Event) => {
      const detail = (event as CustomEvent<{ url: string; repo: string; path: string }>).detail;
      if (worktreeEvents.current.shown && detail) worktreeEvents.current.setPendingWorktree(detail);
    };
    const terminal = (event: Event) => {
      const detail = (event as CustomEvent<{ repo?: unknown; path?: unknown }>).detail;
      if (worktreeEvents.current.shown && typeof detail?.repo === 'string' && typeof detail.path === 'string')
        worktreeEvents.current.openWorktreeTerminal({ repo: detail.repo, path: detail.path });
    };
    window.addEventListener('gnosis-go-to-worktree', go);
    window.addEventListener('gnosis-pr-worktree-opened', opened);
    window.addEventListener('gnosis-worktree-terminal', terminal);
    return () => {
      window.removeEventListener('gnosis-go-to-worktree', go);
      window.removeEventListener('gnosis-pr-worktree-opened', opened);
      window.removeEventListener('gnosis-worktree-terminal', terminal);
    };
  }, []);
  if (!summaryItem && !deferQueue) queueMounted.current = true;
  // A deferred queue renders while it is the page on screen; behind a PR or another page only once kept.
  const queueRendered = queueMounted.current || (!summaryItem && !(deferQueue && hidden));
  // A deferred tab builds no sidebar while it is in the background either (#355); once shown or kept, it does.
  const tabShown = useTitlebarActive();
  const sidebarRendered = !deferQueue || queueMounted.current || tabShown;
  // The reader acting in the queue keeps it, whatever way they came to it: its rows, search and scroll survive.
  const keepQueue = () => { queueMounted.current = true; };
  // A PR, a stack or a worktree is on screen; the sidebar stays beside it (lib/sidebar-layout.ts).
  const subjectOpen = !!summaryItem || !!worktree;
  // A worktree is the page: Local work is the current destination, not the list it was opened from.
  const worktreeShown = !!worktree && !summaryItem;
  /** A sidebar destination chosen on a subject goes there directly. The reader chose the queue, so it is kept (#355). */
  const leaveSubject = () => {
    keepQueue();
    // As Back does: the next PR opens on its Summary, and a pending PR step is dropped.
    summaryNavigation.current++;
    setOverviewTab('summary');
    closeSubject();
  };
  // Saved tabs and navigation history store the opened item, so they restore the fresh state as well.
  useEffect(() => {
    if (!openedItem) return;
    const next = itemWithLifecycle(openedItem, url => freshPr(statuses[url]));
    if (next !== openedItem) setOpenedItem(next);
  }, [openedItem, statuses]);
  const appliedExplanation = useRef<ExplanationDestination | undefined>(undefined);
  useEffect(() => {
    if (!explanationDestination || appliedExplanation.current === explanationDestination) return;
    appliedExplanation.current = explanationDestination;
    const item = explanationItem(explanationDestination.review);
    setOpenedItem(item);
    setSelected(item.subject.id);
    setOverviewTab('explanation');
  }, [explanationDestination]);
  const statusSubject = auth?.authenticated ? summaryItem?.subject ?? selectedItem?.subject : undefined;
  // Switching to a PR tab reads it again, at most every 30 s. Returning to Gnosis is main's wake (30 s floor).
  useFocusRefresh(summaryItem?.subject.members.slice(0, 10).map(member => member.url));
  const briefingSelection = prefs ? briefingModel(prefs) : undefined;
  const briefingModelLabel = briefingSelection
    ? `${PROVIDERS[briefingSelection.provider].label} · ${PROVIDERS[briefingSelection.provider].models.find((m) => m.id === briefingSelection.model)?.label ?? briefingSelection.model}`
    : '';

  // The store reads and dedupes; this adds the pending-filter save, the spinner and errors.
  const refresh = useCallback(async (force = false, cachedOnly = false): Promise<void> => {
    if (force) setRefreshing(true);
    try {
      // A failed filter save leaves local edits pending. An explicit retry saves them before reloading.
      if (force && pendingFilters.current) {
        const pending = pendingFilters.current;
        const version = filterVersion.current;
        filterSaves.current++;
        try {
          await enqueueWrite(() => window.electronAPI.workbenchSetFilters(pending));
        } finally {
          filterSaves.current--;
        }
        if (version === filterVersion.current) { pendingFilters.current = null; filterSaveFailed.current = false; releaseFilters(); }
      }
      await workbenchStore.refresh({ discover: !cachedOnly, force });
      if (alive.current) setQueueFailed(false);
    } catch (e) {
      if (alive.current) {
        setError(String(e));
        setQueueFailed(true);
      }
    } finally {
      if (alive.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);
  const forceRefresh = useCallback(() => void refresh(true), [refresh]);
  const syncStatus = queue.sync?.status, syncCheckedAt = queue.sync?.checkedAt, syncRetryAt = queue.sync?.retryAt;
  useEffect(() => {
    onSyncStatus?.({ sync: syncStatus && { status: syncStatus, checkedAt: syncCheckedAt, retryAt: syncRetryAt }, onRefresh: forceRefresh });
  }, [syncStatus, syncCheckedAt, syncRetryAt, forceRefresh, onSyncStatus]);
  useEffect(() => () => onSyncStatus?.(undefined), [onSyncStatus]);
  const initialize = useCallback(async () => {
    if (initializationPending.current) return;
    initializationPending.current = true;
    const resuming = initialized.current;
    if (!resuming) setInitializing(true);
    try {
      // The first page shares the preferences read at startup; revealing a kept page reads them again.
      const [a, p] = await Promise.all([window.electronAPI.getAuthState(), resuming ? window.electronAPI.loadPreferences() : initialPreferences()]);
      if (!alive.current) return;
      // Revealing a kept page initializes again; unchanged values keep their identity.
      setAuth(previous => previous?.authenticated === a.authenticated && previous.login === a.login ? previous : a);
      onAccount?.(a.authenticated ? a.login ?? 'local' : 'local');
      setPrefs(previous => previous && JSON.stringify(previous) === JSON.stringify(p) ? previous : p);
      // A fresh workspace starts at the review entry points. Keep explicit destinations and restored tabs.
      if (!resuming && !p.firstRunSeen && !a.authenticated && !navigationRestoration && !commandDestination) {
        setTool(current => current === 'overview' ? null : current);
      }
      if (p.codeFont) applyCodeFont(p.codeFont);
      applyTheme(p.theme);
      initialized.current = true;
      setInitializationFailed(false);
      setError('');
      void refresh(false, resuming);
    } catch (e) {
      if (alive.current) {
        setError(`Could not load your account and settings. ${e instanceof Error ? e.message : String(e)}`);
        setInitializationFailed(true);
        setLoading(false);
      }
    } finally {
      initializationPending.current = false;
      if (alive.current) setInitializing(false);
    }
  }, [refresh, onAccount]);
  useEffect(() => {
    alive.current = true;
    void initialize();
    const poll = () => { if (initialized.current && document.visibilityState !== 'hidden') void refresh(); };
    // The shared store applies pushed changes. Without pushes, poll GitHub discovery instead.
    const pushes = window.electronAPI.githubSyncVersion === 1 && !!window.electronAPI.onWorkbenchChanged;
    const timer = pushes ? undefined : setInterval(poll, 4000);
    document.addEventListener('visibilitychange', poll);
    const afterPrAction = () => { void refresh(); setStatusAttempt(n => n + 1); };
    window.addEventListener('gnosis-pr-action-completed', afterPrAction);
    return () => {
      alive.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('gnosis-pr-action-completed', afterPrAction);
    };
  }, [refresh, initialize]);
  // Browser checks: the queue has not settled while a filter save is scheduled or on its way, since saving reads it
  // again, or while edits wait for their save to be scheduled (a restored location sets them before its effect runs).
  // A save that failed keeps its edits for a retry but is no longer on its way.
  const signedIn = useRef(false);
  signedIn.current = !!auth?.authenticated;
  useEffect(() => registerSettled('workbench-store', () => {
    if (filterSaves.current) return 'a filter save is on its way';
    if (pendingFilters.current && signedIn.current && !filterSaveFailed.current) return 'filter edits wait for their save';
    return true;
  }), []);
  useEffect(() => {
    if (!pendingFilters.current) return;
    // Nothing saves edits while signed out: let other tabs' reads apply instead of holding them.
    if (!auth?.authenticated) {
      releaseFilters();
      return;
    }
    filterSaveFailed.current = false;
    const version = filterVersion.current;
    filterSaves.current++;
    let fired = false;
    const timer = setTimeout(() => {
      fired = true;
      const next = pendingFilters.current;
      if (!next) {
        filterSaves.current--;
        return;
      }
      void enqueueWrite(() => window.electronAPI.workbenchSetFilters(next))
        .finally(() => {
          filterSaves.current--;
        })
        .then((result) => {
          if (version !== filterVersion.current) return;
          pendingFilters.current = null;
          releaseFilters();
          if (alive.current) workbenchStore.apply(result);
        })
        .catch((e: unknown) => {
          // Keep the edits pending for an explicit retry, but let other tabs keep updating.
          if (version === filterVersion.current) {
            filterSaveFailed.current = true;
            releaseFilters();
          }
          if (alive.current) setError(`Could not save queue filters: ${String(e)}`);
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      if (!fired) filterSaves.current--;
    };
  }, [filters, auth?.authenticated]);
  // Unmounted or hidden by <Activity> (which cancels the debounced save above): write the edits now, and release their
  // hold once written. This page's settled check is gone; the store's own check covers the read the release starts.
  useEffect(
    () => () => flushPendingFilters(pendingFilters, filterHold, (pending) => enqueueWrite(() => window.electronAPI.workbenchSetFilters(pending))),
    []
  );
  // Holding an arrow key must not write storage on every row; write once the selection settles.
  const unsavedSelection = useRef<string | null>(null);
  const saveSelection = useCallback(() => {
    const value = unsavedSelection.current;
    unsavedSelection.current = null;
    try {
      if (value) localStorage.setItem('gnosis-queue-selection', value);
    } catch { /* Remembering selection is optional; keep the queue usable if storage is unavailable. */ }
  }, []);
  useEffect(() => {
    if (!selected) return;
    unsavedSelection.current = selected;
    const timer = setTimeout(saveSelection, 300);
    return () => clearTimeout(timer);
  }, [selected, saveSelection]);
  useEffect(() => {
    window.addEventListener('pagehide', saveSelection);
    return () => { window.removeEventListener('pagehide', saveSelection); saveSelection(); };
  }, [saveSelection]);
  useEffect(() => {
    let cancelled = false;
    const cacheKey = (url: string, sha: string) => `${auth?.login}:${url}@${sha}`;
    setStatuses(
      Object.fromEntries(
        (statusSubject?.members ?? []).flatMap((m) => {
          const saved = cachedStatuses.current.get(cacheKey(m.url, m.headSha));
          return saved ? [[m.url, saved]] : [];
        })
      )
    );
    setStatusErrors({});
    if (!statusSubject) {
      setStatusRefreshing(false);
      return;
    }
    let force = lastStatusAttempt.current !== statusAttempt;
    let refreshingStatus = false;
    let refreshAgain = false;
    let opened = true;
    lastStatusAttempt.current = statusAttempt;
    const refreshStatuses = () => {
      if (statusSubject && refreshingStatus) refreshAgain = true;
      else if (statusSubject && document.visibilityState !== 'hidden') {
        refreshingStatus = true;
        if (force || !statusSubject.members.every(member => cachedStatuses.current.has(cacheKey(member.url, member.headSha)))) setStatusRefreshing(true);
        const refreshNow = force;
        const firstRead = opened;
        force = false;
        opened = false;
        // Show the saved status for this head revision while GitHub is read again.
        if (firstRead && window.electronAPI.githubSyncVersion === 1)
          for (const m of statusSubject.members) {
            if (cachedStatuses.current.has(cacheKey(m.url, m.headSha))) continue;
            void window.electronAPI.getPrStatus(m.url, false, { cachedOnly: true, headSha: m.headSha })
              .then(status => {
                if (!cancelled && status) setStatuses(previous => ({ ...previous, [m.url]: mergePrStatus(previous[m.url], status) }));
              })
              .catch(() => { /* A missing saved copy just means waiting for GitHub. */ });
          }
        void Promise.allSettled(
          statusSubject.members.map(async (m) => ({
            url: m.url,
            status: await (firstRead
              ? window.electronAPI.getPrStatus(m.url, refreshNow, { opened: true, headSha: m.headSha })
              : window.electronAPI.getPrStatus(m.url, refreshNow)),
          }))
        ).then((results) => {
          refreshingStatus = false;
          // Main read the PR again while this read was in flight: show what it read.
          if (refreshAgain && !cancelled) queueMicrotask(() => { refreshAgain = false; refreshStatuses(); });
          if (!cancelled) {
            setStatusRefreshing(false);
            results.forEach((r, i) => {
              if (r.status !== 'fulfilled') return;
              const m = statusSubject.members[i];
              // Saved under the head the status describes: after a push, the opened copy moves to that head and finds it.
              if (!r.value.status.stale) cachedStatuses.current.set(cacheKey(m.url, r.value.status.headSha ?? m.headSha), r.value.status);
              if (auth?.login && r.value.status.signals) publishQueueSignals(auth.login, [r.value.status.signals]);
            });
            setStatusErrors(
              Object.fromEntries(
                results.flatMap((r, i) =>
                  r.status === 'rejected' ? [[statusSubject.members[i].url, String(r.reason)]] : []
                )
              )
            );
            setStatuses((previous) => ({
              ...previous,
              ...Object.fromEntries(
                results.flatMap((r) => (r.status === 'fulfilled' ? [[r.value.url, mergePrStatus(previous[r.value.url], r.value.status)]] : []))
              ),
            }));
          }
        });
      }
    };
    refreshStatuses();
    const stopMetadata = statusSubject && watchGitHub({ kind: 'metadata', priority: 'active', targets: statusSubject.members.map(member => ({ url: member.url })) }, update => {
      // The pushed PR applies at once, also to a tab outside the queue; the status read then follows its head.
      if (update.kind === 'metadata')
        setStatuses(previous => {
          const status = previous[update.url];
          return status ? { ...previous, [update.url]: mergePrStatus(status, { ...status, metadata: update.value, lifecycle: lifecycleOf(update.value) }) } : previous;
        });
      refreshStatuses();
    });
    const timer = stopMetadata ? undefined : setInterval(refreshStatuses, 120000);
    // Main read the PR again after a write, from this window or another, including the menu bar panel.
    const stopWrites = statusSubject && window.electronAPI.onGitHubWriteRefreshed?.(event => {
      if (event.urls.some(url => statusSubject.members.some(member => member.url === url))) refreshStatuses();
    });
    // A new head seen by any read, in any window: the shown status belongs to the old head.
    const stopHeads = statusSubject && window.electronAPI.onPrHeadChanged?.(change => {
      if (statusSubject.members.some(member => member.url === change.url)) refreshStatuses();
    });
    document.addEventListener('visibilitychange', refreshStatuses);
    let refreshingSignals = false;
    const refreshSignals = async () => {
      if (!statusSubject || refreshingSignals || document.visibilityState === 'hidden') return;
      refreshingSignals = true;
      try {
        for (let i = 0; i < statusSubject.members.length && !cancelled; i += 25) {
          const values = await window.electronAPI.getQueueSignals(
            statusSubject.members.slice(i, i + 25).map(m => ({ url: m.url, headSha: m.headSha })), { active: true });
          // Cleanup can run while the IPC request above is pending.
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
          if (cancelled) return;
          if (auth?.login) publishQueueSignals(auth.login, values);
          setStatuses(previous => {
            const next = { ...previous };
            for (const signals of values) {
              const status = next[signals.url];
              if (status) next[signals.url] = { ...status, signals, ciConclusion: signals.checks.state };
            }
            return next;
          });
        }
      } catch { /* Keep the last checked status; the shared client owns backoff. */ }
      finally { refreshingSignals = false; }
    };
    const stopSignals = statusSubject && watchGitHub({ kind: 'signals', priority: 'active', targets: statusSubject.members.map(member => ({ url: member.url, headSha: member.headSha })) }, update => {
      if (update.kind !== 'signals' || !auth?.login) return;
      const signals = update.value;
      publishQueueSignals(auth.login, [signals]);
      setStatuses(previous => {
        const status = previous[signals.url];
        return status ? { ...previous, [signals.url]: mergePrStatus(status, { ...status, signals, ciConclusion: signals.checks.state }) } : previous;
      });
    });
    const stopChecks = statusSubject && watchGitHub({ kind: 'checks', priority: 'active', targets: statusSubject.members.map(member => ({ url: member.url, headSha: member.headSha })) }, update => {
      if (update.kind !== 'checks') return;
      setStatuses(previous => {
        const status = previous[update.url];
        return status ? { ...previous, [update.url]: mergePrStatus(status, { ...status, checkSnapshot: update.value, ciChecks: update.value.checks, ciError: undefined }) } : previous;
      });
    });
    const signalTimer = stopSignals ? undefined : setInterval(() => void refreshSignals(), 30000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      clearInterval(signalTimer);
      if (stopMetadata) stopMetadata();
      if (stopSignals) stopSignals();
      if (stopChecks) stopChecks();
      if (typeof stopWrites === 'function') stopWrites();
      if (typeof stopHeads === 'function') stopHeads();
      document.removeEventListener('visibilitychange', refreshStatuses);
    };
  }, [
    selected,
    auth?.login,
    statusSubject?.id,
    statusSubject?.members.map((m) => `${m.url}@${m.headSha}`).join(','),
    statusAttempt,
  ]);
  const fallbackReview =
    selectedItem?.review?.status === 'completed' && selectedItem.briefing?.status !== 'ready'
      ? selectedItem.review
      : undefined;
  useEffect(() => {
    let cancelled = false;
    setSavedSummary(null);
    if (fallbackReview) {
      void window.electronAPI
        .loadReview(fallbackReview.id)
        .then((review) => {
          if (!cancelled)
            setSavedSummary({ id: fallbackReview.id, summary: review.summary, focus: review.riskRationale });
        })
        .catch(() => {
          /* The indexed excerpt remains available if the saved file cannot be read. */
        });
    }
    return () => {
      cancelled = true;
    };
  }, [fallbackReview?.id, fallbackReview?.savedAt]);
  const selectionFilterKey = useMemo(() => JSON.stringify({ ...filters, sort: undefined }), [filters]);
  const lastSelectionScroll = useRef<string | undefined>(undefined);
  useEffect(() => {
    const key = JSON.stringify([selected, loading, section, selectionFilterKey]);
    if (lastSelectionScroll.current === key) return;
    lastSelectionScroll.current = key;
    rowButtons.current.get(selected ?? '')?.scrollIntoView({ block: 'nearest' });
  }, [selected, loading, section, selectionFilterKey]);
  useEffect(() => {
    const listener = (event: Event) => { setPrefs((event as CustomEvent<Preferences>).detail); void refresh(); };
    window.addEventListener('gnosis-preferences-changed', listener);
    return () => window.removeEventListener('gnosis-preferences-changed', listener);
  }, [refresh]);
  const savePrefs = async (next: Preferences) => {
    await window.electronAPI.savePreferences(next);
    preferencesUpdated(next);
    setPrefs(next);
    void refresh();
  };
  const [themePending, setThemePending] = useState(false);
  const switchTheme = async () => {
    if (themePending || !prefs) return;
    setThemePending(true);
    const theme = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
    try {
      const current = await window.electronAPI.loadPreferences();
      await savePrefs({ ...current, theme });
      applyTheme(theme);
    } catch {
      setError('Could not save your theme. Try again in Settings.');
    } finally {
      setThemePending(false);
    }
  };
  const [explanationSetup, setExplanationSetup] = useState<{
    requests: GenerateReviewRequest[];
    resolve: (started: boolean) => void;
    /** The option the dialog focuses when it opens: "Change" on an explanation's shape line. */
    focus?: ExplanationSetupFocus;
  }>();
  const setupOpen = useRef(false);
  const setupResolver = useRef<((started: boolean) => void) | undefined>(undefined);
  useEffect(() => () => setupResolver.current?.(false), []);
  const explanationRequest = (
    target: string,
    subject?: ReviewSubject,
    localTools?: boolean,
    standalone = false,
    restore = true,
  ): GenerateReviewRequest | undefined => {
    if (!prefs) return;
    const previous = restore
      ? visibleHistory.find((entry) =>
          subject
            ? entry.snapshot?.subject.id === subject.id ||
              (!entry.snapshot && subject.members.length === 1 && entry.prUrl === target)
            : entry.prUrl === target,
        )
      : undefined;
    return {
      prUrl: target,
      subjectId: subject?.id,
      standalone,
      provider: prefs.provider,
      model: prefs.model,
      instructions: prefs.instructions,
      thinking: prefs.thinking,
      effort: prefs.effort,
      smartImports: prefs.smartImports,
      reviewSuggestions: prefs.reviewSuggestions,
      webResearch: prefs.enableWebResearch,
      claudeContext: prefs.claudeContext,
      localTools,
      previousReviewId: restore && target === prefillPrUrl && prefillReviewId ? prefillReviewId : previous?.id,
    };
  };
  const configureExplanations = (requests: GenerateReviewRequest[], focus?: ExplanationSetupFocus): Promise<boolean> => {
    if (!requests.length || setupOpen.current) return Promise.resolve(false);
    setupOpen.current = true;
    return new Promise((resolve) => {
      setupResolver.current = resolve;
      setExplanationSetup({ requests, resolve, focus });
    });
  };
  const startRequest = (
    target: string,
    subject?: ReviewSubject,
    localTools?: boolean,
    standalone = false,
    previousReviewId?: string,
  ) => {
    const request = explanationRequest(target, subject, localTools, standalone);
    if (request && previousReviewId) request.previousReviewId = previousReviewId;
    return request;
  };
  const start = (...args: [...Parameters<typeof startRequest>, focus?: ExplanationStartFocus]) => {
    const [target, subject, localTools, standalone, previousReviewId, focus] = args;
    const request = startRequest(target, subject, localTools, standalone, previousReviewId);
    // Refresh after a push keeps the sections whose code did not change (lib/explanation-reuse.ts); Regenerate never does.
    if (request && focus === 'update' && request.previousReviewId) request.reuseSections = true;
    return request ? configureExplanations([request], focus === 'update' ? undefined : focus) : Promise.resolve(false);
  };

  /** `inline`: the empty tab's form shows a failure itself, so the page keeps no error for it. */
  const runExplanation = async (request: GenerateReviewRequest, inline = false) => {
    const target = request.prUrl;
    if (!prefs) throw new Error('Settings are still loading. Try again.');
    const requestKey = request.subjectId ?? target;
    if (startingReviews.current.has(requestKey)) throw new Error('An explanation is already starting for this PR.');
    startingReviews.current.add(requestKey);
    setError('');
    setSummaryErrors((previous) => ({ ...previous, [requestKey]: '' }));
    setPendingStarts((previous) => new Set(previous).add(requestKey));
    try {
      // The explanation's own provider (#573) when it chose one; never another provider in its place.
      const { provider } = explanationModel(request.explanationOptions ?? {}, request);
      const cli = await window.electronAPI.checkCliInstalled(provider);
      if (!cli.installed)
        throw new Error(`${PROVIDERS[provider].label} was not found. Open Settings → Integrations for AI setup.`);
      const result = await window.electronAPI.startReview(request);
      if (openedItem) setRequestedReviews((previous) => ({ ...previous, [requestKey]: result.reviewId }));
      if (!prefs.firstRunSeen || showGettingStarted) void dismissGettingStarted();
      setShowUrl(false);
      setUrlError('');
      setUrl('');
      await refresh();
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (inline) throw e;
      if (openedItem?.subject.id === requestKey) setSummaryErrors((previous) => ({ ...previous, [requestKey]: message }));
      else setError(message);
      throw e;
    } finally {
      startingReviews.current.delete(requestKey);
      setPendingStarts((previous) => {
        const next = new Set(previous);
        next.delete(requestKey);
        return next;
      });
    }
  };
  const restoredSetup = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!prefillReviewId || !prefillPrUrl || !prefs || loading || setupOpen.current) return;
    const key = `${prefillReviewId}:${prefillPrUrl}`;
    if (restoredSetup.current === key) return;
    restoredSetup.current = key;
    const previous = visibleHistory.find(entry => entry.id === prefillReviewId);
    const subject = previous?.snapshot?.subject;
    setShowUrl(false);
    void start(prefillPrUrl, subject, undefined, subject?.scope === 'single', prefillReviewId, prefillFocus);
  }, [prefillReviewId, prefillPrUrl, prefs, loading, visibleHistory]);
  const open = async (entry: ReviewHistoryEntry, slideId?: string) => {
    try {
      await window.electronAPI.markReviewRead(entry.id);
      onReviewReady(await window.electronAPI.loadReview(entry.id), slideId);
    } catch (e) {
      setError(String(e));
    }
  };
  const syncAuth = async () => {
    const nextAuth = await window.electronAPI.getAuthState();
    setAuth(nextAuth);
    const resumeSetup = nextAuth.authenticated && onboarding.open;
    if (resumeSetup && onboarding.state.draft) {
      await window.electronAPI.saveOnboarding({ ...onboarding.state, paused: false, completed: false }, nextAuth.login);
    }
    // Account changes remount the workspace. Carry only the public URL and tab across
    // sign-in so metadata is reloaded under the new account, without copying cached data.
    const resumeUrl = !auth?.authenticated && nextAuth.authenticated
      ? summaryItem?.subject.members[0]?.url ?? (urlError ? pullRequestLink(url)?.url : undefined)
      : undefined;
    onAccount?.(nextAuth.authenticated ? nextAuth.login ?? 'local' : 'local',
      resumeSetup ? { kind: 'home', onboarding: 'setup' }
        : resumeUrl ? { kind: 'home', url: resumeUrl, open: { tab: summaryItem ? overviewTab : 'summary', nonce: Date.now() } }
          : undefined);
    setUrlError('');
    if (nextAuth.authenticated) {
      const current = await window.electronAPI.loadPreferences();
      await savePrefs({ ...current, guestMode: false });
    }
    setAuthOpen(false);
    setError('');
    void refresh(true);
  };
  const queueItems = useMemo(() => filters.starredOnly ? (queue.starredItems ?? []) : queue.items, [filters.starredOnly, queue.items, queue.starredItems]);
  // The merge filter needs status for every candidate PR. Off, candidates are empty and nothing loads or subscribes.
  const mergeCandidates = useMemo(() => mergeFilterCandidates(queueItems, matchFilters, clock, login), [queueItems, matchFilters, clock, login]);
  const { states: mergeStates, phase: mergePhase } = useMergeFilter(auth?.login ?? null, mergeCandidates, filters.merge === 'conflicts');
  const matchingCount = selectedItem?.subject.kind === 'stack'
    ? matchingStackMembers(selectedItem, matchFilters, auth?.login, undefined, mergeStates).length : undefined;
  const mergeUnsettled = useMemo(() => countUnsettled(mergeCandidates, mergeStates), [mergeCandidates, mergeStates]);
  const { responseMembers, responseIncomplete } = useMemo(() => {
    const candidates = filters.involvement === 'response' ? queueItems.flatMap(item => item.subject.members
      .filter(member => member.state === 'open' && !member.merged && matchesQueueFilters({ ...item, subject: { ...item.subject, members: [member] } }, { ...matchFilters, involvement: 'authored' }, clock, login, mergeStates))
      .map(member => ({ member, response: item.responses?.[member.url] }))) : [];
    return { responseMembers: candidates.map(candidate => candidate.member), responseIncomplete: candidates.filter(candidate => !candidate.response?.complete).length };
  }, [queueItems, filters.involvement, matchFilters, clock, login, mergeStates]);
  const refreshResponseQueue = useCallback(() => { void refresh(false, true); }, [refresh]);
  const openedId = openedItem?.subject.id;
  const items = useMemo(() => queueItems.filter((item) => matchesQueueFilters(item,
    matchFilters.readStatus !== 'all' && openedId === item.subject.id ? { ...matchFilters, readStatus: 'all' } : matchFilters,
    clock, login, mergeStates)), [queueItems, matchFilters, openedId, login, clock, mergeStates]);
  const itemIds = useMemo(() => new Set(items.map(item => item.subject.id)), [items]);
  // Counts use the loaded snapshot only. Without a briefing filter, the visible entries are the scope.
  const briefingCounts = useMemo(() => matchFilters.briefing === 'all' ? tallyBriefings(items) : countBriefings(queueItems, matchFilters, clock, login, mergeStates),
    [items, queueItems, matchFilters, clock, login, mergeStates]);
  const latestFilterUpdate = useRef(updateFilters);
  latestFilterUpdate.current = updateFilters;
  const chooseBriefing = useCallback((briefing: QueueFilters['briefing']) => latestFilterUpdate.current({ briefing }), []);
  const latestOpenSettings = useRef<() => void>(() => {});
  const openBriefingSettings = useCallback(() => latestOpenSettings.current(), []);
  const briefingBudget = useMemo<BriefingBudgetSummary>(() => ({
    automatic: !prefs || prefs.autoBriefings !== false || Object.values(prefs.repositorySettings ?? {}).some(s => s.autoBriefings),
    remaining: queue.remaining,
    limit: queue.briefingBudget?.limit,
    scope: filters.briefingScope,
  }), [prefs, queue.remaining, queue.briefingBudget?.limit, filters.briefingScope]);
  const repos = useMemo(() => [
    ...new Set([...queueItems.flatMap((i) => i.subject.members.map((m) => m.repo)), ...(repo === 'all' ? [] : [repo])]),
  ].sort(), [queueItems, repo]);
  const savedSort = useMemo(() => savedSortOverride ?? normalizePrListSort(prefs?.savedReviewSort, true),
    [savedSortOverride, prefs?.savedReviewSort]);
  const statusSort = (savedView ? savedSort : filters.sort).key === 'status';
  const signalMembers = useMemo(() => statusSort
    ? [...queueItems.flatMap(item => item.subject.members), ...(savedView ? visibleHistory.flatMap(entry => entry.snapshot?.subject.members ?? []) : [])]
    : [], [statusSort, queueItems, savedView, visibleHistory]);
  const sortSignals = useCachedQueueSignals(statusAccount, signalMembers, statusSort);
  const homeRoot = useRef<HTMLDivElement>(null);
  const [savedFilter, setSavedFilter] = useSessionDraft<SavedFilter>('saved-filter', 'All');
  const [savedRepo, setSavedRepo] = useSessionDraft('saved-repo', 'all');
  const [previewEnabled, setPreviewEnabled] = useSessionDraft('saved-preview', true);
  const [previewId, setPreviewId] = useSessionDraft<string | undefined>('saved-version', undefined);
  const [focusSaved, setFocusSaved] = useState<{ id: string }>();
  const [showNarrowPreview, setShowNarrowPreview] = useState(false);
  const [narrowSaved, setNarrowSaved] = useState(false);
  useLayoutEffect(() => {
    const content = savedView && queueScrollElement?.parentElement;
    if (!content) return;
    const measure = () => setNarrowSaved(content.clientWidth < 780);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [savedView, queueScrollElement]);
  const savedGroups = useMemo(() => groupSavedReviews(visibleHistory), [visibleHistory]);
  const readVersion = useSyncExternalStore(subscribeReviewState, () => savedView ? reviewStateVersion() : 0);
  const library = useMemo(() => savedLibrary(savedView ? savedGroups : [], savedView ? allItems : [], starredUrls, openedVersion),
    [savedView, savedGroups, allItems, starredUrls, readVersion]);
  const savedMatches = useMemo(() => matchingSaved(library.rows, savedFilter, savedRepo, savedQuery),
    [library, savedFilter, savedRepo, savedQuery]);
  const savedFiltered = !!savedQuery || savedFilter !== 'All' || savedRepo !== 'all';
  const sortedSaved = useMemo(() => sortSavedReviews(
    [...library.rows.values()].filter(group => savedMatches.has(group.head.id)).map(group => group.head), savedSort, starredUrls, sortSignals),
    [library, savedMatches, savedSort, starredUrls, sortSignals]);
  const saved = useListOrder(sortedSaved, entry => entry.id);
  const savedHead = saved.find(entry => library.rows.get(entry.id)?.versions.some(v => v.id === previewId)) ?? saved[0];
  const savedGroup = savedHead && library.rows.get(savedHead.id);
  const previewEntry = savedGroup?.versions.find(v => v.id === previewId) ?? (savedHead && savedMatches.get(savedHead.id));
  const selectSaved = (entry: ReviewHistoryEntry) => {
    if (!previewEnabled && canRead(entry)) { void open(entry); return; }
    if (!previewEnabled) setPreviewEnabled(true);
    setPreviewId(entry.id);
    setShowNarrowPreview(narrowSaved);
  };
  const focusSavedRow = (entry?: ReviewHistoryEntry) => {
    if (!entry) return;
    setPreviewId(savedMatches.get(entry.id)?.id);
    setFocusSaved({ id: entry.id });
  };
  const moveSaved = (delta: number) => {
    if (showNarrowPreview && narrowSaved) return false;
    focusSavedRow(saved[Math.max(0, Math.min(saved.length - 1, saved.indexOf(savedHead) + delta))]);
  };
  const resetSaved = () => {
    setSavedQuery('');
    setSavedFilter('All');
    setSavedRepo('all');
    setPreviewId(undefined);
    setShowNarrowPreview(false);
  };
  useKeyboardShortcuts({
    '/': () => searchInput.current?.focus(),
    ArrowDown: () => moveSaved(1), j: () => moveSaved(1),
    ArrowUp: () => moveSaved(-1), k: () => moveSaved(-1),
    Enter: event => {
      if (!previewEntry || (event.target instanceof Element && event.target.closest('button,a') && !event.target.closest('.saved-row .queue-row-main'))) return false;
      const rowId = event.target instanceof Element ? event.target.closest<HTMLElement>('.saved-row')?.dataset.queueId : undefined;
      const target = rowId && rowId !== savedHead.id ? savedMatches.get(rowId) : previewEntry;
      if (!target) return false;
      if (canRead(target)) void open(target);
      else selectSaved(target);
    },
    Escape: () => {
      if (!showNarrowPreview || !narrowSaved) return false;
      setShowNarrowPreview(false);
      if (savedHead) setFocusSaved({ id: savedHead.id });
    },
  }, { scope: homeRoot, enabled: savedView && !hidden && !tool && !subjectOpen && !settings && !reviewTask && !authOpen && !onboarding.open && !onboarding.tourOpen });
  const sortedItems = useMemo(() => sortQueueItems(items, filters.sort, sortSignals), [items, filters.sort, sortSignals]);
  // Group by: memoized on the sorted list, so a render that changes neither builds nothing.
  const groupViewKey = activeQueueView ? `view:${activeQueueView.id}` : `section:${section}`;
  const collapsedSet = useMemo(() => new Set(collapsedGroups[groupViewKey] ?? []), [collapsedGroups, groupViewKey]);
  // Group by Action reads the Overview's lanes here, not from the Overview: a hidden Overview runs no effects, so its
  // status watch would stop. With another grouping, no items go in and nothing is built or watched.
  const actionModel = useOverview({
    items: filters.groupBy === 'action' && section !== 'saved' ? queue.items : NO_ITEMS,
    login: auth?.authenticated ? auth.login : null,
    scope: auth?.authenticated ? statusAccount : null,
    live: filters.groupBy === 'action' && section !== 'saved' && !tool && !summaryItem,
    visible: false,
    ready: !loading,
    teamRequests: !!prefs && notificationSettings(prefs).events['team-review-requested'],
    excluded: mutedUrls,
  });
  const actionGroups = useMemo(() => overviewActionGroups(actionModel), [actionModel]);
  const queueGrouping = useMemo(() => section === 'saved' ? undefined : groupQueueItems(sortedItems, filters.groupBy, { actionGroups, collapsed: collapsedSet }),
    [section, sortedItems, filters.groupBy, actionGroups, collapsedSet]);
  const toggleGroup = useCallback((key: string) => setCollapsedGroups(current => persistCollapsedGroups(toggleCollapsedGroup(current, groupViewKey, key))), [groupViewKey]);
  // While the pointer rests on the queue, sync does not move its rows (#549): order, groups and headings apply when it
  // leaves. What the reader changes (sort, filters, grouping, collapsed groups, the view, their own stars) applies at once.
  const [pointerInQueue, setPointerInQueue] = useState(false);
  const orderScope = useMemo(() => JSON.stringify([section, activeQueueView?.id, filters, collapsedGroups[groupViewKey], readerStars]),
    [section, activeQueueView?.id, filters, collapsedGroups, groupViewKey, readerStars]);
  const queueLayout = useHeldQueueLayout(sortedItems, queueGrouping, filters.sort.starredFirst, pointerInQueue, orderScope);
  const orderedItems = queueLayout.items;
  const suggestedReview = onboarding.offerTour && auth?.authenticated && !prefs?.guestMode && !savedView && !queueFailed
    ? orderedItems.find(item => item.attention === 'requested') ?? orderedItems[0]
    : undefined;
  const orderedIds = useMemo(() => orderedItems.map(item => item.subject.id), [orderedItems]);
  // Switching to a view reads its first screenful again; resting on one in the sidebar prepares it (#saved-view-sync).
  const shownUrls = useMemo(() => orderedItems.flatMap(item => item.subject.members.map(member => member.url)).slice(0, 15), [orderedItems]);
  const onViewIntent = useViewSync({ login: auth?.authenticated ? auth.login : null, queue, filters, shownUrls, ready: !loading && !initializing && !viewBusy,
    shownKey: savedView ? 'saved' : tool ?? (activeQueueView ? `view:${activeQueueView.id}` : `section:${section}`) });
  const selectionScope = useMemo(() => JSON.stringify([auth?.login, section, tool, openedId, filters, queue.savedViews?.activeId]),
    [auth?.login, section, tool, openedId, filters, queue.savedViews?.activeId]);
  const selection = useEntrySelection(orderedIds, selectionScope, selected);
  const selectionSignature = [...selection.keys].join('\n');
  const selectedItems = useMemo(() => orderedItems.filter(item => selection.keys.has(item.subject.id)),
    // The selection hook returns a new Set every render; its content is the signature.
    [orderedItems, selectionSignature]);
  const multiple = selectedItems.length > 1;
  const [batchBusy, setBatchBusy] = useState(false);
  const batchRunning = useRef(false);
  useListScrollAnchor(section === 'saved' ? queueScrollElement : null, saved.map(entry => entry.id));
  const changeSort = (sort: PrListSort) => {
    if (section !== 'saved') { updateFilters({ sort }); return; }
    setSavedSortOverride(sort);
    void enqueueWrite(async () => {
      const current = await window.electronAPI.loadPreferences();
      await window.electronAPI.savePreferences({ ...current, savedReviewSort: sort });
      setPrefs(previous => previous ? { ...previous, savedReviewSort: sort } : previous);
    }).catch(() => setError('Could not save the sort order. Choose it again to retry.'));
  };
  // Active and visible PRs, unread work, current view, then the remaining queue. Revision identity
  // prevents routine metadata/CI updates from repeating content downloads.
  const orderedBacklog = useMemo(() => sortQueueItems(queue.items, filters.sort, sortSignals), [queue.items, filters.sort, sortSignals]);
  // Background preparation follows selection and scrolling in a deferred render, so j/k and scrolling do not
  // serialize the whole queue before they paint (#346).
  // Only moving the selection is deferred. The open PR, and a new revision of the subject already chosen, are prepared
  // at once: a deferred copy can lag behind them for as long as other renders keep interrupting it.
  const deferredSubject = useDeferredValue(statusSubject);
  const preloadSubject = statusSubject && (summaryItem || statusSubject.id === deferredSubject?.id) ? statusSubject : deferredSubject;
  const preloadVisibleIds = useDeferredValue(visibleQueueIds);
  const inspectionKey = useMemo(() => {
    const statusSubject = preloadSubject;
    const visible = new Set(preloadVisibleIds);
    const targets = [...(statusSubject?.members ?? []),
      ...orderedItems.flatMap(item => item.subject.members), ...orderedBacklog.flatMap(item => item.subject.members)];
    return JSON.stringify({
      targets: targets.map(member => ({ url: member.url, baseSha: member.baseSha, headSha: member.headSha })),
      intent: {
        active: statusSubject?.members.map(member => member.url) ?? [],
        visible: orderedItems.filter(item => visible.has(item.subject.id)).flatMap(item => item.subject.members.map(member => member.url)),
        unread: [...new Set([...orderedItems, ...orderedBacklog].flatMap(item => item.unreadUrls ?? []))],
        view: orderedItems.flatMap(item => item.subject.members.map(member => member.url)),
      },
      rows: [...new Map([...(statusSubject ? [statusSubject] : []), ...[...orderedItems, ...orderedBacklog].map(item => item.subject)]
        .map(subject => [subject.id, { id: subject.id, members: subject.members.map(({ url, headSha, baseSha, updatedAt }) => ({ url, headSha, baseSha, updatedAt })) }])).values()],
    });
  }, [preloadSubject, orderedItems, orderedBacklog, preloadVisibleIds]);
  // Status, checks and discussions are saved ahead of opening. Hover and focus intent lives in a ref, so it never re-renders.
  const openIntent = useRef<{ rows: Map<string, { url: string; headSha: string; baseSha: string; updatedAt: string }[]>; intent: RowIntent } | null>(null);
  // Stable, so the memoized queue list does not re-render for hover wiring.
  const onQueueIntent = useCallback((id: string | null) => { if (id) openIntent.current?.intent.enter(id); else openIntent.current?.intent.leave(); }, []);
  // The browser checks hover a row once a hover would count (the list has been still long enough after a scroll), and
  // wait for a rest on a row to fire or be dropped rather than sleeping past its 150 ms: no rest is being timed.
  useEffect(() => registerSettled('queue-row-intent', () => openIntent.current?.intent.settled() ?? 'no row intent yet'), []);
  // Settings › Preloading › "Prepare the top of the queue". Off: only the open PR is prepared in the background.
  const prepareQueue = useSyncExternalStore(onPreloadSettings, () => currentPreloadSettings().prepareQueue);
  useEffect(() => {
    if (!auth) return;
    const preload = () => {
      const { targets, intent, rows } = JSON.parse(inspectionKey) as { targets: Parameters<typeof inspectionData.setTargets>[1]; intent: Parameters<typeof inspectionData.setTargets>[2]; rows: Parameters<typeof openRows>[0] };
      const active = new Set(intent?.active ?? []);
      inspectionData.setTargets(auth.authenticated ? auth.login : null,
        prepareQueue ? targets : targets.filter(target => active.has(target.url)), prepareQueue ? intent : { active: [...active] });
      setPredictionAccount(auth.authenticated ? auth.login : null);
      const open = openRows(rows, intent ?? {});
      window.electronAPI.prOpenPreload?.(auth.authenticated && prepareQueue ? open.targets.slice(0, 200) : []);
      const subjects = new Map(rows.map(row => [row.id, row.members]));
      // A row the pointer or focus rests on is a predicted PR open: main prepares its status, checks and threads, and
      // the predictor its inventories and first file. Settings › Preloading › "Preload likely next pages" covers it.
      openIntent.current ??= { rows: subjects, intent: createRowIntent({
        fire: id => {
          const members = openIntent.current?.rows.get(id) ?? [];
          if (workbenchStore.getStatus().saved) return;
          const prediction = openPrediction(id, members);
          if (prediction) predictor.intent('queue-row', prediction);
        },
        clear: () => predictor.intent('queue-row', null),
      }) };
      openIntent.current.rows = subjects;
    };
    preload();
    document.addEventListener('visibilitychange', preload);
    return () => document.removeEventListener('visibilitychange', preload);
  }, [auth?.authenticated, auth?.login, inspectionKey, prepareQueue]);

  const originName = overviewOpen ? 'Overview' : triageOpen ? 'Triage' : savedView ? 'Saved reviews' : activeQueueView?.name ??
    ({ saved: 'Saved reviews', all: 'Review queue', starred: 'Starred', requested: 'To review', updated: 'Changed since explanation', stacks: 'Stacks', other: 'Other', response: 'To reply' }[section]);
  // Every PR the workbench knows, so an open worktree finds its branch's open PR and that PR's base.
  const knownPrs = useMemo(
    () => (worktree ? [...queue.items, ...(queue.starredItems ?? [])].flatMap((item) => item.subject.members).concat((queue.stacks ?? []).flatMap((subject) => subject.members)) : []),
    [worktree, queue.items, queue.starredItems, queue.stacks]
  );
  const originSignature = useMemo(() => JSON.stringify({
    name: originName,
    reviews: savedView ? saved.flatMap(head => library.rows.get(head.id)?.versions ?? [])
      .filter(canRead).map(entry => ({ id: entry.id, title: entry.prTitle })) : [],
  }), [originName, savedView, saved, library]);
  useEffect(() => { onReviewOriginChange?.(JSON.parse(originSignature) as { name: string; reviews: { id: string; title: string }[] }); }, [originSignature, onReviewOriginChange]);
  const summaryChoices = useMemo(() => savedView
    ? [...new Map(saved.map(entry => [entry.snapshot?.subject.id ?? entry.prUrl,
      { value: entry.snapshot?.subject.id ?? entry.prUrl, label: entry.prTitle, kind: entry.snapshot?.subject.kind === 'stack' ? 'stack' as const : entry.prUrl.startsWith('local:') ? undefined : 'pr' as const, pr: entry.snapshot?.subject.members[0] ?? { url: entry.prUrl } }])).values()]
    : orderedItems.map(item => ({ value: item.subject.id, kind: item.subject.kind === 'stack' ? 'stack' as const : 'pr' as const, pr: item.subject.members[0], label: item.subject.kind === 'stack'
      ? `Stack · ${item.subject.title}` : `${item.subject.members[0].repo} #${item.subject.members[0].number} · ${item.subject.title}` })), [savedView, saved, orderedItems]);
  const summaryNavigation = useRef(0);
  const restoredNavigation = useRef(0);
  const historyLocation = useRef<HomeLocation | undefined>(undefined);
  const scrollRecord = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(scrollRecord.current), []);
  useLayoutEffect(() => {
    if (initializing || loading || !prefs || viewBusy) return;
    if (navigationRestoration && restoredNavigation.current !== navigationRestoration.nonce) {
      restoredNavigation.current = navigationRestoration.nonce;
      // Back and Forward restore a queue location: an open worktree, not in the history, closes.
      setWorktree(null);
      const next = navigationRestoration.location;
      if (next.account !== (auth?.login ?? 'local')) return;
      summaryNavigation.current++;
      const viewId = queue.savedViews?.views.some(view => view.id === next.viewId) ? next.viewId : null;
      const viewChanged = viewId !== (queue.savedViews?.activeId ?? null);
      setOwnViewId(viewId);
      // Tab/PR history must not leave a pending filter write when filters did not change.
      if (viewChanged || JSON.stringify(filters) !== JSON.stringify(next.filters)) {
        filterVersion.current++;
        filtersLoaded.current = true;
        const restoredFilters = normalizeQueueFilters(next.filters);
        pendingFilters.current = restoredFilters;
        filterSaveFailed.current = false;
        holdForFilters();
        setFilters(restoredFilters);
      }
      const version = filterVersion.current;
      setSavedView(next.savedView);
      setSavedQuery(next.savedQuery ?? '');
      setSavedFilter(next.savedFilter && savedFilters.includes(next.savedFilter) ? next.savedFilter : 'All');
      setSavedRepo(typeof next.savedRepo === 'string' ? next.savedRepo : 'all');
      setPreviewId(next.savedVersion);
      setShowNarrowPreview(false);
      setTool(restoredTool(next, homeDefault ?? homeTabPreference()));
      setOpenedItem(next.item);
      setSelected(next.selected);
      setOverviewTab(next.tab === 'conflicts' ? 'summary' : next.tab);
      setPrScope(next.item && next.localScope ? { subjectId: next.item.subject.id, scope: next.localScope } : undefined);
      queueScrollOffset.current = next.scroll;
      if (queueScrollElement) queueScrollElement.scrollTop = next.scroll;
      // Restore the active saved view through the local store, in the same write queue as filters.
      if (viewChanged) {
        void enqueueWrite(() => window.electronAPI.workbenchViewAction({ type: 'activate', id: viewId }))
          .catch((error: unknown) => { if (version === filterVersion.current) setError(`Could not restore saved view: ${String(error)}`); });
      }
      return;
    }
    const location: HomeLocation = {
      account: auth?.login ?? 'local', filters, savedView, savedQuery,
      ...(savedView ? { savedFilter, savedRepo, savedVersion: previewId } : {}),
      viewId: queue.savedViews?.activeId ?? null, viewName: originName, muted: mutedOpen, snoozed: snoozedOpen, overview: overviewOpen, ...(triageOpen ? { triage: true } : {}), item: openedItem,
      tab: overviewTab, selected, scroll: queueScrollOffset.current,
      ...(openedItem && prScope?.subjectId === openedItem.subject.id && prScope.scope !== 'pr' ? { localScope: prScope.scope } : {}),
    };
    historyLocation.current = location;
    onNavigationChange?.(location, mutedUrls);
  });
  useEffect(() => { summaryNavigation.current++; }, [openedItem?.subject.id, savedView, commandDestination]);
  const summaryIndex = summaryChoices.findIndex(choice => choice.value === (summaryItem?.parentStack?.id ?? summaryItem?.subject.id));
  const selectScope = (id: string) => {
    if (!summaryItem) return;
    const stack = summaryItem.subject.kind === 'stack' ? summaryItem.subject : summaryItem.parentStack;
    if (!stack) return;
    const parent = workspaceItems.find(item => item.subject.id === stack.id) ?? { subject: stack, attention: 'other' as const };
    const member = parent.subject.members.find(member => member.url === id);
    const opened = id === stack.id ? parent : member && focusStackPr(parent, member);
    if (!opened) return;
    setOpenedItem(opened);
    setSelected(stack.id);
    setOverviewTabState((tab) => (tab === 'conflicts' ? 'summary' : tab));
  };
  const selectSummary = async (id: string) => {
    const version = ++summaryNavigation.current;
    setError('');
    if (savedView) {
      const entry = saved.find(entry => (entry.snapshot?.subject.id ?? entry.prUrl) === id);
      if (!entry) return;
      try {
        const review = await window.electronAPI.loadReview(entry.id);
        if (!alive.current || summaryNavigation.current !== version) return;
        if (review.prUrl.startsWith('local:')) { onReviewReady(review); return; }
        setSelected(id);
        setOpenedItem({ ...explanationItem(review), review: entry });
      } catch (e) { if (summaryNavigation.current === version) setError(String(e)); }
    } else {
      const item = orderedItems.find(item => item.subject.id === id);
      if (item) { setSelected(id); setOpenedItem(item); setOverviewTabState((tab) => (tab === 'conflicts' ? 'summary' : tab)); }
    }
  };
  const moveSummary = (direction: number) => {
    const next = summaryChoices[summaryIndex + direction];
    if (summaryIndex >= 0 && summaryIndex + direction >= 0 && summaryIndex + direction < summaryChoices.length) void selectSummary(next.value);
  };
  // The next and previous PR of the open one are prepared while it is open, so j and k show them at once: the next one
  // first, since readers move forward more often. They stay within the predicted budget and pause when unfocused.
  const neighbourOwner = `pr-neighbours:${useId()}`;
  const neighbourPredictions = useMemo((): Prediction[] => {
    // Rows from the copy saved last session may name old heads; main's snapshot names the ones worth reading.
    if (!summaryItem || savedView || !auth?.authenticated || summaryIndex < 0 || storeStatus.saved) return [];
    return ([[1, 0.5], [-1, 0.3]] as const).flatMap(([offset, weight]) => {
      const choice = summaryIndex + offset >= 0 ? summaryChoices.at(summaryIndex + offset) : undefined;
      const item = choice && orderedItems.find(entry => entry.subject.id === choice.value);
      const members = item ? predictableMembers(item.subject.members) : [];
      return item && members.length
        ? [{ destination: { kind: 'pr-open' as const, subjectId: item.subject.id, members, neighbour: true }, weight, strength: 'intent' as const }]
        : [];
    });
  }, [summaryItem, savedView, auth?.authenticated, summaryIndex, summaryChoices, orderedItems, storeStatus.saved]);
  usePredictions(neighbourOwner, neighbourPredictions);
  const openSettings = (next: SettingsSection = 'queue') => {
    if (tabs?.openSettings) {
      tabs.openSettings(next);
      return;
    }
    setSettingsSection(next);
    setSettings(true);
  };
  useSettingsShortcut(() => openSettings());
  latestOpenSettings.current = () => openSettings('queue');
  const dismissGettingStarted = async () => {
    setShowGettingStarted(false);
    try {
      const current = await window.electronAPI.loadPreferences();
      const next = { ...current, firstRunSeen: true, guestMode: auth ? !auth.authenticated : current.guestMode };
      await window.electronAPI.savePreferences(next);
      setPrefs(next);
    } catch {
      setError('Could not save your getting-started preference. Try dismissing it again.');
    }
  };
  const openResponse = (item: QueueItem, intent: ResponseIntent = 'response') => {
    setError(''); setFeedbackRequest({ id: crypto.randomUUID(), subjectId: item.subject.id, intent });
    setOverviewTab('feedback'); setOpenedItem(item);
  };
  const activate = (item: QueueItem) => { if (filters.involvement === 'response') { const member = item.subject.members.find(member => matchingStackMembers(item, matchFilters, auth?.login).includes(member.url) && needsResponse(item.responses?.[member.url])); openResponse(member ? focusStackPr(item, member) : item); } else { setError(''); setFeedbackRequest(undefined); setOpenedItem(item); } };
  const showPrField = () => {
    if (emptyStart) {
      setShowUrl(true);
      urlInput.current?.focus();
    } else {
      setUrlError('');
      setReviewTask('pr');
    }
  };
  const openPrUrl = async (target = url) => {
    if (openingPr) return;
    setUrlError('');
    setOpeningPr(true);
    try {
      const link = pullRequestLink(target);
      if (!link) throw new Error('Paste the full GitHub PR URL, for example https://github.com/owner/repo/pull/123');
      const { url: canonical, repo, number } = link;
      const cached = workspaceItems.find((item) =>
        item.subject.members.some((m) => m.url.toLowerCase() === canonical.toLowerCase())
      );
      const member = cached?.subject.members.find((m) => m.url.toLowerCase() === canonical.toLowerCase());
      if (cached && member) {
        setOpenedItem(focusStackPr(cached, member));
        setSelected(cached.subject.id);
      } else {
        const meta = await window.electronAPI.getPrMetadata(canonical);
        setOpenedItem({
          attention: 'other',
          subject: {
            id: canonical,
            kind: 'pr',
            scope: 'single',
            title: meta.title,
            edges: [],
            warnings: [],
            members: [
              {
                ...meta,
                number,
                repo,
                headRepo: meta.headRepo ?? repo,
                baseRepo: meta.baseRepo ?? repo,
                role: 'watched',
              },
            ],
          },
        });
      }
      setReviewTask(undefined);
      setShowUrl(false);
      setUrl('');
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setUrlError(message.replace(/^Error invoking remote method 'get-pr-metadata': (?:Error: )?/, ''));
      (pickerInput.current ?? urlInput.current)?.focus();
    } finally {
      setOpeningPr(false);
    }
  };
  useEffect(() => {
    if (!commandDestination || !prefs || loading || handledCommand.current === commandDestination.nonce) return;
    // Settings opens setup in a new workspace. Desktop steps read the saved outcomes on mount, too.
    if (commandDestination.destination.onboarding && !onboarding.ready) return;
    handledCommand.current = commandDestination.nonce;
    const target = commandDestination.destination;
    // A PR opens over the Overview when it is showing; a list, view or tool replaces it.
    const opensPr = !!(target.subject || target.url);
    setTool(current => opensPr ? (current === 'overview' || current === 'triage' ? current : null)
      : target.section === 'muted' || target.section === 'snoozed' || target.section === 'overview' || target.section === 'triage' ? target.section : null);
    setError('');
    if (target.subject) {
      setOpenedItem(target.subject);
      setSelected(target.subject.subject.id);
      // A deep link or notification lands on its tab, such as Checks for failing checks, and on its thread,
      // check, first unviewed file or merge action.
      if (target.open?.tab === 'conflicts') setConflictsSubject(target.subject.subject.id);
      if (target.open?.tab) setOverviewTab(target.open.tab);
      // Links name GitHub's lines: they open the PR scope.
      setPrScope(undefined);
      const open = target.open;
      setLanding(open && (open.threadId || open.check || open.focus || open.file) ? { ...open, subjectId: target.subject.subject.id } : undefined);
      return;
    }
    if (target.onboarding) {
      if (target.onboarding === 'setup') onboarding.start();
      else if (target.onboarding === 'desktop') onboarding.startDesktop();
      else onboarding.startTour();
      return;
    }
    if (target.account) {
      setAuthOpen(true);
      return;
    }
    if (target.settings) {
      openSettings(target.settings as SettingsSection);
      return;
    }
    if (target.local) {
      setReviewTask('local');
      return;
    }
    closeSubject();
    if (target.viewId) {
      setSavedView(false);
      void viewAction({ type: 'activate', id: target.viewId }).catch(() => {});
      return;
    }
    if (target.repo) {
      setSavedView(false);
      updateFilters({ ...DEFAULT_QUEUE_FILTERS, sort: filters.sort, repo: target.repo, groupBy: target.filters?.group ?? filters.groupBy });
      return;
    }
    if (target.section) {
      setTool(target.section === 'muted' || target.section === 'snoozed' || target.section === 'overview' || target.section === 'triage' ? target.section : null);
      setSavedView(target.section === 'saved');
      if (target.section !== 'saved' && target.section !== 'muted' && target.section !== 'snoozed' && target.section !== 'overview' && target.section !== 'triage')
        updateFilters({
          involvement: target.section === 'response' ? 'response' : filters.involvement === 'response' ? 'all' : filters.involvement,
          starredOnly: target.section === 'starred',
          attention: target.section === 'updated' || target.section === 'requested' ? target.section : 'all',
          kind: target.section === 'stacks' ? 'stack' : 'all',
          // A catch-up summary opens the Unread view.
          ...(target.filters?.read ? { readStatus: target.filters.read } : {}),
          // A notification digest opens the queue filtered to its PRs.
          urls: target.filters?.prs,
          // An Overview lane link (#390) opens the queue filtered to that lane.
          lane: target.filters?.lane,
          // `group=action` or `group=repository`; without it the list keeps its grouping.
          ...(target.filters?.group ? { groupBy: target.filters.group } : {}),
        });
    }
  }, [commandDestination, prefs, loading, onboarding.ready]);
  const commandItem = summaryItem ?? selectedItem;
  // Open in worktree (docs/local-work.md): the PR, or a stack's top PR. Open PRs only.
  const worktreeMember = (() => {
    const subject = commandItem?.subject;
    if (!subject || subject.kind === 'local') return undefined;
    const member = subject.kind === 'stack' ? stackTopMember(subject.members, subject.edges) : subject.members[0];
    return member && member.state === 'open' && !member.merged && !isLocalUrl(member.url) ? member : undefined;
  })();
  const worktreeShortcut = useRef(worktreeMember);
  worktreeShortcut.current = worktreeMember;
  // ⌘⇧W (Ctrl+Shift+W): Open in worktree, or Go to worktree, for the PR on screen or selected.
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!isShortcut(event, 'w') || event.repeat || !worktreeEvents.current.shown) return;
      if (isShortcutSuppressed(event) || typedInTerminal(event)) return;
      const member = worktreeShortcut.current;
      if (!member) return;
      event.preventDefault();
      requestPrWorktree(worktreePrFor(member));
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);
  useCommandScope('home', [
    ...(worktreeMember && commandItem
      ? [
          {
            id: 'context:worktree',
            icon: FolderGit2,
            label: `${prLinks.has(worktreeMember.url) ? 'Go to worktree' : 'Open in worktree'} · ${commandItem.subject.kind === 'stack' ? `#${worktreeMember.number} ` : ''}${commandItem.subject.title}`,
            keywords: 'worktree checkout local clone branch work run test',
            hint: shortcutLabel('W'),
            perform: () => requestPrWorktree(worktreePrFor(worktreeMember)),
          },
        ]
      : []),
    ...(commandItem && queue.items.some((item) => item.subject.id === commandItem.subject.id)
      ? [
          {
            id: 'context:briefing',
            icon: workbenchIcons.briefing,
            label: `Create briefing · ${commandItem.subject.title}`,
            group: 'Uses your briefing model · tracked in Activity',
            perform: async () => {
              await window.electronAPI.workbenchBriefing(commandItem.subject.id);
              await refresh();
            },
          },
        ]
      : []),
    ...(commandItem && auth?.authenticated && commandItem.subject.members.some(member => member.state === 'open' && !member.merged)
      ? [
          {
            id: 'context:snooze',
            icon: workbenchIcons.snoozed,
            label: `Snooze… · ${commandItem.subject.title}`,
            keywords: 'later remind hide until tomorrow next week activity',
            perform: () => { snoozeMembers(commandItem.subject.members); },
          },
        ]
      : []),
    ...(commandItem
      ? [
          {
            id: 'context:review',
            icon: workspaceSections.explanation.icon,
            label: `Generate explanation… · ${commandItem.subject.title}`,
            group: 'Uses your selected model · tracked in Activity',
            perform: async () => {
              await start(
                commandItem.subject.members[0].url,
                [...queue.items, ...(queue.starredItems ?? [])].some((item) => item.subject.id === commandItem.subject.id)
                  ? commandItem.subject
                  : undefined,
                undefined,
                commandItem.subject.scope === 'single'
              );
            },
          },
        ]
      : []),
  ]);
  const selectQueueEntry = (id: string, modifiers?: SelectionModifiers) => {
    selection.select(id, modifiers);
    setSelected(id);
    // Selecting the same row again does not read its status again, so keep the status it already has.
    if (id !== selected && !modifiers?.shiftKey && !modifiers?.metaKey && !modifiers?.ctrlKey) setStatuses({});
  };
  const selectedPosition = selected ? orderedIds.indexOf(selected) : -1;
  const closeBriefing = () => {
    if (!multiple) selection.clear();
    if (selected) rowButtons.current.get(selected)?.focus({ preventScroll: true });
    setSelected(null);
  };
  const briefingStarred = selectedItem?.subject.members.some(m => starredUrls.has(m.url)) ?? false;
  const briefingStar = selectedItem && auth?.authenticated && !selectedItem.subject.members.some(m => isLocalUrl(m.url))
    ? starAction({ members: selectedItem.subject.members, starred: briefingStarred, busy: starBusy, onStarChange: changeStars })
    : undefined;
  const moveSelection = (direction: number, modifiers?: SelectionModifiers) => {
    const index = orderedItems.findIndex((item) => item.subject.id === selected);
    const next = orderedItems.at(
      index < 0
        ? direction > 0
          ? 0
          : orderedItems.length - 1
        : Math.max(0, Math.min(orderedItems.length - 1, index + direction))
    );
    if (!next) return;
    pendingRowFocus.current = next.subject.id;
    selectQueueEntry(next.subject.id, modifiers);
    rowButtons.current.get(next.subject.id)?.focus({ preventScroll: true });
  };
  /** Opens the Snooze picker for queue entries. Once they are snoozed, focus moves to the next row. */
  const snoozeEntries = (targets: QueueItem[]) => {
    const ids = new Set(targets.map(item => item.subject.id));
    const index = orderedItems.findIndex(item => ids.has(item.subject.id));
    const next = index < 0 ? undefined : orderedItems.slice(index + 1).find(item => !ids.has(item.subject.id)) ??
      orderedItems.slice(0, index).reverse().find(item => !ids.has(item.subject.id));
    return openSnoozePicker({
      groups: targets.map(item => item.subject.members),
      onSnoozed: () => {
        if (index < 0) return;
        selection.clear();
        setSelected(next?.subject.id ?? null);
        if (!next) return;
        pendingRowFocus.current = next.subject.id;
        requestAnimationFrame(() => rowButtons.current.get(next.subject.id)?.focus({ preventScroll: true }));
      },
    });
  };
  // g t: Triage, from anywhere on the home page, a PR included.
  useKeyboardShortcuts(
    {
      'g t': () => {
        if (triageOpen && !subjectOpen) return false;
        keepQueue();
        openTriage();
      },
    },
    { enabled: !!auth?.authenticated && !onboarding.open && !onboarding.tourOpen && !settings && !reviewTask && !authOpen && !connectionRequired, scope: homeRoot }
  );
  // Triage opens a PR in this tab, at its Summary or Changes, over Triage: Back on its Triage bar comes back to it.
  const openHere = (url: string, tab: 'summary' | 'changes', focus?: 'unviewed-file' | { path: string }) => {
    const item = queueItemFor(url, queue);
    if (!item) return false;
    setWorktree(null);
    setOpenedItem(item);
    setSelected(item.subject.id);
    setOverviewTab(tab);
    setPrScope(undefined);
    setLanding(focus ? {
      nonce: Date.now(),
      subjectId: item.subject.id,
      ...(focus === 'unviewed-file' ? { focus } : { file: { url, path: focus.path } }),
    } : undefined);
    return true;
  };
  const snoozeMembers = (members: QueueItem['subject']['members']) => {
    const item = orderedItems.find(entry => entry.subject.members.length === members.length && entry.subject.members.every(member => members.some(m => m.url === member.url)));
    return item ? snoozeEntries([item]) : openSnoozePicker({ groups: [members] });
  };
  useKeyboardShortcuts(
    {
      '/': () => searchInput.current?.focus(),
      t: (e) => {
        if (e.repeat || !homeRoot.current?.querySelector('.queue-density')?.checkVisibility()) return false;
        void switchTheme();
      },
      d: (e) => {
        if (e.repeat || !homeRoot.current?.querySelector('.queue-density')?.checkVisibility()) return false;
        toggleSummaries();
      },
      Escape: (e) => {
        if (e.defaultPrevented || multiple || !homeRoot.current?.querySelector('.briefing-panel')?.checkVisibility()) return false;
        closeBriefing();
      },
      // Z snoozes the selected entries. Unused in the queue, review, diff and menu bar maps.
      z: (e) => {
        if (e.repeat || !auth?.authenticated) return false;
        const targets = multiple ? selectedItems : selectedItem ? [selectedItem] : [];
        return targets.length ? snoozeEntries(targets) : false;
      },
      j: (e) => {
        if (!(e.target instanceof HTMLElement) || !e.target.closest('.activity-drawer, .activity-capsule')) moveSelection(1);
      },
      k: (e) => {
        if (!(e.target instanceof HTMLElement) || !e.target.closest('.activity-drawer, .activity-capsule')) moveSelection(-1);
      },
    },
    { enabled: !tool && !onboarding.open && !onboarding.tourOpen && !settings && !reviewTask && !openedItem && !worktree && !authOpen && !connectionRequired && section !== 'saved' }
  );
  const correct = async (action: 'link' | 'unlink', parent = parentUrl, child = childUrl) => {
    setGrouping(true);
    setError('');
    try {
      workbenchStore.apply(await window.electronAPI.workbenchGroup({ parent, child, action }));
      setParentUrl('');
      setChildUrl('');
    } catch (e) {
      setError(String(e));
    } finally {
      setGrouping(false);
    }
  };
  const generationActions: PrGenerationActionsFor = (members) => {
    const candidates = [...queue.items, ...(queue.starredItems ?? [])];
    const exact = candidates.find(item => item.subject.members.length === members.length &&
      item.subject.members.every(member => members.some(m => m.url === member.url)));
    // Briefings belong to queue entries. A member of a stack shares its stack briefing.
    const briefingItem = queue.items.find(item => item.subject.id === exact?.subject.id) ??
      (members.length === 1 ? queue.items.find(item => item.subject.members.some(m => m.url === members[0].url)) : undefined);
    const requestKey = exact?.subject.id ?? members[0]?.url;
    const explanationRunning = visibleHistory.some(entry => entry.status === 'generating' &&
      (exact ? matchesExplanation(entry, exact.subject) : entry.prUrl === members[0]?.url));
    return {
      onGenerateExplanation: () => start(members[0].url, exact?.subject, undefined, !exact && members.length === 1),
      // An explanation reads the PR from GitHub, as a briefing does: every menu that offers them needs a sign-in.
      explanationDisabled: !auth?.authenticated || !prefs || !members.length || pendingStarts.has(requestKey) || explanationRunning,
      onGenerateBriefing: async () => {
        if (!briefingItem) return;
        await window.electronAPI.workbenchBriefing(briefingItem.subject.id);
        await refresh();
      },
      briefingDisabled: !auth?.authenticated || !briefingItem || briefingItem.briefing?.status === 'generating',
      stackBriefing: members.length === 1 && (briefingItem?.subject.members.length ?? 0) > 1,
    };
  };
  const requestPrReview = (member: QueueItem['subject']['members'][number]) => {
    const parent = [...queue.items, ...(queue.starredItems ?? []), ...(openedItem ? [openedItem] : [])]
      .find(item => item.subject.members.some(m => m.url === member.url));
    const item: QueueItem = parent ? focusStackPr(parent, member) : {
      attention: 'other',
      subject: { id: member.url, kind: 'pr', title: member.title, members: [member], edges: [], warnings: [] },
    };
    setSelected(item.subject.id);
    setOpenedItem(item);
    setOverviewTab('summary');
    setReviewRequest({ id: crypto.randomUUID(), member: { ...member } });
  };
  const entryActions = (members: QueueItem['subject']['members']) => ({
    members, starredUrls, busy: starBusy || muteBusy || readBusy || batchBusy,
    ...generationActions(members),
    unread: members.some(member => queue.readStates?.[member.url]?.unread.length),
    onReadChange: auth?.login && members.some(member => queue.readStates?.[member.url]) ? (read: boolean) => changeRead(members.map(member => member.url), read) : undefined,
    onReview: requestPrReview,
    reviewDisabled: !auth?.authenticated,
    conflictState: (member: QueueItem['subject']['members'][number]) =>
      conflictStateFor(statusAccount ? signalValue(statusAccount, member) : undefined),
    onStarChange: changeStars,
    onMute: (members: QueueItem['subject']['members']) => changeMutes({ muted: true, members }),
    onSnooze: snoozeMembers,
    repositories,
    onRefresh: async () => {
      const results = await Promise.allSettled(members.map(async member => {
        const status = await window.electronAPI.getPrStatus(member.url, true);
        if (readAccount.current !== auth?.login) throw new Error('GitHub account changed. Select the PRs again.');
        cachedStatuses.current.set(`${auth?.login}:${member.url}@${member.headSha}`, status);
        if (auth?.login && status.signals) publishQueueSignals(auth.login, [status.signals]);
        setStatuses(previous => ({ ...previous, [member.url]: status }));
      }));
      const failed = results.find(result => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
    },
  });
  const selectedMembers = [...new Map(selectedItems.flatMap(item => item.subject.members).map(member => [member.url, member])).values()];
  const selectionDescription = <>
    <div className="entry-menu-selection-title">
      <strong>{selectedItems.length} entries selected</strong>
      <span>{selectedMembers.length} PRs</span>
    </div>
    {selectedItems.some(item => item.subject.kind === 'stack') &&
      <p className="entry-menu-selection-note">Includes every PR in selected stacks.</p>}
  </>;
  const runBatch = async <T,>(targets: T[], run: (target: T) => Promise<unknown>, name: (target: T) => string, complete: string) => {
    if (batchRunning.current) return;
    batchRunning.current = true; setBatchBusy(true);
    const account = auth?.login;
    try {
      const result = await runSelectionTasks(targets, target => {
        if (readAccount.current !== account) throw new Error('GitHub account changed. Select the entries again.');
        return run(target);
      });
      toast.add({
        type: result.failed.length ? 'error' : 'success',
        title: `${result.succeeded.length} of ${targets.length} ${complete}`,
        description: result.failed.length
          ? `Could not complete: ${result.failed.slice(0, 3).map(failure => name(failure.target)).join(', ')}${result.failed.length > 3 ? ` and ${result.failed.length - 3} more` : ''}. Select those entries to retry.`
          : complete.includes('requested') ? 'Follow progress in Activity.' : undefined,
      });
    } finally { batchRunning.current = false; setBatchBusy(false); }
  };
  const selectionGroups = queueSelectionGroups({
    members: selectedMembers, starredUrls, readStates: queue.readStates ?? {},
    explanations: selectedItems.filter(item => !generationActions(item.subject.members).explanationDisabled),
    briefings: selectedItems.filter(item => !generationActions(item.subject.members).briefingDisabled),
    busy: batchBusy || readBusy || starBusy || muteBusy, authenticated: !!auth?.authenticated,
    onRead: changeRead, onStar: changeStars, onMute: members => changeMutes({ muted: true, members }),
    onSnooze: () => snoozeEntries(selectedItems),
    onRefresh: members => runBatch(members, member => entryActions([member]).onRefresh(), member => `#${member.number}`, 'PR statuses refreshed'),
    onExplain: targets => configureExplanations(
      targets.map(item => explanationRequest(item.subject.members[0].url, item.subject, undefined, item.subject.scope === 'single', false))
        .filter((request): request is GenerateReviewRequest => !!request)
    ),
    onBrief: targets => runBatch(targets, async item => {
      await window.electronAPI.workbenchBriefing(item.subject.id);
      await refresh();
    }, item => item.subject.title, 'briefings requested'),
  });
  const latestSaved = useRef({ open, start, entryActions, tabs, selectSaved, changeStars });
  // Rows receive one stable action object. Each call reads this render's state.
  const latest = useRef({ selectQueueEntry, moveSelection, activate, openResponse, selection, setOpenedItem, setOverviewTab, entryActions, tabs });
  latest.current = { selectQueueEntry, moveSelection, activate, openResponse, selection, setOpenedItem, setOverviewTab, entryActions, tabs };
  const rowActions = useMemo<QueueRowActions>(() => ({
    select: (id, modifiers) => latest.current.selectQueueEntry(id, modifiers),
    move: (direction, modifiers) => latest.current.moveSelection(direction, modifiers),
    activate: item => latest.current.activate(item),
    openMember: (item, member, modifiers) => {
      if (modifiers.shiftKey || modifiers.metaKey || modifiers.ctrlKey) { latest.current.selectQueueEntry(item.subject.id, modifiers); return; }
      setSelected(item.subject.id);
      latest.current.activate(focusStackPr(item, member));
    },
    openChecks: item => { setOpenedItem(item); setOverviewTab('checks'); },
    openResponse: (item, intent) => latest.current.openResponse(item, intent),
    toggleExpanded: id => setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    }),
    selectAll: () => latest.current.selection.all(),
    toggleSelect: (id, modifiers) => latest.current.selection.select(id, modifiers),
    clearSelection: () => {
      if (latest.current.selection.keys.size < 2) return false;
      latest.current.selection.clear();
      return true;
    },
    contextSelect: id => latest.current.selection.context(id),
    menuGroups: item => {
      const { tabs: navigation, entryActions: actionsFor } = latest.current;
      return [
        ...(navigation ? [[{ label: 'Open in new tab', dismissBeforeRun: true, icon: <Plus size={15} />, run: () => navigation.open({ kind: 'home', subject: item }) }]] : []),
        ...prEntryActionGroups({
          ...actionsFor(item.subject.members),
          // Open in worktree: the row's PR, or a stack's top PR; read when the menu opens.
          worktreeLink: (url) => localPrLinksRef.current.links.get(url),
          edges: item.subject.edges,
        }),
      ];
    },
    memberMenu: member => ({ ...latest.current.entryActions([member]), onBeforeOpen: () => latest.current.selection.clear() }),
    registerButton: (id, node) => {
      if (node) {
        rowButtons.current.set(id, node);
        if (pendingRowFocus.current === id) {
          pendingRowFocus.current = null;
          node.focus({ preventScroll: true });
        }
      } else rowButtons.current.delete(id);
    },
  }), []);
  // Inputs to menu content that are not row props. Changing them re-renders rows with open menus correct.
  const menuKey = JSON.stringify([starBusy, muteBusy, snoozeBusy, readBusy, batchBusy, auth?.authenticated, auth?.login, !!prefs, pendingStarts.size, notificationLevels]);
  const readStates = queue.readStates ?? NO_READ_STATES;
  const fallbackTabStop = selected && itemIds.has(selected) ? undefined : orderedItems[0]?.subject.id;
  const bulkMenu = multiple ? { groups: selectionGroups, description: selectionDescription } : undefined;
  const row = useCallback((item: QueueItem) => {
    const id = item.subject.id, focused = selected === id;
    const active = selection.keys.size ? selection.keys.has(id) : focused;
    const bulk = multiple && active;
    return <QueueRow key={id} item={item} dense={dense} showSummaries={showSummaries} focused={focused} active={active} multiple={multiple} bulk={bulk}
      tabStop={focused || fallbackTabStop === id} expanded={expanded.has(id)} selectedCount={selectedItems.length}
      account={statusAccount} filters={matchFilters} starredUrls={starredUrls} readStates={readStates}
      menuKey={menuKey} bulkMenu={bulk ? bulkMenu : undefined} actions={rowActions} />;
  // Selection keys are compared by content.
  }, [selected, selectionSignature, dense, showSummaries, multiple, fallbackTabStop, expanded, selectedItems.length, statusAccount, filters, starredUrls, readStates, menuKey, bulkMenu, rowActions]);
  /** Opens a list: a sidebar entry, or one of the Review queue's views above its rows. */
  const openList = (id: SidebarSection | 'saved') => {
    leaveSubject();
    // Choosing a list makes the queue the home tab that opens next time (#390).
    rememberHomeTab('queue');
    setMutedOpen(false);
    setSavedView(id === 'saved');
    if (id !== 'saved') {
      // A list leaves the Overview lane the queue was showing.
      const patch = { ...sectionPatch(id, filters), lane: undefined };
      if (activeQueueView) void viewAction({ type: 'activate', id: null, filters: patch }).catch(() => {});
      else updateFilters(patch);
    }
    setSelected(null);
  };
  // One total per list (lib/workspace-listings.ts, `sectionTotal`): the sidebar badge, the view button and the M of
  // the list's "N of M items" are the same number, rows with a stack once, whatever transient filters are set.
  const sidebarCounts = useMemo(() => {
    const count = (id: QueueSection) => sectionTotal(id, queue, login ?? '', clock, mergeStates);
    return { all: count('all'), starred: count('starred'), requested: count('requested'), response: count('response'), updated: count('updated'), stacks: count('stacks'), other: count('other') };
  }, [queue, clock, login, mergeStates]);
  latestSaved.current = { open, start, entryActions, tabs, selectSaved, changeStars };
  const savedActions = useMemo<SavedRowActions>(() => ({
    open: (entry, slideId) => void latestSaved.current.open(entry, slideId),
    select: entry => latestSaved.current.selectSaved(entry),
    star: (entry, value) => void latestSaved.current.changeStars(entry.snapshot?.subject.members ?? [], value),
    retry: entry => void latestSaved.current.start(entry.prUrl),
    menuGroups: entry => {
      const { tabs: navigation, entryActions: actionsFor } = latestSaved.current;
      return [
        ...(canRead(entry) ? [[{ label: 'Open explanation', dismissBeforeRun: true, icon: <BookOpen size={15} />, run: () => latestSaved.current.open(entry) }]] : []),
        ...(navigation && canRead(entry) ? [[{ label: 'Open in new tab', dismissBeforeRun: true, icon: <Plus size={15} />, run: () => navigation.open({ kind: 'review', reviewId: entry.id }) }]] : []),
        ...prEntryActionGroups(actionsFor(entry.snapshot?.subject.members ?? [])),
        [{ label: 'Export review', icon: <Download size={15} />, disabled: entry.status === 'generating',
          run: () => window.electronAPI.exportReview(entry.id) }],
        [{ label: 'Delete saved review', icon: <Trash2 size={15} />, destructive: true,
          disabled: entry.status === 'generating', run: async () => {
            if (confirm('Delete this saved version? Other versions will stay in Saved reviews.')) {
              await window.electronAPI.deleteReview(entry.id);
              await workbenchStore.refresh({ history: true });
            }
          } }],
      ];
    },
  }), []);
  const savedRow = useCallback((entry: ReviewHistoryEntry) => {
    const group = library.rows.get(entry.id);
    return group && <SavedRow key={entry.id} entry={savedMatches.get(entry.id) ?? entry} group={group}
      selected={savedHead === entry} menuKey={menuKey} actions={savedActions} />;
  }, [library, savedMatches, savedHead, menuKey, savedActions]);
  const changeReadRef = useRef(changeRead);
  changeReadRef.current = changeRead;
  // Every unread marker reads this context; keep its identity until read state changes.
  const readContext = useMemo(() => ({
    states: readStates, busy: readBusy,
    change: (urls: string[], read: boolean, displayed?: ViewedPr[]) => changeReadRef.current(urls, read, displayed),
    viewed: (revisions: ViewedPr[]) => { const eligible = revisions.filter(pr => !readVisit.current.manual.has(pr.url)); void changeReadRef.current(eligible.map(pr => pr.url), true, eligible); },
  }), [readStates, readBusy]);
  const replayGettingStarted = () => {
    setSettings(false);
    onboarding.start();
  };
  const gettingStartedVisible =
    !loading &&
    !!prefs &&
    section === 'all' &&
    !activeQueueView &&
    filterCount === 0 &&
    (showGettingStarted || (!prefs.firstRunSeen && history.length === 0));
  const emptyStart = gettingStartedVisible && !queueFailed && !items.length;
  const newWorkspace = emptyStart && !auth?.authenticated;
  const localMode = prefs?.guestMode && !auth?.authenticated;
  const inlineUrl = emptyStart && !localMode;
  // Only a completed check can establish that there is no work in the unfiltered queue.
  const emptyQueue = !items.length && section === 'all' && !filterCount && !activeQueueView && !queueFailed && !initializationFailed;
  const localStart = localMode && emptyQueue && !gettingStartedVisible;
  const previousExplanation = selectedItem?.review?.status === 'completed' && selectedItem.review.snapshot?.fingerprint !== fingerprint(selectedItem.subject);
  const emptyStarred = !queueFailed && section === 'starred' && !queue.starredPrs?.length;
  const emptyFeedback = filters.involvement === 'response' && !initializationFailed && !emptyStarred && !queueFailed
    ? (responseIncomplete > 0 || responseUnavailable > 0 ? 'incomplete' : 'complete') : undefined;
  const inactivityDays = normalizePrInactivityDays(prefs?.prInactivityDays);
  const checkedEmpty = emptyQueue && auth?.authenticated && syncStatus === 'idle' && !!syncCheckedAt && !queue.warnings.length;
  const suggestRepositories = emptyQueue && auth?.authenticated && !prefs?.watchedRepos.length;
  const importReview = async () => {
    try {
      const entry = await window.electronAPI.importReview();
      if (entry) {
        void open(entry);
        void refresh();
      }
    } catch (e) {
      setError(String(e));
    }
  };
  const prForm = (
    <form
      className="queue-url"
      onSubmit={(e) => {
        e.preventDefault();
        void openPrUrl();
      }}
    >
      <label className="queue-url-field">
        {emptyStart ? <Link2 size={16} aria-hidden="true" /> : 'Pull request URL'}
        <input
          ref={urlInput}
          autoFocus={!inlineUrl || !!prefillPrUrl}
          readOnly={openingPr}
          spellCheck={false}
          aria-invalid={!!urlError}
          aria-describedby={urlError ? 'pr-url-error' : undefined}
          value={url}
          onChange={(e) => { setUrl(e.target.value); setUrlError(''); }}
          placeholder={emptyStart ? 'Paste a GitHub pull request URL' : 'https://github.com/owner/repo/pull/123'}
          aria-label="Pull request URL"
        />
      </label>
      <Button size="sm" disabled={openingPr || !url.trim()} type="submit" data-pr-link={url.trim()}>
        {openingPr ? <LoadingIndicator>Opening…</LoadingIndicator> : 'Open this PR'}
      </Button>
      {!inlineUrl && (
        <button
          type="button"
          className="workbench-icon"
          aria-label="Close URL field"
          disabled={openingPr}
          onClick={() => { setShowUrl(false); setUrlError(''); }}
        >
          <X size={16} />
        </button>
      )}
      {urlError && (
        <div className="queue-url-error" id="pr-url-error" role="alert">
          {urlError}
          {((!auth?.authenticated && pullRequestLink(url) && /not found|404|private|access|sign.in|token|authentication/i.test(urlError)) ||
            (auth?.authenticated && /GitHub.*(?:access|sign.in)|token|Resource not accessible/i.test(urlError))) && (
            <button type="button" className="workbench-help-link" onClick={() => setAuthOpen(true)}>
              {auth?.authenticated ? 'Check GitHub access' : 'Sign in and retry this PR'}
            </button>
          )}
        </div>
      )}
    </form>
  );
  const githubConnection =
    !loading && section !== 'saved' && auth && !auth.authenticated ? (
      <section className="workbench-connect">
        <h2>Connect GitHub</h2>
        <p>{localStart ? 'Sign in when you want to add your GitHub PRs and review requests.'
          : 'Sign in to load your GitHub review requests. Local reviews work without a GitHub connection.'}</p>
        <Button size="sm" variant={localStart ? 'outline' : 'default'} onClick={() => setAuthOpen(true)}>
          Sign in to GitHub
        </Button>
        {!localStart && <p>Use browser sign-in, a sign-in code, or a personal access token.</p>}
      </section>
    ) : null;

  // Search and the account menu sit at the end of the title bar while this page is shown.
  const workspaceMenu = (
    <WorkspaceMenu
      onHome={() => {
        closeSubject();
        setSavedView(false);
        updateFilters({ attention: 'all', kind: 'all', involvement: filters.involvement === 'response' ? 'all' : filters.involvement });
      }}
      model={prefs ? {
        provider: prefs.provider, model: prefs.model,
        effort: normalizeEffort(prefs.provider, prefs.model, prefs.effort, prefs.thinking),
        onChange: selection => { void savePrefs({ ...prefs, ...selection }); },
      } : undefined}
      onSearch={() => commandCenter?.open()}
      onGettingStarted={replayGettingStarted}
      sampleSetup={onboarding.offerSetup}
      onWalkthrough={() => onboarding.startTour()}
      onDesktopSetup={auth?.authenticated && !prefs?.guestMode ? () => onboarding.startDesktop() : undefined}
      onSettings={() => openSettings()}
      account={{ login: auth?.login, onClick: () => setAuthOpen(true) }}
    />
  );

  return (
    <PrReadContext.Provider value={readContext}>
    <LocalPrLinksContext.Provider value={localPrLinks}>
    <LocalPrLinksRefContext.Provider value={localPrLinksRef}>
    <div className="workbench-home" ref={homeRoot}>
      {workspaceMenu}
      <UpdateBanner />
      {/* The sidebar is part of the frame: the queue, a PR, a stack and a worktree all show it (lib/sidebar-layout.ts). */}
      <div className="workbench-frame">
        {sidebarRendered && <div className="workbench-sidebar-keep" onPointerDownCapture={subjectOpen ? undefined : keepQueue} onKeyDownCapture={subjectOpen ? undefined : keepQueue}>
        <QueueSidebar
          page={subjectOpen ? 'subject' : 'queue'}
          currentReview={
            worktreeShown ? undefined : overviewOpen ? 'Overview' : triageOpen ? 'Triage' : !tool && (savedView || !activeQueueView)
              ? section === 'saved'
                ? 'Saved reviews'
                : QUEUE_VIEW_IDS.includes(section)
                  ? 'Review queue'
                  : section === 'stacks'
                    ? 'Stacks'
                    : 'Starred'
              : undefined
          }
          currentView={!worktreeShown && !savedView && !tool ? activeQueueView?.name : undefined}
          currentTool={worktreeShown ? undefined : mutedOpen ? 'Muted PRs' : snoozedOpen ? 'Snoozed' : undefined}
          onLocalOpenChange={setLocalWorkShown}
          localCurrent={worktreeShown}
          localAction={localWork && localWork.repos.length > 0 && <LocalWorkRefresh refreshing={localWork.refreshing} onRefresh={() => void refreshLocalWork('manual')} />}
          local={localWork && (
            <LocalWorkNav
              snapshot={localWork}
              watchedRepos={prefs?.watchedRepos ?? []}
              open={worktree?.path}
              onOpen={(target) => {
                keepQueue();
                // A branch with an open PR is one subject with it: the PR, on its Worktree tab.
                const url = linkedPrForWorktree(prLinks, target.repo, target.path);
                if (url && openLocalPr(url)) return;
                closeSubject();
                setWorktree(target);
              }}
              onLinkClone={() => openSettings('repositories')}
              knownPrs={workspaceMembers}
            />
          )}
          reviews={
            <>
              <SidebarDestination destination={{ kind: 'home', section: 'triage' }}>
                <button
                  data-sidebar-destination
                  data-sidebar-triage
                  aria-label="Triage"
                  title="Start here. Triage: what needs you now, one PR at a time · g t"
                  aria-current={triageOpen && !worktreeShown ? 'page' : undefined}
                  className={triageOpen && !worktreeShown ? 'active' : ''}
                  disabled={viewBusy}
                  onClick={() => {
                    // From a PR Triage opened, Triage comes back as it was, its selection kept.
                    if (triageOpen && subjectOpen) { leaveSubject(); return; }
                    keepQueue();
                    openTriage();
                  }}
                >
                  <WorkbenchIcon name="triage" size={16} />
                  <span className="sidebar-label">Triage</span>
                  <TriageNavCount account={auth?.authenticated ? auth.login : null} />
                </button>
              </SidebarDestination>
              <SidebarDestination destination={{ kind: 'home', section: 'overview' }}>
                <button
                  data-sidebar-destination="overview"
                  aria-label="Overview"
                  title="Overview: what you can act on now"
                  aria-current={overviewOpen && !worktreeShown ? 'page' : undefined}
                  className={overviewOpen && !worktreeShown ? 'active' : ''}
                  disabled={viewBusy}
                  onClick={() => {
                    // Another tab already shows the Overview: go there rather than make this tab a second one.
                    if (!overviewOpen && tabs?.focusOverview?.()) return;
                    // From a subject, the Overview it was opened from comes back as it was.
                    if (overviewOpen && subjectOpen) { leaveSubject(); return; }
                    keepQueue();
                    openOverview();
                  }}
                >
                  <WorkbenchIcon name="overview" size={16} />
                  <span className="sidebar-label">Overview</span>
                </button>
              </SidebarDestination>
              {/* To review, To reply and Changed since explanation are views of the Review queue, above its rows. */}
              {[
                ['all', 'Review queue', Inbox],
                ['starred', 'Starred', Star],
                ['stacks', 'Stacks', Layers],
                ['saved', 'Saved reviews', workbenchIcons.history],
              ].map(([id, label, Icon]) => {
                const I = Icon as typeof Inbox;
                return (
                  <SidebarDestination key={id as string} destination={{kind:'home',section:id as Extract<SearchDestination,{kind:'home'}>['section']}}>
                    <button
                      data-sidebar-group-start={id === 'stacks' || undefined}
                      data-sidebar-destination={id as string}
                      aria-label={label as string}
                      data-tour={id === 'all' ? 'queue-fallback' : undefined}
                      title={
                        id === 'stacks'
                          ? 'Stacks of PRs that build on each other'
                          : id === 'all'
                            ? 'Review queue: everything, or only PRs to review, to reply to, or changed since explanation'
                            : (label as string)
                      }
                      aria-current={!worktreeShown && !tool && (section === id || (id === 'all' && QUEUE_VIEW_IDS.includes(section))) && (id === 'saved' || !activeQueueView) ? 'page' : undefined}
                      className={!worktreeShown && !tool && (section === id || (id === 'all' && QUEUE_VIEW_IDS.includes(section))) && (id === 'saved' || !activeQueueView) ? 'active' : ''}
                      disabled={viewBusy}
                      onPointerEnter={id === 'saved' ? undefined : () => onViewIntent(`section:${id as string}`)}
                      onPointerLeave={id === 'saved' ? undefined : () => onViewIntent(null)}
                      onClick={() => {
                        // From a subject, the list it was opened from comes back as it was: filters, scroll, selection.
                        if (subjectOpen && !tool && (section === id || (id === 'all' && QUEUE_VIEW_IDS.includes(section))) && (id === 'saved' || !activeQueueView)) { leaveSubject(); return; }
                        openList(id as SidebarSection | 'saved');
                      }}
                    >
                      <I size={16} aria-hidden="true" />
                      <span className="sidebar-label">{label as string}</span>
                      <NavCount value={id === 'saved' ? savedGroups.length : sidebarCounts[id as SidebarSection]} />
                    </button>
                  </SidebarDestination>
                );
              })}
            </>
          }
          views={
            auth?.authenticated && queue.savedViews ? (
              <div data-tour="queue">
                <SavedViewsNav
                  heading={false}
                  state={queue.savedViews}
                  active={!savedView && !tool && !worktreeShown}
                  busy={viewBusy}
                  onAction={(action) => {
                    if (action.type !== 'activate') return viewAction(action);
                    // A saved view goes there directly from a subject; the view it was opened from comes back as it was.
                    const current = subjectOpen && !savedView && !tool && action.id === queue.savedViews?.activeId;
                    leaveSubject();
                    return current ? Promise.resolve() : viewAction(action);
                  }}
                  onIntent={onViewIntent}
                />
              </div>
            ) : undefined
          }
          tools={
            <>
              <SidebarDestination>
                <button
                  data-sidebar-destination
                  aria-label="Snoozed"
                  title="Snoozed"
                  className={snoozedOpen && !worktreeShown ? 'active' : ''}
                  aria-current={snoozedOpen && !worktreeShown ? 'page' : undefined}
                  onClick={() => {
                    keepQueue();
                    setTool('snoozed');
                    setSelected(null);
                    closeSubject();
                    setError('');
                  }}
                >
                  <AlarmClock size={16} />
                  <span className="sidebar-label">Snoozed</span>
                  <NavCount value={queue.snoozedPrs?.length ?? 0} />
                </button>
              </SidebarDestination>
              <SidebarDestination>
                <button
                  data-sidebar-destination
                  aria-label="Muted PRs"
                  title="Muted PRs"
                  className={mutedOpen && !worktreeShown ? 'active' : ''}
                  aria-current={mutedOpen && !worktreeShown ? 'page' : undefined}
                  onClick={() => {
                    keepQueue();
                    setMutedOpen(true);
                    setSelected(null);
                    closeSubject();
                    setError('');
                  }}
                >
                  <VolumeX size={16} />
                  <span className="sidebar-label">Muted PRs</span>
                  <NavCount value={queue.mutedPrs?.length ?? 0} />
                </button>
              </SidebarDestination>
              <SidebarDestination>
                <button
                  data-sidebar-destination
                  aria-label="Review a local diff…"
                  data-tour="local"
                  title="Review a local diff: a git repository and two refs"
                  onClick={() => setReviewTask('local')}
                >
                  <FolderGit2 size={16} />
                  <span className="sidebar-label">Review a local diff…</span>
                </button>
              </SidebarDestination>
              <SidebarDestination>
                <button
                  data-sidebar-destination
                  aria-label="Import review"
                  title="Import review"
                  onClick={importReview}
                >
                  <Upload size={16} />
                  <span className="sidebar-label">Import review</span>
                </button>
              </SidebarDestination>
              <SidebarDestination>
                <button data-sidebar-destination className="queue-theme-switch" aria-label="Switch theme"
                  title="Switch between light and dark. Choose System in Settings to follow your device."
                  disabled={!prefs || themePending} onClick={() => void switchTheme()}>
                  <Sun size={16} className="theme-light" /><Moon size={16} className="theme-dark" />
                  <span className="sidebar-label">Switch theme</span>
                </button>
              </SidebarDestination>
            </>
          }
        />
        </div>}
      <div className="workbench-stage">
      {summaryItem && (
        <Suspense fallback={<LoadingState title="Opening pull request…" />}>
        <PrSummary
        key={summaryItem.subject.id}
        item={summaryItem}
        feedbackRequest={feedbackRequest?.subjectId === summaryItem.subject.id ? feedbackRequest : undefined}
        landing={landing?.subjectId === summaryItem.subject.id ? landing : undefined}
        matchingUrls={matchingStackMembers(summaryItem, matchFilters, auth?.login, undefined, mergeStates)}
        onScopeChange={selectScope}
        onRenameStack={async name => {
          const next = await enqueueWrite(() => window.electronAPI.workbenchRenameStack(summaryItem.subject.id, name, auth?.login ?? undefined));
          if (alive.current && readAccount.current === auth?.login) {
            workbenchStore.apply(next);
            setOpenedItem(current => current ? resolveWorkspace(current, [...next.items, ...(next.starredItems ?? []), ...(next.stacks ?? []).map(subject => ({ subject, attention: 'other' as const }))]) : current);
          }
        }}
        onQueue={() => {
          summaryNavigation.current++; setOverviewTab('summary'); closeSubject();
          requestAnimationFrame(() => rowButtons.current.get(selected ?? '')?.focus({ preventScroll: true }));
        }}
        generationActions={generationActions}
        onReview={requestPrReview}
        reviewRequest={reviewRequest}
        onReviewRequestHandled={() => setReviewRequest(undefined)}
        starredUrls={starredUrls}
        starBusy={starBusy}
        starError={muteError || starError}
        muteBusy={muteBusy}
        onMute={members => void changeMutes({ muted: true, members })}
        onStarChange={(members, value) => void changeStars(members, value)}
        account={auth?.login ?? null}
        signedOut={auth?.authenticated === false}
        statusRefreshing={statusRefreshing}
        revalidating={!!storeStatus.saved}
        tab={overviewTab === 'conflicts' && conflictsSubject !== summaryItem.subject.id ? 'summary' : overviewTab}
        onTabChange={setOverviewTab}
        preferences={prefs}
        positions={readingPositions.current}
        explanationDestination={explanationDestination}
        explanations={visibleHistory.filter(entry => matchesExplanation(entry, summaryItem.subject))}
        onShowActivity={onShowActivity ?? (() => {})}
        shortcutsEnabled={!explanationSetup && !settings && !reviewTask && !authOpen && !connectionRequired && !onboarding.open && !onboarding.tourOpen}
          navigation={{
            index: summaryIndex,
            total: summaryChoices.length,
            viewName: originName,
            choices: summaryChoices,
            select: id => void selectSummary(id),
            previous: summaryIndex > 0 ? summaryChoices[summaryIndex - 1].label : undefined,
            next: summaryIndex >= 0 ? summaryChoices[summaryIndex + 1]?.label : undefined,
            move: moveSummary,
          }}
        starting={pendingStarts.has(summaryItem.subject.id)}
        error={summaryErrors[summaryItem.subject.id] || error}
        statuses={statuses}
        statusErrors={statusErrors}
        onBack={() => {
          if (summaryItem.parentStack) { selectScope(summaryItem.parentStack.id); return; }
          summaryNavigation.current++;
          setOverviewTab('summary');
          closeSubject();
          requestAnimationFrame(() => rowButtons.current.get(selected ?? '')?.focus({ preventScroll: true }));
        }}
          onGenerate={(previousReviewId, focus) =>
            void start(
              summaryItem.subject.members[0].url,
              summaryItem.subject,
              undefined,
              summaryItem.subject.scope === 'single',
              previousReviewId,
              focus
            )
          }
          inlineSetup={{
            // The request Generate explanation would open the dialog with, for the form in the empty tab.
            request: previousReviewId =>
              startRequest(
                summaryItem.subject.members[0].url,
                summaryItem.subject,
                undefined,
                summaryItem.subject.scope === 'single',
                previousReviewId
              ),
            onGenerate: async request => { await runExplanation(request, true); },
          }}
        onRetryStatus={() => { if (!statusRefreshing) setStatusAttempt((n) => n + 1); }}
        onAiSetup={() => openSettings('integrations')}
        onGitHubAuth={() => setAuthOpen(true)}
        local={summaryLink && {
          link: summaryLink,
          snapshot: localWork,
          scope: summaryScope,
          onScope: (scope) => setPrScope({ subjectId: summaryItem.subject.id, scope }),
        }}
        />
        </Suspense>
      )}
      {worktree && !summaryItem && (
        <Suspense fallback={<LoadingState title="Opening worktree…" />}>
        <LocalWorkspace
          key={`${worktree.repo}\u0000${worktree.path}`}
          target={worktree}
          snapshot={localWork}
          origin={originName}
          knownPrs={knownPrs}
          prsLoaded={!loading && !initializing}
          preferences={prefs}
          onBack={() => {
            const opened = worktree.path;
            setWorktree(null);
            // Back to the row that opened it, once the queue is shown again.
            requestAnimationFrame(() =>
              requestAnimationFrame(() =>
                document.querySelector<HTMLElement>(`[data-local-worktree="${CSS.escape(opened)}"]`)?.focus({ preventScroll: true })
              )
            );
          }}
          onShowActivity={onShowActivity}
          onExplain={(subject, localWork, previousReviewId, focus) => {
            // On demand only (docs/local-work.md, item 6): the Explain dialog lists what is sent before anything is.
            const request = explanationRequest(subject.id, subject, false, true);
            if (!request) return Promise.resolve(false);
            request.localWork = localWork;
            if (previousReviewId) request.previousReviewId = previousReviewId;
            return configureExplanations([request], focus);
          }}
        />
        </Suspense>
      )}
      {/* The queue stays mounted behind a PR, so returning keeps its rows, scroll and focus target. */}
      <TitlebarScope active={!summaryItem && !worktree}>
      <Activity mode={summaryItem || worktree ? 'hidden' : 'visible'}>
        {queueRendered && <div className="workbench-body" onPointerDownCapture={keepQueue} onKeyDownCapture={keepQueue}>
        <main className="workbench-main">
          {mutedOpen ? <HiddenPrs key="muted" kind="muted" queue={queue} entries={queue.mutedPrs ?? []} now={clock}
            busy={muteBusy} error={muteError} onRestore={urls => void changeMutes({ muted: false, urls })} />
            : snoozedOpen ? <HiddenPrs key="snoozed" kind="snoozed" queue={queue} entries={queue.snoozedPrs ?? []} now={clock}
              busy={snoozeBusy} onRestore={urls => void changeSnoozes(urls)} onMute={urls => void changeSnoozes(urls, true)} /> : null}
          {overviewMounted.current && (
            <Activity mode={overviewOpen || triageOpen ? 'visible' : 'hidden'}>
              <OverviewPage
                page={triageOpen ? 'triage' : 'overview'}
                onTriage={openTriage}
                onOpenHere={openHere}
                queue={queue}
                login={auth?.login ?? null}
                scope={statusAccount}
                authenticated={!!auth?.authenticated}
                hasRepositories={!!prefs?.watchedRepos.length}
                loading={loading || initializing}
                refreshing={!!storeStatus.saved}
                visible={(overviewOpen || triageOpen) && !summaryItem}
                live={!summaryItem && (overviewOpen || triageOpen || !!filters.lane)}
                keyboard={!onboarding.open && !onboarding.tourOpen && !settings && !reviewTask && !openedItem && !worktree && !authOpen && !connectionRequired}
                teamRequests={!!prefs && notificationSettings(prefs).events['team-review-requested']}
                excluded={mutedUrls}
                error={error}
                onDismissError={() => setError('')}
                setup={gettingStartedVisible ? () => setTool(null) : undefined}
                onRefresh={() => void refresh(true)}
                onShowLane={showLane}
                onMarkRead={urls => void changeRead(urls, true)}
                onStarChange={(members, value) => void changeStars(members, value)}
                onMute={members => changeMutes({ muted: true, members }, { stay: true })}
                starBusy={starBusy}
                onOpenItem={item => { setSelected(item.subject.id); setOpenedItem(item); }}
                onRepositories={() => openSettings('repositories')}
                onConnect={() => setAuthOpen(true)}
                onModel={onOverviewModel}
              />
            </Activity>
          )}
          {!mutedOpen && !snoozedOpen && <Activity mode={overviewOpen || triageOpen ? 'hidden' : 'visible'}><>
          {!newWorkspace && <div className="queue-toolbar queue-list-toolbar">
            <div className="queue-heading">
              <h1>
                {section === 'saved'
                  ? 'Saved reviews'
                  : activeQueueView
                    ? activeQueueView.name
                    : QUEUE_VIEW_IDS.includes(section)
                      ? 'Review queue'
                      : section === 'stacks'
                        ? 'Stacks'
                        : 'Starred'}
              </h1>
              <span className="queue-total" aria-live="polite">{section === 'saved' ? saved.length : items.length}</span>
              <div className="queue-list-actions">
                {section === 'saved' ? <Button size="sm" variant="outline" onClick={importReview}>
                  <Upload size={15} /> Import review
                </Button> : <>
                  <PrFreshness className="queue-freshness" queue checkedAt={queue.sync?.checkedAt} refreshing={!!storeStatus.saved} />
                  <button
                    className="workbench-icon"
                    aria-label="Refresh queue"
                    title="Update the queue from GitHub. Follow progress in Activity."
                    disabled={refreshing}
                    onClick={() => void refresh(true)}
                  >
                    <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
                  </button>
                  {!emptyStart && <Button size="sm" variant="outline" disabled={openingPr} onClick={showPrField}>
                    <Plus size={14} /><span>Open PR<span className="sr-only"> by URL</span></span>
                  </Button>}
                </>}
              </div>
            </div>
            <div className="queue-view-row">
              {section === 'saved' ? (
                <div className="queue-views saved-filters" role="group" aria-label="Saved review filters">
                  {savedFilters.map(filter => <button key={filter} type="button" className="queue-view"
                    aria-pressed={savedFilter === filter} onClick={() => {
                      setSavedFilter(filter);
                      setPreviewId(undefined);
                      setShowNarrowPreview(false);
                    }}>{filter}<span className="queue-view-count">{library.counts[filter]}</span></button>)}
                </div>
              ) : !activeQueueView && QUEUE_VIEW_IDS.includes(section) ? (
                <div className="queue-views" role="group" aria-label="Review queue view">
                  {QUEUE_VIEWS.map((view) => (
                    <button key={view.id} type="button" className="queue-view" aria-pressed={section === view.id} title={view.title}
                      data-queue-view={view.id} disabled={viewBusy} onClick={() => { if (section !== view.id) openList(view.id); }}
                      onPointerEnter={() => onViewIntent(`section:${view.id}`)} onPointerLeave={() => onViewIntent(null)}>
                      {view.label}<span className="queue-view-count">{sidebarCounts[view.id]}</span>
                    </button>
                  ))}
                </div>
              ) : <p>
                  {section === 'all'
                      ? activeQueueView ? 'Your saved filters and sort order.' : 'Requested reviews, updates since your review, and work that blocks others.'
                    : section === 'response' ? 'Your PRs with changes requested or unresolved feedback from others.'
                    : section === 'starred' ? 'Your starred PRs, saved on this computer. Stacks stay together.'
                    : section === 'stacks'
                      ? 'PRs that build on each other.'
                      : section === 'requested'
                        ? 'Your review requests. Changed PRs appear under Changed since explanation.'
                        : 'PR content or stack changes since your saved AI explanation.'}
              </p>}
              {section !== 'saved' && prefs && !loading && (
                <button type="button" className="queue-briefings-toggle" aria-controls={briefingFilterId}
                  aria-expanded={briefingFiltersOpen} onClick={() => setBriefingFiltersOpen(value => !value)}>
                  <BookOpen size={14} /> Briefings <ChevronDown size={12} />
                </button>
              )}
            </div>
            {section === 'requested' && !activeQueueView && (
              <TeamRequestsNote
                surface="review-requests"
                showsTeamRequests={!!prefs && notificationSettings(prefs).events['team-review-requested']}
              />
            )}
          </div>}
          {error && (
            <div className="workbench-notice error" role="alert">
              <AlertCircle size={16} />
              <span>{error}</span>
                {/GitHub.*(?:access|sign.in)|token|Resource not accessible/i.test(error) && (
                  <button onClick={() => setAuthOpen(true)}>Check GitHub access</button>
                )}
              {initializationFailed ? (
                <button disabled={initializing} onClick={() => void initialize()}>
                  {initializing ? 'Loading account and settings…' : 'Retry loading Gnosis'}
                </button>
              ) : (
                <button aria-label="Dismiss error" onClick={() => setError('')}>
                  <X size={14} />
                </button>
              )}
            </div>
          )}
          {!newWorkspace && <div className="queue-filters queue-list-filters">
            <label className="queue-search">
              <Search size={15} />
              <input
                ref={searchInput}
                aria-label={section === 'saved' ? 'Search saved reviews' : 'Search PRs and stacks'}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'ArrowDown' || e.key === 'Enter') {
                    e.preventDefault();
                    if (section === 'saved') {
                      focusSavedRow(saved[0]);
                      return;
                    }
                    const first = orderedItems.at(0);
                    if (first) {
                      pendingRowFocus.current = first.subject.id;
                      setSelected(first.subject.id);
                      rowButtons.current.get(first.subject.id)?.focus();
                    }
                  } else if (e.key === 'Escape') {
                    setQuery('');
                    searchInput.current?.blur();
                  }
                }}
                placeholder={section === 'saved' ? 'Search saved reviews…' : 'Search queue…'}
                value={query}
                onChange={(e) => {
                  if (section === 'saved') { setPreviewId(undefined); setShowNarrowPreview(false); }
                  setQuery(e.target.value);
                }}
              />
              {!query && <kbd aria-hidden="true">/</kbd>}
            </label>
            {section === 'saved' ? (
              <SearchableSelect label="Filter saved repository" repositoryOptions value={savedRepo}
                onValueChange={repo => { setSavedRepo(repo); setPreviewId(undefined); setShowNarrowPreview(false); }}
                options={[{ value: 'all', label: 'All repositories' }, ...library.repositories.map(value => ({ value, label: value }))]} />
            ) : (
              <SearchableSelect
                label="Filter repository"
                repositoryOptions
                value={filters.repos?.length ? '' : repo}
                triggerLabel={filters.repos?.length ? `Repositories · ${filters.repos.length}` : undefined}
                onValueChange={value => value === 'multiple' ? setReviewTask('repos') : setRepo(value)}
                options={[{ value: 'all', label: 'All repositories' }, { value: 'multiple', label: 'Choose multiple…' }, ...repos.map(r => ({ value: r, label: r }))]}
              />
            )}
            {section !== 'saved' && (
              <Popover.Root open={filtersOpen} onOpenChange={setFiltersOpen}>
                <Popover.Trigger asChild>
                  <button className="queue-filter-toggle">
                    <SlidersHorizontal size={14} /> Filters{filterCount ? ` (${filterCount})` : ''}
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    // Activity detaches refs while hidden, so keep the last element.
                    ref={element => { if (element) filterPopover.current = element; }}
                    className="queue-filter-popover"
                    data-combobox-container="inside"
                    align="end"
                    sideOffset={8}
                    collisionPadding={16}
                    aria-label="Queue filters"
                    onEscapeKeyDown={event => {
                      if (event.target instanceof Element && event.target.closest('[data-slot="combobox-content"]'))
                        event.preventDefault();
                    }}
                  >
                    <div className="queue-filter-heading">
                      <strong>Filter PRs and stacks</strong>
                      <Popover.Close className="workbench-icon" aria-label="Close filters">
                        <X size={16} />
                      </Popover.Close>
                    </div>
                    <QueueFilterPanel filters={filters} items={queueItems} onChange={updateFilters} prInactivityDays={prefs?.prInactivityDays} hasRepositoryOverrides={Object.values(prefs?.repositorySettings ?? {}).some(s => s.prInactivityDays !== undefined)} onManageInactivity={() => { setFiltersOpen(false); openSettings('queue'); }} />
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            )}
            <PrListSortControl value={section === 'saved' ? savedSort : filters.sort} onChange={changeSort} savedReviews={section === 'saved'} disabled={viewBusy} />
            {section === 'saved' && <button className="workbench-icon queue-density" aria-pressed={narrowSaved ? showNarrowPreview : previewEnabled}
              aria-label="Saved review preview" title="Toggle saved review preview" onClick={() => {
                if (narrowSaved) {
                  setShowNarrowPreview(!showNarrowPreview);
                  setPreviewEnabled(true);
                } else setPreviewEnabled(!previewEnabled);
              }}><PanelRight size={16} /></button>}
            {section !== 'saved' && <QueueGroupControl value={filters.groupBy} onChange={groupBy => updateFilters({ groupBy })} disabled={viewBusy} />}
            {section !== 'saved' && (
              <button type="button" className="queue-filter-toggle queue-row-density" aria-pressed={dense}
                aria-label="Dense queue rows" title={dense ? 'Switch to Compact (two lines)' : 'Switch to Dense (one line)'}
                onClick={toggleDensity}>
                {dense ? <ChevronsUpDown size={15} /> : <ChevronsDownUp size={15} />}<span>{dense ? 'Dense' : 'Compact'}</span>
              </button>
            )}
            {section !== 'saved' && (
              <button type="button" className="workbench-icon queue-density" aria-pressed={showSummaries}
                aria-label="Inline summaries" aria-keyshortcuts="d" title={showSummaries ? 'Hide inline summaries (D)' : 'Show inline summaries (D)'}
                onClick={toggleSummaries}><AlignLeft size={16} /></button>
            )}
            {section !== 'saved' && auth?.authenticated && (
              <EntryActions label="Review queue actions" groups={[[{
                label: 'Mark visible PRs as read',
                disabled: readBusy || !items.some(item => item.unreadUrls?.length),
                run: () => changeRead([...new Set(items.flatMap(item => item.subject.members
                  .filter(member => matchesQueueFilters({ ...item, subject: { ...item.subject, members: [member] } }, matchFilters, Date.now(), auth.login, mergeStates))
                  .map(member => member.url)))], true),
              }]]} />
            )}
            {section !== 'saved' && auth?.authenticated && queue.savedViews && (
              <SaveViewControls view={activeQueueView} filters={filters} busy={viewBusy} onAction={viewAction} />
            )}
            {multiple && section !== 'saved' ? <div className="queue-selection-summary">
              <span role="status">{selectedItems.length} selected</span>
              <EntryActions label="Selected entry actions" groups={selectionGroups} description={selectionDescription} />
              <button type="button" className="workbench-icon" aria-label="Clear entry selection" title="Clear selection · Escape"
                onClick={() => { selection.clear(); rowButtons.current.get(selected ?? '')?.focus({ preventScroll: true }); }}><X size={15} /></button>
            </div> : <span
              className="queue-count sr-only"
                title={
                  section === 'saved'
                ? 'AI explanations saved on this computer'
                    : 'Each stack counts as one item. Counts use loaded GitHub data; built-in sidebar totals do not apply your other filters.'
                }
            >
              {section === 'saved' ? `${saved.length} reviews` : `${items.length} of ${activeQueueView ? queueItems.length : sidebarCounts[section]} items`}
            </span>}
          </div>}
          {!newWorkspace && section !== 'saved' && prefs && !loading && (
            <div id={briefingFilterId} hidden={!briefingFiltersOpen}>
              <BriefingStatusChips counts={briefingCounts} value={filters.briefing} budget={briefingBudget}
                onChange={chooseBriefing} onSettings={openBriefingSettings} />
            </div>
          )}
          {section !== 'saved' && filterCount > 0 && (
            <div className="queue-active-filters">
              {describeQueueFilters(filters).map(({ key, label }) => (
                <button
                  key={key}
                  className="queue-filter-chip"
                  aria-label={`Remove ${label} filter`}
                  onClick={() => updateFilters({ [key]: DEFAULT_QUEUE_FILTERS[key] })}
                >
                  {key === 'merge' && <ConflictIcon size={12} aria-hidden="true" />}
                  {label}
                  <X size={12} />
                </button>
              ))}
              <button onClick={resetFilters}>Clear filters</button>
            </div>
          )}
          {section !== 'saved' && filters.merge === 'conflicts' && auth?.login && !loading &&
            <MergeFilterStatus phase={mergePhase} computing={mergeUnsettled.computing} unchecked={mergeUnsettled.unchecked} />}
          {section !== 'saved' && filters.involvement === 'response' && auth?.login && <ResponseFilterStatus account={auth.login} members={responseMembers} incomplete={responseIncomplete} onUpdated={refreshResponseQueue} onUnavailableChange={setResponseUnavailable} />}
          {section !== 'saved' && (
            <p className="sr-only" id="queue-keyboard-help">
                <kbd>↑</kbd> <kbd>↓</kbd> or <kbd>j</kbd> <kbd>k</kbd> select · <kbd>Enter</kbd> open · <kbd>d</kbd> toggle summaries · <kbd>/</kbd>{' '}
                search · Shift-click or Shift+arrows select a range · Command/Control-click a title or PR number to open a tab · Command/Control-click a row background to toggle selection · Command/Control+A selects all · Escape clears selection
            </p>
          )}
          <div className="queue-content">
              <section
                className="queue-list"
                data-density={section === 'saved' ? undefined : dense ? 'dense' : 'compact'}
                aria-label={savedView ? 'Saved reviews' : 'Review queue'}
                ref={attachQueueScroll}
                onScroll={(event) => {
                  // Rows passing under a still pointer are not hovers.
                  openIntent.current?.intent.scrolled();
                  if (!attachedQueue.current) return;
                  queueScrollOffset.current = event.currentTarget.scrollTop;
                  if (historyLocation.current) {
                    historyLocation.current = { ...historyLocation.current, scroll: event.currentTarget.scrollTop };
                    // Record the position once scrolling pauses, not for every scroll event: each record renders the
                    // workspace tabs and saves recent visits. Any other record meanwhile carries the latest offset.
                    clearTimeout(scrollRecord.current);
                    scrollRecord.current = setTimeout(() => {
                      if (historyLocation.current) onNavigationChange?.(historyLocation.current);
                    }, SCROLL_RECORD_MS);
                  }
                }}
              >
              {onboarding.error && !onboarding.open && <p role="alert" className="setup-error">{onboarding.error}</p>}
              {onboarding.ready && onboarding.state.paused && !onboarding.open && !onboarding.state.completed && (
                <div className="setup-resume">
                  <span>{onboarding.state.draft?.local ? 'Local review setup paused.' : 'Review queue setup paused.'}</span>
                  <Button size="sm" variant="outline" data-setup-action="resume" onClick={onboarding.start}>Resume setup</Button>
                </div>
              )}
              {onboarding.offerTour && (
                <div className="setup-resume">
                  {suggestedReview ? <>
                    <span className="setup-suggestion">Suggested review · {suggestedReview.subject.title}</span>
                    <Button size="sm" onClick={() => {
                      onboarding.setOfferTour(false);
                      setSelected(suggestedReview.subject.id);
                      setOverviewTab('summary');
                      activate(suggestedReview);
                    }}>{suggestedReview.subject.kind === 'stack' ? 'Open stack' : 'Open PR'}</Button>
                  </> : <span>{localStart ? 'Local setup complete.' : prefs?.guestMode ? 'Choose a repository to compare two revisions.'
                    : items.length ? 'Open a PR to see its conversation and changes.' : 'Your queue is set up. You can open a PR by URL.'}</span>}
                  {!localStart && (prefs?.guestMode
                    ? <Button size="sm" onClick={() => setReviewTask('local')}>Review local changes</Button>
                    : !items.length && <Button size="sm" onClick={showPrField}>Open a PR</Button>)}
                  <Button size="sm" variant={prefs?.guestMode || !items.length || suggestedReview ? 'outline' : 'default'} onClick={onboarding.startTour}>Show walkthrough</Button>
                  <Button size="sm" variant="ghost" onClick={() => onboarding.setOfferTour(false)}>Not now</Button>
                </div>
              )}
              {onboarding.offerDesktop && (
                <div className="setup-resume" role="region" aria-label="Notifications setup">
                  <span>{isMac() ? 'Get notified when a PR needs you, and see what is waiting from the menu bar.' : 'Get notified when a PR needs you.'}</span>
                  <Button size="sm" onClick={onboarding.startDesktop}>Set up</Button>
                  <Button size="sm" variant="ghost" onClick={onboarding.dismissDesktopOffer}>Not now</Button>
                </div>
              )}
              {!localStart && (!gettingStartedVisible || queueFailed) && githubConnection}
              {gettingStartedVisible && !queueFailed && (
                <GettingStarted
                  provider={prefs.provider}
                  focusOnMount={showGettingStarted}
                  settingsOpen={settings}
                  localMode={localMode}
                  prForm={emptyStart && (inlineUrl || showUrl) ? prForm : null}
                  onSignIn={githubConnection ? () => setAuthOpen(true) : undefined}
                  onSetup={onboarding.ready ? onboarding.start : undefined}
                  onSampleSetup={onboarding.offerSetup ? onboarding.start : undefined}
                  setupPaused={onboarding.state.paused}
                  githubLogin={auth?.authenticated ? auth.login : null}
                  hasQueueItems={!emptyStart}
                  onSettings={() => openSettings('integrations')}
                  onRepositories={() => openSettings('repositories')}
                  onOpenPr={showPrField}
                  onLocal={() => setReviewTask('local')}
                  onDismiss={() => void dismissGettingStarted().then(() => {
                    requestAnimationFrame(() => searchInput.current?.focus());
                  })}
                />
              )}
              {loading ? (
                <LoadingState title="Loading review queue…" />
              ) : section === 'saved' ? (
                saved.length ? (
                  <VirtualSavedReviews entries={saved} focusRequest={focusSaved} scrollElement={queueScrollElement} renderRow={savedRow} />
                ) : (
                  <div className="queue-empty" role={filters.involvement === 'response' ? 'status' : undefined}>
                    <WorkbenchIcon name="history" size={24} />
                    <h2>{savedFiltered ? 'No matching saved reviews' : 'No saved reviews yet'}</h2>
                    <p>{savedFiltered ? 'Clear the search and filters to see all saved reviews.' : 'When you generate an explanation, Gnosis saves the review on this computer.'}</p>
                    <Button variant="outline" size="sm" onClick={savedFiltered ? resetSaved : showPrField}>
                      {savedFiltered ? 'Clear filters' : 'Open a pull request'}
                    </Button>
                  </div>
                )
              ) : items.length ? (
                  <VirtualReviewQueue
                    dense={dense}
                    showSummaries={showSummaries}
                    items={orderedItems}
                    groups={queueLayout.grouping}
                    onToggleGroup={toggleGroup}
                    reveal={revealGroup}
                    selected={selected}
                    scrollElement={queueScrollElement}
                    onVisibleItemsChange={updateVisibleQueueIds}
                    onIntent={onQueueIntent}
                    onPointerInside={setPointerInQueue}
                    measurements={queueMeasurements}
                    initialOffset={queueScrollOffset.current}
                    renderRow={row}
                  />
              ) : gettingStartedVisible && !queueFailed ? null : (
                <div className="queue-empty" role={filters.involvement === 'response' ? 'status' : undefined} data-feedback={emptyFeedback}>
                  <Inbox size={24} />
                  <h2>
                    {initializationFailed ? 'Gnosis could not finish starting' : emptyStarred ? 'No starred PRs yet' : queueFailed
                      ? 'Queue could not be loaded'
                      : emptyFeedback ? (emptyFeedback === 'incomplete' ? 'Feedback is not fully checked' : 'No PRs need your response in this view')
                      : filters.merge === 'conflicts' && filterCount > 0 ? (mergeUnsettled.computing + mergeUnsettled.unchecked > 0 ? 'Merge state is not fully checked' : 'No PRs with merge conflicts') : filterCount > 0
                        ? 'No PRs match these filters'
                        : !auth?.authenticated
                          ? localStart ? 'Compare local changes' : 'Your GitHub queue is not connected'
                          : section !== 'all'
                            ? 'No PRs in this view'
                            : checkedEmpty ? 'You’re caught up'
                            : 'No pull requests in your queue'}
                  </h2>
                  <p>
                    {initializationFailed ? 'Retry to load your account, settings and review queue.' : emptyStarred ? 'Star a PR to pin it in your queue and find it here.' : queueFailed
                      ? 'Retry the queue, open a PR by URL or go to Saved reviews.'
                      : filters.involvement === 'response' ? (responseUnavailable > 0
                        ? 'Gnosis couldn’t check feedback on every PR. Refresh the queue to try again.'
                        : responseIncomplete > 0 ? 'No matches so far. Some PRs still need a feedback check.' : 'The checked PRs have no changes requested or unresolved feedback from others.')
                      : filters.merge === 'conflicts' && filterCount > 0 ? (mergeUnsettled.computing + mergeUnsettled.unchecked > 0 ? 'No conflicts found so far. Some PRs still need a merge status from GitHub.' : 'GitHub reports no merge conflicts for the PRs that match your other filters.') : filterCount > 0
                        ? 'Try fewer filters or a wider date range. A stack appears when at least one open PR matches every filter.'
                        : !auth?.authenticated
                          ? prefs?.guestMode
                            ? 'Choose a Git repository on this computer and compare two revisions. Find past explanations in Saved reviews.'
                            : 'Connect GitHub above, or review local changes from the sidebar.'
                          : section !== 'all'
                            ? 'Try the full review queue to see other changes.'
                            : suggestRepositories ? 'Your PRs and review requests appear here automatically. Follow a repository to include its other open PRs.'
                            : inactivityDays && checkedEmpty
                              ? `Check the ${inactivityDays}-day inactivity limit in Queue settings and any repository overrides. These limits don’t apply to starred PRs.`
                              : checkedEmpty ? 'No open pull requests match your queue settings. You can check again or open a PR by URL.'
                              : 'Open a pull request by URL, or add repositories to follow in Settings. Dependabot PRs are hidden by default.'}
                  </p>
                  {suggestRepositories && <Button size="sm" onClick={() => openSettings('repositories')}>Choose repositories</Button>}
                  {checkedEmpty && !suggestRepositories && <Button size="sm" variant="outline" disabled={refreshing} onClick={() => void refresh(true)}>
                    <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} /> Check again
                  </Button>}
                  <Button
                    variant={localStart ? 'default' : 'outline'}
                    size="sm"
                    disabled={initializationFailed && initializing}
                    onClick={() => {
                      if (initializationFailed) void initialize();
                      else if (queueFailed) void refresh(true);
                      else if (filterCount > 0) {
                        resetFilters();
                      } else if (section !== 'all') resetFilters();
                      else if (!auth?.authenticated) setReviewTask('local');
                      else openSettings();
                    }}
                  >
                    {initializationFailed ? 'Retry loading account and settings' : queueFailed
                      ? 'Retry queue'
                      : filters.involvement === 'response' ? 'Back to review queue' : filterCount > 0
                        ? 'Clear filters'
                        : section !== 'all'
                          ? 'Show review queue'
                          : !auth?.authenticated
                            ? 'Review local changes'
                            : 'Queue settings'}
                  </Button>
                </div>
              )}
              {localStart && githubConnection}
              {queue.warnings.length > 0 && (
                <details className="queue-warnings">
                  <summary>
                    <AlertCircle size={14} />
                    Your queue may be incomplete ({queue.warnings.length})
                  </summary>
                  {queue.warnings.map((w, i) => (
                    <p key={i}>{w}</p>
                  ))}
                </details>
              )}
            </section>
            {section === 'saved' && previewEnabled && (!narrowSaved || showNarrowPreview) && previewEntry && savedGroup && !loading && !subjectOpen && !hidden && !tool && (
              <div className="saved-inspector">
                <SavedPreview key={previewEntry.id} entry={previewEntry} group={savedGroup} actions={savedActions}
                  choose={entry => setPreviewId(entry.id)}
                  close={() => {
                    if (!narrowSaved) setPreviewEnabled(false);
                    setShowNarrowPreview(false);
                    setFocusSaved({ id: savedHead.id });
                  }} />
              </div>
            )}
            {selectedItem && items.some((i) => i.subject.id === selected) && section !== 'saved' && (
              <aside className="briefing-panel" aria-label="Change briefing">
                <div className="briefing-top">
                  <BookOpen size={14} /> Briefing
                  <span className="briefing-position">{selectedPosition >= 0 && `${selectedPosition + 1} / ${orderedItems.length}`}</span>
                  <button type="button" className="workbench-icon" aria-label="Previous briefing" title="Previous briefing (K)"
                    disabled={selectedPosition <= 0} onClick={() => moveSelection(-1)}><ArrowUp size={15} /></button>
                  <button type="button" className="workbench-icon" aria-label="Next briefing" title="Next briefing (J)"
                    disabled={selectedPosition < 0 || selectedPosition >= orderedItems.length - 1} onClick={() => moveSelection(1)}><ArrowDown size={15} /></button>
                  <button className="workbench-icon" aria-label="Close briefing" title="Close briefing (Esc)" onClick={closeBriefing}>
                    <X size={16} />
                  </button>
                </div>
                <div ref={briefingBody} className="briefing-body">
                  <h2>{selectedItem.subject.title}</h2>
                  <div className="briefing-identity">
                    <SubjectIcon kind={selectedItem.subject.kind === 'stack' ? 'stack' : 'pr'} pr={selectedItem.subject.members[0]} />
                    {selectedItem.subject.kind === 'stack' ? `${selectedItem.subject.members.length} PRs` : `#${selectedItem.subject.members[0].number}`}
                    {' · '}{[...new Set(selectedItem.subject.members.map(m => m.repo))].join(', ')}
                    {' · '}{[...new Set(selectedItem.subject.members.map(m => m.author))].join(', ')}
                  </div>
                  {matchingCount !== undefined && matchingCount < selectedItem.subject.members.length && (
                    <p className="queue-stack-matches">{matchingCount} of {selectedItem.subject.members.length} PRs match</p>
                  )}
                  {!!selectedItem.snoozedUrls?.length && <p className="queue-stack-matches">{selectedItem.snoozedUrls.length} of {selectedItem.subject.members.length} PRs snoozed</p>}
                  {Object.entries(selectedItem.back ?? {}).map(([url, back]) => back && (
                    <p key={url} className="queue-snooze-back"><AlarmClock size={13} aria-hidden="true" />{backLine(back)}</p>
                  ))}
                  {fallbackReview && (savedSummary?.id === fallbackReview.id || fallbackReview.summary) && (
                    <section className="saved-briefing" aria-label="Saved review summary">
                      <h3>From saved review</h3>
                      <p className="text-xs text-muted-foreground">
                        Saved {timeAgo(fallbackReview.savedAt)} ·{' '}
                        {fallbackReview.snapshot
                          ? fallbackReview.snapshot.fingerprint === fingerprint(selectedItem.subject)
                            ? 'Matches the last queue update; latest changes are not verified.'
                            : 'The queue has changed since this review.'
                          : 'Could not check whether this explanation includes the latest changes.'}
                      </p>
                      <Markdown className="briefing-summary">
                        {savedSummary?.id === fallbackReview.id ? savedSummary.summary : (fallbackReview.summary ?? '')}
                      </Markdown>
                      {savedSummary?.id === fallbackReview.id && savedSummary.focus && (
                        <>
                          <h3>Where to focus</h3>
                          <Markdown className="briefing-summary">{savedSummary.focus}</Markdown>
                        </>
                      )}
                    </section>
                  )}
                  {selectedItem.briefing?.status === 'ready' ? (
                    <Markdown className="briefing-summary">{selectedItem.briefing.summary ?? ''}</Markdown>
                  ) : (
                    <div className="briefing-status">
                      <p>
                        {selectedItem.briefing?.status === 'generating'
                          ? 'Generating briefing…'
                          : selectedItem.briefing?.status === 'failed'
                            ? 'Briefing failed.'
                            : selectedItem.briefing?.status === 'cancelled'
                              ? 'Briefing cancelled. Retry it from Activity.'
                              : selectedItem.briefing?.status === 'paused'
                                ? selectedItem.briefing.pauseReason === 'filter'
                                  ? 'Automatic briefing paused: outside your current filters.'
                                  : selectedItem.briefing.pauseDetail ?? 'Briefing is paused. Check Activity or briefing settings for details.'
                                : selectedItem.briefing?.status === 'queued' ? 'Briefing queued.' : 'No briefing yet.'}
                      </p>
                      {selectedItem.briefing?.status === 'failed' && selectedItem.briefing.error && (
                        <details className="status-diagnostics">
                          <summary>Technical details</summary>
                          <p>{selectedItem.briefing.error}</p>
                        </details>
                      )}
                      {selectedItem.briefing?.status === 'paused' && (
                        <button onClick={() => openSettings()}>Manage briefings</button>
                      )}
                      {selectedItem.briefing?.status === 'failed' && (
                        <button
                          onClick={() =>
                            void window.electronAPI
                              .workbenchBriefing(selectedItem.subject.id)
                              .then(next => workbenchStore.apply(next))
                              .catch((e: unknown) => setError(String(e)))
                          }
                        >
                          Retry briefing
                        </button>
                      )}
                    </div>
                  )}
                  {selectedItem.subject.kind === 'stack' && (
                    <div className="briefing-signals"><SubjectSignalWords subject={selectedItem.subject} account={statusAccount} /></div>
                  )}
                  <div className="briefing-stack-heading">
                    <h3>{selectedItem.subject.kind === 'stack' ? 'Stack order' : 'Pull request'}</h3>
                    {selectedItem.subject.kind === 'stack' && (
                      <button type="button" aria-expanded={showMemberStatus} aria-controls={stackMembersId}
                        onClick={() => setShowMemberStatus(value => !value)}>
                        {showMemberStatus ? 'Hide details' : 'Show details'}
                      </button>
                    )}
                  </div>
                  <div id={stackMembersId} className={`stack-members${selectedItem.subject.kind === 'stack' && !showMemberStatus ? ' briefing-members-compact' : ''}`}>
                    {selectedItem.subject.members.map(m => (
                      <div key={m.url} className="stack-member">
                        <div className="briefing-member">
                          <a
                            title={m.title}
                            href={m.url}
                            onClick={(e) => {
                              e.preventDefault();
                              void window.electronAPI.openExternal(m.url);
                            }}
                          >
                            <SubjectIcon kind="pr" pr={m} decorative /><span className="briefing-number">#{m.number}</span> {m.title}
                          </a>
                          <PrLabels members={[m]} />
                          <p>
                            {m.merged ? 'Merged' : m.isDraft ? 'Draft' : m.state === 'open' ? 'Open' : 'Closed'} ·{' '}
                            {/* The row's own words (components/QueueMetadata.tsx), from the same signals as its row. */}
                            {statusErrors[m.url] && !statuses[m.url]
                              ? 'Status unavailable'
                              : <SubjectSignalWords subject={{ id: m.url, kind: 'pr', title: m.title, members: [m], edges: [], warnings: [] }} account={statusAccount} />}
                          </p>
                          {selectedItem.subject.edges
                            .filter((edge) => edge.child === m.url)
                            .map((edge) => (
                              <p key={edge.parent} className="stack-dependency">
                                Builds on{' '}
                                <a
                                  href={edge.parent}
                                  onClick={(event) => {
                                    event.preventDefault();
                                    void window.electronAPI.openExternal(edge.parent);
                                  }}
                                >
                                  #{edge.parent.split('/').at(-1)}
                                </a>
                              </p>
                            ))}
                          {statusErrors[m.url] && (
                            <div className="member-status-error" role="status">
                              <p>{githubFailureMessage(statusErrors[m.url])}</p>
                              <button onClick={() => setStatusAttempt((n) => n + 1)}>Retry status</button>
                              <details className="status-diagnostics">
                                <summary>Technical details</summary>
                                <p>{statusErrors[m.url]}</p>
                              </details>
                            </div>
                          )}
                          {selectedItem.subject.kind === 'stack' && (
                              <button className="briefing-member-open" {...tabLink(tabs, () => ({ kind: 'home', subject: focusStackPr(selectedItem, m) }))} title={`Open PR #${m.number}`}
                                onClick={() => {
                                  setError('');
                                  setOpenedItem(focusStackPr(selectedItem, m));
                                }}
                              >
                                <span className="sr-only">Open this PR</span><ArrowRight size={14} />
                              </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  {selectedItem.briefing?.status === 'ready' && !!selectedItem.briefing.priorities?.length && (
                    <>
                      <h3>What to check</h3>
                      <ul>
                        {selectedItem.briefing.priorities.map((p) => (
                          <li key={p}>{p}</li>
                        ))}
                      </ul>
                    </>
                  )}
                  {selectedItem.briefing?.status === 'ready' && !!selectedItem.briefing.systems?.length && (
                    <>
                      <h3>Affected systems</h3>
                      <div className="briefing-tags">
                        {selectedItem.briefing.systems.map((s) => (
                          <span key={s}>{s}</span>
                        ))}
                      </div>
                    </>
                  )}
                  {briefingSelection && (
                    <p className="briefing-model" aria-label="Briefing model">
                      Briefing model: {briefingModelLabel}
                    </p>
                  )}
                  {selectedItem.subject.warnings.map((w) => (
                    <p className="workbench-notice" key={w}>
                      {w}
                    </p>
                  ))}
                  <details className="grouping-controls">
                    <summary>
                      <Link2 size={14} />
                      Correct stack grouping
                    </summary>
                    <p>
                        A parent PR contains work that another PR builds on. Choose the dependent PR and paste its
                        parent’s full GitHub URL.
                    </p>
                    <input
                      aria-label="Parent PR URL"
                      placeholder="Parent PR URL"
                      value={parentUrl}
                      onChange={(e) => setParentUrl(e.target.value)}
                    />
                    <SearchableSelect label="Dependent PR" value={childUrl} onValueChange={setChildUrl}
                      placeholder="Choose dependent PR"
                      options={selectedItem.subject.members.map(m => ({ value: m.url, kind: 'pr' as const, pr: m, label: `#${m.number} ${m.title}` }))}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={grouping || !parentUrl.trim() || !selectedItem.subject.members.some(member => member.url === childUrl)}
                      onClick={() => void correct('link')}
                    >
                      Link parent
                    </Button>
                    {selectedItem.subject.edges.map((e) => (
                        <button
                          key={e.child}
                          disabled={grouping}
                          onClick={() => void correct('unlink', e.parent, e.child)}
                        >
                        Separate #{e.child.split('/').at(-1)} from #{e.parent.split('/').at(-1)}
                      </button>
                    ))}
                  </details>
                </div>
                <div className="briefing-actions">
                  {selectedItem.review?.status === 'completed' && (
                    <Button size="sm" data-open-explanation={previousExplanation ? 'previous' : 'current'}
                      {...tabLink(tabs, { kind: 'review', reviewId: selectedItem.review.id })}
                      onClick={() => { if (selectedItem.review) void open(selectedItem.review); }}>
                      <BookOpen size={14} />
                      {previousExplanation
                        ? 'Open previous explanation' : 'Open AI explanation'}
                    </Button>
                  )}
                  <Button size="sm" data-open-subject={selectedItem.subject.kind} variant={selectedItem.review?.status === 'completed' ? 'ghost' : 'default'} {...tabLink(tabs, { kind: 'home', subject: selectedItem })} onClick={() => activate(selectedItem)}>
                    {selectedItem.subject.kind === 'stack' ? 'Open stack' : 'Open PR'}
                    <ArrowRight size={14} />
                  </Button>
                  {briefingStar && <button className="workbench-icon briefing-star" title={briefingStar.label} aria-label={briefingStar.label}
                    disabled={briefingStar.disabled} onClick={() => briefingStar.run()}><Star size={16} fill={briefingStarred ? 'currentColor' : 'none'} /></button>}
                  {briefingStar && canSnooze(selectedItem.subject.members) && <button className="workbench-icon" title="Snooze (Z)" aria-label="Snooze this entry"
                    onClick={() => snoozeEntries([selectedItem])}><AlarmClock size={16} /></button>}
                </div>
              </aside>
            )}
          </div>
          </></Activity>}
        </main>
        </div>}
      </Activity>
      </TitlebarScope>
      </div>
      </div>
      {onboarding.open && onboarding.state.draft && <OnboardingSetup draft={onboarding.state.draft} onChange={onboarding.change}
        onPause={() => void onboarding.pause()} onApply={() => { void onboarding.apply().then(next => {
          if (!next) return;
          setPrefs(next); closeSubject(); setSavedView(false); setMutedOpen(false); setSelected(null);
          filtersLoaded.current = false; pendingFilters.current = null; releaseFilters();
          void refresh().then(() => {
            if (filtersLoaded.current) return;
            setFilters(normalizeQueueFilters(workbenchStore.getQueue().filters));
            filtersLoaded.current = true;
          });
        }); }} onConnect={() => setAuthOpen(true)} login={auth?.authenticated ? auth.login : null}
        items={queue.items} saving={onboarding.saving} saveError={onboarding.error}
        desktop={onboarding.state.desktop} onDesktopOutcome={onboarding.desktopOutcome} />}
      {onboarding.desktopOpen && <DesktopSetupDialog platform={rendererPlatform()} state={onboarding.state.desktop}
        onOutcome={onboarding.desktopOutcome} onClose={onboarding.closeDesktop} />}
      {sampleOpen && <SampleReviewDialog onSetup={onboarding.offerSetup ? onboarding.start : undefined} onClose={() => setSampleOpen(false)} returnFocus={() => searchInput.current?.focus()} />}
      {onboarding.tourOpen && <GuidedTour
        onSample={() => { onboarding.endTour(); setSampleOpen(true); }}
        step={onboarding.state.tourStep ?? 0} stacked={summaryItem?.subject.kind === 'stack'} local={prefs?.guestMode || !auth?.authenticated}
        onShowMenubar={offerMenubarTourStop({ platform: rendererPlatform(), local: !!prefs?.guestMode || !auth?.authenticated, prefs, desktop: onboarding.state.desktop }) ? () => window.electronAPI.showMenubarPanel() : undefined}
        onStep={onboarding.tourStep} onClose={onboarding.endTour} prepare={step => {
          // The queue steps, and the menu bar stop after them, show the queue.
          if (step === 0 || step === 4) { closeSubject(); setSavedView(false); setMutedOpen(false); return true; }
          const item = summaryItem ?? orderedItems[0];
          if (!item) return false;
          setOpenedItem(item);
          setOverviewTab(step === 1 ? 'summary' : step === 2 ? 'changes' : 'explanation');
          return true;
        }} />}
      <GitHubAuthDialog
        open={authOpen || connectionRequired}
        connectionRequired={connectionRequired}
        onOpenChange={(next) => {
          if (!next) setAuthStart(false);
          setAuthOpen(next);
        }}
        startSignIn={authStart === 'sign-in'}
        startToken={authStart === 'token'}
        onSignInStarted={() => setAuthStart(false)}
        onConnected={syncAuth}
        onSignedOut={async () => {
          onAccount?.('local');
          setAuth({ authenticated: false, login: null });
          closeSubject();
          setSelected(null);
          setFiltersOpen(false);
          setAuthOpen(true);
          if (prefs) {
            const next = { ...prefs, guestMode: false };
            setPrefs(next);
            await savePrefs(next);
          }
          void refresh();
        }}
        onContinueLocally={async () => {
          const current = await window.electronAPI.loadPreferences();
          await savePrefs({ ...current, guestMode: true });
          setAuthOpen(false);
        }}
        login={auth?.login}
        prUrl={summaryItem?.subject.members[0].url ?? (url.trim() || undefined)}
      />
      {(settings || settingsMounted) && (
      <Suspense fallback={null}>
      <SettingsDialog
        initialSection={settingsSection}
        onReplayOnboarding={replayGettingStarted}
        onShowWalkthrough={() => { setSettings(false); onboarding.startTour(); }}
        onDesktopSetup={() => { setSettings(false); onboarding.startDesktop(); }}
        open={settings}
        onOpenChange={(open) => {
          setSettings(open);
          if (!open)
            void window.electronAPI.loadPreferences().then((p) => {
              setPrefs(p);
              void refresh();
            });
        }}
      />
      </Suspense>
      )}
      {explanationSetup && (
        <ExplanationSetupDialog
          requests={explanationSetup.requests}
          focus={explanationSetup.focus}
          onGenerate={async request => { await runExplanation(request); }}
          onClose={started => {
            setupOpen.current = false;
            setupResolver.current = undefined;
            setExplanationSetup(undefined);
            explanationSetup.resolve(started);
          }}
        />
      )}
      {prefs && !hidden && (reviewTask || (showUrl && !emptyStart && !prefillReviewId && !loading)) && (
        <OpenReviewDialog
          task={reviewTask ?? 'pr'}
          onTask={next => {
            setReviewTask(next);
            if (!next) { setShowUrl(false); setUrlError(''); setUrl(''); }
          }}
          members={queueItems.flatMap(item => item.subject.members)}
          statuses={statuses}
          repositories={filters.repos ?? (repo === 'all' ? [] : [repo])}
          onApply={selectedRepos => {
            if (viewBusyRef.current) return;
            leaveSubject();
            setTool(null);
            setSavedView(false);
            const only = selectedRepos.length === 1 ? selectedRepos[0] : undefined;
            updateFilters(only
              ? { repo: repos.find(name => name.toLowerCase() === only) ?? only }
              : { repo: 'all', repos: selectedRepos });
            setReviewTask(undefined);
            setShowUrl(false);
            setUrlError('');
          }}
          authenticated={!!auth?.authenticated}
          onAccount={() => setAuthOpen(true)}
          inputRef={pickerInput}
          initialUrl={url}
          opening={openingPr}
          error={urlError}
          clearError={() => setUrlError('')}
          onOpen={target => { setUrl(target); void openPrUrl(target); }}
          prefs={prefs}
          settingsOpen={settings}
          onSetup={() => openSettings('integrations')}
          onLocal={(localUrl, tools, provider) => {
            const request = startRequest(localUrl, undefined, tools);
            if (!request) return;
            if (provider) {
              const savedModel = prefs.localExplanationPreferences?.[localUrl.split('#')[0]];
              const selection = savedModel?.provider === provider && savedModel.model ? savedModel : prefs;
              Object.assign(request, normalizeModelSelection(provider, selection.model));
              request.effort = selection.effort ?? prefs.effort;
              request.explanationModelChosen = true;
            }
            setReviewTask(undefined);
            setShowUrl(false);
            setUrlError('');
            void configureExplanations([request]);
          }}
        />
      )}
    </div>
    </LocalPrLinksRefContext.Provider>
    </LocalPrLinksContext.Provider>
    </PrReadContext.Provider>
  );
}

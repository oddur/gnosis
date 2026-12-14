import type { ExplanationStartFocus } from '../components/ExplanationSetupDialog';
import { useRenderSpan } from '../lib/perf-spans';
import { prMetadataItem } from '../lib/deep-link-routing';
import type { GitHubSyncStatusProps } from '../components/GitHubSyncStatus';
import { subjectIcons, workbenchIcons, workspaceSections } from '../lib/interface-icons';

import { homeVisit, reviewVisit, type RecentVisit } from '../lib/recently-viewed';

import { useCommandScope, type AppCommand } from '../lib/command-center';
import { useWorkspaceNavigation } from '../lib/workspace-navigation';
import type { SettingsSection } from '../components/SettingsDialog';
import { workspaceOpensSubject } from '../lib/workspace-tabs';
import type { SearchDestination } from '../lib/command-search';
import { ReviewDraftBoundary } from '../lib/session-drafts';

import type { ActivityTask } from '../lib/activity';
import { Activity, memo, Suspense, useState, useEffect, useCallback, useRef, useLayoutEffect } from 'react';
import { HomePage } from './pages/HomePage';
import { TitlebarHistory, TitlebarScope } from '../components/AppTitlebar';
import { ReviewPage } from './lazy-screens';
import { LoadingState } from '../components/LoadingState';
import { Button } from '../components/ui/button';
import { UpdateBanner } from '../components/UpdateBanner';
import type { ReviewGuide } from '../lib/types';
import { toast } from '../components/ui/toast';

import { focusStackPr } from '../lib/stack-workspace';
import { normalizeQueueFilters } from '../lib/queue-filters';
import { workbenchStore } from '../lib/workbench-store';
import type { WorkbenchQueue } from '../lib/workbench';
import { isLocalUrl } from '../lib/local-url';
import { rememberExplanation, loadExplanation, peekExplanation, reloadExplanation, type ExplanationDestination } from '../lib/explanation-workspace';
import { navigationStart, predictor } from '../lib/predictions';
import {
  createNavigationHistory,
  locationKey,
  type AppLocation,
  type HomeLocation,
  type HistoryDirection,
} from '../lib/navigation-history';
import { useHistoryInput } from '../lib/use-history-input';

type Page = 'home' | 'review';

export interface WorkspaceController {
  navigate: (target: SearchDestination) => Promise<void>;
  openRecent: (visit: RecentVisit) => Promise<void>;
  openActivity: (task: ActivityTask) => Promise<void>;
}
interface Props {
  /** The window's first tab: it keeps its queue behind a PR whatever it opened onto, so the window always has one. */
  firstTab?: boolean;
  id: string;
  initial?: import('../lib/workspace-tabs').WorkspaceTarget;
  /** What the home tab shows when nothing names a list; the window decides it from its other tabs. */
  homeDefault?: 'overview' | 'queue';
  recentlyViewed: ReturnType<typeof import('../lib/recently-viewed').createRecentlyViewed>;
  register: (id: string, controller: WorkspaceController) => () => void;
  onLocation: (id: string, location: AppLocation, title?: string) => void;
  onStatus: (id: string, status?: 'opening' | 'error') => void;
  onAccount: (account: string, resume?: import('../lib/workspace-tabs').WorkspaceTarget) => void;
  setActivityOpen: (open: boolean) => void;
  onSyncStatus: (status: GitHubSyncStatusProps | undefined) => void;
}
export const ReviewWorkspace = memo(function ReviewWorkspace({
  id,
  initial,
  firstTab = false,
  homeDefault,
  recentlyViewed,
  register,
  onLocation,
  onStatus,
  onAccount,
  setActivityOpen,
  onSyncStatus,
}: Props) {
  useRenderSpan('workspace render');
  const [navigationHistory] = useState(() => createNavigationHistory<AppLocation>(locationKey));
  const [homeRestoration, setHomeRestoration] = useState<{ location: HomeLocation; nonce: number }>();
  const lastHome = useRef<HomeLocation | undefined>(undefined);
  const historyAccount = useRef<string | undefined>(undefined);
  const restorationNonce = useRef(0);
  const pendingHistory = useRef<string | undefined>(undefined);
  const displayedLocation = useRef<AppLocation | undefined>(undefined);
  const cancelHistoryLoad = useCallback(() => {
    if (pendingHistory.current && displayedLocation.current) navigationHistory.restore(displayedLocation.current);
    pendingHistory.current = undefined;
  }, [navigationHistory]);
  const initialRecorded = useRef(false);
  // A tab other than the first that opens onto a PR does not render its queue behind it until the reader goes back
  // to the queue: each hidden queue held about 10 MB of rows and React state (#355). The queue still shows while the
  // PR opens, and is kept once the reader chooses to go to it. The first tab always keeps its queue, so the window's
  // queue is ready behind whatever it shows.
  const [queueDeferred, setQueueDeferred] = useState(() => !firstTab && !!initial && workspaceOpensSubject(initial));
  const [initialError, setInitialError] = useState('');
  const initialAttempt = useRef(0);
  const openingInitial = useRef(false);
  const failedInitial = useRef(false);
  const recordHome = useCallback(
    (home: HomeLocation, mutedUrls?: Set<string>) => {
      if (home.item) setQueueDeferred(false);
      if (initial && !initialRecorded.current) {
        if (workspaceOpensSubject(initial) && !home.item) return;
        initialRecorded.current = true;
      }
      if ((openingInitial.current || failedInitial.current) && home.item) {
        initialAttempt.current++;
        navigationVersion.current++;
        openingInitial.current = false;
        failedInitial.current = false;
        setInitialError('');
        onStatus(id);
      }
      const location: AppLocation = { page: 'home', home };
      onLocation(id, location);
      if (pendingHistory.current) {
        // A new user destination supersedes an in-flight saved-review load.
        if (!displayedLocation.current || locationKey(location) === locationKey(displayedLocation.current)) return;
        navigationVersion.current++;
        pendingHistory.current = undefined;
        navigationHistory.restore(displayedLocation.current);
      }
      if (historyAccount.current !== home.account) {
        navigationHistory.clear();
        historyAccount.current = home.account;
      }
      recentlyViewed.scope(home.account);
      if (mutedUrls) recentlyViewed.hide(mutedUrls);
      recentlyViewed.record(homeVisit(home));
      lastHome.current = home;
      navigationHistory.record(location);
      displayedLocation.current = location;
    },
    [navigationHistory, recentlyViewed, id, onLocation]
  );
  const [homeCommand, setHomeCommand] = useState<{
    destination: Extract<SearchDestination, { kind: 'home' }>;
    nonce: number;
  }>();
  const [reviewCommand, setReviewCommand] = useState<{
    destination: Extract<SearchDestination, { kind: 'review' }>;
    nonce: number;
  }>();
  const [explanationDestination, setExplanationDestination] = useState<ExplanationDestination>();
  const [page, setPage] = useState<Page>('home');
  // Once shown, the queue stays mounted behind saved reviews so returning keeps its state and scroll.
  const [homeMounted, setHomeMounted] = useState(false);
  if (page === 'home' && !homeMounted) setHomeMounted(true);
  const [reviewOrigin, setReviewOrigin] = useState<{ name: string; reviews: { id: string; title: string }[] }>({
    name: 'Review queue',
    reviews: [],
  });
  const navigationVersion = useRef(0);

  const [destination, setDestination] = useState<{
    subjectId?: string;
    slideId?: string;
    explore?: boolean;
    nonce: number;
  }>({ nonce: 0 });

  // When a background auto-review completes, the history list will refresh itself
  // via the new-review-in-history event — handled in HomePage.
  const [review, setReview] = useState<ReviewGuide | null>(null);
  const [prefillPrUrl, setPrefillPrUrl] = useState<string | undefined>();
  const [prefillReviewId, setPrefillReviewId] = useState<string>();
  /** The option the prefilled setup focuses: "Change" on an explanation's shape line focuses Shape. */
  const [prefillFocus, setPrefillFocus] = useState<ExplanationStartFocus>();
  useEffect(() => {
    if (page !== 'review' || !review?.reviewId) return;
    const location: AppLocation = { page: 'review', reviewId: review.reviewId };
    if (pendingHistory.current) return;
    navigationHistory.record(location);
    displayedLocation.current = location;
    onLocation(id, location, review.prTitle);
    const visit = reviewVisit(review);
    if (visit) recentlyViewed.record(visit);
  }, [navigationHistory, recentlyViewed, page, review, id, onLocation]);

  async function moveHistory(direction: HistoryDirection) {
    const target = navigationHistory.move(direction);
    if (!target) return;
    // The reader chose where to go: the queue, once shown, is kept again (#355).
    setQueueDeferred(false);
    await openHistoryLocation(target);
  }
  async function openHistoryLocation(target: AppLocation, reportError = true) {
    pendingHistory.current = locationKey(target);
    const version = ++navigationVersion.current;
    try {
      // Resolve before replacing the screen, so a missing saved review cannot strand the user.
      const loaded = target.page === 'review' ? await loadExplanation(target.reviewId) : undefined;
      if (version !== navigationVersion.current) return;
      pendingHistory.current = undefined;
      setHomeCommand(undefined);
      setReviewCommand(undefined);
      setExplanationDestination(undefined);
      setPrefillPrUrl(undefined);
      setPrefillFocus(undefined);
      setDestination((d) => ({ nonce: d.nonce + 1 }));
      setActivityOpen(false);
      if (target.page === 'home') {
        setHomeRestoration({ location: target.home, nonce: ++restorationNonce.current });
        setReview(null);
        setPage('home');
      } else if (loaded) {
        setReview(loaded);
        setPage('review');
      }
    } catch (error) {
      if (version !== navigationVersion.current) return;
      pendingHistory.current = undefined;
      if (displayedLocation.current) navigationHistory.restore(displayedLocation.current);
      if (!reportError) throw error;
      toast.add({
        type: 'error',
        title: 'Could not open history item',
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }
  async function openRecent(visit: RecentVisit) {
    // The reader chose where to go: the queue, once shown, is kept again (#355).
    setQueueDeferred(false);
    if (visit.location.page === 'home' && visit.location.home.account !== historyAccount.current)
      throw new Error('This item belongs to a different GitHub account.');
    await openHistoryLocation(visit.location, false);
  }
  useHistoryInput((direction) => {
    void moveHistory(direction);
  });

  const handleReviewReady = useCallback(
    (r: ReviewGuide) => {
      navigationVersion.current++;
      cancelHistoryLoad();
      setHomeRestoration(undefined);
      setReviewCommand(undefined);
      setHomeCommand(undefined);
      setDestination((d) => ({ nonce: d.nonce + 1 }));
      setPrefillPrUrl(undefined);
      setPrefillFocus(undefined);
      rememberExplanation(r);
      if (isLocalUrl(r.prUrl)) {
        setExplanationDestination(undefined);
        setReview(r);
        setPage('review');
      } else {
        setExplanationDestination({
          review: r,
          command: { destination: { kind: 'review', reviewId: r.reviewId ?? '' }, nonce: Date.now() },
        });
        setPage('home');
      }
    },
    [cancelHistoryLoad]
  );

  async function openActivity(task: ActivityTask) {
    // The reader chose where to go: the queue, once shown, is kept again (#355).
    setQueueDeferred(false);
    if (task.kind === 'briefing') {
      navigationVersion.current++;
      cancelHistoryLoad();
      setHomeRestoration(undefined);
      setHomeCommand(undefined);
      setDestination((d) => ({ subjectId: task.subjectId, nonce: d.nonce + 1 }));
      setReview(null);
      setPage('home');
      setActivityOpen(false);
      return;
    }
    if (!task.reviewId) throw new Error('This task has no saved review.');
    await navigate({
      kind: 'review',
      reviewId: task.reviewId,
      slideId: task.slideId,
      explore: task.kind === 'exploration',
    });
    setActivityOpen(false);
  }

  function handleBack() {
    // The reader chose where to go: the queue, once shown, is kept again (#355).
    setQueueDeferred(false);
    navigationVersion.current++;
    cancelHistoryLoad();
    setExplanationDestination(undefined);
    setHomeCommand(undefined);
    setReviewCommand(undefined);
    setReview(null);
    if (lastHome.current) setHomeRestoration({ location: lastHome.current, nonce: ++restorationNonce.current });
    setPage('home');
  }

  function handleReReview(prUrl: string, previousReviewId?: string, focus?: ExplanationStartFocus) {
    setQueueDeferred(false);
    setPrefillReviewId(previousReviewId);
    setPrefillFocus(focus);
    navigationVersion.current++;
    cancelHistoryLoad();
    setHomeRestoration(undefined);
    setExplanationDestination(undefined);
    setHomeCommand(undefined);
    setReviewCommand(undefined);
    setPrefillPrUrl(prUrl);
    setReview(null);
    setPage('home');
  }

  const navigation = useWorkspaceNavigation();
  async function navigate(target: SearchDestination, restoring = false) {
    if (target.kind === 'home' && target.settings && navigation?.openSettings) {
      navigation.openSettings(target.settings as SettingsSection);
      return;
    }
    if (!restoring) {
      setQueueDeferred(false);
      initialAttempt.current++;
      openingInitial.current = false;
      initialRecorded.current = true;
      failedInitial.current = false;
      setInitialError('');
      onStatus(id);
    }
    const version = ++navigationVersion.current;
    cancelHistoryLoad();
    setHomeRestoration(undefined);
    if (target.kind === 'activity') {
      setActivityOpen(true);
      return;
    }
    if (target.kind === 'review') {
      // A saved review is ready at once when its document is already in memory, for example after a rest on its row.
      const arrival = `review:${target.reviewId}`;
      if (!restoring) predictor.navigate(arrival, navigationStart());
      const warm = review?.reviewId === target.reviewId || !!peekExplanation(target.reviewId);
      const loaded = review?.reviewId === target.reviewId ? review : await loadExplanation(target.reviewId);
      if (version !== navigationVersion.current) { predictor.abandon(arrival); return; }
      requestAnimationFrame(() => predictor.arrived(arrival, { loading: !warm }));
      setHomeCommand(undefined);
      if (isLocalUrl(loaded.prUrl)) {
        setExplanationDestination(undefined);
        setReview(loaded);
        setPage('review');
        setReviewCommand({ destination: target, nonce: Date.now() });
      } else {
        setExplanationDestination({ review: loaded, command: { destination: target, nonce: Date.now() } });
        setPage('home');
      }
      return;
    }
    let resolved = target;
    if (target.url) {
      const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(target.url);
      if (!match) throw Error('Enter a GitHub pull request URL.');
      const canonical = `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}`;
      const meta = await window.electronAPI.getPrMetadata(canonical);
      if (version !== navigationVersion.current) return;
      resolved = {
        kind: 'home',
        ...(target.open ? { open: target.open } : {}),
        subject: prMetadataItem({ host: 'github.com', owner: match[1], repo: match[2], number: Number(match[3]) }, meta),
      };
    }
    setHomeCommand({ destination: resolved, nonce: Date.now() });
    setPage('home');
  }
  useLayoutEffect(() => register(id, { navigate, openRecent, openActivity }));
  const started = useRef(false);
  const restoreInitial = async (attempt: number) => {
    if (!initial) return;
    if (initial.kind === 'location') return openHistoryLocation(initial.location, false);
    if (initial.kind !== 'restore') return navigate(initial, true);
    const saved = initial.saved;
    if (saved.reviewId) return navigate({ kind: 'review', reviewId: saved.reviewId }, true);
    if (!saved.home) return saved.destination ? navigate(saved.destination, true) : undefined;
    const { subjectId, url, ...home } = saved.home;
    // The queue on screen, even the copy saved last session, restores the tab before main's snapshot arrives. A PR
    // that copy does not have waits for the snapshot.
    const shown = workbenchStore.getStatus().loaded ? workbenchStore.getQueue() : undefined;
    const has = (queue: WorkbenchQueue) => [...queue.items, ...(queue.starredItems ?? []), ...(queue.stacks ?? []).map((subject) => ({ subject }))]
      .some((entry) => entry.subject.id === subjectId || entry.subject.members.some((m) => m.url === subjectId));
    const queue = shown && (!subjectId || has(shown)) ? shown : await window.electronAPI.workbenchSnapshot();
    if (attempt !== initialAttempt.current) return;
    const items = [...queue.items, ...(queue.starredItems ?? [])];
    for (const stack of queue.stacks ?? [])
      if (!items.some((item) => item.subject.id === stack.id)) items.push({ subject: stack, attention: 'other' });
    let item = items.find((i) => i.subject.id === subjectId);
    if (!item && subjectId) {
      const parent = items.find((i) => i.subject.members.some((m) => m.url === subjectId));
      const member = parent?.subject.members.find((m) => m.url === subjectId);
      if (parent && member) item = focusStackPr(parent, member);
    }
    if (subjectId && !item && url) return navigate({ kind: 'home', url }, true);
    if (subjectId && !item) {
      // The saved PR left the queue and has no link to open it by: the queue is where the tab opens. It records the
      // reader's moves from here, and is kept like any queue the reader has on screen (#355).
      initialRecorded.current = true;
      setQueueDeferred(false);
    }
    return openHistoryLocation(
      {
        page: 'home',
        home: { ...home, account: initial.account, filters: normalizeQueueFilters(home.filters), item: item ?? null },
      },
      false
    );
  };
  const retryInitial = async () => {
    if (openingInitial.current) return;
    const attempt = ++initialAttempt.current;
    openingInitial.current = true;
    setInitialError('');
    onStatus(id, 'opening');
    try {
      await restoreInitial(attempt);
      if (attempt === initialAttempt.current) onStatus(id);
    } catch (error) {
      if (attempt === initialAttempt.current) {
        failedInitial.current = true;
        setQueueDeferred(false);
        setInitialError(error instanceof Error ? error.message : String(error));
        onStatus(id, 'error');
      }
    } finally {
      if (attempt === initialAttempt.current) openingInitial.current = false;
    }
  };
  useEffect(() => {
    if (started.current || !initial) return;
    started.current = true;
    void retryInitial();
  }, [initial]);
  const commands: AppCommand[] = [
    {
      id: 'nav:queue',
      icon: workbenchIcons.queue,
      label: 'Go to review queue',
      keywords: 'home inbox all',
      perform: () => navigate({ kind: 'home', section: 'all' }),
    },
    {
      id: 'nav:starred',
      icon: workbenchIcons.starred,
      label: 'Go to starred PRs',
      keywords: 'favorites bookmarks pinned',
      perform: () => navigate({ kind: 'home', section: 'starred' }),
    },
    {
      id: 'nav:snoozed',
      icon: workbenchIcons.snoozed,
      label: 'Show snoozed PRs',
      keywords: 'snooze later hidden unsnooze wake',
      perform: () => navigate({ kind: 'home', section: 'snoozed' }),
    },
    {
      id: 'nav:muted',
      icon: workbenchIcons.muted,
      label: 'Manage muted PRs',
      keywords: 'hidden ignored unmute restore',
      perform: () => navigate({ kind: 'home', section: 'muted' }),
    },
    {
      id: 'nav:requested',
      icon: subjectIcons.pr,
      label: 'Show PRs to review',
      keywords: 'review requests requested assigned me',
      perform: () => navigate({ kind: 'home', section: 'requested' }),
    },
    {
      id: 'nav:response',
      icon: workspaceSections.feedback.icon,
      label: 'Show PRs to reply to',
      keywords: 'needs my response reply feedback changes requested unresolved my PRs',
      perform: () => navigate({ kind: 'home', section: 'response' }),
    },
    {
      id: 'nav:updated',
      icon: workbenchIcons.refresh,
      label: 'Show PRs changed since explanation',
      keywords: 'updated PRs changed new changes explanation',
      perform: () => navigate({ kind: 'home', section: 'updated' }),
    },
    {
      id: 'nav:stacks',
      icon: subjectIcons.stack,
      label: 'Go to stacks',
      keywords: 'dependencies',
      perform: () => navigate({ kind: 'home', section: 'stacks' }),
    },
    {
      id: 'nav:saved',
      icon: workbenchIcons.history,
      label: 'Go to saved reviews',
      keywords: 'history archive',
      perform: () => navigate({ kind: 'home', section: 'saved' }),
    },
    {
      id: 'nav:activity',
      icon: workbenchIcons.activity,
      label: 'Show Activity',
      keywords: 'background progress tasks jobs',
      perform: () => navigate({ kind: 'activity' }),
    },
    {
      id: 'nav:local',
      icon: workbenchIcons.localChanges,
      label: 'Review local changes',
      keywords: 'git working tree branch',
      perform: () => navigate({ kind: 'home', local: true }),
    },
    {
      id: 'nav:setup',
      icon: workbenchIcons.setup,
      label: 'Run setup again',
      keywords: 'onboarding tutorial first run',
      perform: () => navigate({ kind: 'home', onboarding: 'setup' }),
    },
    {
      id: 'nav:walkthrough',
      icon: workbenchIcons.help,
      label: 'Show walkthrough',
      keywords: 'tour tutorial onboarding help',
      perform: () => navigate({ kind: 'home', onboarding: 'tour' }),
    },
    ...['queue', 'repositories', 'review', 'appearance', 'integrations'].map((section) => ({
      id: `nav:settings:${section}`,
      icon: workbenchIcons.settings,
      label: `Settings · ${section}`,
      keywords: 'preferences model theme account',
      perform: () => navigate({ kind: 'home', settings: section }),
    })),
  ];

  useCommandScope('workspace', commands);
  return (
    <>
      {/* Update banner shows on the review page. On the home page,
          the newspaper "Extra" notice handles it instead. */}
      {page !== 'home' && <UpdateBanner />}
      <div className="workspace-content" data-open-error={initialError ? '' : undefined}>
        {initialError && (
          <div className="workspace-open-error" role="alert">
            <p>Could not open this review.</p>
            <Button size="sm" onClick={() => void retryInitial()}>
              Retry
            </Button>
            <Button size="sm" variant="outline" onClick={() => void navigate({ kind: 'home', section: 'all' })}>
              Review queue
            </Button>
            <details>
              <summary>Error details</summary>
              {initialError}
            </details>
          </div>
        )}
        {homeMounted && (
          <TitlebarScope active={page === 'home'}>
          <Activity mode={page === 'home' ? 'visible' : 'hidden'}>
          <HomePage
            onSyncStatus={onSyncStatus}
            onAccount={onAccount}
            onReviewReady={handleReviewReady}
            onReviewOriginChange={setReviewOrigin}
            prefillPrUrl={prefillPrUrl}
            prefillReviewId={prefillReviewId}
            prefillFocus={prefillFocus}
            initialSubjectId={destination.subjectId}
            deferQueue={queueDeferred}
            hidden={page !== 'home'}
            commandDestination={homeCommand}
            explanationDestination={explanationDestination}
            navigationRestoration={homeRestoration}
            homeDefault={homeDefault}
            onNavigationChange={recordHome}
            onShowActivity={() => setActivityOpen(true)}
          />
          </Activity>
          </TitlebarScope>
        )}
        {page === 'review' && review && (
          <TitlebarScope active>
          <ReviewDraftBoundary
            value={`${review.reviewId ?? review.prUrl}:${review.snapshot?.fingerprint ?? review.headSha ?? ''}`}
          >
            <Suspense fallback={<LoadingState title="Opening review…" />}>
            <ReviewPage
              key={`${review.reviewId ?? review.prUrl}:${review.snapshot?.fingerprint ?? review.headSha ?? ''}`}
              review={review}
              origin={reviewOrigin}
              onSelectReview={(id) => void navigate({ kind: 'review', reviewId: id })}
              commandDestination={reviewCommand}
              onBack={handleBack}
              onNavigateHome={(target) => void navigate({ ...target, kind: 'home' })}
              onReReview={handleReReview}
              initialSlideId={destination.slideId}
              exploreInitially={destination.explore}
              onShowActivity={() => setActivityOpen(true)}
              // Write Brief saved into this explanation: show it here too.
              onExplanationSaved={async (id) => {
                const next = await reloadExplanation(id);
                setReview((current) => (current?.reviewId === id ? next : current));
              }}
            />
            </Suspense>
          </ReviewDraftBoundary>
          </TitlebarScope>
        )}
      </div>
      <TitlebarHistory history={navigationHistory} move={(direction) => void moveHistory(direction)} />
    </>
  );
});

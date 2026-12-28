import { DockClose, DockTabs, ReviewDockProvider, useDockAction, useRequiredDock, useReviewDock } from './ReviewDock';
import { ListTree } from 'lucide-react';
import { useLiveExplanation } from './useLiveExplanation';
import { LoadingState } from './LoadingState';
import { WorkspaceIcon } from './WorkspaceIcon';
import { usePrReadVisit } from '../lib/pr-read-context';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useId, useSyncExternalStore } from 'react';
import { ExplanationBuild, LiveBuildStatus, type ExplanationRowActions } from './ExplanationBuild';
import { inspectionData } from '../lib/inspection-cache';
import { GITHUB_PR_FILE_LIMIT } from '../lib/inspection-limits';
import { ReviewPage, type ChangesFileTarget } from '../src/pages/ReviewPage';
import { ReviewDraftBoundary, useSessionDraft } from '../lib/session-drafts';
import { loadExplanation, peekExplanation, reloadExplanation, type ExplanationDestination } from '../lib/explanation-workspace';
import { fingerprint, subjectForReview, type QueueItem } from '../lib/workbench';
import { modelLabel, PROVIDERS } from '../lib/models';
import type { GenerateReviewRequest, Preferences, ReviewGuide, ReviewHistoryEntry } from '../lib/types';
import { ExplanationSetupForm } from './ExplanationSetupDialog';
import { Button } from './ui/button';
import { readReviewState, reviewStateVersion, subscribeReviewState } from '../lib/renderer-review-state';
import { explanationPositionKey } from '../lib/use-explanation-scroll';
import { isActiveTask, type ActivityTask } from '../lib/activity';
import { countRender } from '../lib/render-count';
import { NOISE_LEVELS } from '../lib/explanation-options';
import { noiseLevelChanged, savedNoiseLevel } from '../lib/explanation-noise';
import { explanationVersions } from '../lib/explanation-regenerate';
import { landOnSection, MOVED_SECTION_NOTICE, sectionStableId } from '../lib/section-ids';
import { useSinceRead } from '../lib/use-since-read';
import { SinceReviewContext, explanationOpenedBefore, recordExplanationOpened } from '../lib/use-since-review';
import { CANT_TELL, baselineDetail, baselineLabel, markChangesRead, returnMode, showWhole, withSeenSections } from '../lib/since-review';
import { behindHead, explanationChanges, type MemberComparison } from '../lib/since-review-explanation';
import type { SectionSummary, SinceReviewView } from './SinceReviewCard';
import { SinceReviewDiffContext } from './SinceReviewDiff';
import { briefChanged, briefFingerprint, commitsSince, sectionsRewritten } from '../lib/since-read';
import { explanationStyleChanged, savedExplanationStyle, styleChangeText } from '../lib/explanation-style';

/**
 * A force-push or rebase took the baseline out of the branch's history: no comparison of lines, only the "since you
 * read" section badges.
 */
const rewrittenText = (read: boolean) =>
  `The branch history changed after ${read ? 'you last read it' : 'your review'}. Gnosis can’t compare the lines, so it marks only the changed sections.`;

export function PrExplanation(props: Parameters<typeof ExplanationWorkspace>[0]) {
  const dock = useReviewDock();
  // Local work has no PR drawer, but topic chat and progress still share an edge.
  return dock ? <ExplanationWorkspace {...props} /> : <ReviewDockProvider><ExplanationWorkspace {...props} /></ReviewDockProvider>;
}

function ExplanationWorkspace({
  item,
  entries,
  destination,
  preferences,
  active,
  starting,
  error,
  onGenerate,
  onAiSetup,
  onGitHubAuth,
  onShowActivity,
  onBack,
  onOpenChanges,
  onOpenChangesFile,
  local,
  inlineSetup,
}: {
  /**
   * Shows the setup form in the empty tab instead of a button that opens it in a dialog. `request` builds the request
   * the dialog would open with; `onGenerate` starts it. Local work keeps its Explain dialog.
   */
  inlineSetup?: {
    request: (previousReviewId?: string) => GenerateReviewRequest | undefined;
    onGenerate: (request: GenerateReviewRequest) => Promise<void>;
  };
  /**
   * A `local` subject (docs/local-work.md, item 6): the files that changed since the shown explanation, counted from
   * its saved worktree state. It replaces the PR's revision check. Explanations start only on demand.
   */
  local?: { changedFiles: number; reviewId?: string };
  item: QueueItem;
  entries: ReviewHistoryEntry[];
  destination?: ExplanationDestination;
  preferences: Preferences | null;
  active: boolean;
  starting: boolean;
  error: string;
  /** Opens the setup for a new explanation; `focus` focuses one option, as "Change" on the shape line does. */
  onGenerate: (previousReviewId?: string, focus?: import('./ExplanationSetupDialog').ExplanationStartFocus) => void;
  onAiSetup?: () => void;
  onGitHubAuth?: () => void;
  onShowActivity: () => void;
  onBack: () => void;
  onOpenChanges: () => void;
  onOpenChangesFile?: (target: ChangesFileTarget) => void;
}) {
  countRender('PrExplanation');
  useSyncExternalStore(inspectionData.subscribe, inspectionData.getVersion);
  const limited = item.subject.members.filter((member) => {
    if (local) return false;
    const snapshot = inspectionData.peekChanges(member);
    return (
      (member.changedFileCount ?? 0) > GITHUB_PR_FILE_LIMIT ||
      (snapshot?.metadata.headSha === member.headSha &&
        snapshot.metadata.baseSha === member.baseSha &&
        snapshot.filesTruncated)
    );
  });
  const generate = (focus?: import('./ExplanationSetupDialog').ExplanationStartFocus) => {
    if (!limited.length && !starting && item.review?.status !== 'generating') onGenerate(review?.reviewId ?? item.review?.id, focus);
  };
  const completed =
    entries.find((e) => !e.status || e.status === 'completed') ??
    (item.review?.status === 'completed' ? item.review : undefined);
  const incoming = destination && subjectForReview(destination.review) === item.subject.id ? destination : undefined;
  const [handledDestination, setHandledDestination] = useSessionDraft(`explanation-arrival:${item.subject.id}`, 0);
  const freshIncoming = incoming && incoming.command.nonce !== handledDestination ? incoming : undefined;
  const [selectedId, setSelectedId] = useSessionDraft<string | undefined>(
    `explanation-version:${item.subject.id}`,
    freshIncoming?.review.reviewId ?? completed?.id
  );
  const [review, setReview] = useState<ReviewGuide | undefined>(
    () => freshIncoming?.review ?? peekExplanation(selectedId ?? completed?.id)
  );
  // During an update the saved explanation stays put until the reader asks to see the draft.
  const [reading, setReading] = useState<{ id: string; slideId?: string; nonce: number }>();
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [visited, setVisited] = useState(active);
  const [initialSlideId, setInitialSlideId] = useState<string>();
  // The section the reader was at is not in the updated version: they see the nearest one, and this says so.
  const [movedNotice, setMovedNotice] = useState(false);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  useEffect(() => {
    if (!incoming || incoming.command.nonce === handledDestination) return;
    setReading(undefined);
    setHandledDestination(incoming.command.nonce);
    setInitialSlideId(undefined);
    setSelectedId(incoming.review.reviewId);
    setReview(incoming.review);
    setLoadError('');
  }, [incoming?.command.nonce]);
  const wanted = selectedId ?? completed?.id;
  // The optional cross-check changed the saved explanation after it opened: show its corrections in place.
  const crossCheckedAt = item.review?.id === review?.reviewId ? item.review?.crossCheckedAt : undefined;
  // A diagram was drawn into the saved explanation (Draw): show it in place.
  const diagramsAt = item.review?.id === review?.reviewId ? item.review?.diagramsAt : undefined;
  // Write Brief saved a Brief, or the reason there is none (src/brief-service.ts): section 0 changes in place.
  const briefAt = item.review?.id === review?.reviewId ? item.review?.briefAt : undefined;
  useEffect(() => {
    const id = review?.reviewId;
    if (!(crossCheckedAt || diagramsAt || briefAt) || !id) return;
    let cancelled = false;
    void reloadExplanation(id)
      .then((next) => {
        if (!cancelled) setReview((current) => (current?.reviewId === id ? next : current));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [crossCheckedAt, diagramsAt, briefAt]);
  // Write Brief saved into the explanation on screen (src/brief-service.ts): an older version too, whose history entry
  // is not the one `briefAt` follows.
  const reloadShown = useCallback(async (id: string) => {
    const next = await reloadExplanation(id);
    setReview((current) => (current?.reviewId === id ? next : current));
  }, []);
  useEffect(() => {
    if (!wanted || review?.reviewId === wanted) return;
    let cancelled = false;
    setLoadError('');
    void loadExplanation(wanted)
      .then((next) => {
        if (cancelled) return;
        setReview(next);
        setSelectedId(wanted);
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [wanted, retry]);
  usePrReadVisit(
    review
      ? (review.snapshot?.subject.members ?? [{ url: review.prUrl, headSha: review.headSha ?? '' }])
      : !wanted
        ? item.subject.members
        : [],
    active,
    !review && !wanted ? 'empty-explanation' : undefined
  );
  const running = starting || item.review?.status === 'generating';
  const [generationTask, setGenerationTask] = useState<ActivityTask>();
  const [progressUnavailable, setProgressUnavailable] = useState(false);
  const [progressRetry, setProgressRetry] = useState(0);
  const generatingId = item.review?.status === 'generating' ? item.review.id : undefined;
  // A failed build keeps its rows while Activity still has them, so each error shows where it happened.
  const failedId = item.review?.status === 'failed' ? item.review.id : undefined;
  const trackedId = generatingId ?? failedId;
  useEffect(() => {
    // Keep the last rows while retrying progress for the same build, so they do not flash.
    setGenerationTask((previous) => (previous?.reviewId === trackedId ? previous : undefined));
    setProgressUnavailable(false);
    if (!active || !trackedId || (generatingId && !running)) return;
    let alive = true;
    let inFlight = false;
    let dirty = false;
    const refresh = () => {
      if (!alive || document.hidden) return;
      if (inFlight) {
        dirty = true;
        return;
      }
      inFlight = true;
      dirty = false;
      void window.electronAPI
        .listActivity()
        .then((tasks) => {
          if (!alive || dirty) return;
          const next = tasks.find(
            (task) =>
              task.kind === 'review' && task.reviewId === trackedId && (generatingId ? isActiveTask(task) : task.status === 'failed' || task.status === 'cancelled')
          );
          setGenerationTask((previous) =>
            previous === next || (previous && next && JSON.stringify(previous) === JSON.stringify(next)) ? previous : next
          );
          setProgressUnavailable(false);
        })
        .catch(() => {
          if (alive) setProgressUnavailable(true);
        })
        .finally(() => {
          inFlight = false;
          if (dirty) refresh();
        });
    };
    const subscription = window.electronAPI.onActivityChanged?.(() => refresh());
    const stop = typeof subscription === 'function' ? subscription : undefined;
    const resume = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener('visibilitychange', resume);
    refresh();
    const timer = setInterval(() => refresh(), stop ? 30_000 : 2000);
    return () => {
      alive = false;
      stop?.();
      document.removeEventListener('visibilitychange', resume);
      clearInterval(timer);
    };
  }, [running, active, generatingId, trackedId, progressRetry]);
  const currentTask =
    generationTask && generationTask.reviewId === generatingId && isActiveTask(generationTask) ? generationTask : undefined;
  const failedTask =
    generationTask && generationTask.reviewId === failedId && !isActiveTask(generationTask) ? generationTask : undefined;
  // Before the first read, show the stages from the saved entry rather than a blank pane.
  const buildTask = useMemo<ActivityTask | undefined>(() => {
    const task = currentTask ?? failedTask;
    if (task) return task.startedAt ? task : { ...task, startedAt: item.review?.savedAt };
    if (!running) return undefined;
    return {
      id: `review:${generatingId ?? 'starting'}`,
      kind: 'review',
      title: item.subject.title,
      detail: 'Preparing review',
      status: 'running',
      reviewId: generatingId,
      startedAt: item.review?.status === 'generating' ? item.review.savedAt : undefined,
      updatedAt: new Date().toISOString(),
      canCancel: false,
      canRetry: false,
    };
  }, [currentTask, failedTask, running, generatingId, item.review?.status, item.review?.savedAt, item.subject.title]);
  const [taskPending, setTaskPending] = useState(false);
  const [taskError, setTaskError] = useState('');
  const taskAction = useCallback(
    (action: 'cancel' | 'retry') => {
      if (!buildTask || taskPending) return;
      setTaskPending(true);
      setTaskError('');
      window.electronAPI
        .activityAction(buildTask.id, action)
        .catch((e: unknown) => setTaskError(e instanceof Error ? e.message : String(e)))
        .finally(() => {
          setTaskPending(false);
          setProgressRetry((n) => n + 1);
        });
    },
    [buildTask, taskPending]
  );
  const dock = useRequiredDock();
  const showProgress = dock.panel === 'progress' && !!buildTask;
  const panelId = useId();
  const panelButton = useRef<HTMLButtonElement>(null);
  const panelClose = useRef<HTMLButtonElement>(null);
  const progressFor = useRef<string | undefined>(undefined);
  const toggleProgress = useCallback((open: boolean) => {
    progressFor.current = trackedId;
    dock.select(open ? 'progress' : null);
    if (!open) panelButton.current?.focus({ preventScroll: true });
  }, [dock.select, trackedId]);
  useEffect(() => {
    if (dock.panel === 'progress' && (!buildTask || progressFor.current !== trackedId)) dock.select(null);
  }, [dock, buildTask, trackedId]);
  useEffect(() => {
    if (showProgress) panelClose.current?.focus({ preventScroll: true });
  }, [showProgress]);
  useEffect(() => {
    setTaskError('');
  }, [item.review?.id]);

  const choice = reading?.id === item.review?.id ? reading : undefined;
  const live = useLiveExplanation(
    review?.reviewId === item.review?.id ? undefined : item.review?.id,
    currentTask ?? failedTask,
    !!generatingId && active && (!!choice || (!wanted && !review)),
    !!failedId
  );
  const { draft } = live;
  // The normal saved-version loader above owns completion and retry. Keep the draft mounted until
  // its saved replacement has actually arrived, including while a retry is in flight.
  const readingDraft = !!(draft && review?.reviewId !== draft.reviewId &&
    (choice || (!review && (!wanted || wanted === draft.reviewId))));
  const shownReview = readingDraft ? draft : review;
  useEffect(() => {
    if (readingDraft && item.review?.status === 'completed' && selectedId !== item.review.id)
      setSelectedId(item.review.id);
  }, [readingDraft, item.review?.status, item.review?.id, selectedId]);
  const openDraft = useCallback((slideId?: string) => {
    if (!trackedId) return;
    if (live.error) live.retry();
    setReading({ id: trackedId, slideId, nonce: Date.now() });
  }, [trackedId, live.error, live.retry]);
  const rowActions = useMemo<ExplanationRowActions>(
    () => ({
      onRead: (slideId) => {
        toggleProgress(false);
        openDraft(slideId);
      },
      onRetry: () => taskAction('retry'),
      pending: taskPending,
    }),
    [openDraft, toggleProgress, taskAction, taskPending]
  );
  const subject =
    item.subject.kind === 'stack' || item.subject.kind === 'local'
      ? item.subject.title
      : `#${item.subject.members[0]?.number ?? ''} ${item.subject.members[0]?.title ?? item.subject.title}`;
  const emptyGeneration = running && !shownReview && !error && !loadError;
  const failed = item.review?.status === 'failed';
  const failureMessage = item.review?.error?.trim();
  // A failed first build shows its stages and each error inline, while Activity still has them.
  const failedBuild = failed && !shownReview && !error && !loadError && !!failedTask;
  useDockAction('progress', active && !!shownReview && !!buildTask && (running || failed), () => toggleProgress(true));
  const newer = !readingDraft && completed && review && completed.id !== review.reviewId;
  const changed = local
    ? // The count is for the newest explanation; an older one selected shows no count.
      !!review && review.reviewId === local.reviewId && local.changedFiles > 0
    : review && (!review.snapshot || review.snapshot.fingerprint !== fingerprint(item.subject));
  // Behind the head (lib/since-review-explanation.ts `behindHead`): the one rule the card's Update explanation and
  // the banner share. `changed` above is wider: a new title, description or base also dates the explanation.
  const headBehind = !local && !!review && behindHead(review, item.subject.members);
  // Reduce noise: the repository's level changed since this explanation followed it, so it is out of date.
  const noiseRepository = review?.noiseReduction?.repository;
  const currentNoise = preferences && noiseRepository ? savedNoiseLevel(preferences, noiseRepository) : undefined;
  const noiseChanged = !!review && noiseLevelChanged(review.noiseReduction, currentNoise);
  const noiseLabel = (value?: string) => NOISE_LEVELS.find((level) => level.value === value)?.label ?? value;
  // The explanation style (#480): the same, for an explanation that used the repository's style.
  const styleRepository = review?.styleDefault?.repository;
  const currentStyle = preferences && styleRepository ? savedExplanationStyle(preferences, styleRepository) : undefined;
  const usedStyle = review?.explanationOptions;
  const styleChanged = !!review && explanationStyleChanged(usedStyle, review.styleDefault, currentStyle);
  const outdated = !readingDraft && (noiseChanged || styleChanged) && !running && !newer && !changed && !failed && !error && !loadError;
  async function openUpdated() {
    if (!completed) return;
    try {
      const next = await loadExplanation(completed.id);
      let previousPosition = 0;
      try {
        previousPosition = Number(
          readReviewState(
            explanationPositionKey(
              `${review?.reviewId ?? review?.prUrl}:${review?.snapshot?.fingerprint ?? review?.headSha ?? ''}`,
              'inspected'
            )
          ) ??
            localStorage.getItem(`gnosis-position:${item.subject.id}:${review?.reviewId}`) ??
            0
        );
      } catch {
        // Optional reading position must not prevent opening a successfully loaded explanation.
      }
      // The section the reader was at, found again by its stable id (lib/section-ids.ts): a kept section moves with
      // its new number. One rewritten or removed lands on the nearest section that stayed, and says so.
      const previous = review?.slides.find((s) => s.slideNumber === previousPosition);
      // A section the update wrote again under the same title is the same place: no notice for it.
      const sameTitle = previous && next.slides.findIndex((s) => s.title === previous.title) + 1;
      const byId = previous && landOnSection(next.slides, { id: sectionStableId(previous) });
      const landing =
        previous && byId
          ? byId
          : sameTitle
            ? { section: sameTitle }
            : previous
              ? landOnSection(next.slides, { id: sectionStableId(previous), number: previousPosition }, review?.slides)
              : undefined;
      setInitialSlideId(landing ? next.slides[landing.section - 1].id : 'overview');
      setMovedNotice(!!landing?.moved);
      setSelectedId(completed.id);
      setReview(next);
      setLoadError('');
    } catch (e) {
      setLoadError(String(e));
    }
  }
  // Versions (oldest is 1): regenerating writes a new one and keeps the rest, so each stays selectable.
  const versionsKey = entries.map((entry) => `${entry.id}@${entry.savedAt}@${entry.status ?? ''}`).join(',');
  const versions = useMemo(() => explanationVersions(entries), [versionsKey]);
  const selectVersion = (id: string) => {
    if (id === review?.reviewId) return;
    setReading(undefined);
    setInitialSlideId(undefined);
    setMovedNotice(false);
    setLoadError('');
    setSelectedId(id);
  };
  // "Since you read" (lib/since-read.ts): each version the tab shows is recorded, and compared with the one opened
  // before it. Not for a draft being read early: it is not a saved version.
  const sinceRead = useSinceRead(readingDraft ? undefined : review, item.subject.id, entries, active && visited && !!review);
  const lastRead = versions?.find((version) => version.id === sinceRead?.baselineId);
  const onlyMember = item.subject.members.length === 1 ? item.subject.members[0] : undefined;
  const commitList =
    sinceRead?.baselineHead && onlyMember
      ? inspectionData.peekCommits({ url: onlyMember.url, baseSha: onlyMember.baseSha, headSha: onlyMember.headSha })
      : undefined;
  const commits = commitList && commitsSince(commitList.commits.map((commit) => commit.sha), sinceRead?.baselineHead, review?.headSha);
  // "Changes since your review" (lib/since-review.ts): the explanation's diffs fold the hunks that did not change since
  // the reader's review. A baseline the branch no longer has (a force-push or rebase) leaves the section badges alone.
  const sinceReview = useContext(SinceReviewContext);
  // A first visit shows the whole explanation: whether the reader opened one before is taken once, as it opens.
  const stateVersion = useSyncExternalStore(subscribeReviewState, reviewStateVersion);
  const [visit, setVisit] = useState<{ subject: string; first: boolean }>();
  useEffect(() => {
    if (!active || !visited || !review || visit?.subject === item.subject.id) return;
    const before = explanationOpenedBefore(item.subject.id);
    if (before === undefined) return;
    setVisit({ subject: item.subject.id, first: !before });
    if (!before) recordExplanationOpened(item.subject.id);
  }, [active, visited, !!review, stateVersion, item.subject.id]);
  const firstVisit = visit?.subject === item.subject.id ? visit.first : true;
  const reviewReady = !!sinceReview && !sinceReview.loading && !sinceReview.rewritten && sinceReview.changes;
  // Return mode is decided as the explanation opens, and holds while the reader reads: reading the last change, or
  // marking them read, does not fold the page open under them. "Show the whole explanation" ends it.
  const holdKey = `${item.subject.id}|${sinceReview?.pair ?? ''}`;
  const [held, setHeld] = useState<{ key: string; on: boolean }>();
  useEffect(() => {
    if (!reviewReady || !visit || visit.subject !== item.subject.id || held?.key === holdKey) return;
    setHeld({ key: holdKey, on: returnMode({ record: sinceReview.record, head: sinceReview.head, changes: sinceReview.changes, firstVisit }) });
  }, [reviewReady, visit, holdKey]);
  const reviewReturn = reviewReady && held?.key === holdKey && held.on && sinceReview.record.whole !== sinceReview.head;
  // In return mode the diffs keep their folds and "Only what changed" while the reader reads, as the sections do:
  // reading the last change never opens the code under them.
  const sinceReviewDiff = useMemo(
    () => (reviewReady && (!sinceReview.record.read || reviewReturn) ? { fold: reviewReturn } : undefined),
    [reviewReady, sinceReview?.record.read, reviewReturn]
  );
  const comparisons = useMemo(
    (): MemberComparison[] =>
      sinceReview?.members.flatMap((member) => (member.files ? [{ url: member.url, headSha: member.headSha, baseline: member.baseline, files: member.files }] : [])) ?? [],
    [sinceReview?.members]
  );
  const shownForReview = readingDraft ? undefined : review;
  const reviewChanges = useMemo(
    () => (reviewReady && shownForReview ? explanationChanges(shownForReview, comparisons) : undefined),
    [reviewReady, shownForReview, comparisons]
  );
  const changedIds = useMemo(() => reviewChanges?.sections.map((one) => one.id) ?? [], [reviewChanges]);
  // The generated summary (lib/since-review-summary.ts): one call as the card shows, facts first, sentences after. A
  // failed call says so on each changed section, with Retry: `attempt` asks again.
  const [summaries, setSummaries] = useState<{ key: string; attempt: number; map: ReadonlyMap<string, SectionSummary> }>();
  const [summaryAttempt, setSummaryAttempt] = useState(0);
  const summaryKey = sinceReview && reviewChanges && shownForReview?.reviewId ? `${sinceReview.subject}|${sinceReview.pair}|${shownForReview.reviewId}|${changedIds.join(',')}` : '';
  useEffect(() => {
    const ask = window.electronAPI.sinceReviewSummary;
    if (!summaryKey || !ask || !active || !sinceReview || !reviewChanges?.sections.length || sinceReview.record.read) return;
    if (summaries?.key === summaryKey && summaries.attempt === summaryAttempt) return;
    const reviewId = shownForReview?.reviewId;
    if (!reviewId) return;
    const slides = new Map(shownForReview.slides.map((slide) => [sectionStableId(slide), slide]));
    const sections = reviewChanges.sections.map((one) => ({ id: one.id, title: one.title, text: slides.get(one.id)?.narrative ?? '', hunks: one.changes.hunks.map(({ path, hunk }) => ({ path, hunk })) }));
    const attempt = summaryAttempt;
    setSummaries({ key: summaryKey, attempt, map: new Map(sections.map((one) => [one.id, { state: 'loading' as const }])) });
    // The request runs to its end whatever the tab does: its answer is kept for this key even after the reader left,
    // so the card never stays on "Summarizing…". A newer key or attempt wins.
    const key = summaryKey;
    void ask({
      reviewId,
      subject: sinceReview.subject,
      baseline: sinceReview.members.map((member) => member.baseline.sha).join(','),
      head: sinceReview.head,
      sections,
    })
      .catch(() => null)
      .then((answer) => {
        const map = new Map<string, SectionSummary>();
        // A section the answer leaves out failed, as a failed call does: the facts stay, and Retry asks again. With no
        // provider that can run (not installed, or paused), there is nothing to retry: the facts stand alone.
        for (const one of sections) {
          const value = answer?.sections[one.id];
          if (value) map.set(one.id, value.kind === 'ready' ? { state: 'ready', text: value.text } : { state: 'ready', text: CANT_TELL });
          else if (answer?.unavailable !== 'no-provider') map.set(one.id, { state: 'failed' });
        }
        setSummaries((previous) => (previous?.key === key && previous.attempt === attempt ? { key, attempt, map } : previous));
      });
  }, [summaryKey, active, summaryAttempt]);
  const summaryFailed = summaries?.key === summaryKey && [...summaries.map.values()].some((one) => one.state === 'failed');
  const sinceReviewView = useMemo((): SinceReviewView | undefined => {
    if (!sinceReview || !reviewChanges) return undefined;
    const update = sinceReview.update;
    return {
      ...reviewChanges,
      reverted: sinceReview.members.flatMap((member) => (member.reverted ?? []).map((file) => ({ url: member.url, path: file.path }))),
      groups: sinceReview.members.map((member) => ({
        url: member.url,
        kind: member.baseline.kind,
        detail: baselineDetail(member.baseline),
        label: baselineLabel(member.baseline),
        number: member.number,
        title: member.title,
        ...(member.state?.kind === 'files' && member.state.rebased ? { rebased: member.state.rebased } : {}),
      })),
      stack: item.subject.kind === 'stack',
      returnMode: reviewReturn,
      allRead: !!sinceReview.record.read,
      ...(summaries?.key === summaryKey ? { summaries: summaries.map } : {}),
      ...(summaryFailed ? { onRetrySummary: () => setSummaryAttempt((n) => n + 1) } : {}),
      briefUpdated: !!shownForReview && briefChanged(sinceRead?.result, sinceRead?.baselineBrief, briefFingerprint(shownForReview)),
      onShowWhole: () => update((record) => showWhole(record, sinceReview.head)),
      onMarkRead: () => update(markChangesRead),
      onSeen: (ids) => update((record) => withSeenSections(record, ids, changedIds)),
      behind: headBehind,
      ...(headBehind && !limited.length ? { onUpdate: () => generate('update') } : {}),
    };
  }, [sinceReview, reviewChanges, reviewReturn, sinceRead?.result, sinceRead?.baselineBrief, shownForReview, changedIds, limited.length, summaries, summaryKey, summaryFailed, headBehind]);
  // The card offers Update explanation for these changes: the page's own "earlier version" banner would say it twice.
  const cardUpdates = !!sinceReviewView?.onUpdate && !local;
  const showEmpty = !shownReview && !wanted && !running && !failed && !error && !loadError;
  // The inline form's own start: the form stays while it is pending, and after it fails, with the reader's choices and
  // the error, as the dialog did. A started build replaces it.
  const [inlineStart, setInlineStart] = useState<'pending' | 'failed'>();
  // A fresh form after each inline start, so a started one never lingers with "Retry remaining".
  const [formKey, setFormKey] = useState(0);
  // A start from elsewhere (the dialog, a menu) or a new build ends what the form held.
  useEffect(() => {
    if (starting && inlineStart !== 'pending') setInlineStart(undefined);
  }, [starting]);
  useEffect(() => {
    setInlineStart((previous) => (previous === 'pending' ? previous : undefined));
  }, [item.review?.id, item.review?.status]);
  const holdForm = !!inlineStart && !shownReview && !wanted && !loadError && item.review?.status !== 'generating';
  // The form in the empty tab, unless the PR is too large to explain: then the disabled button stays.
  const inlineForm = !!inlineSetup && !local && !limited.length && (showEmpty || holdForm);
  // Built each render, but kept while it says the same, so the form keeps the reader's choices. It loads the file
  // inventory, so it waits until the tab is opened.
  const setupRequest = inlineForm && visited ? inlineSetup.request(item.review?.id) : undefined;
  const setupKey = setupRequest ? JSON.stringify(setupRequest) : '';
  const setupRequests = useMemo(() => (setupRequest ? [setupRequest] : undefined), [setupKey]);
  const provider = preferences && PROVIDERS[preferences.provider];
  const model = preferences && modelLabel(preferences.provider, preferences.model);
  const unavailableNotice = progressUnavailable && (
    <p className="explanation-build-notice" role="status">
      Progress unavailable. Generation may still be running; retry to check its progress.
    </p>
  );
  const draftError = live.error && (
    <div className="explanation-build-error" role="alert">
      {live.error}{' '}
      <button type="button" className="workbench-help-link" onClick={live.retry}>Retry draft</button>
    </div>
  );
  const buildControls = (task: ActivityTask) => (
    <>
      {draftError}
      {progressUnavailable && (
        <Button size="sm" onClick={() => setProgressRetry((n) => n + 1)}>
          Retry progress
        </Button>
      )}
      {task.canRetry && (
        <Button size="sm" disabled={taskPending} onClick={() => taskAction('retry')}>
          Retry explanation
        </Button>
      )}
      {failed && !task.canRetry && (
        <Button size="sm" onClick={() => generate()} disabled={limited.length > 0}>
          Retry generation
        </Button>
      )}
      {task.canCancel && (
        <Button variant="ghost" size="sm" disabled={taskPending} onClick={() => taskAction('cancel')}>
          Cancel
        </Button>
      )}
      <Button variant="outline" size="sm" onClick={onShowActivity}>
        View activity
      </Button>
      {taskError && (
        <span className="explanation-build-error" role="alert">
          {taskError}
        </span>
      )}
    </>
  );
  return (
    <div className="pr-explanation-workspace">
      {limited.length > 0 && (
        <div className="explanation-status" role="status">
          <span>
            A complete explanation is unavailable: {limited.map((m) => `PR #${m.number}`).join(', ')} exceeds GitHub’s
            3,000-file limit. Inspect the available files in Changes, open a smaller PR, or review a local checkout.
          </span>
          <Button variant="outline" size="sm" onClick={onOpenChanges}>
            <WorkspaceIcon tab="changes" />
            Open Changes
          </Button>
        </div>
      )}
      {shownReview && buildTask && (running || failed) && (
        <div className="explanation-status explanation-live-bar">
          <LiveBuildStatus
            task={buildTask}
            loading={!currentTask && running}
            unavailable={progressUnavailable}
            readingDraft={readingDraft}
            ready={live.ready.length}
            total={live.topics.length}
          />
          {progressUnavailable && (
            <Button size="sm" onClick={() => setProgressRetry((n) => n + 1)}>Retry progress</Button>
          )}
          {review && (readingDraft || (running && live.ready.length > 0) || !!draft) && (
            <Button variant="ghost" size="sm" onClick={() => readingDraft ? setReading(undefined) : openDraft()}>
              {readingDraft ? 'Saved version' : 'Read draft'}
            </Button>
          )}
          <Button
            ref={panelButton}
            variant="ghost"
            size="sm"
            aria-expanded={showProgress}
            aria-controls={panelId}
            onClick={() => toggleProgress(!showProgress)}
          >
            <ListTree size={15} aria-hidden="true" />
            {showProgress ? 'Hide progress' : 'Show progress'}
          </Button>
          {buildTask.canCancel && (
            <Button variant="ghost" size="sm" disabled={taskPending} onClick={() => taskAction('cancel')}>Cancel</Button>
          )}
          {buildTask.canRetry && (
            <Button size="sm" disabled={taskPending} onClick={() => taskAction('retry')}>Retry explanation</Button>
          )}
          {failed && !buildTask.canRetry && (
            <Button size="sm" disabled={!!limited.length} onClick={() => generate()}>Retry generation</Button>
          )}
          {draftError}
          {taskError && <span className="explanation-build-error" role="alert">{taskError}</span>}
        </div>
      )}
      {/* An inline start keeps its own recovery action. The live bar owns running and failed tasks. */}
      {!emptyGeneration && !failedBuild && !holdForm && (error || loadError ||
        (!running && !(failed && buildTask) && (newer || (!readingDraft && changed && !cardUpdates) || failed))) && (
        <div className="explanation-status" role={error || loadError ? 'alert' : 'status'}>
          <span>
            {error ||
              loadError ||
              (failed ? (
                failureMessage ? (
                  `The explanation failed: ${failureMessage}${review ? ' Your saved version is still available.' : ''}`
                ) : review ? (
                  'The explanation stopped before it finished. Your saved version is still available.'
                ) : (
                  'The explanation stopped before it finished. Try generating it again.'
                )
              ) : newer ? (
                completed.reuse ? (
                  `Updated explanation ready: ${sectionsRewritten(completed.reuse.written)}.`
                ) : (
                  'Updated explanation ready.'
                )
              ) : local ? (
                // A worktree's explanation is never rewritten by itself, even while a terminal changes files: it says
                // so, and Regenerate is the reader's choice (docs/terminal.md).
                `Out of date with your working tree · ${local.changedFiles.toLocaleString()} ${local.changedFiles === 1 ? 'file' : 'files'} changed`
              ) : (
                'This explanation covers an earlier version of the PR.'
              ))}
          </span>
          {loadError ? (
            <Button variant="outline" size="sm" onClick={() => (newer ? void openUpdated() : setRetry((n) => n + 1))}>
              Retry loading
            </Button>
          ) : newer ? (
            <Button size="sm" onClick={() => void openUpdated()}>
              Open updated explanation
            </Button>
          ) : (
            <Button size="sm" onClick={() => generate(failed || error || local ? undefined : 'update')} disabled={limited.length > 0}>
              {failed || error ? 'Retry generation' : local ? 'Regenerate' : 'Update explanation'}
            </Button>
          )}
          {error && onGitHubAuth && /GitHub|token|access/i.test(error) && (
            <Button variant="ghost" size="sm" onClick={onGitHubAuth}>
              Check GitHub access
            </Button>
          )}
        </div>
      )}
      {outdated && (
        <div className="explanation-status explanation-noise-outdated" data-outdated={[noiseChanged && 'noise', styleChanged && 'style'].filter(Boolean).join(' ')} role="status">
          <span>
            {styleChanged && usedStyle && currentStyle && (
              <span className="explanation-style-outdated">{styleChangeText(usedStyle, currentStyle)}</span>
            )}
            {styleChanged && noiseChanged && ' '}
            {noiseChanged && (
              <>
                Reduce noise is now {noiseLabel(currentNoise)} for this repository. This explanation used{' '}
                {noiseLabel(review.noiseReduction?.level)}.
              </>
            )}
          </span>
          <Button size="sm" onClick={() => generate('regenerate')} disabled={limited.length > 0}>
            Regenerate
          </Button>
        </div>
      )}
      {sinceReview?.rewritten && shownReview && !readingDraft && (
        <div className="explanation-status" role="status" data-since-review-rewritten="">
          <span>{rewrittenText(sinceReview.members.length > 0 && sinceReview.members.every((member) => member.baseline.kind === 'read'))}</span>
          <Button variant="outline" size="sm" data-since-review-open-changes="" onClick={onOpenChanges}>
            Open Changes
          </Button>
        </div>
      )}
      {movedNotice && shownReview?.reviewId === review?.reviewId && (
        <div className="explanation-status explanation-moved-notice" role="status">
          <span>{MOVED_SECTION_NOTICE}</span>
          <Button variant="ghost" size="sm" onClick={() => setMovedNotice(false)}>
            Dismiss
          </Button>
        </div>
      )}
      {((emptyGeneration && !holdForm) || failedBuild) && buildTask ? (
        <div className="explanation-generating">
          <ExplanationBuild
            task={buildTask}
            subject={subject}
            actions={rowActions}
            notice={unavailableNotice || (running && !draftError && (
              <p className="explanation-build-hint">
                Finished topics open here as they’re written. You can keep reviewing while Gnosis works.
              </p>
            ))}
          >
            {buildControls(buildTask)}
          </ExplanationBuild>
        </div>
      ) : shownReview && visited ? (
        <div className="explanation-live-layout">
          <SinceReviewDiffContext.Provider value={readingDraft ? undefined : sinceReviewDiff}>
          <ReviewDraftBoundary
            value={`${shownReview.reviewId ?? shownReview.prUrl}:${shownReview.snapshot?.fingerprint ?? shownReview.headSha ?? ''}`}
          >
            <ReviewPage
              key={shownReview.reviewId ?? shownReview.prUrl}
              review={shownReview}
              embedded
              active={active}
              initialPreferences={preferences ?? undefined}
              onBack={onBack}
              onReReview={(_prUrl, _previousReviewId, focus) => generate(focus)}
              versions={!readingDraft && versions && shownReview.reviewId ? { list: versions, current: shownReview.reviewId, onSelect: selectVersion } : undefined}
              regenerating={running}
              regenerateBlocked={limited.length ? 'Too many files to explain' : undefined}
              onShowDraftProgress={readingDraft && buildTask ? () => toggleProgress(true) : undefined}
              draftStopped={readingDraft && failed}
              sinceRead={
                !readingDraft && sinceRead && sinceRead.reviewId === shownReview.reviewId
                  ? {
                      result: sinceRead.result,
                      seenAtOpen: sinceRead.seenAtOpen,
                      markSeen: sinceRead.markSeen,
                      ...(commits ? { commits } : {}),
                      ...(lastRead ? { lastRead: { number: lastRead.number, open: () => selectVersion(lastRead.id) } } : {}),
                    }
                  : undefined
              }
              sinceReview={readingDraft ? undefined : sinceReviewView}
              onShowActivity={onShowActivity}
              onExplanationSaved={reloadShown}
              onOpenChanges={onOpenChanges}
              onOpenChangesFile={onOpenChangesFile}
              localCodeChanged={local ? shownReview.reviewId !== local.reviewId || local.changedFiles > 0 : undefined}
              initialSlideId={readingDraft ? undefined : initialSlideId}
              commandDestination={
                readingDraft && choice?.slideId && draft.reviewId
                  ? { destination: { kind: 'review', reviewId: draft.reviewId, slideId: choice.slideId }, nonce: choice.nonce }
                  : incoming?.review.reviewId === shownReview.reviewId
                    ? incoming?.command
                    : undefined
              }
            />
          </ReviewDraftBoundary>
          </SinceReviewDiffContext.Provider>
          {showProgress && buildTask && (
            <section
              className="explanation-build-inline"
              id={panelId}
              aria-label="Generation progress"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  toggleProgress(false);
                }
              }}
            >
              <div className="explanation-progress-heading">
                <DockTabs current="progress" fallback={<h2>Generation progress</h2>} />
                <DockClose ref={panelClose} aria-label="Close progress" onClick={() => toggleProgress(false)} />
              </div>
              <ExplanationBuild compact task={buildTask} subject={subject} actions={rowActions} notice={unavailableNotice}>
                <Button variant="ghost" size="sm" onClick={onShowActivity}>View activity</Button>
              </ExplanationBuild>
            </section>
          )}
        </div>
      ) : (
        !shownReview && (
          <div className={`explanation-empty${inlineForm && setupRequests ? ' with-setup' : ''}`}>
            {wanted && !loadError ? (
              <LoadingState title="Opening saved explanation…" />
            ) : loadError ? (
              <>
                <h2>Saved explanation could not be opened</h2>
                <p>Retry loading to open the saved explanation.</p>
              </>
            ) : (
              ((!running && !failed && !error) || holdForm) && (
                <>
                  <h2>No explanation yet</h2>
                  <p>
                    {item.subject.kind === 'stack'
                      ? `Read the changes across all ${item.subject.members.length} PRs, with each topic beside its code.`
                      : local
                        ? 'Read your branch by topic, with its code beside each section. Uncommitted and untracked files are included. You choose the files before anything is sent.'
                        : 'Read the changes by topic, with the relevant code beside each explanation.'}
                  </p>
                </>
              )
            )}
            {inlineForm && setupRequests ? (
              <section className="explanation-setup-inline" aria-label="Generate explanation">
                <ExplanationSetupForm
                  key={formKey}
                  inline
                  requests={setupRequests}
                  onGenerate={async (request) => {
                    setInlineStart('pending');
                    try {
                      await inlineSetup.onGenerate(request);
                      setInlineStart(undefined);
                      setFormKey((n) => n + 1);
                    } catch (e) {
                      setInlineStart('failed');
                      throw e;
                    }
                  }}
                />
              </section>
            ) : inlineForm && preferences ? (
              <div className="explanation-setup-pending" aria-busy="true" />
            ) : (
              !wanted &&
              !running &&
              !failed &&
              !error && (
                <div className="explanation-empty-actions">
                  <Button onClick={() => generate()} disabled={!preferences || limited.length > 0}>
                    {local ? 'Explain…' : 'Generate explanation'}
                  </Button>
                  <span>
                    {provider?.label} · {model}
                  </span>
                </div>
              )
            )}
            {!wanted && (!running || holdForm) && onAiSetup && (
              <button className="workbench-help-link" onClick={onAiSetup}>
                AI setup
              </button>
            )}
          </div>
        )
      )}
    </div>
  );
}

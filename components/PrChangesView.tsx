import { useDockAction, useDockReader } from './ReviewDock';
import { useDockReview } from './ReviewDrawer';
import { createPortal } from 'react-dom';
import { ChangesThreads } from './ChangesThreads';
import { ViewedProgressBar } from './ViewedProgressBar';
import { SuggestionBatchBar } from './SuggestionApply';
import { useRenderSpan } from '../lib/perf-spans';
import { markSessionFinished } from '../lib/session-store';
import { LoadingState, LoadingIndicator } from './LoadingState';
import { watchGitHub } from '../lib/watch-github';
import { stackFileDiscussions } from '../lib/stack-changes';
import { loadInspectionBatch, inspectionFailure, type InspectionFailure } from '../lib/inspection-batch';
import { InspectionFailureNotice } from './InspectionFailureNotice';
import { useKeyboardShortcuts } from '../lib/use-keyboard-shortcuts';
import { useRawFileFilters } from '../lib/use-raw-file-filters';
import { hiddenByFileFilters, hiddenByFileExtensions } from '../lib/file-kinds';
import { fileCategory } from '../lib/file-categories';
import { fileShownByTagFilter, HUNK_TAGS, ruleHunkTag, type HunkTag } from '../lib/hunk-tags';
import { HunkTagsContext, tagFileKey } from '../lib/hunk-tags-changes';
import { RawFileFilters, FileKindControl } from './RawFileFilters';
import { usePrReadVisit } from '../lib/pr-read-context';
import { CommitDiffStream, type CommitDiffStreamHandle } from './CommitDiffStream';
import { registerSettled } from '../lib/test-settled';
import { useReviewBreadcrumbs, type ReviewCrumb } from '../lib/review-breadcrumbs';
import { PrFileInspection, changeFileKey as viewKey, type ChangeFileEntry as Entry } from './PrFileInspection';
import { useDiffAppearance } from '../lib/use-diff-appearance';
import { DiffWorkerPool, diffThemeName } from '../lib/diff-worker-pool';
import { publishDiffLayout, useBeforeDiffLayoutChange, useDiffLayout, useDiffLayoutTarget } from '../lib/use-diff-layout';
import { Activity, Suspense, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { StackReviewSlot, PrHeaderReviewContext } from '../lib/pr-header-review';
import { useSyntaxPrefetch, whenSettled } from '../lib/use-syntax-contents';
import { onDefinitions, onNoise } from '../lib/syntax-scope-client';
import { onMoves } from '../lib/moved-symbols-store';
import { publishSymbolLinks, symbolLinksChanged } from '../lib/symbol-link-store';
import type { SymbolLinkFile } from '../lib/symbol-links';
import { cachedPatchDefinitions, removedLines } from '../lib/patch-symbols';
import type { SymbolLinkSnapshot } from '../lib/symbol-link-store';
import { treeSymbolLanguage } from '../lib/tree-symbols';
import { syntaxLanguage } from '../lib/syntax-scope';
import { MoveNavigation, type MoveTarget } from '../lib/use-moved-symbols';
import { NO_SWITCHES, ownSwitchesAfter, type NoiseSwitches } from '../lib/noise-switches';
import { dependencyBlocks, dependencySummary, setAsideWithDependencies, type DependencySummary } from '../lib/dependency-summary';
import { useReadingLoad } from '../lib/use-reading-load';
import { keepDiff, showNoiseBlocks } from '../lib/diff-file-memory';
import { useRepositorySettings } from '../lib/use-repository-settings';
import { repositoryKey } from '../lib/repository-settings';
import { repositoryOfUrl, useNoiseFilter, useQuietSummary } from '../lib/use-semantic-noise';
import { anchorReader } from '../lib/quiet-changes';
import { publishDiffAppearance } from '../lib/use-diff-appearance';
import { NoiseLedgerChip } from './QuietChanges';
import { codeIntelligenceSettings } from '../lib/code-intelligence';
import {
  fileIsReady,
  prepareFile,
  prefetchInspection,
  commitPositionId,
  inspectionData,
} from '../lib/inspection-cache';
import { ArrowDown, ArrowUp, Files, GitCompareArrows, ListChecks, MessageSquare, Search, PanelRight, ChevronDown, ChevronRight, FoldVertical, Network, PanelLeft, RefreshCw, RotateCcw, SquareArrowOutUpRight, X } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { lazyComponent } from '../lib/lazy-component';
import type { DependencyGraphRequest } from '../lib/dependency-graph';
import { snapshotGraphRequest } from '../lib/dependency-graph-cache';
import type { DiagramLink } from '../lib/explanation-diagrams';
import { finishVHint, useVHint } from '../lib/review-hint';
import { ChangesFileTree } from './ChangesFileTree';
import { ChangesSymbolTree } from './ChangesSymbolTree';
import { beginJump, dropWaitingKey, hasSymbolTarget, jumpOnItsWay, peekReadingPlace, peekReviewTarget, peekTreeCursor, readerMoved, requestSymbolJump, setReviewFile, setReviewTarget, whenJumpLands } from '../lib/tree-symbol-sync';
import { loadTreeSymbols, peekTreeSymbols, treeSymbolsSupported } from '../lib/use-tree-symbols';
import {
  FILE_STOP,
  countedIds,
  createTickStack,
  moveMirrors,
  currentItem,
  itemsLeft,
  readingItem,
  reviewStops,
  stepUnviewed,
  type ReviewFile,
  type ReviewItem,
  type ReviewPlace,
  type ReviewTick,
} from '../lib/tree-symbol-review';
import { ensureCarried, updatedCount, useCarry } from '../lib/symbol-carry';
import { markSeen, pageStep, pagerOf, seenShare, setPaging } from '../lib/review-paging';
import { commentAnchor, openReviewComment, peekLineSelection } from '../lib/review-comment';
import { useCommandCenter, type AppCommand } from '../lib/command-center';
import { inFrontPanel } from './GitHubReviewThread';
import { firstChangedLine, openInEditor, prRepository, useOpenInEditorLabel } from '../lib/open-in-editor';
import { patchHunks } from '../lib/semantic-noise';
import { collapseTargets, foldFiles, syncFolds, unfoldFile, useOpenViewed, type CollapseKind } from '../lib/changes-folds';
import { markReviewSymbols, registerCountedSymbols, releaseHeld, setBeforeCollapse, useHeldFiles } from '../lib/symbol-file-sync';
import { readingSymbol, rowDestination, type TopLevelChanges, type TreeSymbolNode } from '../lib/tree-symbols';
import type { FileSymbols } from '../lib/tree-symbol-paths';
import { toast } from './ui/toast';
import { TOP_LEVEL_ID, type ChangedSymbol } from '../lib/symbol-outline';
import { inTreeOrder, isSetAside, SET_ASIDE_FOLDER, selectedEntry } from '../lib/tree-file-order';
import { ChangesFileResize } from './ChangesFileResize';
import { patchBounds, patchExcerpt } from '../lib/chat-citations';
import type { ChatCitationSource } from './ChatCitation';
import { DiffAppearanceMenu } from './DiffAppearanceMenu';
import { useChangesComments } from './useChangesComments';
import { fileConversationId, fileQuestionKey, PrFileChat } from './PrFileChat';
import { ReviewDraftBoundary, useSessionDraftId } from '../lib/session-drafts';
import { keepChatSuggestionFor, offerChatSuggestion, useSuggestionKey } from '../lib/use-suggestion-draft';
import { Button } from './ui/button';
import { changesRevision, type PrChanges } from '../lib/pr-changes';
import { staleDiffRefresh } from '../lib/use-stale-diff-refresh';
import { hasViewedMarks, progressVersion, registerChangeProgress, resetViewed, restoreViewed, useFileProgress } from '../lib/file-view-progress';
import type { AgentBriefView } from '../lib/agent-brief';
import type { ReviewSubject } from '../lib/workbench';
import type { Preferences } from '../lib/types';
import { preferencesUpdated } from '../lib/use-repository-settings';
import { usePrDiscussions } from '../lib/use-pr-discussions';
import { countRender } from '../lib/render-count';
import { openDiffComments } from '../lib/response-needed';
import { SinceReviewContext } from '../lib/use-since-review';
import { filterDefaultFor } from '../lib/since-review';
import { SinceReviewDiffContext } from './SinceReviewDiff';

/** Moved code alone, for its count beside the switch. */
const MOVES_ONLY = { ...NO_SWITCHES, moves: true };
// Changes' Dependencies view, with the diagram card it draws through: loaded when the view first opens.
const DependencyGraphPanel = lazyComponent(() => import('./DependencyGraphCard').then((module) => module.DependencyGraphPanel));

/**
 * Symbol links' watch (lib/symbol-link-store.ts): more symbols are known once a parse, a comparison or a move lands, as
 * the tree's own symbols do (lib/use-tree-symbols.ts): one update once the view is still, however many land. Outside
 * the view, so a withdrawn source that keeps it holds nothing of the view's.
 */
function watchSymbolLinks(notify: () => void) {
  let pending: (() => void) | undefined;
  const changed = () => {
    if (pending) return;
    pending = whenSettled(() => {
      pending = undefined;
      notify();
    });
  };
  const stops = [onDefinitions(changed), onNoise(changed), onMoves(changed)];
  return () => {
    pending?.();
    stops.forEach((stop) => stop());
  };
}
/** Keys that scroll the diff when it has focus: pressing one there is the reader moving on their own. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
/** How long the place `n` went to stays where the next `n` starts, while the diff scrolls there. */
const NAV_CURSOR_MS = 1_500;
/** How long `n` waits for one file's symbols to be read and parsed. */
const NAV_LOAD_MS = 4_000;
/** How long a press keeps waiting for one file's symbols, in NAV_LOAD_MS waits, before it says they are still loading. */
const NAV_GIVE_UP_MS = 30_000;
/** Files one press of `n` reads at most before it asks the reader to press again. */
const NAV_MAX_LOADS = 12;
/** A wait shorter than this shows no "Loading symbols…". */
const LOADING_NOTICE_MS = 200;
/** How long `n`'s notices stay. */
const NOTICE_MS = 2_500;
interface Position {
  selected: string;
  scroll: Record<string, number>;
}
const positions = new Map<string, Position>();
function loadPosition(id: string): Position {
  let saved: Position | undefined = positions.get(id);
  if (!saved) {
    try {
      saved =
        (JSON.parse(localStorage.getItem(`gnosis-changes-position:${id}`) ?? 'null') as Position | null) ?? undefined;
    } catch {
      /* Optional. */
    }
    if (!saved || typeof saved.selected !== 'string' || typeof saved.scroll !== 'object')
      saved = { selected: '', scroll: {} };
    positions.set(id, saved);
  }
  return saved;
}
export function rememberChangesFile(subjectId: string, path: string) {
  const position = loadPosition(subjectId);
  position.selected = path;
  try { localStorage.setItem(`gnosis-changes-position:${subjectId}`, JSON.stringify(position)); } catch { /* Optional position. */ }
}
/** Requests to open the Dependencies view already used: a view mounted again (a tab switch) does not reopen it. */
const openedGraphRequests = new WeakSet<ChangesInitialFile>();
export interface ChangesInitialFile {
  url: string;
  path: string;
  line?: number;
  /** Last line of a range, such as the lines a chat answer used. */
  endLine?: number;
  headSha?: string;
  side?: 'before' | 'after';
  /** Set when jumping from an agent brief comment, which belongs to the view it was written in. */
  view?: AgentBriefView;
  /** A review item of the file to go to, as its tree row does (a symbol link, components/SymbolLink.tsx). */
  item?: string;
  /** Where that item's definition is (a symbol link read from the patch): the line to go to when no row has its id. */
  itemAt?: { name: string; side: 'before' | 'after'; line: number };
  /** Open the Dependencies view, the full graph (the Explanation overview's "Full graph in Changes"); `path` is empty. */
  dependencies?: true;
}
export interface CommitWorkspace {
  breadcrumbs?: ReviewCrumb[];
  snapshot?: PrChanges;
  sidebar: ReactNode;
  header: ReactNode;
  status: ReactNode;
  tools: ReactNode;
  fileStatus: ReactNode;
  filesOpen: boolean;
  toggleFiles: () => void;
  onOpenCurrentFile: (url: string, path: string) => void;
}
export function PrChangesView({
  subject,
  preferences,
  commit,
  initialFile,
  combined,
  local,
  toolbar,
  preferredPath,
  onActiveFile,
  onOpenBrief,
  onOpenFeedback,
  landOnUnviewed,
}: {
  /** A nonce: select the first file not yet marked viewed, once the files load. A review request lands here. */
  landOnUnviewed?: number;
  account?: string;
  onOpenFeedback?: (url?: string, threadId?: string) => void;
  subject: ReviewSubject;
  preferences: Preferences;
  commit?: CommitWorkspace;
  combined?: { snapshot: PrChanges; onOpenSource: (url: string, path: string) => void };
  /**
   * A worktree's changes (docs/local-work.md): read by the caller, shown as is. No GitHub reads, comments or review;
   * Viewed keys on each file's content (`changeId`).
   */
  local?: { snapshot: PrChanges; desk?: { single: boolean; toggle: () => void } };
  toolbar?: ReactNode;
  preferredPath?: string;
  onActiveFile?: (path: string) => void;
  onOpenBrief?: () => void;
  initialFile?: ChangesInitialFile;
}) {
  useRenderSpan('changes render');
  countRender('PrChangesView');
  // A snapshot the caller supplies: the stack's combined diff or a worktree's changes.
  const supplied = combined ?? local;
  const desk = local?.desk;
  const [showFileOptions, setShowFileOptions] = useState(false);
  const searchFile = useRef<HTMLInputElement>(null);
  const positionId = combined ? `combined:${subject.id}` : local ? `local:${subject.id}` : commit ? commitPositionId(subject.id, commit.snapshot) : subject.id;
  const stream = useRef<CommitDiffStreamHandle>(null);
  // A file chosen in the tree is scrolled to a frame later (select, below), and the stream then holds it in place: the
  // browser checks count that hold from the choice, not from the scroll.
  const fileJumps = useRef(0);
  // The newest symbol link jump: one still waiting for its file's symbols gives way to a newer one.
  const linkJumps = useRef(0);
  useLayoutEffect(() => registerSettled('diff-stream-hold', () => (fileJumps.current ? 'a jump to a file is on its way' : true)), []);
  const workspace = useRef<HTMLElement>(null);
  const [chatFocusRequest, setChatFocusRequest] = useState(0);
  const [chatEntry, setChatEntry] = useState<Entry>();
  // A cached diff can find its line before the stream scrolls to the file.
  // Publish the line only after that scroll, so the file's top cannot win the race.
  const [jump, setJump] = useState<ChangesInitialFile>();
  const selectionRequest = useRef(0);
  const [position] = useState<Position>(() => structuredClone(loadPosition(positionId)));
  const [loadedSnapshots, setSnapshots] = useState<PrChanges[]>(() =>
    supplied ? [] : subject.members.flatMap((member) => inspectionData.peekChanges(member) ?? [])
  );
  const snapshots = useMemo(
    () => supplied ? [supplied.snapshot] : (commit ? (commit.snapshot ? [commit.snapshot] : []) : loadedSnapshots),
    [supplied?.snapshot, commit?.snapshot, !!commit, loadedSnapshots]
  );
  usePrReadVisit(
    snapshots.map((snapshot) => ({ url: snapshot.url, headSha: snapshot.metadata.headSha })),
    !commit && !supplied
  );
  const [selected, setSelected] = useState(position.selected);
  const hoverCancel = useRef<() => void>(() => {});
  const [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [newer, setNewer] = useState(false),
    [checkError, setCheckError] = useState('');
  const [loadErrors, setLoadErrors] = useState<InspectionFailure[]>([]);
  const [query, setQuery] = useState(''),
    [unviewed, setUnviewed] = useState(false),
    // "Show only: <tag>" (lib/hunk-tags.ts): for this view while it is open, never saved.
    [tagOnly, setTagOnly] = useState<HunkTag>(),
    [treeOpen, setTreeOpen] = useState(() => window.innerWidth > 700);
  // A tree that closed because the window was narrow opens again the next time this tab is shown wide,
  // as it did when tabs remounted on every visit.
  const narrowClosed = useRef(false);
  const treeOpenNow = useRef(treeOpen);
  treeOpenNow.current = treeOpen;
  // Layout effect: a kept tab misses resizes while hidden, so apply the current width before it paints.
  useLayoutEffect(() => {
    const narrow = window.matchMedia('(max-width: 700px)');
    const resize = () => {
      if (!narrow.matches) return;
      if (treeOpenNow.current) narrowClosed.current = true;
      setTreeOpen(false);
    };
    if (narrow.matches) resize();
    else if (narrowClosed.current) { narrowClosed.current = false; setTreeOpen(true); }
    narrow.addEventListener('change', resize);
    return () => narrow.removeEventListener('change', resize);
  }, []);
  const [treeWidth, setTreeWidth] = useState(() => {
    const defaultWidth = commit ? 320 : 270;
    try {
      const saved = Number(localStorage.getItem('gnosis-changes-tree-width'));
      return Number.isFinite(saved) && saved > 0 ? Math.max(180, Math.min(500, saved)) : defaultWidth;
    } catch {
      return defaultWidth;
    }
  });
  const [prefs, setPrefs] = useState(preferences),
    [preferenceError, setPreferenceError] = useState('');
  const appearance = useDiffAppearance(prefs.diffAppearance);
  const layout = useDiffLayout(prefs.diffLayout);
  // Noise switches (lib/noise-switches.ts): the reader's, with the PR's repository's own first (Settings › Repositories).
  const noiseUrl = subject.members[0]?.url;
  const noiseFilter = useNoiseFilter(appearance, noiseUrl);
  const repositorySwitches = useRepositorySettings().settings[repositoryKey(repositoryOfUrl(noiseUrl) ?? '')]?.noiseSwitches;
  const writes = useRef(Promise.resolve());
  useEffect(
    () =>
      setPrefs((p) => ({
        ...p,
        provider: preferences.provider,
        model: preferences.model,
        codeTheme: preferences.codeTheme,
        codeIntelligence: preferences.codeIntelligence,
      })),
    [preferences.provider, preferences.model, preferences.codeTheme, preferences.diffLayout, preferences.diffAppearance, preferences.codeIntelligence]
  );
  const progress = useFileProgress();
  const discussion = usePrDiscussions(commit || local ? [] : subject.members.map((member) => member.url));
  const [returnToThreads, setReturnToThreads] = useState(false);
  const [standaloneThreads, setStandaloneThreads] = useState(false);
  const threadsButton = useRef<HTMLButtonElement>(null);
  const dock = useDockReader(stream);
  const threadsOpen = !commit && !local && (dock ? dock.panel === 'threads' : standaloneThreads);
  const toggleThreads = (inspecting = false) => {
    setReturnToThreads(inspecting);
    if (dock) dock.select(threadsOpen ? null : 'threads');
    else {
      stream.current?.preservePosition();
      setStandaloneThreads(!threadsOpen);
      setChatOpen(false);
    }
    if (threadsOpen) threadsButton.current?.focus({ preventScroll: true });
    else if (window.innerWidth <= 700) setTreeOpen(false);
  };
  const threadsLabel = returnToThreads && !threadsOpen ? 'Return to threads' : 'Threads';
  const [chatRequested, setChatOpen] = useState(false);
  const [selection, setSelection] = useState('');
  const chatOpen = chatRequested && (dock?.panel === undefined || dock.panel === 'chat');
  useEffect(() => {
    if (dock?.panel === null) setChatOpen(false);
  }, [dock?.panel]);
  const alive = useRef(true),
    generation = useRef(0);
  const persist = () => {
    positions.set(positionId, structuredClone(position));
    try {
      localStorage.setItem(`gnosis-changes-position:${positionId}`, JSON.stringify(position));
    } catch {
      /* Session position remains. */
    }
  };
  const loadController = useRef<AbortController | undefined>(undefined);
  const [pendingMembers, setPendingMembers] = useState<string[]>([]);
  async function load(refresh: boolean, onlyUrl?: string) {
    if (commit || supplied) return;
    const current = ++generation.current;
    setLoading(true);
    setError('');
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    const members = subject.members.filter(m => !onlyUrl || m.url === onlyUrl);
    const waiting = new Set(members.map(m => m.url));
    setPendingMembers([...waiting]);
    const next = new Map(loadedSnapshots.map(s => [s.url, s]));
    const failures = new Map(loadErrors.filter(e => onlyUrl && e.url !== onlyUrl).map(e => [e.url, e]));
    setLoadErrors([...failures.values()]);
    try {
      await loadInspectionBatch(members, (member, signal) => inspectionData.readChanges(member, refresh, false, signal), (member, result) => {
        if (!alive.current || current !== generation.current) return;
        if ('value' in result) {
          registerChangeProgress(result.value);
          next.set(member.url, result.value);
        } else failures.set(member.url, inspectionFailure(member.url, result.error));
        waiting.delete(member.url);
        stream.current?.preservePosition();
        setSnapshots(subject.members.flatMap(m => next.get(m.url) ?? []));
        setLoadErrors([...failures.values()]);
        setPendingMembers([...waiting]);
      }, controller.signal);
      if (alive.current && current === generation.current && !controller.signal.aborted) {
        if (refresh && !failures.size) setNewer(false);
        setCheckError('');
      }
    } finally {
      if (alive.current && current === generation.current) { setLoading(false); setPendingMembers([]); }
    }
  }
  const shownSnapshots = useRef(loadedSnapshots);
  shownSnapshots.current = loadedSnapshots;
  /**
   * A diff here whose contents do not match its patch (lib/stale-diff-refresh.ts) reads its PR's changes again,
   * listing the suspect files anew (`recheck`), beside any load in progress: it never cancels one. At the same head the
   * refreshed files replace the shown ones, keeping the reader's place. A newer head is offered as New commits, as
   * the head watch offers it: the open diff stays until the reader moves. The reader's own Refresh moves, as Update
   * changes does.
   */
  useEffect(() => {
    if (commit || supplied) return;
    const stops = subject.members.map((member) =>
      staleDiffRefresh.register(member.url, async (url, revision, paths, interactive) => {
        const value = await inspectionData.readChanges(member, true, interactive ? false : 'view', undefined, { ...revision, paths });
        const shown = shownSnapshots.current.find((snapshot) => snapshot.url === url);
        if (!alive.current || !shown) return shown?.metadata;
        if (!interactive && changesRevision(value.metadata) !== changesRevision(shown.metadata)) {
          setNewer(true);
          return shown.metadata;
        }
        // The same files listed again: nothing new to show, so the view keeps its snapshot and its state.
        const patch = (snapshot: PrChanges, path: string) => snapshot.files.find((file) => file.path === path)?.patch;
        if (
          changesRevision(value.metadata) === changesRevision(shown.metadata) &&
          value.files.length === shown.files.length &&
          paths.every((path) => patch(value, path) === patch(shown, path))
        )
          return shown.metadata;
        registerChangeProgress(value);
        stream.current?.preservePosition();
        setSnapshots((previous) => previous.map((snapshot) => (snapshot.url === url ? value : snapshot)));
        return value.metadata;
      })
    );
    return () => stops.forEach((stop) => stop());
  }, [subject.id, !!commit, !!supplied]);
  useEffect(() => {
    alive.current = true;
    if (!commit && !supplied && loadedSnapshots.length === subject.members.length) loadedSnapshots.forEach(registerChangeProgress);
    else if (!commit && !supplied) void load(false);
    return () => {
      alive.current = false;
      generation.current++;
      loadController.current?.abort();
      hoverCancel.current();
    };
  }, [subject.id]);
  const revision = snapshots.map((s) => `${s.url}:${changesRevision(s.metadata)}`).join('|');
  useEffect(() => {
    if (commit || supplied || !snapshots.length) return;
    let cancelled = false;
    const check = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        for (const snapshot of snapshots) {
          const current = await window.electronAPI.checkPrChanges(snapshot.url);
          if (!cancelled && changesRevision(current) !== changesRevision(snapshot.metadata)) setNewer(true);
        }
        if (!cancelled) setCheckError('');
      } catch {
        if (!cancelled) setCheckError('Could not check for new commits. Showing the saved version.');
      }
    };
    const stop = watchGitHub({ kind: 'metadata', priority: 'active', targets: snapshots.map(snapshot => ({ url: snapshot.url })) }, update => {
      if (update.kind !== 'metadata') return;
      const snapshot = snapshots.find(snapshot => snapshot.url === update.url);
      if (snapshot && changesRevision(update.value) !== changesRevision(snapshot.metadata)) setNewer(true);
      setCheckError('');
    }, () => setCheckError('Could not check for new commits. Showing the saved version; retrying automatically.'));
    if (stop) return stop;
    void check();
    const timer = setInterval(() => void check(), 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [revision]);
  // A kept tab can outlive a queue update. A newer head the queue already knows needs no GitHub check.
  const queueHeads = subject.members.map((member) => `${member.url}:${member.headSha}`).join('|');
  useEffect(() => {
    if (commit || supplied || !snapshots.length) return;
    const moved = snapshots.some((snapshot) => {
      const member = subject.members.find((m) => m.url === snapshot.url);
      return !!member?.headSha && member.headSha !== snapshot.metadata.headSha;
    });
    if (moved) setNewer(true);
  }, [queueHeads, revision]);
  const treeEntriesInOrder = useMemo<Entry[]>(
    () =>
      inTreeOrder(
        snapshots.flatMap((snapshot) => {
          const index = subject.members.findIndex(member => member.url === snapshot.url);
          const prefix =
            subject.kind === 'stack' && !commit && !supplied
              ? `${String(index + 1).padStart(2, '0')} · ${snapshot.metadata.baseRepo?.replace('/', ' · ') ?? 'PR'} #${snapshot.url.split('/').pop()}/`
              : '';
          return snapshot.files.map((file) => ({ key: prefix + file.path, snapshot, file }));
        }),
        (entry) => entry.key
      ),
    [snapshots, subject.kind, !!commit, !!supplied]
  );
  const filters = useRawFileFilters(snapshots);
  // Lockfiles and generated files (lib/noise-safety.ts): with the switch on, each one no safety rule keeps open moves
  // into a folder at the end of the tree, and the stream, and starts collapsed. Its key changes with it.
  // Read again only when a file's generated signal changes: a lockfile's patch can be long.
  const generatedSignature = treeEntriesInOrder
    .map((e) => {
      const generated = filters.kind(e.snapshot, e.file).generated;
      return generated.value ? `${e.key}\u0001${generated.reason}` : '';
    })
    .join('\n');
  // Lockfiles' dependency summaries (lib/dependency-summary.ts), from their patches: read once per list.
  const lockSummaries = useMemo(() => {
    const map = new Map<string, DependencySummary>();
    for (const e of treeEntriesInOrder) {
      if (e.file.status !== 'modified') continue;
      const summary = dependencySummary(e.file.path, e.file.patch);
      if (summary) map.set(e.key, summary);
    }
    return map;
  }, [treeEntriesInOrder]);
  const asideOf = useMemo(
    () => new Map(treeEntriesInOrder.map((e) => [e.key, setAsideWithDependencies(e.file.path, filters.kind(e.snapshot, e.file).generated, e.file.patch, lockSummaries.get(e.key))])),
    [treeEntriesInOrder, generatedSignature, lockSummaries]
  );
  const asideKeys = !commit && noiseFilter.generated ? treeEntriesInOrder.filter((e) => asideOf.get(e.key)?.reason).map((e) => e.key).join('\n') : '';
  const entries = useMemo<Entry[]>(() => {
    if (!asideKeys) return treeEntriesInOrder;
    const aside = new Set(asideKeys.split('\n'));
    return inTreeOrder(
      treeEntriesInOrder.map((e) => (aside.has(e.key) ? { ...e, key: `${SET_ASIDE_FOLDER}/${e.key}` } : e)),
      (entry) => entry.key
    );
  }, [treeEntriesInOrder, asideKeys]);
  const asideFor = (e: Entry) => asideOf.get(isSetAside(e.key) ? e.key.slice(SET_ASIDE_FOLDER.length + 1) : e.key);
  const incomplete = snapshots.some(s => s.filesTruncated) || loadErrors.length > 0 ||
    (!commit && !supplied && snapshots.length < subject.members.length);
  const kinds = new Map(entries.map((e) => [e.key, filters.kind(e.snapshot, e.file)]));
  // Code-class tags (lib/hunk-tags.ts): each file's category gives its rule tag; the explanation tags the hunks its
  // sections show. The filter menu offers the tags these hold, with how many files hold each.
  const explainedTags = useContext(HunkTagsContext);
  // "Show only" filters the PR's own diff, where the explanation's tags apply: a commit, the stack's combined diff or a
  // comparison offers no filter, and one chosen before is cleared (it would hide hunks by rule tags alone).
  const tagFilterOn = !commit && !combined && !snapshots.some((snapshot) => snapshot.comparison);
  useEffect(() => {
    if (!tagFilterOn) setTagOnly(undefined);
  }, [tagFilterOn]);
  const categories = new Map(entries.map((e) => [e.key, fileCategory(e.file.path, kinds.get(e.key))]));
  const ownChangesOf = (e: Entry) => !commit && !combined && !e.snapshot.comparison;
  const tagPlacesOf = (e: Entry) =>
    ownChangesOf(e) ? explainedTags?.placesFor(e.snapshot.url, e.file.path, e.snapshot.metadata.headSha) : undefined;
  const tagFiles = HUNK_TAGS.flatMap(({ id }) => {
    const files = entries.filter((e) => {
      const rule = ruleHunkTag({ category: categories.get(e.key) });
      if (rule) return rule.tag === id;
      return ownChangesOf(e) && !!explainedTags?.files.get(id)?.has(tagFileKey(e.snapshot.url, e.file.path)) && !!tagPlacesOf(e);
    }).length;
    return files ? [{ tag: id, files }] : [];
  });
  const allowed = entries.filter(
    (e) =>
      !hiddenByFileFilters(filters.kind(e.snapshot, e.file), filters.state) &&
      !hiddenByFileExtensions(e.file.path, filters.state.hiddenExtensions) &&
      fileShownByTagFilter(ruleHunkTag({ category: categories.get(e.key) }), tagPlacesOf(e), tagFilterOn ? tagOnly : undefined)
  );
  const hidden = entries.length - allowed.length;
  // A file its ticks just marked Viewed stays listed under Unviewed only until the reader moves on from it.
  const heldFiles = useHeldFiles();
  // "Changed since your review" (lib/since-review.ts): the PR's own diff lists only the files the comparison from the
  // review baseline changed. On return, it is on by default, as the reader found it when the comparison arrived.
  const sinceReview = useContext(SinceReviewContext);
  const sinceReviewOn = !commit && !supplied && !!sinceReview && sinceReview.changes && !sinceReview.record.read;
  // Taken once a comparison has arrived, and again for a new one (a push or a review): lib/since-review.ts.
  const sinceDefault = useRef<{ pair: string; value: boolean }>(undefined);
  const sincePair = sinceReview?.pair ?? '';
  sinceDefault.current = filterDefaultFor(sinceDefault.current, {
    pair: sincePair,
    ready: !!sinceReview && (sinceReview.changes || sinceReview.members.some((member) => member.state?.kind === 'files')),
    record: sinceReview?.record ?? {},
    changes: !!sinceReview?.changes,
  });
  // The reader's own choice is for the comparison it was made on.
  const [sinceChoice, setSinceChoice] = useState<{ pair: string; on: boolean }>();
  const sinceChosen = sinceChoice?.pair === sincePair ? sinceChoice.on : undefined;
  const setSinceChosen = (on: boolean) => setSinceChoice({ pair: sincePair, on });
  const changedSince = sinceReviewOn && (sinceChosen ?? sinceDefault.current?.value ?? false);
  const sinceDiff = useMemo(() => (sinceReviewOn ? { fold: changedSince } : undefined), [sinceReviewOn, changedSince]);
  const visible = allowed.filter(
    (e) =>
      (!unviewed || !progress.isFileViewed(viewKey(e)) || heldFiles.has(viewKey(e))) &&
      (!changedSince || sinceReview?.fileChanged(e.snapshot.url, e.file.path, e.file.previousPath))
  );
  // The selected file, followed into or out of the set-aside folder when Lockfiles and generated files moves it.
  const { key: selectedKey, entry } = selectedEntry(visible, entries, selected, () =>
    !position.selected && preferredPath ? visible.find((e) => e.file.path === preferredPath) : undefined
  );
  const activeKey = entry ? viewKey(entry) : '';
  // Use as suggestion: an offer is for the file it jumped to; moving to another file drops it.
  const suggestionKey = useSuggestionKey();
  const offerOwner = useId();
  useEffect(() => keepChatSuggestionFor(offerOwner, activeKey ? suggestionKey(activeKey) : undefined), [activeKey]);
  const carried = useRef(false);
  useEffect(() => {
    if (carried.current || !entries.length) return;
    carried.current = true;
    if (!position.selected && preferredPath) {
      const match = entries.find(e => e.file.path === preferredPath);
      if (match) { setSelected(match.key); requestAnimationFrame(() => stream.current?.scrollToFile(match.key)); }
    }
  }, [entries]);
  useEffect(() => { if (entry) onActiveFile?.(entry.file.path); }, [activeKey]);
  // Open in editor (#405 phase 2) from the command palette: the file in view, at its selected line or its first change.
  // Not in a commit or range view, whose lines are not the head's. Registered per view and read when the palette
  // opens, so only the view in the front workspace panel offers it.
  const editorLabel = useOpenInEditorLabel();
  const editorRepo =
    entry && !combined && !commit && !entry.snapshot.comparison && entry.file.status !== 'deleted'
      ? prRepository(entry.snapshot.url, entry.snapshot.metadata.baseRepo)
      : undefined;
  const editorCommands = useRef<AppCommand[]>([]);
  editorCommands.current =
    entry && editorRepo
      ? [
          {
            id: 'changes:open-in-editor',
            icon: SquareArrowOutUpRight,
            label: `${editorLabel}: ${entry.file.path}`,
            keywords: 'open in editor vscode code cursor zed jetbrains intellij local clone file line',
            group: 'Changes',
            perform: () => {
              const selection = peekLineSelection(activeKey);
              const line =
                selection && selection.side !== 'deletions' ? Math.min(selection.start, selection.end) : firstChangedLine(entry.file.patch);
              return openInEditor({
                prUrl: entry.snapshot.url,
                repo: editorRepo,
                headRepo: entry.snapshot.metadata.headRepo,
                headSha: entry.snapshot.metadata.headSha,
                path: entry.file.path,
                line,
              }).then(() => {});
            },
          },
        ]
      : [];
  // Collapse viewed files and Collapse test files (lib/changes-folds.ts): one-shot folds of the files shown now. A
  // file held open by its ticks folds too.
  // Folds are this view's own: another view of the same files never shows them.
  const foldScope = useId();
  // Collapse viewed files folds the Viewed files that show open now; the others are collapsed already.
  const openViewed = useOpenViewed(foldScope);
  // A file set aside starts collapsed, once: opening it, or a jump to it, keeps it open. A file no longer set aside (the
  // switch off) opens again, and folds again when it is set aside next.
  const foldedAside = useRef(new Set<string>());
  useEffect(() => {
    const now = new Set(entries.filter((e) => isSetAside(e.key)).map((e) => viewKey(e)));
    for (const key of [...foldedAside.current])
      if (!now.has(key)) {
        foldedAside.current.delete(key);
        unfoldFile(foldScope, key);
      }
    if (!asideKeys) return;
    const aside = entries.filter((e) => isSetAside(e.key) && !foldedAside.current.has(viewKey(e)));
    for (const e of aside) foldedAside.current.add(viewKey(e));
    // The file the reader is on stays open: setting it aside moves it, and it stays selected (selectedEntry).
    const fresh = aside.filter((e) => e.key !== entry?.key).map((e) => viewKey(e));
    if (fresh.length) foldFiles(foldScope, fresh, progress.isFileViewed);
  }, [asideKeys, foldScope]);
  const collapseRead = {
    key: viewKey,
    viewed: (e: Entry) => progress.isFileViewed(viewKey(e)) && openViewed.has(viewKey(e)),
    // The shared test signal, with the reader's own classification (lib/file-kinds.ts).
    test: (e: Entry) => !!kinds.get(e.key)?.test.value,
  };
  // The files the view counts: all of the PR's, or, under "Changed since your review", only those (the tree's count
  // and the viewed count follow the filter).
  // What the changes count from: the reader's review, or the version of the explanation they last read.
  const sincePhrase = sinceReview?.members.length && sinceReview.members.every((member) => member.baseline.kind === 'read') ? 'since you last read' : 'since your review';
  // The PR's fork point moved since the review: the comparison left the base's changes out (lib/since-review-rebase.ts).
  const sinceRebased = sinceReview?.members.map((member) => (member.state?.kind === 'files' ? member.state.rebased : undefined)).find(Boolean);
  const counted = changedSince ? entries.filter((e) => sinceReview?.fileChanged(e.snapshot.url, e.file.path, e.file.previousPath)) : entries;
  const viewedCount = counted.filter((entry) => progress.isFileViewed(viewKey(entry))).length;
  const collapseCounts = { viewed: collapseTargets(visible, 'viewed', collapseRead).length, tests: collapseTargets(visible, 'tests', collapseRead).length };
  const collapseFiles = (kind: CollapseKind) => {
    const keys = collapseTargets(visible, kind, collapseRead);
    if (!keys.length) return;
    // Files fold above the reader too: the stream keeps what they look at in place, as other bulk collapses do.
    stream.current?.preservePosition();
    releaseHeld({ only: new Set(keys) });
    foldFiles(foldScope, keys, progress.isFileViewed);
  };
  // A fold ends once its file's Viewed mark changes, by any path, and goes with an older revision or with the view.
  const liveKeys = entries.map((e) => viewKey(e)).join('\n');
  useEffect(() => {
    syncFolds(foldScope, progress.isFileViewed, new Set(liveKeys.split('\n')));
  }, [foldScope, liveKeys, progressVersion()]);
  useEffect(() => () => syncFolds(foldScope, progress.isFileViewed), [foldScope]);
  const collapseCommands = useRef<AppCommand[]>([]);
  // Offered as the Files menu offers them: each only while it has files to fold.
  collapseCommands.current = [
    ...(collapseCounts.viewed
      ? [
          {
            id: 'changes:collapse-viewed',
            icon: FoldVertical,
            label: 'Collapse viewed files',
            keywords: 'fold close hide viewed files changes diff',
            group: 'Changes',
            perform: () => collapseFiles('viewed'),
          },
        ]
      : []),
    ...(collapseCounts.tests
      ? [
          {
            id: 'changes:collapse-tests',
            icon: FoldVertical,
            label: 'Collapse test files',
            keywords: 'fold close hide test tests spec files changes diff',
            group: 'Changes',
            perform: () => collapseFiles('tests'),
          },
        ]
      : []),
  ];
  const commandCenter = useCommandCenter();
  useEffect(
    () =>
      commandCenter?.register(`collapse-files:${foldScope}`, () => {
        const element = workspace.current;
        return element?.checkVisibility() && inFrontPanel(element) ? collapseCommands.current : [];
      }),
    [commandCenter, foldScope]
  );
  const editorScope = useId();
  useEffect(
    () =>
      commandCenter?.register(`open-in-editor:${editorScope}`, () => {
        const element = workspace.current;
        return element?.checkVisibility() && inFrontPanel(element) ? editorCommands.current : [];
      }),
    [commandCenter, editorScope]
  );
  function openFileChat(target: Entry, quote?: string) {
    if (quote !== undefined || !chatEntry || viewKey(chatEntry) !== viewKey(target)) setSelection(quote ?? '');
    setChatEntry(target);
    setReturnToThreads(false);
    setStandaloneThreads(false);
    dock?.select('chat');
    setChatOpen(true);
    setChatFocusRequest((request) => request + 1);
  }
  useKeyboardShortcuts({
    c: () => { if (entry) openFileChat(entry); },
  }, { enabled: !!entry, capture: true, scope: workspace });
  const awaitingSelection = loading && !!selected && !entries.some(e => e.key === selectedKey);
  const wasAwaiting = useRef(false);
  useEffect(() => {
    if (wasAwaiting.current && !awaitingSelection && selectedKey && entries.some(e => e.key === selectedKey)) stream.current?.scrollToFile(selectedKey);
    wasAwaiting.current = awaitingSelection;
  }, [awaitingSelection]);
  const visibleSignature = visible.map((e) => e.key).join('\n');
  useEffect(() => {
    // A file that moved aside is `entry` already: it stays selected, and in view.
    if (!awaitingSelection && entry && !visible.some((e) => e.key === selected)) {
      setSelected(entry.key);
      // A fresh commit opens at its message; filter fallbacks still jump to the next file.
      if (selected || !commit?.header) stream.current?.scrollToFile(entry.key);
    }
  }, [visibleSignature, awaitingSelection, entry?.key]);
  const reveal = async () => {
    setUnviewed(false);
    setTagOnly(undefined);
    await filters.update({ filters: { hideGenerated: false, hideTests: false, hiddenExtensions: [] } });
  };
  const viewedSignature = visible.map((e) => (progress.isFileViewed(viewKey(e)) ? '1' : '0')).join('');
  // Hunk scopes (#393): every supported file's contents load in the background, in diff order, while this view is
  // open, after the reads of files in view. Closing the view stops it.
  const prefetchOwner = useId();
  const scopeFiles = useMemo(
    () => visible.map((e) => ({ key: viewKey(e), snapshot: e.snapshot, file: e.file })),
    [entries, visibleSignature]
  );
  const codeSettings = useMemo(() => codeIntelligenceSettings(prefs), [prefs.codeIntelligence]);
  // Quiet changes (#396): each file's comparison as it lands, for the tree, the progress and the Hidden list.
  useSyntaxPrefetch(prefetchOwner, scopeFiles, (file) => progress.isFileViewed(file.key), codeSettings, noiseFilter);
  // Comparisons land for every view's files. This view renders again only when its own quiet files change: a string
  // of them is the store's snapshot, so other views' comparisons cost it a lookup per file and no render.
  const quietKeys = useMemo(() => visible.map((e) => ({ key: e.key, fileKey: viewKey(e) })), [entries, visibleSignature]);
  const quiet = useQuietSummary(quietKeys, noiseFilter);
  // Lines to read and the Hidden list (lib/reading-load.ts), over the files the view shows.
  const readingFiles = useMemo(
    () =>
      visible.map((e) => {
        const aside = asideFor(e);
        const lock = lockSummaries.get(isSetAside(e.key) ? e.key.slice(SET_ASIDE_FOLDER.length + 1) : e.key);
        return {
          key: e.key,
          fileKey: viewKey(e),
          path: e.file.path,
          additions: e.file.additions,
          deletions: e.file.deletions,
          setAside: aside?.reason,
          keptOpen: aside?.keptOpen,
          // A lockfile's blocks come from its patch, as its diff reads them, not from a syntax comparison.
          ...(lock?.folds ? { fixedBlocks: dependencyBlocks(e.file.path, e.file.patch, lock), dependencyLine: lock.line } : {}),
        };
      }),
    [entries, visibleSignature, asideOf, lockSummaries]
  );
  const readingLoad = useReadingLoad(readingFiles, noiseFilter);
  // Each switch's count: what it would hide in this PR on its own, with the reader's other switches.
  const generatedLines = useMemo(
    () => readingFiles.reduce((sum, file) => sum + (file.setAside && !file.keptOpen?.length ? file.additions + file.deletions : 0), 0),
    [readingFiles]
  );
  const movedLines = useReadingLoad(readingFiles, MOVES_ONLY).hidden.moves;
  // Lockfile lines under their summaries, on or off: the dependency blocks that are not kept open.
  const dependencyLines = useMemo(
    () =>
      readingFiles.reduce(
        (sum, file) => sum + (file.fixedBlocks ?? []).reduce((lines, block) => lines + (block.kind === 'dependency' ? block.oldCount + block.newCount : 0), 0),
        0
      ),
    [readingFiles]
  );
  const noiseCounts = { ...quiet.could, moves: movedLines, generated: generatedLines, dependencies: dependencyLines };
  // Only the quiet files' labels reach the tree: a new comparison elsewhere in the PR leaves the tree's input alone.
  const quietLabels = [...quiet.files].filter(([, file]) => file.label).map(([key, file]) => `${key}\u0000${file.label}`).join('\n');
  const quietFiles = useMemo(() => new Map(quietLabels ? quietLabels.split('\n').map((row) => row.split('\u0000') as [string, string]) : []), [quietLabels]);
  // Settings › Review › "Show changed symbols in the file tree" (Beta): off is the file tree as it was.
  const treeSymbols = preferences.treeSymbols !== false;
  // Settings › Review › "Mark a symbol viewed after you scroll through it" (Beta): off unless chosen, and only with the
  // tree's symbol rows.
  const autoViewSymbols = treeSymbols && preferences.autoViewSymbols === true;
  const peekOnHover = preferences.peekOnHover !== false;
  const streamFiles = useMemo(
    () => visible.map((e) => ({ key: e.key, file: e.file, viewed: progress.isFileViewed(viewKey(e)) })),
    [entries, visibleSignature, viewedSignature]
  );
  const treeEntries = useMemo(
    () =>
      visible.map((e) => {
        const combinedDiscussion = combined
          ? stackFileDiscussions(e.snapshot, e.file, discussion.discussions)
          : undefined;
        return {
          key: e.key,
          status: e.file.status,
          viewed: progress.isFileViewed(viewKey(e)),
          additions: e.file.additions,
          deletions: e.file.deletions,
          commentCount: combinedDiscussion
            ? combinedDiscussion.count
            : openDiffComments(
                discussion.discussions[e.snapshot.url]?.data?.threads.filter(
                  (t) => t.path === e.file.path || t.path === e.file.previousPath
                )
              ),
          quiet: quietFiles.get(e.key),
          commentError: combinedDiscussion
            ? combinedDiscussion.failures.length > 0
            : !!discussion.discussions[e.snapshot.url]?.error,
          source: treeSymbols ? { fileKey: viewKey(e), snapshot: e.snapshot, file: e.file } : undefined,
        };
      }),
    [entries, visibleSignature, viewedSignature, discussion.discussions, quietFiles, treeSymbols]
  );
  // Files whose every change is noise still count towards review: Viewed is the reviewer's own mark. The progress says
  // how many of the files left are only that, so they read as quick to clear (Viewed & next).
  const quietLeft = visible.filter((e) => quietFiles.has(e.key) && !progress.isFileViewed(viewKey(e)));
  const quietKinds = [...new Set(quietLeft.map((e) => quietFiles.get(e.key)))];
  const quietWord =
    quietKinds.length !== 1 ? 'quiet' : quietKinds[0] === 'Reformatted' ? 'reformatted' : / only$/.test(quietKinds[0] ?? '') ? (quietKinds[0] ?? '').replace(/ only$/, '-only').toLowerCase() : 'quiet';
  const quietNote = quietLeft.length ? `${quietLeft.length} ${quietWord} ${quietLeft.length === 1 ? 'file' : 'files'}` : undefined;
  const changeQuiet = (next: NoiseSwitches) => {
    anchorReader();
    const diffAppearance = { ...appearance, hide: ownSwitchesAfter(next, appearance, repositorySwitches) };
    publishDiffAppearance(diffAppearance);
    savePreferences({ diffAppearance });
  };
  // The link's jump is handled once: files that move later (Lockfiles and generated files) must not send the reader back.
  const handledInitial = useRef<ChangesInitialFile>(undefined);
  useEffect(() => {
    if (!initialFile || initialFile.dependencies || handledInitial.current === initialFile) return;
    const match = entries.find(
      (e) =>
        // The combined diff has one source; its tip may have changed since a brief comment was written.
        (!!supplied || e.snapshot.url === initialFile.url) &&
        (e.file.path === initialFile.path || e.file.previousPath === initialFile.path)
    );
    // Not found yet: a later load may bring it, and the error says so meanwhile.
    if (match) handledInitial.current = initialFile;
    if (match && !initialFile.view && initialFile.headSha && match.snapshot.metadata.headSha !== initialFile.headSha) {
      setError('This annotation belongs to an older commit. Open its source on GitHub from Checks.');
    } else if (match && initialFile.item) goToLinkedItem(match, initialFile.item, initialFile.itemAt);
    else if (match) void select(match.key, initialFile);
    else if (snapshots.length)
      setError(snapshots.some(s => s.url === initialFile.url && s.filesTruncated)
        ? `“${initialFile.path}” is not in the files GitHub returned. This PR’s file list is incomplete.`
        : `“${initialFile.path}” is not in the current PR changes. Choose another file to comment on.`);
  }, [initialFile, entries]);
  const landedUnviewed = useRef<number>(undefined);
  useEffect(() => {
    if (landOnUnviewed === undefined || landedUnviewed.current === landOnUnviewed || !entries.length) return;
    landedUnviewed.current = landOnUnviewed;
    const first = entries.find((e) => !progress.isFileViewed(viewKey(e)));
    if (first) void select(first.key);
  }, [landOnUnviewed, entries]);
  // Keep selection/scroll independent of tabs, queue navigation, and background discovery.
  function warmFile(key: string) {
    const target = entries.find((e) => e.key === key);
    if (!target) return () => {};
    if (fileIsReady(target.snapshot, target.file)) return () => {};
    return prefetchInspection(viewKey(target), () => prepareFile(target.snapshot, target.file, true));
  }
  useEffect(() => {
    if (!entry) return;
    const index = visible.indexOf(entry);
    const cancel = [index + 1, index + 2, index - 1].flatMap((i) => (visible[i] ? [warmFile(visible[i].key)] : []));
    return () => cancel.forEach((stop) => stop());
  }, [activeKey, entries, visibleSignature]);
  /** Selects a file and scrolls to its lines, without leaving the view: a chat trace chip, a move's note. */
  const jumpToLines = (entry: Entry, lines: Pick<ChangesInitialFile, 'line' | 'endLine' | 'side'>) => {
    void select(entry.key, { url: entry.snapshot.url, path: entry.file.path, headSha: entry.snapshot.metadata.headSha, ...lines });
  };
  const openMoveLatest = useRef<(target: MoveTarget) => void>(() => {});
  openMoveLatest.current = (target) => {
    const found = entries.find((e) => e.snapshot.url === target.url && e.file.path === target.path);
    if (!found) return;
    // The move's lines are the revision it was matched in: a newer head opens just the file.
    if (found.snapshot.metadata.headSha === target.headSha) jumpToLines(found, { line: target.line, endLine: target.endLine, side: target.side });
    else void select(found.key);
  };
  // Stable, so every diff below keeps its context value.
  const [openMove] = useState(() => (target: MoveTarget) => openMoveLatest.current(target));
  async function select(key: string, location?: ChangesInitialFile) {
    const target = entries.find((e) => e.key === key);
    if (!target) return;
    // Choosing a file stops a jump still on its way elsewhere, which would scroll the reader back.
    const request = ++selectionRequest.current;
    setJump(undefined);
    beginJump();
    dropWaitingKey();
    // The reader moves on: a file its ticks marked Viewed, held open while they were on it, collapses.
    releaseHeld({ except: viewKey(target) });
    fileJumps.current++;
    let scheduled = false;
    try {
      if (!allowed.some((e) => e.key === key)) await reveal();
      if (request !== selectionRequest.current) return;
      if (unviewed && progress.isFileViewed(viewKey(target))) setUnviewed(false);
      setSelected(key);
      requestAnimationFrame(() => {
        fileJumps.current--;
        if (request !== selectionRequest.current) return;
        stream.current?.scrollToFile(key);
        if (location) setJump(location);
      });
      scheduled = true;
    } finally {
      if (!scheduled) fileJumps.current--;
    }
    if (window.innerWidth <= 700) setTreeOpen(false);
  }
  /**
   * A symbol row of the file tree goes where the file's outline goes (lib/tree-symbol-sync.ts): through the diff's own
   * navigator, once the file is mounted. A file further away is selected and scrolled to first; the stream then stops
   * holding the file's top in place, so the jump inside it can scroll.
   */
  function goToSymbol(key: string, symbol: ChangedSymbol) {
    const target = entries.find((e) => e.key === key);
    if (!target) return;
    // A jump still on its way in another file stops: this one is the newest (lib/tree-symbol-sync.ts).
    beginJump();
    dropWaitingKey();
    const fileKey = viewKey(target);
    // Going to a symbol is moving on too, unless it is in the held file itself.
    releaseHeld({ except: fileKey });
    const release = () => stream.current?.releasePosition();
    if (hasSymbolTarget(fileKey)) {
      setSelected(key);
      // A narrow window's tree covers the diff, as when a file is chosen.
      if (window.innerWidth <= 700) setTreeOpen(false);
      requestSymbolJump(fileKey, symbol, release);
      return;
    }
    // Asked for after select's frame scrolls to the file: that scroll holds the file's top in place, which the jump
    // then releases. Asked for sooner, a diff that mounts at once (a Viewed file opening) would jump first and be
    // pulled back to its top.
    void select(key).then(() => requestAnimationFrame(() => requestSymbolJump(fileKey, symbol, release)));
  }
  /**
   * `n` and Shift+N (Settings › Review › "Show changed symbols in the file tree"): the next or previous unviewed changed
   * symbol, in the tree's order across files (lib/tree-symbol-review.ts), from where the reader is. It goes there as a
   * click on its tree row does. A file on the way whose symbols are not known yet is read and parsed then, at the top
   * priority, for NAV_LOAD_MS at most; files further on are not read before the walk gets to them.
   */
  const [treeReveal, setTreeReveal] = useState<{ key: string; id: string; nonce: number; focus?: boolean }>();
  // Where the last `n` went: the next press starts there while the diff is still on its way.
  const navCursor = useRef<ReviewPlace & { at: number }>(undefined);
  const navRun = useRef(0);
  const navFrom = (): ReviewPlace | undefined => {
    // The item the reader was taken to, until they move on their own.
    const target = peekReviewTarget();
    if (target && visible.some((e) => e.key === target.key)) return target;
    const now = Date.now();
    const cursor = navCursor.current;
    if (cursor && now - cursor.at < NAV_CURSOR_MS && visible.some((e) => e.key === cursor.key)) return cursor;
    if (!entry) return undefined;
    const fileKey = viewKey(entry);
    const { place, at } = peekReadingPlace(fileKey);
    // A tree row the reader chose or moved to since they last scrolled.
    const row = peekTreeCursor();
    if (row && row.at > at && visible.some((e) => e.key === row.key)) return row;
    const known = place && treeSymbolsSupported(entry, codeSettings) ? peekTreeSymbols({ fileKey, snapshot: entry.snapshot, file: entry.file }, codeSettings, noiseFilter) : undefined;
    if (known?.state !== 'ready') return { key: entry.key };
    // Outside every definition: the file's top-level changes, when it has them.
    return { key: entry.key, id: place?.length ? readingSymbol(known.nodes, place) : known.top ? TOP_LEVEL_ID : undefined };
  };
  /** The files of the walk, in the tree's order, as the caches have them now (`read`: what this press read). */
  const reviewFiles = (list: readonly Entry[], read: ReadonlyMap<string, FileSymbols> = new Map()) =>
    list.map((e): ReviewFile & { fileKey: string } => {
      const source = { fileKey: viewKey(e), snapshot: e.snapshot, file: e.file };
      return {
        key: e.key,
        fileKey: source.fileKey,
        viewed: progress.isFileViewed(source.fileKey),
        symbols: treeSymbolsSupported(source, codeSettings) ? (read.get(e.key) ?? peekTreeSymbols(source, codeSettings, noiseFilter)) : undefined,
      };
    });
  /** Goes to a file without symbols, a stop of its own: selected, at its top, its row lit by the selection. */
  function goToFileStop(key: string, focus: boolean) {
    beginJump();
    dropWaitingKey();
    navCursor.current = { key, id: FILE_STOP, at: Date.now() };
    setReviewTarget({ key, id: FILE_STOP });
    setTreeReveal((previous) => ({ key, id: FILE_STOP, nonce: (previous?.nonce ?? 0) + 1, focus }));
    void select(key);
    if (focus) keepFocusInWorkspace();
  }
  /** Goes to a review item: a symbol, a Body, or the file's top level, which go to their first changed line. */
  function goToItem(key: string, id: string, target: TreeSymbolNode | TopLevelChanges | undefined, focus: boolean) {
    const symbol = target && rowDestination(target);
    if (!symbol) return;
    navCursor.current = { key, id, at: Date.now() };
    setReviewTarget({ key, id });
    setTreeReveal((previous) => ({ key, id, nonce: (previous?.nonce ?? 0) + 1, focus }));
    goToSymbol(key, symbol);
    if (focus) keepFocusInWorkspace();
  }
  /**
   * A symbol link's item (components/SymbolLink.tsx): gone to as its tree row goes, the row with its id, else the row
   * of that name holding its line. With the file's symbols not known yet (a file not opened), its line, which the
   * patch gave: which symbol the link means never changes, only how exactly the jump lands.
   */
  function goToLinkedItem(target: Entry, id: string, at?: ChangesInitialFile['itemAt']) {
    const source = { fileKey: viewKey(target), snapshot: target.snapshot, file: target.file };
    const supported = treeSymbolsSupported(source, codeSettings);
    const find = (nodes: readonly TreeSymbolNode[], matches: (one: TreeSymbolNode) => boolean): TreeSymbolNode | undefined => {
      for (const one of nodes) {
        if (matches(one)) return one;
        const inner = find(one.children, matches);
        if (inner) return inner;
      }
      return undefined;
    };
    const land = (symbols: ReturnType<typeof peekTreeSymbols> | undefined) => {
      let node: TreeSymbolNode | undefined;
      if (symbols?.state === 'ready') {
        node = find(symbols.nodes, (one) => one.id === id);
        if (!node && at)
          node = find(
            symbols.nodes,
            (one) =>
              !!one.symbol &&
              one.definition.name === at.name &&
              one.symbol.side === at.side &&
              one.definition.start <= at.line &&
              one.definition.end >= at.line
          );
      }
      if (node) goToItem(target.key, node.id, node, false);
      else if (at) jumpToLines(target, { line: at.line, side: at.side });
      else void select(target.key);
    };
    const ticket = ++linkJumps.current;
    const known = supported ? peekTreeSymbols(source, codeSettings, noiseFilter) : undefined;
    // A link names files not opened yet (every patch says what it changes): the file's symbols are read now, at the top
    // priority as a file on screen is, and the jump lands on its item once they are; meanwhile the file shows.
    if (known?.state !== 'loading') {
      land(known);
      return;
    }
    void select(target.key);
    void loadTreeSymbols(source, codeSettings, noiseFilter, NAV_LOAD_MS).then(
      (symbols) => {
        if (ticket === linkJumps.current) land(symbols);
      },
      () => {
        if (ticket === linkJumps.current) land(undefined);
      }
    );
  }
  /** V's focus goes to the next row (the tree does that); with no tree to take it, it stays in the diff. */
  function keepFocusInWorkspace() {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const root = workspace.current;
        if (root && !root.contains(document.activeElement)) root.querySelector<HTMLElement>('.commit-diff-stream')?.focus({ preventScroll: true });
      })
    );
  }
  /**
   * The next (`1`) or previous (`-1`) unviewed item from `from` (by default where the reader is), gone to. A file on
   * the way whose symbols are not known yet is read first. `end` when there is none that way.
   */
  async function stepSymbol(direction: 1 | -1, { from: given, focus = false }: { from?: ReviewPlace; focus?: boolean } = {}): Promise<'went' | 'end' | 'stopped'> {
    const run = ++navRun.current;
    const from = given ?? navFrom();
    if (!from) return 'stopped';
    // What this press read: a file that could not be read is passed, not read again.
    const read = new Map<string, FileSymbols>();
    let loadingToast: string | undefined;
    const loadingTimer = setTimeout(() => {
      loadingToast = toast.add({ title: 'Loading symbols…', timeout: 0 });
    }, LOADING_NOTICE_MS);
    const finish = () => {
      clearTimeout(loadingTimer);
      if (loadingToast) toast.close(loadingToast);
    };
    try {
      for (let loads = 0; ; ) {
        const files = reviewFiles(visible, read);
        const fileKeys = new Map(files.map((file) => [file.key, file.fileKey]));
        const step = stepUnviewed(files, from, direction, (key, id) => progress.isSymbolViewed(fileKeys.get(key) ?? '', id));
        if (step.kind === 'end') return 'end';
        if (step.kind === 'go') {
          goToItem(step.key, step.id, step.node ?? step.top, focus);
          return 'went';
        }
        if (step.kind === 'file') {
          goToFileStop(step.key, focus);
          return 'went';
        }
        const source = visible.find((e) => e.key === step.key);
        if (!source) return 'stopped';
        if (++loads > NAV_MAX_LOADS) {
          toast.add({ title: 'Still looking for unviewed symbols', description: 'Press the key again to read further.', timeout: NOTICE_MS });
          return 'stopped';
        }
        // The press waits for this file's symbols while the reader waits for it (the Loading symbols notice shows): a
        // busy parse queue on a large PR can take longer than one wait, and a press that gave up would be lost. Another
        // press, or the reader moving on, ends it; NAV_GIVE_UP_MS is only the backstop.
        let value = await loadTreeSymbols({ fileKey: viewKey(source), snapshot: source.snapshot, file: source.file }, codeSettings, noiseFilter, NAV_LOAD_MS);
        for (const until = Date.now() + NAV_GIVE_UP_MS; value.state === 'loading' && run === navRun.current && Date.now() < until; )
          value = await loadTreeSymbols({ fileKey: viewKey(source), snapshot: source.snapshot, file: source.file }, codeSettings, noiseFilter, NAV_LOAD_MS);
        // Another press, or the reader moved on: this one is over.
        if (run !== navRun.current) return 'stopped';
        if (value.state === 'loading') {
          const name = step.key.slice(step.key.lastIndexOf('/') + 1);
          toast.add({ title: `Still loading the symbols of ${name}`, description: 'Press the key again in a moment.', timeout: NOTICE_MS });
          return 'stopped';
        }
        // The walk goes on from the same place: the file just read is now known.
        read.set(step.key, value);
      }
    } finally {
      finish();
    }
  }
  // What is left to review, in stops of the walk (symbols, Body, Top level, files without symbols), for the toolbar.
  // Re-review only what changed (lib/symbol-carry.ts): each file of a PR's new revision takes its earlier ticks once
  // what it lists is known (files without symbols at once); the tree does the same for files whose parse lands. The
  // walk's files, what is left and what changed are worked out again only when the files, the marks or a carry do.
  const carryVersion = useCarry();
  const allowedSignature = allowed.map((e) => e.key).join('\n');
  const marksVersion = progressVersion();
  const leftFiles = useMemo(
    () => (treeSymbols ? reviewFiles(allowed) : []),
    [treeSymbols, entries, allowedSignature, marksVersion, carryVersion, codeSettings, noiseFilter]
  );
  // Under "Changed since your review", what is left counts the files the filter shows, as the viewed count does.
  const countedSignature = changedSince ? counted.map((e) => e.key).join('\n') : '';
  const { left, updated } = useMemo(() => {
    const shown = changedSince ? new Set(counted.map((e) => e.key)) : undefined;
    const files = shown ? leftFiles.filter((file) => shown.has(file.key)) : leftFiles;
    const keys = new Map(files.map((file) => [file.key, file.fileKey]));
    return {
      left: itemsLeft(files, (key, id) => progress.isSymbolViewed(keys.get(key) ?? '', id)),
      updated: updatedCount(files.map((file) => file.fileKey)),
    };
  }, [leftFiles, changedSince, countedSignature]);
  useEffect(() => {
    if (!treeSymbols || commit || combined) return;
    for (const file of leftFiles) ensureCarried(file.fileKey, file.symbols);
  }, [leftFiles]);
  const endNotice = (direction: 1 | -1) =>
    toast.add({ title: direction === 1 ? 'No unviewed items after this' : 'No unviewed items before this', timeout: NOTICE_MS });
  /**
   * V (Changes, symbol rows on): ticks the item the reader is on and goes on to the next unviewed one, as `n` does.
   * What it ticks (lib/tree-symbol-review.ts `currentItem`): the item V, `n`, Shift+V or a tree row took the reader to,
   * until they move on their own (lib/tree-symbol-sync.ts `readerMoved`); else the item under the reading position;
   * else nothing, and V only goes on. On a tree row (its own V, `intent`), the row's file or the review items under
   * it. Each V is kept for Shift+V to take back.
   */
  const ticks = useRef(createTickStack());
  const currentReviewItem = (): ReviewItem | undefined => {
    const target = peekReviewTarget();
    let reading: ReviewItem | undefined;
    const file = entry && reviewFiles([entry])[0];
    if (!target && entry && file?.symbols?.state === 'ready') {
      const { place, line } = peekReadingPlace(file.fileKey);
      const id = place ? readingItem(file.symbols.nodes, file.symbols.top, readingSymbol(file.symbols.nodes, place), place.length === 0, line) : undefined;
      if (id) reading = { key: entry.key, id };
    }
    return currentItem({ target, reading, paging: pagingNow() });
  };
  /**
   * Long items: V pages through an item taller than the screen before it ticks it (lib/review-paging.ts). What of the
   * item V is paging through has been on screen since it became current, sampled at each V and each scroll's end.
   */
  const paging = useRef<{ key: string; fileKey: string; id: string; seen: Set<string> }>(undefined);
  /** The lines of the item under review that were on screen as a scroll ended, before any V paged through it. */
  const shown = useRef<{ key: string; id: string; seen: Set<string> }>(undefined);
  const noteShown = () => {
    const item = peekReviewTarget();
    const target = item && item.id !== FILE_STOP ? entries.find((e) => e.key === item.key) : undefined;
    const fileKey = target && viewKey(target);
    const pager = fileKey ? pagerOf(fileKey) : undefined;
    const lines = item && pager?.lines(item.id);
    if (!item || !pager || !lines?.length) return;
    if (shown.current?.key !== item.key || shown.current.id !== item.id) shown.current = { key: item.key, id: item.id, seen: new Set() };
    markSeen(shown.current.seen, lines, pager.place, pager.range());
  };
  const noteShownLatest = useRef(noteShown);
  noteShownLatest.current = noteShown;
  const pagingNow = () => {
    const state = paging.current;
    const pager = state && pagerOf(state.fileKey);
    const lines = state && pager?.lines(state.id);
    if (!state || !pager || !lines?.length) return undefined;
    const range = pager.range();
    markSeen(state.seen, lines, pager.place, range);
    const onScreen = !!range && lines.some((line) => {
      const at = pager.place(line);
      return at !== undefined && at >= range[0] && at <= range[1];
    });
    return { item: { key: state.key, id: state.id }, onScreen, done: seenShare(lines, state.seen) >= 100 };
  };
  /** Pages through the item instead of ticking it, while some of its changed lines have not been seen; true if it did. */
  function pageFirst(item: ReviewItem): boolean {
    const target = item.id === FILE_STOP ? undefined : entries.find((e) => e.key === item.key);
    const fileKey = target && viewKey(target);
    const pager = fileKey ? pagerOf(fileKey) : undefined;
    const lines = pager?.lines(item.id);
    if (!fileKey || !pager || !lines?.length) return false;
    if (paging.current?.key !== item.key || paging.current.id !== item.id) {
      // What of it showed already, when a scroll ended with it on screen (a jump landing on it, the reader's own): seen.
      const before = shown.current;
      const seen = before && before.key === item.key && before.id === item.id ? before.seen : new Set<string>();
      paging.current = { key: item.key, fileKey, id: item.id, seen };
    }
    const state = paging.current;
    const range = pager.range();
    markSeen(state.seen, lines, pager.place, range);
    const step = pageStep({ lines, place: pager.place, seen: state.seen, range, atEnd: false });
    // A page is a jump of its own: one still on its way elsewhere stops.
    if (step.kind === 'down') beginJump();
    // Seen whole, or nothing more to scroll to: V ticks it.
    if (step.kind === 'tick' || (step.kind === 'down' && !pager.page())) {
      paging.current = undefined;
      setPaging(undefined);
      return false;
    }
    if (step.kind === 'to') pager.goToPlace(step.place);
    // The item stays the reader's target: the page is the program's scroll.
    setReviewTarget({ key: item.key, id: item.id });
    setPaging({ key: item.key, fileKey, id: item.id, share: seenShare(lines, state.seen) });
    return true;
  }
  // What the reader's own scrolling shows of the item being paged through counts as seen too.
  useEffect(() => {
    const root = workspace.current;
    if (!root) return;
    const ended = () => {
      noteShownLatest.current();
      const state = paging.current;
      const pager = state && pagerOf(state.fileKey);
      const lines = state && pager?.lines(state.id);
      if (!state || !pager || !lines) return;
      markSeen(state.seen, lines, pager.place, pager.range());
      setPaging({ key: state.key, fileKey: state.fileKey, id: state.id, share: seenShare(lines, state.seen) });
    };
    root.addEventListener('scrollend', ended, { capture: true, passive: true });
    return () => {
      root.removeEventListener('scrollend', ended, { capture: true });
      setPaging(undefined);
    };
  }, []);
  // The reader moving on their own ends the target: their wheel, touch or pointer in the diff, or a key that scrolls
  // it. The jumps' own scrolls come with none of these, so they never end it; neither does the reading place changing.
  useEffect(() => {
    const root = workspace.current;
    if (!root) return;
    const inDiff = (event: Event) => event.composedPath().some((node) => node instanceof Element && node.classList.contains('commit-diff-stream'));
    // The reader moving on their own also ends a press still waiting for a file's symbols: it must not jump them later.
    const movedOn = () => {
      readerMoved();
      dropWaitingKey();
      navRun.current++;
    };
    const moved = (event: Event) => {
      if (inDiff(event)) movedOn();
    };
    const key = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey && inDiff(event)) movedOn();
    };
    const types = ['wheel', 'touchstart', 'pointerdown'] as const;
    for (const type of types) root.addEventListener(type, moved, { capture: true, passive: true });
    root.addEventListener('keydown', key, { capture: true });
    return () => {
      for (const type of types) root.removeEventListener(type, moved, { capture: true });
      root.removeEventListener('keydown', key, { capture: true });
      // Leaving Changes leaves no target behind.
      readerMoved();
    };
  }, []);
  /** Ticks an item, and says what that did, or undefined when it was ticked already. */
  async function tickItem(key: string, ids: readonly string[] | 'file'): Promise<ReviewTick | undefined> {
    const target = entries.find((e) => e.key === key);
    if (!target) return undefined;
    const fileKey = viewKey(target);
    if (progress.isFileViewed(fileKey)) return undefined;
    if (ids === 'file') {
      await progress.markFileViewed(fileKey, true);
      return { key, id: FILE_STOP, ids: [], markedFile: true };
    }
    const fresh = ids.filter((id) => !progress.isSymbolViewed(fileKey, id));
    if (!fresh.length) return undefined;
    await markReviewSymbols(fileKey, fresh, true);
    return { key, id: ids[ids.length - 1], ids: fresh, markedFile: progress.isFileViewed(fileKey) };
  }
  const vHint = useVHint();
  async function reviewAndMove(intent?: { key: string; ids: string[]; viewed: boolean; file: boolean }) {
    // The first V: the tip about it has done its job.
    finishVHint();
    // A jump still on its way (a click, n): V acts once it lands, on what it landed on (lib/tree-symbol-sync.ts).
    if (jumpOnItsWay()) {
      whenJumpLands(() => void reviewAndMove(intent));
      return;
    }
    let from: ReviewPlace | undefined;
    let ticked: ReviewTick | undefined;
    if (intent) {
      const target = entries.find((e) => e.key === intent.key);
      if (!target) return;
      // V on a row that reads viewed takes it back, and stays.
      if (!intent.viewed) {
        releaseHeld({ only: viewKey(target) });
        stream.current?.preservePosition();
        if (intent.file) void progress.markFileViewed(viewKey(target), false);
        else void markReviewSymbols(viewKey(target), intent.ids, false);
        return;
      }
      // One item, taller than the screen: V pages through it first.
      if (!intent.file && intent.ids.length === 1 && pageFirst({ key: intent.key, id: intent.ids[0] })) return;
      ticked = await tickItem(intent.key, intent.file ? 'file' : intent.ids);
      from = { key: intent.key, id: intent.file ? FILE_STOP : intent.ids.at(-1) };
    } else {
      const item = currentReviewItem();
      // Taller than the screen, and not all seen yet: V pages through it first.
      if (item && pageFirst(item)) return;
      if (item) {
        ticked = await tickItem(item.key, item.id === FILE_STOP ? 'file' : [item.id]);
        from = item;
      }
    }
    if (ticked) ticks.current.push(ticked);
    // The last item: everything is viewed. The review is next.
    if (ticked) {
      const all = reviewFiles(allowed);
      const keys = new Map(all.map((file) => [file.key, file.fileKey]));
      if (itemsLeft(all, (key, id) => progress.isSymbolViewed(keys.get(key) ?? '', id)) === 0) {
        everythingViewed();
        return;
      }
    }
    const moved = await stepSymbol(1, { from, focus: true });
    if (moved !== 'end') return;
    // V goes on until nothing is left: past the last item, what is still unviewed is behind the reader (they began part
    // way down, or skipped some), and V takes them back to the first of it. `n` does not wrap; V's job is to finish.
    const all = reviewFiles(allowed);
    const keys = new Map(all.map((file) => [file.key, file.fileKey]));
    if (itemsLeft(all, (key, id) => progress.isSymbolViewed(keys.get(key) ?? '', id)) > 0) {
      const back = await stepSymbol(1, { from: { key: '' }, focus: true });
      if (back === 'went') {
        toast.add({ title: 'Back to the first unviewed item', timeout: NOTICE_MS });
        return;
      }
    }
    endNotice(1);
  }
  // Leaving Changes (closed, or hidden by another tab) ends the run of V's that Shift+V walks back through.
  useEffect(() => {
    const stack = ticks.current;
    return () => stack.clear();
  }, []);
  /**
   * Enter: a comment on the item under review (lib/review-comment.ts), in the inline composer of its file, which must
   * be the selected one, as it is once V, n or a click went there. On the lines the reader selected, if any; else over
   * the item's changed lines (`commentAnchor`). Closing the composer hands the keyboard back to the tree row or the diff,
   * or, with ⌘⇧↩, ticks the item and goes on as V does. False when there is nothing to comment on.
   */
  function commentOnItem(item: ReviewItem, origin: 'tree' | 'diff'): boolean {
    // A jump still on its way to the item (a click, n): the composer opens once it lands, as V acts then. Opening it
    // now would stop the jump short, the item's lines under the pinned headers.
    if (jumpOnItsWay()) {
      whenJumpLands(() => void commentOnItem(item, origin));
      return true;
    }
    const target = entries.find((e) => e.key === item.key);
    if (!target || entry?.key !== item.key || !comments.canComment) return false;
    const fileKey = viewKey(target);
    let range = peekLineSelection(fileKey);
    if (!range) {
      const lines = item.id === FILE_STOP ? undefined : pagerOf(fileKey)?.lines(item.id);
      if (item.id !== FILE_STOP && !lines?.length) return false;
      const anchor = commentAnchor({ lines, first: item.id === TOP_LEVEL_ID, hunks: patchHunks(target.file.patch) });
      if (!anchor) return false;
      range = { side: anchor.side === 'LEFT' ? 'deletions' : 'additions', start: anchor.startLine ?? anchor.line, end: anchor.line };
    }
    // Where the keyboard was when Enter was pressed (the tree row, inside its shadow root, or the diff), to give it back.
    let from: Element | null = document.activeElement;
    while (from?.shadowRoot?.activeElement) from = from.shadowRoot.activeElement;
    const returnTo = from instanceof HTMLElement ? from : null;
    openReviewComment((how) => {
      // The composer is still mounted here, and its unmount drops focus to the page: hand the keyboard back after it
      // has gone, so the next V, n or Enter works without a click.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (how === 'next') {
            void reviewAndMove({ key: item.key, ids: item.id === FILE_STOP ? [] : [item.id], viewed: true, file: item.id === FILE_STOP });
            return;
          }
          // Back on the item: it is the target again, even if a click into the composer counted as the reader moving.
          setReviewTarget({ key: item.key, id: item.id });
          if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
          else if (from === null || origin === 'diff') workspace.current?.querySelector<HTMLElement>('.commit-diff-stream')?.focus({ preventScroll: true });
          else setTreeReveal((previous) => ({ key: item.key, id: item.id, nonce: (previous?.nonce ?? 0) + 1, focus: true }));
          keepFocusInWorkspace();
        })
      );
    });
    comments.begin(range);
    focusComposer();
    return true;
  }
  /**
   * Puts the keyboard in the composer once it is drawn. Its textarea has autoFocus, but the key that opened it (Enter on
   * a tree row) hands focus back to the row as it finishes, so the composer is focused again after that, for a few
   * frames at most while its file's diff draws it.
   */
  function focusComposer(frames = 30) {
    const find = (root: Document | ShadowRoot | Element | null): HTMLTextAreaElement | null => {
      if (!root) return null;
      const own = root.querySelector<HTMLTextAreaElement>('.changes-comment-composer textarea');
      if (own) return own;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && find(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    requestAnimationFrame(() => {
      const textarea = find(workspace.current);
      if (textarea) textarea.focus({ preventScroll: true });
      if ((!textarea || document.activeElement !== textarea && !textarea.matches(':focus')) && frames > 0) focusComposer(frames - 1);
    });
  }
  function everythingViewed() {
    // Every change viewed on a PR the guided session opened: the session offers the next PR (#596).
    if (entry) markSessionFinished(entry.snapshot.url);
    const number = entry?.snapshot.url.split('/').pop();
    const reviewable = ownReview && subject.kind !== 'stack' && !!number;
    const id = toast.add({
      type: 'success',
      title: 'Everything viewed',
      ...(reviewable
        ? {
            actionProps: {
              children: `Review PR #${number}`,
              onClick: () => {
                toast.close(id);
                headerReview.current.openReview();
              },
            },
          }
        : {}),
    });
  }
  /** Shift+V: takes back the newest V (its ticks, and the file it marked), and goes back to its item. */
  async function undoTick() {
    const tick = ticks.current.pop();
    if (!tick) return;
    const target = entries.find((e) => e.key === tick.key);
    if (!target) return;
    const fileKey = viewKey(target);
    releaseHeld({ only: fileKey });
    stream.current?.preservePosition();
    if (tick.id === FILE_STOP) await progress.markFileViewed(fileKey, false);
    else {
      await markReviewSymbols(fileKey, tick.ids, false);
      if (tick.markedFile && progress.isFileViewed(fileKey)) await progress.markFileViewed(fileKey, false);
    }
    if (tick.id === FILE_STOP) {
      goToFileStop(tick.key, true);
      return;
    }
    const symbols = reviewFiles([target])[0]?.symbols;
    if (symbols?.state !== 'ready') return;
    const stop = reviewStops(symbols.nodes, symbols.top).find((item) => item.id === tick.id);
    if (stop) goToItem(tick.key, stop.id, stop.node ?? stop.top, true);
  }
  useEffect(
    () => () => {
      navRun.current++;
    },
    []
  );
  // In symbol mode a file follows its ticks (lib/symbol-file-sync.ts): each file whose symbols are known counts what
  // its progress counts, for this revision. A held file that collapses on its own keeps the reader's place.
  const latestSync = useRef({ visible, codeSettings, noiseFilter });
  latestSync.current = { visible, codeSettings, noiseFilter };
  useEffect(() => {
    if (!treeSymbols) return;
    const stops = visible.map((e) => {
      const fileKey = viewKey(e);
      return registerCountedSymbols(fileKey, () => {
        const { codeSettings: settings, noiseFilter: filter } = latestSync.current;
        const source = { fileKey, snapshot: e.snapshot, file: e.file };
        if (!treeSymbolsSupported(source, settings)) return undefined;
        const symbols = peekTreeSymbols(source, settings, filter);
        const ids = countedIds(symbols);
        if (!ids || symbols.state !== 'ready') return undefined;
        return { ids, prints: symbols.prints, ...moveMirrors(symbols.nodes) };
      });
    });
    return () => stops.forEach((stop) => stop());
  }, [visibleSignature, revision, treeSymbols]);
  // Symbol links (components/SymbolLink.tsx, components/DiffSymbolLinks.tsx): what every changed file of the PR
  // changes, read from its patch (lib/patch-symbols.ts), the same whichever files the reader opened, and the outline of
  // each file the caches know (a file on screen), for a diff's names to see what their own file defines and binds.
  // Nothing is read for them. A file with no patch (GitHub sends none for a very large diff), or a file list GitHub cut
  // short, could define anything: names then link only within a file a span names. A commit or the stack's combined
  // diff is not the PR's own changes. What is published stays while this view hides in another tab (its effects clean
  // up then); the PR view's scope withdraws it (lib/symbol-link-store.ts).
  const linkFiles = useRef<() => SymbolLinkSnapshot>(() => ({ files: [], complete: false }));
  linkFiles.current = () => {
    const blocking: { path: string; reason: string }[] = incomplete ? [{ path: '', reason: 'The PR’s file list is incomplete' }] : [];
    let opaque = incomplete || entries.length === 0;
    const files = entries.flatMap((e): SymbolLinkFile[] => {
      const path = e.file.status === 'deleted' ? (e.file.previousPath ?? e.file.path) : e.file.path;
      if (!treeSymbolLanguage(syntaxLanguage(path))) return [];
      const source = { fileKey: viewKey(e), snapshot: e.snapshot, file: e.file };
      const symbols = treeSymbolsSupported(source, codeSettings) ? peekTreeSymbols(source, codeSettings, noiseFilter) : undefined;
      if (e.file.patch === undefined && e.file.symbols)
        return [{ key: e.key, url: e.snapshot.url, path: e.file.path, headSha: e.snapshot.metadata.headSha, blobSha: e.file.blobSha, definitions: e.file.symbols, outline: symbols?.state === 'ready' ? symbols.outline : undefined }];
      if (e.file.patch === undefined) {
        // A rename with no changes defines nothing new, and a deleted file nothing the new code could mean.
        if ((!e.file.additions && !e.file.deletions) || e.file.status === 'deleted') return [];
        // No patch to read: its tree rows once the file is read, and until then names cannot be unique PR-wide.
        if (symbols?.state === 'ready')
          return [{ key: e.key, url: e.snapshot.url, path: e.file.path, headSha: e.snapshot.metadata.headSha, blobSha: e.file.blobSha, nodes: symbols.nodes, outline: symbols.outline }];
        opaque = true;
        blocking.push({ path: e.file.path, reason: 'No patch, not read yet' });
        return [];
      }
      return [
        {
          key: e.key,
          url: e.snapshot.url,
          path: e.file.path,
          headSha: e.snapshot.metadata.headSha,
          blobSha: e.file.blobSha,
          definitions: cachedPatchDefinitions(e.snapshot.url, `${e.key}\u0000${e.snapshot.metadata.headSha}`, e.file.patch, path, e.file.hunkHeaders),
          removed: removedLines(e.file.patch),
          outline: symbols?.state === 'ready' ? symbols.outline : undefined,
        },
      ];
    });
    return { files, complete: !opaque, paths: entries.map((e) => e.file.path), blocking };
  };
  const linkScope = commit || combined ? undefined : subject.id;
  useEffect(() => {
    if (!linkScope) return;
    publishSymbolLinks(linkScope, () => linkFiles.current(), watchSymbolLinks, linkFiles);
  }, [linkScope]);
  useEffect(() => {
    if (linkScope) symbolLinksChanged(linkScope);
  }, [linkScope, entries, codeSettings, noiseFilter, incomplete]);
  useEffect(() => {
    setBeforeCollapse(() => stream.current?.preservePosition());
    return () => {
      setBeforeCollapse(undefined);
      // Closed or reopened, a held file shows collapsed like any Viewed file.
      releaseHeld();
    };
  }, []);
  // A held key does not race through the symbols: one step per press. A press while a file loads takes over.
  const inTree = (event: KeyboardEvent) => event.composedPath().some((node) => node instanceof Element && node.classList.contains('changes-file-tree'));
  // The selected file is where the review target is: its outline offers Enter to comment on it.
  useEffect(() => setReviewFile(entry ? viewKey(entry) : undefined), [activeKey]);
  /** Enter in the diff comments on the item under review: only on the diff itself or its code, not a control in it. */
  const enterInDiff = (event: KeyboardEvent) => {
    const path = event.composedPath();
    if (!path.some((node) => node instanceof Element && node.classList.contains('commit-diff-stream'))) return false;
    return !path.some((node) => node instanceof Element && node.matches('button, a, input, textarea, select, summary, [role=button], [contenteditable=true]'));
  };
  const symbolKeys = {
    Enter: (event: KeyboardEvent) => {
      if (event.repeat || inTree(event) || !enterInDiff(event)) return false;
      const item = currentReviewItem();
      if (!item || !commentOnItem(item, 'diff')) return false;
    },
    n: (event: KeyboardEvent) => void (event.repeat || stepSymbol(1).then((moved) => moved === 'end' && endNotice(1))),
    N: (event: KeyboardEvent) => void (event.repeat || stepSymbol(-1).then((moved) => moved === 'end' && endNotice(-1))),
    // V anywhere in Changes; a tree row's own V acts on the row (ChangesSymbolTree's onReviewKey).
    v: (event: KeyboardEvent) => {
      if (inTree(event)) return false;
      if (!event.repeat) void reviewAndMove();
    },
    // Shift+V takes the last V back. Caps Lock's V without Shift is V.
    V: (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (!event.shiftKey) {
        if (inTree(event)) return false;
        void reviewAndMove();
        return;
      }
      void undoTick();
    },
  };
  // Only with the tree's symbol rows on: otherwise `n` is not Changes' key. On while the changes have any file, not only
  // while some are listed: with Unviewed only, the last V empties the tree, and Shift+V must still take it back.
  useKeyboardShortcuts(symbolKeys, { enabled: treeSymbols && entries.length > 0, capture: true, scope: workspace });
  useReviewBreadcrumbs(
    commit ? 'commits' : 'changes',
    [
      ...(commit?.breadcrumbs ?? []),
      ...(!commit && !supplied && subject.kind === 'stack' && entry
        ? [
            {
              id: 'member', kind: 'pr' as const,
              pr: subject.members.find((member) => member.url === entry.snapshot.url) ?? null,
              label: `Source #${entry.snapshot.url.split('/').pop()}`,
              pickerLabel: 'Source PR in stack changes',
              value: entry.snapshot.url,
              options: subject.members.map((member) => ({
                value: member.url, kind: 'pr' as const, pr: member,
                label: `#${member.number} · ${member.title}`,
              })),
              select: (url: string) => {
                const next = entries.find((e) => e.snapshot.url === url);
                if (next) void select(next.key);
              },
            },
          ]
        : []),
      ...(entry
        ? [
            {
              id: 'file',
              filePath: entry.file.path,
              label: entry.file.path,
              pickerLabel: 'File in comparison',
              value: entry.key,
              options: visible
                .filter((e) => e.snapshot.url === entry.snapshot.url)
                .map((e) => ({ value: e.key, label: e.file.path, filePath: e.file.path })),
              select,
            },
          ]
        : []),
    ],
    true
  );
  function changeLayout(diffLayout: Preferences['diffLayout']) {
    publishDiffLayout(diffLayout);
    savePreferences({ diffLayout });
  }
  useDiffLayoutTarget(workspace, changeLayout);
  // Keep the line at the top of the stream in place while every file re-renders in the other layout.
  useBeforeDiffLayoutChange(() => {
    if (workspace.current?.checkVisibility()) stream.current?.keepAnchor();
  });
  function savePreferences(patch: Partial<Preferences>) {
    setPrefs((p) => ({ ...p, ...patch }));
    setPreferenceError('');
    writes.current = writes.current
      .catch(() => {})
      .then(async () => {
        const current = await window.electronAPI.loadPreferences();
        await window.electronAPI.savePreferences({ ...current, ...patch });
      })
      .catch(() => setPreferenceError('Could not save diff preferences.'));
  }
  /**
   * "Show file symbols" beside Unviewed only: the same preference as Settings › Review › "Show changed symbols in the
   * file tree". It is saved, then announced, so every open Changes view and the Settings dialog agree.
   */
  /**
   * Reset viewed: every file of these changes (all of them, not only those the filters show) loses its Viewed mark
   * and every symbol tick, at once, keeping the reader's place. A toast offers Undo, which puts back exactly what was
   * cleared.
   */
  const allFileKeys = useMemo(() => entries.map(viewKey), [entries]);
  const anyViewed = useMemo(() => hasViewedMarks(allFileKeys), [allFileKeys, progressVersion()]);
  function resetAllViewed() {
    for (const fileKey of allFileKeys) releaseHeld({ only: fileKey });
    stream.current?.preservePosition();
    const { snapshot, saved } = resetViewed(allFileKeys);
    // Nothing left for Shift+V to take back.
    ticks.current.clear();
    void saved;
    if (!snapshot.marks.length) return;
    const id = toast.add({
      type: 'success',
      title: 'Viewed state reset',
      description: 'Every file and symbol in these changes is unviewed.',
      actionProps: {
        children: 'Undo',
        onClick: () => {
          toast.close(id);
          stream.current?.preservePosition();
          void restoreViewed(snapshot);
        },
      },
    });
  }
  // The tree's review checkboxes: each change loads the saved preferences, merges it in, and saves, one write at a time.
  function setReviewPreference(patch: Partial<Preferences>, errorText: string) {
    setPreferenceError('');
    writes.current = writes.current
      .catch(() => {})
      .then(async () => {
        const next = { ...(await window.electronAPI.loadPreferences()), ...patch };
        await window.electronAPI.savePreferences(next);
        preferencesUpdated(next);
      })
      .catch(() => setPreferenceError(errorText));
  }
  const refreshThreads = discussion.refresh;
  const comments = useChangesComments({
    enabled: !commit && !supplied,
    snapshot: commit || combined
      ? undefined
      : (entry?.snapshot ?? entries.find((e) => e.key === selectedKey)?.snapshot ?? snapshots.at(0)),
    path: entry?.file.path,
    activeKey,
    onOpenFeedback,
    inline: [],
    refresh: refreshThreads,
    replaceThread: discussion.replace,
  });
  // In a PR's workspace, Drafts and Review PR are in the header (#542): hand them this diff's drafts while shown.
  // Activity hides this view with its effects, so the header takes them back on every other tab.
  const stackSlot = useContext(StackReviewSlot);
  const toHeader = useContext(PrHeaderReviewContext);
  const headerReview = useRef(comments.header);
  headerReview.current = comments.header;
  const { draftCount, draftsDisabled, reviewBlocked } = comments.header;
  const ownReview = !commit && !supplied;
  useDockReview(ownReview && subject.kind === 'stack', comments.header);
  useEffect(() => {
    if (!toHeader || !ownReview) return;
    toHeader({
      draftCount,
      draftsDisabled,
      reviewBlocked,
      toggleDrafts: () => headerReview.current.toggleDrafts(),
      openReview: () => headerReview.current.openReview(),
    });
    return () => toHeader(undefined);
  }, [toHeader, ownReview, draftCount, draftsDisabled, reviewBlocked]);
  // Citations in the file conversation resolve to the files of its snapshot, within what their patches show.
  const chatJumpTo = useRef(jumpToLines);
  chatJumpTo.current = jumpToLines;
  const [sourcePane, setSourcePane] = useState<HTMLDivElement | null>(null);
  const chatSnapshot = chatEntry?.snapshot;
  const chatCitations = useMemo<ChatCitationSource | undefined>(() => {
    if (!chatSnapshot) return undefined;
    const own = entries.filter((e) => e.snapshot === chatSnapshot);
    return {
      files: own.map((e) => e.file.path),
      bounds: (path) => {
        const entry = own.find((e) => e.file.path === path);
        return entry && patchBounds(entry.file);
      },
      preview: (path, start, end) => patchExcerpt(own.find((e) => e.file.path === path)?.file.patch, start, end),
      open: (cited) => {
        const target = own.find((e) => e.file.path === cited.path);
        if (!target) return;
        if (window.innerWidth <= 700) setChatOpen(false);
        chatJumpTo.current(target, { line: cited.startLine, endLine: cited.endLine, side: 'after' });
      },
    };
  }, [entries, chatSnapshot]);
  const chatRequest = chatEntry
    ? {
        url: chatEntry.snapshot.url,
        path: chatEntry.file.path,
        baseSha: chatEntry.snapshot.metadata.baseSha,
        headSha: chatEntry.snapshot.metadata.headSha,
        comparison: chatEntry.snapshot.comparison,
        stackComparison: chatEntry.snapshot.stackComparison?.key,
      }
    : null;
  // Returning from Review resumes the conversation even if the diff has moved.
  const resumeEntry = chatRequested ? chatEntry : entry;
  const questionId = useSessionDraftId(chatRequest ? fileQuestionKey(fileConversationId(chatRequest)) : '');
  useDockAction('chat', !!resumeEntry, () => {
    if (resumeEntry) openFileChat(resumeEntry);
  }, { draftId: chatRequested ? questionId : undefined });
  // The PR's dependency graph (components/DependencyGraphCard.tsx), for one PR's own diff: not a commit, a commit
  // range or a stack's combined diff, whose revisions the graph is not read at.
  const [graphOpen, setGraphOpen] = useState(false);
  const ownGraph = !commit && !combined && snapshots.length === 1 && !snapshots[0].comparison && !snapshots[0].stackComparison ? snapshots[0] : undefined;
  // The Explanation overview's "Full graph in Changes" from one PR of a stack: that member's graph, by PR.
  const askedGraph =
    !ownGraph && !commit && !combined && initialFile?.dependencies
      ? snapshots.find((snapshot) => snapshot.url === initialFile.url && !snapshot.comparison && !snapshot.stackComparison)
      : undefined;
  const graphSnapshot = ownGraph ?? askedGraph;
  const graphRequest = useMemo<DependencyGraphRequest | undefined>(() => graphSnapshot && snapshotGraphRequest(graphSnapshot), [graphSnapshot]);
  // The Explanation overview's "Full graph in Changes" opens the Dependencies view once its PR's changes are here.
  useEffect(() => {
    if (!initialFile?.dependencies || !graphRequest || openedGraphRequests.has(initialFile) || graphRequest.url !== initialFile.url) return;
    openedGraphRequests.add(initialFile);
    setGraphOpen(true);
  }, [initialFile, graphRequest]);
  const fileIndex = entry ? visible.indexOf(entry) : -1;
  const totals = useMemo(() => {
    if (!desk) return;
    let added = 0, deleted = 0;
    for (const { file } of entries) {
      added += file.additions;
      deleted += file.deletions;
    }
    return { added, deleted };
  }, [entries, !!desk]);
  const fileOptionsOpen = !desk || showFileOptions;
  const step = (direction: number) => {
    const neighbor = visible[fileIndex + direction];
    if (neighbor) void select(neighbor.key);
  };
  const fileShortcut = (event: KeyboardEvent, direction: number) => {
    const target = event.target;
    if (!(target instanceof Element) || !(workspace.current?.contains(target) || target.closest('.local-desk-header'))) return false;
    step(direction);
  };
  useKeyboardShortcuts({
    j: (event) => fileShortcut(event, 1),
    k: (event) => fileShortcut(event, -1),
  }, { enabled: !!desk && !!entry, scope: workspace, capture: true });
  // A node of a changed file opens it here; the latest jump is read through a ref, so the drawing's links stay put.
  const graphJump = useRef(jumpToLines);
  graphJump.current = jumpToLines;
  const graphLinks = useMemo(() => {
    const entryOf = (link: DiagramLink) => entries.find((e) => e.snapshot === graphSnapshot && e.file.path === link.filePath);
    return {
      canShowCode: (link: DiagramLink) => !!entryOf(link),
      onShowCode: (link: DiagramLink) => {
        const target = entryOf(link);
        if (!target) return;
        setGraphOpen(false);
        graphJump.current(target, { line: link.startLine, side: 'after' });
      },
    };
  }, [entries, graphSnapshot]);
  const fileProgress = (!commit || commit.snapshot) && (
    <span className="changes-progress">
      <ViewedProgressBar viewed={viewedCount} total={counted.length} />
      {viewedCount} / {counted.length} {counted.length === 1 ? 'file' : 'files'} viewed
      {treeSymbols && left > 0 && (
        <span className="changes-progress-left" title="Left to review: changed functions, classes, top-level changes and files without symbols that are not viewed yet">
          {' '}· {left} left to review
        </span>
      )}
      {updated > 0 && (
        <span className="changes-progress-updated" title="Changed since you viewed them, in an earlier revision">
          {' '}· {updated} changed
        </span>
      )}
      {incomplete && ' · available files'}
      {quietNote && (
        <span
          className="changes-progress-quiet"
          data-quiet-files={quietLeft.length}
          title={`Of the files left to view, ${quietLeft.length} only ${quietLeft.length === 1 ? 'changes' : 'change'} whitespace, formatting or comments that Diff appearance hides. They still count: mark them Viewed when you have looked.`}
        >
          {' · '}
          {quietNote}
        </span>
      )}
    </span>
  );
  return (
    <SinceReviewDiffContext.Provider value={sinceDiff}>
    <MoveNavigation.Provider value={openMove}>
    <section
      ref={workspace}
      className="pr-changes"
      data-diff-layout={layout}
      data-noise-repo={repositoryOfUrl(noiseUrl)}
      aria-label={commit ? 'Commit changes' : local ? 'Local changes' : 'PR changes'}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && threadsOpen && !e.defaultPrevented && !(e.target as HTMLElement).closest('textarea, input, [contenteditable=true]')) {
          e.stopPropagation();
          toggleThreads();
          return;
        }
        if (e.key === 'Escape' && treeOpen && window.innerWidth <= 700) {
          e.stopPropagation(); setTreeOpen(false); return;
        }
        if (e.key !== 'Escape' || chatOpen) e.stopPropagation();
      }}
    >
      <div className="changes-toolbar">
        <Button variant="ghost" size="sm" onClick={() => {
          if (threadsOpen && window.innerWidth <= 700) toggleThreads();
          setTreeOpen((v) => !v);
        }} aria-expanded={treeOpen} title={commit ? 'Commits & files' : 'File tree'}>
          <PanelLeft size={15} />
          {desk ? <span className="sr-only">File tree</span> : commit ? (
            <span className="toolbar-label is-secondary">Commits &amp; files</span>
          ) : (
            <>
              <span className="toolbar-label is-secondary">File tree</span> <span data-file-tree-count="">{counted.length}</span>
            </>
          )}
        </Button>
        {toolbar}
        {!commit && (
          <div className="changes-file-steps">
            <Button variant="ghost" size="icon-sm" title={desk ? "Previous file (K)" : "Previous file"} aria-label="Previous file" disabled={fileIndex <= 0}
              onClick={() => step(-1)}><ArrowUp size={14} /></Button>
            <Button variant="ghost" size="icon-sm" title={desk ? "Next file (J)" : "Next file"} aria-label="Next file" disabled={fileIndex < 0 || fileIndex >= visible.length - 1}
              onClick={() => step(1)}><ArrowDown size={14} /></Button>
          </div>
        )}
        {(!desk || !treeOpen) && fileProgress}
        {/* "Changed since your review": a filter on the file list, beside the counts it changes. */}
        {sinceReviewOn && (
          <Button
            variant="ghost"
            size="sm"
            className="since-review-filter"
            aria-pressed={changedSince}
            data-since-review-filter=""
            title={changedSince ? 'Show every changed file' : `Show only the files changed ${sincePhrase}`}
            onClick={() => setSinceChosen(!changedSince)}
          >
            <GitCompareArrows size={15} aria-hidden="true" />
            <span className="toolbar-label-extra-narrow">Changed {sincePhrase}</span>
          </Button>
        )}
        <span className="changes-toolbar-spacer" />
        {desk && totals && (
          <>
            <span className="local-file-totals" title="All listed changes">
              {entries.length} {entries.length === 1 ? 'file' : 'files'}
              <span className="local-added">+{totals.added}</span>
              <span className="local-deleted">−{totals.deleted}</span>
            </span>
            <Button variant="ghost" size="icon-sm" aria-label="Continuous diff" aria-pressed={!desk.single}
              title={desk.single ? 'Show all files in one continuous diff' : 'Show only the selected file'} onClick={desk.toggle}>
              <Files size={15} />
            </Button>
          </>
        )}
        {!commit && !local && (
          <Button ref={threadsButton} variant="ghost" size="sm" title={threadsLabel} aria-label={threadsLabel}
            aria-expanded={threadsOpen} onClick={() => toggleThreads()}>
            <PanelRight size={15} /><span className={returnToThreads ? 'toolbar-label' : 'toolbar-label is-secondary'}>{threadsLabel}</span>
          </Button>
        )}
        {!commit && onOpenFeedback && <Button variant="ghost" size="sm" title="Address feedback" aria-label="Address feedback"
          onClick={() => onOpenFeedback()}><ListChecks size={15} /><span className="toolbar-label is-secondary">Address feedback</span></Button>}
        {commit?.tools}
        {!commit && !supplied && !toHeader && (stackSlot ? createPortal(comments.controls, stackSlot) : comments.controls)}
        {!commit && !supplied && entry && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh comments"
            title={`Refresh comments for PR #${entry.snapshot.url.split('/').pop()}`}
            onClick={() => void refreshThreads(entry.snapshot.url)}
          >
            {/* Saved comments are showing while GitHub is read again. */}
            <RefreshCw
              size={14}
              className={
                discussion.discussions[entry.snapshot.url]?.data?.stale &&
                !discussion.discussions[entry.snapshot.url]?.error
                  ? 'animate-spin'
                  : undefined
              }
            />
          </Button>
        )}

        <RawFileFilters
          filters={filters}
          paths={entries.map((e) => e.file.path)}
          hidden={hidden}
          generated={[...kinds.values()].filter((k) => k.generated.value).length}
          tests={[...kinds.values()].filter((k) => k.test.value).length}
          tags={tagFilterOn ? tagFiles : []}
          tagOnly={tagFilterOn ? tagOnly : undefined}
          onTagOnly={tagFilterOn ? setTagOnly : undefined}
          collapse={{ ...collapseCounts, run: collapseFiles }}
        />
        {!commit && (
          <NoiseLedgerChip
            load={readingLoad}
            filter={noiseFilter}
            counts={noiseCounts}
            repository={repositorySwitches}
            onChange={changeQuiet}
            onShow={(item) => {
              const target = entries.find((e) => e.key === item.key);
              if (!target) return;
              // Open it for the session first, so it stays open after the jump lands, and leaves the list.
              if (item.blocks) showNoiseBlocks(viewKey(target), item.blocks);
              else if (item.block) showNoiseBlocks(viewKey(target), [item.block]);
              if (item.category === 'moves') keepDiff(viewKey(target), { moves: true });
              void select(item.key, { url: target.snapshot.url, path: target.file.path, headSha: target.snapshot.metadata.headSha, line: item.line, side: item.side });
            }}
          />
        )}
        {ownGraph && graphRequest && (
          // An icon, as Refresh comments is: the toolbar holds its width at 1280 px without wrapping.
          <Button
            variant="ghost"
            size="icon-sm"
            aria-haspopup="dialog"
            aria-label="Dependencies"
            title="Dependencies: which modules import which, and which functions call which, before and after"
            onClick={() => setGraphOpen(true)}
          >
            <Network size={14} aria-hidden="true" />
          </Button>
        )}
        <DiffAppearanceMenu
          layout={layout}
          onLayoutChange={changeLayout}
          value={appearance}
          onChange={(diffAppearance) => savePreferences({ diffAppearance })}
          repository={repositorySwitches}
          counts={noiseCounts}
          hidden={readingLoad.changed - readingLoad.toRead}
        />
        {!commit && !supplied && (
          <Button variant="ghost" size="sm" disabled={loading} aria-label="Update changes" title="Update changes" onClick={() => void load(true)}>
            <RefreshCw size={14} className={loading ? 'motion-safe:animate-spin' : undefined} />
            <span className="toolbar-label">{loading ? 'Loading…' : <>Update<span className="toolbar-label-extra"> changes</span></>}</span>
          </Button>
        )}
      </div>
      {graphRequest && (
        <Dialog open={graphOpen} onOpenChange={setGraphOpen}>
          <DialogContent className="mermaid-dialog dependency-graph-dialog" aria-describedby={undefined}>
            <DialogTitle className="mermaid-dialog-title">Dependencies</DialogTitle>
            {graphOpen && (
              <div className="dependency-graph-dialog-body">
                <Suspense fallback={<div className="dependency-graph-status" aria-busy="true" />}>
                  <DependencyGraphPanel request={graphRequest} canShowCode={graphLinks.canShowCode} onShowCode={graphLinks.onShowCode} />
                </Suspense>
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
      {!commit && !supplied && (
        <SuggestionBatchBar
          urls={snapshots.map((snapshot) => snapshot.url)}
          heads={Object.fromEntries(snapshots.filter((snapshot) => !snapshot.comparison).map((snapshot) => [snapshot.url, snapshot.metadata.headSha]))}
        />
      )}
      {local && local.snapshot.filesTruncated && (
        <div className="changes-notice" role="status">
          <span>
            <strong>Partial changes</strong>{' '}
            {`Showing ${local.snapshot.files.length.toLocaleString('en-US')} of ${local.snapshot.metadata.changedFileCount?.toLocaleString('en-US') ?? 'more'} files. Gnosis limits file lists to 3,000, as GitHub does for PRs.`}{' '}
            Files load as you open them.
          </span>
        </div>
      )}
      {snapshots.filter(s => s.filesTruncated && !s.stackComparison && !local).map(snapshot => (
        <div className="changes-notice" role="status" key={snapshot.url}>
          <span>
            <strong>Partial changes · PR #{snapshot.url.split('/').pop()}</strong>{' '}
            {snapshot.comparison
              ? `GitHub’s file limit was reached. Showing ${snapshot.files.length.toLocaleString('en-US')} files; this comparison may be incomplete.`
              : `Showing ${snapshot.files.length.toLocaleString('en-US')} of ${snapshot.metadata.changedFileCount?.toLocaleString('en-US') ?? 'more'} files. GitHub limits PR file lists to 3,000.`}{' '}
            Files load as you open them.
          </span>
          <button onClick={() => void window.electronAPI.openExternal(snapshot.comparison
            ? `https://github.com/${snapshot.metadata.baseRepo}/compare/${snapshot.comparisonBase}...${snapshot.metadata.headSha}`
            : `${snapshot.url}/files`)}>Open on GitHub</button>
        </div>
      ))}
      {snapshots.some(s => s.patchesDeferred) && <div className="changes-notice" role="status">
        Large diffs load as you open each file to keep this view responsive. All available filenames remain searchable.
      </div>}
      {loading && <div className="changes-notice" role="status">
        <LoadingIndicator announce={false}>Loading {pendingMembers.length} {pendingMembers.length === 1 ? 'PR' : 'PRs'}… Available files are ready to review.</LoadingIndicator>
        <button onClick={() => { loadController.current?.abort(); setLoadErrors(errors => [...errors, ...pendingMembers.map(url => ({ url, message: 'Loading was stopped.' }))]); setLoading(false); setPendingMembers([]); }}>Stop loading</button>
      </div>}
      {loadErrors.map(failure => <InspectionFailureNotice key={failure.url} failure={failure}
        saved={snapshots.some(s => s.url === failure.url)} kind="changes" busy={pendingMembers.includes(failure.url)} retryDisabled={loading}
        retry={() => void load(true, failure.url)} />)}
      {filters.pending && (
        <div className="changes-notice" role="status">
          File classification has updated. Your visible files are unchanged.
          <button onClick={filters.apply}>Apply updated file filters</button>
        </div>
      )}
      {filters.error && (
        <div className="changes-notice" role="alert">
          {filters.error}
          <button disabled={filters.busy} onClick={() => void filters.retry()}>
            Retry file filters
          </button>
        </div>
      )}
      {newer && (
        <div className="changes-notice" role="status">
          New commits are available. Your current diff is unchanged.
          <button disabled={loading} onClick={() => void load(true)}>
            Update changes
          </button>
        </div>
      )}
      {(error || checkError || preferenceError) && (
        <div className="changes-notice" role="status">
          {error || checkError || preferenceError}
          {error && <button onClick={() => void load(true)}>Retry</button>}
        </div>
      )}
      {!commit && !supplied && comments.panel}
      <div
        className={`changes-workspace${treeOpen ? '' : ' tree-hidden'}${chatOpen ? ' chat-open' : ''}`}
        style={{ '--changes-tree-width': `${treeWidth}px` } as CSSProperties}
      >
        {treeOpen && <button className="changes-tree-dismiss" aria-label="Close file browser" onClick={() => setTreeOpen(false)} />}
        {treeOpen && (
          <aside className={`changes-tree-pane${commit ? ' commits-sidebar' : ''}`} aria-label="File browser">
            <button className="changes-tree-close" onClick={() => setTreeOpen(false)}>Close file browser</button>
            {commit?.sidebar}
            {commit && (
              <button className="commit-section-toggle" onClick={commit.toggleFiles} aria-expanded={commit.filesOpen}>
                {commit.filesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Changed files{' '}
                <span>{commit.snapshot ? entries.length : '—'}</span>
              </button>
            )}
            {(!commit || commit.filesOpen) && (
              <>
                {desk && (
                  <div className="local-files-heading">
                    <strong>{query || unviewed ? 'Filtered' : 'Files'}</strong>
                    {fileProgress}
                    <Button variant="ghost" size="icon-sm" aria-label="Search files and show tree options"
                      title="Search files and show tree options" aria-expanded={fileOptionsOpen}
                      data-filtered={!!query || unviewed || undefined}
                      onClick={() => {
                        if (fileOptionsOpen) setShowFileOptions(false);
                        else {
                          setShowFileOptions(true);
                          requestAnimationFrame(() => searchFile.current?.focus());
                        }
                      }}>
                      <Search size={14} />
                    </Button>
                  </div>
                )}
                <div className="changes-tree-controls" hidden={!fileOptionsOpen}>
                  {!commit && (
                    <input
                      ref={searchFile}
                      aria-label={incomplete ? "Find available changed files" : "Find changed files"}
                      placeholder={incomplete ? "Find an available file…" : "Find a file…"}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  )}
                  {/* Under the search, a grid of the tree's options in two columns, with the rare reset apart at the end of the first row. */}
                  <div className="changes-tree-options">
                    <div className="changes-tree-toggles">
                      <label>
                        <input type="checkbox" checked={unviewed} onChange={(e) => setUnviewed(e.target.checked)} />
                        Unviewed only
                      </label>
                      {/* "Symbols", not "Show file symbols": the tree's default width fits both options on one line. */}
                      <label title="Show file symbols: expand a file to see the functions and classes its changes touch">
                        <input
                          type="checkbox"
                          checked={treeSymbols}
                          onChange={(e) =>
                            setReviewPreference({ treeSymbols: e.target.checked }, 'Could not save the file tree setting.')
                          }
                        />
                        Symbols
                      </label>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="changes-tree-reset"
                      disabled={!anyViewed}
                      aria-label="Reset viewed"
                      title="Reset viewed: clear Viewed for every file and symbol in these changes"
                      onClick={resetAllViewed}
                    >
                      <RotateCcw size={14} aria-hidden="true" />
                    </Button>
                    {/* With symbols: how the tree reviews them, a second row in the same two columns as the first. */}
                    {treeSymbols && (
                      <div className="changes-tree-suboptions">
                        <label title="Mark a symbol viewed after all its changed lines have been on screen for a moment">
                          <input
                            type="checkbox"
                            checked={autoViewSymbols}
                            onChange={(e) =>
                              setReviewPreference({ autoViewSymbols: e.target.checked }, 'Could not save the auto-mark setting.')
                            }
                          />
                          Auto-mark
                        </label>
                        <label title="Show a symbol's diff when you rest the pointer on it in the tree">
                          <input
                            type="checkbox"
                            checked={peekOnHover}
                            onChange={(e) =>
                              setReviewPreference({ peekOnHover: e.target.checked }, 'Could not save the peek setting.')
                            }
                          />
                          Peek on hover
                        </label>
                      </div>
                    )}
                  </div>
                  {/* Once, until the first V or its ×: the review loop's key, where the reader starts. */}
                  {treeSymbols && vHint && (
                    <p className="changes-tree-hint" role="note">
                      <span>
                        Press <kbd className="kbd">V</kbd> to mark what you’re reading and go on to the next change
                      </span>
                      <button type="button" aria-label="Dismiss tip" title="Dismiss" onClick={finishVHint}>
                        <X size={12} aria-hidden="true" />
                      </button>
                    </p>
                  )}
                </div>
                {incomplete && <p className="file-filter-group">Search covers available files only.</p>}
                {!commit && !supplied &&
                  subject.kind === 'stack' &&
                  snapshots
                    .filter((s) => s.files.length > 0 && !visible.some((e) => e.snapshot.url === s.url))
                    .map((s) => (
                      <div className="file-filter-group" key={s.url}>
                        <strong>PR #{s.url.split('/').pop()}</strong>
                        <span>
                          {s.files.length} {s.files.length === 1 ? 'file' : 'files'} hidden
                        </span>
                        <button onClick={reveal}>Show hidden files</button>
                      </div>
                    ))}
                {commit && !commit.snapshot ? (
                  <p className="commit-inherited" role="status">
                    {commit.fileStatus}
                  </p>
                ) : loading && !snapshots.length ? (
                  <LoadingState compact title="Loading changed files…" />
                ) : !visible.length ? (
                  <p role="status">
                    {hidden
                      ? `${hidden} ${hidden === 1 ? 'file' : 'files'} hidden by your filters.`
                      : changedSince
                        ? `No file changed ${sincePhrase}.`
                        : unviewed
                        ? 'All files viewed. Turn off Unviewed only to browse again.'
                        : loadErrors.length ? 'Changed files are unavailable.' : 'No changed files.'}
                    {hidden > 0 && (
                      <button className="file-filter-reveal" onClick={reveal}>
                        Show hidden files
                      </button>
                    )}
                  </p>
                ) : treeSymbols ? (
                  <ChangesSymbolTree
                    key={`${positionId}:${revision}:symbols`}
                    entries={treeEntries}
                    selected={entry?.key ?? ''}
                    query={query}
                    onSelect={select}
                    onGoToSymbol={goToSymbol}
                    onSetViewed={(keys, viewed) => {
                      const targets = new Set(keys);
                      // Unviewed by hand: a file its ticks held open no longer needs holding.
                      if (!viewed) for (const e of entries) if (targets.has(e.key)) releaseHeld({ only: viewKey(e) });
                      stream.current?.preservePosition();
                      return progress.markFilesViewed(entries.filter(e => targets.has(e.key)).map(viewKey), viewed);
                    }}
                    onPreview={(key) => {
                      hoverCancel.current();
                      hoverCancel.current = warmFile(key);
                    }}
                    showComments={!commit}
                    revealSelected
                    codeSettings={codeSettings}
                    noiseFilter={noiseFilter}
                    reveal={treeReveal}
                    onReviewKey={(intent) => void reviewAndMove(intent)}
                    onCommentKey={(item) => commentOnItem(item, 'tree')}
                    peekTheme={diffThemeName(prefs.codeTheme)}
                    peekAppearance={appearance}
                    peekOnHover={peekOnHover}
                    onReviewCurrent={() => void reviewAndMove()}
                  />
                ) : (
                  <ChangesFileTree
                    key={`${positionId}:${revision}`}
                    entries={treeEntries}
                    selected={entry?.key ?? ''}
                    query={query}
                    onSelect={select}
                    onSetViewed={(keys, viewed) => {
                      const targets = new Set(keys);
                      stream.current?.preservePosition();
                      return progress.markFilesViewed(entries.filter(e => targets.has(e.key)).map(viewKey), viewed);
                    }}
                    onPreview={(key) => {
                      hoverCancel.current();
                      hoverCancel.current = warmFile(key);
                    }}
                    showComments={!commit}
                    revealSelected
                  />
                )}
              </>
            )}
            {desk && (
              <div className="local-files-footer" title="Local lines aren’t on GitHub. Open a PR to comment or suggest a change.">
                <MessageSquare size={13} aria-hidden="true" /> Comments on PRs only
              </div>
            )}
          </aside>
        )}
        {treeOpen && (
          <ChangesFileResize
            width={treeWidth}
            onChange={setTreeWidth}
            onCommit={(width) => {
              try {
                localStorage.setItem('gnosis-changes-tree-width', String(width));
              } catch {
                /* Optional. */
              }
            }}
          />
        )}
        <div className="changes-diff-pane" ref={setSourcePane}>
          {/* What "Changed since your review" hides, above the files and outside their scroll: it shows as the view opens. */}
          {changedSince && !commit && (
            <p className="since-review-filter-note" role="status" data-since-review-filter-note="">
              {counted.length.toLocaleString()} of {entries.length.toLocaleString()} {entries.length === 1 ? 'file' : 'files'} changed {sincePhrase}
              {sinceRebased && (
                <span data-since-review-rebased={sinceRebased}>
                  <span aria-hidden="true"> · </span>
                  {sinceRebased === 'rebase' ? 'rebased, base changes left out' : 'base merged in, its changes left out'}
                </span>
              )}
              <span aria-hidden="true"> · </span>
              <button type="button" data-since-review-show-all="" onClick={() => setSinceChosen(false)}>
                Show all files
              </button>
            </p>
          )}
          {snapshots.length > 0 || commit ? (
            <DiffWorkerPool theme={diffThemeName(prefs.codeTheme)} lineDiffType={appearance.inline}>
            <CommitDiffStream
              ref={stream}
              files={streamFiles}
              singleFile={desk?.single}
              header={commit?.header}
              selected={entry?.key ?? ''}
              initialPosition={{ key: position.selected || (commit ? '' : entry?.key) || '', offset: position.scroll[activeKey] ?? 0 }}
              onPosition={(key, offset) => {
                if (awaitingSelection) return;
                const target = entries.find((e) => e.key === key);
                if (!target) return;
                position.selected = key;
                position.scroll[viewKey(target)] = offset;
                persist();
                setSelected((previous) => (previous === key ? previous : key));
              }}
              renderFile={(key, next) => {
                const e = entries.find((e) => e.key === key);
                if (!e) return null;
                return (
                  <PrFileInspection
                    key={viewKey(e)}
                    entry={e}
                    symbolTree={treeSymbols}
                    sourceLine={jump?.url === e.snapshot.url && jump.path === e.file.path && jump.headSha === e.snapshot.metadata.headSha ? jump.line : undefined}
                    jumpId={jump?.url === e.snapshot.url && jump.path === e.file.path && jump.headSha === e.snapshot.metadata.headSha ? jump : undefined}
                    foldScope={foldScope}
                    sourceEndLine={jump?.endLine}
                    sourceSide={jump?.side}
                    briefSubject={commit ? undefined : subject}
                    onOpenBrief={onOpenBrief}
                    preferences={prefs}
                    classificationControl={
                      <FileKindControl
                        part="menu"
                        snapshot={e.snapshot}
                        file={e.file}
                        kinds={filters.kind(e.snapshot, e.file)}
                        filters={filters}
                      />
                    }
                    classificationTags={
                      <FileKindControl
                        part="tags"
                        snapshot={e.snapshot}
                        file={e.file}
                        kinds={filters.kind(e.snapshot, e.file)}
                        filters={filters}
                        aside={noiseFilter.generated && !commit ? asideFor(e) : undefined}
                      />
                    }
                    discussion={discussion}
                    dockThreads={threadsOpen}
                    onOpenFeedback={onOpenFeedback}
                    onOpenCurrentFile={commit?.onOpenCurrentFile}
                    onOpenSource={combined?.onOpenSource}
                    onViewedNext={next}
                    filesHidden={hidden > 0}
                    autoViewSymbols={autoViewSymbols}
                    category={categories.get(e.key)}
                    tagOnly={tagFilterOn ? tagOnly : undefined}
                    onAsk={(text) => openFileChat(e, text)}
                  />
                );
              }}
              completion={
                <>
                  {commit?.status}
                  {hidden > 0 && (
                    <div className="changes-empty file-filter-hidden" role="status">
                      <strong>
                        {hidden} {hidden === 1 ? 'file is' : 'files are'} hidden
                      </strong>
                      <p>Hidden files still count toward your review progress.</p>
                      <Button variant="outline" size="sm" disabled={filters.busy} onClick={reveal}>
                        Show hidden files
                      </Button>
                    </div>
                  )}
                  {!loading && entries.length > 0 && entries.every((e) => progress.isFileViewed(viewKey(e))) && (
                    <div className="changes-empty commit-viewed-complete" role="status">
                      <strong>{incomplete ? 'All available files viewed' : 'All files viewed'}</strong>
                      <p>
                        {incomplete
                          ? 'This is not the complete change. Inspect the remaining files on GitHub or in a local checkout.'
                          : commit
                          ? 'You’ve finished this comparison. Choose another commit to continue.'
                          : combined ? 'You’ve viewed the net changes. Per-PR review progress is separate.'
                          : local ? 'You’ve viewed every changed file. An edit opens a file again.'
                          : 'You’ve viewed every file. Submit your review when you’re ready.'}
                      </p>
                      {unviewed && (
                        <Button variant="outline" size="sm" onClick={() => setUnviewed(false)}>
                          Show all files
                        </Button>
                      )}
                    </div>
                  )}
                </>
              }
            />
            </DiffWorkerPool>
          ) : (
            loading ? <LoadingState title="Loading changed files…" hint="You can keep browsing." /> :
            <p className="changes-empty">{loadErrors.length ? 'Changed files are unavailable. Retry or open the PR on GitHub.' : 'No changed files.'}</p>
          )}
        </div>
        {!commit && !local && (threadsOpen || chatOpen || dock?.panel === 'review') && (
          <ReviewDraftBoundary value={`feedback:${comments.account}`}>
            <ChangesThreads open={threadsOpen} entries={entries} selected={entry?.key} snapshots={snapshots} discussion={discussion}
              account={comments.account} renderThread={comments.renderSourceThread} onOpenSource={combined?.onOpenSource}
              onToggle={toggleThreads} onJump={(target, side, line, start) => {
                if (line == null) void select(target.key);
                else jumpToLines(target, { line: start ?? line, endLine: line, side: side === 'LEFT' ? 'before' : 'after' });
              }} />
          </ReviewDraftBoundary>
        )}
        {chatRequested && chatRequest && (
          <Activity mode={chatOpen ? 'visible' : 'hidden'}>
            <PrFileChat
              key={chatEntry ? viewKey(chatEntry) : activeKey}
              sourcePane={sourcePane}
              request={chatRequest}
              focusRequest={chatFocusRequest}
              preferences={prefs}
              selection={selection}
              onClose={() => {
                dock?.select(null);
                setChatOpen(false);
              }}
              onOpenTraceStep={(step) => {
                const target = chatEntry && entries.find((e) => e.snapshot === chatEntry.snapshot && (e.file.path === step.path || e.file.previousPath === step.path));
                if (!target || !step.path) return;
                jumpToLines(target, { line: step.startLine, endLine: step.endLine, side: step.side });
              }}
              citations={chatCitations}
              onUseSuggestion={(suggestion) => {
                // The answer is about the revision its conversation is on; at another head its lines may differ.
                const target = entries.find(
                  (e) =>
                    !e.snapshot.comparison &&
                    !e.snapshot.stackComparison &&
                    e.snapshot.url === chatRequest.url &&
                    e.file.path === chatRequest.path &&
                    e.snapshot.metadata.headSha === chatRequest.headSha &&
                    e.snapshot.metadata.baseSha === chatRequest.baseSha
                );
                if (!target) {
                  toast.add({
                    title: 'Can’t use this as a suggestion',
                    description: 'The PR changed since this answer, so the suggestion wasn’t inserted. Ask again on the current changes.',
                  });
                  return;
                }
                offerChatSuggestion(offerOwner, suggestionKey(viewKey(target)), { ...suggestion, label: 'chat' });
                jumpToLines(target, { line: suggestion.startLine, endLine: suggestion.line, side: 'after' });
              }}
            />
          </Activity>
        )}
      </div>
    </section>
    </MoveNavigation.Provider>
    </SinceReviewDiffContext.Provider>
  );
}

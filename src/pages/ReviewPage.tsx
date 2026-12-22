import { useDockAction, useDockReader } from '../../components/ReviewDock';
import { useDockReview } from '../../components/ReviewDrawer';
import { createPortal } from 'react-dom';
import { StackReviewSlot } from '../../lib/pr-header-review';
import { settledObserver } from '../../lib/resize-activity';
import { activeWorkspaceRoot } from '../../lib/workspace-navigation';
import { explanationFileRule } from '../../lib/hunk-tags-changes';
import { useFileKindOverrides } from '../../lib/use-raw-file-filters';
import { useSettingsShortcut } from '../../lib/use-settings-shortcut';
import { watchGitHub } from '../../lib/watch-github';
import { usePrDiscussions } from '../../lib/use-pr-discussions';
import { WorkspaceMenu } from '../../components/AppTitlebar';
import { normalizeEffort } from '../../lib/effort';
import { ReviewBreadcrumbProvider, useReviewBreadcrumbs } from '../../lib/review-breadcrumbs';
import { ReviewBreadcrumbs } from '../../components/ReviewBreadcrumbs';
import { SearchableSelect } from '../../components/SearchableSelect';
import { useDiffAppearance } from '../../lib/use-diff-appearance';
import { publishDiffLayout, useDiffLayout, useDiffLayoutTarget } from '../../lib/use-diff-layout';
import { DIFF_LAYOUT_KEYS, keepInPlace } from '../../lib/diff-layout';
import { refreshDiscussion } from '../../lib/review-discussion-cache';
import { useChangesComments } from '../../components/useChangesComments';
import { useExplanationComments } from '../../lib/use-explanation-comments';
import { explanationSubject, rememberExplanation } from '../../lib/explanation-workspace';
import { rememberCommandDestination } from '../../lib/command-recents';
import { findReviewBlock, findReviewLine, openReviewLine } from '../../components/ReviewDiff';
import { useCommandCenter, useCommandScope } from '../../lib/command-center';
import type { SearchDestination } from '../../lib/command-search';
import { useSessionDraft, useSessionDraftId } from '../../lib/session-drafts';
import { useState, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { SymbolLinkContext, SymbolLinkOverride } from '../../components/SymbolLink';
import { DiffSymbolLinkContext, type DiffSymbolScope } from '../../components/DiffSymbolLinks';
import type { SymbolLinkTarget } from '../../lib/symbol-links';
import { explanationDiffPlace, explanationSection, noteSymbolRoute } from '../../lib/symbol-link-sections';
import { type DiffAppearance } from '../../lib/review-diff';
import { ArrowLeft, Bot, FileDown, Link2, Share2, TextQuote, X } from 'lucide-react';
import { REGENERATE_LABEL, regenerateShortcutLabel } from '../../lib/explanation-regenerate';
import { regenerateShortcutFires } from '../../lib/regenerate-shortcut';
import { isMac } from '../../lib/platform';
import { EntryActions } from '../../components/EntryActions';
import type { SnapshotCode } from '../../lib/explanation-snapshot';
import { ExplanationExportDialog, type ExplanationExportActions } from '../../components/ExplanationExportDialog';
import { ShareLinkDialog, type ShareLinkActions } from '../../components/ShareLinkDialog';
import { Button } from '../../components/ui/button';
import { Markdown } from '../../components/Markdown';
import { explanationMarkdown } from '../../lib/finding-chips';
import { FindingScope } from '../../components/FindingChip';
import { DiffAppearanceMenu } from '../../components/DiffAppearanceMenu';
import { WorkbenchIcon } from '../../components/WorkbenchIcon';
import { workbenchIcons, workspaceSections } from '../../lib/interface-icons';
import { PRSummaryBanner } from '../../components/PRSummaryBanner';
import { StaleBanner } from '../../components/StaleBanner';
import { ExplanationReader, type ExplanationReaderHandle } from '../../components/ExplanationReader';
import { readReviewState, writeReviewState } from '../../lib/renderer-review-state';
import { explanationPositionKey } from '../../lib/use-explanation-scroll';
import { subjectForReview } from '../../lib/workbench';
import { SlideView } from '../../components/SlideView';
import { ExplainerView } from '../../components/ExplainerView';
import { toast } from '../../components/ui/toast';
import { SlideChatSheet, topicQuestionKey } from '../../components/SlideChatSheet';
import { useWorkspaceNavigation } from '../../lib/workspace-navigation';
import { SettingsDialog } from '../../components/SettingsDialog';
import { ShortcutOverlay } from '../../components/ShortcutOverlay';
import { CommandPalette, type Command } from '../../components/CommandPalette';
import { useViewedFiles } from '../../lib/use-viewed-files';
import { useViewedParts } from '../../lib/use-viewed-parts';
import { sectionBadge } from '../../lib/since-read';
import { sectionStableId } from '../../lib/section-ids';
import { findBlockElement, focusedViewedNext, readingBlocks, type ReadingBlock } from '../../lib/explanation-viewed-next';
import {
  sectionChanged,
  sectionFiles,
  sectionForViewedKey,
  type SectionChange,
} from '../../lib/section-viewed';
import { useSlideChat } from '../../lib/use-slide-chat';
import { useKeyboardShortcuts, type ShortcutMap } from '../../lib/use-keyboard-shortcuts';
import { buildFileUrlBase } from '../../lib/github-url';
import { isLocalUrl, isWorktreeUrl } from '../../lib/local-url';
import type { DiffSide, ReviewGuide, FreshnessResult, Preferences, Slide } from '../../lib/types';
import {
  rememberChatContextBudget,
  rememberChatModel,
  rememberedChatContextBudget,
  rememberedChatModel,
  type ChatModelChoice,
} from '../../lib/chat-preferences';
import { hunkNewLines, hunkNewRange } from '../../lib/chat-citations';
import type { ChatCitationSource } from '../../components/ChatCitation';
import { markHere } from '../../lib/diff-here';

/** A file block that is collapsed: a jump into it opens it first. */
const COLLAPSED_BLOCK = '.review-file-expand[aria-expanded="false"]';

export interface ChangesFileTarget {
  url: string;
  headSha?: string;
  path: string;
  line?: number;
  endLine?: number;
  side?: 'before' | 'after';
  /** Open Changes' Dependencies view, the full graph, rather than a file (`path` is empty). */
  dependencies?: true;
}

interface Props {
  review: ReviewGuide;
  origin?: { name: string; reviews: { id: string; title: string }[] };
  onSelectReview?: (id: string) => void;
  embedded?: boolean;
  active?: boolean;
  initialPreferences?: Preferences;
  onOpenChanges?: () => void;
  /** Opens one file, optionally at a line range, in the PR's Changes view. */
  onOpenChangesFile?: (target: ChangesFileTarget) => void;
  /**
   * A local explanation: whether the worktree's files changed since it was written (or it is not the newest). Its
   * head stays the same through edits, so only `false` lets a symbol link find its section by lines.
   */
  localCodeChanged?: boolean;
  onBack: () => void;
  /** Opens a queue destination in this workspace; the title bar uses it for home, setup and account actions. */
  onNavigateHome?: (target: Extract<SearchDestination, { kind: 'home' }>) => void;
  /** Regenerate: opens the explanation's options. `focus`: the option to focus, as "Change" on the shape line does. */
  onReReview: (prUrl: string, previousReviewId?: string, focus?: import('../../components/ExplanationSetupDialog').ExplanationStartFocus) => void;
  regenerating?: boolean;
  /** Why Regenerate can't run now, as "Too many files to explain" for a PR over GitHub's file limit. */
  regenerateBlocked?: string;
  /**
   * The explanation's versions, newest first (components/PrExplanation.tsx): regenerating writes a new one and keeps
   * the rest. The toolbar shows "Version N of M" to switch between them when there is more than one.
   */
  versions?: { list: { id: string; number: number; savedAt: string }[]; current: string; onSelect: (id: string) => void };
  /** While reading a draft: reveals the build's progress rows. */
  onShowDraftProgress?: () => void;
  draftStopped?: boolean;
  /**
   * "Since you read" (lib/since-read.ts, components/PrExplanation.tsx): what changed since the version the reader
   * last opened, and how many commits ago that was. Absent without one.
   */
  sinceRead?: Omit<import('../../components/SinceRead').SinceReadView, 'viewed' | 'viewedSettled'>;
  /** "Changes since your review" (lib/since-review.ts, components/PrExplanation.tsx). Absent without a baseline. */
  sinceReview?: import('../../components/SinceReviewCard').SinceReviewView;
  initialSlideId?: string;
  commandDestination?: { destination: Extract<SearchDestination, { kind: 'review' }>; nonce: number };
  exploreInitially?: boolean;
  onShowActivity: () => void;
  /** Main saved into this explanation (Write Brief): load it again, whichever version it is. Rejects when it can't. */
  onExplanationSaved?: (reviewId: string) => Promise<void>;
}

// A citation in a shadow diff can have several scrollable ancestors above the reader.
// Move only the document, and leave an already visible line next to its explanation.
function revealReaderTarget(file: HTMLElement, target: HTMLElement) {
  const scroller = file.closest<HTMLElement>('.explanation-document');
  if (!scroller) return;
  const view = scroller.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  if (rect.top >= view.top + 12 && rect.bottom <= view.bottom - 12) return;
  const inset = target === file ? 12 : Math.max(0, (view.height - rect.height) / 2);
  scroller.scrollTop += rect.top - view.top - inset;
}

// The selected line can move below the fold when chat stacks code beneath prose. Re-resolve
// the diff row after layout changes without stealing focus from chat. Reader input wins.
function followReaderLine(file: HTMLElement, path: string, line: number, side?: DiffSide) {
  const scroller = file.closest<HTMLElement>('.explanation-document');
  if (!scroller) return;
  const observer = settledObserver(() => {
    if (!scroller.clientHeight || !file.isConnected) return;
    const row = findReviewLine(file, path, line, side);
    if (row) revealReaderTarget(file, row);
  });
  const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
  const stop = () => {
    observer.disconnect();
    for (const event of inputs) scroller.removeEventListener(event, stop, true);
  };
  for (const event of inputs) scroller.addEventListener(event, stop, { capture: true, passive: true });
  observer.observe(scroller);
  observer.observe(file);
  return stop;
}

// Per-check "done" marks inside the "What to check" callout. Same
// keying scheme as slide progress so one review's marks don't leak
// into another review of the same PR. Each entry is
// `${slideId}:${hash(check.text)}` — stable across re-renders and
// robust to bullet-vs-inline layout choice.
function checksKey(review: ReviewGuide): string {
  return `gnosis-checks:${subjectForReview(review)}:${review.snapshot?.fingerprint ?? review.headSha ?? 'unknown'}`;
}

function loadChecks(review: ReviewGuide): Set<string> {
  try {
    const stored = localStorage.getItem(checksKey(review));
    return stored ? new Set(JSON.parse(stored) as string[]) : new Set();
  } catch {
    return new Set();
  }
}

function saveChecks(review: ReviewGuide, checked: Set<string>) {
  try {
    localStorage.setItem(checksKey(review), JSON.stringify([...checked]));
  } catch {
    /* non-fatal */
  }
}

function ReviewPageContent({
  review: initialReview,
  onBack,
  onNavigateHome,
  onReReview,
  regenerating = false,
  regenerateBlocked,
  versions,
  onShowDraftProgress,
  draftStopped,
  sinceRead,
  sinceReview,
  initialSlideId: requestedSlide,
  commandDestination,
  exploreInitially,
  onShowActivity,
  onExplanationSaved,
  embedded = false,
  active = true,
  initialPreferences,
  onOpenChanges,
  onOpenChangesFile,
  localCodeChanged,
  origin,
  onSelectReview,
}: Props) {
  const commandCenter = useCommandCenter();
  const [review, setReview] = useState(initialReview);
  const appliedReview = useRef(initialReview);
  useEffect(() => {
    if (appliedReview.current !== initialReview) {
      // An earlier topic can finish while a later one is on screen. Take the anchor before
      // replacing its placeholder, including the final swap from draft to saved explanation.
      if (appliedReview.current.draft && active) reader.current?.preservePosition();
      appliedReview.current = initialReview;
      setReview(initialReview);
    }
  }, [initialReview]);
  // A draft is replaced by the saved explanation, so it must never answer a later load.
  useEffect(() => {
    if (!review.draft) rememberExplanation(review);
  }, [review]);
  const [consumedCommand, setConsumedCommand] = useSessionDraft('review-command', 0);
  const { viewedFiles, setFileViewed, viewedSettled } = useViewedFiles(review);
  // Viewed by parts (#564): with Focused sections, a section's checkbox marks only its part of a file.
  const viewedParts = useViewedParts(review, viewedFiles, setFileViewed);
  const reader = useRef<ExplanationReaderHandle>(null);
  const dock = useDockReader(reader, active);
  const reviewRoot = useRef<HTMLDivElement>(null);
  const [inlineExplanationNotice, setInlineExplanationNotice] = useState('');
  const readingSection = useRef(0);
  const positionId = `${review.reviewId ?? review.prUrl}:${review.snapshot?.fingerprint ?? review.headSha ?? ''}`;
  // Land on the first readable topic once. Later arrivals, even earlier in the plan, never
  // become a new navigation command. A returning reader already has a position to restore.
  const [draftStart] = useState(() => {
    if (!initialReview.draft || commandDestination) return undefined;
    try {
      if (readReviewState(explanationPositionKey(positionId, 'reading'))) return undefined;
    } catch {
      // The reading position is optional.
    }
    return initialReview.slides.find((slide) => !slide.draftStatus)?.id;
  });
  const initialSlideId = requestedSlide ?? draftStart;
  const [currentSlide, setCurrentSlide] = useState(() => {
    try {
      const saved = readReviewState(explanationPositionKey(positionId, 'inspected'));
      if (!initialSlideId && typeof saved === 'number' && saved > 0 && saved <= initialReview.slides.length)
        return saved;
    } catch {
      /* Older reviews use their previous topic position. */
    }
    if (initialSlideId) return Math.max(1, initialReview.slides.findIndex((s) => s.id === initialSlideId) + 1);
    try {
      const saved = Number(
        localStorage.getItem(`gnosis-position:${subjectForReview(initialReview)}:${initialReview.reviewId}`) ?? 0
      );
      return Number.isInteger(saved) && saved >= 0 && saved <= initialReview.slides.length ? Math.max(1, saved) : 1;
    } catch {
      return 1;
    }
  });
  const [submitUrl, setSubmitUrl] = useState(
    initialReview.snapshot?.subject.members.find((m) => !m.merged && m.state === 'open')?.url ?? initialReview.prUrl
  );
  // Discovery may be ahead of this walkthrough. Submit only the revision actually displayed;
  // GitHub submission validation rejects it if the PR has since changed.
  const submitMember = explanationSubject(review).members.find((m) => m.url === submitUrl);
  const focusBeforeTool = useRef<HTMLElement | null>(null);

  const [showSubmitDialog, setShowSubmitDialog] = useState(false);
  const submissionKey = `gnosis-submissions:${review.snapshot?.fingerprint ?? review.prUrl}`;
  const [submissions, setSubmissions] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem(submissionKey) ?? '{}') as Record<string, string>;
    } catch {
      return {};
    }
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const workspace = useWorkspaceNavigation();
  const openSettings = () => workspace?.openSettings ? workspace.openSettings('review') : setSettingsOpen(true);
  useSettingsShortcut(openSettings, active && !embedded);
  const [currentLogin, setCurrentLogin] = useState<string | null>(null);
  const [freshness, setFreshness] = useState<FreshnessResult | null>(null);
  const [chatRequested, setChatOpen] = useSessionDraft('chat-open', false);
  const chatOpen = chatRequested && (dock?.panel === undefined || dock.panel === 'chat');
  useEffect(() => {
    if (dock?.panel === null && chatRequested) setChatOpen(false);
  }, [dock?.panel, chatRequested, setChatOpen]);
  const [chatFocusRequest, setChatFocusRequest] = useState(0);
  const selectPanel = dock?.select;
  const openChat = useCallback(() => {
    selectPanel?.('chat');
    setChatOpen(true);
    setChatFocusRequest((request) => request + 1);
  }, [selectPanel, setChatOpen]);
  const [shorter, setShorter] = useSessionDraft('explanation-shorter', false);
  // Like the composer draft, a pending quote belongs to the topic that supplied it.
  const [chatQuotes, setChatQuotes] = useState(() => new Map<string, string>());
  const topicKey = (index: number) => `${positionId}:${review.slides[index - 1]?.id}`;
  function setChatQuote(index: number, code: string | null) {
    const key = topicKey(index);
    setChatQuotes((previous) => {
      const next = new Map(previous);
      if (code) next.set(key, code);
      else next.delete(key);
      return next;
    });
  }
  // The topic chat's model: its own choice from the prompt input, else the chat model preference.
  const [chatModel, setChatModel] = useState<ChatModelChoice>(() => rememberedChatModel(initialPreferences, 'topic'));
  const [pickedContextTokens, setChatContextTokens] = useState<number>();
  const [savedDiffLayout, setDiffLayout] = useState<Preferences['diffLayout']>(
    initialPreferences?.diffLayout ?? 'unified'
  );
  const diffLayout = useDiffLayout(savedDiffLayout);
  const [prefs, setPrefs] = useState<Preferences | null>(initialPreferences ?? null);
  const preferenceWrites = useRef(Promise.resolve());
  const pendingPreferences = useRef<Partial<Preferences>>({});
  const [preferenceError, setPreferenceError] = useState('');
  const diffAppearance = useDiffAppearance(prefs?.diffAppearance);
  const kindOverrides = useFileKindOverrides();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [delivery, setDelivery] = useState<{ mode: 'link' | 'file'; code?: SnapshotCode }>();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [exploreOpen, setExploreOpen] = useSessionDraft('explore-open', exploreInitially ?? false);
  const generatingExplainers = useRef(new Set<string>());

  function openExplainer(section = Math.max(1, currentSlide)) {
    setCurrentSlide(section);
    reader.current?.showCode(section);
    const slide = review.slides.at(section - 1);
    if (!review.reviewId || !slide) return;
    if (slide.explainer) {
      setChatOpen(false);
      setExploreOpen(true);
      return;
    }
    if (generatingExplainers.current.has(slide.id)) {
      onShowActivity();
      return;
    }
    generatingExplainers.current.add(slide.id);
    const notification = toast.add({
      title: 'Building interactive explanation',
      description: 'Keep reviewing. We’ll notify you when it’s ready.',
      actionProps: {
        children: 'View activity',
        onClick: () => {
          onShowActivity();
          toast.close(notification);
        },
      },
    });
    void window.electronAPI
      .generateExplainer({ reviewId: review.reviewId, slideId: slide.id })
      .then((artifact) => {
        setReview((previous) => ({
          ...previous,
          slides: previous.slides.map((s) => (s.id === slide.id ? { ...s, explainer: artifact } : s)),
        }));
        toast.close(notification);
      })
      .catch(() => {
        toast.close(notification);
        const failed = toast.add({
          title: 'Interactive explanation stopped',
          description: 'View Activity for details and retry options.',
          actionProps: {
            children: 'View activity',
            onClick: () => {
              onShowActivity();
              toast.close(failed);
            },
          },
        });
      })
      .finally(() => generatingExplainers.current.delete(slide.id));
  }

  const [checkedChecks, setCheckedChecks] = useState<Set<string>>(() => loadChecks(initialReview));
  const toggleCheck = useCallback(
    (key: string) => {
      setCheckedChecks((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        saveChecks(review, next);
        return next;
      });
    },
    [review]
  );

  const { comments, addComment, removeComment, editComment } = useExplanationComments(review, currentLogin ?? '');
  const sharedReview = useChangesComments({
    enabled: !isLocalUrl(review.prUrl),
    snapshot: submitMember
      ? {
          version: 1,
          url: submitMember.url,
          metadata: submitMember,
          comparisonBase: submitMember.baseSha,
          files: [],
          fetchedAt: 0,
        }
      : undefined,
    activeKey: `explanation:${submitUrl}`,
    inline: [],
    replaceThread: () => {},
    refresh: async (url) => {
      await refreshDiscussion(url).catch(() => {});
    },
    onOpenChanges,
    onSubmitted: (url, event) => {
      const next = {
        ...submissions,
        [url]:
          event === 'APPROVE'
            ? 'Approval submitted'
            : event === 'REQUEST_CHANGES'
              ? 'Changes requested'
              : 'Comments submitted',
      };
      setSubmissions(next);
      try {
        localStorage.setItem(submissionKey, JSON.stringify(next));
      } catch {
        // GitHub already accepted this review. A local marker cannot turn it into a failed submission.
      }
    },
  });
  useDockReview(active && review.snapshot?.subject.kind === 'stack', sharedReview.header);
  const resumeChat = () => {
    if (!chatRequested) setCurrentSlide(readingSection.current || 1);
    setExploreOpen(false);
    openChat();
  };
  const questionId = useSessionDraftId(topicQuestionKey(topicKey(currentSlide)));
  useDockAction('chat', active && review.slides.length > 0, resumeChat, { draftId: chatRequested ? questionId : undefined });
  useEffect(() => {
    if (showSubmitDialog) {
      sharedReview.openReview();
      setShowSubmitDialog(false);
    }
  }, [showSubmitDialog, submitUrl]);
  const chatContextTokens = pickedContextTokens ?? rememberedChatContextBudget(prefs ?? initialPreferences);
  const slideChat = useSlideChat(review, chatModel.provider, chatModel.model, prefs?.effort, chatContextTokens);
  const gitFileUrlBase = useMemo(
    () => (review.snapshot?.subject.kind === 'stack' ? undefined : buildFileUrlBase(review.prUrl, review.headSha)),
    [review.prUrl, review.headSha]
  );
  const excludedFilesSet = useMemo(() => new Set(review.excludedFiles ?? []), [review.excludedFiles]);
  // The topic chat's citations resolve to the PR's files, preview the explanation's hunks, and open in Changes.
  const chatCitations = useMemo<ChatCitationSource>(() => {
    const files = new Set<string>(review.changedFiles?.map((file) => file.filename) ?? []);
    for (const slide of review.slides) for (const hunk of slide.diffHunks) files.add(hunk.filePath);
    let lines: Map<string, Map<number, string>> | undefined;
    // A line citation must fit an added file's length, or the new-side ranges of the topics' hunks.
    const added = new Map(
      (review.changedFiles ?? []).filter((f) => f.status === 'added').map((f) => [f.filename, f.additions])
    );
    const ranges = new Map<string, [number, number][]>();
    for (const slide of review.slides)
      for (const hunk of slide.diffHunks) {
        const range = hunkNewRange(hunk.hunkHeader);
        if (range) ranges.set(hunk.filePath, [...(ranges.get(hunk.filePath) ?? []), range]);
      }
    return {
      files: [...files],
      bounds: (path) => ({ max: added.get(path) || undefined, ranges: ranges.get(path) }),
      preview: (path, startLine, endLine) => {
        if (!lines) {
          lines = new Map();
          for (const slide of review.slides)
            for (const hunk of slide.diffHunks) {
              const file = lines.get(hunk.filePath) ?? new Map<number, string>();
              for (const [n, text] of hunkNewLines(hunk.hunkHeader, hunk.content)) file.set(n, text);
              lines.set(hunk.filePath, file);
            }
        }
        const file = lines.get(path);
        const shown: string[] = [];
        for (let n = startLine; n <= endLine; n++) {
          const text = file?.get(n);
          if (text === undefined) return shown.length ? shown.join('\n') : undefined;
          shown.push(text);
        }
        return shown.join('\n');
      },
      open: onOpenChangesFile
        ? (target) =>
            onOpenChangesFile({
              url: review.prUrl,
              headSha: review.headSha,
              path: target.path,
              line: target.startLine,
              endLine: target.endLine,
              side: 'after',
            })
        : undefined,
    };
  }, [review.changedFiles, review.slides, review.prUrl, review.headSha, onOpenChangesFile]);

  // Build a filename → FileMetadata lookup for diff file headers.
  // Only populated for reviews generated after the metadata feature
  // was added; older reviews from disk won't have changedFiles.
  const fileMetadataMap = useMemo(() => {
    const map = new Map<string, import('../../lib/types').FileMetadata>();
    for (const fm of review.changedFiles ?? []) {
      map.set(fm.filename, fm);
    }
    return map;
  }, [review.changedFiles]);

  useEffect(() => {
    if (!initialPreferences) return;
    setPrefs(initialPreferences);
    setChatModel(rememberedChatModel(initialPreferences, 'topic'));
    setDiffLayout(initialPreferences.diffLayout);
  }, [initialPreferences]);
  const previousCodeTheme = useRef(initialPreferences?.codeTheme);
  useEffect(() => {
    let cancelled = false;
    const writesAtLoad = preferenceWrites.current;
    void window.electronAPI
      .loadPreferences()
      .then((p) => {
        // Parent preferences seed an instant render, but may predate changes saved
        // in a previous review. Do not let this refresh overwrite a newer edit.
        if (cancelled || writesAtLoad !== preferenceWrites.current) return;
        if (previousCodeTheme.current && previousCodeTheme.current !== p.codeTheme) {
          void window.electronAPI.reRenderHunks(review).then(updated => {
            if (!cancelled) setReview(updated);
          }).catch(() => toast.add({ type: 'error', title: 'Could not refresh code colors' }));
        }
        previousCodeTheme.current = p.codeTheme;
        setPrefs(p);
        setChatModel(rememberedChatModel(p, 'topic'));
        setDiffLayout(p.diffLayout);
      })
      .catch(() => {
        if (!cancelled)
          toast.add({
            title: 'Could not load review settings',
            description: 'Open Settings to check your saved preferences.',
          });
      });
    return () => {
      cancelled = true;
    };
  }, [initialPreferences]);

  useEffect(() => {
    let cancelled = false;
    void window.electronAPI
      .getAuthState()
      .then((state) => {
        if (!cancelled) setCurrentLogin(state.login);
      })
      .catch(() => {
        if (!cancelled) setCurrentLogin(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const isLocal = isLocalUrl(review.prUrl);
  const syncMembers = explanationSubject(review).members;
  usePrDiscussions(active && !isLocal ? syncMembers.map((member) => member.url) : []);
  useEffect(() => {
    if (!active || isLocal) return;
    return watchGitHub(
      { kind: 'metadata', priority: 'active', targets: syncMembers.map((member) => ({ url: member.url })) },
      (update) => {
        if (update.kind !== 'metadata') return;
        const shown = syncMembers.find((member) => member.url === update.url);
        if (shown && (shown.headSha !== update.value.headSha || shown.baseSha !== update.value.baseSha))
          setFreshness({
            status: 'stale',
            aheadBy: 0,
            commits: [],
            reason: 'New commits are available. This explanation still shows its saved revision.',
          });
      }
    );
  }, [active, isLocal, review.reviewId]);
  // Any read in main that sees a new head for one of these PRs, also while this tab is in the background (#339).
  useEffect(() => {
    if (isLocal) return;
    // Test fixtures can stub unknown bridge methods with a Promise; only a function is a valid effect cleanup.
    const stop = window.electronAPI.onPrHeadChanged?.((change) => {
      const shown = syncMembers.find((member) => member.url === change.url);
      if (shown && shown.headSha !== change.to)
        setFreshness({
          status: 'stale',
          aheadBy: 0,
          commits: [],
          reason: 'New commits are available. This explanation still shows its saved revision.',
        });
    });
    return typeof stop === 'function' ? stop : undefined;
  }, [isLocal, review.reviewId]);
  useEffect(() => {
    void writeReviewState(explanationPositionKey(positionId, 'inspected'), currentSlide).catch(() => {});
  }, [positionId, currentSlide]);
  useEffect(() => {
    if (chatRequested || exploreOpen) {
      if (!focusBeforeTool.current) focusBeforeTool.current = document.activeElement as HTMLElement;
    } else {
      focusBeforeTool.current?.focus({ preventScroll: true });
      focusBeforeTool.current = null;
    }
  }, [chatRequested, exploreOpen]);

  useEffect(() => {
    // Local reviews have no remote PR to poll or describe — skip both calls.
    if (isLocal || embedded) return;
    let cancelled = false;
    void (
      review.snapshot
        ? window.electronAPI.workbenchFreshness(review.snapshot)
        : Promise.resolve({
            status: 'unknown',
            reason: 'This saved review predates revision tracking. Regenerate it to check all dependencies.',
          } as FreshnessResult)
    )
      .then((result) => {
        if (!cancelled) setFreshness(result);
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setFreshness({ status: 'unknown', reason: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [review.prUrl, review.headSha, isLocal]);

  // `user`: the reader's key or button; a command destination is the app's own jump.
  const handleJumpTo = useCallback(
    (n: number, user = true) => {
      const section = Math.max(0, Math.min(review.slides.length, n));
      reader.current?.navigate(section, { user });
    },
    [review.slides.length]
  );
  const handlePrev = useCallback(() => handleJumpTo(readingSection.current - 1), [handleJumpTo]);
  const handleNext = useCallback(() => handleJumpTo(readingSection.current + 1), [handleJumpTo]);
  // A whole section marked viewed (lib/section-viewed.ts): its Section viewed checkbox, Viewed & next section, and V.
  // Each goes through the files' own Viewed marks (and parts), so the count, Changes and GitHub follow.
  const sectionFileLists = useMemo(() => review.slides.map(sectionFiles), [review.slides]);
  const latestViewedParts = useRef(viewedParts);
  latestViewedParts.current = viewedParts;
  // What each V, Viewed & next section or a block's Viewed & next did, newest last, for Shift+V to take back; with the
  // block it marked, to go back to. A new revision starts over.
  const sectionTicks = useRef<(SectionChange & { block?: ReadingBlock })[]>([]);
  useEffect(() => {
    sectionTicks.current = [];
  }, [positionId]);
  const changeSectionViewed = useCallback(
    (section: number, next: boolean) => {
      const files = sectionFileLists.at(section - 1);
      if (files?.length) latestViewedParts.current.changeSection(files, section, next);
    },
    [sectionFileLists]
  );
  const sectionViewedNext = useCallback(
    (section: number) => {
      const files = sectionFileLists.at(section - 1);
      if (!files) return;
      if (files.length) {
        const change = latestViewedParts.current.changeSection(files, section, true);
        if (sectionChanged(change)) sectionTicks.current.push(change);
      }
      if (section < review.slides.length) handleJumpTo(section + 1);
    },
    [sectionFileLists, review.slides.length, handleJumpTo]
  );
  // Viewed & next on a file block (lib/explanation-viewed-next.ts): its part marked, then on to the next unread block
  // in reading order, only ever forward. With none after it, it stays, and the block says what is left: earlier unread
  // parts, with Go to first, or that all is read.
  const blocks = useMemo(() => readingBlocks(review.slides), [review.slides]);
  const [viewedEnd, setViewedEnd] = useState<ReadingBlock>();
  useEffect(() => setViewedEnd(undefined), [positionId]);
  const fileViewedNext = useCallback(
    (section: number, filePath: string, run: number) => {
      const from = { section, filePath, run };
      // Until it is known to move on, the block's header stays where it is as the block folds (lib/diff-layout.ts).
      const sectionElement = reviewRoot.current?.querySelector(`[data-explanation-section="${section}"]`);
      const header =
        sectionElement && findBlockElement(sectionElement, from)?.querySelector<HTMLElement>(':scope > .changes-file-header');
      const stopKeeping = header ? keepInPlace(header) : undefined;
      const { change, next } = latestViewedParts.current.viewedNext(blocks, from);
      if (sectionChanged(change)) sectionTicks.current.push({ ...change, block: from });
      if (next.block) {
        stopKeeping?.();
        setViewedEnd(undefined);
        reader.current?.navigateToBlock(next.block.section, next.block, { user: true });
        return;
      }
      setViewedEnd(from);
    },
    [blocks]
  );
  // The end state, read now: earlier unread parts, and code no section shows, which is finished in Changes (said, so
  // "all read" does not read as done). Gone once something after the block is unread again.
  const endNext = viewedEnd && viewedParts.nextFrom(blocks, viewedEnd);
  const endNote = [...(viewedParts.parts?.entries() ?? [])].some(([path, file]) => file.outside && !viewedFiles.has(path))
    ? 'Some code is left out of the explanation: finish it in Changes.'
    : undefined;
  const goFirstUnread = useCallback(() => {
    setViewedEnd(undefined);
    const first = latestViewedParts.current.firstUnread(blocks);
    if (first) reader.current?.navigateToBlock(first.section, first, { user: true });
  }, [blocks]);
  useReviewBreadcrumbs('explanation', []);
  function inspectCode(section: number, filePath?: string, line?: number, side?: DiffSide) {
    setCurrentSlide(section);
    setExploreOpen(false);
    reader.current?.showCode(section, filePath ? { filePath, line } : undefined);
    if (!filePath) return;
    setCodeTarget({ section, filePath, line, side, nonce: Date.now() });
  }
  const [codeTarget, setCodeTarget] = useState<{ section: number; filePath: string; line?: number; side?: DiffSide; nonce: number }>();
  // A symbol link in the explanation's text (components/SymbolLink.tsx) goes to the section that shows the symbol, the
  // one being read when it is one of them (lib/symbol-link-sections.ts); with none, or for an explanation of another
  // head, the outer scope opens it in Changes. Its comments and chat keep the outer scope: they open Changes.
  const outerSymbolLinks = useContext(SymbolLinkContext);
  const openSymbolHere = (target: SymbolLinkTarget) => {
    if (isLocal && localCodeChanged !== false) {
      noteSymbolRoute({ id: target.id, to: 'changes', why: 'local files changed since the explanation' });
      return false;
    }
    const found = explanationSection(review, target, readingSection.current || undefined);
    noteSymbolRoute(
      found
        ? { id: target.id, to: 'section', section: found.section, line: found.line }
        : { id: target.id, to: 'changes', why: `no section shows it at head ${target.headSha} (explanation ${review.headSha ?? 'none'})` }
    );
    if (!found) return false;
    inspectCode(found.section, found.filePath, found.line, target.side === 'before' ? 'LEFT' : 'RIGHT');
    return true;
  };
  // ⌘-click on a name in a section's diff (components/DiffSymbolLinks.tsx) goes as the explanation's text does: to the
  // section that shows the symbol, else to Changes. The code column's comments and chat keep the outer scope.
  const openSymbolHereRef = useRef(openSymbolHere);
  openSymbolHereRef.current = openSymbolHere;
  // A row's file is the topic's path: a stack's names its member first (sourceForPath). The diff shows the member's
  // head, or the explanation's; a local explanation's lines are only the worktree's when no file changed since.
  const codeMoved = isLocal && localCodeChanged !== false;
  const diffSymbolLinks = useMemo<DiffSymbolScope | undefined>(
    () =>
      outerSymbolLinks && !codeMoved
        ? {
            resolver: outerSymbolLinks.resolver,
            open: (target) => {
              if (!openSymbolHereRef.current(target)) outerSymbolLinks.open(target);
            },
            place: (row) => {
              if (!row.path) return undefined;
              const place = explanationDiffPlace(review, row.path);
              return place && { ...row, ...place };
            },
          }
        : undefined,
    [outerSymbolLinks, codeMoved, review]
  );
  const inspectedTarget = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!active || !codeTarget || inspectedTarget.current === codeTarget.nonce) return;
    let stopFollowing: (() => void) | undefined;
    let tries = 0;
    const timer = setInterval(() => {
      // A section can show a file in more than one block (lib/slide-file-groups.ts): the one that holds the line.
      const section = activeWorkspaceRoot().querySelector(`[data-explanation-section="${codeTarget.section}"]`);
      const file = section && findReviewBlock(section, codeTarget.filePath, { line: codeTarget.line, side: codeTarget.side });
      if (file) {
        const collapsed = file.querySelector<HTMLButtonElement>(COLLAPSED_BLOCK);
        if (collapsed) {
          collapsed.click();
          return;
        }
        const target = codeTarget.line ? findReviewLine(file, codeTarget.filePath, codeTarget.line, codeTarget.side) : file;
        // A line inside a quiet change (#396): open it, and look again next time.
        if (!target && codeTarget.line && openReviewLine(file, codeTarget.filePath, codeTarget.line, codeTarget.side)) return;
        if (target) {
          inspectedTarget.current = codeTarget.nonce;
          revealReaderTarget(file, target);
          if (codeTarget.line)
            stopFollowing = followReaderLine(file, codeTarget.filePath, codeTarget.line, codeTarget.side);
          // A line gets the same "here" as a jump in Changes (lib/diff-here.ts); a whole file, a brief wash.
          if (target.matches('[data-line]')) markHere([target]);
          else {
            target.classList.remove('check-highlight');
            void target.offsetWidth;
            target.classList.add('check-highlight');
          }
          target.tabIndex = -1;
          target.focus({ preventScroll: true });
          clearInterval(timer);
        }
      }
      if (++tries > 40) {
        clearInterval(timer);
        // A line that never showed (a jump from a gap, #563): land on its block.
        if (file && codeTarget.line && inspectedTarget.current !== codeTarget.nonce) {
          inspectedTarget.current = codeTarget.nonce;
          revealReaderTarget(file, file);
          file.tabIndex = -1;
          file.focus({ preventScroll: true });
        }
      }
    }, 50);
    return () => {
      clearInterval(timer);
      stopFollowing?.();
    };
  }, [codeTarget, active]);
  const commentCallbacks = useMemo(
    () => ({ onAddComment: addComment, onRemoveComment: removeComment, onEditComment: editComment }),
    [addComment, removeComment, editComment]
  );

  const savePreferencePatch = useCallback((patch: Partial<Preferences>) => {
    pendingPreferences.current = { ...pendingPreferences.current, ...patch };
    setPrefs((current) => (current ? { ...current, ...patch } : current));
    preferenceWrites.current = preferenceWrites.current
      .then(async () => {
        const saving = { ...pendingPreferences.current };
        if (!Object.keys(saving).length) return;
        const current = await window.electronAPI.loadPreferences();
        await window.electronAPI.savePreferences({ ...current, ...saving });
        const remaining = { ...pendingPreferences.current };
        for (const key of Object.keys(saving) as (keyof Preferences)[])
          if (remaining[key] === saving[key]) Reflect.deleteProperty(remaining, key);
        pendingPreferences.current = remaining;
        setPreferenceError('');
      })
      .catch(() => setPreferenceError('Could not save your diff settings. Your choices still apply in this view.'));
  }, []);

  const handleDiffLayoutChange = useCallback(
    (layout: Preferences['diffLayout']) => {
      publishDiffLayout(layout);
      setDiffLayout(layout);
      savePreferencePatch({ diffLayout: layout });
    },
    [savePreferencePatch]
  );

  const handleDiffAppearanceChange = useCallback(
    (value: DiffAppearance) => {
      savePreferencePatch({ diffAppearance: value });
    },
    [savePreferencePatch]
  );

  const handleShowInlineExplanationsChange = useCallback(
    (show: boolean) => {
      const draft = reviewRoot.current?.querySelector<HTMLTextAreaElement>(
        '.explanation-document .review-code textarea'
      );
      if (draft) {
        draft.scrollIntoView({ block: 'center' });
        draft.focus({ preventScroll: true });
        setInlineExplanationNotice('Finish or cancel your comment before changing inline explanations.');
        return;
      }
      setInlineExplanationNotice('');
      savePreferencePatch({ showInlineExplanations: show });
    },
    [savePreferencePatch]
  );

  // Build the keyboard shortcut map. The hook handles input
  // suppression, modifier signatures, and two-key sequences.
  // Declared after handleDiffLayoutChange so the closures land
  // on a defined function rather than the temporal dead zone.
  const shortcutMap = useMemo<ShortcutMap>(() => {
    const map: ShortcutMap = {
      // Navigation — both arrows and vim
      ArrowLeft: () => handlePrev(),
      ArrowRight: () => handleNext(),
      j: () => handleNext(),
      k: () => handlePrev(),
      // Sequences and bookends
      'g g': () => handleJumpTo(0),
      G: () => handleJumpTo(review.slides.length),
      // Diff layout keys (d, u, s) work in every diff view; see use-diff-layout-shortcuts.
      // Global
      'cmd+k': () => (commandCenter ? commandCenter.open() : setPaletteOpen(true)),
      'ctrl+k': () => (commandCenter ? commandCenter.open() : setPaletteOpen(true)),
      '?': () => setShortcutsOpen((v) => !v),
    };
    // Numeric jump 1–9 → slide N (chapter, not overview)
    for (let n = 1; n <= 9; n++) {
      map[String(n)] = () => handleJumpTo(n);
    }
    return map;
  }, [handlePrev, handleNext, handleJumpTo, review.slides.length]);

  useKeyboardShortcuts(shortcutMap, { enabled: active && !exploreOpen });
  useDiffLayoutTarget(reviewRoot, handleDiffLayoutChange);
  useKeyboardShortcuts(
    {
      c: () => {
        const focusedSection = document.activeElement?.closest<HTMLElement>('[data-explanation-section]');
        setCurrentSlide(Number(focusedSection?.dataset.explanationSection) || readingSection.current || 1);
        openChat();
      },
    },
    {
      enabled: active && !exploreOpen && review.slides.length > 0,
      capture: true,
    }
  );

  // "Changes since your review" (lib/since-review.ts): n goes to the next changed section after the one being read,
  // Shift+N to the one before, as the card's rows do.
  const reviewChanged = useMemo(() => sinceReview?.sections.map((one) => one.index) ?? [], [sinceReview?.sections]);
  const stepChanged = (direction: 1 | -1) => (event: KeyboardEvent) => {
    if (event.repeat) return;
    const at = readingSection.current;
    const target = direction === 1 ? reviewChanged.find((index) => index > at) : [...reviewChanged].reverse().find((index) => index < at);
    if (target === undefined) return false;
    handleJumpTo(target);
  };
  useKeyboardShortcuts({ n: stepChanged(1), N: stepChanged(-1) }, { enabled: active && !exploreOpen && reviewChanged.length > 0 });

  // V marks the section being read viewed and goes to the next; Shift+V takes the last one back, as in Changes.
  const markReadSection = () => {
    // The section being read, not one that kept focus after a scroll (lib/section-viewed.ts).
    const focused = document.activeElement?.closest<HTMLElement>('[data-explanation-section]');
    const container = focused?.closest<HTMLElement>('.explanation-document');
    let focusedSection: { section: number; visible: boolean } | undefined;
    if (focused && container) {
      const box = focused.getBoundingClientRect();
      const view = container.getBoundingClientRect();
      focusedSection = {
        section: Number(focused.dataset.explanationSection) || 0,
        visible: box.bottom > view.top && box.top < view.bottom,
      };
    }
    const atEnd = !!container && container.scrollTop + container.clientHeight >= container.scrollHeight - 2;
    const section = sectionForViewedKey(readingSection.current, focusedSection, atEnd);
    if (section < 1) return false;
    // Focus in a file block on screen, as a block's Viewed & next leaves it: V goes on from that block, as in Changes.
    const button = container ? focusedViewedNext(document.activeElement, container) : undefined;
    if (button) button.click();
    else sectionViewedNext(section);
  };
  useKeyboardShortcuts(
    {
      v: (event) => (event.repeat ? undefined : markReadSection()),
      V: (event) => {
        if (event.repeat) return;
        // Caps Lock's V without Shift is V.
        if (!event.shiftKey) return markReadSection();
        const change = sectionTicks.current.pop();
        if (!change) return false;
        // Its files changed by hand since: taking it back would undo that too, so it is dropped instead.
        if (!latestViewedParts.current.revertSection(change)) return;
        if (change.block) reader.current?.navigateToBlock(change.section, change.block, { user: true });
        else handleJumpTo(change.section);
      },
    },
    // A Viewed or Section viewed checkbox keeps focus after a click; V still works there (never in text fields).
    { enabled: active && !exploreOpen && review.slides.length > 0, checkboxes: true }
  );

  const appliedSlide = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (initialSlideId && initialSlideId !== 'overview' && appliedSlide.current !== initialSlideId) {
      appliedSlide.current = initialSlideId;
      const index = review.slides.findIndex((s) => s.id === initialSlideId);
      if (index >= 0) reader.current?.navigate(index + 1);
    }
  }, [initialSlideId]);

  // "Regenerate with different settings…" (lib/explanation-regenerate.ts): the setup on this explanation's own settings.
  // Its ⋯ menu, the command palette and ⌘⇧G open it; the new version keeps this one selectable.
  const canRegenerate = !isLocal && !review.draft && !regenerating && !!review.reviewId;
  const reReview = useRef(onReReview);
  reReview.current = onReReview;
  // Blocked (a PR over GitHub's file limit): the entries stay, disabled, and say why.
  const regenerateWithSettings = useCallback(() => {
    if (regenerateBlocked) toast.add({ title: 'Can’t regenerate this explanation', description: regenerateBlocked });
    else reReview.current(review.prUrl, review.reviewId, 'settings');
  }, [review.prUrl, review.reviewId, regenerateBlocked]);
  useEffect(() => {
    if (!active || !canRegenerate) return;
    const listener = (event: KeyboardEvent) => {
      if (!regenerateShortcutFires(event, isMac())) return;
      event.preventDefault();
      regenerateWithSettings();
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [active, canRegenerate, regenerateWithSettings]);

  // Build the command palette commands. The slide jump entries
  // are generated dynamically from the review so they read like a
  // table of contents inside the palette.
  const paletteCommands = useMemo<Command[]>(() => {
    const commands: Command[] = [];

    commands.push({
      id: 'overview',
      icon: workspaceSections.summary.icon,
      label: 'Jump to overview',
      hint: 'g g',
      group: 'Reading',
      keywords: 'home start beginning',
      perform: () => handleJumpTo(0),
    });

    review.slides.forEach((slide, idx) => {
      const num = (idx + 1).toString().padStart(2, '0');
      commands.push({
        id: `slide-${slide.id}`,
        icon: workspaceSections.explanation.icon,
        label: `${num}  ${slide.title}`,
        group: 'Reading',
        keywords: slide.title,
        perform: () => handleJumpTo(idx + 1),
      });
    });

    if (currentSlide > 0) {
      commands.push(
        {
          id: 'diff-layout',
          icon: workspaceSections.changes.icon,
          label: 'Switch between split and unified diff',
          hint: DIFF_LAYOUT_KEYS.toggle,
          group: 'Reviewing',
          keywords: 'toggle diff layout split unified side by side inline',
          perform: () => handleDiffLayoutChange(diffLayout === 'split' ? 'unified' : 'split'),
        },
        {
          id: 'unified',
          icon: workspaceSections.changes.icon,
          label: 'Switch to unified diff',
          hint: DIFF_LAYOUT_KEYS.unified,
          group: 'Reviewing',
          keywords: 'diff layout combine',
          perform: () => handleDiffLayoutChange('unified'),
        },
        {
          id: 'split',
          icon: workspaceSections.changes.icon,
          label: 'Switch to split diff',
          hint: DIFF_LAYOUT_KEYS.split,
          group: 'Reviewing',
          keywords: 'diff layout side by side',
          perform: () => handleDiffLayoutChange('split'),
        },
        {
          id: 'chat',
          icon: workbenchIcons.chat,
          label: 'Ask about this topic',
          hint: 'c',
          group: 'Reviewing',
          keywords: 'chat question follow up',
          perform: openChat,
        }
      );
    }

    if (canRegenerate)
      commands.push({
        id: 'regenerate-settings',
        icon: Bot,
        label: REGENERATE_LABEL,
        hint: regenerateBlocked ?? regenerateShortcutLabel(isMac()),
        group: 'Reviewing',
        keywords: 'regenerate explanation settings shape model style diagrams files noise version again',
        perform: regenerateWithSettings,
      });
    commands.push(
      {
        id: 'submit',
        icon: workbenchIcons.review,
        label: comments.length > 0 ? `Submit to GitHub (${comments.length} comments)` : 'Submit to GitHub',
        group: 'Reviewing',
        keywords: 'send post approve',
        perform: () => setShowSubmitDialog(true),
      },
      {
        id: 'shortcuts',
        icon: workbenchIcons.help,
        label: 'Show keyboard shortcuts',
        hint: '?',
        group: 'Anywhere',
        keywords: 'help cheatsheet keys',
        perform: () => setShortcutsOpen(true),
      },
      {
        id: 'settings',
        icon: workbenchIcons.settings,
        label: 'Open settings',
        group: 'Anywhere',
        keywords: 'preferences config theme font',
        perform: openSettings,
      },
      {
        id: 'back',
        icon: ArrowLeft,
        label: 'Back to home',
        group: 'Anywhere',
        keywords: 'exit close leave',
        perform: () => onBack(),
      }
    );

    return commands;
  }, [review.slides, currentSlide, comments.length, handleJumpTo, handleDiffLayoutChange, diffLayout, onBack, openChat, canRegenerate, regenerateWithSettings, regenerateBlocked]);

  useEffect(() => {
    if (review.reviewId && currentLogin)
      rememberCommandDestination(
        currentLogin,
        currentSlide ? `topic:${review.reviewId}:${review.slides[currentSlide - 1]?.id}` : `summary:${review.reviewId}`
      );
  }, [review.reviewId, currentSlide, currentLogin]);
  useCommandScope(
    'review',
    active
      ? [
          ...paletteCommands
            // The app registers diff layout commands for every diff view.
            .filter((c) => ['chat', 'submit'].includes(c.id))
            .map((c) => ({ ...c, id: `review:${c.id}` })),
          ...(currentSlide > 0
            ? [
                {
                  id: 'review:explore',
                  icon: workbenchIcons.diagram,
                  label: review.slides[currentSlide - 1]?.explainer
                    ? 'Open interactive explanation'
                    : 'Create interactive explanation',
                  group: 'Current topic · tracked in Activity',
                  perform: openExplainer,
                },
              ]
            : []),
          ...paletteCommands
            .filter((c) => !['chat', 'submit', 'unified', 'split'].includes(c.id))
            .map((c) => ({ ...c, id: `review:${c.id}` })),
        ]
      : []
  );
  useEffect(() => {
    const target = commandDestination?.destination;
    if (!active || !target || target.reviewId !== review.reviewId || consumedCommand === commandDestination.nonce)
      return;
    setConsumedCommand(commandDestination.nonce);
    // A partial update can start at slide-8, but its first new topic is still first in the draft.
    const match = target.slideId ? review.slides.findIndex((s) => s.id === target.slideId) : -1;
    const index = target.slideId === 'overview' ? 0 : match >= 0 ? match + 1 : undefined;
    if (index !== undefined) {
      setCurrentSlide(Math.max(1, index));
      handleJumpTo(index, false);
    }
    if (target.slideId || target.filePath || target.explore !== undefined) {
      setExploreOpen(!!target.explore);
      setChatOpen(false);
    }
    if (!target.filePath) return;
    const matchedSection =
      index || review.slides.findIndex((s) => s.diffHunks.some((h) => h.filePath === target.filePath)) + 1;
    reader.current?.showCode(matchedSection || 1);
    const filePath = target.filePath;
    let tries = 0;
    const timer = setInterval(() => {
      const section = activeWorkspaceRoot().querySelector(`[data-explanation-section="${matchedSection || 1}"]`);
      const file =
        section && findReviewBlock(section, filePath, { line: target.line, side: target.side, threadId: target.threadId });
      if (file) {
        const collapsed = file.querySelector<HTMLButtonElement>(COLLAPSED_BLOCK);
        if (collapsed) {
          collapsed.click();
          return;
        }
        let match: HTMLElement | null = target.line ? findReviewLine(file, filePath, target.line, target.side) : file;
        if (target.threadId) {
          const thread = file.querySelector<HTMLDetailsElement>(`[data-thread-id="${CSS.escape(target.threadId)}"]`);
          if (thread) {
            thread.open = true;
            match = thread;
          }
        }
        if (!match && target.line && openReviewLine(file, filePath, target.line, target.side)) return;
        if (!match && ++tries < 30) return;
        match ??= file;
        activeWorkspaceRoot().querySelectorAll('.search-arrival').forEach((el) => el.classList.remove('search-arrival'));
        match.scrollIntoView({ block: 'center' });
        match.classList.add('search-arrival');
        match.tabIndex = -1;
        match.focus({ preventScroll: true });
        clearInterval(timer);
      } else if (++tries > 50) clearInterval(timer);
    }, 60);
    return () => clearInterval(timer);
  }, [commandDestination, review.reviewId, active]);

  if (review.slides.length === 0) {
    return (
      <div className="explanation-empty explanation-no-topics">
        <h2>No explanation sections were generated</h2>
        {review.summary.trim() && (
          <FindingScope review={review}>
            <Markdown className="reading-prose">{explanationMarkdown(review.summary, review)}</Markdown>
          </FindingScope>
        )}
        <p>
          {onOpenChanges
            ? 'Try generating again, or inspect the files in Changes.'
            : 'Try generating again to create explanation sections.'}
        </p>
        <div className="explanation-empty-actions">
          <Button disabled={regenerating} onClick={() => onReReview(review.prUrl, review.reviewId)}>
            {regenerating ? 'Generating…' : 'Generate again'}
          </Button>
          {onOpenChanges && (
            <Button variant="outline" onClick={onOpenChanges}>
              Open Changes
            </Button>
          )}
          {!embedded && (
            <Button variant="ghost" onClick={onBack}>
              Back to review queue
            </Button>
          )}
        </div>
      </div>
    );
  }

  const inspected = Math.min(review.slides.length, Math.max(1, currentSlide));
  const inspectedSlide = review.slides[inspected - 1];
  // Values each section takes keep their identity between renders, so the sections (memoized) render only when they change.
  const slideViewedParts = useMemo(
    () =>
      viewedParts.parts
        ? { checkbox: viewedParts.checkbox, partSeen: viewedParts.partSeen, onChange: viewedParts.change }
        : undefined,
    [viewedParts.parts, viewedParts.checkbox, viewedParts.partSeen, viewedParts.change]
  );
  const suggestionChat = useMemo(
    () =>
      isLocal
        ? undefined
        : { provider: chatModel.provider, model: chatModel.model, effort: prefs?.effort, contextTokens: chatContextTokens },
    [isLocal, chatModel.provider, chatModel.model, prefs?.effort, chatContextTokens]
  );
  const sharedSlideProps = {
    review,
    showDiffControls: false,
    viewedFiles,
    onFileViewedChange: setFileViewed,
    viewedParts: slideViewedParts,
    showReviewSuggestions: prefs?.reviewSuggestions !== false,
    showInlineExplanations: prefs?.showInlineExplanations !== false,
    onShowInlineExplanationsChange: handleShowInlineExplanationsChange,
    totalSlides: review.slides.length,
    prUrl: review.prUrl,
    checkedChecks,
    onToggleCheck: toggleCheck,
    pendingComments: comments,
    // Local work has no PR to comment on, and line notes come later (docs/local-work.md, item 9).
    commentCallbacks: isWorktreeUrl(review.prUrl) ? undefined : commentCallbacks,
    diffLayout,
    diffAppearance,
    onDiffAppearanceChange: handleDiffAppearanceChange,
    onDiffLayoutChange: handleDiffLayoutChange,
    fileMetadataMap,
    gitFileUrlBase,
    excludedFiles: excludedFilesSet,
    onOpenSection: (section: number, filePath: string, line?: number) => inspectCode(section, filePath, line),
    onOpenChangesFile,
    onFileViewedNext: fileViewedNext,
  };
  // Write Brief (components/ExplanationBrief.tsx): the Brief pass alone on this saved explanation. Main saves the result
  // into it, Brief or reason, and this explanation loads again: an older version too, which `briefAt` does not follow.
  const briefReviewId = review.draft ? undefined : review.reviewId;
  const writeBrief = useMemo(
    () =>
      briefReviewId
        ? async () => {
            const outcome = await window.electronAPI.writeExplanationBrief(briefReviewId);
            if (outcome.status === 'written' || outcome.status === 'unavailable') await onExplanationSaved?.(briefReviewId);
            return outcome;
          }
        : undefined,
    [briefReviewId, onExplanationSaved]
  );
  const cancelBrief = useMemo(
    () => (briefReviewId ? () => void window.electronAPI.cancelExplanationBrief(briefReviewId) : undefined),
    [briefReviewId]
  );
  // Export as HTML (components/ExplanationExportDialog.tsx). The snapshot's builder and renderers load when it opens.
  const exportActions = useMemo<ExplanationExportActions>(
    () => ({
      build: async (code) => {
        const [{ buildExplanationSnapshot }, { appSnapshotRenderers }] = await Promise.all([
          import('../../lib/explanation-snapshot-build'),
          import('../../lib/explanation-snapshot-render'),
        ]);
        // Names link as the tab's do, with its resolver; a local explanation whose files changed since links none.
        const symbols = codeMoved ? undefined : outerSymbolLinks?.resolver;
        // Code-class rule tags from the kinds and overrides Changes reads, as the tab's (lib/hunk-tags-changes.ts).
        const fileRule = (filePath: string) => explanationFileRule(review, filePath, kindOverrides);
        return buildExplanationSnapshot(review, { code, gnosisVersion: 'unknown', appearance: diffAppearance, symbols, fileRule }, appSnapshotRenderers(diffAppearance));
      },
      info: (repos) => window.electronAPI.explanationExportInfo(repos),
      save: (snapshot, options) => window.electronAPI.exportExplanationHtml(snapshot, options),
    }),
    [review, diffAppearance, codeMoved, outerSymbolLinks?.resolver, kindOverrides]
  );
  // Share link (components/ShareLinkDialog.tsx): the same snapshot, encrypted and uploaded by the main process.
  const shareActions = useMemo<ShareLinkActions>(
    () => ({
      build: exportActions.build,
      info: exportActions.info,
      status: () => window.electronAPI.shareStatus(),
      beginSignIn: () => window.electronAPI.shareBeginSignIn(),
      completeSignIn: (id) => window.electronAPI.shareCompleteSignIn(id),
      signInMethod: () => window.electronAPI.shareSignInMethod(),
      beginWebSignIn: () => window.electronAPI.shareBeginWebSignIn(),
      completeWebSignIn: (id) => window.electronAPI.shareCompleteWebSignIn(id),
      cancelSignIn: (id) => window.electronAPI.shareCancelSignIn(id),
      signOut: () => window.electronAPI.shareSignOut(),
      resetSignIn: () => window.electronAPI.shareResetSignIn(),
      postComment: (id, prUrl, options) => window.electronAPI.sharePostComment(id, prUrl, options),
      commentChoice: (repo) => window.electronAPI.shareCommentChoice(repo),
      saveCommentChoice: (repo, on) => window.electronAPI.saveShareCommentChoice(repo, on),
      create: (snapshot, options, repos) => window.electronAPI.shareCreateLink(snapshot, options, repos),
      openExternal: (url) => window.electronAPI.openExternal(url),
      attach: (linkId, prUrl, snapshot, options) => window.electronAPI.shareAttachArtifact(linkId, prUrl, snapshot, options),
      attached: (prUrl) => window.electronAPI.shareAttachedArtifact(prUrl),
    }),
    [exportActions]
  );
  // What a snapshot would hold: the dialog builds again when it changes, not when the actions are new closures.
  const exportVersion = useMemo(
    () =>
      [
        review.generatedAt,
        review.headSha,
        review.overviewDiagrams?.length ?? 0,
        review.slides.map((slide) => `${slide.id}:${slide.diagrams?.length ?? 0}:${slide.draftStatus ?? ''}`).join(','),
        JSON.stringify(diffAppearance),
        // The symbol links an export would hold: a resolver that arrives or changes builds again.
        codeMoved ? '' : (outerSymbolLinks?.resolver.signature ?? ''),
      ].join('|'),
    [review, diffAppearance, codeMoved, outerSymbolLinks?.resolver.signature]
  );
  const canExport = !isLocal && !review.draft && !isWorktreeUrl(review.prUrl);
  // The Share button shows for every GitHub explanation, disabled until it is ready (canExport).
  const canShare = !isLocal && !isWorktreeUrl(review.prUrl);
  const shownVersion = versions?.list.find((version) => version.id === versions.current);
  const stackSlot = useContext(StackReviewSlot);
  const submission = !isLocal && (
    <div className="explanation-submission">
      {sharedReview.controls}
      {review.snapshot?.subject.kind === 'stack' && (
        <div className="review-submit-target">
          <SearchableSelect
            label="PR for review submission"
            triggerLabel={stackSlot ? '' : undefined}
            value={submitUrl}
            onValueChange={setSubmitUrl}
            options={review.snapshot.subject.members.map((m) => ({
              value: m.url, kind: 'pr' as const, pr: m,
              label: `#${m.number} ${m.repo} · ${m.title}${m.merged ? ' (merged)' : ''}`,
            }))}
          />
        </div>
      )}
    </div>
  );
  const readerActions = (
    <div className="review-toolbar">
      <Button
        className="reader-shorter"
        variant="ghost"
        size="sm"
        aria-label="First paragraph only"
        aria-pressed={shorter}
        title={shorter ? 'Show all paragraphs in every topic' : 'Show only the first paragraph of longer topics. Code, links and review checks stay visible.'}
        onClick={() => {
          reader.current?.preservePosition();
          setShorter(!shorter);
        }}
      >
        <TextQuote size={15} aria-hidden="true" /> <span>First paragraph only</span>
      </Button>
      <div className="explanation-diff-controls" role="group" aria-label="Diff display">
        <label className="inline-explanations-toggle">
          <input
            type="checkbox"
            checked={prefs?.showInlineExplanations !== false}
            onChange={(event) => handleShowInlineExplanationsChange(event.target.checked)}
          />
          <span>Inline explanations</span>
        </label>
        <DiffAppearanceMenu
          layout={diffLayout}
          onLayoutChange={handleDiffLayoutChange}
          value={diffAppearance}
          onChange={handleDiffAppearanceChange}
        />
      </div>
      <Button
        variant="outline"
        size="sm"
        className="explanation-ask"
        title="Ask a question (C)"
        onClick={resumeChat}
      >
        <WorkbenchIcon name="chat" /> <span>Ask a question</span>
      </Button>
      {exploreOpen && (
        <button onClick={() => setExploreOpen(false)}>
          <X size={13} />
          Close interactive explanation
        </button>
      )}
      {stackSlot ? createPortal(submission, stackSlot) : submission}
      {versions && shownVersion && (
        <SearchableSelect
          label="Explanation version"
          className="explanation-version-select"
          value={versions.current}
          triggerLabel={`Version ${shownVersion.number} of ${versions.list.length}`}
          onValueChange={versions.onSelect}
          options={versions.list.map((version, i) => ({
            value: version.id,
            label: `Version ${version.number} · ${new Date(version.savedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}${i === 0 ? ' · latest' : ''}`,
          }))}
        />
      )}
      {canShare && (
        // Share link, in plain sight (an outline button named Share: "Review PR" stays the one filled action); the menu
        // keeps "Share link…" too. In a narrow reader the label hides and the icon stays (a container query). A
        // disabled button gets no pointer events, so the reason sits on its wrapper's tooltip.
        <span className="explanation-share" title={canExport ? 'Share an encrypted link to this explanation' : 'Share is available once the explanation is ready'}>
          <Button variant="outline" size="sm" disabled={!canExport} aria-label="Share" data-share-open="" onClick={() => setDelivery({ mode: 'link' })}>
            <Share2 size={14} aria-hidden="true" />
            <span className="explanation-share-label">Share</span>
          </Button>
        </span>
      )}
      {(canExport || canRegenerate) && (
        <EntryActions
          label="Explanation actions"
          triggerTitle="Explanation actions"
          buttonClassName="explanation-menu-trigger"
          groups={[
            ...(canRegenerate
              ? [[{ label: REGENERATE_LABEL, detail: regenerateBlocked, disabled: !!regenerateBlocked, icon: <Bot size={14} />, run: regenerateWithSettings }]]
              : []),
            ...(canExport
              ? [
                  [
                    { label: 'Export as HTML…', icon: <FileDown size={14} />, run: () => setDelivery({ mode: 'file' }) },
                    { label: 'Share link…', icon: <Link2 size={14} />, run: () => setDelivery({ mode: 'link' }) },
                  ],
                ]
              : []),
          ]}
        />
      )}
      {isWorktreeUrl(review.prUrl) && (
        <span
          className="local-comments-off review-local-note"
          title="Local lines aren’t on GitHub, so comments, drafts and reviews are for PRs. Push the branch and open a PR to comment."
        >
          Comments and reviews: PRs only
        </span>
      )}
    </div>
  );
  return (
    <div
      ref={reviewRoot}
      className="workbench-review flex flex-col h-full overflow-hidden"
      data-diff-layout={review.slides.length > 0 ? diffLayout : undefined}
    >
      {!embedded && (
        <WorkspaceMenu
          onHome={() => (onNavigateHome ? onNavigateHome({ kind: 'home', section: 'all' }) : onBack())}
          model={
            prefs
              ? {
                  provider: prefs.provider,
                  model: prefs.model,
                  effort: normalizeEffort(prefs.provider, prefs.model, prefs.effort, prefs.thinking),
                  onChange: (selection) => savePreferencePatch(selection),
                }
              : undefined
          }
          onSearch={() => (commandCenter ? commandCenter.open() : setPaletteOpen(true))}
          onGettingStarted={onNavigateHome && (() => onNavigateHome({ kind: 'home', onboarding: 'setup' }))}
          onWalkthrough={onNavigateHome && (() => onNavigateHome({ kind: 'home', onboarding: 'tour' }))}
          onSettings={openSettings}
          account={{
            login: currentLogin,
            onClick: () =>
              onNavigateHome ? onNavigateHome({ kind: 'home', account: true }) : openSettings(),
          }}
        />
      )}
      {!embedded && (
        <div className="pr-summary-toolbar">
          <div className="pr-summary-toolbar-inner">
            <ReviewBreadcrumbs
              scope="explanation"
              base={[
                { id: 'origin', label: origin?.name ?? 'Review queue', navigate: onBack },
                ...(isLocal
                  ? [
                      {
                        id: 'repository',
                        kind: 'repository' as const,
                        label:
                          review.prUrl.slice(6).split('#')[0].split('/').filter(Boolean).pop() ?? 'Local repository',
                        title: review.prUrl,
                      },
                    ]
                  : []),
                {
                  id: 'review',
                  kind: isLocal ? undefined : review.snapshot?.subject.kind === 'stack' ? 'stack' : 'pr',
                  label: review.prTitle,
                  navigate: () => handleJumpTo(0),
                  pickerLabel: 'Saved review',
                  value: review.reviewId,
                  options: origin?.reviews.map((r) => ({ value: r.id, label: r.title })),
                  select: onSelectReview,
                },
                { id: 'tab', workspaceTab: 'explanation', label: 'Explanation' },
              ]}
            />
          </div>
        </div>
      )}
      {!embedded && <PRSummaryBanner review={review} onOpenSettings={openSettings} />}

      {!embedded && freshness && <StaleBanner freshness={freshness} onReReview={() => onReReview(review.prUrl, review.reviewId, 'update')} />}

      {preferenceError && (
        <div className="changes-notice" role="alert">
          {preferenceError} <button onClick={() => savePreferencePatch({})}>Retry saving diff settings</button>
        </div>
      )}

      {inlineExplanationNotice && (
        <p className="changes-notice" role="status">
          {inlineExplanationNotice}
        </p>
      )}
      {!isLocal && active && sharedReview.panel}

      <div
        className={`review-chat-workspace flex-1 overflow-hidden flex flex-row min-h-0${chatOpen && currentSlide > 0 ? ' chat-open' : ''}`}
      >
        <div className="review-chat-content flex-1 min-w-0 overflow-hidden flex flex-col">
          <SymbolLinkOverride open={openSymbolHere}>
          <ExplanationReader
            ref={reader}
            onCancelCodeJump={() => setCodeTarget(undefined)}
            diffAppearance={diffAppearance}
            active={active}
            review={review}
            inspected={inspected}
            chatOpen={chatOpen}
            actions={readerActions}
            // Off, or not read yet: no Write Brief under the overview.
            writeBriefSetting={prefs ? prefs.writeBrief !== false : false}
            onWriteBrief={writeBrief}
            onCancelBrief={cancelBrief}
            sinceRead={
              sinceRead && {
                ...sinceRead,
                viewedSettled,
                // A section without files has nothing to mark: undefined, it counts once the reader reaches it.
                viewed: sectionFileLists.map((files, i) => {
                  const state = viewedParts.sectionState(files, i + 1);
                  return state === 'empty' ? undefined : state === 'all';
                }),
              }
            }
            sinceReview={sinceReview}
            viewedFiles={viewedFiles}
            onReadingSection={(index) => {
              readingSection.current = index;
              if (!chatRequested && !exploreOpen) setCurrentSlide(index || 1);
            }}
            onOpenChanges={onOpenChanges}
            onOpenChangesFile={onOpenChangesFile}
            onReview={isLocal ? undefined : () => setShowSubmitDialog(true)}
            onChangeShape={review.draft || regenerating ? undefined : () => onReReview(review.prUrl, review.reviewId, 'shape')}
            renderSection={(slide, index) =>
              slide.draftStatus ? (
                <DraftTopic slide={slide} stopped={draftStopped} onShowProgress={onShowDraftProgress} />
              ) : (
              <SlideView
                {...sharedSlideProps}
                presentation="narrative"
                shorter={shorter}
                onAskQuestion={(trigger) => {
                  focusBeforeTool.current = trigger;
                  setCurrentSlide(index);
                  setExploreOpen(false);
                  openChat();
                }}
                slide={slide}
                slideNumber={index}
                sectionViewed={viewedParts.sectionState(sectionFileLists.at(index - 1) ?? [], index)}
                sinceReadBadge={sinceRead && sectionBadge(sinceRead.result, sectionStableId(slide))}
                onSectionViewedChange={changeSectionViewed}
                onSectionViewedNext={sectionViewedNext}
                onInspectCode={(path, line, side) => inspectCode(index, path, line, side)}
                onExplore={review.reviewId && !review.draft ? () => openExplainer(index) : undefined}
              />
              )
            }
            renderCode={(slide, index) =>
              slide.draftStatus ? null : (
              <SymbolLinkContext.Provider value={outerSymbolLinks}>
              <DiffSymbolLinkContext.Provider value={diffSymbolLinks}>
              <SlideView
                {...sharedSlideProps}
                presentation="code"
                slide={slide}
                slideNumber={index}
                viewedEnd={
                  viewedEnd?.section === index && endNext && !endNext.block
                    ? { ...viewedEnd, earlier: endNext.earlier, note: endNote, onGoFirst: goFirstUnread }
                    : undefined
                }
                onAskAboutSelection={(code) => {
                  setCurrentSlide(index);
                  setExploreOpen(false);
                  setChatQuote(index, code);
                  openChat();
                }}
                // Suggest a change… drafts with the topic chat's model (#405); a local review has no PR to suggest on.
                suggestionChat={suggestionChat}
              />
              </DiffSymbolLinkContext.Provider>
              </SymbolLinkContext.Provider>
              )
            }
            tool={
              exploreOpen && review.reviewId && !review.draft ? (
                <ExplainerView
                  key={`${review.reviewId}:${inspectedSlide.id}`}
                  reviewId={review.reviewId}
                  slide={inspectedSlide}
                  onClose={() => setExploreOpen(false)}
                  onShowActivity={onShowActivity}
                  onSaved={(artifact) =>
                    setReview((prev) => ({
                      ...prev,
                      slides: prev.slides.map((s) => (s.id === inspectedSlide.id ? { ...s, explainer: artifact } : s)),
                    }))
                  }
                />
              ) : undefined
            }
          />
          </SymbolLinkOverride>
        </div>
        {chatOpen && currentSlide > 0 && (
          <SlideChatSheet
            embedded
            open={chatOpen}
            focusRequest={chatFocusRequest}
            onOpenChange={(open) => {
              selectPanel?.(open ? 'chat' : null);
              setChatOpen(open);
            }}
            slideId={topicKey(currentSlide)}
            slideTitle={review.slides[currentSlide - 1].title}
            reviewFocus={prefs?.reviewSuggestions === false ? null : review.slides[currentSlide - 1].reviewFocus}
            messages={slideChat.getMessages(currentSlide)}
            isStreaming={slideChat.isStreaming}
            onSend={(text, selection) => void slideChat.send(currentSlide, text, selection)}
            onRetry={(id) => void slideChat.retry(currentSlide, id)}
            onStop={() => slideChat.stop(currentSlide)}
            onOpenTraceStep={
              onOpenChangesFile &&
              ((step) =>
                step.path &&
                onOpenChangesFile({
                  url: review.prUrl,
                  headSha: review.headSha,
                  path: step.path,
                  line: step.startLine,
                  endLine: step.endLine,
                  side: step.side,
                }))
            }
            citations={chatCitations}
            contextBudget={chatContextTokens}
            onContextBudgetChange={(tokens) => {
              setChatContextTokens(tokens);
              void rememberChatContextBudget(tokens).catch(() => {});
            }}
            model={chatModel}
            onModelChange={(choice) => {
              setChatModel(choice);
              void rememberChatModel('topic', choice).catch(() => {});
            }}
            quotedCode={chatQuotes.get(topicKey(currentSlide)) ?? null}
            onQuotedCodeConsumed={() => setChatQuote(currentSlide, null)}
            onQuoteSelection={(code) => setChatQuote(currentSlide, code)}
          />
        )}
      </div>

      <SettingsDialog
        initialSection="review"
        open={active && settingsOpen}
        onOpenChange={setSettingsOpen}
        onThemeChange={async () => {
          const updated = await window.electronAPI.reRenderHunks(review);
          setReview(updated);
        }}
      />

      {canExport && (
        <>
          <ExplanationExportDialog open={active && delivery?.mode === 'file'} onOpenChange={open => { if (!open) setDelivery(undefined); }}
            sessionOpen={active && !!delivery} initialCode={delivery?.code} onSwitch={code => setDelivery({ mode: 'link', code })}
            review={review} version={exportVersion} actions={exportActions} />
          <ShareLinkDialog open={active && delivery?.mode === 'link'} onOpenChange={open => { if (!open) setDelivery(undefined); }}
            sessionOpen={active && !!delivery} initialCode={delivery?.code} onSwitch={code => setDelivery({ mode: 'file', code })}
            review={review} version={exportVersion} actions={shareActions} />
        </>
      )}
      <ShortcutOverlay open={active && shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      {!commandCenter && (
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={paletteCommands} />
      )}
    </div>
  );
}

export function ReviewPage(props: Props) {
  return props.embedded ? (
    <ReviewPageContent {...props} />
  ) : (
    <ReviewBreadcrumbProvider>
      <ReviewPageContent {...props} />
    </ReviewBreadcrumbProvider>
  );
}

/** A topic that is still being written, shown in place so the reader keeps its order. */
function DraftTopic({ slide, stopped, onShowProgress }: { slide: Slide; stopped?: boolean; onShowProgress?: () => void }) {
  return (
    <div className="draft-topic" data-draft-status={slide.draftStatus}>
      <h2 className="draft-topic-title">{slide.title}</h2>
      <p className="draft-topic-status">
        {slide.draftStatus === 'failed' ? (
          // The error itself is shown once, on the topic's row in the progress.
          <>
            {stopped ? 'Generation stopped before this topic was ready.' : 'This topic wasn’t written.'}
            {onShowProgress && (
              <button type="button" onClick={onShowProgress}>
                See progress
              </button>
            )}
          </>
        ) : slide.draftStatus === 'writing'
            ? 'Being written. It appears here when it is ready.'
            : 'Waiting to be written.'}
      </p>
    </div>
  );
}

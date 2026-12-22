import { ViewedProgressBar } from './ViewedProgressBar';
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { ArrowLeft, ArrowUp, ArrowDown, BookOpen, Check, ChevronDown, ChevronRight, ListTree, X } from 'lucide-react';
import { SearchableSelect } from './SearchableSelect';
import { Markdown } from './Markdown';
import { Button } from './ui/button';
import { explanationPositionKey, useExplanationScroll } from '../lib/use-explanation-scroll';
import { useSessionDraft } from '../lib/session-drafts';
import { useBeforeDiffLayoutChange } from '../lib/use-diff-layout';
import { createColumnLayout, type ColumnLayout } from '../lib/explanation-column-layout';
import { estimateCodeColumnHeight } from '../lib/review-gap-hunks';
import { fileBlockRows } from '../lib/review-threads';
import { scrollToMovingTarget } from '../lib/diff-layout';
import { registerSettled } from '../lib/test-settled';
import { holdLandings, NEAR_VIEW, readingSectionPosition, sizeSections } from '../lib/explanation-reading';
import { isResizing, RESIZE_SETTLE_MS } from '../lib/resize-activity';
import { registerDiffHeights } from '../lib/diff-heights';
import { findBlockElement } from '../lib/explanation-viewed-next';
import { reviewLookClosely } from '../lib/hunk-tags-reader';
import { explanationFileRule } from '../lib/hunk-tags-changes';
import { useFileKindOverrides } from '../lib/use-raw-file-filters';
import type { DiffAppearance } from '../lib/review-diff';
import { LookCloselyLine } from './LookCloselyLine';
import type { ReviewGuide, Slide } from '../lib/types';
import { readExplanationShape, shapeLine, singleSection, singleSectionSummary } from '../lib/explanation-shape';
import { normalizeReviewTerms } from '../lib/explanation-terms';
import { ExplanationGlossary, TermContext, type TermSource } from './ExplanationTerm';
import { explanationProvenance, shortSha } from '../lib/explanation-provenance';
import { ExplanationLeftOut, ExplanationOutsideCode } from './ExplanationLeftOut';
import { ExplanationVerificationLine } from './ExplanationVerificationLine';
import { ExplanationOpenPoints } from './ExplanationOpenPoints';
import { FindingContext } from './FindingChip';
import { explanationMarkdown } from '../lib/finding-chips';
import { readSavedFindings } from '../lib/research-findings';
import { ExplanationSplit } from './ExplanationSplit';
import { DiagramStack } from './ExplanationDiagrams';
import { DependencyGraphCard } from './DependencyGraphCard';
import { isLocalUrl } from '../lib/local-url';
import { useReviewDependencyGraph } from '../lib/dependency-graph-cache';
import { useInsertWithoutShift } from './DependencyGraphCard';
import { readExplanationDiagrams, type DiagramLink } from '../lib/explanation-diagrams';
import { explanationTop } from '../lib/explanation-brief';
import { explanationCantTell } from '../lib/explanation-cant-tell';
import { ExplanationCantTell } from './ExplanationCantTell';
import { ExplanationBriefTop, WriteBriefOffer, type WriteBriefOutcome } from './ExplanationBrief';
import type { ChangesFileTarget } from '../src/pages/ReviewPage';
import { SinceReadBadge, SinceReadStrip, type SinceReadView } from './SinceRead';
import { SinceReviewCard, type SinceReviewView } from './SinceReviewCard';
import { sectionReadTracker } from '../lib/since-review';
import { changedSections, REMOVALS_SHOWN, sectionBadge, sectionsNowSeen, unreadTopics } from '../lib/since-read';
import { sectionStableId } from '../lib/section-ids';

interface CodeLink {
  filePath: string;
  line?: number;
}
interface ReadingOrigin extends CodeLink {
  revision: string;
  control: HTMLElement;
  section: HTMLElement;
  offset: number;
  sectionOffset: number;
}

export interface ExplanationReaderHandle {
  /** `user`: the reader asked for it (a key, a button), so reaching a changed section reads it; else the app did. */
  navigate: (section: number, options?: { user?: boolean }) => void;
  preservePosition: () => void;
  /**
   * Goes to a file block in a section (Viewed & next): its top at the top of the view, as a section jump lands, and
   * held there the same way while the code around it renders. Focus moves to the block's Viewed & next button.
   */
  navigateToBlock: (section: number, block: { filePath: string; run: number }, options?: { user?: boolean }) => void;
  showCode: (section?: number, link?: CodeLink) => void;
}
interface Props {
  ref?: Ref<ExplanationReaderHandle>;
  readOnlySample?: boolean;
  /** The reader's diff appearance: the count line counts the hunks the code columns draw with it. */
  diffAppearance?: DiffAppearance;
  review: ReviewGuide;
  inspected: number;
  active?: boolean;
  chatOpen: boolean;
  viewedFiles: Set<string>;
  renderSection: (slide: Slide, index: number) => ReactNode;
  renderCode: (slide: Slide, index: number) => ReactNode;
  tool?: ReactNode;
  actions?: ReactNode;
  onReadingSection: (index: number) => void;
  onCancelCodeJump: () => void;
  onOpenChanges?: () => void;
  /** Opens a spot in Changes: a hunk the overview lists as left out as noise. */
  onOpenChangesFile?: (target: ChangesFileTarget) => void;
  onReview?: () => void;
  /** "Change" on the shape line: opens the explanation's options with Shape focused. */
  onChangeShape?: () => void;
  /** Settings › Review › "Write a Brief": with it off, an explanation without a Brief offers no Write Brief. */
  writeBriefSetting?: boolean;
  /** Write Brief (src/brief-service.ts) on the saved explanation; it reloads once saved. */
  onWriteBrief?: () => Promise<WriteBriefOutcome>;
  onCancelBrief?: () => void;
  /** "Since you read" (lib/since-read.ts): badges, the strip and Show only changes. Absent without a baseline. */
  sinceRead?: SinceReadView;
  /** "Changes since your review" (lib/since-review.ts): the card, and return mode's folds. Absent without a baseline. */
  sinceReview?: SinceReviewView;
}
export function ExplanationReader({
  ref,
  readOnlySample,
  review,
  inspected,
  active = true,
  chatOpen,
  viewedFiles,
  renderSection,
  renderCode,
  tool,
  actions,
  onReadingSection,
  onCancelCodeJump,
  onOpenChanges,
  onOpenChangesFile,
  onReview,
  onChangeShape,
  writeBriefSetting,
  onWriteBrief,
  onCancelBrief,
  sinceRead,
  sinceReview,
  diffAppearance,
}: Props) {
  // Section 0 (lib/explanation-brief.ts): the Brief when a valid one is saved, else the Change overview, with Write
  // Brief under it when the setting is on.
  const opening = useMemo(() => explanationTop(review, writeBriefSetting), [review, writeBriefSetting]);
  const brief = opening.kind === 'brief' ? opening.brief : undefined;
  // What the explanation as a whole could not determine (lib/explanation-cant-tell.ts): in the Brief, else in the
  // Change overview, else after a single section's text. Removed claims are in the verification line instead.
  const cantTell = useMemo(() => explanationCantTell(review).explanation.map((item) => item.text), [review]);
  const id = `${review.reviewId ?? review.prUrl}:${review.snapshot?.fingerprint ?? review.headSha ?? ''}`;
  const reading = useExplanationScroll(explanationPositionKey(id, 'reading'), active);
  useBeforeDiffLayoutChange(() => {
    if (active) reading.preserve();
  });
  // One observer and one frame of writes for every sticky column, instead of one forced layout per section.
  // Ref cleanups unobserve each element, so a hidden or closed tab leaves nothing observed.
  const [columnLayout] = useState(() => createColumnLayout());
  const readingRef = reading.ref;
  // For the browser checks: the sections and diffs near the view have taken their real heights (lib/diff-heights.ts).
  const releaseHeights = useRef<() => void>(undefined);
  const documentRef = useCallback(
    (element: HTMLDivElement | null) => {
      readingRef(element);
      columnLayout.viewport(element);
      releaseHeights.current?.();
      releaseHeights.current = element ? registerDiffHeights(element) : undefined;
    },
    [readingRef, columnLayout]
  );
  // One section has no separate overview (lib/explanation-shape.ts), whatever its shape: it is the first stop.
  const single = singleSection(review);
  const first = single ? 1 : 0;
  const [section, setSection] = useState(first);
  const frame = useRef(0);
  const navigationFrame = useRef(0);
  const lastSection = useRef(first);
  useEffect(() => {
    if (lastSection.current >= first) return;
    lastSection.current = first;
    setSection(first);
  }, [first]);
  const sectionElements = useRef<HTMLElement[]>([]);
  useEffect(() => {
    sectionElements.current = [
      ...(reading.node.current?.querySelectorAll<HTMLElement>('[data-explanation-section]') ?? []),
    ];
    trackReading();
  }, [review]);
  const navigating = useRef(false);
  const stopFollowing = useRef<(() => void) & { active?: () => boolean }>(() => {});
  /** The toolbar shows the section a jump chose, until the reader scrolls on their own. */
  const jumped = useRef(false);
  // Sections take their real heights soon after the Explanation opens, and those near the view render ahead, so a
  // scroll past one does not find it at an estimate (lib/explanation-reading.ts). The sections sized so far are kept
  // across tab switches; a new review (a regenerate, a new snapshot) sizes them all again, as a section element can
  // stay and hold new content. The section the toolbar reads follows any change of the page's height, such as the end
  // of the page moving while a section takes its height.
  // Heights taken at one width are wrong at another: once the document's width settles at a new value, the pass runs
  // again.
  const sized = useRef({ review, width: 0, sections: new WeakSet<Element>() });
  const readSectionRef = useRef(() => {});
  const readingNode = reading.node;
  useEffect(() => {
    const element = readingNode.current;
    if (!active || !element) return;
    const sections = [...element.querySelectorAll<HTMLElement>(':scope > section')];
    const fresh = () => ({ review, width: element.clientWidth, sections: new WeakSet<Element>() });
    if (sized.current.review !== review || sized.current.width !== element.clientWidth) sized.current = fresh();
    let stopSizing = sizeSections(element, sections, sized.current.sections);
    let settle: ReturnType<typeof setTimeout> | undefined;
    const resizeSettled = () => {
      settle = undefined;
      if (!element.clientWidth || element.clientWidth === sized.current.width) return;
      if (isResizing() || window.document.documentElement.hasAttribute('data-panel-resizing')) {
        settle = setTimeout(resizeSettled, RESIZE_SETTLE_MS);
        return;
      }
      stopSizing();
      sized.current = fresh();
      stopSizing = sizeSections(element, sections, sized.current.sections);
    };
    const widths = new ResizeObserver(() => {
      if (!element.clientWidth || element.clientWidth === sized.current.width) return;
      clearTimeout(settle);
      settle = setTimeout(resizeSettled, RESIZE_SETTLE_MS);
    });
    widths.observe(element);
    // A section a jump chose stays the toolbar's until the reader scrolls (readSection).
    const heights = new ResizeObserver(() => {
      if (!jumped.current && !stopFollowing.current.active?.()) readSectionRef.current();
    });
    for (const section of sections) heights.observe(section);
    // A section jump places the page itself, and holds its section while it renders.
    const stopHolding = holdLandings(element, sections, () => navigating.current || !!stopFollowing.current.active?.());
    return () => {
      clearTimeout(settle);
      widths.disconnect();
      stopSizing();
      heights.disconnect();
      stopHolding();
    };
  }, [review, active, readingNode]);
  useEffect(() => {
    if (!active) {
      navigating.current = false;
      stopFollowing.current();
      cancelAnimationFrame(navigationFrame.current);
      navigationFrame.current = 0;
      cancelAnimationFrame(frame.current);
    }
  }, [active]);
  useEffect(() => {
    const element = reading.node.current;
    if (!element) return;
    const settled = () => {
      navigating.current = false;
    };
    element.addEventListener('scrollend', settled);
    return () => element.removeEventListener('scrollend', settled);
  }, [reading.node]);
  // For the browser checks: a section jump has started, its smooth scroll has ended, and its hold has let go.
  useEffect(
    () =>
      registerSettled('explanation-navigation', () =>
        navigationFrame.current
          ? 'a section jump is about to start'
          : navigating.current
            ? 'a section jump is scrolling'
            : stopFollowing.current.active?.()
              ? 'the jump holds its section in place while it renders'
              : true
      ),
    []
  );
  const [revealed, setRevealed] = useState<number | null>(null);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      cancelAnimationFrame(navigationFrame.current);
      stopFollowing.current();
    },
    []
  );
  const files = useMemo(
    () => [
      ...new Set([
        ...(review.changedFiles?.map((f) => f.filename) ?? []),
        ...review.slides.flatMap((s) => [...s.affectedFiles, ...s.diffHunks.map((h) => h.filePath)]),
      ]),
    ],
    [review]
  );
  const viewedCount = files.filter((file) => viewedFiles.has(file)).length;
  const fileCount = Math.max(files.length, review.totalFilesChanged);
  // Unmounted code reserves its estimated height, so the scrollbar and saved positions stay close to the real page.
  const reserves = useMemo(() => {
    const statuses = new Map(review.changedFiles?.map((file) => [file.filename, file.status]));
    return review.slides.map((slide) =>
      estimateCodeColumnHeight(slide.diffHunks, {
        status: (path) => statuses.get(path),
        viewed: (path) => viewedFiles.has(path),
        rows: (path) => fileBlockRows(review, path),
      })
    );
  }, [review, viewedFiles]);
  const covered = useMemo(() => new Set(review.slides.flatMap((s) => s.diffHunks.map((h) => h.filePath))), [review]);
  const outline = useMemo(
    () =>
      review.slides.map((slide) => {
        const paths = new Set(slide.diffHunks.map((h) => h.filePath));
        const viewed = [...paths].filter((path) => viewedFiles.has(path)).length;
        return {
          id: slide.id,
          title: slide.title,
          files: paths.size,
          path: paths.size === 1 ? slide.diffHunks[0].filePath : undefined,
          // A topic whose hunks an earlier section owns shows its code there (#560), so it is not "No code".
          shownIn: slide.shownIn ?? [],
          viewed,
          done: paths.size > 0 && viewed === paths.size,
        };
      }),
    [review, viewedFiles]
  );
  // "Since you read" (lib/since-read.ts): each section's badge by its stable id, and the new and rewritten sections not
  // viewed yet. Keep the filter accessible until the reader turns it off.
  const sectionIds = useMemo(() => review.slides.map(sectionStableId), [review.slides]);
  const badges = useMemo(() => sectionIds.map((id) => sectionBadge(sinceRead?.result, id)), [sectionIds, sinceRead?.result]);
  const changed = useMemo(() => (sinceRead ? changedSections(sinceRead.result, sectionIds) : []), [sinceRead?.result, sectionIds]);
  // The sections that read as viewed once the markers show and carried marks have arrived (lib/use-viewed-files.ts):
  // those, like sections without files, count once the reader reaches them, not by their marks (lib/since-read.ts).
  // Until the marks arrive nothing counts as read. Taken once per version.
  const viewedAtOpen = useRef<{ reviewId?: string; ids: ReadonlySet<string> }>({ ids: new Set() });
  if (sinceRead?.viewedSettled && viewedAtOpen.current.reviewId !== review.reviewId)
    viewedAtOpen.current = { reviewId: review.reviewId, ids: new Set(sectionIds.filter((_, i) => sinceRead.viewed[i] === true)) };
  const atOpenTaken = !!sinceRead?.viewedSettled && viewedAtOpen.current.reviewId === review.reviewId;
  const [seenHere, setSeenHere] = useState<ReadonlySet<string>>(() => new Set());
  const seen = useMemo(() => new Set([...(sinceRead?.seenAtOpen ?? []), ...seenHere]), [sinceRead?.seenAtOpen, seenHere]);
  const nowSeen = sinceRead && atOpenTaken
    ? sectionsNowSeen({ changed, ids: sectionIds, viewed: sinceRead.viewed, viewedAtOpen: viewedAtOpen.current.ids, reading: section, seen })
    : [];
  const nowSeenKey = nowSeen.join('\u0000');
  useEffect(() => {
    if (!nowSeen.length) return;
    setSeenHere((previous) => new Set([...previous, ...nowSeen]));
    sinceRead?.markSeen(nowSeen);
  }, [nowSeenKey]);
  // Removals with nothing to read: the strip shows them on this open, and is saved as shown.
  const removalsOnly =
    sinceRead?.result.kind === 'sections' && !changed.length && sinceRead.result.removed.length > 0 && !sinceRead.seenAtOpen.has(REMOVALS_SHOWN);
  useEffect(() => {
    if (removalsOnly) sinceRead?.markSeen([REMOVALS_SHOWN]);
  }, [removalsOnly]);
  const unread = unreadTopics(sectionIds, changed, seen, section);
  // Show only changes holds until the reader turns it off, so nothing opens under them when the last change is read;
  // the strip, with its toggle, stays while it holds.
  const [onlyChanges, setOnlyChanges] = useState(false);
  // A folded section's heading opens it on its own (by index), until Show only changes turns off or on again. The fold
  // control that was pressed keeps focus as it changes between the heading and the section's Hide.
  // Kept by the explanation's id (`id`: review and snapshot), not the review object, which a reload replaces.
  const [unfolded, setUnfolded] = useState<{ id: string; sections: ReadonlySet<number> }>(() => ({ id, sections: new Set() }));
  const unfoldedSections = unfolded.id === id ? unfolded.sections : undefined;
  const foldFocus = useRef<string>(undefined);
  const showOnlyChanges = (next: boolean) => {
    reading.preserve();
    setOnlyChanges(next);
    setUnfolded({ id, sections: new Set() });
  };
  const fold = (index: number, open: boolean) => {
    const sections = new Set(unfoldedSections);
    if (open) sections.add(index);
    else sections.delete(index);
    foldFocus.current = `[data-explanation-section="${index}"] [data-since-read-fold]`;
    setUnfolded({ id, sections });
  };
  useEffect(() => {
    if (!foldFocus.current) return;
    reading.node.current?.querySelector<HTMLElement>(foldFocus.current)?.focus({ preventScroll: true });
    foldFocus.current = undefined;
  }, [unfolded]);
  const canCollapse = sinceRead?.result.kind === 'sections' && !single && changed.length > 0 && sinceRead.result.counts.unchanged > 0;
  const collapseUnchanged = onlyChanges && canCollapse;
  // "Changes since your review" (lib/since-review.ts): in return mode, the sections the changes fall in stay open and
  // the rest fold to their headings, as Show only changes folds them; the Brief folds too.
  const reviewChanged = useMemo(() => new Set(sinceReview?.sections.map((one) => one.index)), [sinceReview?.sections]);
  const reviewReturn = !!sinceReview?.returnMode && !single;
  const [briefOpen, setBriefOpen] = useState<string>();
  const briefFolded = reviewReturn && briefOpen !== id;
  // Reaching a changed section reads it.
  const reviewSeen = sinceReview?.sections.find((one) => one.index === section)?.id;
  const onReviewSeen = sinceReview?.onSeen;
  // The section the reader is at as the page opens is not read yet: only one they go or scroll to.
  // Only a section the reader moved to counts (lib/since-review.ts `sectionReadTracker`): layout settling as the page
  // opens moves the reading line by itself. A new explanation, or the card arriving, starts again.
  const [seenTracker] = useState(sectionReadTracker);
  const reviewOpenKey = `${id}|${sinceReview ? 'shown' : ''}`;
  useEffect(() => {
    const read = seenTracker.reach(reviewOpenKey, reviewSeen);
    if (read && !sinceReview?.allRead) onReviewSeen?.([read]);
  }, [reviewSeen, reviewOpenKey]);
  // The count line under the section list (lib/hunk-tags.ts): each "look closely" tag, and the way to its hunks.
  const kindOverrides = useFileKindOverrides();
  const lookClosely = useMemo(
    () => reviewLookClosely(review, diffAppearance, (filePath) => explanationFileRule(review, filePath, kindOverrides)),
    [review, diffAppearance, kindOverrides]
  );
  // A count line's jump keeps focus on its button: the reader may press it again for the next hunk.
  const lookCloselyLine = <LookCloselyLine counts={lookClosely} scope={id} onJump={(target) => navigate(target.section, target, { keepFocus: true })} />;
  const outlineHeading = useId();
  const briefHeading = useId();
  const hasOutline = outline.length > 1;
  const [topicsOpen, setTopicsOpen] = useSessionDraft('explanation-topics', false);
  const topicsId = useId();
  const topics = useRef<HTMLElement>(null);
  const topicsToggle = useRef<HTMLButtonElement>(null);
  const open = hasOutline && topicsOpen;
  const floating = () => topics.current && getComputedStyle(topics.current).position === 'absolute';
  useEffect(() => {
    if (!active || !open) return;
    const nav = topics.current;
    const selected = nav?.querySelector<HTMLElement>('[aria-current]');
    if (!nav || !selected) return;
    if (selected.offsetTop < nav.scrollTop || selected.offsetTop + selected.offsetHeight > nav.scrollTop + nav.clientHeight)
      nav.scrollTop = selected.offsetTop - (nav.clientHeight - selected.offsetHeight) / 2;
  }, [open, section, active]);
  const [origin, setOrigin] = useState<ReadingOrigin>();
  const back = origin?.revision === id ? origin : undefined;
  const clicked = useRef<HTMLElement | null>(null);
  // The explanation's terms (lib/explanation-terms.ts): each opens its definition in place; the overview lists them.
  const terms = useMemo(() => normalizeReviewTerms(review.terms), [review.terms]);
  const navigateRef = useRef<(index: number) => void>(() => {});
  const termSource = useMemo<TermSource>(() => {
    const sections = new Map(review.slides.map((slide, index) => [slide.id, { index: index + 1, title: slide.title }]));
    return {
      terms: terms ?? {},
      section: (sectionId) => sections.get(sectionId),
      // One section has nowhere else to go.
      ...(single ? {} : { openSection: (index: number) => navigateRef.current(index) }),
    };
  }, [terms, review.slides, single]);
  // Research findings (lib/research-findings.ts): `[F3]` in the text becomes a citation chip.
  const findings = useMemo(() => readSavedFindings(review.findings), [review.findings]);
  const findingSource = useMemo(() => ({ findings, prUrl: review.prUrl }), [findings, review.prUrl]);
  const summary = useMemo(
    () => explanationMarkdown(review.summary, { findings: review.findings }, terms),
    [review.summary, terms, review.findings]
  );
  // The overview's diagrams, full width under the summary (docs/diagrams.md). Its links open in Changes.
  const overviewDiagrams = useMemo(
    () => readExplanationDiagrams({ id: 'overview', diagrams: review.overviewDiagrams ?? [] }),
    [review.overviewDiagrams]
  );
  const openOverviewLink = useMemo(
    () =>
      onOpenChangesFile
        ? (link: DiagramLink) =>
            onOpenChangesFile({ url: review.prUrl, headSha: review.headSha, path: link.filePath, line: link.startLine, side: 'after' })
        : undefined,
    [onOpenChangesFile, review.prUrl, review.headSha]
  );
  const overviewPlaces = useMemo(
    () => [{ placeId: 'overview', diagrams: overviewDiagrams, plan: review.overviewDiagramPlan }],
    [overviewDiagrams, review.overviewDiagramPlan]
  );
  // The PR's dependency graph, built from the code (lib/dependency-graph.ts): in the overview when imports changed in
  // 3 or more files or a definition moved between files. A single section shows it in its own stack (SlideView).
  const graphState = useReviewDependencyGraph(review, !single);
  const graphShown = useInsertWithoutShift(
    graphState?.status === 'ready' && graphState.graph.overview,
    () => reading.node.current,
    `${review.prUrl}\u0000${review.baseSha ?? ''}\u0000${review.headSha ?? ''}`
  );
  const openFullGraph = useMemo(
    // Local work's Changes has no Dependencies view.
    () => (onOpenChangesFile && !isLocalUrl(review.prUrl) ? () => onOpenChangesFile({ url: review.prUrl, headSha: review.headSha, path: '', dependencies: true }) : undefined),
    [onOpenChangesFile, review.prUrl, review.headSha]
  );
  const dependencyCard = graphShown && graphState?.status === 'ready' && (
    <DependencyGraphCard graph={graphState.graph} onOpenInChanges={openOverviewLink} onOpenFull={openFullGraph} />
  );
  const briefText = useCallback(
    (text: string) => explanationMarkdown(text, { findings: review.findings }, terms),
    [review.findings, terms]
  );
  const sectionTitles = useMemo(() => review.slides.map((slide) => slide.title), [review.slides]);
  const overviewStack = (overviewDiagrams.length > 0 || !!review.overviewDiagramPlan || !!dependencyCard) && (
    <div className="explanation-overview-diagrams">
      <DiagramStack
        dependencies={dependencyCard || undefined}
        places={overviewPlaces}
        reviewId={review.draft ? undefined : review.reviewId}
        foldKey={`${review.prUrl}\u0000${review.headSha ?? ''}`}
        variant="overview"
        onOpenInChanges={openOverviewLink}
      />
    </div>
  );
  const overviewContext = (
    <>
      <details className="explanation-context explanation-reading-help">
        <summary>How to use this explanation</summary>
        <ul>
          <li>Scroll to read each section alongside its code. Use Next section to skip ahead.</li>
          {readOnlySample ? (
            <>
              <li>Select a linked diagram node to inspect its source in Changes.</li>
              <li>Mark files Viewed in either tab. Your progress lasts until you leave the sample.</li>
            </>
          ) : (
            <>
              <li>Mark files Viewed as you inspect them. Progress and comments are shared with Changes.</li>
              <li>Use Ask a question or press C for help with the current section.</li>
            </>
          )}
        </ul>
      </details>
      {!!review.riskRationale.trim() && (
        <details className="explanation-context">
          <summary>Review context</summary>
          <Markdown className="reading-prose">{review.riskRationale}</Markdown>
        </details>
      )}
      <ExplanationLeftOut review={review} onOpen={onOpenChangesFile} />
      <ExplanationGlossary source={termSource} />
    </>
  );
  const remaining = files.filter((f) => !viewedFiles.has(f));
  const uncovered = files.filter((f) => !covered.has(f));
  const unknownFiles = Math.max(0, review.totalFilesChanged - files.length);
  const outlineNav = hasOutline && (
    <nav className="explanation-outline" aria-labelledby={outlineHeading}>
      <h3 id={outlineHeading}>In this explanation</h3>
      <ol>
        {outline.map((row, i) => (
          <li key={row.id}>
            <button type="button" onClick={() => navigate(i + 1)} data-viewed={row.done || undefined}>
              <span className="explanation-outline-index">{i + 1}</span>
              <span className="explanation-outline-title">
                {row.title}
                {badges[i] && (
                  <>
                    {' '}
                    <SinceReadBadge change={badges[i]} />
                  </>
                )}
              </span>
              <span className="explanation-outline-meta">
                {row.done ? (
                  <>
                    <Check size={14} aria-hidden="true" /> Viewed
                  </>
                ) : row.files === 0 ? (
                  row.shownIn.length ? (
                    `Code in ${row.shownIn.length === 1 ? 'section' : 'sections'} ${row.shownIn.join(', ')}`
                  ) : (
                    'No code'
                  )
                ) : row.viewed > 0 ? (
                  `${row.viewed} of ${row.files} viewed`
                ) : (
                  `${row.files} ${row.files === 1 ? 'file' : 'files'}`
                )}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {lookCloselyLine}
    </nav>
  );
  function navigate(
    requestedIndex: number,
    block?: { filePath: string; run: number; at?: string },
    { keepFocus = false, user = true }: { keepFocus?: boolean; user?: boolean } = {}
  ) {
    const index = Math.max(first, Math.min(review.slides.length, Math.trunc(requestedIndex)));
    if (!Number.isFinite(index)) return;
    // A jump the reader chose reads where it lands; one the app makes (a deep link, a restored section) does not.
    seenTracker.moved(user ? 'user' : 'program');
    setOrigin(undefined);
    onCancelCodeJump();
    if (floating()) setTopicsOpen(false);
    reading.cancelRestore();
    setRevealed(index);
    cancelAnimationFrame(navigationFrame.current);
    const origin = window.document.activeElement;
    navigationFrame.current = requestAnimationFrame(() => {
      navigationFrame.current = 0;
      const container = reading.node.current;
      const target = container?.querySelector<HTMLElement>(`[data-explanation-section="${index}"]`);
      if (!container || !target) return;
      // A block lands at its top; until its section's code has rendered it, the section does (blockTop).
      const place = () => container.scrollTop + blockTop(target, block) - container.getBoundingClientRect().top;
      const top = place();
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const destination = Math.max(0, Math.min(top, container.scrollHeight - container.clientHeight));
      navigating.current = !reducedMotion && Math.abs(destination - container.scrollTop) > 1;
      // Sections passed on the way render and change height, so this follows the section, not a fixed offset.
      stopFollowing.current();
      stopFollowing.current = scrollToMovingTarget(container, place, { smooth: !reducedMotion });
      // A block's Viewed & next button takes focus, as Changes' next file's does; a section, its heading.
      const action = block && findBlockElement(target, block)?.querySelector<HTMLElement>('[data-viewed-next]');
      const heading = action ?? target.querySelector<HTMLElement>('h2') ?? target;
      if (!keepFocus && !action) heading.tabIndex = -1;
      if (!keepFocus && (window.document.activeElement === origin || window.document.activeElement === window.document.body))
        heading.focus({ preventScroll: true });
      lastSection.current = index;
      jumped.current = true;
      setSection(index);
      onReadingSection(index);
      reading.onScroll();
    });
  }
  navigateRef.current = navigate;
  useImperativeHandle(ref, () => ({
    navigate: (index, options) => navigate(index, undefined, { user: options?.user ?? false }),
    preservePosition: reading.preserve,
    navigateToBlock: (index, block, options) => navigate(index, block, { user: options?.user ?? false }),
    showCode: (index = inspected, link) => {
      const container = reading.node.current;
      const control = clicked.current ?? window.document.activeElement;
      const source = control?.closest<HTMLElement>('[data-explanation-section]');
      if (link && container && control instanceof HTMLElement && source && container.contains(source)
          && control.closest('.explanation-section-text, .explanation-introduction')) {
        const top = container.getBoundingClientRect().top;
        setOrigin({
          ...link, revision: id, control, section: source,
          offset: control.getBoundingClientRect().top - top,
          sectionOffset: source.getBoundingClientRect().top - top,
        });
      } else if (!link) setOrigin(undefined);
      reading.cancelRestore();
      stopFollowing.current();
      navigating.current = false;
      setRevealed(index);
      cancelAnimationFrame(navigationFrame.current);
      navigationFrame.current = requestAnimationFrame(() => {
        navigationFrame.current = 0;
        const code = container?.querySelector(`[data-explanation-section="${index}"] .explanation-section-code`);
        if (!container || !code) return;
        const bounds = container.getBoundingClientRect();
        const rect = code.getBoundingClientRect();
        if (rect.bottom <= bounds.top || rect.top >= bounds.bottom)
          container.scrollTop += rect.top - bounds.top;
      });
    },
  }));
  function returnToText() {
    if (!back) return;
    reading.cancelRestore();
    onCancelCodeJump();
    setOrigin(undefined);
    stopFollowing.current();
    cancelAnimationFrame(navigationFrame.current);
    navigationFrame.current = requestAnimationFrame(() => {
      navigationFrame.current = 0;
      const container = reading.node.current;
      if (!container?.contains(back.section)) return;
      const { control, section } = back;
      const top = () => container.getBoundingClientRect().top;
      // Start in the original section so a sticky prose column is pinned on the correct side.
      container.scrollTop += section.getBoundingClientRect().top - top() - back.sectionOffset;
      const visible = control.isConnected && control.getClientRects().length > 0;
      const target = visible ? control : section;
      // Opening chat can turn two columns into a single stream. Follow the citation through reflow.
      stopFollowing.current = scrollToMovingTarget(container, () => {
        if (!target.isConnected) return;
        const rect = target.getBoundingClientRect();
        // A shorter window or wrapped toolbar can put the old reading position below the fold.
        const offset = visible
          ? Math.max(0, Math.min(back.offset, container.clientHeight - rect.height - 8))
          : back.sectionOffset;
        return container.scrollTop + rect.top - top() - offset;
      }, { smooth: false });
      target.focus({ preventScroll: true });
      trackReading();
    });
  }
  function trackReading() {
    reading.onScroll();
    readSection();
  }
  readSectionRef.current = readSection;
  /** Reads the section at the reading line in the next frame. */
  function readSection() {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const container = reading.node.current;
      if (!active || !container || !container.clientHeight || navigating.current) return;
      // The exported reader's rule: at the document's end, a short last section counts once its top shows.
      const sections = sectionElements.current;
      const position = readingSectionPosition(container, sections);
      const value = Number(sections[Math.max(0, position)]?.dataset.explanationSection ?? first);
      if (value === lastSection.current) return;
      lastSection.current = value;
      setSection(value);
      onReadingSection(value);
    });
  }
  const document = (
    <div
      className="explanation-document"
      data-diff-scroller=""
      ref={documentRef}
      onScroll={trackReading}
      onClickCapture={(event) => {
        // WebKit can leave the previous control focused after a pointer click.
        clicked.current = (event.target as Element).closest<HTMLElement>('button, a, [role="button"]');
        queueMicrotask(() => { clicked.current = null; });
      }}
      onWheelCapture={() => {
        navigating.current = false;
        seenTracker.moved();
        jumped.current = false;
      }}
      onPointerDownCapture={() => {
        navigating.current = false;
        seenTracker.moved();
        jumped.current = false;
      }}
      onKeyDownCapture={() => {
        navigating.current = false;
        seenTracker.moved();
        jumped.current = false;
      }}
      aria-label="Explanation document"
      tabIndex={0}
    >
      {sinceReview && <SinceReviewCard view={sinceReview} onNavigate={(index) => navigate(index)} />}
      {!single && briefFolded && (
        <section
          className="explanation-introduction explanation-section-collapsed"
          data-explanation-section="0"
          data-collapsed=""
          data-brief-folded=""
          aria-label={brief ? 'Brief' : 'Change overview'}
          tabIndex={-1}
        >
          <div className="explanation-section-text">
            <h2 className="slide-title">
              <button type="button" className="since-read-unfold" aria-expanded={false} data-since-review-brief="" onClick={() => setBriefOpen(id)}>
                <ChevronRight size={16} aria-hidden="true" />
                {brief ? 'Brief' : 'Change overview'}
                {sinceReview?.briefUpdated && (
                  <span className="since-read-badge" data-since-review-brief-updated="">
                    {brief ? 'Brief updated' : 'Overview updated'}
                  </span>
                )}
              </button>
            </h2>
          </div>
        </section>
      )}
      {!single && !briefFolded && brief && (
        <section
          className="explanation-introduction"
          data-explanation-section="0"
          data-has-outline=""
          data-brief=""
          aria-labelledby={briefHeading}
          tabIndex={-1}
        >
          <ExplanationBriefTop
            brief={brief}
            headingId={briefHeading}
            sectionTitles={sectionTitles}
            text={briefText}
            onReadSection={(index) => navigate(index)}
            sectionBadge={(index) => badges[index - 1] && <SinceReadBadge change={badges[index - 1] as 'new' | 'rewritten'} />}
            cantTell={cantTell}
            outline={outlineNav}
            context={overviewContext}
            diagrams={overviewStack}
            end={
              <>
                <ExplanationOpenPoints points={review.openPoints} />
                <ShapeLineView review={review} onChange={onChangeShape} />
                <ProvenanceLine review={review} />
                <ExplanationVerificationLine review={review} overviewShown={false} />
              </>
            }
          />
        </section>
      )}
      {!single && !briefFolded && !brief && (
      <section
        className="explanation-introduction"
        data-explanation-section="0"
        data-has-outline={hasOutline || undefined}
        tabIndex={-1}
      >
        <div className="explanation-introduction-text">
          <h2>Change overview</h2>
          <Markdown className="reading-prose">{summary}</Markdown>
          {opening.kind === 'overview' && opening.offer && onWriteBrief && (
            <WriteBriefOffer reason={opening.offer.reason} write={onWriteBrief} cancel={onCancelBrief} revision={review} />
          )}
          <ExplanationCantTell items={cantTell.map(briefText)} variant="overview" />
          <ExplanationOpenPoints points={review.openPoints} />
          {!hasOutline && overviewContext}
          <ShapeLineView review={review} onChange={onChangeShape} />
          <ProvenanceLine review={review} />
          <ExplanationVerificationLine review={review} overviewShown />
        </div>
        {overviewStack}
        {/* The overview sits on the sections' grid: the summary in the prose column, and in the code column the
            route through the explanation, so the first screen says what comes next and how much is left. The
            reading help and review context follow the outline there. */}
        {hasOutline && (
          <div className="explanation-overview-aside">
            {outlineNav}
            {overviewContext}
          </div>
        )}
      </section>
      )}
      {review.slides.map((s, i) => (
        <PairedSection
          key={s.id}
          index={i + 1}
          title={s.title}
          hasCode={s.diffHunks.length > 0 || !!s.shownIn?.length}
          collapsed={
            ((collapseUnchanged && !badges[i]) || (reviewReturn && !reviewChanged.has(i + 1))) && !unfoldedSections?.has(i + 1)
          }
          onFold={(collapseUnchanged && !badges[i]) || (reviewReturn && !reviewChanged.has(i + 1)) ? (open) => fold(i + 1, open) : undefined}
          foldNote={reviewReturn && !reviewChanged.has(i + 1) ? 'Unchanged since your review' : undefined}
          forceReady={i < 2 || revealed === i + 1 || (inspected === i + 1 && !!tool)}
          narrative={renderSection(s, i + 1)}
          code={renderCode(s, i + 1)}
          tool={inspected === i + 1 ? tool : undefined}
          after={
            single ? (
              <div className="explanation-single-context">
                {singleSectionSummary(review.summary, s.narrative) && (
                  <Markdown className="reading-prose explanation-single-summary">{summary}</Markdown>
                )}
                <ExplanationCantTell items={cantTell.map(briefText)} variant="overview" />
                <ExplanationOpenPoints points={review.openPoints} />
                {lookCloselyLine}
                {overviewContext}
                <ShapeLineView review={review} onChange={onChangeShape} />
                <ProvenanceLine review={review} />
                <ExplanationVerificationLine review={review} overviewShown={!!singleSectionSummary(review.summary, s.narrative)} />
              </div>
            ) : undefined
          }
          layout={columnLayout}
          reserve={reserves[i]}
        />
      ))}
      <section className="explanation-ending" aria-label="End of explanation">
        <h2>End of explanation</h2>
        <p>
          {remaining.length + unknownFiles > 0
            ? `${(remaining.length + unknownFiles).toLocaleString()} ${remaining.length + unknownFiles === 1 ? 'file' : 'files'} still unviewed.`
            : 'All known files are marked Viewed.'}
        </p>
        {uncovered.length + unknownFiles > 0 && (
          <p className="text-muted-foreground">
            {(uncovered.length + unknownFiles).toLocaleString()}{' '}
            {uncovered.length + unknownFiles === 1 ? 'file is' : 'files are'} not covered by code excerpts in this
            explanation.
          </p>
        )}
        {!!uncovered.length && (
          <details>
            <summary>Files outside the explanation</summary>
            <ul>
              {uncovered.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </details>
        )}
        <ExplanationOutsideCode review={review} onOpen={onOpenChangesFile} />
        <div className="explanation-ending-actions">
          {onOpenChanges && (
            <Button size="sm" variant="outline" onClick={onOpenChanges}>
              Open all changes
            </Button>
          )}
          {onReview && (
            <Button size="sm" onClick={onReview}>
              Review PR
            </Button>
          )}
        </div>
        <p className="explanation-ending-note">
          {readOnlySample ? 'This sample is read-only. Viewed marks and checks stay here until you leave.'
            : 'Reading and Viewed files track your progress. A review decision is sent only when you submit it.'}
        </p>
      </section>
    </div>
  );
  return (
    <div
      className="explanation-reader"
      data-chat-open={chatOpen || undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        const el = event.target as HTMLElement;
        if (open && (topics.current?.contains(el) || floating())) {
          setTopicsOpen(false);
          topicsToggle.current?.focus();
        } else if (back && !el.closest('input, textarea, [contenteditable], [role="dialog"], [role="menu"]')) {
          returnToText();
        } else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div className="explanation-reading-toolbar">
        <nav className="explanation-section-navigation" aria-label="Explanation navigation">
          {hasOutline && (
            <Button
              ref={topicsToggle}
              variant="ghost"
              size="icon-sm"
              aria-expanded={open}
              aria-controls={open ? topicsId : undefined}
              aria-label="Toggle topics"
              title={open ? 'Hide topics' : 'Show topics'}
              onClick={() => {
                reading.preserve();
                setTopicsOpen(!open);
              }}
            >
              <ListTree size={16} aria-hidden="true" />
            </Button>
          )}
          <SearchableSelect
            label="Explanation section"
            value={String(section)}
            onValueChange={(v) => navigate(Number(v))}
            options={[
              ...(single ? [] : [{ value: '0', label: brief ? 'Brief' : 'Change overview' }]),
              ...review.slides.map((s, i) => ({ value: String(i + 1), label: s.title })),
            ]}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous section"
            title="Previous section (← / K)"
            disabled={section <= first}
            onClick={() => navigate(section - 1)}
          >
            <ArrowUp size={16} aria-hidden="true" />
          </Button>
          {section > 0 && <span className="section-position" aria-hidden="true">{section} / {review.slides.length}</span>}
          <Button
            variant="ghost"
            size="icon-sm"
            className="explanation-next-section"
            title={section < review.slides.length ? `Next: ${review.slides[section]?.title} (→ / J)` : 'Last section'}
            disabled={section >= review.slides.length}
            onClick={() => navigate(section + 1)}
          >
            <span className="sr-only">Next section</span><ArrowDown size={16} aria-hidden="true" />
          </Button>
        </nav>
        <span className="explanation-file-progress">
          <ViewedProgressBar viewed={viewedCount} total={fileCount} />
          {viewedCount.toLocaleString()}/{fileCount.toLocaleString()} files viewed
        </span>
        {actions}
      </div>
      {sinceRead && (unread.positions.length > 0 || removalsOnly || collapseUnchanged) && (
        <SinceReadStrip
          view={sinceRead}
          titles={sectionTitles}
          badges={badges}
          unread={unread}
          onNavigate={navigate}
          onlyChanges={collapseUnchanged}
          canCollapse={canCollapse}
          onOnlyChanges={(next) => {
            showOnlyChanges(next);
            if (!next && !unread.positions.length) reading.node.current?.focus({ preventScroll: true });
          }}
        />
      )}
      <TermContext.Provider value={termSource}>
        <FindingContext.Provider value={findingSource}>
          <div className="explanation-workspace">
            {open && (
              <nav ref={topics} className="reader-topics" id={topicsId} aria-label="Explanation topics">
                <div className="reader-topics-heading">
                  Topics
                  <Button variant="ghost" size="icon-sm" aria-label="Close topics" onClick={() => {
                    reading.preserve();
                    setTopicsOpen(false);
                    topicsToggle.current?.focus();
                  }}><X size={14} /></Button>
                </div>
                <button type="button" onClick={() => navigate(0)} aria-current={section === 0 ? 'location' : undefined}>
                  <BookOpen size={15} aria-hidden="true" />{brief ? 'Brief' : 'Change overview'}
                </button>
                {outline.map((row, i) => (
                  <button key={row.id} type="button" onClick={() => navigate(i + 1)}
                    aria-current={section === i + 1 ? 'location' : undefined}>
                    <span className="reader-topic-index">{i + 1}</span>
                    <span>{row.title}
                      {badges[i] && <> <SinceReadBadge change={badges[i]} /></>}
                      <small title={row.path}>{row.path?.split('/').pop() ?? (row.files ? `${row.files} files` : '')}</small>
                    </span>
                    {row.done && <Check size={14} aria-label="Viewed" />}
                  </button>
                ))}
              </nav>
            )}
            <div className="reader-page" onPointerDownCapture={() => { if (floating()) setTopicsOpen(false); }}>
              {back && (
                <div className="reader-return">
                  <Button variant="ghost" size="sm" onClick={returnToText} title="Back to explanation (Esc)">
                    <ArrowLeft size={14} /> Back to explanation
                  </Button>
                  <span title={back.filePath}>{back.filePath.split('/').pop()}{back.line ? ` · L${back.line}` : ''}</span>
                  <Button variant="ghost" size="icon-sm" aria-label="Dismiss return link" onClick={() => {
                    onCancelCodeJump();
                    setOrigin(undefined);
                  }}>
                    <X size={14} />
                  </Button>
                </div>
              )}
              <ExplanationSplit>{document}</ExplanationSplit>
            </div>
          </div>
        </FindingContext.Provider>
      </TermContext.Provider>
    </div>
  );
}
/**
 * The explanation's shape, beside the provenance line (lib/explanation-shape.ts): "Bugfix · also concurrency —
 * Detected: reason · Change". One muted line; reasons show in full. An explanation saved before shapes has none.
 */
function ShapeLineView({ review, onChange }: { review: ReviewGuide; onChange?: () => void }) {
  const line = useMemo(() => {
    const view = readExplanationShape(review);
    return view && shapeLine(view);
  }, [review]);
  if (!line) return null;
  return (
    <p className="explanation-shape-line" data-explanation-shape>
      <strong>{line.label}</strong>
      {line.also.length > 0 && <span> · also {line.also.join(', ')}</span>}
      <span aria-hidden="true"> — </span>
      <span className="explanation-shape-note">{line.note}</span>
      {onChange && (
        <>
          <span aria-hidden="true"> · </span>
          <button type="button" className="explanation-shape-change" aria-label="Change the explanation shape" onClick={onChange}>
            Change
          </button>
        </>
      )}
    </p>
  );
}
/**
 * "Explains head abc1234 against base def5678 · model · when", from what the explanation saved
 * (lib/explanation-provenance.ts). An unknown value is left out; with none, there is no line.
 */
function ProvenanceLine({ review }: { review: ReviewGuide }) {
  const provenance = useMemo(() => explanationProvenance(review), [review]);
  const parts: ReactNode[] = [];
  if (provenance.worktree)
    parts.push(
      <span key="revision">
        Explains the working tree
        {provenance.base && (
          <>
            {' '}
            against base <code title={provenance.base}>{shortSha(provenance.base)}</code>
          </>
        )}
      </span>
    );
  else if (provenance.head)
    parts.push(
      <span key="revision">
        Explains head <code title={provenance.head}>{shortSha(provenance.head)}</code>
        {provenance.base && (
          <>
            {' '}
            against base <code title={provenance.base}>{shortSha(provenance.base)}</code>
          </>
        )}
      </span>
    );
  else if (provenance.base)
    parts.push(
      <span key="revision">
        Explains changes against base <code title={provenance.base}>{shortSha(provenance.base)}</code>
      </span>
    );
  if (provenance.model) parts.push(<span key="model">{provenance.model}</span>);
  if (provenance.when) {
    const date = new Date(provenance.when);
    parts.push(
      <time key="when" dateTime={provenance.when} title={date.toLocaleString()}>
        {date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
      </time>
    );
  }
  if (!parts.length) return null;
  return (
    <p className="explanation-provenance">
      {parts.flatMap((part, index) => (index ? [<span key={`sep-${index}`} aria-hidden="true"> · </span>, part] : [part]))}
    </p>
  );
}
/**
 * Where a jump puts the top of the view, in the viewport's coordinates: a block's top, else its section's. A sticky
 * code column (shorter than its prose) moves with the scroll, so a block in it is placed where its column starts when
 * it does not stick: the prose column's top, the same row.
 */
function blockTop(section: HTMLElement, block?: { filePath: string; run: number; at?: string }) {
  const file = block && findBlockElement(section, block);
  // A count line's jump lands on its hunk's header once the block's diff has drawn it; until then, on the block.
  const element =
    (block?.at && file?.querySelector<HTMLElement>(`[data-hunk-tag-at="${CSS.escape(block.at)}"]`)?.closest<HTMLElement>('.diff-gap')) || file;
  if (!element) return section.getBoundingClientRect().top;
  const top = element.getBoundingClientRect().top;
  const column = element.closest<HTMLElement>('.explanation-column');
  const text = section.querySelector<HTMLElement>('.explanation-section-text');
  if (!column?.hasAttribute('data-sticky') || !text) return top;
  return text.getBoundingClientRect().top + top - column.getBoundingClientRect().top;
}

/** Mount code shortly before it is reached; keep it mounted to retain comments and expansion. */
function PairedSection({
  index,
  title,
  hasCode,
  forceReady,
  narrative,
  code,
  tool,
  after,
  layout,
  reserve,
  collapsed,
  onFold,
  foldNote = 'Unchanged since you read',
}: {
  /** What a folded section's note says: unchanged since the version read, or since the reader's review. */
  foldNote?: string;
  /** Show only changes (lib/since-read.ts): an unchanged section shows only its heading. */
  collapsed?: boolean;
  /**
   * An unchanged section under Show only changes: its folded heading is a disclosure that opens it on its own, and once
   * open, Hide folds it again.
   */
  onFold?: (open: boolean) => void;
  /** The overview's context under the narrative, for a single-section explanation, which has no overview. */
  after?: ReactNode;
  layout: ColumnLayout;
  reserve: number;
  index: number;
  title: string;
  hasCode: boolean;
  forceReady: boolean;
  narrative: ReactNode;
  code: ReactNode;
  tool?: ReactNode;
}) {
  const host = useRef<HTMLElement>(null);
  const noteId = useId();
  const [ready, setReady] = useState(forceReady);
  const mounted = ready || forceReady;
  useEffect(() => {
    const element = host.current;
    if (!element || ready) return;
    if (forceReady) {
      setReady(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setReady(true);
          observer.disconnect();
        }
      },
      { root: element.closest('.explanation-document'), rootMargin: `${NEAR_VIEW}px` }
    );
    observer.observe(element);
    return () => observer.disconnect();
    // A folded section and an open one render different elements: observe the one now shown.
  }, [ready, forceReady, collapsed]);
  const column = useCallback(
    (element: HTMLDivElement | null) => (element ? layout.column(index, element) : undefined),
    [layout, index]
  );
  if (collapsed)
    return (
      <section
        ref={host}
        className="explanation-section explanation-section-collapsed"
        data-explanation-section={index}
        data-collapsed=""
        aria-label={title}
        tabIndex={-1}
      >
        <div className="explanation-section-text">
          <h2 className="slide-title">
            <button
              type="button"
              className="since-read-unfold"
              aria-expanded={false}
              aria-describedby={`${noteId}-note`}
              title="Show this section"
              data-since-read-fold=""
              onClick={() => onFold?.(true)}
            >
              <ChevronRight size={16} aria-hidden="true" />
              {title}
            </button>
          </h2>
          <p id={`${noteId}-note`} className="since-read-collapsed-note">
            {foldNote}
          </p>
        </div>
      </section>
    );
  return (
    <section
      ref={host}
      className="explanation-section"
      data-explanation-section={index}
      aria-label={title}
      data-has-code={hasCode || undefined}
      tabIndex={-1}
      // Used only while the section is skipped by content-visibility; `auto` keeps its real height once seen. The
      // stylesheet's 900px holds prose; a long code column, with the section's padding, can need far more.
      style={hasCode ? { containIntrinsicBlockSize: `auto ${Math.max(900, Math.round(reserve) + 56)}px` } : undefined}
    >
      <div ref={column} className="explanation-column explanation-section-text">
        {onFold && (
          <button
            type="button"
            className="since-read-fold"
            aria-expanded={true}
            aria-label={`${foldNote} · Hide ${title}`}
            data-since-read-fold=""
            onClick={() => onFold(false)}
          >
            <ChevronDown size={14} aria-hidden="true" />
            {foldNote} · Hide
          </button>
        )}
        {narrative}
        {after}
      </div>
      {(hasCode || tool) && (
        <div
          ref={column}
          className="explanation-column explanation-section-code"
          role="region"
          aria-label={`Code for ${title}`}
        >
          {hasCode && (
            <div hidden={!!tool}>
              {mounted ? (
                code
              ) : (
                <div className="explanation-code-reserve" style={{ height: reserve }} aria-hidden="true" />
              )}
            </div>
          )}
          {tool && <div className="review-tool-slot">{tool}</div>}
        </div>
      )}
    </section>
  );
}

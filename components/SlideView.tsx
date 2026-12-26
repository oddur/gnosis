import { DiagramStack } from './ExplanationDiagrams';
import { SinceReadBadge } from './SinceRead';
import { DependencyGraphCard } from './DependencyGraphCard';
import { isLocalUrl } from '../lib/local-url';
import { useReviewDependencyGraph } from '../lib/dependency-graph-cache';
import { useInsertWithoutShift } from './DependencyGraphCard';
import { SchemaDiagramCard } from './SchemaDiagramCard';
import { sectionSchemaGroups } from '../lib/schema-card-groups';
import { MechanismDiagram } from './MechanismDiagram';
import { isMarkdownFile } from '../lib/markdown-review';
import { useSessionScroll, useSessionDraft } from '../lib/session-drafts';
import { ReviewImageDiff } from './ReviewImageDiff';
import { LFS_VERSION } from '../lib/git-lfs';
import { imageMimeType } from '../lib/review-images';
import { sourceForPath } from '../lib/workbench';
import { fileCategory } from '../lib/file-categories';
import { ruleHunkTag, slideTagPlaces, type DiffHunkTags } from '../lib/hunk-tags';
import { explanationFileRule } from '../lib/hunk-tags-changes';
import { useFileKindOverrides } from '../lib/use-raw-file-filters';
import { buildFileUrlBase } from '../lib/github-url';
import type { ReviewGuide } from '../lib/types';
import type { ReactNode, RefObject } from 'react';
import { memo, useEffect, useId, useMemo, useRef, useState, useCallback } from 'react';
import { Group as PanelGroup, Panel, Separator as PanelResizeHandle } from 'react-resizable-panels';
import { ArrowRight, Check, CheckCheck, Copy, CopyX, CornerDownRight } from 'lucide-react';
import type { SectionViewedState } from '../lib/section-viewed';
import { WorkbenchIcon } from './WorkbenchIcon';
import { Button } from '@/components/ui/button';
import { findReviewLine, openReviewLine, reviewDiffTheme, reviewLinesPending } from './ReviewDiff';
import { markHere } from '@/lib/diff-here';
import { ReviewSelectionActions } from './ReviewSelectionActions';
import { DiffSymbolLinks } from './DiffSymbolLinks';
import { ReviewFileDiscussion } from './ReviewFileDiscussion';
import { DiffAppearanceMenu } from './DiffAppearanceMenu';
import { DEFAULT_DIFF_APPEARANCE, diffContextLines, type DiffAppearance } from '@/lib/review-diff';
import { estimateFileBlockHeight } from '@/lib/review-gap-hunks';
import {
  blockRanges,
  elsewhereChanges,
  groupSlideHunks,
  otherFileSections,
  slideFileGroupKey,
  slideFiles,
  type SlideFileGroup,
} from '@/lib/slide-file-groups';
import { ReviewFileHeader } from './ReviewFileHeader';
import { ViewedEndNotice } from './ViewedNextButton';
import { keepInPlace } from '@/lib/diff-layout';
import { MovedSliceNote } from './MovedSliceNote';
import { ExplanationExcerpt } from './ExplanationExcerpt';
import { ExcerptContext } from './excerpt-context';
import { normalizeSectionExcerpts } from '@/lib/explanation-excerpts';
import { sectionDiagramEvidence } from '@/lib/diagram-evidence';
import { normalizeReviewTerms } from '@/lib/explanation-terms';
import { explanationMarkdown } from '@/lib/finding-chips';
import { TermSectionContext } from './ExplanationTerm';
import { NarrativeCheckContext } from './NarrativeCheckMark';
import { rangeBlockHunks, sliceOwners } from '@/lib/explanation-ranges';
import { firstLeftOut } from '@/lib/viewed-parts';
import type { HiddenChange, HiddenTarget } from '@/lib/diff-gaps';
import type { ChangesFileTarget } from '../src/pages/ReviewPage';
import { normalizeInlineExplanations } from '@/lib/inline-explanations';
import { placedSymbolNotes, shownSymbolNotes, type SymbolNote } from '@/lib/symbol-notes';
import { FileTypeIcon } from './FileTypeIcon';
import { OPEN_FILE_LIST_LIMIT, commonDirectory, fileListSummary, pathUnder } from '@/lib/file-list-summary';
import { FilePathLink } from '@/components/FilePathLink';
import { Markdown } from '@/components/Markdown';
import { D2Diagram } from '@/components/D2Diagram';
import { readExplanationDiagrams, type DiagramLink } from '@/lib/explanation-diagrams';
import { singleSection } from '@/lib/explanation-shape';
import { CODE_THEMES, slideTypeConfig, safeConfigLookup } from '@/lib/constants';
import {
  buildAgentPrompt,
  buildAnchorableSet,
  isAnchorable,
  looksLikePackedList,
  splitIntoProseChecks,
} from '@/lib/review-checks';
import { useCopyToClipboard } from '@/lib/use-copy';
import { countRender, countRenderCause } from '@/lib/render-count';
import { changedProps, useStableCallbacks } from '@/lib/stable-props';
import { SectionSymbols } from '@/components/SectionSymbols';
import { outlineSignature } from '@/lib/section-symbols';
import { repositoryOfUrl, useNoiseFilter } from '@/lib/use-semantic-noise';
import { savedSwitches } from '@/lib/noise-switches';
import { useRepositorySettings } from '@/lib/use-repository-settings';
import { repositoryKey } from '@/lib/repository-settings';
import { pathEnabled } from '@/lib/code-intelligence';
import { pathFileKinds } from '@/lib/file-kinds';
import { syntaxLanguage } from '@/lib/syntax-scope';
import { fileBlockRows, reviewDiffSource } from '@/lib/review-threads';
import { currentCodeIntelligence } from '@/lib/use-syntax-contents';
import { extractShikiStyles, type CommentCallbacks } from '@/components/shared-diff-utils';
import type { DiffHunk, DiffSide, Slide, FileMetadata, PendingReviewComment, Preferences, ReviewCheck } from '@/lib/types';
import { suggestTarget, type SelectionPlace, type SuggestionChat } from '@/lib/selection-suggest';
import { useChatProviderProblem } from '@/lib/use-chat-available';
import { explanationCantTell } from '@/lib/explanation-cant-tell';
import { ExplanationCantTell } from '@/components/ExplanationCantTell';

export interface SlideViewProps {
  presentation?: 'narrative' | 'code';
  showDiffControls?: boolean;
  onInspectCode?: (filePath?: string, line?: number, side?: DiffSide) => void;
  review?: ReviewGuide;
  chatOpen?: boolean;
  rightSlot?: ReactNode;
  slide: Slide;
  slideNumber: number;
  totalSlides: number;
  prUrl: string;
  checkedChecks: Set<string>;
  onToggleCheck: (key: string) => void;
  pendingComments?: PendingReviewComment[];
  commentCallbacks?: CommentCallbacks;
  diffLayout: Preferences['diffLayout'];
  onDiffLayoutChange: (layout: Preferences['diffLayout']) => void;
  diffAppearance?: DiffAppearance;
  onDiffAppearanceChange: (value: DiffAppearance) => void;
  onAskQuestion?: (trigger: HTMLButtonElement) => void;
  shorter?: boolean;
  onExplore?: () => void;
  onAskAboutSelection?: (quotedCode: string) => void;
  /** The topic chat's model, for Suggest a change… on a selected line (#405, phase 5). Needs comments too. */
  suggestionChat?: SuggestionChat;
  viewMode?: 'split' | 'focus';
  fileMetadataMap?: Map<string, FileMetadata>;
  gitFileUrlBase?: string | null;
  excludedFiles?: Set<string>;
  isReviewed?: boolean;
  onMarkReviewed?: () => void;
  onToggleReviewed?: () => void;
  viewedFiles?: Set<string>;
  onFileViewedChange?: (filePath: string, viewed: boolean) => void;
  /**
   * Viewed by parts (#564), with Focused sections: a block's checkbox marks only this section's part of the file as
   * seen. Unset: the checkbox marks the whole file, as before.
   */
  viewedParts?: {
    checkbox: (
      filePath: string,
      section: number
    ) => { checked: boolean; label?: string; outside?: boolean; readOnly?: boolean };
    /** The file is Viewed, or this section's part of it is seen. */
    partSeen: (filePath: string, section: number) => boolean;
    onChange: (filePath: string, section: number, next: boolean) => void;
  };
  /**
   * The whole section's Viewed state, for its Section viewed checkbox (lib/section-viewed.ts): with Focused sections,
   * whether its parts of its files are seen. Unset or empty: no checkbox.
   */
  sectionViewed?: SectionViewedState;
  /** "Since you read" (lib/since-read.ts): the section is New or Rewritten since the version the reader last read. */
  sinceReadBadge?: 'new' | 'rewritten';
  /** Marks every file (or this section's part of it) viewed, or takes the marks back, as the files' own boxes do. */
  onSectionViewedChange?: (section: number, next: boolean) => void;
  /** Viewed & next section: marks the section viewed and goes to the next one (V). */
  onSectionViewedNext?: (section: number) => void;
  /**
   * Viewed & next on a file block: marks the file (or this section's part of it) seen, as its checkbox does, and goes
   * to the next unread block (lib/explanation-viewed-next.ts). `run` is which block of the file it is in the section.
   */
  onFileViewedNext?: (section: number, filePath: string, run: number) => void;
  /**
   * Where Viewed & next ended in this section: nothing unread after the block, so it stayed. The block shows how many
   * earlier parts are unread, with Go to first, or that all is read.
   */
  viewedEnd?: { filePath: string; run: number; earlier: number; note?: string; onGoFirst?: () => void };
  onContinue?: () => void;
  nextTopicTitle?: string | null;
  showReviewSuggestions?: boolean;
  showInlineExplanations?: boolean;
  onShowInlineExplanationsChange?: (show: boolean) => void;
  /** Jumps to a file's block in another section, at a line when given: the Explanation's section navigation (#560). */
  onOpenSection?: (section: number, filePath: string, line?: number) => void;
  /** Opens lines in Changes: the code a section leaves out that no section shows (#563). */
  onOpenChangesFile?: (target: ChangesFileTarget) => void;
}

/** Mount expensive diagram frames before they enter the reading viewport, once per section. */
function DeferredDiagram({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(!enabled);
  useEffect(() => {
    const element = host.current;
    if (ready || !element) return;
    // Observe against the nearest scroller. With the implicit viewport root, rootMargin does not
    // extend a nested scroller's clip, so a diagram below the reading pane's fold never mounted
    // until it was scrolled into view, and a short window could leave it unrendered.
    let root = element.parentElement;
    while (root && !/(auto|scroll)/.test(getComputedStyle(root).overflowY)) root = root.parentElement;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setReady(true);
          observer.disconnect();
        }
      },
      { root, rootMargin: '900px' }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ready]);
  return (
    <div ref={host} className="explanation-diagram" style={!ready ? { minHeight: 220 } : undefined}>
      {ready ? children : null}
    </div>
  );
}

// Format a file's last-modified date as a human-readable age badge.
// Returns strings like "2y old", "5mo old", "14d old", or null for
// new files or missing data.
function formatFileAge(lastModified: string | null | undefined): string | null {
  if (!lastModified) return null;
  const ms = Date.now() - new Date(lastModified).getTime();
  const days = Math.floor(ms / 86400000);
  if (days >= 365) return `${Math.floor(days / 365)}y old`;
  if (days >= 30) return `${Math.floor(days / 30)}mo old`;
  if (days >= 1) return `${days}d old`;
  return null; // modified today — not worth showing
}

/** How long a jump to a line waits for its file's diff to draw its rows before it says the line is missing. */
const LINES_PENDING_MS = 3_000;
/** Preview only the referenced line, without scrolling, expanding a file or marking the check done. */
function CheckSource({ path, line, label, open, children }: { path: string; line: number; label: string; open: () => void; children: ReactNode }) {
  const preview = useRef<HTMLElement | null>(null);
  const clear = useCallback(() => {
    preview.current?.removeAttribute('data-check-preview');
    preview.current = null;
  }, []);
  useEffect(() => clear, [clear, path, line]);
  function show(button: HTMLElement) {
    clear();
    const code = button.closest('.explanation-section')?.querySelector<HTMLElement>('.explanation-section-code');
    if (!code) return;
    preview.current = findReviewLine(code, path, line);
    preview.current?.setAttribute('data-check-preview', '');
  }
  return (
    <span className="linked-check"
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseLeave={clear}
    >
      {children}
      <button
        type="button"
        className="review-check-source"
        title={`Show ${label} at line ${line}`}
        onFocus={(event) => show(event.currentTarget)}
        onBlur={clear}
        onClick={open}
      >
        <CornerDownRight size={13} aria-hidden="true" />
        {label} · L{line}
      </button>
    </span>
  );
}

// Small icon button that copies the given text to clipboard and
// flips to a check mark (or an error mark when the clipboard write
// fails) for ~1.5s as confirmation. Title attribute doubles as the
// tooltip. Visible but quiet — brightens on hover and focus-visible
// for keyboard users.
function CopyPromptButton({ prompt, className = '' }: { prompt: string; className?: string }) {
  const { state, copy } = useCopyToClipboard();
  const label =
    state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed — click to retry' : 'Copy as agent prompt';
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        copy(prompt);
      }}
      title={label}
      aria-label={label}
      className={`inline-flex items-center shrink-0 text-muted-foreground/70 hover:text-foreground focus-visible:text-foreground transition-colors align-middle ${className}`}
    >
      {state === 'copied' ? (
        <Check className="h-3 w-3" />
      ) : state === 'failed' ? (
        <CopyX className="h-3 w-3 text-destructive" />
      ) : (
        <Copy className="h-3 w-3" />
      )}
    </button>
  );
}

// djb2 — a tiny, stable string hash. Used as the trailing segment of
// each checkbox's localStorage key so a reviewer's ticks survive
// layout/renderer changes (bullet vs inline, prose-split reshape).
function hashText(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function checkKey(slideId: string, text: string): string {
  return `${slideId}:${hashText(text.trim())}`;
}

// Persistent "I've verified this" checkbox for a single item in the
// "What to check" callout. Renders a native input (for real keyboard
// semantics) styled to match the brand accent, plus a line-through
// strike when checked so skimming back over the list the eye knows
// what's already been done.
function CheckTodo({
  storageKey,
  checked,
  onToggle,
  children,
}: {
  storageKey: string;
  checked: boolean;
  onToggle: (key: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="check-todo">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => {
          e.stopPropagation();
          onToggle(storageKey);
        }}
        onClick={(e) => e.stopPropagation()}
        className="check-todo-input"
        aria-label={checked ? 'Mark check not done' : 'Mark check done'}
      />
      <span className={checked ? 'check-todo-done' : ''}>{children}</span>
    </label>
  );
}

function renderReviewChecks(
  checks: ReviewCheck[] | undefined,
  reviewFocus: string | null,
  anchorable: Set<string>,
  onCheckClick: (check: ReviewCheck) => void,
  slideId: string,
  slideTitle: string,
  prUrl: string,
  checkedChecks: Set<string>,
  onToggleCheck: (key: string) => void,
  review?: ReviewGuide
): ReactNode {
  const todoFor = (text: string, children: ReactNode, check?: ReviewCheck): ReactNode => {
    const key = checkKey(slideId, text);
    const path = check?.filePath;
    const todo = (
      <CheckTodo storageKey={key} checked={checkedChecks.has(key)} onToggle={onToggleCheck}>
        {check ? (
          <span className="cursor-pointer" onClick={(event) => {
            event.preventDefault(); // Following the source must not toggle the enclosing checkbox.
            onCheckClick(check);
          }}>{children}</span>
        ) : children}
      </CheckTodo>
    );
    if (!path || !check?.startLine) return todo;
    return (
      <CheckSource path={path} line={check.startLine} label={review ? sourceForPath(review, path).path : path}
        open={() => onCheckClick(check)}>
        {todo}
      </CheckSource>
    );
  };
  const copyFor = (text: string, filePath?: string | null, startLine?: number | null) => {
    const origin = review && filePath ? sourceForPath(review, filePath) : undefined;
    return (
      <CopyPromptButton
        prompt={buildAgentPrompt(text, slideTitle, origin?.member?.url ?? prUrl, origin?.path ?? filePath, startLine)}
        className="ml-2"
      />
    );
  };
  // Multi-item structured: custom bulleted list, per-item click
  // affordance for anchored checks.
  if (checks && checks.length > 1) {
    return (
      <>
        <p className="slide-prose">
          <span className="editorial-label">What to check.</span>
        </p>
        <ul className="slide-prose review-checks-list mt-1.5">
          {checks.map((check, i) => {
            const isClickable = isAnchorable(check, anchorable);
            return (
              <li key={i} className="review-checks-item">
                {todoFor(check.text, check.text, isClickable ? check : undefined)}
                {copyFor(check.text, isClickable ? check.filePath : null, isClickable ? check.startLine : null)}
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  // Single structured check. If its text is actually several
  // sentences crammed together, split into bullets. If just long,
  // promote to a block through Markdown. Otherwise keep the inline
  // run-in label + sentence.
  if (checks && checks.length === 1) {
    const check = checks[0];
    const isClickable = isAnchorable(check, anchorable);
    const packed = looksLikePackedList(check.text);
    const longText = check.text.length > 180;
    const split = longText || packed ? splitIntoProseChecks(check.text) : [check.text];
    if (split.length > 1) {
      // Prose-split into multiple sentences → render as bulleted
      // list. The anchor click (when present) applies to every
      // bullet; the whole check points at one line.
      return (
        <>
          <p className="slide-prose">
            <span className="editorial-label">What to check.</span>
          </p>
          <ul className="slide-prose review-checks-list mt-1.5">
            {split.map((sentence, i) => (
              <li key={i} className="review-checks-item">
                {todoFor(
                  sentence,
                  <Markdown className="review-focus-markdown">{sentence}</Markdown>, isClickable ? check : undefined
                )}
                {copyFor(sentence, isClickable ? check.filePath : null, isClickable ? check.startLine : null)}
              </li>
            ))}
          </ul>
        </>
      );
    }
    if (packed || longText) {
      return (
        <>
          <p className="slide-prose">
            <span className="editorial-label">What to check.</span>
          </p>
          <div className="slide-prose mt-1.5">
            {todoFor(
              check.text,
              <Markdown className="review-focus-markdown">{check.text}</Markdown>, isClickable ? check : undefined
            )}
            {copyFor(check.text, isClickable ? check.filePath : null, isClickable ? check.startLine : null)}
          </div>
        </>
      );
    }
    return (
      <p className="slide-prose">
        <span className="editorial-label">What to check.</span>{' '}
        <span className="review-focus-content">
          {todoFor(check.text, check.text, isClickable ? check : undefined)}
        </span>
        {copyFor(check.text, isClickable ? check.filePath : null, isClickable ? check.startLine : null)}
      </p>
    );
  }

  // Fallback: render reviewFocus. The model is told to format it as
  // a markdown bullet list, so route it through <Markdown> — that way
  // "- item1\n- item2" actually renders as a list, and a paragraph
  // still renders as a paragraph. Try prose-splitting first to catch
  // packed-in-prose fallbacks.
  const focus = reviewFocus ?? '';
  if (!focus.trim()) {
    return (
      <p className="slide-prose">
        <span className="editorial-label">What to check.</span>
      </p>
    );
  }
  if (looksLikePackedList(focus) || focus.length > 180) {
    const split = splitIntoProseChecks(focus);
    if (split.length > 1) {
      return (
        <>
          <p className="slide-prose">
            <span className="editorial-label">What to check.</span>
          </p>
          <ul className="slide-prose review-checks-list mt-1.5">
            {split.map((sentence, i) => (
              <li key={i} className="review-checks-item">
                {todoFor(sentence, <Markdown className="review-focus-markdown">{sentence}</Markdown>)}
                {copyFor(sentence)}
              </li>
            ))}
          </ul>
        </>
      );
    }
    return (
      <>
        <p className="slide-prose">
          <span className="editorial-label">What to check.</span>
        </p>
        <div className="slide-prose mt-1.5">
          {todoFor(focus, <Markdown className="review-focus-markdown">{focus}</Markdown>)}
          {copyFor(focus)}
        </div>
      </>
    );
  }
  return (
    <p className="slide-prose">
      <span className="editorial-label">What to check.</span>{' '}
      <span className="review-focus-content">{todoFor(focus, <>{focus}</>)}</span>
      {copyFor(focus)}
    </p>
  );
}

// Mounted only in short mode, so switching back to full text resets per-topic reveals.
function TopicLength() {
  const [expanded, setExpanded] = useState(false);
  return (
    <button
      type="button"
      className="topic-length"
      aria-expanded={expanded}
      onClick={(event) => {
        keepInPlace(event.currentTarget);
        setExpanded(!expanded);
      }}
    >
      {expanded ? 'Show less' : 'Show full text'}
    </button>
  );
}

/**
 * A section of the Explanation, narrative or code. It renders again only when what it shows changes: its function props
 * keep their identity across the page's renders (lib/stable-props.ts), so a render of the PR view above it, for the
 * queue's polling or a status tick, does not render every section and its diffs again.
 */
export function SlideView(props: SlideViewProps) {
  const stable = useStableCallbacks(props);
  const previous = useRef<SlideViewProps>(undefined);
  if (typeof window !== 'undefined' && window.__countRenders) countRenderCause('SlideView', changedProps(previous.current, stable).filter((key) => key !== '(first render)'));
  previous.current = stable;
  return <SlideViewMemo {...stable} />;
}

const SlideViewMemo = memo(SlideViewContent);

function SlideViewContent({
  presentation,
  showDiffControls = true,
  onInspectCode,
  review,
  chatOpen = false,
  rightSlot,
  slide,
  slideNumber,
  totalSlides,
  prUrl,
  checkedChecks,
  onToggleCheck,
  pendingComments,
  commentCallbacks,
  diffLayout,
  onDiffLayoutChange,
  diffAppearance = DEFAULT_DIFF_APPEARANCE,
  onDiffAppearanceChange,
  onAskQuestion,
  shorter,
  onExplore,
  onAskAboutSelection,
  suggestionChat,
  viewMode = 'split',
  fileMetadataMap,
  gitFileUrlBase,
  excludedFiles,
  isReviewed,
  onMarkReviewed,
  onToggleReviewed,
  viewedFiles,
  onFileViewedChange,
  viewedParts,
  sectionViewed,
  sinceReadBadge,
  onSectionViewedChange,
  onSectionViewedNext,
  onFileViewedNext,
  viewedEnd,
  onContinue,
  nextTopicTitle,
  showReviewSuggestions = true,
  showInlineExplanations = true,
  onShowInlineExplanationsChange,
  onOpenSection,
  onOpenChangesFile,
}: SlideViewProps) {
  countRender('SlideView');
  const [diagramOpen, setDiagramOpen] = useState(false);
  useEffect(() => setDiagramOpen(false), [slide.id]);
  const narrativeScroll = useSessionScroll(`${slide.id}:narrative`);
  const codeScroll = useSessionScroll(`${slide.id}:code`);
  const focusScroll = useSessionScroll(`${slide.id}:focus`);
  const typeConfig = safeConfigLookup(slideTypeConfig, slide.slideType, slideTypeConfig.foundation);
  const Icon = typeConfig.icon;
  const contextLines = diffContextLines(diffAppearance);
  // This section's number in the reader, and where every slice of the explanation shows (#563).
  const sectionNumber = useMemo(() => {
    const index = review?.slides.findIndex((s) => s.id === slide.id) ?? -1;
    return index >= 0 ? index + 1 : slideNumber;
  }, [review?.slides, slide.id, slideNumber]);
  const owners = useMemo(() => (review ? sliceOwners(review.slides) : undefined), [review?.slides]);
  // Hunks keep their reading order: a file the order returns to gets another block (lib/slide-file-groups.ts). A
  // block's slices show only their ranges (#563), with the changes left out between them hidden in labelled gaps.
  const groupedHunks = useMemo(() => {
    const groups: (SlideFileGroup & { entries: DiffHunk[]; hidden: HiddenChange[]; context?: Map<number, string> })[] =
      groupSlideHunks(slide.diffHunks).map((group) => {
        const ranged = rangeBlockHunks(group.hunks, { context: contextLines, owners, section: sectionNumber });
        return { ...group, hunks: ranged.hunks, entries: group.hunks, hidden: ranged.hidden, context: ranged.context };
      });
    for (const filePath of slide.affectedFiles) {
      if (imageMimeType(filePath) && !groups.some((group) => group.filePath === filePath))
        groups.push({ filePath, hunks: [], run: 0, key: filePath, entries: [], hidden: [] });
    }
    return groups;
  }, [slide.diffHunks, slide.affectedFiles, contextLines, owners, sectionNumber]);
  // Where each block's outline is kept for the Symbols line under the prose (SectionSymbols), and what it is for: the
  // code column's diffs publish their outlines under these keys, scoped by review (slide ids repeat across reviews).
  const reviewScope = review?.reviewId ?? review?.prUrl ?? '';
  const outlineKey = useCallback((key: string) => `${reviewScope}\u0000${slide.id}\u0000${key}`, [reviewScope, slide.id]);
  // The PR's repository may set noise switches of its own (Settings › Repositories): the topic's diffs get them through
  // the appearance they read, as Changes does.
  const noiseFilter = useNoiseFilter(diffAppearance, review?.prUrl);
  const shownAppearance = useMemo(() => ({ ...diffAppearance, hide: savedSwitches(noiseFilter) }), [diffAppearance, noiseFilter]);
  const repositorySwitches = useRepositorySettings().settings[repositoryKey(repositoryOfUrl(review?.prUrl) ?? '')]?.noiseSwitches;
  const inspects = !!onInspectCode;
  const symbolBlocks = useMemo(() => {
    if (presentation !== 'narrative' || !inspects) return [];
    const settings = currentCodeIntelligence();
    return groupedHunks.map(({ key, filePath, hunks }) => {
      // A block whose diff can have an outline: a file with a grammar, on in Settings, read from its PR's revision.
      const path = review ? reviewDiffSource(review, filePath)?.path : undefined;
      const outlined =
        !!path &&
        !!syntaxLanguage(path) &&
        pathEnabled(settings, path) &&
        !pathFileKinds(path).generated.value &&
        !hunks.some((hunk) => hunk.content.includes(LFS_VERSION));
      return { key: outlineKey(key), filePath, signature: outlineSignature(hunks, noiseFilter), outlined };
    });
  }, [presentation, inspects, groupedHunks, outlineKey, noiseFilter, review]);
  // Per file: its blocks' keys and all of its hunks; per block: the changes its file's other blocks show.
  const files = useMemo(() => slideFiles(groupedHunks), [groupedHunks]);
  const elsewhere = useMemo(
    () => elsewhereChanges(groupedHunks, (filePath) => fileMetadataMap?.get(filePath)?.status),
    [groupedHunks, fileMetadataMap]
  );
  // Code-class tags per file (lib/hunk-tags.ts): the file's rule and this section's saved tags, by place, as Changes
  // finds them, so a hunk reads the same in both.
  const kindOverrides = useFileKindOverrides();
  const fileTags = useMemo(() => {
    const places = slideTagPlaces(slide);
    const out = new Map<string, DiffHunkTags>();
    for (const { filePath } of groupedHunks) {
      if (out.has(filePath)) continue;
      // The same kinds and overrides Changes reads (lib/hunk-tags-changes.ts).
      const fileRule = review ? explanationFileRule(review, filePath, kindOverrides) : ruleHunkTag({ category: fileCategory(filePath) });
      const filePlaces = places.get(filePath);
      out.set(filePath, { ...(fileRule ? { fileRule } : {}), ...(filePlaces ? { places: filePlaces } : {}) });
    }
    return out;
  }, [slide.diffHunks, slide.hunkTags, groupedHunks, review, kindOverrides]);
  // Other sections that show parts of this section's files (#560).
  const otherSections = useMemo(() => otherFileSections(review?.slides ?? [], slide.id), [review?.slides, slide.id]);
  const keysOf = useCallback((filePath: string) => files.get(filePath)?.keys ?? [filePath], [files]);
  // Placeholder heights for files that content-visibility skips; `auto` keeps the real height once a file is seen.
  const fileEstimates = useMemo(
    () =>
      new Map(
        groupedHunks.map(({ key, filePath, hunks, run }) => {
          const rows = review ? fileBlockRows(review, filePath) : undefined;
          return [
            key,
            estimateFileBlockHeight(hunks, {
              status: fileMetadataMap?.get(filePath)?.status,
              contextLines,
              source: rows?.source,
              discussion: run === 0 && rows?.discussion,
            }),
          ];
        })
      ),
    [groupedHunks, fileMetadataMap, contextLines, review]
  );
  // With parts (#564), a section is done when every part of its files it owns is seen.
  const allFilesViewed =
    groupedHunks.length > 0 &&
    groupedHunks.every(({ filePath }) =>
      viewedParts ? viewedParts.partSeen(filePath, sectionNumber) : viewedFiles?.has(filePath)
    );
  const onlyParts = allFilesViewed && groupedHunks.some(({ filePath }) => !viewedFiles?.has(filePath));
  const isLastTopic = slideNumber === totalSlides;
  const rightPanelRef = useRef<HTMLDivElement>(null);
  // Each file's header, for its hunk headers to pin under (ChangesDiff).
  const headerRefs = useRef(new Map<string, RefObject<HTMLElement | null>>());
  const fileContentId = useId();
  const [fileExpansion, setFileExpansion] = useSessionDraft<Record<string, boolean>>(`file-expansion:${slide.id}`, {});
  const [explanationNotice, setExplanationNotice] = useState('');
  const inlineExplanations = useMemo(
    () =>
      normalizeInlineExplanations(
        slide.inlineExplanations,
        slide.diffHunks,
        review?.changedFiles ?? (fileMetadataMap ? [...fileMetadataMap.values()] : undefined)
      ),
    [slide.inlineExplanations, slide.diffHunks, review?.changedFiles, fileMetadataMap]
  );
  // The explanation's symbol notes on this section's files; each diff shows those of the symbols it shows changes of.
  // By file, so each diff keeps the same list from render to render.
  const symbolNotes = useMemo(() => {
    const files = new Set(slide.diffHunks.map((hunk) => hunk.filePath));
    const byFile = new Map<string, SymbolNote[]>();
    for (const note of shownSymbolNotes(review?.symbolNotes))
      if (files.has(note.filePath)) byFile.set(note.filePath, [...(byFile.get(note.filePath) ?? []), note]);
    return byFile;
  }, [review?.symbolNotes, slide.diffHunks]);
  // Whether any of them shows in this section's hunks: only then does the section offer the checkbox for them.
  const placesSymbolNotes = useMemo(
    () => symbolNotes.size > 0 && placedSymbolNotes([...symbolNotes.values()].flat(), slide.diffHunks).length > 0,
    [symbolNotes, slide.diffHunks]
  );
  const [narrow, setNarrow] = useState(() => !presentation && window.matchMedia('(max-width: 1000px)').matches);
  const [narrowPane, setNarrowPane] = useState<'explanation' | 'code'>('explanation');
  useEffect(() => {
    // A single presentation, as in the Explanation, never switches panes. Re-rendering every section and its diffs
    // when the window crosses 1000px cost about 450 ms in one resize step.
    if (presentation) return;
    const media = window.matchMedia('(max-width: 1000px)');
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [presentation]);
  const hasRightSlot = !!rightSlot;
  useEffect(() => {
    if (hasRightSlot) setNarrowPane('code');
  }, [hasRightSlot]);
  useEffect(() => {
    if (chatOpen) setNarrowPane('code');
  }, [chatOpen]);

  const chapterNumber = slideNumber.toString().padStart(2, '0');
  const fileCount = slide.affectedFiles.length;
  const fileCountLabel = fileCount === 0 ? 'no files' : `${fileCount} ${fileCount === 1 ? 'file' : 'files'}`;

  // When a review-check click can't be resolved to a visible diff line
  // (rare, because we also pre-filter at render time), surface a brief
  // muted note below the callout so the user isn't left guessing why
  // the click did nothing. Cleared after ~3s.
  const [anchorMiss, setAnchorMiss] = useState<{ filePath: string; line: number; at: number } | null>(null);

  // Auto-clear the miss notice so it doesn't linger past the moment
  // the user expects feedback.
  useEffect(() => {
    if (!anchorMiss) return;
    const t = setTimeout(() => {
      setAnchorMiss((current) => (current && current.at === anchorMiss.at ? null : current));
    }, 3000);
    return () => clearTimeout(t);
  }, [anchorMiss]);

  // Which `{filePath, line}` anchors can actually resolve inside THIS
  // slide's diff hunks. Used to pre-filter click affordances so we
  // never render a clickable-looking check that will silently fail.
  const anchorable = useMemo(() => buildAnchorableSet(slide.diffHunks), [slide.diffHunks]);

  // The latest jump to a check's line. A jump still waiting for its line stops once a newer one starts, the slide
  // changes or the view unmounts, so an older click can't scroll and mark after a newer one.
  const checkJump = useRef(0);
  useEffect(
    () => () => {
      checkJump.current++;
    },
    [slide.id]
  );
  const handleCheckClick = useCallback(
    (check: ReviewCheck, waiting?: { token: number; since: number }) => {
      if (!check.filePath || !check.startLine) return;
      const token = waiting?.token ?? ++checkJump.current;
      const current = () => checkJump.current === token;
      if (!current()) return;
      if (onInspectCode) {
        onInspectCode(check.filePath, check.startLine);
        return;
      }
      const filePath = check.filePath;
      // Read again on each try: the code pane can be replaced while a jump waits for its rows.
      const container = rightPanelRef.current;
      if (!container?.isConnected) {
        // A waiting jump whose pane went away says so, rather than dropping the click.
        if (waiting) setAnchorMiss({ filePath, line: check.startLine, at: Date.now() });
        return;
      }

      const target = findReviewLine(container, check.filePath, check.startLine);

      if (!target) {
        // A line inside a quiet change (#396) shows once its bar opens: try again after the diff renders.
        if (openReviewLine(container, check.filePath, check.startLine)) {
          let frames = 0;
          const retry = () => {
            if (!current()) return;
            if (findReviewLine(container, filePath, check.startLine as number))
              handleCheckClickRef.current(check, { token, since: performance.now() });
            else if (frames++ < 30) requestAnimationFrame(retry);
            else setAnchorMiss({ filePath, line: check.startLine as number, at: Date.now() });
          };
          requestAnimationFrame(retry);
          return;
        }
        // The file's diff is still drawing its rows (#447: a mechanism's Show supporting code, clicked as the code
        // opened, found no line and marked nothing). Try again once it has drawn them, not after a fixed number of frames.
        const since = waiting?.since ?? performance.now();
        if (reviewLinesPending(container, filePath, check.startLine) && performance.now() - since < LINES_PENDING_MS) {
          requestAnimationFrame(() => {
            if (current()) handleCheckClickRef.current(check, { token, since });
          });
          return;
        }
        setAnchorMiss({ filePath: check.filePath, line: check.startLine, at: Date.now() });
        return;
      }

      setNarrowPane('code');
      setFileExpansion((current) => ({
        ...current,
        ...Object.fromEntries(keysOf(filePath).map((key) => [key, true])),
      }));
      requestAnimationFrame(() => {
        // Expanding a file can replace the diff's line nodes. Resolve after that render.
        const line = findReviewLine(container, filePath, check.startLine as number);
        if (!line?.isConnected || !current()) return;
        line.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // The same "here" as a pinned crumb's jump in Changes (lib/diff-here.ts).
        markHere([line]);
      });
    },
    [onInspectCode, keysOf]
  );
  const handleCheckClickRef = useRef(handleCheckClick);
  handleCheckClickRef.current = handleCheckClick;

  // ── Shared content blocks ── Extracted so both split and focus
  // modes can render the same narrative and diff content without
  // duplicating JSX. The layout wrapper changes; the content doesn't.

  // An ```excerpt fence in the narrative shows its lines from this section's own hunks (lib/explanation-excerpts.ts),
  // cut as the code column cuts them. Saved narratives are checked again here: the limit, clamps and unclosed fences.
  const excerptScope = useMemo(
    () => ({ context: contextLines, owners, section: sectionNumber }),
    [contextLines, owners, sectionNumber]
  );
  // Term markers become the explanation's defined terms; an undefined one reads as plain text (lib/explanation-terms.ts).
  const terms = useMemo(() => normalizeReviewTerms(review?.terms), [review?.terms]);
  // The narrative and its optional details share the section's excerpt limit (lib/explanation-excerpts.ts).
  const sectionText = useMemo(
    () => normalizeSectionExcerpts({ narrative: slide.narrative, details: slide.details }, slide.diffHunks, excerptScope),
    [slide.narrative, slide.details, slide.diffHunks, excerptScope]
  );
  // Finding references become citation chips; one the explanation did not save is removed (lib/finding-chips.ts).
  const findings = review?.findings;
  const narrative = useMemo(
    () => explanationMarkdown(sectionText.narrative, { findings }, terms),
    [sectionText.narrative, terms, findings]
  );
  const details = useMemo(
    () => (sectionText.details ? explanationMarkdown(sectionText.details, { findings }, terms) : undefined),
    [sectionText.details, terms, findings]
  );
  // Details render their Markdown, and any excerpt's diff, only once opened; closed, the section stays light.
  const [detailsOpen, setDetailsOpen] = useState(false);
  useEffect(() => setDetailsOpen(false), [slide.id]);
  // Diagram evidence that does not land in this section's code, as its column cuts it, is dropped (lib/diagram-evidence.ts):
  // saved diagrams lose a stale Show code link instead of offering one that goes nowhere.
  const diagrams = useMemo(
    () =>
      sectionDiagramEvidence(
        { svgIllustration: slide.svgIllustration, mechanism: slide.mechanism, d2Diagram: slide.d2Diagram },
        slide.diffHunks,
        excerptScope
      ),
    [slide.svgIllustration, slide.mechanism, slide.d2Diagram, slide.diffHunks, excerptScope]
  );
  // The section's diagrams (lib/explanation-diagrams.ts): its own, or one mapped from an older saved diagram. A
  // single-section explanation has no overview, so the overview's diagrams join its stack, architecture first.
  const diagramPlaces = useMemo(() => {
    const own = { placeId: slide.id, diagrams: readExplanationDiagrams(slide), plan: slide.diagramPlan };
    if (!review || !singleSection(review)) return [own];
    const overview = {
      placeId: 'overview',
      diagrams: readExplanationDiagrams({ id: 'overview', diagrams: review.overviewDiagrams ?? [] }),
      plan: review.overviewDiagramPlan,
    };
    return [overview, own];
  }, [slide, review]);
  const showDiagramCode = useCallback(
    (link: DiagramLink) => handleCheckClick({ filePath: link.filePath, startLine: link.startLine, text: '' }),
    [handleCheckClick]
  );
  const canShowDiagramCode = useCallback(
    (link: DiagramLink) => isAnchorable({ filePath: link.filePath, startLine: link.startLine, text: '' }, anchorable),
    [anchorable]
  );
  const openDiagramInChanges = useMemo(
    () =>
      onOpenChangesFile
        ? (link: DiagramLink) => {
            const { member, path } = review ? sourceForPath(review, link.filePath) : { member: undefined, path: link.filePath };
            onOpenChangesFile({ url: member?.url ?? prUrl, headSha: member?.headSha ?? review?.headSha, path, line: link.startLine, side: 'after' });
          }
        : undefined,
    [onOpenChangesFile, review, prUrl]
  );
  // The section's Postgres migrations: a schema card drawn by code (components/SchemaDiagramCard.tsx), the same cards
  // as Changes shows. Grouped by PR, since a stack's members each have their own revisions.
  const schemaGroups = useMemo(() => sectionSchemaGroups(review, slide.affectedFiles, prUrl), [slide.affectedFiles, review, prUrl]);
  const schemaCard = schemaGroups.length > 0 && (
    <SchemaDiagramCard
      groups={schemaGroups}
      onJump={(filePath, line, side) => {
        if (side === 'after' && isAnchorable({ filePath, startLine: line, text: '' }, anchorable))
          handleCheckClick({ filePath, startLine: line, text: '' });
        else if (onOpenChangesFile) {
          const { member, path } = review ? sourceForPath(review, filePath) : { member: undefined, path: filePath };
          onOpenChangesFile({ url: member?.url ?? prUrl, headSha: member?.headSha ?? review?.headSha, path, line, side });
        }
      }}
    />
  );
  // A single-section explanation has no overview: the PR's dependency graph joins its stack, as the overview's
  // diagrams do (components/ExplanationReader.tsx shows it in the overview otherwise).
  const singleReview = review && singleSection(review) ? review : undefined;
  const graphState = useReviewDependencyGraph(singleReview, !!singleReview);
  // The section's nearest scrolling ancestor is the Explanation's document.
  const graphScroller = useCallback(() => {
    let element = rightPanelRef.current?.parentElement ?? null;
    while (element && !/(auto|scroll)/.test(getComputedStyle(element).overflowY)) element = element.parentElement;
    return element;
  }, []);
  const graphShown = useInsertWithoutShift(
    graphState?.status === 'ready' && graphState.graph.overview,
    graphScroller,
    `${singleReview?.prUrl ?? ''}\u0000${singleReview?.baseSha ?? ''}\u0000${singleReview?.headSha ?? ''}`
  );
  const openFullGraph = useMemo(
    () => (onOpenChangesFile && singleReview && !isLocalUrl(singleReview.prUrl) ? () => onOpenChangesFile({ url: singleReview.prUrl, headSha: singleReview.headSha, path: '', dependencies: true }) : undefined),
    [onOpenChangesFile, singleReview]
  );
  const dependencyCard = graphShown && graphState?.status === 'ready' && (
    <DependencyGraphCard graph={graphState.graph} canShowCode={canShowDiagramCode} onShowCode={showDiagramCode} onOpenInChanges={openDiagramInChanges} onOpenFull={openFullGraph} />
  );
  const diagramStack = (schemaCard || dependencyCard || diagramPlaces.some((place) => place.diagrams.length > 0 || !!place.plan)) && (
    <DiagramStack
      schema={schemaCard || undefined}
      dependencies={dependencyCard || undefined}
      places={diagramPlaces}
      reviewId={review?.draft ? undefined : review?.reviewId}
      foldKey={`${review?.prUrl ?? ''}\u0000${review?.headSha ?? ''}`}
      variant="section"
      canShowCode={canShowDiagramCode}
      onShowCode={showDiagramCode}
      onOpenInChanges={openDiagramInChanges}
    />
  );
  const renderExcerpt = useCallback(
    (body: string) => (
      <ExplanationExcerpt
        body={body}
        hunks={slide.diffHunks}
        scope={excerptScope}
        review={review}
        fileMetadataMap={fileMetadataMap}
        appearance={diffAppearance}
        onInspectCode={onInspectCode}
      />
    ),
    [slide.diffHunks, excerptScope, review, fileMetadataMap, diffAppearance, onInspectCode]
  );
  // What this section could not determine (lib/explanation-cant-tell.ts), at the end of its text. Empty from saved
  // facts today: the hook a per-section research coverage source will feed through `explanationCantTell`'s `extra`.
  const cantTell = useMemo(
    () =>
      presentation !== 'code' && review
        ? explanationCantTell(review).sections[sectionNumber - 1]?.map((item) => item.text)
        : undefined,
    [presentation, review, sectionNumber]
  );

  const narrativeContent = (
    <div className="review-narrative px-8 py-10 flex flex-col gap-6">
      {presentation === 'narrative' && totalSlides > 1 && (
        <div className="sr-only">Section {sectionNumber} of {totalSlides}</div>
      )}
      {!presentation && (
        <div className="slide-chapter select-text">
          <span>Topic {chapterNumber}</span>
          <span aria-hidden="true">·</span>
          <span>{fileCountLabel}</span>
          <span aria-hidden="true">·</span>
          <span className={typeConfig.className}>
            <Icon className="inline h-3 w-3 -translate-y-px mr-1" aria-hidden="true" />
            {typeConfig.label}
          </span>
        </div>
      )}

      <h2 className="slide-title select-text">
        {slide.title}
        {sinceReadBadge && (
          <>
            {' '}
            <SinceReadBadge change={sinceReadBadge} />
          </>
        )}
      </h2>

      <TermSectionContext.Provider value={slide.id}>
        <ExcerptContext.Provider value={renderExcerpt}>
          <NarrativeCheckContext.Provider value={slide.narrativeChecks}>
            <Markdown className="slide-prose select-text topic-narrative">{narrative}</Markdown>
            {shorter && <TopicLength />}
          </NarrativeCheckContext.Provider>
          {details && (
            <details
              className="explanation-details"
              open={detailsOpen}
              onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
            >
              <summary>More detail</summary>
              {detailsOpen && <Markdown className="slide-prose select-text">{details}</Markdown>}
            </details>
          )}
        </ExcerptContext.Provider>
      </TermSectionContext.Provider>
      <ExplanationCantTell items={cantTell} />

      {/* Saved D2 diagrams and mechanisms keep their place in the prose. Mermaid and SVG diagrams sit above the code
          (DiagramStack), or here when the section has no code column. */}
      {!slide.svgIllustration && (slide.mechanism || slide.d2Diagram?.source) && (
        <DeferredDiagram enabled={presentation === 'narrative'}>
          {diagrams.mechanism ? (
            <MechanismDiagram
              key={slide.id}
              scene={diagrams.mechanism}
              expanded={diagramOpen}
              onExpandedChange={setDiagramOpen}
              canShowCode={(source) => isAnchorable({ ...source, text: '' }, anchorable)}
              onShowCode={(source) => handleCheckClick({ ...source, text: '' })}
            />
          ) : (
            diagrams.d2Diagram?.source && (
              <D2Diagram
                key={slide.id}
                diagram={diagrams.d2Diagram}
                title={slide.title}
                expanded={diagramOpen}
                onExpandedChange={setDiagramOpen}
                canShowCode={(source) => isAnchorable({ ...source, text: '' }, anchorable)}
                onShowCode={(source) => handleCheckClick({ ...source, text: '' })}
              />
            )
          )}
        </DeferredDiagram>
      )}
      {presentation === 'narrative' && !slide.diffHunks.length && !slide.shownIn?.length && diagramStack}

      {onExplore &&
        !slide.mechanism &&
        !slide.svgIllustration &&
        (slide.explainerIdea ||
          slide.explainer ||
          (slide.explainerIdea === undefined && slide.diffHunks.length > 0)) && (
          <div className="interactive-explanation-prompt my-6 py-4 border-y border-border flex flex-col items-start gap-3">
            <div>
              <p className="sr-only">Interactive explanation</p>
              <p className="editorial-label">
                {slide.explainerIdea?.title ?? slide.explainer?.title ?? 'Explore this change'}
              </p>
              <p className="slide-meta mt-1">
                {slide.explainerIdea?.description ??
                  slide.explainer?.description ??
                  'Build an interactive diagram to explain the code in this topic.'}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={onExplore}
              data-explore-explainer={slide.explainer ? 'open' : 'create'}
              title={
                slide.explainer
                  ? 'Open the saved interactive explanation without generating it again'
                  : 'Generate an interactive diagram for this topic'
              }
              className="mt-1"
            >
              {slide.explainer ? 'Open interactive explanation' : 'Create interactive explanation'}
            </Button>
          </div>
        )}

      {slide.educationNotes && slide.educationNotes.length > 0 && (
        <aside className="education-notes select-text" aria-label="Background concepts">
          {slide.educationNotes.map((note, i) => (
            <div key={i} className="flex flex-col gap-1">
              <span className="slide-meta">Background</span>
              <p className="slide-prose">
                <span className="editorial-label">{note.concept}.</span> {note.explanation}
              </p>
            </div>
          ))}
        </aside>
      )}

      {slide.affectedFiles.length > 0 && (
        <SlideFileList
          key={slide.id}
          files={slide.affectedFiles}
          review={review}
          excludedFiles={excludedFiles}
          gitFileUrlBase={gitFileUrlBase}
          onInspectCode={onInspectCode}
        />
      )}

      {showReviewSuggestions && (!!slide.reviewChecks?.length || !!slide.reviewFocus?.trim()) && (
        <div className="editorial-callout select-text">
          {renderReviewChecks(
            slide.reviewChecks,
            slide.reviewFocus,
            anchorable,
            handleCheckClick,
            slide.id,
            slide.title,
            prUrl,
            checkedChecks,
            onToggleCheck,
            review
          )}
          {anchorMiss && (
            <p className="slide-meta mt-2" role="status" aria-live="polite">
              Line {anchorMiss.line} in <span className="font-mono">{anchorMiss.filePath}</span> isn't in this slide's
              visible diff.
            </p>
          )}
        </div>
      )}

      {onAskQuestion && (
        <Button
          className="topic-ask"
          variant="ghost"
          size="sm"
          title={`Ask about ${slide.title}`}
          onClick={(event) => onAskQuestion(event.currentTarget)}
        >
          <WorkbenchIcon name="chat" /> Ask about this
        </Button>
      )}

      {sectionViewed && sectionViewed !== 'empty' && onSectionViewedChange && (
        <div className="explanation-section-viewed" data-state={sectionViewed}>
          <label
            title={
              viewedParts
                ? 'Marks this section’s part of each of its files as seen. A file is Viewed when every part is seen.'
                : 'Marks every file in this section as viewed'
            }
          >
            <input
              type="checkbox"
              ref={(input) => {
                if (input) input.indeterminate = sectionViewed === 'some';
              }}
              checked={sectionViewed === 'all'}
              aria-checked={sectionViewed === 'some' ? 'mixed' : undefined}
              onChange={(event) => {
                // The page stays put while the section's blocks fold or open.
                keepInPlace(event.currentTarget);
                onSectionViewedChange(sectionNumber, event.target.checked);
              }}
            />
            Section viewed
          </label>
          {onSectionViewedNext && sectionNumber < totalSlides && (
            <Button
              variant="outline"
              size="sm"
              data-section-viewed-next=""
              title="Mark the section viewed and go to the next one (V)"
              onClick={() => onSectionViewedNext(sectionNumber)}
            >
              <CheckCheck size={14} aria-hidden="true" />
              Viewed & next section
            </Button>
          )}
        </div>
      )}

      {slide.contextSnippets.length > 0 && (
        <details className="group select-text">
          <summary className="cursor-pointer slide-meta hover:text-foreground transition-colors select-none list-none flex items-center gap-1.5">
            <span className="group-open:rotate-90 inline-block transition-transform">▸</span>
            Codebase context
          </summary>
          <div className="mt-3 ml-4 flex flex-col gap-3 border-l border-border pl-4">
            {slide.contextSnippets.map((snippet, i) => (
              <Markdown key={i} className="reading-prose">
                {snippet}
              </Markdown>
            ))}
          </div>
        </details>
      )}

      {onMarkReviewed && (
        <div className="flex flex-col gap-2 mt-2">
          <button
            aria-describedby="topic-progress-help"
            onClick={isReviewed ? onToggleReviewed : onMarkReviewed}
            className={`slide-meta flex items-center gap-1.5 hover:text-foreground transition-colors self-start ${
              isReviewed ? 'text-[var(--ring)]' : ''
            }`}
          >
            {isReviewed ? (
              <>
                <Check size={14} aria-hidden="true" />
                Topic reviewed · press r to undo
              </>
            ) : (
              <>Mark topic reviewed and continue · r</>
            )}
          </button>
          <p id="topic-progress-help" className="text-xs text-muted-foreground">
            Tracks your progress in Gnosis. Does not approve or submit feedback to GitHub.
          </p>
        </div>
      )}

      {/* Last in the column: it can land after the rest has rendered, and must not move what the reader is on. */}
      {onInspectCode && symbolBlocks.length > 0 && <SectionSymbols blocks={symbolBlocks} onGo={onInspectCode} />}
    </div>
  );

  // Suggest a change… (#405, phase 5): the bar is the slide's; the file block the selection is in drafts it.
  const suggestProvider = useChatProviderProblem(suggestionChat?.provider);
  const selectionSuggest =
    suggestionChat && commentCallbacks
      ? {
          problem: (place: SelectionPlace) => {
            const target = suggestTarget(place.scope);
            // A block's own answer stands, `undefined` (no problem) included.
            if (!target) return 'Select new lines in one of this topic’s files.';
            return suggestProvider ?? target.problem(place);
          },
          onSuggest: (place: SelectionPlace, instruction: string) =>
            suggestTarget(place.scope)?.suggest(place, instruction),
        }
      : undefined;
  const diffContent = (
    <div ref={rightPanelRef} className="review-code relative px-6 py-10 flex flex-col gap-5">
      {onAskAboutSelection && (
        <ReviewSelectionActions
          containerRef={rightPanelRef}
          onAsk={onAskAboutSelection}
          suggest={selectionSuggest}
          resetKey={JSON.stringify([slideNumber, diffLayout, fileExpansion, narrowPane, hasRightSlot])}
        />
      )}
      <DiffSymbolLinks containerRef={rightPanelRef} />
      {diagramStack}
      {showDiffControls && (
        <div className="flex items-center justify-end">
          <div className="flex items-center gap-3 flex-wrap">
            {(inlineExplanations.length > 0 || placesSymbolNotes) && onShowInlineExplanationsChange && (
              <label className="inline-explanations-toggle">
                <input
                  type="checkbox"
                  checked={showInlineExplanations}
                  onChange={(event) => {
                    const draft = rightPanelRef.current?.querySelector('textarea');
                    if (draft) {
                      draft.focus();
                      setExplanationNotice('Finish or cancel your comment before changing inline explanations.');
                      return;
                    }
                    setExplanationNotice('');
                    onShowInlineExplanationsChange(event.target.checked);
                  }}
                />
                Inline explanations
              </label>
            )}
            <DiffAppearanceMenu
              layout={diffLayout}
              onLayoutChange={onDiffLayoutChange}
              value={diffAppearance}
              onChange={onDiffAppearanceChange}
              repository={repositorySwitches}
            />
          </div>
        </div>
      )}

      {explanationNotice && (
        <p className="text-xs text-muted-foreground" role="status">
          {explanationNotice}
        </p>
      )}

      {groupedHunks.length === 0 && !!slide.shownIn?.length && (
        // Every hunk this topic lists is shown by an earlier section (#560): point there, not to "no code".
        <p className="slide-meta review-code-elsewhere" data-shown-in={slide.shownIn.join(',')}>
          The code for this topic is shown in {slide.shownIn.length === 1 ? 'section' : 'sections'}{' '}
          {slide.shownIn.map((section, index) => (
            <span key={section}>
              {index > 0 && ', '}
              {onOpenSection ? (
                <button
                  type="button"
                  className="review-file-part-link"
                  data-section={section}
                  aria-label={`Show the code in section ${section}`}
                  onClick={() => onOpenSection(section, slide.affectedFiles[0] ?? '')}
                >
                  {section} ↗
                </button>
              ) : (
                section
              )}
            </span>
          ))}
          .
        </p>
      )}
      {groupedHunks.length === 0 && !slide.shownIn?.length && (
        <div className="flex flex-col gap-1.5">
          <p className="editorial-label text-sm">Background topic.</p>
          <p className="slide-meta">No code changes here — this topic provides context for what follows.</p>
        </div>
      )}
      {groupedHunks.map(({ filePath, hunks, run, key, entries, hidden, context }, index) => {
        const origin = review ? sourceForPath(review, filePath) : undefined;
        const sourceUrl = origin?.member ? buildFileUrlBase(origin.member.url, origin.member.headSha) : gitFileUrlBase;
        const fm = fileMetadataMap?.get(filePath);
        const ageBadge = fm ? formatFileAge(fm.lastModified) : null;
        const viewed = viewedFiles?.has(filePath) ?? false;
        // With parts (#564), a block whose part is seen folds as a viewed file does.
        const part = viewedParts?.checkbox(filePath, sectionNumber);
        const partLabel = part?.label;
        const expanded = fileExpansion[key] ?? !(viewed || !!part?.checked);
        const changeViewed =
          onFileViewedChange && !part?.readOnly
            ? (next: boolean) => {
                if (viewedParts) viewedParts.onChange(filePath, sectionNumber, next);
                else onFileViewedChange(filePath, next);
              }
            : undefined;
        const contentId = `${fileContentId}-${index}`;
        const file = files.get(filePath);
        const split = (file?.blocks ?? 1) > 1;
        const ranges = split ? blockRanges(hunks) : undefined;
        // A gap over a change another block shows offers a jump there.
        const showElsewhere = (target: number, line?: number) => {
          const targetKey = slideFileGroupKey(filePath, target);
          setFileExpansion((current) => ({ ...current, [targetKey]: true }));
          // The block may have just opened: look for the change's line until its diff renders.
          let frames = 0;
          const land = () => {
            const element = [
              ...(rightPanelRef.current?.querySelectorAll<HTMLElement>('.review-file-group[data-file-path]') ?? []),
            ].find((g) => g.dataset.filePath === filePath && g.dataset.fileRun === String(target));
            if (!element) return;
            const row = line === undefined ? null : findReviewLine(element, filePath, line, 'RIGHT');
            if (!row && line !== undefined && frames++ < 30) return void requestAnimationFrame(land);
            if (row) {
              row.scrollIntoView({ block: 'center' });
              markHere([row]);
            } else element.scrollIntoView({ block: 'start' });
          };
          requestAnimationFrame(land);
        };
        // A gap over changes the section leaves out opens where they went: another section (at a moved definition's
        // new copy, in its own file), or Changes (#563). A target the view can't open shows as text.
        const openHidden = (target: HiddenTarget): (() => void) | undefined => {
          if (target.kind === 'section')
            return onOpenSection && (() => onOpenSection(target.section, target.filePath ?? filePath, target.line));
          if (!onOpenChangesFile) return undefined;
          return () => {
            const { member, path } = review ? sourceForPath(review, filePath) : { member: undefined, path: filePath };
            onOpenChangesFile({
              url: member?.url ?? prUrl,
              headSha: member?.headSha ?? review?.headSha,
              path,
              line: target.start,
              endLine: target.end,
              side: target.side,
            });
          };
        };
        const moves = [
          ...new Map(entries.filter((e) => e.movedFrom).map((e) => [e.sliceId ?? e.hunkHeader, e])).values(),
        ];
        const setFileGroupsExpanded = (value: boolean) =>
          setFileExpansion((current) => ({
            ...current,
            ...Object.fromEntries(keysOf(filePath).map((k) => [k, value])),
          }));
        const lfsResource = hunks.some((hunk) => hunk.content.includes(LFS_VERSION));
        const codeTheme = reviewDiffTheme(hunks);
        let headerRef = headerRefs.current.get(key);
        if (!headerRef) headerRefs.current.set(key, (headerRef = { current: null }));
        const fileDiff = (
          <ReviewFileDiscussion
            inlineExplanations={
              showInlineExplanations ? inlineExplanations.filter((note) => note.filePath === filePath) : []
            }
            symbolNotes={showInlineExplanations ? symbolNotes.get(filePath) : undefined}
            review={review}
            enabled={expanded}
            onAsk={onAskAboutSelection}
            filePath={filePath}
            pinnedLines={slide.reviewChecks
              ?.filter((check) => check.filePath === filePath && check.startLine != null)
              .map((check) => check.startLine as number)}
            fileStatus={fm?.status}
            hunks={hunks}
            diffLayout={diffLayout}
            appearance={shownAppearance}
            pendingComments={pendingComments}
            slideIndex={slideNumber}
            commentScope={key}
            outlineKey={outlineKey(key)}
            fileHunks={split ? file?.hunks : undefined}
            firstBlock={run === 0}
            elsewhere={elsewhere.get(key)}
            onShowElsewhere={split ? showElsewhere : undefined}
            hidden={hidden.length ? hidden : undefined}
            hiddenContext={context?.size ? context : undefined}
            onOpenHidden={openHidden}
            hunkTags={fileTags.get(filePath)}
            commentCallbacks={commentCallbacks}
            suggestionChat={suggestionChat}
            stickyUnder={headerRef}
            fileViewed={viewed || !!part?.checked}
            markFileLabel={partLabel === undefined ? undefined : 'Mark this part seen'}
            onMarkFileViewed={
              changeViewed
                ? () => {
                    if (headerRef.current) keepInPlace(headerRef.current);
                    setFileGroupsExpanded(false);
                    changeViewed(true);
                  }
                : undefined
            }
          />
        );

        return (
          <div
            key={key}
            className="review-file-group flex flex-col gap-0"
            data-file-path={filePath}
            data-file-run={run}
            data-new-ranges={ranges?.new}
            data-old-ranges={ranges?.old}
            // A rename-only or binary change draws no rows: a jump into it doesn't wait for them (reviewLinesPending).
            data-no-lines={hunks.some((hunk) => hunk.content.trim()) ? undefined : ''}
            data-code-theme={codeTheme}
            style={{
              containIntrinsicBlockSize: `auto ${expanded ? (fileEstimates.get(key) ?? 48) : 48}px`,
            }}
          >
            <ReviewFileHeader
              headerRef={headerRef}
              codeTheme={codeTheme}
              publicApi={review?.publicApi?.find((file) => file.path === filePath)}
              markdownPreview={isMarkdownFile(filePath) && !lfsResource}
              expanded={expanded}
              contentId={contentId}
              onToggleExpanded={() => {
                setFileExpansion((current) => ({ ...current, [key]: !expanded }));
              }}
              viewed={viewed}
              viewedReadOnly={!!part?.readOnly}
              viewedParts={
                partLabel === undefined
                  ? undefined
                  : {
                      seen: !!part?.checked,
                      label: partLabel,
                      outside: part?.outside,
                      // "rest in Changes" opens the file there, at its first code left out of the explanation.
                      onOpenOutside:
                        part?.outside && onOpenChangesFile
                          ? () => {
                              const { member, path } = review
                                ? sourceForPath(review, filePath)
                                : { member: undefined, path: filePath };
                              onOpenChangesFile({
                                url: member?.url ?? prUrl,
                                headSha: member?.headSha ?? review?.headSha,
                                path,
                                ...firstLeftOut(review, filePath),
                              });
                            }
                          : undefined,
                    }
              }
              onViewedChange={
                changeViewed
                  ? (next) => {
                      // A tick never moves the page: the header stays where it is as its blocks fold or open.
                      if (headerRef.current) keepInPlace(headerRef.current);
                      setFileGroupsExpanded(!next);
                      changeViewed(next);
                    }
                  : undefined
              }
              onViewedNext={
                changeViewed && onFileViewedNext
                  ? () => {
                      // Folds as a tick of its box does.
                      setFileGroupsExpanded(false);
                      onFileViewedNext(sectionNumber, filePath, run);
                    }
                  : undefined
              }
              filePath={origin?.path ?? filePath}
              previousPath={
                fm?.previousFilename && review ? sourceForPath(review, fm.previousFilename).path : fm?.previousFilename
              }
              hunks={hunks}
              gitFileUrlBase={sourceUrl}
              metadata={fm}
              summary={
                run === 0 ? slide.fileSummaries?.find((entry) => entry.filePath === filePath)?.summary : undefined
              }
              source={review?.snapshot?.subject.kind === 'stack' ? origin?.member : undefined}
              commentCount={run === 0 ? (pendingComments?.filter((c) => c.filePath === filePath).length ?? 0) : 0}
              age={ageBadge}
              sectionHunks={file?.hunks}
              otherSections={
                run === 0 && otherSections.has(filePath)
                  ? {
                      sections: otherSections.get(filePath) ?? [],
                      onOpen: onOpenSection && ((section) => onOpenSection(section, filePath)),
                    }
                  : undefined
              }
            />
            {viewedEnd?.filePath === filePath && viewedEnd.run === run && (viewed || !!part?.checked) && (
              <ViewedEndNotice
                earlier={viewedEnd.earlier}
                noun="part"
                done="All read in this explanation"
                note={viewedEnd.note}
                onGoFirst={viewedEnd.onGoFirst}
              />
            )}
            <div id={contentId} className="review-file-content" hidden={!expanded}>
              {moves.map((entry) => (
                <MovedSliceNote
                  key={entry.sliceId ?? entry.hunkHeader}
                  entry={entry}
                  review={review}
                  diffLayout={diffLayout}
                  appearance={shownAppearance}
                  slideIndex={slideNumber}
                />
              ))}
              {(imageMimeType(filePath) || lfsResource) && (
                <ReviewImageDiff
                  key={`${review?.reviewId}:${filePath}`}
                  reviewId={review?.reviewId}
                  filePath={filePath}
                  enabled={expanded}
                  diffLayout={diffLayout}
                  diffAppearance={diffAppearance}
                  diffTheme={
                    CODE_THEMES.find((theme) =>
                      extractShikiStyles(hunks[0]?.renderedHtml ?? '')
                        .preClass.split(' ')
                        .includes(theme.id)
                    )?.id ?? 'aurora-x'
                  }
                />
              )}
              {(imageMimeType(filePath) || lfsResource) && hunks.length > 0 ? (
                <details className="review-image-source">
                  <summary>Source diff and comments</summary>
                  {fileDiff}
                </details>
              ) : (
                fileDiff
              )}
            </div>
          </div>
        );
      })}
      {presentation === 'code' && allFilesViewed && groupedHunks.every(({ key }) => !fileExpansion[key]) && (
        <div className="explanation-viewed-code">
          <span>
            <Check size={14} /> {onlyParts ? 'Your parts of these files are seen.' : 'These files are marked Viewed.'}
          </span>
          <button
            onClick={() =>
              setFileExpansion((current) => ({
                ...current,
                ...Object.fromEntries(groupedHunks.map(({ key }) => [key, true])),
              }))
            }
          >
            Expand viewed files
          </button>
        </div>
      )}
      {allFilesViewed && onContinue && (
        <div className="review-files-complete flex flex-col items-start gap-3 border-t border-border pt-6">
          <div className="space-y-1" role="status">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Check className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              {onlyParts ? 'Your parts of these files are seen' : 'All files in this topic viewed'}
            </p>
            <p className="text-sm text-muted-foreground break-words">
              {isLastTopic
                ? 'You’ve reached the last topic.'
                : nextTopicTitle
                  ? `Up next: ${nextTopicTitle}`
                  : 'Continue to the next topic.'}
            </p>
          </div>
          <Button onClick={onContinue}>
            {isLastTopic ? 'Back to overview' : 'Next topic'}
            <ArrowRight className="size-4" aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  );

  if (presentation === 'narrative') return narrativeContent;
  if (presentation === 'code') return diffContent;

  if (narrow || chatOpen)
    return (
      <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
        <div className="flex gap-2 border-b border-border px-3 py-2" aria-label="Review pane">
          <Button
            size="sm"
            variant={narrowPane === 'explanation' ? 'secondary' : 'ghost'}
            aria-pressed={narrowPane === 'explanation'}
            onClick={() => setNarrowPane('explanation')}
          >
            Explanation
          </Button>
          <Button
            size="sm"
            variant={narrowPane === 'code' ? 'secondary' : 'ghost'}
            aria-pressed={narrowPane === 'code'}
            onClick={() => setNarrowPane('code')}
          >
            {rightSlot ? 'Interactive explanation' : 'Code'}
          </Button>
        </div>
        <div hidden={narrowPane !== 'explanation'} className="flex-1 min-h-0 overflow-hidden">
          <div {...narrativeScroll} className="h-full overflow-y-auto">
            {narrativeContent}
          </div>
        </div>
        <div hidden={narrowPane !== 'code'} className="flex-1 min-h-0 overflow-hidden">
          <div {...codeScroll} hidden={!!rightSlot} className="h-full overflow-y-auto" data-diff-scroller="">
            {diffContent}
          </div>
          {rightSlot && <div className="review-tool-slot">{rightSlot}</div>}
        </div>
      </div>
    );

  // ── Split mode ── resizable narrative (left) + diff (right) panels
  if (viewMode === 'split' || rightSlot) {
    return (
      <PanelGroup orientation="horizontal" className="flex flex-1 overflow-hidden">
        <Panel defaultSize={40} minSize={25} className="overflow-hidden min-h-0">
          <div {...narrativeScroll} className="h-full overflow-y-auto">
            {narrativeContent}
          </div>
        </Panel>
        <PanelResizeHandle className="w-px bg-border hover:bg-[var(--ring)]/40 transition-colors cursor-col-resize" />
        <Panel defaultSize={60} minSize={30} className="overflow-hidden min-h-0">
          <div {...codeScroll} hidden={!!rightSlot} className="h-full overflow-y-auto" data-diff-scroller="">
            {diffContent}
          </div>
          {rightSlot && <div className="review-tool-slot">{rightSlot}</div>}
        </Panel>
      </PanelGroup>
    );
  }

  // ── Focus mode ── narrative stacked above diff, both full-width,
  // single scrollable column. Ideal for complex sections where both
  // the narrative and the diff need horizontal space.
  return (
    <div {...focusScroll} className="flex-1 overflow-y-auto" data-diff-scroller="">
      {narrativeContent}
      <div className="border-t border-border">{diffContent}</div>
    </div>
  );
}

/**
 * The files a section covers. A long list folds into one line ("18 files in services/seed-api/src", plus the PR when
 * they all come from one) that opens to the paths, written under that directory; a short list stays open.
 */
function SlideFileList({
  files,
  review,
  excludedFiles,
  gitFileUrlBase,
  onInspectCode,
}: {
  files: string[];
  review?: ReviewGuide;
  excludedFiles?: Set<string>;
  gitFileUrlBase?: string | null;
  onInspectCode?: (filePath: string) => void;
}) {
  // Stack members' paths carry their member's folder; the row names the PR, so it reads the repository path.
  const sources = files.map((f) => (review ? sourceForPath(review, f) : { member: undefined, path: f }));
  const origins = sources.map((source) => source.member);
  const paths = sources.map((source) => source.path);
  const folded = files.length > OPEN_FILE_LIST_LIMIT;
  const numbers = new Set(origins.map((origin) => origin?.number));
  const stack = (review?.snapshot?.subject.members.length ?? 0) > 1;
  // In a stack the summary names the PR when every file comes from one; files from several PRs (possibly several
  // repositories) share no directory worth naming, so their rows keep the PR and the full path.
  const onePr = stack && numbers.size === 1 ? origins[0] : undefined;
  const directory = folded && numbers.size === 1 ? commonDirectory(paths) : '';
  const rows = (
    <ul className="slide-meta flex flex-col gap-1 select-text">
      {files.map((f, i) => {
        const origin = origins[i];
        const prefix = origin && stack && !(folded && onePr) ? `#${origin.number} · ` : '';
        const label = pathUnder(directory, paths[i]);
        return (
          <li key={f} className="truncate" title={label === paths[i] || !onInspectCode ? undefined : paths[i]}>
            {excludedFiles?.has(f) ? (
              <span className="italic opacity-70">
                {prefix}
                {label} (excluded)
              </span>
            ) : onInspectCode ? (
              <button className="explanation-code-link" onClick={() => onInspectCode(f)}>
                <FileTypeIcon filePath={f} />
                {prefix}
                {label}
              </button>
            ) : (
              <FilePathLink
                filePath={f}
                label={label === paths[i] ? undefined : label}
                gitFileUrlBase={origin ? buildFileUrlBase(origin.url, origin.headSha) : gitFileUrlBase}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
  if (!folded) return rows;
  return (
    <details className="slide-file-list">
      <summary className="slide-meta">
        {fileListSummary(paths)}
        {onePr ? ` · #${onePr.number}` : ''}
      </summary>
      {rows}
    </details>
  );
}

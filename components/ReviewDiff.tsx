import type { MarkdownLocation } from '../lib/markdown-review';
import { suggestionRangeProblem, type SuggestionSource } from '../lib/suggestions';
import { contentHasDiffMarkers, parsePatchValidLines } from '../lib/diff-lines';
import { useSessionDraft } from '../lib/session-drafts';
import { useEffect, useId, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { registerSuggestTarget, type SelectionPlace, type SuggestionChat, type SuggestTarget } from '../lib/selection-suggest';
import { draftSuggestion, useSuggestionKey } from '../lib/use-suggestion-draft';
import { toast } from './ui/toast';
import type { GitHubReviewThread } from '../lib/review-threads';
import type { DiffLineAnnotation, FileDiffOptions, SelectedLineRange } from '@pierre/diffs';
import { commentPlaceOf, validCommentRange } from '@/lib/review-comment';
import { DIFF_HIGHLIGHTER } from '@/lib/diff-highlighter';
import { registerSettled } from '@/lib/test-settled';
import { CODE_THEMES } from '@/lib/constants';
import { outlineSignature, publishOutline } from '@/lib/section-symbols';
import { DEFAULT_DIFF_APPEARANCE, diffContextLines, reviewFileStatus, type DiffAppearance } from '@/lib/review-diff';
import { useNoiseFilter } from '@/lib/use-semantic-noise';
import { reviewGapHunks, type ReviewPin } from '@/lib/review-gap-hunks';
import type { ElsewhereChange, HiddenChange, HiddenTarget } from '@/lib/diff-gaps';
import { resolveBlock } from '@/lib/slide-file-groups';
import { fileRevisionKey, type PrChangeFile, type PrChanges, type PrFileRequest } from '@/lib/pr-changes';
import { currentCodeIntelligence } from '@/lib/use-syntax-contents';
import { LFS_VERSION } from '@/lib/git-lfs';
import type { DiffHunk, DiffSide, FileMetadata, InlineExplanation, PendingReviewComment } from '@/lib/types';
import type { SymbolNote } from '@/lib/symbol-notes';
import { InlineCodeExplanation } from './InlineCodeExplanation';
import { openQuietLine } from '@/lib/diff-here';
import { ChangesDiff } from './ChangesDiff';
import { useDiffFileModel } from './useDiffFileModel';
import { CommentBubble, InlineCommentForm, extractShikiStyles, type CommentCallbacks } from './shared-diff-utils';

/** A line, or a range on one side (`startLine`..`line`): a comment is placed at its last line, as GitHub places it. */
type Location = { line: number; startLine?: number; side: DiffSide };

/** Where a topic's file is on GitHub, so its gaps and structure read the same after side as Changes. */
export interface ReviewDiffSource {
  url: string;
  /** The file's path in its PR: a stack topic's paths carry their PR as a prefix. */
  path: string;
  previousPath?: string;
  baseSha: string;
  headSha: string;
  /** A worktree file's bytes the topic was written from, for its since-viewed lines. */
  blobSha?: string;
}

interface Props {
  sourceLocation?: MarkdownLocation;
  onSourceLocationShown?: () => void;
  filePath: string;
  hunks: DiffHunk[];
  pinnedLines?: number[];
  fileStatus?: FileMetadata['status'];
  diffLayout: 'split' | 'unified';
  appearance?: DiffAppearance;
  pendingComments?: PendingReviewComment[];
  slideIndex: number;
  /** Which block of the file this is, when a topic shows one file in more than one block: each has its own open comment. */
  commentScope?: string;
  /** Changes other blocks of the file show: gaps over them reveal nothing, and offer a jump to the block. */
  elsewhere?: readonly ElsewhereChange[];
  onShowElsewhere?: (run: number, line?: number) => void;
  /** Changes the section leaves out between its slices (#563): their gaps say where each went. */
  hidden?: readonly HiddenChange[];
  /** The action that opens where a hidden change went (another section, or Changes), if the view can. */
  onOpenHidden?: (target: HiddenTarget) => (() => void) | undefined;
  /** Code-class tags for the hunk headers (lib/hunk-tags.ts), as Changes draws them. */
  hunkTags?: import('../lib/hunk-tags').DiffHunkTags;
  /** False for a diff with nothing to reveal between its hunks, such as a moved definition's edits (#563). */
  expandable?: boolean;
  /** Unchanged lines of the saved hunks the section's ranges leave out, by new line: gaps reveal from them (#563). */
  hiddenContext?: ReadonlyMap<number, string>;
  commentCallbacks?: CommentCallbacks;
  threads?: GitHubReviewThread[];
  /** Line notes of explanations written before symbol notes. */
  inlineExplanations?: InlineExplanation[];
  /** The explanation's notes on this file's changed symbols (lib/symbol-notes.ts), as Changes shows them. */
  symbolNotes?: readonly SymbolNote[];
  /** Fences (lib/fences.ts): this file's removed guards with an earlier fix behind them, as Changes shows them. */
  fences?: readonly import('../lib/fences').FenceCard[];
  /** Where its fence notes are, for the fence line (lib/fences-cache.ts `fenceScope`). */
  fenceScope?: string;
  renderThread?: (thread: GitHubReviewThread) => ReactNode;
  /** The PR revision the topic was written against; without it, gaps reveal only lines the topic saved. */
  source?: ReviewDiffSource;
  /**
   * What tells this diff from another one of the same path and slide when it has no `source`: the PR's URL, or a chat
   * patch's hash. Its reveals and shown scopes are kept under it for the session (useDiffFileModel).
   */
  keyScope?: string;
  /** The file's header: hunk headers pin right below it, as in Changes. */
  stickyUnder?: RefObject<HTMLElement | null>;
  /** The file is expanded: collapsed files read nothing. */
  active?: boolean;
  /** The Pierre theme, when the hunks carry no saved highlighting: Feedback's GitHub hunks use the reader's code theme. */
  theme?: string;
  /** Gaps name only their hidden lines (Feedback's comment excerpts are not a topic's chosen hunks). */
  plainGaps?: boolean;
  /** The file is marked Viewed: its outline's symbols read as viewed. */
  fileViewed?: boolean;
  /** Marks the file Viewed, offered once every symbol of its outline is ticked. */
  onMarkFileViewed?: () => void;
  /** The outline's mark button's words, when it marks a part (#564). */
  markFileLabel?: string;
  /** False where something else names the code already (a peek's header): no outline above it. */
  outline?: boolean;
  /**
   * Where this block's outline is kept for its Explanation section's Symbols line (lib/section-symbols.ts), so the
   * line under the prose lists exactly what the outline lists.
   */
  outlineKey?: string;
  /**
   * The chat model for Suggest a change… on a selection in this diff (#405, phase 5). With it and comments, the slide's
   * selection bar can draft a suggestion for one new line here: it lands in this diff's composer as an unsaved draft.
   */
  suggestionChat?: SuggestionChat;
}

/** The Pierre theme a topic's code was highlighted in, from its saved HTML: the file header and bars take its palette. */
export function reviewDiffTheme(hunks: readonly DiffHunk[]): string {
  const classes = extractShikiStyles(hunks[0]?.renderedHtml ?? '').preClass.split(' ');
  return `gnosis-${CODE_THEMES.find((t) => classes.includes(t.id))?.id ?? 'aurora-x'}`;
}

/**
 * How a topic's code is drawn, without its interactions: shared with the exported explanation, which pre-renders the
 * same hunks with Pierre's own renderer (lib/explanation-snapshot-render.ts), so the two cannot drift apart.
 */
export function reviewDiffRenderOptions({
  theme,
  diffStyle,
  appearance = DEFAULT_DIFF_APPEARANCE,
}: {
  theme: string;
  diffStyle: 'split' | 'unified';
  appearance?: DiffAppearance;
}) {
  return {
    theme,
    preferredHighlighter: DIFF_HIGHLIGHTER,
    themeType: 'dark',
    diffStyle,
    disableFileHeader: true,
    hunkSeparators: 'simple',
    diffIndicators: appearance.indicators,
    disableBackground: !appearance.backgrounds,
    disableLineNumbers: !appearance.lineNumbers,
    overflow: appearance.wrap ? 'wrap' : 'scroll',
    lineDiffType: appearance.inline,
  } satisfies FileDiffOptions<unknown, undefined>;
}

/**
 * A topic's code for one file, rendered by Changes' own diff (ChangesDiff) through the same model
 * (useDiffFileModel): hunk headers with tree-sitter breadcrumbs and Show whole function, gap bars, the trailing bar,
 * pinned headers and the code palette. What only topics have rides on top: the topic's subset of hunks, inline
 * explanations, review-check pins, comments, drafts and GitHub threads.
 */
export function ReviewDiff({
  sourceLocation,
  onSourceLocationShown,
  filePath,
  hunks,
  pinnedLines,
  fileStatus: knownStatus,
  diffLayout,
  appearance = DEFAULT_DIFF_APPEARANCE,
  pendingComments = [],
  slideIndex,
  commentScope,
  elsewhere,
  onShowElsewhere,
  hidden,
  onOpenHidden,
  hunkTags,
  hiddenContext,
  expandable = true,
  commentCallbacks,
  threads = [],
  inlineExplanations = [],
  symbolNotes,
  fences,
  fenceScope,
  renderThread,
  source,
  keyScope = '',
  stickyUnder,
  active = true,
  theme,
  plainGaps,
  fileViewed,
  onMarkFileViewed,
  markFileLabel,
  outline = true,
  outlineKey,
  suggestionChat,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  // A jump to a source line is on its way until the view that asked for it has heard it landed and cleared it
  // (onSourceLocationShown). The browser checks wait for that before they read the destination.
  // The diff is drawn in slices, each its own render: the jump waits for the one that has the line. While it waits, the
  // reason says whether any slice drawn so far has the line, so a line that is not in the diff reads as that.
  const pendingSource = useRef(sourceLocation);
  pendingSource.current = sourceLocation;
  useEffect(
    () =>
      registerSettled('review-source', () => {
        const source = pendingSource.current;
        if (!source || !root.current?.isConnected) return true;
        const attribute = source.side === 'before' ? 'data-base-line' : 'data-line-number';
        const drawn = [...root.current.querySelectorAll('diffs-container')].some((host) =>
          host.shadowRoot?.querySelector(`[${attribute}="${source.start}"]`)
        );
        return drawn
          ? `a jump to source line ${source.start} is on its way`
          : `source line ${source.start} (${source.side}) is in no slice of ${filePath} drawn so far`;
      }),
    [filePath]
  );
  // Without the file's status, a topic whose saved hunks add (or delete) the whole file is an added (or deleted) file,
  // shown as Changes shows one: unified, and whole.
  const fileStatus = useMemo(() => reviewFileStatus(knownStatus, hunks), [knownStatus, hunks]);
  const fileComments = useMemo(() => pendingComments.filter((c) => c.filePath === filePath), [pendingComments, filePath]);
  // The lines of GitHub's diff the topic's saved hunks show, by side, as the main process reads a PR's patch: a range
  // comment and a suggestion go only on these. Hunks without diff markers are guesses.
  const diffLines = useMemo(() => {
    const lines = new Set<string>();
    for (const hunk of hunks)
      if (contentHasDiffMarkers(hunk.content))
        for (const key of parsePatchValidLines(`${hunk.hunkHeader}\n${hunk.content}`)) lines.add(key);
    return lines;
  }, [hunks]);
  const notes = useMemo(() => inlineExplanations.filter((note) => note.filePath === filePath), [inlineExplanations, filePath]);
  // Lines the topic points at stay in view, with context around them: checks, threads, notes and drafts.
  const pins = useMemo<ReviewPin[]>(
    () => [
      ...(pinnedLines ?? []).map((line) => ({ line })),
      ...threads.flatMap((t) => (t.line == null ? [] : [{ line: t.line, side: t.diffSide }])),
      ...notes.map((note) => ({ line: note.line, side: note.side })),
      ...fileComments.map((c) => ({ line: c.line, side: c.side })),
    ],
    [pinnedLines, threads, notes, fileComments]
  );
  const pinKey = pins.map((pin) => `${pin.side ?? ''}${pin.line}`).join(',');
  const context = diffContextLines(appearance);
  const saved = useMemo(
    () => reviewGapHunks(hunks, { status: fileStatus, context, pins }),
    [hunks, fileStatus, context, pinKey]
  );
  // A section's ranges leave rows of their saved hunks out: those unchanged lines are known too, as a whole hunk's are.
  const known = useMemo(() => {
    if (!hiddenContext?.size) return saved.known;
    const all = [...saved.known];
    for (const [line, text] of hiddenContext) all[line - 1] ??= text;
    return all;
  }, [saved.known, hiddenContext]);
  const lfs = hunks.some((hunk) => hunk.content.includes(LFS_VERSION));
  const path = source?.path ?? filePath;
  const request = useMemo<PrFileRequest | undefined>(
    () =>
      source
        ? {
            url: source.url,
            path: source.path,
            baseSha: source.baseSha,
            headSha: source.headSha,
            // A worktree's topic reads only the bytes it was written from: an edit since fails the read (fail closed).
            ...(source.blobSha ? { expectedBlobSha: source.blobSha } : {}),
          }
        : undefined,
    [source?.url, source?.path, source?.baseSha, source?.headSha, source?.blobSha]
  );
  // The revision key Changes uses for the same file, so both read and parse it once.
  const fileKey = source
    ? fileRevisionKey(source.url, source.path, source.baseSha, source.headSha)
    : `topic:${keyScope}:${slideIndex}:${filePath}`;
  const revealKey = `${fileKey}|${saved.hunks.map((h) => `${h.oldStart},${h.newStart},${h.rows.length}`).join(';')}`;
  const scopeFile = useMemo(() => {
    if (!source) return undefined;
    // The scope read needs only the revision and the file's patch (lib/syntax-contents.ts).
    const snapshot = {
      version: 1,
      url: source.url,
      metadata: { baseSha: source.baseSha, headSha: source.headSha },
      comparisonBase: source.baseSha,
      files: [],
      fetchedAt: 0,
    } as unknown as PrChanges;
    const file: PrChangeFile = {
      path: source.path,
      previousPath: source.previousPath,
      status: fileStatus ?? 'modified',
      additions: 0,
      deletions: 0,
      changeId: '',
      patch: saved.patch,
      // A worktree topic's explained bytes: its structure reads them under the same cache key as Changes.
      ...(source.blobSha ? { blobSha: source.blobSha } : {}),
    };
    return { key: fileKey, snapshot, file };
  }, [fileKey, source?.previousPath, fileStatus, saved.patch, source?.blobSha]);
  // The same quiet changes as Changes (#396), from the same appearance.
  const noiseFilter = useNoiseFilter(appearance);
  const model = useDiffFileModel({
    fileKey,
    revealKey,
    path,
    previousPath: source?.previousPath,
    patch: saved.patch,
    hunks: saved.hunks,
    known,
    partial: true,
    elsewhere,
    hidden,
    request,
    expandable: expandable && fileStatus !== 'added' && fileStatus !== 'deleted' && !lfs,
    active,
    scopeFile,
    readStructure: !!source,
    codeSettings: currentCodeIntelligence(),
    sectionRef: root,
    status: lfs ? undefined : fileStatus,
    noiseFilter,
    sinceViewed: appearance.sinceViewed !== false,
  });
  useEffect(() => {
    if (outlineKey && model.symbols)
      publishOutline(outlineKey, { signature: outlineSignature(hunks, noiseFilter), symbols: model.symbols, lines: model.symbolLines });
  }, [outlineKey, hunks, noiseFilter, model.symbols, model.symbolLines]);
  // Unified context lines name their old line too, for review checks and jumps (findReviewLine).
  const oldOf = useMemo(() => {
    const map = new Map<number, number>();
    for (const part of model.parts ?? []) {
      if (part.kind !== 'hunk') continue;
      let oldLine = part.hunk.oldStart,
        newLine = part.hunk.newStart;
      for (const row of part.hunk.rows) {
        if (row.type === ' ') map.set(newLine, oldLine);
        if (row.type !== '+') oldLine++;
        if (row.type !== '-') newLine++;
      }
    }
    return map;
  }, [model.parts]);
  const [active_, setActive] = useSessionDraft<Location | null>(`comment-location:${slideIndex}:${commentScope ?? filePath}`, null);
  const single = fileStatus === 'added' || fileStatus === 'deleted';
  const unified = single || diffLayout === 'unified';
  /**
   * A comment on the selected lines, as Changes begins one (components/useChangesComments.tsx): a drag over the gutter's
   * button or the line numbers covers its lines. A topic's comments are GitHub review drafts, so a drag across a
   * changed block, from old lines to new ones, is refused as GitHub refuses it.
   */
  const begin = (range: SelectedLineRange) => {
    const place = commentPlaceOf(range);
    if (place.startSide) {
      toast.add({ title: 'Can’t comment on these lines', description: 'Select lines on one side of the diff to comment.' });
      return;
    }
    // A range is checked as GitHub checks it (lib/review-comment.ts `validCommentRange`): not across a gap, nor over
    // context lines revealed around the topic's hunks. One line is checked when the review is submitted.
    if (place.startLine && !validCommentRange(place, diffLines)) {
      toast.add({
        title: 'Can’t comment on these lines',
        description: 'These lines are outside GitHub’s current diff. Select lines in a changed section.',
      });
      return;
    }
    setActive({ line: place.line, ...(place.startLine ? { startLine: place.startLine } : {}), side: place.side });
  };
  // A gutter drag reports its range twice, as a gutter click and then as the selection: it begins one comment.
  const gutterRange = useRef<SelectedLineRange | null>(null);
  const sameRange = (a: SelectedLineRange, b: SelectedLineRange) =>
    a.start === b.start && a.end === b.end && a.side === b.side && (a.endSide ?? a.side) === (b.endSide ?? b.side);
  const options: FileDiffOptions<Location, undefined> = {
    ...reviewDiffRenderOptions({ theme: theme ?? reviewDiffTheme(hunks), diffStyle: single ? 'unified' : diffLayout, appearance }),
    enableGutterUtility: !!commentCallbacks,
    onGutterUtilityClick: commentCallbacks
      ? (range) => {
          gutterRange.current = range;
          begin(range);
        }
      : undefined,
    onLineNumberClick: commentCallbacks
      ? (event) => begin({ start: event.lineNumber, end: event.lineNumber, side: event.annotationSide })
      : undefined,
    // Dragging over line numbers selects them, with Changes' highlight; a range of them begins a comment on it.
    enableLineSelection: !!commentCallbacks,
    onLineSelected: commentCallbacks
      ? (range) => {
          const gutter = gutterRange.current;
          gutterRange.current = null;
          if (!range || (gutter && sameRange(gutter, range))) return;
          // One line is a click, which begins its comment (onLineNumberClick). A drag across sides is a range.
          if (range.start !== range.end || (range.endSide && range.endSide !== range.side)) begin(range);
        }
      : undefined,
    onPostRender(node) {
      // Review checks jump to a line by these (findReviewLine): `data-file-path` is the topic's path, `data-line-number`
      // the new line where the row has one, and `data-base-line` the old line: on deleted rows, on the old column of a
      // split diff, and on unified context rows.
      for (const el of node.shadowRoot?.querySelectorAll<HTMLElement>('[data-code] [data-line]') ?? []) {
        const type = el.dataset.lineType;
        const old = type === 'change-addition' ? false : type === 'change-deletion' || !!el.closest('[data-deletions]');
        const n = Number(el.dataset.line);
        el.dataset.filePath = filePath;
        delete el.dataset.lineNumber;
        delete el.dataset.baseLine;
        if (!old) el.dataset.lineNumber = String(n);
        if (old) el.dataset.baseLine = String(n);
        else if (unified && oldOf.has(n)) el.dataset.baseLine = String(oldOf.get(n));
      }
      if (sourceLocation)
        requestAnimationFrame(() => {
          if (!node.isConnected) return;
          const target = node.shadowRoot?.querySelector<HTMLElement>(
            `[${sourceLocation.side === 'before' ? 'data-base-line' : 'data-line-number'}="${sourceLocation.start}"]`
          );
          // Another slice has the line, or will once it draws: its own render jumps there.
          if (!target) return;
          target.scrollIntoView({ block: 'center', behavior: 'instant' });
          node.tabIndex = -1;
          node.setAttribute(
            'aria-label',
            `Source at ${sourceLocation.side === 'before' ? 'old' : 'new'} line ${sourceLocation.start}`
          );
          node.focus({ preventScroll: true });
          onSourceLocationShown?.();
        });
    },
  };
  const shownAt = (location: Location) =>
    (location.side === 'LEFT' ? model.shown?.before : model.shown?.after)?.has(location.line) ?? false;
  const annotations = useMemo<DiffLineAnnotation<Location>[]>(() => {
    const locations: Location[] = [
      ...fileComments,
      ...(active_ ? [active_] : []),
      ...threads.flatMap((t) => (t.line == null ? [] : [{ line: t.line, side: t.diffSide }])),
      ...notes,
    ];
    const seen = new Set<string>();
    return locations.flatMap((location) => {
      const key = `${location.side}:${location.line}`;
      if (seen.has(key) || !shownAt(location)) return [];
      seen.add(key);
      return [{ lineNumber: location.line, side: location.side === 'LEFT' ? 'deletions' : 'additions', metadata: location }];
    });
  }, [fileComments, active_, threads, notes, model.shown]);
  /**
   * A suggestion on a topic's line (#405), as Changes offers one: the topic's comments are the PR's review drafts
   * (lib/use-explanation-comments.ts), posted with the review. Only new lines of the topic's saved hunks, which are
   * GitHub's diff of the PR, take one; extra context lines revealed around them do not.
   */
  const suggestionSource = (location: Location): SuggestionSource => {
    const problem = suggestionRangeProblem(location, diffLines);
    if (problem) return { problem };
    const lines: string[] = [];
    for (let n = location.startLine ?? location.line; n <= location.line; n++) {
      const text = model.shown?.after.get(n);
      if (text === undefined) return { problem: 'These lines’ text isn’t available here.' };
      lines.push(text.replace(/\r$/, ''));
    }
    return { lines };
  };
  // The composer's draft key at a line: its text, and a chat-drafted suggestion for it, are kept by it.
  // The PR is in it too: a drafted suggestion is kept by it (components/DraftedSuggestion.tsx).
  const draftKeyOf = (location: Location) =>
    `${source?.url ?? keyScope}:${filePath}:${slideIndex}:${location.side}:${location.startLine ? `${location.startLine}-` : ''}${location.line}`;
  const suggestionKey = useSuggestionKey();
  /**
   * Suggest a change… from the slide's selection bar (#405, phase 5): on the selected new lines, one or a range, as the
   * composer takes them. It needs the PR revision the topic was written at, which the model reads the file at; the
   * main process checks the lines still read so there.
   */
  // Per instance: the same file and block may be drawn twice (narrative and code), each with its own composer.
  const instance = useId();
  const suggestScope = `${instance}:${slideIndex}:${commentScope ?? filePath}`;
  const target = useRef<SuggestTarget | undefined>(undefined);
  const lineOf = (place: SelectionPlace): Location | string => {
    if (place.path && place.path !== filePath) return 'Select lines in one file.';
    if (!place.lines.length) return 'Select new lines in the diff to suggest a change.';
    if (place.lines.some((row) => row.type === 'deletion')) return 'Suggestions replace new lines. Select lines on the new side.';
    const numbers = place.lines.map((row) => row.line);
    const start = Math.min(...numbers),
      line = Math.max(...numbers);
    // Whether the range is all in GitHub's diff is the suggestion's check (suggestionSource).
    return { line, ...(start !== line ? { startLine: start } : {}), side: 'RIGHT' };
  };
  target.current =
    commentCallbacks && suggestionChat
      ? {
          problem: (place) => {
            if (!source) return 'This topic’s PR revision isn’t known, so chat can’t draft a suggestion here.';
            const location = lineOf(place);
            return typeof location === 'string' ? location : suggestionSource(location).problem;
          },
          suggest: (place, instruction) => {
            const location = lineOf(place);
            const problem = target.current?.problem(place);
            const lines = typeof location === 'string' ? undefined : suggestionSource(location).lines;
            if (problem || typeof location === 'string' || !lines || !source) {
              toast.add({ title: 'Can’t suggest a change here', description: problem ?? 'These lines can’t take a suggestion.' });
              return;
            }
            setActive(location);
            void draftSuggestion(suggestionKey(draftKeyOf(location)), {
              url: source.url,
              path: source.path,
              baseSha: source.baseSha,
              headSha: source.headSha,
              startLine: location.startLine ?? location.line,
              line: location.line,
              lines: [...lines],
              ...(instruction ? { instruction } : {}),
              ...suggestionChat,
            });
          },
        }
      : undefined;
  const suggestable = !!target.current;
  useEffect(() => {
    if (!suggestable) return;
    return registerSuggestTarget(suggestScope, {
      problem: (place) => (target.current ? target.current.problem(place) : 'Suggestions aren’t available here.'),
      suggest: (place, instruction) => target.current?.suggest(place, instruction),
    });
  }, [suggestScope, suggestable]);
  const renderAnnotation = ({ metadata: location }: DiffLineAnnotation<Location>) => (
    <div className="font-sans text-foreground text-sm">
      {notes
        .filter((note) => note.line === location.line && note.side === location.side)
        .map((note) => (
          <InlineCodeExplanation key={`${note.side}:${note.line}:${note.text}`} explanation={note} />
        ))}
      {commentCallbacks && active_ && active_.line === location.line && active_.side === location.side && (
        <InlineCommentForm
          key={draftKeyOf(active_)}
          draftKey={draftKeyOf(active_)}
          label={
            active_.startLine
              ? `Comment on ${active_.side === 'LEFT' ? 'old' : 'new'} lines ${active_.startLine}–${active_.line}`
              : undefined
          }
          onCancel={() => setActive(null)}
          suggestionSource={suggestionSource(active_)}
          onSubmit={async (body) => {
            const where = active_;
            const lines = where.side === 'LEFT' ? model.shown?.before : model.shown?.after;
            const target = suggestionSource(where).lines;
            // The lines as shown; a line not shown is left out rather than written blank.
            const snippet: string[] = [];
            for (let n = where.startLine ?? where.line; n <= where.line; n++) {
              const text = lines?.get(n);
              if (text !== undefined) snippet.push(text.replace(/\r$/, ''));
            }
            await commentCallbacks.onAddComment({
              filePath,
              ...where,
              body,
              slideIndex,
              hunkHeader: saved.headers.get(`${where.side}:${where.line}`) ?? (hunks.at(0)?.hunkHeader ?? ''),
              codeSnippet: snippet.join('\n'),
              ...(target ? { targetLines: [...target] } : {}),
            });
            setActive(null);
          }}
        />
      )}
      {commentCallbacks &&
        fileComments
          .filter((c) => c.line === location.line && c.side === location.side)
          .map((c) => (
            <CommentBubble
              key={c.id}
              comment={c}
              onEdit={commentCallbacks.onEditComment}
              onRemove={commentCallbacks.onRemoveComment}
            />
          ))}
      {threads.filter((t) => t.line === location.line && t.diffSide === location.side).map((t) => renderThread?.(t))}
    </div>
  );
  return (
    <div ref={root} className="review-diff select-text min-w-0" data-suggest-scope={suggestScope}>
      {model.parts && model.parts.length > 0 && (
        <ChangesDiff
          parts={model.parts}
          file={{ name: path, prevName: source?.previousPath, status: fileStatus }}
          layout={diffLayout}
          options={options}
          annotations={annotations}
          renderAnnotation={renderAnnotation}
          status={model.gapStatus}
          onReveal={model.gaps ? (part, direction) => model.revealLines(part.gap, direction) : undefined}
          canReveal={model.canReveal}
          onRetry={model.retry}
          scopes={model.scopes}
          structure={model.structure}
          scopeNote={model.scopeNote}
          scopeAt={model.scopeAt}
          onShowDefinition={model.showDefinition}
          rails={model.rails}
          onCollapseScope={model.collapseScope}
          noise={model.noise}
          moves={model.moves}
          symbolNotes={symbolNotes}
          fences={fences}
          fenceScope={fenceScope}
          outline={
            outline
              ? {
            quiet: model.quietSymbols,
            symbols: model.symbols,
            pending: model.outlinePending,
            fileKey,
            fileName: path.slice(path.lastIndexOf('/') + 1),
            fileViewed,
            onMarkFileViewed,
            markFileLabel,
                }
              : undefined
          }
          stickyUnder={stickyUnder}
          changedLines={model.changedLines}
          since={model.since}
          target={sourceLocation ? { side: sourceLocation.side, line: sourceLocation.start } : undefined}
          lineCount={model.lineCount}
          plainGaps={plainGaps}
          onShowElsewhere={onShowElsewhere}
          onOpenHidden={onOpenHidden}
          hunkTags={hunkTags}
        />
      )}
      {saved.unreadable.map((hunk) => (
        <div key={hunk.hunkHeader} className="review-diff-unreadable" role="note">
          <p>This saved change could not be read as a diff. Its text is below.</p>
          <pre>{hunk.content}</pre>
        </div>
      ))}
    </div>
  );
}

/** Keep the renderer's shadow DOM boundary out of review navigation. */
export function findReviewLine(
  container: HTMLElement,
  filePath: string,
  line: number,
  side?: DiffSide
): HTMLElement | null {
  const roots: (HTMLElement | ShadowRoot)[] = [
    container,
    ...Array.from(container.querySelectorAll('diffs-container')).flatMap((el) =>
      el.shadowRoot ? [el.shadowRoot] : []
    ),
  ];
  for (const attr of side === 'LEFT'
    ? ['data-base-line']
    : side === 'RIGHT'
      ? ['data-line-number']
      : ['data-line-number', 'data-base-line']) {
    for (const root of roots) {
      const result = root.querySelector<HTMLElement>(`[data-file-path="${CSS.escape(filePath)}"][${attr}="${line}"]`);
      if (result) return result;
    }
  }
  return null;
}

/**
 * True while a block of `filePath` in `container` that can hold `line` is on the page but has not drawn its rows yet:
 * its lines are highlighted off the main thread, so a jump made just after the code opens can arrive before them. A
 * block whose saved ranges (`data-new-ranges`, `data-old-ranges`, set when the file shows in several) leave the line
 * out does not count, so a line no block holds is missed at once; nor does a block with no lines to draw
 * (`data-no-lines`: a rename-only or binary change).
 */
export function reviewLinesPending(container: HTMLElement, filePath: string, line: number): boolean {
  const spans = (text: string | undefined) =>
    !!text &&
    text.split(',').some((range) => {
      const [start, end] = range.split('-').map(Number);
      return line >= start && line <= end;
    });
  const groups = [...container.querySelectorAll<HTMLElement>('.review-file-group[data-file-path]')].filter(
    (group) =>
      group.dataset.filePath === filePath &&
      group.dataset.noLines === undefined &&
      ((!group.dataset.newRanges && !group.dataset.oldRanges) || spans(group.dataset.newRanges) || spans(group.dataset.oldRanges))
  );
  return groups.some((group) =>
    [...group.querySelectorAll('diffs-container')].some((host) => !host.shadowRoot?.querySelector('[data-line]'))
  );
}

/**
 * The block of `filePath` that holds `line`, when a topic shows the file in more than one block: the first rendered
 * block that shows the line, the new side first, then the first whose saved hunks span it (a collapsed block renders
 * none), else the file's first block. With a thread id, the block that shows that thread, placed or not.
 */
export function findReviewBlock(
  root: ParentNode,
  filePath: string,
  { line, side, threadId }: { line?: number; side?: DiffSide; threadId?: string } = {}
): HTMLElement | undefined {
  const blocks = [...root.querySelectorAll<HTMLElement>('.review-file-group[data-file-path]')].filter(
    (block) => block.dataset.filePath === filePath
  );
  if (threadId) {
    const holder = blocks.find((block) => block.querySelector(`[data-thread-id="${CSS.escape(threadId)}"]`));
    if (holder) return holder;
  }
  return resolveBlock(
    blocks,
    { line, side },
    (block, s) => line !== undefined && !!findReviewLine(block, filePath, line, s),
    (block, s) => (s === 'LEFT' ? block.dataset.oldRanges : block.dataset.newRanges)
  );
}

/**
 * When a line is not on screen because a quiet change holds it (#396), opens that change: a jump then finds the line
 * once the diff renders. Whether it opened one.
 */
export function openReviewLine(container: HTMLElement, filePath: string, line: number, side?: DiffSide): boolean {
  const groups = [...container.querySelectorAll<HTMLElement>('.review-file-group[data-file-path]')].filter((group) => group.dataset.filePath === filePath);
  const scopes: HTMLElement[] = groups.length ? groups : container.matches('.review-file-group') ? [container] : [container];
  return scopes.some((scope) => openQuietLine(scope, line, side === 'LEFT' ? 'before' : 'after'));
}

export function reviewCodeSelection(container: HTMLElement) {
  for (const host of container.querySelectorAll('diffs-container')) {
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- needed: the type check fails without it (false positive)
    const root = host.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null;
    const selection = root?.getSelection?.();
    if (selection && !selection.isCollapsed && selection.rangeCount) return selection;
  }
  return window.getSelection();
}

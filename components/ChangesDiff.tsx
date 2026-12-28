import { Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { processFile, type DiffLineAnnotation, type FileDiffOptions } from '@pierre/diffs';
import {
  GAP_STEP,
  SLICE_CHROME,
  estimateSliceHeight,
  hunkSlices,
  type DiffSlice,
  hunkCounts,
  sliceCacheId,
  hunkRange,
  placeOfLine,
  newLineAt,
  hiddenBetween,
  type GapDirection,
  type HiddenTarget,
  type GapPart,
  type HunkCounts,
  type HunkRange,
} from '../lib/diff-gaps';
import { applyCodePalette } from '../lib/diff-code-palette';
import { HERE_CSS, WRITTEN_CSS, clearHere, markHere, markSection, markWritten, reapplyHere } from '../lib/diff-here';
import { LoadingIndicator } from './LoadingState';
import { ELSEWHERE, HeaderRow, HunkScopeLabel, TopLevelLabel, elsewhereBody, hiddenBody, hiddenLabel, type HeaderTag, type SinceLabel } from './DiffHunkHeader';
import { hunkTagInfo, shownByTagFilter, viewHunkTag, type DiffHunkTags } from '../lib/hunk-tags';
import { DIFF_HOST_STYLE as diffStyle } from '../lib/diff-host-style';
import { KeptFileDiff } from './KeptFileDiff';
import { FLAT_TOKEN_CSS, FLAT_TOKENS } from '../lib/diff-token-flatten';
import { lineMarks } from '../lib/token-diff';
import { TOKEN_MARKS } from '../lib/token-marks-paint';
import { diffRenderCacheKey } from '../lib/diff-render-key';
import { definitionNoun, jumpLabel, revealLabel, spokenChain, type HunkScope, type LinePoint } from '../lib/hunk-scopes';
import { SCOPE_TINT } from '../lib/code-palette';
import type { ScopeRail } from '../lib/show-scope';
import type { ChangedSymbol } from '../lib/symbol-outline';
import { DiffOutline, type OutlineProps } from './DiffOutline';
import { beginJump, isNewestJump, jumpEnds, jumpsSettled, jumpTakesOff, peekReviewTarget, registerSymbolTarget, setReadingPlace } from '../lib/tree-symbol-sync';
import { noteLayout, registerSettled } from '../lib/test-settled';
import { isResizing } from '../lib/resize-activity';
import { pinnedByBox } from '../lib/pinned-bars';
import { FAST_SCROLL_PX_PER_MS, createAutoViewer, diffRowPositions, type AutoViewSymbol } from '../lib/symbol-auto-view';
import { PAGE_OVERLAP_LINES, registerPager } from '../lib/review-paging';
import { isFileViewed, isSymbolViewed, wasSymbolUnticked } from '../lib/file-view-progress';
import { markReviewSymbols } from '../lib/symbol-file-sync';
import { CODE_LINE_HEIGHT, HUNK_SLICE_SIZE, SYNTAX_TOKENS } from '../lib/review-diff';
import { definitionLines, type DefinitionReveal, type SyntaxDefinition } from '../lib/syntax-scope';
import { ArrowRightLeft, BookOpen, ChevronRight } from 'lucide-react';
import { markerWords, type ExplainedMarker } from '../lib/explained-markers';
import { quietKindInfo } from '../lib/quiet-changes-header';
import { blockKey, changeBlocks, hunkNoise, noiseLabel, quietKind, type HunkNoise } from '../lib/semantic-noise';
import { NO_SWITCHES, switchesSignature, type QuietClass } from '../lib/noise-switches';
import { readingLoad, type LedgerEntry } from '../lib/reading-load';
import { NoiseLedgerList } from './QuietChanges';
import type { DiffMoves, DiffNoise } from './useDiffFileModel';
import { DependencySummaryBar } from './DependencySummaryBar';
import type { DependencySummary } from '../lib/dependency-summary';
import type { MoveMark } from '../lib/moved-symbols-store';
import { MoveNavigation } from '../lib/use-moved-symbols';
import { READER_SCROLLS, jumpPhase, readerScrolls, waitsForReveal } from '../lib/jump-retry';
import { moveEditsLabel, moveNoteLines, moveWords, movedLineKeys, withMoveTokens } from '../lib/moved-symbols-view';
import { SINCE_CSS, markSince } from '../lib/since-viewed-marks';
import { COMPARISON_HOLDER, diffHosts, lineElement } from '../lib/diff-line-lookup';
import { registerSinceTarget } from '../lib/since-viewed-nav';
import type { SinceRemoved, SinceViewedLines } from '../lib/since-viewed';
import { hunkChangedSince, interdiffWithin, unchangedRuns } from '../lib/since-review';
import { InterdiffLabel, OnlyChangedToggle, UnchangedHunksBar, sameChange, type SinceReviewFile } from './SinceReviewDiff';
import { quietInFold } from '../lib/since-review-noise';
import type { InterdiffHunk } from '../lib/since-review';
import { SinceRemovedNote } from './SinceRemovedNote';
import { SymbolNoteView } from './SymbolNoteView';
import { symbolNoteLines, type SymbolNote } from '../lib/symbol-notes';
import { SYMBOL_USES_CSS } from '../lib/symbol-uses';

type GapBarPart = Extract<GapPart, { kind: 'gap' }>;
export type GapStatus =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  /** The after text no longer matches the patch, and the view cannot refresh it (a local review). */
  | { kind: 'stale' }
  /** The after text did not match the patch: the PR's changes and the file are loading again (useDiffFileModel). */
  | { kind: 'refreshing' }
  /** Still no match after that refresh, at the same revision. The reader can refresh again (`onRetry`). */
  | { kind: 'mismatch' };
/** The statuses a gap bar shows instead of its reveal controls. */
const blocked = (status: GapStatus) =>
  status.kind === 'stale' || status.kind === 'error' || status.kind === 'refreshing' || status.kind === 'mismatch';

const parse = (patch: string) => processFile(patch, { throwOnError: true });
/**
 * Pierre keeps a classic scrollbar's gutter under every diff, so each hunk of a file showed an empty scrollbar track.
 * A hunk scrolls sideways only when its lines overflow, with the app's thin scrollbar, and otherwise ends with the
 * same padding it starts with. Wrapped lines never overflow.
 */
export const CHANGES_CSS = `[data-code] {
  overflow-x: auto;
  scrollbar-gutter: auto;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--muted-foreground) 60%, var(--background)) transparent;
  padding-bottom: var(--diffs-gap-block, var(--diffs-gap-fallback));
}
/* A line scrolled to lands below the file header and its hunk's pinned header (#395). */
[data-line] { scroll-margin-top: var(--diff-sticky-offset, 0px); }
/* Where a jump or a review check took the reader (lib/diff-here.ts). */
${HERE_CSS}
/* A review check previews its source without moving the reading position. */
[data-check-preview] { box-shadow:inset 0 0 0 100vmax rgb(47 85 212 / 24%); }
@media (forced-colors:active) { [data-check-preview] { outline:1px dotted Highlight; outline-offset:-1px; } }
/* Show scope (lib/show-scope.ts): a definition shown whole because it is short has its line numbers on a quiet blue
   block, from its signature to its last line, rounded at both ends, so its extent reads at a glance while its lines
   keep their own colours. The block is the cell's own ::after, under the number (Pierre lifts the number's content to
   z-index 1), so it never touches the cell's backgrounds: the change colour, and the since and written marks, stay
   whole under it, and its corners round only itself. No rail or bar (DESIGN.md, No side-stripe indicators). A cell
   marked "here" lends its ::after to that band for the 2 s it shows. Forced colours drop the tint: a dotted outline
   keeps the extent. (\`data-scope-rail\` keeps its name: markRails writes it, and the browser checks read it.) */
[data-column-number][data-scope-rail]:not([data-here])::after {
  content: ''; position: absolute; inset: 0 2px; z-index: 0; pointer-events: none;
  background-color: color-mix(in srgb, var(--code-ring, #9bb8ff) ${Math.round(SCOPE_TINT * 100)}%, transparent);
}
[data-column-number][data-scope-rail=start]:not([data-here])::after { inset-block-start: 1px; border-start-start-radius: 5px; border-start-end-radius: 5px; }
[data-column-number][data-scope-rail=end]:not([data-here])::after { inset-block-end: 1px; border-end-start-radius: 5px; border-end-end-radius: 5px; }
[data-column-number][data-scope-rail=only]:not([data-here])::after { inset-block: 1px; border-radius: 5px; }
@media (forced-colors: active) { [data-column-number][data-scope-rail] { outline: 1px dotted Highlight; outline-offset: -1px; } }
/* Quiet changes (#396): in a hunk that also changes code, the lines whose change is only formatting or comments, and
   that the reader hides, keep their text and lose most of their change colour, so the code change reads first. */
[data-line][data-noise-line], [data-column-number][data-noise-line] {
  background-image: linear-gradient(color-mix(in srgb, var(--diffs-bg) 62%, transparent), color-mix(in srgb, var(--diffs-bg) 62%, transparent));
}
[data-noise-line] [data-diff-span] { background-color: transparent; }
/* Moved symbols (#398): the lines a move carried over unchanged keep their text and lose most of their change colour,
   so the move's real edits, which keep theirs, read first. */
[data-line][data-moved-line], [data-column-number][data-moved-line] {
  background-image: linear-gradient(color-mix(in srgb, var(--diffs-bg) 70%, transparent), color-mix(in srgb, var(--diffs-bg) 70%, transparent));
}
[data-moved-line] [data-diff-span] { background-color: transparent; }
/* Lines changed since the reader viewed the file (lib/since-viewed-marks.ts): after the dimming rules, so a quiet or
   moved line that changed since still shows it. */
${SINCE_CSS}
/* Lines a conflict resolver wrote, which neither side had (#445 item 10): the steady here. Last, so a dimming rule
   above never hides it. */
${WRITTEN_CSS}
${FLAT_TOKEN_CSS}
/* Names that go to a changed symbol (components/DiffSymbolLinks.tsx): under the pointer a dotted underline, with ⌘
   held a solid one in the link colour and a hand for the pointer; ⌘ held on its own underlines every one on screen. */
::highlight(gnosis-symbol-link), ::highlight(gnosis-symbol-link-all) { text-decoration: underline 1px var(--ring, currentColor); text-underline-offset: 3px; }
::highlight(gnosis-symbol-link-hint) { text-decoration: underline dotted 1px color-mix(in srgb, var(--ring, currentColor) 70%, transparent); text-underline-offset: 3px; }
:host([data-symbol-link-hover]) [data-line] { cursor: pointer; }
/* The other uses of the name under the pointer (lib/symbol-uses.ts). */
${SYMBOL_USES_CSS}`;
const NO_ANNOTATIONS: never[] = [];
/** A gap of plain unchanged lines: none of a topic's left-out changes, none shown elsewhere. */
const plainGap = (part: { gap: { opaque?: boolean; elsewhere?: unknown; hiddenIn?: readonly unknown[] } }) =>
  !part.gap.opaque && part.gap.elsewhere === undefined && !part.gap.hiddenIn?.length;
const NO_RAILS: readonly ScopeRail[] = [];
const lines = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'line' : 'lines'}`;


/**
 * Pierre re-renders a diff whenever its options differ, and compares callbacks by identity. Callbacks forward to
 * the latest props, so a parent render that only makes new closures leaves every slice alone.
 */
function useStableOptions<A>(options: FileDiffOptions<A, undefined>): FileDiffOptions<A, undefined> {
  const latest = useRef(options);
  latest.current = options;
  const signature = JSON.stringify(options, (_key, value: unknown) => (typeof value === 'function' ? 'ƒ' : value));
  return useMemo(() => {
    const stable: Record<string, unknown> = { ...options };
    for (const [key, value] of Object.entries(options))
      if (typeof value === 'function')
        stable[key] = (...args: unknown[]) =>
          (latest.current as Record<string, ((...a: unknown[]) => unknown) | undefined>)[key]?.(...args);
    return stable;
  }, [signature]);
}

const SliceDiff = memo(function SliceDiff<A>({
  slice,
  options,
  annotations,
  renderAnnotation,
  style,
}: {
  slice: DiffSlice;
  options: FileDiffOptions<A, undefined>;
  annotations: DiffLineAnnotation<A>[];
  renderAnnotation: (annotation: DiffLineAnnotation<A>) => ReactNode;
  style: CSSProperties;
}) {
  // Under a worker pool (lib/diff-worker-pool.tsx), Pierre keeps each keyed diff's highlighted lines, so a slice that
  // mounts again with the same lines draws without tokenizing them again. The key names everything those lines depend
  // on (lib/diff-render-key.ts); Pierre also treats diffs with one key as the same diff.
  const flatTokens = !!(options as Record<string, unknown>)[FLAT_TOKENS];
  const fileDiff = useMemo(
    () => ({
      ...slice.diff,
      cacheKey: diffRenderCacheKey({
        digest: slice.digest,
        name: slice.diff.name,
        prevName: slice.diff.prevName,
        lang: slice.diff.lang,
        flatTokens,
        overflow: options.overflow,
      }),
    }),
    [slice.diff, slice.digest, flatTokens, options.overflow]
  );
  return (
    <KeptFileDiff
      fileDiff={fileDiff}
      options={options}
      lineAnnotations={annotations}
      renderAnnotation={renderAnnotation}
      style={style}
    />
  );
}) as <A>(props: {
  slice: DiffSlice;
  options: FileDiffOptions<A, undefined>;
  annotations: DiffLineAnnotation<A>[];
  renderAnnotation: (annotation: DiffLineAnnotation<A>) => ReactNode;
  style: CSSProperties;
}) => ReactNode;

/**
 * A slice of a large file that mounts its diff later. It keeps its estimated height until the diff inside has drawn
 * (#550). Mounting attaches an empty diff host, and Pierre fills it a moment later. Without the estimate, a slice
 * laid out in that moment remembers a near-zero size, and content-visibility then skips it at that size. The
 * document is then one slice too short, and the reader's place jumps by that much when the slice draws again.
 */
function ProgressiveSlice({ sliceKey, estimate, shown, children }: { sliceKey: string; estimate: number; shown: boolean; children: ReactNode }) {
  const holder = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(false);
  useLayoutEffect(() => {
    const host = holder.current?.firstElementChild;
    if (!shown || drawn || !host) return;
    // A skipped slice reports nothing until it is near the screen again, and keeps its estimate until then.
    const observer = new ResizeObserver((entries) => {
      if (entries.some((entry) => entry.contentRect.height > 0)) setDrawn(true);
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [shown, drawn]);
  return (
    <div
      ref={holder}
      className="changes-slice"
      data-slice={sliceKey}
      data-mounted={shown || undefined}
      data-drawn={(shown && drawn) || undefined}
      style={{ containIntrinsicBlockSize: `auto ${estimate}px`, minHeight: shown && drawn ? undefined : estimate }}
    >
      {shown && children}
    </div>
  );
}

/** Mounting waits this long after the last key typed in a field. */
const TYPING_PAUSE_MS = 500;
let lastTyped = -Infinity;
let typingWatched = false;
/** Inserting a diff costs style, layout and, with an accessibility client running, accessibility work. A `:has()`
 * rule in the page can make each insertion restyle far more than the diff: Tailwind's group `has` variants made
 * it restyle the whole document (#366; tests/tailwind-has.test.ts). While someone types a comment, that cost would
 * land on their keys, so background mounting waits for a pause in typing. */
function watchTyping() {
  if (typingWatched) return;
  typingWatched = true;
  const typed = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (target && (target.isContentEditable || target.matches('input, textarea'))) lastTyped = performance.now();
  };
  for (const type of ['keydown', 'beforeinput', 'compositionupdate']) document.addEventListener(type, typed, true);
}
/** Runs `run` in an idle period at least `TYPING_PAUSE_MS` after the last key typed in a field. Returns a cancel. */
function whenIdle(run: () => void): () => void {
  watchTyping();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle: number | undefined;
  const attempt = () => {
    const wait = lastTyped + TYPING_PAUSE_MS - performance.now();
    if (wait > 0) {
      timer = setTimeout(attempt, wait);
      return;
    }
    if (typeof requestIdleCallback === 'function')
      idle = requestIdleCallback(
        () => {
          // A key may have arrived while waiting for idle time.
          if (lastTyped + TYPING_PAUSE_MS > performance.now()) attempt();
          else run();
        },
        { timeout: 1000 }
      );
    else timer = setTimeout(run, 0);
  };
  attempt();
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    if (idle !== undefined) cancelIdleCallback(idle);
  };
}

/** Diffs from `from` up to about `ROWS_PER_TASK` rows, at least one. */
function batch(slices: DiffSlice[], from: number): DiffSlice[] {
  const result: DiffSlice[] = [];
  let rows = 0;
  for (let i = from; i < slices.length && (!result.length || rows + slices[i].unifiedRows <= ROWS_PER_TASK); i++) {
    result.push(slices[i]);
    rows += slices[i].unifiedRows;
  }
  return result;
}

/**
 * "Show whole function": the innermost definition, right after the breadcrumb. Where show scope showed a definition
 * whole (lib/show-scope.ts), "Collapse function" takes the hunk back to plain context.
 */
function ShowDefinition({
  scope,
  onShow,
  onCollapse,
}: {
  scope?: HunkScope;
  onShow?: (reveal: DefinitionReveal) => void;
  onCollapse?: (key: string) => void;
}) {
  // A definition the rule showed offers to collapse, even when a long stretch of it stays hidden between two of its
  // hunks: that stretch's own gap bar shows it.
  if (scope?.shown && onCollapse) {
    const { key, definition } = scope.shown;
    const noun = definitionNoun(definition);
    return (
      <button
        type="button"
        className="diff-context-button diff-gap-text"
        data-collapse-scope=""
        title={`This ${definitionLines(definition).toLocaleString()}-line ${noun} shows whole because it is short. Show only the change and its context.`}
        onClick={() => onCollapse(key)}
      >
        <span className="icon-mask icon-fold-vertical" aria-hidden="true" />
        <span className="diff-gap-label">Collapse {noun}</span>
      </button>
    );
  }
  if (!scope?.reveal || !onShow) return null;
  const signature = scope.reveal.kind === 'signature';
  return (
    <button
      type="button"
      className="diff-context-button diff-gap-text"
      data-show-definition=""
      title={
        signature
          ? `This ${definitionLines(scope.definition).toLocaleString()}-line definition is too long to show whole; this shows its signature.`
          : revealLabel(scope)
      }
      onClick={() => scope.reveal && onShow(scope.reveal)}
    >
      <span className="icon-mask icon-unfold-vertical" aria-hidden="true" />
      <span className="diff-gap-label">{revealLabel(scope)}</span>
    </button>
  );
}

/** A gap bar's controls and messages for its state: stale, failed, short, or the chevrons and Show all. */
function gapControls(part: GapBarPart, status: GapStatus, reveal: (direction: GapDirection) => () => void, onRetry?: () => void) {
  const { hidden, above, below } = part;
  const known = hidden !== undefined;
  if (status.kind === 'stale')
    return {
      body: (
        <span className="diff-gap-message" role="status">
          This file changed on GitHub after the diff loaded. Refresh the PR to show more lines.
        </span>
      ),
    };
  if (status.kind === 'refreshing')
    return {
      body: (
        <LoadingIndicator className="diff-gap-loading" announce={false}>
          Updating to the latest version…
        </LoadingIndicator>
      ),
    };
  if (status.kind === 'mismatch')
    return {
      body: (
        <>
          <span className="diff-gap-message" role="status">
            Couldn’t match this file to its diff.
          </span>
          {onRetry && (
            <button type="button" className="diff-context-button diff-gap-text" onClick={onRetry}>
              Refresh
            </button>
          )}
        </>
      ),
    };
  if (status.kind === 'error')
    return {
      body: (
        <>
          <span className="diff-gap-message" role="alert">
            {status.message}
          </span>
          {onRetry && (
            <button type="button" className="diff-context-button diff-gap-text" onClick={onRetry}>
              Retry
            </button>
          )}
        </>
      ),
    };
  if (known && hidden <= GAP_STEP)
    return {
      body: (
        <button type="button" className="diff-context-button diff-gap-text" onClick={reveal('all')}>
          <span className="icon-mask icon-unfold-vertical" aria-hidden="true" />
          <span className="diff-gap-label">Show {lines(hidden)}</span>
        </button>
      ),
    };
  return {
    gutter: (
      <>
        {above && (
          <button
            type="button"
            className="diff-context-button"
            aria-label={`Show ${GAP_STEP} lines below the change above`}
            title={`Show ${GAP_STEP} lines below the change above`}
            onClick={reveal('down')}
          >
            <span className="icon-mask icon-chevron-down" aria-hidden="true" />
          </button>
        )}
        {below && (
          <button
            type="button"
            className="diff-context-button"
            aria-label={`Show ${GAP_STEP} lines above the change below`}
            title={`Show ${GAP_STEP} lines above the change below`}
            onClick={reveal('up')}
          >
            <span className="icon-mask icon-chevron-up" aria-hidden="true" />
          </button>
        )}
      </>
    ),
    body: (
      <>
        <span className="diff-gap-count">{known ? `${hidden.toLocaleString()} hidden` : 'Unchanged lines below'}</span>
        <button type="button" className="diff-context-button diff-gap-text" title={known ? `Show all ${lines(hidden)}` : 'Show the rest of the file'} onClick={reveal('all')}>
          <span className="icon-mask icon-unfold-vertical" aria-hidden="true" />
          <span className="diff-gap-label">{known ? 'Show all' : 'Show the rest'}</span>
        </button>
      </>
    ),
  };
}

/**
 * The lines after a file's last hunk: one quiet code-line row, on the code's background under a hairline, with what it
 * holds and the action at the code's text column ("82 more lines · Show", or "More lines · Show" when the length is
 * unknown). It heads nothing, so it never pins. On Feedback, with nothing to show and no length, it is left out.
 */
function TrailingBar({
  part,
  status,
  onReveal,
  onRetry,
  plain,
  onShowElsewhere,
  onOpenHidden,
}: {
  part: GapBarPart;
  status: GapStatus;
  onShowElsewhere?: (run: number, line?: number) => void;
  onOpenHidden?: (target: HiddenTarget) => (() => void) | undefined;
  /** Feedback's excerpt: with nothing to show and no length, the bar is left out. */
  plain?: boolean;
  onReveal?: (part: GapBarPart, direction: GapDirection) => void;
  onRetry?: () => void;
}) {
  const { hidden } = part;
  const known = hidden !== undefined;
  const busy = status.kind === 'loading' || status.kind === 'refreshing';
  // An excerpt that cannot load more (GitHub's saved hunk on Feedback) and does not know what follows says nothing.
  if (plain && !known && !onReveal) return null;
  const label = known ? `${lines(hidden)} hidden` : 'More lines may follow';
  const more = known ? `${hidden.toLocaleString()} more ${hidden === 1 ? 'line' : 'lines'}` : 'More lines';
  if (part.gap.hiddenIn?.length)
    return (
      <div
        className="diff-gap"
        role="group"
        aria-label={hiddenLabel(part)}
        data-gap={part.gap.index}
        data-trailing=""
        data-hidden-in=""
        data-elsewhere={part.gap.elsewhere}
      >
        <span className="diff-gap-trailing">
          {onReveal && part.more?.down && (
            <>
              <button
                type="button"
                className="diff-context-button diff-gap-text"
                title="Show the lines before the change left out here"
                onClick={() => onReveal(part, 'all')}
              >
                Show
              </button>
              <span className="diff-gap-dot" aria-hidden="true">
                ·
              </span>
            </>
          )}
          {hiddenBody(part.gap, onOpenHidden, onShowElsewhere)}
        </span>
      </div>
    );
  if (part.gap.elsewhere !== undefined)
    return (
      <div
        className="diff-gap"
        role="group"
        aria-label={ELSEWHERE}
        data-gap={part.gap.index}
        data-trailing=""
        data-elsewhere={part.gap.elsewhere}
      >
        <span className="diff-gap-trailing">
          {onReveal && part.more?.down && (
            <>
              <button
                type="button"
                className="diff-context-button diff-gap-text"
                title="Show the lines before the change another part shows"
                onClick={() => onReveal(part, 'all')}
              >
                Show
              </button>
              <span className="diff-gap-dot" aria-hidden="true">
                ·
              </span>
            </>
          )}
          {elsewhereBody(part.gap, onShowElsewhere)}
        </span>
      </div>
    );
  let body: ReactNode;
  if (onReveal && blocked(status)) body = gapControls(part, status, () => () => {}, onRetry).body;
  else
    body = (
      <>
        <span className="diff-gap-count">{more}</span>
        {onReveal && (
          <>
            <span className="diff-gap-dot" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              className="diff-context-button diff-gap-text"
              title={known ? `Show the last ${lines(hidden)}` : 'Show the rest of the file'}
              onClick={() => onReveal(part, 'all')}
            >
              Show
            </button>
          </>
        )}
        {status.kind === 'loading' && (
          <LoadingIndicator className="diff-gap-loading" announce={false}>
            Loading lines…
          </LoadingIndicator>
        )}
      </>
    );
  return (
    <div className="diff-gap" role="group" aria-label={label} aria-busy={busy || undefined} data-gap={part.gap.index} data-trailing="">
      <span className="diff-gap-trailing">{body}</span>
    </div>
  );
}

const OPAQUE = 'Other changes, not in this topic';

function GapBar({
  part,
  status,
  onReveal,
  onRetry,
  scope,
  fileName,
  fileOnly,
  note,
  range,
  counts,
  since,
  onShowDefinition,
  plain,
  onCollapseScope,
  onShowElsewhere,
  onOpenHidden,
  tag,
}: {
  /** The hunk below's code-class tag. */
  tag?: HeaderTag;
  since?: SinceLabel;
  part: GapBarPart;
  status: GapStatus;
  onReveal?: (part: GapBarPart, direction: GapDirection) => void;
  onRetry?: () => void;
  onShowElsewhere?: (run: number, line?: number) => void;
  onOpenHidden?: (target: HiddenTarget) => (() => void) | undefined;
  /** Name a gap by its hidden lines only, never as changes left out of a topic (Feedback). */
  plain?: boolean;
  scope?: HunkScope;
  /** The hunk below sits outside every definition of a parsed file: it is at the top level. */
  fileOnly?: boolean;
  /** The file's name, for the breadcrumb's tooltip and accessible label. */
  fileName?: string;
  /** Beside the location: the structure is loading, or failed to load. */
  note?: ReactNode;
  /** The hunk below's lines. */
  range?: HunkRange;
  /** What the hunk below changes. */
  counts?: HunkCounts;
  onShowDefinition?: (reveal: DefinitionReveal) => void;
  onCollapseScope?: (key: string) => void;
}) {
  const { hidden } = part;
  const known = hidden !== undefined;
  const busy = status.kind === 'loading' || status.kind === 'refreshing';
  const reveal = (direction: GapDirection) => () => onReveal?.(part, direction);
  // A topic that leaves out changes between its hunks says so: those lines are not the after side's alone.
  const opaque = plain && part.gap.opaque ? (known ? `${lines(hidden)} hidden` : 'Lines hidden') : OPAQUE;
  const elsewhere = part.gap.elsewhere;
  const hiddenIn = !!part.gap.hiddenIn?.length;
  const label = hiddenIn
    ? hiddenLabel(part)
    : elsewhere !== undefined
      ? ELSEWHERE
      : part.gap.opaque
        ? opaque
        : known
          ? `${lines(hidden)} hidden`
          : 'More lines may follow';
  // A gap over a change another block of the topic shows reveals nothing; it offers the jump there. What a gap leaves
  // out (`lead`) leads the bar, apart from the hunk below's tag, location and lines.
  const { gutter, body, lead } = hiddenIn
    ? {
        // Lines between the hunks and the change left out still reveal; the change does not.
        gutter:
          onReveal &&
          gapControls({ ...part, hidden: undefined, above: !!part.more?.down, below: !!part.more?.up }, status, reveal)
            .gutter,
        body: undefined,
        lead: hiddenBody(part.gap, onOpenHidden, onShowElsewhere),
      }
    : elsewhere !== undefined
      ? {
          // Lines between the hunks and the other block's change still reveal; the change does not.
          gutter:
            onReveal &&
            gapControls({ ...part, hidden: undefined, above: !!part.more?.down, below: !!part.more?.up }, status, reveal)
              .gutter,
          body: undefined,
          lead: elsewhereBody(part.gap, onShowElsewhere),
        }
      : part.gap.opaque
        ? {
            // Unchanged lines next to the hunks still show; the change between them belongs to another topic.
            gutter:
              onReveal &&
              gapControls({ ...part, hidden: undefined, above: !!part.more?.down, below: !!part.more?.up }, status, reveal)
                .gutter,
            // Feedback's "N lines hidden" is the bar's own count, not changes left out: it stays with the controls.
            body: plain ? <span className="diff-gap-count">{opaque}</span> : undefined,
            lead: plain ? undefined : <span className="diff-gap-count">{opaque}</span>,
          }
        : onReveal
          ? { ...gapControls(part, status, reveal, onRetry), lead: undefined }
          : {
              gutter: undefined,
              body: <span className="diff-gap-count">{known ? `${lines(hidden)} hidden` : null}</span>,
              lead: undefined,
            };
  const located = !!scope || (!!fileOnly && !!fileName);
  return (
    <div
      className="diff-gap"
      role="group"
      aria-label={label}
      aria-busy={busy || undefined}
      data-gap={part.gap.index}
      data-hunk-header=""
      data-elsewhere={elsewhere}
      data-hidden-in={hiddenIn || undefined}
      data-message={(onReveal && blocked(status)) || undefined}
    >
      <HeaderRow
        gutter={gutter}
        lead={lead}
        location={
          scope ? (
            <HunkScopeLabel scope={scope} file={fileName ?? ''} onShow={onShowDefinition} />
          ) : fileOnly && fileName ? (
            <TopLevelLabel file={fileName} />
          ) : undefined
        }
        controls={
          <>
            {body}
            {located && note}
            {status.kind === 'loading' && (
              <LoadingIndicator className="diff-gap-loading" announce={false}>
                Loading lines…
              </LoadingIndicator>
            )}
          </>
        }
        range={range}
        counts={counts}
        since={since}
        tag={tag}
        live
        action={<ShowDefinition scope={scope} onShow={onShowDefinition} onCollapse={onCollapseScope} />}
      />
    </div>
  );
}

/**
 * The element a file's diff scrolls in: Changes' stream, or an Explanation topic's code pane or document, which mark
 * themselves `data-diff-scroller`. File and hunk headers stick to its top.
 */
export const DIFF_SCROLLER = '.commit-diff-stream, [data-diff-scroller]';

/** The pinned state's thresholds: 0, 5%, 10%… 100% of a header in view (see the observer in ChangesDiff). */
const STUCK_THRESHOLDS = Array.from({ length: 21 }, (_, i) => i / 20);

/**
 * The diff's lines on screen, as places (`diffRowPositions`), first and last: the first and last code lines below the
 * pinned headers, found by a few hit tests. Undefined while none show, or a slice still mounting is in view (its
 * estimate, not its lines). The scrolled-through ticks and V's paging both read the screen this way.
 */
function diffOnScreen(
  element: HTMLElement,
  scroller: HTMLElement,
  header: HTMLElement | null | undefined,
  positions: ReadonlyMap<string, number>,
  split: boolean
): readonly [number, number] | undefined {
  const place = (point: LinePoint | undefined) => point && positions.get(`${point.side === 'before' ? 'b' : 'a'}${point.line}`);
  /** The first code line from `y` on, stepping a code line at a time towards `toward`, up to a few lines. */
  const probe = (x: number, y: number, toward: 1 | -1, limit: number) => {
    for (let step = 0; step < AUTO_PROBES; step++) {
      const at = y + toward * step * CODE_LINE_HEIGHT;
      if (toward === 1 ? at > limit : at < limit) return undefined;
      const found = place(lineAtPoint(x, at, element));
      if (found !== undefined) return found;
    }
    return undefined;
  };
  if (document.visibilityState === 'hidden' || !element.checkVisibility()) return undefined;
  const view = scroller.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  const covered = codeTop(element, view, header);
  const top = Math.max(view.top, box.top, covered) + 2;
  const bottom = Math.min(view.bottom, box.bottom) - 2;
  if (bottom <= top) return undefined;
  // A slice still waiting to mount shows its estimate, not its lines: nothing between counts as seen.
  for (const slice of element.querySelectorAll('.changes-slice:not([data-mounted])')) {
    const r = slice.getBoundingClientRect();
    if (r.bottom > top && r.top < bottom) return undefined;
  }
  const column = codeColumn(element.querySelector<HTMLElement>('[data-hunk-header]'));
  if (column === undefined) return undefined;
  // The code's text column; in the split diff, the new side's too, for rows that only add.
  const xs = [column + 2, ...(split ? [box.left + box.width * 0.75] : [])];
  const edge = (y: number, toward: 1 | -1, limit: number) => {
    const found = xs.map((x) => probe(x, y, toward, limit)).filter((value) => value !== undefined);
    return found.length ? (toward === 1 ? Math.min(...found) : Math.max(...found)) : undefined;
  };
  const first = edge(top, 1, bottom);
  const last = edge(bottom, -1, top);
  return first !== undefined && last !== undefined && first <= last ? [first, last] : undefined;
}
/**
 * The code's text column, from a hunk header: where its gutter ends (globals.css `.diff-gap-gutter`). Not the
 * breadcrumb's left edge, which a tag or what a gap leaves out pushes right.
 */
function codeColumn(bar: HTMLElement | null): number | undefined {
  return bar?.querySelector('.diff-gap-gutter')?.getBoundingClientRect().right;
}
/** Below the file's sticky header and the hunk header pinned under it: lines above this are covered. */
function codeTop(element: HTMLElement, view: DOMRect, header: HTMLElement | null | undefined) {
  return Math.max(
    header?.getBoundingClientRect().bottom ?? view.top,
    element.querySelector('[data-hunk-header][data-stuck]')?.getBoundingClientRect().bottom ?? view.top
  );
}

/** The scrolled-through ticks look at the view at most this often (lib/symbol-auto-view.ts). */
const LOOK_MS = 250;
/** Lines each of their two probes steps over, past a comment or a hunk header, before the look gives up. */
const AUTO_PROBES = 6;

/**
 * A probe that finds no line (a slice still mounting, a comment) looks again on this many following frames; a jump that
 * reached a place but never an exact one lands there best-effort after as many.
 */
const MISSED_PROBES = 30;

/**
 * How long, in ms, the view must be still after a scroll with a hunk bar pinned before the bars are read again from
 * their boxes, when no `scrollend` read them: scroll anchoring moves the view with no `scrollend` (#808).
 */
const PINNED_QUIET_MS = 150;

/**
 * The diff line at a point of the screen, inside `section`: one hit test, into the diff's shadow root. A deleted line
 * is on the old side, by its old number; any other line is on the new side, by its new number, in either column of the
 * split diff. Undefined over anything else (a header, a comment, a slice still mounting).
 */
function lineAtPoint(x: number, y: number, section: Element): LinePoint | undefined {
  let hit = document.elementFromPoint(x, y);
  if (hit?.shadowRoot) hit = hit.shadowRoot.elementFromPoint(x, y) ?? hit;
  const host = hit && (hit.getRootNode() as ShadowRoot).host;
  // The comparison's rows (Only what changed) are numbered by the baseline: they are no place in the PR diff.
  if (!hit || !host || !section.contains(host) || host.closest(COMPARISON_HOLDER)) return undefined;
  const line = hit.closest<HTMLElement>('[data-line]');
  if (!line) return undefined;
  const before = line.dataset.lineType === 'change-deletion';
  const number = Number(!before && line.closest('[data-deletions]') ? line.dataset.altLine : line.dataset.line);
  return number ? { side: before ? 'before' : 'after', line: number } : undefined;
}

/**
 * Names where the reader is in a pinned header (`bar`): the definitions around the code line just below it, and that
 * line. One hit test finds the line, inside the diff's shadow root; the slots are rewritten only when the place
 * changes. A deleted line is named by the old file's definitions and its old number.
 */
function followReader(
  bar: HTMLElement,
  scopeAt: ((point: LinePoint) => readonly SyntaxDefinition[] | undefined) | undefined,
  file: string,
  /** Hears the definitions around the reader's line whenever they change: the Changes tree follows them. */
  onPlace?: (chain: readonly SyntaxDefinition[], line?: string) => void
): boolean {
  const column = codeColumn(bar);
  const section = bar.parentElement;
  if (column === undefined || !section) return true;
  // Two reads of the pinned bar's own boxes: the code's text column, and the bar's bottom edge.
  const x = column + 2;
  // Half a code line below the bar: the first line mostly in view, not one sliding out under the bar.
  const y = bar.getBoundingClientRect().bottom + 10;
  const point = lineAtPoint(x, y, section);
  // Nothing to name yet, such as a slice still mounting: the caller looks again next frame.
  if (!point) return false;
  const before = point.side === 'before';
  const number = point.line;
  const chain = scopeAt?.(point);
  const previous = bar.getAttribute('data-live-key')?.split(':')[2];
  // A deleted line without the old file's definitions keeps the place named last: it sits among the same lines.
  // The side is part of the place: each crumb jumps to its definition's first line in its side's numbers (#417).
  const scopeKey = chain
    ? `${point.side[0]}${chain.map((d) => d.start).join(',')}`
    : before && previous !== undefined
      ? previous
      : '-';
  const key = `${point.side}:${number}:${scopeKey}`;
  // Told on every look, not only when the place changes: a header that pins again on the line it left must say so
  // again, after the place was cleared while nothing was pinned. The listener drops repeats.
  if (chain) onPlace?.(chain, `${point.side === 'before' ? 'b' : 'a'}${point.line}`);
  if (bar.getAttribute('data-live-key') === key) return true;
  bar.setAttribute('data-live-key', key);
  const lineSlot = bar.querySelector('.diff-gap-live-line');
  if (lineSlot) lineSlot.textContent = before ? `old L${number}` : `L${number}`;
  const slot = bar.querySelector<HTMLElement>('.diff-gap-live');
  if (slot && chain && previous !== scopeKey) {
    // A crumb with focus stays focused across the rewrite: on its definition's crumb, or else the innermost.
    const focused = slot.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.start ?? '' : undefined;
    closeFolded(bar);
    slot.replaceChildren(...liveCrumbs(chain, point.side));
    slot.setAttribute(
      'aria-label',
      chain.length ? spokenChain(file, chain.map((definition) => ({ definition }))) : `In ${file}, outside any definition`
    );
    fitCrumbs([slot]);
    if (focused !== undefined) {
      // Removing the focused crumb may leave the bar matching :focus-within; the mark keeps the crumbs shown.
      bar.setAttribute('data-live-focus', '');
      focusCrumb(slot, focused);
      if (!slot.contains(document.activeElement)) bar.removeAttribute('data-live-focus');
    }
  }
  if (chain || scopeKey === '-') bar.setAttribute('data-live', chain ? 'scope' : 'line');
  return true;
}

/**
 * A chain as the breadcrumb shows it, the whole chain folding from the outside like the hunk's own, or "top level".
 * Each crumb is a button that scrolls to its definition's first line, in `side`'s numbers (#417); "…" and the
 * separators are hidden from screen readers.
 */
function liveCrumbs(chain: readonly SyntaxDefinition[], side: LinePoint['side']): Node[] {
  const make = (tag: string, className: string, text?: string) => {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const decorative = (element: HTMLElement) => {
    element.setAttribute('aria-hidden', 'true');
    return element;
  };
  if (!chain.length) {
    const top = make('span', 'diff-gap-crumb', 'top level');
    top.setAttribute('data-top-level', '');
    return [top];
  }
  const groups = chain.map((definition, index) => {
    const group = make('span', 'diff-gap-crumb-group');
    if (index > 0) group.append(decorative(make('span', 'diff-gap-crumb-separator', '›')));
    const crumb = make('button', 'diff-gap-crumb') as HTMLButtonElement;
    crumb.type = 'button';
    crumb.dataset.jump = '';
    crumb.dataset.side = side;
    crumb.dataset.start = String(definition.start);
    crumb.dataset.signatureEnd = String(definition.signatureEnd);
    crumb.dataset.end = String(definition.end);
    crumb.setAttribute('aria-label', jumpLabel(definition));
    crumb.title = jumpLabel(definition);
    const code = make('code', '');
    const keyword = definition.crumbKeyword;
    if (keyword && definition.crumb.startsWith(`${keyword} `))
      code.append(make('span', 'diff-gap-kind', keyword), ` ${definition.crumb.slice(keyword.length + 1)}`);
    else code.textContent = definition.crumb;
    crumb.append(code);
    if (index === chain.length - 1) {
      crumb.setAttribute('data-innermost', '');
      group.setAttribute('data-last', '');
    }
    group.append(crumb);
    return group;
  });
  if (chain.length < 2) return groups;
  // Folded crumbs are still reachable: "…" opens them as a list under the bar (openFolded).
  const more = make('button', 'diff-gap-more', '…') as HTMLButtonElement;
  more.type = 'button';
  more.dataset.more = '';
  more.setAttribute('aria-haspopup', 'true');
  more.setAttribute('aria-expanded', 'false');
  more.setAttribute('aria-label', 'Show the folded levels');
  more.title = 'Show the folded levels';
  return [more, ...groups];
}

/** Frames a pinned crumb's jump waits at most for its reveal to render before it scrolls, once no read it waits on is
 * still going: a reveal the view cannot make (a topic without those lines) changes nothing. */
const REVEAL_WAIT_FRAMES = 10;
/** A jump's scroll: 250 ms for a short way, up to 450 ms for a screen or more (it never animates more than a screen). */
const jumpDuration = (distance: number, screen: number) => 250 + 200 * Math.min(1, distance / Math.max(1, screen));
/** Exponential ease-out, reaching 1 at 1. */
const easeOut = (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t));

/**
 * Marks the rows of each definition shown whole by show scope (lib/show-scope.ts) for its gutter block: `start` on its first
 * line, `end` on its last, `mid` between, on the new side's rows and their gutter cells. Deleted rows inside it carry
 * the block through. Attributes change only where they differ, so a pass over a diff that is already marked writes
 * nothing; a diff with no rails and none marked costs one query.
 */
function markRails(host: Element, rails: readonly ScopeRail[]) {
  const root = host.shadowRoot;
  if (!root) return;
  if (!rails.length && !root.querySelector('[data-scope-rail]')) return;
  const gutters = new Map<string, Element>();
  for (const cell of root.querySelectorAll('[data-column-number]'))
    if (!cell.closest('[data-deletions]')) gutters.set(cell.getAttribute('data-line-index') ?? '', cell);
  const write = (element: Element | undefined, value: string | undefined) => {
    if (!element || element.getAttribute('data-scope-rail') === (value ?? null)) return;
    if (value) element.setAttribute('data-scope-rail', value);
    else element.removeAttribute('data-scope-rail');
  };
  let open: ScopeRail | undefined;
  for (const row of root.querySelectorAll<HTMLElement>('[data-line]')) {
    if (row.closest('[data-deletions]')) continue;
    let value: string | undefined;
    if (row.dataset.lineType === 'change-deletion') value = open ? 'mid' : undefined;
    else {
      const line = Number(row.dataset.line);
      const rail = rails.find((r) => line >= r.start && line <= r.end);
      value = !rail ? undefined : rail.start === rail.end ? 'only' : line === rail.start ? 'start' : line === rail.end ? 'end' : 'mid';
      open = rail && line < rail.end ? rail : undefined;
    }
    write(row, value);
    write(gutters.get(row.getAttribute('data-line-index') ?? ''), value);
  }
}

/**
 * Marks changed rows by side and line (`a12`, `b9`) with an attribute, on the rows and their gutter cells: the quiet
 * lines of hunks that also change code (#396, `data-noise-line`) and the lines a move carried over unchanged (#398,
 * `data-moved-line`). One pass over the rows writes each attribute; attributes change only where they differ, and a
 * diff with nothing to mark and nothing marked costs one query per attribute.
 */
function markLines(host: Element, marks: readonly (readonly [attribute: string, lines: ReadonlySet<string>])[]) {
  const root = host.shadowRoot;
  if (!root) return;
  const live = marks.filter(([attribute, lines]) => lines.size || root.querySelector(`[${attribute}]`));
  if (!live.length) return;
  const gutters = new Map<string, Element[]>();
  for (const cell of root.querySelectorAll('[data-column-number]')) {
    const index = cell.getAttribute('data-line-index') ?? '';
    gutters.set(index, [...(gutters.get(index) ?? []), cell]);
  }
  for (const row of root.querySelectorAll<HTMLElement>('[data-line]')) {
    const type = row.dataset.lineType;
    const side = type === 'change-deletion' ? 'b' : type === 'change-addition' ? 'a' : undefined;
    const elements = [row, ...(gutters.get(row.getAttribute('data-line-index') ?? '') ?? [])].filter(
      (e) => e.closest('[data-deletions]') === row.closest('[data-deletions]')
    );
    for (const [attribute, lines] of live) {
      const on = !!side && lines.has(`${side}${row.dataset.line}`);
      for (const element of elements) if (element.hasAttribute(attribute) !== on) element.toggleAttribute(attribute, on);
    }
  }
}

const NO_WRITTEN: ReadonlySet<number> = new Set();

/** A move's annotation: the metadata ChangesDiff gives its own rows among the caller's. */
interface MoveAnnotation {
  gnosisMove: MoveMark;
  words: MoveWords;
}
type MoveWords = ReturnType<typeof moveWords>;
const isMoveAnnotation = (metadata: unknown): metadata is MoveAnnotation =>
  !!metadata && typeof metadata === 'object' && 'gnosisMove' in metadata;

/** A Focused sections marker's annotation (#564): which section explains the code from this line. */
interface ExplainedAnnotation {
  gnosisExplained: ExplainedMarker;
}
const isExplainedAnnotation = (metadata: unknown): metadata is ExplainedAnnotation =>
  !!metadata && typeof metadata === 'object' && 'gnosisExplained' in metadata;
const NO_MARKERS: readonly ExplainedMarker[] = [];
/** A symbol's note (lib/symbol-notes.ts): what it does and what changed, right above it. */
interface SymbolNoteAnnotation {
  gnosisSymbolNote: SymbolNote;
}
const isSymbolNoteAnnotation = (metadata: unknown): metadata is SymbolNoteAnnotation =>
  !!metadata && typeof metadata === 'object' && 'gnosisSymbolNote' in metadata;
const NO_SYMBOL_NOTES: readonly SymbolNote[] = [];
const NO_SINCE: ReadonlySet<number> = new Set();
const NO_KEYS_SHOWN: ReadonlySet<string> = new Set();

/** A note on lines removed since the reader viewed the file: the metadata ChangesDiff gives its own rows. */
interface SinceRemovedAnnotation {
  gnosisSinceRemoved: SinceRemoved;
}
const isSinceRemovedAnnotation = (metadata: unknown): metadata is SinceRemovedAnnotation =>
  !!metadata && typeof metadata === 'object' && 'gnosisSinceRemoved' in metadata;
/** Lines removed since, as a note's place reads them: on the new side, at the line they sat above. */
interface RemovedMark {
  side: 'after';
  start: number;
  run: SinceRemoved;
}
const NO_REMOVED: readonly RemovedMark[] = [];
/** Whether a hunk of `parts` shows new line `line`. */
function showsNewLine(parts: readonly GapPart[], line: number) {
  return parts.some((part) => {
    if (part.kind !== 'hunk' || line < part.hunk.newStart) return false;
    return line < part.hunk.newStart + part.hunk.rows.filter((row) => row.type !== '-').length;
  });
}

/**
 * Where the explanation shows this code (#564), as one quiet code line right above the unit, in the same place and
 * style as a move's note: "Explained in section 3 ↗ · fn flush", "Left out of the explanation", or "Moved: explained
 * with fn flush ↗". A section link goes to the Explanation. It never changes which lines show.
 */
function ExplainedNote({
  marker,
  onOpen,
  lead,
}: {
  marker: ExplainedMarker;
  onOpen?: (marker: ExplainedMarker) => void;
  lead?: 'left' | 'right';
}) {
  const { text, name, detail } = markerWords(marker);
  const go = marker.kind !== 'outside' && marker.target ? onOpen : undefined;
  return (
    <div
      className="diff-gap diff-move-note diff-explained-note"
      role="note"
      aria-label={name}
      data-trailing=""
      data-explained={marker.kind}
      data-section={marker.section}
      data-explained-at={`${marker.side === 'before' ? 'old' : 'new'}:${marker.start}`}
      data-move-lead={lead}
    >
      <span className="diff-gap-trailing">
        <BookOpen className="diff-noise-icon" size={13} strokeWidth={2} aria-hidden="true" />
        {go ? (
          <button
            type="button"
            className="diff-context-button diff-gap-text"
            data-explained-jump=""
            aria-label={`${name}: go to section ${marker.section}`}
            onClick={() => go(marker)}
          >
            {text}
          </button>
        ) : (
          <span className="diff-noise-label">{text}</span>
        )}
        {detail && (
          <>
            {' '}
            <span className="diff-gap-dot" aria-hidden="true">
              ·
            </span>{' '}
            <code className="diff-move-place">{detail}</code>
          </>
        )}
      </span>
    </div>
  );
}

/**
 * Where a moved symbol came from, or went (#398), as one quiet code line under the line above it: "Moved from
 * src/a.ts:12 · renamed from load · 2 lines edited", or "Moved up from line 22" within the file. The place is a link
 * that goes there: in this diff for a move within the file, else through the view's MoveNavigation. Without one, the
 * place is plain text. A note with no row above it in its hunk (`lead`) heads the hunk's code, outside the diff, in
 * the code column of its side.
 */
function MoveNote({ mark, words, onGo, lead }: { mark: MoveMark; words: MoveWords; onGo?: () => void; lead?: 'left' | 'right' }) {
  const { other } = mark;
  const into = mark.side === 'after';
  const { verb, place, where } = words;
  const edits = moveEditsLabel(mark);
  const rename = mark.renamed ? `, renamed ${into ? 'from' : 'to'} ${other.name}` : '';
  // A moved block (lib/moved-blocks.ts): matched line by line, and an extract or inline names the function at the other end.
  const block = mark.block;
  const scope = block?.there ? `, ${block.there}` : '';
  const how = block
    ? mark.exact
      ? 'line by line, the same lines'
      : `line by line, ${Math.round(mark.similarity * 100)}% similar`
    : mark.exact
      ? 'by structure, the same code'
      : `by structure, ${Math.round(mark.similarity * 100)}% similar`;
  return (
    <div
      className="diff-gap diff-move-note"
      role="note"
      aria-label={`${verb} ${where}${scope}${rename}, ${edits}`}
      title={`${verb} ${where}${scope}${rename}. Matched ${how}.`}
      data-trailing=""
      data-move-note={mark.side}
      data-move-exact={mark.exact || undefined}
      data-move-block={block?.kind}
      data-move-lead={lead}
    >
      {/* Spaces between the parts keep the note's text readable when copied; the flex gap lays it out. */}
      <span className="diff-gap-trailing">
        <ArrowRightLeft className="diff-noise-icon" size={13} strokeWidth={2} aria-hidden="true" />
        <span className="diff-noise-label">{verb}</span>{' '}
        {onGo ? (
          <button type="button" className="diff-context-button diff-gap-text" data-move-jump="" aria-label={`Go to ${where}`} onClick={onGo}>
            <code>{place}</code>
          </button>
        ) : (
          <code className="diff-move-place">{place}</code>
        )}{' '}
        {block?.there && (
          <>
            <span className="diff-gap-dot" aria-hidden="true">
              ·
            </span>{' '}
            <span className="diff-gap-count" data-move-scope="">
              <code>{block.there}</code>
            </span>{' '}
          </>
        )}
        {mark.renamed && (
          <>
            <span className="diff-gap-dot" aria-hidden="true">
              ·
            </span>{' '}
            <span className="diff-gap-count" data-move-rename="">
              renamed {into ? 'from' : 'to'} <code>{other.name}</code>
            </span>{' '}
          </>
        )}
        <span className="diff-gap-dot" aria-hidden="true">
          ·
        </span>{' '}
        <span className="diff-gap-count" data-move-edits={mark.edits?.changed.length}>
          {edits}
        </span>
      </span>
    </div>
  );
}

/** A hidden run’s icon: its leading noise switch's (lib/quiet-changes-header.ts). */
function NoiseIcon({ kinds }: { kinds: readonly QuietClass[] }) {
  const { Icon } = quietKindInfo(quietKind(kinds));
  return <Icon className="diff-noise-icon" size={13} strokeWidth={2} aria-hidden="true" />;
}

/**
 * A hunk whose every change is formatting or comments the reader hides (#396): one quiet code line in its place, under
 * its header, that says what it holds and shows it. Nothing is gone: the header keeps its breadcrumb, lines and
 * counts, and "Show" puts the hunk back.
 */
function NoiseBar({
  quiet,
  rows,
  lines: span,
  onShow,
}: {
  quiet: HunkNoise;
  rows: number;
  /** The hunk's new and old lines, so a jump to one of them finds this bar and opens it (lib/diff-here.ts). */
  lines: { after: [number, number]; before: [number, number] };
  onShow?: () => void;
}) {
  const label = noiseLabel(quiet.kinds);
  return (
    <div
      className="diff-gap"
      role="group"
      aria-label={`${label}, ${lines(rows)} hidden`}
      data-trailing=""
      data-noise-bar={label}
      data-noise-after={span.after.join('-')}
      data-noise-before={span.before.join('-')}
    >
      <span className="diff-gap-trailing">
        <NoiseIcon kinds={quiet.kinds} />
        <span className="diff-noise-label">{label}</span>
        <span className="diff-gap-dot" aria-hidden="true">
          ·
        </span>
        {onShow ? (
          <button type="button" className="diff-context-button diff-gap-text" data-noise-show="" onClick={onShow} title={`Show this ${label.toLowerCase()} change`}>
            Show {lines(rows)}
          </button>
        ) : (
          <span className="diff-gap-count">{lines(rows)}</span>
        )}
      </span>
    </div>
  );
}

/**
 * "Show only: <tag>" (Changes' file filter): a hunk with another tag, or none, is one quiet line under its header that
 * says so. Its header keeps its chip, lines and counts; choosing all hunks in the menu brings it back.
 */
function TagFilterBar({
  only,
  rows,
  lines: span,
  onShow,
}: {
  only: NonNullable<DiffHunkTags['only']>;
  rows: number;
  lines: { after: [number, number]; before: [number, number] };
  onShow: () => void;
}) {
  const label = `Not ${hunkTagInfo(only).label}`;
  return (
    <div
      className="diff-gap"
      role="group"
      aria-label={`${label}, ${lines(rows)} hidden by Show only`}
      data-trailing=""
      data-tag-filtered={only}
      // A jump into its lines opens it as one into a quiet change's does (lib/diff-here.ts `openQuietLine`).
      data-noise-bar={label}
      data-noise-after={span.after.join('-')}
      data-noise-before={span.before.join('-')}
    >
      <span className="diff-gap-trailing">
        <span className="diff-noise-label">{label}</span>
        <span className="diff-gap-dot" aria-hidden="true">
          ·
        </span>
        <button type="button" className="diff-context-button diff-gap-text" data-noise-show="" onClick={onShow} title="Show this hunk">
          Show {lines(rows)}
        </button>
      </span>
    </div>
  );
}

/** A definition's signature is marked "here" with its first line, up to this many lines. */
const MAX_HERE_LINES = 12;

/** Where to take the reader in a file's diff (#417, #394): a line on one side, in that side's numbers. */
export interface DiffDestination {
  side: LinePoint['side'];
  line: number;
  /** New lines to reveal first, if any are hidden: a crumb reveals from its definition down to the reader. */
  reveal?: readonly [number, number];
  /** The lines to mark "here", on `side`: by default the line alone, a definition's whole signature for a crumb. */
  here?: readonly [number, number];
  /** The definition the line starts, on `side`: the whole of it is marked, its signature (`here`) most. */
  section?: readonly [number, number];
}
/** What a view holds to take the reader to a line of the file's diff, as a pinned crumb does. */
export interface DiffNavigator {
  goTo(destination: DiffDestination): void;
}

export { diffHosts } from '../lib/diff-line-lookup';

/**
 * Opens the levels a narrow pinned breadcrumb folded into "…" (#417): a list under the bar, outermost first, of the
 * same crumbs, which go where theirs go. Escape, a jump, or the reader moving on closes it.
 */
function openFolded(more: HTMLElement) {
  const bar = more.closest<HTMLElement>('[data-hunk-header]');
  const slot = more.closest<HTMLElement>('.diff-gap-live');
  if (!bar || !slot) return;
  if (closeFolded(bar)) return;
  const menu = document.createElement('div');
  menu.className = 'diff-gap-folded';
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', 'Folded levels');
  for (const crumb of slot.querySelectorAll<HTMLElement>(':scope > .diff-gap-crumb-group[data-collapsed] > button[data-jump]')) {
    const item = crumb.cloneNode(true) as HTMLElement;
    item.removeAttribute('data-innermost');
    menu.append(item);
  }
  if (!menu.childElementCount) return;
  menu.style.left = `${Math.round(more.getBoundingClientRect().left - bar.getBoundingClientRect().left)}px`;
  bar.append(menu);
  bar.setAttribute('data-folded-open', '');
  more.setAttribute('aria-expanded', 'true');
  menu.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
}
/** Closes a bar's list of folded levels; whether one was open. */
function closeFolded(bar: Element): boolean {
  const menu = bar.querySelector(':scope > .diff-gap-folded');
  bar.removeAttribute('data-folded-open');
  bar.querySelector('.diff-gap-live > [data-more]')?.setAttribute('aria-expanded', 'false');
  menu?.remove();
  return !!menu;
}

/** Focuses a pinned crumb without scrolling: the one for the definition starting at `start` if it shows, else the
 * innermost, which never folds. */
function focusCrumb(slot: HTMLElement, start: string) {
  const crumbs = [...slot.querySelectorAll<HTMLElement>(':scope > .diff-gap-crumb-group:not([data-collapsed]) > button[data-jump]')];
  (crumbs.find((crumb) => crumb.dataset.start === start) ?? crumbs.at(-1))?.focus({ preventScroll: true });
}

/**
 * Folds breadcrumbs that overflow their bar, from the outside: the outermost crumb goes into "…" first, then the next,
 * and the innermost never folds. Every list is reset and measured together, so a pass costs one layout per round, at
 * most one round per crumb, and runs only when the bars' width or their crumbs change, never while scrolling.
 */
function fitCrumbs(lists: Iterable<HTMLElement>) {
  const all = [...lists];
  for (const list of all) {
    list.removeAttribute('data-collapsed');
    for (const group of list.querySelectorAll(':scope > [data-collapsed]')) group.removeAttribute('data-collapsed');
  }
  let pending = all;
  while (pending.length) {
    const over = pending.filter((list) => list.scrollWidth > list.clientWidth + 1);
    pending = [];
    for (const list of over) {
      const next = list.querySelector<HTMLElement>(':scope > .diff-gap-crumb-group:not([data-collapsed]):not([data-last])');
      if (!next) continue;
      next.setAttribute('data-collapsed', '');
      list.setAttribute('data-collapsed', '');
      pending.push(list);
    }
  }
}
const crumbLists = (root: ParentNode) => root.querySelectorAll<HTMLElement>('.diff-gap-symbol, .diff-gap-live');

/**
 * The last file header's height. Files in a stream share their header's layout, so a diff renders with this height
 * from the start, and measuring its own header changes nothing: setting the property later would restyle every line
 * of the diff (#366).
 */
let lastFileHeaderHeight: number | undefined;

/** Rows mounted with the first render, and in each task after it, nearest the viewport first. */
const ROWS_PER_TASK = 200;
/** A file with more diffs than this mounts them progressively even when no hunk is sliced. */
const MANY_DIFFS = 8;

/**
 * A changed file as hunks and the gaps between them. Each hunk is its own Pierre diff, so a gap bar can sit between
 * hunks and reveal lines into them (#299). A hunk longer than 300 rows renders as 200-row slices: slices outside the
 * viewport skip style and layout, and mount one per task after the first, so a 3,000-line file paints what is in
 * view first and fills in the rest without one long task (#353). Every slice ends up in the DOM, so find in page,
 * selection and jumps reach every line.
 */
export function ChangesDiff<A>({
  parts,
  file,
  layout,
  options,
  annotations,
  renderAnnotation,
  status,
  onReveal,
  onRetry,
  target,
  lineCount,
  scopes,
  structure,
  scopeNote,
  onShowDefinition,
  stickyUnder,
  scopeAt,
  canReveal,
  plainGaps,
  onShowElsewhere,
  onOpenHidden,
  navigator,
  rails = NO_RAILS,
  onCollapseScope,
  outline,
  noise,
  moves,
  written = NO_WRITTEN,
  explained,
  symbolNotes = NO_SYMBOL_NOTES,
  symbolKey,
  autoView,
  changedLines,
  since,
  sinceReview,
  pager,
  hunkTags,
  dependencies,
}: {
  /**
   * A lockfile's dependency summary (lib/dependency-summary.ts): its line and security chips above the diff, the same on
   * Changes and Explanation diffs. Its folds come with `noise`.
   */
  dependencies?: DependencySummary;
  /**
   * "Changes since your review" (lib/since-review.ts): the file's comparison from the review baseline. Hunks that did
   * not change fold when `fold` is set, and each changed hunk can show only what changed. Changes and Explanation
   * topics pass the same, from the file's model.
   */
  sinceReview?: SinceReviewFile;
  /** Code-class tags (lib/hunk-tags.ts): the file's rule, the explanation's places, and Changes' Show only. */
  hunkTags?: DiffHunkTags;
  parts: GapPart[];
  file: { name: string; prevName?: string; status?: string };
  layout: 'split' | 'unified';
  options: FileDiffOptions<A, undefined>;
  annotations: DiffLineAnnotation<A>[];
  renderAnnotation: (annotation: DiffLineAnnotation<A>) => ReactNode;
  status: GapStatus;
  onReveal?: (part: GapBarPart, direction: GapDirection) => void;
  onRetry?: () => void;
  /** A line to show: its slice mounts first. */
  target?: { side: 'before' | 'after'; line: number };
  /** The highest line number in the file, so every slice's gutter has the same width. */
  lineCount: number;
  /** The file is parsed: hunks outside every definition show the file as their location. */
  structure?: boolean;
  /** Each hunk's enclosing definition, by part key (lib/hunk-scopes.ts). */
  scopes?: ReadonlyMap<string, HunkScope>;
  /** Shown beside each hunk's location: the structure is loading, or failed to load. */
  scopeNote?: ReactNode;
  /** Reveals a definition's lines; returns whether a read the reveal waits on is still going (useDiffFileModel). */
  onShowDefinition?: (reveal: DefinitionReveal) => (() => boolean) | undefined;
  /** The file's sticky header: each hunk's header pins right below it (#395). */
  stickyUnder?: RefObject<HTMLElement | null>;
  /**
   * The definitions around a line, outermost first, for a pinned header to follow the reader; empty at the top level,
   * undefined where the file's structure says nothing.
   */
  scopeAt?: (point: LinePoint) => readonly SyntaxDefinition[] | undefined;
  /** Whether a gap can show its lines; by default every gap can when `onReveal` is set. */
  canReveal?: (gap: GapBarPart['gap']) => boolean;
  /** Gaps name only their hidden lines: Feedback shows a comment's excerpt, not a topic's chosen hunks. */
  plainGaps?: boolean;
  /** An Explanation topic's gap over a change another block of the file shows offers a jump to that block. */
  onShowElsewhere?: (run: number, line?: number) => void;
  /**
   * An Explanation section's gap over changes it leaves out (#563): the action that opens where a target went, or
   * undefined when the view can't open it (the target then shows as plain text).
   */
  onOpenHidden?: (target: HiddenTarget) => (() => void) | undefined;
  /** Set while the diff can take the reader to a line, as its pinned crumbs do: the file's outline uses it. */
  navigator?: RefObject<DiffNavigator | null>;
  /** Definitions shown whole by show scope (lib/show-scope.ts), for their rails. */
  rails?: readonly ScopeRail[];
  /** Takes a definition shown whole by show scope back to plain context. */
  onCollapseScope?: (key: string) => void;
  /** The file's outline of changed symbols (#394), above its first hunk. */
  outline?: Omit<OutlineProps, 'onGo'>;
  /** Quiet changes (#396): hunks whose every change the reader hides show as a bar, and quiet lines among code dim. */
  noise?: DiffNoise;
  /** Moved and renamed symbols (#398): a note above each one, and the lines it carried over unchanged dimmed. */
  moves?: DiffMoves;
  /** New-side lines a conflict resolver wrote, which neither side had (#445 item 10): a steady mark on each. */
  written?: ReadonlySet<number>;
  /**
   * Focused sections (#564): where the explanation shows each part of the file, as a slim note at its first line, and
   * the jump to its section. Markers only: the lines shown never change.
   */
  explained?: { markers: readonly ExplainedMarker[]; onOpen?: (marker: ExplainedMarker) => void };
  /**
   * The explanation's notes on this file's changed symbols (lib/symbol-notes.ts), each right above its symbol where
   * the diff shows a change of it. Explanation diffs and Changes pass the same notes, so they read alike.
   */
  symbolNotes?: readonly SymbolNote[];
  /**
   * The file's revision key, in Changes: the file tree's symbol rows (lib/tree-symbol-sync.ts) light the symbol the
   * reader is in, as the pinned breadcrumb names it, and jump here as the outline does.
   */
  symbolKey?: string;
  /**
   * Settings › Review › "Mark a symbol viewed after you scroll through it" (Beta), in Changes: the file's changed
   * symbols with their changed lines, ticked Viewed once the reader has read them (lib/symbol-auto-view.ts).
   */
  autoView?: { fileKey: string; symbols: readonly AutoViewSymbol[] };
  /**
   * Lines of items that changed since the reader viewed them (`a12`, `b7`; lib/symbol-carry.ts): the headers of their
   * hunks say so. Changes and Explanation topics pass the same, from the file's model.
   */
  changedLines?: ReadonlySet<string>;
  /**
   * The lines changed since the reader viewed the file in an earlier revision (lib/since-viewed.ts): each is marked,
   * lines removed since have a note where they were, and hunk headers say so from these where they are known, from
   * `changedLines` otherwise. Changes and Explanation topics pass the same, from the file's model.
   */
  since?: SinceViewedLines;
  /**
   * In Changes with symbol rows: each review item's changed lines, so V can page through an item taller than the
   * screen before it ticks it (lib/review-paging.ts).
   */
  pager?: { fileKey: string; lines: ReadonlyMap<string, readonly string[]> };
}) {
  const latestRails = useRef(rails);
  latestRails.current = rails;
  const latestWritten = useRef(written);
  latestWritten.current = written;
  const sinceLines = since?.kind === 'lines' ? since.changed : NO_SINCE;
  const latestSinceReview = useRef(sinceReview);
  latestSinceReview.current = sinceReview;
  const latestSince = useRef(sinceLines);
  latestSince.current = sinceLines;
  // The kinds of the blocks still hidden: those the reader opened show.
  const quietKinds = useMemo(() => {
    if (!noise || !noise.shown.size) return noise?.kinds;
    const kinds = new Map(noise.kinds);
    for (const key of noise.shown) kinds.delete(key);
    return kinds;
  }, [noise?.kinds, noise?.shown]);
  // Changed syntax tokens inside changed lines (lib/token-diff.ts), from the file's compared blocks: Pierre draws
  // them in place of its word marks (lib/token-marks-paint.ts), and keeps its word marks where there are none.
  const syntaxTokens = !!(options as Record<string, unknown>)[SYNTAX_TOKENS];
  // A moved block's edited lines carry marks against the other end's (lib/moved-blocks.ts), on both surfaces.
  const tokenMarks = useMemo(
    () => (syntaxTokens ? withMoveTokens(lineMarks(noise?.blocks), moves?.marks) : undefined),
    [syntaxTokens, noise?.blocks, moves?.marks]
  );
  const stableOptions = useStableOptions({
    ...options,
    // One text node per line (lib/diff-token-flatten.ts).
    ...({ [FLAT_TOKENS]: true, [TOKEN_MARKS]: tokenMarks } as object),
    hunkSeparators: 'simple',
    unsafeCSS: options.unsafeCSS ? `${options.unsafeCSS}\n${CHANGES_CSS}` : CHANGES_CSS,
    // Each rendered diff marks its rows for show scope's rails, its quiet, moved and written lines, and the "here" band.
    onPostRender: (node: HTMLElement, ...rest: unknown[]) => {
      (options.onPostRender as ((node: HTMLElement, ...rest: unknown[]) => void) | undefined)?.(node, ...rest);
      markRails(node, latestRails.current);
      markLines(node, [
        ['data-noise-line', latestNoiseLines.current],
        ['data-moved-line', latestMovedLines.current],
      ]);
      markWritten(node, latestWritten.current);
      markSince(node, latestSince.current);
      // The rows are new: a "here" band showing on the diff moves to them (lib/diff-here.ts).
      reapplyHere(node);
    },
  });
  const latestRender = useRef(renderAnnotation);
  latestRender.current = renderAnnotation;
  const openMove = useContext(MoveNavigation);
  const latestOpenMove = useRef(openMove);
  latestOpenMove.current = openMove;
  // A move's note goes to its other end: in this diff for a move within the file, else through the view.
  const goToMove = (mark: MoveMark) => {
    const { other } = mark;
    if (mark.sameFile)
      own.current?.goTo({
        side: other.side,
        line: other.start,
        here: [other.start, Math.max(other.start, other.signatureEnd)],
        section: [other.start, other.end],
      });
    else latestOpenMove.current?.({ url: other.url, headSha: other.headSha, path: other.diffPath, line: other.start, endLine: other.end, side: other.side });
  };
  const latestGoToMove = useRef(goToMove);
  latestGoToMove.current = goToMove;
  const latestExplained = useRef(explained?.onOpen);
  latestExplained.current = explained?.onOpen;
  const openExplained = (marker: ExplainedMarker) => latestExplained.current?.(marker);
  const [stableRender] = useState(() => (annotation: DiffLineAnnotation<A>) => {
    const metadata: unknown = annotation.metadata;
    if (isSinceRemovedAnnotation(metadata)) return <SinceRemovedNote run={metadata.gnosisSinceRemoved} {...(latestSinceReview.current ? { since: 'your review' } : {})} />;
    if (isSymbolNoteAnnotation(metadata)) return <SymbolNoteView note={metadata.gnosisSymbolNote} />;
    if (isExplainedAnnotation(metadata))
      return <ExplainedNote marker={metadata.gnosisExplained} onOpen={latestExplained.current ? openExplained : undefined} />;
    if (isMoveAnnotation(metadata)) {
      const mark = metadata.gnosisMove;
      return <MoveNote mark={mark} words={metadata.words} onGo={mark.sameFile || latestOpenMove.current ? () => latestGoToMove.current(mark) : undefined} />;
    }
    return latestRender.current(annotation);
  });
  // A revealed gap re-creates the hunks around it with equal rows; slices are reused by content.
  const cache = useRef(new Map<string, DiffSlice[]>());
  const blocks = useMemo(() => {
    const next = new Map<string, DiffSlice[]>();
    const result = parts.map((part) => {
      if (part.kind === 'gap') return part;
      const { hunk } = part;
      // Slices are reused only for the same rows of the same file (sliceCacheId).
      const id = sliceCacheId(part.key, hunk, file);
      const slices = cache.current.get(id) ?? hunkSlices(part.key, hunk, file, parse);
      next.set(id, slices);
      return {
        kind: 'hunk' as const,
        key: part.key,
        slices,
        changed: part.hunk.rows.some((row) => row.type !== ' '),
        counts: hunkCounts(hunk),
        range: hunkRange(hunk),
        rows: hunk.rows.length,
        diffRows: hunk.rows,
        lines: {
          after: [hunk.newStart, hunk.newStart + hunk.rows.filter((row) => row.type !== '-').length - 1] as [number, number],
          before: [hunk.oldStart, hunk.oldStart + hunk.rows.filter((row) => row.type !== '+').length - 1] as [number, number],
        },
        quiet: noise && quietKinds ? hunkNoise(hunk, quietKinds, noise.filter) : undefined,
        blockKeys: noise ? changeBlocks([hunk]).map(blockKey) : [],
        // Its code-class tag, from the file's rule and the explanation's saved tags (lib/hunk-tags.ts).
        tag: hunkTags ? viewHunkTag({ fileRule: hunkTags.fileRule, places: hunkTags.places, hunk }) : undefined,
      };
    });
    cache.current = next;
    return result;
  }, [parts, file.name, file.prevName, file.status, quietKinds, noise && switchesSignature(noise.filter), hunkTags?.fileRule, hunkTags?.places]);
  // Quiet lines in hunks that also change code: dimmed, not hidden.
  const noiseLines = useMemo(() => {
    const result = new Set<string>();
    for (const block of blocks)
      if (block.kind === 'hunk' && block.quiet && !block.quiet.hidden)
        for (const { side, line } of block.quiet.lines) result.add(`${side === 'before' ? 'b' : 'a'}${line}`);
    return result;
  }, [blocks]);
  const latestNoiseLines = useRef(noiseLines);
  latestNoiseLines.current = noiseLines;
  const slices = useMemo(() => blocks.flatMap((block) => (block.kind === 'hunk' ? block.slices : [])), [blocks]);
  // Each hunk holding a line changed since the reader viewed it, with the first such line: from the lines themselves
  // where they are known, else from the items that changed (lib/symbol-carry.ts).
  const sinceHunks = useMemo(() => {
    const out = new Map<string, { side: LinePoint['side']; line: number }>();
    const lines = since?.kind === 'lines' ? since : undefined;
    if (!lines && !changedLines?.size) return out;
    for (const part of parts) {
      if (part.kind !== 'hunk') continue;
      let oldLine = part.hunk.oldStart,
        newLine = part.hunk.newStart;
      let first: { side: LinePoint['side']; line: number } | undefined;
      for (const row of part.hunk.rows) {
        if (lines ? row.type !== '-' && lines.changed.has(newLine) : (row.type === '+' && changedLines?.has(`a${newLine}`)) || (row.type === '-' && changedLines?.has(`b${oldLine}`))) {
          first = row.type === '-' ? { side: 'before', line: oldLine } : { side: 'after', line: newLine };
          break;
        }
        if (row.type !== '+') oldLine++;
        if (row.type !== '-') newLine++;
      }
      if (lines) {
        // Lines removed since, in the hunk or right below its last line: where their note is.
        const last = part.hunk.newStart + part.hunk.rows.filter((row) => row.type !== '-').length;
        const removed = lines.removed.find((run) => run.at >= part.hunk.newStart && run.at <= last);
        const at = removed && Math.max(part.hunk.newStart, Math.min(last - 1, removed.at - 1));
        if (at !== undefined && (!first || at < first.line)) first = { side: 'after', line: at };
      }
      if (first) out.set(part.key, first);
    }
    return out;
  }, [parts, changedLines, since]);
  // Hunks with a change: pinned context (a definition's signature) is not a location of its own.
  const changedHunks = useMemo(() => new Set(blocks.flatMap((block) => (block.kind === 'hunk' && block.changed ? [block.key] : []))), [blocks]);
  const progressive = slices.length > MANY_DIFFS || (slices.length > 1 && slices.some((slice) => slice.key.includes(':')));
  const split = layout === 'split' && file.status !== 'added' && file.status !== 'deleted';
  // Each move's note heads its symbol (lib/moved-symbols-view.ts); only a symbol with a note shows as moved.
  const noteLines = useMemo(() => moveNoteLines(parts, moves?.marks ?? [], split), [parts, moves?.marks, split]);
  // Lines each move carried over unchanged: dimmed, so its real edits read first.
  // Moved code off, or shown from the file's Hidden list for the session (useDiffFileModel), never dims them.
  const dimMoved = moves?.dim !== false;
  const movedLines = useMemo(() => (dimMoved ? movedLineKeys([...noteLines.keys()]) : new Set<string>()), [noteLines, dimMoved]);
  const latestMovedLines = useRef(movedLines);
  latestMovedLines.current = movedLines;
  // The file's Hidden list (lib/reading-load.ts): each block the switches hide and the reader has not opened, and the
  // lines moves dim, the same on Changes and Explanation topics.
  const fileLedger = useMemo(
    () =>
      readingLoad(
        [{ key: file.name, path: file.name, additions: 0, deletions: 0, blocks: noise?.blocks, shown: noise?.shown, moved: movedLines, dependencyLine: dependencies?.line }],
        noise?.filter ?? { ...NO_SWITCHES, moves: true }
      ).entries,
    [file.name, noise?.blocks, noise?.shown, noise && switchesSignature(noise.filter), movedLines, dependencies?.line]
  );
  const showLedgerEntry = (entry: LedgerEntry) => {
    if (entry.category === 'moves') moves?.show();
    else if (entry.blocks) noise?.show(entry.blocks);
    else if (entry.block) noise?.show([entry.block]);
  };
  // Notes with no row above them in their hunk, by hunk: they head its code.
  const leadNotes = useMemo(() => {
    const result = new Map<string, MoveMark[]>();
    for (const [mark, at] of noteLines) if ('hunk' in at) result.set(at.hunk, [...(result.get(at.hunk) ?? []), mark]);
    return result;
  }, [noteLines]);
  const style = useMemo(
    () =>
      ({
        ...diffStyle,
        '--diffs-min-number-column-width': `${Math.max(3, String(lineCount).length)}ch`,
      }) as CSSProperties,
    [lineCount]
  );
  const [headerHeight] = useState(() => lastFileHeaderHeight);
  // The hunk headers line up with the code: their gutter is as wide as the diff's (globals.css), from the same width.
  const numberWidth = style['--diffs-min-number-column-width' as keyof CSSProperties] as string;
  const rootStyle = useMemo(
    () =>
      ({
        '--diff-number-width': numberWidth,
        ...(headerHeight === undefined ? {} : { '--diff-file-header-height': `${headerHeight}px` }),
      }) as CSSProperties,
    [numberWidth]
  );
  const codeTheme = typeof options.theme === 'string' ? options.theme : undefined;
  useLayoutEffect(() => applyCodePalette(codeTheme), [codeTheme]);
  const bySlice = useMemo(() => {
    const result = new Map<string, DiffLineAnnotation<A>[]>();
    for (const annotation of annotations) {
      const owner = slices.find((slice) => {
        const [from, to] = annotation.side === 'deletions' ? slice.oldLines : slice.newLines;
        return annotation.lineNumber >= from && annotation.lineNumber <= to;
      });
      if (owner) result.set(owner.key, [...(result.get(owner.key) ?? []), annotation]);
    }
    return result;
  }, [annotations, slices]);
  const moveBySlice = useMemo(() => {
    const result = new Map<string, DiffLineAnnotation<A>[]>();
    if (!moves?.marks.length) return result;
    for (const [mark, at] of noteLines) {
      if ('hunk' in at) continue;
      const lineNumber = at.line;
      const side = at.side === 'after' ? ('additions' as const) : ('deletions' as const);
      const owner = slices.find((slice) => {
        const [from, to] = side === 'deletions' ? slice.oldLines : slice.newLines;
        return lineNumber >= from && lineNumber <= to;
      });
      const metadata: MoveAnnotation = { gnosisMove: mark, words: moveWords(mark, parts) };
      const annotation = { side, lineNumber, metadata } as unknown as DiffLineAnnotation<A>;
      if (owner) result.set(owner.key, [...(result.get(owner.key) ?? []), annotation]);
    }
    return result;
  }, [noteLines, slices, parts]);
  // Focused sections' markers (#564), placed as moves' notes are: under the row right above each unit, or heading its
  // hunk. Placed once per file's parts; the markers themselves come computed once per explanation.
  const markers = explained?.markers ?? NO_MARKERS;
  const explainedLines = useMemo(() => (markers.length ? moveNoteLines(parts, markers, split) : undefined), [parts, markers, split]);
  const explainedLeads = useMemo(() => {
    const result = new Map<string, ExplainedMarker[]>();
    for (const [marker, at] of explainedLines ?? []) if ('hunk' in at) result.set(at.hunk, [...(result.get(at.hunk) ?? []), marker]);
    return result;
  }, [explainedLines]);
  const explainedBySlice = useMemo(() => {
    const result = new Map<string, DiffLineAnnotation<A>[]>();
    for (const [marker, at] of explainedLines ?? []) {
      if ('hunk' in at) continue;
      const side = at.side === 'after' ? ('additions' as const) : ('deletions' as const);
      const owner = slices.find((slice) => {
        const [from, to] = side === 'deletions' ? slice.oldLines : slice.newLines;
        return at.line >= from && at.line <= to;
      });
      const metadata: ExplainedAnnotation = { gnosisExplained: marker };
      if (owner) result.set(owner.key, [...(result.get(owner.key) ?? []), { side, lineNumber: at.line, metadata } as unknown as DiffLineAnnotation<A>]);
    }
    return result;
  }, [explainedLines, slices]);
  // Symbol notes, placed as moves' notes are: under the row right above each symbol, or heading the hunk with its code.
  const symbolNoteAt = useMemo(() => (symbolNotes.length ? symbolNoteLines(parts, symbolNotes, split) : undefined), [parts, symbolNotes, split]);
  const symbolNoteLeads = useMemo(() => {
    const result = new Map<string, SymbolNote[]>();
    for (const [note, at] of symbolNoteAt ?? []) if ('hunk' in at) result.set(at.hunk, [...(result.get(at.hunk) ?? []), note]);
    return result;
  }, [symbolNoteAt]);
  const symbolNotesBySlice = useMemo(() => {
    const result = new Map<string, DiffLineAnnotation<A>[]>();
    for (const [note, at] of symbolNoteAt ?? []) {
      if ('hunk' in at) continue;
      const side = at.side === 'after' ? ('additions' as const) : ('deletions' as const);
      const owner = slices.find((slice) => {
        const [from, to] = side === 'deletions' ? slice.oldLines : slice.newLines;
        return at.line >= from && at.line <= to;
      });
      const metadata: SymbolNoteAnnotation = { gnosisSymbolNote: note };
      if (owner) result.set(owner.key, [...(result.get(owner.key) ?? []), { side, lineNumber: at.line, metadata } as unknown as DiffLineAnnotation<A>]);
    }
    return result;
  }, [symbolNoteAt, slices]);
  // Lines removed since the reader viewed the file: a note where they were, placed as moves' notes are, under the row
  // above that place or heading its hunk; lines removed below a hunk's last line, under that line.
  const removedMarks = useMemo(
    (): readonly RemovedMark[] =>
      since?.kind === 'lines' && since.removed.length ? since.removed.map((run) => ({ side: 'after', start: run.at, run })) : NO_REMOVED,
    [since]
  );
  const removedLines = useMemo(() => {
    if (!removedMarks.length) return undefined;
    const result = moveNoteLines(parts, removedMarks, split);
    for (const mark of removedMarks)
      if (!result.has(mark) && mark.start > 1 && showsNewLine(parts, mark.start - 1)) result.set(mark, { side: 'after', line: mark.start - 1 });
    return result;
  }, [parts, removedMarks, split]);
  const removedLeads = useMemo(() => {
    const result = new Map<string, SinceRemoved[]>();
    for (const [mark, at] of removedLines ?? []) if ('hunk' in at) result.set(at.hunk, [...(result.get(at.hunk) ?? []), mark.run]);
    return result;
  }, [removedLines]);
  const removedBySlice = useMemo(() => {
    const result = new Map<string, DiffLineAnnotation<A>[]>();
    for (const [mark, at] of removedLines ?? []) {
      if ('hunk' in at) continue;
      const side = at.side === 'after' ? ('additions' as const) : ('deletions' as const);
      const owner = slices.find((slice) => {
        const [from, to] = side === 'deletions' ? slice.oldLines : slice.newLines;
        return at.line >= from && at.line <= to;
      });
      const metadata: SinceRemovedAnnotation = { gnosisSinceRemoved: mark.run };
      if (owner) result.set(owner.key, [...(result.get(owner.key) ?? []), { side, lineNumber: at.line, metadata } as unknown as DiffLineAnnotation<A>]);
    }
    return result;
  }, [removedLines, slices]);
  const sliceAnnotations = useMemo(() => {
    if (!moveBySlice.size && !explainedBySlice.size && !removedBySlice.size && !symbolNotesBySlice.size) return bySlice;
    const result = new Map(bySlice);
    for (const [key, list] of moveBySlice) result.set(key, [...(result.get(key) ?? []), ...list]);
    for (const [key, list] of explainedBySlice) result.set(key, [...(result.get(key) ?? []), ...list]);
    for (const [key, list] of removedBySlice) result.set(key, [...(result.get(key) ?? []), ...list]);
    // A symbol's note goes last under its row: right above the symbol, below any note on the row itself.
    for (const [key, list] of symbolNotesBySlice) result.set(key, [...(result.get(key) ?? []), ...list]);
    return result;
  }, [bySlice, moveBySlice, explainedBySlice, removedBySlice, symbolNotesBySlice]);
  const targetKey = useMemo(() => {
    if (!target) return undefined;
    return slices.find((slice) => {
      const [from, to] = target.side === 'before' ? slice.oldLines : slice.newLines;
      return target.line >= from && target.line <= to;
    })?.key;
  }, [slices, target?.side, target?.line]);
  const [mounted, setMounted] = useState<ReadonlySet<string>>(
    () => new Set([...batch(slices, 0).map((slice) => slice.key), ...(targetKey ? [targetKey] : [])])
  );
  // Slices that hold a comment or the jump target mount at once, so they can be read and scrolled to.
  const wanted = useMemo(
    () => [...(targetKey ? [targetKey] : []), ...bySlice.keys()].filter((key) => !mounted.has(key)),
    [targetKey, bySlice, mounted]
  );
  useLayoutEffect(() => {
    if (wanted.length) setMounted((current) => new Set([...current, ...wanted]));
  }, [wanted]);
  const root = useRef<HTMLDivElement>(null);
  const near = useRef(new Set<string>());
  const [nearVersion, setNearVersion] = useState(0);
  useEffect(() => {
    if (!progressive || !root.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const key = (entry.target as HTMLElement).dataset.slice;
          if (!key) continue;
          if (entry.isIntersecting) near.current.add(key);
          else near.current.delete(key);
        }
        setNearVersion((n) => n + 1);
      },
      { rootMargin: '1200px 0px' }
    );
    for (const element of root.current.querySelectorAll<HTMLElement>('[data-slice]')) observer.observe(element);
    return () => observer.disconnect();
  }, [progressive, slices]);
  useEffect(() => {
    if (!progressive) return;
    const pending = slices.filter((slice) => !mounted.has(slice.key));
    if (!pending.length) return;
    const nearest = pending.filter((slice) => near.current.has(slice.key));
    const next = batch(nearest.length ? nearest : pending, 0);
    // One batch per idle task, and none while the reader types: the reader can scroll and type between them.
    return whenIdle(() => setMounted((current) => new Set([...current, ...next.map((slice) => slice.key)])));
  }, [progressive, slices, mounted, nearVersion]);

  // Scrolled-through ticks (lib/symbol-auto-view.ts). While the diff is in view, a look every LOOK_MS at most while the
  // reader scrolls, and while a symbol on screen waits for its dwell when they don't: hit tests find the first and last
  // code lines on screen, and a few box reads where they are. Nothing runs per frame, and nothing at all while the
  // diff is out of view.
  const autoSignature = autoView ? `${autoView.fileKey}\u0000${autoView.symbols.map((symbol) => `${symbol.id}:${symbol.lines.join(',')}`).join('\n')}` : '';
  const latestAutoView = useRef(autoView);
  latestAutoView.current = autoView;
  useEffect(() => {
    const element = root.current;
    const scroller = element?.closest<HTMLElement>(DIFF_SCROLLER);
    const wanted = latestAutoView.current;
    if (!wanted || !element || !scroller) return;
    const { fileKey, symbols } = wanted;
    const positions = diffRowPositions(
      parts.flatMap((part) => (part.kind === 'hunk' ? [part.hunk] : [])),
      split
    );
    // Never the file, never a symbol already ticked, and never one the reader unticked in this session.
    const eligible = (id: string) => !isFileViewed(fileKey) && !isSymbolViewed(fileKey, id) && !wasSymbolUnticked(fileKey, id);
    const viewer = createAutoViewer(symbols, positions, eligible);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastTop = scroller.scrollTop;
    let lastAt = performance.now();
    let inView = false;
    const onScreen = () => diffOnScreen(element, scroller, stickyUnder?.current, positions, split);
    const look = () => {
      timer = undefined;
      // Symbols the diff may still tick: the reader may have ticked, unticked or marked the file since the last look.
      if (!inView || !symbols.some((symbol) => eligible(symbol.id))) return;
      const now = performance.now();
      const scrollTop = scroller.scrollTop;
      const speed = Math.abs(scrollTop - lastTop) / Math.max(1, now - lastAt);
      lastTop = scrollTop;
      lastAt = now;
      // While the reader steps with V or n, only V ticks (a review target holds until their own move).
      const paused = !!peekReviewTarget();
      const read = viewer.look({ at: now, range: paused ? undefined : onScreen(), fast: speed > FAST_SCROLL_PX_PER_MS, paused });
      // The last one marks the file too, which stays open while the reader is on it (lib/symbol-file-sync.ts).
      if (read.length) void markReviewSymbols(fileKey, read, true);
      // While a symbol on screen waits for its dwell, look again in a moment without a scroll to wake it; else the
      // next scroll does.
      if (viewer.waiting()) timer = setTimeout(look, LOOK_MS);
    };
    const schedule = () => {
      if (!timer) timer = setTimeout(look, LOOK_MS);
    };
    const visibility = new IntersectionObserver(
      (entries) => {
        inView = entries[entries.length - 1].isIntersecting;
        if (inView) {
          scroller.addEventListener('scroll', schedule, { passive: true });
          schedule();
        } else {
          scroller.removeEventListener('scroll', schedule);
          clearTimeout(timer);
          timer = undefined;
        }
      },
      { root: scroller }
    );
    visibility.observe(element);
    return () => {
      visibility.disconnect();
      scroller.removeEventListener('scroll', schedule);
      clearTimeout(timer);
    };
  }, [autoSignature, parts, split]);

  // V's pager (lib/review-paging.ts): what of an item is on screen, and a page down. Its scrolls are the program's: the
  // item stays the reader's target while V pages through it.
  const latestPager = useRef(pager);
  latestPager.current = pager;
  const pagerKey = pager?.fileKey;
  useEffect(() => {
    const element = root.current;
    const scroller = element?.closest<HTMLElement>(DIFF_SCROLLER);
    if (!pagerKey || !element || !scroller) return;
    const positions = diffRowPositions(
      parts.flatMap((part) => (part.kind === 'hunk' ? [part.hunk] : [])),
      split
    );
    const byPlace = new Map<number, string>();
    for (const [line, at] of positions) if (!byPlace.has(at)) byPlace.set(at, line);
    return registerPager(pagerKey, {
      lines: (id) => latestPager.current?.lines.get(id),
      place: (line) => positions.get(line),
      range: () => diffOnScreen(element, scroller, stickyUnder?.current, positions, split),
      page: () => {
        if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) return false;
        const view = scroller.getBoundingClientRect();
        // A screen of code below the pinned headers, less the overlap, in whole lines.
        const lines = Math.max(1, Math.floor((view.bottom - codeTop(element, view, stickyUnder?.current)) / CODE_LINE_HEIGHT) - PAGE_OVERLAP_LINES);
        const instant = matchMedia('(prefers-reduced-motion: reduce)').matches;
        scroller.scrollBy({ top: lines * CODE_LINE_HEIGHT, behavior: instant ? 'auto' : 'smooth' });
        return true;
      },
      goToPlace: (at) => {
        const line = byPlace.get(at);
        if (!line) return;
        const number = Number(line.slice(1));
        own.current?.goTo({ side: line[0] === 'b' ? 'before' : 'after', line: number, here: [number, number] });
      },
    });
  }, [pagerKey, parts, split]);

  // Pinned hunk headers (#395). CSS sticky does the pinning; this only marks a pinned header, so its expand controls
  // can step aside. The file header's height comes from a ResizeObserver, never a layout read, and sets both the
  // headers' `top` and the line below which one counts as pinned. A pinned header sits 1 px under the file header,
  // which covers its top border, so it is the one header that crosses that line and is not wholly below it.
  const stuck = useRef<IntersectionObserver>(undefined);
  const latestScopeAt = useRef(scopeAt);
  latestScopeAt.current = scopeAt;
  // What a pinned crumb's jump reads when clicked (#417).
  const latestParts = useRef(parts);
  latestParts.current = parts;
  const latestBlocks = useRef(blocks);
  latestBlocks.current = blocks;
  // Show only: the hunks the reader opened from their bars, or a jump opened, by their lines; cleared with the filter.
  const [tagOpened, setTagOpened] = useState<ReadonlySet<string>>(() => new Set());
  const only = hunkTags?.only;
  useEffect(() => setTagOpened(new Set()), [only]);
  const tagOpenKey = (lines: { after: [number, number]; before: [number, number] }) => `${lines.before[0]}:${lines.after[0]}`;
  const openTagged = (lines: { after: [number, number]; before: [number, number] }) =>
    setTagOpened((current) => (current.has(tagOpenKey(lines)) ? current : new Set([...current, tagOpenKey(lines)])));
  const tagFolded = (block: Extract<(typeof blocks)[number], { kind: 'hunk' }>) =>
    !!only && block.changed && !shownByTagFilter(block.tag?.tags, only) && !tagOpened.has(tagOpenKey(block.lines));
  const latestTagFolded = useRef(tagFolded);
  latestTagFolded.current = tagFolded;
  // Changes since your review's fold bars (below): a jump into what one stands for opens it, and aims again.
  const latestReviewFolds = useRef<{
    folded: ReadonlyMap<string, { keys: string[] }>;
    absorbed: ReadonlyMap<number, string>;
    open: (first: string) => void;
    /** Hunks showing only what changed since the review, and the way back to their PR diff rows. */
    only: ReadonlySet<string>;
    showPr: (key: string) => void;
  }>(undefined);
  const latestOpenTagged = useRef(openTagged);
  latestOpenTagged.current = openTagged;
  const latestNoise = useRef(noise);
  latestNoise.current = noise;
  const latestShow = useRef(onShowDefinition);
  latestShow.current = onShowDefinition;
  const latestName = useRef('');
  latestName.current = file.name.slice(file.name.lastIndexOf('/') + 1);
  const follow = useRef<() => void>(undefined);
  // The diff's own navigator, for its outline.
  const own = useRef<DiffNavigator | null>(null);
  // An outline symbol goes where its crumb would (#394): its definition's first line, revealing every hidden line from
  // there down to its first change, and nothing above it; its signature is marked "here".
  const goToSymbol = ({ definition, side, first }: ChangedSymbol) => {
    const parts = latestParts.current;
    const from = newLineAt(parts, side, definition.start);
    const to = newLineAt(parts, first.side, first.line);
    own.current?.goTo({
      side,
      line: definition.start,
      reveal: from !== undefined && to !== undefined && from < to ? [from, to - 1] : undefined,
      here: [definition.start, Math.max(definition.start, definition.signatureEnd)],
      section: [definition.start, definition.end],
    });
  };
  const latestGoToSymbol = useRef(goToSymbol);
  latestGoToSymbol.current = goToSymbol;
  // A line changed since the reader viewed the file (lib/since-viewed.ts): revealed if a gap hides it, with the rest of
  // its run marked "here". Without the diff's navigator (no sticky header), its row scrolls into view.
  const latestSinceLines = useRef(since);
  latestSinceLines.current = since;
  const goToSince = ({ side, line }: { side: LinePoint['side']; line: number }) => {
    const current = latestSinceLines.current;
    const run = current?.kind === 'lines' && side === 'after' ? current.runs.find(([from, to]) => line >= from && line <= to) : undefined;
    if (own.current) {
      own.current.goTo({ side, line, reveal: side === 'after' ? [line, line] : undefined, here: [line, run?.[1] ?? line] });
      return;
    }
    if (root.current) lineElement(root.current, side, line)?.scrollIntoView({ block: 'start' });
  };
  const latestGoToSince = useRef(goToSince);
  latestGoToSince.current = goToSince;
  const sinceLabel = (key: string): SinceLabel | undefined => {
    const first = sinceHunks.get(key);
    return first ? { onGo: () => latestGoToSince.current(first) } : undefined;
  };
  // y and Shift+Y step through the runs (lib/since-viewed-nav.ts), in every diff of the view that has them.
  const latestLineCount = useRef(lineCount);
  latestLineCount.current = lineCount;
  useEffect(() => {
    const element = root.current;
    if (!element || since?.kind !== 'lines' || (!since.runs.length && !since.removed.length)) return;
    const stops = [...new Set([...since.runs.map(([from]) => from), ...since.removed.map((run) => Math.max(1, run.at - 1))])].sort((a, b) => a - b);
    return registerSinceTarget({
      root: element,
      stops: () => stops,
      // The row; else, as a jump aims, the gap bar that hides the line or the slice that will hold its row.
      top: (line) => {
        const row = lineElement(element, 'after', line);
        if (row) return row.getBoundingClientRect().top;
        const place = placeOfLine(latestParts.current, 'after', line);
        if (place.kind === 'top') return element.getBoundingClientRect().top;
        if (place.kind === 'gap') return element.querySelector(`[data-gap="${place.gap}"]`)?.getBoundingClientRect().top;
        const block = latestBlocks.current.find((b) => b.kind === 'hunk' && b.key === place.key);
        if (block?.kind !== 'hunk' || !block.slices.length) return undefined;
        const index = Math.min(block.slices.length - 1, Math.floor(place.row / HUNK_SLICE_SIZE));
        const holder = element.querySelector(`[data-slice="${CSS.escape(block.slices[index].key)}"]`);
        const row0 = block.slices.length > 1 ? place.row - index * HUNK_SLICE_SIZE : place.row;
        return holder ? holder.getBoundingClientRect().top + SLICE_CHROME / 2 + row0 * CODE_LINE_HEIGHT : undefined;
      },
      landing: () => {
        // As a jump places it: under the file header, less the pinned hunk header's top border, which it covers.
        const bar = element.querySelector<HTMLElement>('[data-hunk-header]');
        const air = bar ? parseFloat(getComputedStyle(bar).borderTopWidth) || 0 : 0;
        const header = stickyUnder?.current?.getBoundingClientRect().bottom;
        const scroller = element.closest<HTMLElement>(DIFF_SCROLLER)?.getBoundingClientRect().top ?? 0;
        return (header === undefined ? scroller : header - 1) + (bar ? bar.offsetHeight - air : 0);
      },
      get lineCount() {
        return latestLineCount.current;
      },
      go: (line) => latestGoToSince.current({ side: 'after', line }),
    });
  }, [since]);
  const latestSymbolKey = useRef(symbolKey);
  latestSymbolKey.current = symbolKey;
  // The scroller's scrollTop when the pinned state was last read (the observer's entries or `recheck`), for the browser
  // checks' 'pinned-headers' signal. A new observer, or new bars observed, have read nothing yet.
  const pinnedReadAt = useRef<number | undefined>(undefined);
  const observeHeaders = () => {
    const observer = stuck.current;
    if (!observer || !root.current) return;
    pinnedReadAt.current = undefined;
    observer.disconnect();
    for (const header of root.current.querySelectorAll('[data-hunk-header]')) observer.observe(header);
  };
  useEffect(() => {
    const element = root.current;
    const header = stickyUnder?.current;
    const scroller = element?.closest<HTMLElement>(DIFF_SCROLLER);
    if (!element || !header || !scroller) return;
    let height: number | undefined;
    let air = 0;
    let written = headerHeight;
    // While a header is pinned, its breadcrumb and lines name where the reader is: the line at the top of the view,
    // found by one hit test a frame at most, and only while scrolling with a header pinned (followReader).
    const pinned = new Set<HTMLElement>();
    let frame = 0;
    // The scroller's scrollTop when the pinned breadcrumb last named the reader's place, for 'pinned-headers': a scroll
    // since then has its scroll event, and the probe it schedules, still to come.
    let namedAt: number | undefined;
    let listening = false;
    const treeKey = latestSymbolKey.current;
    const place = treeKey ? (chain: readonly SyntaxDefinition[], line?: string) => setReadingPlace(treeKey, chain, line) : undefined;
    // Frames left to look again for a place a probe could not name (MISSED_PROBES).
    let retries = 0;
    const probe = () => {
      frame = 0;
      let missed = false;
      for (const bar of pinned)
        if (!bar.isConnected) pinned.delete(bar);
        else if (!followReader(bar, latestScopeAt.current, latestName.current, place)) missed = true;
      if (missed && retries-- > 0) frame = requestAnimationFrame(probe);
      else namedAt = scroller.scrollTop;
    };
    const schedule = () => {
      retries = MISSED_PROBES;
      if (!frame) frame = requestAnimationFrame(probe);
    };
    // Scroll anchoring moves bars with a scroll but no `scrollend`, and the observer, whose line is whole pixels, can
    // mark a bar the box says is not pinned: on macOS, with the scroller at a fractional top, a bar 0.11px above the
    // line was marked after an anchoring scroll, and stayed marked (#808). So once the view has been still a while after
    // a scroll or the observer's marks that no `scrollend` read, the bars are read once from their boxes (`recheck`).
    // Never while the window resizes, so a resize's steps read no boxes.
    let quiet: ReturnType<typeof setTimeout> | undefined;
    // While a read waits, any scroll of the view puts it off again (`waitQuiet`, a listener only while one waits).
    const waitQuiet = () => {
      clearTimeout(quiet);
      quiet = setTimeout(quieted, PINNED_QUIET_MS);
    };
    const stopQuiet = () => {
      clearTimeout(quiet);
      quiet = undefined;
      scroller.removeEventListener('scroll', waitQuiet);
    };
    const quieted = () => {
      if (isResizing() || document.documentElement.hasAttribute('data-panel-resizing')) {
        quiet = setTimeout(quieted, PINNED_QUIET_MS);
        return;
      }
      stopQuiet();
      if (pinnedReadAt.current !== undefined && Math.abs(scroller.scrollTop - pinnedReadAt.current) < 1) return;
      const fixed = recheck();
      if (fixed) noteLayout({ kind: 'pinned-quiet-read', where: 'hunk bars', scrollTop: Math.round(scroller.scrollTop), detail: `fixed ${fixed}` });
    };
    const readWhenQuiet = () => {
      if (quiet === undefined) scroller.addEventListener('scroll', waitQuiet, { passive: true });
      waitQuiet();
    };
    const scrolled = () => {
      schedule();
      readWhenQuiet();
    };
    const listen = (on: boolean) => {
      if (on === listening) return;
      listening = on;
      if (on) scroller.addEventListener('scroll', scrolled, { passive: true });
      else {
        scroller.removeEventListener('scroll', scrolled);
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };
    follow.current = () => {
      for (const bar of pinned) bar.removeAttribute('data-live-key');
      if (pinned.size) schedule();
    };
    const resize = new ResizeObserver((entries) => {
      const next = Math.round(entries[entries.length - 1].borderBoxSize[0].blockSize);
      if (next === height) return;
      height = lastFileHeaderHeight = next;
      // A hunk bar pins `--diff-hunk-air` higher than the file header's bottom: its top border, the air above it, slides
      // under the file header (globals.css). It counts as pinned only once it is there.
      air = parseFloat(getComputedStyle(element).getPropertyValue('--diff-hunk-air')) || 0;
      if (next !== written) element.style.setProperty('--diff-file-header-height', `${(written = next)}px`);
      stuck.current?.disconnect();
      pinnedReadAt.current = undefined;
      stuck.current = new IntersectionObserver(
        (entries) => {
          // Pinned by the box rule against the exact line: the observer's own line is whole pixels, and with the
          // scroller at a fractional top it took a bar 0.11px above the line for pinned (#808). The line and the bars
          // are read now, together, so both come from one layout.
          const view = scroller.getBoundingClientRect();
          const line = view.top + next - air;
          for (const entry of entries) mark(entry.target, pinnedByBox(entry.target.getBoundingClientRect(), line, view.bottom));
          settled();
          // Marks are not a read of every bar's box: the quiet read checks them all once the view is still.
          pinnedReadAt.current = undefined;
          readWhenQuiet();
        },
        // A threshold every 5%: a header is partly in view both while it enters at the bottom and while it is pinned,
        // so a jump straight from one to the other, such as to a line of a file never shown, crosses one of them.
        { root: scroller, rootMargin: `${Math.round(air - next)}px 0px 0px 0px`, threshold: STUCK_THRESHOLDS }
      );
      observeHeaders();
    });
    resize.observe(header);
    const mark = (target: Element, stuckNow: boolean) => {
      target.toggleAttribute('data-stuck', stuckNow);
      if (stuckNow) pinned.add(target as HTMLElement);
      else {
        pinned.delete(target as HTMLElement);
        target.removeAttribute('data-live-focus');
        closeFolded(target);
      }
    };
    const settled = () => {
      for (const bar of pinned) if (!bar.isConnected) pinned.delete(bar);
      // No header pinned: the reader is above the file's first hunk, or past the file.
      if (!pinned.size && treeKey) setReadingPlace(treeKey, undefined);
      listen(pinned.size > 0);
      if (pinned.size) schedule();
    };
    // Once any scroll ends, however the reader arrived (a jump, a review check, a deep link, the outline), the pinned
    // state is read from the headers' boxes, for the one case the thresholds cannot see: a header partly in view by
    // exactly as much before a jump as after it. One read of this diff's box, and of its headers' when it is in view.
    // Each bar whose pinned state its box says is not the one marked; undefined while this diff is out of view.
    const misread = () => {
      if (height === undefined) return;
      const view = scroller.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      if (box.bottom <= view.top || box.top >= view.bottom) return;
      const line = view.top + height - air;
      return [...element.querySelectorAll('[data-hunk-header]')].flatMap((bar) => {
        const stuckNow = pinnedByBox(bar.getBoundingClientRect(), line, view.bottom);
        return stuckNow !== bar.hasAttribute('data-stuck') ? [{ bar, stuckNow }] : [];
      });
    };
    // For the timeout dumps: the last misread the 'pinned-headers' check reported, noted once (noteLayout).
    let notedMisread = '';
    /** Marks each bar as its box says. Returns how many it changed. */
    const recheck = () => {
      if (height === undefined) return 0;
      pinnedReadAt.current = scroller.scrollTop;
      const wrong = misread();
      if (!wrong) return 0;
      for (const { bar, stuckNow } of wrong) mark(bar, stuckNow);
      settled();
      return wrong.length;
    };
    scroller.addEventListener('scrollend', recheck, { passive: true });
    // The browser checks read pinned headers once this diff has read them for where the view is now: a scroll since
    // the last read has ended and been read, and the pinned breadcrumb has named the reader's place. The scrollTop is
    // compared as the check runs, so a scroll the test just made counts before its events arrive.
    const unregisterPinned = registerSettled('pinned-headers', () => {
      // A diff out of the layout, skipped by content-visibility (an Explanation's file groups off screen: its observers
      // deliver nothing there), or without a hunk header or a file header with a size, has nothing to pin.
      if (!element.isConnected || !element.checkVisibility({ contentVisibilityAuto: true }) || !scroller.checkVisibility()) return true;
      if (!element.querySelector('[data-hunk-header]')) return true;
      const fileHeader = stickyUnder.current ?? header;
      if (!fileHeader.isConnected || !fileHeader.offsetHeight) return true;
      if (height === undefined) return 'the file header is not measured yet';
      // Not read since the last scroll that ended (`recheck`), or a new observer or new bars, or a scroll with no end
      // event (clamping as content shrinks, scroll anchoring): settled when the marks are what the boxes say now, as
      // `recheck` would leave them. The check only reads: it never marks a bar itself.
      const readAt = pinnedReadAt.current;
      const wrong = readAt === undefined || Math.abs(scroller.scrollTop - readAt) >= 1 ? misread() : undefined;
      if (wrong?.length) {
        const line = scroller.getBoundingClientRect().top + height - air;
        const detail = JSON.stringify(
          wrong.map(({ bar, stuckNow }) => {
            const r = bar.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, line, marked: bar.hasAttribute('data-stuck'), boxSays: stuckNow };
          })
        );
        if (detail !== notedMisread)
          noteLayout({ kind: 'pinned-misread', where: 'hunk bars', scrollTop: scroller.scrollTop, detail: (notedMisread = detail) });
        return 'a bar is not marked as its box says yet';
      }
      if (frame) return 'the pinned breadcrumb has not named the reader’s place yet';
      // A header pinned and the view moved since its breadcrumb named the place: the scroll's event is on its way.
      if ([...pinned].some((bar) => bar.isConnected) && (namedAt === undefined || Math.abs(scroller.scrollTop - namedAt) >= 1))
        return 'the pinned breadcrumb has not named the reader’s place since the view moved';
      return true;
    });

    // Going to a line (#417): a pinned crumb, or a symbol of the file's outline (#394). Whatever must show is revealed
    // first; then the line scrolls right under the pinned headers, with an eased move. A line that stays hidden (a topic
    // without it) is stood in for by its gap's bar. A line in a slice not laid out yet is aimed at by its estimated
    // place until it mounts. The reader's wheel, touch, pointer or key stops the scroll. Where it lands is marked "here"
    // (lib/diff-here.ts), and the pinned breadcrumb then follows the reader as after any scroll.
    let jumpFrame = 0;
    let jumpId = 0;
    // The jump scrolling now, by its newest-jump number: a V pressed meanwhile waits for it (lib/tree-symbol-sync.ts).
    let flyingJump = 0;
    const endFlight = (how: 'landed' | 'stopped' | 'over') => {
      if (flyingJump) jumpEnds(flyingJump, how);
      flyingJump = 0;
    };
    const cancelFrames = () => {
      cancelAnimationFrame(jumpFrame);
      jumpFrame = 0;
      for (const type of READER_SCROLLS) scroller.removeEventListener(type, readerStops);
    };
    // The reader's own scroll (`stopped`: a key waiting for the jump is dropped), or the diff going away (`over`: the key
    // runs), stops the jump short.
    const stopJump = (how: 'stopped' | 'over') => {
      cancelFrames();
      endFlight(how);
    };
    // A key that does not scroll (V, Enter) is no reader's scroll: one pressed meanwhile waits for the landing.
    const readerStops = (event: Event) => {
      if (readerScrolls(event)) stopJump('stopped');
    };
    const goTo = ({ side, line: start, reveal, here = [start, start], section, onLanded }: DiffDestination & { onLanded?: () => void }) => {
      // A new jump takes over from one on its way, and a V waiting for that one waits for this one.
      cancelFrames();
      flyingJump = 0;
      clearHere();
      const id = ++jumpId;
      const newest = beginJump();
      flyingJump = newest;
      jumpTakesOff(newest);
      // Every bar has the same height, pinned or not. Its top border is the air above it (globals.css), which pins
      // under the file header: only the rest shows there.
      const bar = element.querySelector<HTMLElement>('[data-hunk-header]');
      const air = bar ? parseFloat(getComputedStyle(bar).borderTopWidth) || 0 : 0;
      const barHeight = bar ? bar.offsetHeight - air : 0;
      const parts = latestParts.current;
      const revealing = reveal && reveal[0] <= reveal[1] && hiddenBetween(parts, reveal[0], reveal[1]) ? parts : undefined;
      // A topic's reveal waits on a read of the file's sides: the jump waits for it, however long it takes.
      const reading = revealing && reveal ? latestShow.current?.({ kind: 'whole', start: reveal[0], end: reveal[1] }) : undefined;
      // What the jump lands on, for the "here" mark.
      let landed: HTMLElement | undefined;
      // The quiet hunks this jump has asked to open.
      const openedQuiet = new Set<string>();
      // Where the place is (`y`) and where it should be (`to`), in viewport pixels, found anew each frame: the reveal
      // and late slices move it.
      const where = (): { y: number; to: number; exact: boolean } | undefined => {
        const place = placeOfLine(latestParts.current, side, start);
        // A pinned hunk header's top: 1 px under the file header, which covers its top border.
        const top = header.getBoundingClientRect().bottom - 1;
        const under = top + barHeight;
        landed = undefined;
        if (place.kind === 'top') return { y: element.getBoundingClientRect().top, to: top + 1, exact: true };
        const folds = latestReviewFolds.current;
        // The line is in a run of hunks folded since the review, or in lines its bar took in: it opens, and the jump
        // aims again once it renders.
        const foldOf = place.kind === 'gap' ? folds?.absorbed.get(place.gap) : place.kind === 'row' ? folds?.folded.get(place.key)?.keys[0] : undefined;
        if (folds && foldOf) {
          if (!openedQuiet.has(`fold:${foldOf}`)) {
            openedQuiet.add(`fold:${foldOf}`);
            folds.open(foldOf);
          }
          return undefined;
        }
        if (place.kind === 'gap') {
          const gapBar = element.querySelector<HTMLElement>(`[data-gap="${place.gap}"]`);
          if (!gapBar) return undefined;
          // A bar that heads a hunk pins at `top`; where it sits unpinned is its section's top.
          const section = gapBar.matches('[data-hunk-header]') ? gapBar.parentElement : null;
          landed = gapBar;
          return section
            ? { y: section.getBoundingClientRect().top, to: top - air, exact: true }
            : { y: gapBar.getBoundingClientRect().top, to: under, exact: true };
        }
        const block = latestBlocks.current.find((b) => b.kind === 'hunk' && b.key === place.key);
        if (block?.kind !== 'hunk' || !block.slices.length) return undefined;
        // The line is in a hunk showing only what changed: its PR diff rows come back, and the jump aims again.
        if (folds?.only.has(block.key)) {
          if (!openedQuiet.has(`only:${block.key}`)) {
            openedQuiet.add(`only:${block.key}`);
            folds.showPr(block.key);
          }
          return undefined;
        }
        // The line is in a hunk Show only folds: it opens, and the jump aims again once it renders.
        if (latestTagFolded.current(block)) {
          if (!openedQuiet.has(block.key)) {
            openedQuiet.add(block.key);
            latestOpenTagged.current(block.lines);
          }
          return undefined;
        }
        // The line is in a hunk collapsed as a quiet change: it opens, and the jump aims again once it renders.
        if (block.quiet?.hidden) {
          // Once per jump: a hunk that stays collapsed is not asked again every frame.
          if (!openedQuiet.has(block.key)) {
            openedQuiet.add(block.key);
            latestNoise.current?.show(block.blockKeys, false);
          }
          return undefined;
        }
        const index = Math.min(block.slices.length - 1, Math.floor(place.row / HUNK_SLICE_SIZE));
        const slice = block.slices[block.slices.length > 1 ? index : 0];
        const holder = element.querySelector<HTMLElement>(`[data-slice="${CSS.escape(slice.key)}"]`);
        const line = lineElement(holder ?? element, side, place.line);
        landed = line;
        if (line) return { y: line.getBoundingClientRect().top, to: under, exact: true };
        if (!holder) return undefined;
        // Not mounted yet: mount it now, and aim at the row's estimated place meanwhile.
        setMounted((current) => (current.has(slice.key) ? current : new Set([...current, slice.key])));
        const row = block.slices.length > 1 ? place.row - index * HUNK_SLICE_SIZE : place.row;
        return { y: holder.getBoundingClientRect().top + SLICE_CHROME / 2 + row * CODE_LINE_HEIGHT, to: under, exact: false };
      };
      // Then scroll there: an eased move that aims anew each frame, so a target that moves while it runs is followed,
      // not fought. Past three screens it starts a screen short, so long jumps don't drag. Reduced motion jumps.
      const instant = matchMedia('(prefers-reduced-motion: reduce)').matches;
      let waited = 0;
      let origin: number | undefined;
      let began = 0;
      let duration = 0;
      let still = 0;
      // Frames since the jump first stopped moving at a place it found: one never exact lands best-effort after
      // MISSED_PROBES of them. A place not rendered yet is looked for until JUMP_CEILING_MS (lib/jump-retry.ts).
      let placed = 0;
      const asked = performance.now();
      const step = (now: number) => {
        jumpFrame = 0;
        // Taken over by a newer jump: this one is over (a no-op when the newer one is in this diff, already flying).
        if (id !== jumpId || !isNewestJump(newest)) {
          jumpEnds(newest, 'over');
          return;
        }
        // The revealed lines render first; scroll anchoring keeps the reader's lines in place meanwhile.
        const readGoing = !!reading?.();
        if (waitsForReveal({ pending: !!revealing && latestParts.current === revealing, reading: readGoing, framesWaited: waited, maxFrames: REVEAL_WAIT_FRAMES, elapsed: now - asked })) {
          if (!readGoing) waited++;
          jumpFrame = requestAnimationFrame(step);
          return;
        }
        const at = where();
        let moving = false;
        if (at) {
          const current = scroller.scrollTop;
          const max = scroller.scrollHeight - scroller.clientHeight;
          const target = Math.max(0, Math.min(max, current + at.y - at.to));
          if (origin === undefined) {
            const screen = scroller.clientHeight;
            const distance = target - current;
            origin = Math.abs(distance) > 3 * screen ? target - Math.sign(distance) * screen : current;
            duration = instant || Math.abs(target - origin) < 1 ? 0 : jumpDuration(Math.abs(target - origin), screen);
            began = now;
          }
          const progress = duration ? Math.min(1, (now - began) / duration) : 1;
          moving = progress < 1;
          const next = moving ? origin + (target - origin) * easeOut(progress) : target;
          if (Math.abs(next - current) > 0.5) scroller.scrollTo({ top: next, behavior: 'instant' });
          // Settled: on target, or as far as the view scrolls, two frames running.
          still = !moving && at.exact && Math.abs(target - current) < 1 ? still + 1 : 0;
        }
        if (placed || (at && !moving)) placed++;
        const phase = jumpPhase({ moving, still, placed, settleFrames: MISSED_PROBES, elapsed: now - asked });
        if (phase === 'on') {
          jumpFrame = requestAnimationFrame(step);
          return;
        }
        cancelFrames();
        // Out of time with no place ever found: no "here" mark on a place it did not land on. Focus from the keyboard
        // still goes back to the breadcrumb (onLanded, given only then).
        if (phase === 'over') {
          onLanded?.();
          endFlight('over');
          return;
        }
        where();
        if (landed?.isConnected && section && landed.matches('[data-line]')) {
          // A definition is marked whole, in both columns of a split diff, with the gap bars inside it.
          const [first, last] = section;
          const bars = latestParts.current.flatMap((part) => {
            if (part.kind !== 'gap' || part.end === undefined) return [];
            const offset = side === 'before' ? part.gap.oldOffset : 0;
            if (part.start + offset <= first || part.end + offset >= last) return [];
            const bar = element.querySelector(`[data-gap="${part.gap.index}"]`);
            return bar ? [bar] : [];
          });
          // As many rows as fill the view twice: the rest of a long section is out of view while the mark lasts.
          const rows = Math.ceil((2 * scroller.clientHeight) / CODE_LINE_HEIGHT);
          markSection(diffHosts(element), { side, start: first, end: last, signatureEnd: here[1] }, bars, rows);
        } else if (landed?.isConnected) {
          // A line is marked with the rest of `here` on its side, such as a definition's whole signature; a bar alone.
          const rows: HTMLElement[] = [landed];
          if (landed.matches('[data-line]'))
            for (let n = start + 1; n <= here[1] && n < start + MAX_HERE_LINES; n++) {
              const row = lineElement(element, side, n);
              if (row) rows.push(row);
            }
          markHere(rows);
        }
        onLanded?.();
        endFlight('landed');
      };
      for (const type of READER_SCROLLS) scroller.addEventListener(type, readerStops, { passive: true });
      step(performance.now());
    };
    // A pinned crumb goes to its definition's first line (#417): it reveals every hidden line from there down to where
    // the reader is, as Show whole function does, and nothing above it. Reveals are in new numbers. The definition's
    // signature is marked with its first line.
    const jump = (crumb: HTMLElement, keyboard: boolean) => {
      const bar = crumb.closest<HTMLElement>('[data-hunk-header]');
      const start = Number(crumb.dataset.start);
      if (!bar || !start) return;
      const side: LinePoint['side'] = crumb.dataset.side === 'before' ? 'before' : 'after';
      const [readerSide, readerLine] = (bar.getAttribute('data-live-key') ?? '').split(':');
      const parts = latestParts.current;
      const from = newLineAt(parts, side, start);
      const to = newLineAt(parts, readerSide === 'before' ? 'before' : 'after', Number(readerLine));
      goTo({
        side,
        line: start,
        reveal: from !== undefined && to !== undefined && from < to ? [from, to - 1] : undefined,
        here: [start, Math.max(start, Number(crumb.dataset.signatureEnd) || start)],
        section: [start, Math.max(start, Number(crumb.dataset.end) || start)],
        // From the keyboard, focus stays on the pinned breadcrumb, now naming where the reader landed: on the crumb that
        // was pressed. On the way there the reader can pass lines outside that definition, and the breadcrumb rewritten
        // for them moves focus to their innermost crumb, so focus somewhere in the breadcrumb is not enough.
        onLanded: keyboard
          ? () => {
              const slot = [...pinned].find((b) => b.isConnected && b.dataset.live === 'scope')?.querySelector<HTMLElement>('.diff-gap-live');
              const active = document.activeElement as HTMLElement | null;
              if (slot && !(active && slot.contains(active) && active.dataset.start === String(start))) focusCrumb(slot, String(start));
            }
          : undefined,
      });
    };
    const navigation: DiffNavigator = { goTo };
    own.current = navigation;
    if (navigator) navigator.current = navigation;
    // The tree's symbol rows go where the outline's do, now that the diff can take the reader there.
    const unregister = treeKey ? registerSymbolTarget(treeKey, (symbol) => latestGoToSymbol.current(symbol)) : undefined;
    // The browser checks wait for jumps to land before they read the screen. A check of its own for each diff, so one
    // unmounting leaves the others'.
    const unsettled = registerSettled('changes-jump', () => jumpsSettled());
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      const more = target?.closest<HTMLElement>('.diff-gap-live button[data-more]');
      if (more && element.contains(more)) {
        openFolded(more);
        return;
      }
      const crumb = target?.closest<HTMLElement>(':is(.diff-gap-live, .diff-gap-folded) button[data-jump]');
      if (!crumb || !element.contains(crumb)) return;
      const bar = crumb.closest('[data-hunk-header]');
      const folded = !!crumb.closest('.diff-gap-folded');
      jump(crumb, event.detail === 0);
      if (folded && bar) {
        closeFolded(bar);
        // From the keyboard, focus goes back to the breadcrumb, as for a crumb that showed.
        if (event.detail === 0) bar.querySelector<HTMLElement>('.diff-gap-live [data-more]')?.focus({ preventScroll: true });
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const bar = (event.target as Element | null)?.closest('[data-hunk-header][data-folded-open]');
      if (!bar || !closeFolded(bar)) return;
      event.stopPropagation();
      bar.querySelector<HTMLElement>('.diff-gap-live [data-more]')?.focus({ preventScroll: true });
    };
    // Focus on a pinned crumb keeps the header pinned-looking: focus elsewhere in it brings back its own location and
    // its controls, which act on the hunk.
    const onFocus = (event: FocusEvent) => {
      const slot = (event.target as Element | null)?.closest('.diff-gap-live, .diff-gap-folded');
      const into = event.type === 'focusin' || (event.relatedTarget instanceof Node && !!slot?.contains(event.relatedTarget));
      slot?.closest('[data-hunk-header]')?.toggleAttribute('data-live-focus', into);
    };
    element.addEventListener('click', onClick);
    element.addEventListener('keydown', onKey);
    element.addEventListener('focusin', onFocus);
    element.addEventListener('focusout', onFocus);
    return () => {
      resize.disconnect();
      stopQuiet();
      scroller.removeEventListener('scrollend', recheck);
      unregisterPinned();
      stuck.current?.disconnect();
      stuck.current = undefined;
      listen(false);
      follow.current = undefined;
      if (navigator?.current === navigation) navigator.current = null;
      if (own.current === navigation) own.current = null;
      unregister?.();
      unsettled();
      if (treeKey) setReadingPlace(treeKey, undefined);
      stopJump('over');
      clearHere();
      element.removeEventListener('click', onClick);
      element.removeEventListener('keydown', onKey);
      element.removeEventListener('focusin', onFocus);
      element.removeEventListener('focusout', onFocus);
    };
  }, [stickyUnder]);
  // New rails mark the diffs already rendered.
  useEffect(() => {
    if (root.current) for (const host of diffHosts(root.current)) markRails(host, rails);
  }, [rails]);
  useEffect(() => {
    if (root.current) for (const host of diffHosts(root.current)) markLines(host, [['data-noise-line', noiseLines]]);
  }, [noiseLines]);
  useEffect(() => {
    if (root.current) for (const host of diffHosts(root.current)) markLines(host, [['data-moved-line', movedLines]]);
  }, [movedLines]);
  useEffect(() => {
    if (root.current) for (const host of diffHosts(root.current)) markWritten(host, written);
  }, [written]);
  useEffect(() => {
    if (root.current) for (const host of diffHosts(root.current)) markSince(host, sinceLines);
  }, [sinceLines]);
  // New definitions name the reader's place anew.
  useEffect(() => follow.current?.(), [scopeAt]);
  // Breadcrumbs fold to fit their bar: again whenever the bars' width or their crumbs change.
  useLayoutEffect(() => {
    if (root.current) fitCrumbs(crumbLists(root.current));
  }, [blocks, scopes, structure]);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let width: number | undefined;
    // The diff's width as the last fit saw it, for the browser checks: they read the folds once the diff's width now is
    // the one its breadcrumbs were fitted to.
    let fitted: number | undefined;
    const resize = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      fitted = entry.borderBoxSize[0].inlineSize;
      const next = Math.round(entry.contentRect.width);
      if (next === width) return;
      width = next;
      fitCrumbs(crumbLists(element));
    });
    resize.observe(element, { box: 'border-box' });
    const unsettled = registerSettled('crumbs-fit', () => {
      // Skipped by content-visibility, the diff's resize observer delivers nothing: off screen, nothing to read.
      if (!element.isConnected || !element.checkVisibility({ contentVisibilityAuto: true })) return true;
      const now = element.offsetWidth;
      // offsetWidth is rounded; the observer's size is not.
      return fitted !== undefined && Math.abs(now - fitted) < 1 ? true : `the breadcrumbs were fitted to ${fitted ?? 'no'} px, and the diff is ${now} px wide`;
    });
    return () => {
      resize.disconnect();
      unsettled();
    };
  }, []);
  // Revealed lines re-create bars: watch the current ones.
  useEffect(observeHeaders, [blocks, structure]);

  // "Changes since your review": each changed hunk of the PR diff, whether the comparison touches it, and the runs of
  // hunks it does not, folded into one bar each until the reader shows them (lib/since-review.ts).
  const [shownFolds, setShownFolds] = useState<ReadonlySet<string>>(NO_KEYS_SHOWN);
  const [onlyChanged, setOnlyChanged] = useState<ReadonlySet<string>>(NO_KEYS_SHOWN);
  const reviewFolds = useMemo(() => {
    type Fold = {
      first: boolean;
      count: number;
      after: [number, number];
      before: [number, number];
      keys: string[];
      trailing?: { hidden?: number };
      /** Hunks of the run whose only changes since the review are hidden quiet ones (lib/since-review-noise.ts). */
      quiet?: { hunks: number; label: string };
      /** Every line the bar stands for, with the gaps it absorbed: a jump to one of them opens the bar. */
      cover: { after: [number, number]; before: [number, number] };
    };
    const folded = new Map<string, Fold>();
    const changedSince = new Set<string>();
    // Changed hunks whose comparison differs from the PR diff's own change: only these offer "Only what changed". An
    // added file, or a hunk that is all new since the review, would show the same rows.
    const toggles = new Map<string, InterdiffHunk[]>();
    // The trailing gaps a fold bar stands for: one bar, not "1 unchanged hunk" over "358 more lines".
    const mergedTrailing = new Set<number>();
    // The gaps a bar stands for, by index, with the first hunk key of its run: a jump into one opens the run.
    const absorbed = new Map<number, string>();
    if (!sinceReview) return { folded, changedSince, toggles, mergedTrailing, absorbed, outside: [] as InterdiffHunk[] };
    const hunkBlocks = blocks.flatMap((block) => (block.kind === 'hunk' && block.changed ? [block] : []));
    const flags = hunkBlocks.map((block) => hunkChangedSince(block.lines.after, sinceReview.lines));
    // A hunk with a comment or the line to show never folds.
    const pinned = hunkBlocks.map((block) => block.slices.some((slice) => bySlice.has(slice.key) || slice.key === targetKey));
    hunkBlocks.forEach((block, i) => {
      if (!flags[i]) return;
      changedSince.add(block.key);
      if (sinceReview.lines.kind !== 'lines') return;
      const within = interdiffWithin(sinceReview.hunks, block.lines.after);
      if (within.length && !sameChange(within.flatMap((hunk) => hunk.rows), block.diffRows)) toggles.set(block.key, within);
    });
    if (sinceReview.fold)
      for (const run of unchangedRuns(flags.map((flag, i) => flag || pinned[i]))) {
        const members = hunkBlocks.slice(run.start, run.start + run.count);
        const keys = members.map((block) => block.key);
        if (shownFolds.has(keys[0])) continue;
        const last = members[members.length - 1];
        const after: [number, number] = [members[0].lines.after[0], last.lines.after[1]];
        const before: [number, number] = [members[0].lines.before[0], last.lines.before[1]];
        // The file's last lines right after the run fold into its bar, when they are plain unchanged lines; so do the
        // plain lines above it, whose header the bar replaces, and the gaps between its hunks.
        const from = blocks.indexOf(members[0]),
          to = blocks.indexOf(last);
        const above = blocks[from - 1];
        const leading = above?.kind === 'gap' && above.below && plainGap(above) ? above : undefined;
        const next = blocks[to + 1];
        const trailing = next?.kind === 'gap' && !next.below && plainGap(next) ? next : undefined;
        if (trailing) mergedTrailing.add(trailing.gap.index);
        for (const gap of [leading, ...blocks.slice(from, to), trailing]) if (gap?.kind === 'gap') absorbed.set(gap.gap.index, keys[0]);
        // Each side in its own numbers: a gap's old lines are its new ones plus its offset, and without a gap the
        // run's own old lines bound it.
        const cover = {
          after: [leading ? Math.min(leading.gap.newStart, after[0]) : after[0], trailing ? Math.max(trailing.gap.newEnd ?? Infinity, after[1]) : after[1]] as [
            number,
            number,
          ],
          before: [
            leading ? Math.min(leading.gap.newStart + leading.gap.oldOffset, before[0]) : before[0],
            trailing ? Math.max(trailing.gap.newEnd === undefined ? Infinity : trailing.gap.newEnd + trailing.gap.oldOffset, before[1]) : before[1],
          ] as [number, number],
        };
        const quiet = quietInFold(
          sinceReview.quiet,
          members.map((block) => block.lines.after)
        );
        members.forEach((block, i) =>
          folded.set(block.key, { first: i === 0, count: run.count, after, before, keys, cover, ...(trailing ? { trailing: { hidden: trailing.hidden } } : {}), ...(quiet ? { quiet } : {}) })
        );
      }
    return { folded, changedSince, toggles, mergedTrailing, absorbed, outside: [...sinceReview.outside] };
  }, [blocks, sinceReview, shownFolds, bySlice, targetKey]);
  latestReviewFolds.current = {
    folded: reviewFolds.folded,
    absorbed: reviewFolds.absorbed,
    open: (first) => setShownFolds((shown) => new Set([...shown, first])),
    only: onlyChanged,
    showPr: (key) =>
      setOnlyChanged((previous) => {
        const next = new Set(previous);
        next.delete(key);
        return next;
      }),
  };
  // "Only what changed": the comparison's hunks as slices of the same diff, with the same renderer, gutter and colours
  // as the PR diff's (the Shared Diff Rule). Their numbers are the baseline's and the head's, not the PR diff's: they take
  // no comments, none of the PR diff's line marks (rails, quiet, moved, written, since), and no part in its line
  // lookups (lib/diff-line-lookup.ts skips their holder).
  const interdiffOptions = useMemo(
    () => ({
      ...stableOptions,
      enableGutterUtility: false,
      onGutterUtilityClick: undefined,
      onLineNumberClick: undefined,
      enableLineSelection: false,
      onLineSelected: undefined,
      onPostRender: () => undefined,
    }),
    [stableOptions]
  );
  // Parsed as a modified file whatever the PR's status: an added file's comparison can remove lines.
  const comparisonFile = useMemo(() => ({ ...file, status: 'modified' as const }), [file]);
  // The slices of the comparisons on show, reused by content; only the ones in use are kept.
  const interdiffCache = useRef(new Map<string, DiffSlice[]>());
  const interdiffSlices = useMemo(() => {
    const next = new Map<string, DiffSlice[]>();
    const build = (key: string, hunks: readonly InterdiffHunk[]) =>
      hunks.map((hunk, index) => {
        const gapHunk = { oldStart: hunk.oldStart, newStart: hunk.newStart, rows: hunk.rows, noEofOld: false, noEofNew: false };
        const id = sliceCacheId(`${key}:${index}`, gapHunk, comparisonFile);
        const slices = interdiffCache.current.get(id) ?? hunkSlices(`${key}:${index}`, gapHunk, comparisonFile, parse);
        next.set(id, slices);
        return { id, range: hunkRange(gapHunk), slices };
      });
    const out = new Map<string, ReturnType<typeof build>>();
    for (const [key, within] of reviewFolds.toggles) if (onlyChanged.has(key)) out.set(`since-review-interdiff-${key}`, build(`since-review-interdiff-${key}`, within));
    if (reviewFolds.outside.length) out.set('since-review-outside', build('since-review-outside', reviewFolds.outside));
    interdiffCache.current = next;
    return out;
  }, [reviewFolds, onlyChanged, comparisonFile]);
  const interdiffBlock = (key: string, hunks: readonly InterdiffHunk[], label: string) => (
    <div key={key} className="since-review-interdiff" role="group" aria-label={label} data-since-review-interdiff="" data-since-review-interdiff-rows={hunks.flatMap((hunk) => hunk.rows.map((row) => (row.type === '+' ? 'added' : row.type === '-' ? 'removed' : 'context'))).join(',')}>
      {(interdiffSlices.get(key) ?? []).map(({ id, range, slices }) => (
        <Fragment key={id}>
          <InterdiffLabel range={range.label} spoken={range.spoken} />
          {slices.map((slice) => (
            <SliceDiff key={slice.key} slice={slice} options={interdiffOptions} annotations={NO_ANNOTATIONS} renderAnnotation={stableRender} style={style} />
          ))}
        </Fragment>
      ))}
    </div>
  );
  const toggleOnly = (key: string) =>
    setOnlyChanged((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  // A changed hunk's header in review mode: "Go to change" to its first changed line, then "Only what changed".
  const headed = new Set<string>();
  // A hunk Show only or Diff appearance folds to a bar shows no rows to switch: it gets no switch, so `o` goes on to a
  // real one.
  const hiddenHunk = (block: Extract<(typeof blocks)[number], { kind: 'hunk' }>) =>
    !block.slices.some((slice) => bySlice.has(slice.key) || slice.key === targetKey) && ((!!hunkTags?.only && tagFolded(block)) || !!block.quiet?.hidden);
  const switchable = (block: Extract<(typeof blocks)[number], { kind: 'hunk' }>) => reviewFolds.toggles.has(block.key) && !hiddenHunk(block);
  const headerSince = (block: Extract<(typeof blocks)[number], { kind: 'hunk' }>): SinceLabel | undefined => {
    const key = block.key;
    const base = sinceLabel(key);
    if (!sinceReview || (!base && !switchable(block))) return base;
    headed.add(key);
    const toggle = switchable(block) ? <OnlyChangedToggle pressed={onlyChanged.has(key)} onToggle={() => toggleOnly(key)} /> : undefined;
    return {
      ...(base ?? {}),
      label: base ? 'Go to change' : null,
      title: 'Go to the first line that changed since your review',
      toggle,
    };
  };
  const name = file.name.slice(file.name.lastIndexOf('/') + 1);
  // An added or deleted file is one hunk: the file header already says where it is.
  const whole = file.status === 'added' || file.status === 'deleted';
  const content: ReactNode[] = [];
  // Each hunk is a section with its header bar first, so the header sticks only while its hunk is on screen and the
  // next hunk's header pushes it away (#395).
  let section: { key: string; children: ReactNode[] } | undefined;
  const close = () => {
    if (section)
      content.push(
        <div key={section.key} className="diff-hunk">
          {section.children}
        </div>
      );
    section = undefined;
  };
  const open = (key: string, header?: ReactNode) => {
    close();
    section = { key: `hunk-${key}`, children: header ? [header] : [] };
    return section;
  };
  let previous: 'gap' | 'hunk' | 'fold' | undefined;
  const foldBar = (fold: NonNullable<ReturnType<typeof reviewFolds.folded.get>>) => (
    <UnchangedHunksBar
      key={`since-review-fold-${fold.keys[0]}`}
      count={fold.count}
      after={fold.after}
      before={fold.before}
      trailing={fold.trailing}
      cover={fold.cover}
      quiet={fold.quiet}
      onShow={() => setShownFolds((shown) => new Set([...shown, fold.keys[0]]))}
    />
  );
  blocks.forEach((block, index) => {
    if (block.kind === 'gap') {
      const key = `h${block.gap.index}`;
      const next = block.below ? blocks[index + 1] : undefined;
      // A gap between hunks folded into one bar heads nothing: the bar stands for them all. Above the run, the bar
      // takes the header's place, so it never reads as part of a hunk; after it, the file's last lines are in it too.
      const nextFold = next?.kind === 'hunk' ? reviewFolds.folded.get(next.key) : undefined;
      if (nextFold && !nextFold.first) return;
      if (nextFold && plainGap(block)) {
        open(key, foldBar(nextFold));
        previous = 'fold';
        return;
      }
      if (!block.below && reviewFolds.mergedTrailing.has(block.gap.index)) return;
      const bar = block.below ? (
        <GapBar
          key={`gap-${block.gap.index}`}
          part={block}
          status={status}
          onReveal={!canReveal || canReveal(block.gap) ? onReveal : undefined}
          onRetry={onRetry}
          scope={scopes?.get(key)}
          fileOnly={!!structure && changedHunks.has(key) && !scopes?.get(key)}
          fileName={name}
          note={scopeNote}
          range={next?.kind === 'hunk' && next.changed && !nextFold ? next.range : undefined}
          counts={next?.kind === 'hunk' && next.changed && !nextFold ? next.counts : undefined}
          since={next?.kind === 'hunk' && !nextFold ? headerSince(next) : undefined}
          tag={next?.kind === 'hunk' && next.changed && !nextFold ? next.tag : undefined}
          onShowDefinition={onShowDefinition}
          plain={plainGaps}
          onCollapseScope={onCollapseScope}
          onShowElsewhere={onShowElsewhere}
          onOpenHidden={onOpenHidden}
        />
      ) : (
        <TrailingBar
          key={`gap-${block.gap.index}`}
          part={block}
          status={status}
          onReveal={!canReveal || canReveal(block.gap) ? onReveal : undefined}
          onRetry={onRetry}
          plain={plainGaps}
          onShowElsewhere={onShowElsewhere}
          onOpenHidden={onOpenHidden}
        />
      );
      // A bar below the last hunk heads nothing.
      if (block.below) open(key, bar);
      else {
        close();
        content.push(bar);
      }
      previous = 'gap';
      return;
    }
    // Changes since your review: unchanged hunks fold into one bar of their own, unless one holds a comment or the
    // line to show. Hunks after the first of a run are in its bar.
    const fold = reviewFolds.folded.get(block.key);
    if (fold) {
      if (fold.first && previous !== 'fold') open(block.key, foldBar(fold));
      previous = 'fold';
      return;
    }
    // A hunk with no bar above it (the file's first lines, or hunks a patch leaves apart without a gap) still gets a
    // header that says where it is: once the file is parsed, its definitions or the file alone at the top level, and
    // until then, or in a language with no structure, its lines.
    // A fold bar's section holds the bar alone: the hunk after it starts its own.
    let current = previous === 'fold' ? undefined : section;
    if (previous !== 'gap' && block.changed && (structure || !whole || !!block.tag)) {
      const scope = structure ? scopes?.get(block.key) : undefined;
      current = open(
        block.key,
        <div
          key={`scope-${block.key}`}
          className="diff-gap"
          data-scope-line={structure ? '' : undefined}
          data-range-line={structure ? undefined : ''}
          data-hunk-header=""
        >
          <HeaderRow
            location={
              !structure ? undefined : scope ? (
                <HunkScopeLabel scope={scope} file={name} onShow={onShowDefinition} />
              ) : (
                <TopLevelLabel file={name} />
              )
            }
            controls={structure && scopeNote}
            action={structure && <ShowDefinition scope={scope} onShow={onShowDefinition} onCollapse={onCollapseScope} />}
            range={block.range}
            counts={block.counts}
            since={headerSince(block)}
            tag={block.tag}
            live
          />
        </div>
      );
    } else if (previous === 'hunk' && current)
      current.children.push(<div key={`between-${block.key}`} className="diff-gap" data-static="" aria-hidden="true" />);
    current ??= open(block.key);
    previous = 'hunk';
    // Show only: a hunk with another tag is one bar, unless it holds a comment or the line to show, as a quiet one is.
    const only = hunkTags?.only;
    if (only && tagFolded(block) && !block.slices.some((slice) => bySlice.has(slice.key) || slice.key === targetKey)) {
      current.children.push(
        <TagFilterBar key={`tag-filter-${block.key}`} only={only} rows={block.rows} lines={block.lines} onShow={() => openTagged(block.lines)} />
      );
      return;
    }
    // A hunk the reader hides as noise is one bar, unless it holds a comment or the line to show.
    if (block.quiet?.hidden && !block.slices.some((slice) => bySlice.has(slice.key) || slice.key === targetKey)) {
      current.children.push(
        <NoiseBar key={`noise-${block.key}`} quiet={block.quiet} rows={block.rows} lines={block.lines} onShow={noise && (() => noise.show(block.blockKeys))} />
      );
      return;
    }
    // Lines removed since the reader viewed the file, right above the hunk's first row, head its code.
    const removedLead = removedLeads.get(block.key);
    if (removedLead)
      current.children.push(
        <div key={`since-lead-${block.key}`} className="diff-move-lead" data-split={split || undefined}>
          {split && <div aria-hidden="true" />}
          <div>
            {removedLead.map((run) => (
              <SinceRemovedNote key={`since-removed-${run.at}`} run={run} lead={split ? 'right' : 'left'} {...(sinceReview ? { since: 'your review' } : {})} />
            ))}
          </div>
        </div>
      );
    // Markers over a hunk's first row head its code, in one row (#564).
    const explainedLead = explainedLeads.get(block.key);
    if (explainedLead)
      current.children.push(
        <div key={`explained-lead-${block.key}`} className="diff-move-lead">
          {explainedLead.map((marker) => (
            <ExplainedNote
              key={`explained-${marker.side}${marker.start}`}
              marker={marker}
              lead="left"
              onOpen={explained?.onOpen}
            />
          ))}
        </div>
      );
    // A hunk's lead notes share one row: in a split diff, each in its side's column.
    const leads = leadNotes.get(block.key);
    if (leads) {
      const note = (mark: MoveMark) => (
        <MoveNote
          key={`move-${mark.side}${mark.start}`}
          mark={mark}
          words={moveWords(mark, parts)}
          lead={split && mark.side === 'after' ? 'right' : 'left'}
          onGo={mark.sameFile || openMove ? () => goToMove(mark) : undefined}
        />
      );
      // Unified: every lead note, stacked. Split: one per column.
      const left = split ? leads.filter((mark) => mark.side === 'before') : leads;
      const right = split ? leads.filter((mark) => mark.side === 'after') : [];
      current.children.push(
        <div key={`move-lead-${block.key}`} className="diff-move-lead" data-split={split || undefined}>
          {left.length ? <div>{left.map(note)}</div> : <div aria-hidden="true" />}
          {right.length > 0 && <div>{right.map(note)}</div>}
        </div>
      );
    }
    // Symbol notes over a hunk's first row head its code, the full width of the diff, last: right above the code.
    const symbolLead = symbolNoteLeads.get(block.key);
    if (symbolLead)
      current.children.push(
        <div key={`symbol-note-lead-${block.key}`} className="diff-move-lead diff-symbol-note-lead">
          {symbolLead.map((note) => (
            <SymbolNoteView key={note.key} note={note} />
          ))}
        </div>
      );
    // A hunk changed since the review can show only what changed: the comparison's rows in place of the PR diff's.
    // Its switch is in the hunk's header; a hunk that has none (right after another, with no gap) gets it on a row.
    const within = switchable(block) ? reviewFolds.toggles.get(block.key) : undefined;
    if (within) {
      if (!headed.has(block.key))
        current.children.push(
          <div key={`since-review-only-${block.key}`} className="diff-gap since-review-toggle-row">
            <OnlyChangedToggle pressed={onlyChanged.has(block.key)} onToggle={() => toggleOnly(block.key)} />
          </div>
        );
      if (onlyChanged.has(block.key)) {
        current.children.push(interdiffBlock(`since-review-interdiff-${block.key}`, within, 'Only what changed since your review'));
        return;
      }
    }
    for (const slice of block.slices) {
      const diff = (
        <SliceDiff
          key={slice.key}
          slice={slice}
          options={stableOptions}
          annotations={sliceAnnotations.get(slice.key) ?? NO_ANNOTATIONS}
          renderAnnotation={stableRender}
          style={style}
        />
      );
      if (!progressive) {
        current.children.push(diff);
        continue;
      }
      const height = estimateSliceHeight(split ? slice.splitRows : slice.unifiedRows);
      const shown = mounted.has(slice.key);
      current.children.push(
        <ProgressiveSlice key={slice.key} sliceKey={slice.key} estimate={height} shown={shown}>
          {diff}
        </ProgressiveSlice>
      );
    }
  });
  close();
  // Every change of the file is noise the reader hides: the file is one bar under its header.
  const quietFile =
    !!noise?.fileHidden && !!noise.file && !annotations.length && !targetKey && blocks.some((block) => block.kind === 'hunk' && block.changed);
  const quietNoise = quietFile ? noise : undefined;
  if (quietNoise?.file) {
    const changes = quietNoise.file.added + quietNoise.file.deleted;
    const hunks = blocks.filter((block) => block.kind === 'hunk' && block.changed).length;
    // A whole file of layout changes across hunks reads as a formatter run: "Reformatted".
    const label = quietNoise.file.reformatted ? 'Reformatted' : noiseLabel(quietNoise.file.kinds);
    content.length = 0;
    content.push(
      <div key="noise-file" className="diff-gap" role="group" aria-label={`${label}: every change in this file`} data-trailing="" data-noise-file={label}>
        <span className="diff-gap-trailing">
          <NoiseIcon kinds={quietNoise.file.kinds} />
          <span className="diff-noise-label">{label}</span>
          <span className="diff-gap-dot" aria-hidden="true">
            ·
          </span>
          <span className="diff-gap-count">
            {hunks.toLocaleString()} {hunks === 1 ? 'change' : 'changes'}, {lines(changes)}
          </span>
          <span className="diff-gap-dot" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            className="diff-context-button diff-gap-text"
            data-noise-show=""
            title="Show every change in this file"
            onClick={() => quietNoise.show(blocks.flatMap((block) => (block.kind === 'hunk' ? block.blockKeys : [])))}
          >
            Show changes
          </button>
        </span>
      </div>
    );
  }
  return (
    <div
      ref={root}
      className="changes-diff"
      data-progressive={progressive || undefined}
      data-code-theme={codeTheme}
      data-indicators={options.diffIndicators ?? 'classic'}
      data-line-numbers={options.disableLineNumbers ? 'off' : undefined}
      style={rootStyle}
    >
      {dependencies && (
        <DependencySummaryBar
          summary={dependencies}
          onGo={(risk) => own.current?.goTo({ side: risk.side, line: risk.line, reveal: risk.side === 'after' ? [risk.line, risk.line] : undefined, here: [risk.line, risk.line] })}
        />
      )}
      {outline && !quietFile && <DiffOutline {...outline} onGo={goToSymbol} />}
      {/* The comparison has no patch for this file (binary, or too large): on the code, where the marks would be. */}
      {sinceReview && sinceReview.lines.kind !== 'lines' && (
        <p className="diff-gap since-review-note" role="note" data-since-review-unknown="">
          <span className="diff-gap-trailing">Gnosis can’t tell which lines changed since your review.</span>
        </p>
      )}
      {since?.kind === 'too-large' && !sinceReview && (
        <p className="diff-since-note-large" role="note">
          Too large to mark the lines changed since you viewed this file.
        </p>
      )}
      {since?.kind === 'moved' && (
        <p className="diff-since-note-large" role="note" data-since-moved="">
          This file changed after this explanation was written, so its lines changed since you viewed it show in Changes.
        </p>
      )}
      {content}
      {fileLedger.length > 0 && !quietFile && (
        <details className="noise-ledger-file" data-noise-ledger="file">
          <summary className="diff-gap">
            <span className="diff-gap-trailing">
              <ChevronRight size={13} aria-hidden="true" />
              <span className="diff-noise-label">Hidden in this file</span>
              <span className="diff-gap-dot" aria-hidden="true">
                ·
              </span>
              <span className="diff-gap-count" data-ledger-total={fileLedger.reduce((sum, entry) => sum + entry.lines, 0)}>
                {lines(fileLedger.reduce((sum, entry) => sum + entry.lines, 0))} in {fileLedger.length.toLocaleString('en-US')}{' '}
                {fileLedger.length === 1 ? 'place' : 'places'}
              </span>
            </span>
          </summary>
          <div className="noise-ledger-file-list">
            <NoiseLedgerList entries={fileLedger} onShow={showLedgerEntry} showPath={false} />
          </div>
        </details>
      )}
      {sinceReview && reviewFolds.outside.length > 0 && (
        <details className="since-review-outside" data-since-review-outside="">
          <summary className="diff-gap">
            <span className="diff-gap-trailing">
              <ChevronRight size={13} aria-hidden="true" />
              Other changes since your review in this file
            </span>
          </summary>
          {interdiffBlock('since-review-outside', reviewFolds.outside, 'Other changes since your review in this file')}
        </details>
      )}
    </div>
  );
}

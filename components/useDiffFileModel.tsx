import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import {
  afterLines,
  diffGaps,
  firstMismatch,
  markElsewhere,
  markHidden,
  sealedGaps,
  gapSize,
  lineEndings,
  knownLines,
  matchesAfter,
  patchLineEndings,
  pinLines,
  revealGap,
  revealSpan,
  revealedParts,
  shownLines,
  withPins,
  type DiffGap,
  type ElsewhereChange,
  type HiddenChange,
  type GapDirection,
  type GapHunk,
  type GapPart,
  type GapReveals,
} from '../lib/diff-gaps';
import { chainAt, hunkScopes, provisionalScopes, type HunkScope, type LinePoint } from '../lib/hunk-scopes';
import type { DefinitionReveal, SyntaxDefinition } from '../lib/syntax-scope';
import type { SyntaxPriority } from '../lib/syntax-parse-queue';
import { publishDiffOutline } from '../lib/diff-outlines';
import { publicApiFromOutlines, publicApiFromPatch, publicApiLanguage, type PublicApiFile } from '../lib/public-api';
import { isWorktreeUrl } from '../lib/local-url';
import { useSyntaxDefinitions } from '../lib/use-syntax-definitions';
import { raiseDefinitions, raiseNoise } from '../lib/syntax-scope-client';
import { useSyntaxContents, useViewTier, type SyntaxFile } from '../lib/use-syntax-contents';
import { pathEnabled, type CodeIntelligenceSettings } from '../lib/code-intelligence';
import { syntaxContentsPlan, wholeFileText } from '../lib/syntax-contents';
import { nextScopePlan, scopePlanSignature, showScopePlan, type ScopeRail, type ShownScope } from '../lib/show-scope';
import { TOP_LEVEL_ID, changedSymbols } from '../lib/symbol-outline';
import { outlineListing } from '../lib/outline-listing';
import { isUpdated, useCarry } from '../lib/symbol-carry';
import { progressVersion, useFileProgress } from '../lib/file-view-progress';
import { useSinceViewed } from '../lib/use-since-viewed';
import { interdiffFileAt, registeredComparison, useSinceReviewStore } from '../lib/since-review-store';
import { interdiffGapHunks, quietSince } from '../lib/since-review-noise';
import { outsideOfFile, patchRanges } from '../lib/since-review';
import { inspectionData } from '../lib/inspection-cache';
import { SinceReviewDiffContext, UNCHANGED_SINCE, type SinceReviewFile } from './SinceReviewDiff';
import { pinnedTopicLost } from '../lib/local-explanation';
import { useSemanticNoise } from '../lib/use-semantic-noise';
import { dependencyBlocks, dependencyFormat, dependencySummary } from '../lib/dependency-summary';
import { useFileMoves } from '../lib/use-moved-symbols';
import type { MoveMark } from '../lib/moved-symbols-store';
import { blockKey, fileNoise, noiseFilterOn, patchHunks, quietLines as quietNoiseLines, type FileNoise, type NoiseBlock, type NoiseFilter } from '../lib/semantic-noise';
import { switchesSignature, type QuietClass } from '../lib/noise-switches';
import { keepDiff, keptDiff, onKeptNoise, showNoiseBlocks } from '../lib/diff-file-memory';
import { keepDiffLineInView } from '../lib/diff-layout';
import { inspectionFiles } from '../lib/inspection-cache';
import { traceStructure } from '../lib/structure-trace';
import { pathFileKinds } from '../lib/file-kinds';
import type { PrFileContents, PrFileRequest, PrFileSide } from '../lib/pr-changes';
import { staleAttemptKey, staleStatus, type StaleTarget } from '../lib/stale-diff-refresh';
import { staleDiffRefresh, useStaleAttempt } from '../lib/use-stale-diff-refresh';
import { LoadingIndicator } from './LoadingState';
import type { GapStatus } from './ChangesDiff';

const NO_REVEALS: GapReveals = {};
const NO_PINS: readonly (readonly [number, number])[] = [];
const NO_KEYS: ReadonlySet<string> = new Set();
const NO_SHOWN: readonly ShownScope[] = [];
const NO_DEFINITIONS: readonly SyntaxDefinition[] = [];
const NO_SHOWN_NOISE: ReadonlySet<string> = new Set();

/**
 * The diff's quiet changes (#396), for ChangesDiff: each change block's kind, what the reader hides, and the blocks
 * the reader opened. `file` is set once the file is compared.
 */
export interface DiffNoise {
  kinds: ReadonlyMap<string, QuietClass>;
  /** The diff's change blocks, once compared: the file's Hidden list reads them. */
  blocks?: readonly NoiseBlock[];
  filter: NoiseFilter;
  /** Blocks the reader opened, by `blockKey`: they show whatever their kind. */
  shown: ReadonlySet<string>;
  /** Opens blocks; `anchor` keeps the top line in view (off for a jump, which places the view itself). */
  show: (keys: readonly string[], anchor?: boolean) => void;
  /** The whole diff as the filter sees it: whether every change is hidden, and how much is. */
  file?: FileNoise;
  /** Every change is hidden and the reader opened none: the file shows as one bar. */
  fileHidden: boolean;
}
/**
 * The file's moved and renamed symbols (#398), for ChangesDiff: each symbol that came here or left, with its other end
 * and its real edits. The same for every view of the file revision (lib/moved-symbols-store.ts).
 */
export interface DiffMoves {
  marks: readonly MoveMark[];
  /** Noise switches › Moved code, unless the reader showed them: dim the lines a move carried over unchanged. */
  dim: boolean;
  /** Shows the moved code undimmed for the session (the file's Hidden list). */
  show: () => void;
}
/**
 * One file's diff as Changes and Explanation topics show it (#157 parity): hunks with the gaps between them, the
 * lines revealed into those gaps, the after side gaps reveal from, and the tree-sitter scopes, provisional crumbs and
 * structure loading note of every hunk header. Both surfaces render the result with ChangesDiff, so a change here, in
 * ChangesDiff or in lib/diff-gaps.ts reaches both.
 */
export function useDiffFileModel({
  fileKey,
  revealKey = fileKey,
  path,
  previousPath,
  patch,
  hunks: baseHunks,
  known,
  partial = false,
  elsewhere,
  hidden: hiddenChanges,
  request,
  contents,
  expandable,
  active,
  scopeFile,
  readStructure,
  codeSettings,
  sectionRef,
  status,
  noiseFilter,
  sinceViewed = true,
}: {
  /** The file's revision key (changeFileKey): reveals, pins and parsed definitions are kept under it. */
  fileKey: string;
  /** What reveals and pins are kept under, when the hunks can change for one file (a topic's pinned lines). */
  revealKey?: string;
  path: string;
  previousPath?: string;
  /** The file's GitHub-style patch: its hunk headers name each hunk until the definitions arrive. */
  patch?: string;
  /** The hunks the view shows, before anything is revealed. */
  hunks: GapHunk[] | undefined;
  /** New lines the view has without a read (a topic's saved hunks), by line number less one. */
  known?: readonly (string | undefined)[];
  /** The hunks are some of the file's (an Explanation topic): gaps that hold other changes never reveal. */
  partial?: boolean;
  /** Changes other blocks of the topic show: gaps over them reveal nothing (`markElsewhere`). */
  elsewhere?: readonly ElsewhereChange[];
  /** Changes an Explanation section leaves out between its slices (#563): gaps over them say where they went. */
  hidden?: readonly HiddenChange[];
  /** Where the after side is read from; undefined when it cannot be read (a local review). */
  request?: PrFileRequest;
  /** Both sides, when the view has loaded them already. */
  contents?: PrFileContents;
  /** The file has gaps to reveal: not added, deleted or stored in LFS. */
  expandable: boolean;
  /** The file is open: collapsed files read nothing. */
  active: boolean;
  /** The file as the scope read sees it (lib/syntax-contents.ts): its plan says whether the file has a structure. */
  scopeFile?: SyntaxFile;
  /** Read the file's contents for its scopes once it is near the view, if the view has not loaded them. */
  readStructure: boolean;
  codeSettings: CodeIntelligenceSettings;
  /** The file's element: its nearness starts the scope read, and opening definitions keeps its top line in place. */
  sectionRef: RefObject<HTMLElement | null>;
  /** Added and deleted files are one hunk of the whole file: its structure comes from the patch (#394). */
  status?: string;
  /** What the reader hides as noise (Diff appearance): formatting-only and comment-only changes (#396). */
  noiseFilter: NoiseFilter;
  /** Diff appearance › Since you viewed: mark the lines changed since the reader viewed an earlier revision. */
  sinceViewed?: boolean;
}) {
  const alive = useRef(true);
  const currentFile = useRef(fileKey);
  currentFile.current = fileKey;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // The after side, read on the first reveal (#299). A topic's file reads both sides: its gaps can hide changes the
  // topic left out, and only the old side shows which.
  const [afterRead, setAfterRead] = useState<{ key: string; side?: PrFileSide; before?: PrFileSide; error?: string }>();
  const currentAfter = afterRead?.key === fileKey ? afterRead : undefined;
  const both = partial && request ? inspectionFiles.peek(request) : undefined;
  const afterSide =
    contents?.after ?? both?.after ?? (request ? inspectionFiles.peekAfter(request) : undefined) ?? currentAfter?.side;
  const beforeSide = contents?.before ?? both?.before ?? currentAfter?.before;
  const ready = partial ? !!afterSide && !!beforeSide : !!afterSide;
  // A file whose contents do not match its patch refreshes by itself, once (lib/stale-diff-refresh.ts).
  const attemptKey = request ? staleAttemptKey({ request, fileKey }) : undefined;
  const attempt = useStaleAttempt(attemptKey);
  // A worktree topic whose pinned bytes are gone reads nothing more (lib/local-explanation.ts `pinnedTopicLost`).
  const [lostKey, setLostKey] = useState<string>();
  const lost = lostKey === fileKey;
  // The side read this view started last, and whether it has ended: a jump waits on it to reveal a topic's lines.
  const reading = useRef<{ key: string; ended: boolean }>(undefined);
  function readAfter(retry = false) {
    if (!request || lost || ready || attempt === 'refreshing' || (currentAfter && !currentAfter.error && !retry)) return;
    const key = fileKey;
    const thisRead = { key, ended: false };
    reading.current = thisRead;
    setAfterRead({ key });
    const read: Promise<{ key: string; side?: PrFileSide; before?: PrFileSide }> = partial
      ? inspectionFiles.read(request).then((value) => ({ key, side: value.after, before: value.before }))
      : inspectionFiles.readAfter(request).then((side) => ({ key, side }));
    read.then(
      (value) => {
        thisRead.ended = true;
        if (alive.current && currentFile.current === key) setAfterRead(value);
      },
      (error: unknown) => {
        thisRead.ended = true;
        if (!alive.current || currentFile.current !== key) return;
        if (pinnedTopicLost(request, partial, { read: true })) setLostKey(key);
        else setAfterRead({ key, error: error instanceof Error ? error.message : String(error) });
      }
    );
  }
  // An added file's new side, or a deleted file's old side, is the whole patch: parsed from it, with no read. A patch
  // that is not the whole file (left out or cut for a large file, a topic's few lines) reads the side instead.
  const wholeSide = status === 'added' ? 'after' : status === 'deleted' ? 'before' : undefined;
  const patchWhole = useMemo(() => (wholeSide && patch ? wholeFileText(patch, wholeSide) : undefined), [wholeSide, patch]);
  const afterText = afterSide?.kind === 'text' ? afterSide.content : undefined;
  const after = useMemo(() => (afterText === undefined ? undefined : afterLines(afterText)), [afterText]);
  const beforeAll = beforeSide?.kind === 'text' ? beforeSide.content : undefined;
  const before = useMemo(() => (beforeAll === undefined ? undefined : afterLines(beforeAll)), [beforeAll]);
  const afterMatches = useMemo(
    () => (after && baseHunks ? matchesAfter(baseHunks, after) : undefined),
    [after, baseHunks]
  );
  // The lines gaps reveal from: the after side once it agrees with the hunks (and, for a topic, once the old side has
  // shown which gaps hold other changes), else what the view already has.
  const lines = afterMatches && after && (!partial || before) ? after : known;
  // What an earlier mount kept under this key, read once per key: this mount's own state is its base after that.
  const seed = useMemo(() => keptDiff(revealKey), [revealKey]);
  // A long definition's signature, shown above its hunk, is a hunk of unchanged lines inside a gap (#393).
  const [pinned, setPinned] = useState<{ key: string; value: readonly (readonly [number, number])[] }>();
  const pins = pinned?.key === revealKey ? pinned.value : (seed?.pins ?? NO_PINS);
  const hunks = useMemo(
    () => (baseHunks && after && afterMatches && pins.length ? withPins(baseHunks, pins, after) : baseHunks),
    [baseHunks, after, afterMatches, pins]
  );
  const gaps = useMemo(() => {
    // A file that reveals nothing has no gaps, unless its section leaves changes out between slices: those say so.
    if (!expandable) {
      const sealed = hunks && hiddenChanges?.length ? sealedGaps(hunks) : undefined;
      return sealed && hunks ? markHidden(sealed, hunks, hiddenChanges) : undefined;
    }
    const all = hunks ? diffGaps(hunks, afterMatches && after ? after.length : undefined, { partial }) : undefined;
    if (!all || !partial) return all;
    // A topic's gap is unchanged code only where it saved those lines, or where both sides agree on every line.
    const topic = all.map((gap) => {
      const size = gapSize(gap);
      if (size === undefined || (!gap.opaque && known && knownLines(known, gap.newStart, size))) return gap;
      const verified = !!before && !!after && !!afterMatches;
      if (verified && !gap.opaque && unchanged(before, after, gap, size)) return gap;
      // The hunk below sits this far apart on the two sides; the hunk above, `gap.oldOffset`.
      const next = hunks?.at(gap.index);
      if (verified) return { ...gap, opaque: true, ...agreeing(before, after, gap, size, next && next.oldStart - next.newStart) };
      // Until both sides are read, a gap that holds other changes shows the lines the topic saved next to its hunks.
      if (!gap.opaque) return gap;
      let revealDown = 0,
        revealUp = 0;
      while (revealDown < size && known?.[gap.newStart + revealDown - 1] !== undefined) revealDown++;
      while (revealUp < size - revealDown && known?.[gap.newStart + size - revealUp - 2] !== undefined) revealUp++;
      return { ...gap, revealDown, revealUp };
    });
    return markHidden(markElsewhere(topic, elsewhere), hunks ?? [], hiddenChanges);
  }, [expandable, hunks, afterMatches, after, before, partial, known, elsewhere, hiddenChanges]);
  // Enclosing definitions (#393), from text this view already has: the after side gaps reveal from, and the before
  // side when it is loaded. A file without a grammar, or with a stale after side, shows as before.
  // The old side is parsed when the file deletes lines: hunks that only delete are named by it, and the outline finds
  // removed symbols in it (lib/symbol-outline.ts).
  const deletes = useMemo(() => !!baseHunks?.some((hunk) => hunk.rows.some((row) => row.type === '-')), [baseHunks]);
  const structure = pathEnabled(codeSettings, path);
  const beforeWhole =
    beforeSide?.kind === 'text' ? beforeSide.content : wholeSide === 'before' ? patchWhole : undefined;
  const beforeText = deletes && pathEnabled(codeSettings, previousPath ?? path) ? beforeWhole : undefined;
  // What is parsed: the after side the view has, or an added file's patch.
  const afterParsed = afterText ?? (wholeSide === 'after' ? patchWhole : undefined);
  const wholeText = wholeSide === 'after' ? afterParsed : wholeSide === 'before' ? beforeText : undefined;
  // A Git LFS pointer is not the file, and generated files (lockfiles, bundles) have no structure worth parsing.
  const generated = !!wholeSide && (scopeFile?.snapshot.fileKinds?.[path] ?? pathFileKinds(path)).generated.value;
  const whole = !!wholeSide && !generated && !wholeText?.startsWith('version https://git-lfs.github.com/spec/');
  const scopePlan = useMemo(
    () => (scopeFile ? syntaxContentsPlan(scopeFile.snapshot, scopeFile.file, (p) => pathEnabled(codeSettings, p)) : undefined),
    [scopeFile, codeSettings]
  );
  // Most files of a large PR have only their patch here. Once the diff is near the view, its contents load in the
  // background for its scopes, ahead of the PR's prefetch (lib/use-syntax-contents.ts): the after side, as a gap
  // reveal reads it, and both sides for hunks that only delete. Contents already cached are not read again.
  const structureRead = useSyntaxContents(
    sectionRef,
    readStructure &&
      !lost &&
      scopePlan &&
      active &&
      (wholeSide ? wholeText === undefined : expandable && !!gaps && (scopePlan.both ? !contents : !afterSide))
      ? scopeFile
      : undefined
  );
  useEffect(() => {
    if (pinnedTopicLost(request, partial, { structure: structureRead.state === 'failed' })) setLostKey(fileKey);
  }, [structureRead.state, fileKey]);
  const parseable = structure && active && (whole ? !!baseHunks : expandable && !!gaps);
  // Files on screen parse first, then files near the view, then the rest (lib/syntax-parse-queue.ts).
  const tier = useRef<SyntaxPriority>('near');
  const definitions = useSyntaxDefinitions({
    key: fileKey,
    url: request?.url ?? '',
    path,
    previousPath,
    after: afterParsed,
    before: beforeText,
    enabled: parseable && (whole || afterMatches === true),
    priority: tier,
  });
  // Formatting-only, comment-only and import-only changes (#396): compared in the worker once the after side agrees with
  // the hunks, while the reader hides any. Added and deleted files have no other side to compare.
  // Compared whatever the switches: each switch's count and the file's Hidden list say what a switch would hide.
  const filterKey = switchesSignature(noiseFilter);
  const importsRequest = useMemo(() => {
    const groups = status === 'modified' ? patchHunks(patch) : undefined;
    return groups && { path, patch: groups, before: partial ? beforeAll : undefined };
  }, [status, patch, path, partial, beforeAll]);
  // Moved and renamed symbols (#398): the PR's moves land for every view of the file revision at once.
  const fileMoves = useFileMoves(fileKey, structure || pathEnabled(codeSettings, previousPath ?? path));
  const noise = useSemanticNoise({
    fileKey,
    url: request?.url ?? '',
    path,
    after: afterText,
    hunks: baseHunks,
    enabled: structure && active && !wholeSide && afterMatches === true,
    priority: tier,
    whole: !partial,
    // Imports read the patch as GitHub groups it, whatever this view's context; a topic's few hunks also need the old
    // side, and until it is read (or when it is not text) they are compared without imports.
    imports: importsRequest,
    // Blocks whose only change is a proven rename fold under Renamed names (lib/rename-sites.ts).
    renames: fileMoves?.renames,
  });
  // Where the file is matters only while a side of it, or its comparison, waits: then it is watched, and a move
  // raises it.
  useViewTier(sectionRef, parseable && (!!definitions.parsing || !!definitions.beforeParsing || noise.pending), tier, (place) => {
    raiseDefinitions(`${fileKey}:after`, place);
    raiseDefinitions(`${fileKey}:before`, place);
    if (noise.key) raiseNoise(noise.key, place);
  });
  // Moved code the file's Hidden list showed stays undimmed for the session, though the diff unmounts.
  const movedShown = useSyncExternalStore(onKeptNoise, () => !!keptDiff(revealKey)?.moves);
  const moves = useMemo(
    (): DiffMoves | undefined =>
      fileMoves?.marks.length
        ? {
            marks: fileMoves.marks,
            dim: noiseFilter.moves && !movedShown,
            show: () => keepDiff(revealKey, { moves: true }),
          }
        : undefined,
    [fileMoves, noiseFilter.moves, movedShown, revealKey]
  );
  // A lockfile's dependency summary, read from its patch (lib/dependency-summary.ts): its lines fold under the summary
  // as `dependency` blocks, in place of the syntax comparison's, and the lines that matter for security stay code.
  const dependencies = useMemo(() => (status === 'modified' && dependencyFormat(path) ? dependencySummary(path, patch) : undefined), [status, path, patch]);
  const lockBlocks = useMemo(() => (dependencies ? dependencyBlocks(path, patch, dependencies) : undefined), [dependencies, path, patch]);
  const lockKinds = useMemo(() => (lockBlocks ? new Map<string, QuietClass>(lockBlocks.map((block) => [blockKey(block), block])) : undefined), [lockBlocks]);
  const noiseBlocks = lockBlocks ?? noise.blocks;
  const noiseKinds = lockKinds ?? noise.kinds;
  // What the reader opened stays open for the session, though the file's diff unmounts as it scrolls away.
  // Read live from the session's store: the PR's Hidden list can open a block of a file before or while it shows.
  const noiseShown = useSyncExternalStore(onKeptNoise, () => keptDiff(revealKey)?.noise ?? NO_SHOWN_NOISE);
  // Changed lines the reader hides and has not opened: the outline leaves them out.
  const quietLines = useMemo(() => (noiseBlocks ? quietNoiseLines(noiseBlocks, noiseFilter, noiseShown) : undefined), [noiseBlocks, filterKey, noiseShown]);
  const diffNoise = useMemo((): DiffNoise | undefined => {
    const file = noiseBlocks ? fileNoise(noiseBlocks, noiseFilter) : undefined;
    return {
      kinds: noiseKinds,
      blocks: noiseBlocks,
      filter: noiseFilter,
      shown: noiseShown,
      show: (keys, anchor = true) => {
        if (anchor && sectionRef.current) keepDiffLineInView(sectionRef.current);
        showNoiseBlocks(revealKey, keys);
      },
      file,
      fileHidden: !!file?.all && !noiseBlocks?.some((block) => noiseShown.has(blockKey(block))),
    };
  }, [noiseKinds, noiseBlocks, filterKey, noiseShown, revealKey]);
  // An added file has no old side, so every symbol in it is added; a deleted file has no new side, so every symbol in
  // it is removed.
  const fileDefinitions = useMemo(
    () =>
      whole && wholeSide === 'after'
        ? { after: definitions.after, before: definitions.after && NO_DEFINITIONS }
        : whole && wholeSide === 'before'
          ? { after: definitions.before && NO_DEFINITIONS, before: definitions.before }
          : { after: definitions.after, before: definitions.before },
    [whole, wholeSide, definitions.after, definitions.before]
  );
  // What the file defines, for names in any diff of it to read (lib/diff-outlines.ts): the PR's own file at its head,
  // not a commit's or a stack's combined view.
  // A worktree's file is keyed by the bytes its request pins (lib/diff-outlines.ts): with none, its freshness is not
  // known, so it publishes nothing.
  useEffect(() => {
    if (!request || request.comparison || request.stackComparison) return;
    const worktree = isWorktreeUrl(request.url);
    if (worktree && !request.expectedBlobSha) return;
    publishDiffOutline(
      request.url,
      path,
      request.headSha,
      {
        after: fileDefinitions.after,
        afterText: afterParsed,
        before: beforeText === undefined ? undefined : fileDefinitions.before,
        beforeText,
      },
      worktree ? request.expectedBlobSha : undefined
    );
  }, [request?.url, request?.headSha, request?.comparison, request?.stackComparison, request?.expectedBlobSha, path, fileDefinitions, afterParsed, beforeText]);
  // Public API changes (#397, lib/public-api.ts), for the file's header: from both parsed sides when the view has them,
  // else from the patch, marked partial, once nothing more is on its way. A topic shows only some hunks, and a stack's
  // combined view or a commit's is not the PR's file: they show none here (an explanation saves its own).
  const notThePrFile = !request || !!request.comparison || !!request.stackComparison;
  const publicApi = useMemo((): PublicApiFile | undefined => {
    if (partial || notThePrFile || !publicApiLanguage(path)) return undefined;
    if (!structure) return publicApiFromPatch(path, status ?? 'modified', patch);
    const apiStatus = status ?? 'modified';
    const before = beforeText !== undefined && fileDefinitions.before ? { text: beforeText, definitions: fileDefinitions.before } : undefined;
    const after = afterParsed !== undefined && fileDefinitions.after ? { text: afterParsed, definitions: fileDefinitions.after } : undefined;
    const whole = publicApiFromOutlines(path, apiStatus, before, after);
    if (whole) return whole;
    if (definitions.parsing || definitions.beforeParsing || structureRead.state === 'loading') return undefined;
    return publicApiFromPatch(path, apiStatus, patch);
  }, [partial, notThePrFile, path, structure, status, patch, beforeText, afterParsed, fileDefinitions, definitions.parsing, definitions.beforeParsing, structureRead.state]);
  const [gapReveals, setGapReveals] = useState<{ key: string; value: GapReveals }>();
  // What the reader revealed: chevrons, Show all, Show whole function, crumbs.
  const userReveals = gapReveals?.key === revealKey ? gapReveals.value : (seed?.reveals ?? NO_REVEALS);
  const setReveals = (value: GapReveals) => {
    keepDiff(revealKey, { reveals: value });
    setGapReveals({ key: revealKey, value });
  };
  // Show scope (lib/show-scope.ts): a short definition around a change shows whole. The plan is made once per file
  // revision from what the diff shows before any reveal, so revealing lines never changes it; it is kept apart from
  // the reader's reveals, so a hunk, or the setting, can collapse it back to plain context.
  const scopeOn = codeSettings.enabled && codeSettings.showScope;
  const planned = useMemo(
    () =>
      // The old side names hunks that only delete: the plan waits for it, which lands right after the after side.
      scopeOn && definitions.after && !definitions.beforeParsing && hunks && gaps && lines
        ? showScopePlan(revealedParts(hunks, gaps, NO_REVEALS, lines), gaps, definitions)
        : undefined,
    [scopeOn, definitions.after, definitions.before, definitions.beforeParsing, hunks, gaps, lines]
  );
  const [adopted, setAdopted] = useState<{ key: string; value: readonly ShownScope[]; signature?: string }>();
  const [collapsed, setCollapsed] = useState<{ key: string; value: ReadonlySet<string> }>();
  // A plan adopted by an earlier mount shows from the first render: nothing moves as the file parses again.
  const adoptedPlan = adopted?.key === revealKey ? adopted.value : seed?.adopted;
  const adoptedSignature = adopted?.key === revealKey ? adopted.signature : seed?.adoptedSignature;
  // A focused section's gaps over changes it leaves out decide what its plan can show (#563): when they, or the parsed
  // structure, change, the plan is made again. Changes, and topics without such gaps, keep their first plan.
  const planSignature = useMemo(() => scopePlanSignature(gaps, definitions), [gaps, definitions.after, definitions.before]);
  // Once the file is parsed, its short definitions show whole, keeping the line at the top of the view in place.
  useEffect(() => {
    const byHand = !!(collapsed?.key === revealKey ? collapsed.value : seed?.collapsed)?.size;
    const next = nextScopePlan(
      adoptedPlan ? { value: adoptedPlan, signature: adoptedSignature } : undefined,
      planned,
      planSignature,
      byHand
    );
    if (!next) return;
    if (next.value !== adoptedPlan && next.value.length) {
      // A topic shows lines outside what it saved once both sides say they are unchanged.
      if (partial) readAfter();
      if (sectionRef.current) keepDiffLineInView(sectionRef.current);
    }
    keepDiff(revealKey, { adopted: next.value, adoptedSignature: next.signature });
    setAdopted({ key: revealKey, value: next.value, signature: next.signature });
  }, [planned, planSignature]);
  // Lines kept from an earlier mount show from the side they were read from, which this mount may not have yet.
  useEffect(() => {
    if (seed?.reveals || seed?.pins || seed?.adopted?.length) readAfter();
  }, [revealKey]);
  const collapsedKeys = collapsed?.key === revealKey ? collapsed.value : (seed?.collapsed ?? NO_KEYS);
  const shownScopesPlan = useMemo(
    () => (scopeOn && adoptedPlan ? adoptedPlan.filter((scope) => !collapsedKeys.has(scope.key)) : NO_SHOWN),
    [scopeOn, adoptedPlan, collapsedKeys]
  );
  const reveals = useMemo(() => {
    let next = userReveals;
    if (gaps) for (const scope of shownScopesPlan) for (const [start, end] of scope.spans) next = revealSpan(next, gaps, start, end);
    return next;
  }, [userReveals, shownScopesPlan, gaps]);
  const parts = useMemo(
    (): GapPart[] | undefined =>
      hunks &&
      (gaps
        ? revealedParts(hunks, gaps, reveals, lines)
        : hunks.map((hunk, index) => ({ kind: 'hunk' as const, key: `h${index}`, hunk }))),
    [hunks, gaps, reveals, lines]
  );
  const shown = useMemo(() => (parts ? shownLines(parts) : undefined), [parts]);
  const scopes = useMemo(() => {
    if (!parts || !shown || !fileDefinitions.after) return undefined;
    // An added or deleted file is one hunk with no gaps: its header names the file, or a definition around it all.
    const all = hunkScopes(parts, gaps ?? (whole ? [] : undefined), fileDefinitions, shown.after);
    if (!shownScopesPlan.length) return all;
    // A hunk whose definition, or one around it, shows whole by the rule can collapse it back.
    for (const [key, scope] of all) {
      const auto = [...scope.chain]
        .reverse()
        .map((crumb) => shownScopesPlan.find((s) => s.definition.start === crumb.definition.start && s.definition.end === crumb.definition.end))
        .find((match) => match !== undefined);
      if (auto) all.set(key, { ...scope, shown: { key: auto.key, definition: auto.definition } });
    }
    return all;
  }, [parts, gaps, whole, fileDefinitions, shown, shownScopesPlan]);
  // Each definition shown whole by the rule has a rail beside its line numbers (ChangesDiff).
  const rails = useMemo(
    (): readonly ScopeRail[] =>
      shownScopesPlan.map(({ definition }) => ({ start: definition.start, end: definition.end, signatureEnd: definition.signatureEnd })),
    [shownScopesPlan]
  );
  const collapseScope = (key: string) => {
    if (sectionRef.current) keepDiffLineInView(sectionRef.current);
    const value = new Set([...collapsedKeys, key]);
    keepDiff(revealKey, { collapsed: value });
    setCollapsed({ key: revealKey, value });
  };
  // Until the definitions arrive, each hunk's location is its patch header's text, as GitHub shows it, or the file.
  const structurePending =
    structureRead.state === 'loading' || (structureRead.state === 'idle' && !!definitions.parsing);
  const provisional = useMemo(
    () =>
      !scopes && parts && gaps && scopePlan && expandable && afterMatches !== false
        ? provisionalScopes(parts, patch)
        : undefined,
    [scopes, parts, gaps, scopePlan, expandable, afterMatches, patch]
  );
  const shownScopes: ReadonlyMap<string, HunkScope> | undefined = scopes ?? provisional;
  useEffect(() => {
    if (scopes) traceStructure(fileKey, { shown: performance.now() });
  }, [!!scopes, fileKey]);
  // The symbols the hunks change (#394), for the file's outline, once the file is parsed; a quiet bar until then
  // (lib/outline-listing.ts): it waits for an old side on its way, as it parses right behind the after side.
  const listed = useMemo(
    () => outlineListing(baseHunks, fileDefinitions, { beforeParsing: definitions.beforeParsing, quietLines, marks: moves?.marks }),
    [baseHunks, fileDefinitions, definitions.beforeParsing, quietLines, moves]
  );
  const symbols = listed?.symbols;
  // Each listed entry's changed lines, for the ticks the reader earns by scrolling through it (lib/symbol-auto-view.ts):
  // the same lines the outline counts, quiet ones left out; the top level's wherever in the file they are.
  const symbolLines = useMemo(() => {
    if (!listed?.lines) return undefined;
    const lines = new Map(listed.lines);
    if (listed.top) lines.set(TOP_LEVEL_ID, listed.top.lines);
    return lines;
  }, [listed]);
  // The lines of items that changed since the reader viewed them in an earlier revision (lib/symbol-carry.ts): their
  // hunks' headers say so, in Changes and in Explanation topics alike.
  const carry = useCarry();
  // A tick ends an item's Changed: this renders again on ticks.
  useFileProgress();
  const changedLines = useMemo(() => {
    const out = new Set<string>();
    for (const symbol of symbols ?? []) if (isUpdated(fileKey, symbol.id)) for (const line of symbolLines?.get(symbol.id) ?? []) out.add(line);
    return out.size ? out : undefined;
  }, [symbols, symbolLines, fileKey, carry, progressVersion()]);
  // The lines themselves (lib/since-viewed.ts): what changed between the commit the reader viewed and this one. A
  // deleted file has no lines to mark.
  // "Changes since your review" (lib/since-review.ts): where the surface shows them, the file's comparison from the
  // review baseline to this head replaces the since-viewed lines, so both surfaces mark and fold the same changes.
  useSinceReviewStore();
  const reviewMode = useContext(SinceReviewDiffContext);
  const reviewFile =
    reviewMode && request && !request.comparison && !request.stackComparison && !isWorktreeUrl(request.url) && status !== 'deleted'
      ? interdiffFileAt(request.url, request.headSha, request.path, previousPath)
      : undefined;
  // A reformat pushed after the review folds too (lib/since-review-noise.ts): the comparison's blocks are classified as
  // the PR diff's are, from the same head text, under the same switches and safety rules. Keyed by the baseline, since
  // the same head compared with another baseline has other old lines.
  const reviewPair = reviewFile && request ? registeredComparison(request.url, request.headSha) : undefined;
  const reviewFrom = reviewPair?.from;
  const reviewHunks = useMemo(() => (reviewFile?.hunks.length ? interdiffGapHunks(reviewFile.hunks) : undefined), [reviewFile]);
  const reviewNoise = useSemanticNoise({
    fileKey: `${fileKey}:since-review:${reviewFrom ?? ''}:${reviewPair?.baseSha ?? ''}`,
    url: request?.url ?? '',
    path,
    after: afterText,
    hunks: reviewHunks,
    enabled: structure && active && !wholeSide && afterMatches === true && !!reviewFrom && noiseFilterOn(noiseFilter),
    priority: tier,
    whole: false,
  });
  // Since-viewed lines are read only where the comparison since the review does not replace them.
  const sinceRead = useSinceViewed({ fileKey, request, enabled: sinceViewed && active && status !== 'deleted' && !lost && reviewFile === undefined });
  // What lies outside the diff is judged against all of the PR file's hunks: a topic shows some of them, from the PR's
  // patch when it is loaded; without it, nothing is called outside.
  const prPatch =
    partial && request && reviewFile
      ? (() => {
          const snapshot = inspectionData.peekChanges(request);
          return snapshot?.metadata.headSha === request.headSha && snapshot.metadata.baseSha === request.baseSha
            ? snapshot.files.find((file) => file.path === request.path)?.patch
            : undefined;
        })()
      : undefined;
  const sinceReview = useMemo((): SinceReviewFile | undefined => {
    if (!reviewMode || reviewFile === undefined) return undefined;
    const hunks = reviewFile?.hunks ?? [];
    const ranges = partial
      ? prPatch === undefined
        ? undefined
        : patchRanges(prPatch)
      : (baseHunks ?? []).map((hunk): [number, number] => [hunk.newStart, hunk.newStart + Math.max(hunk.rows.filter((row) => row.type !== '-').length, 1) - 1]);
    const quiet = reviewHunks && reviewNoise.blocks ? quietSince(reviewHunks, reviewNoise.kinds, noiseFilter) : undefined;
    return {
      hunks,
      lines: quiet?.lines ?? reviewFile?.lines ?? UNCHANGED_SINCE,
      ...(quiet ? { quiet: quiet.quiet } : {}),
      fold: reviewMode.fold,
      outside: outsideOfFile(hunks, ranges),
    };
  }, [reviewMode, reviewFile, partial, prPatch, baseHunks, reviewHunks, reviewNoise.blocks, reviewNoise.kinds, filterKey]);
  // Only where the contents agree with the patch: the lines are numbered by the contents, the rows by the patch.
  const since = afterMatches === false ? undefined : (sinceReview?.lines ?? sinceRead);
  // Symbols whose every change is hidden, for the outline's quiet note: definitions only.
  const quietSymbols = useMemo(() => {
    if (!listed || !quietLines || !fileDefinitions.after || !baseHunks) return 0;
    return Math.max(0, (changedSymbols(baseHunks, fileDefinitions)?.length ?? 0) - listed.own.length);
  }, [listed, quietLines, fileDefinitions, baseHunks]);
  // An added or deleted file's bar waits from the first render, as its patch parses, so nothing moves when it lands.
  const outlinePending =
    !symbols &&
    ((!!provisional && structurePending) ||
      (!!scopes && !!definitions.beforeParsing) ||
      (whole && parseable && (wholeText === undefined ? structureRead.state === 'loading' : !!(definitions.parsing || definitions.beforeParsing))));
  // "Loading structure…" shows only once a file has waited a moment: one whose structure lands sooner never flickers.
  const loadingShown = useDelayedFlag(structurePending && !!provisional && !scopes, STRUCTURE_NOTE_DELAY_MS);
  // A pinned hunk header names the definitions around the line the reader is at (ChangesDiff).
  const scopeAt = useMemo(
    () =>
      scopes ? (point: LinePoint): readonly SyntaxDefinition[] | undefined => chainAt(fileDefinitions, point) : undefined,
    [scopes, fileDefinitions]
  );
  const scopeNote: ReactNode = scopes || lost ? undefined : structureRead.state === 'failed' ? (
    <span className="diff-gap-structure" data-structure="failed">
      <span className="diff-gap-message">Couldn’t load structure.</span>
      <button type="button" className="diff-context-button diff-gap-text" onClick={structureRead.retry}>
        Try again
      </button>
    </span>
  ) : loadingShown ? (
    <span className="diff-gap-structure" data-structure="loading">
      <LoadingIndicator announce={false}>Loading structure…</LoadingIndicator>
    </span>
  ) : undefined;
  /**
   * Reveals a definition's lines. Returns whether a read the reveal waits on is still going: a topic shows lines
   * outside what it saved only once that read is in (ChangesDiff's jump waits for it before it scrolls).
   */
  const showDefinition = (plan: DefinitionReveal): (() => boolean) | undefined => {
    if (!gaps || !hunks) return;
    // A topic shows lines outside what it saved once both sides say they are unchanged.
    if (partial) readAfter();
    const key = fileKey;
    const waiting = () => reading.current?.key === key && !reading.current.ended;
    if (plan.kind === 'whole') {
      setReveals(revealSpan(userReveals, gaps, plan.start, plan.end));
      return waiting;
    }
    const next = pinLines(hunks, gaps, userReveals, plan.start, plan.end);
    if (next.pin) {
      const value = [...pins, next.pin];
      keepDiff(revealKey, { pins: value });
      setPinned({ key: revealKey, value });
    }
    setReveals(next.reveals);
    return waiting;
  };
  const lineCount = useMemo(
    () =>
      Math.max(
        after?.length ?? 0,
        ...(baseHunks ?? []).map((hunk) => Math.max(hunk.oldStart, hunk.newStart) + hunk.rows.length)
      ),
    [after, baseHunks]
  );
  const stale = !!after && afterMatches === false;
  const staleTarget = useMemo(
    (): StaleTarget | undefined =>
      request && stale ? { request, fileKey, both: partial || !!contents, pinned: partial } : undefined,
    [request, stale, fileKey, partial, !!contents]
  );
  useEffect(() => {
    if (staleTarget && !attempt) staleDiffRefresh.report(staleTarget);
  }, [staleTarget, attempt]);
  // Still stale once the refresh and the read after it are done: the contents and the patch disagree at this
  // revision. The diagnostics export keeps where, and how the two end their lines.
  const mismatched = staleStatus(stale, !!request, attempt) === 'mismatch';
  useEffect(() => {
    if (!mismatched || !request || !attemptKey || !after || !baseHunks || afterText === undefined) return;
    const patch = patchLineEndings(baseHunks),
      file = lineEndings(afterText);
    staleDiffRefresh.mismatch(attemptKey, {
      url: request.url,
      path: request.path,
      headSha: request.headSha,
      line: firstMismatch(baseHunks, after),
      patch,
      file,
      lineEndingsDiffer:
        (patch.endings !== 'none' && file.endings !== 'none' && patch.endings !== file.endings) ||
        patch.bom !== file.bom ||
        (!patch.finalNewline && file.finalNewline),
    });
  }, [mismatched, attemptKey]);
  const contentsStatus = staleStatus(stale, !!request, attempt);
  const gapStatus: GapStatus = lost
    ? { kind: 'idle' }
    : contentsStatus
    ? { kind: contentsStatus }
    : currentAfter?.error
        ? { kind: 'error', message: `Could not load more lines. ${currentAfter.error}` }
        : afterSide && afterSide.kind !== 'text'
          ? { kind: 'error', message: 'More lines are not available for this file.' }
          : currentAfter && !currentAfter.error && !ready
            ? { kind: 'loading' }
            : { kind: 'idle' };
  // A gap the view has every line of reveals at once; others wait for the after side.
  const covered = (gap: DiffGap) => {
    const size = gapSize(gap);
    return !!lines && size !== undefined && knownLines(lines, gap.newStart, size);
  };
  // Without a revision to read (a local review), a topic's gap reveals the saved lines next to its hunks.
  const nextToHunk = (gap: DiffGap) => {
    const size = gapSize(gap);
    return (
      !!lines &&
      ((gap.index > 0 && lines[gap.newStart - 1] !== undefined) ||
        (size !== undefined && gap.index < (hunks?.length ?? 0) && lines[gap.newStart + size - 2] !== undefined))
    );
  };
  const canReveal = (gap: DiffGap) =>
    gap.opaque ? !!(gap.revealDown || gap.revealUp) : (!!request && !lost) || nextToHunk(gap);
  /** A gap bar's Retry, or after a refresh that did not help, the reader's own Refresh. */
  const retry = () => {
    if (mismatched && staleTarget) staleDiffRefresh.retry(staleTarget);
    else readAfter(true);
  };
  const revealLines = (gap: DiffGap, direction: GapDirection) => {
    if (!hunks || !canReveal(gap)) return;
    // Built on this mount's own reveals, so two reveals before a render both count.
    const key = revealKey,
      count = hunks.length;
    setGapReveals((previous) => {
      const value = revealGap(previous?.key === key ? previous.value : (seed?.reveals ?? NO_REVEALS), gap, count, direction);
      keepDiff(key, { reveals: value });
      return { key, value };
    });
    if (!covered(gap)) readAfter();
  };
  return {
    parts,
    gaps,
    hunks,
    shown,
    scopes: shownScopes,
    // An added or deleted file's one hunk header shows from the first render, naming the file until its patch is
    // parsed, so nothing below it moves when its breadcrumb arrives.
    structure: !!shownScopes || (whole && parseable && wholeText !== undefined),
    scopeNote,
    scopeAt,
    showDefinition,
    rails,
    collapseScope,
    symbols,
    symbolLines,
    changedLines,
    since,
    sinceReview: afterMatches === false ? undefined : sinceReview,
    quietSymbols,
    outlinePending,
    noise: diffNoise,
    dependencies,
    moves,
    publicApi,
    gapStatus,
    revealLines,
    canReveal,
    readAfter,
    retry,
    lineCount,
    afterSide,
  };
}

/** How long a file's structure may take before its hunk headers say "Loading structure…". */
const STRUCTURE_NOTE_DELAY_MS = 150;
/** True once `on` has held for `ms`; false again as soon as it does not. */
function useDelayedFlag(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!on) {
      setHeld(false);
      return;
    }
    const timer = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && held;
}

/** How many lines of a gap that holds other changes agree on both sides, from its top and from its bottom. */
function agreeing(
  before: readonly string[],
  after: readonly string[],
  gap: DiffGap,
  size: number,
  belowOffset: number | undefined
): { revealDown: number; revealUp: number } {
  let revealDown = 0,
    revealUp = 0;
  while (revealDown < size && before[gap.newStart + revealDown + gap.oldOffset - 1] === after[gap.newStart + revealDown - 1])
    revealDown++;
  const last = gap.newStart + size - 1;
  if (belowOffset !== undefined)
    while (revealUp < size - revealDown && before[last - revealUp + belowOffset - 1] === after[last - revealUp - 1]) revealUp++;
  return { revealDown, revealUp };
}

/** Whether a gap's lines are the same on both sides, so revealing it from the after side shows no change. */
function unchanged(before: readonly string[], after: readonly string[], gap: DiffGap, size: number): boolean {
  const last = gap.newStart + size - 1;
  // Below the last hunk, the old file must end where the new one does, less the hunks' difference.
  if (gap.newEnd === after.length && before.length !== after.length + gap.oldOffset) return false;
  for (let line = gap.newStart; line <= last; line++) if (before[line + gap.oldOffset - 1] !== after[line - 1]) return false;
  return true;
}

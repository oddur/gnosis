import { LoadingState, LoadingIndicator } from './LoadingState';
import { DIFF_HIGHLIGHTER } from '../lib/diff-highlighter';
import { stackFileProgressKey, stackFileSourcePath, stackFileDiscussions } from '../lib/stack-changes';
import { GitHubReviewThread } from './GitHubReviewThread';
import { SearchableSelect } from './SearchableSelect';
import { isMarkdownFile, type MarkdownReview, type MarkdownLocation } from '../lib/markdown-review';
import { useMarkdownView } from '../lib/use-markdown-view';
import { peekMarkdownReview, prepareMarkdownReview } from '../lib/markdown-review-cache';
import { MarkdownReviewPreview } from './MarkdownReviewPreview';
import { SchemaDiffCards } from './SchemaDiffCards';
import { isMigrationPath, type SchemaReportRequest } from '../lib/schema-diff';
import { readSchemaWithModel, retrySchemaReport, useSchemaReport, useSchemaView } from '../lib/schema-report-cache';
import { CommitBadge } from './EntityBadge';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties } from 'react';
import { File } from '@pierre/diffs/react';
import { parseDiffFromFile, type DiffFileInput, type FileDiffMetadata, type FileDiffOptions, type SelectedLineRange } from '@pierre/diffs';
import { Bot, ChevronDown, ChevronRight, MessageSquare, MessageSquareCode, ExternalLink } from 'lucide-react';
import { selectionFitsLines, suggestionRangeProblem, type SuggestionSource } from '../lib/suggestions';
import { rememberedChatContextBudget, rememberedChatModel } from '../lib/chat-preferences';
import { useChatProviderProblem } from '../lib/use-chat-available';
import { CHAT_OFFER_WAIT_MS, draftSuggestion, offerSuggestion, takeChatSuggestion, useChatSuggestionOffer, useSuggestionKey } from '../lib/use-suggestion-draft';
import { suggestionDraftProblem } from '../lib/chat-context';
import type { SelectionSuggest } from './ReviewSelectionActions';
import type { SelectionPlace } from '../lib/selection-suggest';
import { useCommandScope } from '../lib/command-center';
import { toast } from './ui/toast';
import { parsePatchValidLines } from '../lib/diff-lines';
import { inspectionFileRequest, inspectionFiles as fileCache, previewFor } from '../lib/inspection-cache';
import {
  isUnchangedMove,
  fileRevisionKey,
  type PrChanges,
  type PrChangeFile,
  type PrFileContents,
  type PrFileSide,
} from '../lib/pr-changes';
import { useFileProgress } from '../lib/file-view-progress';
import { useDiffAppearance } from '../lib/use-diff-appearance';
import { useDiffLayout } from '../lib/use-diff-layout';
import { diffContextLines, syntaxTokensOption } from '../lib/review-diff';
import { useNoiseFilter } from '../lib/use-semantic-noise';
import { quietHeader } from '../lib/quiet-changes-header';
import { gapContaining, hunksFromDiff, shownSelection } from '../lib/diff-gaps';
import { ChangesDiff, DIFF_SCROLLER } from './ChangesDiff';
import { useDiffFileModel } from './useDiffFileModel';
import { beginJump, isNewestJump, jumpEnds, jumpTakesOff, usePendingSymbolJump } from '../lib/tree-symbol-sync';
import { HIDDEN_LINE_LOOK_MS, JUMP_CEILING_MS, firstShownLine, lineInView, lookForLine, readerScrolls, type LineLook, type LineRead } from '../lib/jump-retry';
import { releaseHeld, useHeldOpen } from '../lib/symbol-file-sync';
import { setLineSelection } from '../lib/review-comment';
import { applyCodeIntelligence } from '../lib/use-syntax-contents';
import { codeIntelligenceSettings } from '../lib/code-intelligence';
import { diffThemeName } from '../lib/diff-worker-pool';
import { applyCodePalette } from '../lib/diff-code-palette';
import { keepInPlace } from '../lib/diff-layout';
import { diffLayoutPendingAbove } from '../lib/diff-heights';
import { noteLayout } from '../lib/test-settled';
import type { Preferences } from '../lib/types';
import type { usePrDiscussions } from '../lib/use-pr-discussions';
import type { ReviewImageSide } from '../lib/review-images';
import { briefCode, briefPin, type AgentBriefLocation } from '../lib/agent-brief';
import type { ReviewSubject } from '../lib/workbench';
import { useChangesComments } from './useChangesComments';
import { ExplainedChangesContext } from '../lib/explained-changes';
import { HunkTagsContext } from '../lib/hunk-tags-changes';
import { ruleHunkTag, type DiffHunkTags, type HunkTag } from '../lib/hunk-tags';
import type { FileCategory } from '../lib/file-categories';
import { SymbolNotesContext } from '../lib/symbol-notes-changes';
import { DiffFileHeader } from './DiffFileHeader';
import { foldFiles, newJump, setOpenViewed, unfoldFile, useFold } from '../lib/changes-folds';
import { ViewedEndNotice, ViewedNextButton, type ViewedEnd } from './ViewedNextButton';
import { LfsDownload } from './LfsDownload';
import { ReviewImageDiff } from './ReviewImageDiff';
import { ReviewSelectionActions } from './ReviewSelectionActions';
import { DiffSymbolLinkContext, DiffSymbolLinks, type DiffSymbolScope } from './DiffSymbolLinks';
import { SymbolLinkContext } from './SymbolLink';
import { useQuickEdit } from './QuickEdit';
import { isWorktreeUrl } from '../lib/local-url';
import { Button } from './ui/button';
import { EditorLineMenu, OpenInEditorButton } from './OpenInEditor';
import { isBeforeDiffLine } from '../lib/diff-lines';
import { EditorPrContext, firstChangedLine, prRepository, type EditorTarget } from '../lib/open-in-editor';

export interface ChangeFileEntry {
  key: string;
  snapshot: PrChanges;
  file: PrChangeFile;
}
export const changeFileKey = (entry: ChangeFileEntry) =>
  entry.snapshot.stackComparison
    ? stackFileProgressKey(entry.snapshot, entry.file)
    : `${entry.snapshot.comparison ? 'commit:' : ''}${fileRevisionKey(entry.snapshot.url, entry.file.path, entry.snapshot.metadata.baseSha, entry.snapshot.metadata.headSha)}`;
// Electron preserves messages across IPC, but not custom Error types.
const isUnsupportedPreview = (message: string) =>
  /This file is too large to preview|This binary file has no text preview|This file is not UTF-8 text/.test(message);


/**
 * The reader's own scrolls that stop a jump to a source line, heard on the document (PrFileInspection's seek): in a
 * diff's scroller, including a drag of its scrollbar. A click elsewhere starts a jump of its own.
 */
const SOURCE_JUMP_STOPS = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown'] as const;

/** One revision's file preview and discussions. The workspace owns navigation and shared data. */
export function PrFileInspection({
  entry,
  preferences: prefs,
  discussion,
  dockThreads = false,
  onViewedNext,
  filesHidden,
  onAsk,
  onOpenCurrentFile,
  classificationControl,
  classificationTags,
  foldScope,
  jumpId,
  sourceLine,
  sourceEndLine,
  renderFeedbackThread,
  focusThreadId,
  sourceSide = 'after',
  onOpenSource,
  briefSubject,
  onOpenBrief,
  onOpenFeedback,
  autoViewSymbols = false,
  symbolTree = false,
  category,
  tagOnly,
}: {
  entry: ChangeFileEntry;
  /** The file's category with the reader's overrides (lib/file-categories.ts): its code-class rule tag. */
  category?: FileCategory;
  /** Changes' "Show only: <tag>": hunks with another tag fold to one bar. */
  tagOnly?: HunkTag;
  /**
   * The diff is the Changes stream's: the file tree's symbol rows follow the reader here and jump here
   * (lib/tree-symbol-sync.ts). Other views of a file, such as a feedback thread's, leave the tree alone.
   */
  symbolTree?: boolean;
  /** The view whose Collapse viewed files and Collapse test files fold this file (lib/changes-folds.ts). */
  foldScope?: string;
  /** The jump that names `sourceLine`: a new one opens the file again, also to the same line. */
  jumpId?: object;
  sourceLine?: number;
  /** Last line of a jump range; defaults to `sourceLine`. */
  sourceEndLine?: number;
  focusThreadId?: string;
  renderFeedbackThread?: (thread: import('../lib/review-threads').GitHubReviewThread) => ReactNode;
  sourceSide?: 'before' | 'after';
  /** The stack or PR whose agent brief collects comments made here. */
  briefSubject?: ReviewSubject;
  onOpenBrief?: () => void;
  onOpenFeedback?: (url: string, threadId: string) => void;
  /** Settings › Review › "Mark a symbol viewed after you scroll through it" (Beta): the diff ticks what the reader read. */
  autoViewSymbols?: boolean;
  onOpenSource?: (url: string, path: string) => void;
  classificationControl?: ReactNode;
  /** The file's kind tags, such as Test, beside its path and status. */
  classificationTags?: ReactNode;
  preferences: Preferences;
  discussion: ReturnType<typeof usePrDiscussions>;
  dockThreads?: boolean;
  /** Viewed & next: goes on to the next unviewed file; with none after this one, says where it ended. */
  onViewedNext?: () => ViewedEnd | undefined;
  /** Some files of the comparison are hidden by its filters. */
  filesHidden?: boolean;
  onAsk: (text: string) => void;
  onOpenCurrentFile?: (url: string, path: string) => void;
}) {
  const commit = !!onOpenCurrentFile;
  const combined = entry.snapshot.stackComparison;
  // A worktree (Local work): no PR to comment on, suggest to, edit through or open on GitHub.
  const local = isWorktreeUrl(entry.snapshot.url);
  const activeKey = changeFileKey(entry);
  /**
   * What the read contents belong to: the revision and the file's change id. A worktree file (Local work) keeps its
   * revision key when it is edited, so contents read before an edit must not show with the new patch.
   */
  const contentKey = `${activeKey}\u0000${entry.file.changeId}`;
  const progress = useFileProgress();
  const viewed = progress.isFileViewed(activeKey);
  // Jumping to a line must show it, without changing the reviewer's viewed progress.
  const [jumpedOpen, setJumpedOpen] = useState(false);
  const [focusedFile, setFocusedFile] = useState(false);
  // A file its last symbol tick marked Viewed stays open while the reader is on it (lib/symbol-file-sync.ts), and
  // collapses once they move on. A file marked Viewed by hand collapses at once, as always.
  const heldOpen = useHeldOpen(activeKey);
  // Collapse viewed files or Collapse test files folded it (lib/changes-folds.ts): it shows collapsed, as a Viewed
  // file does, and each fold closes it again, also when a jump had opened it.
  const fold = useFold(foldScope, activeKey, viewed);
  useEffect(() => {
    if (fold) setJumpedOpen(false);
  }, [fold]);
  const collapsed = (viewed || fold > 0) && !jumpedOpen && !focusThreadId && !(symbolTree && heldOpen);
  // A Viewed file that shows open is what Collapse viewed files folds; one off screen shows collapsed when it returns.
  const openViewed = viewed && !collapsed;
  useEffect(() => {
    if (!foldScope || !openViewed) return;
    setOpenViewed(foldScope, activeKey, true);
    return () => setOpenViewed(foldScope, activeKey, false);
  }, [foldScope, activeKey, openViewed]);
  // A symbol chosen in the file tree opens a file shown collapsed, as a jump to a line does: its diff takes the jump.
  const symbolJump = usePendingSymbolJump(symbolTree ? activeKey : '');
  useEffect(() => {
    if (!symbolJump || !collapsed) return;
    unfoldFile(foldScope, activeKey);
    setJumpedOpen(true);
  }, [symbolJump, collapsed]);
  const opened = useRef(!collapsed);
  if (!collapsed) opened.current = true;
  const appearance = useDiffAppearance(prefs.diffAppearance);
  const layout = useDiffLayout(prefs.diffLayout);
  const markdown = isMarkdownFile(entry.file.path);
  const [markdownView, changeMarkdownView] = useMarkdownView();
  const [sourceOverride, setSourceOverride] = useState<string>();
  const [sourceLocation, setSourceLocation] = useState<MarkdownLocation>();
  const sourceJump = useRef<MarkdownLocation | undefined>(undefined);
  const previewJump = useRef<MarkdownLocation | undefined>(undefined);
  const sectionRef = useRef<HTMLElement>(null);
  // A held file collapses once its diff has scrolled wholly out of view, keeping what the reader looks at in place.
  useEffect(() => {
    const section = sectionRef.current;
    const scroller = section?.closest<HTMLElement>('.commit-diff-stream');
    if (!symbolTree || !heldOpen || !section || !scroller) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[entries.length - 1].isIntersecting) releaseHeld({ only: activeKey, anchor: true });
      },
      { root: scroller }
    );
    observer.observe(section);
    return () => observer.disconnect();
  }, [symbolTree, heldOpen, activeKey]);
  // Unmounted (scrolled far away, or the view closed): the reader has left it, and it shows collapsed when it returns.
  useEffect(() => () => releaseHeld({ only: activeKey }), [activeKey]);
  const headerRef = useRef<HTMLElement>(null);
  // Where Viewed & next ended on this file: nothing unviewed after it (components/ViewedNextButton.tsx).
  const [viewedEnd, setViewedEnd] = useState<ViewedEnd>();
  const [markdownResult, setMarkdownResult] = useState<{ key: string; file: string; value: MarkdownReview }>();
  const [markdownError, setMarkdownError] = useState<{ key: string; message: string }>();
  const [markdownAttempt, setMarkdownAttempt] = useState(0);
  const [revealedMove, setRevealedMove] = useState<string>();
  const contextLines = diffContextLines(appearance);
  // GitHub's patches carry 3 lines of context. More comes from revealing a gap, from the after side only (#299).
  const previewContext = Math.min(3, contextLines);
  const parseDiffOptions = useMemo(() => ({ context: contextLines }), [contextLines]);
  const [loadedFile, setLoadedFile] = useState<{ key: string; data: PrFileContents }>();
  const [fileError, setFileError] = useState('');
  const [fileAttempt, setFileAttempt] = useState(0);
  const unsupportedFiles = useRef(new Map<string, string>());
  const [range, setRange] = useState<SelectedLineRange | null>(null);
  // Enter comments on the selected lines, when there are any (lib/review-comment.ts).
  useEffect(() => {
    setLineSelection(activeKey, range);
    return () => setLineSelection(activeKey, null);
  }, [activeKey, range]);
  const code = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const currentFile = useRef(activeKey);
  currentFile.current = activeKey;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!markdown) return;
    const section = sectionRef.current;
    const header = section?.querySelector('.changes-file-header');
    if (!section || !header) return;
    // The toolbar mounts later inside the section, so the value stays an inherited property. Take the size from the
    // observer entry and write only when it changes, so a resize neither forces a layout nor restyles the file.
    let written = '';
    const write = (height: number) => {
      const value = `${Math.round(height)}px`;
      if (value === written) return;
      written = value;
      section.style.setProperty('--markdown-header-height', value);
    };
    write(header.getBoundingClientRect().height);
    const observer = new ResizeObserver((entries) => write(entries[entries.length - 1].borderBoxSize[0].blockSize));
    observer.observe(header);
    return () => observer.disconnect();
  }, [markdown]);
  // The same request the structure reads, the tree and the prefetch make (lib/inspection-cache.ts), so all of them
  // find one cached copy: a worktree file's carries its listed content hash, which its cache key includes.
  const request = { ...inspectionFileRequest(entry.snapshot, entry.file), stackComparison: combined?.key };
  // Open in editor (#405 phase 2): the PR's own files, at its head. A combined stack view, a commit or range view (whose
  // lines are not the head's) and deleted files have none.
  const editorRepo = combined || commit || entry.snapshot.comparison || entry.file.status === 'deleted' ? undefined : prRepository(entry.snapshot.url, entry.snapshot.metadata.baseRepo);
  const { headRepo, headSha } = entry.snapshot.metadata;
  const editorPr = useMemo(
    () => (editorRepo ? { prUrl: entry.snapshot.url, repo: editorRepo, headRepo, headSha } : undefined),
    [editorRepo, entry.snapshot.url, headRepo, headSha]
  );
  const editorTarget = editorPr ? (line: number): EditorTarget => ({ ...editorPr, path: entry.file.path, line }) : undefined;
  const preview = useMemo(() => previewFor(activeKey, entry.file, previewContext), [activeKey, entry.file, previewContext]);
  const contents = fileCache.peek(request) ?? (loadedFile?.key === contentKey ? loadedFile.data : undefined);
  const unchangedMove = useMemo(() => isUnchangedMove(entry.file, contents), [entry.file, contents]);
  const compactMove = unchangedMove && revealedMove !== activeKey;
  // Context gaps (#299): gaps come from the patch, and revealed lines from the after side alone. Files without a
  // patch diff both sides here instead, which they have already loaded.
  const wholeDiff = useMemo((): FileDiffMetadata | undefined => {
    if (preview || !contents || unchangedMove) return;
    const { before, after } = contents;
    if (before.kind !== 'text' && after.kind !== 'text') return;
    if ([before.kind, after.kind].some((kind) => kind !== 'text' && kind !== 'absent')) return;
    try {
      return parseDiffFromFile(
        before.kind === 'text' ? { name: entry.file.previousPath ?? entry.file.path, contents: before.content } : null,
        after.kind === 'text' ? { name: entry.file.path, contents: after.content } : null,
        parseDiffOptions,
        true
      );
    } catch {
      return;
    }
  }, [preview, contents, unchangedMove, entry.file.path, entry.file.previousPath, parseDiffOptions]);
  const diffBase = preview ?? wholeDiff;
  const gapHunks = useMemo(() => (diffBase ? hunksFromDiff(diffBase) : undefined), [diffBase]);
  const expandable = entry.file.status !== 'added' && entry.file.status !== 'deleted' && !contents?.lfs;
  // Settings › Appearance › Code intelligence: a language that is off shows as a file without a grammar.
  const codeSettings = useMemo(() => codeIntelligenceSettings(prefs), [prefs.codeIntelligence]);
  const noiseFilter = useNoiseFilter(appearance, entry.snapshot.url);
  useEffect(() => applyCodeIntelligence(codeSettings), [codeSettings]);
  const scopeFile = useMemo(() => ({ key: activeKey, snapshot: entry.snapshot, file: entry.file }), [activeKey, entry.snapshot, entry.file]);
  // Gaps, reveals, scopes and structure loading are shared with Explanation topics (components/useDiffFileModel.tsx).
  const model = useDiffFileModel({
    fileKey: activeKey,
    path: entry.file.path,
    previousPath: entry.file.previousPath,
    patch: entry.file.patch,
    hunks: gapHunks,
    request,
    contents,
    expandable,
    active: !collapsed,
    scopeFile,
    readStructure: !!preview && !unchangedMove,
    codeSettings,
    sectionRef,
    // An added or deleted file's structure comes from its patch; an LFS pointer is not the file.
    status: contents?.lfs ? undefined : entry.file.status,
    noiseFilter,
    sinceViewed: appearance.sinceViewed !== false,
  });
  // Each review item's changed lines, for V to page through a long one before it ticks it (lib/review-paging.ts).
  const pager = useMemo(
    () =>
      symbolTree && model.symbols && model.symbolLines
        ? { fileKey: activeKey, lines: new Map(model.symbols.map((symbol) => [symbol.id, model.symbolLines?.get(symbol.id) ?? []] as const)) }
        : undefined,
    [symbolTree, model.symbols, model.symbolLines, activeKey]
  );
  // The symbols the reader may tick by scrolling through them: the outline's own, each with its changed lines.
  const autoView = useMemo(
    () =>
      autoViewSymbols && model.symbols && model.symbolLines
        ? {
            fileKey: activeKey,
            symbols: model.symbols.map((symbol) => ({ id: symbol.id, lines: model.symbolLines?.get(symbol.id) ?? [] })),
          }
        : undefined,
    [autoViewSymbols, model.symbols, model.symbolLines, activeKey]
  );
  // How much of the file is noise the reader hides (#396), for its header: "90 formatting", or "Formatting only".
  const quiet = model.noise?.file;
  const quietStat = quiet && (quiet.added || quiet.deleted) ? quietHeader(quiet, entry.file.additions, entry.file.deletions) : undefined;
  const { parts, gaps, shown, lineCount } = model;
  const revealLines = model.revealLines;
  const wantsPreview = !compactMove && markdown && markdownView.mode === 'preview' && sourceOverride !== activeKey;
  const markdownFile = contentKey + (contents?.lfs ? ':lfs' : '');
  const markdownKey = markdownFile + ':' + markdownView.diffStyle;
  // While another edit style renders, the file's last rendering stays in place rather than a loading line.
  const renderedMarkdown =
    peekMarkdownReview(markdownKey) ??
    (markdownResult?.file === markdownFile ? markdownResult.value : undefined);
  const showingPreview = wantsPreview && !!renderedMarkdown;
  // A Postgres migration (lib/schema-diff.ts): Diff | Schema, with the same cards as the Explanation's.
  const migration = isMigrationPath(entry.file.path) && !compactMove;
  const [schemaView, setSchemaView] = useSchemaView();
  const [schemaAttempt, setSchemaAttempt] = useState(0);
  const schemaRequest = useMemo<SchemaReportRequest | undefined>(
    () =>
      migration
        ? {
            url: entry.snapshot.url,
            baseRepo: entry.snapshot.metadata.baseRepo,
            headRepo: entry.snapshot.metadata.headRepo,
            baseSha: entry.snapshot.comparisonBase,
            headSha: entry.snapshot.metadata.headSha,
            files: entry.snapshot.files
              .filter((file) => isMigrationPath(file.path))
              .map((file) => ({ path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}), status: file.status })),
          }
        : undefined,
    [migration, entry.snapshot]
  );
  const schemaState = useSchemaReport(migration && !collapsed ? schemaRequest : undefined, schemaAttempt);
  const schemaReport =
    schemaState?.status === 'ready' ? schemaState.report.files.find((file) => file.path === entry.file.path) : undefined;
  // Another or an unclear dialect: the raw diff stays, under one quiet line.
  const schemaUnsupported = schemaReport?.unsupported;
  const wantsSchema = migration && !schemaUnsupported && schemaView === 'schema' && sourceOverride !== activeKey;
  const showingSchema = wantsSchema && !!schemaReport;
  function chooseSchemaMode(mode: 'diff' | 'schema') {
    setSourceOverride(undefined);
    setRange(null);
    setSchemaView(mode);
  }
  const [lfsDownload, setLfsDownload] = useState<{ key: string; busy: boolean; error?: string }>();
  const lfsSides = contents ? [contents.before, contents.after].filter((side) => side.kind === 'lfs') : [];
  async function downloadLfs() {
    if (lfsDownload?.key === activeKey && lfsDownload.busy) return;
    setLfsDownload({ key: activeKey, busy: true });
    try {
      const data = await fileCache.read({ ...request, downloadLfs: true });
      if (alive.current && currentFile.current === activeKey) setLoadedFile({ key: contentKey, data });
      if (alive.current)
        setLfsDownload((previous) => (previous?.key === activeKey ? { key: activeKey, busy: false } : previous));
    } catch (e) {
      if (alive.current)
        setLfsDownload((previous) =>
          previous?.key === activeKey
            ? { key: activeKey, busy: false, error: e instanceof Error ? e.message : String(e) }
            : previous
        );
    }
  }
  useEffect(() => {
    if (collapsed) return;
    let cancelled = false;
    // A prepared comparison can open entirely from cache, skipping the read below.
    // Retain its mounted files just like a cold read, even if the shared cache evicts them.
    setLoadedFile((previous) => {
      if (commit && contents && (previous?.key !== contentKey || previous.data !== contents)) {
        return { key: contentKey, data: contents };
      }
      return previous?.key === contentKey ? previous : undefined;
    });
    setRange(null);
    setFileError('');
    // A patch preview shows the change at once; gaps load the after side when the reader reveals one (#299).
    if (contents || (!markdown && preview)) return;
    const unsupported = unsupportedFiles.current.get(contentKey);
    if (unsupported) {
      setFileError(unsupported);
      return;
    }
    void fileCache
      .read(request)
      .then((value) => {
        if (!cancelled) setLoadedFile({ key: contentKey, data: value });
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          const message = e instanceof Error ? e.message : String(e);
          if (isUnsupportedPreview(message)) unsupportedFiles.current.set(contentKey, message);
          setFileError(message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [contentKey, fileAttempt, collapsed]);
  useEffect(() => {
    if (
      !markdown ||
      compactMove ||
      !contents ||
      collapsed ||
      ![contents.before.kind, contents.after.kind].every((kind) => kind === 'text' || kind === 'absent')
    )
      return;
    let cancelled = false;
    setMarkdownError(undefined);
    void prepareMarkdownReview(markdownKey, {
      before: contents.before.kind === 'text' ? contents.before.content : null,
      after: contents.after.kind === 'text' ? contents.after.content : null,
      beforeSource: {
        repo: entry.snapshot.metadata.baseRepo ?? entry.snapshot.url.split('/').slice(3, 5).join('/'),
        ref: entry.snapshot.comparisonBase,
        path: entry.file.previousPath ?? entry.file.path,
      },
      afterSource: {
        repo:
          entry.snapshot.metadata.headRepo ??
          entry.snapshot.metadata.baseRepo ??
          entry.snapshot.url.split('/').slice(3, 5).join('/'),
        ref: entry.snapshot.metadata.headSha,
        path: entry.file.path,
      },
      diffStyle: markdownView.diffStyle,
    }, markdownFile)
      .then((value) => {
        if (!cancelled) setMarkdownResult({ key: markdownKey, file: markdownFile, value });
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setMarkdownError({ key: markdownKey, message: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [markdownKey, markdownFile, contents, collapsed, markdownAttempt, compactMove, markdownView.diffStyle]);
  useEffect(() => {
    setSourceLocation(undefined);
    sourceJump.current = undefined;
    previewJump.current = undefined;
    // A jump into the file that was shown before is over.
    seek.current?.end('over');
  }, [activeKey]);
  // A jump into a gap reveals the gap, so the line can be shown.
  useEffect(() => {
    if (!sourceLocation || !gaps) return;
    const gap = gapContaining(gaps, sourceLocation.side, sourceLocation.start);
    if (gap) revealLines(gap, 'all');
  }, [sourceLocation, gaps]);
  useEffect(() => {
    if (!showingPreview || !previewJump.current) return;
    const location = previewJump.current;
    previewJump.current = undefined;
    const block = renderedMarkdown.blocks.find((block) => {
      const range = block[location.side];
      return range && range.end >= location.start;
    });
    if (!block) return;
    const frame = requestAnimationFrame(() =>
      sectionRef.current
        ?.querySelector(`[data-md-block="${block.id}"]`)
        ?.scrollIntoView({ block: 'start', behavior: 'instant' })
    );
    return () => cancelAnimationFrame(frame);
  }, [showingPreview, renderedMarkdown]);
  const threads = discussion.discussions[entry.snapshot.url]?.data;
  const threadError = discussion.discussions[entry.snapshot.url]?.error;
  const matching =
    threads?.threads.filter((t) => t.path === entry.file.path || t.path === entry.file.previousPath) ?? [];
  const inline = matching.filter(
    (t) =>
      !contents?.lfs &&
      !t.isOutdated &&
      t.line !== null &&
      threads?.headSha === entry.snapshot.metadata.headSha &&
      (t.diffSide === 'RIGHT' || threads.baseSha === entry.snapshot.metadata.baseSha)
  );
  const combinedSourcePath = (url: string) =>
    combined ? stackFileSourcePath(combined, entry.file, url) : entry.file.path;
  const combinedDiscussion = combined
    ? stackFileDiscussions(entry.snapshot, entry.file, discussion.discussions)
    : undefined;
  const combinedThreads = combinedDiscussion?.threads.map((t) => ({ ...t, inline: !contents?.lfs && t.inline })) ?? [];
  const other = combined
    ? combinedThreads.filter((t) => !t.inline).map((t) => t.thread)
    : matching.filter((t) => !inline.includes(t));
  const sourceOptions =
    combined?.members.filter((m) => combined.fileSources[entry.file.path]?.includes(m.metadata.url)) ?? [];
  const commentSources = sourceOptions.length ? sourceOptions : (combined?.members ?? []);
  const renderCombinedThread = (thread: (typeof inline)[number]) => {
    const source = combinedThreads.find((t) => t.thread.id === thread.id)?.source;
    return (
      <div key={thread.id} className="combined-thread">
        <Button variant="link" size="sm" onClick={() => { if (source) { if (onOpenFeedback) onOpenFeedback(source.metadata.url, thread.id); else onOpenSource?.(source.metadata.url, thread.path); } }}>
          PR #{source?.metadata.url.split('/').pop()} · {onOpenFeedback ? 'Address feedback' : 'Open to reply'}
        </Button>
        <GitHubReviewThread thread={thread} />
      </div>
    );
  };
  const visibleDiscussions = unchangedMove ? (combined ? combinedThreads.map((t) => t.thread) : matching) : other;
  const refreshThreads = discussion.refresh;
  const sideLine = (text: PrFileSide | undefined, previewSide: 'deletions' | 'additions', line: number) =>
    text?.kind === 'text'
      ? (text.content.split('\n')[line - 1] ?? '')
      : ((previewSide === 'deletions' ? shown?.before : shown?.after)?.get(line)?.replace(/\r$/, '') ?? '');
  const briefLineCode = ({ line, startLine, side, startSide }: AgentBriefLocation) => {
    const start = startLine ?? line;
    // Only the ends of a two-sided region are known here. The agent has the diff for what lies between.
    if (startSide)
      return briefCode(
        `old ${start}: ${sideLine(contents?.before, 'deletions', start)}\nnew ${line}: ${sideLine(contents?.after, 'additions', line)}`
      );
    const text = contents && (side === 'LEFT' ? contents.before : contents.after);
    if (text?.kind === 'text') return briefCode(text.content.split('\n').slice(start - 1, line).join('\n'));
    if (!shown) return {};
    // The comment already says which lines these are, so shown lines are not numbered.
    return briefCode(shownSelection(side === 'LEFT' ? shown.before : shown.after, start, line, false));
  };
  // The lines a suggestion may go on: new lines of GitHub's current diff of this file (#405). A comparison view's patch is
  // between two commits, not the PR's diff, so it offers no suggestions.
  const patch = entry.snapshot.comparison ? undefined : entry.file.patch;
  const validLines = useMemo(() => (patch ? parsePatchValidLines(patch) : undefined), [patch]);
  const afterText = contents?.after.kind === 'text' ? contents.after.content : undefined;
  const afterLines = useMemo(() => afterText?.split('\n'), [afterText]);
  const suggestionSource = (where: AgentBriefLocation): SuggestionSource => {
    if (entry.snapshot.comparison) return { problem: 'Suggestions go on the PR’s own diff. Leave the commit comparison to suggest a change.' };
    const problem = suggestionRangeProblem(where, validLines);
    if (problem) return { problem };
    const lines = afterLines;
    if (!lines) return { problem: 'This file’s new text isn’t available, so it can’t take a suggestion.' };
    const start = where.startLine ?? where.line;
    if (where.line > lines.length) return { problem: 'These lines are past the end of the file.' };
    return { lines: lines.slice(start - 1, where.line).map((line) => line.replace(/\r$/, '')) };
  };
  const comments = useChangesComments({
    suggestionSource: contents?.lfs ? undefined : suggestionSource,
    brief: local ? undefined : briefSubject && {
      subjectId: briefSubject.id,
      pin: briefPin(briefSubject, entry.snapshot, entry.file),
      code: briefLineCode,
      onOpen: onOpenBrief,
    },
    enabled: !commit && !combined && !local,
    snapshot: commit || combined || local ? undefined : entry.snapshot,
    renderThreadOverride: combined ? renderCombinedThread : renderFeedbackThread,
    onOpenFeedback,
    path: entry.file.path,
    activeKey,
    // Unchanged moves keep all published discussions below both source and Markdown views.
    inline: dockThreads || unchangedMove ? [] : combined ? combinedThreads.filter((t) => t.inline).map((t) => t.thread) : inline,
    refresh: refreshThreads,
    replaceThread: discussion.replace,
  });
  const annotations = comments.annotations;
  // Suggest change (#405): the selected new lines start a comment holding a suggestion of them, or say why they can't.
  const suggestProblem = contents?.lfs
    ? 'This file is stored in Git LFS, so it can’t take a suggestion.'
    : comments.suggestionProblem(range);
  const suggestChange = () => {
    if (range && !suggestProblem) comments.begin(range, { suggest: true });
  };
  useCommandScope(
    `suggest-change:${activeKey}`,
    range && !commit && !combined && !local && !showingPreview && !compactMove
      ? [
          {
            id: `suggest-change:${activeKey}`,
            icon: MessageSquareCode,
            label: 'Suggest change',
            keywords: 'suggestion suggest edit selected lines review comment',
            group: entry.file.path,
            afterClose: true,
            perform: () => {
              if (suggestProblem) toast.add({ title: 'Can’t suggest a change here', description: suggestProblem });
              else suggestChange();
            },
          },
        ]
      : []
  );
  // Quick edits (#405, phase 6): Edit file and Edit here, with push access, on the PR's own diff only.
  const quickEdit = useQuickEdit({
    prUrl: entry.snapshot.url,
    headSha: entry.snapshot.metadata.headSha,
    path: entry.file.path,
    status: entry.file.status,
    contents,
    range,
    theme: diffThemeName(prefs.codeTheme),
    enabled: !commit && !combined && !local && !entry.snapshot.comparison,
    commandKey: activeKey,
    // The palette lists the file's actions only for the file you're in: focused, or with lines selected.
    active: focusedFile || !!range,
  });
  // Suggest a change… (#405, phase 5): chat drafts replacement text for the selected new lines, with file chat's model.
  const chatChoice = rememberedChatModel(prefs, 'file');
  const providerProblem = useChatProviderProblem(chatChoice.provider);
  const selectedRange = (place: SelectionPlace): SelectedLineRange | string => {
    if (place.path && place.path !== entry.file.path) return 'Select lines in one file.';
    if (!place.lines.length) return 'Select new lines in the diff to suggest a change.';
    if (place.lines.some((row) => row.type === 'deletion')) return 'Suggestions replace new lines. Select lines on the new side.';
    const numbers = place.lines.map((row) => row.line);
    return { start: Math.min(...numbers), end: Math.max(...numbers), side: 'additions' };
  };
  // A comparison's patch is not the PR's diff: it takes no suggestions (main refuses them too).
  const draftable = !commit && !combined && !local && !entry.snapshot.comparison && !compactMove && !contents?.lfs;
  /** Why the selected lines can't be drafted for, the request's own limits included (lib/chat-context.ts). */
  const draftProblem = (range: SelectedLineRange) => {
    const problem = comments.suggestionProblem(range);
    if (problem) return problem;
    const start = Math.min(range.start, range.end),
      line = Math.max(range.start, range.end);
    const lines = suggestionSource({ line, startLine: start, side: 'RIGHT' }).lines ?? [];
    return suggestionDraftProblem({ path: entry.file.path, startLine: start, line, lines });
  };
  const selectionSuggest: SelectionSuggest | undefined = draftable
    ? {
        problem: (place) => {
          if (providerProblem) return providerProblem;
          const range = selectedRange(place);
          return typeof range === 'string' ? range : draftProblem(range);
        },
        onSuggest: (place, instruction) => {
          const range = selectedRange(place);
          const problem = typeof range === 'string' ? range : draftProblem(range);
          const opened = typeof range === 'string' || problem ? { problem: problem ?? 'These lines can’t take a suggestion.' } : comments.beginDrafted(range);
          if ('problem' in opened) {
            toast.add({ title: 'Can’t suggest a change here', description: opened.problem });
            return;
          }
          void draftSuggestion(opened.key, {
            url: entry.snapshot.url,
            path: entry.file.path,
            baseSha: entry.snapshot.metadata.baseSha,
            headSha: entry.snapshot.metadata.headSha,
            startLine: opened.where.startLine ?? opened.where.line,
            line: opened.where.line,
            lines: [...opened.lines],
            ...(instruction ? { instruction } : {}),
            provider: chatChoice.provider,
            model: chatChoice.model,
            effort: prefs.effort,
            contextTokens: rememberedChatContextBudget(prefs),
          });
        },
      }
    : undefined;
  // Use as suggestion (file chat): the answer's lines go into the composer on the selection, if the question quoted
  // those whole lines and they still read so at this head. Otherwise nothing is inserted, and the reader is told why.
  // The offer is taken only once this file can say: while its text, diff or GitHub access is still on its way (a jump
  // that just landed), it waits, up to CHAT_OFFER_WAIT_MS after it was made.
  const offerKey = useSuggestionKey()(activeKey);
  const chatOffer = useChatSuggestionOffer(offerKey);
  const [offerRetry, setOfferRetry] = useState(0);
  useEffect(() => {
    if (!chatOffer) return;
    const refuse = (description: string) => {
      takeChatSuggestion(offerKey, chatOffer.id);
      toast.add({ title: 'Can’t use this as a suggestion', description });
    };
    if (!draftable && contents) {
      refuse('Suggestions aren’t available in this view.');
      return;
    }
    // A rendered Markdown view shows no composer: the source view, where the suggestion goes, opens first.
    if (showingPreview) {
      openMarkdownSource();
      return;
    }
    const range: SelectedLineRange = { start: chatOffer.startLine, end: chatOffer.line, side: 'additions' };
    const where = { line: chatOffer.line, ...(chatOffer.startLine !== chatOffer.line ? { startLine: chatOffer.startLine } : {}), side: 'RIGHT' as const };
    const problem = !contents ? 'This file’s text isn’t loaded yet.' : comments.suggestionProblem(range);
    if (problem) {
      const left = CHAT_OFFER_WAIT_MS - (Date.now() - chatOffer.at);
      if (left <= 0) {
        refuse(problem);
        return;
      }
      const timer = setTimeout(() => setOfferRetry((n) => n + 1), Math.min(left, 500));
      return () => clearTimeout(timer);
    }
    const lines = suggestionSource(where).lines;
    if (!lines || !selectionFitsLines(chatOffer.code, lines)) {
      refuse('The question quoted part of these lines, or they changed since. Select the whole lines and ask again.');
      return;
    }
    const opened = comments.beginDrafted(range);
    if ('problem' in opened) {
      refuse(opened.problem);
      return;
    }
    takeChatSuggestion(offerKey, chatOffer.id);
    offerSuggestion(opened.key, { lines: chatOffer.lines, sent: opened.lines, label: chatOffer.label });
  }, [chatOffer, contents, validLines, afterLines, comments.writable, draftable, offerRetry, showingPreview]);
  // Focused sections (#564): which section of the PR's explanation shows each part of this file. One PR's own changes
  // only, at the explanation's head; markers never change the lines shown.
  const explainedSource = useContext(ExplainedChangesContext);
  // ⌘-click a name in this diff (components/DiffSymbolLinks.tsx): this file of the PR, at the head Changes shows. A
  // commit, a range or a stack's combined diff is not the PR's own changes, so names there never link.
  const pageSymbolLinks = useContext(SymbolLinkContext);
  const ownChanges = !commit && !combined && !entry.snapshot.comparison;
  const linkPath = entry.file.path,
    linkUrl = entry.snapshot.url,
    linkHead = entry.snapshot.metadata.headSha;
  const diffSymbolLinks = useMemo<DiffSymbolScope | undefined>(
    () =>
      pageSymbolLinks && ownChanges
        ? {
            resolver: pageSymbolLinks.resolver,
            open: pageSymbolLinks.open,
            place: (row) => ({ ...row, path: linkPath, url: linkUrl, headSha: linkHead }),
          }
        : undefined,
    [pageSymbolLinks, ownChanges, linkPath, linkUrl, linkHead]
  );
  const explainedMarkers =
    commit || combined || entry.snapshot.comparison
      ? undefined
      : explainedSource?.markersFor(entry.snapshot.url, entry.file.path, entry.snapshot.metadata.headSha);
  const explained = useMemo(
    () => (explainedMarkers?.length && explainedSource ? { markers: explainedMarkers, onOpen: explainedSource.open } : undefined),
    [explainedMarkers, explainedSource]
  );
  // Code-class tags (lib/hunk-tags.ts): the file's rule always; the explanation's tags on one PR's own changes at its
  // head, found by place, as the Explanation's diffs find them.
  const tagSource = useContext(HunkTagsContext);
  const tagPlaces =
    commit || combined || entry.snapshot.comparison
      ? undefined
      : tagSource?.placesFor(entry.snapshot.url, entry.file.path, entry.snapshot.metadata.headSha);
  const hunkTags = useMemo<DiffHunkTags | undefined>(() => {
    const fileRule = category ? ruleHunkTag({ category }) : undefined;
    return { ...(fileRule ? { fileRule } : {}), ...(tagPlaces ? { places: tagPlaces } : {}), ...(tagOnly ? { only: tagOnly } : {}) };
  }, [category, tagPlaces, tagOnly]);
  // The PR's explanation's symbol notes (lib/symbol-notes.ts), as Explanation diffs show them: one PR's own changes at
  // the explanation's head only.
  const symbolNotesSource = useContext(SymbolNotesContext);
  const symbolNotes =
    commit || combined || entry.snapshot.comparison
      ? undefined
      : symbolNotesSource?.notesFor(entry.snapshot.url, entry.file.path, entry.snapshot.metadata.headSha);
  const hasInlineDrafts = annotations.some(
    (a) => a.metadata.drafts.length > 0 || a.metadata.brief.length > 0 || a.metadata.composer
  );
  useEffect(() => {
    if (unchangedMove && hasInlineDrafts) setRevealedMove(activeKey);
  }, [activeKey, unchangedMove, hasInlineDrafts]);
  // The rendered diff hosts (one per slice): a jump to a source line looks for it in them.
  const renderedDiffs = useRef(new Set<HTMLElement>());
  /** The rendered line a jump goes to, of its range on its side, in any slice (lib/jump-retry.ts `firstShownLine`). */
  const findSourceLine = (location: MarkdownLocation) => {
    const candidates: { host: HTMLElement; line: HTMLElement; number: number }[] = [];
    for (const host of renderedDiffs.current) {
      if (!host.isConnected) {
        renderedDiffs.current.delete(host);
        continue;
      }
      for (const line of host.shadowRoot?.querySelectorAll<HTMLElement>('[data-code] [data-line]') ?? []) {
        const number = Number(line.dataset.line);
        if (number < location.start || number > location.end) continue;
        if (unchangedMove || (location.side === 'before') === isBeforeDiffLine(line)) candidates.push({ host, line, number });
      }
    }
    return firstShownLine(candidates, ({ line }) => line.getBoundingClientRect().height > 0);
  };
  const latestFind = useRef(findSourceLine);
  latestFind.current = findSourceLine;
  /**
   * A jump to a source line (a move note's link, a chat trace chip, a Markdown location) looks for its line whenever
   * the diff renders more, scrolls it into view, and lands once it holds still there (lib/jump-retry.ts
   * `lookForLine`). On a slow machine the file and its slices can take seconds to render: no short time or frame count
   * ends it. The reader's own scroll, another jump, or the file going away does; and JUMP_CEILING_MS at most. It is a
   * jump like a crumb's (lib/tree-symbol-sync.ts): a V pressed meanwhile waits for it, and the browser checks too.
   */
  const seek = useRef<{ location: MarkdownLocation; look: () => void; end: (how: 'stopped' | 'over') => void }>(undefined);
  useEffect(() => () => seek.current?.end('over'), []);
  const seekSource = (location: MarkdownLocation) => {
    if (seek.current?.location === location) {
      seek.current.look();
      return;
    }
    seek.current?.end('over');
    const key = activeKey;
    const jump = beginJump();
    jumpTakesOff(jump);
    const asked = performance.now();
    let look: LineLook = { still: 0 };
    let lastAction: string | undefined;
    let lastSettling: boolean | undefined;
    let frame = 0;
    let claimed = false;
    let ended = false;
    let poll: ReturnType<typeof setTimeout> | undefined;
    // The reader's own scroll stops the jump, wherever it lands: listened for on the document, as the diff's scroller
    // can be replaced (a remount, another file's section) while the jump waits for its line.
    const readerStops = (event: Event) => {
      const target = event.target instanceof Element ? event.target : undefined;
      // A scroll key counts in a diff's scroller, or with focus nowhere (the page itself).
      if (event.type === 'keydown' && !readerScrolls(event)) return;
      if (!target?.closest(DIFF_SCROLLER) && !(event.type === 'keydown' && target === document.body)) return;
      end('stopped');
    };
    const end = (how: 'landed' | 'stopped' | 'over') => {
      if (ended) return;
      ended = true;
      cancelAnimationFrame(frame);
      frame = 0;
      clearTimeout(ceiling);
      clearTimeout(poll);
      for (const type of SOURCE_JUMP_STOPS) document.removeEventListener(type, readerStops, { capture: true });
      if (seek.current?.location === location) seek.current = undefined;
      if (sourceJump.current === location) sourceJump.current = undefined;
      noteLayout({ kind: 'source-jump', where: key, scrollTop: -1, detail: `end: ${how}` });
      jumpEnds(jump, how);
    };
    // The stream stops holding the file's top once the line shows (CommitDiffStream's onFocusCapture).
    const claim = (host: HTMLElement) => {
      if (claimed) return;
      claimed = true;
      // The highlighter may replace line nodes. Keep keyboard focus on its stable host.
      host.tabIndex = -1;
      host.setAttribute('aria-label', `Source at ${location.side === 'before' ? 'old' : 'new'} line ${location.start}`);
      host.dataset.jumpTarget = '';
      host.focus({ preventScroll: true });
      delete host.dataset.jumpTarget;
    };
    const step = () => {
      frame = 0;
      if (ended) return;
      if (!alive.current || currentFile.current !== key || sourceJump.current !== location || !isNewestJump(jump)) {
        end('over');
        return;
      }
      const found = latestFind.current(location);
      let read: LineRead;
      if (found?.shown) {
        const scroller = found.host.closest<HTMLElement>(DIFF_SCROLLER) ?? sectionRef.current?.closest<HTMLElement>(DIFF_SCROLLER);
        const box = found.line.getBoundingClientRect();
        const view = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
        // Files above the line in the view still drawing, or drawn but not placed again yet, would push it out once the
        // jump had landed (a jump from the review panel that fell short at the stream's end, the files above it still
        // placeholders): it lands once the layout above it is at rest.
        read = { top: box.top, inView: lineInView(box, view), settlingAbove: !!scroller && diffLayoutPendingAbove(scroller, box.top) };
      }
      const next = lookForLine(look, read, performance.now() - asked);
      if (next.action !== lastAction || read?.settlingAbove !== lastSettling) {
        lastAction = next.action;
        lastSettling = read?.settlingAbove;
        noteLayout({ kind: 'source-jump', where: key, scrollTop: -1, detail: `${next.action}${read ? ` line at ${Math.round(read.top)}, in view ${read.inView}, settling above ${read.settlingAbove}` : ''}` });
      }
      look = next.look;
      if (next.action === 'over') {
        end('over');
        return;
      }
      // Not rendered yet: the diff's next render looks again. Rendered hidden: CSS alone may show it, so a slow look too.
      if (!found?.shown || next.action === 'wait') {
        clearTimeout(poll);
        if (found) poll = setTimeout(lookSoon, HIDDEN_LINE_LOOK_MS);
        return;
      }
      if (next.action === 'scroll') found.line.scrollIntoView({ block: 'center', behavior: 'instant' });
      claim(found.host);
      if (next.action === 'landed') {
        end('landed');
        return;
      }
      frame = requestAnimationFrame(step);
    };
    // A line that never shows: the jump ends once out of time, even if the diff renders nothing more.
    const ceiling = setTimeout(() => end('over'), JUMP_CEILING_MS);
    for (const type of SOURCE_JUMP_STOPS) document.addEventListener(type, readerStops, { capture: true, passive: true });
    const lookSoon = () => {
      // A frame later, once the render is laid out.
      if (!ended && !frame) frame = requestAnimationFrame(step);
    };
    seek.current = { location, look: lookSoon, end };
    lookSoon();
  };
  const revealSource = (node: HTMLElement) => {
    renderedDiffs.current.add(node);
    const location = sourceJump.current;
    if (location && !showingPreview) seekSource(location);
  };
  const options: FileDiffOptions<(typeof annotations)[number]['metadata'], undefined> = {
    preferredHighlighter: DIFF_HIGHLIGHTER,
    enableGutterUtility: comments.canComment && !contents?.lfs,
    onGutterUtilityClick: contents?.lfs ? undefined : comments.begin,
    onLineNumberClick: contents?.lfs
      ? undefined
      : (event) => comments.begin({ start: event.lineNumber, end: event.lineNumber, side: event.annotationSide }),
    theme: diffThemeName(prefs.codeTheme),
    themeType: 'dark',
    diffStyle: entry.file.status === 'added' || entry.file.status === 'deleted' ? 'unified' : layout,
    disableFileHeader: true,
    hunkSeparators: 'simple',
    diffIndicators: appearance.indicators,
    lineDiffType: appearance.inline,
    ...syntaxTokensOption(appearance),
    disableBackground: !appearance.backgrounds,
    disableLineNumbers: !appearance.lineNumbers,
    overflow: appearance.wrap ? 'wrap' : 'scroll',
    enableLineSelection: true,
    onLineSelected: setRange,
    onPostRender: revealSource,
  };
  // The file header is code-tier too: its colours come from the diff's theme (lib/code-palette.ts).
  useLayoutEffect(() => applyCodePalette(options.theme as string), [options.theme]);
  const files: DiffFileInput | undefined = useMemo(
    () =>
      contents &&
      ![contents.before, contents.after].some((side) => side.kind === 'lfs') &&
      (contents.before.kind === 'text' || contents.after.kind === 'text')
        ? ({
            oldFile:
              contents.before.kind === 'text'
                ? { name: entry.file.previousPath ?? entry.file.path, contents: contents.before.content }
                : null,
            newFile:
              contents.after.kind === 'text' ? { name: entry.file.path, contents: contents.after.content } : null,
          } as DiffFileInput)
        : undefined,
    [contents, entry.file.path, entry.file.previousPath]
  );
  const imageSide = (before: boolean): ReviewImageSide => {
    const side = before ? contents?.before : contents?.after;
    return side?.kind === 'image'
      ? {
          status: 'ready',
          dataUrl: side.dataUrl,
          path: (before ? entry.file.previousPath : undefined) ?? entry.file.path,
          revision: before ? entry.snapshot.comparisonBase : entry.snapshot.metadata.headSha,
        }
      : { status: 'absent' };
  };
  function mark(andNext: boolean) {
    // The reader marked a file by hand, and may be going on: files their ticks held open collapse.
    releaseHeld({ except: andNext ? undefined : activeKey });
    setJumpedOpen(false);
    // Viewed & next with nothing after it stays: the header keeps its place as the file folds, as in the Explanation.
    const stopKeeping = andNext && headerRef.current ? keepInPlace(headerRef.current) : undefined;
    void progress.markFileViewed(activeKey, true);
    const end = andNext ? onViewedNext?.() : undefined;
    if (!end) stopKeeping?.();
    setViewedEnd(end);
  }
  const ask = (text = '') => onAsk(text);
  const selectedCode = () => {
    if (!range) return '';
    if (preview && shown)
      return `${range.side === 'deletions' ? 'Before' : 'After'} lines ${range.start}–${range.end}:\n${shownSelection(range.side === 'deletions' ? shown.before : shown.after, range.start, range.end)}`;
    if (!contents) return '';
    const side = range.side === 'deletions' ? contents.before : contents.after;
    return side.kind === 'text'
      ? `${range.side === 'deletions' ? 'Before' : 'After'} lines ${range.start}–${range.end}:\n${side.content
          .split('\n')
          .slice(Math.min(range.start, range.end) - 1, Math.max(range.start, range.end))
          .join('\n')}`
      : '';
  };
  function openMarkdownSource(location?: MarkdownLocation) {
    setRevealedMove(activeKey);
    setSourceOverride(activeKey);
    setRange(null);
    if (location) {
      sourceJump.current = location;
      setSourceLocation(location);
    }
  }
  useEffect(() => {
    if (sourceLine || focusThreadId) {
      // The jump it handled already, seen again as the file mounts again, leaves a fold made since alone.
      if (!newJump(foldScope, activeKey, jumpId) && fold) return;
      opened.current = true;
      unfoldFile(foldScope, activeKey);
      setJumpedOpen(true);
      if (sourceLine) {
        openMarkdownSource({ side: sourceSide, start: sourceLine, end: Math.max(sourceLine, sourceEndLine ?? sourceLine) });
        // Rendered already (cached contents): the jump looks in what is shown now, and in each render after.
        if (sourceJump.current && !showingPreview) seekSource(sourceJump.current);
      }
    }
  }, [jumpId, sourceLine, sourceEndLine, sourceSide, activeKey, focusThreadId]);
  function chooseMarkdownMode(mode: 'source' | 'preview') {
    const section = sectionRef.current;
    const top = Math.max(0, section?.closest('.commit-diff-stream')?.getBoundingClientRect().top ?? 0) + 130;
    if (mode === 'source' && showingPreview && section) {
      const anchor = [...section.querySelectorAll<HTMLElement>('[data-md-start]')].find(
        (el) => el.getBoundingClientRect().bottom >= top
      );
      if (anchor) {
        const location: MarkdownLocation = {
          side: anchor.dataset.mdSide === 'before' ? 'before' : 'after',
          start: Number(anchor.dataset.mdStart),
          end: Number(anchor.dataset.mdEnd),
        };
        sourceJump.current = location;
        setSourceLocation(location);
      }
    } else if (mode === 'preview' && code.current) {
      const lines = [...code.current.querySelectorAll('diffs-container')].flatMap((host) => [
        ...(host.shadowRoot?.querySelectorAll<HTMLElement>('[data-code] [data-line]') ?? []),
      ]);
      const bottom = Math.min(
        window.innerHeight,
        section?.closest('.commit-diff-stream')?.getBoundingClientRect().bottom ?? window.innerHeight
      );
      const visible = lines.filter((el) => {
        const bounds = el.getBoundingClientRect();
        return bounds.bottom >= top && bounds.top < bottom;
      });
      const line = visible.at(0);
      if (line) {
        const before = isBeforeDiffLine(line);
        const last = visible.filter((el) => isBeforeDiffLine(el) === before).at(-1) ?? line;
        previewJump.current = {
          side: before ? 'before' : 'after',
          start: Number(line.dataset.line),
          end: Number(last.dataset.line),
        };
      }
    }
    setSourceOverride(undefined);
    setRange(null);
    changeMarkdownView({ mode });
  }
  // In a stack's combined view, the PRs that changed this file and their commits, in the flow above the file's sticky
  // header: they scroll away, so the pinned header is always the one row it is in the flow. A single PR's views name
  // their PR already.
  const fileContext = combined && sourceOptions.length ? (
    <span className="changes-source">
      {sourceOptions.map((source) => {
        const number = source.metadata.url.split('/').pop();
        return (
          <span key={source.metadata.url} className="entity-badge-group">
            <button
              type="button"
              className="entity-badge entity-badge-pr changes-source-pr"
              data-entity-kind="pr"
              title={`Open #${number} · ${source.metadata.title}`}
              onClick={() => onOpenSource?.(source.metadata.url, combinedSourcePath(source.metadata.url))}
            >
              <span className="entity-badge-identity" aria-hidden="true">
                <span className="icon-mask" />
              </span>
              <span className="entity-badge-value">
                <span className="entity-badge-start">#{number}</span>
              </span>
            </button>
            <CommitBadge sha={source.metadata.headSha} repo={source.metadata.headRepo} />
          </span>
        );
      })}
    </span>
  ) : undefined;
  const fileHeader = (
    <>
      {fileContext && <div className="changes-file-context">{fileContext}</div>}
      <DiffFileHeader
        headerRef={headerRef}
        lead={foldScope && !focusThreadId && (
          <button type="button" className="changes-file-fold" aria-expanded={!collapsed}
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${entry.file.path}`}
            onClick={() => {
              if (headerRef.current) keepInPlace(headerRef.current);
              if (collapsed) {
                unfoldFile(foldScope, activeKey);
                setJumpedOpen(true);
              } else {
                releaseHeld({ only: activeKey });
                setJumpedOpen(false);
                foldFiles(foldScope, [activeKey], () => viewed);
              }
            }}>
            {collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
          </button>
        )}
        path={entry.file.path}
        previousPath={entry.file.previousPath}
        status={unchangedMove ? 'renamed' : entry.file.status}
        stats={unchangedMove ? 'Moved · contents unchanged' : undefined}
        additions={entry.file.additions}
        deletions={entry.file.deletions}
        noise={unchangedMove ? undefined : quietStat}
        api={unchangedMove ? undefined : model.publicApi}
        tags={classificationTags}
        actions={
          <>
          {collapsed && !viewed && (
            // Folded by a collapse action: it opens again here, as a jump into it opens it.
            <Button
              variant="ghost"
              size="sm"
              data-folded-show=""
              onClick={() => {
                if (headerRef.current) keepInPlace(headerRef.current);
                unfoldFile(foldScope, activeKey);
              }}
            >
              Show file
            </Button>
          )}
          {compactMove && !viewed && !collapsed && (
            <Button variant="ghost" size="sm" onClick={() => setRevealedMove(activeKey)}>
              Show file
            </Button>
          )}
          {migration && !schemaUnsupported && (
            <div className="markdown-view-switch schema-view-switch" role="group" aria-label="Migration view">
              <Button
                variant={!wantsSchema ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={!wantsSchema}
                onClick={() => chooseSchemaMode('diff')}
              >
                Diff
              </Button>
              <Button
                variant={wantsSchema ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={wantsSchema}
                onClick={() => chooseSchemaMode('schema')}
              >
                Schema
              </Button>
            </div>
          )}
          {markdown && !compactMove && (
            <div className="markdown-view-switch" role="group" aria-label="Markdown view">
              <Button
                variant={!wantsPreview ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={!wantsPreview}
                onClick={() => chooseMarkdownMode('source')}
              >
                Source
              </Button>
              <Button
                variant={wantsPreview ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={wantsPreview}
                onClick={() => chooseMarkdownMode('preview')}
              >
                Preview
              </Button>
            </div>
          )}
          <label>
            <input
              type="checkbox"
              checked={viewed}
              onChange={(e) => {
                // A tick never moves the page: the header stays where it is as the file folds or opens, as in the
                // Explanation (lib/diff-layout.ts).
                if (headerRef.current) keepInPlace(headerRef.current);
                if (e.target.checked) {
                  mark(false);
                  return;
                }
                // Unviewed by hand: its symbol ticks stay as the reader left them.
                releaseHeld({ only: activeKey });
                void progress.markFileViewed(activeKey, false);
              }}
            />
            Viewed
          </label>
          {onViewedNext && (
            <ViewedNextButton onClick={() => mark(true)} />
          )}
          {!commit && !local && !showingPreview && !showingSchema && !compactMove && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!range || !comments.canComment || contents?.lfs}
              onClick={() => range && !contents?.lfs && comments.begin(range)}
              title="Select lines in the diff to comment"
            >
              <MessageSquare size={14} /> <span className="changes-file-action-label">Comment</span>
            </Button>
          )}
          {!commit && !combined && !local && !showingPreview && !showingSchema && !compactMove && (
            <Button
              variant="ghost"
              size="sm"
              data-suggest-change
              // aria-disabled, not disabled: the reason stays in its tooltip and the button keeps its place in the tab order.
              aria-disabled={suggestProblem ? true : undefined}
              data-unavailable={suggestProblem ? '' : undefined}
              title={suggestProblem ?? 'Suggest a change to the selected lines'}
              onClick={suggestChange}
            >
              <MessageSquareCode size={14} /> <span className="changes-file-action-label">Suggest change</span>
            </Button>
          )}
          {!compactMove && quickEdit.actions}
          {combined && (
            <SearchableSelect
              label="Comment in source PR"
              value=""
              triggerLabel="Comment in PR…"
              popupBoundary="viewport"
              options={commentSources.map((s) => ({
                value: s.metadata.url, kind: 'pr' as const, pr: s.metadata,
                label: `#${s.metadata.url.split('/').pop()} · ${s.metadata.title}`,
              }))}
              onValueChange={(url) => onOpenSource?.(url, combinedSourcePath(url))}
            />
          )}
          {commit && (
            <Button
              variant="ghost"
              size="sm"
              title="Open current file in Changes to comment"
              onClick={() => onOpenCurrentFile(entry.snapshot.url, entry.file.path)}
            >
              Comment in Changes
            </Button>
          )}
          {editorTarget && (
            <OpenInEditorButton
              target={editorTarget(range && range.side !== 'deletions' ? Math.min(range.start, range.end) : firstChangedLine(entry.file.patch))}
            />
          )}
          <Button
            variant="ghost"
            size="sm"
            className="changes-file-ask"
            aria-label="Ask about this"
            title="Ask about this file or selection in chat"
            onClick={() => ask(selectedCode())}
          >
            <Bot size={16} aria-hidden="true" />
          </Button>
          {classificationControl}
          </>
        }
      />
    </>
  );
  const unavailableFocus = focusThreadId && !preview && !files
    ? matching.find(thread => thread.id === focusThreadId && !visibleDiscussions.includes(thread))
    : undefined;
  const fileContent = (
    <div className="changes-code-scroll">
      {!compactMove && (
        <>
          {!contents && !preview && !fileError && (
            <LoadingState compact className="changes-loading" title="Loading file contents…" />
          )}
          {fileError && (
            <div className="changes-empty" role="alert">
              <p>{fileError}</p>
              {!isUnsupportedPreview(fileError) &&
                (preview ? (
                  <p>
                    Could not load more surrounding lines.{' '}
                    <button className="underline" onClick={() => setFileAttempt((n) => n + 1)}>
                      Retry
                    </button>
                  </p>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => setFileAttempt((n) => n + 1)}>
                    Retry
                  </Button>
                ))}
              {!local && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  void window.electronAPI.openExternal(
                    combined
                      ? `https://github.com/${entry.snapshot.metadata.baseRepo}/compare/${entry.snapshot.comparisonBase}...${entry.snapshot.metadata.headSha}`
                      : `${entry.snapshot.url}/files`
                  )
                }
              >
                Open on GitHub <ExternalLink size={14} />
              </Button>
              )}
            </div>
          )}
          {lfsSides.length > 0 && (
            <LfsDownload
              pointers={lfsSides.map((side) => side.pointer)}
              busy={lfsDownload?.key === activeKey && lfsDownload.busy}
              error={lfsDownload?.key === activeKey ? lfsDownload.error : undefined}
              onDownload={() => void downloadLfs()}
            />
          )}
          {contents?.lfs && files && (
            <p className="changes-notice">
              Downloaded Git LFS contents. GitHub line comments refer to the pointer file; use the file discussion for
              this resource.
            </p>
          )}
          {/* Also when another edit style's rendering stays shown: its failure needs a visible error and Retry. */}
          {wantsPreview && (!renderedMarkdown || markdownError?.key === markdownKey) && !lfsSides.length && (
            <div className="markdown-preview-status" role={markdownError?.key === markdownKey ? 'alert' : 'status'}>
              <span>
                {markdownError?.key === markdownKey
                  ? markdownError.message
                  : <LoadingIndicator announce={false}>Preparing rendered view… Source remains available below.</LoadingIndicator>}
              </span>
              {markdownError?.key === markdownKey && (
                <button onClick={() => setMarkdownAttempt((n) => n + 1)}>Retry</button>
              )}
              <button onClick={() => openMarkdownSource()}>Use source</button>
            </div>
          )}
          {schemaUnsupported && (
            <p className="markdown-preview-status schema-unsupported-status">
              <span>{schemaUnsupported}</span>
              {schemaReport.needsModel && schemaRequest && (
                <button onClick={() => readSchemaWithModel(schemaRequest)}>Read schema changes</button>
              )}
              {schemaReport.retryable && schemaRequest && <button onClick={() => retrySchemaReport(schemaRequest)}>Retry</button>}
            </p>
          )}
          {wantsSchema && !schemaReport && (
            <div className="markdown-preview-status" role={schemaState?.status === 'error' ? 'alert' : 'status'}>
              <span>
                {schemaState?.status === 'error' ? (
                  schemaState.message
                ) : schemaState?.status === 'ready' ? (
                  'No schema changes were read for this file.'
                ) : (
                  <LoadingIndicator announce={false}>Reading the schema… The diff remains available below.</LoadingIndicator>
                )}
              </span>
              {schemaState?.status === 'error' && <button onClick={() => setSchemaAttempt((n) => n + 1)}>Retry</button>}
              <button onClick={() => chooseSchemaMode('diff')}>Use diff</button>
            </div>
          )}
          {wantsSchema && schemaReport && (
            <div className="schema-file-view">
              <SchemaDiffCards
                report={schemaReport}
                hideTitle
                onJump={(line, side) => openMarkdownSource({ side, start: line, end: line })}
              />
            </div>
          )}
          {showingPreview && (
            <MarkdownReviewPreview
              key={markdownFile}
              review={renderedMarkdown}
              revealLocation={previewJump.current}
              showChanges={markdownView.changes}
              onChanges={(changes) => changeMarkdownView({ changes })}
              diffStyle={markdownView.diffStyle}
              onDiffStyle={(diffStyle) => changeMarkdownView({ diffStyle })}
              onSource={openMarkdownSource}
              onAsk={ask}
              canComment={!commit && comments.canComment && !contents?.lfs}
              annotations={annotations.map((annotation) => ({
                ...annotation,
                content: comments.renderAnnotation(annotation),
              }))}
            />
          )}
          {!showingPreview && !showingSchema && (
            <EditorLineMenu target={editorTarget}>
            <DiffSymbolLinkContext.Provider value={diffSymbolLinks}>
            <div ref={code} className="changes-code">
              <ReviewSelectionActions
                containerRef={code}
                resetKey={activeKey}
                onAsk={ask}
                path={entry.file.path}
                suggest={selectionSuggest}
              />
              <DiffSymbolLinks containerRef={code} />
              {parts && !unchangedMove && (
                <ChangesDiff
                  key={contentKey}
                  parts={parts}
                  file={{ name: entry.file.path, prevName: entry.file.previousPath, status: entry.file.status }}
                  layout={layout}
                  options={options}
                  annotations={annotations}
                  renderAnnotation={comments.renderAnnotation}
                  status={model.gapStatus}
                  onReveal={gaps ? (part, direction) => revealLines(part.gap, direction) : undefined}
                  scopes={model.scopes}
                  structure={model.structure}
                  scopeNote={model.scopeNote}
                  scopeAt={model.scopeAt}
                  onShowDefinition={model.showDefinition}
                  rails={model.rails}
                  onCollapseScope={model.collapseScope}
                  noise={model.noise}
                  dependencies={model.dependencies}
                  moves={model.moves}
                  explained={explained}
                  symbolNotes={symbolNotes}
                  outline={{
                    quiet: model.quietSymbols,
                    symbols: model.symbols,
                    pending: model.outlinePending,
                    fileKey: activeKey,
                    fileName: entry.file.path.slice(entry.file.path.lastIndexOf('/') + 1),
                    fileViewed: viewed,
                    onMarkFileViewed: () => mark(false),
                  }}
                  stickyUnder={headerRef}
                  symbolKey={symbolTree ? activeKey : undefined}
                  autoView={symbolTree ? autoView : undefined}
                  changedLines={model.changedLines}
                  since={model.since}
                  sinceReview={model.sinceReview}
                  pager={pager}
                  onRetry={model.retry}
                  target={sourceLocation ? { side: sourceLocation.side, line: sourceLocation.start } : undefined}
                  lineCount={lineCount}
                  hunkTags={hunkTags}
                />
              )}
              {unchangedMove && contents?.after.kind === 'text' && (
                <File
                  file={{ name: entry.file.path, contents: contents.after.content }}
                  lineAnnotations={annotations
                    .filter((a) => a.metadata.drafts.length > 0 || a.metadata.brief.length > 0 || a.metadata.composer)
                    .map((a) => ({ ...a, metadata: { ...a.metadata, threads: [] } }))}
                  renderAnnotation={(annotation) => comments.renderAnnotation({ ...annotation, side: 'additions' })}
                  options={{
                    preferredHighlighter: DIFF_HIGHLIGHTER,
                    theme: options.theme,
                    themeType: options.themeType,
                    disableFileHeader: true,
                    disableLineNumbers: options.disableLineNumbers,
                    overflow: options.overflow,
                    enableLineSelection: true,
                    onLineSelected: setRange,
                    enableGutterUtility: comments.canComment && !contents.lfs,
                    onGutterUtilityClick: contents.lfs ? undefined : comments.begin,
                    onLineNumberClick: contents.lfs
                      ? undefined
                      : (event) =>
                          comments.begin({ start: event.lineNumber, end: event.lineNumber, side: 'additions' }),
                    onPostRender: revealSource,
                  }}
                  style={
                    {
                      '--diffs-font-family': 'var(--font-mono)',
                      '--diffs-font-size': 'var(--type-code)',
                      '--diffs-line-height': 'var(--leading-code)',
                    } as CSSProperties
                  }
                />
              )}
              {contents &&
                !lfsSides.length &&
                (contents.before.kind === 'image' || contents.after.kind === 'image') && (
                  <ReviewImageDiff
                    enabled
                    filePath={entry.file.path}
                    comparison={{ before: imageSide(true), after: imageSide(false) }}
                  />
                )}
            </div>
            </DiffSymbolLinkContext.Provider>
            </EditorLineMenu>
          )}
        </>
      )}
      {combinedDiscussion?.failures.map((failure) => (
        <p className="changes-notice" role="status" key={failure.url}>
          Comments from PR #{failure.url.split('/').pop()} are unavailable. Some discussions may be missing.
          <button
            aria-label={`Retry comments for PR #${failure.url.split('/').pop()}`}
            onClick={() => void refreshThreads(failure.url)}
          >
            Retry comments
          </button>
        </p>
      ))}
      {!combined && !renderFeedbackThread && threadError && (
        <p className="changes-notice">
          {threadError}
          <button onClick={() => void refreshThreads(entry.snapshot.url)}>Retry</button>
        </p>
      )}
      {unavailableFocus && renderFeedbackThread && <section className="changes-other-threads">
        <h3>Code feedback</h3>
        <p>The file preview is unavailable. You can still address this conversation.</p>
        {unavailableFocus.comments[0]?.diffHunk && <pre className="feedback-code" aria-label="Code when commented">{unavailableFocus.comments[0].diffHunk}</pre>}
        {renderFeedbackThread(unavailableFocus)}
      </section>}
      {!dockThreads && !!visibleDiscussions.length && (
        <section className="changes-other-threads">
          <h3>{unchangedMove ? 'Discussions on this file' : 'Other discussions on this file'}</h3>
          {!unchangedMove && <p>These comments refer to a different revision or no longer have an inline location.</p>}
          {visibleDiscussions.map(comments.renderThread)}
        </section>
      )}
    </div>
  );
  return (
    <EditorPrContext.Provider value={editorPr}>
    <section
      ref={sectionRef}
      onFocusCapture={() => setFocusedFile(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusedFile(false);
      }}
      className="commit-stream-file"
      aria-label={entry.file.path}
      data-code-theme={options.theme as string}
      data-markdown-switch={markdown && !compactMove ? '' : undefined}
    >
      {fileHeader}
      {viewedEnd && viewed && !viewedEnd.later() && (
        <ViewedEndNotice
          earlier={viewedEnd.earlier()}
          noun="file"
          // Files a filter hides still count toward the review: the line says only the shown ones are done.
          done={filesHidden ? 'All shown files viewed' : 'All files viewed'}
          onGoFirst={() => {
            setViewedEnd(undefined);
            viewedEnd.goFirst();
          }}
        />
      )}
      {!commit && comments.feedback}
      {/* Outside the collapsible body: the editor and a staged edit show on a viewed, collapsed file too. */}
      {!compactMove && quickEdit.pane}
      {/* Keep editor state and pending-write guards alive when the file collapses. */}
      <div className="commit-stream-file-body" hidden={collapsed}>
        {opened.current && fileContent}
      </div>
    </section>
    </EditorPrContext.Provider>
  );
}

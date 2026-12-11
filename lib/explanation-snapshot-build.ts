import type { DiffHunk, InlineExplanation, ReviewGuide, Slide } from './types';
import { normalizeInlineExplanations } from './inline-explanations';
import { shownSymbolNotes } from './symbol-notes';
import { afterLines, hunkCounts, matchesAfter, type ElsewhereChange, type GapHunk, type HiddenChange, type HiddenTarget } from './diff-gaps';
import type { CodePalette } from './code-palette';
import type { D2Render } from './d2';
import { mermaidKindOf, readExplanationDiagrams, orderDiagrams, type ExplanationDiagram } from './explanation-diagrams';
import { singleSection } from './explanation-shape';
import { readSavedBrief, type ExplanationBrief } from './explanation-brief';
import { normalizeReviewTerms } from './explanation-terms';
import { normalizeSectionExcerpts, resolveExcerptFence, type ExcerptScope, type ResolvedExcerpt } from './explanation-excerpts';
import { withoutCheckMarks } from './narrative-review';
import { sliceOwners, rangeBlockHunks } from './explanation-ranges';
import { elsewhereChanges, groupSlideHunks } from './slide-file-groups';
import { LFS_VERSION } from './git-lfs';
import { schemaRequestKey, sectionSchemaGroups } from './schema-card-groups';
import { snapshotSchemaReports, validateSnapshotSchema } from './explanation-snapshot-schema';
import type { MigrationReport, SchemaReport, SchemaReportRequest } from './schema-diff';
import type { MoveMark } from './moved-symbols-core';
import { noiseFilterOn, patchHunks, quietLines, type NoiseBlock } from './semantic-noise';
import { syntaxLanguage } from './syntax-scope';
import { pathFileKinds } from './file-kinds';
import { snapshotGaps, snapshotNotes, snapshotOutline, snapshotSectionSymbols, type BlockOutline } from './explanation-snapshot-code';
import { reviewGapHunks } from './review-gap-hunks';
import { DEFAULT_DIFF_APPEARANCE, diffContextLines, noiseFilterOf, reviewFileStatus, type DiffAppearance } from './review-diff';
import { topToBottomSource } from './diagram-direction';
import { EXPORT_FOLDS, dependencyMermaid, foldGroups, type DependencyDiagramData } from './dependency-graph-display';
import { looksLikePackedList, splitIntoProseChecks } from './review-checks';
import { normalizeMechanism } from './mechanism';
import { normalizeD2Diagram } from './diagram-spec';
import { sectionDiagramEvidence } from './diagram-evidence';
import { imageMimeType } from './review-images';
import type { MermaidKind } from './mermaid-diagram';
import { sourceForPath } from './workbench';
import { fileCategory } from './file-categories';
import { ruleHunkTag, slideTagPlaces, viewHunkTag, type HunkTagEntry } from './hunk-tags';
import { readVerification, verificationNote } from './explanation-verification';
import { exportFindingMarkdown } from './finding-chips';
import { capOpenPoint } from './open-points';
import { showHiddenCharacters } from './visible-characters';
import { reviewDiffSource } from './review-threads';
import { snapshotLinker, snapshotScopes, type SnapshotLinker } from './explanation-snapshot-symbols';
import type { SymbolResolver } from './symbol-links';
import type { SyntaxDefinition } from './syntax-scope';
import {
  SNAPSHOT_FORMAT,
  OPEN_POINT_MAX,
  SNAPSHOT_LIMITS,
  SNAPSHOT_VERSION,
  isPlainDiffHtml,
  omitEvidence,
  withVisibleCharacters,
  withoutEvidence,
  type ExplanationSnapshot,
  type SnapshotCode,
  type SnapshotD2,
  type SnapshotDiagram,
  type SnapshotDependency,
  type SnapshotExcerpt,
  type SnapshotFile,
  type SnapshotHiddenTarget,
  type SnapshotPr,
  type SnapshotSection,
} from './explanation-snapshot';

/**
 * Builds an explanation snapshot (lib/explanation-snapshot.ts) from a saved explanation, with what the reader already
 * has: no model call, no GitHub read. Only content that was generated goes in; a diagram planned On request and never
 * drawn, or an illustration never created, is left out. The drawing and highlighting are passed in
 * (lib/explanation-snapshot-render.ts in the app; fakes in the unit tests), so this stays pure.
 */
export interface SnapshotRenderers {
  /** A Mermaid diagram's SVG for a theme, as the Explanation tab draws it. */
  mermaid: (source: string, dark: boolean, kind: MermaidKind) => Promise<string>;
  /** A D2 diagram's frames for a theme. Without it, D2 diagrams are left out. */
  d2?: (source: string, dark: boolean) => Promise<D2Render>;
  /** Each shown hunk of a file block, pre-highlighted as the Explanation tab highlights it. */
  diff: (file: SnapshotDiffInput) => Promise<string[]>;
  /**
   * A code excerpt from the prose, pre-highlighted as the Explanation tab draws it (components/ExplanationExcerpt.tsx).
   * Without it, or when it fails, the excerpt is a plain diff block.
   */
  excerpt?: (excerpt: SnapshotDiffInput) => Promise<string[]>;
  /**
   * A file's tree-sitter definitions at the revision its section shows (lib/syntax-scope-client.ts), for its hunks'
   * breadcrumbs as the tab shows them once the file is parsed. Without it, or when it fails, the breadcrumbs are the
   * patch's hunk headers, as the tab shows them until then.
   */
  definitions?: (
    file: SnapshotDefinitionsInput
  ) => Promise<{ after?: readonly SyntaxDefinition[]; before?: readonly SyntaxDefinition[]; afterText?: string; beforeText?: string } | undefined>;
  /** The palette of the diffs' syntax theme, for file headers and gap bars. */
  palette?: (theme: string) => Promise<CodePalette | undefined>;
  /** A file's type icon for the dark code-tier header (lib/file-icons.ts). Without it, the reader shows a plain file. */
  icon?: (path: string) => { name: string; dark: string };
  /** The Pierre theme the section's saved hunks were highlighted in (components/ReviewDiff.tsx `reviewDiffTheme`). */
  theme: (hunks: readonly DiffHunk[]) => string;
  /**
   * The schema report of a PR's migrations, as the tab's schema card reads it (lib/schema-report-cache.ts), never with a
   * model call. Without it, or when it fails, the section has no schema view.
   */
  schema?: (request: SchemaReportRequest) => Promise<SchemaReport>;
  /** Whether Settings › Code intelligence reads a path's structure. Without it, every language with a grammar is on. */
  structure?: (path: string) => boolean;
  /** A file's moved and renamed symbols (#398), as the tab's diff has them (lib/moved-symbols-store.ts). */
  moves?: (file: SnapshotDefinitionsInput) => readonly MoveMark[] | undefined;
  /**
   * A file's quiet changes (#396), compared as the tab's diff compares them (lib/use-semantic-noise.ts): asked only
   * while the reader's appearance hides some, with the new side the hunks were checked against.
   */
  noise?: (file: SnapshotNoiseInput) => Promise<readonly NoiseBlock[] | undefined>;
  /**
   * The PR's dependency graph as the overview shows it (lib/dependency-graph-cache.ts), built from the code. Without
   * it, or when it fails or does not show in the overview, the export has none.
   */
  dependencies?: (review: ReviewGuide) => Promise<ExplanationDiagram[]>;
}

/** One file block of a section, as its code column shows it. */
export interface SnapshotDiffInput {
  path: string;
  status?: SnapshotFile['status'];
  theme: string;
  /** The hunks the section shows (lib/review-gap-hunks.ts), the same ones ReviewDiff hands to ChangesDiff. */
  hunks: GapHunk[];
  /**
   * Each hunk's rows that an inline explanation goes under, as the tab's diff annotates them: the rendered hunk holds an
   * annotation slot there (`splitDiffHtml` keeps it as `data-annotation-slot`).
   */
  annotations?: ({ side: 'after' | 'before'; line: number }[] | undefined)[];
}

/**
 * What the tab's diff compares a file's quiet changes with (components/useDiffFileModel.tsx `useSemanticNoise`): its
 * shown hunks against the new side, and for a modified file its patch and old text, so imports compare as imports.
 */
export interface SnapshotNoiseInput extends SnapshotDefinitionsInput {
  hunks: GapHunk[];
  afterText: string;
  status?: string;
  /** The shown hunks' patch (ReviewDiff `saved.patch`). */
  patch: string;
  beforeText?: string;
}

/** The imports input the tab's diff gives a topic's quiet-change comparison: a modified file's patch and old text. */
export function noiseImports(file: Pick<SnapshotNoiseInput, 'path' | 'status' | 'patch' | 'beforeText'>) {
  const patch = file.status === 'modified' ? patchHunks(file.patch) : undefined;
  return patch && { path: file.path, patch, before: file.beforeText };
}

/** The revision a section's file was written against (lib/review-threads.ts `reviewDiffSource`), as ReviewDiff reads it. */
export interface SnapshotDefinitionsInput {
  url: string;
  path: string;
  previousPath?: string;
  baseSha: string;
  headSha: string;
  blobSha?: string;
  /** Some shown hunk deletes lines: the old side is read, for delete-only hunks' scopes and the outline's removed symbols. */
  before: boolean;
}

export interface SnapshotOptions {
  code: SnapshotCode;
  gnosisVersion: string;
  now?: Date;
  /** The reader's diff appearance; its context lines decide which unchanged lines show. */
  appearance?: DiffAppearance;
  /**
   * The resolver the tab's symbol links use (components/SymbolLink.tsx `SymbolLinkContext`): with it, names in the prose
   * and the code link as they do in the tab. Without it, nothing links.
   */
  symbols?: SymbolResolver;
  /**
   * A file's code-class rule tag, from the kinds and overrides Changes reads (lib/hunk-tags-changes.ts
   * `explanationFileRule`); its path's by default.
   */
  fileRule?: (filePath: string) => HunkTagEntry | undefined;
}

/** The file blocks a section's code column shows, cut as SlideView and ReviewDiff cut them. */
export function sectionDiffInputs(
  review: ReviewGuide,
  slide: Slide,
  section: number,
  theme: (hunks: readonly DiffHunk[]) => string,
  appearance: DiffAppearance = DEFAULT_DIFF_APPEARANCE
): SectionDiffInput[] {
  const context = diffContextLines(appearance);
  const owners = sliceOwners(review.slides);
  const metadata = new Map(review.changedFiles?.map((file) => [file.filename, file]));
  // Each block's slices cut to their ranges (#563), and the changes its file's other blocks show, as SlideView has them.
  const groups = groupSlideHunks(slide.diffHunks).map((group) => {
    const ranged = rangeBlockHunks(group.hunks, { context, owners, section });
    return { ...group, hunks: ranged.hunks, hidden: ranged.hidden };
  });
  const elsewhere = elsewhereChanges(groups, (filePath) => metadata.get(filePath)?.status);
  const lineNotes = sectionLineNotes(review, slide);
  return groups.flatMap((group) => {
    if (imageMimeType(group.filePath)) return [];
    const known = metadata.get(group.filePath);
    const status = reviewFileStatus(known?.status, group.hunks);
    // Review checks stay in view with context around them, as in the tab (components/SlideView.tsx `pinnedLines`), and
    // so do the lines of an older explanation's line notes (ReviewDiff's pins), shown as Inline explanations are by default.
    const pins = [
      ...(slide.reviewChecks ?? [])
        .filter((check) => check.filePath === group.filePath && check.startLine != null)
        .map((check) => ({ line: check.startLine as number })),
      ...lineNotes.filter((note) => note.filePath === group.filePath).map((note) => ({ line: note.line, side: note.side })),
    ];
    const shown = reviewGapHunks(group.hunks, { status, context, pins });
    if (!shown.hunks.length) return [];
    return [
      {
        path: displayPath(review, group.filePath),
        // The diff's own path and patch (ReviewDiff `saved.patch`), for its breadcrumbs and names.
        filePath: group.filePath,
        // Which block of the file it is in the section, as SlideView numbers them (`data-file-run`).
        run: group.run,
        patch: shown.patch,
        ...(known?.previousFilename ? { previousPath: displayPath(review, known.previousFilename) } : {}),
        ...(isStatus(status) ? { status } : {}),
        theme: theme(group.hunks),
        // Bidi controls and invisible characters show as markers, in the highlighted code too (lib/visible-characters.ts).
        hunks: shown.hunks.map((hunk) => ({ ...hunk, rows: hunk.rows.map((row) => ({ ...row, text: showHiddenCharacters(row.text) })) })),
        gapHunks: shown.hunks,
        hidden: group.hidden,
        ...(elsewhere.get(group.key)?.length ? { elsewhere: elsewhere.get(group.key) } : {}),
        // ReviewDiff's rule: added, deleted and LFS files reveal nothing between their hunks.
        expandable: status !== 'added' && status !== 'deleted' && !group.hunks.some((hunk) => hunk.content.includes(LFS_VERSION)),
      },
    ];
  });
}

/** A section's file block as the builder takes it: what the renderer draws, and what its gaps and outline read. */
export type SectionDiffInput = SnapshotDiffInput & {
  previousPath?: string;
  /** The diff's own path (a stack's carries its PR's prefix) and its shown hunks' patch. */
  filePath: string;
  run: number;
  patch: string;
  /** The shown hunks as ReviewDiff has them, before hidden characters become markers: what its gaps and outline read. */
  gapHunks: GapHunk[];
  /** The changes the block leaves out between its slices, and where each went (lib/explanation-ranges.ts). */
  hidden: HiddenChange[];
  /** The changes its file's other blocks in the section show (lib/slide-file-groups.ts `elsewhereChanges`). */
  elsewhere?: ElsewhereChange[];
  expandable: boolean;
};

/**
 * An older explanation's line notes on a section (lib/inline-explanations.ts), checked against its saved hunks as the
 * tab checks them (components/SlideView.tsx): a note whose code no longer matches its line is never shown.
 */
export function sectionLineNotes(review: Pick<ReviewGuide, 'changedFiles'>, slide: Pick<Slide, 'inlineExplanations' | 'diffHunks'>): InlineExplanation[] {
  return normalizeInlineExplanations(slide.inlineExplanations, slide.diffHunks, review.changedFiles);
}

const isStatus = (value: unknown): value is SnapshotFile['status'] =>
  value === 'added' || value === 'deleted' || value === 'modified' || value === 'renamed';

/** A stack's file paths carry their PR's prefix; the reader shows the path in its repository. */
const displayPath = (review: ReviewGuide, filePath: string) => sourceForPath(review, filePath).path;

/** A copy with every `filePath` in it shown as in the repository: diagram links and evidence land on the code's paths. */
function withDisplayPaths<T>(value: T, review: ReviewGuide): T {
  if (Array.isArray(value)) return value.map((item: unknown) => withDisplayPaths(item, review)) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, key === 'filePath' && typeof item === 'string' ? displayPath(review, item) : withDisplayPaths(item, review)])
  ) as T;
}

/** A fence's opening line, with any blockquote or list prefix, as lib/explanation-excerpts.ts reads it. */
/**
 * A fence's opening line, with its container prefix: blockquote markers, then a list item's marker or indent, as
 * lib/explanation-excerpts.ts reads quotes, and list items too.
 */
const FENCE_OPEN = /^((?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
/** What a "No code" export shows where prose had a code block. */
export const CODE_LEFT_OUT = '*Code left out of this export.*';

/**
 * Every fenced block in Markdown, rewritten: `rewrite` gets the fence's info word and body (the container prefix
 * removed) and returns the lines to put in its place, unprefixed, or [] to drop it. A fence ends at its closing line,
 * when a line leaves its container (loses the quote markers, or a list item's indent), or at the end of the text, as
 * Markdown reads it.
 */
export function rewriteFences(text: string, rewrite: (info: string, body: string[]) => string[]): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_OPEN.exec(lines[i]);
    if (!open) {
      out.push(lines[i]);
      continue;
    }
    const [, prefix, fence, info] = open;
    const quote = /^(?:[ \t]*>)*/.exec(prefix)?.[0] ?? '';
    const rest = prefix.slice(quote.length);
    // A list item's lines are indented past its marker; a quote's need only the markers.
    const listed = /[-*+.)]/.test(rest);
    const indent = listed ? rest.length : 0;
    /** The line without its container, or undefined when it has left the container. */
    const inside = (line: string): string | undefined => {
      // Outside a quote's markers the quote has ended, a blank line too; a list item keeps its blank lines.
      if (!line.startsWith(quote)) return quote.trim() || line.trim() ? undefined : '';
      const content = line.slice(quote.length);
      if (!content.trim()) return '';
      const lead = /^[ \t]*/.exec(content)?.[0].length ?? 0;
      if (lead < indent) return undefined;
      return content.slice(Math.min(lead, rest.length));
    };
    const body: string[] = [];
    let j = i + 1;
    let closed = false;
    for (; j < lines.length; j++) {
      const line = inside(lines[j]);
      if (line === undefined) break;
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
        closed = true;
        break;
      }
      body.push(line);
    }
    const continuation = quote + ' '.repeat(rest.length);
    out.push(...rewrite(info, body).map((line, k) => `${k ? continuation : prefix}${line}`));
    // A closing line is part of the block; a line that left the container is read again.
    i = closed ? j : j - 1;
  }
  return out.join('\n');
}

/** A fence that no run of backticks in `lines` can close. */
export function fenceFor(lines: readonly string[]): string {
  const longest = Math.max(0, ...lines.flatMap((line) => (line.match(/`+/g) ?? []).map((run) => run.length)));
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * The prose's fenced blocks. With code, an ```excerpt fence that resolves to lines of the section's hunks becomes an
 * ```excerpt fence naming the pre-highlighted excerpt `drawn` returns an id for (SnapshotSection `excerpts`), or else a
 * plain diff block of those lines; one that does not resolve is dropped, as the tab drops it. Other code blocks stay.
 * Without code, every code block becomes a quiet note: inline code spans stay, as they name functions and files.
 */
export function resolveExcerptFences(
  text: string,
  hunks: readonly DiffHunk[],
  scope: ExcerptScope,
  code: SnapshotCode,
  drawn?: (excerpt: ResolvedExcerpt) => string | undefined
): string {
  return rewriteFences(text, (info, body) => {
    if (code === 'none') return [CODE_LEFT_OUT];
    if (info !== 'excerpt') {
      const fence = fenceFor(body);
      return [`${fence}${info}`, ...body, fence];
    }
    const excerpt = resolveExcerptFence(body.join('\n'), hunks, scope);
    if (!excerpt) return [];
    const id = drawn?.(excerpt);
    if (id) return ['```excerpt', id, '```'];
    const lines = excerpt.hunks.flatMap((hunk) => [hunk.header, ...hunk.content.split('\n')]);
    const fence = fenceFor(lines);
    return [`${fence}diff`, ...lines, fence];
  })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Markdown with no code blocks when the export has no code; as written otherwise. */
const withoutCodeBlocks = (text: string, code: SnapshotCode) => (code === 'none' ? resolveExcerptFences(text, [], {}, 'none') : text);

/** "What to check" as the tab lists it: the structured checks, else the focus split into sentences. */
export function sectionChecks(slide: Pick<Slide, 'reviewChecks' | 'reviewFocus'>): string[] {
  const checks = (slide.reviewChecks ?? []).map((check) => check.text.trim()).filter(Boolean);
  if (checks.length === 1 && (looksLikePackedList(checks[0]) || checks[0].length > 180)) return splitIntoProseChecks(checks[0]);
  if (checks.length) return checks;
  const focus = slide.reviewFocus?.trim() ?? '';
  if (!focus) return [];
  return looksLikePackedList(focus) || focus.length > 180 ? splitIntoProseChecks(focus) : [focus];
}

function prsOf(review: ReviewGuide): SnapshotPr[] {
  const members = review.snapshot?.subject.members ?? [];
  const fromUrl = (url: string, title: string, author?: string, headSha?: string): SnapshotPr | undefined => {
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
    return match
      ? { number: Number(match[2]), title, url, repo: match[1], ...(author ? { author } : {}), ...(headSha ? { headSha } : {}) }
      : undefined;
  };
  const prs = members.length
    ? members.map((member) => fromUrl(member.url, member.title, member.author, member.headSha))
    : [fromUrl(review.prUrl, review.prTitle, review.author, review.headSha)];
  return prs.filter((pr): pr is SnapshotPr => !!pr);
}

async function snapshotDiagram(diagram: ExplanationDiagram, code: SnapshotCode, renderers: SnapshotRenderers): Promise<SnapshotDiagram | undefined> {
  const base = {
    id: diagram.id,
    kind: diagram.kind,
    title: diagram.title,
    question: diagram.question,
    takeaway: diagram.takeaway,
    ...(diagram.computed ? { computed: true as const } : {}),
  };
  const links = code === 'diffs' && diagram.links?.length ? { links: diagram.links } : {};
  // A dependency view past an export's limits is left out, never failing the export (lib/dependency-graph.ts keeps the
  // overview's within them).
  if (diagram.dependency && (diagram.dependency.nodes.length > SNAPSHOT_LIMITS.dependencyNodes || diagram.dependency.edges.length > SNAPSHOT_LIMITS.dependencyEdges)) return undefined;
  // The overview's list, too large to draw: its view only, no drawing.
  if (diagram.dependency?.listOnly && !diagram.mermaid) {
    const dependency = await snapshotDependency(diagram.dependency, code, 'architecture', renderers);
    return { ...base, dependency };
  }
  if (diagram.mermaid) {
    const kind: MermaidKind = mermaidKindOf(diagram.kind);
    try {
      const [light, dark] = await Promise.all([renderers.mermaid(diagram.mermaid, false, kind), renderers.mermaid(diagram.mermaid, true, kind)]);
      // A wide flowchart, state or class diagram is drawn top to bottom in a narrow column (components/ExplanationDiagrams.tsx).
      const turned = kind !== 'sequence' ? topToBottomSource(diagram.mermaid) : undefined;
      const topToBottom = turned
        ? await Promise.all([renderers.mermaid(turned, false, kind), renderers.mermaid(turned, true, kind)]).then(
            ([l, d]) => ({ light: l, dark: d }),
            () => undefined
          )
        : undefined;
      const dependency = diagram.dependency ? await snapshotDependency(diagram.dependency, code, kind, renderers) : undefined;
      return {
        ...base,
        mermaid: { source: diagram.mermaid, svg: { light, dark, ...(topToBottom ? { topToBottom } : {}) } },
        ...links,
        ...(dependency ? { dependency } : {}),
      };
    } catch {
      // A diagram that does not draw shows nothing in the tab either.
      return undefined;
    }
  }
  if (diagram.svgIllustration)
    return { ...base, illustration: code === 'none' ? withoutEvidence(diagram.svgIllustration) : diagram.svgIllustration, ...links };
  return undefined;
}

/**
 * A dependency graph view for an export (lib/dependency-graph-display.ts): its nodes and edges, without files and
 * lines when the export has no code, and its picture with each combination of folds open, so a fold opens there too.
 */
async function snapshotDependency(data: DependencyDiagramData, code: SnapshotCode, kind: MermaidKind, renderers: SnapshotRenderers): Promise<SnapshotDependency> {
  const nodes = code === 'diffs' ? data.nodes : data.nodes.map(({ path: _path, line: _line, ...node }) => node);
  const view: SnapshotDependency = {
    view: data.view,
    nodes,
    edges: data.edges,
    ...(data.cycles ? { cycles: data.cycles } : {}),
    ...(data.summary ? { summary: data.summary } : {}),
    ...(data.notes?.length ? { notes: data.notes } : {}),
    ...(data.listOnly ? { listOnly: true as const } : {}),
  };
  const folds = foldGroups(view);
  if (data.listOnly || !folds.length || folds.length > EXPORT_FOLDS) return view;
  const variants: NonNullable<SnapshotDependency['variants']> = [];
  try {
    for (let mask = 1; mask < 1 << folds.length; mask++) {
      const open = folds.filter((_, i) => mask & (1 << i)).map((fold) => fold.id);
      const { source } = dependencyMermaid(view, new Set(open));
      const [light, dark] = await Promise.all([renderers.mermaid(source, false, kind), renderers.mermaid(source, true, kind)]);
      // Turned top to bottom too, as the closed picture is: a narrow column keeps its direction when a fold opens.
      const turned = topToBottomSource(source);
      const topToBottom = turned
        ? await Promise.all([renderers.mermaid(turned, false, kind), renderers.mermaid(turned, true, kind)]).then(
            ([l, d]) => ({ light: l, dark: d }),
            () => undefined
          )
        : undefined;
      variants.push({ open, svg: { light, dark, ...(topToBottom ? { topToBottom } : {}) } });
    }
  } catch {
    // A fold that does not draw stays closed in the export.
    return view;
  }
  return { ...view, variants };
}

/** A place's diagrams with the ones built from the code first, as the tab's stack shows them, within the place's limit. */
const withComputed = (diagrams: ExplanationDiagram[], computed: readonly ExplanationDiagram[], limit: number) => [
  ...computed.slice(0, Math.max(0, limit - diagrams.length)),
  ...diagrams,
];

async function snapshotDiagrams(review: ReviewGuide, diagrams: readonly ExplanationDiagram[], code: SnapshotCode, renderers: SnapshotRenderers) {
  const drawn = await Promise.all(orderDiagrams(diagrams).map((diagram) => snapshotDiagram(withDisplayPaths(diagram, review), code, renderers)));
  return drawn.filter((diagram): diagram is SnapshotDiagram => !!diagram);
}

async function snapshotD2(slide: Slide, code: SnapshotCode, renderers: SnapshotRenderers): Promise<SnapshotD2 | undefined> {
  const spec = slide.d2Diagram && normalizeD2Diagram(slide.d2Diagram);
  if (!spec || !renderers.d2 || slide.svgIllustration || slide.mechanism) return undefined;
  try {
    const [light, dark] = await Promise.all([renderers.d2(spec.source, false), renderers.d2(spec.source, true)]);
    const steps = spec.steps && code === 'none' ? spec.steps.map(omitEvidence) : spec.steps;
    return { spec: { ...spec, ...(steps ? { steps } : {}) }, frames: { light: light.frames, dark: dark.frames } };
  } catch {
    return undefined;
  }
}

/**
 * The sections that show a section's code, numbered as the snapshot numbers them: drafts are not exported, so a later
 * section moves up, and a section still being written is not a place to point to.
 */
export function shownIn(slide: Pick<Slide, 'shownIn'>, slides: readonly Slide[], written: readonly Slide[]): number[] {
  return (slide.shownIn ?? []).flatMap((n) => {
    const target = slides[n - 1] as Slide | undefined;
    const position = target ? written.indexOf(target) : -1;
    return position < 0 ? [] : [position + 1];
  });
}

/**
 * A hidden change's section (lib/explanation-ranges.ts numbers it among all slides) as this export numbers it, with its
 * file shown as in the repository; undefined when that section is a draft, not exported.
 */
function exportedSection(
  section: number,
  slides: readonly Slide[],
  written: readonly Slide[],
  display: (path: string) => string,
  target: Extract<HiddenTarget, { kind: 'section' }>
): SnapshotHiddenTarget | undefined {
  const [number] = shownIn({ shownIn: [section] }, slides, written);
  if (!number) return undefined;
  return {
    kind: 'section',
    section: number,
    names: target.names.map(showHiddenCharacters),
    ...(target.line !== undefined ? { line: target.line } : {}),
    ...(target.filePath ? { path: display(target.filePath) } : {}),
  };
}

/** How long a schema read may take before its card is left out, and how many run at once. */
export const SCHEMA_TIMEOUT_MS = 15_000;
const SCHEMA_READS_AT_ONCE = 3;

/**
 * Each written section's schema view, as its schema card shows it (components/SchemaDiagramCard.tsx): the reports of
 * its own migrations, read through `renderers.schema`. A request two sections share is read once, a few reads run at
 * once, and a read that fails or does not come back in time leaves its group out, as the card would show an error;
 * the rest of the export goes on.
 */
function sectionSchemas(review: ReviewGuide, slides: readonly Slide[], renderers: SnapshotRenderers): Promise<MigrationReport[]>[] {
  const read = renderers.schema;
  if (!read) return slides.map(() => Promise.resolve([]));
  const reads = new Map<string, Promise<SchemaReport | undefined>>();
  const queue: (() => void)[] = [];
  let running = 0;
  const next = () => {
    if (running >= SCHEMA_READS_AT_ONCE) return;
    const start = queue.shift();
    if (start) start();
  };
  const readOnce = (request: SchemaReportRequest) => {
    const key = schemaRequestKey(request);
    let found = reads.get(key);
    if (!found) {
      // The read holds its place until it settles, however long; its result waits only as long as the budget, which
      // runs from when it was asked for, so a read still queued behind hung ones is given up too.
      const queued = new Promise<SchemaReport>((resolve, reject) => {
        queue.push(() => {
          running++;
          Promise.resolve()
            .then(() => read(request))
            .then(resolve, reject)
            .finally(() => {
              running--;
              next();
            });
        });
        next();
      });
      found = withinBudget(() => queued, SCHEMA_TIMEOUT_MS);
      reads.set(key, found);
    }
    return found;
  };
  return slides.map(async (slide) => {
    const groups = sectionSchemaGroups(review, slide.affectedFiles, review.prUrl);
    if (!groups.length) return [];
    const reports = await Promise.all(groups.map((group) => readOnce(group.request)));
    // Hidden characters as markers, as the validator shows them; a report the validator would refuse is left out.
    return snapshotSchemaReports(reports, groups.map((group) => group.files))
      .flatMap((report) => {
        try {
          return validateSnapshotSchema([withVisibleCharacters(report)]);
        } catch {
          return [];
        }
      })
      .slice(0, SNAPSHOT_LIMITS.schemaReports);
  });
}

/** The snapshot of what the Explanation tab shows for this explanation. */
export async function buildExplanationSnapshot(
  review: ReviewGuide,
  options: SnapshotOptions,
  renderers: SnapshotRenderers
): Promise<ExplanationSnapshot> {
  const { code } = options;
  const appearance = options.appearance ?? DEFAULT_DIFF_APPEARANCE;
  const context = diffContextLines(appearance);
  const owners = sliceOwners(review.slides);
  const single = singleSection(review);
  // The dependency graph, built from the code, where the tab shows it: the overview, or a single section's stack.
  // Read alongside the rest of the build, and awaited only where its diagrams go.
  const computedWork: Promise<ExplanationDiagram[]> = renderers.dependencies ? renderers.dependencies(review).catch(() => []) : Promise.resolve([]);
  const terms = normalizeReviewTerms(review.terms);
  const prs = prsOf(review);
  if (!prs.length) throw new Error('Only a GitHub PR’s explanation can be exported.');
  // Finding links may point only into the repositories the export already names.
  const repos = prs.map((pr) => pr.repo);
  const kind = review.snapshot?.subject.kind === 'stack' ? 'stack' : 'pr';
  const themes = new Set<string>();
  // Pierre puts its stylesheets and icon sprite in every hunk: kept once, for every diff (lib/explanation-snapshot.ts).
  const styles = new Set<string>();
  const sections: SnapshotSection[] = [];
  // Drafts are never exported: only written topics (`draftStatus` marks one still being written).
  const written = review.slides.filter((slide) => !slide.draftStatus);
  // Symbol links only with code: "No code" names nothing to go to.
  const linker = snapshotLinker(review, written, repos, code === 'diffs' ? options.symbols : undefined);
  // Linked only while the text still fits what the validator keeps; else as written, never a failed export.
  const linked = (markdown: string, limit: number = SNAPSHOT_LIMITS.text) => {
    const text = linker.prose(markdown);
    if (showHiddenCharacters(text).length <= limit) return text;
    // Too long with the links' kind titles: the links without them, their glyphs left out.
    const plain = linker.prose(markdown, { kinds: false });
    if (showHiddenCharacters(plain).length <= limit) return plain;
    // Too long with its links: as written, and cut when that is too long too, as the validator reads it.
    const shown = showHiddenCharacters(markdown);
    return shown.length <= limit ? markdown : `${shown.slice(0, limit - 1)}…`;
  };
  // A few files' definitions at a time: the export's parses wait beside the tab's own, which stay ahead of them.
  const parses = createLimit(DEFINITIONS_AT_ONCE);
  // The sections' schema reads start together, before any section is built.
  const schemas = code === 'diffs' ? sectionSchemas(review, written, renderers) : [];
  for (const [index, slide] of written.entries()) {
    const number = review.slides.indexOf(slide) + 1;
    const scope: ExcerptScope = { context, owners, section: number };
    const text = normalizeSectionExcerpts({ narrative: slide.narrative, details: slide.details }, slide.diffHunks, scope);
    const prose = { narrative: withoutCheckMarks(text.narrative), details: text.details ? withoutCheckMarks(text.details) : '' };
    // The prose's excerpts, drawn as the tab draws them; one that does not draw stays a plain diff block.
    const excerpts = code === 'diffs' ? await snapshotExcerpts(review, slide, prose, scope, renderers, styles, context, linker) : [];
    let drawn = 0;
    const next = () => excerpts[drawn++]?.id;
    const resolve = (markdown: string) => resolveExcerptFences(markdown, slide.diffHunks, scope, code, next);
    // Finding references become plain `File.ts:31` links to the cited lines on GitHub (lib/finding-chips.ts).
    // Names of changed symbols link as the tab's do (lib/explanation-snapshot-symbols.ts), after the finding links.
    const narrative = linked(exportFindingMarkdown(resolve(prose.narrative), review.findings, repos));
    const details = prose.details ? linked(exportFindingMarkdown(resolve(prose.details), review.findings, repos)) : '';
    // Saved D2 diagrams and mechanisms keep their stale click-to-code out, as the tab does (lib/diagram-evidence.ts).
    const legacy = sectionDiagramEvidence({ mechanism: slide.mechanism, d2Diagram: slide.d2Diagram }, slide.diffHunks, scope);
    const mechanism = !slide.svgIllustration && legacy.mechanism ? normalizeMechanism(withDisplayPaths(legacy.mechanism, review)) : null;
    let files: SnapshotFile[] = [];
    // Each block's outline, for the section's Symbols line under the prose.
    const outlines: BlockOutline[] = [];
    if (code === 'diffs') {
      const inputs = sectionDiffInputs(review, slide, number, renderers.theme, appearance);
      const lineNotes = sectionLineNotes(review, slide);
      // Code-class tags (lib/hunk-tags.ts), found as the tab finds them: the file's rule, then the section's tags by place.
      const tagPlaces = slideTagPlaces(slide);
      files = await Promise.all(
        inputs.map(async ({ previousPath, filePath, run: _run, patch, gapHunks, hidden, elsewhere, expandable, ...shown }, block) => {
          themes.add(shown.theme);
          // The inline explanations on this block, placed as the tab's diff places them; the rows they go under are
          // annotated in the highlighted hunks, as the tab's are.
          const notes = snapshotNotes(
            gapHunks,
            { symbols: shownSymbolNotes(review.symbolNotes, filePath), lines: lineNotes.filter((note) => note.filePath === filePath) },
            (text) => linker.noteLinks(text)
          );
          const input = notes.annotations.some(Boolean) ? { ...shown, annotations: notes.annotations } : shown;
          const [rendered, definitions] = await Promise.all([renderers.diff(input), fileDefinitions(review, filePath, input.hunks, renderers, parses)]);
          const html = rendered.map((one) => splitDiffHtml(one, styles));
          // The file's length bounds its gaps only when its text is the code the hunks show (lib/diff-gaps.ts `matchesAfter`).
          const lines = definitions?.afterText === undefined ? undefined : afterLines(definitions.afterText);
          const fileLength = lines && matchesAfter(input.hunks, lines) ? lines.length : undefined;
          const scopes = snapshotScopes(
            input.hunks,
            patch,
            definitions && {
              ...definitions,
              ...(fileLength !== undefined ? { afterLines: fileLength } : {}),
            },
            input.status
          );
          const symbols = linker.hunkSymbols(filePath, input.hunks);
          const fileRule = options.fileRule ? options.fileRule(filePath) : ruleHunkTag({ category: fileCategory(sourceForPath(review, filePath).path) });
          const tags = input.hunks.map((hunk) => viewHunkTag({ fileRule, places: tagPlaces.get(filePath), hunk }));
          const rows = input.hunks.flatMap((hunk) => hunk.rows);
          // The outline above the file and its share of the Symbols line, as the tab's diff lists them once parsed.
          const outline = (await outlineOf(review, filePath, input.path, gapHunks, patch, definitions, fileLength, input.status, appearance, renderers)) ?? undefined;
          if (outline) outlines[block] = { filePath, path: input.path, listing: outline.listing };
          // Gaps over changes the section shows elsewhere or leaves out (#563), numbered as this export numbers sections.
          const gaps = snapshotGaps(gapHunks, { hidden, elsewhere, expandable, afterLines: fileLength }, (target) =>
            target.kind === 'section'
              ? exportedSection(target.section, review.slides, written, (path) => displayPath(review, path), target)
              : target
          );
          return {
            path: input.path,
            ...(previousPath ? { previousPath } : {}),
            ...(input.status ? { status: input.status } : {}),
            additions: rows.filter((row) => row.type === '+').length,
            deletions: rows.filter((row) => row.type === '-').length,
            ...(renderers.icon ? { icon: renderers.icon(input.path) } : {}),
            ...(outline ? { outline: outline.symbols } : {}),
            hunks: input.hunks.map((hunk, i) => ({
              oldStart: hunk.oldStart,
              newStart: hunk.newStart,
              oldLines: hunk.rows.filter((row) => row.type !== '+').length,
              newLines: hunk.rows.filter((row) => row.type !== '-').length,
              ...hunkCountsOf(hunk),
              ...(scopes[i] ? { scope: scopes[i] } : {}),
              ...(symbols[i] ? { symbols: symbols[i] } : {}),
              ...(gaps.hunks[i] ? { gap: gaps.hunks[i] } : {}),
              ...(notes.notes[i] ? { notes: notes.notes[i] } : {}),
              ...(tags[i] && hunk.rows.some((row) => row.type !== ' ') ? { tag: { ...tags[i].entry, ...(tags[i].at ? { at: tags[i].at } : {}) } } : {}),
              html: html[i] ?? '',
            })),
            ...(gaps.trailing ? { trailingGap: gaps.trailing } : {}),
          };
        })
      );
    }
    const symbols = code === 'diffs' ? snapshotSectionSymbols(outlines.filter(Boolean)) : [];
    const schema = code === 'diffs' ? await schemas[index] : [];
    const own = readExplanationDiagrams(slide);
    // One section has no overview: its diagrams join the section's, as in the tab.
    const diagrams = single && index === 0 ? withComputed([...readExplanationDiagrams({ id: 'overview', diagrams: review.overviewDiagrams ?? [] }), ...own], await computedWork, SNAPSHOT_LIMITS.diagramsMerged) : own;
    const d2 = await snapshotD2({ ...slide, d2Diagram: withDisplayPaths(legacy.d2Diagram ?? null, review) }, code, renderers);
    const checks = sectionChecks(slide);
    sections.push({
      id: slide.id,
      title: showHiddenCharacters(slide.title),
      narrative: showHiddenCharacters(narrative),
      ...(details ? { details: showHiddenCharacters(details) } : {}),
      ...(excerpts.some(Boolean) ? { excerpts: excerpts.filter((excerpt): excerpt is SnapshotExcerpt => !!excerpt) } : {}),
      checks: checks.map((check) => showHiddenCharacters(linked(withoutCodeBlocks(check, code), 4000))),
      diagrams: await snapshotDiagrams(review, diagrams, code, renderers),
      ...(d2 ? { d2 } : {}),
      ...(mechanism ? { mechanism: code === 'none' ? stripMechanism(mechanism) : mechanism } : {}),
      files,
      ...(code === 'diffs' && shownIn(slide, review.slides, written).length ? { shownIn: shownIn(slide, review.slides, written) } : {}),
      ...(symbols.length ? { symbols } : {}),
      ...(schema.length ? { schema } : {}),
    });
  }
  if (!sections.length) throw new Error('This explanation has no written sections yet.');
  const overview = single
    ? undefined
    : {
        summary: showHiddenCharacters(linked(withoutCodeBlocks(exportFindingMarkdown(review.summary, review.findings, repos), code))),
        diagrams: await snapshotDiagrams(review, withComputed(readExplanationDiagrams({ id: 'overview', diagrams: review.overviewDiagrams ?? [] }), await computedWork, SNAPSHOT_LIMITS.diagramsPerPlace), code, renderers),
      };
  // The Brief, its prose prepared as the overview's is, its section numbers as this export numbers sections. None for
  // a single section, which has no overview; an idea whose section is not exported is left out.
  const savedBrief = overview ? readSavedBrief(review.brief, review.slides.length) : undefined;
  const briefProse = (text: string) => showHiddenCharacters(linked(withoutCodeBlocks(exportFindingMarkdown(text, review.findings, repos), code), 20_000));
  const briefIdeas = (savedBrief?.whatChanged ?? []).flatMap((idea) => {
    const at = written.indexOf(review.slides[idea.section - 1]);
    return at < 0 ? [] : [{ title: showHiddenCharacters(idea.title), text: briefProse(idea.text), section: at + 1 }];
  });
  const brief: ExplanationBrief | undefined =
    savedBrief && briefIdeas.length
      ? {
          headline: showHiddenCharacters(savedBrief.headline),
          lede: briefProse(savedBrief.lede),
          whatChanged: briefIdeas,
          why: briefProse(savedBrief.why),
          whatItMeans: briefProse(savedBrief.whatItMeans),
          takeaways: savedBrief.takeaways.map(briefProse),
        }
      : undefined;
  const theme = [...themes][0];
  const found = theme && renderers.palette ? await renderers.palette(theme).catch(() => undefined) : undefined;
  // A theme without a keyword colour has `keyword: undefined`: no key at all, so the snapshot validates in memory too.
  const palette = found && (Object.fromEntries(Object.entries(found).filter(([, value]) => typeof value === 'string')) as unknown as CodePalette);
  const first = prs[0];
  // Built from saved facts by code, as the tab builds it; a malformed saved note reads as none.
  const verification = readVerification(review.verification);
  // Research's open points, as the tab shows them: questions, never facts.
  // Transformed first, then cut to the shared length, so it always validates.
  const openPoints = (Array.isArray(review.openPoints) ? review.openPoints : [])
    .filter((point): point is string => typeof point === 'string' && !!point.trim())
    .slice(0, 6)
    // Cut to the tab's length first, on the text it shows; the links add only targets.
    // The raw text first, as the tab cuts it; then its hidden characters as markers, and its links.
    .map((point) => linked(showHiddenCharacters(capOpenPoint(withoutCodeBlocks(point, code))), OPEN_POINT_MAX));
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    meta: {
      title: showHiddenCharacters(kind === 'stack' ? (review.snapshot?.subject.title ?? review.prTitle) : review.prTitle),
      repo: first.repo,
      author: review.author || first.author || '',
      prs,
      scope: kind,
      ...(review.headSha ? { headSha: review.headSha } : {}),
      ...(review.baseSha ? { baseSha: review.baseSha } : {}),
      ...(review.generatedAt ? { generatedAt: review.generatedAt } : {}),
      exportedAt: (options.now ?? new Date()).toISOString(),
      gnosisVersion: options.gnosisVersion,
      code,
    },
    ...(overview ? { overview } : {}),
    ...(brief ? { brief } : {}),
    ...(verification ? { verification: showHiddenCharacters(verificationNote(verification)) } : {}),
    ...(openPoints.length ? { openPoints } : {}),
    ...(terms && Object.keys(terms).length
      ? { terms: Object.fromEntries(Object.entries(terms).map(([id, term]) => [id, { ...term, text: withoutCodeBlocks(term.text, code) }])) }
      : {}),
    sections,
    ...(theme ? { codeTheme: { name: theme, ...(palette ? { palette } : {}), styles: [...styles] } } : {}),
  };
}

/**
 * Each excerpt the section's prose resolves, in the order resolveExcerptFences meets them (narrative, then details):
 * drawn through `renderers.excerpt` with the theme, status and lines the tab's excerpt gets, or undefined where it
 * could not be drawn.
 */
async function snapshotExcerpts(
  review: ReviewGuide,
  slide: Slide,
  prose: { narrative: string; details: string },
  scope: ExcerptScope,
  renderers: SnapshotRenderers,
  styles: Set<string>,
  context: number,
  linker: SnapshotLinker
): Promise<(SnapshotExcerpt | undefined)[]> {
  const found: ResolvedExcerpt[] = [];
  for (const text of [prose.narrative, prose.details])
    resolveExcerptFences(text, slide.diffHunks, scope, 'diffs', (excerpt) => {
      found.push(excerpt);
      return undefined;
    });
  const draw = renderers.excerpt;
  if (!draw) return found.map(() => undefined);
  const metadata = new Map(review.changedFiles?.map((file) => [file.filename, file]));
  return Promise.all(
    found.map(async (excerpt, i): Promise<SnapshotExcerpt | undefined> => {
      // Anything that fails here leaves the excerpt a plain diff block.
      try {
        // The code column's theme for this file, as ExplanationExcerpt takes it from the section's saved highlighting.
        const theme = renderers.theme(slide.diffHunks.filter((h) => h.filePath === excerpt.filePath));
        const path = displayPath(review, excerpt.filePath);
        // The excerpt's lines as ReviewDiff shows them: its hunks, with the status ReviewDiff reads from them when the
        // metadata has none, through the same cut Changes makes (no pins).
        const saved: DiffHunk[] = excerpt.hunks.map((hunk) => ({ filePath: excerpt.filePath, hunkHeader: hunk.header, content: hunk.content, language: '', renderedHtml: '' }));
        const known = reviewFileStatus(metadata.get(excerpt.filePath)?.status, saved);
        const status = isStatus(known) ? known : undefined;
        const shown = reviewGapHunks(saved, { status: known, context }).hunks.map((hunk) => ({
          ...hunk,
          // Bidi controls and invisible characters show as markers, as in the section's code.
          rows: hunk.rows.map((row) => ({ ...row, text: showHiddenCharacters(row.text) })),
        }));
        if (!shown.length) return undefined;
        const symbols = linker.hunkSymbols(excerpt.filePath, shown);
        const rendered = await draw({
          path,
          ...(status ? { status } : {}),
          theme,
          hunks: shown,
        });
        // Kept apart from `styles` until every hunk passes the validator's check, so a rejected excerpt leaves no sheet.
        const sheets = new Set<string>();
        const html = rendered.map((hunk) => splitDiffHtml(hunk, sheets));
        if (html.length !== shown.length || html.some((hunk) => !hunk || hunk.length > SNAPSHOT_LIMITS.html || !isPlainDiffHtml(hunk))) return undefined;
        for (const sheet of sheets) styles.add(sheet);
        // The page's code theme comes from the section's file blocks only: an excerpt's theme is not added to `themes`.
        return {
          id: `excerpt-${i + 1}`,
          path,
          side: excerpt.side,
          start: excerpt.start,
          end: excerpt.end,
          additions: excerpt.additions,
          deletions: excerpt.deletions,
          hunks: shown.map((hunk, k) => ({
            oldStart: hunk.oldStart,
            newStart: hunk.newStart,
            oldLines: hunk.rows.filter((row) => row.type !== '+').length,
            newLines: hunk.rows.filter((row) => row.type !== '-').length,
            ...hunkCountsOf(hunk),
            ...(symbols[k] ? { symbols: symbols[k] } : {}),
            html: html[k],
          })),
        };
      } catch {
        return undefined;
      }
    })
  );
}

/**
 * A section file's definitions, as the tab's diff has them once it parsed the file: through `renderers.definitions`
 * at the revision ReviewDiff reads (lib/review-threads.ts `reviewDiffSource`). Undefined without one, or on failure.
 */
export const DEFINITIONS_TIMEOUT_MS = 10_000;
/**
 * How many definition reads an export runs at once. Each parses at the tab's `near` tier (lib/explanation-snapshot-render.ts),
 * which serves the newest first: a whole section at once would put the export's parses ahead of the tab's own nearby
 * files. Each read's budget starts when it does, so a read waiting here is never given up for it.
 */
export const DEFINITIONS_AT_ONCE = 2;
async function fileDefinitions(
  review: ReviewGuide,
  filePath: string,
  hunks: readonly GapHunk[],
  renderers: SnapshotRenderers,
  limit: Limit = (work) => work()
) {
  const source = renderers.definitions && reviewDiffSource(review, filePath);
  const read = renderers.definitions;
  if (!source || !read) return undefined;
  // The old side, as the tab parses it, when the file deletes lines: hunks that only delete are named by it, and the
  // outline finds removed symbols in it (components/useDiffFileModel.tsx). It is read on a budget of its own, so a
  // slow old side never costs the new side's definitions.
  const before = hunks.some((hunk) => hunk.rows.some((row) => row.type === '-'));
  // A read that does not come back in time leaves the patch's breadcrumbs: an export never waits on it for long.
  const [after, old] = await Promise.all([
    limit(() => withinBudget(() => read({ ...source, before: false }), DEFINITIONS_TIMEOUT_MS)),
    before ? limit(() => withinBudget(() => read({ ...source, before: true }), DEFINITIONS_TIMEOUT_MS)) : Promise.resolve(undefined),
  ]);
  if (!after && !old?.before) return undefined;
  const beforeText = after?.beforeText ?? old?.beforeText;
  return { ...(after ?? {}), ...(old?.before ? { before: old.before } : {}), ...(beforeText !== undefined ? { beforeText } : {}) };
}

/**
 * A file's outline as the tab's diff lists it (lib/explanation-snapshot-code.ts `snapshotOutline`), behind the tab's
 * gate: a file with a grammar, on in Settings, not generated and no Git LFS pointer (components/SlideView.tsx
 * `symbolBlocks`); with the file's moves (#398) and the quiet changes the reader's appearance hides (#396).
 */
async function outlineOf(
  review: ReviewGuide,
  filePath: string,
  path: string,
  hunks: GapHunk[],
  patch: string,
  definitions: Awaited<ReturnType<typeof fileDefinitions>>,
  fileLength: number | undefined,
  status: string | undefined,
  appearance: DiffAppearance,
  renderers: SnapshotRenderers
) {
  const lfs = hunks.some((hunk) => hunk.rows.some((row) => row.text.startsWith(LFS_VERSION)));
  if (!syntaxLanguage(path) || renderers.structure?.(path) === false || pathFileKinds(path).generated.value || lfs) return undefined;
  const source = reviewDiffSource(review, filePath);
  const marks = source && renderers.moves?.({ ...source, before: false });
  // Quiet changes are compared only where the tab compares them: a modified file whose new side is the code shown.
  // The tab's rule: never for a whole added or deleted side, and only once the new side matches the hunks.
  const filter = noiseFilterOf(appearance);
  const noise = renderers.noise;
  const afterText = fileLength !== undefined ? definitions?.afterText : undefined;
  const whole = status === 'added' || status === 'deleted';
  const blocks =
    noise && source && noiseFilterOn(filter) && !whole && afterText !== undefined
      ? await withinBudget(
          () =>
            noise({
              ...source,
              before: false,
              hunks,
              afterText,
              patch,
              ...(status ? { status } : {}),
              ...(definitions?.beforeText !== undefined ? { beforeText: definitions.beforeText } : {}),
            }),
          DEFINITIONS_TIMEOUT_MS
        )
      : undefined;
  return snapshotOutline(hunks, definitions, status, { marks: marks ?? undefined, quietLines: blocks ? quietLines(blocks, filter) : undefined });
}

type Limit = <T>(work: () => Promise<T>) => Promise<T>;
/** Runs at most `count` pieces of work at once, in the order they were asked for. */
export function createLimit(count: number): Limit {
  let running = 0;
  const waiting: (() => void)[] = [];
  return (work) =>
    new Promise((resolve, reject) => {
      const start = () => {
        running++;
        Promise.resolve()
          .then(work)
          .then(resolve, reject)
          .finally(() => {
            running--;
            waiting.shift()?.();
          });
      };
      if (running < count) start();
      else waiting.push(start);
    });
}

/** `work`'s result, or undefined when it fails or takes longer than `ms`. */
export async function withinBudget<T>(work: () => Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** A shown hunk's added and deleted lines, for its header (lib/diff-gaps.ts `hunkCounts`). */
const hunkCountsOf = (hunk: GapHunk) => {
  const { added, deleted } = hunkCounts(hunk);
  return { added, deleted };
};

function stripMechanism(scene: NonNullable<ReturnType<typeof normalizeMechanism>>) {
  return {
    ...scene,
    scenarios: scene.scenarios.map((scenario) => ({
      ...scenario,
      events: scenario.events.map(omitEvidence),
    })),
  };
}

/**
 * A hunk's pre-rendered HTML without what Pierre repeats in every one: its icon sprite (the shown hunks use none) and
 * its stylesheets, which go to `styles` once.
 */
export function splitDiffHtml(html: string, styles: Set<string>): string {
  return html
    .replace(/^\s*<svg data-icon-sprite[\s\S]*?<\/svg>/, '')
    // An inline explanation's annotation slot, as a plain mark the reader turns back into the slot (a <slot> is not
    // plain highlighted code: lib/explanation-snapshot.ts `isPlainDiffHtml`).
    .replace(/<slot name="(annotation-(?:additions|deletions)-\d{1,7})"><\/slot>/g, '<span data-annotation-slot="$1"></span>')
    .replace(/<style[^>]*>([\s\S]*?)<\/style>/g, (_match, css: string) => {
      styles.add(css);
      return '';
    })
    .trim();
}

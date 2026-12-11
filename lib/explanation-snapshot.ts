import type { DefinitionKind } from './syntax-scope';
import { MAX_OPEN_POINT_LENGTH } from './open-points';
import { MAX_EXPLANATION_CANT_TELL, MAX_SECTION_CANT_TELL } from './explanation-cant-tell';
import { DIAGRAM_KINDS, normalizeExplanationDiagram, type DiagramKind, type DiagramLink } from './explanation-diagrams';
import type { DependencyDiagramData, SummaryPart } from './dependency-graph-display';
import type { GraphEdge, GraphNode } from './dependency-graph';
import type { SvgIllustration } from './svg-illustration';
import { normalizeMechanism, type MechanismScene } from './mechanism';
import { normalizeD2Diagram } from './diagram-spec';
import type { D2DiagramSpec } from './types';
import type { CodePalette } from './code-palette';
import { showHiddenCharacters } from './visible-characters';
import type { MigrationReport } from './schema-diff';
import { validateSnapshotSchema } from './explanation-snapshot-schema';
import { BRIEF_MAX_IDEAS, BRIEF_MAX_TAKEAWAYS, type ExplanationBrief } from './explanation-brief';
import { isHunkTag } from './hunk-tags';
import { FENCE_CAPS, readFenceCards, type FenceCard } from './fences';

/**
 * An explanation snapshot: what the Explanation tab shows for one scope (a PR or a stack), as one versioned,
 * self-contained JSON value. "Export as HTML" inlines it in a file with the static reader (src/explanation-reader.tsx);
 * a shared link will encrypt and upload the same value. It never holds chat, local notes, drafts, review decisions or
 * viewed state, and building it makes no model call (lib/explanation-snapshot-build.ts).
 *
 * A snapshot is untrusted input wherever it is read: `validateExplanationSnapshot` rebuilds it from known fields,
 * drops the rest, and rejects malformed data. Its SVG and HTML strings are sanitized again when they are shown
 * (lib/snapshot-sanitize.ts).
 */
export const SNAPSHOT_FORMAT = 'gnosis-explanation';
export const SNAPSHOT_VERSION = 1;

/** Diffs: each section's code, pre-highlighted. None: no diff or code text anywhere in the snapshot. */
export type SnapshotCode = 'diffs' | 'none';

export interface SnapshotPr {
  number: number;
  title: string;
  url: string;
  repo: string;
  author?: string;
  headSha?: string;
}

export interface SnapshotMeta {
  /** The PR's title, or the stack's. */
  title: string;
  /** `owner/name` of the PR, or of the stack's first PR. */
  repo: string;
  author: string;
  /** The PRs in scope: one, or each PR of a stack. */
  prs: SnapshotPr[];
  scope: 'pr' | 'stack';
  headSha?: string;
  baseSha?: string;
  /** When the explanation was written (ISO). */
  generatedAt?: string;
  /** When the snapshot was built (ISO). */
  exportedAt: string;
  gnosisVersion: string;
  code: SnapshotCode;
}

/** A diagram's drawing for each theme. `topToBottom` is the same diagram turned for a narrow column. */
export interface SnapshotSvgs {
  light: string;
  dark: string;
  topToBottom?: { light: string; dark: string };
}

/** A D2 diagram's rendered frames for each theme (lib/d2.ts `D2Render`). */
export interface SnapshotD2Frame {
  id: string;
  name: string;
  animated: boolean;
  svg: string;
  entities: { id: string; label: string; src?: string; dst?: string; emphasized: boolean }[];
  notes: { subject: string; text: string }[];
  layoutId?: string;
}

export interface SnapshotDiagram {
  id: string;
  kind: DiagramKind;
  title: string;
  question: string;
  takeaway: string;
  /** A sequence or architecture: its Mermaid source (for the text version and hover) and its drawings. */
  mermaid?: { source: string; svg: SnapshotSvgs };
  /** An illustration already generated: shown in a sandboxed frame, as in the app. */
  illustration?: SvgIllustration;
  /** Node → code in this page. Absent with `code: 'none'`. */
  links?: DiagramLink[];
  /** Built from the code, not drawn by a model: the dependency graph (lib/dependency-graph.ts). */
  computed?: true;
  /** The dependency graph's view (lib/dependency-graph-display.ts): its summary, folds and list are read from it. */
  dependency?: SnapshotDependency;
}

/** A dependency graph view, with the pictures of its folds opened. */
export interface SnapshotDependency extends DependencyDiagramData {
  /** Each combination of open folds the export drew (`mermaid` is the one with none open). */
  variants?: { open: string[]; svg: SnapshotSvgs }[];
}

/** A walkthrough or map drawn with D2 in an older explanation, pre-rendered. */
export interface SnapshotD2 {
  spec: D2DiagramSpec;
  frames: { light: SnapshotD2Frame[]; dark: SnapshotD2Frame[] };
}

/** One crumb of a hunk's breadcrumb (lib/syntax-scope.ts `SyntaxDefinition`): what the tab's header shows of it. */
export interface SnapshotCrumb {
  kind: string;
  name: string;
  crumb: string;
  /** The kind word that starts `crumb`, tinted as a keyword. */
  keyword?: string;
}

/**
 * Where a hunk is (lib/hunk-scopes.ts): the definitions around it, outermost first, from the file's tree-sitter
 * definitions or, `provisional`, from the patch's hunk header; or outside every definition of a parsed file.
 */
export type SnapshotScope = { provisional?: boolean; crumbs: SnapshotCrumb[] } | { topLevel: true };

/**
 * A name in a hunk's row that ⌘-click follows (lib/diff-symbol-jump.ts): the row by its line on its side, the name's
 * columns in the row's text, and where it goes, an in-page line (`#s=2&line=R12&path=…`) or its lines on GitHub.
 */
export interface SnapshotSymbol {
  line: number;
  side: 'after' | 'before';
  start: number;
  end: number;
  target: string;
  /**
   * The symbol's review item id (`class:Store>method:flush`, lib/symbol-links.ts `SymbolLinkTarget`), as the file
   * outlines name their entries: the reader's peek lists the sections whose outline changes it. Absent in older files.
   */
  id?: string;
}

/**
 * A note in a hunk, as the tab's diff shows it when "Inline explanations" is on: a symbol's note (lib/symbol-notes.ts,
 * components/SymbolNoteView.tsx) or, in an explanation written before symbol notes, a line's note
 * (lib/inline-explanations.ts, components/InlineCodeExplanation.tsx). `at` is where it goes: above the hunk's first row
 * (`lead`, a symbol note only), or under a row, by its line on its side; the hunk's HTML holds that row's annotation
 * slot (`data-annotation-slot`), and a note without one shows nothing. Absent in older files.
 */
export type SnapshotNote = (
  | {
      kind: 'symbol';
      /** The note's content key (lib/symbol-notes.ts `symbolNoteKey`): what its collapsed state is kept by. */
      key: string;
      /** Its name with the definitions around it, `Store.save`. */
      name: string;
      change: 'added' | 'modified' | 'deleted';
      /** Where the symbol starts, on its side (lib/symbol-notes.ts `SymbolNote`): the note view marks it. */
      side: 'after' | 'before';
      start: number;
      does: string;
      changed?: string;
    }
  | { kind: 'line'; text: string }
) & {
  at: 'lead' | { side: 'after' | 'before'; line: number };
  /** Its inline code spans that name a changed symbol, as the tab links them (components/SymbolLink.tsx). */
  links?: SnapshotNoteLink[];
};

/** A code span of a note that names a changed symbol: where it goes (a symbol target), and the name and file it says. */
export interface SnapshotNoteLink {
  code: string;
  target: string;
  name: string;
  path: string;
  /** The symbol's kind, for its link's glyph; absent when not known, and in older exports. */
  kind?: DefinitionKind;
}

/** The annotation slot a note under a row fills (Pierre's `getLineAnnotationName`), as the hunk's HTML marks it. */
export const noteSlot = (at: { side: 'after' | 'before'; line: number }) => `annotation-${at.side === 'after' ? 'additions' : 'deletions'}-${at.line}`;
export const NOTE_SLOT = /^annotation-(?:additions|deletions)-\d{1,7}$/;

/** The reader's fragment for a line of a section's code: `R` for a new-side line, `L` for an old one. */
export function snapshotLineHref(section: number, path: string, side: 'after' | 'before', line: number): string {
  return `#s=${section}&line=${side === 'after' ? 'R' : 'L'}${line}&path=${encodeURIComponent(path)}`;
}

/** An in-page symbol target: a line of a section's code. */
export const SNAPSHOT_LINE = /^#s=(\d{1,3})&line=[RL]\d{1,7}&path=[^&#\s]{1,2000}$/;
/** A symbol's lines on GitHub: a blob at a commit, in one of the export's repositories. */
export const GITHUB_BLOB = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/blob\/[0-9a-f]{7,64}\/[^?#\s]+#L\d+(?:-L\d+)?$/;

/**
 * Where a change a section leaves out went (#563, lib/diff-gaps.ts `HiddenTarget`): another section of this export, by
 * its number here, with the slices' names and the line to land on; or the code no section shows.
 */
export type SnapshotHiddenTarget =
  | { kind: 'section'; section: number; names: string[]; line?: number; path?: string }
  | { kind: 'outside'; lines: number; side: 'before' | 'after'; start: number; end: number };

/**
 * A gap of a section's code that holds changes it does not show (#563, lib/diff-gaps.ts `markHidden`, `markElsewhere`):
 * where each went, and whether another block of the same file in this section shows one (with its line).
 */
export interface SnapshotGap {
  hiddenIn?: SnapshotHiddenTarget[];
  elsewhere?: { line?: number };
  /** It also holds changes a section shows that is not in the export (a draft): hidden, with no place to name. */
  unnamed?: true;
}

/** One hunk as the section shows it: its first lines and counts, and Pierre's pre-highlighted HTML. */
export interface SnapshotHunk {
  oldStart: number;
  newStart: number;
  oldLines: number;
  newLines: number;
  /** Its added and deleted lines, for its header's counts and lines (lib/diff-gaps.ts `hunkCounts`, `hunkRange`). */
  added?: number;
  deleted?: number;
  /** Its breadcrumb, for its header. */
  scope?: SnapshotScope;
  /** Its names that ⌘-click follows. */
  symbols?: SnapshotSymbol[];
  /** The gap above it, when it holds changes the section shows elsewhere or leaves out. */
  gap?: SnapshotGap;
  /** Its inline explanations, in the order the tab stacks them. */
  notes?: SnapshotNote[];
  /**
   * Its code-class tag (lib/hunk-tags.ts), as the tab's header shows it, with the explanation's place for the count
   * line's jumps. Absent from files exported before tags, and from hunks with none.
   */
  tag?: SnapshotHunkTag;
  html: string;
}

/** A hunk's code-class tag in a snapshot. */
export interface SnapshotHunkTag {
  tag: import('./hunk-tags').HunkTag;
  secondary?: import('./hunk-tags').HunkTag;
  source: import('./hunk-tags').HunkTagSource;
  /** The place the count line jumps to: `a41` or `b12`. */
  at?: string;
}

/**
 * An entry of a file's outline of changed symbols (components/DiffOutline.tsx, lib/outline-listing.ts): the definition
 * as its crumb shows it, the definitions around it, its change and counts, and its first changed line to go to.
 */
export interface SnapshotOutlineSymbol {
  /** Its path of kinds and names (lib/symbol-outline.ts): `@top` for the top level, `…>@body` for a container's body. */
  id: string;
  change: 'added' | 'modified' | 'removed';
  kind: string;
  name: string;
  crumb: string;
  keyword?: string;
  parents: SnapshotCrumb[];
  side: 'after' | 'before';
  line: number;
  added: number;
  deleted: number;
}

/** A symbol of the "Symbols" line under a section's prose (lib/section-symbols.ts `SectionSymbol`). */
export interface SnapshotSectionSymbol {
  name: string;
  change: 'added' | 'modified' | 'removed';
  path: string;
  side: 'after' | 'before';
  line: number;
}

export interface SnapshotFile {
  path: string;
  previousPath?: string;
  status?: 'added' | 'deleted' | 'modified' | 'renamed';
  additions: number;
  deletions: number;
  /** The file type icon for the dark code-tier header, as an SVG data URL (lib/file-icons.ts). */
  icon?: { name: string; dark: string };
  /** The file's outline of changed symbols, when the tab has one: the file has a grammar and was parsed. */
  outline?: SnapshotOutlineSymbol[];
  /** The hunks the section shows, in order; the unchanged lines between them are a gap. */
  hunks: SnapshotHunk[];
  /** The gap after the last hunk, when it holds changes the section shows elsewhere or leaves out. */
  trailingGap?: SnapshotGap;
}

/**
 * A code excerpt from the section's prose (lib/explanation-excerpts.ts), pre-highlighted as the Explanation tab draws it
 * (components/ExplanationExcerpt.tsx). The prose keeps an ```excerpt fence whose only line is the excerpt's id; the
 * reader draws the excerpt there.
 */
export interface SnapshotExcerpt {
  id: string;
  /** The file's path in its repository. */
  path: string;
  /** after: new-side (head) lines; before: base-side lines, for deleted code. */
  side: 'after' | 'before';
  start: number;
  end: number;
  additions: number;
  deletions: number;
  /** Each hunk the excerpt shows (almost always one), pre-highlighted; the unchanged lines between them are a gap. */
  hunks: SnapshotHunk[];
}

export interface SnapshotSection {
  id: string;
  /** The section's id across versions (lib/section-ids.ts): `#s=3&sid=…` finds it in a later export too. */
  stableId?: string;
  title: string;
  /**
   * Markdown. A resolved excerpt fence names one of `excerpts` by id; one that could not be drawn is a plain diff block.
   * With `code: 'none'` every code block is removed.
   */
  narrative: string;
  details?: string;
  /** The prose's code excerpts, pre-highlighted. Absent with `code: 'none'`. */
  excerpts?: SnapshotExcerpt[];
  /** "What to check". */
  checks: string[];
  diagrams: SnapshotDiagram[];
  d2?: SnapshotD2;
  mechanism?: MechanismScene;
  files: SnapshotFile[];
  /** Sections (1-based) that show this section's code. */
  shownIn?: number[];
  /** The symbols its code changes, as the tab's "Symbols" line under the prose lists them. Absent with `code: 'none'`. */
  symbols?: SnapshotSectionSymbol[];
  /**
   * The schema view of its Postgres migrations (components/SchemaDiffCards.tsx), first in its diagram stack: reports
   * drawn by code, and from the model path only what code verified. Absent with `code: 'none'`.
   */
  schema?: MigrationReport[];
  /** What the section could not determine (lib/explanation-cant-tell.ts): Markdown sentences at the end of its text. */
  cantTell?: string[];
}

export interface ExplanationSnapshot {
  format: typeof SNAPSHOT_FORMAT;
  version: typeof SNAPSHOT_VERSION;
  meta: SnapshotMeta;
  /** The change overview. Absent for a single-section explanation, which has none. */
  overview?: { summary: string; diagrams: SnapshotDiagram[] };
  terms?: Record<string, { name: string; text: string; sectionId?: string }>;
  /** The verification note, as text (lib/explanation-verification.ts): what the explanation read and checked. */
  verification?: string;
  /** "Open points a reviewer may want to raise" (lib/research-pipeline.ts): Markdown questions, shown under the overview. */
  openPoints?: string[];
  /**
   * What the explanation as a whole could not determine (lib/explanation-cant-tell.ts): Markdown sentences, shown in the
   * Brief as "What this can't tell you". Absent when there are none, and in files exported before them.
   */
  cantTell?: string[];
  /**
   * The Brief (lib/explanation-brief.ts), its prose prepared as the overview's is: section 0 shows it in place of the
   * overview's summary. Absent when the explanation has none; a file exported before the Brief has none either and
   * opens as it always did.
   */
  brief?: ExplanationBrief;
  /**
   * Fences (lib/fences.ts): guards the PR removes that earlier fixes added, as the tab's line and notes show them. The
   * reader shows the line under the Brief or overview, and each card under it. Absent without cards.
   */
  fences?: FenceCard[];
  sections: SnapshotSection[];
  /** The diffs' syntax theme and the palette its file headers and gap bars take (lib/code-palette.ts). */
  codeTheme?: {
    name: string;
    palette?: CodePalette;
    /** Pierre's stylesheets for the diffs (its core, the theme, and ChangesDiff's `CHANGES_CSS`), once for all hunks. */
    styles?: string[];
  };
}

// ── Validation ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Limits of a valid snapshot: a shared link allows 10 MB compressed, so anything near these is malformed. */
export const SNAPSHOT_LIMITS = {
  sections: 200,
  filesPerSection: 200,
  hunksPerFile: 400,
  /** Names a hunk links (lib/explanation-snapshot-symbols.ts keeps 400), and crumbs a breadcrumb keeps (12). */
  symbolsPerHunk: 400,
  crumbs: 12,
  /** A section's excerpts (lib/explanation-excerpts.ts keeps 2 for the narrative and its details). */
  excerptsPerSection: 8,
  /** A place's diagrams (lib/explanation-diagrams.ts keeps 4); a single section also shows the overview's: 4 + 4. */
  diagramsPerPlace: 4,
  diagramsMerged: 8,
  /** A file's outline entries, the symbols under a section's prose, and where a gap's hidden changes went. */
  outlinePerFile: 1000,
  sectionSymbols: 4000,
  hiddenTargets: 100,
  sliceNames: 200,
  /** A dependency graph view's nodes and edges (the app shows at most 60 nodes, and an old place for each moved one), and its drawings with folds open. */
  dependencyNodes: 400,
  dependencyEdges: 4000,
  dependencyVariants: 8,
  /** A dependency graph view's quiet notes (the overview's tests left out, hub notes) and summary parts. */
  dependencyNotes: 20,
  dependencySummary: 8,
  /** A section's migrations with a schema view. */
  schemaReports: 50,
  /** A hunk's inline explanations, and the linked code spans of one (lib/symbol-notes.ts keeps 120 per explanation). */
  notesPerHunk: 50,
  noteLinks: 20,
  checks: 30,
  terms: 200,
  prs: 50,
  text: 200_000,
  svg: 4_000_000,
  html: 4_000_000,
  total: 60_000_000,
} as const;

class Invalid extends Error {}
const fail = (message: string): never => {
  throw new Invalid(message);
};
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const object = (v: unknown, what: string) => (isObject(v) ? v : fail(`${what} is not an object`));
function string(v: unknown, what: string, limit: number = SNAPSHOT_LIMITS.text): string {
  if (typeof v !== 'string') return fail(`${what} is not text`);
  if (v.length > limit) return fail(`${what} is too long`);
  return v;
}
const optionalString = (v: unknown, what: string, limit?: number) => (v === undefined ? undefined : string(v, what, limit));
function list(v: unknown, what: string, limit: number): unknown[] {
  if (!Array.isArray(v)) return fail(`${what} is not a list`);
  if (v.length > limit) return fail(`${what} has too many items`);
  return v;
}
function count(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return fail(`${what} is not a count`);
  return v;
}
const sha = (v: unknown, what: string) => {
  const value = optionalString(v, what, 64);
  if (value !== undefined && !/^[0-9a-f]{4,64}$/i.test(value)) fail(`${what} is not a commit`);
  return value;
};
const date = (v: unknown, what: string) => {
  const value = optionalString(v, what, 40);
  if (value !== undefined && Number.isNaN(Date.parse(value))) fail(`${what} is not a date`);
  return value;
};
/**
 * A PR's page and nothing else: `https://<host>/<owner>/<repo>/pull/<n>`, with no credentials, query or fragment. A git
 * remote URL can carry a token, and a local path names the reader's machine; neither may be in a snapshot.
 */
const prUrl = (v: unknown, what: string) => {
  const value = string(v, what, 2000);
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {
    url = undefined;
  }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !/^\/[\w.-]+\/[\w.-]+\/pull\/\d+\/?$/.test(url.pathname))
    fail(`${what} is not a PR's page`);
  return value;
};
const repoName = (v: unknown, what: string) => {
  const value = string(v, what, 300);
  if (!/^[\w.-]+\/[\w.-]+$/.test(value)) fail(`${what} is not owner/name`);
  return value;
};
const defined = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

function validatePr(v: unknown, i: number): SnapshotPr {
  const pr = object(v, `PR ${i + 1}`);
  return defined({
    number: count(pr.number, 'PR number'),
    title: string(pr.title, 'PR title', 1000),
    url: prUrl(pr.url, 'PR link'),
    repo: repoName(pr.repo, 'PR repository'),
    author: optionalString(pr.author, 'PR author', 200),
    headSha: sha(pr.headSha, 'PR head'),
  });
}

function validateMeta(v: unknown): SnapshotMeta {
  const meta = object(v, 'meta');
  const code = meta.code === 'diffs' || meta.code === 'none' ? meta.code : fail('meta.code is unknown');
  const scope = meta.scope === 'pr' || meta.scope === 'stack' ? meta.scope : fail('meta.scope is unknown');
  const prs = list(meta.prs, 'meta.prs', SNAPSHOT_LIMITS.prs).map(validatePr);
  if (!prs.length) fail('meta.prs is empty');
  return defined({
    title: string(meta.title, 'meta.title', 1000),
    repo: repoName(meta.repo, 'meta.repo'),
    author: string(meta.author, 'meta.author', 200),
    prs,
    scope,
    headSha: sha(meta.headSha, 'meta.headSha'),
    baseSha: sha(meta.baseSha, 'meta.baseSha'),
    generatedAt: date(meta.generatedAt, 'meta.generatedAt'),
    exportedAt: date(meta.exportedAt, 'meta.exportedAt') ?? fail('meta.exportedAt is missing'),
    gnosisVersion: string(meta.gnosisVersion, 'meta.gnosisVersion', 60),
    code,
  });
}

const svgString = (v: unknown, what: string) => {
  const value = string(v, what, SNAPSHOT_LIMITS.svg);
  if (!/^\s*<svg[\s>]/i.test(value)) fail(`${what} is not an SVG`);
  return value;
};

function validateSvgs(v: unknown, what: string): SnapshotSvgs {
  const svgs = object(v, what);
  const turned = svgs.topToBottom === undefined ? undefined : object(svgs.topToBottom, `${what} top to bottom`);
  return defined({
    light: svgString(svgs.light, `${what} light`),
    dark: svgString(svgs.dark, `${what} dark`),
    topToBottom: turned && { light: svgString(turned.light, `${what} turned light`), dark: svgString(turned.dark, `${what} turned dark`) },
  });
}

function validateDiagram(v: unknown, code: SnapshotCode): SnapshotDiagram {
  const value = object(v, 'diagram');
  const kind = (DIAGRAM_KINDS as readonly unknown[]).includes(value.kind) ? (value.kind as DiagramKind) : fail('diagram kind is unknown');
  const mermaid = value.mermaid === undefined ? undefined : object(value.mermaid, 'diagram drawing');
  // The overview's dependency list, too large to draw, has its view and no drawing (lib/dependency-graph.ts).
  const listOnly = value.computed === true && isObject(value.dependency) && value.dependency.listOnly === true && !mermaid && value.illustration === undefined;
  // The app's own checks: a Mermaid source that could configure the renderer, or an illustration out of bounds, is out.
  const checked = normalizeExplanationDiagram({
    id: value.id,
    kind,
    title: value.title,
    question: value.question,
    takeaway: value.takeaway,
    status: 'ready',
    ...(mermaid ? { mermaid: mermaid.source } : listOnly ? { mermaid: 'flowchart LR' } : {}),
    ...(value.illustration !== undefined ? { svgIllustration: value.illustration } : {}),
    ...(code === 'diffs' && value.links !== undefined ? { links: value.links } : {}),
    ...(value.computed === true ? { computed: true } : {}),
  });
  if (!checked) return fail('diagram is malformed');
  if (mermaid && !checked.mermaid) fail('diagram drawing is malformed');
  if (value.illustration !== undefined && !checked.svgIllustration) fail('illustration is malformed');
  if (!checked.mermaid && !checked.svgIllustration) fail('diagram has nothing to show');
  return defined({
    id: checked.id,
    kind: checked.kind,
    title: checked.title,
    question: checked.question,
    takeaway: checked.takeaway,
    mermaid: !listOnly && checked.mermaid && mermaid ? { source: checked.mermaid, svg: validateSvgs(mermaid.svg, 'diagram drawing') } : undefined,
    illustration: checked.svgIllustration && (code === 'none' ? withoutEvidence(checked.svgIllustration) : checked.svgIllustration),
    links: code === 'diffs' && checked.links?.length ? checked.links : undefined,
    computed: checked.computed,
    dependency: checked.computed && value.dependency !== undefined ? validateDependency(value.dependency, code) : undefined,
  });
}

const NODE_STATUSES = ['added', 'removed', 'moved', 'changed', 'context'] as const;
const EDGE_STATUSES = ['added', 'removed', 'unchanged'] as const;
const SUMMARY_KINDS = ['modules', 'definitions', 'imports', 'calls', 'moved', 'cycles'] as const;
const oneOf = <T extends string>(v: unknown, values: readonly T[], what: string): T => ((values as readonly unknown[]).includes(v) ? (v as T) : fail(`${what} is unknown`));

/** A dependency graph view: known fields only, within limits; no file or line to link to without code. */
function validateDependency(v: unknown, code: SnapshotCode): SnapshotDependency {
  const value = object(v, 'dependency graph');
  const nodes = list(value.nodes, 'dependency nodes', SNAPSHOT_LIMITS.dependencyNodes).map((raw): GraphNode => {
    const node = object(raw, 'dependency node');
    return defined({
      id: string(node.id, 'dependency node id', 2000),
      label: string(node.label, 'dependency node label', 500),
      detail: optionalString(node.detail, 'dependency node detail', 2000),
      path: code === 'diffs' ? optionalString(node.path, 'dependency node path', 2000) : undefined,
      line: code === 'diffs' && node.line !== undefined ? count(node.line, 'dependency node line') : undefined,
      status: oneOf(node.status, NODE_STATUSES, 'dependency node status'),
      movedFrom: optionalString(node.movedFrom, 'dependency node move', 2000),
      renamed: node.renamed === true ? (true as const) : undefined,
      cycle: node.cycle === true ? true : undefined,
    });
  });
  const edges = list(value.edges, 'dependency edges', SNAPSHOT_LIMITS.dependencyEdges).map((raw): GraphEdge => {
    const edge = object(raw, 'dependency edge');
    return defined({
      from: string(edge.from, 'dependency edge', 2000),
      to: string(edge.to, 'dependency edge', 2000),
      status: oneOf(edge.status, EDGE_STATUSES, 'dependency edge status'),
      cycle: edge.cycle === true ? true : undefined,
      count: edge.count === undefined ? undefined : count(edge.count, 'dependency edge count'),
    });
  });
  const variants =
    value.variants === undefined
      ? undefined
      : list(value.variants, 'dependency drawings', SNAPSHOT_LIMITS.dependencyVariants).map((raw) => {
          const variant = object(raw, 'dependency drawing');
          return {
            open: list(variant.open, 'open folds', SNAPSHOT_LIMITS.dependencyVariants).map((id) => string(id, 'open fold', 2100)),
            svg: validateSvgs(variant.svg, 'dependency drawing'),
          };
        });
  return defined({
    view: oneOf(value.view, ['modules', 'calls'] as const, 'dependency view'),
    nodes,
    edges,
    cycles: value.cycles === undefined ? undefined : count(value.cycles, 'dependency cycles'),
    summary:
      value.summary === undefined
        ? undefined
        : list(value.summary, 'dependency summary', SNAPSHOT_LIMITS.dependencySummary).map((raw): SummaryPart => {
            const part = object(raw, 'dependency summary part');
            return {
              kind: oneOf(part.kind, SUMMARY_KINDS, 'dependency summary kind'),
              count: count(part.count, 'dependency summary count'),
              noun: string(part.noun, 'dependency summary noun', 40),
              added: count(part.added, 'dependency summary count'),
              removed: count(part.removed, 'dependency summary count'),
            };
          }),
    notes: value.notes === undefined ? undefined : list(value.notes, 'dependency notes', SNAPSHOT_LIMITS.dependencyNotes).map((note) => string(note, 'dependency note', 2000)),
    listOnly: value.listOnly === true ? (true as const) : undefined,
    variants,
  });
}

/** A copy without its click-to-code target. */
export function omitEvidence<T extends { evidence?: unknown }>(item: T): Omit<T, 'evidence'> {
  const copy = { ...item };
  delete copy.evidence;
  return copy;
}

/** An illustration with no click-to-code: its frames' and its map's evidence removed. */
export function withoutEvidence(illustration: SvgIllustration): SvgIllustration {
  return {
    ...illustration,
    scenarios: illustration.scenarios.map((scenario) => ({
      ...scenario,
      frames: scenario.frames.map(omitEvidence),
    })),
    ...(illustration.exploration
      ? {
          exploration: {
            ...illustration.exploration,
            entities: illustration.exploration.entities.map(omitEvidence),
            relationships: illustration.exploration.relationships.map(omitEvidence),
          },
        }
      : {}),
  };
}

function validateD2Frame(v: unknown): SnapshotD2Frame {
  const frame = object(v, 'D2 frame');
  return defined({
    id: string(frame.id, 'D2 frame id', 200),
    name: string(frame.name, 'D2 frame name', 300),
    animated: frame.animated === true,
    svg: svgString(frame.svg, 'D2 frame'),
    entities: list(frame.entities, 'D2 entities', 500).map((e) => {
      const entity = object(e, 'D2 entity');
      return defined({
        id: string(entity.id, 'D2 entity id', 300),
        label: string(entity.label, 'D2 entity label', 300),
        src: optionalString(entity.src, 'D2 entity source', 300),
        dst: optionalString(entity.dst, 'D2 entity target', 300),
        emphasized: entity.emphasized === true,
      });
    }),
    notes: list(frame.notes, 'D2 notes', 100).map((n) => {
      const note = object(n, 'D2 note');
      return { subject: string(note.subject, 'D2 note subject', 300), text: string(note.text, 'D2 note', 2000) };
    }),
    layoutId: optionalString(frame.layoutId, 'D2 layout', 200),
  });
}

function validateD2(v: unknown, code: SnapshotCode): SnapshotD2 {
  const d2 = object(v, 'D2 diagram');
  const spec = normalizeD2Diagram(d2.spec) ?? fail('D2 diagram is malformed');
  const frames = object(d2.frames, 'D2 frames');
  return {
    spec: code === 'none' && spec.steps ? { ...spec, steps: spec.steps.map(omitEvidence) } : spec,
    frames: {
      light: list(frames.light, 'D2 light frames', 24).map(validateD2Frame),
      dark: list(frames.dark, 'D2 dark frames', 24).map(validateD2Frame),
    },
  };
}

/** What a symbol target may name: the export's sections, and its repositories on GitHub. */
export interface LinkScope {
  sections: number;
  repos: readonly string[];
}

const KINDS = new Set(['function', 'method', 'property', 'class', 'interface', 'struct', 'enum', 'impl', 'trait', 'module', 'type', 'macro', 'test', 'key']);
/** A definition kind a crumb may name (lib/syntax-scope.ts `DefinitionKind`). */
export const isCrumbKind = (kind: string) => KINDS.has(kind);
function validateScope(v: unknown): SnapshotScope {
  const scope = object(v, 'hunk scope');
  if (scope.topLevel === true) return { topLevel: true };
  const crumbs = list(scope.crumbs, 'hunk crumbs', SNAPSHOT_LIMITS.crumbs).map(validateCrumb);
  if (!crumbs.length) fail('hunk scope has no crumbs');
  return defined({ provisional: scope.provisional === true ? true : undefined, crumbs });
}

/** Whether a symbol's target is a line of one of the export's sections, or a GitHub blob in one of its repositories. */
export function isSnapshotTarget(target: string, links: LinkScope): boolean {
  if (target.length > SYMBOL_TARGET_MAX) return false;
  const line = SNAPSHOT_LINE.exec(target);
  if (line) return Number(line[1]) >= 1 && Number(line[1]) <= links.sections;
  const blob = GITHUB_BLOB.exec(target);
  return !!blob && links.repos.includes(blob[1]);
}
/** The longest target, and the farthest column, a symbol may have: the builder keeps to them too. */
export const SYMBOL_TARGET_MAX = 2400;
export const SYMBOL_COLUMN_MAX = 10_000;
/** What a crumb's text may hold. */
export const CRUMB_TEXT_MAX = 300;
export const CRUMB_KEYWORD_MAX = 40;
/** What an outline entry's id may hold (its path of kinds and names), and a section symbol's qualified name. */
export const OUTLINE_ID_MAX = 2000;
export const SECTION_SYMBOL_NAME_MAX = 1000;
/**
 * The longest open point a snapshot holds: the tab's length, each character possibly a hidden-character marker (at
 * most 10 long, `[U+10FFFF]`), and room for symbol link targets.
 */
export const OPEN_POINT_MAX = MAX_OPEN_POINT_LENGTH * 10 + 4000;
/**
 * The longest "Can't tell" item a snapshot holds (lib/explanation-cant-tell.ts): a sentence that may quote two section
 * titles or a cut open question, each character possibly a hidden-character marker, and room for symbol link targets.
 */
export const CANT_TELL_MAX = 30_000;
/** A list of "Can't tell" items: absent stays absent, an empty list reads as none. */
const cantTellList = (v: unknown, what: string, limit: number): string[] | undefined => {
  if (v === undefined) return undefined;
  const items = list(v, what, limit).map((item) => string(item, `${what} item`, CANT_TELL_MAX));
  return items.length ? items : undefined;
};

function symbolTarget(v: unknown, links: LinkScope): string {
  const target = string(v, 'symbol target', SYMBOL_TARGET_MAX);
  if (!isSnapshotTarget(target, links)) fail('symbol target is not in this export');
  return target;
}

function validateSymbol(v: unknown, links: LinkScope): SnapshotSymbol {
  const symbol = object(v, 'symbol');
  const side = symbol.side === 'after' || symbol.side === 'before' ? symbol.side : fail('symbol side is unknown');
  const line = count(symbol.line, 'symbol line');
  const start = count(symbol.start, 'symbol start');
  const end = count(symbol.end, 'symbol end');
  if (line < 1 || end <= start || end > SYMBOL_COLUMN_MAX) fail('symbol columns are out of range');
  return defined({ line, side, start, end, target: symbolTarget(symbol.target, links), id: optionalString(symbol.id, 'symbol id', OUTLINE_ID_MAX) });
}

/** Fences' cards: at most one per guard candidate, each with known fields of sane length and a GitHub PR link. */
function validateFences(v: unknown): FenceCard[] {
  const raw = list(v, 'fences', FENCE_CAPS.candidates);
  for (const item of raw) {
    const card = object(item, 'fence');
    const origin = object(card.origin, 'fence origin');
    string(card.path, 'fence path', 2000);
    string(card.guard, 'fence guard', 2000);
    string(origin.title, 'fence PR title', 1000);
    if (origin.author !== undefined) string(origin.author, 'fence PR author', 200);
    prUrl(origin.url, 'fence PR');
    date(origin.mergedAt, 'fence merge time');
    sha(card.commit, 'fence commit');
  }
  const cards = readFenceCards(raw);
  if (cards.length !== raw.length) fail('a fence is malformed');
  return cards;
}

/** What a note's text may hold: a symbol note's sentences are capped at 320 characters, a line note's too. */
export const NOTE_TEXT_MAX = 2000;
const NOTE_CHANGES = ['added', 'modified', 'deleted'] as const;

function validateNote(v: unknown, links: LinkScope): SnapshotNote {
  const note = object(v, 'note');
  const at: SnapshotNote['at'] =
    note.at === 'lead'
      ? ('lead' as const)
      : (() => {
          const place = object(note.at, 'note place');
          return { side: side(place.side, 'note'), line: line(place.line, 'note line') };
        })();
  const noteLinks =
    note.links === undefined
      ? undefined
      : list(note.links, 'note links', SNAPSHOT_LIMITS.noteLinks).map((l) => {
          const link = object(l, 'note link');
          return {
            code: string(link.code, 'note link code', 300),
            target: symbolTarget(link.target, links),
            name: string(link.name, 'note link name', 300),
            path: string(link.path, 'note link path', 1000),
            // A kind the reader does not know is dropped, not a failure: the link stays, without a glyph.
            ...(typeof link.kind === 'string' && isCrumbKind(link.kind) ? { kind: link.kind as DefinitionKind } : {}),
          };
        });
  const common = defined({ at, links: noteLinks?.length ? noteLinks : undefined });
  if (note.kind === 'line') {
    // A line's note goes under its own line.
    if (at === 'lead') fail('a line note has no line');
    return { kind: 'line', text: string(note.text, 'note', NOTE_TEXT_MAX), ...common };
  }
  if (note.kind !== 'symbol') return fail('note kind is unknown');
  const noteChange = (NOTE_CHANGES as readonly unknown[]).includes(note.change) ? (note.change as (typeof NOTE_CHANGES)[number]) : fail('note change is unknown');
  return defined({
    kind: 'symbol' as const,
    key: string(note.key, 'note key', 200),
    name: string(note.name, 'note name', SECTION_SYMBOL_NAME_MAX),
    change: noteChange,
    side: side(note.side, 'note symbol'),
    start: line(note.start, 'note symbol line'),
    does: string(note.does, 'note', NOTE_TEXT_MAX),
    changed: optionalString(note.changed, 'note', NOTE_TEXT_MAX),
    ...common,
  });
}

function validateHunk(v: unknown, links: LinkScope): SnapshotHunk {
  const hunk = object(v, 'hunk');
  const oldLines = count(hunk.oldLines, 'hunk length');
  const newLines = count(hunk.newLines, 'hunk length');
  // Counts within the hunk's lengths: an added line is a new line, a deleted one an old line.
  const added = hunk.added === undefined ? undefined : count(hunk.added, 'hunk additions');
  const deleted = hunk.deleted === undefined ? undefined : count(hunk.deleted, 'hunk deletions');
  if ((added ?? 0) > newLines || (deleted ?? 0) > oldLines) fail('hunk counts exceed its lines');
  // Its unchanged lines are on both sides.
  if (added !== undefined && deleted !== undefined && oldLines - deleted !== newLines - added) fail('hunk counts do not match its lines');
  return defined({
    oldStart: count(hunk.oldStart, 'hunk start'),
    newStart: count(hunk.newStart, 'hunk start'),
    oldLines,
    newLines,
    added,
    deleted,
    scope: hunk.scope === undefined ? undefined : validateScope(hunk.scope),
    symbols:
      hunk.symbols === undefined ? undefined : list(hunk.symbols, 'hunk symbols', SNAPSHOT_LIMITS.symbolsPerHunk).map((s) => validateSymbol(s, links)),
    gap: hunk.gap === undefined ? undefined : validateGap(hunk.gap, links),
    notes: (() => {
      const notes = hunk.notes === undefined ? undefined : list(hunk.notes, 'hunk notes', SNAPSHOT_LIMITS.notesPerHunk).map((n) => validateNote(n, links));
      return notes?.length ? notes : undefined;
    })(),
    tag: hunk.tag === undefined ? undefined : validateHunkTag(hunk.tag),
    html: string(hunk.html, 'hunk', SNAPSHOT_LIMITS.html),
  });
}

const TAG_SOURCES = ['file', 'change', 'explanation'] as const;
function validateHunkTag(v: unknown): SnapshotHunkTag {
  const tag = object(v, 'hunk tag');
  if (!isHunkTag(tag.tag)) return fail('hunk tag is unknown');
  if (tag.secondary !== undefined && (!isHunkTag(tag.secondary) || tag.secondary === tag.tag)) fail('hunk secondary tag is unknown');
  const at = optionalString(tag.at, 'hunk tag place', 12);
  if (at !== undefined && !/^[ab][1-9]\d{0,7}$/.test(at)) fail('hunk tag place is not a line');
  return defined({
    tag: tag.tag,
    secondary: tag.secondary as SnapshotHunkTag['secondary'],
    source: (TAG_SOURCES as readonly unknown[]).includes(tag.source) ? (tag.source as SnapshotHunkTag['source']) : fail('hunk tag source is unknown'),
    at,
  });
}

const side = (v: unknown, what: string) => (v === 'after' || v === 'before' ? v : fail(`${what} side is unknown`));
const line = (v: unknown, what: string) => {
  const value = count(v, what);
  return value >= 1 ? value : fail(`${what} is out of range`);
};

function validateHiddenTarget(v: unknown, links: LinkScope): SnapshotHiddenTarget {
  const target = object(v, 'hidden change');
  if (target.kind === 'outside') {
    const start = line(target.start, 'hidden lines');
    const end = line(target.end, 'hidden lines');
    if (end < start) fail('hidden lines are out of order');
    return { kind: 'outside', lines: line(target.lines, 'hidden line count'), side: side(target.side, 'hidden lines'), start, end };
  }
  if (target.kind !== 'section') return fail('hidden change kind is unknown');
  const section = count(target.section, 'hidden change section');
  if (section < 1 || section > links.sections) fail('hidden change section is out of range');
  return defined({
    kind: 'section' as const,
    section,
    names: list(target.names, 'slice names', SNAPSHOT_LIMITS.sliceNames).map((name) => string(name, 'slice name', 300)),
    line: target.line === undefined ? undefined : line(target.line, 'hidden change line'),
    path: optionalString(target.path, 'hidden change path', 1000),
  });
}

function validateGap(v: unknown, links: LinkScope): SnapshotGap {
  const gap = object(v, 'gap');
  const hiddenIn = gap.hiddenIn === undefined ? undefined : list(gap.hiddenIn, 'gap targets', SNAPSHOT_LIMITS.hiddenTargets).map((t) => validateHiddenTarget(t, links));
  const elsewhere = gap.elsewhere === undefined ? undefined : object(gap.elsewhere, 'gap elsewhere');
  const unnamed = gap.unnamed === true ? true : undefined;
  if (!hiddenIn?.length && !elsewhere && !unnamed) fail('gap says nothing');
  return defined({
    hiddenIn: hiddenIn?.length ? hiddenIn : undefined,
    unnamed,
    elsewhere: elsewhere && defined({ line: elsewhere.line === undefined ? undefined : line(elsewhere.line, 'gap line') }),
  });
}

const CHANGES = ['added', 'modified', 'removed'] as const;
const change = (v: unknown, what: string) => ((CHANGES as readonly unknown[]).includes(v) ? (v as (typeof CHANGES)[number]) : fail(`${what} change is unknown`));

function validateCrumb(v: unknown): SnapshotCrumb {
  const crumb = object(v, 'crumb');
  const kind = string(crumb.kind, 'crumb kind', 20);
  if (!KINDS.has(kind)) fail('crumb kind is unknown');
  return defined({
    kind,
    name: string(crumb.name, 'crumb name', CRUMB_TEXT_MAX),
    crumb: string(crumb.crumb, 'crumb', CRUMB_TEXT_MAX),
    keyword: optionalString(crumb.keyword, 'crumb keyword', CRUMB_KEYWORD_MAX),
  });
}

function validateOutlineSymbol(v: unknown): SnapshotOutlineSymbol {
  const symbol = object(v, 'outline symbol');
  const { kind, name, crumb, keyword } = validateCrumb(symbol);
  return defined({
    id: string(symbol.id, 'outline symbol id', OUTLINE_ID_MAX),
    change: change(symbol.change, 'outline symbol'),
    kind,
    name,
    crumb,
    keyword,
    parents: list(symbol.parents, 'outline parents', SNAPSHOT_LIMITS.crumbs).map(validateCrumb),
    side: side(symbol.side, 'outline symbol'),
    line: line(symbol.line, 'outline symbol line'),
    added: count(symbol.added, 'outline symbol additions'),
    deleted: count(symbol.deleted, 'outline symbol deletions'),
  });
}

function validateSectionSymbol(v: unknown): SnapshotSectionSymbol {
  const symbol = object(v, 'section symbol');
  return {
    name: string(symbol.name, 'section symbol name', SECTION_SYMBOL_NAME_MAX),
    change: change(symbol.change, 'section symbol'),
    path: string(symbol.path, 'section symbol path', 1000),
    side: side(symbol.side, 'section symbol'),
    line: line(symbol.line, 'section symbol line'),
  };
}

/** An excerpt's id: what its fence in the prose holds. */
export const SNAPSHOT_EXCERPT_ID = /^excerpt-\d{1,4}$/;
/** Tags Pierre's highlighted HTML is made of: the reader's sanitizer keeps these and no others (lib/snapshot-sanitize.ts). */
const DIFF_TAGS = new Set(['pre', 'code', 'div', 'span']);

/**
 * Highlighted HTML that the reader's sanitizer would keep as it is: only Pierre's tags, no event handlers, links or
 * sources. The sanitizer runs again when the excerpt is shown; this rejects a forged excerpt before it gets there.
 */
export function isPlainDiffHtml(html: string): boolean {
  if (/<[!?]/.test(html)) return false;
  for (const [, tag, attributes] of html.matchAll(/<\/?\s*([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>?/g)) {
    if (!DIFF_TAGS.has(tag.toLowerCase())) return false;
    for (const [, name, value = ''] of attributes.matchAll(/([^\s=/"']+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g)) {
      const attribute = name.toLowerCase();
      if (attribute !== 'style' && !/^data-[\w-]*$/.test(attribute)) return false;
      if (/url\(|expression\(|@import|javascript:|\\/i.test(value)) return false;
    }
  }
  return true;
}
const diffHtml = (v: unknown, what: string) => {
  const html = string(v, what, SNAPSHOT_LIMITS.html);
  if (!isPlainDiffHtml(html)) fail(`${what} is not plain highlighted code`);
  return html;
};

function validateExcerpt(v: unknown, links: LinkScope): SnapshotExcerpt {
  const excerpt = object(v, 'excerpt');
  const id = string(excerpt.id, 'excerpt id', 20);
  if (!SNAPSHOT_EXCERPT_ID.test(id)) fail('excerpt id is malformed');
  const side = excerpt.side === 'after' || excerpt.side === 'before' ? excerpt.side : fail('excerpt side is unknown');
  const start = count(excerpt.start, 'excerpt start');
  const end = count(excerpt.end, 'excerpt end');
  if (start < 1 || end < start) fail('excerpt lines are out of order');
  const hunks = list(excerpt.hunks, 'excerpt hunks', 20).map((h) => {
    const hunk = validateHunk(h, links);
    return { ...hunk, html: diffHtml(hunk.html, 'excerpt') };
  });
  if (!hunks.length) fail('excerpt has no code');
  // In order and apart, as the cut gives them: a gap between two hunks is never negative.
  for (let k = 1; k < hunks.length; k++) if (hunks[k].newStart < hunks[k - 1].newStart + hunks[k - 1].newLines) fail('excerpt hunks overlap');
  return {
    id,
    path: string(excerpt.path, 'excerpt path', 1000),
    side,
    start,
    end,
    additions: count(excerpt.additions, 'excerpt additions'),
    deletions: count(excerpt.deletions, 'excerpt deletions'),
    hunks,
  };
}

/** An icon is an SVG data URL, shown in an <img>, where it can't run anything. */
function validateIcon(v: unknown): { name: string; dark: string } {
  const icon = object(v, 'file icon');
  const name = string(icon.name, 'file icon name', 80);
  const dark = string(icon.dark, 'file icon', 20_000);
  if (!/^[\w.-]+$/.test(name) || !dark.startsWith('data:image/svg+xml,')) fail('file icon is malformed');
  return { name, dark };
}

const STATUSES = ['added', 'deleted', 'modified', 'renamed'] as const;
function validateFile(v: unknown, links: LinkScope): SnapshotFile {
  const file = object(v, 'file');
  const status = file.status === undefined ? undefined : (STATUSES as readonly unknown[]).includes(file.status) ? (file.status as SnapshotFile['status']) : fail('file status is unknown');
  return defined({
    path: string(file.path, 'file path', 1000),
    previousPath: optionalString(file.previousPath, 'file path', 1000),
    status,
    additions: count(file.additions, 'file additions'),
    deletions: count(file.deletions, 'file deletions'),
    icon: file.icon === undefined ? undefined : validateIcon(file.icon),
    outline: file.outline === undefined ? undefined : list(file.outline, 'file outline', SNAPSHOT_LIMITS.outlinePerFile).map(validateOutlineSymbol),
    hunks: list(file.hunks, 'file hunks', SNAPSHOT_LIMITS.hunksPerFile).map((h) => validateHunk(h, links)),
    trailingGap: file.trailingGap === undefined ? undefined : validateGap(file.trailingGap, links),
  });
}

function validateSection(v: unknown, code: SnapshotCode, sections: number, diagramLimit: number, repos: readonly string[]): SnapshotSection {
  const section = object(v, 'section');
  const links: LinkScope = { sections, repos };
  const files = list(section.files ?? [], 'section files', SNAPSHOT_LIMITS.filesPerSection).map((f) => validateFile(f, links));
  if (code === 'none' && files.length) fail('a snapshot without code has section files');
  const excerpts = section.excerpts === undefined ? undefined : list(section.excerpts, 'section excerpts', SNAPSHOT_LIMITS.excerptsPerSection).map((e) => validateExcerpt(e, links));
  if (code === 'none' && excerpts?.length) fail('a snapshot without code has excerpts');
  if (excerpts && new Set(excerpts.map((e) => e.id)).size !== excerpts.length) fail('excerpt ids repeat');
  const shownIn =
    section.shownIn === undefined
      ? undefined
      : list(section.shownIn, 'section shown in', sections).map((n) => {
          const value = count(n, 'section number');
          return value >= 1 && value <= sections ? value : fail('section number is out of range');
        });
  const mechanism = section.mechanism === undefined ? undefined : (normalizeMechanism(section.mechanism) ?? fail('mechanism is malformed'));
  const symbols = section.symbols === undefined ? undefined : list(section.symbols, 'section symbols', SNAPSHOT_LIMITS.sectionSymbols).map(validateSectionSymbol);
  if (code === 'none' && symbols?.length) fail('a snapshot without code has section symbols');
  const schema = section.schema === undefined ? undefined : validateSchema(section.schema);
  if (code === 'none' && schema?.length) fail('a snapshot without code has schema cards');
  return defined({
    id: string(section.id, 'section id', 200),
    stableId: optionalString(section.stableId, 'section stable id', 200),
    title: string(section.title, 'section title', 1000),
    narrative: string(section.narrative, 'section narrative'),
    details: optionalString(section.details, 'section details'),
    excerpts: excerpts?.length ? excerpts : undefined,
    checks: list(section.checks ?? [], 'section checks', SNAPSHOT_LIMITS.checks).map((c) => string(c, 'check', 4000)),
    diagrams: list(section.diagrams ?? [], 'section diagrams', diagramLimit).map((d) => validateDiagram(d, code)),
    d2: section.d2 === undefined ? undefined : validateD2(section.d2, code),
    mechanism: mechanism && code === 'none' ? withoutMechanismEvidence(mechanism) : mechanism,
    files,
    shownIn: shownIn?.length ? shownIn : undefined,
    symbols: symbols?.length ? symbols : undefined,
    schema: schema?.length ? schema : undefined,
    cantTell: cantTellList(section.cantTell, "section can't tell", MAX_SECTION_CANT_TELL),
  });
}

/** A section's schema reports (lib/explanation-snapshot-schema.ts), its failure a failed snapshot. */
function validateSchema(v: unknown): MigrationReport[] {
  const reports = list(v, 'schema reports', SNAPSHOT_LIMITS.schemaReports);
  try {
    return validateSnapshotSchema(reports);
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'schema report is malformed');
  }
}

function withoutMechanismEvidence(scene: MechanismScene): MechanismScene {
  return {
    ...scene,
    scenarios: scene.scenarios.map((scenario) => ({
      ...scenario,
      events: scenario.events.map(omitEvidence),
    })),
  };
}

const HEX_OR_FUNCTION = /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab|color)\([\d\s.,%/a-z-]{1,80}\))$/i;
function validateCodeTheme(v: unknown): ExplanationSnapshot['codeTheme'] {
  const theme = object(v, 'code theme');
  const name = string(theme.name, 'code theme name', 80);
  if (!/^[\w-]+$/.test(name)) fail('code theme name is malformed');
  let palette: CodePalette | undefined;
  if (theme.palette !== undefined) {
    const raw = object(theme.palette, 'code palette');
    // A colour the theme has none for (`keyword`) is left out, as JSON leaves out undefined.
    const entries = Object.entries(raw).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => {
      if (!/^[a-zA-Z]{1,40}$/.test(key)) fail('code palette key is malformed');
      const colour = string(value, 'code palette colour', 100);
      if (!HEX_OR_FUNCTION.test(colour.trim())) fail('code palette colour is malformed');
      return [key, colour.trim()] as const;
    });
    palette = Object.fromEntries(entries) as unknown as CodePalette;
  }
  const styles =
    theme.styles === undefined
      ? undefined
      : list(theme.styles, 'diff styles', 12).map((css) => {
          const value = string(css, 'diff style', 400_000);
          // A stylesheet never loads anything: no imports, and no url() but in-page references and data.
          if (/@import/i.test(value) || /url\(\s*(?!['"]?(?:#|data:))/i.test(value) || /<\//.test(value)) fail('diff style loads content');
          return value;
        });
  return defined({ name, palette, styles });
}

/** A snapshot's Brief, rebuilt from its known fields. Throws on anything malformed. */
function validateBrief(value: unknown, sections: number, hasOverview: boolean): ExplanationBrief {
  if (!hasOverview) fail('a Brief needs an overview');
  const raw = object(value, 'brief');
  const prose = (v: unknown, what: string) => {
    const text = string(v, what, 20_000);
    if (!text.trim()) fail(`${what} is empty`);
    return text;
  };
  const ideas = list(raw.whatChanged, 'brief ideas', BRIEF_MAX_IDEAS);
  if (!ideas.length) fail('the brief has no ideas');
  const takeaways = list(raw.takeaways, 'brief takeaways', BRIEF_MAX_TAKEAWAYS);
  if (!takeaways.length) fail('the brief has no takeaways');
  return {
    headline: prose(raw.headline, 'brief headline'),
    lede: prose(raw.lede, 'brief lede'),
    whatChanged: ideas.map((item) => {
      const idea = object(item, 'brief idea');
      const section = idea.section;
      if (typeof section !== 'number' || !Number.isSafeInteger(section) || section < 1 || section > sections)
        fail('brief idea section is out of range');
      return { title: prose(idea.title, 'brief idea title'), text: prose(idea.text, 'brief idea'), section: section as number };
    }),
    why: prose(raw.why, 'brief why'),
    whatItMeans: prose(raw.whatItMeans, 'brief what it means'),
    takeaways: takeaways.map((item) => prose(item, 'brief takeaway')),
  };
}

export type SnapshotValidation = { ok: true; snapshot: ExplanationSnapshot } | { ok: false; error: string };

/**
 * A snapshot read from anywhere (the save path, a file, a link), rebuilt from its known fields. Unknown fields are
 * dropped; a wrong type, an unknown version, a broken diagram or an out-of-range value rejects the whole snapshot.
 */
export function validateExplanationSnapshot(value: unknown): SnapshotValidation {
  try {
    // Hidden characters become markers first, so the limits below count what the reader shows, and a checked snapshot
    // checks the same again.
    const root = object(withVisibleCharacters(value), 'snapshot');
    if (root.format !== SNAPSHOT_FORMAT) fail('not an explanation snapshot');
    if (root.version !== SNAPSHOT_VERSION) fail(`snapshot version ${String(root.version)} is not supported`);
    const meta = validateMeta(root.meta);
    const sectionsRaw = list(root.sections, 'sections', SNAPSHOT_LIMITS.sections);
    // One section without an overview shows the overview's diagrams with its own (lib/explanation-snapshot-build.ts).
    const merged = root.overview === undefined && sectionsRaw.length === 1;
    const diagramLimit = merged ? SNAPSHOT_LIMITS.diagramsMerged : SNAPSHOT_LIMITS.diagramsPerPlace;
    const repos = [...new Set([meta.repo, ...meta.prs.map((pr) => pr.repo)])];
    const sections = sectionsRaw.map((s) => validateSection(s, meta.code, sectionsRaw.length, diagramLimit, repos));
    if (!sections.length) fail('the snapshot has no sections');
    if (new Set(sections.map((s) => s.id)).size !== sections.length) fail('section ids repeat');
    const overview =
      root.overview === undefined
        ? undefined
        : (() => {
            const raw = object(root.overview, 'overview');
            return {
              summary: string(raw.summary, 'overview summary'),
              diagrams: list(raw.diagrams ?? [], 'overview diagrams', SNAPSHOT_LIMITS.diagramsPerPlace).map((d) => validateDiagram(d, meta.code)),
            };
          })();
    let terms: ExplanationSnapshot['terms'];
    if (root.terms !== undefined) {
      const raw = object(root.terms, 'terms');
      const entries = Object.entries(raw);
      if (entries.length > SNAPSHOT_LIMITS.terms) fail('too many terms');
      terms = Object.fromEntries(
        entries.map(([id, t]) => {
          if (!/^[\w-]{1,80}$/.test(id)) fail('term id is malformed');
          const term = object(t, 'term');
          return [
            id,
            defined({
              name: string(term.name, 'term name', 200),
              text: string(term.text, 'term', 4000),
              sectionId: optionalString(term.sectionId, 'term section', 200),
            }),
          ];
        })
      );
    }
    // The Brief needs an overview: a single section has neither.
    const brief = root.brief === undefined ? undefined : validateBrief(root.brief, sections.length, !!overview);
    // `view` (Brief · Full, removed): files exported with it still open, and it is ignored.
    const snapshot: ExplanationSnapshot = defined({
      format: SNAPSHOT_FORMAT,
      version: SNAPSHOT_VERSION,
      meta,
      overview,
      brief,
      terms,
      verification: optionalString(root.verification, 'verification note', 2000),
      openPoints:
        root.openPoints === undefined
          ? undefined
          : list(root.openPoints, 'open points', 6).map((point) => string(point, 'open point', OPEN_POINT_MAX)),
      fences: root.fences === undefined ? undefined : validateFences(root.fences),
      cantTell: cantTellList(root.cantTell, "can't tell", MAX_EXPLANATION_CANT_TELL),
      sections,
      codeTheme: root.codeTheme === undefined ? undefined : validateCodeTheme(root.codeTheme),
    });
    if (snapshotBytes(snapshot) > SNAPSHOT_LIMITS.total) fail('the snapshot is too large');
    return { ok: true, snapshot };
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, error: error.message };
    throw error;
  }
}

/**
 * Markup and data the reader does not show as text: drawings and highlighted HTML (sanitized when shown, with markers
 * in the code), stylesheets, links, colours and identifiers it looks things up by.
 */
const NOT_TEXT = new Set([
  ...['html', 'svg', 'light', 'dark', 'styles', 'url', 'palette', 'icon', 'headSha', 'baseSha', 'format', 'target'],
  // Ids and the references to them, which must match exactly: D2 entities and notes, diagram links, walkthrough steps,
  // mechanism and map nodes and edges.
  ...['id', 'sectionId', 'src', 'dst', 'subject', 'node', 'focus', 'layoutId', 'board', 'from', 'to', 'edge'],
]);

/**
 * Every string the reader shows as text, once, with bidi controls and invisible characters as visible markers
 * (lib/visible-characters.ts): titles, prose, paths, diagram text, terms, PR titles. Diagram and D2 sources are text
 * too: the stack's text version reads them.
 */
export function withVisibleCharacters<T>(value: T, key = ''): T {
  if (typeof value === 'string') return (NOT_TEXT.has(key) ? value : showHiddenCharacters(value)) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => withVisibleCharacters(item, key)) as T;
  if (!value || typeof value !== 'object' || NOT_TEXT.has(key)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, item]) => [k, withVisibleCharacters(item, k)])) as T;
}

// ── Helpers shared by the dialog, the main process and the reader ─────────────────────────────────────────────────

/** The snapshot's size as UTF-8 JSON. */
export function snapshotBytes(snapshot: ExplanationSnapshot): number {
  return new TextEncoder().encode(JSON.stringify(snapshot)).length;
}

/** "1.4 MB", "320 KB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** `<repo>-pr<N>-explanation.html`; a stack is named after its first PR. Safe on every platform. */
export function exportFileName(meta: Pick<SnapshotMeta, 'repo' | 'prs'>): string {
  const repo = (meta.repo.split('/').pop() ?? 'explanation').replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'repository';
  const number = meta.prs[0]?.number;
  return `${repo}${number ? `-pr${number}` : ''}-explanation.html`;
}

/**
 * The reader's URL fragment as key=value pairs: `#s=3` now, `#key=…&s=3` once links carry their key. Unknown keys
 * are kept, so a link's key is never dropped when the section changes.
 */
export function parseReaderFragment(hash: string): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const part of hash.replace(/^#/, '').split('&')) {
    if (!part) continue;
    const at = part.indexOf('=');
    const key = decodeFragment(at < 0 ? part : part.slice(0, at));
    if (key) pairs.set(key, decodeFragment(at < 0 ? '' : part.slice(at + 1)));
  }
  return pairs;
}
const decodeFragment = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};
export function formatReaderFragment(pairs: ReadonlyMap<string, string>): string {
  return [...pairs].map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
}

// ── Export as HTML: what the dialog warns about ──────────────────────────────────────────────────────────────────────

/** Whether each repository in scope is private, as GitHub said: null when that could not be read. */
export interface RepoPrivacy {
  repo: string;
  private: boolean | null;
}

/** The reader's size in an exported file, and each repository's privacy (src/explanation-export.ts). */
export interface ExplanationExportInfo {
  readerBytes: number;
  repos: RepoPrivacy[];
}

/**
 * The warnings the export dialog shows, one per repository that is private or whose privacy is unknown. Fail closed:
 * a repository GitHub could not answer for is treated as private.
 */
export function exportPrivacyWarnings(repos: readonly RepoPrivacy[], code: SnapshotCode): string[] {
  return repos.flatMap(({ repo, private: isPrivate }) =>
    isPrivate === false
      ? []
      : isPrivate === null
        ? [`Couldn’t check whether ${repo} is private. Treat this file as containing private code.`]
        : [
            code === 'diffs'
              ? `This file contains code from ${repo}. Anyone with the file can read it.`
              : `This file describes changes in ${repo}. Anyone with the file can read it.`,
          ]
  );
}

/**
 * The sections whose code changes a symbol: each file block of its path whose outline lists its id (the tab's outline,
 * lib/symbol-outline.ts), at the entry's first changed line. Without an id, or outlines, none: a guess by name could
 * name another symbol.
 */
export function symbolChanges(
  sections: readonly Pick<SnapshotSection, 'files'>[],
  path: string | undefined,
  id: string | undefined
): { section: number; path: string; side: 'after' | 'before'; line: number }[] {
  if (!path || !id) return [];
  return sections.flatMap((section, index) => {
    for (const file of section.files) {
      if (file.path !== path) continue;
      const entry = file.outline?.find((symbol) => symbol.id === id);
      if (entry) return [{ section: index + 1, path, side: entry.side, line: entry.line }];
    }
    return [];
  });
}

/**
 * Whether the page is still where a deep link's hold put it (within 2px): anything that moved it further, a link, a
 * script or the reader, ends the hold, which would otherwise pull the page back as content mounts.
 */
export const holdsPlace = (held: number, scrollTop: number): boolean => Math.abs(held - scrollTop) <= 2;

/**
 * What closes a section's prose in the reader: with no overview (one section), the first section carries the
 * verification note, the open points and the explanation's "Can't tell" items, as the tab does.
 */
export function sectionCloser(
  snapshot: Pick<ExplanationSnapshot, 'overview' | 'verification' | 'openPoints' | 'cantTell'>,
  index: number
): { note?: string; openPoints?: string[]; cantTell?: string[] } {
  if (snapshot.overview || index !== 0) return {};
  return { note: snapshot.verification, openPoints: snapshot.openPoints, ...(snapshot.cantTell ? { cantTell: snapshot.cantTell } : {}) };
}

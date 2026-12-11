import { fileCategory, type FileCategory } from './file-categories';
import { pathFileKinds, type FileKinds } from './file-kinds';
import type { NoiseKind } from './semantic-noise';
import { hunkRows, rangeRows, type Row } from './explanation-ranges';
import type { DiffHunk, Slide } from './types';

/**
 * Code-class tags (docs: code-class tags design, 2026-12-11): each hunk says what kind of code it is, so a reader sees
 * it at a glance and finds the risky hunks first. One primary tag per hunk, and at most one secondary, shown on hover.
 *
 * Who assigns them, fail closed:
 * 1. Rules, and the model never overrides them: test files are Tests; build, CI and dependency files are Config & build;
 *    generated files, and hunks whose every change is whitespace, formatting or comments, are Chore.
 * 2. The section writers tag the other hunks they show, from the fixed list, in their JSON (`hunkTags`). A tag outside
 *    the list is dropped, and a writer that is unsure gives none.
 * 3. A hunk no section shows (left out, or quiet in Changes) gets the rule tags only.
 *
 * A section saves its tags per shown entry (`Slide.hunkTags`, keyed by `hunkTagKey`). Changes and exports find them by
 * place: the first changed line of the entry, as Focused sections' markers do (lib/explained-markers.ts), so a hunk
 * cut differently by another view still finds its tag. Everything here is pure.
 */

export type HunkTag =
  | 'security'
  | 'data'
  | 'api'
  | 'concurrency'
  | 'behaviour'
  | 'fix'
  | 'performance'
  | 'ui'
  | 'refactor'
  | 'tests'
  | 'config'
  | 'chore';

/** Look closely (a light tint), main logic (plain), supporting (quiet). */
export type HunkTagGroup = 'look' | 'main' | 'supporting';

export interface HunkTagInfo {
  id: HunkTag;
  label: string;
  group: HunkTagGroup;
  /** One line: what the tag means, for its hover. */
  meaning: string;
}

/** The fixed list, in the order the count line and the filter menu list them. */
export const HUNK_TAGS: readonly HunkTagInfo[] = [
  { id: 'security', label: 'Security', group: 'look', meaning: 'Authentication, permissions, secrets, input validation, crypto, sandboxing.' },
  { id: 'data', label: 'Data', group: 'look', meaning: 'Schema, migrations, persistence, data shape, stored formats.' },
  { id: 'api', label: 'API', group: 'look', meaning: 'Public interfaces, endpoints, exported signatures, wire and protocol formats.' },
  { id: 'concurrency', label: 'Concurrency', group: 'look', meaning: 'Locking, async ordering, retries, timeouts, races.' },
  { id: 'behaviour', label: 'Behaviour', group: 'main', meaning: 'Core logic that changes what the code does.' },
  { id: 'fix', label: 'Fix', group: 'main', meaning: 'Corrects a defect.' },
  { id: 'performance', label: 'Performance', group: 'main', meaning: 'Speed, memory, caching.' },
  { id: 'ui', label: 'UI', group: 'main', meaning: 'What users see and interact with.' },
  { id: 'refactor', label: 'Refactor', group: 'supporting', meaning: 'Same behaviour, new shape.' },
  { id: 'tests', label: 'Tests', group: 'supporting', meaning: 'Tests, fixtures and test helpers.' },
  { id: 'config', label: 'Config & build', group: 'supporting', meaning: 'Settings, CI, dependencies, flags.' },
  { id: 'chore', label: 'Chore', group: 'supporting', meaning: 'Renames, cleanups, docs and comments, generated output.' },
];

const BY_ID = new Map(HUNK_TAGS.map((tag) => [tag.id, tag]));
export const hunkTagInfo = (tag: HunkTag): HunkTagInfo => BY_ID.get(tag) as HunkTagInfo;
export const isHunkTag = (value: unknown): value is HunkTag => typeof value === 'string' && BY_ID.has(value as HunkTag);
/** The "look closely" tags, in list order. */
export const LOOK_CLOSELY_TAGS: readonly HunkTag[] = HUNK_TAGS.filter((tag) => tag.group === 'look').map((tag) => tag.id);
/** Supporting tags: a risky hunk given one of these is a miss (the tag eval). */
export const SUPPORTING_TAGS: readonly HunkTag[] = HUNK_TAGS.filter((tag) => tag.group === 'supporting').map((tag) => tag.id);

/**
 * Where a hunk's tag came from: the file's type (a rule), the change itself (a rule: only whitespace, formatting or
 * comments), or the section writer.
 */
export type HunkTagSource = 'file' | 'change' | 'explanation';

export interface HunkTagEntry {
  tag: HunkTag;
  /** Shown only on hover. Never the same as `tag`. */
  secondary?: HunkTag;
  source: HunkTagSource;
}

/** The hover's source line. */
export function hunkTagSourceText(source: HunkTagSource): string {
  if (source === 'file') return 'From the file type';
  if (source === 'change') return 'From the change: only whitespace, formatting or comments';
  return 'From the explanation';
}

/** The chip's hover: its meaning, the secondary tag when there is one, and where it came from. */
export function hunkTagTitle(entry: HunkTagEntry): string {
  const info = hunkTagInfo(entry.tag);
  const secondary = entry.secondary ? `\nAlso: ${hunkTagInfo(entry.secondary).label}` : '';
  return `${info.label}: ${info.meaning}${secondary}\n${hunkTagSourceText(entry.source)}`;
}

// ── Rules ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const QUIET_KINDS: ReadonlySet<NoiseKind> = new Set(['whitespace', 'formatting', 'comments', 'whitespace-comments', 'formatting-comments']);

/**
 * A hunk's rule tag, or undefined when no rule is certain. The file's category comes first (lib/file-categories.ts):
 * tests, build files and generated files. Then the change itself: `noise` is the kind of each of the hunk's change
 * blocks (lib/semantic-noise.ts), and only a hunk whose every block is known to be whitespace, formatting or comments
 * is Chore. An unknown block, code or an import keeps the hunk untagged by the rules.
 */
export function ruleHunkTag(input: { category?: FileCategory; noise?: readonly (NoiseKind | undefined)[] }): HunkTagEntry | undefined {
  if (input.category === 'tests') return { tag: 'tests', source: 'file' };
  if (input.category === 'build') return { tag: 'config', source: 'file' };
  if (input.category === 'generated') return { tag: 'chore', source: 'file' };
  const noise = input.noise;
  if (noise?.length && noise.every((kind) => !!kind && QUIET_KINDS.has(kind))) return { tag: 'chore', source: 'change' };
  return undefined;
}

// ── The writer's tags ────────────────────────────────────────────────────────────────────────────────────────────

const ALIASES = new Map<string, HunkTag>([
  ...HUNK_TAGS.flatMap((tag) => [
    [tag.id, tag.id] as const,
    [tag.label.toLowerCase(), tag.id] as const,
  ]),
  ['behavior', 'behaviour'],
  ['config and build', 'config'],
  ['config & build', 'config'],
]);

/** A tag the writer wrote, by its id or its label in any case; undefined for anything else. */
export function parseHunkTag(value: unknown): HunkTag | undefined {
  if (typeof value !== 'string') return undefined;
  return ALIASES.get(value.trim().toLowerCase().replace(/\s+/g, ' '));
}

export interface WriterHunkTag {
  tag: HunkTag;
  secondary?: HunkTag;
}

/**
 * The writer's `hunkTags`, cleaned: only IDs of hunks the section shows (`shown`), and only tags on the list. A value
 * is a tag, or `[primary, secondary]`. Anything else, an unknown primary, or a hunk the writer did not show reads as no
 * tag; an unknown or repeated secondary is dropped alone.
 */
export function normalizeWriterHunkTags(value: unknown, shown: ReadonlySet<string>): Map<string, WriterHunkTag> {
  const out = new Map<string, WriterHunkTag>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const key = id.trim().replace(/^\[|\]$/g, '');
    if (!shown.has(key)) continue;
    const pair: unknown[] = Array.isArray(raw) ? (raw as unknown[]) : [raw];
    const [first, second] = pair;
    const tag = parseHunkTag(first);
    if (!tag) continue;
    const secondary = parseHunkTag(second);
    out.set(key, secondary && secondary !== tag ? { tag, secondary } : { tag });
  }
  return out;
}

/** One hunk's tag: a rule wins whole; else the writer's; else none. */
export function mergeHunkTag(rule: HunkTagEntry | undefined, writer: WriterHunkTag | undefined): HunkTagEntry | undefined {
  if (rule) return rule;
  if (!writer || !isHunkTag(writer.tag)) return undefined;
  return writer.secondary && isHunkTag(writer.secondary) && writer.secondary !== writer.tag
    ? { tag: writer.tag, secondary: writer.secondary, source: 'explanation' }
    : { tag: writer.tag, source: 'explanation' };
}

// ── Saved on a section ───────────────────────────────────────────────────────────────────────────────────────────

/** An entry's key in `Slide.hunkTags`: its slice ID, else its file and hunk header. */
export const hunkTagKey = (entry: Pick<DiffHunk, 'filePath' | 'hunkHeader' | 'sliceId'>) =>
  entry.sliceId ?? `${entry.filePath}\u0000${entry.hunkHeader}`;

/**
 * A section's tags for its entries: each entry's rule tag (`rule`) merged with the writer's for the ID it was shown
 * under (`idOf`). Entries with neither have none. Undefined when no entry has a tag.
 */
export function sectionHunkTags(
  entries: readonly DiffHunk[],
  idOf: (entry: DiffHunk) => string | undefined,
  writer: ReadonlyMap<string, WriterHunkTag>,
  rule: (entry: DiffHunk) => HunkTagEntry | undefined
): Record<string, HunkTagEntry> | undefined {
  const out: Record<string, HunkTagEntry> = {};
  for (const entry of entries) {
    const id = idOf(entry);
    const merged = mergeHunkTag(rule(entry), id === undefined ? undefined : writer.get(id));
    if (merged) out[hunkTagKey(entry)] = merged;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A section's saved field: `{ hunkTags }`, or nothing when no entry has a tag. */
export const withHunkTags = (tags: Record<string, HunkTagEntry> | undefined): { hunkTags?: Record<string, HunkTagEntry> } =>
  tags ? { hunkTags: tags } : {};

/**
 * Generation's rules and IDs for `sectionHunkTags`: an entry's hunk ID (its slice ID, else the indexed hunk with its
 * file and header), and its rule tag from its file's kinds (the inventory's, with the reader's overrides) and, when
 * Reduce noise read them, its quiet changes (`quiet`: the rule cuts, which already keep comments a tool reads).
 */
export function explanationTagRules(
  hunks: readonly { id: string; filePath: string; expandedHunkHeader: string }[],
  files: readonly { path: string; kinds: FileKinds }[],
  quiet: ReadonlyMap<string, string> | undefined
): { idOf: (entry: DiffHunk) => string | undefined; rule: (entry: DiffHunk) => HunkTagEntry | undefined } {
  const ids = new Map(hunks.map((hunk) => [`${hunk.filePath}\u0000${hunk.expandedHunkHeader}`, hunk.id]));
  const fileKinds = new Map(files.map((file) => [file.path, file.kinds]));
  const hunkId = (entry: DiffHunk) => ids.get(`${entry.filePath}\u0000${entry.hunkHeader}`);
  return {
    idOf: (entry) => entry.sliceId ?? hunkId(entry),
    rule: (entry) => {
      const category = fileCategory(entry.filePath, fileKinds.get(entry.filePath) ?? pathFileKinds(entry.filePath));
      const id = hunkId(entry);
      const reason = id === undefined ? undefined : quiet?.get(id);
      // A quiet cut is whitespace, formatting or comments; an import-only cut is not a Chore by rule.
      return ruleHunkTag({ category }) ?? (reason && reason !== 'import only' ? { tag: 'chore', source: 'change' } : undefined);
    },
  };
}

/**
 * A kept section's tags after its entries change their headers (lib/explanation-reuse.ts, after a push): each tag
 * moves from its old entry's key to its new one's. Tags of entries not in `pairs` go. Undefined when none are left.
 */
export function rekeyHunkTags(
  value: unknown,
  pairs: readonly (readonly [Pick<DiffHunk, 'filePath' | 'hunkHeader' | 'sliceId'>, Pick<DiffHunk, 'filePath' | 'hunkHeader' | 'sliceId'>])[]
): Record<string, HunkTagEntry> | undefined {
  const tags = readHunkTags(value);
  if (!tags) return undefined;
  const out: Record<string, HunkTagEntry> = {};
  for (const [old, now] of pairs) {
    const tag = tags[hunkTagKey(old)];
    if (tag) out[hunkTagKey(now)] = tag;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Saved tags, read back: well-formed entries only. Undefined when none are. */
export function readHunkTags(value: unknown): Record<string, HunkTagEntry> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, HunkTagEntry> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const { tag, secondary, source } = raw as Record<string, unknown>;
    if (!isHunkTag(tag) || (source !== 'file' && source !== 'change' && source !== 'explanation')) continue;
    out[key] = isHunkTag(secondary) && secondary !== tag ? { tag, secondary, source } : { tag, source };
  }
  return Object.keys(out).length ? out : undefined;
}

// ── Places: the same hunk in another view ────────────────────────────────────────────────────────────────────────

/** A tagged hunk by where it is: its first changed line, on that line's side. */
export interface HunkTagPlace {
  side: 'after' | 'before';
  line: number;
  entry: HunkTagEntry;
}

/** A place as one attribute value: `a41` for new line 41, `b12` for old line 12. */
export const placeId = (place: Pick<HunkTagPlace, 'side' | 'line'>) => `${place.side === 'after' ? 'a' : 'b'}${place.line}`;

const changed = (row: Row) => row.marker === '+' || row.marker === '-';

/** An entry's first changed row in the lines it shows (its ranges, for a slice), as a place. */
export function entryPlace(entry: Pick<DiffHunk, 'hunkHeader' | 'content' | 'lineRanges'>): Pick<HunkTagPlace, 'side' | 'line'> | undefined {
  const parsed = hunkRows(entry);
  if (!parsed) return undefined;
  let rows = parsed.rows;
  if (entry.lineRanges?.length) {
    const indexes = rangeRows(entry.lineRanges, parsed.rows.length);
    if (!indexes) return undefined;
    rows = [...indexes].sort((a, b) => a - b).map((i) => parsed.rows[i]);
  }
  const first = rows.find(changed);
  if (!first) return undefined;
  return first.marker === '-' ? { side: 'before', line: first.old } : { side: 'after', line: first.new };
}

/** The places of a section's tagged entries, per file path (the section's own paths). */
export function slideTagPlaces(slide: Pick<Slide, 'diffHunks' | 'hunkTags'>): Map<string, HunkTagPlace[]> {
  const out = new Map<string, HunkTagPlace[]>();
  const tags = readHunkTags(slide.hunkTags);
  if (!tags) return out;
  for (const entry of slide.diffHunks) {
    // A file rule saved then is not read back: views apply file rules live, with the reader's overrides now.
    const saved = tags[hunkTagKey(entry)];
    const tag = saved?.source === 'file' ? undefined : saved;
    const place = tag && entryPlace(entry);
    if (!tag || !place) continue;
    const list = out.get(entry.filePath) ?? [];
    if (!list.some((p) => p.side === place.side && p.line === place.line)) list.push({ ...place, entry: tag });
    out.set(entry.filePath, list);
  }
  return out;
}

/** Every section's places, per file path: the first section that tags a place wins. */
export function reviewTagPlaces(slides: readonly Pick<Slide, 'diffHunks' | 'hunkTags'>[]): Map<string, HunkTagPlace[]> {
  const out = new Map<string, HunkTagPlace[]>();
  for (const slide of slides)
    for (const [filePath, places] of slideTagPlaces(slide)) {
      const list = out.get(filePath) ?? [];
      for (const place of places) if (!list.some((p) => p.side === place.side && p.line === place.line)) list.push(place);
      out.set(filePath, list);
    }
  return out;
}

/** A view's hunk, as Changes' renderer has it (lib/diff-gaps.ts `GapHunk`). */
export interface PlacedHunk {
  oldStart: number;
  newStart: number;
  rows: readonly { type: ' ' | '+' | '-' }[];
}

/** A hunk's changed lines, as places in row order: `a41` for an added line, `b12` for a deleted one. */
function changedPlaces(hunk: PlacedHunk): { side: 'after' | 'before'; line: number }[] {
  const out: { side: 'after' | 'before'; line: number }[] = [];
  let oldLine = hunk.oldStart,
    newLine = hunk.newStart;
  for (const row of hunk.rows) {
    if (row.type === '+') out.push({ side: 'after', line: newLine });
    if (row.type === '-') out.push({ side: 'before', line: oldLine });
    if (row.type !== '+') oldLine++;
    if (row.type !== '-') newLine++;
  }
  return out;
}

/** Every place whose line is one of this hunk's changed lines, in the hunk's row order. */
export function placesInHunk<P extends Pick<HunkTagPlace, 'side' | 'line'>>(places: readonly P[], hunk: PlacedHunk): P[] {
  if (!places.length) return [];
  const byId = new Map<string, P>();
  for (const place of places) if (!byId.has(placeId(place))) byId.set(placeId(place), place);
  return changedPlaces(hunk).flatMap((line) => {
    const place = byId.get(placeId(line));
    return place ? [place] : [];
  });
}

/** The first place whose line is one of this hunk's changed lines; undefined when none is. */
export const placeInHunk = <P extends Pick<HunkTagPlace, 'side' | 'line'>>(places: readonly P[], hunk: PlacedHunk): P | undefined =>
  placesInHunk(places, hunk)[0];

const GROUP_RANK: Record<HunkTagGroup, number> = { look: 0, main: 1, supporting: 2 };

/** A view's tag for one hunk, with every tag the hunk holds (the filter's) and the place a count line jumps to. */
export interface ViewHunkTag {
  entry: HunkTagEntry;
  at?: string;
  /** Every tag the hunk holds: the rule's alone, or each place's (a Changes hunk can hold several sliced units). */
  tags: HunkTag[];
}

/**
 * A view's tag for one hunk: the file's rule (applied live) wins; else the explanation's saved tags at its changed
 * lines: the writer's, and the change's rule as generation applied it (a hunk that is only whitespace, formatting or
 * comments, knowing the comments a tool reads): the riskiest group's, the first in line order on a tie; else none.
 * Views never classify quiet changes for tags themselves, so Changes, the Explanation and exports read the same saved
 * data and a hunk reads the same in each.
 */
export function viewHunkTag(input: { fileRule?: HunkTagEntry; places?: readonly HunkTagPlace[]; hunk: PlacedHunk }): ViewHunkTag | undefined {
  const found = input.places ? placesInHunk(input.places, input.hunk) : [];
  let lead: HunkTagPlace | undefined;
  for (const place of found) if (!lead || GROUP_RANK[hunkTagInfo(place.entry.tag).group] < GROUP_RANK[hunkTagInfo(lead.entry.tag).group]) lead = place;
  const at = lead ? { at: placeId(lead) } : {};
  if (input.fileRule) return { entry: input.fileRule, ...at, tags: [input.fileRule.tag] };
  return lead ? { entry: lead.entry, ...at, tags: [...new Set(found.map((place) => place.entry.tag))] } : undefined;
}

/** The quiet reasons of Reduce noise's rule cuts (lib/explanation-noise.ts `quietReason`); "import only" is not one. */
const QUIET_REASONS: ReadonlySet<string> = new Set(['whitespace', 'formatting', 'comments only', 'formatting and comments']);

/**
 * Chore places for the hunks Reduce noise's rules left out as quiet (`noiseReduction.leftOut`): each at its first
 * changed line, by the explanation's path. Changes shows these hunks; no section does. Planner cuts are not rules.
 */
export function leftOutTagPlaces(leftOut: readonly { filePath: string; side: 'after' | 'before'; startLine: number; reason: string; source: string }[] | undefined): Map<string, HunkTagPlace[]> {
  const out = new Map<string, HunkTagPlace[]>();
  for (const entry of leftOut ?? []) {
    if (entry.source !== 'rules' || !QUIET_REASONS.has(entry.reason)) continue;
    const list = out.get(entry.filePath) ?? [];
    list.push({ side: entry.side, line: entry.startLine, entry: { tag: 'chore', source: 'change' } });
    out.set(entry.filePath, list);
  }
  return out;
}

// ── Changes' filter ──────────────────────────────────────────────────────────────────────────────────────────────

/** "Show only: <tag>": whether a hunk holding these tags shows. No filter shows every hunk; an untagged one only then. */
export const shownByTagFilter = (tags: readonly HunkTag[] | undefined, only: HunkTag | undefined): boolean =>
  !only || !!tags?.includes(only);

/**
 * Whether a file can hold a hunk the filter shows, from what is known before its diff is read: the file's rule tag,
 * and the explanation's places in it. A file the filter hides this way never holds one; a Chore that only the change's
 * classification finds is missed until the file shows, which only the filter's own file rules allow.
 */
export function fileShownByTagFilter(fileRule: HunkTagEntry | undefined, places: readonly HunkTagPlace[] | undefined, only: HunkTag | undefined): boolean {
  if (!only) return true;
  if (fileRule) return fileRule.tag === only;
  return !!places?.some((place) => place.entry.tag === only);
}

// ── The count line ───────────────────────────────────────────────────────────────────────────────────────────────

/** Where a jump lands: a section (1-based), its file block, and the hunk's place there. */
export interface HunkTagTarget {
  section: number;
  filePath: string;
  run: number;
  at: string;
}

export interface LookCloselyCount {
  tag: HunkTag;
  label: string;
  count: number;
  /** In reading order: the first hunk with the tag, then the next. */
  targets: HunkTagTarget[];
}

/** A hunk a view draws, with the tag its chip shows (`viewHunkTag`): what the count line counts. */
export interface DrawnHunkTag {
  section: number;
  filePath: string;
  run: number;
  tag?: { entry: Pick<HunkTagEntry, 'tag'>; at?: string };
}

/**
 * The count line under the section list: "Look closely: 2 Security · 1 Data · 3 API". It counts the hunks the view
 * draws by the tag each chip shows, so it always agrees with the chips: each "look closely" tag, in list order, with
 * its hunks in reading order. A hunk with no place to jump to is not counted. Empty when there are none.
 */
export function lookCloselyFrom(hunks: Iterable<DrawnHunkTag>): LookCloselyCount[] {
  const targets = new Map<HunkTag, HunkTagTarget[]>();
  for (const { section, filePath, run, tag } of hunks) {
    if (!tag?.at || !LOOK_CLOSELY_TAGS.includes(tag.entry.tag)) continue;
    const list = targets.get(tag.entry.tag) ?? [];
    list.push({ section, filePath, run, at: tag.at });
    targets.set(tag.entry.tag, list);
  }
  return LOOK_CLOSELY_TAGS.flatMap((tag) => {
    const list = targets.get(tag);
    return list?.length ? [{ tag, label: hunkTagInfo(tag).label, count: list.length, targets: list }] : [];
  });
}

/** The count line as text: "Look closely: 2 Security · 1 Data". Empty when there is nothing to look at. */
export function lookCloselyText(counts: readonly Pick<LookCloselyCount, 'label' | 'count'>[]): string {
  return counts.length ? `Look closely: ${counts.map((c) => `${c.count} ${c.label}`).join(' · ')}` : '';
}

/** The next jump for a tag: the first target, then each next one, round again after the last. */
export const nextTarget = <T>(targets: readonly T[], jumps: number): T | undefined =>
  targets.length ? targets[jumps % targets.length] : undefined;

// ── The writer's instruction ─────────────────────────────────────────────────────────────────────────────────────

/** What the writer is told beyond a tag's meaning: the tag eval's timeout-like-config trap. */
const WRITER_EXTRA: Partial<Record<HunkTag, string>> = {
  concurrency: '; timeout, retry-limit and backoff values too, even in a settings or config object in code',
};
const WRITER_TAG_LIST = HUNK_TAGS.map((tag) =>
  tag.id === 'behaviour' || tag.id === 'fix' || tag.id === 'tests'
    ? tag.label
    : `${tag.label} (${tag.meaning[0].toLowerCase()}${tag.meaning.slice(1).replace(/\.$/, '')}${WRITER_EXTRA[tag.id] ?? ''})`
).join('; ');

/**
 * The writers' instruction for `hunkTags`: in the system prompt, the same for every writer of a run. Short on purpose;
 * tests assert its directives, not its words.
 */
export const HUNK_TAGS_WRITER_DIRECTIVE = `HUNK TAGS: In "hunkTags", give each hunk you show one tag, keyed by its hunk ID from <diff_hunks>. Use only these tags: ${WRITER_TAG_LIST}. When a hunk does several things, tag the riskiest; you may add a second tag as ["Security", "API"]. Tag only hunks in <diff_hunks>. When unsure, omit the hunk. Never tag hunks in test files, build, CI or dependency files, or generated files: rules tag those.`;

/** The schema line for `hunkTags`. */
export const HUNK_TAGS_SCHEMA_FIELD = `"hunkTags": { "<hunk-id>": "<tag>" }`;

/** What a diff view needs to tag its hunks: the file's rule tag, the explanation's places, and Changes' filter. */
export interface DiffHunkTags {
  fileRule?: HunkTagEntry;
  places?: readonly HunkTagPlace[];
  /** "Show only: <tag>" (Changes): hunks with another tag, or none, fold to one bar. */
  only?: HunkTag;
}

/** `ReviewGuide.fileKinds`: the files whose classified kinds differ from their path's, or nothing when none do. */
export function savedFileKinds(files: readonly { path: string; kinds: FileKinds }[]): { fileKinds?: Record<string, FileKinds> } {
  const out: Record<string, FileKinds> = {};
  for (const { path, kinds } of files) {
    const detected = pathFileKinds(path);
    if (kinds.generated.value !== detected.generated.value || kinds.test.value !== detected.test.value) out[path] = kinds;
  }
  return Object.keys(out).length ? { fileKinds: out } : {};
}

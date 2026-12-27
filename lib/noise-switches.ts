import type { NoiseKind } from './semantic-noise';

/**
 * Noise switches: what a diff may hide, one switch per kind of change, each with a stable setting key. They replace the
 * one "Quiet changes" switch and its four toggles.
 *
 * The first seven are kinds of change block (lib/semantic-noise.ts): the classifier proves a block keeps the program,
 * and `quietSwitches` names the kinds of change in it. A block hides only when every switch it names is on: a block that
 * both wraps a call and adds a trailing comma hides only when Line breaks and Trailing commas are both on. A block whose
 * kinds cannot be told apart names every switch it could be, so it hides only when all of them are on.
 *
 * `moves` dims the lines of a symbol that moved unchanged (lib/moved-symbols.ts); `generated` sets lockfiles and
 * generated files aside (lib/noise-safety.ts says which never are).
 */
export type NoiseSwitch =
  | 'whitespace'
  | 'line-breaks'
  | 'quotes'
  | 'commas'
  | 'semicolons'
  | 'comments'
  | 'imports'
  | 'reorder'
  | 'import-order'
  | 'renames'
  | 'dependencies'
  | 'moves'
  | 'generated';
/** The switches a change block can name. */
export type BlockSwitch = Exclude<NoiseSwitch, 'moves' | 'generated'>;
export type NoiseSwitches = Readonly<Record<NoiseSwitch, boolean>>;

export interface NoiseSwitchInfo {
  id: NoiseSwitch;
  /** The stable setting key, saved in preferences and in Settings › Repositories. */
  key: string;
  label: string;
  /** One plain line under the switch. */
  description: string;
  /** More detail, for the info tooltip. */
  detail: string;
  /** The word in a hidden run's label: "Line breaks and trailing commas". */
  word: string;
}

export const NOISE_SWITCHES: readonly NoiseSwitchInfo[] = [
  {
    id: 'whitespace',
    key: 'diff.hide.whitespace',
    label: 'Spaces and indentation',
    description: 'Only spaces, tabs, indentation or blank lines changed.',
    detail:
      'The code’s tokens and syntax tree are the same. In Python and YAML, a change of indentation that moves a line into another block is a code change, and always shows.',
    word: 'spaces',
  },
  {
    id: 'line-breaks',
    key: 'diff.hide.line-breaks',
    label: 'Line breaks',
    description: 'Code split onto more lines, or joined onto fewer.',
    detail: 'The code’s tokens and syntax tree are the same. Where a line break changes the code, as after `return` in JavaScript, the change shows.',
    word: 'line breaks',
  },
  {
    id: 'quotes',
    key: 'diff.hide.quotes',
    label: 'Quote style and number spelling',
    description: 'Single or double quotes, or a number written another way.',
    detail: 'Only for simple strings, with no escapes or quotes inside. A number must keep its value: 1_000 and 1000, or 0xFF and 0xff.',
    word: 'quote style',
  },
  {
    id: 'commas',
    key: 'diff.hide.trailing-commas',
    label: 'Trailing commas',
    description: 'A comma added or removed after the last item of a list.',
    detail: 'Only where the language reads the list the same. Never in a one-item tuple or a Python subscript.',
    word: 'trailing commas',
  },
  {
    id: 'semicolons',
    key: 'diff.hide.semicolons',
    label: 'Semicolons and extra parentheses',
    description: 'Optional semicolons, and parentheses or braces that group nothing.',
    detail: 'Only where the grammar proves the code is the same, such as braces around one statement.',
    word: 'semicolons',
  },
  {
    id: 'comments',
    key: 'diff.hide.comments',
    label: 'Comment-only changes',
    description: 'Comments added, removed or edited, with the code the same.',
    detail: 'Doc comments count. Comments that tools read, such as @ts-ignore or eslint-disable, are code, and always show.',
    word: 'comments',
  },
  {
    id: 'imports',
    key: 'diff.hide.imports',
    label: 'Added imports',
    description: 'More names from a module the file already imports.',
    detail: 'A new module or package always shows. A change of import order always shows: a module can run code when it is imported.',
    word: 'imports',
  },
  {
    id: 'reorder',
    key: 'diff.hide.import-reorder',
    label: 'Sorted imports',
    description: 'The same imports in another order, in Rust, Java, C# and Go, where order never changes the program.',
    detail:
      'Only when the file imports the same statements before and after, all in its imports at the top, and only their order changed. An added, removed or edited import, an attribute or #if near them, a blank or dot Go import, or a cgo import keeps the change shown.',
    word: 'sorted imports',
  },
  {
    id: 'import-order',
    key: 'diff.hide.import-order',
    label: 'Import order in JS, TS and Python',
    description: 'The same imports in another order. Off by default: order can matter there.',
    detail:
      'A module can run code when it is imported, so its order can change what a program does. An import run only for its effects, such as import \'./polyfill\' or from __future__, always shows, as does any added, removed or edited import.',
    word: 'import order',
  },
  {
    id: 'renames',
    key: 'diff.hide.renames',
    label: 'Renamed names',
    description: 'Places where only a renamed function, class or variable changed. Off by default: names are matched by text.',
    detail:
      'Only once the rename is proven: its top-level declaration changed only its name, or the symbol moved with a new name. A place folds only in the declaring file or a file that imports the name from it. A place with any other change, the name after a dot, as a property or argument name, or inside a string or comment, shows. The declaration always shows.',
    word: 'renames',
  },
  {
    id: 'dependencies',
    key: 'diff.hide.dependency-bumps',
    label: 'Dependency bumps in lockfiles',
    description: 'Lockfile lines a summary line covers: new versions of packages already locked, from the same source.',
    detail:
      'Read for npm, pnpm, Yarn, Cargo, Go, uv and Poetry lockfiles. A new package, a new registry or source, a changed hash for the same version, an install script, and a Git, URL or path dependency always show. So does every line of a lockfile Gnosis cannot read in full.',
    word: 'dependency bumps',
  },
  {
    id: 'moves',
    key: 'diff.hide.moved',
    label: 'Moved code',
    description: 'Dims the lines of code that moved with no change: functions, classes and blocks of lines.',
    detail:
      'The lines that changed in moved code keep their colour. A note says where the code came from, and whether it was extracted into a new function or inlined.',
    word: 'moved code',
  },
  {
    id: 'generated',
    key: 'diff.hide.generated',
    label: 'Lockfiles and generated files',
    description: 'Puts them last in the file list, collapsed.',
    detail:
      'Found by lockfile names, linguist-generated in the base branch’s .gitattributes, @generated headers and minified files. A lockfile change that adds a package, changes a registry or integrity hash, or adds an install script stays open.',
    word: 'generated',
  },
];
export const BLOCK_SWITCHES: readonly BlockSwitch[] = [
  'whitespace',
  'line-breaks',
  'quotes',
  'commas',
  'semicolons',
  'comments',
  'imports',
  'reorder',
  'import-order',
  'renames',
  'dependencies',
];
export const noiseSwitchInfo = (id: NoiseSwitch) => NOISE_SWITCHES.find((info) => info.id === id) ?? NOISE_SWITCHES[0];
export const NOISE_SWITCH_KEYS: ReadonlySet<string> = new Set(NOISE_SWITCHES.map((info) => info.key));

/** Saved switches, by setting key. A key not saved takes its value from the older toggles, then the default. */
export type SavedNoiseSwitches = Partial<Record<string, boolean>>;

/** The toggles before the switches, kept in saved preferences. */
export interface LegacyQuietToggles {
  hideWhitespace?: boolean;
  hideFormatting?: boolean;
  hideComments?: boolean;
  hideImports?: boolean;
}

export const NO_SWITCHES: NoiseSwitches = {
  whitespace: false,
  'line-breaks': false,
  quotes: false,
  commas: false,
  semicolons: false,
  comments: false,
  imports: false,
  reorder: false,
  'import-order': false,
  renames: false,
  dependencies: false,
  moves: false,
  generated: false,
};

/**
 * The switches as they were before they existed, from the older toggles: whitespace hid spaces and line breaks;
 * formatting hid quotes, commas, semicolons and parentheses, and whitespace too; comments and imports each hid their
 * own. Unset, whitespace and formatting were on, comments and imports off. Moved code was always dimmed, and nothing
 * was set aside.
 */
export function legacySwitches(legacy?: LegacyQuietToggles): NoiseSwitches {
  const whitespace = legacy?.hideWhitespace ?? true;
  const formatting = legacy?.hideFormatting ?? whitespace;
  const comments = legacy?.hideComments ?? false;
  const imports = legacy?.hideImports ?? false;
  return {
    whitespace: whitespace || formatting,
    'line-breaks': whitespace || formatting,
    quotes: formatting,
    commas: formatting,
    semicolons: formatting,
    comments,
    imports,
    // Order never changes the program in these languages (lib/import-reorder.ts).
    reorder: true,
    // Order can matter in JS, TS and Python: only when the reader asks.
    'import-order': false,
    // Off until rename sites are checked by binding through the tree: a site is matched by its text.
    renames: false,
    // A lockfile's lines under its summary; what matters for security always shows (lib/dependency-summary.ts).
    dependencies: true,
    moves: true,
    generated: false,
  };
}

/** The defaults, for a reader who never chose. */
export const DEFAULT_SWITCHES: NoiseSwitches = legacySwitches();

/**
 * What the reader hides: each switch from the repository's own setting (Settings › Repositories), else the reader's
 * saved one, else the older toggles, else the default.
 */
export function noiseSwitchesOf(appearance?: LegacyQuietToggles & { hide?: SavedNoiseSwitches }, repository?: SavedNoiseSwitches): NoiseSwitches {
  const fallback = legacySwitches(appearance);
  const result = { ...fallback };
  for (const info of NOISE_SWITCHES) {
    const value = repository?.[info.key] ?? appearance?.hide?.[info.key];
    if (typeof value === 'boolean') result[info.id] = value;
  }
  return result;
}

/** The switches as saved, by key. */
export function savedSwitches(switches: NoiseSwitches): Record<string, boolean> {
  return Object.fromEntries(NOISE_SWITCHES.map((info) => [info.key, switches[info.id]]));
}

/** Whether any switch that hides lines is on. Moved code only dims, so it does not count. */
export const anySwitchOn = (switches: NoiseSwitches) => NOISE_SWITCHES.some((info) => info.id !== 'moves' && switches[info.id]);
/** Whether any block switch is on: then a diff compares its blocks. */
export const blockSwitchOn = (switches: NoiseSwitches) => BLOCK_SWITCHES.some((id) => switches[id]);
/** A signature of the switches, for memo keys. */
export const switchesSignature = (switches: NoiseSwitches) => NOISE_SWITCHES.map((info) => (switches[info.id] ? 1 : 0)).join('');

// ── Which switches a block names ─────────────────────────────────────────────

type FormatSwitch = 'quotes' | 'commas' | 'semicolons';
const FORMAT_SETS: readonly (readonly FormatSwitch[])[] = [
  [],
  ['quotes'],
  ['commas'],
  ['semicolons'],
  ['quotes', 'commas'],
  ['quotes', 'semicolons'],
  ['commas', 'semicolons'],
  ['quotes', 'commas', 'semicolons'],
];
const ALL_FORMAT: readonly FormatSwitch[] = ['quotes', 'commas', 'semicolons'];
const ALL_LAYOUT: readonly BlockSwitch[] = ['whitespace', 'line-breaks'];

/** A number's spelling, without what does not change its value: digit separators, letter case, trailing zeros. */
function numbers(text: string): string {
  return text.replace(/\b(?:0[xob][\da-f_]+|\d[\d_]*(?:\.[\d_]*)?(?:e[+-]?\d+)?)n?\b/gi, (value) => {
    let spelled = value.toLowerCase().replace(/_/g, '');
    if (/^\d+\.\d*$/.test(spelled)) spelled = spelled.replace(/\.?0+$/, '').replace(/\.$/, '');
    return spelled;
  });
}

/** Text with no spaces, under the equivalences of `set`. */
function normalized(text: string, set: readonly FormatSwitch[]): string {
  let value = text.replace(/\s+/g, '');
  if (set.includes('quotes')) value = numbers(value).replace(/['"`]/g, '"');
  if (set.includes('commas')) value = value.replace(/,(?=[)\]}>]|$)/g, '');
  if (set.includes('semicolons')) value = value.replace(/[;(){}]/g, '').replace(/(^|=)\|/g, '$1');
  return value;
}

const nonBlank = (lines: readonly string[]) => lines.filter((line) => line.trim() !== '');
const indents = (lines: readonly string[]) => nonBlank(lines).map((line) => /^\s*/.exec(line)?.[0] ?? '');

/**
 * The switches a quiet block names, from its kind and its lines on both sides. The classifier has already proved the
 * block keeps the program; this only says which kinds of change it holds, so the reader's switches can pick. It reads
 * text, not trees, so where it cannot tell, it names every switch the block could be: the block then hides only when
 * all of them are on.
 */
export function quietSwitches(kind: NoiseKind, oldLines: readonly string[], newLines: readonly string[]): BlockSwitch[] {
  switch (kind) {
    case 'code':
      return [];
    case 'imports':
      return ['imports'];
    case 'import-order':
      return ['import-order'];
    case 'dependency':
      return ['dependencies'];
    case 'rename':
      return ['renames'];
    case 'comments':
      return ['comments'];
    case 'whitespace-comments':
      return [...ALL_LAYOUT, 'comments'];
    case 'formatting-comments':
      return [...ALL_LAYOUT, ...ALL_FORMAT, 'comments'];
    default:
      break;
  }
  const formatting = kind === 'formatting';
  // Formatting whose text reads the same without spaces is an equivalence this reading does not know (JSX text, a
  // docstring): it could be any of them.
  if (formatting && normalized(oldLines.join('\n'), []) === normalized(newLines.join('\n'), [])) return [...ALL_LAYOUT, ...ALL_FORMAT];
  const set = formatting ? FORMAT_SETS.slice(1).find((candidate) => normalized(oldLines.join('\n'), candidate) === normalized(newLines.join('\n'), candidate)) : [];
  if (!set) return [...ALL_LAYOUT, ...ALL_FORMAT];
  const oldRows = nonBlank(oldLines).map((line) => normalized(line, set));
  const newRows = nonBlank(newLines).map((line) => normalized(line, set));
  const lineBreaks = oldRows.length !== newRows.length || oldRows.some((row, i) => row !== newRows[i]);
  const oldIndents = indents(oldLines),
    newIndents = indents(newLines);
  const spaces =
    !lineBreaks &&
    (!formatting ||
      oldLines.length - oldRows.length !== newLines.length - newRows.length ||
      oldIndents.some((indent, i) => indent !== newIndents[i]));
  const result: BlockSwitch[] = [...(spaces ? ['whitespace' as const] : []), ...(lineBreaks ? ['line-breaks' as const] : []), ...set];
  return result.length ? result : [...ALL_LAYOUT];
}

/** A block's switches when the comparison did not name them (an older result, or a kind set after it). */
export function fallbackSwitches(kind: NoiseKind | undefined): BlockSwitch[] {
  switch (kind) {
    case undefined:
    case 'code':
      return [];
    case 'imports':
      return ['imports'];
    // A block that does not name its switch is read as the stricter one, which is off by default.
    case 'import-order':
      return ['import-order'];
    case 'dependency':
      return ['dependencies'];
    case 'rename':
      return ['renames'];
    case 'comments':
      return ['comments'];
    case 'whitespace':
      return [...ALL_LAYOUT];
    case 'formatting':
      return [...ALL_LAYOUT, ...ALL_FORMAT];
    case 'whitespace-comments':
      return [...ALL_LAYOUT, 'comments'];
    case 'formatting-comments':
      return [...ALL_LAYOUT, ...ALL_FORMAT, 'comments'];
  }
}

/** What a block is, as the switches read it. */
export interface QuietClass {
  kind: NoiseKind;
  switches?: readonly BlockSwitch[];
  /** A rename site's renames (lib/rename-sites.ts). */
  renames?: readonly { from: string; to: string }[];
}

/**
 * The label of hidden blocks that are all rename sites: "Renamed load → readAll"; undefined for any other run. Past
 * three renames it counts them.
 */
export function renamesLabel(blocks: Iterable<QuietClass>): string | undefined {
  const names = new Map<string, string>();
  for (const block of blocks) {
    if (block.kind !== 'rename' || !block.renames?.length) return undefined;
    for (const rename of block.renames) names.set(rename.from, rename.to);
  }
  if (!names.size) return undefined;
  if (names.size > 3) return `Renamed ${names.size} names`;
  return `Renamed ${[...names].map(([from, to]) => `${from} → ${to}`).join(', ')}`;
}
/**
 * The label of hidden blocks that are all imports reordered in JS, TS or Python: it says that order can matter there.
 * Undefined for any other run.
 */
export function importOrderLabel(blocks: Iterable<QuietClass>): string | undefined {
  let any = false;
  for (const block of blocks) {
    const names = block.switches ?? fallbackSwitches(block.kind);
    if (block.kind !== 'import-order' || names.length !== 1 || names[0] !== 'import-order') return undefined;
    any = true;
  }
  return any ? 'Imports reordered (order can matter in JS and Python)' : undefined;
}
/** A hidden run's own label, when its kind has one: rename sites, and imports reordered where order can matter. */
export const runLabel = (blocks: readonly QuietClass[]) => renamesLabel(blocks) ?? importOrderLabel(blocks);
export const blockSwitches = (block: QuietClass | undefined): readonly BlockSwitch[] =>
  !block || block.kind === 'code' ? [] : (block.switches ?? fallbackSwitches(block.kind));

/** Whether the switches hide a block: it names at least one switch, and every one it names is on. */
export function hiddenBy(block: QuietClass | undefined, switches: NoiseSwitches): boolean {
  const names = blockSwitches(block);
  return names.length > 0 && names.every((id) => switches[id]);
}

/** The switch a hidden block counts under: the first it names, in the switches' order. */
export function leadSwitch(names: Iterable<BlockSwitch>): BlockSwitch | undefined {
  const set = new Set(names);
  return BLOCK_SWITCHES.find((id) => set.has(id));
}

/**
 * A hidden run's label from the switches its blocks name: "Line breaks only", "Line breaks and trailing commas",
 * "Spaces, comments and imports".
 */
export function switchesLabel(names: Iterable<BlockSwitch>): string {
  const set = new Set(names);
  const words = BLOCK_SWITCHES.filter((id) => set.has(id)).map((id) => noiseSwitchInfo(id).word);
  if (!words.length) return 'Quiet change';
  const first = words[0][0].toUpperCase() + words[0].slice(1);
  if (words.length === 1) return `${first} only`;
  return `${[first, ...words.slice(1, -1)].join(', ')} and ${words.at(-1)}`;
}

/**
 * The reader's own switches to save after a change shown with a repository's switches first: a switch the repository
 * sets keeps the reader's own value, so a repository's choice never becomes the reader's everywhere.
 */
export function ownSwitchesAfter(
  next: NoiseSwitches,
  appearance: (LegacyQuietToggles & { hide?: SavedNoiseSwitches }) | undefined,
  repository?: SavedNoiseSwitches
): Record<string, boolean> {
  const own = noiseSwitchesOf(appearance);
  return Object.fromEntries(NOISE_SWITCHES.map((info) => [info.key, typeof repository?.[info.key] === 'boolean' ? own[info.id] : next[info.id]]));
}

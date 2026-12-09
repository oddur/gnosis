import { definesSymbol, walk } from './review-peek';
import type { TreeSymbolNode } from './tree-symbols';
import type { FileOutline } from './tree-symbol-paths';
import { patchDefinitionId, type PatchDefinition } from './patch-symbols';
import type { DefinitionKind } from './syntax-scope';
import { textHash } from './text-hash';
import { knownDefinitionKind } from './tree-symbols';

/**
 * Symbol links in review text: an inline code span in an explanation, a comment or a chat answer that names a symbol
 * this PR changes goes to it. Pure parts here; components/SymbolLink.tsx draws a link, lib/symbol-link-store.ts holds
 * what Changes knows.
 *
 * The rule is the peek's callers rule (lib/review-peek.ts `findCallers`), and fails closed: a bare name links only when
 * exactly one changed definition across the PR's files has it, so `get` or `load` with several stays text, and only once
 * every changed file's symbols are known (`complete`): a file not read yet could define it too.
 * A qualified name (`Store.flush`, `Store#flush`, `Store::flush`, `src/store.ts:flush`, `store.ts#flush`) narrows the
 * definitions first, and still needs exactly one. Call parentheses and generics are dropped first (`flush()`,
 * `load<T>(id)`). Only changed definitions count: an unchanged name is plain text.
 *
 * `SymbolResolver` is the seam: an import-aware index can replace `createSymbolResolver` without the renderers changing.
 */

/**
 * The title an exported symbol link carries for its kind (lib/explanation-snapshot-symbols.ts):
 * `[`Store`](#s=1&… "symbol-kind:class")`. The reader shows its glyph (components/SymbolLink.tsx).
 */
export const symbolKindTitle = (kind: DefinitionKind) => `symbol-kind:${kind}`;
/** The kind a link's title names, when it is a known one; undefined for any other title. */
export const symbolLinkKind = (title: string | null | undefined): DefinitionKind | undefined =>
  knownDefinitionKind(/^symbol-kind:([a-z]+)$/.exec(title ?? '')?.[1]);

/** A changed file of the PR whose symbols are known: Changes' entry key, its path and tree rows. */
export interface SymbolLinkFile {
  key: string;
  /** The PR it belongs to (a stack lists several). */
  url: string;
  path: string;
  /** The revision its symbols were read from. */
  headSha: string;
  /** The listing's content identity of its new side: a worktree's file is these bytes (lib/diff-outlines.ts). */
  blobSha?: string;
  /** The lines its patch removes, for a removed row whose old side was not read (lib/diff-symbol-jump.ts). */
  removed?: string;
  /** Its tree rows, when known; ignored when `definitions` is given. */
  nodes?: readonly TreeSymbolNode[];
  /**
   * Its changed definitions read from its patch (lib/patch-symbols.ts): the same whether or not the file was opened,
   * so what a name links to does not depend on which files the reader opened.
   */
  definitions?: readonly PatchDefinition[];
  /** Everything the file defines, changed or not, on each side read (⌘-click in a diff, lib/diff-symbol-jump.ts). */
  outline?: FileOutline;
}

/** A changed definition as a caller with its own rule sees it (lib/diff-symbol-jump.ts). */
export interface SymbolDefinition {
  target: SymbolLinkTarget;
  kind: DefinitionKind;
  /** The definition it is inside, if any: `Store` for `Store.flush`. */
  owner?: { name: string; kind: DefinitionKind };
}

/** Where a link goes: a review item of Changes, and the lines of its definition for an explanation's section. */
export interface SymbolLinkTarget {
  key: string;
  url: string;
  path: string;
  /** The revision the symbol was read from: an explanation of another head does not show it by these lines. */
  headSha: string;
  /** The review item's id (`class:Store>method:flush`). */
  id: string;
  name: string;
  /** What kind of definition it is, for the link's glyph and name (components/SymbolLink.tsx); absent when not known. */
  kind?: DefinitionKind;
  side: 'after' | 'before';
  start: number;
  end: number;
  /** The last line of its signature: a name on its lines up to here is the definition itself, not a use of it. */
  signatureEnd?: number;
}

export interface SymbolResolver {
  /** The changed symbol an inline code span names, or undefined: unknown, ambiguous or not a name at all. */
  resolve(text: string): SymbolLinkTarget | undefined;
  /** What the resolver knows, as text: two resolvers with the same signature resolve every name alike. */
  readonly signature: string;
  /** Every changed file of the PR is known. */
  readonly complete?: boolean;
  /** A changed file not read yet may define `name`: every file is not known, and its patch may hold the name. */
  unread?(name: string): boolean;
  /** The changed definitions named `name`, counted as `resolve` counts them (a type once per file). */
  definitions?(name: string): readonly SymbolDefinition[];
  /** The known file at exactly this path, of this PR when `url` is given. */
  file?(path: string, url?: string): SymbolLinkFile | undefined;
  /**
   * Types with a changed member the patches do not name (lib/patch-symbols.ts `unknown`): a method of that name could
   * be among them, so a member's name is unique only where none of these could hold it. `owner` absent: any type.
   */
  readonly unknownMembers?: readonly UnknownMember[];
}

export interface UnknownMember {
  owner?: string;
  path: string;
  url: string;
}

/** Languages where one type can define a method name twice (overloads): a known one does not rule out an unknown. */
export const OVERLOADS = /\.(?:java|cs|ts|tsx|mts|cts)$/;
const MEMBER_OWNER_KINDS = new Set<DefinitionKind>(['class', 'interface', 'struct', 'enum', 'impl', 'trait', 'type']);

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/** The longest span read as a name: a sentence in backticks is not one. */
const MAX_REFERENCE = 200;

export interface SymbolReference {
  /** A file the name is in, as written (`src/store.ts`, `store.ts`). */
  file?: string;
  /** The name the symbol is defined under (`Store` in `Store.flush`). */
  owner?: string;
  name: string;
}

/** Drops generics, however nested, and one trailing argument list: `load<T>(id)` → `load`. */
function bareCall(text: string): string {
  let out = text.trim();
  for (let before = ''; before !== out; ) {
    before = out;
    out = out.replace(/<[^<>]*>/g, '');
  }
  return out.replace(/\s*\([^()]*\)\s*$/, '').replace(/\s*\(\)\s*$/, '');
}

/** The parts of a name: `Owner.name`, `Owner#name`, `Owner::name`, or a bare `name`. Undefined when it is not one. */
function nameParts(text: string): { owner?: string; name: string } | undefined {
  const parts = text.split(/::|[.#]/);
  if (!parts.every((part) => IDENTIFIER.test(part))) return undefined;
  const name = parts[parts.length - 1];
  return parts.length > 1 ? { owner: parts[parts.length - 2], name } : { name };
}

/**
 * What an inline code span names, as written. A file part is the text before the last `:` or `#` when that reads as a
 * path (a `/` or a file extension); the resolver decides whether a PR file has it.
 */
export function symbolReferences(text: string): SymbolReference[] {
  if (!text || text.length > MAX_REFERENCE) return [];
  const bare = bareCall(text);
  if (!bare || /\s/.test(bare)) return [];
  const out: SymbolReference[] = [];
  const split = /^(.+?\.[A-Za-z0-9]+|.*\/.+?)(?::|#)([^:#/]+)$/.exec(bare);
  if (split) {
    const parts = nameParts(split[2]);
    if (parts) out.push({ file: split[1], ...parts });
  }
  const parts = nameParts(bare);
  if (parts) out.push(parts);
  return out;
}

/** The first parsed reading of a span, for display and tests. */
export const symbolReference = (text: string): SymbolReference | undefined => symbolReferences(text)[0];

/** A changed definition, from a file's patch or its tree rows, as the rule counts it. */
interface Definition {
  file: SymbolLinkFile;
  name: string;
  kind: DefinitionKind;
  owner?: { name: string; kind: DefinitionKind };
  id: string;
  side: 'after' | 'before';
  start: number;
  end: number;
  signatureEnd?: number;
}

const CALLABLE_KINDS = new Set<DefinitionKind>(['function', 'method', 'test', 'macro']);

/** A file's changed definitions: from its patch when given (every file alike), else from its tree rows. */
function definitionsOf(file: SymbolLinkFile): Definition[] {
  if (file.definitions)
    return file.definitions.filter((definition) => !definition.unknown).map((definition) => ({
      file,
      name: definition.name,
      kind: definition.kind,
      owner: definition.owner,
      id: patchDefinitionId(definition),
      side: definition.side,
      start: definition.line,
      end: definition.line,
    }));
  const out: Definition[] = [];
  for (const node of walk(file.nodes ?? [])) {
    if (!definesSymbol(node)) continue;
    const parent = node.symbol?.parents.at(-1);
    out.push({
      file,
      name: node.definition.name,
      kind: node.definition.kind,
      owner: parent && { name: parent.name, kind: parent.kind },
      id: node.id,
      side: node.symbol?.side ?? 'after',
      start: node.definition.start,
      end: node.definition.end,
      signatureEnd: node.definition.signatureEnd,
    });
  }
  return out;
}

/** A file path matches what a span wrote when it is the same, or ends with it after a `/`. */
const pathMatches = (path: string, written: string) => {
  const clean = written.replace(/^\.?\//, '');
  return path === clean || path.endsWith(`/${clean}`);
};

/**
 * The definitions a name means, by file, counted as the callers rule counts them: every callable once (overloads and
 * methods of several classes each count), and a type once per file (a struct and its impl are one type).
 */
function distinct(found: readonly Definition[]): Definition[] {
  const seenTypes = new Set<string>();
  return found.filter((definition) => {
    if (CALLABLE_KINDS.has(definition.kind)) return true;
    const key = `${definition.file.url}\u0000${definition.file.path}\u0000${definition.owner?.name ?? ''}\u0000${definition.name}`;
    if (seenTypes.has(key)) return false;
    seenTypes.add(key);
    return true;
  });
}

const targetOf = ({ file, id, name, kind, side, start, end, signatureEnd }: Definition): SymbolLinkTarget => ({
  key: file.key,
  url: file.url,
  path: file.path,
  headSha: file.headSha,
  id,
  name,
  kind,
  side,
  start,
  end,
  ...(signatureEnd === undefined ? {} : { signatureEnd }),
});

/**
 * A resolver over the changed definitions of `files`, by the unique-name rule. Changes gives every changed file with
 * its patch's definitions (lib/patch-symbols.ts), so what links never depends on which files the reader opened, and
 * `complete` unless a file has no patch; the tree rows and `unreadNames` below are for callers without patches. `complete`: every changed file of the
 * PR is among them, or known to list no symbols. Until then a bare or owner-qualified name could be defined again in a
 * file not read yet, so it stays text; a name with its file (`store.ts:flush`) links only when that path matches
 * exactly one of the PR's changed files, read or not (`paths`, every changed file's path), and that one is read.
 *
 * `unreadNames`, when given, relaxes that without reading anything: the names the patches of the changed files whose
 * symbols are not known could define (`patchWords`). A bare or owner-qualified name links when it is unique among the
 * files read and none of those is it, since a changed definition almost always shows its name in its own hunk (a
 * changed line, the context around it, or the hunk header). The case left: a definition whose change shows nowhere near its name (a long body edited deep inside, its
 * signature outside every hunk) in a file not read yet; a link then could name the wrong one of two. Links never read.
 */
export function createSymbolResolver(
  files: readonly SymbolLinkFile[],
  complete: boolean,
  paths?: readonly string[],
  unreadNames?: ReadonlySet<string>
): SymbolResolver {
  const byName = new Map<string, Definition[]>();
  for (const file of files)
    for (const definition of definitionsOf(file)) {
      if (!IDENTIFIER.test(definition.name)) continue;
      let list = byName.get(definition.name);
      if (!list) byName.set(definition.name, (list = []));
      list.push(definition);
    }
  // A definition removed from one file and added to another under its name is a move: its new copy is the one. (The
  // tree's rows already say so; a patch only shows the two halves.)
  for (const [name, list] of byName) {
    const added = list.filter((definition) => definition.file.definitions && definition.side === 'after');
    if (!added.length) continue;
    byName.set(
      name,
      list.filter(
        (definition) =>
          !definition.file.definitions ||
          definition.side === 'after' ||
          !added.some((one) => one.file !== definition.file && one.kind === definition.kind && one.owner?.name === definition.owner?.name)
      )
    );
  }
  const signature = [...byName]
    .map(([name, list]) => `${name}=${list.map((d) => `${d.file.key}\u0000${d.id}\u0000${d.side}\u0000${d.start}`).join('|')}`)
    .sort()
    // Each file's head and outline: a push or a new parse makes a new resolver, so nothing reads a file's old lines.
    .concat(
      files.flatMap((file) =>
        (file.definitions ?? []).filter((one) => one.unknown).map((one) => `@unknown\u0000${file.key}\u0000${one.owner?.name ?? ''}`)
      )
    )
    .concat(
      files.map((file) => `@file\u0000${file.key}\u0000${file.url}\u0000${file.headSha}\u0000${file.blobSha ?? ''}\u0000${outlineVersion(file.outline)}`)
    )
    .concat(
      complete
        ? '@complete'
        : `@partial\u0000${paths?.join('\u0000') ?? ''}\u0000${unreadNames ? textHash([...unreadNames].sort().join(' ')) : '-'}`
    )
    .join('\n');
  // Diffs ask for a row's file on every name they look at: by path, not a walk of every file.
  const byPath = new Map<string, SymbolLinkFile[]>();
  for (const file of files) {
    const list = byPath.get(file.path);
    if (list) list.push(file);
    else byPath.set(file.path, [file]);
  }
  const unknownMembers: UnknownMember[] = files.flatMap((file) =>
    (file.definitions ?? [])
      .filter((definition) => definition.unknown)
      .map((definition) => ({ owner: definition.owner?.name, path: file.path, url: file.url }))
  );
  // A member found by its name alone, or by an owner or file that has an unknown changed member, might not be the only
  // one: then it stays text.
  // An unknown member blocks only what it could be: a member of its own type (named, where a type can overload a
  // name), or one found by name in its own file. One file's unparsed change never blocks the rest of the PR.
  const doubtful = (definition: Definition, reference: SymbolReference) => {
    if (definition.kind !== 'method' && !(definition.owner && MEMBER_OWNER_KINDS.has(definition.owner.kind))) return false;
    const here = unknownMembers.filter((unknown) => unknown.url === definition.file.url);
    if (reference.owner) return here.some((unknown) => unknown.owner === reference.owner && OVERLOADS.test(unknown.path));
    return here.some((unknown) => unknown.path === definition.file.path);
  };
  const cache = new Map<string, SymbolLinkTarget | undefined>();
  const resolveOne = (reference: SymbolReference): SymbolLinkTarget | undefined | null => {
    let found = byName.get(reference.name) ?? [];
    if (reference.file) {
      const written = reference.file;
      // A file part no PR file has: this reading does not apply (`Store.flush#x` reads as a name instead).
      const matching = (paths ?? files.map((file) => file.path)).filter((path) => pathMatches(path, written));
      if (!matching.length) return null;
      // Not every file is read: the path must name one changed file, and the PR's list must say so.
      if (!complete && (!paths || matching.length !== 1)) return undefined;
      found = found.filter((definition) => pathMatches(definition.file.path, written));
    } else if (!complete && (!unreadNames || unreadNames.has(reference.name))) return undefined;
    if (reference.owner) {
      const owner = reference.owner;
      const owned = found.filter((definition) => definition.owner?.name === owner);
      // In C# and Java one type is one file: `SeedlingAnimationUtils.PlaysClipOf` names PlaysClipOf in
      // SeedlingAnimationUtils.cs, though the patch did not show the class around it.
      found = owned.length ? owned : found.filter((definition) => !definition.owner && typeFileMatches(definition.file.path, owner));
    }
    const unique = distinct(found);
    return unique.length === 1 && !doubtful(unique[0], reference) ? targetOf(unique[0]) : undefined;
  };
  return {
    signature,
    complete,
    unread: (name) => !complete && (!unreadNames || unreadNames.has(name)),
    definitions: (name) =>
      distinct(byName.get(name) ?? []).map((definition) => ({
        target: targetOf(definition),
        kind: definition.kind,
        owner: definition.owner,
      })),
    file: (path, url) => byPath.get(path)?.find((file) => !url || file.url === url),
    unknownMembers,
    resolve(text) {
      if (cache.has(text)) return cache.get(text);
      let result: SymbolLinkTarget | undefined;
      for (const reference of symbolReferences(text)) {
        const one = resolveOne(reference);
        if (one === null) continue;
        result = one;
        break;
      }
      cache.set(text, result);
      return result;
    },
  };
}

/** A number per outline object: the tree's symbols make a new one when a file's text or definitions change. */
const outlineVersions = new WeakMap<object, number>();
let outlines = 0;
function outlineVersion(outline: FileOutline | undefined): number {
  if (!outline) return 0;
  let version = outlineVersions.get(outline);
  if (version === undefined) outlineVersions.set(outline, (version = ++outlines));
  return version;
}

/** What Changes is asked to open for a link: its file, its item, and where the patch put its definition. */
export const symbolLinkFile = (target: SymbolLinkTarget) => ({
  url: target.url,
  path: target.path,
  item: target.id,
  itemAt: { name: target.name, side: target.side, line: target.start },
});

/** A C# or Java file named for a type: `src/SeedlingAnimationUtils.cs` for `SeedlingAnimationUtils`. */
export const typeFileMatches = (path: string, type: string) =>
  /\.(?:cs|java)$/.test(path) && path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '') === type;

/** A resolver that knows nothing: every span stays text. */
export const NO_SYMBOLS: SymbolResolver = { signature: '', resolve: () => undefined };

/** A hunk header's ranges: `@@ -a,b +c,d @@`. */
function hunkRange(header: string, side: 'after' | 'before'): { start: number; end: number } | undefined {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
  if (!match) return undefined;
  const start = Number(side === 'after' ? match[3] : match[1]);
  const written = (side === 'after' ? match[4] : match[2]) as string | undefined;
  const count = written === undefined ? 1 : Number(written);
  // A side with no lines: an added or deleted file (`-0,0`) shows nothing of it; inside a file (a pure insertion or a
  // zero-context deletion) the hunk sits at its line, which counts as one.
  if (count === 0 && start === 0) return undefined;
  return { start, end: start + Math.max(count, 1) - 1 };
}

/**
 * The explanation section (1-based) that shows a symbol: one of its hunks is in the symbol's file and overlaps its
 * definition on its side. `current` wins when it is one of them, else the first. `sameFile` matches a section's file
 * path to the target (a stack's explanation names files by member). With it, the hunk's file path and the first line of
 * the symbol the hunk shows, for the jump to land on.
 */
export function coveringSection(
  slides: readonly { slideNumber: number; diffHunks: readonly { filePath: string; hunkHeader: string }[] }[],
  target: Pick<SymbolLinkTarget, 'side' | 'start' | 'end'>,
  sameFile: (filePath: string) => boolean,
  current?: number
): { section: number; filePath: string; line: number } | undefined {
  const covering: { section: number; filePath: string; line: number }[] = [];
  for (const slide of slides)
    for (const hunk of slide.diffHunks) {
      if (!sameFile(hunk.filePath)) continue;
      const range = hunkRange(hunk.hunkHeader, target.side);
      if (!range || range.start > target.end || range.end < target.start) continue;
      covering.push({ section: slide.slideNumber, filePath: hunk.filePath, line: Math.max(range.start, target.start) });
      break;
    }
  return covering.find((one) => one.section === current) ?? covering[0];
}

const WORDS = /[A-Za-z_$][\w$]*/g;
/** A name after a defining keyword: `fn x`, `class X`, `const x`, `impl<T> X for Y`, Go's `func (r *T) x`. */
const DEFINING =
  /\b(?:fn|def|function\*?|class|struct|enum|trait|type|interface|impl|const|func|var|let|val|mod|module|namespace|record|union|object|macro_rules!)\s*(?:<[^>]*>\s*|\([^)]*\)\s*)?([A-Za-z_$][\w$]*)(?:\s*<[^>]*>)?(?:\s+for\s+([A-Za-z_$][\w$]*))?/g;
/** A destructuring binding's names: `const { a, b } =`. */
const DESTRUCTURING = /\b(?:const|let|var|val)\s*[{[]([^}\]]*)[}\]]/g;
/** A member or variable defined at the start of a line: `flush = () =>`, `flush: () => void`, Python's `x = 1`. */
const ASSIGNED = /^\s*(?:(?:export|static|readonly|public|private|protected|pub)\s+)*([A-Za-z_$][\w$]*)\s*[?!]?\s*(?::(?!:)|=(?![=>]))/;
/** A method or function shape at the start of a line, modifiers and a return type first: `async flush(): T {`. */
const METHOD =
  /^\s*(?:(?:pub(?:\([^)]*\))?|async|export|default|static|public|private|protected|internal|override|virtual|abstract|readonly|unsafe|extern|final|sealed|synchronized|get|set|new|const)\s+)*(?:[\w$<>[\],.?]+\s+)?([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\s*\(/;
/** How a signature's line ends: its body, an arrow, or a parameter list that goes on. */
const SIGNATURE_END = /(?:\{|=>|\(|,|:|\))\s*$/;
const CONTROL = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'await', 'yield', 'new', 'typeof', 'match', 'with', 'elif']);

/**
 * The names some patches could define, for `unreadNames`: every word of a hunk header (which names the definition
 * around the change), and on any line, the names in a definition's place (after `fn`, `class`, `const` and the like,
 * an assignment or member at the start of a line, a method's shape). A name only used there does not count: a changed
 * definition shows its own name in its patch or its hunk header, so this still fails closed for a file not read yet.
 */
export function patchWords(patches: readonly string[]): Set<string> {
  const words = new Set<string>();
  const add = (word: string | undefined) => {
    if (word) words.add(word);
  };
  for (const patch of patches)
    for (const raw of patch.split('\n')) {
      if (raw.startsWith('@@')) {
        for (const match of raw.matchAll(WORDS)) add(match[0]);
        continue;
      }
      const line = raw.replace(/^[-+ ]/, '');
      for (const match of line.matchAll(DEFINING)) {
        add(match[1]);
        add(match[2]);
      }
      for (const match of line.matchAll(DESTRUCTURING)) for (const word of match[1].matchAll(WORDS)) add(word[0]);
      add(ASSIGNED.exec(line)?.[1]);
      if (SIGNATURE_END.test(line)) {
        const name = METHOD.exec(line)?.[1];
        if (name && !CONTROL.has(name)) add(name);
      }
    }
  return words;
}

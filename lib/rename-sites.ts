import type * as TreeSitter from 'web-tree-sitter';
import { hasHiddenCharacters, sensitiveChange } from './noise-safety';
import { HIDDEN_CHARACTERS_REASON, SENSITIVE_REASON, patchHunks, type ChangeBlock, type NoiseBlock } from './semantic-noise';

/**
 * Rename sites: the change blocks of a PR whose only change is a renamed name, folded under Noise switches › Renamed
 * names so the rename reads once, where it is declared, and not at each use.
 *
 * A rename is proven before any site folds, in one of two ways:
 * - the moved-symbol matcher (lib/moved-symbols.ts) matched a symbol that moved and changed its name;
 * - a top-level declaration changed in place, and its removed and added lines differ by that one name only:
 *   `function load(` to `function readAll(`, `def load(`, `fn load`, `class Store` and the like (`declarationRenames`).
 *   An indented one (a local, a nested function, a method) proves nothing: the same name elsewhere is another thing.
 * A name that is renamed two ways, or two names renamed into one, is no rename. A name must be an identifier of three
 * characters or more and not a keyword. A rename keeps the files that declare it.
 *
 * A site is a change block of a file of the same language family with as many removed lines as added ones, where each
 * removed line with every proven rename applied (whole identifiers only) reads exactly as its added line, and at least
 * one name changed. It folds only in a file that declares the name, or one whose changed import line names it from a
 * file that does. A block with any other change, a space included, stays open. So do: a block where the old name sits
 * inside a string literal (a rename of the text a program shows is not a rename of the code), on a receiver
 * (`cache.load`, which may be another method), or as a property, keyword argument or JSX attribute name; every block of
 * a file whose patch also binds either name as a parameter or local; a block with a row the trees read inside a multi-line string or comment,
 * or that the trees did not read (`plainRows`); a block with a bidirectional control or a zero-width character; every
 * block of a security-sensitive file (lib/noise-safety.ts); and the declaration itself, where the reader sees the
 * rename.
 *
 * A site folds like any quiet block (`withRenameSites`): a bar with its count that opens on a click, listed in the
 * file's Hidden list. It never folds without the file's comparison: a block the classifier did not read stays open.
 */

export interface Rename {
  from: string;
  to: string;
  /**
   * The paths of the files that declare the name. A site folds only in one of them, or in a file whose changed import
   * line names the old name and one of them; a rename that names no file folds nowhere.
   */
  files?: readonly string[];
}
export interface RenameSite extends ChangeBlock {
  renames: Rename[];
}

const IDENT = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
const KEYWORDS: ReadonlySet<string> = new Set(
  (
    'abstract as async await break case catch class const continue def default delete do elif else enum export extends ' +
    'false final finally fn for from func function get go if impl implements import in instanceof interface internal is ' +
    'let match mod mut namespace new nil none null object override package pass private protected pub public readonly ' +
    'record return sealed self set static struct super switch this throw trait true try type typeof undefined unsafe use ' +
    'using var virtual void where while with yield'
  ).split(' ')
);
/** Patch characters a family may hold for its declarations to be read: a larger family proves renames by moves only. */
export const MAX_RENAME_PATCH_CHARACTERS = 4_000_000;
/** Proven renames a family may hold: past it, none folds. */
export const MAX_RENAMES = 200;

export const renameable = (name: string) => name.length >= 3 && IDENT.test(name) && !KEYWORDS.has(name);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BOUNDARY_BEFORE = '(?<![\\p{L}\\p{N}_$])';
const BOUNDARY_AFTER = '(?![\\p{L}\\p{N}_$])';

/**
 * A declaration of `name` on a line, by its language's own words. With `topLevel`, only one at the start of its line:
 * no indentation (a local, a nested function or a method is no proof of a rename the whole family shares), and not the
 * method shorthand, which also reads a call followed by a block.
 */
function declares(line: string, name: string, topLevel = false): boolean {
  if (topLevel && /^\s/.test(line)) return false;
  const n = `${escape(name)}${BOUNDARY_AFTER}`;
  const text = line.trim();
  const patterns = [
    `^(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${n}`,
    `^(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:pub(?:\\([^)]*\\))?\\s+)?(?:class|interface|enum|type|namespace|struct|trait|record|mod)\\s+${n}`,
    `^(?:export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+${n}`,
    `^(?:async\\s+)?def\\s+${n}\\s*\\(`,
    `^(?:pub(?:\\([^)]*\\))?\\s+)?(?:const\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:extern\\s+"[^"]*"\\s+)?fn\\s+${n}`,
    `^func\\s+(?:\\([^)]*\\)\\s*)?${n}\\s*[[(]`,
    `^(?:(?:public|private|protected|internal|static|final|abstract|override|virtual|async|readonly|sealed|extern|unsafe|partial|synchronized)\\s+)+(?:[\\w<>\\[\\],.?]+\\s+)?${n}\\s*(?:<[^>]*>)?\\s*\\(`,
  ];
  // The method shorthand: enough to keep a declaration open, never to prove a rename.
  if (!topLevel) patterns.push(`^(?:async\\s+)?(?:get\\s+|set\\s+)?\\*?${n}\\s*(?:<[^>]*>)?\\s*\\([^)]*\\)\\s*(?::\\s*[^={]+)?\\{\\s*$`);
  return patterns.some((pattern) => new RegExp(pattern, 'u').test(text));
}

/** A patch's change blocks with their removed and added lines. */
export function patchBlocks(patch: string | undefined): (ChangeBlock & { old: string[]; now: string[] })[] {
  const hunks = patchHunks(patch);
  const blocks: (ChangeBlock & { old: string[]; now: string[] })[] = [];
  for (const hunk of hunks ?? []) {
    let oldLine = hunk.oldStart,
      newLine = hunk.newStart;
    let open: (ChangeBlock & { old: string[]; now: string[] }) | undefined;
    for (const row of hunk.rows) {
      if (row.type === ' ') {
        open = undefined;
        oldLine++;
        newLine++;
        continue;
      }
      if (!open) {
        open = { oldStart: oldLine, oldCount: 0, newStart: newLine, newCount: 0, old: [], now: [] };
        blocks.push(open);
      }
      if (row.type === '-') {
        open.oldCount++;
        open.old.push(row.text);
        oldLine++;
      } else {
        open.newCount++;
        open.now.push(row.text);
        newLine++;
      }
    }
  }
  return blocks;
}

const PIECES = /[\p{L}\p{N}_$]+|\s+|[^\s\p{L}\p{N}_$]/gu;
/** The one name two lines differ by, if they differ by exactly one name, wherever it appears. */
function oneNameSwap(old: string, now: string): Rename | undefined {
  const a = old.match(PIECES) ?? [],
    b = now.match(PIECES) ?? [];
  if (a.length !== b.length) return undefined;
  let swap: Rename | undefined;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (!IDENT.test(a[i]) || !IDENT.test(b[i])) return undefined;
    if (swap && (swap.from !== a[i] || swap.to !== b[i])) return undefined;
    swap = { from: a[i], to: b[i] };
  }
  return swap;
}

/**
 * Declarations renamed in place across a family's patches: one changed line, at the top level of its file, that
 * declares a name and changes only it.
 */
export function declarationRenames(patches: readonly { path: string; patch: string | undefined }[]): Rename[] {
  let size = 0;
  for (const { patch } of patches) size += patch?.length ?? 0;
  if (size > MAX_RENAME_PATCH_CHARACTERS) return [];
  const found: Rename[] = [];
  for (const { path, patch } of patches)
    for (const block of patchBlocks(patch)) {
      if (block.oldCount !== block.newCount) continue;
      block.old.forEach((old, i) => {
        const swap = oneNameSwap(old, block.now[i]);
        if (swap && renameable(swap.from) && renameable(swap.to) && declares(old, swap.from, true) && declares(block.now[i], swap.to, true))
          found.push({ ...swap, files: [path] });
      });
    }
  return found;
}

/** Renames from every source, less any name renamed two ways or two names renamed into one. */
export function provenRenames(...sources: readonly (readonly Rename[])[]): Rename[] {
  const to = new Map<string, Set<string>>(),
    from = new Map<string, Set<string>>(),
    files = new Map<string, Set<string>>();
  for (const list of sources)
    for (const { from: a, to: b, files: declared } of list) {
      if (a === b || !renameable(a) || !renameable(b)) continue;
      to.set(a, (to.get(a) ?? new Set()).add(b));
      from.set(b, (from.get(b) ?? new Set()).add(a));
      const known = files.get(a) ?? new Set();
      for (const file of declared ?? []) known.add(file);
      files.set(a, known);
    }
  const result: Rename[] = [];
  for (const [a, targets] of to) {
    if (targets.size !== 1) continue;
    const [b] = targets;
    // A rename's new name that is itself renamed, or that two names took: which reads where is unknown.
    if ((from.get(b)?.size ?? 0) !== 1 || to.has(b)) continue;
    result.push({ from: a, to: b, files: [...(files.get(a) ?? [])].sort() });
  }
  return result.length > MAX_RENAMES ? [] : result.sort((x, y) => (x.from < y.from ? -1 : x.from > y.from ? 1 : 0));
}

/** Whether `offset` of a line is inside a string literal, or the line's quotes cannot be told (an escape). */
function inString(line: string, offset: number): boolean {
  const head = line.slice(0, offset);
  if (/\\/.test(head) && /["'`]/.test(head)) return true;
  for (const quote of ['"', "'", '`']) if (head.split(quote).length % 2 === 0) return true;
  return false;
}

/** A name read on a receiver (`cache.load`, `self->load`, `Config::load`): maybe another thing of the same name. */
const MEMBER = /(?:\.|->|::)\s*$/;
const IMPORT_LINE = /^\s*(?:import\b|from\s+\S+\s+import\b|export\s.*\bfrom\b|(?:pub(?:\([^)]*\))?\s+)?use\s|using\s|.*\brequire\s*\()/;
/** A path with `.` and `..` read, `undefined` when it climbs out of the repository. */
function normalize(parts: readonly string[]): string | undefined {
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return undefined;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}
/**
 * The repository path a relative import names, from the importing file, less any extension: `./config` in
 * `src/use.ts` is `src/config`, Python's `from .config import` in `pkg/use.py` is `pkg/config`. A package name (bare
 * `vendor-sdk/utils`, Python's absolute `from pkg.config`) names no file of the PR: undefined.
 */
export function importTarget(path: string, line: string): string | undefined {
  const dir = path.split('/').slice(0, -1);
  const strip = (target: string | undefined) => target?.replace(/\.[^./]*$/, '');
  const quoted = /(?:from|import|require\s*\(|import\s*\()\s*['"]([^'"]+)['"]/.exec(line)?.[1];
  if (quoted !== undefined) return quoted.startsWith('./') || quoted.startsWith('../') ? strip(normalize([...dir, ...quoted.split('/')])) : undefined;
  const python = /^\s*from\s+(\.+)([\w.]*)\s+import\b/.exec(line);
  if (python) {
    const up = python[1].length - 1;
    if (up > dir.length) return undefined;
    return normalize([...dir.slice(0, dir.length - up), ...python[2].split('.')]);
  }
  return undefined;
}
/** Whether an import's target is a file: the file less its extension, or the folder of its index file. */
function targets(target: string, file: string): boolean {
  const bare = file.replace(/\.[^./]*$/, '');
  if (target === bare) return true;
  const parts = bare.split('/');
  return /^(?:index|mod|__init__)$/.test(parts.at(-1) ?? '') && parts.slice(0, -1).join('/') === target;
}
/**
 * Whether a file may fold a rename's sites: it declares the name, or one of its changed import lines named the old
 * name from a declaring file, by a relative path resolved from this file, and names the new one now. An import the
 * diff does not show, or one of a package, proves nothing.
 */
function renameReaches(path: string, rename: Rename, blocks: readonly { old: string[]; now: string[]; oldCount: number; newCount: number }[]): boolean {
  const files = rename.files ?? [];
  if (files.includes(path)) return true;
  const named = (line: string, name: string) => new RegExp(`${BOUNDARY_BEFORE}${escape(name)}${BOUNDARY_AFTER}`, 'u').test(line);
  return blocks.some(
    (block) =>
      block.oldCount === block.newCount &&
      block.old.some((old, i) => {
        if (!IMPORT_LINE.test(old) || !named(old, rename.from) || !named(block.now[i], rename.to)) return false;
        const target = importTarget(path, old);
        return target !== undefined && files.some((file) => targets(target, file));
      })
  );
}

/**
 * Whether a name at `offset` of a line is in a shape where it may name another thing: a property key (`load:`), a
 * shorthand property or destructured name (`{ load }`), a keyword argument, an assignment or a JSX attribute (`load=`).
 * An import's braces name the import itself.
 */
function unsafeShape(line: string, offset: number, name: string): boolean {
  const after = line.slice(offset + name.length);
  if (/^\s*:(?!:)/.test(after) || /^\s*=(?![=>])/.test(after)) return true;
  if (IMPORT_LINE.test(line)) return false;
  if (!/^\s*[,}]/.test(after)) return false;
  // The bracket the name sits in: a `{` is an object, a pattern or a block.
  let depth = 0;
  for (let i = offset - 1; i >= 0; i--) {
    const c = line[i];
    if (c === ')' || c === ']' || c === '}') depth++;
    else if (c === '(' || c === '[' || c === '{') {
      if (depth === 0) return c === '{';
      depth--;
    }
  }
  return false;
}

/**
 * Whether a patch also binds a name as a parameter or a local, on any line it shows: there, the name may be that
 * binding and not the renamed thing.
 */
function bindsLocally(rows: readonly string[], name: string): boolean {
  const n = `${escape(name)}${BOUNDARY_AFTER}`;
  const local = new RegExp(`^\\s+(?:(?:const|let|var|function)\\s+${n}|${n}\\s*=(?![=>]))`, 'u');
  const word = new RegExp(`${BOUNDARY_BEFORE}${n}`, 'u');
  const head = /\bfunction\b|=>|^\s*(?:async\s+)?def\s|\bfn\s|\bfunc\s|\)\s*(?::[^={]*)?\{\s*$/;
  return rows.some((row) => {
    if (local.test(row)) return true;
    if (!head.test(row)) return false;
    for (const group of row.matchAll(/\(([^()]*)\)/g)) if (word.test(group[1]) && !new RegExp(`${n}\\s*\\(`, 'u').test(group[1])) return true;
    return false;
  });
}

/**
 * The rename sites of one file's patch, for its family's proven renames. A name read on a receiver, or in a shape where
 * it may name another thing (`unsafeShape`), never folds; a rename folds only in a file it reaches (`renameReaches`) and
 * whose patch binds neither name as a parameter or local (`bindsLocally`).
 */
export function renameSites(path: string, patch: string | undefined, renames: readonly Rename[]): RenameSite[] {
  if (!renames.length || !patch) return [];
  const blocks = patchBlocks(patch);
  if (sensitiveChange(path, blocks.flatMap((block) => [...block.old, ...block.now]))) return [];
  const byName = new Map(renames.map((rename) => [rename.from, rename]));
  // Every row the patch shows, context too: where a parameter or a local of either name would be seen.
  const rows = (patchHunks(patch) ?? []).flatMap((hunk) => hunk.rows.map((row) => row.text));
  const reaches = new Map<string, boolean>();
  const reached = (rename: Rename) => {
    let known = reaches.get(rename.from);
    if (known === undefined)
      reaches.set(rename.from, (known = renameReaches(path, rename, blocks) && !bindsLocally(rows, rename.from) && !bindsLocally(rows, rename.to)));
    return known;
  };
  const pattern = new RegExp(`${BOUNDARY_BEFORE}(?:${[...byName.keys()].sort((a, b) => b.length - a.length).map(escape).join('|')})${BOUNDARY_AFTER}`, 'gu');
  const sites: RenameSite[] = [];
  for (const block of blocks) {
    if (!block.oldCount || block.oldCount !== block.newCount) continue;
    const used = new Map<string, Rename>();
    let ok = true;
    for (let i = 0; i < block.oldCount && ok; i++) {
      const old = block.old[i],
        now = block.now[i];
      if (hasHiddenCharacters(old) || hasHiddenCharacters(now)) {
        ok = false;
        break;
      }
      const renamed = old.replace(pattern, (name: string, offset: number) => {
        const rename = byName.get(name);
        if (!rename || inString(old, offset) || MEMBER.test(old.slice(0, offset)) || unsafeShape(old, offset, name) || !reached(rename)) {
          ok = false;
          return name;
        }
        used.set(name, rename);
        return rename.to;
      });
      // The declaration stays open: it is where the reader sees the rename.
      if (renamed !== now || [...used.keys()].some((name) => declares(old, name))) ok = false;
    }
    if (ok && used.size) {
      const { oldStart, oldCount, newStart, newCount } = block;
      sites.push({ oldStart, oldCount, newStart, newCount, renames: [...used.values()] });
    }
  }
  return sites;
}

const promoted = new WeakMap<readonly NoiseBlock[], WeakMap<readonly RenameSite[], NoiseBlock[]>>();
/**
 * A file's compared blocks with its rename sites as quiet blocks of their own kind, `rename`, under the Renamed names
 * switch. Only a block the classifier read as code, whose rows the trees read outside any multi-line string or comment
 * (`plainRows`), and no safety rule kept open becomes one; the same arrays give the
 * same result, so memos and token marks keep their keys.
 */
export function withRenameSites(blocks: readonly NoiseBlock[], sites: readonly RenameSite[] | undefined): readonly NoiseBlock[];
export function withRenameSites(blocks: readonly NoiseBlock[] | undefined, sites: readonly RenameSite[] | undefined): readonly NoiseBlock[] | undefined;
export function withRenameSites(blocks: readonly NoiseBlock[] | undefined, sites: readonly RenameSite[] | undefined): readonly NoiseBlock[] | undefined {
  if (!blocks || !sites?.length) return blocks;
  let bySites = promoted.get(blocks);
  const known = bySites?.get(sites);
  if (known) return known;
  const at = new Map(sites.map((site) => [`${site.oldStart},${site.oldCount},${site.newStart},${site.newCount}`, site]));
  let touched = false;
  const result = blocks.map((block): NoiseBlock => {
    const site = at.get(`${block.oldStart},${block.oldCount},${block.newStart},${block.newCount}`);
    if (!site || block.kind !== 'code' || !block.plainRows || block.reason === HIDDEN_CHARACTERS_REASON || block.reason === SENSITIVE_REASON) return block;
    touched = true;
    return { ...block, kind: 'rename', switches: ['renames'], renames: site.renames };
  });
  const value = touched ? result : (blocks as NoiseBlock[]);
  if (!bySites) promoted.set(blocks, (bySites = new WeakMap()));
  bySites.set(sites, value);
  return value;
}

/** A rename site's words: "Renamed `load` → `readAll`". */
export const renameWords = (renames: readonly Rename[]) => `Renamed ${renames.map((r) => `${r.from} → ${r.to}`).join(', ')}`;

const LITERAL = /string|comment|heredoc|template|raw_text/;
/** Whether a row's text from `column` sits in a string or comment node that spans more than one row. */
function inLongLiteral(tree: TreeSitter.Tree, row: number, column: number): boolean {
  for (let node: TreeSitter.Node | null = tree.rootNode.descendantForPosition({ row, column }); node; node = node.parent)
    if (LITERAL.test(node.type) && node.startPosition.row !== node.endPosition.row) return true;
  return false;
}
/**
 * For each block of a comparison, whether the trees read every changed row outside any multi-line string or comment
 * (a template literal, a triple-quoted string, a heredoc, a block comment): a row inside one has no quote of its own,
 * so a line's quotes cannot tell. A row's first and last characters are checked; undefined without both trees.
 */
export function blockPlainRows(
  texts: { before: string; after: string; blocks: readonly { oldRow: number; oldCount: number; newRow: number; newCount: number }[] },
  beforeTree: TreeSitter.Tree | null,
  afterTree: TreeSitter.Tree | null
): boolean[] | undefined {
  if (!beforeTree || !afterTree) return undefined;
  const oldLines = texts.before.split('\n'),
    newLines = texts.after.split('\n');
  const plain = (tree: TreeSitter.Tree, lines: string[], row: number) => {
    const line = lines[row] ?? '';
    const first = line.search(/\S/);
    if (first < 0) return true;
    const last = line.length - 1 - (line.match(/\s*$/)?.[0].length ?? 0);
    return !inLongLiteral(tree, row, first) && !inLongLiteral(tree, row, Math.max(first, last));
  };
  return texts.blocks.map((block) => {
    try {
      for (let k = 0; k < block.oldCount; k++) if (!plain(beforeTree, oldLines, block.oldRow + k)) return false;
      for (let k = 0; k < block.newCount; k++) if (!plain(afterTree, newLines, block.newRow + k)) return false;
      return true;
    } catch {
      return false;
    }
  });
}

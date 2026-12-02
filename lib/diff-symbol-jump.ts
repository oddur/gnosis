import type { SymbolLinkTarget, SymbolResolver } from './symbol-links';

/**
 * ⌘-click a name in a diff to go to it (components/DiffSymbolLinks.tsx): the pure parts. A diff's line is plain text
 * here (its syntax colours are a gradient, lib/token-gradient.ts), so the name at the pointer is read from the text:
 * an identifier, not one inside a string or a comment, as far as one line shows that.
 *
 * Which symbol it names is review text's rule (lib/symbol-links.ts), with the line's file as context, and fails closed:
 * an unqualified name goes to its file's own definition when that file defines it exactly once; otherwise, and for a
 * member (`obj.flush()`, `Store::load`), the name needs exactly one changed definition across the PR. A name at its own
 * definition (its signature's lines) is not a link to itself.
 */

export interface DiffIdentifier {
  name: string;
  /** Its columns in the line: `start` inclusive, `end` exclusive. */
  start: number;
  end: number;
  /** Written as a member: after `.`, `?.`, `::` or `->`. */
  qualified: boolean;
}

const WORD = /[A-Za-z0-9_$]/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/**
 * Whether column `index` of `line` is code: not in a string ('…', "…", `…`) or a comment (`//`, `/* … *\/`, a line that
 * continues a block comment with `*`, a `# ` comment). One line is all it sees, so a string or comment opened on an
 * earlier line reads as code; the resolver then has the last word.
 */
export function isCodeAt(line: string, index: number): boolean {
  const trimmed = line.trimStart();
  if (/^(\*|\/\*|#\s|#$|<!--)/.test(trimmed) && !/^\*\//.test(trimmed)) return false;
  let quote = '';
  for (let i = 0; i < index; i++) {
    const char = line[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'" || char === '`') quote = char;
    else if (char === '/' && line[i + 1] === '/') return false;
    else if (char === '/' && line[i + 1] === '*') {
      const close = line.indexOf('*/', i + 2);
      if (close < 0 || close + 2 > index) return false;
      i = close + 1;
    }
  }
  return !quote;
}

/**
 * The identifier at a caret offset in a line (between characters: the one after it, else the one before), or
 * undefined: a number, a gap, or a name in a string or comment. Generics and calls end it
 * (`load<T>(id)` → `load`); a member's name is qualified (`obj.flush` at `flush`), a spread's is not (`...rest`).
 */
export function identifierAt(line: string, offset: number): DiffIdentifier | undefined {
  if (offset < 0 || offset > line.length) return undefined;
  let at = offset;
  if (!WORD.test(line[at] ?? '')) at = offset - 1;
  if (at < 0 || !WORD.test(line[at] ?? '')) return undefined;
  let start = at,
    end = at + 1;
  while (start > 0 && WORD.test(line[start - 1])) start--;
  while (end < line.length && WORD.test(line[end])) end++;
  const name = line.slice(start, end);
  if (!IDENTIFIER.test(name) || !isCodeAt(line, start)) return undefined;
  const before = line.slice(Math.max(0, start - 3), start);
  const qualified =
    (before.endsWith('.') && !before.endsWith('..')) || before.endsWith('::') || before.endsWith('->');
  return { name, start, end, qualified };
}

/** Where a name in a diff sits: its file (and PR, for a stack), and the row's line on its side. */
export interface DiffPlace {
  path?: string;
  url?: string;
  line?: number;
  side: 'after' | 'before';
}

/** The name sits in the definition it names: on its side, within its signature's lines. */
export function isOwnDefinition(target: SymbolLinkTarget, place: DiffPlace): boolean {
  if (place.line === undefined || target.path !== place.path || (place.url && target.url !== place.url)) return false;
  if (target.side !== place.side) return false;
  return place.line >= target.start && place.line <= Math.max(target.start, target.signatureEnd ?? target.start);
}

/** The changed symbol a name in a diff goes to, by the rule above; undefined when it does not resolve or is itself. */
export function resolveDiffIdentifier(
  resolver: SymbolResolver,
  identifier: Pick<DiffIdentifier, 'name' | 'qualified'>,
  place: DiffPlace
): SymbolLinkTarget | undefined {
  let target: SymbolLinkTarget | undefined;
  if (!identifier.qualified && place.path) {
    // The file-qualified reading of review text (`src/store.ts:flush`): exactly one definition in that file.
    const local = resolver.resolve(`${place.path}:${identifier.name}`);
    if (local && local.name === identifier.name && local.path === place.path && (!place.url || local.url === place.url))
      target = local;
  }
  target ??= resolver.resolve(identifier.name);
  if (!target || target.name !== identifier.name || isOwnDefinition(target, place)) return undefined;
  return target;
}

import { syntaxLanguage, type SyntaxLanguage } from './syntax-scope';
import type { OutlineSide } from './tree-symbol-paths';
import { OVERLOADS, typeFileMatches, type SymbolDefinition, type SymbolLinkTarget, type SymbolResolver } from './symbol-links';
import { definitionOn } from './patch-symbols';
import { diffOutline } from './diff-outlines';
import { isWorktreeUrl } from './local-url';

/**
 * ⌘-click a name in a diff to go to it (components/DiffSymbolLinks.tsx): the pure parts. A diff's line is plain text
 * here (its syntax colours are a gradient, lib/token-gradient.ts), so the name at the pointer is read from the text:
 * an identifier, not one inside a string or a comment, as far as one line shows that.
 *
 * Which changed symbol it names fails closed, on review text's definitions (lib/symbol-links.ts) and the whole outline
 * of the line's file (every definition, and its text):
 * - The line's file must be known, at the same head as the diff, on the line's side. Otherwise nothing links.
 * - A name at a definition of it (its signature's lines, on either side) is that definition, not a use.
 * - A member (`obj.flush()`, `Store::load`, `self->run`) goes to a changed method: the one whose owner is written
 *   (`Store.load`), else the one method of that name in the PR. A capitalised owner the PR does not change: nothing.
 * - A bare name the file defines goes to that definition, when it is the file's only one of that name and it changed,
 *   and is not a method (only Java and C# call a method by its bare name). A file that also binds the name otherwise
 *   (a parameter, a local, an import) may shadow it: nothing.
 * - A bare name the file imports by name goes to the changed function of that name in the imported file, when the
 *   import's source is a relative path that names one of the PR's files.
 * - A bare name the file neither defines nor binds needs exactly one changed function or type of that name in the PR.
 */

export interface DiffIdentifier {
  name: string;
  /** Its columns in the line: `start` inclusive, `end` exclusive. */
  start: number;
  end: number;
  /** Written as a member: after `.`, `?.`, `::` or `->`. */
  qualified: boolean;
  /** The name written before the member's separator (`Store` in `Store.load`), when it is a plain name. */
  qualifier?: string;
}

const WORD = /[A-Za-z0-9_$]/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/** Languages whose comments start with `#`. */
const HASH_COMMENTS = new Set<SyntaxLanguage>(['python', 'yaml']);
/** Languages where a method calls another of its class by its bare name. */
const IMPLICIT_THIS = new Set<SyntaxLanguage>(['java', 'csharp']);
/** The kinds a method belongs to: a function inside one of these is a member. */
const TYPE_KINDS = new Set(['class', 'interface', 'struct', 'enum', 'impl', 'trait', 'type']);

/**
 * Whether column `index` of `line` is code: not in a string or a comment (`//`, `/* … *\/`, a line that continues a
 * block comment with `* `; in Python and YAML `#` instead of the slashes). In Rust, `'a` is a lifetime, not a string. One line is all it
 * sees, so a string or comment opened on an earlier line reads as code; the resolver then has the last word.
 */
export function isCodeAt(line: string, index: number, language?: SyntaxLanguage): boolean {
  if (/^\s*\*(\s|$)/.test(line)) return false;
  const hash = language !== undefined && HASH_COMMENTS.has(language);
  let quote = '';
  for (let i = 0; i < index; i++) {
    const char = line[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === "'" && language === 'rust' && /^'[A-Za-z_]/.test(line.slice(i, i + 2)) && line[i + 2] !== "'") {
      // A lifetime (`&'a str`) or a label (`'outer:`): the name after it is code.
      continue;
    }
    if (char === '"' || char === "'" || char === '`') quote = char;
    else if (hash) {
      if (char === '#') return false;
    } else if (char === '/' && line[i + 1] === '/') return false;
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
 * undefined: a number, a gap, or a name in a string or comment. Generics and calls end it (`load<T>(id)` → `load`); a
 * member's name is qualified (`obj.flush` at `flush`), a spread's is not (`...rest`).
 */
export function identifierAt(line: string, offset: number, language?: SyntaxLanguage): DiffIdentifier | undefined {
  if (offset < 0 || offset > line.length) return undefined;
  let at = offset;
  if (!WORD.test(line[at] ?? '')) at = offset - 1;
  if (at < 0 || !WORD.test(line[at] ?? '')) return undefined;
  let start = at,
    end = at + 1;
  while (start > 0 && WORD.test(line[start - 1])) start--;
  while (end < line.length && WORD.test(line[end])) end++;
  const name = line.slice(start, end);
  if (!IDENTIFIER.test(name) || !isCodeAt(line, start, language)) return undefined;
  // A private name (`this.#flush`) is its class's own: never a changed symbol of that name elsewhere.
  if (line[start - 1] === '#') return undefined;
  // A key or a name being declared, not a use: `save({ flush: true })`, a key on its own line, `(a: T)`, `f(a, b: 1)`.
  if (/^\s*:(?!:)/.test(line.slice(end)) && /(?:^|[{,(])\s*$/.test(line.slice(0, start))) return undefined;
  const before = line.slice(Math.max(0, start - 3), start);
  const separator =
    before.endsWith('::') || before.endsWith('->') || before.endsWith('?.')
      ? 2
      : before.endsWith('.') && !before.endsWith('..')
        ? 1
        : 0;
  if (!separator) return { name, start, end, qualified: false };
  let from = start - separator;
  while (from > 0 && WORD.test(line[from - 1])) from--;
  const written = line.slice(from, start - separator);
  return { name, start, end, qualified: true, qualifier: IDENTIFIER.test(written) ? written : undefined };
}

/**
 * A selection that is one name, spaces around it aside (a double-click off macOS takes the space after it): the name's
 * columns in its row, from the column the selection starts at. Undefined for anything else.
 */
export function selectedName(text: string, column: number): { start: number; end: number } | undefined {
  const word = text.trim();
  if (!IDENTIFIER.test(word)) return undefined;
  const start = column + text.indexOf(word);
  return { start, end: start + word.length };
}

/** Where a name in a diff sits: its file (and PR, for a stack), the diff's head, and the row's line on its side. */
export interface DiffPlace {
  path?: string;
  url?: string;
  /** The revision the diff shows: a file or symbol read at another one is not this code. */
  headSha?: string;
  line?: number;
  side: 'after' | 'before';
  /** The row's text: on a side whose outline was not read, it tells whether the row defines the name. */
  text?: string;
}

/** How a file binds a name besides defining it. */
export type NameBinding = { kind: 'local' } | { kind: 'import'; source: string };

const escape = (text: string) => text.replace(/[$]/g, '\\$');
/** What follows a parameter list's `)`: a return type, then the body or the arrow (`{`, `=>`, Python's `:`). */
const AFTER_PARAMETERS = /^\s*(?::[^={;]*?)?\s*(?:->[^{;:]*)?\s*(?:=>|\{|:)/;
/** Words whose parentheses hold a condition, not parameters. */
const CONDITION = /\b(?:if|elif|while|for|switch|with|return|await|yield|not|and|or|in)\s*$/;

/**
 * Whether `bound` (the name in a binding's place: after `(`, `,`, `{` or `[`, not after a type's `:`) is inside a
 * parenthesised list that reads as parameters: followed by a body or an arrow, and not a condition (`if (x) {`). The
 * list may span lines and destructure (`({ flush }) =>`, `function Panel({ flush }: P)`), and a pattern counts too
 * (Rust's `Some(flush) =>`). A name in a parameter's type (`(target: Target) =>`) binds nothing.
 */
function parameterOf(text: string, bound: RegExp): boolean {
  const opens: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '(') opens.push(i);
    else if (char === ')' && opens.length) {
      const open = opens.pop() as number;
      if (!bound.test(text.slice(open + 1, i))) continue;
      if (CONDITION.test(text.slice(Math.max(0, open - 12), open))) continue;
      if (AFTER_PARAMETERS.test(text.slice(i + 1, i + 200))) return true;
    }
  }
  return false;
}

/**
 * How a file's text binds `name` other than by a definition: a parameter, a local, an assignment or a loop variable
 * ('local'), or a named import ('import', with its source). Any doubt reads as 'local'. Lines in `skip` (a definition's
 * own signature lines) do not count. Matches in comments and strings count too: that only makes it stricter.
 */
export function nameBinding(text: string, name: string, language: SyntaxLanguage | undefined, skip: (line: number) => boolean = () => false): NameBinding | undefined {
  if (!text.includes(name)) return undefined;
  const n = escape(name);
  const word = new RegExp(`(?<![\\w$])${n}(?![\\w$])`);
  const locals = [
    new RegExp(`\\b(?:let|const|var|val|mut|auto|global|nonlocal)\\s+${n}(?![\\w$])`),
    // Any pattern a `let` binds: Rust's `if let Some(x) =`, `while let`, `let (a, x) =`.
    new RegExp(`\\blet\\b[^=;\\n]*(?<![\\w$.])${n}(?![\\w$])`),
    new RegExp(`\\b(?:let|const|var)\\s*[\\[{][^\\]}]*(?<![\\w$])${n}(?![\\w$])`),
    new RegExp(`(?<![\\w$.])${n}\\s*(?::=|=(?![=>]))`),
    // A list assigned at once (`flush, err := open()`): only where a statement starts, not in a parameter list.
    new RegExp(`(?:^|[;{])\\s*${n}\\s*(?:,\\s*[\\w$]+\\s*)+(?::=|=(?![=>]))`),
    new RegExp(`(?<![\\w$.])${n}\\s*=>`),
    new RegExp(`\\bfor\\s*\\(?\\s*(?:(?:let|const|var)\\s+)?(?:[\\w$]+\\s*,\\s*)*${n}(?![\\w$])`),

    new RegExp(`\\bcatch\\s*\\(\\s*${n}(?![\\w$])`),
    new RegExp(`\\|\\s*(?:mut\\s+)?${n}\\s*[|,:]`),
    new RegExp(`\\blambda\\b[^:]*(?<![\\w$])${n}(?![\\w$])`),
  ];
  const alias = new RegExp(`\\bas\\s+${n}(?![\\w$])`);
  const lines = text.split('\n');
  let local = false;
  for (let index = 0; index < lines.length && !local; index++) {
    const line = lines[index];
    if (!line.includes(name) || !word.test(line) || skip(index + 1)) continue;
    if (/^\s*(?:import|using)\b/.test(line) && (language === 'java' || language === 'csharp' || language === 'go')) local = true;
    else if (locals.some((pattern) => pattern.test(line))) local = true;
    // `as name` binds in an import or export, a Rust use, a Python import, with or except; elsewhere it is a cast.
    else if (alias.test(line) && /^\s*(?:import|export|use|pub(?:\([^)]*\))?\s+use|from|with|async\s+with|except)\b/.test(line)) local = true;
  }
  // Go writes a parameter's type after its name (`flush func()`).
  const follows = language === 'go' ? '(?=\\s*(?:[:,)=?}\\]|]|$)|\\s+[\\w*[&])' : '(?=\\s*(?:[:,)=?}\\]|]|$))';
  const bound = new RegExp(`(?:^|[,({[]|\\.\\.\\.)\\s*(?:&\\s*(?:mut\\s+)?|mut\\s+|\\*{1,2})?${n}${follows}`);
  if (!local && parameterOf(text, bound)) local = true;
  let imported: NameBinding | undefined;
  const importedAs = (items: string, source: string) => {
    for (const raw of items.replace(/[(){}]/g, '').split(',')) {
      const item = raw.trim().replace(/^type\s+/, '');
      const alias = /^([\w$.]+)\s+as\s+([\w$]+)$/.exec(item);
      if (alias ? alias[2] === name : false) local = true;
      else if (item === name) imported = { kind: 'import', source };
    }
  };
  if (language === 'typescript' || language === 'tsx' || language === 'javascript') {
    for (const match of text.matchAll(/\bimport\s+(?:type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/g)) {
      const clause = match[1];
      const braces = /\{([^}]*)\}/.exec(clause);
      if (braces) importedAs(braces[1], match[2]);
      const rest = clause.replace(/\{[^}]*\}/, '');
      if (word.test(rest)) local = true; // A default or namespace import: it names the module, not a definition of it.
    }
  } else if (language === 'rust') {
    for (const match of text.matchAll(/\buse\s+([^;]+);/g))
      for (const use of rustUses(match[1].replace(/\s+/g, ' '), [])) {
        if ('glob' in use || (use.alias ?? use.item) !== name) continue;
        if (use.alias && use.alias !== use.item) local = true;
        else imported = { kind: 'import', source: use.module.join('::') };
      }
  } else if (language === 'python') {
    for (const match of text.matchAll(/^\s*from\s+([.\w]+)\s+import\s+(\([^)]*\)|[^\n#]+)/gm)) importedAs(match[2], match[1]);
    for (const match of text.matchAll(/^\s*import\s+([^\n#]+)/gm)) if (word.test(match[1])) local = true;
  }
  if (local) return { kind: 'local' };
  return imported;
}

/** Splits a list at its top-level commas: `a, b::{c, d}` → `a`, `b::{c, d}`. */
function topLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0,
    from = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '{') depth++;
    else if (list[i] === '}') depth--;
    else if (list[i] === ',' && depth === 0) {
      parts.push(list.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(list.slice(from));
  return parts.map((part) => part.trim()).filter(Boolean);
}

type RustUse = { module: string[]; item: string; alias?: string } | { glob: true };
/** The names a Rust `use` tree brings in, with the module each comes from: `super::a::{b, c as d, e::{self}}`. */
export function rustUses(tree: string, prefix: string[]): RustUse[] {
  const text = tree.trim();
  const brace = text.indexOf('{');
  if (brace >= 0 && text.endsWith('}')) {
    const head = text.slice(0, brace).replace(/::\s*$/, '');
    const base = [...prefix, ...head.split('::').map((part) => part.trim()).filter(Boolean)];
    return topLevel(text.slice(brace + 1, -1)).flatMap((part) => rustUses(part, base));
  }
  const alias = /^(.*?)\s+as\s+([\w$]+)$/.exec(text);
  const segments = [...prefix, ...(alias ? alias[1] : text).split('::').map((part) => part.trim()).filter(Boolean)];
  const item = segments.at(-1);
  if (!item) return [];
  if (item === '*') return [{ glob: true }];
  // `a::b::{self}` brings in `b` itself.
  if (item === 'self') segments.pop();
  const own = segments.at(-1);
  return own ? [{ module: segments.slice(0, -1), item: own, alias: alias?.[2] }] : [];
}

/**
 * The files a Rust module path names, without their extension: `super::market_actions` from `src/a/orders.rs` →
 * `src/a/market_actions` (`.rs`, or a folder's `mod.rs`). `self`, `super` and `crate` (the nearest `src` folder) only:
 * another crate's path is not followed.
 */
function rustModules(source: string, fromPath: string): { exact: string[] } | undefined {
  const segments = source.split('::').filter(Boolean);
  const parts = fromPath.split('/');
  const stem = (parts.pop() ?? '').replace(/\.rs$/, '');
  // A `mod.rs`, `lib.rs` or `main.rs` is its folder's module; another file is a module of its own, its children in a
  // folder of its name.
  const root = stem === 'mod' || stem === 'lib' || stem === 'main';
  let base: string[];
  let at = 1;
  if (segments[0] === 'crate') {
    const src = parts.lastIndexOf('src');
    if (src < 0) return undefined;
    base = parts.slice(0, src + 1);
    if (segments.length === 1) return { exact: [[...base, 'lib'].join('/'), [...base, 'main'].join('/')] };
  } else if (segments[0] === 'self') {
    if (segments.length === 1) return { exact: [fromPath.replace(/\.rs$/, '')] };
    base = root ? parts : [...parts, stem];
  } else if (segments[0] === 'super') {
    base = root ? parts.slice(0, -1) : parts;
    for (; segments[at] === 'super'; at++) {
      if (!base.length) return undefined;
      base = base.slice(0, -1);
    }
  } else return undefined;
  const path = [...base, ...segments.slice(at)].filter(Boolean).join('/');
  if (!path) return undefined;
  return { exact: [path, `${path}/mod`, ...(segments.length === at ? [`${path}/lib`, `${path}/main`] : [])] };
}

/** The files an import's source can name, without their extension: `./store` from `src/a.ts` → `src/store`. */
export function importedModules(source: string, fromPath: string, language: SyntaxLanguage | undefined): { exact: string[] } | undefined {
  const folder = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
  const join = (parts: string[]) => {
    const out: string[] = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!out.length) return undefined;
        out.pop();
      } else out.push(part);
    }
    return out.join('/');
  };
  if (language === 'rust') return rustModules(source, fromPath);
  if (language === 'python') {
    const dots = /^\.*/.exec(source)?.[0].length ?? 0;
    const module = source.slice(dots).split('.').filter(Boolean);
    // An absolute module could be any package on the path: only relative imports are followed.
    if (!dots) return undefined;
    const base = folder.split('/').filter(Boolean);
    for (let up = 1; up < dots; up++) if (!base.pop()) return undefined;
    const path = join([...base, ...module]);
    return path ? { exact: [path, `${path}/__init__`] } : undefined;
  }
  if (!source.startsWith('.')) return undefined;
  const path = join([...folder.split('/'), ...source.replace(/\.(?:[cm]?[jt]sx?)$/, '').split('/')]);
  return path ? { exact: [path, `${path}/index`] } : undefined;
}

const SELF = new Set(['self', 'this', 'Self']);
const OWNER_KINDS = new Set(['class', 'impl', 'trait', 'struct', 'interface', 'enum']);
/** The innermost type whose lines hold `line`, in a file side's outline. */
function enclosingType(side: OutlineSide | undefined, line: number): string | undefined {
  let found: { name: string; size: number } | undefined;
  for (const definition of side?.definitions ?? [])
    if (OWNER_KINDS.has(definition.kind) && definition.start <= line && definition.end >= line) {
      const size = definition.end - definition.start;
      if (!found || size < found.size) found = { name: definition.name, size };
    }
  return found?.name;
}

const withoutExtension = (path: string) => path.replace(/\.[^./]+$/, '');
const member = (definition: SymbolDefinition) =>
  definition.kind === 'method' || (!!definition.owner && TYPE_KINDS.has(definition.owner.kind));
const unique = (found: readonly SymbolDefinition[]) => (found.length === 1 ? found[0].target : undefined);

const bindings = new WeakMap<OutlineSide, Map<string, NameBinding | null>>();
function bindingIn(side: OutlineSide, name: string, language: SyntaxLanguage | undefined): NameBinding | undefined {
  let known = bindings.get(side);
  if (!known) bindings.set(side, (known = new Map<string, NameBinding | null>()));
  const cached = known.get(name);
  if (cached !== undefined) return cached ?? undefined;
  const own = side.definitions.filter((definition) => definition.name === name);
  const found = nameBinding(side.text, name, language, (line) =>
    own.some((definition) => line >= definition.start && line <= Math.max(definition.start, definition.signatureEnd))
  );
  known.set(name, found ?? null);
  return found;
}

/** The changed symbol a name in a diff goes to, by the rule above; undefined whenever that is in doubt. */
export function resolveDiffIdentifier(
  resolver: SymbolResolver,
  identifier: Pick<DiffIdentifier, 'name' | 'qualified' | 'qualifier'>,
  place: DiffPlace
): SymbolLinkTarget | undefined {
  const target = resolveIn(resolver, identifier, place);
  return target && target.headSha === place.headSha ? target : undefined;
}

function resolveIn(
  resolver: SymbolResolver,
  { name, qualified, qualifier }: Pick<DiffIdentifier, 'name' | 'qualified' | 'qualifier'>,
  place: DiffPlace
): SymbolLinkTarget | undefined {
  if (!resolver.definitions || !resolver.file || !place.path || place.line === undefined || !place.headSha) return undefined;
  const file = resolver.file(place.path, place.url);
  if (!file || file.headSha !== place.headSha) return undefined;
  const language = syntaxLanguage(file.path);
  // What its own file defines and binds: as a diff of it parsed it (whichever view shows it), else as Changes read it.
  const outline = diffOutline(file.url, file.path, file.headSha, isWorktreeUrl(file.url) ? file.blobSha : undefined) ?? file.outline;
  const exact = outline?.[place.side];
  // The name at its own definition is that definition, not a use: the row's own text says so, as the patch index reads
  // definitions (lib/patch-symbols.ts), whether or not the file's outline is known; without the text, its outline.
  if (place.text !== undefined) {
    if (definitionOn(place.text, language)?.name === name) return undefined;
  } else {
    const line = place.line;
    const at = (definition: { name: string; start: number; signatureEnd: number }) =>
      definition.name === name && line >= definition.start && line <= Math.max(definition.start, definition.signatureEnd);
    if (!exact || exact.definitions.some(at)) return undefined;
  }
  const found = resolver.definitions(name);
  if (qualified) {
    if (resolver.unread?.(name) ?? !resolver.complete) return undefined;
    const inPr = found.filter((definition) => definition.target.url === file.url);
    // Changed members the patches do not name (lib/patch-symbols.ts `unknown`): each could only be a member of its own
    // type, in its own file.
    const unknown = (resolver.unknownMembers ?? []).filter((one) => one.url === file.url);
    // `self.run()`, `this.run()`: the type around the row, as its own file's outline says.
    const owner = qualifier && SELF.has(qualifier) ? enclosingType(exact, place.line) : qualifier;
    // An owner written as the qualifier (`Store.load`, `Limits.MAX`), or the row's own: its members, properties too. In
    // C# and Java, a type is its file: `Utils.PlaysClipOf` finds PlaysClipOf in Utils.cs when the patch showed no class.
    let owned = inPr.filter((definition) => owner !== undefined && definition.owner?.name === owner);
    if (!owned.length && owner !== undefined)
      owned = inPr.filter((definition) => !definition.owner && typeFileMatches(definition.target.path, owner));
    if (owned.length) {
      if (unknown.some((one) => one.owner === owner && OVERLOADS.test(one.path))) return undefined;
      return unique(owned);
    }
    // `this.flush()` in a type the row's file knows, which changed no `flush`: its own, unchanged, or one it inherits.
    if (qualifier && SELF.has(qualifier) && owner !== undefined) return undefined;
    if (qualifier && /^[A-Z]/.test(qualifier) && qualifier !== 'Self') return undefined;
    // A value's member (`obj.flush()`, `self.run()`): the one method of that name, unless its own file has a changed
    // member the patch does not name, which could be another of that name.
    // A C# or Java field or property whose class the patch did not show is a member all the same: those languages have
    // nothing outside a type.
    const typeMember = (definition: SymbolDefinition) =>
      definition.kind === 'property' && !definition.owner && /\.(?:cs|java)$/.test(definition.target.path);
    const target = unique(inPr.filter((definition) => member(definition) || typeMember(definition) || definition.owner?.kind === 'module'));
    if (target && unknown.some((one) => one.path === target.path)) return undefined;
    return target;
  }
  // A bare name needs what its own file defines and binds: the file is on screen, so its outline comes; until then
  // nothing links, and then always the same target. A removed line in a file read on its new side only: that side's
  // definitions and bindings stand in.
  const side = exact ?? (place.side === 'before' ? outline?.after : undefined);
  if (!side) return undefined;
  const own = side.definitions.filter((definition) => definition.name === name);
  let binding = bindingIn(side, name, language);
  if (!exact) {
    // A removed row with its old side unread: the new text stands in, and the lines the patch removed must not define
    // or bind it either (a deleted local). Without them, nothing.
    if (file.removed === undefined) return undefined;
    if (file.removed.split('\n').some((removed) => definitionOn(removed, language)?.name === name)) return undefined;
    const removed = nameBinding(file.removed, name, language);
    if (removed?.kind === 'local') binding = removed;
    else binding ??= removed;
  }
  if (own.length) {
    if (own.length !== 1 || binding) return undefined;
    // The file defines it once, and the PR changes it there: that one.
    const mine = found.filter((definition) => definition.target.path === file.path && definition.target.url === file.url);
    if (mine.length !== 1 || (member(mine[0]) && !(language && IMPLICIT_THIS.has(language)))) return undefined;
    return mine[0].target;
  }
  if (binding?.kind === 'local') return undefined;
  const free = found.filter((definition) => !definition.owner && definition.target.url === file.url);
  if (binding?.kind === 'import') {
    const modules = importedModules(binding.source, file.path, language);
    if (!modules) return undefined;
    return unique(
      free.filter((definition) => {
        const path = withoutExtension(definition.target.path);
        return modules.exact.includes(path);
      })
    );
  }
  if (resolver.unread?.(name) ?? !resolver.complete) return undefined;
  return unique(free);
}

/** Lines longer than this are not searched for every name: a minified line would cost a frame on its own. */
const MAX_REVEAL_LINE = 1_000;

/** Every name in a line that is code, left to right (`identifierAt` at each one). */
export function identifiersIn(line: string, language?: SyntaxLanguage): DiffIdentifier[] {
  if (line.length > MAX_REVEAL_LINE) return [];
  const out: DiffIdentifier[] = [];
  for (const match of line.matchAll(/[A-Za-z_$][\w$]*/g)) {
    if (match.index > 0 && WORD.test(line[match.index - 1])) continue;
    const identifier = identifierAt(line, match.index, language);
    if (identifier?.start === match.index) out.push(identifier);
  }
  return out;
}

/**
 * The names in a row that go to a changed symbol, by the rule above, with where each goes: what ⌘ held underlines
 * in a diff's rows on screen (components/DiffSymbolLinks.tsx).
 */
export function resolvableIn(
  resolver: SymbolResolver,
  line: string,
  place: DiffPlace
): { start: number; end: number; target: SymbolLinkTarget }[] {
  const language = place.path ? syntaxLanguage(place.path) : undefined;
  const here = { ...place, text: line };
  return identifiersIn(line, language).flatMap((identifier) => {
    const target = resolveDiffIdentifier(resolver, identifier, here);
    return target ? [{ start: identifier.start, end: identifier.end, target }] : [];
  });
}

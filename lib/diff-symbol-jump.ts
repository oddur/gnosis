import { syntaxLanguage, type SyntaxLanguage } from './syntax-scope';
import type { OutlineSide } from './tree-symbol-paths';
import type { SymbolDefinition, SymbolLinkTarget, SymbolResolver } from './symbol-links';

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
 *   import's source is a relative path (or a Python module) that names one of the PR's files.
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
 * block comment with `* `, and `#` in Python and YAML). In Rust, `'a` is a lifetime, not a string. One line is all it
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
    else if (hash && char === '#') return false;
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
}

/** How a file binds a name besides defining it. */
export type NameBinding = { kind: 'local' } | { kind: 'import'; source: string };

const escape = (text: string) => text.replace(/[$]/g, '\\$');
const SIGNATURE_LINE = /\b(?:function|def|fn|func|lambda)\b|=>|\)\s*(?::[^=;{]*)?\{\s*$|\)\s*(?:->\s*[^:]+)?:\s*$/;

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
    new RegExp(`\\b(?:let|const|var)\\s*[\\[{][^\\]}]*(?<![\\w$])${n}(?![\\w$])`),
    new RegExp(`(?<![\\w$.])${n}\\s*(?:,\\s*[\\w$]+\\s*)*(?::=|=(?![=>]))`),
    new RegExp(`(?<![\\w$.])${n}\\s*=>`),
    new RegExp(`\\bfor\\s*\\(?\\s*(?:(?:let|const|var)\\s+)?(?:[\\w$]+\\s*,\\s*)*${n}(?![\\w$])`),
    new RegExp(`\\bas\\s+${n}(?![\\w$])`),
    new RegExp(`\\bcatch\\s*\\(\\s*${n}(?![\\w$])`),
    new RegExp(`\\|\\s*(?:mut\\s+)?${n}\\s*[|,:]`),
    new RegExp(`\\blambda\\b[^:]*(?<![\\w$])${n}(?![\\w$])`),
  ];
  const param = new RegExp(`[(,]\\s*(?:\\.\\.\\.|\\*{1,2}|&\\s*(?:mut\\s+)?|mut\\s+)?${n}\\s*(?:[:,)=?|\\s]|$)`);
  const lines = text.split('\n');
  let local = false;
  for (let index = 0; index < lines.length && !local; index++) {
    const line = lines[index];
    if (!line.includes(name) || !word.test(line) || skip(index + 1)) continue;
    if (/^\s*(?:use|import|using)\b/.test(line) && language !== 'typescript' && language !== 'tsx' && language !== 'javascript' && language !== 'python')
      local = true;
    else if (locals.some((pattern) => pattern.test(line)) || (SIGNATURE_LINE.test(line) && param.test(line))) local = true;
  }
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
  } else if (language === 'python') {
    for (const match of text.matchAll(/^\s*from\s+([.\w]+)\s+import\s+(\([^)]*\)|[^\n#]+)/gm)) importedAs(match[2], match[1]);
    for (const match of text.matchAll(/^\s*import\s+([^\n#]+)/gm)) if (word.test(match[1])) local = true;
  }
  if (local) return { kind: 'local' };
  return imported;
}

/** The files an import's source can name, without their extension: `./store` from `src/a.ts` → `src/store`. */
export function importedModules(source: string, fromPath: string, language: SyntaxLanguage | undefined): { exact: string[] } | { suffix: string } | undefined {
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
  if (language === 'python') {
    const dots = /^\.*/.exec(source)?.[0].length ?? 0;
    const module = source.slice(dots).split('.').filter(Boolean);
    if (!dots) return module.length ? { suffix: module.join('/') } : undefined;
    const base = folder.split('/').filter(Boolean);
    for (let up = 1; up < dots; up++) if (!base.pop()) return undefined;
    const path = join([...base, ...module]);
    return path ? { exact: [path, `${path}/__init__`] } : undefined;
  }
  if (!source.startsWith('.')) return undefined;
  const path = join([...folder.split('/'), ...source.replace(/\.(?:[cm]?[jt]sx?)$/, '').split('/')]);
  return path ? { exact: [path, `${path}/index`] } : undefined;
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
  const side = file.outline?.[place.side];
  if (!side) return undefined;
  const line = place.line;
  const own = side.definitions.filter((definition) => definition.name === name);
  // The name at its own definition, on the row's side, whichever side it is.
  if (own.some((definition) => line >= definition.start && line <= Math.max(definition.start, definition.signatureEnd)))
    return undefined;
  const found = resolver.definitions(name);
  if (qualified) {
    if (!resolver.complete) return undefined;
    const members = found.filter((definition) => member(definition) || definition.owner?.kind === 'module');
    if (qualifier && members.some((definition) => definition.owner?.name === qualifier))
      return unique(members.filter((definition) => definition.owner?.name === qualifier));
    if (qualifier && /^[A-Z]/.test(qualifier) && qualifier !== 'Self') return undefined;
    return unique(members);
  }
  const language = syntaxLanguage(file.path);
  const binding = bindingIn(side, name, language);
  if (own.length) {
    if (own.length !== 1 || binding) return undefined;
    const mine = found.filter(
      (definition) =>
        definition.target.path === file.path &&
        definition.target.url === file.url &&
        definition.target.side === place.side &&
        definition.target.start === own[0].start
    );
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
        return 'exact' in modules ? modules.exact.includes(path) : path === modules.suffix || path.endsWith(`/${modules.suffix}`);
      })
    );
  }
  if (!resolver.complete) return undefined;
  return unique(free);
}

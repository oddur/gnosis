import { syntaxLanguage, type DefinitionKind, type SyntaxLanguage } from './syntax-scope';

/**
 * The changed definitions of a file, read from its patch alone (lib/symbol-links.ts): what symbol links resolve names
 * against, the same for every file of the PR whether or not it was opened, since every patch is in memory with the
 * PR's changes. Nothing is read or parsed beyond the patch.
 *
 * A definition counts as changed when:
 * - its own line is added or removed (`+fn flush(`), or
 * - its line shows as context and changed lines follow inside it, by indentation (` fn flush() {` then `-  1`), or
 * - the hunk header names it (git puts the line around the change there) and a changed line in the hunk sits inside it
 *   with no nearer definition shown: then its line is not known, so it is the hunk's first line, flagged approximate.
 *   A change inside a type that holds methods (`impl Market {`, `class Store {`), in a member whose line the patch does
 *   not show, names no member: it is recorded as an unknown changed member of that type (`unknown`), so a link never
 *   picks a same-named method elsewhere as if it were the only one. A change inside a type that holds data (a Rust
 *   struct, an interface, an enum) is a change of the type.
 * Constants count too: a top-level `const X =`, a `static readonly` field, Rust `const`/`static`, Go `const`/`var`
 * (blocks too), a Python module-level `NAME =`.
 * Its owner is the type around it the patch shows (an `impl`, a class, a Go receiver), else none.
 */

export interface PatchDefinition {
  name: string;
  kind: DefinitionKind;
  owner?: { name: string; kind: DefinitionKind };
  side: 'after' | 'before';
  /** Its line on its side, from the hunk's position; for an approximate one, the hunk's first line. */
  line: number;
  /** Known only from the hunk header: the definition starts somewhere above `line`. */
  approximate?: boolean;
  /** Not a definition: some member of `owner` (of an unknown type when absent) changed, its name not in the patch. */
  unknown?: boolean;
}

/** A definition a single line declares: its name, kind, and for a Go method the receiver's type. */
export interface LineDefinition {
  name: string;
  kind: DefinitionKind;
  receiver?: string;
}

const TYPE_KINDS = new Set<DefinitionKind>(['class', 'interface', 'struct', 'enum', 'impl', 'trait', 'type', 'module']);
const CONTROL = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'await', 'yield', 'new', 'typeof', 'match', 'with', 'elif', 'else',
  'throw', 'case', 'function', 'do', 'try', 'super', 'this', 'delete', 'void', 'sizeof', 'lock', 'using', 'foreach',
]);
const MODIFIERS = '(?:(?:public|private|protected|internal|static|abstract|sealed|final|override|virtual|async|synchronized|native|extern|unsafe|readonly|partial|declare|default|export|get|set|new)\\s+)*';

const RUST: [RegExp, DefinitionKind][] = [
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|const|unsafe|default|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_]\w*)/, 'function'],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/, 'struct'],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?union\s+([A-Za-z_]\w*)/, 'struct'],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/, 'enum'],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_]\w*)/, 'trait'],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)/, 'type'],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)/, 'module'],
  [/^\s*macro_rules!\s*([A-Za-z_]\w*)/, 'macro'],
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+(?:mut\s+)?([A-Za-z_]\w*)\s*:/, 'property'],
];
/** `impl<T> Trait for Type<T> {` → `Type`; `impl Type {` → `Type`. */
const RUST_IMPL = /^\s*(?:unsafe\s+)?impl\b(?:\s*<(?:[^<>]|<[^<>]*>)*>)?\s+(?:[\w:]+(?:<(?:[^<>]|<[^<>]*>)*>)?\s+for\s+)?(?:[\w]+::)*([A-Za-z_]\w*)/;
const PYTHON: [RegExp, DefinitionKind][] = [
  [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, 'function'],
  [/^\s*class\s+([A-Za-z_]\w*)/, 'class'],
  // A module-level name: only at the start of the line, so never a local.
  [/^([A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)/, 'property'],
];
const GO_METHOD = /^func\s*\(\s*\w*\s*\*?\s*([A-Za-z_]\w*)(?:\[[^\]]*\])?\s*\)\s*([A-Za-z_]\w*)/;
const GO: [RegExp, DefinitionKind][] = [
  [/^func\s+([A-Za-z_]\w*)/, 'function'],
  [/^\s*type\s+([A-Za-z_]\w*)(?:\[[^\]]*\])?\s+struct\b/, 'struct'],
  [/^\s*type\s+([A-Za-z_]\w*)(?:\[[^\]]*\])?\s+interface\b/, 'interface'],
  [/^\s*type\s+([A-Za-z_]\w*)/, 'type'],
  [/^(?:const|var)\s+([A-Za-z_]\w*)/, 'property'],
];
/** A name declared inside a Go `const (` or `var (` block. */
const GO_BLOCK_ENTRY = /^\s+([A-Za-z_]\w*)\b(?!\s*[.(:])/;
const GO_BLOCK = /^(?:const|var)\s*\(\s*$/;
const SCRIPT: [RegExp, DefinitionKind][] = [
  [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, 'function'],
  [/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
  [/^\s*(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/, 'interface'],
  [/^\s*(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^=]*>)?\s*=/, 'type'],
  [/^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/, 'enum'],
  [/^\s*(?:export\s+)?(?:declare\s+)?namespace\s+([A-Za-z_$][\w$]*)/, 'module'],
  // A variable holding a function, at the top of the file.
  [/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|(?:<[^>]*>)?\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/, 'function'],
  // Any other variable at the top of the file: `export const X = createContext(…)`.
  [/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]/, 'property'],
];
/** A field with a modifier in a class body: `static readonly LIMIT = 10;`. */
const SCRIPT_STATIC = /^\s+(?:(?:public|private|protected|static|readonly|declare|override|abstract)\s+)+([A-Za-z_$][\w$]*)\s*[?!]?\s*(?::[^=;(]+)?=/;
/** A Java or C# field: modifiers, a type and its name, then `;` or its value (`private bool stop;`, `= new();`). */
const FIELD = /^\s*(?:(?:public|private|protected|internal|static|readonly|volatile|transient|const|final|new|required)\s+)+[\w<>[\],.?]+\s+([A-Za-z_]\w*)\s*(?:;|=(?![=>]))/;
/** A Java or C# constant field: `public static final int LIMIT = 10;`, `const int Limit = 10;`. */
const TYPED_CONSTANT = /^\s*(?:(?:public|private|protected|internal|volatile|transient|new)\s+)*(?:static|const|final)\s+(?:(?:static|readonly|final)\s+)*[\w<>[\],.?]+\s+([A-Za-z_]\w*)\s*=/;
/** A method in a class body: `async flush(a: T): R {`, a field holding an arrow: `pump = (x) => {`. */
const SCRIPT_METHOD = new RegExp(`^\\s+${MODIFIERS}\\*?([A-Za-z_$][\\w$]*)\\s*(?:<[^()]*>)?\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*(?::\\s*[^{=;]+)?\\{\\s*$`);
const SCRIPT_FIELD = new RegExp(`^\\s+${MODIFIERS}([A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=\\s*(?:async\\s+)?\\([^)]*\\)\\s*(?::[^=]+)?=>`);
const CLASS_LIKE: [RegExp, DefinitionKind][] = [
  [new RegExp(`^\\s*${MODIFIERS}class\\s+([A-Za-z_]\\w*)`), 'class'],
  [new RegExp(`^\\s*${MODIFIERS}interface\\s+([A-Za-z_]\\w*)`), 'interface'],
  [new RegExp(`^\\s*${MODIFIERS}enum\\s+([A-Za-z_]\\w*)`), 'enum'],
  [new RegExp(`^\\s*${MODIFIERS}record\\s+(?:class\\s+|struct\\s+)?([A-Za-z_]\\w*)`), 'class'],
  [new RegExp(`^\\s*${MODIFIERS}struct\\s+([A-Za-z_]\\w*)`), 'struct'],
  [new RegExp(`^\\s*${MODIFIERS}namespace\\s+([A-Za-z_][\\w.]*)`), 'module'],
];
/** A Java or C# method: modifiers, a return type, the name and its parameters, not a statement (`;`). */
const TYPED_METHOD = /^\s*((?:[a-z]+\s+)*)(?:<[^>]+>\s+)?([\w<>[\],.?]+)\s+([A-Za-z_]\w*)\s*(?:<[^()]*>)?\s*\([^;]*(?:;\s*)?$/;
/**
 * A C# property: modifiers, a type and its name, then its body (`=> value;`, `{ get; set; }`), or nothing more on the
 * line (its accessors follow on their own lines).
 */
const PROPERTY = new RegExp(`^\\s*(?:(?:public|private|protected|internal|static|virtual|override|abstract|sealed|new|readonly|required|extern|unsafe)\\s+)+[\\w<>[\\],.?]+\\s+([A-Za-z_]\\w*)\\s*(?:=>|\\{\\s*(?:get|set|init|private|protected|internal)\\b|$)`);
/** A constructor: modifiers and the name. */
const CONSTRUCTOR = new RegExp(`^\\s*(?:(?:public|private|protected|internal|static)\\s+)+([A-Z]\\w*)\\s*\\([^;]*$`);
const NOT_TYPES = new Set(['return', 'new', 'throw', 'else', 'await', 'yield', 'case', 'goto', 'using', 'import', 'package']);

/** The definition a line declares, by its language's shapes, or undefined. The line is code, without a diff marker. */
export function definitionOn(line: string, language: SyntaxLanguage | undefined): LineDefinition | undefined {
  const first = (shapes: [RegExp, DefinitionKind][]) => {
    for (const [pattern, kind] of shapes) {
      const name = pattern.exec(line)?.[1];
      if (name) return { name, kind };
    }
    return undefined;
  };
  switch (language) {
    case 'rust': {
      const impl = RUST_IMPL.exec(line)?.[1];
      return impl ? { name: impl, kind: 'impl' } : first(RUST);
    }
    case 'python':
      return first(PYTHON);
    case 'go': {
      const method = GO_METHOD.exec(line);
      return method ? { name: method[2], kind: 'method', receiver: method[1] } : first(GO);
    }
    case 'typescript':
    case 'tsx':
    case 'javascript': {
      const found = first(SCRIPT);
      if (found) return found;
      const name = SCRIPT_METHOD.exec(line)?.[1] ?? SCRIPT_FIELD.exec(line)?.[1];
      if (name && !CONTROL.has(name)) return { name, kind: 'method' };
      const field = SCRIPT_STATIC.exec(line)?.[1];
      return field ? { name: field, kind: 'property' } : undefined;
    }
    case 'java':
    case 'csharp': {
      const found = first(CLASS_LIKE);
      if (found) return found;
      const constant = TYPED_CONSTANT.exec(line)?.[1];
      if (constant) return { name: constant, kind: 'property' };
      if (/^\s*[.@)}[]/.test(line)) return undefined;
      const declared = FIELD.exec(line)?.[1];
      if (declared && !CONTROL.has(declared)) return { name: declared, kind: 'property' };
      // A statement ends in `;`; an expression-bodied member (`=> …;`) is a definition all the same.
      if (/;\s*$/.test(line) && !/\)\s*=>|^[^=(]*=>/.test(line)) return undefined;
      const field = FIELD.exec(line)?.[1];
      if (field && !CONTROL.has(field)) return { name: field, kind: 'property' };
      const property = language === 'csharp' ? PROPERTY.exec(line)?.[1] : undefined;
      if (property && !CONTROL.has(property)) return { name: property, kind: 'property' };
      const typed = TYPED_METHOD.exec(line);
      if (typed && !NOT_TYPES.has(typed[2]) && !CONTROL.has(typed[3]) && !typed[1].split(/\s+/).some((word) => NOT_TYPES.has(word)))
        return { name: typed[3], kind: 'method' };
      const constructor = CONSTRUCTOR.exec(line)?.[1];
      return constructor ? { name: constructor, kind: 'method' } : undefined;
    }
    default:
      return undefined;
  }
}

const COMMENT = /^\s*(?:\/\/|#|\/\*|\*)/;
/** An attribute or decorator line: `[SerializeField]`, `@Override`, `#[derive(…)]` (a comment's `#` covers Rust). */
const ATTRIBUTE = /^\s*(?:@[\w.]+(?:\(.*\))?\s*$|\[[\w.]+(?:\(.*\))?(?:,\s*[\w.]+(?:\(.*\))?)*\]\s*$)/;
/** A type whose body holds methods, so a change in it may be in a method the patch does not name. */
function holdsMethods(kind: DefinitionKind, language: SyntaxLanguage | undefined): boolean {
  if (kind === 'class' || kind === 'impl' || kind === 'trait') return true;
  return kind === 'struct' && language === 'csharp';
}

const indentOf = (line: string) => /^\s*/.exec(line)?.[0].replace(/\t/g, '    ').length ?? 0;

interface Open {
  indent: number;
  found: LineDefinition;
  owner?: { name: string; kind: DefinitionKind };
  side: 'after' | 'before';
  line?: number;
  /** From the hunk header: its line is not known. */
  header?: boolean;
  /** Lines changed inside it. */
  changed: boolean;
  /** Its own line changed. */
  own: boolean;
  /** For a type: the indentation of its members, from the first line inside it the hunk shows. */
  memberIndent?: number;
}

/** A definition's kind with its owner: a function inside a type is a method. */
function kindIn(found: LineDefinition, owner: Open | undefined): DefinitionKind {
  if (found.kind === 'function' && owner && TYPE_KINDS.has(owner.found.kind) && owner.found.kind !== 'module') return 'method';
  return found.kind;
}

interface Row {
  text: string;
  type: ' ' | '+' | '-';
  oldLine: number;
  newLine: number;
}

/** One hunk's changed definitions, walking its rows in order with the definitions open around each, by indentation. */
function hunkDefinitions(
  rows: readonly Row[],
  headerText: string,
  headerFound: LineDefinition | undefined,
  newStart: number,
  language: SyntaxLanguage | undefined
): PatchDefinition[] {
  // A header is the nearest line before the hunk that looks like a definition, not the one around it: a C# or Java
  // header names a nested type or member (`private struct AnimQueue {`) that may have closed before the hunk. Only a
  // top-level header (the languages whose headers are lines at the start of a line) is taken as the type around it.
  const header = headerFound && TYPE_KINDS.has(headerFound.kind) && (language === 'csharp' || language === 'java') ? undefined : headerFound;
  const out: PatchDefinition[] = [];
  // A header type's members sit one step in; the hunk may show only statements, deeper, so the step is the language's.
  const stack: Open[] = header
    ? [{ indent: 0, found: header, side: 'after', header: true, changed: false, own: false, memberIndent: language === 'typescript' || language === 'tsx' || language === 'javascript' ? 2 : 4 }]
    : [];
  const unknown = new Map<string, DefinitionKind>();
  const close = (open: Open) => {
    if (!open.own && !open.changed) return;
    out.push({
      name: open.found.name,
      kind: open.found.kind,
      owner: open.owner,
      side: open.side,
      line: open.line ?? newStart,
      ...(open.header ? { approximate: true } : {}),
    });
  };
  // A hunk inside a Go `const (` block: the header names the block's first line.
  let goBlock = language === 'go' && GO_BLOCK.test(headerText);
  // A changed comment or attribute just above a definition: it belongs to that definition.
  let noted = false;
  const isNote = (text: string) => COMMENT.test(text) || ATTRIBUTE.test(text);
  for (let at = 0; at < rows.length; at++) {
    const row = rows[at];
    if (!row.text.trim()) continue;
    if (language === 'go') {
      if (GO_BLOCK.test(row.text)) {
        goBlock = true;
        continue;
      }
      if (goBlock && /^\)/.test(row.text)) {
        goBlock = false;
        continue;
      }
    }
    const indent = indentOf(row.text);
    const closes = /^\s*[}\])]/.test(row.text);
    // A brace alone under a signature opens its body (C#'s style): the definition goes on.
    const opens = /^\s*\{\s*$/.test(row.text);
    // A line at or left of a definition's own indentation ends it, unless it only closes it (`}`), which is still its.
    while (stack.length && !stack[stack.length - 1].header && indent <= stack[stack.length - 1].indent) {
      const top = stack[stack.length - 1];
      if (indent === top.indent && (closes || opens)) break;
      close(top);
      stack.pop();
    }
    // A type's members sit at the first indentation inside it the hunk shows.
    const top = stack.at(-1);
    if (top && TYPE_KINDS.has(top.found.kind) && top.memberIndent === undefined && (top.header ? indent > 0 : indent > top.indent))
      top.memberIndent = indent;
    const entry = goBlock ? GO_BLOCK_ENTRY.exec(row.text)?.[1] : undefined;
    const found = definitionOn(row.text, language) ?? (entry ? { name: entry, kind: 'property' as DefinitionKind } : undefined);
    if (found) {
      const around = [...stack].reverse().find((open) => TYPE_KINDS.has(open.found.kind) && (open.header || open.indent < indent));
      const owner = found.receiver
        ? { name: found.receiver, kind: 'struct' as DefinitionKind }
        : around && { name: around.found.name, kind: around.found.kind };
      stack.push({
        indent,
        found: { ...found, kind: kindIn(found, around) },
        owner,
        side: row.type === '-' ? 'before' : 'after',
        line: row.type === '-' ? row.oldLine : row.newLine,
        changed: false,
        own: row.type !== ' ' || noted,
      });
      noted = false;
      continue;
    }
    // A comment, doc comment or attribute: above a definition, a change of that one; else of the function around it.
    // Never an unknown member.
    if (isNote(row.text)) {
      if (row.type === ' ') continue;
      let next = at + 1;
      while (next < rows.length && (!rows[next].text.trim() || isNote(rows[next].text))) next++;
      if (next < rows.length && definitionOn(rows[next].text, language)) noted = true;
      else {
        const around = [...stack].reverse().find((open) => (open.header ? indent > 0 : open.indent < indent));
        if (around && !TYPE_KINDS.has(around.found.kind)) around.changed = true;
      }
      continue;
    }
    noted = false;
    if (row.type === ' ' || opens || closes) {
      // A brace closing or opening a definition's body is its; inside a function, a change of it.
      if (row.type !== ' ') {
        const own = [...stack].reverse().find((open) => (open.header ? indent > 0 : open.indent <= indent));
        if (own && !TYPE_KINDS.has(own.found.kind)) own.changed = true;
      }
      continue;
    }
    // The innermost definition this changed line is inside; a header's, only for a line indented into it.
    const inner = [...stack].reverse().find((open) => (open.header ? indent > 0 : open.indent < indent));
    if (!inner) continue;
    if (!holdsMethods(inner.found.kind, language)) {
      inner.changed = true;
      continue;
    }
    // In a type that holds methods: a statement deeper than its members is inside a member whose signature the patch
    // does not show, so some member changed, its name unknown. A line at the members' own indentation that is no
    // definition shape (a field, say) names nothing and blocks nothing.
    // A Rust impl or trait holds nothing but definitions, so any other line in it is inside one.
    const deeper = inner.found.kind === 'impl' || inner.found.kind === 'trait' || (inner.memberIndent !== undefined && indent > inner.memberIndent);
    if (deeper) unknown.set(inner.found.name, inner.found.kind);
  }
  for (const open of [...stack].reverse()) close(open);
  for (const [owner, kind] of unknown)
    out.push({
      name: '',
      kind: 'method',
      ...(owner ? { owner: { name: owner, kind } } : {}),
      side: 'after',
      line: newStart,
      unknown: true,
    });
  return out;
}

/**
 * The changed definitions a patch shows, for the file at `path` (its language picks the shapes). A definition changed
 * on both sides (a signature edited) is its new copy only; one found from a hunk header gives way to the same name
 * found exactly elsewhere in the patch.
 */
export function patchDefinitions(patch: string, path: string, hunkHeaders?: readonly string[]): PatchDefinition[] {
  const language = syntaxLanguage(path);
  if (!language) return [];
  const found: PatchDefinition[] = [];
  const lines = patch.split('\n');
  let hunk = -1;
  for (let i = 0; i < lines.length; i++) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(lines[i]);
    if (!head) continue;
    hunk++;
    // A local clone's language-aware header, where its plain diff named only a line at the start of a line.
    if (hunkHeaders?.[hunk]) head[3] = hunkHeaders[hunk];
    let oldLine = Number(head[1]),
      newLine = Number(head[2]);
    const header = head[3] ? definitionOn(head[3], language) : undefined;
    const rows: Row[] = [];
    for (i++; i < lines.length && !lines[i].startsWith('@@'); i++) {
      const row = lines[i];
      const marker = row[0];
      if (marker === '-') rows.push({ text: row.slice(1), type: '-', oldLine: oldLine++, newLine });
      else if (marker === '+') rows.push({ text: row.slice(1), type: '+', oldLine, newLine: newLine++ });
      else if (marker === ' ') rows.push({ text: row.slice(1), type: ' ', oldLine: oldLine++, newLine: newLine++ });
    }
    i--;
    found.push(...hunkDefinitions(rows, head[3], header, Number(head[2]), language));
  }
  // In C# and Java a file holds the type it is named for: a change anywhere in it is a change in that type, though its
  // line is far above every hunk. At the first hunk, approximate; a definition of it the patch shows wins.
  const named = (language === 'csharp' || language === 'java') && /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(patch);
  const type = path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
  if (named && /^[A-Za-z_]\w*$/.test(type) && !found.some((definition) => !definition.unknown && definition.name === type)) {
    const removed = Number(named[2]) === 0;
    found.push({ name: type, kind: 'class', side: removed ? 'before' : 'after', line: Number(removed ? named[1] : named[2]) || 1, approximate: true });
  }
  const key = (definition: PatchDefinition) => `${definition.owner?.name ?? ''}\u0000${definition.name}`;
  const exact = new Set(found.filter((definition) => !definition.approximate).map(key));
  const after = new Set(found.filter((definition) => definition.side === 'after').map(key));
  const seen = new Set<string>();
  const owners = new Set<string>();
  return found.filter((definition) => {
    if (definition.unknown) {
      const owner = definition.owner?.name ?? '';
      if (owners.has(owner)) return false;
      owners.add(owner);
      return true;
    }
    // Its new copy stands for a definition changed on both sides.
    if (definition.side === 'before' && after.has(key(definition))) return false;
    if (definition.approximate) {
      if (exact.has(key(definition)) || seen.has(key(definition))) return false;
      seen.add(key(definition));
    }
    return true;
  });
}

/** The text of the lines a patch removes, one per line. */
export const removedLines = (patch: string) =>
  patch
    .split('\n')
    .filter((line) => line.startsWith('-'))
    .map((line) => line.slice(1))
    .join('\n');

/** A changed definition's review item id, as the Changes tree writes one: `class:Store>method:flush`. */
export const patchDefinitionId = (definition: Pick<PatchDefinition, 'name' | 'kind' | 'owner'>) =>
  `${definition.owner ? `${definition.owner.kind}:${definition.owner.name}>` : ''}${definition.kind}:${definition.name}`;

/** Patches read, newest last: each file's definitions are worked out once per revision, however often links ask. */
const cache = new Map<string, { url: string; patch: string; hunkHeaders?: readonly string[]; definitions: PatchDefinition[] }>();
const CACHED = 4_000;
/**
 * `patchDefinitions`, kept per PR and `key` (a file at a revision) while its patch is the same. It holds the patch, so
 * it leaves with the PR's inspection data (`forgetPatchDefinitions`).
 */
export function cachedPatchDefinitions(
  url: string,
  key: string,
  patch: string,
  path: string,
  hunkHeaders?: readonly string[]
): PatchDefinition[] {
  const id = `${url}\u0000${key}`;
  const known = cache.get(id);
  if (known?.patch === patch && known.hunkHeaders === hunkHeaders) return known.definitions;
  const definitions = patchDefinitions(patch, path, hunkHeaders);
  cache.delete(id);
  cache.set(id, { url, patch, hunkHeaders, definitions });
  for (const old of cache.keys()) {
    if (cache.size <= CACHED) break;
    cache.delete(old);
  }
  return definitions;
}

/** These PRs (every PR, when undefined) left the inspection caches: their patches go too. */
export function forgetPatchDefinitions(urls: ReadonlySet<string> | undefined) {
  for (const [id, entry] of cache) if (!urls || urls.has(entry.url)) cache.delete(id);
}
/** The PRs whose patches are held here, for the idle sweep. */
export const patchDefinitionUrls = () => new Set([...cache.values()].map((entry) => entry.url));

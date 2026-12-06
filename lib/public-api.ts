import { definitionOn } from './patch-symbols';
import { syntaxLanguage, type DefinitionKind, type SyntaxDefinition, type SyntaxLanguage } from './syntax-scope';

/**
 * Public API changes (#397): the exported or public functions, types, methods and fields whose signature a change adds,
 * removes or changes, per file. Pure; the definitions come from the tree-sitter parse of each side (lib/syntax-scope.ts),
 * as the main process reads them for an explanation and as a diff parses them in Changes.
 *
 * What is public, per language:
 * - TypeScript and JavaScript: `export` (and `export default`), a name listed in a local `export { … }`, and re-exports
 *   (`export { a } from`, `export * from`). Members of an exported class or interface, unless `private` or `#name`.
 * - Rust: `pub`. `pub(crate)`, `pub(super)` and `pub(in …)` are not public. Methods of an inherent `impl` with `pub`;
 *   methods of a trait `impl` follow the trait and are not listed. A trait's items when the trait is `pub`.
 * - Go: a capitalised name; a method when its receiver's type is capitalised too; capitalised struct fields.
 * - C# and Java: `public` or `protected` (not `private protected`); interface members without a modifier. A type or
 *   member inside a type that is not public is not public.
 * - Python: a module-level name without a leading underscore, or one listed in `__all__`; methods and class attributes
 *   of a public class without a leading underscore, and dunder methods (`__init__`).
 *
 * Fail closed:
 * - A signature is reported as changed only when both versions of the file were read (`publicApiFromOutlines`). From the
 *   patch alone (`publicApiFromPatch`) the result is marked `partial`: it sees only the declaration lines the diff shows.
 * - A file in a language without these rules gives undefined: nothing is shown, never "no API changes".
 * - Signatures are compared without comments, decorators or attributes, and with whitespace and trailing commas
 *   normalised, so reformatting a signature is not a change. A function's body is never part of its signature.
 */

export type PublicApiChangeKind = 'added' | 'removed' | 'changed';
export interface PublicApiChange {
  change: PublicApiChangeKind;
  /** The symbol as the outline labels it: `Store.save()`, `class Store`, `Store.count`, `export { a }`. */
  name: string;
  kind: DefinitionKind | 'export';
  /** The new signature, for an added or changed symbol: one line, without the body. */
  signature?: string;
  /** The old signature, for a removed or changed symbol. */
  previous?: string;
}
export interface PublicApiFile {
  path: string;
  changes: PublicApiChange[];
  /** Read from the patch only: a change the diff does not show near a declaration is missed. */
  partial?: boolean;
}

/** The languages with rules for "public". */
const API_LANGUAGES = new Set<SyntaxLanguage>(['typescript', 'tsx', 'javascript', 'rust', 'go', 'python', 'java', 'csharp']);
/** The file's language when Gnosis can tell its public API, else undefined. */
export function publicApiLanguage(path: string): SyntaxLanguage | undefined {
  const language = syntaxLanguage(path);
  return language && API_LANGUAGES.has(language) ? language : undefined;
}

const SCRIPT = new Set<SyntaxLanguage>(['typescript', 'tsx', 'javascript']);
const CALLABLE = new Set<DefinitionKind>(['function', 'method', 'macro']);
/** Types whose body lists members, read line by line as fields (`a: string`, `pub a: u32`, `Name string`). */
const MEMBER_HOLDERS = new Set<DefinitionKind>(['class', 'interface', 'struct', 'trait']);
/** At most this many characters of a signature are kept and shown. */
const SIGNATURE_CHARS = 200;

// ── Text helpers ────────────────────────────────────────────────────────────

/**
 * The text without comments: `//` and `/* *\/` for brace languages, `#` for Python, skipping strings. Rust has no `'`
 * strings (`'a` is a lifetime), so only `"` starts one there.
 */
export function stripComments(text: string, language: SyntaxLanguage): string {
  const python = language === 'python';
  const quotes = language === 'rust' ? '"' : python ? '"\'' : language === 'go' || SCRIPT.has(language) ? '"\'`' : '"\'';
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quotes.includes(c)) {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (python ? c === '#' : c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (!python && c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const comment = text.slice(i, end < 0 ? text.length : end + 2);
      out += comment.replace(/[^\n]/g, '');
      i = end < 0 ? text.length : end + 1;
    } else out += c;
  }
  return out;
}

/** One line, whitespace squashed: how a signature is shown. */
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
const clip = (text: string) => (text.length > SIGNATURE_CHARS ? `${text.slice(0, SIGNATURE_CHARS - 1)}…` : text);
/** What two signatures are compared by: no whitespace around punctuation, no trailing commas. */
export const normalizeSignature = (text: string) =>
  squash(text)
    .replace(/\s*([(){}[\],;:<>=|&?*+\-!.])\s*/g, '$1')
    .replace(/,([)\]}>])/g, '$1');

/** A decorator, an attribute or an annotation on its own line: not part of a signature. */
const ATTRIBUTE_LINE = /^\s*(?:@[\w.]+(?:\(.*\))?\s*$|#!?\[.*\]\s*$|\[[\w.]+(?:\(.*\))?(?:,\s*[\w.]+(?:\(.*\))?)*\]\s*$)/;

/** Depth change of a character, ignoring what is inside strings (the caller strips comments first). */
function scan(text: string, visit: (c: string, at: number, depth: number) => unknown) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === '`') {
      const end = text.indexOf(c, i + 1);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (visit(c, i, depth) === true) return;
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
  }
}

/** A field's declaration without its value: `x: int = 1` → `x: int`. Its type is API; its initial value is not. */
function withoutValue(text: string): string {
  let cut = -1;
  scan(text, (c, at, depth) => {
    if (depth === 0 && c === '=' && !'=!<>'.includes(text[at - 1] ?? '') && text[at + 1] !== '=' && text[at + 1] !== '>') {
      cut = at;
      return true;
    }
  });
  return (cut < 0 ? text : text.slice(0, cut)).replace(/[\s;,]+$/, '');
}

/** A declaration's text up to its body: the last top-level `{…}` (or `:` in Python), and an arrow function's `=>`. */
function cutBody(text: string, language: SyntaxLanguage, kind: DefinitionKind): string {
  if (language === 'python') {
    let sawParams = !/^[^(]*\(/.test(text);
    let cut = -1;
    scan(text, (c, at, depth) => {
      // `scan` visits a bracket before it changes the depth: the parameters close at depth 1.
      if (c === ')' && depth === 1) sawParams = true;
      if (depth !== 0) return;
      if (c === ':' && sawParams) {
        cut = at;
        return true;
      }
    });
    return cut < 0 ? text : text.slice(0, cut);
  }
  if (kind === 'property') {
    // A C# property keeps its accessors (`{ get; set; }`); its value is not its signature.
    let cut = -1;
    scan(text, (c, at, depth) => {
      if (depth === 0 && ((c === '=' && text[at + 1] === '>') || (c === '=' && text[at - 1] === '}'))) {
        cut = at;
        return true;
      }
    });
    return (cut < 0 ? text : text.slice(0, cut)).replace(/\s*;\s*$/, '');
  }
  let body = -1;
  scan(text, (c, at, depth) => {
    if (c === '{' && depth === 0) body = at;
  });
  let out = body < 0 ? text : text.slice(0, body);
  // `const f = (a) => …`: the parameters, not the body.
  if (SCRIPT.has(language) && /^[^(]*=\s*(?:async\s*)?(?:\(|[A-Za-z_$][\w$]*\s*=>|function\b)/.test(out)) {
    let arrow = -1;
    scan(out, (c, at, depth) => {
      if (depth === 0 && c === '=' && out[at + 1] === '>') arrow = at;
    });
    if (arrow >= 0) out = out.slice(0, arrow);
  }
  if (language === 'go' || language === 'rust' || SCRIPT.has(language)) out = out.replace(/\s*;\s*$/, '');
  return out;
}

// ── Visibility ──────────────────────────────────────────────────────────────

interface Entry {
  key: string;
  name: string;
  kind: DefinitionKind | 'export';
  signature: string;
  normalized: string;
}

/** A side of a file: its text and the definitions its parse found. */
export interface ApiSide {
  text: string;
  definitions: readonly SyntaxDefinition[];
}

/** The declaration's own words, without the attribute and comment lines above it. */
const declaration = (header: string) =>
  header
    .split('\n')
    .filter((line) => line.trim() && !ATTRIBUTE_LINE.test(line))
    .join('\n');

const rustPublic = (text: string) => /^\s*pub\s/.test(text) && !/^\s*pub\s*\(/.test(text);
const javaLikePublic = (text: string) => {
  const words = text.replace(/[<(=:{].*$/s, '');
  if (/\bprivate\s+protected\b|\bprotected\s+private\b/.test(words)) return false;
  return /\b(?:public|protected)\b/.test(words);
};
const capitalised = (name: string) => /^\p{Lu}/u.test(name);

/** Names a TypeScript or JavaScript file exports from its own definitions (`export { a, b as c }`, `export default a`). */
function localExports(text: string): Set<string> {
  const names = new Set<string>();
  for (const match of text.matchAll(/(?:^|\n)\s*export\s+(?:type\s+)?\{([^}]*)\}(?!\s*from)/g))
    for (const spec of match[1].split(',')) {
      const local = /^\s*(?:type\s+)?([A-Za-z_$][\w$]*)/.exec(spec)?.[1];
      if (local) names.add(local);
    }
  for (const match of text.matchAll(/(?:^|\n)\s*export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*(?=\n|$)/g)) names.add(match[1]);
  return names;
}

/** A TypeScript or JavaScript file's re-exports: `export { a as b } from './x'`, `export * from './y'`. */
function reExports(text: string): Entry[] {
  const out: Entry[] = [];
  for (const match of text.matchAll(/(?:^|\n)\s*export\s+(type\s+)?\{([^}]*)\}\s*from\s*(['"][^'"]+['"])/g))
    for (const spec of match[2].split(',')) {
      const parts = /^\s*(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(spec);
      if (!parts) continue;
      const exported = (parts[2] as string | undefined) ?? parts[1];
      const signature = `export { ${parts[2] ? `${parts[1]} as ${exported}` : exported} } from ${match[3]}`;
      out.push({ key: `export:${exported}`, name: `export { ${exported} }`, kind: 'export', signature, normalized: normalizeSignature(signature) });
    }
  for (const match of text.matchAll(/(?:^|\n)\s*export\s*\*\s*(?:as\s+([A-Za-z_$][\w$]*)\s*)?from\s*(['"][^'"]+['"])/g)) {
    const signature = `export * ${match[1] ? `as ${match[1]} ` : ''}from ${match[2]}`;
    const key = match[1] ? `export:${match[1]}` : `export*:${match[2].slice(1, -1)}`;
    out.push({ key, name: signature, kind: 'export', signature, normalized: normalizeSignature(signature) });
  }
  return out;
}

/**
 * A TypeScript file's top-level type aliases (`export type Name = …;`), which the tag query does not list: each whole
 * declaration, comments stripped, is its signature. Public when exported, listed in an export list, or `declare`d in a
 * global declaration file.
 */
function typeAliases(text: string, exported: ReadonlySet<string> | undefined, ambient: boolean): Entry[] {
  const out: Entry[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const head = /^(export\s+)?(declare\s+)?type\s+([A-Za-z_$][\w$]*)\b[^=]*=/.exec(lines[i]);
    if (!head) continue;
    const name = head[3];
    // The declaration runs to its `;` at depth 0, or to the line before the next top-level statement.
    let depth = 0,
      end = i;
    for (let j = i; j < lines.length; j++) {
      const line = { done: false };
      scan(lines[j], (c) => {
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
        else if (c === ';' && depth === 0) line.done = true;
      });
      end = j;
      if (line.done || (depth === 0 && (j + 1 >= lines.length || /^\S/.test(lines[j + 1]) || !lines[j + 1].trim()))) break;
    }
    if (head[1] || exported?.has(name) || (ambient && head[2])) {
      const signature = lines.slice(i, end + 1).join('\n');
      out.push({ key: `type:${name}`, name: `type ${name}`, kind: 'type', signature: clip(squash(signature)), normalized: normalizeSignature(signature) });
    }
    i = end;
  }
  return out;
}

/** Python's `__all__`, when the file lists it in one literal. */
function pythonAll(text: string): Set<string> | undefined {
  const match = /(?:^|\n)__all__\s*(?::[^=\n]+)?=\s*[[(]([^\])]*)[\])]/.exec(text);
  if (!match) return undefined;
  return new Set([...match[1].matchAll(/['"]([A-Za-z_]\w*)['"]/g)].map((m) => m[1]));
}

/** A field or member line inside a type's body, by language: its name and whether it is public there. */
function memberLine(
  line: string,
  language: SyntaxLanguage,
  owner: DefinitionKind
): { name: string; kind: DefinitionKind; public: boolean } | undefined {
  const text = line.trim();
  if (!text || /^[})\]]/.test(text) || ATTRIBUTE_LINE.test(line)) return undefined;
  switch (language) {
    case 'rust': {
      const fn = definitionOn(line, 'rust');
      if (fn && fn.kind === 'function') return { name: fn.name, kind: 'method', public: owner === 'trait' || rustPublic(line) };
      const field = /^(?:pub(?:\s*\([^)]*\))?\s+)?([a-z_]\w*)\s*:(?!:)/.exec(text);
      return field ? { name: field[1], kind: 'property', public: rustPublic(line) } : undefined;
    }
    case 'go': {
      const method = owner === 'interface' ? /^([A-Za-z_]\w*)\s*\(/.exec(text) : null;
      if (method) return { name: method[1], kind: 'method', public: capitalised(method[1]) };
      const field = /^([A-Za-z_]\w*)(?:\s*,\s*[A-Za-z_]\w*)*\s+[^\s=]/.exec(text) ?? /^\*?(?:\w+\.)?([A-Za-z_]\w*)\s*(?:`.*`)?$/.exec(text);
      return field ? { name: field[1], kind: 'property', public: capitalised(field[1]) } : undefined;
    }
    case 'python': {
      const field = /^([A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)|^([A-Za-z_]\w*)\s*:\s*\S/.exec(text);
      const name = field?.[1] ?? field?.[2];
      return name ? { name, kind: 'property', public: !name.startsWith('_') } : undefined;
    }
    case 'java':
    case 'csharp': {
      const found = definitionOn(line, language);
      if (!found || found.kind !== 'property') return undefined;
      return { name: found.name, kind: 'property', public: owner === 'interface' ? !/\bprivate\b/.test(text) : javaLikePublic(text) };
    }
    default: {
      if (/^(?:static\s*)?\{$/.test(text)) return undefined;
      const field = /^((?:(?:public|private|protected|readonly|static|declare|override|abstract|accessor)\s+)*)(#?[A-Za-z_$][\w$]*)\s*[?!]?\s*(?::|=|;|$)/.exec(text);
      if (!field || /^(?:return|if|for|while|const|let|var|import|export)$/.test(field[2])) return undefined;
      const hidden = /\bprivate\b/.test(field[1]) || field[2].startsWith('#');
      return { name: field[2], kind: 'property', public: !hidden };
    }
  }
}

/**
 * A side's public symbols, keyed by where they are (owner and name) and kind: the signature of each, without its body.
 */
export function publicSymbols(language: SyntaxLanguage, side: ApiSide, path = ''): Entry[] {
  const text = stripComments(side.text, language);
  const lines = text.split('\n');
  const slice = (start: number, end: number) => lines.slice(start - 1, end).join('\n');
  const definitions = side.definitions.filter((d) => d.kind !== 'test' && d.kind !== 'key');
  // Each definition's owner: the smallest other definition around it.
  const ownerOf = new Map<SyntaxDefinition, SyntaxDefinition | undefined>();
  for (const definition of definitions) {
    let owner: SyntaxDefinition | undefined;
    for (const other of definitions) {
      if (other === definition || other.start > definition.start || other.end < definition.end) continue;
      if (other.start === definition.start && other.end === definition.end) continue;
      if (!owner || other.end - other.start < owner.end - owner.start) owner = other;
    }
    ownerOf.set(definition, owner);
  }
  const exported = SCRIPT.has(language) ? localExports(text) : undefined;
  const all = language === 'python' ? pythonAll(text) : undefined;
  // A global declaration file (`.d.ts` without imports or exports): its `declare`d names are public.
  const ambient = /\.d\.[cm]?ts$/.test(path) && !/^\s*(?:import|export)\b/m.test(text);
  const typeNames = new Map<string, SyntaxDefinition>();
  for (const definition of definitions)
    if (!ownerOf.get(definition) && definition.kind !== 'impl' && definition.kind !== 'module') typeNames.set(definition.name, definition);
  const headerOf = (definition: SyntaxDefinition) => declaration(slice(definition.start, definition.signatureEnd));
  const visible = new Map<SyntaxDefinition, boolean>();
  /** Whether a definition is public by its own words and its owners'. */
  const isPublic = (definition: SyntaxDefinition): boolean => {
    const known = visible.get(definition);
    if (known !== undefined) return known;
    const owner = ownerOf.get(definition);
    const header = headerOf(definition);
    const name = definition.name;
    let result: boolean;
    switch (language) {
      case 'rust':
        if (owner?.kind === 'impl') {
          // A trait impl's methods follow the trait; an inherent impl's need `pub`, and a type that is not public here.
          const type = typeNames.get(owner.name.replace(/<.*$/, ''));
          const outer = ownerOf.get(owner);
          result = !owner.name.includes(' for ') && rustPublic(header) && (!type || isPublic(type)) && (!outer || isPublic(outer));
        } else if (owner?.kind === 'trait') result = isPublic(owner);
        else if (owner && owner.kind !== 'module') result = false;
        else result = rustPublic(header) && (!owner || isPublic(owner));
        break;
      case 'go': {
        const receiver = definition.kind === 'method' ? /^([A-Za-z_]\w*)\./.exec(definition.label)?.[1] : undefined;
        result = !owner && capitalised(name) && (receiver === undefined || capitalised(receiver));
        break;
      }
      case 'python':
        // With `__all__`, it alone says what the module exports.
        if (!owner) result = all ? all.has(name) : !name.startsWith('_');
        else if (owner.kind === 'class') result = isPublic(owner) && (!name.startsWith('_') || /^__\w+__$/.test(name));
        else result = false;
        break;
      case 'java':
      case 'csharp':
        if (definition.kind === 'module') result = true;
        else if (owner && owner.kind !== 'module')
          result = isPublic(owner) && (owner.kind === 'interface' ? !/\bprivate\b/.test(header) : javaLikePublic(header));
        else result = javaLikePublic(header);
        break;
      default:
        if (!owner) result = /^\s*export\b/.test(header) || !!exported?.has(name) || (ambient && /^\s*declare\b/.test(header));
        else if (owner.kind === 'class' || owner.kind === 'interface')
          result = isPublic(owner) && !/^\s*(?:(?:static|readonly|override|async|abstract)\s+)*private\b/.test(header) && !name.startsWith('#');
        else if (owner.kind === 'module') result = isPublic(owner) && /^\s*export\b/.test(header);
        else result = false;
    }
    visible.set(definition, result);
    return result;
  };
  const pathOf = (definition: SyntaxDefinition): string => {
    const names: string[] = [];
    for (let at = ownerOf.get(definition); at; at = ownerOf.get(at)) names.unshift(at.kind === 'impl' ? at.name.replace(/<.*$/, '') : at.name);
    if (language === 'go' && definition.kind === 'method') names.push(/^([A-Za-z_]\w*)\./.exec(definition.label)?.[1] ?? '');
    return names.join('.');
  };
  const group = (kind: DefinitionKind | 'export') => (CALLABLE.has(kind as DefinitionKind) ? 'call' : kind === 'property' ? 'field' : 'type');
  const out: Entry[] = [];
  const push = (key: string, name: string, kind: DefinitionKind | 'export', signature: string) => {
    const shown = clip(squash(signature));
    out.push({ key, name, kind, signature: shown, normalized: normalizeSignature(signature) });
  };
  for (const definition of definitions) {
    if (definition.kind === 'impl' || !isPublic(definition)) continue;
    const where = pathOf(definition);
    const key = `${group(definition.kind)}:${where ? `${where}.` : ''}${definition.name}`;
    const header = headerOf(definition);
    if (definition.kind === 'enum' || definition.kind === 'type') {
      // An enum's variants, and a type alias's whole type, are its signature.
      const body = declaration(slice(definition.start, definition.end));
      push(key, definition.label, definition.kind, body);
      continue;
    }
    push(key, definition.label, definition.kind, cutBody(header, language, definition.kind));
    if (!MEMBER_HOLDERS.has(definition.kind)) continue;
    // Fields and other members the parse does not list: the lines at the top of the body, outside listed members.
    const inner = definitions.filter((other) => ownerOf.get(other) === definition);
    const first = definition.signatureEnd + 1;
    let depth = 0;
    // Python: a docstring's lines are not members.
    let docstring = false;
    for (let line = first; line < definition.end; line++) {
      const row = lines[line - 1] ?? '';
      const inside = inner.some((other) => other.start <= line && other.end >= line);
      if (language === 'python') {
        const quotes = (row.match(/"""|'''/g) ?? []).length;
        const was = docstring;
        if (quotes % 2) docstring = !docstring;
        if (was || quotes) continue;
      }
      if (!inside && depth === 0) {
        const member = memberLine(row, language, definition.kind);
        if (member?.public) {
          const label = `${definition.name}.${member.name}${member.kind === 'method' ? '()' : ''}`;
          const signature = member.kind === 'method' ? cutBody(row.trim(), language, 'method') : withoutValue(row.trim());
          push(`${group(member.kind)}:${where ? `${where}.` : ''}${definition.name}.${member.name}`, label, member.kind, signature);
        }
      }
      if (!inside)
        scan(row, (c) => {
          if (c === '{' || c === '(' || c === '[') depth++;
          else if (c === '}' || c === ')' || c === ']') depth = Math.max(0, depth - 1);
        });
    }
  }
  if (SCRIPT.has(language)) out.push(...reExports(text), ...typeAliases(text, exported, ambient));
  return out;
}

/** Old and new entries paired by key; several of one key (overloads) pair by equal signatures first, then in order. */
function compare(before: readonly Entry[], after: readonly Entry[]): PublicApiChange[] {
  const byKey = (entries: readonly Entry[]) => {
    const map = new Map<string, Entry[]>();
    for (const entry of entries) map.set(entry.key, [...(map.get(entry.key) ?? []), entry]);
    return map;
  };
  const old = byKey(before),
    now = byKey(after);
  const changes: PublicApiChange[] = [];
  for (const key of new Set([...old.keys(), ...now.keys()])) {
    const a = [...(old.get(key) ?? [])],
      b = [...(now.get(key) ?? [])];
    for (let i = a.length - 1; i >= 0; i--) {
      const same = b.findIndex((entry) => entry.normalized === a[i].normalized);
      if (same < 0) continue;
      a.splice(i, 1);
      b.splice(same, 1);
    }
    const paired = Math.min(a.length, b.length);
    for (let i = 0; i < paired; i++)
      changes.push({ change: 'changed', name: b[i].name, kind: b[i].kind, signature: b[i].signature, previous: a[i].signature });
    for (const entry of a.slice(paired)) changes.push({ change: 'removed', name: entry.name, kind: entry.kind, previous: entry.signature });
    for (const entry of b.slice(paired)) changes.push({ change: 'added', name: entry.name, kind: entry.kind, signature: entry.signature });
  }
  return changes;
}

/**
 * A file's public API changes from both versions' text and definitions. An added file has no `before`, a deleted one no
 * `after`; a modified file needs both, else this is undefined and the caller falls back to `publicApiFromPatch`.
 * Undefined too for a language without rules.
 */
export function publicApiFromOutlines(
  path: string,
  status: string,
  before: ApiSide | undefined,
  after: ApiSide | undefined
): PublicApiFile | undefined {
  const language = publicApiLanguage(path);
  if (!language) return undefined;
  const added = status === 'added',
    deleted = status === 'deleted' || status === 'removed';
  if ((!added && !before) || (!deleted && !after)) return undefined;
  const old = added || !before ? [] : publicSymbols(language, before, path);
  const now = deleted || !after ? [] : publicSymbols(language, after, path);
  return { path, changes: compare(old, now) };
}

/** Whether a declaration line, as the diff shows it, is public by its own words. */
function publicLine(line: string, language: SyntaxLanguage, found: { name: string; kind: DefinitionKind; receiver?: string }): boolean {
  const indented = /^\s/.test(line);
  switch (language) {
    case 'rust':
      return rustPublic(line);
    case 'go':
      return capitalised(found.name) && (found.receiver === undefined || capitalised(found.receiver));
    case 'python':
      return !indented && !found.name.startsWith('_');
    case 'java':
    case 'csharp':
      return javaLikePublic(line);
    default:
      return /^\s*export\b/.test(line);
  }
}

/** Whether a signature's brackets close: one the diff cut off at a line break does not. */
function balanced(signature: string): boolean {
  let round = 0,
    square = 0;
  scan(signature, (c) => {
    if (c === '(') round++;
    else if (c === ')') round--;
    else if (c === '[') square++;
    else if (c === ']') square--;
  });
  return round === 0 && square === 0;
}

/**
 * A file's public API changes from its patch alone, marked partial: the declaration lines it removes and adds. A name
 * declared on both sides with different words is changed; on one side only, added or removed. Members whose owner the
 * patch does not show are left out for TypeScript and JavaScript, as their class may not be exported.
 */
export function publicApiFromPatch(path: string, status: string, patch: string | undefined): PublicApiFile | undefined {
  const language = publicApiLanguage(path);
  if (!language || !patch) return undefined;
  const sides = { '-': new Map<string, Entry[]>(), '+': new Map<string, Entry[]>() };
  for (const raw of patch.split('\n')) {
    const marker = raw[0];
    if (marker !== '-' && marker !== '+') continue;
    if (raw.startsWith('---') || raw.startsWith('+++')) continue;
    const line = stripComments(raw.slice(1), language);
    if (ATTRIBUTE_LINE.test(line)) continue;
    const found = definitionOn(line, language);
    if (!found || found.kind === 'impl' || found.kind === 'test') continue;
    if (!publicLine(line, language, found)) continue;
    const owner = found.receiver ? `${found.receiver}.` : '';
    const kind = found.receiver ? 'method' : found.kind;
    const key = `${CALLABLE.has(kind) ? 'call' : kind === 'property' ? 'field' : 'type'}:${owner}${found.name}`;
    const label = CALLABLE.has(kind) ? `${owner}${found.name}()` : kind === 'property' ? `${owner}${found.name}` : `${kind} ${found.name}`;
    const signature = cutBody(line, language, kind);
    const entry: Entry = { key, name: label, kind, signature: clip(squash(signature)), normalized: normalizeSignature(signature) };
    const map = sides[marker];
    map.set(key, [...(map.get(key) ?? []), entry]);
  }
  const flat = (map: Map<string, Entry[]>) => [...map.values()].flat();
  const deleted = status === 'deleted' || status === 'removed';
  // A signature the diff cuts off at a line break (`export function f(`) is not the whole signature: a name with one on
  // either side is not compared, so a reflowed signature is never "changed". Unknown, not changed.
  for (const key of new Set([...sides['-'].keys(), ...sides['+'].keys()])) {
    const both = [...(sides['-'].get(key) ?? []), ...(sides['+'].get(key) ?? [])];
    if (sides['-'].has(key) && sides['+'].has(key) && both.some((entry) => !balanced(entry.normalized))) {
      sides['-'].delete(key);
      sides['+'].delete(key);
    }
  }
  const changes = compare(status === 'added' ? [] : flat(sides['-']), deleted ? [] : flat(sides['+']));
  return { path, changes, partial: true };
}

/**
 * Whether the lines a patch removes declare something public: then the old side is worth reading, so the change can
 * be compared from both versions (lib/syntax-contents.ts).
 */
export function patchTouchesPublicApi(path: string, patch: string | undefined): boolean {
  const language = publicApiLanguage(path);
  if (!language || !patch) return false;
  for (const raw of patch.split('\n')) {
    if (raw[0] !== '-' || raw.startsWith('---')) continue;
    const line = raw.slice(1);
    const found = definitionOn(line, language);
    if (found && found.kind !== 'test' && publicLine(line, language, found)) return true;
  }
  return false;
}

/** A saved explanation's `publicApi`, read from disk: malformed entries are dropped, never shown. */
export function normalizePublicApi(value: unknown): PublicApiFile[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const string = (v: unknown, max = SIGNATURE_CHARS) => (typeof v === 'string' && v.length <= max ? v : undefined);
  const files = value.flatMap((file): PublicApiFile[] => {
    if (!file || typeof file !== 'object') return [];
    const f = file as Record<string, unknown>;
    const path = string(f.path, 4096);
    if (!path || !Array.isArray(f.changes)) return [];
    const changes = f.changes.flatMap((change): PublicApiChange[] => {
      if (!change || typeof change !== 'object') return [];
      const c = change as Record<string, unknown>;
      const kind = c.change === 'added' || c.change === 'removed' || c.change === 'changed' ? c.change : undefined;
      const name = string(c.name);
      if (!kind || !name || typeof c.kind !== 'string') return [];
      const signature = string(c.signature),
        previous = string(c.previous);
      return [{ change: kind, name, kind: c.kind as PublicApiChange['kind'], ...(signature ? { signature } : {}), ...(previous ? { previous } : {}) }];
    });
    return changes.length ? [{ path, changes, ...(f.partial === true ? { partial: true } : {}) }] : [];
  });
  return files.length ? files : undefined;
}

// ── Words ───────────────────────────────────────────────────────────────────

const VERB: Record<PublicApiChangeKind, string> = { added: 'added', removed: 'removed', changed: 'changed' };

/** One change in words: "changed `save(a: number, b: string)` (was `save(a: number)`)". */
export function publicApiChangeText(change: PublicApiChange): string {
  if (change.change === 'changed') return `changed \`${change.signature}\` (was \`${change.previous}\`)`;
  return `${VERB[change.change]} \`${change.change === 'added' ? change.signature : change.previous}\``;
}

/**
 * The header's words for screen readers: up to three changes by name, else counts ("2 changed, 40 added"). Hidden text
 * is still found by find in page, so a large new file's names are not repeated in its header.
 */
export function publicApiSummary(file: PublicApiFile): string {
  const partial = file.partial ? ' (read from the diff only)' : '';
  if (file.changes.length <= 3) return file.changes.map((change) => `${change.change} ${change.name}`).join(', ') + partial;
  const counts = (['changed', 'added', 'removed'] as const)
    .map((kind) => [kind, file.changes.filter((change) => change.change === kind).length] as const)
    .filter(([, count]) => count)
    .map(([kind, count]) => `${count} ${kind}`);
  return counts.join(', ') + partial;
}

/** The header's tooltip: what changed, a line each, and how it was read. */
export function publicApiTitle(file: PublicApiFile): string {
  const lines = file.changes.slice(0, 12).map((change) => `${VERB[change.change][0].toUpperCase()}${VERB[change.change].slice(1)}: ${change.name}`);
  if (file.changes.length > 12) lines.push(`and ${file.changes.length - 12} more`);
  lines.push(file.partial ? 'Read from the diff only: the whole file was not compared.' : 'Compared from both versions of the file.');
  return lines.join('\n');
}

/**
 * The changed files whose patch shows a public API change, in list order (Summary's "Public API changed" row). From the
 * diff only: Summary reads no file contents.
 */
export function publicApiFiles<F extends { path: string; status: string; patch?: string }>(files: readonly F[]): { file: F; api: PublicApiFile }[] {
  return files.flatMap((file) => {
    const api = publicApiFromPatch(file.path, file.status, file.patch);
    return api?.changes.length ? [{ file, api }] : [];
  });
}

/**
 * A queue briefing's public API evidence (#397): a briefing reads patches, never file contents, so every entry is from
 * the diff only. Empty when no file shows a change: files in languages without rules are not checked.
 */
export function briefingPublicApi(files: readonly { filename: string; status: string; patch?: string }[]): { publicApiChanges?: string[] } {
  const lines: string[] = [];
  for (const file of files) {
    const found = publicApiFromPatch(file.filename, file.status, file.patch);
    for (const change of found?.changes ?? []) {
      if (lines.length >= 20) break;
      lines.push(`${file.filename}: ${publicApiChangeText(change)} (from the diff only)`.slice(0, 400));
    }
  }
  return lines.length ? { publicApiChanges: lines } : {};
}

/** At most this many changes per file, and files, go to a prompt. */
const PROMPT_CHANGES = 12;
const PROMPT_FILES = 40;

/**
 * The planner's and the writers' block (#397): the files whose public API changes, each change on a line. Empty when
 * no file has one: a file not checked (no parser for its language) is never reported as unchanged.
 */
export function publicApiPromptSection(files: readonly PublicApiFile[]): string {
  const changed = files.filter((file) => file.changes.length);
  if (!changed.length) return '';
  const lines = changed.slice(0, PROMPT_FILES).map((file) => {
    const shown = file.changes.slice(0, PROMPT_CHANGES).map(publicApiChangeText);
    if (file.changes.length > PROMPT_CHANGES) shown.push(`and ${file.changes.length - PROMPT_CHANGES} more`);
    return `- ${file.path}${file.partial ? ' (from the diff only; partial)' : ''}: ${shown.join('; ')}`;
  });
  if (changed.length > PROMPT_FILES) lines.push(`- and ${changed.length - PROMPT_FILES} more files`);
  return `<public_api_changes>
Public API changes: exported or public functions, types, methods and fields this PR adds, removes or changes the signature of. Compared from both versions of each file, except where marked partial. Files in languages Gnosis has no rules for are not checked and are not listed.
${lines.join('\n')}
</public_api_changes>`;
}

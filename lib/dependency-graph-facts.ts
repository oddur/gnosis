import type * as TreeSitter from 'web-tree-sitter';
import type { SyntaxDefinition, SyntaxLanguage } from './syntax-scope';
import { importBindings, importNodes } from './import-nodes';

/**
 * What one file says for the dependency graph (lib/dependency-graph.ts), read from its tree-sitter parse in a worker:
 * the modules it imports and the names they bind, its definitions, and the calls in it with the name they call and
 * what qualifies it. Nothing here resolves a name: that is the graph's job, and it fails closed.
 */

/** The languages the dependency graph reads. Java and C# have no import resolution here. */
export const GRAPH_LANGUAGES = ['typescript', 'tsx', 'javascript', 'python', 'go', 'rust'] as const;
export type GraphLanguage = (typeof GRAPH_LANGUAGES)[number];
export const isGraphLanguage = (language: SyntaxLanguage | undefined): language is GraphLanguage =>
  !!language && (GRAPH_LANGUAGES as readonly string[]).includes(language);

/** One import: the module as written, and each local name it binds with the name it imports. */
export interface ImportFact {
  /**
   * The module as written: `./store` (script), `.models` or `pkg.models` (Python), `example.com/m/store` (Go), or a
   * path such as `crate::store::Store` (Rust, one fact per path a `use` names).
   */
  module: string;
  /** Local name → imported name. `*` binds the whole module; `default` a script's default export. */
  names: [local: string, imported: string][];
  /** Every name of the module is in scope (`import *`, Go `.`, Rust `::*`): unqualified calls cannot be told apart. */
  wildcard?: boolean;
  /** A Rust `mod name;`: the child module's file. */
  mod?: boolean;
  /** 1-based line. */
  line: number;
}

/** The definitions a call can name: functions and methods, and the types that own methods. */
export type GraphDefinitionKind = 'function' | 'method' | 'test' | 'type';
export interface DefinitionFact {
  kind: GraphDefinitionKind;
  name: string;
  /** `Store.save` for a method, the name otherwise. */
  qualified: string;
  /** The type a method belongs to. */
  owner?: string;
  /** As a hunk header names it: `Store.save()`. */
  label: string;
  start: number;
  end: number;
  /** Inside another function or method. */
  nested?: boolean;
}

export interface CallFact {
  /** 1-based line of the call. */
  line: number;
  /** The name called: `save` in `store.save()`, `Store::save()` or `save()`. */
  name: string;
  /** What qualifies it: `store`, `this`, `self`, `Self`, `crate::store`. Absent for a bare name. */
  qualifier?: string;
}

export interface FileFacts {
  imports: ImportFact[];
  definitions: DefinitionFact[];
  calls: CallFact[];
  /** The tree had errors: imports and calls may be missing, so the file's edges are not compared. */
  errors?: boolean;
}

/** At most this many calls are read from one file. */
export const MAX_FILE_CALLS = 4000;

type Node = TreeSitter.Node;
const TYPE_KINDS = new Set(['class', 'struct', 'interface', 'trait', 'impl', 'enum']);

/** The definitions a call graph can use, with their owners and whether they sit inside another function. */
export function definitionFacts(definitions: readonly SyntaxDefinition[]): DefinitionFact[] {
  const callable = definitions.filter((d) => d.kind === 'function' || d.kind === 'method' || d.kind === 'test');
  const out: DefinitionFact[] = [];
  for (const d of definitions) {
    if (TYPE_KINDS.has(d.kind)) {
      // `impl Bridge for Store` owns Store's methods; a type's own name otherwise.
      const name = d.kind === 'impl' ? d.name.replace(/^.*\sfor\s/, '').replace(/<[\s\S]*$/, '').trim() : d.name;
      if (/^[\w$]+$/.test(name)) out.push({ kind: 'type', name, qualified: name, label: d.label, start: d.start, end: d.end });
      continue;
    }
    if (d.kind !== 'function' && d.kind !== 'method' && d.kind !== 'test') continue;
    const nested = callable.some((other) => other !== d && other.start <= d.start && other.end >= d.end && (other.start < d.start || other.end > d.end));
    const label = d.label.replace(/\(\)$/, '');
    const dot = d.kind === 'method' ? label.lastIndexOf('.') : -1;
    const owner = dot > 0 ? label.slice(0, dot) : undefined;
    if (d.kind !== 'test' && !/^[\w$]+$/.test(d.name)) continue;
    out.push({
      kind: d.kind,
      name: d.name,
      qualified: d.kind === 'test' ? `test ${d.name}` : owner ? `${owner}.${d.name}` : d.name,
      ...(owner ? { owner } : {}),
      label: d.label,
      start: d.start,
      end: d.end,
      ...(nested ? { nested: true } : {}),
    });
  }
  return out;
}

const field = (node: Node, name: string) => node.childForFieldName(name);
const IDENT = /^[A-Za-z_$][\w$]*$/;

/** A call node's callee: the name and what qualifies it, or undefined for a callee the graph never names. */
function callee(node: Node, language: GraphLanguage): Omit<CallFact, 'line'> | undefined {
  const fn = field(node, 'function');
  if (!fn) return undefined;
  switch (fn.type) {
    case 'identifier':
      return { name: fn.text };
    case 'member_expression': {
      const object = field(fn, 'object'),
        property = field(fn, 'property');
      if (!object || !property || !/^(identifier|this)$/.test(object.type)) return undefined;
      return { name: property.text, qualifier: object.text };
    }
    case 'attribute': {
      const object = field(fn, 'object'),
        attribute = field(fn, 'attribute');
      if (!object || !attribute || object.type !== 'identifier') return undefined;
      return { name: attribute.text, qualifier: object.text };
    }
    case 'selector_expression': {
      const operand = field(fn, 'operand'),
        name = field(fn, 'field');
      if (!operand || !name || operand.type !== 'identifier') return undefined;
      return { name: name.text, qualifier: operand.text };
    }
    case 'scoped_identifier': {
      const path = field(fn, 'path'),
        name = field(fn, 'name');
      if (!name || !path) return undefined;
      // Generic arguments in the path (`Vec::<u8>::new`) are not a module path.
      if (!/^[\w:]+$/.test(path.text)) return undefined;
      return { name: name.text, qualifier: path.text };
    }
    case 'field_expression': {
      if (language !== 'rust') return undefined;
      const value = field(fn, 'value'),
        name = field(fn, 'field');
      if (!value || !name || value.type !== 'self') return undefined;
      return { name: name.text, qualifier: 'self' };
    }
    default:
      return undefined;
  }
}

const CALL_TYPES: Record<GraphLanguage, string> = {
  typescript: 'call_expression',
  tsx: 'call_expression',
  javascript: 'call_expression',
  python: 'call',
  go: 'call_expression',
  rust: 'call_expression',
};

/** `const x = require('./x')`: a CommonJS import, with the local name when it binds one. */
function requireImport(node: Node): ImportFact | undefined {
  const fn = field(node, 'function');
  if (fn?.type !== 'identifier' || fn.text !== 'require') return undefined;
  const args = field(node, 'arguments');
  const first = args?.namedChildren[0];
  if (!first || first.type !== 'string' || args?.namedChildCount !== 1) return undefined;
  const module = first.text.slice(1, -1);
  const declarator = node.parent?.type === 'variable_declarator' ? node.parent : undefined;
  const name = declarator && field(declarator, 'name');
  return { module, names: name?.type === 'identifier' ? [[name.text, '*']] : [], line: node.startPosition.row + 1 };
}

/** The imports of a file, from its import nodes and, per language, the forms they leave out. */
function importFacts(tree: TreeSitter.Tree, language: GraphLanguage, text: string): ImportFact[] | undefined {
  const nodes = importNodes(tree, language, text);
  if (!nodes) return undefined;
  const out: ImportFact[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    const bindings = importBindings(language, node.text);
    const line = node.startRow + 1;
    switch (language) {
      case 'typescript':
      case 'tsx':
      case 'javascript': {
        if (!bindings.module) break;
        const names = bindings.pairs.map(([local, source]): [string, string] => [local, source.slice(source.lastIndexOf('#') + 1)]);
        out.push({ module: bindings.module, names, line });
        break;
      }
      case 'python': {
        const from = /^\s*from\s/.test(node.text);
        if (!from) {
          // `import a.b as c` binds c to a.b; `import a.b` binds a, and imports a.b.
          for (const [local, source] of bindings.pairs) out.push({ module: source, names: [[local, local === source.split('.')[0] && source.includes('.') && !/\bas\b/.test(node.text) ? '@package' : '*']], line });
          break;
        }
        if (!bindings.module) break;
        const wildcard = bindings.pairs.some(([local]) => local === '*');
        out.push({
          module: bindings.module,
          names: bindings.pairs.filter(([local]) => local !== '*').map(([local, source]): [string, string] => [local, source.slice(source.lastIndexOf('#') + 1)]),
          ...(wildcard ? { wildcard: true } : {}),
          line,
        });
        break;
      }
      case 'go': {
        // A one-line import is read as its declaration and its spec: once.
        if (!bindings.module || seen.has(`${line}\u0000${bindings.module}`)) break;
        seen.add(`${line}\u0000${bindings.module}`);
        const local = bindings.pairs[0]?.[0] ?? bindings.module.split('/').pop() ?? bindings.module;
        if (local === '_') out.push({ module: bindings.module, names: [], line });
        else if (local === '.') out.push({ module: bindings.module, names: [], wildcard: true, line });
        else out.push({ module: bindings.module, names: [[local, '*']], line });
        break;
      }
      case 'rust': {
        if (/^\s*extern\s+crate\b/.test(node.text)) break;
        for (const [local, path] of bindings.pairs) {
          if (path.endsWith('::*')) out.push({ module: path.slice(0, -3), names: [], wildcard: true, line });
          else out.push({ module: path, names: [[local, '@path']], line });
        }
        break;
      }
    }
  }
  // Script re-exports (`export { x } from './y'`, `export * from './y'`) import too; Rust `mod x;` declares a file.
  for (const child of tree.rootNode.namedChildren) {
    if ((language === 'typescript' || language === 'tsx' || language === 'javascript') && child.type === 'export_statement') {
      const source = field(child, 'source');
      if (source) out.push({ module: source.text.slice(1, -1), names: [], line: child.startPosition.row + 1 });
    }
    if (language === 'rust' && child.type === 'mod_item' && !field(child, 'body')) {
      const name = field(child, 'name')?.text;
      if (name) out.push({ module: name, names: [[name, '@mod']], mod: true, line: child.startPosition.row + 1 });
    }
  }
  return out;
}

/** Everything the dependency graph reads from one parsed file. */
export function readGraphFacts(tree: TreeSitter.Tree, language: GraphLanguage, text: string, definitions: readonly SyntaxDefinition[]): FileFacts {
  const imports = importFacts(tree, language, text);
  const calls: CallFact[] = [];
  const type = CALL_TYPES[language];
  const script = language === 'typescript' || language === 'tsx' || language === 'javascript';
  const cursor = tree.walk();
  try {
    outer: for (;;) {
      if (cursor.nodeType === type) {
        const node = cursor.currentNode;
        // `require()` is an import, read whatever the call cap: only calls stop at it.
        const required = script ? requireImport(node) : undefined;
        if (required) imports?.push(required);
        else if (calls.length < MAX_FILE_CALLS) {
          const found = callee(node, language);
          if (found && IDENT.test(found.name)) calls.push({ line: node.startPosition.row + 1, ...found });
        }
      }
      if (cursor.gotoFirstChild()) continue;
      for (;;) {
        if (cursor.gotoNextSibling()) continue outer;
        if (!cursor.gotoParent()) break outer;
      }
    }
  } finally {
    cursor.delete();
  }
  return {
    imports: imports ?? [],
    definitions: definitionFacts(definitions),
    calls,
    ...(!imports || tree.rootNode.hasError ? { errors: true } : {}),
  };
}

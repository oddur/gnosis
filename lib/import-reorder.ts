import { syntaxLanguage, type SyntaxLanguage } from './syntax-scope';
import { directed, type ImportNode } from './import-nodes';
import { hasHiddenCharacters, sensitivePath } from './noise-safety';

/**
 * Imports that only changed order: the `reorder` import rule, beside widening (lib/explanation-noise.ts
 * `importOnlyHunk`). A patch hunk folds as reordered imports only when all of this holds, and any doubt keeps it open:
 *
 * - Across the file, the top-level import statements before and after are the same multiset, compared as normalised
 *   text (whitespace, and a trailing comma before a closing bracket, aside), so a multi-line import counts as one. A Go
 *   file compares its import specs, so regrouping and merging declarations count too.
 * - Every non-blank changed line of the hunk lies in a top-level import node of its side, alone on its lines. And every
 *   hunk of the file that changes an import line passes this, so a move is never half folded.
 * - Between the first import and the last moved one, each side holds only imports, blank lines and plain comments: no
 *   code, no attribute, no `#if`, no tool directive. A Rust attribute or a C# preprocessor line right above the imports
 *   keeps it open too, since it applies to whichever import comes first.
 * - Per language: in Rust, Java, C# and Go order never changes the program, and the `reorder` switch (on by default)
 *   hides them. In JS, TS and Python it can, so only the opt-in `import-order` switch hides them. Never a side-effect
 *   import (`import './x'`), `from __future__`, a Go blank or dot import, a Go file that imports "C" (cgo reads the
 *   comment above it), a Rust `extern crate` (macro order), or an import with a tool directive.
 * - Both sides parsed without errors (import nodes exist only then), and both texts are known.
 */

/** Languages where import order never changes the program: declarations only, nothing runs. */
export const ORDER_FREE: ReadonlySet<SyntaxLanguage> = new Set(['rust', 'java', 'csharp', 'go']);
/** Languages where it can: a module runs when it is imported. Folded only when the reader opts in. */
export const ORDER_MATTERS: ReadonlySet<SyntaxLanguage> = new Set(['typescript', 'tsx', 'javascript', 'python']);

/** The switch that hides a file's reordered imports, or undefined for a language the rule does not cover. */
export function reorderSwitch(path: string): 'reorder' | 'import-order' | undefined {
  const language = syntaxLanguage(path);
  if (!language) return undefined;
  if (ORDER_FREE.has(language)) return 'reorder';
  if (ORDER_MATTERS.has(language)) return 'import-order';
  return undefined;
}

type Row =
  | { type: '+'; text: string; newLine: number }
  | { type: '-'; text: string; oldLine: number }
  | { type: ' '; text: string; oldLine: number; newLine: number };

/** A line that could be part of an import, in some covered language: the cheap test before any tree is read. */
const IMPORTISH = /^\s*(?:import\b|from\s+\S+\s+import\b|(?:pub(?:\([^)]*\))?\s+)?use\b|(?:global\s+)?using\b|[\w.]*\s*"[^"]*"\s*(?:\/\/.*)?$|[()]\s*$)/;

/** Whether a modified file's patch could hold reordered imports: a covered language, removals and additions, an import line. */
export function reorderCandidate(path: string, hunks: readonly { rows: readonly { type: ' ' | '+' | '-'; text: string }[] }[]): boolean {
  if (!reorderSwitch(path)) return false;
  let removed = false,
    added = false,
    importish = false;
  for (const hunk of hunks)
    for (const row of hunk.rows) {
      if (row.type === ' ') continue;
      if (row.type === '-') removed = true;
      else added = true;
      if (!importish && IMPORTISH.test(row.text)) importish = true;
    }
  return removed && added && importish;
}

/** An import statement's text for comparison: whitespace and a trailing comma before a closing bracket aside. */
export function normalImport(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}()[\],;=])\s*/g, '$1')
    .replace(/,([})\]])/g, '$1')
    .trim();
}

const isGoDeclaration = (node: ImportNode) => /^import\b/.test(node.text);

/** The statements a side imports, for the multiset: Go specs, else whole statements; top-level ones only. */
function statements(language: SyntaxLanguage, nodes: readonly ImportNode[]): ImportNode[] {
  return nodes.filter((node) => node.top === true && (language !== 'go' || !isGoDeclaration(node)));
}

function multiset(nodes: readonly ImportNode[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const key = normalImport(node.text);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
function sameMultiset(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, count] of a) if (b.get(key) !== count) return false;
  return true;
}

/** An import the rule never folds, whatever its order. */
function pinned(language: SyntaxLanguage, node: ImportNode): boolean {
  // A node from an older answer says neither: in doubt.
  if (node.directive === undefined || node.directive) return true;
  const text = node.text.trim();
  switch (language) {
    case 'typescript':
    case 'tsx':
    case 'javascript':
      // A side-effect import has no clause; `import x = require()` is read as one too.
      return /^import\s*['"]/.test(text) || /=\s*require\s*\(/.test(text);
    case 'python':
      return /^from\s+__future__\b/.test(text);
    case 'go':
      return !isGoDeclaration(node) && /^[_.]\s/.test(text);
    case 'rust':
      return /^extern\s+crate\b/.test(text) || text.includes('#[');
    default:
      return false;
  }
}

/** A plain comment line, never a directive a tool reads. */
function plainComment(language: SyntaxLanguage, line: string): boolean {
  const text = line.trim();
  const comment = language === 'python' ? /^#/.test(text) : /^(?:\/\/|\/\*|\*)/.test(text);
  return comment && !directed(text, language);
}
/** A line right above the imports that would apply to the first of them: a Rust outer attribute, a C# preprocessor line. */
function attachesBelow(language: SyntaxLanguage, line: string): boolean {
  const text = line.trim();
  if (language === 'rust') return text.startsWith('#[');
  if (language === 'csharp') return text.startsWith('#');
  if (language === 'java') return text.startsWith('@');
  return false;
}

/** The smallest node covering a 0-based row, among `nodes`. */
function covering(nodes: readonly ImportNode[], row: number): ImportNode | undefined {
  let best: ImportNode | undefined;
  for (const node of nodes) if (node.startRow <= row && row <= node.endRow && (!best || node.endRow - node.startRow < best.endRow - best.startRow)) best = node;
  return best;
}

/**
 * Each patch hunk (`hunks`, rows numbered on both sides), whether it is reordered imports by the rule above. The texts
 * are the whole file's two sides; `imports` their import nodes, from the same trees.
 */
export function reorderedHunks(
  path: string,
  hunks: readonly (readonly Row[])[],
  imports: { before?: readonly ImportNode[]; after: readonly ImportNode[] } | undefined,
  beforeText: string | undefined,
  afterText: string | undefined
): boolean[] {
  const none = hunks.map(() => false);
  const language = syntaxLanguage(path);
  if (!language || !reorderSwitch(path) || !imports?.before || beforeText === undefined || afterText === undefined) return none;
  // The safety rules, for every caller (Changes, and the Explanation's rule cuts): a security-sensitive file, or a
  // changed line with an invisible character, never folds.
  if (sensitivePath(path) || hunks.some((rows) => rows.some((row) => row.type !== ' ' && hasHiddenCharacters(row.text)))) return none;
  const sides = { before: imports.before, after: imports.after };
  const tops = { before: sides.before.filter((node) => node.top === true), after: sides.after.filter((node) => node.top === true) };
  const lists = { before: statements(language, sides.before), after: statements(language, sides.after) };
  if (!lists.before.length || !sameMultiset(multiset(lists.before), multiset(lists.after))) return none;
  // cgo reads the comment right above `import "C"`: any move near it can change the program.
  if (language === 'go' && [...lists.before, ...lists.after].some((node) => /^(?:\w+\s+)?"C"$/.test(node.text.trim()))) return none;
  // A pinned import anywhere among them (a side-effect import, `from __future__`, a blank or dot Go import, `extern
  // crate`): Myers can keep it as context while the others move around it, so its place changes unseen.
  if ([...sides.before, ...sides.after].some((node) => pinned(language, node))) return none;
  const touched = { before: new Set<ImportNode>(), after: new Set<ImportNode>() };
  const result = hunks.map((rows) => {
    let changed = false,
      inImports = false,
      outside = false;
    for (const row of rows) {
      if (row.type === ' ' || !row.text.trim()) continue;
      changed = true;
      const side = row.type === '-' ? 'before' : 'after';
      const line = row.type === '-' ? row.oldLine : row.newLine;
      // Any import node, top-level or not: a change in a nested import is an import change the rule cannot fold.
      const any = covering(sides[side], line - 1);
      if (any) inImports = true;
      const node = covering(tops[side], line - 1);
      if (!node || !node.alone || pinned(language, node)) {
        outside = true;
        continue;
      }
      touched[side].add(node);
    }
    return { changed, inImports, ok: changed && !outside };
  });
  // A hunk that changes an import line but is not all reordered imports: nothing in the file folds.
  if (result.some((hunk) => hunk.inImports && !hunk.ok)) return none;
  if (!result.some((hunk) => hunk.ok)) return none;
  const texts = { before: beforeText.split('\n'), after: afterText.split('\n') };
  for (const side of ['before', 'after'] as const) {
    if (!touched[side].size) continue;
    const lines = texts[side];
    const start = Math.min(...tops[side].map((node) => node.startRow));
    const end = Math.max(...[...touched[side]].map((node) => node.endRow));
    for (let row = start; row <= end; row++) {
      if (covering(sides[side], row)) continue;
      const line = lines[row] ?? '';
      if (line.trim() && !plainComment(language, line)) return none;
    }
    for (let row = start - 1; row >= 0; row--) {
      const line = lines[row] ?? '';
      if (!line.trim() || plainComment(language, line)) continue;
      if (attachesBelow(language, line)) return none;
      break;
    }
  }
  return result.map((hunk) => hunk.ok);
}

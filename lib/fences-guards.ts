import type * as TreeSitter from 'web-tree-sitter';
import { normalizeLine, type GuardCandidate, type GuardKind } from './fences';
import type { SyntaxLanguage } from './syntax-scope';

/**
 * Guards among a file's removed lines (lib/fences.ts), from a tree-sitter parse of the base side:
 * - `if`: an `if` (or `elif`, or Rust's `let … else`) whose every line the PR removes;
 * - `exit`: a `return`, `throw`/`raise`, `continue` or `break` inside a condition, removed while the condition may stay;
 * - `try`: a `try` with its `catch`/`except`, every line removed.
 *
 * A guard counts only when all its lines are removed, and its blamed line does not come back among the PR's added
 * lines (whitespace aside): a guard that was reindented, wrapped or moved is not removed. A guard inside a function the
 * PR removes whole does not count either: that removes the function. Ordinary removed code is ignored. The outermost
 * guard wins: a removed `if` holding a removed `return` is one candidate.
 *
 * Pure: the caller parses (the syntax engine's `guards`), and the unit tests pass real trees.
 */

const IF_TYPES: Partial<Record<SyntaxLanguage, readonly string[]>> = {
  typescript: ['if_statement'],
  tsx: ['if_statement'],
  javascript: ['if_statement'],
  python: ['if_statement', 'elif_clause'],
  go: ['if_statement'],
  rust: ['if_expression'],
  java: ['if_statement'],
  csharp: ['if_statement'],
};
const EXIT_TYPES: Partial<Record<SyntaxLanguage, readonly string[]>> = {
  typescript: ['return_statement', 'throw_statement', 'continue_statement', 'break_statement'],
  tsx: ['return_statement', 'throw_statement', 'continue_statement', 'break_statement'],
  javascript: ['return_statement', 'throw_statement', 'continue_statement', 'break_statement'],
  python: ['return_statement', 'raise_statement', 'continue_statement', 'break_statement'],
  go: ['return_statement', 'continue_statement', 'break_statement'],
  rust: ['return_expression', 'continue_expression', 'break_expression'],
  java: ['return_statement', 'throw_statement', 'continue_statement', 'break_statement'],
  csharp: ['return_statement', 'throw_statement', 'continue_statement', 'break_statement'],
};
const TRY_TYPES: Partial<Record<SyntaxLanguage, readonly string[]>> = {
  typescript: ['try_statement'],
  tsx: ['try_statement'],
  javascript: ['try_statement'],
  python: ['try_statement'],
  java: ['try_statement', 'try_with_resources_statement'],
  csharp: ['try_statement'],
};
const HANDLER_TYPES = new Set(['catch_clause', 'except_clause', 'except_group_clause']);
/** Where "inside a condition" stops: an exit in a nested function belongs to that function. */
const FUNCTION_TYPE = /function|method|lambda|closure|arrow|constructor|accessor|func_literal/;

/** Whether the language has guard rules. */
export const guardLanguage = (language: SyntaxLanguage) => !!IF_TYPES[language];

/** Rust's `let … else { return }`: a declaration with an `else` block. */
const isLetElse = (node: TreeSitter.Node) =>
  node.type === 'let_declaration' && node.children.some((child) => child?.type === 'else');

/** A switch, or one of its cases: a `break` there leaves the switch, which is no guard. */
const SWITCH_TYPE = /switch|_case$|select_statement/;

function insideCondition(node: TreeSitter.Node, ifTypes: readonly string[]): boolean {
  const isBreak = node.type.startsWith('break');
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ifTypes.includes(parent.type) || isLetElse(parent)) return true;
    if (FUNCTION_TYPE.test(parent.type)) return false;
    if (isBreak && SWITCH_TYPE.test(parent.type)) return false;
  }
  return false;
}

export function findGuards(
  tree: TreeSitter.Tree,
  language: SyntaxLanguage,
  /** The PR's removed lines on this side, from 1. */
  removed: ReadonlySet<number>,
  /** The PR's added lines, normalized (lib/fences.ts `normalizeLine`). */
  readded: ReadonlySet<string>,
  text: string
): GuardCandidate[] {
  const ifTypes = IF_TYPES[language];
  if (!ifTypes || !removed.size) return [];
  const exitTypes = EXIT_TYPES[language] ?? [];
  const tryTypes = TRY_TYPES[language] ?? [];
  const lines = text.split('\n');
  const found: GuardCandidate[] = [];
  // Removed lines up to each line, so a range's count is two reads.
  const upTo = new Uint32Array(lines.length + 2);
  for (let line = 1; line < upTo.length; line++) upTo[line] = upTo[line - 1] + (removed.has(line) ? 1 : 0);
  const count = (start: number, end: number) => {
    const last = Math.min(end, upTo.length - 1);
    return last < start ? 0 : upTo[last] - upTo[start - 1];
  };
  const allRemoved = (start: number, end: number) => end < upTo.length && count(start, end) === end - start + 1;
  const visit = (node: TreeSitter.Node) => {
    const start = node.startPosition.row + 1;
    // A node's last row is the row its last character is on: a node ending at column 0 ends on the row before.
    const end = Math.max(start, node.endPosition.column === 0 ? node.endPosition.row : node.endPosition.row + 1);
    // A function the PR removes whole takes its guards with it: that removes the function, not a guard.
    if (FUNCTION_TYPE.test(node.type) && allRemoved(start, end)) return;
    let kind: GuardKind | undefined;
    if (ifTypes.includes(node.type) || isLetElse(node)) kind = 'if';
    else if (exitTypes.includes(node.type) && insideCondition(node, ifTypes)) kind = 'exit';
    else if (tryTypes.includes(node.type) && node.namedChildren.some((child) => child && HANDLER_TYPES.has(child.type))) kind = 'try';
    // A guard holding a parse error is not read: its lines may not be what they seem.
    if (kind && !node.hasError && allRemoved(start, end)) {
      const handler = kind === 'try' ? node.namedChildren.find((child) => child && HANDLER_TYPES.has(child.type)) : undefined;
      const anchor = handler ? handler.startPosition.row + 1 : start;
      const anchorText = (lines[anchor - 1] ?? '').trim();
      const normalized = normalizeLine(anchorText);
      if (normalized && !readded.has(normalized)) {
        found.push({ kind, start, end, column: node.startPosition.column, anchor, text: anchorText });
        return;
      }
    }
    // Only nodes reaching removed lines can hold a guard.
    for (const child of node.namedChildren) {
      if (!child) continue;
      if (count(child.startPosition.row + 1, child.endPosition.row + 1) > 0) visit(child);
    }
  };
  visit(tree.rootNode);
  return found.sort((a, b) => a.start - b.start);
}

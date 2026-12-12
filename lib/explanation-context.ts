import { changedLinesOf } from './symbol-notes';
import { parseDiffLines } from './diff-lines';
import { WHOLE_DEFINITION_LINES, type DefinitionKind, type SyntaxDefinition } from './syntax-scope';
import type { ExplanationOutline } from './explanation-outlines';

/**
 * Whole functions and exact symbols for explanation writers (#399). In place of fixed windows of source around each
 * hunk, a writer gets the whole definition each changed line sits in, and the list of definitions its hunks change, with
 * the name to cite each by so that the reader's symbol link (lib/symbol-links.ts) finds exactly that one.
 *
 * Pure: the definitions come from the explanation's outlines (lib/explanation-outlines.ts). A file without an outline
 * (no grammar, a language that is off, a parse that failed) keeps the source excerpts it had before.
 */

/** A definition a change touches. */
export interface AffectedSymbol {
  path: string;
  kind: DefinitionKind;
  name: string;
  /** The definition it is in, such as `Store` for `Store.save`. */
  owner?: string;
  change: 'added' | 'modified' | 'removed';
  /** Its lines, on the new side, or the old side for a removed one. */
  side: 'after' | 'before';
  start: number;
  end: number;
  /** How a writer names it so a symbol link resolves to it alone: `save`, `Store.save` or `src/store.ts:Store.save`. */
  cite: string;
}

type Hunk = { filePath: string; hunkHeader: string; content: string };

/** Each definition's owner: the smallest other definition around it. */
function owners(definitions: readonly SyntaxDefinition[]) {
  const map = new Map<SyntaxDefinition, SyntaxDefinition | undefined>();
  for (const definition of definitions) {
    let owner: SyntaxDefinition | undefined;
    for (const other of definitions) {
      if (other === definition || other.start > definition.start || other.end < definition.end) continue;
      if (other.start === definition.start && other.end === definition.end) continue;
      if (!owner || other.end - other.start < owner.end - owner.start) owner = other;
    }
    map.set(definition, owner);
  }
  return map;
}

/** The innermost definition holding a line, or undefined for a line outside every definition. */
function innermost(definitions: readonly SyntaxDefinition[], line: number): SyntaxDefinition | undefined {
  let best: SyntaxDefinition | undefined;
  for (const definition of definitions)
    if (definition.start <= line && definition.end >= line && (!best || definition.end - definition.start < best.end - best.start)) best = definition;
  return best;
}

/** Kinds that are not code a reader cites: JSON and YAML keys. */
const SKIP = new Set<DefinitionKind>(['key']);
const ownerName = (definition: SyntaxDefinition | undefined) => (definition ? (definition.kind === 'impl' ? definition.name.replace(/^.* for /, '').replace(/<.*$/, '') : definition.name) : undefined);

/**
 * The definitions `hunks` change in one file: the innermost definition of each added line on the new side, and of each
 * removed line on the old side that has no new copy. All of its lines added: added; all removed: removed.
 */
export function changedDefinitions(outline: ExplanationOutline, hunks: readonly Hunk[]): Omit<AffectedSymbol, 'cite'>[] {
  const { added, removed } = changedLinesOf(hunks);
  const out: Omit<AffectedSymbol, 'cite'>[] = [];
  const seen = new Set<string>();
  const after = outline.after?.definitions ?? [];
  const before = outline.before?.definitions ?? [];
  const afterOwners = owners(after),
    beforeOwners = owners(before);
  const key = (definition: SyntaxDefinition, owner: SyntaxDefinition | undefined) => `${definition.kind}\u0000${ownerName(owner) ?? ''}\u0000${definition.name}`;
  const afterKeys = new Set(after.map((definition) => key(definition, afterOwners.get(definition))));
  const all = (definition: SyntaxDefinition, lines: Set<number>) => {
    for (let line = definition.start; line <= definition.end; line++) if (!lines.has(line)) return false;
    return true;
  };
  for (const line of [...added].sort((a, b) => a - b)) {
    const definition = innermost(after, line);
    if (!definition || SKIP.has(definition.kind)) continue;
    const owner = afterOwners.get(definition);
    const id = `after:${definition.start}:${definition.end}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const fresh = outline.status === 'added' || (all(definition, added) && !before.some((old) => key(old, beforeOwners.get(old)) === key(definition, owner)));
    out.push({ path: outline.path, kind: definition.kind, name: definition.name, owner: ownerName(owner), change: fresh ? 'added' : 'modified', side: 'after', start: definition.start, end: definition.end });
  }
  for (const line of [...removed].sort((a, b) => a - b)) {
    const definition = innermost(before, line);
    if (!definition || SKIP.has(definition.kind)) continue;
    const owner = beforeOwners.get(definition);
    const id = `before:${definition.start}:${definition.end}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (afterKeys.has(key(definition, owner))) {
      // A definition edited in place: listed once, by its new lines, if its new side did not already list it.
      const now = after.find((one) => key(one, afterOwners.get(one)) === key(definition, owner));
      if (now && !seen.has(`after:${now.start}:${now.end}`)) {
        seen.add(`after:${now.start}:${now.end}`);
        out.push({ path: outline.path, kind: now.kind, name: now.name, owner: ownerName(afterOwners.get(now)), change: 'modified', side: 'after', start: now.start, end: now.end });
      }
      continue;
    }
    const gone = outline.status === 'deleted' || all(definition, removed);
    out.push({ path: outline.path, kind: definition.kind, name: definition.name, owner: ownerName(owner), change: gone ? 'removed' : 'modified', side: 'before', start: definition.start, end: definition.end });
  }
  return out;
}

/**
 * Each symbol's citation: its bare name when no other changed symbol of the PR has that name, else its owner and name
 * when that is unique, else its file too. The same rule lib/symbol-links.ts resolves links by, so a cited name links.
 */
export function withCitations(symbols: readonly Omit<AffectedSymbol, 'cite'>[]): AffectedSymbol[] {
  const count = (form: (symbol: Omit<AffectedSymbol, 'cite'>) => string) => {
    const counts = new Map<string, number>();
    for (const symbol of symbols) counts.set(form(symbol), (counts.get(form(symbol)) ?? 0) + 1);
    return counts;
  };
  const bare = count((symbol) => symbol.name);
  const owned = (symbol: Omit<AffectedSymbol, 'cite'>) => (symbol.owner ? `${symbol.owner}.${symbol.name}` : symbol.name);
  const ownedCounts = count(owned);
  return symbols.map((symbol) => {
    const simple = /^[A-Za-z_$][\w$]*$/.test(symbol.name);
    let cite: string;
    if (simple && bare.get(symbol.name) === 1) cite = symbol.name;
    else if (simple && symbol.owner && /^[A-Za-z_$][\w$]*$/.test(symbol.owner) && ownedCounts.get(owned(symbol)) === 1) cite = owned(symbol);
    else cite = `${symbol.path}:${simple && symbol.owner && /^[A-Za-z_$][\w$]*$/.test(symbol.owner) ? owned(symbol) : symbol.name}`;
    return { ...symbol, cite };
  });
}

/** Every symbol a PR's hunks change, in its files' order, each with the name that links to it alone. */
export function prAffectedSymbols(hunks: readonly Hunk[], outlines: ReadonlyMap<string, ExplanationOutline>): AffectedSymbol[] {
  const byFile = new Map<string, Hunk[]>();
  for (const hunk of hunks) byFile.set(hunk.filePath, [...(byFile.get(hunk.filePath) ?? []), hunk]);
  const symbols: Omit<AffectedSymbol, 'cite'>[] = [];
  for (const [path, list] of byFile) {
    const outline = outlines.get(path);
    if (outline) symbols.push(...changedDefinitions(outline, list));
  }
  return withCitations(symbols);
}

/** The writer's block: the symbols its hunks change, each with how to cite it. Empty for none. */
export function affectedSymbolsSection(all: readonly AffectedSymbol[]): string {
  // Test cases (`it("…")`) and other names that are not identifiers cannot be cited as links.
  const symbols = all.filter((symbol) => symbol.kind !== 'test' && /^[A-Za-z_$][\w$]*$/.test(symbol.name));
  if (!symbols.length) return '';
  const lines = symbols.map(
    (symbol) =>
      `- \`${symbol.cite}\`: ${symbol.kind} ${symbol.owner ? `${symbol.owner}.` : ''}${symbol.name}, ${symbol.change}, ${symbol.path}:${symbol.start}-${symbol.end}${symbol.side === 'before' ? ' (old lines)' : ''}`
  );
  return `<affected_symbols>
The definitions this section's hunks change, read from the parsed files. When the text names one of them, write it in inline code exactly as given first on its line: the reader's link then opens that symbol. Do not cite a changed symbol another way, and do not invent symbols that are not listed or shown in the source.
${lines.join('\n')}
</affected_symbols>`;
}

/** Characters of whole definitions per file, as the source excerpts they replace were allowed. */
export const DEFINITIONS_FILE_BUDGET = 16_000;

/**
 * The whole definitions around one file's changed lines, on one side, numbered: deduplicated, and a definition inside
 * another one already shown is left out. Past `WHOLE_DEFINITION_LINES`, or past the file's budget, a definition shows
 * its signature with a note, and the hunk shows the change. Undefined when no changed line is inside a definition.
 */
export function enclosingDefinitionsText(
  text: string,
  definitions: readonly SyntaxDefinition[],
  lines: readonly number[],
  budget = DEFINITIONS_FILE_BUDGET,
  /** Lines the writer's hunks already show on this side: a definition they show whole is not repeated. */
  shown: ReadonlySet<number> = new Set()
): string | undefined {
  const found = new Map<string, SyntaxDefinition>();
  for (const line of lines) {
    const definition = innermost(definitions, line);
    if (!definition || SKIP.has(definition.kind)) continue;
    let inHunks = true;
    for (let at = definition.start; at <= definition.end && inHunks; at++) inHunks = shown.has(at);
    if (!inHunks) found.set(`${definition.start}:${definition.end}`, definition);
  }
  if (!found.size) return undefined;
  const sorted = [...found.values()].sort((a, b) => a.start - b.start || b.end - a.end);
  // A definition inside one already shown whole is part of it.
  const kept: SyntaxDefinition[] = [];
  for (const definition of sorted) {
    const outer = kept.at(-1);
    if (outer && outer.start <= definition.start && outer.end >= definition.end && outer.end - outer.start + 1 <= WHOLE_DEFINITION_LINES) continue;
    kept.push(definition);
  }
  const source = text.split('\n');
  const numbered = (start: number, end: number) =>
    source
      .slice(start - 1, end)
      .map((row, index) => `${start + index}: ${row}`)
      .join('\n');
  let out = '';
  for (const definition of kept) {
    const size = definition.end - definition.start + 1;
    const whole = numbered(definition.start, definition.end);
    const label = `${definition.label} (lines ${definition.start}-${definition.end})`;
    if (size <= WHOLE_DEFINITION_LINES && out.length + whole.length <= budget) {
      out += `// ${label}\n${whole}\n`;
      continue;
    }
    const signatureEnd = Math.max(definition.start, Math.min(definition.signatureEnd, definition.start + 9));
    const note = size > WHOLE_DEFINITION_LINES ? `${size} lines, too long to show whole` : 'left out to keep within the context budget';
    const signature = `// ${label}: signature only, ${note}; its changed lines are in the diff hunks\n${numbered(definition.start, signatureEnd)}\n`;
    if (out.length + signature.length > budget) {
      out += '[Further definitions omitted to keep within the context budget; see the diff hunks.]\n';
      break;
    }
    out += signature;
  }
  return out.trimEnd();
}

/**
 * One file's source for a writer: the whole definitions around its changed lines on each side, or undefined when it
 * has no outline, so the caller keeps its source excerpts. The new side covers added and kept lines; the old side only
 * the definitions of removed lines whose new side is not shown (removed or rewritten code).
 */
export function fileDefinitionsContext(
  outline: ExplanationOutline | undefined,
  hunks: readonly Hunk[],
  /** The hunks as the writer reads them (with their wider context), when it differs: a definition they show whole is not repeated. */
  shownHunks: readonly Hunk[] = hunks
): { before?: string; after?: string } | undefined {
  if (!outline || (!outline.after && !outline.before)) return undefined;
  const { added, removed } = changedLinesOf(hunks);
  const shown = { after: new Set<number>(), before: new Set<number>() };
  for (const hunk of shownHunks)
    for (const line of parseDiffLines(hunk.hunkHeader, hunk.content)) {
      if (line.headLineNumber != null) shown.after.add(line.headLineNumber);
      if (line.baseLineNumber != null) shown.before.add(line.baseLineNumber);
    }
  const afterDefinitions = outline.after?.definitions ?? [],
    beforeDefinitions = outline.before?.definitions ?? [];
  // No changed line inside any definition (top-level code, configuration): the caller keeps its source excerpts.
  if (![...added].some((line) => innermost(afterDefinitions, line)) && ![...removed].some((line) => innermost(beforeDefinitions, line))) return undefined;
  const after =
    outline.after && added.size ? enclosingDefinitionsText(outline.after.text, afterDefinitions, [...added].sort((a, b) => a - b), DEFINITIONS_FILE_BUDGET, shown.after) : undefined;
  // Removed lines whose definition is still on the new side are read there; the old side shows the rest.
  const afterNames = new Set(afterDefinitions.map((definition) => `${definition.kind}:${definition.label}`));
  const oldLines = [...removed].filter((line) => {
    const definition = innermost(beforeDefinitions, line);
    return !definition || !afterNames.has(`${definition.kind}:${definition.label}`) || !added.size;
  });
  const before =
    outline.before && oldLines.length ? enclosingDefinitionsText(outline.before.text, beforeDefinitions, oldLines, DEFINITIONS_FILE_BUDGET, shown.before) : undefined;
  return { ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) };
}

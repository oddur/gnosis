import type { GapHunk } from './diff-gaps';
import { diffGaps, revealedParts, shownLines, type GapPart } from './diff-gaps';
import { hunkScopes, provisionalScopes, type HunkScope } from './hunk-scopes';
import { resolvableIn } from './diff-symbol-jump';
import { explanationDiffPlace, explanationSection } from './symbol-link-sections';
import { symbolKindTitle, type SymbolLinkTarget, type SymbolResolver } from './symbol-links';
import type { SyntaxDefinition } from './syntax-scope';
import type { ReviewGuide, Slide } from './types';
import { sourceForPath } from './workbench';
import {
  CRUMB_KEYWORD_MAX,
  CRUMB_TEXT_MAX,
  OUTLINE_ID_MAX,
  SYMBOL_COLUMN_MAX,
  isSnapshotTarget,
  snapshotLineHref,
  type SnapshotNoteLink,
  type SnapshotScope,
  type SnapshotSymbol,
} from './explanation-snapshot';
import { showHiddenCharacters } from './visible-characters';
import { knownDefinitionKind } from './tree-symbols';
import { outlineDefinitions } from './explanation-snapshot-code';
export { GITHUB_BLOB, SNAPSHOT_LINE, snapshotLineHref } from './explanation-snapshot';

/**
 * What the exported reader cannot work out for itself, worked out at export time with the app's own code: each hunk's
 * scope breadcrumb (lib/hunk-scopes.ts, from tree-sitter's definitions when the app has the file, else from the patch's
 * hunk headers as the tab shows them until it does), and where symbol names go (lib/symbol-links.ts for prose,
 * lib/diff-symbol-jump.ts for ⌘-click in the code), by the app's fail-closed rules and with the resolver the tab uses.
 *
 * A name goes to the place in the export that shows its definition (an in-page fragment the reader follows:
 * `#s=2&line=R12&path=src%2Fa.ts`), as the tab goes to the section that shows it; else to its lines on GitHub, at the
 * PR's head (or base, for a removed definition), only in the export's own repositories. Without a resolver, or without
 * code, nothing links.
 */


/** `#s=2&line=R12&path=…` read back; undefined for anything else. */
export function parseSnapshotLine(line: string | undefined, path: string | undefined): { side: 'after' | 'before'; line: number; path: string } | undefined {
  const match = /^([RL])(\d{1,7})$/.exec(line ?? '');
  if (!match || !path) return undefined;
  return { side: match[1] === 'R' ? 'after' : 'before', line: Number(match[2]), path };
}


export interface SnapshotLinker {
  /** Where a symbol goes in the export: its section's line, else its lines on GitHub; undefined when neither. */
  href(target: SymbolLinkTarget): string | undefined;
  /** The ⌘-click names of each row of a file block's shown hunks, with their targets. */
  hunkSymbols(filePath: string, hunks: readonly GapHunk[]): (SnapshotSymbol[] | undefined)[];
  /**
   * Markdown with each inline code span that names a changed symbol as a link to it (components/SymbolLink.tsx), the
   * link titled with the symbol's kind unless `kinds` is false. Kind titles the text already had are dropped: only the
   * linker's own links say a kind.
   */
  prose(markdown: string, options?: { kinds?: boolean }): string;
  /** The inline code spans of a note's text that name a changed symbol, with where each goes (components/SymbolLink.tsx). */
  noteLinks(text: string): SnapshotNoteLink[];
}

/** The PR repository a symbol's PR is in, when the export names it. */
function repoOf(url: string, repos: readonly string[]): string | undefined {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+\/?$/.exec(url);
  return match && repos.includes(match[1]) ? match[1] : undefined;
}

export function snapshotLinker(review: ReviewGuide, written: readonly Slide[], repos: readonly string[], resolver: SymbolResolver | undefined): SnapshotLinker {
  const members = review.snapshot?.subject.members ?? [];
  const href = (target: SymbolLinkTarget): string | undefined => {
    // The section the tab would open (lib/symbol-link-sections.ts), numbered as the snapshot numbers it.
    const found = explanationSection(review, target);
    const slide = found && review.slides.find((one) => one.slideNumber === found.section);
    const section = slide ? written.indexOf(slide) + 1 : 0;
    if (found && section > 0) return snapshotLineHref(section, sourceForPath(review, found.filePath).path, target.side, found.line);
    const url = target.url || review.prUrl;
    const repo = repoOf(url, repos);
    const member = members.find((one) => one.url === url);
    const sha = target.side === 'after' ? target.headSha : (member?.baseSha ?? review.baseSha);
    if (!repo || !sha || !/^[0-9a-f]{7,64}$/i.test(sha)) return undefined;
    // Parentheses too: a Markdown link's destination ends at an unbalanced `)`.
    const path = target.path
      .split('/')
      .map((part) => encodeURIComponent(part).replace(/[()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`))
      .join('/');
    const lines = target.end > target.start ? `L${target.start}-L${target.end}` : `L${target.start}`;
    return `https://github.com/${repo}/blob/${sha}/${path}#${lines}`;
  };
  const resolved = new Map<string, string | undefined>();
  // Only targets the validator keeps: an export never fails on a link.
  const scope = { sections: written.length, repos };
  const link = (target: SymbolLinkTarget) => {
    const key = `${target.url}\u0000${target.key}\u0000${target.id}\u0000${target.side}`;
    if (!resolved.has(key)) {
      const to = href(target);
      resolved.set(key, to && isSnapshotTarget(to, scope) ? to : undefined);
    }
    return resolved.get(key);
  };
  return {
    href: link,
    hunkSymbols(filePath, hunks) {
      const place = resolver && explanationDiffPlace(review, filePath);
      return hunks.map((hunk) => {
        if (!resolver || !place) return undefined;
        const symbols: SnapshotSymbol[] = [];
        let oldLine = hunk.oldStart,
          newLine = hunk.newStart;
        for (const row of hunk.rows) {
          const side = row.type === '-' ? 'before' : 'after';
          const line = side === 'before' ? oldLine : newLine;
          for (const span of resolvableIn(resolver, row.text, { ...place, side, line })) {
            const target = link(span.target);
            if (target && span.end <= SYMBOL_COLUMN_MAX)
              symbols.push({ line, side, start: span.start, end: span.end, target, ...(span.target.id.length <= OUTLINE_ID_MAX ? { id: span.target.id } : {}) });
          }
          if (row.type !== '+') oldLine++;
          if (row.type !== '-') newLine++;
        }
        return symbols.length ? symbols.slice(0, MAX_SYMBOLS_PER_HUNK) : undefined;
      });
    },
    noteLinks(text) {
      if (!resolver) return [];
      const found = new Map<string, SnapshotNoteLink>();
      // Inline Markdown, as the note draws it: each single-backtick span that resolves, once.
      for (const [, code] of text.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g)) {
        if (found.has(code) || code.length > 300) continue;
        const target = resolver.resolve(code);
        const to = target && link(target);
        // Its kind, for its glyph, as a prose link's title carries it.
        const kind = knownDefinitionKind(target?.kind);
        if (target && to) found.set(code, { code, target: to, name: clip(target.name, 300), path: clip(target.path, 1000), ...(kind ? { kind } : {}) });
      }
      return [...found.values()];
    },
    prose(markdown, { kinds = true } = {}) {
      let fenced = false;
      return markdown
        .split('\n')
        .map((line) => {
          if (/^[\s>]*(?:[-*+]\s+|\d{1,9}[.)]\s+)?(?:`{3,}|~{3,})/.test(line)) {
            fenced = !fenced;
            return line;
          }
          if (fenced) return line;
          // Code spans outside links: a span in a link's text is part of that link (components/SymbolLink.tsx `InLink`).
          return outsideLinks(line)
            .map(({ text, link: inLink }) =>
              inLink
                ? withoutKindTitle(text)
                : !resolver
                  ? text
                  : text.replace(/(?<!`)`([^`\n]+)`(?!`)/g, (span, code: string) => {
                    const target = resolver.resolve(code);
                    const to = target && link(target);
                    // The symbol's kind rides in the link's title, for its glyph (components/SymbolLink.tsx
                    // `symbolLinkKind`): a reader without it reads a plain link, as before.
                    const kind = kinds ? knownDefinitionKind(target?.kind) : undefined;
                    return to ? `[${span}](${to}${kind ? ` "${symbolKindTitle(kind)}"` : ''})` : span;
                  })
            )
            .join('');
        })
        .join('\n');
    },
  };
}

/** A Markdown link without a kind title (`"symbol-kind:…"`, in any of Markdown's title quotes): the text's own. */
export const withoutKindTitle = (link: string) => link.replace(/\s+(?:"symbol-kind:[^"]*"|'symbol-kind:[^']*'|\(symbol-kind:[^()]*\))\s*\)$/, ')');

/**
 * A line cut into Markdown links (`[text](url)`, brackets and parentheses balanced, as Markdown reads them) and the
 * text between them.
 */
export function outsideLinks(line: string): { text: string; link: boolean }[] {
  const parts: { text: string; link: boolean }[] = [];
  let from = 0;
  // A code span (a run of backticks to the next run as long) holds no brackets: Markdown reads it as code.
  const codeEnd = (start: number) => {
    let run = start;
    while (line[run] === '`') run++;
    const ticks = line.slice(start, run);
    for (let i = run; i < line.length; ) {
      if (line[i] !== '`') {
        i++;
        continue;
      }
      let end = i;
      while (line[end] === '`') end++;
      if (end - i === ticks.length) return end - 1;
      i = end;
    }
    return run - 1;
  };
  const close = (start: number, open: string, shut: string) => {
    let depth = 0;
    for (let i = start; i < line.length; i++) {
      if (line[i] === '\\') i++;
      else if (line[i] === '`') i = codeEnd(i);
      else if (line[i] === open) depth++;
      else if (line[i] === shut && --depth === 0) return i;
    }
    return -1;
  };
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') {
      i++;
      continue;
    }
    if (line[i] === '`') {
      i = codeEnd(i);
      continue;
    }
    if (line[i] !== '[') continue;
    const text = close(i, '[', ']');
    if (text < 0 || line[text + 1] !== '(') continue;
    const target = close(text + 1, '(', ')');
    if (target < 0) continue;
    if (i > from) parts.push({ text: line.slice(from, i), link: false });
    parts.push({ text: line.slice(i, target + 1), link: true });
    from = target + 1;
    i = target;
  }
  if (from < line.length || !parts.length) parts.push({ text: line.slice(from), link: false });
  return parts;
}

/** Names a hunk may link at most: a generated file's hunk could name thousands. */
export const MAX_SYMBOLS_PER_HUNK = 400;

/** A scope as the snapshot keeps it: its crumbs, or "top level". */
function snapshotScope(scope: HunkScope | undefined, parsed: boolean): SnapshotScope | undefined {
  if (!scope) return parsed ? { topLevel: true } : undefined;
  if (!scope.chain.length) return undefined;
  return {
    ...(scope.provisional ? { provisional: true } : {}),
    // Clipped to what the validator keeps, as it will read them (hidden characters as markers): never fails an export.
    crumbs: scope.chain.slice(-MAX_CRUMBS).map(({ definition }) => ({
      kind: definition.kind,
      name: clip(definition.name, CRUMB_TEXT_MAX),
      crumb: clip(definition.crumb, CRUMB_TEXT_MAX),
      ...(definition.crumbKeyword && !scope.provisional ? { keyword: clip(definition.crumbKeyword, CRUMB_KEYWORD_MAX) } : {}),
    })),
  };
}
export const MAX_CRUMBS = 12;
const clip = (text: string, limit: number) => {
  const shown = showHiddenCharacters(text);
  return shown.length > limit ? `${shown.slice(0, limit - 1)}…` : shown;
};

/**
 * Each shown hunk's breadcrumb, as the tab's diff works it out (components/useDiffFileModel.tsx): with the file's
 * definitions, `hunkScopes`, and a hunk outside every definition is at the top level; without them, the patch's hunk
 * headers (`provisionalScopes`). The parts are the shown hunks with no lines revealed: the export reveals none.
 */
export function snapshotScopes(
  hunks: GapHunk[],
  patch: string | undefined,
  definitions?: { after?: readonly SyntaxDefinition[]; before?: readonly SyntaxDefinition[]; afterLines?: number },
  status?: string
): (SnapshotScope | undefined)[] {
  // With the file's length, the gaps end where the file does, as the tab's do once it has the after side.
  const keysOf = (parts: GapPart[]) => parts.flatMap((part) => (part.kind === 'hunk' ? [part.key] : []));
  // An added file has no old side and a deleted file no new one: the tab reads the side it has as the whole file
  // (components/useDiffFileModel.tsx `fileDefinitions`), so a deleted file's hunks are named by its old definitions, and
  // such a file is one block with no gaps.
  const whole = status === 'added' || status === 'deleted';
  const sides = definitions && { ...outlineDefinitions(definitions, status), afterLines: definitions.afterLines };
  const gaps = sides?.after ? diffGaps(hunks, sides.afterLines, { partial: true }) : undefined;
  const exact = gaps ?? (sides?.after && whole ? [] : undefined);
  if (sides?.after && exact) {
    // Without gaps, the hunks as they are, as the tab takes them (components/useDiffFileModel.tsx `parts`).
    const parts: GapPart[] = gaps ? revealedParts(hunks, gaps, {}) : hunks.map((hunk, index) => ({ kind: 'hunk', key: `h${index}`, hunk }));
    const keys = keysOf(parts);
    if (keys.length === hunks.length) {
      const scopes = hunkScopes(parts, exact, sides, shownLines(parts).after);
      return keys.map((key) => snapshotScope(scopes.get(key), true));
    }
  }
  // No definitions, or gaps that do not fit them: the patch's hunk headers, as the tab shows them until it parses.
  const parts = revealedParts(hunks, diffGaps(hunks, undefined, { partial: true }) ?? [], {});
  const keys = keysOf(parts);
  if (keys.length !== hunks.length) return hunks.map(() => undefined);
  const scopes = provisionalScopes(parts, patch);
  return keys.map((key) => snapshotScope(scopes.get(key), false));
}

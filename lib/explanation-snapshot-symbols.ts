import type { GapHunk } from './diff-gaps';
import { diffGaps, revealedParts, shownLines } from './diff-gaps';
import { hunkScopes, provisionalScopes, type HunkScope } from './hunk-scopes';
import { resolvableIn } from './diff-symbol-jump';
import { explanationDiffPlace, explanationSection } from './symbol-link-sections';
import type { SymbolLinkTarget, SymbolResolver } from './symbol-links';
import type { SyntaxDefinition } from './syntax-scope';
import type { ReviewGuide, Slide } from './types';
import { sourceForPath } from './workbench';
import type { SnapshotScope, SnapshotSymbol } from './explanation-snapshot';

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

/** The reader's fragment for a line of a section's code: `R` for a new-side line, `L` for an old one. */
export function snapshotLineHref(section: number, path: string, side: 'after' | 'before', line: number): string {
  return `#s=${section}&line=${side === 'after' ? 'R' : 'L'}${line}&path=${encodeURIComponent(path)}`;
}

/** `#s=2&line=R12&path=…` read back; undefined for anything else. */
export function parseSnapshotLine(line: string | undefined, path: string | undefined): { side: 'after' | 'before'; line: number; path: string } | undefined {
  const match = /^([RL])(\d{1,7})$/.exec(line ?? '');
  if (!match || !path) return undefined;
  return { side: match[1] === 'R' ? 'after' : 'before', line: Number(match[2]), path };
}

/** A blob link to a symbol's lines on GitHub, the only links out a symbol may have. */
export const GITHUB_BLOB = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/blob\/[0-9a-f]{7,64}\/[^?#\s]+#L\d+(?:-L\d+)?$/;
/** An in-page symbol target. */
export const SNAPSHOT_LINE = /^#s=\d{1,3}&line=[RL]\d{1,7}&path=[^&#\s]{1,2000}$/;

export interface SnapshotLinker {
  /** Where a symbol goes in the export: its section's line, else its lines on GitHub; undefined when neither. */
  href(target: SymbolLinkTarget): string | undefined;
  /** The ⌘-click names of each row of a file block's shown hunks, with their targets. */
  hunkSymbols(filePath: string, hunks: readonly GapHunk[]): (SnapshotSymbol[] | undefined)[];
  /** Markdown with each inline code span that names a changed symbol as a link to it (components/SymbolLink.tsx). */
  prose(markdown: string): string;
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
    const path = target.path.split('/').map(encodeURIComponent).join('/');
    const lines = target.end > target.start ? `L${target.start}-L${target.end}` : `L${target.start}`;
    return `https://github.com/${repo}/blob/${sha}/${path}#${lines}`;
  };
  const resolved = new Map<string, string | undefined>();
  const link = (target: SymbolLinkTarget) => {
    const key = `${target.url}\u0000${target.key}\u0000${target.id}\u0000${target.side}`;
    if (!resolved.has(key)) resolved.set(key, href(target));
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
            if (target) symbols.push({ line, side, start: span.start, end: span.end, target });
          }
          if (row.type !== '+') oldLine++;
          if (row.type !== '-') newLine++;
        }
        return symbols.length ? symbols.slice(0, MAX_SYMBOLS_PER_HUNK) : undefined;
      });
    },
    prose(markdown) {
      if (!resolver) return markdown;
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
          return line
            .split(/(\[[^\]]*\]\([^)]*\))/)
            .map((part, i) =>
              i % 2
                ? part
                : part.replace(/(?<!`)`([^`\n]+)`(?!`)/g, (span, text: string) => {
                    const target = resolver.resolve(text);
                    const to = target && link(target);
                    return to ? `[${span}](${to})` : span;
                  })
            )
            .join('');
        })
        .join('\n');
    },
  };
}

/** Names a hunk may link at most: a generated file's hunk could name thousands. */
export const MAX_SYMBOLS_PER_HUNK = 400;

/** A scope as the snapshot keeps it: its crumbs, or "top level". */
function snapshotScope(scope: HunkScope | undefined, parsed: boolean): SnapshotScope | undefined {
  if (!scope) return parsed ? { topLevel: true } : undefined;
  if (!scope.chain.length) return undefined;
  return {
    ...(scope.provisional ? { provisional: true } : {}),
    crumbs: scope.chain.slice(-MAX_CRUMBS).map(({ definition }) => ({
      kind: definition.kind,
      name: definition.name,
      crumb: definition.crumb,
      ...(definition.crumbKeyword && !scope.provisional ? { keyword: definition.crumbKeyword } : {}),
    })),
  };
}
export const MAX_CRUMBS = 12;

/**
 * Each shown hunk's breadcrumb, as the tab's diff works it out (components/useDiffFileModel.tsx): with the file's
 * definitions, `hunkScopes`, and a hunk outside every definition is at the top level; without them, the patch's hunk
 * headers (`provisionalScopes`). The parts are the shown hunks with no lines revealed: the export reveals none.
 */
export function snapshotScopes(
  hunks: GapHunk[],
  patch: string | undefined,
  definitions?: { after?: readonly SyntaxDefinition[]; before?: readonly SyntaxDefinition[] }
): (SnapshotScope | undefined)[] {
  const gaps = diffGaps(hunks, undefined, { partial: true }) ?? [];
  const parts = revealedParts(hunks, gaps, {});
  const keys = parts.flatMap((part) => (part.kind === 'hunk' ? [part.key] : []));
  if (keys.length !== hunks.length) return hunks.map(() => undefined);
  if (definitions?.after) {
    const scopes = hunkScopes(parts, gaps, definitions, shownLines(parts).after);
    return keys.map((key) => snapshotScope(scopes.get(key), true));
  }
  const scopes = provisionalScopes(parts, patch);
  return keys.map((key) => snapshotScope(scopes.get(key), false));
}

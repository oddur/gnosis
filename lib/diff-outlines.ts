import type { FileOutline, OutlineSide } from './tree-symbol-paths';
import type { SyntaxDefinition } from './syntax-scope';

/**
 * Each file's outline (every definition, and the text they came from) as the diff that shows it parsed it
 * (components/useDiffFileModel.tsx): Changes and the Explanation draw files the same way, so whichever view shows a
 * file fills this, and a name in a diff (lib/diff-symbol-jump.ts) reads what its own file defines and binds from here,
 * the same whichever tab was opened first. Nothing is read or parsed for it. Kept per PR, path and head; the newest
 * stay.
 */

const outlines = new Map<string, FileOutline & { url: string }>();
const listeners = new Set<() => void>();
const KEPT = 1_000;
let version = 0;

/**
 * A worktree's head stays the same through edits: its file's content hash (`blobSha`, the listing's) is part of the key
 * there, so an outline of older bytes (an outdated explanation's) is never read for newer ones.
 */
const keyOf = (url: string, path: string, headSha: string, content?: string) => `${url}\u0000${path}\u0000${headSha}\u0000${content ?? ''}`;

/** The same side object while its definitions and text are the same: bindings are cached per side object. */
function sameSide(previous: OutlineSide | undefined, definitions: readonly SyntaxDefinition[] | undefined, text: string | undefined): OutlineSide | undefined {
  if (!definitions || text === undefined) return undefined;
  if (previous?.definitions === definitions && previous.text === text) return previous;
  return { definitions, text };
}

/** A diff parsed its file: what each side defines, from its whole text. */
export function publishDiffOutline(
  url: string,
  path: string,
  headSha: string,
  sides: { after?: readonly SyntaxDefinition[]; afterText?: string; before?: readonly SyntaxDefinition[]; beforeText?: string },
  content?: string
) {
  const key = keyOf(url, path, headSha, content);
  const previous = outlines.get(key);
  const after = sameSide(previous?.after, sides.after, sides.afterText) ?? previous?.after;
  const before = sameSide(previous?.before, sides.before, sides.beforeText) ?? previous?.before;
  if (!after && !before) return;
  if (previous && previous.after === after && previous.before === before) return;
  outlines.delete(key);
  outlines.set(key, { url, after, before });
  for (const old of outlines.keys()) {
    if (outlines.size <= KEPT) break;
    outlines.delete(old);
  }
  version++;
  for (const listener of [...listeners]) listener();
}

/** The outline a diff published for this file at this head, if one did. */
export const diffOutline = (url: string, path: string, headSha: string, content?: string): FileOutline | undefined =>
  outlines.get(keyOf(url, path, headSha, content));

/**
 * These PRs (every PR, when undefined) left the inspection caches: their outlines, which hold whole-file text, go too
 * (lib/use-symbol-link-changes.ts registers this).
 */
export function forgetDiffOutlines(urls: ReadonlySet<string> | undefined) {
  for (const [key, outline] of outlines) if (!urls || urls.has(outline.url)) outlines.delete(key);
}
/** The PRs whose outlines are held here, for the idle sweep. */
export const diffOutlineUrls = () => new Set([...outlines.values()].map((outline) => outline.url));

/** Bumps whenever an outline lands: a diff's names are looked at again. */
export const diffOutlinesVersion = () => version;

export function subscribeDiffOutlines(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

import type { GapReveals } from './diff-gaps';
import type { ShownScope } from './show-scope';

/**
 * What the reader opened in a file's diff, by `revealKey` (its revision, and a topic's hunks): kept for the session,
 * newest last, though the diff unmounts as it scrolls away or the Conflicts view switches Compare with (#486). Quiet
 * changes opened, moved code shown undimmed, gaps revealed, signatures pinned, the show-scope plan and the scopes
 * collapsed back. A mount starts from it once; after that each mount builds on its own state, and only writes here.
 */
export interface KeptDiff {
  noise?: ReadonlySet<string>;
  /** The file's Hidden list showed its moved code: the lines a move kept stop dimming. */
  moves?: boolean;
  reveals?: GapReveals;
  pins?: readonly (readonly [number, number])[];
  adopted?: readonly ShownScope[];
  /** What a focused section's adopted plan was made from (lib/show-scope.ts `scopePlanSignature`). */
  adoptedSignature?: string;
  collapsed?: ReadonlySet<string>;
}
const kept = new Map<string, KeptDiff>();
const KEPT_FILES = 500;
const listeners = new Set<() => void>();
let revision = 0;

/** What the reader opened in the diff under `key`, or undefined. */
export const keptDiff = (key: string): KeptDiff | undefined => kept.get(key);

/** Keeps `change` under `key` as the newest entry, dropping the oldest past KEPT_FILES. */
export function keepDiff(key: string, change: KeptDiff) {
  const value = { ...kept.get(key), ...change };
  kept.delete(key);
  kept.set(key, value);
  for (const old of kept.keys()) {
    if (kept.size <= KEPT_FILES) break;
    kept.delete(old);
  }
  // Opened noise and moves change what a file hides: the PR's lines to read count again (lib/use-reading-load.ts).
  if ('noise' in change || 'moves' in change) {
    revision++;
    for (const listener of listeners) listener();
  }
}

/** Opens quiet blocks of the diff under `key`, by `blockKey`: every view of it, and the PR's Hidden list, read it. */
export function showNoiseBlocks(key: string, blocks: readonly string[]) {
  const shown = kept.get(key)?.noise;
  if (blocks.every((block) => shown?.has(block))) return;
  keepDiff(key, { noise: new Set([...(shown ?? []), ...blocks]) });
}

/** Tells `listener` when the reader opens noise or moved code anywhere; the return stops it. */
export function onKeptNoise(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const keptNoiseRevision = () => revision;

/** Tests only: nothing kept. */
export function resetKeptDiffs() {
  kept.clear();
  revision++;
}

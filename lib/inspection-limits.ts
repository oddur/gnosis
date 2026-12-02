import type { PrChangeFile, PrChanges } from './pr-changes';
import { patchDefinitions, type PatchDefinition } from './patch-symbols';
import { syntaxLanguage } from './syntax-scope';
import { treeSymbolLanguage } from './tree-symbols';

export const GITHUB_PR_FILE_LIMIT = 3000;
export const INVENTORY_MEMORY_BYTES = 32 * 1024 * 1024;
export const INVENTORY_PATCH_BYTES = 2 * 1024 * 1024;
export const FILE_PATCH_BYTES = 128 * 1024;

/*
 * Renderer cache bounds (#355). Sizes are estimates at two bytes a character, so V8 holds about half of each for ASCII
 * text. Main keeps prepared inventories and file contents, so anything dropped here reloads over IPC, not GitHub.
 * A 2.3-hour session held 21 inventories (26.6 MB) and 128 files (12.3 MB) under the old 32 MB bounds.
 */
/** Inventories (changed files and commits) of the open PR and a few recent ones. */
export const RENDERER_INVENTORY_BYTES = 16 * 1024 * 1024;
export const RENDERER_INVENTORY_ENTRIES = 10;
/** Single-commit comparisons, as the Commits tab and its preparation read them. */
export const RENDERER_COMPARISON_BYTES = 8 * 1024 * 1024;
export const RENDERER_COMPARISON_ENTRIES = 24;
/** File contents (both sides) of opened and predicted files. */
export const RENDERER_FILE_BYTES = 16 * 1024 * 1024;
/** Parsed patch previews. */
export const RENDERER_PREVIEW_BYTES = 8 * 1024 * 1024;
export const RENDERER_PREVIEW_ENTRIES = 64;
/** Stack comparisons. */
export const RENDERER_STACK_BYTES = 8 * 1024 * 1024;
export const RENDERER_STACK_ENTRIES = 12;
/**
 * PR discussions (review threads with their diff hunks, and conversation feedback). They were held by count alone,
 * 100 of them, and a discussion with long threads can take a megabyte. The newest one always stays.
 */
export const RENDERER_DISCUSSION_BYTES = 16 * 1024 * 1024;
export const RENDERER_DISCUSSION_ENTRIES = 100;
/** Loaded explanations, as the Explanation tab and predictions read them. The newest one always stays. */
export const RENDERER_EXPLANATION_BYTES = 16 * 1024 * 1024;
export const RENDERER_EXPLANATION_ENTRIES = 12;
/** A PR not read for this long leaves the renderer's caches. */
export const RENDERER_IDLE_MS = 15 * 60 * 1000;

/**
 * What symbol links need of a patch that is about to be dropped: its changed definitions (lib/patch-symbols.ts), so the
 * index reads the same from a large PR as from a small one. It travels with the file entry, so it goes when the patch
 * would: a new revision or change is a new entry.
 */
function symbolsOf(file: PrChangeFile, patch: string): Pick<PrChangeFile, 'symbols'> {
  const path = file.status === 'deleted' ? (file.previousPath ?? file.path) : file.path;
  // Only files that can define a symbol; for those, an empty list too: it says the patch was read and defines nothing.
  if (!treeSymbolLanguage(syntaxLanguage(path))) return {};
  // Each compaction of the same file list asks again: read a patch once per change, path and headers.
  const key = `${file.changeId}\u0000${path}\u0000${file.hunkHeaders?.join('\n') ?? ''}`;
  let symbols = summaries.get(key);
  if (!symbols) {
    symbols = patchDefinitions(patch, path, file.hunkHeaders);
    summaries.set(key, symbols);
    for (const old of summaries.keys()) {
      if (summaries.size <= SUMMARIES) break;
      summaries.delete(old);
    }
  }
  return { symbols };
}
const summaries = new Map<string, PatchDefinition[]>();
const SUMMARIES = 4_000;

/** Keep paths and revision identities; large patches load as full files on demand. */
export function compactInventory(snapshot: PrChanges): PrChanges {
  let remaining = INVENTORY_PATCH_BYTES,
    deferred = false;
  // Symbol links read only a PR's own file list: a commit's or a stack's comparison needs no summary.
  const linked = !snapshot.comparison && !snapshot.stackComparison;
  const files = snapshot.files.map((file) => {
    if (!file.patch) return file;
    const bytes = file.patch.length * 2;
    if (bytes <= FILE_PATCH_BYTES && bytes <= remaining) {
      remaining -= bytes;
      return file;
    }
    deferred = true;
    return { ...file, patch: undefined, hunkHeaders: undefined, ...(linked ? symbolsOf(file, file.patch) : {}) };
  });
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- the map callback records omitted patches
  return deferred ? { ...snapshot, files, patchesDeferred: true } : snapshot;
}

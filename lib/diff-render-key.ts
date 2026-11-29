/**
 * Keys for Pierre's worker-pool render cache (@pierre/diffs 1.6.4, `FileDiffMetadata.cacheKey`).
 *
 * With a key, Pierre keeps each diff's highlighted lines in the pool's LRU cache, and a diff that mounts again with
 * the same key draws from it instead of tokenizing again. Pierre also treats two diffs with the same key as the same
 * diff (`areDiffTargetsEqual`), so a key that stays the same while the lines change would show the old code. A key
 * must therefore name everything the cached lines depend on, except what Pierre checks itself: the pool's render
 * options (theme, lineDiffType, maxLineDiffLength, tokenizeMaxLineLength, useTokenTransformer;
 * `areDiffRenderOptionsEqual`), which it compares on every hit and which clear the cache when they change.
 *
 * What is left, and goes in the key:
 * - the exact patch text that was parsed, as a digest (every row, header and line number; context lines, hidden
 *   noise and whitespace settings all change this text);
 * - the file's name, previous name and language, which pick the grammar;
 * - whether Gnosis flattens the lines (lib/diff-token-flatten.ts rewrites the cached lines in place before Pierre
 *   writes them, so a flattened cache entry must never serve a diff that keeps its token spans).
 */

/** Bump when the key's meaning changes, so no older entry can match. */
const VERSION = 'v1';

/**
 * A digest of the exact patch text: its length and a cyrb53-style hash (about 53 bits of mixing, written as 16 hex
 * digits). Not cryptographic; two different patches of the same length share a digest only by a hash collision.
 */
export function patchDigest(patch: string): string {
  let h1 = 0xdeadbeef ^ patch.length,
    h2 = 0x41c6ce57 ^ patch.length;
  for (let i = 0; i < patch.length; i++) {
    const c = patch.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return `${patch.length.toString(36)}-${hex(h1)}${hex(h2)}`;
}

export interface DiffRenderKeyInput {
  /** `patchDigest` of the exact patch text Pierre parsed into the diff. */
  digest: string;
  /** The name set on the parsed diff; Pierre picks the grammar from it. */
  name: string;
  prevName?: string;
  /** An explicit language on the diff, which overrides the name. */
  lang?: string;
  /** The diff's options set `gnosisFlatTokens` (lib/token-gradient.ts). */
  flatTokens: boolean;
  /** The diff's `overflow` option: lines are flattened only when they do not wrap. Only that matters to the key. */
  overflow: string | undefined;
  /** Pierre's `disableLineMatching` parse option, if the patch was parsed with it. */
  disableLineMatching?: boolean;
}

/** The render-cache key for one parsed diff. The same inputs always give the same key. */
export function diffRenderCacheKey(input: DiffRenderKeyInput): string {
  const identity = JSON.stringify([input.name, input.prevName ?? null, input.lang ?? null]);
  const flat = input.flatTokens && input.overflow !== 'wrap' ? 'flat' : 'spans';
  return `gnosis-diff:${VERSION}:${input.digest}:${flat}:${input.disableLineMatching ? 'raw' : 'matched'}:${identity}`;
}

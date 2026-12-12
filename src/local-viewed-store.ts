import fs from 'node:fs/promises';
import path from 'node:path';
import { blobSha } from './local-work-changes';
import type { LocalViewedEntry, LocalViewedListed } from '../lib/local-viewed';

/**
 * What the reader viewed of a worktree's files (docs/local-work.md, "Changes since you viewed"). A worktree has one
 * revision key and its content only in the Viewed alias, so the bytes the reader marked Viewed are kept here, in the
 * app's own folder, never in the user's repository:
 *
 * - `blobs/<sha>`: the text of each viewed file version, named by its Git blob SHA and checked against it, so the same
 *   bytes are kept once whatever worktree or path they were viewed at.
 * - `index.json`: each blob's size and last use, and which content key (the Viewed alias of one version of one file)
 *   was viewed as which blob, and when.
 *
 * The blobs together stay under `maxBytes`: the least recently used go first. The content entries are a few hundred
 * bytes each and are capped by count, oldest first; an entry whose blob was evicted still says the version was viewed
 * (symbol ticks carry by their prints, not by bytes), it just has no lines to compare.
 */
export const LOCAL_VIEWED_MAX_BYTES = 64 * 1024 * 1024;
/** As the worktree reader's limit for text: a larger file has no text preview to compare. */
export const LOCAL_VIEWED_MAX_BLOB = 1_000_000;
export const LOCAL_VIEWED_MAX_ENTRIES = 20_000;

interface Blob {
  size: number;
  used: number;
}
type Viewed = Omit<LocalViewedEntry, 'content'>;
/** The index in memory: Maps, so entries keep their order and leave cleanly. Saved as plain objects. */
interface Index {
  blobs: Map<string, Blob>;
  viewed: Map<string, Viewed>;
}
const SHA = /^[0-9a-f]{40}$/;
/** Bytes as the worktree reader shows them (src/local-work-changes.ts `sideFrom`): UTF-8 text, a BOM dropped. */
const textOf = (bytes: Buffer) => {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
/** A saved index, or an empty one for a missing or damaged file: what it named is then read again from scratch. */
function parseIndex(text: string): Index {
  const value = JSON.parse(text) as unknown;
  if (!record(value) || value.version !== 1 || !record(value.blobs) || !record(value.viewed)) throw new Error();
  const blobs = new Map<string, Blob>();
  for (const [sha, blob] of Object.entries(value.blobs))
    if (SHA.test(sha) && record(blob) && typeof blob.size === 'number' && typeof blob.used === 'number')
      blobs.set(sha, { size: blob.size, used: blob.used });
  const viewed = new Map<string, Viewed>();
  for (const [content, entry] of Object.entries(value.viewed))
    if (
      record(entry) &&
      typeof entry.url === 'string' &&
      typeof entry.path === 'string' &&
      typeof entry.sha === 'string' &&
      typeof entry.at === 'number'
    )
      viewed.set(content, { url: entry.url, path: entry.path, sha: entry.sha, at: entry.at });
  return { blobs, viewed };
}

export function createLocalViewedStore({
  directory,
  maxBytes = LOCAL_VIEWED_MAX_BYTES,
  maxBlob = LOCAL_VIEWED_MAX_BLOB,
  maxEntries = LOCAL_VIEWED_MAX_ENTRIES,
  now = Date.now,
  saveDelayMs = 5_000,
  schedule = (run: () => void, ms: number) => {
    const handle = setTimeout(run, ms);
    handle.unref();
    return () => clearTimeout(handle);
  },
}: {
  directory: string;
  maxBytes?: number;
  maxBlob?: number;
  maxEntries?: number;
  now?: () => number;
  /** How long a read's use waits before the index is saved: reads only reorder eviction, so they are batched. */
  saveDelayMs?: number;
  /** Runs `run` after `ms`, returning a cancel: tests pass their own to run the save when they choose. */
  schedule?: (run: () => void, ms: number) => () => void;
}) {
  let index: Promise<Index> | undefined;
  // One change at a time, so the index on disk is always one the store held.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };
  const blobFile = (sha: string) => path.join(directory, 'blobs', sha);
  /**
   * The index, read once and reconciled with the blobs on disk: a missing or damaged index, or a crash between
   * writing a blob and the index, leaves files it does not name. Those are counted back in (their name is their SHA,
   * checked when read) or deleted when not a blob; entries for blobs gone from disk leave the index.
   */
  const load = () =>
    (index ??= (async () => {
      const value = await fs
        .readFile(path.join(directory, 'index.json'), 'utf8')
        .then(parseIndex)
        .catch((): Index => ({ blobs: new Map(), viewed: new Map() }));
      const files = await fs.readdir(path.join(directory, 'blobs')).catch(() => [] as string[]);
      const onDisk = new Set<string>();
      for (const name of files) {
        // One unreadable entry never stops the rest: it is left out, and tried again next session.
        try {
          const stat = SHA.test(name) ? await fs.stat(blobFile(name)).catch(() => undefined) : undefined;
          if (!stat?.isFile() || stat.size > maxBlob) {
            await fs.rm(path.join(directory, 'blobs', name), { recursive: true, force: true });
            continue;
          }
          onDisk.add(name);
          const known = value.blobs.get(name);
          if (!known || known.size !== stat.size) value.blobs.set(name, { size: stat.size, used: known?.used ?? 0 });
        } catch {
          /* Left out of the index. */
        }
      }
      for (const sha of [...value.blobs.keys()]) if (!onDisk.has(sha)) value.blobs.delete(sha);
      return value;
    })().catch((error: unknown) => {
      // A failed load is not kept: the next call reads again.
      index = undefined;
      throw error;
    }));
  // A read's use is saved later, with whatever else changed by then.
  let timer: (() => void) | undefined;
  const saveLater = (value: Index) => {
    if (timer) return;
    timer = schedule(() => {
      timer = undefined;
      void serial(() => save(value)).catch(() => {});
    }, saveDelayMs);
  };
  /** Saves a batched index now (on quit). */
  const flush = () => {
    if (!timer) return queue.then(() => undefined);
    timer();
    timer = undefined;
    return serial(async () => save(await load())).catch(() => {});
  };
  async function save(value: Index) {
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, 'index.json');
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(
      temp,
      JSON.stringify({ version: 1, blobs: Object.fromEntries(value.blobs), viewed: Object.fromEntries(value.viewed) })
    );
    await fs.rename(temp, file);
  }
  /** Drops the least recently used blobs past the cap (never `keep`), and the oldest content entries past theirs. */
  async function trim(value: Index, keep?: string) {
    let total = [...value.blobs.values()].reduce((sum, blob) => sum + blob.size, 0);
    for (const [sha, blob] of [...value.blobs].sort((a, b) => a[1].used - b[1].used)) {
      if (total <= maxBytes) break;
      if (sha === keep) continue;
      value.blobs.delete(sha);
      total -= blob.size;
      await fs.rm(blobFile(sha), { force: true });
    }
    const over = value.viewed.size - maxEntries;
    if (over > 0)
      for (const [content] of [...value.viewed].sort((a, b) => a[1].at - b[1].at).slice(0, over))
        value.viewed.delete(content);
  }

  return {
    flush,
    /**
     * Keeps `bytes` as the version of `path` the reader viewed under `content`. They are stored, as read, only when they
     * hash to `sha` (content addressing: what is read back is exactly what was viewed), are UTF-8 text and not too
     * large; the entry is recorded either way. Returns whether the text is kept.
     */
    record(entry: LocalViewedEntry, bytes: Buffer | undefined): Promise<boolean> {
      return serial(async () => {
        if (!SHA.test(entry.sha)) return false;
        const value = await load();
        const at = now();
        // Delete first, so a version viewed again counts as the newest.
        value.viewed.delete(entry.content);
        value.viewed.set(entry.content, { url: entry.url, path: entry.path, sha: entry.sha, at });
        const known = value.blobs.get(entry.sha);
        if (known) known.used = at;
        else if (bytes) {
          if (bytes.length <= maxBlob && blobSha(bytes) === entry.sha && textOf(bytes) !== undefined) {
            await fs.mkdir(path.join(directory, 'blobs'), { recursive: true });
            await fs.writeFile(blobFile(entry.sha), bytes);
            value.blobs.set(entry.sha, { size: bytes.length, used: at });
          }
        }
        await trim(value, entry.sha);
        // Saved with the next batch: Mark all viewed records many files at once. A crash before it leaves blobs the
        // next load counts back in.
        saveLater(value);
        return value.blobs.has(entry.sha);
      });
    },
    /** The text viewed as `sha`, if it is still kept. A read counts as a use, for eviction. */
    read(sha: string): Promise<string | undefined> {
      return serial(async () => {
        if (!SHA.test(sha)) return undefined;
        const value = await load();
        const blob = value.blobs.get(sha);
        if (!blob) return undefined;
        const bytes = await fs.readFile(blobFile(sha)).catch(() => undefined);
        // Gone or altered on disk: forgotten, never shown.
        if (!bytes || blobSha(bytes) !== sha) {
          value.blobs.delete(sha);
          await fs.rm(blobFile(sha), { force: true });
          await save(value);
          return undefined;
        }
        blob.used = now();
        saveLater(value);
        return textOf(bytes);
      });
    },
    /** What the reader viewed of one worktree's files, newest first, each with whether its text is kept. */
    history(url: string): Promise<LocalViewedListed[]> {
      return serial(async () => {
        const value = await load();
        return [...value.viewed]
          .filter(([, entry]) => entry.url === url)
          .map(([content, entry]) => ({ content, ...entry, kept: value.blobs.has(entry.sha) }))
          .sort((a, b) => b.at - a.at);
      });
    },
    /** For tests and diagnostics: the blobs kept, their total size, and the entries. */
    stats(): Promise<{ blobs: number; bytes: number; entries: number }> {
      return serial(async () => {
        const value = await load();
        const sizes = [...value.blobs.values()].map((blob) => blob.size);
        return { blobs: sizes.length, bytes: sizes.reduce((a, b) => a + b, 0), entries: value.viewed.size };
      });
    },
  };
}
export type LocalViewedStore = ReturnType<typeof createLocalViewedStore>;

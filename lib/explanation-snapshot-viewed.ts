/**
 * Viewed marks in the exported reader (components/ExplanationSnapshotView.tsx): the files the reader ticked Viewed, as
 * the Explanation tab ticks them, and sections without files marked Viewed on their own. They are kept in the page's
 * localStorage and never leave it: the reader makes no request.
 *
 * Storage is unencrypted, and on file:// one origin holds every exported file opened in that browser, so nothing
 * readable is stored, for any kind of export: the key and every id are HMAC-SHA-256 values keyed by a SHA-256 digest of
 * the snapshot's own text (`viewedIds`), which an encrypted file or a shared link keeps secret until it opens. Without
 * the text, an id can't be matched to a guessed path or title. Without WebCrypto there are no such ids, and marks stay
 * in memory. Without storage (a sandboxed frame, a private window, a full quota), marks last as long as the page.
 */

/** What the marks need of a snapshot: its identity, and the sections' ids, text and files. */
export interface ViewedSnapshot {
  meta: { repo: string; prs: readonly { number: number }[]; headSha?: string; baseSha?: string; generatedAt?: string; exportedAt: string };
  overview?: { summary: string };
  sections: readonly { id: string; stableId?: string; title: string; narrative: string; files: readonly { path: string }[] }[];
}

/** The storage key's prefix: one entry per snapshot. */
export const VIEWED_KEY_PREFIX = 'gnosis.reader.viewed.v1.';
/** At most this many ids are read back: far beyond a snapshot's sections and files (SNAPSHOT_LIMITS). */
const MAX_IDS = 50_000;
/** 16 bytes of an HMAC, in base64url. */
const ID = /^[A-Za-z0-9_-]{22}$/;

/** The ids of a snapshot's marks: its storage key, each section's id, and each file's by path. */
export interface ViewedIds {
  key: string;
  /** By section, in order (section 1 first). */
  sections: string[];
  /** By file path, for every path a section shows. */
  files: ReadonlyMap<string, string>;
  /** Opaque ids that may be stored; without WebCrypto, plain ones the page keeps in memory only. */
  persistent: boolean;
}

/** Everything that identifies the snapshot, with its text: the HMAC's key is its digest. */
function snapshotMaterial(snapshot: ViewedSnapshot): string {
  const { meta } = snapshot;
  return JSON.stringify([
    meta.repo,
    meta.prs.map((pr) => pr.number),
    meta.headSha ?? '',
    meta.baseSha ?? '',
    meta.generatedAt ?? '',
    meta.exportedAt,
    snapshot.overview?.summary ?? '',
    snapshot.sections.map((section) => [section.id, section.stableId ?? '', section.title, section.narrative, section.files.map((file) => file.path)]),
  ]);
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The labels each id is the HMAC of. */
const fileLabel = (path: string) => `file\u0000${path}`;
const sectionLabel = (index: number, id: string) => `section\u0000${index}\u0000${id}`;

/**
 * The snapshot's ids, once, when the reader opens: HMAC-SHA-256 keyed by the SHA-256 digest of the snapshot's text,
 * 16 bytes each in base64url. The same snapshot gives the same ids each time it opens (as a file, decrypted, or from a
 * link); another snapshot, even of the same PR, others. Without WebCrypto, plain ids that are never stored.
 */
export async function viewedIds(snapshot: ViewedSnapshot, subtle: SubtleCrypto | null = globalThis.crypto?.subtle ?? null): Promise<ViewedIds> {
  const paths = [...new Set(snapshot.sections.flatMap((section) => section.files.map((file) => file.path)))];
  if (!subtle)
    return {
      key: '',
      sections: snapshot.sections.map((section, index) => sectionLabel(index, section.id)),
      files: new Map(paths.map((path) => [path, fileLabel(path)])),
      persistent: false,
    };
  const encoder = new TextEncoder();
  const digest = await subtle.digest('SHA-256', encoder.encode(snapshotMaterial(snapshot)));
  const key = await subtle.importKey('raw', digest, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const id = async (label: string) => base64url(new Uint8Array(await subtle.sign('HMAC', key, encoder.encode(label))).slice(0, 16));
  const [storageKey, sections, files] = await Promise.all([
    id('key'),
    Promise.all(snapshot.sections.map((section, index) => id(sectionLabel(index, section.id)))),
    Promise.all(paths.map(async (path) => [path, await id(fileLabel(path))] as const)),
  ]);
  return { key: `${VIEWED_KEY_PREFIX}${storageKey}`, sections, files: new Map(files), persistent: true };
}

/** The stored marks: ids only. */
export function serializeViewed(ids: Iterable<string>): string {
  return JSON.stringify({ v: 1, ids: [...new Set(ids)].sort() });
}

/** Marks read back from storage: only well-formed ids that this snapshot has; anything else reads as none. */
export function parseViewed(text: string | null | undefined, known: ReadonlySet<string>): Set<string> {
  if (!text) return new Set();
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== 'object' || (value as { v?: unknown }).v !== 1) return new Set();
    const ids = (value as { ids?: unknown }).ids;
    if (!Array.isArray(ids)) return new Set();
    return new Set(ids.slice(0, MAX_IDS).filter((id): id is string => typeof id === 'string' && ID.test(id) && known.has(id)));
  } catch {
    return new Set();
  }
}

/** The page's storage, as far as the marks use it. */
export interface ViewedStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Where a snapshot's marks are kept: `local` in the page's storage, or `memory` for the page's life only. */
export interface ViewedStore {
  kind: 'local' | 'memory';
  /** The stored key, for the window's `storage` event: another tab changed the marks. */
  key: string;
  /**
   * Another tab changed this snapshot's entry (`newValue`, null when it was removed or storage was cleared): the marks
   * to show. A store in memory ignores it. A removal while this page still has marks keeps them and writes them back,
   * once.
   */
  external(newValue: string | null, current: ReadonlySet<string>): Set<string>;
  load(): Set<string>;
  /**
   * Saves the marks, and gives back what is stored after it: this page's changes since it last loaded or saved, over
   * what another tab of the same snapshot stored meanwhile, so neither overwrites the other's.
   */
  save(ids: ReadonlySet<string>): Set<string>;
}

/** The last-used list of the snapshots' keys, oldest first: one origin holds every file:// export's marks. */
export const VIEWED_INDEX_KEY = `${VIEWED_KEY_PREFIX}index`;
/** How many snapshots keep their marks: the least recently used beyond it lose theirs. */
export const VIEWED_INDEX_LIMIT = 200;

function readIndex(local: ViewedStorage): string[] {
  try {
    const value = JSON.parse(local.getItem(VIEWED_INDEX_KEY) ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string' && key.startsWith(VIEWED_KEY_PREFIX) && key !== VIEWED_INDEX_KEY) : [];
  } catch {
    return [];
  }
}

/**
 * The marks' store for a snapshot. `storage` is a function, as reading `localStorage` itself throws where it is blocked
 * (a sandboxed frame without same-origin, some privacy settings). A write that fails for room evicts the least recently
 * used snapshots' marks and tries once more; a store that still can't write goes on in memory.
 */
export function openViewedStore(ids: ViewedIds, storage: () => ViewedStorage | undefined, limit = VIEWED_INDEX_LIMIT): ViewedStore {
  const known = new Set([...ids.sections, ...ids.files.values()]);
  let local: ViewedStorage | undefined;
  try {
    // Plain ids (no WebCrypto) are never stored.
    local = ids.persistent ? storage() : undefined;
    // A probe: some browsers hand out a storage that throws on every write.
    local?.setItem(`${VIEWED_KEY_PREFIX}probe`, '1');
    local?.removeItem(`${VIEWED_KEY_PREFIX}probe`);
  } catch {
    local = undefined;
  }
  const stored = () => {
    try {
      return parseViewed(local?.getItem(ids.key), known);
    } catch {
      return new Set<string>();
    }
  };
  // What this page last read or wrote: its changes are measured from it.
  let base = new Set<string>();
  // A removal by another tab is written back once.
  let rewritten = false;
  /** Writes the entry and moves its key to the index's end, evicting beyond the limit, or `evict` more for room. */
  const write = (marks: ReadonlySet<string>, evict = 0) => {
    if (!local) return;
    const index = readIndex(local).filter((key) => key !== ids.key);
    if (marks.size) index.push(ids.key);
    const drop = Math.max(index.length - limit, Math.min(evict, index.length - (marks.size ? 1 : 0)));
    for (const key of index.splice(0, Math.max(0, drop))) local.removeItem(key);
    if (marks.size) local.setItem(ids.key, serializeViewed(marks));
    else local.removeItem(ids.key);
    local.setItem(VIEWED_INDEX_KEY, JSON.stringify(index));
  };
  const store: ViewedStore = {
    kind: local ? 'local' : 'memory',
    key: ids.key,
    load: () => {
      base = stored();
      // Opened again: the snapshot is the most recently used.
      try {
        if (base.size) write(base);
      } catch {
        // Kept as it was; the next save tries again.
      }
      return new Set(base);
    },
    external: (newValue, current) => {
      if (!local) return new Set(current);
      if (newValue === null && current.size) {
        if (!rewritten) {
          rewritten = true;
          try {
            write(current);
          } catch {
            // Kept in memory: the next save tries again.
          }
        }
        base = new Set(current);
        return new Set(current);
      }
      base = parseViewed(newValue, known);
      return new Set(base);
    },
    save: (marks) => {
      const kept = new Set([...marks].filter((id) => known.has(id)));
      if (!local) {
        base = kept;
        return new Set(kept);
      }
      const merged = stored();
      for (const id of base) if (!kept.has(id)) merged.delete(id);
      for (const id of kept) if (!base.has(id)) merged.add(id);
      try {
        write(merged);
      } catch {
        // Full: the oldest quarter of the other snapshots' marks go, then one more try.
        try {
          write(merged, Math.max(1, Math.ceil(readIndex(local).length / 4)));
        } catch {
          // No room even then: this snapshot's own entry goes too, so no stale marks come back later.
          try {
            local.removeItem(ids.key);
          } catch {
            // Storage that can't remove either has nothing more to lose.
          }
          local = undefined;
          store.kind = 'memory';
        }
      }
      base = merged;
      return new Set(merged);
    },
  };
  return store;
}

/** A section's Viewed state, as the tab's Section viewed checkbox reads it (lib/section-viewed.ts `SectionViewedState`). */
export type SnapshotSectionViewed = 'all' | 'some' | 'none';

/** A section with files reads from its files' marks; one without, from its own. */
export function snapshotSectionViewed(ids: ViewedIds, marks: ReadonlySet<string>, section: number, paths: readonly string[]): SnapshotSectionViewed {
  if (!paths.length) return marks.has(ids.sections[section - 1]) ? 'all' : 'none';
  const count = new Set(paths).size;
  const seen = [...new Set(paths)].filter((path) => marks.has(ids.files.get(path) ?? '')).length;
  return seen === count ? 'all' : seen ? 'some' : 'none';
}

/** The marks after a section's checkbox changed: each of its files the same way, or the section's own mark. */
export function toggleSnapshotSection(ids: ViewedIds, marks: ReadonlySet<string>, section: number, paths: readonly string[], next: boolean): Set<string> {
  const after = new Set(marks);
  const targets = paths.length ? paths.map((path) => ids.files.get(path) ?? '') : [ids.sections[section - 1]];
  for (const id of targets) {
    if (!id) continue;
    if (next) after.add(id);
    else after.delete(id);
  }
  return after;
}

import { isWorktreeUrl } from './local-url';

/**
 * "Changes since you viewed" for Local work (docs/local-work.md). A PR keeps each pushed revision under its own key,
 * so the commit the reader viewed can be read back from GitHub. A worktree has one revision key per file whatever its
 * content (the content is in the Viewed alias, `changeContentKey`), and the bytes viewed are on disk only until the
 * next edit. So each time a worktree file's version is marked Viewed (the file, or a symbol of it), main keeps the
 * viewed text in the app's own storage by its blob SHA (src/local-viewed-store.ts), and this records which content
 * key was viewed as which blob. The Viewed store (lib/file-view-progress.ts) reads it to find a file's earlier
 * versions: for symbol carry-over, as a PR's earlier revisions, and for the purple "since you viewed" lines.
 */
export interface LocalViewedEntry {
  /** The Viewed alias of the version viewed (`changeContentKey`, or the PR's key for a shared file). */
  content: string;
  /** The worktree url and the file's path in it. */
  url: string;
  path: string;
  /** The Git blob SHA of the bytes viewed. */
  sha: string;
  /** When it was last marked Viewed. */
  at: number;
}
/** An entry as main lists it: whether its text is still kept (eviction may have dropped it). */
export type LocalViewedListed = LocalViewedEntry & { kept: boolean };
/** What main needs to keep a version: the listing it was read from, so it reads exactly those bytes. */
export interface LocalViewedSave extends Omit<LocalViewedEntry, 'at'> {
  baseSha: string;
  headSha: string;
}

/** A worktree file revision as the Viewed store registered it: what a mark on it would keep. */
interface Revision {
  url: string;
  path: string;
  baseSha: string;
  headSha: string;
  sha?: string;
}
const revisions = new Map<string, Revision>();
/** Each worktree's entries, by content key, once read from main (or recorded in this session). */
const entries = new Map<string, Map<string, LocalViewedListed>>();
const loading = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
export const onLocalViewed = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

type Api = {
  getLocalViewedHistory?: (url: string) => Promise<LocalViewedListed[]>;
  saveLocalViewed?: (entry: LocalViewedSave) => Promise<boolean>;
  readLocalViewed?: (sha: string) => Promise<string | undefined>;
};
let override: Api | undefined;
const api = (): Api | undefined =>
  override ?? (typeof window === 'undefined' ? undefined : (window as unknown as { electronAPI?: Api }).electronAPI);
/** For tests: the IPC calls, in place of the window's. */
export function setLocalViewedApi(value: Api | undefined) {
  override = value;
}
/** For tests: forgets everything this session recorded or read. */
export function resetLocalViewed() {
  revisions.clear();
  entries.clear();
  loading.clear();
}

/** Registers a worktree file revision with the blob SHA its listing pinned (none for a file it could not read). */
export function registerLocalRevision(key: string, revision: Revision) {
  if (isWorktreeUrl(revision.url)) revisions.set(key, revision);
}
export const isLocalRevision = (key: string) => revisions.has(key);

/**
 * Reads a worktree's viewed versions from main, once per session; later calls wait for the same read. A Viewed store
 * that looks before it lands finds nothing earlier, so callers await it before showing the files.
 */
export function loadLocalViewed(url: string): Promise<void> {
  if (!isWorktreeUrl(url)) return Promise.resolve();
  const known = loading.get(url);
  if (known) return known;
  const read = api()?.getLocalViewedHistory;
  const done = (read ? read(url) : Promise.resolve([]))
    .then((listed) => {
      const mine = entries.get(url) ?? new Map<string, LocalViewedListed>();
      // This session's own records are newer than what main had when it answered.
      for (const entry of listed) if (!mine.has(entry.content)) mine.set(entry.content, entry);
      entries.set(url, mine);
      notify();
    })
    .catch(() => {
      // Nothing earlier is known: no carry-over, no since-viewed lines (fail closed). Tried again next visit.
      loading.delete(url);
    });
  loading.set(url, done);
  return done;
}

/**
 * The reader marked a worktree file revision's version Viewed (its file mark, or a tick in it) under the alias
 * `content`. Recorded at once for this session, and kept by main with the viewed text.
 */
export function noteLocalViewed(key: string, content: string, at = Date.now()) {
  const revision = revisions.get(key);
  if (!revision?.sha) return;
  const mine = entries.get(revision.url) ?? new Map<string, LocalViewedListed>();
  entries.set(revision.url, mine);
  const known = mine.get(content);
  if (known && known.sha === revision.sha && at - known.at < 1_000) return;
  mine.set(content, {
    content,
    url: revision.url,
    path: revision.path,
    sha: revision.sha,
    at,
    kept: known?.kept ?? true,
  });
  void api()
    ?.saveLocalViewed?.({
      content,
      url: revision.url,
      path: revision.path,
      sha: revision.sha,
      baseSha: revision.baseSha,
      headSha: revision.headSha,
    })
    .then((kept) => {
      const entry = mine.get(content);
      if (entry && entry.kept !== kept) {
        mine.set(content, { ...entry, kept });
        notify();
      }
    })
    .catch(() => {});
}

/** The versions of one worktree file (by any of `paths`) the reader viewed, newest first. */
export function localViewedVersions(url: string, paths: readonly string[]): LocalViewedListed[] {
  const mine = entries.get(url);
  if (!mine) return [];
  return [...mine.values()].filter((entry) => paths.includes(entry.path)).sort((a, b) => b.at - a.at);
}
/** The blob SHA a revision's listing pinned, for the current side of a since-viewed comparison. */
export const localRevisionSha = (key: string) => revisions.get(key)?.sha;

/** The text viewed as `sha`, from main; undefined once evicted or unreadable. */
export function readLocalViewed(sha: string): Promise<string | undefined> {
  const read = api()?.readLocalViewed;
  return read ? read(sha) : Promise.resolve(undefined);
}

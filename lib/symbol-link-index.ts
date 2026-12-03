import type { InspectionRevision, PrChanges } from './pr-changes';
import { cachedPatchDefinitions, removedLines } from './patch-symbols';
import type { SymbolLinkSnapshot } from './symbol-link-store';
import type { SymbolLinkFile } from './symbol-links';
import { syntaxLanguage } from './syntax-scope';
import { treeSymbolLanguage } from './tree-symbols';

/**
 * What symbol links resolve against for a PR view, from its members' changed files (lib/patch-symbols.ts reads each
 * patch), wherever links show: Explanation, Summary, comments and chat as much as Changes, whichever tab was opened
 * first. Changes adds what only it knows (`published`): each file's outline once the file shows, and the tree rows of a
 * file GitHub sent no patch for. Nothing here reads a file.
 */
export interface SymbolLinkChanges {
  /** Each member's current changed files, in member order; a member whose list is not known yet is missing. */
  snapshots: readonly PrChanges[];
  /** A member's file list is not known yet. */
  missing: boolean;
  /** A stack: entries are keyed by member, as Changes keys them. */
  stack: boolean;
  /** The members' urls in order, for those keys. */
  urls: readonly string[];
}

/**
 * The members' changes lists as symbol links take them: `previous` itself while every list, the stack flag and the
 * members are the same, so a subscriber renders only when they change.
 */
export function symbolLinkChangesOf(
  previous: SymbolLinkChanges | undefined,
  members: readonly InspectionRevision[],
  stack: boolean,
  changesOf: (member: InspectionRevision) => PrChanges | undefined
): SymbolLinkChanges {
  const snapshots: PrChanges[] = [];
  let missing = false;
  for (const member of members) {
    const snapshot = changesOf(member);
    if (snapshot) snapshots.push(snapshot);
    else missing = true;
  }
  const urls = members.map((member) => member.url);
  if (
    previous &&
    previous.missing === missing &&
    previous.stack === stack &&
    previous.snapshots.length === snapshots.length &&
    previous.snapshots.every((one, index) => one === snapshots[index]) &&
    previous.urls.length === urls.length &&
    previous.urls.every((url, index) => url === urls[index])
  )
    return previous;
  return { snapshots, missing, stack, urls };
}

/** Changes' key for a file of a member: a stack's members prefix their files (components/PrChangesView.tsx `entries`). */
export function changesKey(snapshot: PrChanges, path: string, stack: boolean, index: number): string {
  if (!stack) return path;
  return `${String(index + 1).padStart(2, '0')} · ${snapshot.metadata.baseRepo?.replace('/', ' · ') ?? 'PR'} #${snapshot.url.split('/').pop()}/${path}`;
}

export function symbolLinkIndex(changes: SymbolLinkChanges, published: SymbolLinkSnapshot): SymbolLinkSnapshot {
  const known = new Map(published.files.map((file) => [`${file.url}\u0000${file.path}`, file]));
  let opaque = changes.missing || changes.snapshots.some((snapshot) => snapshot.filesTruncated);
  const blocking: { path: string; reason: string }[] = changes.missing ? [{ path: '', reason: 'A file list is not loaded yet' }] : [];
  const files = changes.snapshots.flatMap((snapshot) => {
    const index = changes.urls.indexOf(snapshot.url);
    return snapshot.files.flatMap((file): SymbolLinkFile[] => {
      const path = file.status === 'deleted' ? (file.previousPath ?? file.path) : file.path;
      if (!treeSymbolLanguage(syntaxLanguage(path))) return [];
      const key = changesKey(snapshot, file.path, changes.stack, index);
      const headSha = snapshot.metadata.headSha;
      const read = known.get(`${snapshot.url}\u0000${file.path}`);
      const outline = read?.headSha === headSha ? read.outline : undefined;
      if (file.patch !== undefined)
        return [{ key, url: snapshot.url, path: file.path, headSha, blobSha: file.blobSha, definitions: cachedPatchDefinitions(snapshot.url, `${key}\u0000${headSha}`, file.patch, path, file.hunkHeaders), removed: removedLines(file.patch), outline }];
      // A patch dropped to bound memory left what it defines.
      if (file.symbols) return [{ key, url: snapshot.url, path: file.path, headSha, blobSha: file.blobSha, definitions: file.symbols, outline }];
      // A rename with no changes defines nothing new, and a deleted file nothing the new code could mean.
      if ((!file.additions && !file.deletions) || file.status === 'deleted') return [];
      // No patch to read: its tree rows once Changes read the file, and until then names cannot be unique PR-wide.
      if (read?.nodes && read.headSha === headSha) return [{ key, url: snapshot.url, path: file.path, headSha, blobSha: file.blobSha, nodes: read.nodes, outline }];
      opaque = true;
      blocking.push({ path: file.path, reason: 'No patch, not read yet' });
      return [];
    });
  });
  return { files, complete: !opaque, paths: changes.snapshots.flatMap((snapshot) => snapshot.files.map((file) => file.path)), blocking };
}

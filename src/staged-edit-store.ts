import type { StateStorage } from './app-data-store';
import { carryEdit, readStagedEdit, STAGED_EDIT_LIMIT, type StagedEdit } from '../lib/staged-edits';

/**
 * Staged quick edits (#405, phase 6), in the app-data SQLite store beside the conflict drafts: one state per account and
 * PR, `staged-edits:<account>:<pr url>`, holding each edited file with the head commit it was made on. Nothing here
 * reaches GitHub; src/pr-commit-service.ts reads these when the confirmation commits them.
 *
 * Fail closed: a saved edit this build can't read is dropped rather than shown or committed, and another account's
 * edits are never read under this one's name.
 */
interface Saved {
  account: string;
  prUrl: string;
  edits: unknown[];
}

export function createStagedEditStore(storage: Pick<StateStorage, 'read' | 'write'>) {
  const key = (account: string, prUrl: string) => `staged-edits:${account.toLowerCase()}:${prUrl.toLowerCase()}`;
  function list(account: string, prUrl: string): StagedEdit[] {
    if (!account || !prUrl) return [];
    const saved = storage.read(key(account, prUrl)) as Partial<Saved> | null | undefined;
    if (!saved || saved.account?.toLowerCase() !== account.toLowerCase() || !Array.isArray(saved.edits)) return [];
    const edits: StagedEdit[] = [];
    for (const value of saved.edits) {
      const edit = readStagedEdit(value);
      if (edit && !edits.some((e) => e.path === edit.path)) edits.push(edit);
    }
    return edits;
  }
  function write(account: string, prUrl: string, edits: StagedEdit[]) {
    storage.write(key(account, prUrl), edits.length ? { account, prUrl, edits } : null);
  }
  return {
    list,
    /** Stages `edit`, replacing any edit of the same file. An edit equal to its file is removed instead. */
    save(account: string, prUrl: string, edit: StagedEdit): StagedEdit[] {
      if (!account) throw new Error('Connect GitHub before editing a PR.');
      const others = list(account, prUrl).filter((e) => e.path !== edit.path);
      if (edit.text === edit.base) {
        write(account, prUrl, others);
        return others;
      }
      if (others.length >= STAGED_EDIT_LIMIT)
        throw new Error(`A PR holds staged edits in at most ${STAGED_EDIT_LIMIT} files. Commit or discard some first.`);
      const next = [...others, edit];
      write(account, prUrl, next);
      return next;
    },
    /** Removes the edits of `paths`, or every edit of the PR. */
    discard(account: string, prUrl: string, paths?: readonly string[]): StagedEdit[] {
      const next = paths ? list(account, prUrl).filter((e) => !paths.includes(e.path)) : [];
      write(account, prUrl, next);
      return next;
    },
    /**
     * After a commit: removes the edits it committed, unless one was saved again since (a newer `savedAt`), which stays.
     */
    committed(account: string, prUrl: string, done: readonly Pick<StagedEdit, 'path' | 'savedAt'>[]) {
      const next = list(account, prUrl).filter((e) => !done.some((d) => d.path === e.path && d.savedAt === e.savedAt));
      write(account, prUrl, next);
      return next;
    },
    /**
     * Moves the PR's edits to `head` (lib/staged-edits.ts `carryEdit`): `readAt` is a file's text there, undefined when
     * it's gone or can't be edited. A read that throws (offline, a GitHub error) leaves the edit as it was, to be
     * checked again later. Only edits made on another head are read. An edit saved again while the reads ran keeps its
     * newer state.
     */
    async carry(
      account: string,
      prUrl: string,
      head: string,
      readAt: (path: string) => Promise<string | undefined>
    ): Promise<StagedEdit[]> {
      const before = list(account, prUrl);
      const moving = before.filter((e) => e.headSha !== head || e.stale);
      if (!moving.length) return before;
      const carried = new Map<string, StagedEdit>();
      for (const edit of moving) {
        try {
          carried.set(edit.path, carryEdit(edit, head, await readAt(edit.path)));
        } catch {
          // Not known: neither moved nor marked.
        }
      }
      const now = list(account, prUrl);
      const next = now.map((edit) => {
        const moved = carried.get(edit.path);
        const was = moving.find((e) => e.path === edit.path);
        return moved && was && was.savedAt === edit.savedAt && was.headSha === edit.headSha ? moved : edit;
      });
      if (JSON.stringify(next) !== JSON.stringify(now)) write(account, prUrl, next);
      return next;
    },
  };
}
export type StagedEditStore = ReturnType<typeof createStagedEditStore>;

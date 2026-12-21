import fs from 'node:fs';
import path from 'node:path';
import { inspectLocalClone, normalizeLocalClones, type LocalCloneEntry } from '../lib/local-clone';
import { normalizeWorktreeSetup } from '../lib/pr-worktree';

/** Clones belong to this machine, not an account, and outlive the GitHub cache. */
export function createLocalCloneStore(file: () => string) {
  const load = (): LocalCloneEntry[] => {
    try {
      return normalizeLocalClones(JSON.parse(fs.readFileSync(file(), 'utf8')));
    } catch {
      /* First use or an unreadable file. */
      return [];
    }
  };
  const save = (entries: LocalCloneEntry[]) => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file() + '.tmp', JSON.stringify(entries), { mode: 0o600 });
    fs.renameSync(file() + '.tmp', file());
    return entries;
  };
  return {
    load,
    async connect(repo: string, directory: string) {
      if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo))
        throw new Error('Choose a GitHub repository first.');
      const inspected = await inspectLocalClone(directory);
      const match = inspected.find((entry) => entry.repo.toLowerCase() === repo.toLowerCase());
      if (!match)
        throw new Error(
          `This clone has no GitHub remote for ${repo}. Choose its clone or add a matching remote in Git.`
        );
      // Linking the same folder again keeps its worktree settings; another folder starts without them.
      const previous = load().find((entry) => entry.repo.toLowerCase() === repo.toLowerCase());
      const kept = previous && path.resolve(previous.path) === path.resolve(match.path) ? normalizeWorktreeSetup(previous, (value) => path.isAbsolute(value)) : {};
      return save(normalizeLocalClones([...load(), { ...match, ...kept }]));
    },
    /** Settings › Repositories › Worktrees: the folder for new worktrees, files to copy and a setup command. */
    setWorktreeSetup(repo: string, setup: object) {
      const entries = load();
      const entry = entries.find((value) => value.repo.toLowerCase() === repo.toLowerCase());
      if (!entry) throw new Error('Link a local clone first.');
      delete entry.worktreeFolder;
      delete entry.setupFiles;
      delete entry.setupCommand;
      Object.assign(entry, normalizeWorktreeSetup(setup, (value) => path.isAbsolute(value)));
      return save(entries);
    },
    /** Resolve conflicts' type check with this clone's compiler (#445 item 24). Only a linked clone can opt in. */
    setTypeCheck(repo: string, on: boolean) {
      const entries = load();
      const entry = entries.find((value) => value.repo.toLowerCase() === repo.toLowerCase());
      if (!entry) throw new Error('Link a local clone first.');
      if (on) entry.typeCheck = true;
      else delete entry.typeCheck;
      return save(entries);
    },
    disconnect(repo: string) {
      return save(load().filter((entry) => entry.repo.toLowerCase() !== repo.toLowerCase()));
    },
  };
}

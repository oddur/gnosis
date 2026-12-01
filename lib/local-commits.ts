/**
 * A worktree's Commits tab (docs/local-work.md, iteration 3): the branch's commits since the base the Branch scope
 * uses, read from the local clone. Pure and renderer-safe; main reads them in src/local-work-changes.ts.
 */
import { commitViewedKey, type CommitSelection, type PrCommit } from './pr-commits';
import type { LocalBase } from './local-work-base';

/** At most this many commits list, the newest. The rest are counted ("N more"). */
export const LOCAL_COMMIT_LIMIT = 250;

export interface LocalCommitsRequest {
  repo: string;
  /** The worktree's folder. */
  path: string;
  /** The Branch scope's base: the commits listed are the ones after it. */
  base: LocalBase;
}

export interface LocalCommits {
  /** The worktree url (`worktreeUrl`). */
  url: string;
  repo: string;
  path: string;
  base: LocalBase;
  /** What the commits start after, in words, as the Branch scope's base menu says it. */
  baseLabel: string;
  /** The commit the list starts after. Absent on an unborn branch. */
  from?: string;
  head?: string;
  /** Absent for a detached HEAD. */
  branch?: string;
  /**
   * The newest commits in `from..HEAD`, in history order (oldest first), as a PR's list is. At most
   * `LOCAL_COMMIT_LIMIT`; `total` counts them all. `url` is empty: a local commit may not be on GitHub.
   */
  commits: PrCommit[];
  total: number;
  /** Files with uncommitted changes, untracked files included. */
  uncommitted: number;
  /** The working tree's state when read (`fingerprint`), to notice later changes on disk. */
  state: string;
  /** Why the requested base could not be used, and what was used instead. */
  warnings: string[];
}

/** One commit, or a consecutive range, of a worktree's list: its diff, read from Git objects only. */
export interface LocalCommitRequest {
  repo: string;
  path: string;
  /** `url` is the worktree url; `prBaseSha` and `prHeadSha` are the list's `from` and `head`. */
  selection: CommitSelection;
}

/** A full commit SHA (SHA-1 or SHA-256), the only form main accepts for a commit read. */
export const isCommitSha = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

/** A commit message's subject line and the rest, trimmed. Text, never markup. */
export function splitMessage(message: string): { title: string; body: string } {
  const [title = '', ...rest] = message.split('\n');
  return { title: title.trim(), body: rest.join('\n').trim() };
}

/** The selection for commits `firstSha` through `lastSha` of this list (the same commit for one). */
export function localCommitSelection(list: LocalCommits, firstSha: string, lastSha = firstSha): CommitSelection {
  return {
    url: list.url,
    prBaseSha: list.from ?? '',
    prHeadSha: list.head ?? '',
    firstSha,
    lastSha,
  };
}

/**
 * The commits a selection covers, oldest first. Throws when the selection belongs to another reading of the list (the
 * branch moved) or is not a consecutive range of it, so nothing shows a comparison the list does not.
 */
export function selectedLocalCommits(list: LocalCommits, selection: CommitSelection): PrCommit[] {
  if (
    selection.url !== list.url ||
    selection.prBaseSha !== (list.from ?? '') ||
    selection.prHeadSha !== (list.head ?? '')
  )
    throw new Error('Refresh the commits before choosing this comparison.');
  const first = list.commits.findIndex((commit) => commit.sha === selection.firstSha);
  const last = list.commits.findIndex((commit) => commit.sha === selection.lastSha);
  if (first < 0 || last < first) throw new Error('Choose a consecutive range of commits.');
  return list.commits.slice(first, last + 1);
}

/**
 * The Viewed mark a single commit's comparison sets when all its files are viewed, and its row reads: keyed on the
 * commit and the parent compared with ('' for a root commit), as a PR's commit is (`commitViewedKey`).
 */
export const commitSummaryKey = (url: string, selection: CommitSelection, commit: PrCommit) =>
  commitViewedKey(url, commit.sha, selection.parentSha ?? commit.parents.at(0) ?? '');

/** The selection a reader's click makes: one commit, or with an anchor the range between them in history order. */
export function rangeSelection(list: LocalCommits, sha: string, anchor?: string): CommitSelection | undefined {
  const at = list.commits.findIndex((commit) => commit.sha === sha);
  if (at < 0) return undefined;
  const from = anchor ? list.commits.findIndex((commit) => commit.sha === anchor) : -1;
  const start = from < 0 ? at : Math.min(from, at);
  const end = from < 0 ? at : Math.max(from, at);
  return localCommitSelection(list, list.commits[start].sha, list.commits[end].sha);
}

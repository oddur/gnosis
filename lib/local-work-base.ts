/**
 * The comparison a `local` subject shows (docs/local-work.md, items 3 and 4). Pure and renderer-safe.
 *
 * - Branch scope: base → working tree, untracked files that are not ignored included. The base is the PR's base when
 *   the branch has an open PR the workbench knows, else the merge base with `<remote>/<default branch>`; the reader can
 *   override it with another branch or an exact commit ("Compare commits…").
 * - Uncommitted scope: HEAD → working tree.
 */
import type { PrChanges } from './pr-changes';
import type { ReviewMember, ReviewSubject } from './workbench';
import { worktreeUrl } from './local-url';

export type LocalScope = 'branch' | 'uncommitted';
export type LocalBase =
  /** Merge base with `<remote>/<default branch>`. */
  | { kind: 'default' }
  /** The open PR's base: merge base with `<remote>/<branch>`, else with the PR's base commit when the clone has it. */
  | { kind: 'pr'; url: string; number: number; branch: string; sha?: string }
  /** Merge base with another branch, local or remote (`feature-1`, `origin/release`). */
  | { kind: 'branch'; ref: string }
  /** Exactly this commit: Compare commits…. */
  | { kind: 'commit'; sha: string; label?: string };

export interface LocalChangesRequest {
  repo: string;
  /** The worktree's folder. */
  path: string;
  scope: LocalScope;
  base: LocalBase;
}

export interface LocalChangesInfo {
  repo: string;
  path: string;
  scope: LocalScope;
  base: LocalBase;
  /** What the diff starts from, in words: "main (PR #12)", "origin/main", "HEAD", "a1b2c3d". */
  baseLabel: string;
  /** The commit the diff starts from (the empty tree for an unborn HEAD's Uncommitted scope). */
  from: string;
  head?: string;
  branch?: string;
  /** The working tree's state when this was read (`fingerprint`): another value means the changes on disk moved. */
  state: string;
  /** Files changed before the 3,000-file limit cut the list. */
  totalFiles: number;
  /** Why the requested base could not be used, and what was used instead. */
  warnings: string[];
  /** The working tree changed while it was read: the list may mix two states. Explanations refuse it. */
  moved?: true;
  /** The listed files that are untracked (not in Git yet). Explanations check these for secrets (phase 4). */
  untracked?: string[];
}
export type LocalChanges = PrChanges & { local: LocalChangesInfo };

/** What the base menu offers (main's `bases`). */
export interface LocalWorkBases {
  defaultBranch?: string;
  /** The nearest other local branch this branch sits on: "Compare against feature-1?". */
  parent?: { branch: string; ahead: number };
  /** The branch's commits since the default branch, newest first (at most 50), for Compare commits…. */
  commits: { sha: string; subject: string; date: string }[];
  mergeBase?: string;
  /** The GitHub repository the branch's upstream remote points at, for `openPrForBranch`. */
  upstreamRepo?: string;
}

/** The same file-count limit as a PR's file list (GitHub's 3,000). */
export const LOCAL_FILE_LIMIT = 3000;

type KnownPr = Pick<
  ReviewMember,
  'url' | 'number' | 'repo' | 'headRepo' | 'headBranch' | 'baseBranch' | 'baseSha' | 'state' | 'merged' | 'updatedAt'
>;

/**
 * The open PR whose head is this branch of this repository, among the PRs the workbench knows. A clone of a fork
 * matches the PR's head repository; a clone of the upstream matches its base repository. The newest wins a tie.
 */
export function openPrForBranch<T extends KnownPr>(
  known: readonly T[],
  repo: string,
  branch: string | undefined,
  /** The GitHub repository the branch's upstream remote points at (`LocalWorkBases.upstreamRepo`). */
  upstreamRepo?: string
): T | undefined {
  if (!branch) return undefined;
  const name = repo.toLowerCase();
  const upstream = upstreamRepo?.toLowerCase();
  return known
    .filter((pr) => {
      if (pr.state !== 'open' || pr.merged || pr.headBranch !== branch) return false;
      const head = (pr.headRepo as string | undefined)?.toLowerCase();
      // A PR from another repository (a stranger's fork with the same branch name) is this branch's only when the
      // branch pushes there. Without a head repository, the base repository decides.
      if (head) return head === name || head === upstream;
      return pr.repo.toLowerCase() === name;
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

/** The reader's override, else the open PR's base, else the default branch. */
export function chooseBase(pr: KnownPr | undefined, override?: LocalBase): LocalBase {
  if (override) return override;
  if (pr)
    return {
      kind: 'pr',
      url: pr.url,
      number: pr.number,
      branch: pr.baseBranch,
      ...(pr.baseSha ? { sha: pr.baseSha } : {}),
    };
  return { kind: 'default' };
}

export const sameBase = (a: LocalBase, b: LocalBase) => JSON.stringify(a) === JSON.stringify(b);

/** A base in words, for the base menu. */
export function describeBase(base: LocalBase, defaultBranch?: string): string {
  if (base.kind === 'pr') return `${base.branch} (PR #${base.number})`;
  if (base.kind === 'branch') return base.ref;
  if (base.kind === 'commit') return base.label ?? base.sha.slice(0, 7);
  return defaultBranch ?? 'default branch';
}

/**
 * A branch or remote-tracking name Git accepts (`git check-ref-format` rules), and that no Git command can read as an
 * option: no leading '-', no '..', '@{', control characters, spaces or `~^:?*[\\`, no component starting with '.' or
 * ending with '.lock', no empty component, and not '@' alone.
 */
export function validRefName(text: unknown): text is string {
  if (typeof text !== 'string' || !text || text.length > 255 || text === '@') return false;
  if (text.startsWith('-') || text.startsWith('/') || text.endsWith('/') || text.endsWith('.')) return false;
  if (text.includes('..') || text.includes('@{') || text.includes('//')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(text)) return false;
  return text.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}

/** Validates a base from the renderer: refs Git could mistake for options or ranges are refused. */
export function validBase(value: unknown): LocalBase | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const base = value as Partial<Record<string, unknown>>;
  const ref = validRefName;
  if (base.kind === 'default') return { kind: 'default' };
  if (base.kind === 'branch' && ref(base.ref)) return { kind: 'branch', ref: base.ref };
  if (base.kind === 'commit' && typeof base.sha === 'string' && /^[a-f\d]{7,40}$/i.test(base.sha))
    return {
      kind: 'commit',
      sha: base.sha,
      ...(typeof base.label === 'string' ? { label: base.label.slice(0, 200) } : {}),
    };
  if (base.kind === 'pr' && ref(base.branch) && typeof base.url === 'string' && typeof base.number === 'number')
    return {
      kind: 'pr',
      url: base.url,
      number: base.number,
      branch: base.branch,
      ...(typeof base.sha === 'string' && /^[a-f\d]{40}$/i.test(base.sha) ? { sha: base.sha } : {}),
    };
  return undefined;
}

/** The `local` review subject for one worktree. Its one member stands for the working tree; it never enters the queue. */
export function localSubject(changes: LocalChanges): ReviewSubject {
  const url = worktreeUrl(changes.local.path);
  const member: ReviewMember = {
    ...changes.metadata,
    url,
    number: 0,
    repo: changes.local.repo,
    headRepo: changes.local.repo,
    baseRepo: changes.local.repo,
    role: 'author',
  };
  return {
    id: url,
    kind: 'local',
    title: changes.metadata.title,
    members: [member],
    edges: [],
    warnings: changes.local.warnings,
  };
}

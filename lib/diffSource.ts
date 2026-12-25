import type {
  ChangedFile,
  FileMetadata,
  PrMetadata,
  ProjectClaudeContext,
  Provider,
} from './types';
import { isLocalUrl } from './local-url';

/**
 * Abstract source of diff + repo data for the review pipeline. Concrete
 * implementations back this with either the GitHub API or a local git
 * checkout. Constructed via `createDiffSource(url)`.
 */
export interface DiffSource {
  readonly kind: 'github' | 'local';
  /** Canonical URL used as history key and display label. */
  readonly key: string;
  /** Absolute path to the working directory, when one exists. Local sources
   *  expose the repo path; GitHub sources return undefined. Used to run the
   *  CLI with cwd set to the repo when tool-mode is enabled. */
  readonly cwd?: string;
  /** Local work: untracked files that look like secrets, with the reason. An explanation leaves them out by default. */
  readonly privacy?: ReadonlyMap<string, string>;
  /** Local work: files that could not be pinned when listed. Always left out (their reason is in `privacy`). */
  readonly unreadable?: ReadonlySet<string>;

  getMetadata(): Promise<PrMetadata>;
  assertCurrent?(): Promise<void>;
  getDiff(changedFiles?: ChangedFile[]): Promise<string>;
  getChangedFiles(): Promise<ChangedFile[]>;
  getFileContent(path: string, ref: 'base' | 'head', signal?: AbortSignal): Promise<string | null>;
  getFileMetadata(changedFiles: ChangedFile[], signal?: AbortSignal): Promise<FileMetadata[]>;
  getNeighborFiles(
    paths: string[],
    contents: Record<string, string>,
    ref: 'base' | 'head',
    smartImportsProvider?: Provider,
  ): Promise<Record<string, string>>;
  /**
   * The repository's guidelines and Claude Code conventions for the changed paths. A PR reads them at its merge base,
   * never its head; local work reads the working tree as it is.
   */
  getProjectClaudeContext(opts?: { unfiltered?: boolean; changedPaths?: readonly string[] }): Promise<ProjectClaudeContext | null>;

  /** Optional pre-flight check for non-fatal issues (e.g. dirty working tree
   *  on a local source). Returned strings are surfaced as review-phase
   *  warnings; an empty array means everything is clean. */
  checkRuntimeWarnings?(): Promise<string[]>;
}

/**
 * Dispatch on URL prefix: `local:/abs/path#base..head` → local git source,
 * anything else → GitHub source.
 */
export async function createDiffSource(
  url: string,
  opts: { token?: string | null; metadata?: PrMetadata } = {},
): Promise<DiffSource> {
  if (isLocalUrl(url)) {
    const { LocalGitDiffSource } = await import('./localGit');
    return new LocalGitDiffSource(url);
  }
  const { GitHubDiffSource } = await import('./github');
  return new GitHubDiffSource(url, opts.token ?? null, undefined, opts.metadata);
}

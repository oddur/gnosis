import fs from 'node:fs/promises';
import path from 'node:path';
import type { DiffSource } from '../lib/diffSource';
import { probeClaudeContext } from '../lib/claude-context';
import { extractRelativeImports, makeFsClaudeIO } from '../lib/localGit';
import { privacyReason, secretNameReason } from '../lib/local-explanation';
import { UNREADABLE_REASON } from '../lib/explanation-options';
import { EMPTY_TREE } from '../lib/local-clone';
import type { LocalChanges } from '../lib/local-work-base';
import type { PrFileContents, PrFileRequest } from '../lib/pr-changes';
import type { ChangedFile, FileMetadata, PrMetadata, ProjectClaudeContext, Provider } from '../lib/types';

/**
 * A worktree's Branch scope as the explanation pipeline's source (docs/local-work.md, item 6). It serves exactly the
 * inventory the Explain dialog listed (`LocalChanges`): the same files, patches and pinned contents. A file whose bytes
 * changed on disk since fails the read, as Changes does.
 *
 * Privacy (item 7): `privacy` names the untracked files that look like secrets. `withhold` takes the ones the
 * explanation leaves out; their patches are not in the diff and their contents are never read, not even as context.
 */
export interface WorktreeSourceDeps {
  /** Reads a listed file's two sides, pinned to the inventory (`createLocalWorkChanges().file`). */
  file: (request: PrFileRequest) => Promise<PrFileContents>;
  /** Reads a file at a commit, for files the comparison does not list. Null when it is not there. */
  show: (cwd: string, commit: string, file: string) => Promise<string | null>;
  /** Whether an untracked file is empty, for the privacy check. */
  isEmpty?: (file: string) => Promise<boolean>;
}

export class WorktreeDiffSource implements DiffSource {
  readonly kind = 'local' as const;
  readonly key: string;
  readonly cwd: string;
  /** Untracked files that look like secrets, with the reason. */
  readonly privacy: ReadonlyMap<string, string>;
  /** Files the inventory could not pin (no content hash): never read, and always left out. */
  readonly unreadable: ReadonlySet<string>;
  private withheld: Set<string>;
  private readonly listed: Map<string, LocalChanges['files'][number]>;

  private constructor(
    readonly changes: LocalChanges,
    private readonly deps: WorktreeSourceDeps,
    privacy: Map<string, string>
  ) {
    this.key = changes.url;
    this.cwd = changes.local.path;
    this.privacy = privacy;
    this.unreadable = new Set(
      changes.files.filter((file) => file.status !== 'deleted' && !file.blobSha).map((file) => file.path)
    );
    for (const file of this.unreadable) privacy.set(file, UNREADABLE_REASON);
    this.listed = new Map(changes.files.map((file) => [file.path, file]));
    this.withheld = new Set(this.unreadable);
  }

  static async create(changes: LocalChanges, deps: WorktreeSourceDeps): Promise<WorktreeDiffSource> {
    const isEmpty =
      deps.isEmpty ??
      ((file: string) =>
        fs.lstat(path.join(changes.local.path, file)).then(
          (stat) => stat.isFile() && stat.size === 0,
          () => false
        ));
    const privacy = new Map<string, string>();
    // Every file, tracked or not: new files by name and content, other files by the lines they add.
    for (const file of changes.files) {
      const reason = privacyReason({
        path: file.path,
        status: file.status,
        patch: file.patch,
        empty: file.status === 'added' && file.patch === undefined ? await isEmpty(file.path) : false,
      });
      if (reason) privacy.set(file.path, reason);
    }
    return new WorktreeDiffSource(changes, deps, privacy);
  }

  /** The files this explanation leaves out for privacy. Their contents are never read. */
  withhold(paths: Iterable<string>) {
    this.withheld = new Set([...paths, ...this.unreadable]);
  }
  private refused(file: string) {
    return this.withheld.has(file) || (!this.listed.has(file) && !!secretNameReason(file));
  }

  getMetadata(): Promise<PrMetadata> {
    const { branch, baseLabel } = this.changes.local;
    return Promise.resolve({
      ...this.changes.metadata,
      description: `Local work${branch ? ` on ${branch}` : ''}, compared with ${baseLabel}. Uncommitted and untracked changes are included. Not pushed.`,
    });
  }

  getChangedFiles(): Promise<ChangedFile[]> {
    return Promise.resolve(
      this.changes.files.map((file) => ({
        filename: file.path,
        ...(file.previousPath ? { previous_filename: file.previousPath } : {}),
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        ...(file.patch !== undefined && !this.withheld.has(file.path) ? { patch: file.patch } : {}),
      }))
    );
  }

  /** The inventory's patches as one unified diff, in Git's format. Withheld files are not in it. */
  getDiff(): Promise<string> {
    return Promise.resolve(worktreeDiff(this.changes, this.withheld));
  }

  async getFileContent(file: string, ref: 'base' | 'head'): Promise<string | null> {
    if (this.refused(file)) return null;
    const { from, path: cwd } = this.changes.local;
    const entry = this.listed.get(file) ?? [...this.listed.values()].find((item) => item.previousPath === file);
    // A path the comparison does not list is the same at the base and in the working tree.
    if (!entry) return from === EMPTY_TREE ? null : this.deps.show(cwd, from, file);
    // The old path of a rename exists only at the base.
    if (entry.path !== file && ref === 'head') return null;
    if (ref === 'base' ? entry.status === 'added' : entry.status === 'deleted') return null;
    const contents = await this.deps.file({
      url: this.changes.url,
      baseSha: this.changes.metadata.baseSha,
      headSha: this.changes.metadata.headSha,
      path: entry.path,
      // Pinned to this inventory, the one the privacy check read: never bytes a later read listed.
      ...(entry.blobSha ? { expectedBlobSha: entry.blobSha } : {}),
      ...(ref === 'head' ? { afterOnly: true } : {}),
    });
    const side = ref === 'base' ? contents.before : contents.after;
    return side.kind === 'text' ? side.content : null;
  }

  getFileMetadata(changedFiles: ChangedFile[]): Promise<FileMetadata[]> {
    return Promise.resolve(
      changedFiles.map((file) => ({
        filename: file.filename,
        previousFilename: file.previous_filename,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
      }))
    );
  }

  async getNeighborFiles(
    paths: string[],
    contents: Record<string, string>,
    ref: 'base' | 'head',
    smartImportsProvider?: Provider
  ): Promise<Record<string, string>> {
    const neighbors = new Set<string>();
    if (smartImportsProvider) {
      const { extractImportsWithLLM } = await import('../lib/github');
      for (const file of await extractImportsWithLLM(contents, paths, smartImportsProvider))
        if (!paths.includes(file)) neighbors.add(file);
    } else {
      for (const file of paths)
        for (const imported of extractRelativeImports(contents[file] ?? '', file))
          if (!paths.includes(imported)) neighbors.add(imported);
    }
    const result: Record<string, string> = {};
    const extensions = smartImportsProvider
      ? ['']
      : ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js'];
    await Promise.all(
      [...neighbors].slice(0, 30).map(async (base) => {
        for (const extension of extensions) {
          const content = await this.getFileContent(base + extension, ref).catch(() => null);
          if (content !== null) {
            result[base + extension] = content;
            return;
          }
        }
      })
    );
    return result;
  }

  /** Local work: the guidelines as they are in the working tree, uncommitted edits included. */
  getProjectClaudeContext(opts?: { unfiltered?: boolean; changedPaths?: readonly string[] }): Promise<ProjectClaudeContext | null> {
    return probeClaudeContext(makeFsClaudeIO(this.cwd), opts);
  }

  checkRuntimeWarnings(): Promise<string[]> {
    return Promise.resolve(this.changes.local.warnings);
  }
}

/** Git's unified diff of the inventory, without the withheld files and files that have no patch (binary, large). */
export function worktreeDiff(changes: Pick<LocalChanges, 'files'>, withheld: ReadonlySet<string> = new Set()): string {
  const parts: string[] = [];
  for (const file of changes.files) {
    if (file.patch === undefined || withheld.has(file.path)) continue;
    const before = file.previousPath ?? file.path;
    parts.push(`diff --git a/${before} b/${file.path}`);
    if (file.status === 'renamed' && file.previousPath) {
      parts.push(`rename from ${file.previousPath}`, `rename to ${file.path}`);
    }
    parts.push(file.status === 'added' ? '--- /dev/null' : `--- a/${before}`);
    parts.push(file.status === 'deleted' ? '+++ /dev/null' : `+++ b/${file.path}`);
    parts.push(file.patch.replace(/\n$/, ''));
  }
  return parts.length ? parts.join('\n') + '\n' : '';
}

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Octokit } from '@octokit/rest';
import { readGitHubFile } from './github-file-content';
import { localClones } from '../lib/local-clone';
import { isWorktreeUrl, worktreePath } from '../lib/local-url';
import { parseLocalUrl } from '../lib/localGit';
import type { SchemaReportRequest } from '../lib/schema-diff';
import type { SchemaSources } from './schema-diff-service';
import type { FolderListingEntry } from '../lib/schema-report';

/**
 * Where the schema diff reads a PR's migrations (src/schema-diff-service.ts): a linked local clone first, else GitHub
 * through the app's shared file store (src/github-file-content.ts, cached by blob SHA), or the repository of a local
 * review. Only folder listings and file reads at the request's revisions.
 */
const run = promisify(execFile);
const git = async (cwd: string, args: string[]) =>
  (await run('git', ['-C', cwd, ...args], { maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' })).stdout as Buffer;
const MAX_FILE_BYTES = 2_000_000;
const text = (bytes: Buffer | null | undefined) => (bytes && bytes.length <= MAX_FILE_BYTES ? bytes.toString('utf8') : null);
const lsTree = (output: Buffer, folder: string): FolderListingEntry[] =>
  output
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .flatMap((line) => {
      // `<mode> blob <sha> <size>\t<name>` with --long.
      const tab = line.indexOf('\t');
      const [, type, sha, size] = line.slice(0, tab).trim().split(/\s+/);
      const name = line.slice(tab + 1);
      return type === 'blob' ? [{ path: folder ? `${folder}/${name}` : name, sha, ...(Number(size) >= 0 ? { size: Number(size) } : {}) }] : [];
    });

function localSources(request: SchemaReportRequest): SchemaSources {
  const worktree = isWorktreeUrl(request.url);
  const dir = worktree ? worktreePath(request.url) : parseLocalUrl(request.url).repoPath;
  const show = (ref: string, file: string) => git(dir, ['cat-file', 'blob', `${ref}:${file}`]).then(text, () => null);
  return {
    key: `${dir}@${request.baseSha}`,
    list: (folder) => git(dir, ['ls-tree', '-z', '--long', `${request.baseSha}:${folder}`]).then((out) => lsTree(out, folder), () => undefined),
    readBase: (file) => show(request.baseSha, file),
    // A worktree's head is its working tree: the file as it is on disk.
    readHead: (file) =>
      worktree
        ? fs.readFile(path.join(dir, file)).then(text, () => show(request.headSha, file))
        : show(request.headSha, file),
  };
}

function gitHubSources(request: SchemaReportRequest, client: Octokit): SchemaSources {
  const fromUrl = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(request.url)?.[1];
  const baseRepo = request.baseRepo ?? fromUrl ?? '';
  const headRepo = request.headRepo ?? baseRepo;
  const read = async (repo: string, ref: string, file: string, sha?: string) => {
    const local = await localClones.read(repo, (clone) => clone.blob(ref, file));
    if (local !== undefined) return text(local);
    const [owner, name] = repo.split('/');
    try {
      return text(await readGitHubFile(client, { owner, repo: name, path: file, ref, ...(sha ? { blobSha: sha } : {}) }));
    } catch (error) {
      if ((error as { status?: number }).status === 404) return null;
      throw error;
    }
  };
  // Folders by the git trees API at the base SHA: one tree per folder level, never recursive, cached per request.
  const [owner, repo] = baseRepo.split('/');
  const trees = new Map<string, Promise<{ entries: { path: string; type: string; sha: string; size?: number }[]; truncated: boolean } | undefined>>();
  const tree = (dir: string): Promise<{ entries: { path: string; type: string; sha: string; size?: number }[]; truncated: boolean } | undefined> => {
    let found = trees.get(dir);
    if (!found) {
      found = (async () => {
        const parentDir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
        const sha = dir ? (await tree(parentDir))?.entries.find((entry) => entry.type === 'tree' && entry.path === dir.slice(dir.lastIndexOf('/') + 1))?.sha : request.baseSha;
        if (!sha) return undefined;
        try {
          const { data } = await client.request('GET /repos/{owner}/{repo}/git/trees/{tree_sha}', { owner, repo, tree_sha: sha });
          return { entries: data.tree.map((entry) => ({ path: entry.path, type: entry.type, sha: entry.sha, ...(entry.size !== undefined ? { size: entry.size } : {}) })), truncated: data.truncated };
        } catch (error) {
          if ((error as { status?: number }).status === 404) return undefined;
          throw error;
        }
      })();
      trees.set(dir, found);
    }
    return found;
  };
  const listTree = async (folder: string) => {
    const found = await tree(folder);
    if (!found) return undefined;
    const files = found.entries
      .filter((entry) => entry.type === 'blob')
      .map((entry) => ({ path: folder ? `${folder}/${entry.path}` : entry.path, sha: entry.sha, ...(entry.size !== undefined ? { size: entry.size } : {}) }));
    return Object.assign(files, { truncated: found.truncated });
  };
  return {
    key: `${baseRepo}@${request.baseSha}`,
    list: async (folder) => {
      const local = await localClones.read(baseRepo, (clone) => clone.listDirectory(request.baseSha, folder, 'file'));
      if (local !== undefined) return local.length ? local.map((file) => ({ path: file.replace(/^\//, '') })) : undefined;
      return listTree(folder);
    },
    readBase: (file, sha) => read(baseRepo, request.baseSha, file, sha),
    readHead: (file) => read(headRepo, request.headSha, file),
  };
}

export function schemaSourcesFor(request: SchemaReportRequest, client: () => Octokit): SchemaSources {
  return request.url.startsWith('local:') ? localSources(request) : gitHubSources(request, client());
}

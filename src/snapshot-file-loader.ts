import { fileClassifications } from './file-classification-service';
import { createGitHubWork, joinGitHubWork, type GitHubWork } from '../lib/github-scheduler';
import { createHash } from 'node:crypto';
import { preparedFileKey } from '../lib/prepared-pr';
import type { Octokit } from '@octokit/rest';
import { parsePrUrl } from '../lib/github';
import { githubCacheFor } from '../lib/github-client';
import { isCacheRecord } from '../lib/github-cache';
import { parseLfsPointer } from '../lib/git-lfs';
import { lfsResources } from './git-lfs-service';
import { localClones } from '../lib/local-clone';
import { imageMimeType } from '../lib/review-images';
import { readGitHubFile } from './github-file-content';
import type { PrChanges, PrChangeFile, PrFileRequest, PrFileContents, PrFileSide } from '../lib/pr-changes';
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const FULL_SHA = /^[a-f\d]{40}$/i;
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
/**
 * Whether `bytes` can be the after side of `patch`: every line the patch numbers on the new side matches that line.
 * Guards bytes found by an abbreviated blob SHA, which another cached blob could share.
 */
// Approach from quarterdeck crates/diff/src/hunk_context.rs, `is_patch_of` (used with permission).
export function matchesPatch(bytes: Buffer, patch: string): boolean {
  const lines = bytes.toString('utf8').split('\n');
  const patchLines = patch.split('\n');
  if (patchLines.at(-1) === '') patchLines.pop();
  let line = 0;
  for (const row of patchLines) {
    const header = HUNK.exec(row);
    if (header) line = Number(header[1]);
    else if (row.startsWith('-') || row.startsWith('\\')) continue;
    else if (!line || lines[line++ - 1] !== row.slice(1)) return false;
  }
  return line > 0;
}
export function createSnapshotFileLoader(lfs = lfsResources, clones = localClones) {
  const pending = new WeakMap<Octokit, Map<string, GitHubWork<PrFileContents>>>();
  return async (
    client: Octokit,
    req: PrFileRequest,
    snapshot: PrChanges,
    file: PrChangeFile,
    beforeRequest?: () => void
  ): Promise<PrFileContents> => {
    const identity = {
      url: req.url,
      path: req.path,
      downloadLfs: !!req.downloadLfs,
      baseSha: req.baseSha,
      headSha: req.headSha,
      ...(req.comparison ? { scope: 'commit' } : {}),
      ...(req.stackComparison ? { scope: 'stack', stackComparison: req.stackComparison } : {}),
      ...(req.afterOnly ? { afterOnly: true } : {}),
    };
    const key = hash(identity);
    let work = pending.get(client);
    if (!work) {
      work = new Map();
      pending.set(client, work);
    }
    const existing = work.get(key);
    if (existing) return joinGitHubWork(existing);
    const job = createGitHubWork(() =>
      (async () => {
        const cache = githubCacheFor(client),
          version = cache?.version();
        const key = preparedFileKey(req);
        const savedValue = await cache?.getPrepared(key,
          (v): v is PrFileContents => isCacheRecord(v) && isCacheRecord(v.before) && isCacheRecord(v.after));
        const saved = savedValue ? { value: savedValue } : undefined;
        if (saved && (!req.downloadLfs || ![saved.value.before, saved.value.after].some((s) => s.kind === 'lfs')))
          { void fileClassifications.observe(client,snapshot,file,saved.value).catch(() => {}); return saved.value; }
        const lfsSides = new Set<boolean>();
        // Set when the before side fails: the after side then skips an LFS download nobody will see.
        let beforeFailed = false;
        async function side(before: boolean): Promise<PrFileSide> {
          if ((before && file.status === 'added') || (!before && file.status === 'deleted')) return { kind: 'absent' };
          const path = before ? (file.previousPath ?? file.path) : file.path;
          const repoName =
            (before ? snapshot.metadata.baseRepo : snapshot.metadata.headRepo) ??
            `${parsePrUrl(req.url).owner}/${parsePrUrl(req.url).repo}`;
          const [owner, repo] = repoName.split('/');
          const ref = before ? snapshot.comparisonBase : snapshot.metadata.headSha;
          const savedSide = before ? saved?.value.before : saved?.value.after;
          if (savedSide && savedSide.kind !== 'lfs') return savedSide;
          let bytes: Buffer | undefined;
          let pointer = savedSide?.pointer;
          if (!pointer) {
            // Forks too: the base repository can fetch a PR's head commits by SHA.
            const { owner: baseOwner, repo: baseRepo } = parsePrUrl(req.url);
            bytes = (await clones.read(`${baseOwner}/${baseRepo}`, (clone) => clone.blob(ref, path))) ?? undefined;
          }
          if (!pointer && !bytes) {
            // The after side's blob SHA survives pushes that leave the file alone. An abbreviated one (from a whole
            // diff) is trusted only when the bytes it finds match the patch.
            const blob = before ? undefined : file.blobSha;
            const full = blob && FULL_SHA.test(blob);
            const patch = file.patch;
            bytes = await readGitHubFile(
              client,
              {
                owner,
                repo,
                path,
                ref,
                ...(full ? { blobSha: blob } : blob && patch ? { blobSha: blob, verify: (b: Buffer) => matchesPatch(b, patch) } : {}),
              },
              beforeRequest
            );
          }
          if (!pointer && bytes) pointer = parseLfsPointer(bytes.toString('utf8'));
          if (pointer) {
            if (!before && beforeFailed) return { kind: 'lfs', pointer };
            lfsSides.add(before);
            const resource = await lfs.remote(client, repoName, pointer, req.downloadLfs === true);
            if (!resource) return { kind: 'lfs', pointer };
            bytes = resource;
          }
          if (!bytes) throw new Error('This resource could not be read. Retry the download.');
          const mime = imageMimeType(path);
          if (bytes.length > (pointer ? 8 * 1024 * 1024 : mime ? 8_000_000 : 1_000_000))
            throw new Error('This file is too large to preview. Open it on GitHub.');
          if (mime) return { kind: 'image', dataUrl: `data:${mime};base64,${bytes.toString('base64')}` };
          if (bytes.includes(0)) throw new Error('This binary file has no text preview. Open it on GitHub.');
          try {
            return { kind: 'text', content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
          } catch {
            throw new Error('This file is not UTF-8 text. Open it on GitHub.');
          }
        }
        // Context gaps need only the after side: one read, none when its blob is cached (#299, #297). Both sides stay
        // the prepared entry's job, so this result is not saved under its key.
        if (req.afterOnly) return { before: { kind: 'absent' as const }, after: await side(false) };
        // The two sides are separate reads, so they run together. A before-side failure fails the file at once, and is
        // the error reported even when the after side also fails, as when the sides were read in turn.
        // - A rename whose after side names a full blob SHA waits for the before side: unchanged content is then one
        //   read, answered for the after side from the blob cache.
        // - Each side calls `beforeRequest` (main's prefetch guard) just before its own request, so both sides of a
        //   prefetch pass the guard together, before any reader can join them.
        // - An after-side read still in flight when the file fails is shared: a retry joins it in `readGitHubFile`.
        const sameBlobPossible =
          !!file.previousPath && file.previousPath !== file.path && !!file.blobSha && FULL_SHA.test(file.blobSha);
        const beforeRead = side(true),
          afterRead = sameBlobPossible ? beforeRead.then(() => side(false)) : side(false);
        void afterRead.catch(() => {});
        let before: PrFileSide;
        try {
          before = await beforeRead;
        } catch (error) {
          beforeFailed = true;
          throw error;
        }
        const after = await afterRead;
        const result = { before, after, ...(lfsSides.size ? { lfs: true } : {}) };
        if (cache?.version() === version) {
          const current = cache?.get(
            key,
            (v): v is PrFileContents => isCacheRecord(v) && isCacheRecord(v.before) && isCacheRecord(v.after)
          )?.value;
          if (
            current?.lfs &&
            ![current.before, current.after].some((s) => s.kind === 'lfs') &&
            [result.before, result.after].some((s) => s.kind === 'lfs')
          )
            return current;
          cache?.set(key, result);
        }
        void fileClassifications.observe(client,snapshot,file,result).catch(() => {});
        return result;
      })().finally(() => work.delete(key))
    );
    work.set(key, job);
    return job.promise;
  };
}

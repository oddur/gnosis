import type { Octokit } from '@octokit/rest';
import type { PrChanges, PrChangeFile, PrFileContents } from '../lib/pr-changes';
import { buildOutput, classificationKey, fileSource, generatedHeader, minifiedText, pathFileKinds, type FileKinds } from '../lib/file-kinds';
import { categoryAttributes, generatedAttribute, type AttributeFile } from '../lib/git-attributes';
import { githubCacheFor } from '../lib/github-client';
import { withGitHubPriority } from '../lib/github-scheduler';
import { readBlobs } from '../lib/github-graphql-batch';
interface RecordValue {
  version: 1;
  kinds: Record<string, FileKinds>;
  headers: Record<string, boolean>;
  declared: Record<string, boolean>;
  complete?: boolean;
}
const valid = (v: unknown): v is RecordValue =>
  !!v &&
  typeof v === 'object' &&
  (v as Partial<RecordValue>).version === 1 &&
  !!(v as Partial<RecordValue>).kinds &&
  !!(v as Partial<RecordValue>).headers &&
  !!(v as Partial<RecordValue>).declared;
const attributePaths = (path: string) => [
  '.gitattributes',
  ...path
    .split('/')
    .slice(0, -1)
    .map((_, i, all) => all.slice(0, i + 1).join('/') + '/.gitattributes'),
];
/** Revision-pinned evidence; one background batch at a time, sharing the authenticated API scheduler. */
export function createFileClassificationService(
  notify: (key: string, kinds: Record<string, FileKinds>) => void = () => {}
) {
  const clients = new WeakMap<
    Octokit,
    {
      records: Map<string, Promise<RecordValue>>;
      jobs: Map<string, () => Promise<void>>;
      running: boolean;
      retry: Map<string, number>;
    }
  >();
  function state(client: Octokit) {
    let s = clients.get(client);
    if (!s) {
      s = { records: new Map(), jobs: new Map(), running: false, retry: new Map() };
      clients.set(client, s);
    }
    return s;
  }
  // v2: .gitattributes read from the base branch, and minified files (lib/noise-safety.ts). v3: vendored and
  // documentation attributes, committed builds, and the wider detection list (lib/file-kinds.ts).
  const storageKey = (s: PrChanges) => 'file-kinds:v3:' + classificationKey(s);
  async function record(client: Octokit, snapshot: PrChanges) {
    const s = state(client),
      key = storageKey(snapshot);
    let value = s.records.get(key);
    if (!value) {
      // Classification fills this record in place; the cached value is frozen and shared.
      value = (async () => {
        const saved = await githubCacheFor(client)?.getPrepared(key, valid);
        return saved ? structuredClone(saved) : {
          version: 1 as const,
          kinds: {},
          headers: {},
          declared: {},
        };
      })();
      s.records.set(key, value);
      while (s.records.size > 150) {
        const oldest = s.records.keys().next().value;
        if (oldest === undefined) break;
        s.records.delete(oldest);
      }
    }
    return value;
  }
  function save(client: Octokit, snapshot: PrChanges, value: RecordValue, version: number | undefined) {
    const cache = githubCacheFor(client);
    if (cache?.version() !== version) return;
    cache?.set(storageKey(snapshot), value);
    notify(classificationKey(snapshot), value.kinds);
  }
  async function attributes(client: Octokit, repoName: string, ref: string, paths: string[]): Promise<AttributeFile[]> {
    const cache = githubCacheFor(client),
      version = cache?.version();
    const found: AttributeFile[] = [];
    const missing: string[] = [];
    for (const path of paths) {
      const known = await cache?.getPrepared(
        `attributes:v1:${repoName}:${ref}:${path}`,
        (v): v is { text: string } => !!v && typeof v === 'object' && typeof (v as { text?: unknown }).text === 'string'
      );
      if (known) found.push({ path, text: known.text });
      else missing.push(path);
    }
    const [owner, repo] = repoName.split('/');
    const answers = await readBlobs(client, missing.map((path) => ({ owner, repo, ref, path })));
    for (const [j, path] of missing.entries()) {
      const answer = answers[j];
      if (answer.kind === 'other' && answer.reason === 'failed') throw Error('Repository attributes are unavailable');
      // Git ignores a symlinked .gitattributes; a missing one declares nothing.
      if (answer.kind === 'other' && answer.reason !== 'symlink') throw Error('Repository attributes are too large to inspect');
      const text = answer.kind === 'text' ? answer.text : '';
      found.push({ path, text });
      if (cache?.version() === version) cache?.set(`attributes:v1:${repoName}:${ref}:${path}`, { text });
    }
    return found;
  }
  async function drain(client: Octokit) {
    const s = state(client);
    if (s.running) return;
    s.running = true;
    try {
      while (s.jobs.size) {
        const next = s.jobs.entries().next().value;
        if (!next) break;
        const [key, job] = next;
        s.jobs.delete(key);
        try {
          await withGitHubPriority('background', job);
        } catch {
          s.retry.set(key, Date.now() + 60_000);
        }
      }
    } finally {
      s.running = false;
    }
  }
  function prepare(client: Octokit, snapshot: PrChanges, value: RecordValue) {
    const s = state(client),
      key = storageKey(snapshot);
    if (value.complete || s.jobs.has(key) || (s.retry.get(key) ?? 0) > Date.now()) return;
    // Mark the active job as pending too, so foreground reads do not enqueue duplicates.
    s.retry.set(key, Infinity);
    s.jobs.set(key, async () => {
      const version = githubCacheFor(client)?.version();
      const groups = new Map<string, { repo: string; ref: string; files: PrChangeFile[] }>();
      for (const file of snapshot.files) {
        // Attributes come from the base branch, never the PR's head: a PR must not mark its own files generated to set
        // them aside. A base that is not known falls back to the file's own side.
        const fallback = fileSource(snapshot, file);
        const source = snapshot.metadata.baseRepo && snapshot.comparisonBase ? { repo: snapshot.metadata.baseRepo, ref: snapshot.comparisonBase } : fallback;
        const id = JSON.stringify([source.repo, source.ref]);
        const group = groups.get(id) ?? { repo: source.repo, ref: source.ref, files: [] };
        group.files.push(file);
        groups.set(id, group);
      }
      for (const group of groups.values()) {
        const attrs = await attributes(client, group.repo, group.ref, [
          ...new Set(group.files.flatMap((f) => attributePaths(f.path))),
        ]);
        for (const file of group.files) {
          const kinds = pathFileKinds(file.path),
            declaration = generatedAttribute(file.path, attrs);
          const category = categoryAttributes(file.path, attrs);
          if (category.vendored) kinds.vendored = category.vendored;
          if (category.documentation) kinds.documentation = category.documentation;
          // `-linguist-generated` (or `=false`) is a declaration too: nothing then guesses the file generated, not its
          // name, its header or its minified text.
          if (declaration) {
            kinds.generated = declaration;
            value.declared[file.path] = true;
          } else if (value.headers[file.path]) kinds.generated = { value: true, reason: 'Generated-code header' };
          value.kinds[file.path] = kinds;
        }
      }
      value.complete = true;
      s.retry.delete(key);
      save(client, snapshot, value, version);
    });
    void drain(client);
  }
  return {
    async read(client: Octokit, snapshot: PrChanges) {
      const value = await record(client, snapshot);
      prepare(client, snapshot, value);
      return Object.fromEntries(snapshot.files.map((f) => [f.path, value.kinds[f.path] ?? pathFileKinds(f.path)]));
    },
    async observe(client: Octokit, snapshot: PrChanges, file: PrChangeFile, contents: PrFileContents) {
      const side = file.status === 'deleted' ? contents.before : contents.after;
      if (side.kind !== 'text') return;
      // The base side must carry the signal too: a PR that adds `@generated` to its own file, or adds a file that
      // says so, must not set it aside (lib/noise-safety.ts). A deleted file's side is its base.
      const base = contents.before;
      if (base.kind !== 'text') return;
      const signal = (text: string) =>
        minifiedText(text, file.path) ? 'Minified file' : generatedHeader(text) ? 'Generated-code header' : buildOutput(text, file.path) ? 'Committed build output' : undefined;
      const reason = signal(side.content);
      if (!reason || !signal(base.content)) return;
      const version = githubCacheFor(client)?.version(),
        value = await record(client, snapshot);
      if (value.headers[file.path]) return;
      value.headers[file.path] = true;
      if (!value.declared[file.path])
        value.kinds[file.path] = {
          ...pathFileKinds(file.path),
          ...(value.kinds[file.path] ?? {}),
          generated: { value: true, reason },
        };
      save(client, snapshot, value, version);
    },
  };
}
let listener: (key: string, kinds: Record<string, FileKinds>) => void = () => {};
export const fileClassifications = createFileClassificationService((key, kinds) => listener(key, kinds));
export const onClassificationUpdate = (callback: (key: string, kinds: Record<string, FileKinds>) => void) => {
  listener = callback;
};

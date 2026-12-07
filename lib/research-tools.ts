import path from 'node:path';
import {
  FILE_BYTE_LIMIT,
  LIST_ENTRY_LIMIT,
  READ_BYTE_LIMIT,
  READ_LINE_LIMIT,
  REFERENCE_FILE_LIMIT,
  REFERENCE_LIMIT,
  SEARCH_BLOB_LIMIT,
  SEARCH_LINE_CHARACTERS,
  SEARCH_MATCH_LIMIT,
  type ListEntry,
  type ListResult,
  type ReadResult,
  type ReferenceMatch,
  type ReferencesResult,
  type ResearchCodeToolName,
  type ResearchRunSpec,
  type SearchMatch,
  type SearchResult,
} from './research-tools-types';
import type { SyntaxReference } from './syntax-scope';

/**
 * The research tools that read code (search, read, list, references, tests_for): pure functions over a Git directory
 * and the PR's two commits. Git runs through `git`, so the main process adds its isolation and credentials
 * (src/research-repo.ts) and tests run plain Git against a temporary repository.
 */

export type ResearchGit = (
  args: string[],
  options?: {
    input?: string;
    allowed?: number[];
    lazyFetch?: boolean;
    maxBytes?: number;
    /** Stop after `count` stdout records ending in `separator` (`stopped`), or past `maxBytes` (`overflow`). */
    records?: { separator: number; count: number };
  }
) => Promise<{ code: number; stdout: Buffer; stderr: string; stopped?: boolean; overflow?: boolean }>;

export interface ResearchToolsDeps {
  spec: ResearchRunSpec;
  git: ResearchGit;
  /** Fetches missing file contents in one request, before a search reads them. A full clone needs none. */
  prefetch?: (oids: string[]) => Promise<void>;
  /** Tree-sitter references to `symbol` in a file; undefined when its language cannot be checked. */
  references: (path: string, text: string, symbol: string) => Promise<SyntaxReference[] | undefined>;
  /** Tests lower the caps (SEARCH_BLOB_LIMIT, REFERENCE_LIMIT). */
  limits?: { blobs?: number; references?: number };
  /** Git's version, `[major, minor]`; detected once with `git version` by default. Tests inject one. */
  gitVersion?: () => Promise<[number, number]>;
}

/** `git grep -m` (a per-file match cap) needs Git 2.38. */
const GREP_MAX_COUNT_VERSION: [number, number] = [2, 38];
let detectedVersion: Promise<[number, number]> | undefined;
/** Git's version from `git version`, read once per process; [0, 0] when it cannot be read. */
export function detectGitVersion(git: ResearchGit): Promise<[number, number]> {
  detectedVersion ??= git(['version'], { allowed: [0, 1, 128, 129] }).then(
    (result) => {
      const match = /(\d+)\.(\d+)/.exec(result.stdout.toString('utf8'));
      return match ? [Number(match[1]), Number(match[2])] : [0, 0];
    },
    () => [0, 0]
  );
  return detectedVersion;
}
const atLeast = (version: [number, number], wanted: [number, number]) =>
  version[0] > wanted[0] || (version[0] === wanted[0] && version[1] >= wanted[1]);

/** A refusal or failure the researcher reads: a revision outside the PR, a path outside the scope, a missing file. */
export class ResearchToolError extends Error {
  /** A refusal for size made before any work started: the call costs no tool use. */
  readonly uncharged: boolean;
  constructor(message: string, options: { uncharged?: boolean } = {}) {
    super(message);
    this.uncharged = options.uncharged ?? false;
  }
}

const fail = (message: string): never => {
  throw new ResearchToolError(message);
};
/** A refusal for size made before any work starts (the blob-limit check), which costs no tool use. */
const tooLarge = (message: string): never => {
  throw new ResearchToolError(message, { uncharged: true });
};
const NUL = 0;
/** Blobs per fetch, and per content read, in tests_for. */
const FETCH_BATCH = 1000;
const CONTENT_BATCH = 200;
const CONTENT_CHUNK_BYTES = 8 * 1024 * 1024;
/** Entries tests_for lists in its scope, and the test-file bytes it reads, at most. */
const TEST_LISTING_LIMIT = 200_000;
const TEST_CONTENT_BYTES = 64 * 1024 * 1024;
const NEWLINE = 10;

const SYMBOL = /^[A-Za-z_$][\w$]*$/;
/** Matches a file at most this many times, so one file cannot fill a search. */
const MATCHES_PER_FILE = 20;
/** Git output a tool reads at most. */
const OUTPUT_BYTES = 16 * 1024 * 1024;

/** Test files by the common conventions: test folders, and `.test.`/`.spec.`/`_test`/`test_`/`Tests` names. */
const TEST_PATH = [
  /(^|\/)(__tests__|tests?|specs?|e2e|testing)\//i,
  /\.(test|spec)\.[cm]?[jt]sx?$/i,
  /_test\.(go|py|rs|c|cc|cpp|rb)$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /Tests?\.(cs|java|kt|swift)$/,
  /_spec\.rb$/i,
];
export const isTestPath = (file: string) => TEST_PATH.some((pattern) => pattern.test(file));
const TEST_FOLDER = /^(__tests__|tests?|specs?|e2e|testing)$/i;

/** The PR's commit a `rev` names: its base or head SHA (or a unique prefix of 7+), or `base`/`head`. */
export function pinnedRev(spec: Pick<ResearchRunSpec, 'baseSha' | 'headSha'>, rev: unknown): string {
  if (typeof rev !== 'string') return fail('`rev` must be the PR’s base or head commit.');
  const value = rev.trim().toLowerCase();
  if (value === 'base') return spec.baseSha;
  if (value === 'head') return spec.headSha;
  if (/^[0-9a-f]{7,40}$/.test(value)) {
    const found = [...new Set([spec.baseSha, spec.headSha])].filter((sha) => sha.startsWith(value));
    if (found.length === 1) return found[0];
  }
  return fail(
    `Revision ${JSON.stringify(rev.slice(0, 64))} is not this PR’s base (${spec.baseSha}) or head (${spec.headSha}).`
  );
}

/** A repository-relative path: no leading `/`, no `..`, forward slashes, '' for the root. */
export function repoPath(value: unknown, what = 'path'): string {
  if (typeof value !== 'string' || value.includes('\0')) return fail(`\`${what}\` must be a repository path.`);
  const slashed = value.trim().replace(/\\/g, '/');
  if (slashed.startsWith('/')) return fail(`\`${what}\` must be relative to the repository root.`);
  const normal = path.posix.normalize(slashed || '.').replace(/\/+$/, '');
  if (normal === '..' || normal.startsWith('../')) return fail(`\`${what}\` must stay inside the repository.`);
  return normal === '.' ? '' : normal;
}

const within = (file: string, folder: string) => folder === '' || file === folder || file.startsWith(`${folder}/`);

/**
 * The folders the PR touches: each changed file's folder, or the file itself when it is at the root (so a root file
 * does not make the whole repository the scope). Nested folders fold into their parent.
 */
export function touchedScope(touched: readonly string[]): string[] {
  const folders = [
    ...new Set(
      touched
        .map((file) => {
          try {
            return repoPath(file);
          } catch {
            return undefined;
          }
        })
        .filter((file): file is string => !!file)
        .map((file) => (file.includes('/') ? path.posix.dirname(file) : file))
    ),
  ].sort((a, b) => a.length - b.length);
  return folders.filter((folder, index) => !folders.slice(0, index).some((outer) => within(folder, outer)));
}

const optionalInteger = (value: unknown, what: string) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return fail(`\`${what}\` must be 1 or more.`);
  return value;
};
const inputObject = (input: unknown): Record<string, unknown> =>
  input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};

const linesOf = (text: string) => {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
};

/**
 * Lines `startLine`–`endLine` of a text (from 1, inclusive), each as `<number>\t<line>`, capped at READ_LINE_LIMIT
 * lines and READ_BYTE_LIMIT bytes. `truncated` says a cap cut the range asked for.
 */
export function numberedLines(text: string, startLine: unknown, endLine: unknown, file: string) {
  const lines = linesOf(text);
  const start = optionalInteger(startLine, 'startLine') ?? 1;
  const askedEnd = optionalInteger(endLine, 'endLine');
  if (askedEnd !== undefined && askedEnd < start) fail('`endLine` must not be before `startLine`.');
  if (start > lines.length) fail(`${JSON.stringify(file)} has ${lines.length} lines.`);
  const wanted = Math.min(askedEnd ?? lines.length, lines.length);
  let end = Math.min(wanted, start + READ_LINE_LIMIT - 1);
  const out: string[] = [];
  let bytes = 0;
  for (let at = start; at <= end; at++) {
    const row = `${at}\t${lines[at - 1]}`;
    bytes += Buffer.byteLength(row) + 1;
    if (bytes > READ_BYTE_LIMIT && out.length) {
      end = at - 1;
      break;
    }
    out.push(row);
  }
  return { startLine: start, endLine: end, text: out.join('\n'), totalLines: lines.length, truncated: end < wanted };
}

export function createResearchTools(deps: ResearchToolsDeps) {
  const { spec } = deps;
  const blobLimit = deps.limits?.blobs ?? SEARCH_BLOB_LIMIT;
  const referenceLimit = deps.limits?.references ?? REFERENCE_LIMIT;
  const defaultScope = touchedScope(spec.touchedPaths);
  const git = (args: string[], options?: Parameters<ResearchGit>[1]) =>
    deps.git(args, { maxBytes: OUTPUT_BYTES, ...options });

  /** The scope of a search: asked paths inside the PR's folders, the PR's folders, or the whole repository. */
  function scopeOf(input: Record<string, unknown>, extra: string[] = []): string[] {
    if (input.wholeRepo === true) return [''];
    if (input.paths !== undefined && input.paths !== null) {
      if (!Array.isArray(input.paths) || input.paths.length === 0) return fail('`paths` must be a list of paths.');
      const asked = input.paths.map((value) => repoPath(value, 'paths'));
      const allowed = [...defaultScope, ...extra];
      for (const file of asked)
        if (!allowed.some((folder) => within(file, folder)))
          fail(
            `${JSON.stringify(file)} is outside the folders this PR touches (${allowed.join(', ')}). Pass wholeRepo to search everywhere.`
          );
      return [...new Set(asked)];
    }
    const scope = [...new Set([...defaultScope, ...extra])];
    return scope.length ? scope : [''];
  }
  const pathspec = (scope: string[]) => (scope.includes('') ? [] : ['--', ...scope]);

  /**
   * Fetches, in one request, the file contents a search of `scope` will read. The listing stops past the blob limit,
   * and a scope that large is refused before any work, so the call costs no tool use.
   */
  async function prefetch(rev: string, scope: string[]) {
    const listing = await git(['ls-tree', '-r', '-z', rev, ...pathspec(scope)], {
      records: { separator: NUL, count: blobLimit + 1 },
    });
    if (listing.stopped || listing.overflow)
      tooLarge(`This search covers more than the ${blobLimit} files a search reads. Pass narrower paths.`);
    await fetchMissing(
      listing.stdout
        .toString('utf8')
        .split('\0')
        .map((entry) => /^\d+ blob ([0-9a-f]{40,64})\t/.exec(entry)?.[1])
        .filter((oid): oid is string => !!oid)
    );
  }
  /** Fetches the blobs a partial clone lacks, in batches. */
  async function fetchMissing(blobs: string[]) {
    if (!deps.prefetch || !blobs.length) return;
    const unique = [...new Set(blobs)];
    for (let at = 0; at < unique.length; at += FETCH_BATCH) {
      const batch = unique.slice(at, at + FETCH_BATCH);
      const check = await git(['cat-file', '--batch-check'], { input: batch.join('\n') + '\n', lazyFetch: false });
      const missing = check.stdout
        .toString('utf8')
        .split('\n')
        .map((line) => /^([0-9a-f]{40,64}) missing$/.exec(line)?.[1])
        .filter((oid): oid is string => !!oid);
      if (missing.length) await deps.prefetch(missing);
    }
  }

  /** A file's text at a commit, or a refusal for a folder, a missing, binary or oversized file. */
  async function fileText(rev: string, file: string): Promise<string> {
    if (!file) fail('`path` must name a file.');
    const object = `${rev}:${file}`;
    const type = await git(['cat-file', '-t', object], { allowed: [0, 128] });
    if (type.code !== 0) fail(`No file ${JSON.stringify(file)} at ${rev}.`);
    const kind = type.stdout.toString('utf8').trim();
    if (kind === 'tree') fail(`${JSON.stringify(file)} is a folder at ${rev}. Use list.`);
    if (kind !== 'blob') fail(`${JSON.stringify(file)} is not a file at ${rev}.`);
    const size = Number((await git(['cat-file', '-s', object])).stdout.toString('utf8').trim());
    if (size > FILE_BYTE_LIMIT) fail(`${JSON.stringify(file)} is larger than ${FILE_BYTE_LIMIT} bytes.`);
    const data = (await git(['cat-file', 'blob', object])).stdout;
    if (data.includes(0)) fail(`${JSON.stringify(file)} is a binary file.`);
    return data.toString('utf8');
  }
  async function search(raw: unknown): Promise<SearchResult> {
    const input = inputObject(raw);
    const rev = pinnedRev(spec, input.rev);
    if (typeof input.pattern !== 'string' || !input.pattern) return fail('`pattern` must be a regular expression.');
    if (input.pattern.length > 500) fail('`pattern` is longer than 500 characters.');
    const scope = scopeOf(input);
    await prefetch(rev, scope);
    // Before Git 2.38 there is no `-m`: matches per file are capped while parsing instead.
    const maxCount = atLeast(await (deps.gitVersion ?? (() => detectGitVersion(git)))(), GREP_MAX_COUNT_VERSION);
    const result = await git(
      [
        'grep',
        '-n',
        '-I',
        '--null',
        '--no-color',
        '-E',
        ...(input.ignoreCase === true ? ['-i'] : []),
        ...(maxCount ? ['-m', String(MATCHES_PER_FILE)] : []),
        '-e',
        input.pattern,
        rev,
        ...pathspec(scope),
      ],
      { allowed: [0, 1, 128], records: { separator: NEWLINE, count: SEARCH_MATCH_LIMIT + 1 } }
    );
    if (result.overflow) fail('Too many matches; narrow the pattern or paths.');
    if (result.code === 128) fail(`Git could not search for that pattern. ${result.stderr.trim().slice(0, 300)}`);
    const matches: SearchMatch[] = [];
    const perFile = new Map<string, number>();
    let truncated = false;
    for (const line of result.stdout.toString('utf8').split('\n')) {
      if (!line) continue;
      const [object, number, ...rest] = line.split('\0');
      if (!object.startsWith(`${rev}:`) || !number) continue;
      const seen = (perFile.get(object) ?? 0) + 1;
      perFile.set(object, seen);
      if (seen > MATCHES_PER_FILE) continue;
      if (matches.length >= SEARCH_MATCH_LIMIT) {
        truncated = true;
        break;
      }
      const text = rest.join('\0');
      const at = Number(number);
      matches.push({
        repo: spec.repo,
        path: object.slice(rev.length + 1),
        rev,
        startLine: at,
        endLine: at,
        text: text.length > SEARCH_LINE_CHARACTERS ? `${text.slice(0, SEARCH_LINE_CHARACTERS)}…` : text,
      });
    }
    return { matches, scope, truncated };
  }

  async function read(raw: unknown): Promise<ReadResult> {
    const input = inputObject(raw);
    const rev = pinnedRev(spec, input.rev);
    const file = repoPath(input.path);
    const sliced = numberedLines(await fileText(rev, file), input.startLine, input.endLine, file);
    return { repo: spec.repo, path: file, rev, ...sliced };
  }

  async function list(raw: unknown): Promise<ListResult> {
    const input = inputObject(raw);
    const rev = pinnedRev(spec, input.rev);
    const dir = repoPath(input.dir ?? '', 'dir');
    if (dir) {
      const type = await git(['cat-file', '-t', `${rev}:${dir}`], { allowed: [0, 128] });
      if (type.code !== 0 || type.stdout.toString('utf8').trim() !== 'tree')
        fail(`No folder ${JSON.stringify(dir)} at ${rev}.`);
    }
    const listing = await git(['ls-tree', '-z', rev, ...(dir ? ['--', `${dir}/`] : [])], {
      records: { separator: NUL, count: LIST_ENTRY_LIMIT + 1 },
    });
    if (listing.overflow) fail(`${JSON.stringify(dir)} is too large to list; list a folder inside it.`);
    const tree = listing.stdout.toString('utf8');
    const entries: ListEntry[] = [];
    let truncated = false;
    for (const entry of tree.split('\0')) {
      const match = /^(\d+) (\w+) [0-9a-f]+\t(.+)$/s.exec(entry);
      if (!match) continue;
      if (entries.length >= LIST_ENTRY_LIMIT) {
        truncated = true;
        break;
      }
      const [, mode, kind, file] = match;
      entries.push({
        repo: spec.repo,
        path: file,
        rev,
        startLine: 0,
        endLine: 0,
        type: kind === 'tree' ? 'dir' : kind === 'commit' ? 'submodule' : mode === '120000' ? 'symlink' : 'file',
      });
    }
    return { entries, truncated };
  }

  /** Files at `rev` in `scope` that name `symbol` as a whole word, at most `limit` (`stopped` when there were more). */
  async function candidates(rev: string, symbol: string, scope: string[], limit: number) {
    await prefetch(rev, scope);
    const result = await git(['grep', '-l', '-w', '-I', '--null', '-F', '-e', symbol, rev, ...pathspec(scope)], {
      allowed: [0, 1],
      records: { separator: NUL, count: limit + 1 },
    });
    if (result.overflow) fail('Too many files name this symbol; narrow the paths.');
    const files = result.stdout
      .toString('utf8')
      .split('\0')
      .filter((object) => object.startsWith(`${rev}:`))
      .map((object) => object.slice(rev.length + 1));
    return { files, stopped: !!result.stopped };
  }

  async function referencesIn(
    rev: string,
    symbol: string,
    scope: string[],
    files: string[],
    stopped: boolean,
    note?: string
  ): Promise<ReferencesResult> {
    const references: ReferenceMatch[] = [];
    const unchecked: string[] = [];
    let truncated = stopped || files.length > REFERENCE_FILE_LIMIT;
    files: for (const file of files.slice(0, REFERENCE_FILE_LIMIT)) {
      let text: string;
      try {
        text = await fileText(rev, file);
      } catch (error) {
        if (error instanceof ResearchToolError) {
          unchecked.push(file);
          continue;
        }
        throw error;
      }
      const found = await deps.references(file, text, symbol);
      if (!found) {
        unchecked.push(file);
        continue;
      }
      const lines = linesOf(text);
      for (const { line, kind } of found) {
        if (references.length >= referenceLimit) {
          truncated = true;
          break files;
        }
        const row = lines[line - 1] ?? '';
        references.push({
          repo: spec.repo,
          path: file,
          rev,
          startLine: line,
          endLine: line,
          kind,
          text: row.length > SEARCH_LINE_CHARACTERS ? `${row.slice(0, SEARCH_LINE_CHARACTERS)}…` : row,
        });
      }
    }
    return { symbol, references, unchecked, scope, truncated, ...(note ? { note } : {}) };
  }

  const symbolOf = (value: unknown) =>
    typeof value === 'string' && SYMBOL.test(value) && value.length <= 200
      ? value
      : fail('`symbol` must be one identifier: letters, digits, `_` and `$`.');

  async function references(raw: unknown): Promise<ReferencesResult> {
    const input = inputObject(raw);
    const rev = pinnedRev(spec, input.rev);
    const symbol = symbolOf(input.symbol);
    const scope = scopeOf(input);
    const found = await candidates(rev, symbol, scope, REFERENCE_FILE_LIMIT);
    return referencesIn(rev, symbol, scope, found.files, found.stopped);
  }

  /**
   * The test files in `scope` that name `symbol` as a whole word. Test folders can be large, so the test files are
   * capped at the blob limit: their contents are fetched in batches and searched here, never one by one on demand.
   */
  async function testCandidates(rev: string, symbol: string, scope: string[]) {
    const listing = await git(['ls-tree', '-r', '-z', rev, ...pathspec(scope)], {
      records: { separator: NUL, count: TEST_LISTING_LIMIT },
    });
    // Past the byte cap the listing stops like the record cap: what was listed is searched, the last entry only if
    // it arrived whole.
    const listed = listing.overflow ? listing.stdout.subarray(0, listing.stdout.lastIndexOf(NUL) + 1) : listing.stdout;
    const tests = listed
      .toString('utf8')
      .split('\0')
      .map((entry) => /^\d+ blob ([0-9a-f]{40,64})\t(.+)$/s.exec(entry))
      .filter((match): match is RegExpExecArray => !!match && isTestPath(match[2]))
      .map((match) => ({ oid: match[1], path: match[2] }));
    const capped = tests.slice(0, blobLimit);
    const note =
      tests.length > capped.length || listing.stopped || listing.overflow
        ? `Searched the first ${capped.length} test files in scope; pass paths to search the others.`
        : undefined;
    await fetchMissing(capped.map((test) => test.oid));
    const word = new RegExp(`(^|[^\\w$])${symbol.replace(/\$/g, '\\$')}($|[^\\w$])`);
    const files: string[] = [];
    let bytes = 0;
    for (let at = 0; at < capped.length && files.length <= REFERENCE_FILE_LIMIT; at += CONTENT_BATCH) {
      const batch = capped.slice(at, at + CONTENT_BATCH);
      const sizes = (
        await git(['cat-file', '--batch-check'], {
          input: batch.map((test) => test.oid).join('\n') + '\n',
          lazyFetch: false,
        })
      ).stdout
        .toString('utf8')
        .split('\n');
      const readable = batch
        .map((test, index) => ({
          ...test,
          size: Number(/^[0-9a-f]+ blob (\d+)$/.exec(sizes[index] ?? '')?.[1] ?? Infinity),
        }))
        .filter((test) => test.size <= FILE_BYTE_LIMIT);
      // Contents in one `cat-file --batch` per few megabytes: `<oid> blob <size>\n<content>\n` each.
      for (let from = 0; from < readable.length; ) {
        let to = from;
        let chunk = 0;
        while (to < readable.length && (to === from || chunk + readable[to].size <= CONTENT_CHUNK_BYTES))
          chunk += readable[to++].size;
        const part = readable.slice(from, to);
        from = to;
        const output = (
          await git(['cat-file', '--batch'], {
            input: part.map((test) => test.oid).join('\n') + '\n',
            lazyFetch: false,
            maxBytes: chunk + part.length * 200,
          })
        ).stdout;
        let at = 0;
        for (const test of part) {
          const header = output.indexOf(NEWLINE, at);
          if (header < 0) break;
          const data = output.subarray(header + 1, header + 1 + test.size);
          at = header + 1 + test.size + 1;
          if (!data.includes(0) && word.test(data.toString('utf8'))) files.push(test.path);
        }
        bytes += chunk;
        if (bytes > TEST_CONTENT_BYTES)
          return {
            files,
            stopped: true,
            note: note ?? 'Searched part of the test files in scope; pass paths to search the others.',
          };
      }
    }
    return { files, stopped: !!note || files.length > REFERENCE_FILE_LIMIT, note };
  }

  async function testsFor(raw: unknown): Promise<ReferencesResult> {
    const input = inputObject(raw);
    const rev = pinnedRev(spec, input.rev);
    const symbol = symbolOf(input.symbol);
    // The PR's folders, and the repository's top-level test folders (a listing of folders only, uncapped).
    const root = (await git(['ls-tree', '-d', '-z', rev])).stdout.toString('utf8');
    const testFolders = root
      .split('\0')
      .map((entry) => /^\d+ tree [0-9a-f]+\t(.+)$/s.exec(entry)?.[1])
      .filter((name): name is string => !!name && TEST_FOLDER.test(name));
    const scope = scopeOf(input, testFolders);
    const found = await testCandidates(rev, symbol, scope);
    return referencesIn(rev, symbol, scope, found.files, found.stopped, found.note);
  }

  const tools = { search, read, list, references, tests_for: testsFor } satisfies Record<
    ResearchCodeToolName,
    (input: unknown) => Promise<unknown>
  >;
  return tools;
}

export type ResearchCodeTools = ReturnType<typeof createResearchTools>;

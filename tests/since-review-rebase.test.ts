import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as TreeSitter from 'web-tree-sitter';
import { createLocalClones } from '../lib/local-clone';
import { createSyntaxEngine } from '../lib/syntax-scope';
import { interdiffFileView, interdiffLines, parseInterdiffPatch, type Interdiff, type InterdiffFile } from '../lib/since-review';
import { interdiffGapHunks, quietInFold, quietSince } from '../lib/since-review-noise';
import { NO_SWITCHES, type QuietClass } from '../lib/noise-switches';
import { foldWords } from '../components/SinceReviewDiff';
import { MAX_EDIT_LENGTH, MAX_TEXT_FILES, mergeLines, mergeTexts, planRange, rangeInterdiff, reversePatch, splitLines, unifiedPatch, UnreadableText, type PatchEntry } from '../lib/since-review-rebase';
import { createSinceReviewService, rangeCovers, rebaseLabel } from '../src/since-review-service';
import { interdiffState, loadInterdiff } from '../lib/since-review-store';

/**
 * "Changes since your review" after a rebase or a merge from the base (lib/since-review-rebase.ts): the PR's own patch
 * then and now, compared on real Git repositories in a temporary folder, through the local clone and through a GitHub
 * client that answers from the same repository.
 */

const env: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Dev',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Dev',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
delete env.GIT_DIR;
delete env.GIT_WORK_TREE;
delete env.GIT_INDEX_FILE;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const URL = 'https://github.com/o/r/pull/1';
const numbered = (name: string, count = 40) => Array.from({ length: count }, (_, i) => `export const ${name}${i + 1} = ${i + 1};`);
const text = (lines: readonly string[]) => `${lines.join('\n')}\n`;
const withLine = (lines: readonly string[], line: number, value: string) => lines.map((one, i) => (i === line - 1 ? value : one));

/** A repository with `main` and a PR branch `feature`, and helpers to write, commit and move between them. */
function repository() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-rebase-'));
  const dir = path.join(root, 'work');
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'init', '-q', '-b', 'main', dir);
  git(dir, 'remote', 'add', 'origin', remote);
  const files = (entries: Record<string, readonly string[] | null>) => {
    for (const [file, lines] of Object.entries(entries)) {
      const full = path.join(dir, file);
      if (lines === null) fs.rmSync(full, { force: true });
      else {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text(lines));
      }
    }
  };
  const commit = (message: string, entries: Record<string, readonly string[] | null> = {}) => {
    files(entries);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '--allow-empty', '-m', message);
    return git(dir, 'rev-parse', 'HEAD');
  };
  const clones = createLocalClones({ interactiveFetchWaitMs: 60_000 });
  clones.configure([{ repo: 'o/r', path: dir, remote: 'origin' }]);
  return {
    dir,
    root,
    files,
    commit,
    git: (...args: string[]) => git(dir, ...args),
    clones,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
type Repo = ReturnType<typeof repository>;

/** A GitHub client that answers compares and contents from the repository, as GitHub would. */
function githubFrom(repo: Repo) {
  const sha = (ref: string) => repo.git('rev-parse', ref);
  const files = (from: string, to: string): PatchEntry[] => {
    const names = repo.git('diff', '--no-renames', '--name-status', from, to).split('\n').filter(Boolean);
    return names.map((line) => {
      const [letter, filename] = line.split('\t');
      const patch = repo.git('diff', '--no-renames', '--no-color', from, to, '--', filename).split('\n');
      const body = patch.slice(patch.findIndex((one) => one.startsWith('@@'))).join('\n');
      const counted = (sign: string) => body.split('\n').filter((one) => one.startsWith(sign) && !one.startsWith('@@')).length;
      const blob = letter === 'D' ? null : repo.git('rev-parse', `${to}:${filename}`);
      return { filename, status: letter === 'A' ? 'added' : letter === 'D' ? 'removed' : 'modified', additions: counted('+'), deletions: counted('-'), patch: body, sha: blob };
    });
  };
  const missing = () => Object.assign(new Error('Not Found'), { status: 404 });
  const exists = (ref: string) => {
    try {
      repo.git('cat-file', '-e', `${ref}^{commit}`);
      return true;
    } catch {
      return false;
    }
  };
  return {
    repos: {
      compareCommits: ({ base, head }: { base: string; head: string }) => {
        if (!exists(base) || !exists(head)) return Promise.reject(missing());
        const mergeBase = repo.git('merge-base', base, head);
        const status = sha(base) === sha(head) ? 'identical' : mergeBase === sha(base) ? 'ahead' : mergeBase === sha(head) ? 'behind' : 'diverged';
        return Promise.resolve({ data: { status, merge_base_commit: { sha: mergeBase }, files: files(mergeBase, head) } });
      },
      getCommit: ({ ref }: { ref: string }) => (exists(ref) ? Promise.resolve({ data: {} }) : Promise.reject(missing())),
      getContent: ({ path: file, ref }: { path: string; ref: string }) => {
        try {
          const content = execFileSync('git', ['cat-file', 'blob', `${ref}:${file}`], { cwd: repo.dir, env, stdio: ['ignore', 'pipe', 'ignore'] });
          return Promise.resolve({ data: { type: 'file', encoding: 'base64', size: content.length, content: content.toString('base64') } });
        } catch {
          return Promise.reject(missing());
        }
      },
    },
  };
}

const noClone = { read: () => Promise.resolve(undefined) } as never;
/** The comparison through the clone, and through GitHub alone: both must agree. */
async function both(repo: Repo, from: string, to: string, baseSha: string): Promise<Interdiff> {
  const request = { url: URL, from, to, baseSha };
  const local = await createSinceReviewService(repo.clones).read({} as never, request);
  const remote = await createSinceReviewService(noClone).read(githubFrom(repo) as never, request);
  assert.deepEqual(stripped(remote), stripped(local), 'GitHub and the clone agree');
  return local;
}
/** A comparison without what differs by source alone: hunk header contexts. */
const stripped = (value: Interdiff) =>
  value.kind === 'files'
    ? { ...value, files: value.files.map((file) => ({ ...file, patch: file.patch?.replace(/^(@@ [^@]+ @@).*$/gm, '$1') })) }
    : value;
const changedRows = (file: InterdiffFile | undefined) =>
  parseInterdiffPatch(file?.patch).flatMap((hunk) => hunk.rows.filter((row) => row.type !== ' ').map((row) => `${row.type}${row.text}`));

/** main at c0, the PR at its baseline, then main moves on with changes of its own. */
function rebaseSetup() {
  const repo = repository();
  const app = numbered('app'),
    lib = numbered('lib');
  repo.commit('c0', { 'src/app.ts': app, 'src/lib.ts': lib });
  repo.git('checkout', '-q', '-b', 'feature');
  const baseline = repo.commit('PR: raise app10', { 'src/app.ts': withLine(app, 10, 'export const app10 = 100;'), 'src/new.ts': ['export const added = 1;'] });
  repo.git('checkout', '-q', 'main');
  const upstreamApp = withLine(app, 30, 'export const app30 = 3000;');
  const main = repo.commit('main moves on', { 'src/app.ts': upstreamApp, 'src/lib.ts': withLine(lib, 5, 'export const lib5 = 500;'), 'src/upstream.ts': ['export const upstream = true;'] });
  return { repo, app, lib, baseline, main, upstreamApp };
}

void describe('since your review across a rebase', () => {
  void test('a rebase onto a moved base with no PR change gives an empty comparison', async () => {
    const { repo, baseline, main } = rebaseSetup();
    try {
      repo.git('checkout', '-q', 'feature');
      repo.git('rebase', '-q', 'main');
      const head = repo.git('rev-parse', 'HEAD');
      assert.notEqual(repo.git('merge-base', baseline, head), baseline, 'the baseline is no longer in the head’s history');
      const value = await both(repo, baseline, head, main);
      assert.equal(value.kind, 'files');
      assert.deepEqual(value.files, [], 'the base’s own changes drop out');
      assert.equal(value.rebased, 'rebase');
    } finally {
      repo.cleanup();
    }
  });

  void test('a rebase and a one-line PR change gives exactly that line', async () => {
    const { repo, app, baseline, main, upstreamApp } = rebaseSetup();
    try {
      repo.git('checkout', '-q', 'feature');
      repo.git('rebase', '-q', 'main');
      const rebasedApp = withLine(upstreamApp, 10, 'export const app10 = 100;');
      const head = repo.commit('PR: change app20', { 'src/app.ts': withLine(rebasedApp, 20, 'export const app20 = 200;') });
      const value = await both(repo, baseline, head, main);
      assert.equal(value.kind, 'files');
      assert.deepEqual(value.files.map((file) => file.path), ['src/app.ts']);
      const file = value.files[0];
      assert.deepEqual(changedRows(file), [`-${app[19]}`, '+export const app20 = 200;']);
      // In the head's lines: line 20 changed, nothing else.
      const view = interdiffFileView(file);
      assert.equal(view.lines.kind, 'lines');
      assert.deepEqual(view.lines.runs, [[20, 20]]);
      assert.equal(file.additions, 1);
      assert.equal(file.deletions, 1);
    } finally {
      repo.cleanup();
    }
  });

  void test('a rebase whose old baseline commit is gone falls back to everything changed', async () => {
    const { repo, baseline, main } = rebaseSetup();
    try {
      repo.git('checkout', '-q', 'feature');
      repo.git('rebase', '-q', 'main');
      const head = repo.git('rev-parse', 'HEAD');
      // The force-push dropped the baseline: nothing refers to it, and Git prunes it. The remote never had it either.
      repo.git('reflog', 'expire', '--expire=now', '--all');
      repo.git('gc', '-q', '--prune=now');
      assert.throws(() => repo.git('cat-file', '-e', `${baseline}^{commit}`), 'the baseline is gone');
      const request = { url: URL, from: baseline, to: head, baseSha: main };
      const value = await createSinceReviewService(repo.clones).read(githubFrom(repo) as never, request);
      assert.equal(value.kind, 'rewritten', 'every change shows, under the section badges');
    } finally {
      repo.cleanup();
    }
  });

  void test('a merge of the base into the PR with no PR change gives an empty comparison', async () => {
    const { repo, baseline, main } = rebaseSetup();
    try {
      repo.git('checkout', '-q', 'feature');
      repo.git('merge', '-q', '--no-edit', 'main');
      const head = repo.git('rev-parse', 'HEAD');
      assert.equal(repo.git('merge-base', baseline, head), baseline, 'the baseline is still in the head’s history');
      // The straight comparison holds the base's changes: three files the PR never touched since the review.
      const straight = await createSinceReviewService(repo.clones).read({} as never, { url: URL, from: baseline, to: head });
      assert.ok(straight.kind === 'files' && straight.files.length === 3, 'without the base, the merge shows');
      const value = await both(repo, baseline, head, main);
      assert.equal(value.kind === 'files' && value.rebased, 'merge');
      assert.deepEqual(value.kind === 'files' && value.files, [], 'only the merge changed: nothing since the review');
    } finally {
      repo.cleanup();
    }
  });

  void test('a conflict resolved during the rebase shows its file as changed', async () => {
    const repo = repository();
    try {
      const app = numbered('app');
      repo.commit('c0', { 'src/app.ts': app, 'src/other.ts': numbered('other') });
      repo.git('checkout', '-q', '-b', 'feature');
      const baseline = repo.commit('PR', { 'src/app.ts': withLine(app, 30, 'export const app30 = 31;'), 'src/other.ts': withLine(numbered('other'), 3, 'export const other3 = 33;') });
      repo.git('checkout', '-q', 'main');
      const main = repo.commit('main changes the same line', { 'src/app.ts': withLine(app, 30, 'export const app30 = 32;') });
      // The author rebases, and resolves the conflict by hand with a line neither side had.
      repo.git('checkout', '-q', '-b', 'rebased', main);
      const head = repo.commit('PR, rebased and resolved', {
        'src/app.ts': withLine(app, 30, 'export const app30 = Math.max(31, 32);'),
        'src/other.ts': withLine(numbered('other'), 3, 'export const other3 = 33;'),
      });
      const value = await both(repo, baseline, head, main);
      assert.equal(value.kind, 'files');
      assert.deepEqual(value.files.map((file) => file.path), ['src/app.ts'], 'the untouched PR file stays out');
      const view = interdiffFileView(value.files[0]);
      assert.equal(view.lines.kind, 'too-large', 'its lines can’t be told: every hunk of it reads as changed');
    } finally {
      repo.cleanup();
    }
  });

  void test('a merge whose replay gives up keeps the straight comparison', async () => {
    const repo = repository();
    try {
      // More files than the replay reads: the PR and the base both change each one, far apart.
      const names = Array.from({ length: MAX_TEXT_FILES + 2 }, (_, i) => `src/f${i}.ts`);
      repo.commit('c0', Object.fromEntries(names.map((name) => [name, numbered('v')])));
      repo.git('checkout', '-q', '-b', 'feature');
      const baseline = repo.commit('PR', Object.fromEntries(names.map((name) => [name, withLine(numbered('v'), 5, 'export const v5 = 50;')])));
      repo.git('checkout', '-q', 'main');
      const main = repo.commit('main', Object.fromEntries(names.map((name) => [name, withLine(numbered('v'), 35, 'export const v35 = 350;')])));
      repo.git('checkout', '-q', 'feature');
      repo.git('merge', '-q', '--no-edit', 'main');
      const head = repo.git('rev-parse', 'HEAD');
      const value = await both(repo, baseline, head, main);
      assert.equal(value.kind, 'files', 'not the rewritten fallback: the baseline is still in the head’s history');
      assert.equal(value.rebased, undefined, 'the straight comparison, as before');
      assert.equal(value.files.length, names.length, 'every file the merge changed shows');
    } finally {
      repo.cleanup();
    }
  });

  void test('a base that holds the head (a merged PR) never reads as nothing changed', async () => {
    const repo = repository();
    try {
      const app = numbered('app');
      repo.commit('c0', { 'src/app.ts': app });
      repo.git('checkout', '-q', '-b', 'feature');
      const baseline = repo.commit('PR', { 'src/app.ts': withLine(app, 10, 'export const app10 = 100;') });
      const head = repo.commit('PR, after the review', { 'src/app.ts': withLine(withLine(app, 10, 'export const app10 = 100;'), 20, 'export const app20 = 200;') });
      repo.git('checkout', '-q', 'main');
      repo.git('merge', '-q', '--no-ff', '--no-edit', 'feature');
      const merged = repo.git('rev-parse', 'HEAD');
      const value = await both(repo, baseline, head, merged);
      assert.equal(value.kind, 'files');
      assert.deepEqual(changedRows(value.files[0]), [`-${app[19]}`, '+export const app20 = 200;'], 'the push after the review shows');
    } finally {
      repo.cleanup();
    }
  });

  void test('a PR retargeted to another base, with no new push, is compared again', async () => {
    const { repo, baseline, main } = rebaseSetup();
    try {
      repo.git('checkout', '-q', 'feature');
      repo.git('rebase', '-q', 'main');
      const head = repo.git('rev-parse', 'HEAD');
      const client = githubFrom(repo);
      let compares = 0;
      const counting = { repos: { ...client.repos, compareCommits: (args: { base: string; head: string }) => (compares++, client.repos.compareCommits(args)) } };
      const service = createSinceReviewService(noClone);
      await service.read(counting as never, { url: URL, from: baseline, to: head, baseSha: main });
      const first = compares;
      await service.read(counting as never, { url: URL, from: baseline, to: head, baseSha: main });
      assert.equal(compares, first, 'the same base: cached');
      const other = repo.git('rev-parse', 'main~1');
      await service.read(counting as never, { url: URL, from: baseline, to: head, baseSha: other });
      assert.ok(compares > first, 'another base: read again');
      // The renderer keeps one comparison per base too.
      loadInterdiff(URL, baseline, head, false, main);
      assert.ok(interdiffState(URL, baseline, head, main));
      assert.equal(interdiffState(URL, baseline, head, other), undefined);
    } finally {
      repo.cleanup();
    }
  });

  void test('an amend force-pushed onto the same fork point compares lines, with no rebase note', async () => {
    const repo = repository();
    try {
      const app = numbered('app');
      const main = repo.commit('c0', { 'src/app.ts': app });
      repo.git('checkout', '-q', '-b', 'feature');
      const baseline = repo.commit('PR', { 'src/app.ts': withLine(app, 10, 'export const app10 = 100;') });
      // The author amends the commit and force-pushes: the baseline leaves the history, the fork point stays.
      repo.files({ 'src/app.ts': withLine(withLine(app, 10, 'export const app10 = 100;'), 20, 'export const app20 = 200;') });
      repo.git('add', '-A');
      repo.git('commit', '-q', '--amend', '--no-edit');
      const head = repo.git('rev-parse', 'HEAD');
      const value = await both(repo, baseline, head, main);
      assert.equal(value.kind, 'files');
      assert.equal(value.rebased, undefined, 'nothing came from the base: no note says so');
      assert.deepEqual(changedRows(value.files[0]), [`-${app[19]}`, '+export const app20 = 200;']);
    } finally {
      repo.cleanup();
    }
  });

  void test('a failed read of the PR’s patches on GitHub keeps the straight comparison, for now only', async () => {
    const { repo, baseline, main } = rebaseSetup();
    try {
      repo.git('checkout', '-q', 'feature');
      repo.git('merge', '-q', '--no-edit', 'main');
      const merged = repo.git('rev-parse', 'HEAD');
      const client = githubFrom(repo);
      let compares = 0;
      const refusing = {
        repos: {
          ...client.repos,
          compareCommits: (args: { base: string; head: string }) => {
            compares++;
            // The extra reads are refused (too large, or a secondary rate limit); the straight one answers.
            if (args.base === main) return Promise.reject(Object.assign(new Error('Forbidden'), { status: 403 }));
            return client.repos.compareCommits(args);
          },
        },
      };
      const service = createSinceReviewService(noClone);
      const request = { url: URL, from: baseline, to: merged, baseSha: main };
      const value = await service.read(refusing as never, request);
      assert.equal(value.kind, 'files', 'the merge keeps the straight comparison');
      assert.equal(value.kind === 'files' && value.files.length, 3);
      const first = compares;
      await service.read(refusing as never, request);
      assert.ok(compares > first, 'not kept for good: the next read compares again');
      // After a rebase, the same failure falls back to the badges, as the clone's would.
      repo.git('checkout', '-q', '-b', 'rebased', 'feature~1');
      repo.git('rebase', '-q', 'main');
      const rebased = repo.git('rev-parse', 'HEAD');
      assert.equal((await service.read(refusing as never, { ...request, to: rebased })).kind, 'rewritten');
    } finally {
      repo.cleanup();
    }
  });

  void test('a reformat pushed after the review folds as formatting', async () => {
    const repo = repository();
    try {
      const app = numbered('app');
      repo.commit('c0', { 'src/app.ts': app, 'src/lib.ts': numbered('lib') });
      repo.git('checkout', '-q', '-b', 'feature');
      const code = ['export function total(a: number, b: number) {', '  return a + b;', '}'];
      const baseline = repo.commit('PR', { 'src/app.ts': [...app.slice(0, 20), ...code, ...app.slice(20)] });
      repo.git('checkout', '-q', 'main');
      const main = repo.commit('main', { 'src/lib.ts': withLine(numbered('lib'), 2, 'export const lib2 = 20;') });
      repo.git('checkout', '-q', 'feature');
      repo.git('rebase', '-q', 'main');
      const reformatted = ['export function total(', '  a: number,', '  b: number,', ') {', '  return a + b;', '}'];
      const head = repo.commit('format', { 'src/app.ts': [...app.slice(0, 20), ...reformatted, ...app.slice(20)] });
      const value = await both(repo, baseline, head, main);
      assert.equal(value.kind, 'files');
      assert.deepEqual(value.files.map((file) => file.path), ['src/app.ts']);
      // The diff classifies the comparison's blocks as it does the PR diff's, from the head's text.
      const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
      const engine = createSyntaxEngine(TreeSitter, {
        runtime: async () => new Uint8Array(await fs.promises.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
        grammar: async (language) => new Uint8Array(await fs.promises.readFile(path.join(assets, `${language}.wasm`))),
        tags: (name) => fs.promises.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
      });
      const hunks = parseInterdiffPatch(value.files[0].patch);
      const { blocks } = await engine.noise('typescript', repo.git('show', `${head}:src/app.ts`) + '\n', hunks);
      assert.ok(blocks.length > 0);
      assert.deepEqual([...new Set(blocks.map((block) => block.kind))], ['formatting'], 'line breaks and a trailing comma only');
    } finally {
      repo.cleanup();
    }
  });
});

void describe('since-review replay helpers', () => {
  const lines = (value: string) => splitLines(value);
  void test('a three-way merge applies each side, and both sides’ same change once', () => {
    const base = lines('a\nb\nc\nd\ne\nf\n');
    assert.deepEqual(mergeLines(base, lines('A\nb\nc\nd\ne\nf\n'), lines('a\nb\nc\nd\ne\nF\n'))?.join(''), 'A\nb\nc\nd\ne\nF\n');
    assert.equal(mergeTexts('a\nb\nc\n', 'a\nB\nc\n', 'a\nB\nc\n'), 'a\nB\nc\n', 'the same change on both sides');
  });
  void test('changes on the same or neighbouring lines conflict', () => {
    assert.equal(mergeTexts('a\nb\nc\n', 'a\nB\nc\n', 'a\nX\nc\n'), undefined, 'the same line, two ways');
    assert.equal(mergeTexts('a\nb\nc\nd\n', 'a\nB\nc\nd\n', 'a\nb\nC\nd\n'), undefined, 'neighbouring lines: a doubt is a conflict');
    assert.equal(mergeTexts('a\nb\n', 'a\nb\nx\n', 'a\nb\ny\n'), undefined, 'two additions at one place');
  });
  void test('a line diff that gives up is a conflict, never a guess', () => {
    const base = Array.from({ length: MAX_EDIT_LENGTH }, (_, i) => `a${i}\n`);
    const ours = Array.from({ length: MAX_EDIT_LENGTH }, (_, i) => `b${i}\n`);
    assert.equal(mergeLines(base, ours, base), undefined, 'more edits than the cap: the file counts as changed in full');
  });
  void test('a missing final newline is a change of its own', () => {
    assert.equal(mergeTexts('a\nb\n', 'a\nb', 'a\nb\n'), 'a\nb');
    assert.equal(unifiedPatch('a\n', 'a'), '@@ -1,1 +1,1 @@\n-a\n+a\n\\ No newline at end of file');
  });
  void test('a unified patch is in GitHub’s shape, with the enclosing line in its header', () => {
    const before = text(['function f() {', ...Array.from({ length: 10 }, (_, i) => `  x${i}();`), '}']);
    const after = before.replace('  x6();', '  y6();');
    const patch = unifiedPatch(before, after);
    assert.ok(patch?.startsWith('@@ -5,7 +5,7 @@ function f() {\n'), patch);
    assert.equal(unifiedPatch(before, before), '');
    assert.equal(unifiedPatch('', 'a\nb\n'), '@@ -0,0 +1,2 @@\n+a\n+b');
    assert.equal(reversePatch('@@ -0,0 +1,2 @@ f\n+a\n+b'), '@@ -1,2 +0,0 @@ f\n-a\n-b');
  });
  void test('the plan answers from the patches where it can, and reads texts only where the base or both patches touched', () => {
    const entry = (filename: string, extra: Partial<PatchEntry> = {}): PatchEntry => ({ filename, status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b', sha: `${filename}-sha`, ...extra });
    const steps = planRange({
      before: [entry('both.ts', { sha: 'old' }), entry('same.ts'), entry('gone.ts'), entry('upstream-old.ts'), entry('moved.ts', { previous_filename: 'was.ts', status: 'renamed' })],
      after: [entry('both.ts', { sha: 'new' }), entry('same.ts'), entry('new.ts'), entry('upstream-old.ts'), entry('upstream-new.ts'), entry('moved.ts', { previous_filename: 'was.ts', status: 'renamed', sha: 'other' })],
      upstream: [entry('upstream-old.ts'), entry('upstream-new.ts'), entry('base-only.ts')],
    });
    assert.deepEqual(
      steps.map((step) => `${step.kind}:${step.kind === 'file' ? step.file.path : step.path}`),
      ['compare:both.ts', 'file:new.ts', 'replay:upstream-old.ts', 'file:upstream-new.ts', 'unknown:moved.ts', 'file:gone.ts'],
      'same blob: nothing; base only: nothing; a rename in both patches that differs: unclear'
    );
    const gone = steps.find((step) => step.kind === 'file' && step.file.path === 'gone.ts');
    assert.equal(gone?.kind === 'file' && gone.file.patch, '@@ -1 +1 @@\n+a\n-b', 'a file the PR no longer changes: its old change undone');
  });
  void test('an unreadable file has no line details, and a failed read fails the comparison', async () => {
    const input = { before: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 1, sha: '1' }], after: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 1, sha: '2' }], upstream: [] };
    const commits = { oldBase: 'o', newBase: 'n', baseline: 'b', head: 'h' };
    const unreadable = await rangeInterdiff(input, commits, () => Promise.reject(new UnreadableText('binary')));
    assert.deepEqual(unreadable, [{ path: 'a.ts', status: 'modified', additions: 0, deletions: 0 }]);
    const binary = await rangeInterdiff(input, commits, () => Promise.resolve('a\u0000b'));
    assert.equal(binary !== 'rewritten' && binary[0].patch, undefined, 'binary text: no lines');
    await assert.rejects(rangeInterdiff(input, commits, () => Promise.reject(new Error('rate limited'))));
  });
  void test('an empty answer is trusted only when the replay looked at every file the straight comparison has', () => {
    const entry = (filename: string): PatchEntry => ({ filename, status: 'modified', additions: 1, deletions: 1 });
    const input = { before: [entry('pr.ts')], after: [entry('pr.ts')], upstream: [entry('base.ts')] };
    assert.equal(rangeCovers(['pr.ts', 'base.ts'], input), true);
    assert.equal(rangeCovers(['pr.ts', 'elsewhere.ts'], input), false);
  });
  void test('a rebase note shows only when the fork point moved', () => {
    assert.deepEqual(rebaseLabel(false, 'a', 'a'), {}, 'an amend or squash onto the same base');
    assert.deepEqual(rebaseLabel(false, 'a', 'b'), { rebased: 'rebase' });
    assert.deepEqual(rebaseLabel(true, 'a', 'b'), { rebased: 'merge' });
  });
  void test('texts are read a few at a time', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ filename: `f${i}.ts`, status: 'modified', additions: 1, deletions: 1, sha: `${i}` }));
    let open = 0,
      most = 0;
    const textAt = async () => {
      open++;
      most = Math.max(most, open);
      await Promise.resolve();
      open--;
      return 'a\n';
    };
    await rangeInterdiff({ before: many, after: many.map((one) => ({ ...one, sha: `${one.sha}x` })), upstream: many }, { oldBase: 'o', newBase: 'n', baseline: 'b', head: 'h' }, textAt);
    assert.ok(most <= 6, `at most six reads at once, saw ${most}`);
  });
  void test('too many texts to read falls back whole', async () => {
    const many = Array.from({ length: 61 }, (_, i) => ({ filename: `f${i}.ts`, status: 'modified', additions: 1, deletions: 1, sha: `${i}` }));
    const value = await rangeInterdiff({ before: many, after: many.map((one) => ({ ...one, sha: `${one.sha}x` })), upstream: [] }, { oldBase: 'o', newBase: 'n', baseline: 'b', head: 'h' }, () => Promise.resolve(''));
    assert.equal(value, 'rewritten');
  });
});

void describe('quiet changes since the review', () => {
  const comparison = parseInterdiffPatch(
    ['@@ -1,4 +1,5 @@', ' a', '-call(x, y)', '+call(', '+  x, y)', ' b', ' c', '@@ -20,3 +21,3 @@', ' t', '-value = 1', '+value = 2', ' u'].join('\n')
  );
  const hunks = interdiffGapHunks(comparison);
  const kinds = new Map<string, QuietClass>([
    ['2,2', { kind: 'formatting', switches: ['line-breaks'] }],
    ['21,22', { kind: 'code' }],
  ]);
  const on = { ...NO_SWITCHES, whitespace: true, 'line-breaks': true };
  void test('a hidden block reads as unchanged; a code block and an unknown one stay changed', () => {
    const split = quietSince(hunks, kinds, on);
    assert.ok(split);
    assert.deepEqual(split.lines.kind === 'lines' && split.lines.runs, [[22, 22]], 'only the real change, in the head’s lines');
    assert.deepEqual(split.quiet.map((block) => block.range), [[2, 3]]);
    // The switch off: nothing hides, and the comparison's own lines stand.
    assert.equal(quietSince(hunks, kinds, NO_SWITCHES), undefined);
    // A block the comparison did not class (still on its way, or failed) is a change.
    assert.equal(quietSince(hunks, new Map(), on), undefined);
  });
  void test('never fewer real changes than the comparison: every block not hidden keeps its lines', () => {
    const split = quietSince(hunks, kinds, on);
    const all = interdiffLines(comparison);
    assert.ok(split?.lines.kind === 'lines' && all.kind === 'lines');
    for (const line of all.changed) assert.ok(split.lines.changed.has(line) || split.quiet.some((block) => line >= block.range[0] && line <= block.range[1]), `line ${line} is real or hidden`);
  });
  void test('the fold bar names the hunks that only hid quiet changes', () => {
    const split = quietSince(hunks, kinds, on);
    assert.deepEqual(quietInFold(split?.quiet, [[1, 6], [40, 44]]), { hunks: 1, label: 'Line breaks only' });
    assert.equal(quietInFold(split?.quiet, [[40, 44]]), undefined);
    assert.deepEqual(foldWords(3, { hunks: 1, label: 'Line breaks only' }), ['2 unchanged hunks', '1 hunk with line breaks only']);
    assert.deepEqual(foldWords(1, { hunks: 1, label: 'Spaces only' }), ['1 hunk with spaces only']);
    assert.deepEqual(foldWords(2), ['2 unchanged hunks']);
  });
});

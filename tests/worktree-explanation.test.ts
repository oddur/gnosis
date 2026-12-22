import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalWorkChanges } from '../src/local-work-changes';
import { WorktreeDiffSource, worktreeDiff } from '../src/worktree-diff-source';
import { explanationFiles } from '../src/explanation-setup';
import { prepareReviewSource } from '../src/review-start-source';
import { explanationExclusion, normalizeExplanationOptions } from '../lib/explanation-options';
import { buildIndexedHunks, formatHunkIndexForPrompt } from '../lib/diff-parse';
import { filterDiff } from '../lib/file-filter';
import { buildPlannerContext } from '../lib/context-builder';
import { planReview } from '../lib/agent';
import { getProvider, type GenerateOptions } from '../lib/provider';
import { localSubject } from '../lib/local-work-base';
import { worktreeUrl } from '../lib/local-url';
import { runLocalGit } from '../lib/local-work-git';
import type { GenerateReviewRequest } from '../lib/types';

const env: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Dev',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Dev',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tmp = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `gnosis-local-explain-${name}-`)));
const write = (dir: string, file: string, text: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
// Built at run time, so this file never holds a string a secret scanner would flag.
const TOKEN = 'gh' + 'p_' + 'Zx9'.repeat(12);

/** A repository with a committed module, its edit, a new module, and untracked secrets: by name, by content, binary. */
function setup() {
  const repo = tmp('repo');
  git(repo, 'init', '-b', 'main');
  write(repo, 'src/math.ts', 'export const add = (a: number, b: number) => a + b;\n');
  write(repo, 'src/util.ts', 'export const id = <T>(x: T) => x;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  write(repo, 'src/math.ts', "import { id } from './util';\nexport const add = (a: number, b: number) => id(a + b);\n");
  write(repo, 'src/new.ts', 'export const answer = 42;\n');
  write(repo, '.env.local', 'API_URL=https://example.com\n');
  write(repo, 'scripts/deploy.sh', `#!/bin/sh\nexport GITHUB_TOKEN=${TOKEN}\n`);
  write(repo, 'assets/blob.bin', Buffer.from([0, 1, 2, 3, 0]));
  write(repo, 'empty.txt', '');
  return { repo, base };
}

async function source(repo: string, base: string) {
  const changes = createLocalWorkChanges();
  const inventory = await changes.read({ repo: 'acme/app', path: repo, scope: 'branch', base: { kind: 'commit', sha: base } });
  const value = await WorktreeDiffSource.create(inventory, {
    file: (request) => changes.file(request),
    show: (cwd, commit, file) => runLocalGit(cwd, ['show', `${commit}:${file}`]).catch(() => null),
  });
  return { inventory, source: value };
}

void test('untracked secrets are flagged by name and content, unreadable ones fail closed, tracked edits are not', async () => {
  const { repo, base } = setup();
  const { inventory, source: worktree } = await source(repo, base);
  assert.deepEqual(new Set(inventory.local.untracked), new Set(['.env.local', 'scripts/deploy.sh', 'assets/blob.bin', 'empty.txt', 'src/new.ts']));
  assert.deepEqual(Object.fromEntries(worktree.privacy), {
    '.env.local': 'Secret-like file name (.env*)',
    'scripts/deploy.sh': 'Looks like it contains a GitHub token',
    'assets/blob.bin': 'Could not be checked for secrets (binary, large, or unreadable)',
  });
  // The setup dialog's file list carries the reasons, and they exclude the files by default.
  const files = await explanationFiles(
    { overrides: () => ({}), inventory: () => Promise.resolve(undefined), kinds: () => Promise.resolve({}) },
    worktree,
    await worktree.getChangedFiles()
  );
  const options = normalizeExplanationOptions({});
  const excluded = files.filter((file) => explanationExclusion(file, options)).map((file) => file.path);
  assert.deepEqual(excluded.sort(), ['.env.local', 'assets/blob.bin', 'scripts/deploy.sh']);
  const included = files.filter((file) => !explanationExclusion(file, { ...options, fileOverrides: { '.env.local': true } }));
  assert.ok(included.some((file) => file.path === '.env.local'), 'an explicit choice includes a flagged file');
});

void test('withheld files are not in the diff and their contents are never read', async () => {
  const { repo, base } = setup();
  const { source: worktree } = await source(repo, base);
  const before = await worktree.getDiff();
  assert.match(before, /^diff --git a\/scripts\/deploy\.sh b\/scripts\/deploy\.sh$/m);
  worktree.withhold(['.env.local', 'scripts/deploy.sh', 'assets/blob.bin']);
  const diff = await worktree.getDiff();
  assert.doesNotMatch(diff, /deploy\.sh|\.env\.local|GITHUB_TOKEN/);
  assert.match(diff, /^diff --git a\/src\/math\.ts b\/src\/math\.ts\n--- a\/src\/math\.ts\n\+\+\+ b\/src\/math\.ts\n@@ /m);
  assert.match(diff, /^diff --git a\/src\/new\.ts b\/src\/new\.ts\n--- \/dev\/null\n\+\+\+ b\/src\/new\.ts\n@@ -0,0 \+1 @@\n\+export const answer = 42;$/m);
  assert.equal(await worktree.getFileContent('scripts/deploy.sh', 'head'), null);
  assert.equal(await worktree.getFileContent('.env.local', 'head'), null);
  // A secret-named path the comparison does not list is refused too, for example a neighbor import.
  write(repo, 'config/.env', 'X=1\n');
  assert.equal(await worktree.getFileContent('config/.env', 'base'), null);
  const changed = (await worktree.getChangedFiles()).find((file) => file.filename === 'scripts/deploy.sh');
  assert.equal(changed?.patch, undefined, 'the listed file carries no patch');
  // Included files read the working tree at head and the base commit at base.
  assert.equal(await worktree.getFileContent('src/math.ts', 'base'), 'export const add = (a: number, b: number) => a + b;\n');
  assert.match((await worktree.getFileContent('src/math.ts', 'head')) ?? '', /id\(a \+ b\)/);
  assert.equal(await worktree.getFileContent('src/new.ts', 'base'), null);
  assert.equal(await worktree.getFileContent('src/util.ts', 'head'), 'export const id = <T>(x: T) => x;\n', 'unlisted: same as base');
  // Fail closed: a file edited after the list was read is not served.
  write(repo, 'src/new.ts', 'export const answer = 43;\n');
  await assert.rejects(worktree.getFileContent('src/new.ts', 'head'), /changed on disk/);
});

void test('the planner request holds the included code and nothing of the withheld files', async (t) => {
  const { repo, base } = setup();
  const { inventory, source: worktree } = await source(repo, base);
  const withheld = [...worktree.privacy.keys()];
  worktree.withhold(withheld);
  const changedFiles = (await worktree.getChangedFiles()).filter((file) => !withheld.includes(file.filename));
  const diff = filterDiff(await worktree.getDiff(), new Set(withheld));
  const before: Record<string, string> = {};
  const after: Record<string, string> = {};
  for (const file of changedFiles) {
    const b = await worktree.getFileContent(file.filename, 'base');
    const a = await worktree.getFileContent(file.filename, 'head');
    if (b !== null) before[file.filename] = b;
    if (a !== null) after[file.filename] = a;
  }
  const hunks = buildIndexedHunks(diff, before, after);
  assert.deepEqual([...new Set(hunks.map((hunk) => hunk.filePath))].sort(), ['src/math.ts', 'src/new.ts']);
  const prData = await worktree.getMetadata();
  assert.equal(prData.url, worktreeUrl(repo));
  assert.match(prData.description, /^Local work on main, compared with /);
  const context = buildPlannerContext(prData, changedFiles, formatHunkIndexForPrompt(hunks), '', null, hunks);
  let request: GenerateOptions | undefined;
  t.mock.method(getProvider('claude'), 'generate', (options: GenerateOptions) => {
    request = options;
    return Promise.resolve(
      JSON.stringify({
        summary: 'Adds an id wrapper.',
        riskLevel: 'low',
        riskRationale: 'Small.',
        storyArc: 'One change.',
        topics: [{ title: 'Wrap add', slideType: 'feature', importance: 'important', hunkIds: [hunks[0].id], dependsOn: [], order: 1, narrativeBrief: 'Explain.' }],
      })
    );
  });
  const plan = await planReview(formatHunkIndexForPrompt(hunks), context, 'claude', 'claude-sonnet-4-6' as never);
  assert.equal(plan.topics.length, 1);
  assert.ok(request, 'the fake provider received the request');
  const sent = `${request.systemPrompt}\n${request.content}`;
  assert.match(sent, /src\/math\.ts/);
  assert.match(sent, /id\(a \+ b\)/);
  for (const secret of ['deploy.sh', '.env.local', 'blob.bin', 'API_URL', 'GITHUB_TOKEN', TOKEN])
    assert.ok(!sent.includes(secret), `${secret} is not sent`);
  assert.equal(inventory.local.state.length > 0, true);
});

void test('a worktree url prepares the worktree source and its local subject, never a GitHub read', async () => {
  const { repo, base } = setup();
  const { inventory, source: worktree } = await source(repo, base);
  const request: GenerateReviewRequest = {
    prUrl: worktreeUrl(repo),
    subjectId: worktreeUrl(repo),
    provider: 'claude',
    model: 'claude-sonnet-4-6' as never,
    localWork: { repo: 'acme/app', path: repo, base: { kind: 'commit', sha: base } },
  };
  const fail = () => {
    throw new Error('no GitHub');
  };
  const deps = {
    token: null,
    workbench: { mutedUrls: () => new Set<string>(), queue: fail, subject: fail, fresh: fail } as never,
    checkAccess: fail,
    worktreeSource: (value: GenerateReviewRequest) => {
      assert.deepEqual(value.localWork, request.localWork);
      return Promise.resolve({ source: worktree, subject: localSubject(inventory) });
    },
  };
  const prepared = await prepareReviewSource(request, deps);
  assert.equal(prepared.source, worktree);
  assert.equal(prepared.reviewSnapshot?.subject.kind, 'local');
  assert.equal(prepared.reviewSnapshot.subject.id, worktreeUrl(repo));
  assert.equal(prepared.prData.headSha, inventory.metadata.headSha);
  await assert.rejects(prepareReviewSource({ ...request, localWork: undefined }, deps), /Open this worktree from Local work/);
});

void test('the unified diff follows Git for renames and deletions', () => {
  const diff = worktreeDiff({
    files: [
      { path: 'b.ts', previousPath: 'a.ts', status: 'renamed', additions: 1, deletions: 1, changeId: '1', patch: '@@ -1 +1 @@\n-a\n+b' },
      { path: 'gone.ts', status: 'deleted', additions: 0, deletions: 1, changeId: '2', patch: '@@ -1 +0,0 @@\n-x' },
      { path: 'img.png', status: 'added', additions: 0, deletions: 0, changeId: '3' },
    ],
  });
  assert.equal(
    diff,
    'diff --git a/a.ts b/b.ts\nrename from a.ts\nrename to b.ts\n--- a/a.ts\n+++ b/b.ts\n@@ -1 +1 @@\n-a\n+b\n' +
      'diff --git a/gone.ts b/gone.ts\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n'
  );
});

void test('a file the list could not pin is always left out, whatever the reader chooses', async () => {
  const { repo, base } = setup();
  const { inventory } = await source(repo, base);
  const changes = {
    ...inventory,
    files: inventory.files.map((file) => (file.path === 'src/new.ts' ? { ...file, blobSha: undefined } : file)),
  };
  const worktree = await WorktreeDiffSource.create(changes, {
    file: () => Promise.reject(new Error('never read')),
    show: () => Promise.resolve(null),
  });
  assert.ok(worktree.unreadable.has('src/new.ts'));
  assert.match(worktree.privacy.get('src/new.ts') ?? '', /^Can’t read safely/);
  assert.doesNotMatch(await worktree.getDiff(), /src\/new\.ts/, 'withheld before anything is chosen');
  worktree.withhold([]);
  assert.doesNotMatch(await worktree.getDiff(), /src\/new\.ts/, 'and after');
  assert.equal(await worktree.getFileContent('src/new.ts', 'head'), null);
  const [file] = (
    await explanationFiles(
      { overrides: () => ({}), inventory: () => Promise.resolve(undefined), kinds: () => Promise.resolve({}) },
      worktree,
      await worktree.getChangedFiles()
    )
  ).filter((entry) => entry.path === 'src/new.ts');
  assert.equal(file.unreadable, true);
  const options = normalizeExplanationOptions({ fileOverrides: { 'src/new.ts': true } });
  assert.match(explanationExclusion(file, options) ?? '', /^Can’t read safely/, 'an explicit include does not override it');
});

void test('a staged new file and a secret added to a tracked file are flagged too', async () => {
  const { repo, base } = setup();
  write(repo, 'config/.env', 'DB_PASSWORD=hunter2\n');
  write(repo, 'src/pay.ts', 'export const pay = 1;\n');
  git(repo, 'add', 'config/.env', 'src/pay.ts');
  // A tracked file that gains a live Stripe key, built at run time.
  write(repo, 'src/util.ts', `export const id = <T>(x: T) => x;\nexport const key = '${'sk' + '_live_' + 'Q'.repeat(24)}';\n`);
  const { source: worktree } = await source(repo, base);
  assert.equal(worktree.privacy.get('config/.env'), 'Secret-like file name (.env*)', 'staged, never committed');
  assert.equal(worktree.privacy.get('src/util.ts'), 'Adds lines that look like a Stripe live key');
  assert.equal(worktree.privacy.has('src/pay.ts'), false);
  assert.equal(worktree.privacy.has('src/math.ts'), false, 'an ordinary edit is sent');
  const files = await explanationFiles(
    { overrides: () => ({}), inventory: () => Promise.resolve(undefined), kinds: () => Promise.resolve({}) },
    worktree,
    await worktree.getChangedFiles()
  );
  const util = files.find((file) => file.path === 'src/util.ts');
  assert.ok(util);
  const options = normalizeExplanationOptions({});
  assert.equal(explanationExclusion(util, options), 'Adds lines that look like a Stripe live key');
  assert.equal(explanationExclusion(util, { ...options, fileOverrides: { 'src/util.ts': true } }), undefined, 'included by its own choice');
});

void test('reads stay pinned to the list the privacy check saw, even after a later read at the same revision', async () => {
  const { repo, base } = setup();
  const changes = createLocalWorkChanges();
  const request = { repo: 'acme/app', path: repo, scope: 'branch' as const, base: { kind: 'commit' as const, sha: base } };
  const first = await changes.read(request);
  const worktree = await WorktreeDiffSource.create(first, {
    file: (value) => changes.file(value),
    show: () => Promise.resolve(null),
  });
  assert.equal(worktree.privacy.has('src/new.ts'), false, 'checked clean');
  // The file gains a secret, and Changes (or the stale check) reads the list again: same url, base and head.
  write(repo, 'src/new.ts', `export const answer = 42;\nexport const t = '${TOKEN}';\n`);
  const second = await changes.read(request);
  assert.equal(second.metadata.headSha, first.metadata.headSha, 'the revision key did not change');
  await assert.rejects(worktree.getFileContent('src/new.ts', 'head'), /changed on disk/);
  // The second list's own reads work, with its own hash.
  const entry = second.files.find((file) => file.path === 'src/new.ts');
  const read = await changes.file({ url: second.url, baseSha: second.metadata.baseSha, headSha: second.metadata.headSha, path: 'src/new.ts', expectedBlobSha: entry?.blobSha, afterOnly: true });
  assert.equal(read.after.kind, 'text');
});

void test('a list read while the worktree moved says so', async () => {
  const { repo, base } = setup();
  let statuses = 0;
  const changes = createLocalWorkChanges({
    git: (cwd, args, options) => {
      // Someone saves a file after the list was read and before the read checks the worktree again (its second
      // `git status`). Not while the diffs run: on Windows a `git diff` still reading the file can hold it mapped, and
      // the save then fails (UNKNOWN, a user-mapped section), as it did in CI.
      if (args[0] === 'status' && ++statuses === 2) write(repo, 'src/math.ts', 'export const add = 0;\n');
      return runLocalGit(cwd, args, options);
    },
  });
  const moved = await changes.read({ repo: 'acme/app', path: repo, scope: 'branch', base: { kind: 'commit', sha: base } });
  assert.equal(moved.local.moved, true);
  const still = await changes.read({ repo: 'acme/app', path: repo, scope: 'branch', base: { kind: 'commit', sha: base } });
  assert.equal(still.local.moved, undefined);
  assert.notEqual(still.local.state, moved.local.state, 'the moved list keeps the state from before, so it reads as stale');
});

void test('kept lists are evicted least recently read first', async () => {
  const { repo } = setup();
  const commits: string[] = [];
  for (let i = 0; i < 5; i++) {
    write(repo, `c${i}.txt`, `${i}\n`);
    git(repo, 'add', `c${i}.txt`);
    git(repo, 'commit', '-m', `c${i}`);
    commits.push(git(repo, 'rev-parse', 'HEAD'));
  }
  const changes = createLocalWorkChanges();
  const read = (sha: string) => changes.read({ repo: 'acme/app', path: repo, scope: 'branch', base: { kind: 'commit', sha } });
  const lists: Awaited<ReturnType<typeof read>>[] = [];
  for (const sha of commits.slice(0, 4)) lists.push(await read(sha));
  await read(commits[0]); // read again: now the most recent
  await read(commits[4]); // a fifth list evicts the least recently read, commits[1]
  const open = (list: (typeof lists)[number]) =>
    changes.file({ url: list.url, baseSha: list.metadata.baseSha, headSha: list.metadata.headSha, path: 'src/math.ts', afterOnly: true });
  assert.equal((await open(lists[0])).after.kind, 'text');
  await assert.rejects(open(lists[1]), /Refresh these changes/);
});

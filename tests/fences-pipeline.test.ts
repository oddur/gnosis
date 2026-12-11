import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseCandidates, detectFences, fenceFiles, type FenceSources } from '../lib/fences-pipeline';
import { buildFencesRequest, keepFencesResult, type CommitInfo, type CommitPull, type FencesRequest, type GuardCandidate } from '../lib/fences';

/**
 * Fences' pipeline (lib/fences-pipeline.ts) on fake history: following a line through moves to the commit that wrote
 * it, the PR lookup and fix filter, failing closed on unclear trails, and the caps. No network, no parser.
 */
const sha = (c: string) => c.repeat(40);
const BASE = sha('b');
const GUARD = 'if (!user) return;';

/** One modified file whose patch removes line 10 (the guard); `guards` decides what the parser would find. */
function request(files = 1): FencesRequest {
  return {
    url: 'https://github.com/o/r/pull/9',
    baseSha: BASE,
    headSha: sha('h'),
    files: Array.from({ length: files }, (_, i) => ({ path: `src/f${i}.ts`, status: 'modified', patch: `@@ -10,1 +10,0 @@\n-${GUARD}` })),
  };
}
const guard = (line = 10, column = 2): GuardCandidate => ({ kind: 'if', start: line, end: line, column, anchor: line, text: GUARD });
const merged = (number: number, title: string, extra: Partial<CommitPull> = {}): CommitPull => ({
  number,
  title,
  url: `https://github.com/o/r/pull/${number}`,
  merged: true,
  mergedAt: '2026-06-01T00:00:00Z',
  author: 'ana',
  ...extra,
});

/** Fake history: blame answers by `commit:path:line`, commits and PRs by SHA. Records every call. */
function sources(history: {
  blame?: Record<string, { commit: string; line?: number; path?: string }>;
  commits?: Record<string, CommitInfo>;
  pulls?: Record<string, CommitPull[]>;
  guards?: (path: string) => GuardCandidate[];
  fail?: 'blame' | 'pulls';
}): FenceSources & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    readBase: async (path) => {
      calls.push(`read ${path}`);
      return 'text';
    },
    guards: async (path) => history.guards?.(path) ?? [guard()],
    blame: async (commit, path, line) => {
      calls.push(`blame ${commit.slice(0, 1)}:${path}:${line}`);
      if (history.fail === 'blame') throw new Error('rate limited');
      return history.blame?.[`${commit}:${path}:${line}`];
    },
    commit: async (commitSha) => history.commits?.[commitSha],
    pulls: async (commitSha) => {
      if (history.fail === 'pulls') throw new Error('rate limited');
      return history.pulls?.[commitSha];
    },
  };
}
const introduced = (at: string, path = 'src/f0.ts'): CommitInfo => ({ sha: at, parents: [sha('0')], files: [{ path, status: 'modified', patch: `@@ -1,0 +1,1 @@\n+  ${GUARD}` }] });

void test('a guard written by a fix PR gets a card with that PR', async () => {
  const origin = sha('1');
  const s = sources({
    blame: { [`${BASE}:src/f0.ts:10`]: { commit: origin } },
    commits: { [origin]: introduced(origin) },
    pulls: { [origin]: [merged(312, 'Fix crash when the user is missing')] },
  });
  const result = await detectFences(request(), s, { repo: 'o/r' });
  assert.equal(result.candidates, 1);
  assert.equal(result.origins, 1);
  assert.equal(result.partial, undefined);
  assert.deepEqual(result.cards.map((card) => [card.id, card.origin.number, card.origin.title, card.origin.author, card.origin.reason, card.commit]), [
    ['src/f0.ts:10:2:if', 312, 'Fix crash when the user is missing', 'ana', 'title', origin],
  ]);
});

void test('blame on a reformat or move is followed to the commit that wrote the line', async () => {
  const format = sha('2'), parent = sha('3'), origin = sha('4');
  const s = sources({
    blame: {
      [`${BASE}:src/f0.ts:10`]: { commit: format },
      // The reformat moved it from old.ts line 40; blame continues in the reformat's parent.
      [`${parent}:src/old.ts:40`]: { commit: origin },
    },
    commits: {
      [format]: { sha: format, parents: [parent], files: [
        { path: 'src/f0.ts', status: 'modified', patch: `@@ -1,0 +1,1 @@\n+${GUARD}` },
        { path: 'src/old.ts', status: 'modified', patch: `@@ -40,1 +40,0 @@\n-    ${GUARD}` },
      ] },
      [origin]: introduced(origin, 'src/old.ts'),
    },
    pulls: { [format]: [merged(400, 'Run prettier')], [origin]: [merged(200, 'Guard against a missing user', { closingIssueLabels: [['bug']] })] },
  });
  const result = await detectFences(request(), s, { repo: 'o/r' });
  assert.deepEqual(result.cards.map((card) => [card.origin.number, card.origin.reason]), [[200, 'issue']]);
  assert.equal(result.trails?.[0].hops, 1);
});

void test('fail closed: an unclear trail, a merge parent, too many hops, no PR, or a PR that is not a fix gives no card', async () => {
  const a = sha('5'), p = sha('6');
  const move = (at: string, parents: string[]): CommitInfo => ({ sha: at, parents, files: [{ path: 'src/f0.ts', status: 'modified', patch: `@@ -10,1 +10,1 @@\n-${GUARD}\n+  ${GUARD}` }] });
  const outcome = async (history: Parameters<typeof sources>[0], caps = {}) => (await detectFences(request(), sources(history), { repo: 'o/r', caps })).trails?.[0].outcome;
  // The commit's patch is missing: unclear.
  assert.equal(await outcome({ blame: { [`${BASE}:src/f0.ts:10`]: { commit: a } }, commits: { [a]: { sha: a, parents: [p], files: [{ path: 'src/f0.ts', status: 'modified' }] } } }), 'unclear');
  // No blame at all.
  assert.equal(await outcome({}), 'no-blame');
  // A move in a merge commit: which parent is unclear.
  assert.equal(await outcome({ blame: { [`${BASE}:src/f0.ts:10`]: { commit: a } }, commits: { [a]: move(a, [p, sha('7')]) } }), 'unclear');
  // Moves past the hop cap.
  const loop = { blame: { [`${BASE}:src/f0.ts:10`]: { commit: a }, [`${p}:src/f0.ts:10`]: { commit: a } }, commits: { [a]: move(a, [p]) } };
  assert.equal(await outcome(loop, { hops: 1 }), 'unclear');
  // Introduced, but no single merged PR owns the commit (a direct push, a rewritten history, two PRs).
  const base = { blame: { [`${BASE}:src/f0.ts:10`]: { commit: a } }, commits: { [a]: introduced(a) } };
  assert.equal(await outcome({ ...base, pulls: { [a]: [] } }), 'no-pr');
  assert.equal(await outcome({ ...base, pulls: { [a]: [merged(1, 'Fix a'), merged(2, 'Fix b')] } }), 'no-pr');
  // A PR that is not a fix.
  assert.equal(await outcome({ ...base, pulls: { [a]: [merged(3, 'Add a dashboard')] } }), 'not-fix');
  // A merge commit (a catch-up of develop into a branch) that "introduced" the line did not write it: unclear, and its
  // PR is never asked for.
  const catchUp = { ...introduced(a), parents: [p, sha('7')] };
  assert.equal(await outcome({ blame: base.blame, commits: { [a]: catchUp }, pulls: { [a]: [merged(186, 'Fix: develop catch-up 186')] } }), 'unclear');
  // A squashed catch-up whose title has no fix verb is not a fix, even with "fixes" in it.
  assert.equal(await outcome({ ...base, pulls: { [a]: [merged(186, 'chore: develop catch-up 186 (fixes)')] } }), 'not-fix');
});

void test('caps: at most 15 candidates per PR, then capped and kept; a failed read or the time limit is partial and not kept', async () => {
  const many = sources({ guards: () => Array.from({ length: 10 }, (_, i) => guard(10 + i)) });
  const result = await detectFences(request(3), many, { repo: 'o/r' });
  assert.equal(result.candidates, 15);
  // Past a cap the same request gives the same result: kept, so an over-cap PR is not read again on every file.
  assert.deepEqual([result.capped, result.partial, keepFencesResult(result)], [true, undefined, true]);
  // Every file under the file cap is read, so the 15 are chosen from all their guards.
  assert.deepEqual(many.calls.filter((call) => call.startsWith('read')), ['read src/f0.ts', 'read src/f1.ts', 'read src/f2.ts']);

  const failing = await detectFences(request(), sources({ fail: 'blame' }), { repo: 'o/r' });
  assert.deepEqual([failing.partial, failing.trails?.[0].outcome, failing.cards.length, keepFencesResult(failing)], [true, 'skipped', 0, false]);

  // A fake clock: the run starts at 0, and parsing takes it past the limit before the first blame.
  let clock = 0;
  const late = sources({});
  const slow = await detectFences(request(), { ...late, guards: async () => ((clock = 100), [guard()]) }, { repo: 'o/r', now: () => clock, caps: { budgetMs: 50 } });
  assert.deepEqual([slow.partial, slow.trails?.[0]?.outcome, keepFencesResult(slow)], [true, 'skipped', false]);
  assert.ok(!late.calls.some((call) => call.startsWith('blame')), 'nothing is blamed after the limit');
});

void test('fenceFiles: only modified files in languages with rules, never tests, deleted or added files', () => {
  const files = fenceFiles({
    files: [
      { path: 'src/a.ts', status: 'modified', patch: '@@ -1,1 +1,1 @@\n-if (x) return;\n+other();' },
      { path: 'src/a.test.ts', status: 'modified', patch: '@@ -1,1 +1,0 @@\n-if (x) return;' },
      { path: 'src/gone.ts', status: 'deleted', patch: '@@ -1,1 +0,0 @@\n-if (x) return;' },
      { path: 'src/new.ts', status: 'added', patch: '@@ -0,0 +1,1 @@\n+if (y) return;' },
      { path: 'README.md', status: 'modified', patch: '@@ -1,1 +1,0 @@\n-if' },
      { path: 'src/b.py', previousPath: 'src/old_b.py', status: 'renamed', patch: '@@ -3,1 +3,0 @@\n-    return' },
      { path: 'src/c.ts', status: 'modified', patch: '@@ -1,0 +1,1 @@\n+only added' },
    ],
  });
  assert.deepEqual(files.map((file) => [file.path, file.basePath, file.removed]), [
    ['src/a.ts', 'src/a.ts', [1]],
    ['src/b.py', 'src/old_b.py', [3]],
  ]);
  // Lines added anywhere in the PR, the added file's too: a guard that comes back there was moved.
  assert.deepEqual(files[0].readded, ['other();', 'if(y)return;', 'onlyadded']);
});

const guardTs = (path: string) => path.endsWith('.ts');

void test('the request carries every other file\'s added lines: a guard moved into an added file is not removed', async () => {
  const changes = [
    { path: 'src/f0.ts', status: 'modified', additions: 0, deletions: 1, patch: `@@ -10,1 +10,0 @@\n-${GUARD}` },
    // The guard moved into a new file, which has no removed lines and is not read for guards.
    { path: 'src/moved.ts', status: 'added', additions: 1, deletions: 0, patch: `@@ -0,0 +1,1 @@\n+    ${GUARD}` },
    { path: 'README.md', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1,0 +1,1 @@\n+Docs' },
  ];
  const built = buildFencesRequest({ url: 'https://github.com/o/r/pull/9', baseSha: BASE, headSha: sha('h') }, changes, guardTs);
  assert.deepEqual(built.files.map((file) => file.path), ['src/f0.ts']);
  assert.deepEqual(built.added, ['if(!user)return;', 'Docs']);
  assert.deepEqual(fenceFiles(built)[0].readded, ['if(!user)return;', 'Docs']);
  // So the guard is never a candidate: the fake parser is asked with the moved line among the added ones.
  const asked: string[][] = [];
  const s = sources({});
  await detectFences(built, { ...s, guards: async (_path, _text, _removed, readded) => (asked.push(readded), readded.includes('if(!user)return;') ? [] : [guard()]) }, { repo: 'o/r' });
  assert.ok(asked[0]?.includes('if(!user)return;'));

  // A code file that adds lines without a readable patch: what it adds is unknown, so no guard is read (fail closed).
  const unknown = buildFencesRequest({ url: 'u', baseSha: BASE, headSha: sha('h') }, [changes[0], { path: 'src/huge.ts', status: 'modified', additions: 900, deletions: 0 }], guardTs);
  assert.equal(unknown.addedUnknown, true);
  assert.deepEqual(fenceFiles(unknown), []);
  // A file without a patch in a language with no guard rules (a lockfile) changes nothing.
  assert.equal(buildFencesRequest({ url: 'u', baseSha: BASE, headSha: sha('h') }, [changes[0], { path: 'pnpm-lock.yaml', status: 'modified', additions: 9 }], guardTs).addedUnknown, undefined);
});

void test('past the caps, the files that remove the most lines are read, and the files with the most guards win', async () => {
  // Three files under a cap of two: the two that remove most are read, whatever their order.
  const removing = (path: string, lines: number) => ({ path, status: 'modified', patch: `@@ -1,${lines} +1,0 @@\n${Array.from({ length: lines }, (_, i) => `-x${i}();`).join('\n')}` });
  const s = sources({ guards: (path) => (path === 'src/big.ts' ? [guard(1), guard(3), guard(5)] : [guard(2)]) });
  const result = await detectFences(
    { ...request(), files: [removing('src/a.ts', 1), removing('src/big.ts', 9), removing('src/mid.ts', 4)] },
    s,
    { repo: 'o/r', caps: { files: 2, candidates: 3 } }
  );
  assert.deepEqual(s.calls.filter((call) => call.startsWith('read')), ['read src/big.ts', 'read src/mid.ts']);
  assert.equal(result.capped, true);
  // Four guards for three places: big.ts's three, the file with the most guards.
  assert.deepEqual(result.trails?.map((trail) => `${trail.path}:${trail.line}`), ['src/big.ts:1', 'src/big.ts:3', 'src/big.ts:5']);
  // Within a file, larger guards first; the chosen keep reading order.
  const pick = chooseCandidates(
    [
      { file: { path: 'a' }, guard: { start: 1, end: 1 } },
      { file: { path: 'a' }, guard: { start: 5, end: 9 } },
      { file: { path: 'b' }, guard: { start: 2, end: 2 } },
    ],
    1
  );
  assert.deepEqual(pick.map((c) => c.guard.start), [5]);
});

void test('what the origin changed weighs more than its title: a commit that touched only tests and tooling is no fix', async () => {
  const a = sha('8');
  const smoke = { ...request(), files: [{ path: 'scripts/smoke.ts', status: 'modified', patch: `@@ -10,1 +10,0 @@\n-${GUARD}` }] };
  const toolingOnly: CommitInfo = { sha: a, parents: [sha('0')], files: [
    { path: 'scripts/smoke.ts', status: 'modified', patch: `@@ -1,0 +1,1 @@\n+${GUARD}` },
    { path: 'tests/smoke.test.ts', status: 'modified', patch: '@@ -1,0 +1,1 @@\n+x' },
  ] };
  const history = { blame: { [`${BASE}:scripts/smoke.ts:10`]: { commit: a } }, commits: { [a]: toolingOnly }, pulls: { [a]: [merged(9, 'test: fix 6 smoke cases')] } };
  const result = await detectFences(smoke, sources(history), { repo: 'o/r' });
  assert.deepEqual([result.trails?.[0].outcome, result.trails?.[0].pr?.number, result.cards.length], ['not-fix', 9, 0]);
  // The same title over a product change is a fix.
  const product: CommitInfo = { ...toolingOnly, files: [...toolingOnly.files, { path: 'src/session.ts', status: 'modified', patch: '@@ -1,0 +1,1 @@\n+y' }] };
  const fixed = await detectFences(smoke, sources({ ...history, commits: { [a]: product } }), { repo: 'o/r' });
  assert.equal(fixed.cards.length, 1);
  // Past the caps, product source is read and chosen first.
  const s = sources({ guards: () => [guard()] });
  const capped = await detectFences({ ...request(), files: [{ path: 'tools/gen.ts', status: 'modified', patch: '@@ -1,3 +1,0 @@\n-a\n-b\n-c' }, { path: 'src/app.ts', status: 'modified', patch: '@@ -1,1 +1,0 @@\n-a' }] }, s, { repo: 'o/r', caps: { files: 1 } });
  assert.deepEqual([s.calls.find((call) => call.startsWith('read')), capped.capped], ['read src/app.ts', true]);
  assert.deepEqual(chooseCandidates([{ file: { path: 'scripts/a.ts' }, guard: { start: 1, end: 9 } }, { file: { path: 'src/b.ts' }, guard: { start: 1, end: 1 } }], 1).map((c) => c.file.path), ['src/b.ts']);
});

void test('code under test-like folders is test material: no candidates there', () => {
  const patch = '@@ -1,1 +1,0 @@\n-if (x) return;';
  const files = fenceFiles({
    files: ['.claude/skills/smoke/cases/helper.py', 'src/fixtures/user.ts', 'pkg/testdata/a.go', 'src/cases.ts', 'src/user.ts'].map((path) => ({ path, status: 'modified', patch })),
  });
  assert.deepEqual(files.map((file) => file.path), ['src/cases.ts', 'src/user.ts']);
});

void test('two guards on one line get different card ids', async () => {
  const origin = sha('1');
  const s = sources({
    guards: () => [guard(10, 2), { ...guard(10, 20), kind: 'exit' }],
    blame: { [`${BASE}:src/f0.ts:10`]: { commit: origin } },
    commits: { [origin]: introduced(origin) },
    pulls: { [origin]: [merged(312, 'Fix crash')] },
  });
  const result = await detectFences(request(), s, { repo: 'o/r' });
  assert.deepEqual(result.cards.map((card) => card.id), ['src/f0.ts:10:2:if', 'src/f0.ts:10:20:exit']);
});

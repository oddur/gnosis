import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  fenceAddedText,
  fenceAge,
  fenceLineItems,
  fenceLineText,
  fixReason,
  followDecision,
  isBugLabel,
  notAFix,
  titleIsFix,
  hasFixWord,
  originPull,
  patchLines,
  readFenceCards,
  readFencesRequest,
  type CommitInfo,
  type CommitPull,
  type FenceCard,
} from '../lib/fences';
import { parseBlameLine } from '../lib/local-clone';

/** Fences' pure rules (lib/fences.ts): the patch reader, the follow decision, the PR choice, the fix filter, words. */

const SHA = 'a'.repeat(40);

void test('patchLines reads removed and added lines with their numbers', () => {
  const lines = patchLines('@@ -10,4 +10,3 @@ fn\n keep\n-if (!x) return;\n-other\n+changed\n keep\n\\ No newline at end of file');
  assert.deepEqual([...lines.removed], [[11, 'if (!x) return;'], [12, 'other']]);
  assert.deepEqual([...lines.added], [[11, 'changed']]);
  assert.equal(patchLines(undefined).removed.size, 0);
});

const commit = (files: CommitInfo['files'], extra: Partial<CommitInfo> = {}): CommitInfo => ({ sha: SHA, parents: ['p'.repeat(40)], files, ...extra });

void test('followDecision: a commit that added the line, and removed no copy, introduced it', () => {
  const info = commit([{ path: 'a.ts', status: 'modified', patch: '@@ -1,1 +1,2 @@\n x\n+  if (!user) return;' }]);
  assert.deepEqual(followDecision(info, 'if (!user) return;', 'a.ts'), { kind: 'introduced' });
});

void test('followDecision: a reindent or a move is followed to the removed copy, whitespace aside', () => {
  const reindent = commit([{ path: 'a.ts', status: 'modified', patch: '@@ -5,2 +5,2 @@\n-  if (!user) return;\n+    if (!user)   return;' }]);
  assert.deepEqual(followDecision(reindent, 'if (!user) return;', 'a.ts'), { kind: 'moved', from: { path: 'a.ts', line: 5, text: '  if (!user) return;' } });
  // Moved to another file, renamed: the old path, where the copy was removed.
  const moved = commit([
    { path: 'b.ts', previousPath: 'old-b.ts', status: 'renamed', patch: '@@ -1,0 +1,1 @@\n+if (!user) return;' },
    { path: 'a.ts', status: 'modified', patch: '@@ -7,1 +6,0 @@\n-if (!user) return;' },
  ]);
  assert.deepEqual(followDecision(moved, 'if (!user) return;', 'b.ts'), { kind: 'moved', from: { path: 'a.ts', line: 7, text: 'if (!user) return;' } });
});

void test('followDecision fails closed: no patch, a cut file list, several copies, or a line it did not add', () => {
  assert.equal(followDecision(commit([{ path: 'a.ts', status: 'modified' }]), 'if (x) {', 'a.ts').kind, 'unclear');
  const added = { path: 'a.ts', status: 'modified', patch: '@@ -1,0 +1,1 @@\n+if (x) {' };
  assert.equal(followDecision(commit([added], { truncated: true }), 'if (x) {', 'a.ts').kind, 'unclear');
  assert.equal(followDecision(commit([{ ...added, patch: '@@ -1,0 +1,1 @@\n+other' }]), 'if (x) {', 'a.ts').kind, 'unclear');
  const twice = commit([
    { path: 'a.ts', status: 'modified', patch: '@@ -1,1 +1,1 @@\n-if (x) {\n+if (x) {' },
    { path: 'b.ts', status: 'modified', patch: '@@ -3,1 +3,0 @@\n-if (x) {' },
    { path: 'c.ts', status: 'modified', patch: '@@ -3,1 +3,0 @@\n-if (x) {' },
  ]);
  // The same file's copy settles it; without one, two copies elsewhere are ambiguous.
  assert.equal(followDecision(twice, 'if (x) {', 'a.ts').kind, 'moved');
  assert.equal(followDecision(commit(twice.files.slice(1).concat({ path: 'd.ts', status: 'modified', patch: '@@ -1,0 +1,1 @@\n+if (x) {' })), 'if (x) {', 'd.ts').kind, 'unclear');
  assert.equal(followDecision(commit([added]), '   ', 'a.ts').kind, 'unclear');
  // The guard's own file has no patch: another file adding the line proves nothing about it.
  assert.deepEqual(followDecision(commit([{ path: 'a.ts', status: 'modified' }, { path: 'b.ts', status: 'modified', patch: '@@ -1,0 +1,1 @@\n+if (x) {' }]), 'if (x) {', 'a.ts'), { kind: 'unclear', why: 'patch missing' });
});

const pull = (extra: Partial<CommitPull>): CommitPull => ({ number: 1, title: 'x', url: 'https://github.com/o/r/pull/1', merged: true, mergedAt: '2026-01-01T00:00:00Z', ...extra });

void test('originPull: the one merged PR into the repository, or the one whose merge commit it is', () => {
  assert.equal(originPull([pull({ number: 4 })], SHA, 'o/r')?.number, 4);
  assert.equal(originPull([pull({ number: 4, merged: false, mergedAt: null })], SHA, 'o/r'), undefined, 'not merged');
  assert.equal(originPull([pull({ number: 4, baseRepo: 'fork/r' })], SHA, 'o/r'), undefined, 'into another repository');
  assert.equal(originPull([pull({ number: 4 }), pull({ number: 5 })], SHA, 'o/r'), undefined, 'ambiguous');
  assert.equal(originPull([pull({ number: 4 }), pull({ number: 5, mergeCommit: SHA })], SHA, 'o/r')?.number, 5);
  assert.equal(originPull([], SHA, 'o/r'), undefined, 'a direct push or a rewritten history');
});

void test('the fix filter: fix words in the title or branch as whole words, or a closed issue', () => {
  for (const text of ['Fix login crash', 'fixes #3', 'Hotfix: tokens', 'Revert "Add cache"', 'bugfix/login', 'oddur/fix-retry', 'Security: escape names', 'CVE-2024-1234 patch', 'Regression in sync', 'Bug: x', 'crashed on start'])
    assert.ok(hasFixWord(text), text);
  for (const text of ['Add prefix option', 'fixture cleanup', 'Debugger panel', 'Prefixed names', 'securityguard', '', undefined]) assert.ok(!hasFixWord(text), String(text));
  assert.equal(fixReason({ title: 'Fix: x' }), 'title');
  assert.equal(fixReason({ title: 'Tidy', headRefName: 'hotfix/x' }), 'branch');
  // A closed issue counts only with a bug-like label.
  assert.equal(fixReason({ title: 'Tidy', headRefName: 'tidy', closingIssueLabels: [['enhancement'], ['type: Regression']] }), 'issue');
  assert.equal(fixReason({ title: 'Tidy', headRefName: 'tidy', closingIssueLabels: [['enhancement', 'ui']] }), undefined, 'a feature issue');
  assert.equal(fixReason({ title: 'Tidy', headRefName: 'tidy', closingIssueLabels: [[]] }), undefined, 'an unlabelled issue');
  assert.equal(fixReason({ title: 'Tidy', headRefName: 'tidy' }), undefined);
});

void test('bug labels and grab-bag titles', () => {
  for (const label of ['bug', 'Bug', 'type: bug', 'regression', 'P1-crash', 'Security', 'defect', 'incident', 'hotfix', 'kind/bugs']) assert.ok(isBugLabel(label), label);
  for (const label of ['enhancement', 'debug-tools', 'feature', 'securityguard', 'documentation']) assert.ok(!isBugLabel(label), label);
  // With a conventional-commit type, only the type decides.
  assert.ok(titleIsFix('fix: keep the content sweep running when a page fails'));
  assert.ok(titleIsFix('fix(api): crash on an empty body'));
  assert.ok(titleIsFix('Hotfix: reject expired tokens'));
  assert.ok(titleIsFix('revert!: undo the cache'));
  assert.ok(!titleIsFix('feat: add the fix desk to triage'), 'fix as a noun in a feature');
  // A prefix is only a hint: a fix verb after it counts (what the origin changed decides, in the pipeline).
  assert.ok(titleIsFix('test: fix 6 smoke cases'));
  assert.ok(!titleIsFix('feat: add fix desk triage'), 'fix as part of a name');
  assert.ok(!titleIsFix('Add fixdesk bot'));
  assert.ok(titleIsFix('Fix crash when the session is missing'), 'no prefix');
  assert.ok(!titleIsFix('refactor(fix): split the fix desk'));
  assert.equal(fixReason({ title: 'feat: add fix desk', headRefName: 'feat/fix-desk' }), undefined, 'the branch does not overrule a typed title');
  // Without one, the title must start with a fix word.
  assert.ok(titleIsFix('Fix crash on resume, and add a test'));
  assert.ok(titleIsFix('Fixes #3'));
  assert.ok(titleIsFix('Revert "Add cache"'));
  assert.ok(!titleIsFix('Overview morning page, GitHub permission handling, and stall fixes'));
  assert.ok(!titleIsFix('Add triage page and fix spacing'));
  assert.ok(!titleIsFix('Fixture cleanup'));
  assert.equal(fixReason({ title: 'Overview page, and stall fixes', headRefName: 'fix-stalls' }), 'branch', 'branch words stay');
  // A merge is never a fix; a prefix typed as something else only outweighs a branch word.
  assert.equal(fixReason({ title: 'Merge branch develop into release', headRefName: 'fix/x', closingIssueLabels: [['bug']] }), undefined);
  assert.equal(fixReason({ title: 'chore: develop catch-up 186', headRefName: 'fix/catch-up' }), undefined, 'a typed title outweighs the branch');
  assert.equal(fixReason({ title: 'Develop catch-up 186', headRefName: 'fix/catch-up' }), 'branch', 'without a type the branch counts');
  assert.equal(fixReason({ title: 'chore: develop catch-up 186', closingIssueLabels: [['bug']] }), 'issue', 'a hint, not a veto');
  assert.equal(fixReason({ title: 'fix(api): crash on empty body' }), 'title');
  assert.ok(!notAFix('Merged fixes are kept'), 'a word that starts with merge is no merge');
});

const card = (number: number, line: number, extra: Partial<FenceCard['origin']> = {}): FenceCard => ({
  id: `a.ts:${line}:0:if`,
  path: 'a.ts',
  line,
  kind: 'if',
  guard: 'if (!x) return;',
  commit: SHA,
  origin: { number, title: `Fix ${number}`, url: `https://github.com/o/r/pull/${number}`, mergedAt: '2026-08-01T00:00:00Z', reason: 'title', ...extra },
});

void test('words: the age, the card line and the Brief line', () => {
  const now = Date.parse('2026-12-11T00:00:00Z');
  assert.equal(fenceAge('2026-12-10T12:00:00Z', now), 'today');
  assert.equal(fenceAge('2026-12-01T00:00:00Z', now), '10 days ago');
  assert.equal(fenceAge('2026-08-01T00:00:00Z', now), '4 months ago');
  assert.equal(fenceAge('2023-06-01T00:00:00Z', now), '3 years ago');
  assert.equal(fenceAge('not a date', now), 'earlier');
  assert.equal(fenceAddedText(card(312, 4), now), 'Added 4 months ago in #312');
  assert.equal(fenceLineText([]), undefined);
  assert.equal(fenceLineText([card(312, 4)]), 'This PR removes an earlier fix');
  // Two guards from one PR are one fix.
  const cards = [card(312, 4), card(312, 9), card(298, 20)];
  assert.equal(fenceLineText(cards), 'This PR removes 2 earlier fixes');
  assert.deepEqual(fenceLineItems(cards).map((item) => [item.number, item.card.line]), [[312, 4], [298, 20]]);
});

void test('readFenceCards keeps well-formed cards only, with a GitHub link', () => {
  const good = card(1, 2);
  assert.deepEqual(readFenceCards([good]), [good]);
  // An id that names another place is rebuilt from the card's own.
  assert.equal(readFenceCards([{ ...good, id: 'elsewhere' }])[0].id, 'a.ts:2:0:if');
  assert.deepEqual(readFenceCards([{ ...good, origin: { ...good.origin, url: 'javascript:alert(1)' } }, { ...good, kind: 'loop' }, null, 'x']), []);
  assert.deepEqual(readFenceCards('nope'), []);
});

void test('readFencesRequest checks what IPC delivers', () => {
  const request = readFencesRequest({ url: 'https://github.com/o/r/pull/1', baseSha: SHA, headSha: SHA, files: [{ path: 'a.ts', status: 'modified', patch: '@@', previousPath: 'b.ts' }], automatic: true });
  assert.deepEqual(request.files, [{ path: 'a.ts', status: 'modified', previousPath: 'b.ts', patch: '@@' }]);
  assert.throws(() => readFencesRequest({ url: 'x', baseSha: 'main', headSha: SHA, files: [] }));
  assert.throws(() => readFencesRequest({ url: 'x', baseSha: SHA, headSha: SHA, files: [{ status: 'modified' }] }));
});

void test('parseBlameLine reads one porcelain line, and refuses a boundary commit', () => {
  const porcelain = `${SHA} 12 40 1\nauthor A\nsummary Fix\nfilename src/old.ts\n\tif (!x) return;\n`;
  assert.deepEqual(parseBlameLine(porcelain), { commit: SHA, line: 12, path: 'src/old.ts' });
  assert.equal(parseBlameLine(`${SHA} 12 40 1\nboundary\nfilename src/old.ts\n\tx\n`), undefined);
  assert.equal(parseBlameLine(`${'0'.repeat(40)} 1 1 1\nfilename a\n\tx\n`), undefined, 'not committed yet');
  assert.equal(parseBlameLine('fatal: no such path'), undefined);
});

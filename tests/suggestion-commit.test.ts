import test from 'node:test';
import assert from 'node:assert/strict';
import {
  batchProblem,
  batchSummary,
  coAuthorTrailer,
  splitCommitMessage,
  suggestionApplyProblem,
  suggestionCommitMessage,
  threadSuggestion,
  validateSuggestionRequest,
  validateSuggestionWrite,
  SUGGESTION_BATCH_LIMIT,
  type ThreadSuggestion,
} from '../lib/suggestion-commit';

const hunk = ['@@ -1,2 +1,3 @@', ' first', '-old', '+second', '+third'].join('\n');
const thread = {
  id: 'T1',
  path: 'src/a.ts',
  line: 3,
  startLine: 2,
  diffSide: 'RIGHT' as const,
  startDiffSide: 'RIGHT' as const,
  isOutdated: false,
};
const comment = {
  id: 'C1',
  body: '```suggestion\none\n```\n\nor\n\n```suggestion\ntwo\n```',
  diffHunk: hunk,
  originalLine: 3,
  originalStartLine: 2,
};
const at = (overrides: Partial<ThreadSuggestion>): ThreadSuggestion => ({
  threadId: 'T1',
  commentId: 'C1',
  block: 0,
  path: 'src/a.ts',
  startLine: 2,
  line: 3,
  ...overrides,
});

void test('Apply is offered only on a current thread whose original lines are known', () => {
  assert.equal(suggestionApplyProblem(thread, comment, 0), undefined);
  assert.equal(suggestionApplyProblem(thread, comment, 1), undefined, 'each block is its own alternative');
  assert.match(suggestionApplyProblem(thread, comment, 2) ?? '', /isn’t in the comment/);
  assert.match(suggestionApplyProblem({ ...thread, isOutdated: true }, comment, 0) ?? '', /earlier revision/);
  assert.match(suggestionApplyProblem({ ...thread, line: null }, comment, 0) ?? '', /earlier revision/);
  assert.match(suggestionApplyProblem(thread, { ...comment, diffHunk: undefined }, 0) ?? '', /aren’t available/);
  // The thread now spans three lines; the suggestion was written for two.
  assert.match(suggestionApplyProblem({ ...thread, startLine: 1 }, comment, 0) ?? '', /lines changed/);
  assert.match(suggestionApplyProblem(thread, { ...comment, pullRequestReview: { id: 'R', state: 'PENDING' } }, 0) ?? '', /isn’t on GitHub yet/);
  assert.match(suggestionApplyProblem(thread, { ...comment, sending: true }, 0) ?? '', /isn’t on GitHub yet/);
  assert.match(suggestionApplyProblem(thread, { ...comment, body: '```suggestion\none' }, 0) ?? '', /isn’t closed/);
  assert.match(suggestionApplyProblem(thread, { ...comment, body: '```suggestion\nsecond\nthird\n```' }, 0) ?? '', /nothing to apply/);
  assert.deepEqual(threadSuggestion(thread, comment, 1), at({ block: 1 }));
  assert.equal(threadSuggestion({ ...thread, isOutdated: true }, comment, 0), undefined);
});

void test('a batch holds one alternative per comment and no overlapping lines', () => {
  assert.equal(batchProblem([], at({})), undefined);
  assert.equal(batchProblem([at({})], at({})), undefined, 'already in it');
  assert.match(batchProblem([at({})], at({ block: 1 })) ?? '', /Another alternative from this comment/);
  const other = { threadId: 'T2', commentId: 'C2' };
  assert.match(batchProblem([at({})], at({ ...other, startLine: 3, line: 4 })) ?? '', /lines 3–4, which overlaps a suggestion in the batch on lines 2–3/);
  assert.equal(batchProblem([at({})], at({ ...other, startLine: 1, line: 1 })), undefined, 'adjacent lines do not overlap');
  assert.equal(batchProblem([at({})], at({ ...other, startLine: 4, line: 4 })), undefined);
  assert.equal(batchProblem([at({})], at({ ...other, path: 'src/b.ts' })), undefined, 'the same lines of another file');
  const full = Array.from({ length: SUGGESTION_BATCH_LIMIT }, (_, i) => at({ commentId: `C${i + 10}`, startLine: i * 10 + 100, line: i * 10 + 100 }));
  assert.match(batchProblem(full, at({ ...other, path: 'src/c.ts' })) ?? '', /at most 50/);
  assert.equal(batchSummary([at({}), at({ commentId: 'C2', startLine: 9, line: 9 }), at({ commentId: 'C3', path: 'src/b.ts' })]), '3 suggestions in 2 files');
  assert.equal(batchSummary([at({})]), '1 suggestion in 1 file');
});

void test('GitHub’s default messages, with one noreply trailer per author whose id is known', () => {
  assert.equal(
    suggestionCommitMessage([{ login: 'octo', databaseId: 5 }]),
    'Apply suggestion from @octo\n\nCo-authored-by: octo <5+octo@users.noreply.github.com>'
  );
  assert.equal(suggestionCommitMessage([{ login: 'octo' }]), 'Apply suggestion from @octo', 'no id, no trailer');
  assert.equal(suggestionCommitMessage([{ login: 'me', databaseId: 1 }], 'me'), 'Apply suggestion from @me', 'your own suggestion');
  assert.equal(
    suggestionCommitMessage([{ login: 'a', databaseId: 1 }, { login: 'b', databaseId: 2 }, { login: 'a', databaseId: 1 }, null]),
    'Apply suggestions from code review\n\nCo-authored-by: a <1+a@users.noreply.github.com>\nCo-authored-by: b <2+b@users.noreply.github.com>'
  );
  assert.equal(coAuthorTrailer({ login: 'bad login', databaseId: 3 }), undefined);
  assert.equal(coAuthorTrailer({ login: 'ok', databaseId: 0 }), undefined);
  assert.deepEqual(splitCommitMessage('Title\r\n\r\nBody line\nCo-authored-by: x'), { headline: 'Title', body: 'Body line\nCo-authored-by: x' });
  assert.deepEqual(splitCommitMessage('  Only  '), { headline: 'Only', body: '' });
});

void test('requests are checked where they cross into main', () => {
  const pick = { threadId: 'PRRT_kwDO1', commentId: 'PRRC_kwDO2', block: 0 };
  validateSuggestionRequest({ prUrl: 'https://github.com/o/r/pull/1', picks: [pick] });
  assert.throws(() => validateSuggestionRequest({ prUrl: 'x', picks: [] }), /a suggestion or an edit/);
  assert.throws(() => validateSuggestionRequest({ prUrl: 'x', picks: Array.from({ length: 51 }, () => pick) }), /1–50/);
  // Quick edits (#405, phase 6): files only, never contents, and each once.
  validateSuggestionRequest({ prUrl: 'x', picks: [], edits: ['src/a.ts'] });
  assert.throws(() => validateSuggestionRequest({ prUrl: 'x', picks: [], edits: ['../a.ts'] }), /edits in this request/);
  assert.throws(() => validateSuggestionRequest({ prUrl: 'x', picks: [], edits: ['a.ts', 'a.ts'] }), /listed once/);
  assert.throws(() => validateSuggestionRequest({ prUrl: 'x', picks: [{ ...pick, block: -1 }] }), /not valid/);
  assert.throws(() => validateSuggestionRequest({ prUrl: 'x', picks: [{ ...pick, threadId: 'a b' }] }), /not valid/);
  assert.throws(() => validateSuggestionRequest({ prUrl: 'x', picks: [pick, { ...pick, block: 1 }] }), /one suggestion from each comment/);
  assert.throws(() => validateSuggestionWrite({ prUrl: 'x', picks: [pick], headSha: 'abc', message: 'm' }), /head commit/);
  assert.throws(() => validateSuggestionWrite({ prUrl: 'x', picks: [pick], headSha: 'a'.repeat(40), message: '  ' }), /commit message/);
  assert.throws(() => validateSuggestionWrite({ prUrl: 'x', picks: [pick], headSha: 'a'.repeat(40), message: 'Apply' }), /confirmed change/);
  validateSuggestionWrite({ prUrl: 'x', picks: [pick], headSha: 'a'.repeat(40), message: 'Apply', digest: 'b'.repeat(64) });
});

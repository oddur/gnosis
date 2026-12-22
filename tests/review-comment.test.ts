import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePatchValidLines } from '../lib/diff-lines';
import { closeReviewComment, commentAnchor, commentPlaceOf, openReviewComment, validCommentRange, reviewCommentOpen } from '../lib/review-comment';

/** Enter comments on the item under review (lib/review-comment.ts). */

// Two hunks: lines 3–4 replaced in the first, 20–22 added in the second; old line 30 deleted in the third.
const hunks = [
  { oldStart: 1, newStart: 1, rows: [{ type: ' ' }, { type: ' ' }, { type: '-' }, { type: '+' }, { type: '+' }, { type: ' ' }] as const },
  { oldStart: 18, newStart: 19, rows: [{ type: ' ' }, { type: '+' }, { type: '+' }, { type: '+' }, { type: ' ' }] as const },
  { oldStart: 29, newStart: 33, rows: [{ type: ' ' }, { type: '-' }, { type: ' ' }] as const },
];

void test("a symbol's comment covers its changed lines on its side, in its first hunk with changes", () => {
  // Its new lines in one hunk: the range from the first to the last.
  assert.deepEqual(commentAnchor({ lines: ['b3', 'a3', 'a4'], hunks }), { line: 4, startLine: 3, side: 'RIGHT' });
  // Across two hunks: a GitHub range cannot span them, so the first hunk's.
  assert.deepEqual(commentAnchor({ lines: ['a3', 'a4', 'a20', 'a21'], hunks }), { line: 4, startLine: 3, side: 'RIGHT' });
  // One line: no range.
  assert.deepEqual(commentAnchor({ lines: ['a21'], hunks }), { line: 21, side: 'RIGHT' });
});

void test('a removed symbol comments on the old side; the top level on its first line; a file on its first change', () => {
  assert.deepEqual(commentAnchor({ lines: ['b30'], hunks }), { line: 30, side: 'LEFT' }, 'Removed: the LEFT side');
  assert.deepEqual(commentAnchor({ lines: ['a20', 'a21', 'a22'], first: true, hunks }), { line: 20, side: 'RIGHT' }, 'Top level: its first changed line');
  assert.deepEqual(commentAnchor({ hunks }), { line: 3, side: 'LEFT' }, "A file without symbols: its first changed line, as the diff orders them");
  assert.equal(commentAnchor({ lines: ['a99'], hunks }), undefined, 'Nothing of it in the diff: nowhere to comment');
  assert.equal(commentAnchor({ hunks: undefined }), undefined, 'No patch');
});

void test('a composer opened for the item under review hands back how it closed, once', () => {
  const closed: string[] = [];
  assert.equal(reviewCommentOpen(), false);
  openReviewComment((how) => closed.push(how));
  assert.equal(reviewCommentOpen(), true);
  closeReviewComment('next');
  closeReviewComment('cancelled');
  assert.deepEqual(closed, ['next'], 'A composer opened elsewhere closes without it');
});

void test('a gutter selection places its comment at its last line, as Changes and Explanation diffs both do', () => {
  // One line: no range.
  assert.deepEqual(commentPlaceOf({ start: 7, end: 7, side: 'additions' }), { line: 7, side: 'RIGHT' });
  // Dragged down or up: the same range, ending at its last line.
  assert.deepEqual(commentPlaceOf({ start: 3, end: 6, side: 'additions' }), { line: 6, startLine: 3, side: 'RIGHT' });
  assert.deepEqual(commentPlaceOf({ start: 6, end: 3, side: 'additions', endSide: 'additions' }), { line: 6, startLine: 3, side: 'RIGHT' });
  // Deleted lines: the old side.
  assert.deepEqual(commentPlaceOf({ start: 10, end: 12, side: 'deletions' }), { line: 12, startLine: 10, side: 'LEFT' });
  // A context line with no side reads as the new side.
  assert.deepEqual(commentPlaceOf({ start: 4, end: 4 }), { line: 4, side: 'RIGHT' });
  // Across a changed block, either way: old line to new line, which only a local note takes.
  assert.deepEqual(commentPlaceOf({ start: 3, end: 5, side: 'deletions', endSide: 'additions' }), { line: 5, startLine: 3, side: 'RIGHT', startSide: 'LEFT' });
  assert.deepEqual(commentPlaceOf({ start: 5, end: 3, side: 'additions', endSide: 'deletions' }), { line: 5, startLine: 3, side: 'RIGHT', startSide: 'LEFT' });
});

void test('a range comment goes only on lines of the patch, on its side, as GitHub takes it', () => {
  // Two hunks: new lines 1–4 (old 1–3), then new 20–22 (old 19–20). Lines 5–19 are a gap the patch leaves out.
  const lines = parsePatchValidLines(
    ['@@ -1,3 +1,4 @@', ' a', '-b', '+B', '+C', ' d', '@@ -19,2 +20,3 @@', ' x', '+y', ' z'].join('\n')
  );
  assert.equal(validCommentRange({ startLine: 2, line: 4, side: 'RIGHT' }, lines), true);
  assert.equal(validCommentRange({ startLine: 1, line: 3, side: 'LEFT' }, lines), true);
  // Across the gap, or past the hunk into revealed context: refused.
  assert.equal(validCommentRange({ startLine: 3, line: 20, side: 'RIGHT' }, lines), false);
  assert.equal(validCommentRange({ startLine: 21, line: 23, side: 'RIGHT' }, lines), false);
  // Old line 4 is not in the patch.
  assert.equal(validCommentRange({ startLine: 3, line: 4, side: 'LEFT' }, lines), false);
  // Upside down: refused.
  assert.equal(validCommentRange({ startLine: 4, line: 2, side: 'RIGHT' }, lines), false);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collapseTargets, foldFiles, foldOf, newJump, resetFolds, syncFolds, unfoldFile } from '../lib/changes-folds';
import { effectiveFileKinds, pathFileKinds } from '../lib/file-kinds';

interface File {
  path: string;
  viewed: boolean;
  /** The reader's own classification, as a file kind override. */
  test?: boolean;
}
const files: File[] = [
  { path: 'src/worker.ts', viewed: true },
  { path: 'src/worker.test.ts', viewed: false },
  { path: 'tests/queue.spec.ts', viewed: true },
  { path: 'src/new.ts', viewed: false },
  // Not a test by its path, but the reader says it is; and a test by its path the reader says is not.
  { path: 'src/fixtures.ts', viewed: false, test: true },
  { path: 'src/test-utils.test.ts', viewed: false, test: false },
];
const read = {
  key: (file: File) => `rev:${file.path}`,
  viewed: (file: File) => file.viewed,
  test: (file: File) => effectiveFileKinds(pathFileKinds(file.path), file.test === undefined ? undefined : { test: file.test }).test.value,
};

void test('Collapse viewed files folds every file marked Viewed, and only those', () => {
  assert.deepEqual(collapseTargets(files, 'viewed', read), ['rev:src/worker.ts', 'rev:tests/queue.spec.ts']);
});

void test('Collapse test files folds every file the test signal marks, with the reader overrides', () => {
  assert.deepEqual(collapseTargets(files, 'tests', read), ['rev:src/worker.test.ts', 'rev:tests/queue.spec.ts', 'rev:src/fixtures.ts']);
  assert.deepEqual(collapseTargets([], 'tests', read), []);
});

void test('a fold lasts until the file is opened, and a second fold closes it again', () => {
  resetFolds();
  const unviewed = () => false;
  assert.equal(foldOf('view', 'rev:a', false), 0);
  assert.equal(foldFiles('view', ['rev:a', 'rev:b'], unviewed), 2);
  const first = foldOf('view', 'rev:a', false);
  assert.ok(first > 0);
  assert.equal(foldOf('view', 'rev:b', false), first);
  assert.equal(foldOf('view', 'rev:c', false), 0, 'files the action did not name stay open');
  assert.equal(foldOf('other view', 'rev:a', false), 0, 'another view of the file is not folded');
  assert.equal(foldOf(undefined, 'rev:a', false), 0);
  unfoldFile('view', 'rev:a');
  assert.equal(foldOf('view', 'rev:a', false), 0, 'opening a file unfolds it');
  assert.equal(foldOf('view', 'rev:b', false), first, 'and only that file');
  foldFiles('view', ['rev:b'], unviewed);
  assert.ok(foldOf('view', 'rev:b', false) > first, 'folding again is a new fold, which closes a file a jump opened');
  assert.equal(foldFiles('view', [], unviewed), 0);
  resetFolds();
});

void test('a change to the Viewed mark, by any path, ends the fold; so do a new revision and closing the view', () => {
  resetFolds();
  const viewed = new Set(['rev:v']);
  const isViewed = (key: string) => viewed.has(key);
  foldFiles('view', ['rev:v', 'rev:t', 'rev:old'], isViewed);
  // Unviewed elsewhere (the tree, an undo): it reads unfolded at once, and stays so when marked again.
  viewed.delete('rev:v');
  assert.equal(foldOf('view', 'rev:v', false), 0);
  syncFolds('view', isViewed, new Set(['rev:v', 'rev:t']));
  viewed.add('rev:v');
  assert.equal(foldOf('view', 'rev:v', true), 0, 'a mark changed twice does not bring the fold back');
  assert.equal(foldOf('view', 'rev:old', false), 0, 'a file of an older revision is dropped');
  assert.ok(foldOf('view', 'rev:t', false) > 0, 'the rest stay folded');
  syncFolds('view', isViewed);
  assert.equal(foldOf('view', 'rev:t', false), 0, 'the view closed');
});

void test('a jump seen again as the file mounts again is not new: a fold made since stays', () => {
  resetFolds();
  const jump = { line: 12 };
  assert.equal(newJump('view', 'rev:a', jump), true);
  assert.equal(newJump('view', 'rev:a', jump), false, 'the same jump, as the file mounts again');
  assert.equal(newJump('view', 'rev:a', { line: 12 }), true, 'a new jump to the same line');
  assert.equal(newJump('other view', 'rev:a', jump), true);
  assert.equal(newJump(undefined, 'rev:a', jump), true);
  syncFolds('view', () => false);
  assert.equal(newJump('view', 'rev:a', jump), true, 'the view closed');
  resetFolds();
});

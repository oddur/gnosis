import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collapseTargets, foldFiles, foldOf, resetFolds, unfoldFile } from '../lib/changes-folds';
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
  assert.equal(foldOf('rev:a'), 0);
  assert.equal(foldFiles(['rev:a', 'rev:b']), 2);
  const first = foldOf('rev:a');
  assert.ok(first > 0);
  assert.equal(foldOf('rev:b'), first);
  assert.equal(foldOf('rev:c'), 0, 'files the action did not name stay open');
  unfoldFile('rev:a');
  assert.equal(foldOf('rev:a'), 0, 'opening a file unfolds it');
  assert.equal(foldOf('rev:b'), first, 'and only that file');
  foldFiles(['rev:b']);
  assert.ok(foldOf('rev:b') > first, 'folding again is a new fold, which closes a file a jump opened');
  assert.equal(foldFiles([]), 0);
  resetFolds();
  assert.equal(foldOf('rev:b'), 0);
});

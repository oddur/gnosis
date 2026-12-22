import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commonDirectory, fileListSummary, pathUnder } from '../lib/file-list-summary';

const seedApi = [
  'services/seed-api/src/services/user_events/notification_category.rs',
  'services/seed-api/src/cache/mod.rs',
  'services/seed-api/docs/operations.md',
];

void test('a long file list folds to its count and the directory every file is in', () => {
  assert.equal(fileListSummary(seedApi), '3 files in services/seed-api');
  assert.equal(fileListSummary(['src/a.ts', 'lib/b.ts']), '2 files');
  assert.equal(fileListSummary(['src/queue.ts']), '1 file in src');
  assert.equal(fileListSummary(['README.md', 'LICENSE']), '2 files');
});

void test('the shared directory is whole path segments, never part of a name', () => {
  assert.equal(commonDirectory(['src/cache/mod.rs', 'src/cachet/mod.rs']), 'src');
  assert.equal(commonDirectory(['a/b/c.ts', 'a/b/d/e.ts']), 'a/b');
  assert.equal(commonDirectory([]), '');
});

void test('rows read relative to the shared directory, and keep their full path otherwise', () => {
  assert.equal(pathUnder('services/seed-api', seedApi[1]), 'src/cache/mod.rs');
  assert.equal(pathUnder('', 'src/a.ts'), 'src/a.ts');
  assert.equal(pathUnder('src', 'srcx/a.ts'), 'srcx/a.ts');
});

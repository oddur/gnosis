import assert from 'node:assert/strict';
import { test } from 'node:test';
import { triageFiles, triagePreview, withCachedExcerpts } from '../lib/triage-preview';

void test('Triage shows a single hunk from the first readable file with its own line numbers', () => {
  const sample = triagePreview([
    { path: 'image.png' },
    { filename: 'empty.txt', patch: '@@ -4,1 +4,1 @@\n unchanged' },
    { filename: 'app.ts', patch: '@@ -7 +8,2 @@ context\r\n-old\r\n+new\r\n+next\r\n@@ -30 +31 @@\n-a\n+b' },
  ]);
  assert.equal(sample?.filePath, 'app.ts');
  assert.equal(sample.hunkHeader, '@@ -7,1 +8,2 @@');
  assert.equal(sample.content, '-old\n+new\n+next');
});

void test('Triage limits the excerpt, counts context on both sides and skips oversized lines', () => {
  const sample = triagePreview([
    { path: 'vendor.js', patch: '@@ -1 +1 @@\n+' + 'x'.repeat(5000) },
    { path: 'code.ts', patch: '@@ -20,2 +20,51 @@\n context\n-old\n' + '+new\n'.repeat(50) },
  ]);
  assert.equal(sample?.filePath, 'code.ts');
  assert.equal(sample.hunkHeader, '@@ -20,2 +20,9 @@');
  assert.equal(sample.content.split('\n').length, 10);
});

void test('No patch or no usable hunk leaves the file list intact', () => {
  assert.equal(triagePreview([{ path: 'archive.zip' }, { path: 'bad', patch: 'unknown' }]), undefined);
  assert.equal(triagePreview([{ path: 'old', patch: '@@ -1 +0,0 @@\n-gone' }])?.hunkHeader, '@@ -1,1 +0,0 @@');
});

void test('Triage pages keep the file order and cannot borrow an excerpt from another path', () => {
  const files = triageFiles([
    { filename: 'app.ts', patch: '@@ -1 +1 @@\n-old\n+new' },
    { filename: 'icon.png' },
    { filename: 'index.ts' },
  ]);
  const pages = withCachedExcerpts(files, [
    { path: 'index.ts', patch: '@@ -5 +5 @@\n-before\n+after' },
    { path: 'extra.ts', patch: '@@ -1 +1 @@\n-first\n+last' },
    { path: 'app.ts', patch: '@@ -1 +1 @@\n-stale\n+stale' },
  ]);
  assert.deepEqual(pages.map(({ path, excerpt }) => [path, excerpt?.content]), [
    ['app.ts', '-old\n+new'],
    ['icon.png', undefined],
    ['index.ts', '-before\n+after'],
  ]);
  assert.equal(pages[2].excerpt?.filePath, 'index.ts');
  assert.equal('patch' in files[0], false);
});

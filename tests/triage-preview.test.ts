import assert from 'node:assert/strict';
import { test } from 'node:test';
import { triagePreview } from '../lib/triage-preview';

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

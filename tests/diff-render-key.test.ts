import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileDiffMetadata } from '@pierre/diffs';
import type { DiffRow, GapHunk } from '../lib/diff-gaps';
import { diffRenderCacheKey, patchDigest, type DiffRenderKeyInput } from '../lib/diff-render-key';
import { hunkSlices, sliceCacheId } from '../lib/diff-gaps';

const PATCH = 'diff --git a/source b/source\n--- a/source\n+++ b/source\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n';
const base: DiffRenderKeyInput = { digest: patchDigest(PATCH), name: 'src/a.ts', flatTokens: true, overflow: 'scroll' };

void test('the same inputs give the same key', () => {
  assert.equal(patchDigest(PATCH), patchDigest(PATCH.slice()));
  assert.equal(diffRenderCacheKey(base), diffRenderCacheKey({ ...base }));
  // Unset optional inputs and explicit undefined are the same diff.
  assert.equal(diffRenderCacheKey(base), diffRenderCacheKey({ ...base, prevName: undefined, lang: undefined, disableLineMatching: undefined }));
});

void test('a different patch gives a different key', () => {
  const variants = [
    PATCH.replace('+c', '+d'), // one character of a changed line
    PATCH.replace(' a\n', ' A\n'), // a context line
    PATCH.replace('@@ -1,2 +1,2 @@', '@@ -5,2 +5,2 @@'), // the same rows at other line numbers
    PATCH.replace('-b\n+c', '+c\n-b'), // the same rows in another order
    `${PATCH}\\ No newline at end of file\n`, // a missing final line feed
    PATCH.replace(' a\n', ' a \n'), // whitespace only
    PATCH.replace('\n', '\r\n'), // a line ending
  ];
  const keys = new Set([diffRenderCacheKey(base), ...variants.map((patch) => diffRenderCacheKey({ ...base, digest: patchDigest(patch) }))]);
  assert.equal(keys.size, variants.length + 1);
  // Across many small patches that differ in one row, no two digests meet.
  const digests = new Set(Array.from({ length: 20_000 }, (_, i) => patchDigest(`@@ -1 +1 @@\n-x\n+${i}\n`)));
  assert.equal(digests.size, 20_000);
});

void test('each input that changes the drawn lines changes the key', () => {
  const key = diffRenderCacheKey(base);
  const changed: Partial<DiffRenderKeyInput>[] = [
    { name: 'src/a.py' }, // another grammar
    { name: 'src/b.ts' }, // another file
    { prevName: 'src/old.ts' },
    { lang: 'python' },
    { flatTokens: false }, // lines keep their token spans
    { overflow: 'wrap' }, // wrapped lines are never flattened
    { disableLineMatching: true },
  ];
  for (const change of changed) assert.notEqual(diffRenderCacheKey({ ...base, ...change }), key, JSON.stringify(change));
  // Names are quoted, so a separator inside one cannot imitate another field.
  assert.notEqual(
    diffRenderCacheKey({ ...base, name: 'a', prevName: 'b' }),
    diffRenderCacheKey({ ...base, name: 'a","b', prevName: undefined })
  );
});

void test('a flattened render and a wrapped render never share a key', () => {
  // lib/diff-token-flatten.ts rewrites the cached lines in place when flat tokens are on and lines do not wrap.
  const flat = diffRenderCacheKey({ ...base, flatTokens: true, overflow: 'scroll' });
  assert.notEqual(flat, diffRenderCacheKey({ ...base, flatTokens: true, overflow: 'wrap' }));
  assert.notEqual(flat, diffRenderCacheKey({ ...base, flatTokens: false, overflow: 'scroll' }));
  // Overflow matters only through flattening: scroll and the default render the same lines.
  assert.equal(flat, diffRenderCacheKey({ ...base, flatTokens: true, overflow: undefined }));
  assert.equal(diffRenderCacheKey({ ...base, flatTokens: false, overflow: 'wrap' }), diffRenderCacheKey({ ...base, flatTokens: false, overflow: 'scroll' }));
});

void test('hunk slices carry the digest of the exact patch each one parsed', () => {
  const parsed: string[] = [];
  const parse = (patch: string) => {
    parsed.push(patch);
    return { name: 'source', hunks: [] } as unknown as FileDiffMetadata;
  };
  const rows3: DiffRow[] = [{ type: ' ', text: 'a' }, { type: '-', text: 'b' }, { type: '+', text: 'c' }];
  const hunk: GapHunk = { oldStart: 1, newStart: 1, rows: rows3, noEofOld: false, noEofNew: false };
  const [one] = hunkSlices('h0', { ...hunk, rows: [...hunk.rows] }, { name: 'src/a.ts' }, parse);
  assert.equal(one.digest, patchDigest(parsed[0]));
  const [same] = hunkSlices('h0', { ...hunk, rows: [...hunk.rows] }, { name: 'src/a.ts' }, parse);
  assert.equal(same.digest, one.digest);
  const [edited] = hunkSlices('h0', { ...hunk, rows: [hunk.rows[0], hunk.rows[1], { type: '+', text: 'd' }] }, { name: 'src/a.ts' }, parse);
  assert.notEqual(edited.digest, one.digest);
  const [moved] = hunkSlices('h0', { ...hunk, oldStart: 9, newStart: 9, rows: [...hunk.rows] }, { name: 'src/a.ts' }, parse);
  assert.notEqual(moved.digest, one.digest);
  const [added] = hunkSlices('h0', { ...hunk, rows: [...hunk.rows] }, { name: 'src/a.ts', status: 'added' }, parse);
  assert.notEqual(added.digest, one.digest);
  // Each window of a long hunk is its own patch.
  const rows: DiffRow[] = Array.from({ length: 500 }, (_, i) => ({ type: '+', text: `line ${i % 3}` }));
  const windows = hunkSlices('h1', { oldStart: 0, newStart: 1, rows, noEofOld: false, noEofNew: false }, { name: 'src/a.ts', status: 'added' }, parse, 200, 200);
  assert.equal(new Set(windows.map((w) => w.digest)).size, windows.length);
});

void test('slices are reused only for the same rows of the same file', () => {
  const rows: DiffRow[] = [{ type: ' ', text: 'a' }, { type: '+', text: 'b' }];
  const hunk: GapHunk = { oldStart: 1, newStart: 1, rows, noEofOld: false, noEofNew: false };
  const id = sliceCacheId('h0', hunk, { name: 'src/a.ts' });
  assert.equal(sliceCacheId('h0', { ...hunk, rows: [...rows] }, { name: 'src/a.ts' }), id);
  const others = [
    sliceCacheId('h0', hunk, { name: 'src/a.py' }), // another grammar
    sliceCacheId('h0', hunk, { name: 'src/a.ts', prevName: 'src/old.ts' }),
    sliceCacheId('h0', hunk, { name: 'src/a.ts', status: 'added' }), // another patch prefix
    sliceCacheId('h0', { ...hunk, rows: [rows[0], { type: '+', text: 'c' }] }, { name: 'src/a.ts' }),
    sliceCacheId('h0', { ...hunk, newStart: 2 }, { name: 'src/a.ts' }),
    sliceCacheId('h1', hunk, { name: 'src/a.ts' }),
  ];
  assert.equal(new Set([id, ...others]).size, others.length + 1);
});

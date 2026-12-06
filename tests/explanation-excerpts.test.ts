import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EXCERPT_MAX_LINES,
  normalizeNarrativeExcerpts,
  parseExcerptReference,
  resolveExcerpt,
  resolveExcerptFence,
} from '../lib/explanation-excerpts';
import type { DiffHunk } from '../lib/types';

const hunk = (filePath: string, hunkHeader: string, content: string, extra: Partial<DiffHunk> = {}): DiffHunk => ({
  filePath,
  hunkHeader,
  content,
  language: 'typescript',
  renderedHtml: '',
  ...extra,
});

// Old 1-3, new 1-8: line 2 is replaced by new lines 2-7.
const queue = hunk(
  'PR-121/src/queue.ts',
  '@@ -1,3 +1,8 @@',
  ' export async function dispatch(command) {\n-  return worker.run(command);\n+  const slot = await queue.acquire();\n+  try {\n+    return await worker.run(command);\n+  } finally {\n+    slot.release();\n+  }\n }'
);
// A second hunk further down the same file: old 40-42, new 45-46.
const later = hunk('PR-121/src/queue.ts', '@@ -40,3 +45,2 @@', ' close() {\n-  this.closed = true;\n }');

void test('excerpt references read new-side, single-line and base-side ranges', () => {
  assert.deepEqual(parseExcerptReference('src/a.ts:40-52'), { filePath: 'src/a.ts', side: 'after', start: 40, end: 52 });
  assert.deepEqual(parseExcerptReference(' src/a.ts:47 '), { filePath: 'src/a.ts', side: 'after', start: 47, end: 47 });
  assert.deepEqual(parseExcerptReference('src/a.ts:-30-34'), { filePath: 'src/a.ts', side: 'before', start: 30, end: 34 });
  assert.deepEqual(parseExcerptReference('src/a.ts:-30'), { filePath: 'src/a.ts', side: 'before', start: 30, end: 30 });
  assert.deepEqual(parseExcerptReference('C:/x/a.ts:3'), { filePath: 'C:/x/a.ts', side: 'after', start: 3, end: 3 });
  for (const bad of ['src/a.ts', 'src/a.ts:', 'src/a.ts:0', 'src/a.ts:9-3', ':4', 'src a.ts:4', 'src/a.ts:4-', 'src/a.ts:a-b'])
    assert.equal(parseExcerptReference(bad), undefined, bad);
});

void test('an excerpt inside a hunk keeps exactly its lines, with the deleted lines between them', () => {
  const inside = resolveExcerpt({ filePath: queue.filePath, side: 'after', start: 4, end: 6 }, [queue]);
  assert.ok(inside);
  assert.deepEqual(inside.hunks, [
    { header: '@@ -2,0 +4,3 @@', content: '+    return await worker.run(command);\n+  } finally {\n+    slot.release();' },
  ]);
  assert.equal(inside.additions, 3);
  assert.equal(inside.deletions, 0);
  // From the function line, the replaced line comes along.
  const replaced = resolveExcerpt({ filePath: queue.filePath, side: 'after', start: 1, end: 2 }, [queue]);
  assert.ok(replaced);
  assert.equal(replaced.hunks[0].content, ' export async function dispatch(command) {\n-  return worker.run(command);\n+  const slot = await queue.acquire();');
  assert.deepEqual([replaced.additions, replaced.deletions], [1, 1]);
});

void test('an excerpt that overlaps a hunk is clamped to it; one outside every hunk resolves to nothing', () => {
  const overlap = resolveExcerpt({ filePath: queue.filePath, side: 'after', start: 6, end: 30 }, [queue, later]);
  assert.deepEqual([overlap?.start, overlap?.end], [6, 8]);
  assert.equal(overlap?.hunks[0].content, '+    slot.release();\n+  }\n }');
  // Spanning both hunks: the one it overlaps most.
  const spanning = resolveExcerpt({ filePath: queue.filePath, side: 'after', start: 7, end: 46 }, [queue, later]);
  assert.deepEqual([spanning?.start, spanning?.end], [7, 8]);
  assert.equal(resolveExcerpt({ filePath: queue.filePath, side: 'after', start: 20, end: 30 }, [queue, later]), undefined);
  assert.equal(resolveExcerpt({ filePath: 'src/queue.ts', side: 'after', start: 2, end: 3 }, [queue]), undefined, 'the exact path, prefix included');
  assert.equal(resolveExcerpt({ filePath: queue.filePath, side: 'after', start: 2, end: 3 }, []), undefined);
});

void test('a base-side excerpt shows deleted code by its old lines', () => {
  const removed = resolveExcerpt({ filePath: later.filePath, side: 'before', start: 41, end: 41 }, [queue, later]);
  assert.ok(removed);
  assert.deepEqual(removed.hunks, [{ header: '@@ -41,1 +45,0 @@', content: '-  this.closed = true;' }]);
  assert.deepEqual([removed.additions, removed.deletions], [0, 1]);
  assert.equal(resolveExcerpt({ filePath: later.filePath, side: 'before', start: 45, end: 46 }, [later]), undefined, 'new numbers are not old ones');
});

void test('a long excerpt is capped', () => {
  const body = Array.from({ length: 30 }, (_, i) => `+line ${i + 1}`).join('\n');
  const added = hunk('src/new.ts', '@@ -0,0 +1,30 @@', body);
  const capped = resolveExcerpt({ filePath: 'src/new.ts', side: 'after', start: 3, end: 30 }, [added]);
  assert.deepEqual([capped?.start, capped?.end], [3, 3 + EXCERPT_MAX_LINES - 1]);
  assert.equal(capped?.hunks[0].content.split('\n').length, EXCERPT_MAX_LINES);
  // Saved whole-file hunks without markers read as added lines.
  const plain = hunk('src/plain.ts', '@@ -0,0 +1,3 @@', 'a\nb\nc');
  assert.equal(resolveExcerpt({ filePath: 'src/plain.ts', side: 'after', start: 2, end: 3 }, [plain])?.hunks[0].content, '+b\n+c');
});

void test('a sliced section shows only its slice and the context around it', () => {
  const rows = [' a', ' b', ' c', ' d', '-old1', '+new1', ' e', ' f', ' g', ' h', ' i', '-old2', '+new2', ' j'];
  const whole = hunk('src/s.ts', '@@ -1,13 +1,13 @@', rows.join('\n'), { lineRanges: [{ start: 11, end: 12 }], sliceId: 'x:1' });
  // new2 is new line 11; its slice shows new lines 8-12 (three rows of context above, one below).
  assert.ok(resolveExcerpt({ filePath: 'src/s.ts', side: 'after', start: 11, end: 11 }, [whole]));
  assert.equal(resolveExcerpt({ filePath: 'src/s.ts', side: 'after', start: 5, end: 5 }, [whole]), undefined, 'another slice’s change');
  assert.deepEqual(resolveExcerpt({ filePath: 'src/s.ts', side: 'after', start: 3, end: 10 }, [whole])?.start, 8);
});

void test('fences resolve only with one reference line', () => {
  assert.ok(resolveExcerptFence(`${queue.filePath}:4-5\n`, [queue]));
  assert.equal(resolveExcerptFence(`${queue.filePath}:4-5\n${queue.filePath}:6`, [queue]), undefined);
  assert.equal(resolveExcerptFence('  return await worker.run(command);', [queue]), undefined, 'code is not a reference');
  assert.equal(resolveExcerptFence('', [queue]), undefined);
});

void test('narratives keep resolved excerpts clamped, drop the rest and leave other fences alone', () => {
  const narrative = [
    'The slot is taken first.',
    '',
    '```excerpt',
    `${queue.filePath}:2-40`,
    '```',
    '',
    'Made-up code is dropped.',
    '',
    '```excerpt',
    'src/elsewhere.ts:1-3',
    '```',
    '',
    '```ts',
    '```excerpt',
    'not a fence here',
    '```',
    '',
    'Then it is released.',
    '',
    '```excerpt',
    `${queue.filePath}:6`,
    '```',
    '',
    'A third is one too many.',
    '',
    '```excerpt',
    `${queue.filePath}:4`,
    '```',
  ].join('\n');
  assert.equal(
    normalizeNarrativeExcerpts(narrative, [queue]),
    [
      'The slot is taken first.',
      '',
      '```excerpt',
      `${queue.filePath}:2-8`,
      '```',
      '',
      'Made-up code is dropped.',
      '',
      '```ts',
      '```excerpt',
      'not a fence here',
      '```',
      '',
      'Then it is released.',
      '',
      '```excerpt',
      `${queue.filePath}:6`,
      '```',
      '',
      'A third is one too many.',
    ].join('\n')
  );
  const plain = 'No excerpts.\n\n```ts\nconst a = 1;\n```';
  assert.equal(normalizeNarrativeExcerpts(plain, [queue]), plain);
  assert.equal(normalizeNarrativeExcerpts('Unclosed.\n\n```excerpt\nsrc/a.ts:1', [queue]), 'Unclosed.');
  // An unclosed fence loses its opening and reference lines only; the text after it stays.
  assert.equal(
    normalizeNarrativeExcerpts(`Before.\n\n\`\`\`excerpt\n${queue.filePath}:4\n\nAfter one.\n\nAfter two.`, [queue]),
    'Before.\n\n\nAfter one.\n\nAfter two.'
  );
  assert.equal(normalizeNarrativeExcerpts('Before.\n```excerpt\nAfter.', [queue]), 'Before.\nAfter.');
});

void test('a dropped fence keeps the paragraphs around it apart', () => {
  assert.equal(normalizeNarrativeExcerpts('One.\n```excerpt\nsrc/none.ts:1\n```\nTwo.', [queue]), 'One.\n\nTwo.');
  assert.equal(normalizeNarrativeExcerpts('One.\n\n```excerpt\nsrc/none.ts:1\n```\nTwo.', [queue]), 'One.\n\nTwo.');
  assert.equal(normalizeNarrativeExcerpts('One.\n\n```excerpt\nsrc/none.ts:1\n```\n\nTwo.', [queue]), 'One.\n\nTwo.');
});

void test('excerpts in quotes and nested lists count toward the limit', () => {
  const fence = (prefix: string, line: number) => [`${prefix}\`\`\`excerpt`, `${prefix}${queue.filePath}:${line}`, `${prefix}\`\`\``];
  const narrative = [
    'Intro.',
    ...fence('> ', 2),
    '',
    '- item',
    ...fence('    ', 3),
    '',
    ...fence('', 4),
  ].join('\n');
  assert.equal(
    normalizeNarrativeExcerpts(narrative, [queue]),
    ['Intro.', ...fence('> ', 2), '', '- item', ...fence('    ', 3)].join('\n')
  );
});

void test('the renderer resolves with the code column’s own context lines', () => {
  const rows = [' a', ' b', ' c', ' d', '-old1', '+new1', ' e', ' f', ' g', ' h', ' i', '-old2', '+new2', ' j'];
  const whole = hunk('src/s.ts', '@@ -1,13 +1,13 @@', rows.join('\n'), { lineRanges: [{ start: 11, end: 12 }], sliceId: 'x:1' });
  const ref = { filePath: 'src/s.ts', side: 'after' as const, start: 8, end: 8 };
  assert.ok(resolveExcerpt(ref, [whole]), 'three lines of context by default');
  assert.equal(resolveExcerpt(ref, [whole], { context: 1 }), undefined, 'one line of context hides line 8');
  assert.equal(resolveExcerpt({ ...ref, start: 10, end: 10 }, [whole], { context: 1 })?.start, 10);
});

void test('a cut that opens its hunk with added lines names the old line before it, not an added file', () => {
  const opens = hunk('src/m.ts', '@@ -10,2 +10,4 @@', '+a\n+b\n c\n d');
  assert.deepEqual(resolveExcerpt({ filePath: 'src/m.ts', side: 'after', start: 10, end: 11 }, [opens])?.hunks, [
    { header: '@@ -9,0 +10,2 @@', content: '+a\n+b' },
  ]);
  const created = hunk('src/n.ts', '@@ -0,0 +1,2 @@', '+a\n+b');
  assert.equal(resolveExcerpt({ filePath: 'src/n.ts', side: 'after', start: 1, end: 2 }, [created])?.hunks[0].header, '@@ -0,0 +1,2 @@');
});

void test("a section's details share its excerpt limit, and follow the same fail-closed rules", async () => {
  const { normalizeSectionExcerpts, countExcerpts, normalizeDetails, EXCERPT_MAX_PER_SECTION } = await import('../lib/explanation-excerpts');
  const fence = (ref: string) => '```excerpt\n' + ref + '\n```';
  const one = `Acquire first.\n\n${fence(`${queue.filePath}:2-3`)}`;
  const details = `- Release in finally.\n\n${fence(`${queue.filePath}:5-6`)}\n\n- Then close.\n\n${fence(`${queue.filePath}:4`)}`;
  const section = normalizeSectionExcerpts({ narrative: one, details }, [queue]);
  assert.equal(countExcerpts(section.narrative), 1);
  assert.equal(countExcerpts(section.details ?? ''), EXCERPT_MAX_PER_SECTION - 1, 'the details get what the narrative left');
  assert.match(section.details ?? '', /- Then close\./);
  // A narrative at the limit leaves the details none; a reference outside the section resolves to nothing.
  const full = normalizeSectionExcerpts({ narrative: `${one}\n\n${fence(`${queue.filePath}:7`)}`, details }, [queue]);
  assert.equal(countExcerpts(full.details ?? ''), 0);
  assert.equal(normalizeSectionExcerpts({ narrative: 'N', details: fence('src/elsewhere.ts:3') }, [queue]).details, undefined, 'nothing left means no details');
  assert.deepEqual(normalizeSectionExcerpts({ narrative: 'N' }, [queue]), { narrative: 'N' });
  assert.equal(normalizeDetails('  '), undefined);
  assert.equal(normalizeDetails(3), undefined);
  assert.equal(normalizeDetails(' - Edge case. '), '- Edge case.');
  assert.ok((normalizeDetails('- line\n'.repeat(2000)) ?? '').length <= 6000);
});

void test('malformed saved details are ignored, never thrown on', async () => {
  const { normalizeSectionExcerpts } = await import('../lib/explanation-excerpts');
  assert.deepEqual(normalizeSectionExcerpts({ narrative: 'N', details: null }, [queue]), { narrative: 'N' });
  assert.deepEqual(normalizeSectionExcerpts({ narrative: 'N', details: 7 }, [queue]), { narrative: 'N' });
});

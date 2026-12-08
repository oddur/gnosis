import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EXCERPT_MAX_LINES,
  EXCERPT_MAX_PER_SECTION,
  emptyExcerptStats,
  excerptTally,
  normalizeNarrativeExcerpts,
  normalizeSectionExcerpts,
  parseExcerptReference,
  resolveExcerpt,
  resolveExcerptFence,
} from '../lib/explanation-excerpts';
import { EXCERPT_DATA_LINES, EXCERPT_FOCUS_LINES, isControlBlock, isDataFile } from '../lib/explanation-excerpt-relevance';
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
    'The slot is released by `slot.release()`.',
    '',
    '```excerpt',
    `${queue.filePath}:6-40`,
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
    'Then `queue.acquire()` takes a slot.',
    '',
    '```excerpt',
    `${queue.filePath}:2`,
    '```',
    '',
    'A third, of `worker.run`, is one too many.',
    '',
    '```excerpt',
    `${queue.filePath}:4`,
    '```',
  ].join('\n');
  assert.equal(
    normalizeNarrativeExcerpts(narrative, [queue]),
    [
      'The slot is released by `slot.release()`.',
      '',
      '```excerpt',
      `${queue.filePath}:6-8`,
      '```',
      '',
      'Made-up code is dropped.',
      '',
      '```ts',
      '```excerpt',
      'not a fence here',
      '```',
      '',
      'Then `queue.acquire()` takes a slot.',
      '',
      '```excerpt',
      `${queue.filePath}:2`,
      '```',
      '',
      'A third, of `worker.run`, is one too many.',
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
    'Intro: `queue.acquire()`.',
    ...fence('> ', 2),
    '',
    '- item: `worker.run`, then `slot.release()`',
    ...fence('    ', 4),
    '',
    ...fence('', 6),
  ].join('\n');
  assert.equal(
    normalizeNarrativeExcerpts(narrative, [queue]),
    ['Intro: `queue.acquire()`.', ...fence('> ', 2), '', '- item: `worker.run`, then `slot.release()`', ...fence('    ', 4)].join('\n')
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
  const one = `Acquire first with \`queue.acquire()\`, then \`worker.run\`.\n\n${fence(`${queue.filePath}:2-3`)}`;
  const details = `- Release in \`slot.release()\`.\n\n${fence(`${queue.filePath}:5-6`)}\n\n- Then close.\n\n${fence(`${queue.filePath}:4`)}`;
  const section = normalizeSectionExcerpts({ narrative: one, details }, [queue]);
  assert.equal(countExcerpts(section.narrative), 1);
  assert.equal(countExcerpts(section.details ?? ''), EXCERPT_MAX_PER_SECTION - 1, 'the details get what the narrative left');
  assert.match(section.details ?? '', /- Then close\./);
  // A narrative at the limit leaves the details none; a reference outside the section resolves to nothing.
  const full = normalizeSectionExcerpts({ narrative: `${one}\n\n${fence(`${queue.filePath}:4`)}`, details }, [queue]);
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

// ── Relevance (lib/explanation-excerpt-relevance.ts): tied to its paragraph, short, not a repeat, no data blocks ──

const fenceOf = (ref: string) => '```excerpt\n' + ref + '\n```';
const added = (filePath: string, lines: readonly string[], language = 'typescript') =>
  hunk(filePath, `@@ -0,0 +1,${lines.length} @@`, lines.map((line) => `+${line}`).join('\n'), { language });
/** The section's text after the check, with what the check counted. */
function check(narrative: string, hunks: DiffHunk[]) {
  const stats = emptyExcerptStats();
  const text = normalizeSectionExcerpts({ narrative }, hunks, {}, { stats }).narrative;
  const refs = [...text.matchAll(/```excerpt\n(.+)\n```/g)].map((match) => match[1]);
  return { text, refs, stats };
}

// The real case: a navigation entry, and an excerpt of its whole config block.
const navigation = added(
  'PR-7/config/navigation.json',
  [
    '{',
    '  "entries": [',
    '    {',
    '      "id": "stock-transfer",',
    '      "label": "Stock transfer",',
    '      "route": "/inventory/transfer",',
    '      "icon": "truck",',
    '      "createsTransferOrder": false,',
    '      "requiresApproval": true,',
    '      "section": "inventory",',
    '      "order": 40',
    '    }',
    '  ]',
    '}',
  ],
  'json'
);

void test('a config block under a paragraph that names none of it is dropped; its paragraph stays', () => {
  const paragraph = 'The new entry opens the transfer screen from navigation. The entry creates no transfer order.';
  const { text, refs, stats } = check(`${paragraph}\n\n${fenceOf(`${navigation.filePath}:1-12`)}\n\nNext.`, [navigation]);
  assert.deepEqual(refs, []);
  assert.equal(text, `${paragraph}\n\nNext.`);
  assert.deepEqual(stats, { seen: 1, tied: 0, kept: 0, trimmed: 0, dropped: 1 });
  // Naming the file is not naming a line of it.
  assert.deepEqual(check(`It lives in \`config/navigation.json\`.\n\n${fenceOf(`${navigation.filePath}:1-12`)}`, [navigation]).refs, []);
});

void test('a config excerpt keeps only the lines that hold the named key or value, at most three', () => {
  const one = check(`The entry sets \`createsTransferOrder\` to \`false\`.\n\n${fenceOf(`${navigation.filePath}:1-12`)}`, [navigation]);
  assert.deepEqual(one.refs, [`${navigation.filePath}:8`]);
  assert.deepEqual(one.stats, { seen: 1, tied: 1, kept: 1, trimmed: 1, dropped: 0 });
  const two = check(`It opens \`/inventory/transfer\` and sets \`createsTransferOrder\`.\n\n${fenceOf(`${navigation.filePath}:1-12`)}`, [navigation]);
  assert.deepEqual(two.refs, [`${navigation.filePath}:6-8`]);
  const far = check(`From \`"stock-transfer"\` to \`requiresApproval\`.\n\n${fenceOf(`${navigation.filePath}:1-12`)}`, [navigation]);
  assert.deepEqual(far.refs, [`${navigation.filePath}:4-6`], 'never more than three lines of data');
  for (const path of ['a/b.yaml', 'c.yml', 'd.toml', 'e.csv', 'package-lock.json', 'Cargo.lock', 'yarn.lock'])
    assert.ok(isDataFile(path), path);
  assert.ok(!isDataFile('src/config.ts'));
});

// A guard in a longer hunk: old 1-3, new 1-15.
const retry = hunk(
  'PR-7/src/retry.ts',
  '@@ -1,3 +1,15 @@',
  [
    ' export function retry(job: Job) {',
    '-  if (job.attempts > MAX_ATTEMPTS) return;',
    '+  if (job.attempts >= MAX_ATTEMPTS) {',
    "+    job.fail('exhausted');",
    '+    return;',
    '+  }',
    '+  queue.push(job);',
    '+  metrics.count(job.kind);',
    '+  log.debug(job.id);',
    '+  job.attempts += 1;',
    '+  job.lastTry = Date.now();',
    '+  const delay = backoff(job.attempts);',
    '+  timers.after(delay, job.id);',
    '+  audit.write(job);',
    '+  return job;',
    ' }',
  ].join('\n')
);

void test('a guard excerpt tied to a backticked name is kept as written; an unrelated one is dropped', () => {
  const guard = check(`A job now stops at \`MAX_ATTEMPTS\`, not one try after it.\n\n${fenceOf(`${retry.filePath}:2-5`)}`, [retry]);
  assert.deepEqual(guard.refs, [`${retry.filePath}:2-5`]);
  assert.deepEqual(guard.stats, { seen: 1, tied: 1, kept: 1, trimmed: 0, dropped: 0 });
  // The removed line counts too: a base-side excerpt of the old guard.
  assert.deepEqual(check(`Before, \`job.attempts > MAX_ATTEMPTS\` returned.\n\n${fenceOf(`${retry.filePath}:-2`)}`, [retry]).refs, [`${retry.filePath}:-2`]);
  // `name()` reads as the name, `Foo.bar` as itself or its member, a quoted string as its content.
  for (const [named, tied] of [['`backoff()`', 0], ['`timers.after`', 0], ["`'exhausted'`", 1], ['`job.fail(reason)`', 1]] as const)
    assert.equal(check(`It uses ${named}.\n\n${fenceOf(`${retry.filePath}:3-4`)}`, [retry]).stats.tied, tied, named);
  const unrelated = check(`\`queue.push\` keeps jobs in order.\n\n${fenceOf(`${retry.filePath}:2-3`)}`, [retry]);
  assert.deepEqual(unrelated.refs, []);
  assert.deepEqual(unrelated.stats, { seen: 1, tied: 0, kept: 0, trimmed: 0, dropped: 1 });
  // Keywords name nothing.
  assert.deepEqual(check(`It returns with \`return\` in an \`if\`.\n\n${fenceOf(`${retry.filePath}:2-5`)}`, [retry]).refs, []);
});

void test('a 12-line excerpt is trimmed to the named lines and one line of context', () => {
  const trimmed = check(`Each retry waits \`backoff(job.attempts)\`.\n\n${fenceOf(`${retry.filePath}:3-14`)}`, [retry]);
  assert.deepEqual(trimmed.refs, [`${retry.filePath}:10-12`]);
  assert.deepEqual(trimmed.stats, { seen: 1, tied: 1, kept: 1, trimmed: 1, dropped: 0 });
  // Named lines far apart: the named lines alone, then their first six.
  const apart = check(`It counts with \`metrics.count\` and writes \`audit.write\`.\n\n${fenceOf(`${retry.filePath}:3-14`)}`, [retry]);
  assert.deepEqual(apart.refs, [`${retry.filePath}:7-12`]);
});

void test('one whole control-flow block is kept up to twelve lines; the same lines without the header are trimmed', () => {
  const lines = [
    "import { flushBatch } from './flush';",
    '',
    'export function drain(queue: Queue) {',
    '  const started = Date.now();',
    '  for (const batch of queue.batches()) {',
    '    if (batch.cancelled) continue;',
    '    const size = batch.items.length;',
    '    metrics.size(size);',
    '    flushBatch(batch);',
    '    batch.done = true;',
    '    log.debug(batch.id);',
    '    queue.release(batch);',
    '    queue.mark(batch.id);',
    '  }',
    ...Array.from({ length: 12 }, (_, i) => `  step${i}();`),
    '}',
  ];
  const drain = added('PR-7/src/drain.ts', lines);
  const loop = check(`Every batch goes through \`flushBatch\`.\n\n${fenceOf(`${drain.filePath}:5-14`)}`, [drain]);
  assert.deepEqual(loop.refs, [`${drain.filePath}:5-14`]);
  assert.equal(loop.stats.trimmed, 0);
  const headless = check(`Every batch goes through \`flushBatch\`.\n\n${fenceOf(`${drain.filePath}:6-14`)}`, [drain]);
  assert.deepEqual(headless.refs, [`${drain.filePath}:8-10`]);
  assert.ok(isControlBlock(lines.slice(4, 14)));
  assert.ok(isControlBlock(['if (ready) {', '  run();', '} else {', '  wait();', '}']));
  assert.ok(isControlBlock(['def drain(queue):', '    for batch in queue:', '        flush(batch)']));
  assert.ok(!isControlBlock(lines.slice(4, 12)), 'the loop does not close');
  assert.ok(!isControlBlock(['if (a) {', '}', 'run();']), 'it closes before the last line');
  assert.ok(!isControlBlock(['const a = 1;', 'const b = 2;']), 'no header');
});

void test('a repeat is trimmed to the named lines first, and dropped only when that is still over half; small hunks are exempt', () => {
  const small = added('PR-7/src/small.ts', ['export function stop() {', '  closed = true;', '  timers.clear();', '  flush();', '}']);
  assert.deepEqual(check(`\`stop()\` closes and flushes.\n\n${fenceOf(`${small.filePath}:1-5`)}`, [small]).refs, [`${small.filePath}:1-5`]);
  const large = added('PR-7/src/large.ts', ['export function start() {', ...Array.from({ length: 6 }, (_, i) => `  step${i}();`), '}']);
  const trimmed = check(`\`step0()\` runs first.\n\n${fenceOf(`${large.filePath}:1-6`)}`, [large]);
  assert.deepEqual(trimmed.refs, [`${large.filePath}:1-3`]);
  assert.equal(trimmed.stats.trimmed, 1);
  const repeat = check(`\`step0()\` to \`step4()\`.\n\n${fenceOf(`${large.filePath}:1-6`)}`, [large]);
  assert.deepEqual(repeat.refs, []);
  assert.deepEqual([repeat.stats.tied, repeat.stats.dropped], [1, 1]);
  assert.deepEqual(check(`\`step0()\` runs first.\n\n${fenceOf(`${large.filePath}:1-4`)}`, [large]).refs, [`${large.filePath}:1-4`], 'half is not more than half');
});

void test("a bugfix's before/after guard in a 7-line hunk is trimmed to the guard, not dropped as a repeat", () => {
  const fix = hunk(
    'PR-7/src/fix.ts',
    '@@ -1,4 +1,7 @@',
    [' function retry(job) {', '-  if (job.attempts > MAX) return;', '+  if (job.attempts >= MAX) {', '+    job.fail();', '+    return;', '+  }', '   queue.push(job);', ' }'].join('\n')
  );
  const shown = check(`A job now stops at \`MAX\`.\n\n${fenceOf(`${fix.filePath}:1-5`)}`, [fix]);
  assert.deepEqual(shown.refs, [`${fix.filePath}:1-3`]);
  const lines = resolveExcerptFence(`${fix.filePath}:1-3`, [fix])?.hunks[0].content ?? '';
  assert.ok(lines.includes('-  if (job.attempts > MAX)') && lines.includes('+  if (job.attempts >= MAX)'), 'before and after');
});

void test('a repeat whose trim with context is still over half keeps the named changed pair alone', () => {
  const pair = hunk('PR-7/src/pair.ts', '@@ -1,7 +1,7 @@', [' a1', ' a2', ' a3', '-if (x > MAX)', '+if (x >= MAX)', ' a5', ' a6', ' a7'].join('\n'));
  const shown = check(`It stops at \`MAX\`.\n\n${fenceOf(`${pair.filePath}:2-6`)}`, [pair]);
  assert.deepEqual(shown.refs, [`${pair.filePath}:3-4`]);
  const excerpt = resolveExcerptFence(`${pair.filePath}:3-4`, [pair]);
  assert.deepEqual([excerpt?.deletions, excerpt?.additions], [1, 1], 'both sides of the pair');
  assert.equal(shown.stats.dropped, 0);
});

void test('a named removed line in a new-side excerpt stays shown: the range takes the lines around it', () => {
  const config = hunk('PR-7/config/service.json', '@@ -1,5 +1,5 @@', [' {', '   "name": "svc",', '-  "timeout": 30,', '+  "timeout": 60,', '   "retries": 3', ' }'].join('\n'), {
    language: 'json',
  });
  const shown = check(`It raises \`timeout\` from \`30\` to \`60\`.\n\n${fenceOf(`${config.filePath}:1-5`)}`, [config]);
  assert.deepEqual(shown.refs, [`${config.filePath}:2-3`]);
  const excerpt = resolveExcerptFence(`${config.filePath}:2-3`, [config]);
  assert.deepEqual([excerpt?.additions, excerpt?.deletions], [1, 1]);
  // The old value alone is named: still shown.
  assert.deepEqual(check(`It was \`30\`.\n\n${fenceOf(`${config.filePath}:1-5`)}`, [config]).refs, [`${config.filePath}:2-3`]);
});

void test('an indented block is whole only when the line after it is no deeper than its header, or the hunk ends', () => {
  const block = ['def drain(queue):', '    for batch in queue:', '        flush(batch)'];
  assert.ok(isControlBlock(block));
  assert.ok(isControlBlock(block, 'def other():'));
  assert.ok(!isControlBlock(block, '        log(batch)'), 'the block goes on');
  assert.ok(!isControlBlock(block, ''), 'a blank line does not show the close');
  assert.ok(isControlBlock(['    if ready:', '        run()'], '    wait()'));
});

void test('an excerpt with no paragraph above it is dropped; another fence between them does not end the paragraph', () => {
  assert.equal(check(`${fenceOf(`${retry.filePath}:2-3`)}\n\nAfter.`, [retry]).text, 'After.');
  const between = check(`Stops at \`MAX_ATTEMPTS\`.\n\n\`\`\`ts\nx();\n\`\`\`\n\n${fenceOf(`${retry.filePath}:2`)}`, [retry]);
  assert.deepEqual(between.refs, [`${retry.filePath}:2`]);
});

void test('relevance is judged only where text is written; showing a saved explanation only resolves its fences', () => {
  const saved = `The slot is taken first.\n\n${fenceOf(`${queue.filePath}:2-3`)}`;
  assert.equal(normalizeSectionExcerpts({ narrative: saved }, [queue]).narrative, saved, 'an explanation from before the check keeps its excerpt');
  assert.equal(normalizeNarrativeExcerpts(saved, [queue], { context: 1 }), saved);
  assert.doesNotMatch(normalizeSectionExcerpts({ narrative: saved }, [queue], {}, {}).narrative, /excerpt/, 'a new one would not');
});

void test('the judged fences are saved; the app at any context and the export show the same excerpts, and drafts agree', async () => {
  const { buildExplanationSnapshot } = await import('../lib/explanation-snapshot-build');
  const { groundedDraft } = await import('../lib/explanation-grounding-pass');
  const { sliceOwners } = await import('../lib/explanation-ranges');
  const { exportFixtureReview } = await import('./fixtures/explanation-export');
  const review = exportFixtureReview();
  const slide = review.slides[0];
  const path = slide.diffHunks[0].filePath;
  slide.diffHunks = [{ ...retry, filePath: path }];
  slide.narrative = [
    'Each retry waits `backoff(job.attempts)`.',
    fenceOf(`${path}:3-14`),
    'The navigation entry creates no transfer order.',
    fenceOf(`${path}:2-5`),
  ].join('\n\n');
  slide.details = `A job stops at \`MAX_ATTEMPTS\`.\n\n${fenceOf(`${path}:2-5`)}`;
  const ranges = (text: string) => [...text.matchAll(/```excerpt\n.+:(-?[\d-]+)\n```/g)].map((match) => match[1]);
  const expected = [['10-12'], ['2-5']];
  // Where text is written: main's passes, and a draft (then grounded, which keeps excerpt fences).
  const written = normalizeSectionExcerpts(slide, slide.diffHunks, {}, {});
  assert.deepEqual([ranges(written.narrative), ranges(written.details ?? '')], expected);
  const draft = groundedDraft({ ...slide, ...normalizeSectionExcerpts(slide, slide.diffHunks, {}, {}) }, { diff: slide.diffHunks });
  assert.deepEqual([ranges(draft.narrative), ranges(draft.details ?? '')], expected);
  // Saved, then shown: SlideView's scope at any context setting.
  Object.assign(slide, written);
  for (const context of [0, 1, 3, 10]) {
    const app = normalizeSectionExcerpts(slide, slide.diffHunks, { context, owners: sliceOwners(review.slides), section: 1 });
    assert.deepEqual([ranges(app.narrative), ranges(app.details ?? '')], expected, `context ${context}`);
  }
  const snapshot = await buildExplanationSnapshot(
    review,
    { code: 'diffs', gnosisVersion: '1', now: new Date('2026-12-01T00:00:00Z') },
    {
      mermaid: () => Promise.resolve('<svg></svg>'),
      theme: () => 'gnosis-github-dark',
      diff: (file) => Promise.resolve(file.hunks.map(() => '<pre></pre>')),
      excerpt: (file) => Promise.resolve(file.hunks.map(() => '<pre></pre>')),
    }
  );
  assert.deepEqual(snapshot.sections[0].excerpts?.map((e) => `${e.start}-${e.end}`), expected.flat());
});

void test('the tally takes kept and trimmed from the last pass and counts each dropped excerpt once', () => {
  const tally = excerptTally();
  const narrative = `Each retry waits \`backoff(job.attempts)\`.\n\n${fenceOf(`${retry.filePath}:3-14`)}\n\nUnrelated.\n\n${fenceOf(`${retry.filePath}:2-3`)}`;
  const first = normalizeSectionExcerpts({ narrative }, [retry], {}, tally.judge('0'));
  // A rewrite brings the dropped fence back; the last pass drops it again.
  const rewritten = `${first.narrative}\n\nStill unrelated.\n\n${fenceOf(`${retry.filePath}:2-3`)}`;
  normalizeSectionExcerpts({ narrative: rewritten }, [retry], {}, tally.judge('0', true));
  // Another section: dropped first, then kept once its paragraph names the line.
  const other = excerptTally();
  other.judge('1').record?.('a.ts:4', undefined, false);
  other.judge('1', true).record?.('a.ts:4', 'a.ts:4', false);
  assert.deepEqual(tally.counts(), { kept: 1, trimmed: 1, dropped: 1 });
  assert.deepEqual(other.counts(), { kept: 1, trimmed: 0, dropped: 0 });
});

void test('the directive states the test, the limits and the data rule; the recipes make excerpts conditional', async () => {
  const { EXCERPT_DIRECTIVE, EXCERPT_TEST } = await import('../lib/explanation-excerpts');
  const { BASELINE_RECIPE, SHAPES } = await import('../lib/explanation-shape');
  assert.ok(EXCERPT_DIRECTIVE.includes(EXCERPT_TEST));
  for (const term of [/guard/, /constant/, /signature/, /order of calls/]) assert.match(EXCERPT_TEST, term);
  for (const term of [/weak/, /backticks/, /JSON/, /YAML/, /half/]) assert.match(EXCERPT_DIRECTIVE, term);
  for (const limit of [EXCERPT_FOCUS_LINES, EXCERPT_MAX_LINES, EXCERPT_MAX_PER_SECTION, `1–${EXCERPT_DATA_LINES}`])
    assert.ok(EXCERPT_DIRECTIVE.includes(String(limit)), String(limit));
  // Point 3 shows code only on the test, never by default.
  const point3 = BASELINE_RECIPE.split('\n').find((line) => line.startsWith('3.')) ?? '';
  assert.doesNotMatch(point3, /Show real excerpts/);
  for (const term of [/excerpt only/, /guard/, /signature/]) assert.match(point3, term);
  // The shapes keep their uses, each cut to the named lines.
  const excerptPoints = Object.values(SHAPES).flatMap((shape) => shape.recipe.filter((point) => /excerpt/.test(point)));
  assert.ok(excerptPoints.length >= 4);
  for (const point of excerptPoints) assert.match(point, /only|exactly/, point);
  assert.match(SHAPES.bugfix.recipe.join(' '), /guard/);
  assert.match(SHAPES.api.recipe.join(' '), /signature/);
  assert.match(SHAPES.data.recipe.join(' '), new RegExp(`at most ${EXCERPT_DATA_LINES} lines`));
});

void test('the verification note counts kept, trimmed and dropped excerpts, and a saved note reads them back', async () => {
  const { excerptsText, readVerification, verificationNote } = await import('../lib/explanation-verification');
  const grounding = { checked: 1, grounded: 1, rewritten: 0, removed: 0, ungrounded: 0 };
  const base = { head: 'abcdef1', context: {}, grounding };
  for (const text of [excerptsText({ kept: 2, trimmed: 1, dropped: 3 }) ?? '', verificationNote({ ...base, excerpts: { kept: 2, trimmed: 1, dropped: 3 } })])
    for (const count of [/2 kept/, /1 trimmed/, /3 dropped/]) assert.match(text, count);
  assert.equal(excerptsText({ kept: 0, trimmed: 0, dropped: 0 }), undefined, 'none written, nothing to say');
  assert.doesNotMatch(verificationNote(base), /excerpt/i, 'older explanations have no count');
  assert.deepEqual(readVerification({ ...base, excerpts: { kept: 1, trimmed: 0, dropped: 2 } })?.excerpts, { kept: 1, trimmed: 0, dropped: 2 });
  assert.equal(readVerification({ ...base, excerpts: { kept: -1, trimmed: 0, dropped: 2 } })?.excerpts, undefined);
});

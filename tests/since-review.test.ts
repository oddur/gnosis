import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  baselineIsAncestor,
  changesFilterDefault,
  chooseBaseline,
  comparisonPair,
  contextSymbol,
  factsLine,
  forPair,
  hunkChangedSince,
  interdiffCounts,
  interdiffFileFor,
  interdiffFileView,
  interdiffLines,
  interdiffOutside,
  interdiffWithin,
  lastReadHead,
  mapToSections,
  outsideOfFile,
  patchRanges,
  sectionReadTracker,
  markChangesRead,
  parseInterdiffPatch,
  readSinceReviewRecord,
  returnMode,
  showWhole,
  stackBaselines,
  unchangedRuns,
  withSeenSections,
  type InterdiffFileView,
} from '../lib/since-review';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);

void test('the baseline is the last submitted review, else the last read version, never the head itself', () => {
  assert.deepEqual(chooseBaseline({ head: C, review: { headSha: A, submittedAt: '2026-12-18T10:00:00Z' }, lastRead: B }), {
    kind: 'review',
    sha: A,
    at: '2026-12-18T10:00:00Z',
  });
  assert.deepEqual(chooseBaseline({ head: C, lastRead: B }), { kind: 'read', sha: B });
  // A review without its commit, or with a broken date, does not count: the last read does.
  assert.deepEqual(chooseBaseline({ head: C, review: { headSha: null, submittedAt: '2026-12-18T10:00:00Z' }, lastRead: B }), { kind: 'read', sha: B });
  assert.deepEqual(chooseBaseline({ head: C, review: { headSha: A, submittedAt: 'never' }, lastRead: B }), { kind: 'read', sha: B });
  // Reviewed at the head: nothing changed since.
  assert.equal(chooseBaseline({ head: C, review: { headSha: C, submittedAt: '2026-12-18T10:00:00Z' }, lastRead: B }), undefined);
  assert.equal(chooseBaseline({ head: C, lastRead: C }), undefined);
  assert.equal(chooseBaseline({ head: C }), undefined);
  // Local work: only the last read counts.
  assert.deepEqual(chooseBaseline({ head: C, review: { headSha: A, submittedAt: '2026-12-18T10:00:00Z' }, lastRead: B, local: true }), { kind: 'read', sha: B });
});

void test('the last read head skips the version opened at the head in this visit', () => {
  const version = (headSha: string) => ({ reviewId: headSha, headSha, sections: [] });
  assert.equal(lastReadHead(undefined, C), undefined);
  assert.equal(lastReadHead({ current: version(A) }, C), A);
  assert.equal(lastReadHead({ current: version(C), previous: version(B) }, C), B);
  assert.equal(lastReadHead({ current: version(C) }, C), undefined);
});

void test('a stack gets a baseline per member from its own review', () => {
  const baselines = stackBaselines(
    [
      { url: 'https://github.com/o/r/pull/1', headSha: C },
      { url: 'https://github.com/o/r/pull/2', headSha: D },
      { url: 'https://github.com/o/r/pull/3', headSha: A },
    ],
    (url) =>
      url.endsWith('/1')
        ? { headSha: A, submittedAt: '2026-12-18T10:00:00Z' }
        : url.endsWith('/3')
          ? { headSha: A, submittedAt: '2026-12-18T10:00:00Z' }
          : undefined
  );
  assert.deepEqual([...baselines.keys()], ['https://github.com/o/r/pull/1']);
  assert.equal(baselines.get('https://github.com/o/r/pull/1')?.sha, A);
});

void test('a baseline that is not an ancestor of the head is a rewrite', () => {
  assert.equal(baselineIsAncestor({ status: 'ahead' }, A), true);
  assert.equal(baselineIsAncestor({ status: 'identical' }, A), true);
  assert.equal(baselineIsAncestor({ status: 'diverged' }, A), false);
  assert.equal(baselineIsAncestor({ status: 'behind' }, A), false);
  assert.equal(baselineIsAncestor({}, A), false);
  // The merge base decides when it is known: a force-push leaves another one.
  assert.equal(baselineIsAncestor({ status: 'ahead', mergeBase: A.toUpperCase() }, A), true);
  assert.equal(baselineIsAncestor({ status: 'ahead', mergeBase: B }, A), false);
});

const PATCH = [
  '@@ -10,4 +10,5 @@ function flush(queue) {',
  ' const a = 1;',
  '-const limit = 100;',
  '+const limit = 200;',
  '+const burst = 4;',
  ' const b = 2;',
  ' const c = 3;',
  '@@ -40,3 +41,2 @@ class Drain {',
  ' x();',
  '-y();',
  ' z();',
  '\\ No newline at end of file',
].join('\n');

void test('a patch parses into hunks with both sides', () => {
  const hunks = parseInterdiffPatch(PATCH);
  assert.equal(hunks.length, 2);
  assert.deepEqual(
    hunks.map((hunk) => [hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines, hunk.rows.length]),
    [
      [10, 4, 10, 5, 6],
      [40, 3, 41, 2, 3],
    ]
  );
  assert.equal(hunks[0].context, 'function flush(queue) {');
  assert.deepEqual(parseInterdiffPatch(undefined), []);
  assert.deepEqual(interdiffCounts(hunks), { added: 2, removed: 2 });
});

void test('the comparison marks changed lines and lines removed with nothing in their place, in head line numbers', () => {
  const lines = interdiffLines(parseInterdiffPatch(PATCH)) as Extract<ReturnType<typeof interdiffLines>, { kind: 'lines' }>;
  assert.equal(lines.kind, 'lines');
  assert.deepEqual([...lines.changed], [11, 12]);
  assert.deepEqual(lines.runs, [[11, 12]]);
  assert.deepEqual(lines.removed, [{ at: 42, lines: ['y();'] }]);
});

void test('a file without a patch is too large to mark, and its hunks never fold', () => {
  const view = interdiffFileView({ path: 'a.bin', status: 'modified', additions: 3, deletions: 1 });
  assert.equal(view.lines.kind, 'too-large');
  assert.equal(hunkChangedSince([1, 5], view.lines), true);
});

void test('a renamed file is found by its old path', () => {
  const files = [{ path: 'new.ts', previousPath: 'old.ts', status: 'renamed' as const, additions: 0, deletions: 0 }];
  assert.equal(interdiffFileFor(files, 'new.ts')?.path, 'new.ts');
  assert.equal(interdiffFileFor(files, 'gone.ts', 'new.ts')?.path, 'new.ts');
  assert.equal(interdiffFileFor(files, 'other.ts'), undefined);
});

void test('a PR hunk changed since the review holds a changed line or removed lines', () => {
  const lines = interdiffLines(parseInterdiffPatch(PATCH));
  assert.equal(hunkChangedSince([5, 11], lines), true);
  assert.equal(hunkChangedSince([13, 30], lines), false);
  // Lines removed right below the hunk's last line belong to it.
  assert.equal(hunkChangedSince([38, 41], lines), true);
  assert.equal(hunkChangedSince([50, 60], lines), false);
});

void test('consecutive unchanged hunks fold into one run', () => {
  assert.deepEqual(unchangedRuns([true, false, false, true, false]), [
    { start: 1, count: 2 },
    { start: 4, count: 1 },
  ]);
  assert.deepEqual(unchangedRuns([true, true]), []);
  assert.deepEqual(unchangedRuns([false, false, false]), [{ start: 0, count: 3 }]);
});

void test('only what changed is the comparison hunks a PR hunk touches; the rest are outside the diff', () => {
  const hunks = parseInterdiffPatch(PATCH);
  assert.deepEqual(interdiffWithin(hunks, [1, 12]).map((hunk) => hunk.newStart), [10]);
  assert.deepEqual(interdiffWithin(hunks, [41, 41]).map((hunk) => hunk.newStart), [41]);
  assert.deepEqual(interdiffWithin(hunks, [100, 120]), []);
  assert.deepEqual(interdiffOutside(hunks, [[1, 12]]).map((hunk) => hunk.newStart), [41]);
});

const URL = 'https://github.com/o/r/pull/1';
const view = (path: string, patch: string): InterdiffFileView =>
  interdiffFileView({ path, status: 'modified', additions: 1, deletions: 1, patch });

void test('changes map onto sections by file and line overlap; the rest are not covered', () => {
  const sections = [
    { id: 'limits', title: 'Limits', hunks: [{ url: URL, path: 'src/queue.ts', range: [8, 16] as [number, number], label: 'flush' }] },
    { id: 'drain', title: 'Drain', hunks: [{ url: URL, path: 'src/queue.ts', range: [80, 90] as [number, number] }] },
    { id: 'docs', title: 'Docs', hunks: [{ url: URL, path: 'README.md', range: [1, 3] as [number, number] }] },
  ];
  const mapping = mapToSections(sections, new Map([[URL, [view('src/queue.ts', PATCH)]]]), () => 'head');
  assert.deepEqual([...mapping.sections.keys()], ['limits']);
  const limits = mapping.sections.get('limits')!;
  assert.deepEqual(limits.files, ['src/queue.ts']);
  assert.deepEqual([limits.added, limits.removed], [2, 1]);
  assert.deepEqual(limits.symbols, ['flush']);
  assert.deepEqual(mapping.uncovered.map((entry) => entry.hunk.newStart), [41]);
});

void test('an explanation written at the baseline maps changes by their old lines', () => {
  const sections = [{ id: 'drain', title: 'Drain', hunks: [{ url: URL, path: 'src/queue.ts', range: [40, 42] as [number, number] }] }];
  const atBaseline = mapToSections(sections, new Map([[URL, [view('src/queue.ts', PATCH)]]]), () => 'baseline');
  assert.deepEqual([...atBaseline.sections.keys()], ['drain']);
  // Without a label, the hunk header names the symbol.
  assert.deepEqual(atBaseline.sections.get('drain')?.symbols, ['Drain']);
});

void test('a stack maps each member by its own PR', () => {
  const other = 'https://github.com/o/r/pull/2';
  const sections = [{ id: 's', title: 'S', hunks: [{ url: other, path: 'src/queue.ts', range: [8, 16] as [number, number] }] }];
  const mapping = mapToSections(sections, new Map([[URL, [view('src/queue.ts', PATCH)]]]), () => 'head');
  assert.equal(mapping.sections.size, 0);
  assert.equal(mapping.uncovered.length, 2);
});

void test('a symbol name comes from a hunk header context', () => {
  assert.equal(contextSymbol('function flush(queue) {'), 'flush');
  assert.equal(contextSymbol('  def drain(self):'), 'drain');
  assert.equal(contextSymbol('export const LIMIT = 4'), 'LIMIT');
  assert.equal(contextSymbol('  render(props) {'), 'render');
  assert.equal(contextSymbol(''), undefined);
});

void test('the facts line names files, counts and symbols', () => {
  const one = factsLine({ files: ['src/queue.ts'], added: 2, removed: 1, symbols: ['flush'] });
  assert.ok(one.includes('queue.ts') && one.includes('+2') && one.includes('flush'), one);
  const many = factsLine({ files: ['a.ts', 'b.ts'], added: 0, removed: 3, symbols: ['a', 'b', 'c', 'd'] });
  assert.ok(many.includes('2 files') && many.includes('+1'), many);
});

void test('reset rules: reading every changed section or marking them read clears the comparison; a new push or review starts again', () => {
  const pair = comparisonPair([{ from: A, to: C }]);
  let record = forPair(readSinceReviewRecord({ opened: true }), pair, C);
  assert.equal(returnMode({ record, head: C, changes: true, firstVisit: false }), true);
  record = withSeenSections(record, ['one'], ['one', 'two']);
  assert.equal(record.read, undefined);
  record = withSeenSections(record, ['two'], ['one', 'two']);
  assert.equal(record.read, true);
  assert.equal(returnMode({ record, head: C, changes: true, firstVisit: false }), false);
  // The same comparison keeps it; a new head (a push) or a new baseline (a review) does not.
  assert.equal(forPair(record, pair, C).read, true);
  const pushed = forPair(record, comparisonPair([{ from: A, to: D }]), D);
  assert.equal(pushed.read, undefined);
  assert.equal(pushed.opened, true);
  const reviewed = forPair(record, comparisonPair([{ from: B, to: C }]), C);
  assert.equal(reviewed.read, undefined);
  assert.equal(markChangesRead(reviewed).read, true);
});

void test('show the whole explanation holds until the next push; a first visit shows it all', () => {
  const pair = comparisonPair([{ from: A, to: C }]);
  const record = showWhole(forPair({ opened: true }, pair, C), C);
  assert.equal(returnMode({ record, head: C, changes: true, firstVisit: false }), false);
  assert.equal(forPair(record, comparisonPair([{ from: B, to: C }]), C).whole, C, 'a new review at the same head keeps it');
  assert.equal(forPair(record, comparisonPair([{ from: A, to: D }]), D).whole, undefined, 'a push ends it');
  assert.equal(returnMode({ record: {}, head: C, changes: true, firstVisit: true }), false);
  assert.equal(returnMode({ record: { opened: true }, head: C, changes: false, firstVisit: false }), false);
  // Changes keeps its filter whatever the Explanation shows.
  assert.equal(changesFilterDefault({ record, changes: true, firstVisit: false }), true);
  assert.equal(changesFilterDefault({ record: markChangesRead(record), changes: true, firstVisit: false }), false);
});

void test('a saved record that does not read is empty', () => {
  assert.deepEqual(readSinceReviewRecord(null), {});
  assert.deepEqual(readSinceReviewRecord({ seen: ['a', 3], read: 'yes', whole: 4 }), { seen: ['a'] });
  assert.equal(comparisonPair([{ from: B, to: D }, { from: A, to: C }]), `${A}..${C},${B}..${D}`);
});

void test('a changed section counts as read only once the reader moves, and a new explanation starts again', () => {
  const tracker = sectionReadTracker();
  assert.equal(tracker.reach('one', 'a'), undefined, 'the section at open');
  assert.equal(tracker.reach('one', 'b'), undefined, 'layout settling moves the reading line: not read');
  tracker.moved();
  assert.equal(tracker.reach('one', 'c'), 'c');
  // A new explanation: moved resets, so its settling reads nothing.
  assert.equal(tracker.reach('two', 'a'), undefined);
  assert.equal(tracker.reach('two', 'b'), undefined, 'moved was reset with the new key');
  tracker.moved();
  assert.equal(tracker.reach('two', 'a'), undefined, 'the section it opened on is not read by moving within it');
  assert.equal(tracker.reach('two', 'b'), 'b');
  assert.equal(tracker.reach('two', 'a'), 'a', 'coming back to it reads it');
});

void test('changes outside the diff are judged against all of the PR file’s hunks, and claim nothing unknown', () => {
  const hunks = parseInterdiffPatch(PATCH);
  const all = patchRanges('@@ -8,6 +8,6 @@\n a\n-b\n+c\n d\n e\n f\n@@ -40,4 +40,4 @@\n x\n-y\n+z\n w');
  assert.deepEqual(all, [
    [8, 13],
    [40, 43],
  ]);
  // A topic shows only the first hunk; the second change is in another section's hunk, not outside.
  assert.deepEqual(interdiffOutside(hunks, [all[0]]).map((hunk) => hunk.newStart), [41]);
  assert.deepEqual(outsideOfFile(hunks, all), []);
  assert.deepEqual(outsideOfFile(hunks, undefined), []);
  assert.deepEqual(outsideOfFile(hunks, [[100, 120]]).map((hunk) => hunk.newStart), [10, 41]);
});

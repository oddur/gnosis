import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  baselineIsAncestor,
  changesFilterDefault,
  createRecordWriter,
  filterDefaultFor,
  splitComparisonFiles,
  revertedFiles,
  chooseBaseline,
  comparisonPair,
  contextSymbol,
  factsLine,
  baselineDetail,
  baselineLabel,
  sinceHeading,
  changedSectionStep,
  NO_LINE_DETAILS,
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
  type SinceReviewRecord,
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

void test('the card names its baseline: a review by day and commit, the version last read by commit', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const review = { kind: 'review' as const, sha: 'a'.repeat(40), at: '2026-12-18T10:00:00Z' };
  const read = { kind: 'read' as const, sha: 'b'.repeat(40) };
  const reviewDetail = baselineDetail(review, now);
  assert.ok(reviewDetail.includes('Dec 18') && reviewDetail.includes('aaaaaaa') && !reviewDetail.includes('a'.repeat(8)), reviewDetail);
  assert.ok(baselineDetail(read, now).includes('bbbbbbb') && !baselineDetail(read, now).includes('Dec'));
  assert.ok(baselineDetail({ ...review, at: '2025-12-18T10:00:00Z' }, now).includes('2025'), 'another year names it');
  // The heading says which: a review, or the version last read. A stack counts from reviews, so a mix names the review.
  assert.ok(sinceHeading([review]).includes('review') && !sinceHeading([review]).includes('last read'));
  assert.ok(sinceHeading([read]).includes('last read'));
  assert.equal(sinceHeading([review, read]), sinceHeading([review]));
  assert.equal(sinceHeading([]), sinceHeading([review]), 'no baselines is not "last read"');
  const label = baselineLabel(review, now);
  assert.ok(label.includes('Dec 18') && label.includes('aaaaaaa'), label);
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

void test('a change just past a PR hunk is outside it, judged by changed lines and not context', () => {
  // The PR hunk ends at line 12; the comparison's hunk shares its context but reverts lines at 15.
  const revert = parseInterdiffPatch('@@ -10,7 +10,5 @@\n a\n b\n c\n d\n e\n-gone1\n-gone2');
  const range: [number, number] = [10, 12];
  const lines = interdiffLines(revert);
  assert.equal(hunkChangedSince(range, lines), false, 'the PR hunk itself did not change');
  assert.deepEqual(interdiffWithin(revert, range), [], 'so its toggle does not claim it');
  assert.equal(interdiffOutside(revert, [range]).length, 1, 'and it shows as outside, not lost');
});

void test('record writes build on the latest write, keep opened and go out in order', async () => {
  const saved: SinceReviewRecord[] = [];
  const writer = createRecordWriter(
    () => ({ pair: 'p' }),
    (record) => {
      saved.push(record);
      return Promise.resolve();
    }
  );
  writer.update((record) => withSeenSections(record, ['one'], ['one', 'two']));
  writer.update((record) => ({ ...record, opened: true }));
  writer.update((record) => withSeenSections(record, ['two'], ['one', 'two']));
  await writer.settled();
  assert.equal(saved.length, 3, 'each update is saved');
  assert.deepEqual(saved.at(-1), { pair: 'p', seen: ['one', 'two'], read: true, opened: true }, 'both reads and the open survive');
  // A later change that forgets `opened` keeps it.
  writer.update((record) => ({ pair: record.pair }));
  await writer.settled();
  assert.equal(saved.at(-1)?.opened, true);
});

void test('comparison files the PR diff no longer has are reverted, and still count', () => {
  const files = [
    { path: 'a.ts', status: 'modified' as const, additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' },
    { path: 'b.ts', status: 'modified' as const, additions: 0, deletions: 3, patch: '@@ -1,3 +0,0 @@\n-x\n-y\n-z' },
    { path: 'new.ts', previousPath: 'old.ts', status: 'renamed' as const, additions: 0, deletions: 0 },
  ];
  const split = splitComparisonFiles(files, new Set(['a.ts', 'old.ts']));
  assert.deepEqual(split.files.map((file) => file.path), ['a.ts', 'new.ts']);
  assert.deepEqual(split.reverted.map((file) => file.path), ['b.ts']);
  assert.equal(splitComparisonFiles(files, undefined).reverted.length, 0, 'unknown PR files: nothing is called reverted');
});

void test('only a move the reader makes counts toward reading; the app’s own jumps do not', () => {
  const tracker = sectionReadTracker();
  tracker.reach('one', 'a');
  tracker.moved('program');
  assert.equal(tracker.reach('one', 'b'), undefined, 'a deep link or restored section reads nothing');
  tracker.moved('user');
  assert.equal(tracker.reach('one', 'c'), 'c');
});

void test('the Changes filter default waits for the comparison and starts again for a new one', () => {
  const input = { pair: 'p1', ready: false, record: {}, changes: false };
  assert.equal(filterDefaultFor(undefined, input), undefined, 'not taken while loading');
  const taken = filterDefaultFor(undefined, { ...input, ready: true, changes: true });
  assert.deepEqual(taken, { pair: 'p1', value: true });
  assert.equal(filterDefaultFor(taken, { ...input, ready: true, changes: false }), taken, 'kept for the same comparison');
  assert.equal(filterDefaultFor(taken, { ...input, pair: 'p2' }), undefined, 'a new comparison resets it');
  assert.deepEqual(filterDefaultFor(taken, { ...input, pair: 'p2', ready: true, record: { read: true }, changes: true }), { pair: 'p2', value: false });
});

void test('a file without a patch is unknown unless it is a pure rename', () => {
  assert.equal(interdiffFileView({ path: 'logo.png', status: 'modified', additions: 0, deletions: 0 }).lines.kind, 'too-large', 'a binary file');
  assert.equal(interdiffFileView({ path: 'gone.bin', status: 'deleted', additions: 0, deletions: 0 }).lines.kind, 'too-large');
  assert.equal(interdiffFileView({ path: 'b.ts', previousPath: 'a.ts', status: 'renamed', additions: 0, deletions: 0 }).lines.kind, 'lines');
  assert.equal(interdiffFileView({ path: 'b.ts', previousPath: 'a.ts', status: 'renamed', additions: 2, deletions: 0 }).lines.kind, 'too-large');
});

void test('a file without a patch marks the sections that show it, and is uncovered only when none does', () => {
  const sections = [
    { id: 'shows', title: 'Shows it', hunks: [{ url: URL, path: 'big.ts', range: [1, 5] as [number, number] }] },
    { id: 'other', title: 'Other', hunks: [{ url: URL, path: 'small.ts', range: [1, 5] as [number, number] }] },
  ];
  const big = interdiffFileView({ path: 'big.ts', status: 'modified', additions: 900, deletions: 10 });
  const lone = interdiffFileView({ path: 'lone.bin', status: 'modified', additions: 0, deletions: 0 });
  const mapping = mapToSections(sections, new Map([[URL, [big, lone]]]), () => 'head');
  assert.deepEqual([...mapping.sections.keys()], ['shows']);
  assert.deepEqual(mapping.sections.get('shows')?.unknown, ['big.ts']);
  assert.ok(factsLine(mapping.sections.get('shows')!).includes('big.ts') && factsLine(mapping.sections.get('shows')!).includes(NO_LINE_DETAILS));
  assert.deepEqual(mapping.uncovered.map((entry) => entry.path), ['lone.bin']);
});

void test('a reverted file is one the PR changed at the baseline; a merge from the base is not listed; unknown lists none', () => {
  const comparison = [
    { path: 'src/feature.ts', status: 'modified' as const, additions: 0, deletions: 4, patch: '@@ -1,4 +0,0 @@\n-a\n-b\n-c\n-d' },
    { path: 'src/from-main.ts', status: 'modified' as const, additions: 3, deletions: 1, patch: '@@ -1 +1,3 @@\n-x\n+y\n+z\n+w' },
    { path: 'src/kept.ts', status: 'modified' as const, additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' },
  ];
  // The PR now changes only src/kept.ts; at the baseline it also changed src/feature.ts, since reverted.
  const { reverted } = splitComparisonFiles(comparison, new Set(['src/kept.ts']));
  const atBaseline = new Set(['src/kept.ts', 'src/feature.ts']);
  assert.deepEqual(revertedFiles(reverted, atBaseline).map((file) => file.path), ['src/feature.ts'], 'the fully reverted PR file is listed, the merged-in one is not');
  assert.deepEqual(revertedFiles(reverted, undefined), [], 'the baseline’s files unknown: no reverted entries');
});

void test('n and Shift+N step through the changed sections by Shift, whatever the key’s case', () => {
  const changed = [2, 5, 7];
  assert.equal(changedSectionStep(changed, 0, false), 2);
  assert.equal(changedSectionStep(changed, 2, false), 5);
  assert.equal(changedSectionStep(changed, 7, false), undefined, 'nothing after the last');
  assert.equal(changedSectionStep(changed, 6, true), 5);
  assert.equal(changedSectionStep(changed, 2, true), undefined, 'nothing before the first');
});

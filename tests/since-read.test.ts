import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  briefChanged,
  briefFingerprint,
  changedSections,
  commitsSince,
  explanationStateLabel,
  openVersion,
  readSections,
  readSinceReadRecord,
  REMOVALS_SHOWN,
  sectionsNowSeen,
  unreadTopics,
  withSeen,
  seenOnOpen,
  seenRecorder,
  reuseChain,
  sectionBadge,
  sinceRead,
  sinceReadKey,
  sinceReadStrip,
  type ReadSection,
  type ReadVersion,
  type SinceRead,
} from '../lib/since-read';
import { isReviewStateKey } from '../lib/review-state';
import type { Slide } from '../lib/types';

const section = (id: string, title: string, files: string[] = [`${id}.ts`]): ReadSection => ({ id, title, files });
const version = (reviewId: string, sections: ReadSection[], savedAt?: string): ReadVersion => ({
  reviewId,
  ...(savedAt ? { savedAt } : {}),
  sections,
});
const sections = (result: SinceRead | undefined): Extract<SinceRead, { kind: 'sections' }> => {
  if (result?.kind !== 'sections') throw new Error(`expected sections, got ${JSON.stringify(result)}`);
  return result;
};

void test('a kept section is unchanged, a fresh one new, and one in a gone section’s place rewritten', () => {
  const baseline = version('v1', [section('a', 'Bound work'), section('b', 'Adapt batches'), section('c', 'Verify recovery', ['tests/c.ts'])]);
  const current = {
    reviewId: 'v2',
    sections: [section('a', 'Bound work'), section('x', 'Name the limit', ['limit.ts']), section('b', 'Adapt batches'), section('y', 'Verify recovery', ['tests/y.ts'])],
  };
  const result = sections(sinceRead(current, baseline, true));
  assert.deepEqual([...result.status], [
    ['a', 'unchanged'],
    ['b', 'unchanged'],
    ['y', 'rewritten'],
    ['x', 'new'],
  ]);
  assert.equal(result.replaces?.get('y'), 'c');
  assert.deepEqual(result.counts, { new: 1, rewritten: 1, unchanged: 2 });
  assert.deepEqual(result.removed, []);
});

void test('a section written again under a new title takes the place of the gone section it shares the most files with', () => {
  const baseline = version('v1', [section('a', 'Parse input', ['parse.ts']), section('b', 'Store rows', ['store.ts', 'schema.ts'])]);
  const current = { reviewId: 'v2', sections: [section('a', 'Parse input', ['parse.ts']), section('z', 'Write rows in batches', ['schema.ts'])] };
  const result = sections(sinceRead(current, baseline, true));
  assert.equal(result.status.get('z'), 'rewritten');
  assert.deepEqual(result.removed, []);
});

void test('sections gone from the baseline are removed, named by their baseline titles', () => {
  const baseline = version('v1', [section('a', 'Bound work'), section('d', 'Log queue depth', ['metrics.ts'])]);
  const current = { reviewId: 'v2', sections: [section('a', 'Bound work'), section('x', 'Name the limit', ['limit.ts'])] };
  const result = sections(sinceRead(current, baseline, true));
  assert.equal(result.status.get('x'), 'new');
  assert.deepEqual(result.removed, ['Log queue depth']);
});

void test('one gone section is taken by one rewritten section at most', () => {
  const baseline = version('v1', [section('b', 'Store rows', ['store.ts'])]);
  const current = { reviewId: 'v2', sections: [section('y', 'Store rows', ['store.ts']), section('z', 'Store rows again', ['store.ts'])] };
  const result = sections(sinceRead(current, baseline, true));
  assert.equal(result.status.get('y'), 'rewritten');
  assert.equal(result.status.get('z'), 'new');
});

void test('"Other changes" keeps its id but is always written again', () => {
  const baseline = version('v1', [section('a', 'Bound work'), section('other-changes', 'Other changes')]);
  const current = { reviewId: 'v2', sections: [section('a', 'Bound work'), section('other-changes', 'Other changes')] };
  assert.equal(sections(sinceRead(current, baseline, true)).status.get('other-changes'), 'rewritten');
});

void test('without a chain of updates (a full regenerate), nothing is called unchanged', () => {
  const baseline = version('v1', [section('a', 'Bound work')]);
  const result = sinceRead({ reviewId: 'v3', sections: [section('a', 'Bound work')] }, baseline, false);
  assert.deepEqual(result, { kind: 'rewritten' });
  assert.equal(sectionBadge(result, 'a'), undefined);
  assert.ok(result);
  assert.deepEqual(changedSections(result, ['a', 'b']), ['a', 'b']);
  const strip = sinceReadStrip(result);
  assert.match(strip.lead, /rewritten/i);
  assert.deepEqual(strip.counts, []);
  assert.equal(strip.removed, undefined);
});

void test('no baseline, or the same version, has no markers', () => {
  const current = { reviewId: 'v1', sections: [section('a', 'Bound work')] };
  assert.equal(sinceRead(current, undefined, true), undefined);
  assert.equal(sinceRead(current, version('v1', current.sections), true), undefined);
  assert.equal(sectionBadge(undefined, 'a'), undefined);
});

void test('badges and the sections the strip waits on are the new and rewritten ones', () => {
  const baseline = version('v1', [section('a', 'A'), section('c', 'C')]);
  const result = sinceRead({ reviewId: 'v2', sections: [section('a', 'A'), section('x', 'X', ['x.ts']), section('y', 'C')] }, baseline, true) as SinceRead;
  assert.equal(sectionBadge(result, 'a'), undefined);
  assert.equal(sectionBadge(result, 'x'), 'new');
  assert.equal(sectionBadge(result, 'y'), 'rewritten');
  assert.deepEqual(changedSections(result, ['a', 'x', 'y']), ['x', 'y']);
});

void test('next unread uses document order, skips the current topic and wraps past viewed changes', () => {
  const ids = ['kept', 'new', 'viewed', 'rewritten'];
  const changed = ['new', 'viewed', 'rewritten'];
  const seen = new Set(['viewed']);
  assert.deepEqual(unreadTopics(ids, changed, seen, 0), { positions: [2, 4], next: 2 });
  assert.equal(unreadTopics(ids, changed, seen, 2).next, 4);
  assert.equal(unreadTopics(ids, changed, seen, 4).next, 2);
  seen.add('new');
  assert.equal(unreadTopics(ids, changed, seen, 4).next, 4);
  seen.add('rewritten');
  assert.deepEqual(unreadTopics(ids, changed, seen, 4), { positions: [], next: undefined });
  assert.equal(unreadTopics(ids, [], new Set(), 0).next, undefined);
});

void test('the strip counts each kind, leaves out zeros, says how many commits ago, and names removed sections', () => {
  const baseline = version('v1', [section('a', 'A'), section('b', 'B'), section('d', 'Log queue depth', ['m.ts'])]);
  const result = sinceRead({ reviewId: 'v2', sections: [section('a', 'A'), section('b', 'B'), section('x', 'X', ['x.ts'])] }, baseline, true) as SinceRead;
  const strip = sinceReadStrip(result, 3);
  assert.match(strip.lead, /\b3 commits\b/);
  assert.equal(strip.counts.length, 2);
  assert.match(strip.counts[0], /^1 new$/);
  assert.match(strip.counts[1], /^2 unchanged$/);
  assert.match(strip.removed?.label ?? '', /^1 section removed/);
  assert.deepEqual(strip.removed?.titles, ['Log queue depth']);
  assert.match(sinceReadStrip(result, 1).lead, /\b1 commit\b/);
  assert.doesNotMatch(sinceReadStrip(result).lead, /commit/);
});

void test('the baseline is the version opened before; reopening keeps it, an older version changes nothing', () => {
  const v1 = version('v1', [section('a', 'A')], '2026-12-01T00:00:00.000Z');
  const v2 = version('v2', [section('a', 'A')], '2026-12-02T00:00:00.000Z');
  // First open: recorded, no baseline.
  const first = openVersion(undefined, v1);
  assert.deepEqual(first, { save: { current: v1 } });
  // A newer version: the record moves on, compared with the one read.
  const second = openVersion(first.save, v2);
  assert.deepEqual(second, { save: { current: v2, previous: v1 }, baseline: v1 });
  // The same version again: the same baseline, nothing saved.
  assert.deepEqual(openVersion(second.save, v2), { baseline: v1 });
  // The older version: no markers, nothing saved.
  assert.deepEqual(openVersion(second.save, v1), {});
  assert.deepEqual(openVersion({ current: v2 }, v1), {});
});

void test('the record reads back, and a broken one reads as none', () => {
  const record = { current: version('v2', [section('a', 'A')]), previous: version('v1', [section('a', 'A')], '2026-12-01T00:00:00.000Z') };
  assert.deepEqual(readSinceReadRecord(JSON.parse(JSON.stringify(record))), record);
  assert.equal(readSinceReadRecord(null), undefined);
  assert.equal(readSinceReadRecord({ current: { sections: [] } }), undefined);
  assert.deepEqual(readSinceReadRecord({ current: { reviewId: 'v1', sections: [{ id: 'a' }, { id: 'b', title: 'B' }] } }), {
    current: { reviewId: 'v1', sections: [{ id: 'b', title: 'B', files: [] }] },
  });
  assert.ok(isReviewStateKey(sinceReadKey('https://github.com/o/r/pull/1')));
});

void test('sections are recorded by their stable ids, with the files their code shows', () => {
  const slide = (fields: Partial<Slide>) =>
    ({ id: 'slide-1', slideNumber: 1, title: 'T', diffHunks: [], ...fields }) as Pick<Slide, 'id' | 'stableId' | 'slideNumber' | 'title' | 'diffHunks'>;
  const hunk = (filePath: string) => ({ filePath, hunkHeader: '@@ -1 +1 @@', content: '', renderedHtml: '', language: 'ts' });
  assert.deepEqual(
    readSections([
      slide({ stableId: 'sabc', diffHunks: [hunk('a.ts'), hunk('a.ts'), hunk('b.ts')] as Slide['diffHunks'] }),
      slide({ id: 'slide-2', slideNumber: 2, title: 'Old' }),
    ]),
    [
      { id: 'sabc', title: 'T', files: ['a.ts', 'b.ts'] },
      { id: 'n2', title: 'Old', files: [] },
    ]
  );
});

void test('a chain of updates reaches the baseline; a version written whole breaks it', () => {
  const from: Record<string, string> = { v4: 'v3', v3: 'v2' };
  assert.equal(reuseChain('v4', 'v2', (id) => from[id]), true);
  assert.equal(reuseChain('v4', 'v1', (id) => from[id]), false);
  // A cycle in broken data ends.
  assert.equal(reuseChain('a', 'z', (id) => (id === 'a' ? 'b' : 'a')), false);
});

void test('commits since the version read, from the PR’s commit list', () => {
  assert.equal(commitsSince(['c1', 'c2', 'c3', 'c4'], 'c2', 'c4'), 2);
  assert.equal(commitsSince(['c1', 'c2'], 'c2', 'c2'), undefined);
  assert.equal(commitsSince(['c1', 'c2'], 'gone', 'c2'), undefined);
  assert.equal(commitsSince(['c1', 'c2'], 'c2', 'c1'), undefined);
  assert.equal(commitsSince(['c1', 'c2'], undefined, 'c2'), undefined);
});

void test('the queue says what an update rewrote since the version the reader opened', () => {
  const update = { id: 'v2', reuse: { from: 'v1', written: 2 } };
  assert.match(explanationStateLabel(update, 'v1'), /\b2 sections rewritten\b/);
  assert.match(explanationStateLabel({ id: 'v2', reuse: { from: 'v1', written: 1 } }, 'v1'), /\b1 section rewritten\b/);
  // Never opened, opened already, or written whole: nothing to announce.
  assert.doesNotMatch(explanationStateLabel(update, undefined), /updated/i);
  assert.doesNotMatch(explanationStateLabel(update, 'v2'), /updated/i);
  assert.doesNotMatch(explanationStateLabel({ id: 'v2' }, 'v1'), /updated/i);
  // Several updates behind: updated, with no count it can't vouch for.
  const behind = explanationStateLabel({ id: 'v3', reuse: { from: 'v2', written: 1 } }, 'v1');
  assert.match(behind, /updated/i);
  assert.doesNotMatch(behind, /\d/);
});

void test('marks made while an earlier save is in flight are all kept', () => {
  const record = { current: version('v2', [section('a', 'A')]) };
  const writes: unknown[] = [];
  // The store still holds `record` while both writes are pending: each merges from the last one written.
  const mark = seenRecorder('v2', record, (next) => writes.push(next));
  mark(['x']);
  mark(['y']);
  assert.deepEqual(readSinceReadRecord(writes.at(-1))?.current.seen, ['x', 'y']);
  // A recorder for another version writes nothing.
  const other: unknown[] = [];
  seenRecorder('v9', record, (next) => other.push(next))(['x']);
  assert.deepEqual(other, []);
});

void test('a strip of removals alone shows on the first open, and not on the next', () => {
  const v1 = version('v1', [section('a', 'A'), section('d', 'Log queue depth', ['m.ts'])], '2026-12-01T00:00:00.000Z');
  const v2 = version('v2', [section('a', 'A')], '2026-12-02T00:00:00.000Z');
  const { save, baseline } = openVersion({ current: v1 }, v2);
  const result = sinceRead(v2, baseline, true) as SinceRead;
  assert.deepEqual(changedSections(result, ['a']), []);
  assert.deepEqual(sinceReadStrip(result).removed?.titles, ['Log queue depth']);
  // First open: nothing seen yet, so the strip shows; it is then saved as shown.
  assert.deepEqual(seenOnOpen(save, v2), []);
  let saved: unknown = save;
  seenRecorder('v2', save, (next) => (saved = next))([REMOVALS_SHOWN]);
  // The next open of the same version: shown already.
  const again = readSinceReadRecord(saved);
  assert.deepEqual(openVersion(again, v2), { baseline: v1 });
  assert.ok(seenOnOpen(again, v2).includes(REMOVALS_SHOWN));
});

void test('a changed section is read by viewing it here; carried marks and fileless sections count once reached', () => {
  const ids = ['a', 'x', 'y', 'z'];
  const base = { changed: ['x', 'y', 'z'], ids, viewedAtOpen: new Set(['y']), seen: new Set<string>() };
  // x: viewed here. y: viewed when it opened (carried), not reached. z: no files, not reached.
  assert.deepEqual(sectionsNowSeen({ ...base, viewed: [true, true, true, undefined], reading: 1 }), ['x']);
  // Reaching the carried one, or the fileless one, reads it.
  assert.deepEqual(sectionsNowSeen({ ...base, viewed: [true, false, true, undefined], reading: 3 }), ['y']);
  assert.deepEqual(sectionsNowSeen({ ...base, viewed: [true, false, true, undefined], reading: 4 }), ['z']);
  // Already seen: not again.
  assert.deepEqual(sectionsNowSeen({ ...base, seen: new Set(['x']), viewed: [true, true, true, undefined], reading: 0 }), []);
});

void test('what the reader has seen is saved on the version it belongs to', () => {
  const record = { current: version('v2', [section('a', 'A')]), previous: version('v1', [section('a', 'A')]) };
  const once = withSeen(record, 'v2', ['x']);
  assert.deepEqual(once?.current.seen, ['x']);
  assert.deepEqual(withSeen(once, 'v2', ['x', REMOVALS_SHOWN])?.current.seen, ['x', REMOVALS_SHOWN]);
  assert.equal(withSeen(record, 'v1', ['x']), undefined);
  assert.deepEqual(readSinceReadRecord(JSON.parse(JSON.stringify(once)))?.current.seen, ['x']);
  // Moving on to a newer version starts with nothing seen.
  assert.equal(openVersion(once, version('v3', [section('a', 'A')])).save?.current.seen, undefined);
});

void test('Brief updated compares Brief fingerprints, else needs a changed section', () => {
  const brief = briefFingerprint({ brief: { whatChanged: [] }, summary: 'x' });
  assert.equal(brief, briefFingerprint({ brief: { whatChanged: [] }, summary: 'y' }), 'the Brief, not the overview, when there is one');
  assert.notEqual(briefFingerprint({ summary: 'a' }), briefFingerprint({ summary: 'b' }));
  const changed = sinceRead({ reviewId: 'b', sections: [{ id: 'x', title: 'X', files: [] }] }, { reviewId: 'a', sections: [] }, true);
  const unchanged = sinceRead({ reviewId: 'b', sections: [{ id: 'x', title: 'X', files: [] }] }, { reviewId: 'a', sections: [{ id: 'x', title: 'X', files: [] }] }, true);
  assert.equal(briefChanged(undefined, 'a', 'b'), false, 'no baseline: nothing to compare');
  assert.equal(briefChanged(unchanged, 'a', 'b'), true, 'the fingerprints differ');
  assert.equal(briefChanged(changed, 'a', 'a'), false, 'the same Brief, whatever the sections did');
  assert.equal(briefChanged(changed), true, 'an older record: a new section means a new Brief');
  assert.equal(briefChanged(unchanged), false, 'an older record with nothing changed');
  assert.equal(briefChanged({ kind: 'rewritten' }), false, 'a regenerate without fingerprints says nothing');
});

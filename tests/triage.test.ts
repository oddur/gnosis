import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionStep } from '../lib/guided-session';
import {
  DECIDE_SHOWN,
  applyParks,
  overlayDay,
  planParks,
  doneCount,
  likelyToLand,
  liveOpenCount,
  markTriage,
  mergeTriage,
  newTriageDay,
  nextOpen,
  openCount,
  parseTriage,
  seeTriage,
  selectTriage,
  selectedEntry,
  serializeTriage,
  moveSelection,
  barSteps,
  showDecide,
  showHandled,
  placedEntries,
  shownEntries,
  triageDayAt,
  triageDayStart,
  triageEntries,
  triageTally,
  type TriageDay,
} from '../lib/triage';
import { publishTriageCount, readTriage, resetTriageStore, triageCount, triageKey, updateTriage } from '../lib/triage-store';
import { MORNING_HOUR } from '../lib/snooze';

/** Triage (lib/triage.ts): the live list with kept outcomes, New at the bottom, the day, the badge and the disk. */

// Local time, so the morning boundary is the snooze presets' 9:00 wherever the tests run.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const NOW = at(1, 10);
const step = (n: number, source: SessionStep['source'] = 'next', kind: SessionStep['kind'] = source === 'decide' ? 'decide' : 'review') =>
  ({
    id: `${source}|${n}|#${n}`,
    source,
    kind,
    title: `PR ${n}`,
    why: `why ${n}`,
    member: { url: `https://github.com/o/r/pull/${n}`, repo: 'o/r', number: n, author: 'sam' },
  }) as unknown as SessionStep;
const ids = (day: TriageDay, live: readonly SessionStep[]) => triageEntries(day, new Set(live.map((each) => each.id))).map((entry) => entry.id);

void test('the day starts at the morning boundary, and a new day forgets the old one', () => {
  assert.equal(MORNING_HOUR, 9);
  assert.equal(triageDayStart(at(1, 10)), at(1, 9));
  assert.equal(triageDayStart(at(1, 9)), at(1, 9), 'The boundary itself starts the day');
  assert.equal(triageDayStart(at(2, 8, 59)), at(1, 9), 'Before 9:00 is still yesterday');
  const day = markTriage(mergeTriage(newTriageDay(NOW), [step(1)]), step(1).id, { outcome: 'skipped', at: NOW });
  assert.equal(triageDayAt(day, at(2, 8)), day, 'The same day until the next morning');
  const tomorrow = triageDayAt(day, at(2, 9));
  assert.deepEqual([tomorrow.order, tomorrow.marks, tomorrow.day], [[], {}, at(2, 9)], 'Skipped steps come back the next day');
  assert.equal(parseTriage(serializeTriage(day), at(2, 9, 30)).order.length, 0, 'A saved day that ended reads as a new one');
});

void test('before Triage is shown the list follows the page; after, new steps join at the bottom, marked New', () => {
  let day = mergeTriage(newTriageDay(NOW), [step(1), step(2, 'more'), step(3, 'decide')]);
  // A step that leaves the page before Triage was shown is simply gone; one that comes in takes its place in order.
  day = mergeTriage(day, [step(4), step(1), step(3, 'decide')]);
  assert.deepEqual(ids(day, [step(4), step(1), step(3, 'decide')]), [step(4).id, step(1).id, step(3, 'decide').id]);
  assert.deepEqual(day.fresh, [], 'Nothing is New before Triage was shown');
  day = seeTriage(day);
  day = selectTriage(day, step(1).id);
  // Shown: a new Next up step joins at the bottom, under New, never above the selection.
  const live = [step(5), step(4), step(1), step(3, 'decide')];
  day = mergeTriage(day, live);
  const entries = triageEntries(day, new Set(live.map((each) => each.id)));
  assert.deepEqual(entries.map((entry) => [entry.id, entry.group]), [[step(4).id, 'next'], [step(1).id, 'next'], [step(3, 'decide').id, 'decide'], [step(5).id, 'new']]);
  assert.ok(entries.findIndex((entry) => entry.id === step(5).id) > entries.findIndex((entry) => entry.id === day.selected), 'Never above the selection');
  assert.equal(mergeTriage(day, live), day, 'Nothing changed: the same day, so nothing is written');
});

void test('statuses arriving before the baseline is fixed join their own groups, never New', () => {
  // Shown at once, while the app still reads statuses: two Next up steps, then the rest as their statuses land.
  let day = seeTriage(mergeTriage(newTriageDay(NOW), [step(1), step(2)], { settled: false }));
  const later = [step(1), step(2), step(3, 'more'), step(4, 'more'), ...Array.from({ length: 8 }, (_, i) => step(10 + i, 'decide'))];
  day = mergeTriage(day, later.slice(0, 5), { settled: false });
  day = mergeTriage(day, later, { settled: false });
  assert.deepEqual(day.fresh, [], 'Nothing is New before the first full status read');
  const groups = (live: readonly SessionStep[]) => triageEntries(day, new Set(live.map((each) => each.id))).map((entry) => entry.group);
  assert.deepEqual([...new Set(groups(later))], ['next', 'review', 'decide'], 'The rest of the work is under its bucket, and To decide is its own group');
  // The statuses are all read: the baseline holds, and only a step that appears after it is New.
  day = mergeTriage(day, later, { settled: true });
  assert.deepEqual(day.fresh, []);
  const after = [...later, step(30)];
  day = mergeTriage(day, after, { settled: true });
  assert.deepEqual(day.fresh, [step(30).id]);
  assert.equal(groups(after).at(-1), 'new');
});

void test('the badge counts Next up and the buckets; Decide folds after its first few, for the day', () => {
  const live = [step(1), step(2, 'more'), ...Array.from({ length: 8 }, (_, i) => step(10 + i, 'decide'))];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  const entries = () => triageEntries(day, new Set(live.map((each) => each.id)));
  assert.equal(day.open, 2, 'Decisions are not in the badge');
  assert.equal(openCount(entries()), 2);
  assert.equal(shownEntries(entries(), !!day.decideOpen, undefined).filter((entry) => entry.group === 'decide').length, DECIDE_SHOWN);
  const hidden = step(17, 'decide').id;
  assert.ok(shownEntries(entries(), false, hidden).some((entry) => entry.id === hidden), 'The selected step always shows');
  day = showDecide(day, true);
  assert.equal(parseTriage(serializeTriage(day), NOW).decideOpen, true, 'Show all is remembered for the day');
  assert.equal(shownEntries(entries(), true, undefined).length, 10);
  day = markTriage(markTriage(day, step(1).id, { outcome: 'skipped', at: NOW }), step(2, 'more').id, { outcome: 'opened', at: NOW });
  assert.equal(doneCount(entries()), 1, 'Only opened is not done');
});

void test('handled steps go to Handled today with their mark; one that left by itself moved on; a woken snooze is open again', () => {
  let day = seeTriage(mergeTriage(newTriageDay(NOW), [step(1), step(2), step(3), step(4)]));
  day = markTriage(day, step(1).id, { outcome: 'done', at: NOW, act: 'merged', note: 'Merged #1.' });
  day = markTriage(day, step(2).id, { outcome: 'snoozed', at: NOW });
  day = markTriage(day, step(4).id, { outcome: 'opened', at: NOW });
  // #1 merged and #2 snoozed leave the page; #3 leaves by itself; #4 was only opened.
  const live = [step(4)];
  day = mergeTriage(day, live, { now: NOW + 10 });
  const entries = triageEntries(day, new Set(live.map((each) => each.id)));
  // Open steps first, in their groups; then Handled today in the order they stopped being open: #3 moved on by itself
  // when the page was read, after the other two were handled.
  assert.deepEqual(entries.map((entry) => [entry.kept.number, entry.outcome ?? 'open', entry.open, entry.group]), [[4, 'opened', true, 'next'], [1, 'done', false, 'handled'], [2, 'snoozed', false, 'handled'], [3, 'done', false, 'handled']]);
  assert.ok(entries.every((entry) => entry.place === 'next'), 'Each keeps its own group as its place');
  assert.equal(day.open, 1, 'The badge counts open steps: an opened step still needs you');
  assert.equal(openCount(entries), 1);
  assert.deepEqual(triageTally(day, entries).map((line) => line.text), ['1 merged', '1 snoozed', '1 moved on elsewhere']);
  // The snooze woke: #2 is on the page again, and open.
  const back = [step(2), step(4)];
  day = mergeTriage(day, back);
  assert.equal(day.marks[step(2).id], undefined);
  const woke = triageEntries(day, new Set(back.map((each) => each.id)));
  assert.deepEqual(woke.filter((entry) => entry.open).map((entry) => [entry.kept.number, entry.group]), [[4, 'next'], [2, 'new']], 'Back at the bottom, under New');
  assert.equal(woke.find((entry) => entry.kept.number === 2)?.open, true);
  assert.equal(day.open, 2);
});

void test('the selection moves to the next open step after an action, and is the first open one by default', () => {
  const live = [step(1), step(2), step(3)];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  const entries = () => triageEntries(day, new Set(live.map((each) => each.id)));
  assert.equal(selectedEntry(day, entries())?.id, step(1).id, 'No selection yet: the first open step');
  day = markTriage(day, step(2).id, { outcome: 'skipped', at: NOW });
  assert.equal(nextOpen(entries(), step(1).id), step(3).id, 'A skipped step is passed over');
  assert.equal(nextOpen(entries(), step(3).id), step(1).id, 'After the last, the first open one before it');
  day = markTriage(markTriage(day, step(1).id, { outcome: 'done', at: NOW }), step(3).id, { outcome: 'muted', at: NOW });
  assert.equal(nextOpen(entries(), step(3).id), undefined, 'Nothing open: done');
  assert.equal(selectedEntry(day, entries()), undefined, 'The done summary shows');
  day = selectTriage(day, step(2).id);
  assert.equal(selectedEntry(day, entries())?.id, step(2).id, 'A handled step can still be selected');
});

void test('on disk: a saved day reads back as it was; anything else reads as a new day, never a guess', () => {
  let day = seeTriage(mergeTriage(newTriageDay(NOW), [step(1), step(2, 'decide')]));
  day = selectTriage(markTriage(day, step(1).id, { outcome: 'parked', at: NOW, park: { action: 'rerun-failed', headSha: 'h', at: NOW } }), step(2, 'decide').id);
  day = { ...day, read: [step(1).id], results: { [step(2, 'decide').id]: { outcome: 'open', tone: 'danger', text: 'Still failing.' } } };
  assert.deepEqual(parseTriage(serializeTriage(day), NOW), day);
  for (const bad of [null, '', 'not json', '[]', '{"version":2}', JSON.stringify({ ...day, day: 'x' })]) assert.deepEqual(parseTriage(bad, NOW), newTriageDay(NOW), String(bad));
  // A broken row or mark is dropped; the rest stays.
  const broken = JSON.parse(serializeTriage(day)) as Record<string, Record<string, unknown>>;
  broken.steps[step(2, 'decide').id] = { title: 3 };
  broken.marks[step(1).id] = { ...(broken.marks[step(1).id] as Record<string, unknown>), outcome: 'exploded' };
  const read = parseTriage(JSON.stringify(broken), NOW);
  assert.deepEqual(read.order, [step(1).id]);
  assert.deepEqual(read.marks, {});
  assert.equal(read.selected, undefined, 'A selection of a dropped row is dropped');
});

void test('a restart keeps the day: the browser check’s saved day survives save, load and a page that fills in slowly', () => {
  // The browser check's day, as it stood before its reload: twelve marks, #309 New, nothing open.
  const fixture = (n: number, source: SessionStep['source'], kind: SessionStep['kind'], id: string) =>
    ({ ...step(n, source, kind), id: `${id}|#${n}`, member: { url: `https://github.com/klang/engine/pull/${n}`, repo: 'klang/engine', number: n, author: 'maya' } }) as unknown as SessionStep;
  const steps = [
    fixture(321, 'next', 'review', 'next|review|u321'), fixture(324, 'next', 'rereview', 'next|review|u324'), fixture(312, 'next', 'reply', 'next|answer|u312'),
    fixture(322, 'next', 'review', 'next|review|u322'), fixture(323, 'next', 'review', 'next|review|u323'), fixture(308, 'more', 'merge', 'next|merge|stack:u308'),
    fixture(301, 'more', 'merge', 'next|merge|u301'), fixture(302, 'more', 'merge', 'next|merge|u302'), fixture(331, 'more', 'fix', 'next|fix|stack:u331'),
    fixture(305, 'decide', 'decide', 'decide|merge|u305'), fixture(304, 'decide', 'decide', 'decide|merge|u304'),
  ];
  const s309 = fixture(309, 'more', 'merge', 'next|merge|stack:u309');
  let day = seeTriage(mergeTriage(newTriageDay(NOW), steps));
  const acts: [number, 'approved' | 'replied' | 'reviewed' | 'merged'][] = [[321, 'approved'], [324, 'approved'], [312, 'replied'], [322, 'reviewed'], [308, 'merged']];
  for (const [n, act] of acts) day = markTriage(day, steps.find((each) => each.member.number === n)?.id ?? '', { outcome: 'done', at: NOW, act, ...(act === 'merged' ? { note: `Merged #${n}.` } : {}) });
  day = mergeTriage(day, [...steps.filter((each) => each.member.number !== 308), s309]);
  for (const each of [...steps.filter((one) => ![321, 324, 312, 322, 308].includes(one.member.number)), s309]) day = markTriage(day, each.id, { outcome: 'skipped', at: NOW });
  day = selectTriage(day, undefined);
  assert.deepEqual([day.order.length, Object.keys(day.marks).length, day.fresh.length], [12, 12, 1]);
  // Saved, read back after the restart: every mark is there.
  const read = parseTriage(serializeTriage(day), NOW + 36_000);
  assert.deepEqual(read, day, 'The round trip keeps the day as it was');
  // The new launch: the page fills in as statuses arrive (nothing at first, then part, then all), before its first full
  // status read has finished. Every mark stays, and so does #309, which is no longer on the page.
  let after = seeTriage(mergeTriage(read, [], { settled: false }));
  after = mergeTriage(after, steps.slice(0, 3), { settled: false });
  // The page lists them in another order after the restart: the day's rows stay where they were.
  after = mergeTriage(after, [...steps].reverse(), { settled: false });
  assert.deepEqual(after.order, read.order, 'A restart does not reorder the day');
  after = mergeTriage(after, steps, { settled: true });
  assert.equal(Object.keys(after.marks).length, 12);
  assert.ok(after.order.includes(s309.id), '#309 keeps its row');
  const shown = triageEntries(after, new Set(steps.map((each) => each.id)));
  assert.equal(shown.filter((entry) => entry.outcome).length, 12);
  // Every step was handled: all under Handled today. Each keeps its place: the work Next up had no room for under its
  // bucket, merges under Ready to merge, the failing stack under To fix.
  assert.deepEqual([...new Set(shown.map((entry) => entry.group))], ['handled']);
  assert.deepEqual([...new Set(placedEntries(after, new Set(steps.map((each) => each.id))).map((entry) => entry.place))], ['next', 'merge', 'fix', 'decide', 'new']);
});

void test('the store: per account, a write starts from what is saved, and an unchanged day writes nothing', () => {
  const saved = new Map<string, string>();
  let writes = 0;
  const store = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { writes++; saved.set(key, value); } };
  resetTriageStore();
  updateTriage('Sam', (day) => mergeTriage(day, [step(1)]), NOW, store);
  assert.equal(writes, 1);
  assert.ok(saved.has(triageKey('sam')), 'Keyed per account, case-insensitively');
  // Another window wrote a mark: this window's next write keeps it.
  const other = markTriage(parseTriage(saved.get(triageKey('sam')), NOW), step(1).id, { outcome: 'skipped', at: NOW });
  saved.set(triageKey('sam'), serializeTriage(other));
  updateTriage('sam', (day) => selectTriage(day, step(1).id), NOW, store);
  assert.equal(parseTriage(saved.get(triageKey('sam')), NOW).marks[step(1).id]?.outcome, 'skipped');
  // The skip made the open count 0: the merge after it writes that, and the next one finds nothing to change.
  updateTriage('sam', (day) => mergeTriage(day, [step(1)]), NOW, store);
  assert.equal(parseTriage(saved.get(triageKey('sam')), NOW).open, 0);
  const before = writes;
  updateTriage('sam', (day) => mergeTriage(day, [step(1)]), NOW, store);
  assert.equal(writes, before, 'Nothing changed: nothing written');
  assert.equal(readTriage('lena', NOW, store).order.length, 0, 'Another account has its own day');
  resetTriageStore();
});

void test('likely to land: your approved PRs with checks running for their head', () => {
  const pr = (n: number, over: Record<string, unknown> = {}) => ({ url: `u${n}`, number: n, title: `PR ${n}`, author: 'me', headSha: 'h', state: 'open' as const, merged: false, isDraft: false, ...over });
  const signals = (running: number, over: Record<string, unknown> = {}) => ({ headSha: 'h', checks: { state: 'pending' as const, passed: 10 - running, running, total: 10 }, readiness: { reviewDecision: 'APPROVED' }, ...over });
  const status: Record<string, ReturnType<typeof signals>> = { u1: signals(6), u2: signals(1), u3: signals(2, { headSha: 'old' }), u4: signals(2, { readiness: { reviewDecision: 'REVIEW_REQUIRED' } }), u5: signals(3) };
  const likely = likelyToLand([pr(1), pr(2), pr(3), pr(4), pr(5, { author: 'lena' })], (member) => status[member.url] as never, 'me');
  assert.deepEqual(likely.map((each) => [each.number, each.running]), [[2, 1], [1, 6]], 'Nearest to done first; old heads, unapproved and others’ PRs are not');
});

void test('review fixes: a stale selection falls back, the next open step can be a folded decision, the badge counts live', () => {
  const live = [step(1), ...Array.from({ length: 8 }, (_, i) => step(10 + i, 'decide'))];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  const entries = () => triageEntries(day, new Set(live.map((each) => each.id)));
  // A saved selection that is no longer listed: the first open step, not the done summary.
  day = { ...day, selected: 'gone|#99' };
  assert.equal(selectedEntry(day, entries())?.id, step(1).id);
  // Every shown decision handled: the next open step after them is the sixth, folded away, and it shows once selected.
  for (const n of [10, 11, 12, 13, 14]) day = markTriage(day, step(n, 'decide').id, { outcome: 'skipped', at: NOW });
  day = markTriage(day, step(1).id, { outcome: 'done', at: NOW });
  const next = nextOpen(entries(), step(14, 'decide').id);
  assert.equal(next, step(15, 'decide').id, 'The walk goes through folded decisions');
  assert.ok(shownEntries(entries(), false, next).some((entry) => entry.id === next));
  // The badge from the page's steps and the marks, without a merged list: decisions never count.
  assert.equal(liveOpenCount(day, [...live, step(2), step(3, 'more')]), 2);
});

void test('the store keeps this window’s changes when storage fails or comes back empty', () => {
  const saved = new Map<string, string>();
  let full = false;
  const store = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { if (full) throw new Error('QuotaExceededError'); saved.set(key, value); } };
  resetTriageStore();
  updateTriage('sam', (day) => seeTriage(mergeTriage(day, [step(1), step(2)])), NOW, store);
  full = true;
  updateTriage('sam', (day) => markTriage(day, step(1).id, { outcome: 'skipped', at: NOW }), NOW, store);
  updateTriage('sam', (day) => markTriage(day, step(2).id, { outcome: 'skipped', at: NOW }), NOW, store);
  assert.deepEqual(Object.keys(readTriage('sam', NOW, store).marks).sort(), [step(1).id, step(2).id], 'Both kept though neither was saved');
  full = false;
  updateTriage('sam', (day) => selectTriage(day, step(2).id), NOW, store);
  assert.deepEqual(Object.keys(parseTriage(saved.get(triageKey('sam')), NOW).marks).sort(), [step(1).id, step(2).id], 'Saved once storage works again');
  // Storage that reads back nothing: the window's day, not a new one.
  saved.clear();
  updateTriage('sam', (day) => day, NOW, store);
  assert.equal(Object.keys(readTriage('sam', NOW, store).marks).length, 2);
  resetTriageStore();
});

void test('round 2: parks settle only on a complete read and only where they are still the same park', () => {
  const live = [step(1), step(2)];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  const park = (at: number) => ({ action: 'rerun-failed' as const, headSha: 'h', at });
  day = markTriage(markTriage(day, step(1).id, { outcome: 'parked', at: NOW, park: park(NOW) }), step(2).id, { outcome: 'parked', at: NOW, park: park(NOW) });
  // #1 is missing from the page for a moment while a read runs: not done.
  const page = new Map([[step(2).id, { member: { headSha: 'h', url: step(2).member.url } }]]);
  assert.equal(planParks(day, page, () => undefined, NOW + 1000, false), undefined);
  // The read is complete and #1 is still gone: it moved on.
  const plan = planParks(day, page, () => undefined, NOW + 1000, true);
  assert.deepEqual(Object.keys(plan?.settled ?? {}), [step(1).id]);
  // Another window restarted #1's park meanwhile: this plan leaves it alone.
  const elsewhere = markTriage(day, step(1).id, { outcome: 'parked', at: NOW + 500, park: park(NOW + 500) });
  const applied = applyParks(elsewhere, plan as NonNullable<typeof plan>, NOW + 1000);
  assert.deepEqual(applied.resolved, []);
  assert.equal(applied.day.marks[step(1).id]?.park?.at, NOW + 500);
  // On the day it was read from, it settles, once.
  const once = applyParks(day, plan as NonNullable<typeof plan>, NOW + 1000);
  assert.deepEqual([once.resolved, once.day.marks[step(1).id]?.outcome], [[step(1).id], 'done']);
  assert.deepEqual(applyParks(once.day, plan as NonNullable<typeof plan>, NOW + 2000).resolved, [], 'Already settled: nothing to announce');
});

void test('round 2: a woken snooze counts in the badge, and the last count published wins', async () => {
  const live = [step(1), step(2)];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  day = markTriage(day, step(1).id, { outcome: 'snoozed', at: NOW, left: true });
  assert.equal(liveOpenCount(day, live), 2, 'Back on the page after leaving it: open again');
  assert.equal(liveOpenCount(markTriage(day, step(1).id, { outcome: 'snoozed', at: NOW }), live), 1, 'Just snoozed, still on the page: not open');
  resetTriageStore();
  publishTriageCount('sam', NOW, 3);
  publishTriageCount('sam', NOW, 5);
  await Promise.resolve();
  assert.deepEqual(triageCount('sam'), { day: NOW, open: 5 });
  resetTriageStore();
});

void test('round 2: a day this window could not save is laid over the disk, newer marks winning', () => {
  const saved = new Map<string, string>();
  let full = false;
  const store = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { if (full) throw new Error('QuotaExceededError'); saved.set(key, value); } };
  resetTriageStore();
  updateTriage('sam', (day) => seeTriage(mergeTriage(day, [step(1), step(2)])), NOW, store);
  full = true;
  updateTriage('sam', (day) => markTriage(day, step(1).id, { outcome: 'skipped', at: NOW + 10 }), NOW, store);
  // Another window saves a mark for #2, and an older one for #1.
  const other = markTriage(markTriage(parseTriage(saved.get(triageKey('sam')), NOW), step(2).id, { outcome: 'muted', at: NOW + 5 }), step(1).id, { outcome: 'opened', at: NOW + 1 });
  full = false;
  saved.set(triageKey('sam'), serializeTriage(other));
  const day = updateTriage('sam', (value) => selectTriage(value, step(2).id), NOW, store);
  assert.deepEqual([day.marks[step(1).id]?.outcome, day.marks[step(2).id]?.outcome], ['skipped', 'muted']);
  assert.equal(parseTriage(saved.get(triageKey('sam')), NOW).marks[step(1).id]?.outcome, 'skipped', 'Saved once storage takes it');
  assert.equal(overlayDay(newTriageDay(NOW + 86_400_000), day).day, triageDayStart(NOW + 86_400_000), 'An ended day gives way');
  resetTriageStore();
});

void test('the groups list open steps only, so their counts are their rows; Handled today is in the order handled', () => {
  const live = [step(1), step(2), step(3), step(4, 'more', 'fix'), step(5, 'more', 'fix'), step(6, 'decide')];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  const here = new Set(live.map((each) => each.id));
  day = markTriage(day, step(3).id, { outcome: 'skipped', at: NOW + 1 });
  day = markTriage(day, step(1).id, { outcome: 'snoozed', at: NOW + 2 });
  day = markTriage(day, step(5, 'more', 'fix').id, { outcome: 'done', at: NOW + 3 });
  day = markTriage(day, step(2).id, { outcome: 'opened', at: NOW + 4 });
  const entries = triageEntries(day, here);
  const group = (name: string) => entries.filter((entry) => entry.group === name);
  assert.deepEqual(group('next').map((entry) => entry.kept.number), [2], 'Only open rows in Next up; opened is still open');
  assert.ok(['next', 'fix', 'decide'].every((name) => group(name).every((entry) => entry.open)));
  assert.deepEqual(group('handled').map((entry) => entry.kept.number), [3, 1, 5], 'In the order handled, not the list order');
  assert.equal(entries.findIndex((entry) => entry.group === 'handled'), entries.length - 3, 'Handled today is last');
  assert.equal(openCount(entries), group('next').length + group('fix').length, 'The badge is the groups’ rows, decisions aside');
  // Folded by default: j and k walk open steps only, except a handled step the reader selected.
  assert.ok(shownEntries(entries, false, undefined).every((entry) => entry.open));
  assert.deepEqual(shownEntries(entries, false, step(1).id).filter((entry) => !entry.open).map((entry) => entry.kept.number), [1]);
  assert.equal(shownEntries(entries, false, undefined, true).length, entries.length);
  day = showHandled(day, true);
  assert.equal(parseTriage(serializeTriage(day), NOW).handledOpen, true, 'Unfolded is remembered for the day');
  assert.equal(showHandled(day, true), day);
});

void test('the selection: first open by default, next open after an action from the step’s place, handled steps only on request', () => {
  const live = [step(1), step(2), step(3), step(4)];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  const here = new Set(live.map((each) => each.id));
  day = markTriage(day, step(1).id, { outcome: 'snoozed', at: NOW });
  assert.equal(selectedEntry(day, triageEntries(day, here))?.id, step(2).id, 'The first selection is open');
  // #2 was just handled: it shows under Handled today now, but the next open step is the one after its place.
  day = markTriage(day, step(2).id, { outcome: 'done', at: NOW + 1 });
  assert.equal(triageEntries(day, here).at(-1)?.id, step(2).id);
  assert.equal(nextOpen(placedEntries(day, here), step(2).id), step(3).id);
  // j and k walk the open steps; Handled today folded is passed over.
  const shown = () => shownEntries(triageEntries(day, here), false, day.selected);
  assert.equal(moveSelection(shown(), placedEntries(day, here), step(4).id, 1, false), step(4).id, 'The last open step: j stays');
  // A handled step is selected when the reader picks it (or comes back to it from its PR); j goes on from its place.
  day = selectTriage(day, step(2).id);
  assert.equal(selectedEntry(day, triageEntries(day, here))?.id, step(2).id);
  assert.equal(moveSelection(shown(), placedEntries(day, here), step(2).id, 1, false), step(3).id);
  assert.equal(moveSelection(shown(), placedEntries(day, here), step(2).id, -1, false), step(2).id, 'Nothing open before it');
  // Unfolded, j and k walk into Handled today and through it, as it shows.
  const unfolded = shownEntries(triageEntries(day, here), false, day.selected, true);
  assert.equal(moveSelection(unfolded, placedEntries(day, here), step(4).id, 1, true), step(1).id);
  day = selectTriage(day, step(1).id);
  // The last open step handled: nothing to select, Triage is done.
  day = markTriage(markTriage(day, step(3).id, { outcome: 'skipped', at: NOW + 2 }), step(4).id, { outcome: 'muted', at: NOW + 3 });
  assert.equal(nextOpen(placedEntries(day, here), step(4).id), undefined);
  assert.equal(selectedEntry(selectTriage(day, undefined), triageEntries(day, here)), undefined);
});

void test('a woken snooze comes back under New, below the selection, never above it', () => {
  const live = [step(1, 'more', 'fix'), step(2, 'more', 'fix'), step(3, 'more', 'fix')];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  day = markTriage(day, step(2, 'more', 'fix').id, { outcome: 'snoozed', at: NOW });
  // Snoozed, it leaves the page, and shows under Handled today.
  const away = live.filter((each) => each.member.number !== 2);
  day = mergeTriage(day, away);
  assert.deepEqual(triageEntries(day, new Set(away.map((each) => each.id))).map((entry) => [entry.kept.number, entry.group]), [[1, 'fix'], [3, 'fix'], [2, 'handled']]);
  // It woke while #3 was selected: back on the page, open, at the bottom under New, so nothing moves above #3.
  day = selectTriage(day, step(3, 'more', 'fix').id);
  day = mergeTriage(day, live);
  const entries = triageEntries(day, new Set(live.map((each) => each.id)));
  assert.deepEqual(entries.map((entry) => [entry.kept.number, entry.group, entry.open]), [[1, 'fix', true], [3, 'fix', true], [2, 'new', true]]);
  assert.equal(day.handledAt?.[step(2, 'more', 'fix').id], undefined, 'Open again: no longer stamped');
  // Before Triage was shown the list follows the page: a step that wakes then is simply in its place.
  let unseen = mergeTriage(newTriageDay(NOW), live);
  unseen = markTriage(unseen, step(2, 'more', 'fix').id, { outcome: 'snoozed', at: NOW });
  unseen = mergeTriage(mergeTriage(unseen, away), live);
  assert.deepEqual(ids(unseen, live), live.map((each) => each.id));
});

void test('a parked step waits in its own group with its mark, not under Handled today', () => {
  const live = [step(1), step(2)];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  day = markTriage(day, step(1).id, { outcome: 'parked', at: NOW, park: { action: 'rerun-failed', headSha: 'h', at: NOW } });
  day = mergeTriage(day, live, { now: NOW + 1 });
  const entries = triageEntries(day, new Set(live.map((each) => each.id)));
  assert.deepEqual(entries.map((entry) => [entry.kept.number, entry.group, entry.outcome ?? 'open', entry.open]), [[1, 'next', 'parked', false], [2, 'next', 'open', true]]);
  assert.equal(entries.filter((entry) => entry.group === 'handled').length, 0);
  assert.equal(day.handledAt, undefined, 'Nothing stamped');
  assert.equal(nextOpen(entries, step(2).id), undefined, 'Still not a step to go on to');
});

void test('Handled today is in the order steps stopped being open, stamped once and kept across a save', () => {
  const live = [step(1), step(2), step(3)];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  // #1 opened early, #2 skipped later; then #1 moved on by itself, after the skip.
  day = markTriage(day, step(1).id, { outcome: 'opened', at: NOW + 1 });
  day = markTriage(day, step(2).id, { outcome: 'skipped', at: NOW + 2 });
  day = mergeTriage(day, live, { now: NOW + 3 });
  const away = [step(2), step(3)];
  day = mergeTriage(day, away, { now: NOW + 4 });
  assert.deepEqual(day.handledAt, { [step(2).id]: NOW + 2, [step(1).id]: NOW + 4 });
  const order = () => triageEntries(day, new Set(away.map((each) => each.id))).filter((entry) => entry.group === 'handled').map((entry) => entry.kept.number);
  assert.deepEqual(order(), [2, 1]);
  // A later merge keeps the stamps: nothing changes, nothing is written.
  assert.equal(mergeTriage(day, away, { now: NOW + 99 }), day);
  assert.deepEqual(parseTriage(serializeTriage(day), NOW).handledAt, day.handledAt);
});

void test('a day this window could not save keeps its folds and stamps when laid over the disk', () => {
  const disk = seeTriage(mergeTriage(newTriageDay(NOW), [step(1)]));
  const mine = showDecide(showHandled({ ...markTriage(disk, step(1).id, { outcome: 'skipped', at: NOW }), handledAt: { [step(1).id]: NOW } }, true), true);
  const laid = overlayDay(disk, mine);
  assert.deepEqual([laid.handledOpen, laid.decideOpen, laid.handledAt], [true, true, { [step(1).id]: NOW }]);
  // Another window unfolded them: this window's older, folded day does not fold them back.
  const folded = overlayDay(mine, disk);
  assert.deepEqual([folded.handledOpen, folded.decideOpen], [true, true]);
  // A stamp comes with the mark that was kept: this window's newer snooze, the disk's newer skip.
  const both = seeTriage(mergeTriage(newTriageDay(NOW), [step(1), step(2)]));
  const onDisk = { ...markTriage(markTriage(both, step(1).id, { outcome: 'skipped', at: NOW + 1 }), step(2).id, { outcome: 'skipped', at: NOW + 5 }), handledAt: { [step(1).id]: NOW + 1, [step(2).id]: NOW + 5 } };
  const here = { ...markTriage(markTriage(both, step(1).id, { outcome: 'snoozed', at: NOW + 3 }), step(2).id, { outcome: 'snoozed', at: NOW + 2 }), handledAt: { [step(1).id]: NOW + 3, [step(2).id]: NOW + 2 } };
  assert.deepEqual(overlayDay(onDisk, here).handledAt, { [step(1).id]: NOW + 3, [step(2).id]: NOW + 5 });
});

void test('round 2: a newer mark stamps again; no now, no stamp for a step that moved on by itself', () => {
  const live = [step(1), step(2)];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  day = markTriage(day, step(1).id, { outcome: 'skipped', at: NOW + 1 });
  day = markTriage(day, step(2).id, { outcome: 'skipped', at: NOW + 2 });
  day = mergeTriage(day, live, { now: NOW + 3 });
  // #1, skipped first, is snoozed last: it goes after #2.
  day = mergeTriage(markTriage(day, step(1).id, { outcome: 'snoozed', at: NOW + 4 }), live, { now: NOW + 5 });
  const here = new Set(live.map((each) => each.id));
  assert.deepEqual(triageEntries(day, here).map((entry) => entry.kept.number), [2, 1]);
  // #3 moves on by itself in a merge without a time: not stamped (never the epoch), until a merge has one.
  let other = seeTriage(mergeTriage(newTriageDay(NOW), [step(3)]));
  other = mergeTriage(other, []);
  assert.equal(other.handledAt?.[step(3).id], undefined);
  assert.equal(mergeTriage(other, [], { now: NOW + 9 }).handledAt?.[step(3).id], NOW + 9);
});

void test('round 2: a snooze that wakes while the first status read runs still comes back under New', () => {
  const live = [step(1), step(2), step(3)];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  day = markTriage(day, step(1).id, { outcome: 'snoozed', at: NOW });
  day = mergeTriage(day, live.slice(1));
  day = mergeTriage(day, live, { settled: false });
  assert.deepEqual(ids(day, live), [step(2).id, step(3).id, step(1).id]);
  assert.deepEqual(day.fresh, [step(1).id]);
  // The settled read after it keeps it there.
  assert.deepEqual(ids(mergeTriage(day, live), live), [step(2).id, step(3).id, step(1).id]);
});

void test('round 2: the Triage bar lists open steps and a selected handled one, in their places', () => {
  const live = [step(1), step(2), step(3)];
  let day = seeTriage(mergeTriage(newTriageDay(NOW), live));
  day = selectTriage(markTriage(day, step(2).id, { outcome: 'done', at: NOW }), step(2).id);
  const here = new Set(live.map((each) => each.id));
  const shown = shownEntries(triageEntries(day, here), false, day.selected);
  const bar = barSteps(shown, placedEntries(day, here), day.selected);
  assert.deepEqual(bar.map((entry) => entry.id), [step(1).id, step(2).id, step(3).id], '#2 reads 2 of 3, not 3 of 3');
  assert.equal(nextOpen(bar, step(2).id), step(3).id, 'Next goes on to the step after it');
  assert.deepEqual(barSteps(shown, placedEntries(day, here), undefined).map((entry) => entry.id), [step(1).id, step(3).id]);
});

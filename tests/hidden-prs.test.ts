import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hiddenList } from '../lib/hidden-prs';
import type { SnoozedPr } from '../lib/snooze';

const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
const now = at(14, 12);
const member = (number: number, repo = 'org/app') => ({
  url: `https://github.com/${repo}/pull/${number}`, number, repo, title: `Update build ${number}`,
  author: 'Mira', state: 'open' as const, merged: false, isDraft: false,
});
const snooze = (number: number, until?: number): SnoozedPr => ({
  member: member(number), group: String(number), snoozedAt: now, own: false, on: ['activity'], until,
});

void test('snoozes use local calendar days in time order, followed by signals and their deadlines', () => {
  const { groups, counts } = hiddenList([
    { ...snooze(5), own: true, on: ['checks'] }, snooze(3, at(15, 0)), snooze(2, at(14, 23)),
    snooze(4), snooze(1, at(14, 10)), { ...snooze(6), snoozedAt: now - 1000 },
  ], 'All', 'all', '', now);
  assert.deepEqual(groups.map(g => g.label), ['Today', 'Tomorrow', 'On activity', 'On checks']);
  assert.deepEqual(groups.map(g => g.entries.map(e => e.member.number)), [[1, 2], [3], [6, 4], [5]]);
  assert.equal(counts.get('Scheduled'), 3);
});

void test('filtering by repository, author and wake type keeps the complete stack for rescheduling', () => {
  const first = snooze(1);
  const second = { ...first, member: member(2, 'org/worker') };
  const result = hiddenList([first, second, snooze(3, at(15, 9))], 'On activity', 'org/app', ' mira ', now);
  assert.deepEqual(result.groups[0].entries, [first]);
  assert.deepEqual(result.stacks.get(first.group), [first, second]);
  assert.equal(result.counts.get('All'), 3);
  assert.deepEqual(result.repositories, ['org/app', 'org/worker']);
});

void test('muted PRs sort newest first per repository and filter by state and number', () => {
  const muted = [member(1, 'org/worker'), { ...member(2), isDraft: true },
    { ...member(3), state: 'closed' as const, merged: true }, member(4)]
    .map((member, i) => ({ member, mutedAt: new Date(now + i * 1000).toISOString() }));
  const { groups } = hiddenList(muted, 'All', 'all', '', now);
  assert.deepEqual(groups.map(g => g.entries.map(e => e.member.number)), [[4, 3, 2], [1]]);
  const filtered = hiddenList(muted, 'Merged', 'all', '#3', now);
  assert.deepEqual(filtered.groups[0].entries, [muted[2]]);
  assert.equal(filtered.counts.get('Open'), 2);
  assert.equal(filtered.counts.get('Draft'), 1);
  assert.deepEqual(hiddenList(muted, 'Closed', 'all', '', now).groups, []);
});

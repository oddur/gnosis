import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TRIAGE_BADGE_CAP, triageBadgeSource, triageBadges } from '../lib/triage-badges';
import type { QueueItem, ReviewMember } from '../lib/workbench';

const kinds = (input: Parameters<typeof triageBadges>[0], cap?: number) => triageBadges(input, cap).map((badge) => badge.kind);
const current = { id: 'v2', current: true, unread: true };

void test('Explanation ready: a saved explanation for the current head the reader has not opened', () => {
  assert.deepEqual(kinds({ explanation: current }), ['ready']);
  // Opened an earlier version, and this one was written whole: still ready, not an update.
  assert.deepEqual(kinds({ explanation: current, opened: 'v1' }), ['ready']);
  const [badge] = triageBadges({ explanation: current });
  assert.match(badge.text, /explanation ready/i);
  // Opened already, or for an older head: no badge.
  assert.deepEqual(kinds({ explanation: current, opened: 'v2' }), []);
  assert.deepEqual(kinds({ explanation: { ...current, current: false } }), []);
  assert.deepEqual(kinds({}), []);
  // Opened with no read record (one opened before records were kept): the saved list says it is read, so no badge.
  assert.deepEqual(kinds({ explanation: { ...current, unread: false } }), []);
});

void test('Updated: the queue’s words, with the count only when it follows the version opened', () => {
  const update = { id: 'v2', current: true, unread: true, reuse: { from: 'v1', written: 2 } };
  const [badge] = triageBadges({ explanation: update, opened: 'v1' });
  assert.equal(badge.kind, 'updated');
  assert.match(badge.text, /^Updated\b/);
  assert.match(badge.text, /\b2 rewritten\b/);
  // The tooltip is the queue's line.
  assert.match(badge.label, /2 sections rewritten/);
  // Further behind: no number it can't vouch for.
  const [behind] = triageBadges({ explanation: { id: 'v3', current: true, unread: true, reuse: { from: 'v2', written: 1 } }, opened: 'v1' });
  assert.equal(behind.kind, 'updated');
  assert.match(behind.text, /since you read/i);
  assert.doesNotMatch(behind.text, /\d/);
  // An update that rewrote nothing says Updated, with no count, here and in the queue's line.
  const [none] = triageBadges({ explanation: { ...update, reuse: { from: 'v1', written: 0 } }, opened: 'v1' });
  assert.equal(none.kind, 'updated');
  assert.doesNotMatch(none.text, /\d|rewritten/);
  assert.doesNotMatch(none.label, /\d|rewritten/);
  // An update of an older head shows nothing: the PR changed since it.
  assert.deepEqual(kinds({ explanation: { ...update, current: false }, opened: 'v1' }), []);
  // Updated takes the place of Explanation ready: both would name the same explanation.
  assert.deepEqual(kinds({ explanation: update, opened: 'v1' }), ['updated']);
  // Never opened: ready. Opened this one: nothing.
  assert.deepEqual(kinds({ explanation: update }), ['ready']);
  assert.deepEqual(kinds({ explanation: update, opened: 'v2' }), []);
});

void test('Partly viewed: some files viewed, not none and not all', () => {
  const [badge] = triageBadges({ files: { viewed: 3, total: 8 } });
  assert.equal(badge.kind, 'partly');
  assert.match(badge.text, /partly viewed/i);
  assert.match(badge.text, /\b3 of 8 files\b/);
  assert.deepEqual(kinds({ files: { viewed: 0, total: 8 } }), []);
  assert.deepEqual(kinds({ files: { viewed: 8, total: 8 } }), []);
});

void test('In priority order, capped at two', () => {
  assert.equal(TRIAGE_BADGE_CAP, 2);
  const files = { viewed: 1, total: 4 };
  assert.deepEqual(kinds({ explanation: { id: 'v2', current: true, unread: true, reuse: { from: 'v1', written: 1 } }, opened: 'v1', files }), ['updated', 'partly']);
  assert.deepEqual(kinds({ explanation: current, files }), ['ready', 'partly']);
  // The cap keeps the first: a cap of one keeps the explanation's badge over Partly viewed.
  assert.deepEqual(kinds({ explanation: current, files }, 1), ['ready']);
  assert.deepEqual(kinds({ explanation: current, files }, 0), []);
});

const member = (number: number, extra: Partial<ReviewMember> = {}) =>
  ({ number, url: `https://github.com/acme/web/pull/${number}`, baseSha: `base-${number}`, headSha: `head-${number}`, ...extra }) as ReviewMember;

void test('A step’s source: its item’s completed explanation on this PR, current or not', () => {
  const pr = member(1);
  const item = (extra: Partial<QueueItem>): QueueItem =>
    ({ subject: { id: 'subject-1', members: [pr] }, attention: 'requested', ...extra }) as unknown as QueueItem;
  const review = { id: 'v2', prUrl: pr.url, status: 'completed', unread: true, reuse: { from: 'v1', kept: 3, written: 2 } };
  const source = triageBadgeSource(item({ review } as Partial<QueueItem>), pr);
  assert.equal(source.subject, 'subject-1');
  assert.deepEqual(source.pr, { url: pr.url, baseSha: 'base-1', headSha: 'head-1' });
  assert.deepEqual(source.explanation, { id: 'v2', reuse: review.reuse, current: true, unread: true });
  // For an older version of the subject: kept, not current.
  assert.equal(triageBadgeSource(item({ review, reviewOutdated: true } as Partial<QueueItem>), pr).explanation?.current, false);
  // Changed since your GitHub review (a re-review): the explanation of this head is still current, its badges stay.
  const rereview = triageBadgeSource(item({ review, attention: 'updated' } as Partial<QueueItem>), pr);
  assert.equal(rereview.explanation?.current, true);
  assert.deepEqual(triageBadges({ explanation: rereview.explanation, opened: 'v1' }).map((badge) => badge.kind), ['updated']);
  // Still generating: none.
  assert.equal(triageBadgeSource(item({ review: { ...review, status: 'generating' } } as Partial<QueueItem>), pr).explanation, undefined);
  // An explanation of one PR of a stack belongs to that PR: another member's step has none.
  const other = member(2);
  const stack = { subject: { id: 'stack', kind: 'stack', members: [pr, other] }, attention: 'requested', review } as unknown as QueueItem;
  assert.equal(triageBadgeSource(stack, other).explanation, undefined);
  assert.ok(triageBadgeSource(stack, pr).explanation);
  // The stack's own explanation covers every member: each member's step shows it.
  const whole = { ...stack, review: { ...review, snapshot: { subject: { id: 'stack' } } } } as unknown as QueueItem;
  assert.equal(triageBadgeSource(whole, other).explanation?.id, 'v2');
});

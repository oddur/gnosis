import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subjectReviewStatuses } from '../lib/pr-review-status';
import { readinessLabel, subjectReadiness } from '../lib/merge-readiness';
import { queueStatusLead, queueStatusRest, reviewStatusLabel } from '../lib/queue-status';
import type { QueueSignals } from '../lib/queue-signals';
import type { ReviewMember, ReviewSubject } from '../lib/workbench';

const now = 1_000_000;
const pr = (number: number) =>
  ({ url: `https://github.com/example/repo/pull/${number}`, number, headSha: `head-${number}`, state: 'open', merged: false, isDraft: false, baseBranch: 'main' }) as ReviewMember;
function signals(
  member: ReviewMember,
  reviewDecision: string | null,
  mergeState: string,
  checks: QueueSignals['checks'] = { state: 'success', passed: 3, total: 3 },
  mergeable = 'MERGEABLE'
): QueueSignals {
  return {
    url: member.url,
    headSha: member.headSha,
    checkedAt: now,
    comments: 0,
    checks,
    readiness: { state: 'OPEN', isDraft: mergeState === 'DRAFT', mergeable, mergeState, reviewDecision, baseBranch: 'main', baseSha: 'base', behindBy: 0, mergeQueue: false, queueState: null },
  } as QueueSignals;
}
/** What the queue row shows for one PR: the lead's label, and what it says only in the tooltip. */
function row(members: ReviewMember[], values: QueueSignals[], checking = false) {
  const subject = { id: 's', kind: members.length > 1 ? 'stack' : 'pr', title: 't', members, edges: [], warnings: [] } as unknown as ReviewSubject;
  const groups = subjectReviewStatuses(subject, values, checking, now);
  const readiness = subjectReadiness(subject, values, now);
  const lead = queueStatusLead(groups, readiness);
  const stacked = members.length > 1;
  const shown =
    lead?.kind === 'review'
      ? reviewStatusLabel(groups[lead.index].status, stacked ? groups[lead.index].members.length : undefined)
      : lead?.kind === 'readiness'
        ? readinessLabel(readiness)
        : null;
  return { shown, rest: queueStatusRest(groups, readiness, lead, stacked) };
}

void test('a default review status gives way to what needs action', () => {
  const a = pr(1);
  // GitHub reports no review decision and allows the merge: "No review required" is the default most rows share.
  assert.deepEqual(row([a], [signals(a, null, 'UNSTABLE', { state: 'failure', passed: 1, failed: 1, total: 2 })]), {
    shown: 'Checks need attention',
    rest: ['No review required'],
  });
  assert.deepEqual(row([a], [signals(a, null, 'CLEAN')]), { shown: 'Ready to merge', rest: ['No review required'] });
});

void test('merging leads an approval, and a person’s decision leads a merge blocker of the same weight', () => {
  const a = pr(1);
  assert.deepEqual(row([a], [signals(a, 'APPROVED', 'CLEAN')]), { shown: 'Ready to merge', rest: ['Approved'] });
  // Changes requested and conflicts are both danger: the review decision leads.
  assert.deepEqual(row([a], [signals(a, 'CHANGES_REQUESTED', 'DIRTY', undefined, 'CONFLICTING')]), {
    shown: 'Changes requested',
    rest: ['Merge conflicts'],
  });
  // Readiness "Approval required" repeats "Awaiting review", so it is neither shown nor read out again.
  assert.deepEqual(row([a], [signals(a, 'REVIEW_REQUIRED', 'BLOCKED', { state: 'pending', passed: 1, total: 3 })]), {
    shown: 'Awaiting review',
    rest: [],
  });
  // A danger readiness leads a good review.
  assert.deepEqual(row([a], [signals(a, 'APPROVED', 'DIRTY', undefined, 'CONFLICTING')]), {
    shown: 'Merge conflicts',
    rest: ['Approved'],
  });
});

void test('neutral states still show when nothing else does', () => {
  const draft = { ...pr(2), isDraft: true } as ReviewMember;
  assert.deepEqual(row([draft], [signals(draft, null, 'DRAFT')]), { shown: 'Draft', rest: [] });
  const a = pr(1);
  // Still loading: the row says it is checking, rather than nothing.
  assert.deepEqual(row([a], [], true), { shown: 'Checking review status', rest: ['Readiness unknown'] });
});

void test('a row with only defaults shows no status, and still names them', () => {
  const a = pr(1);
  // GitHub has not finished evaluating the merge (HAS_HOOKS): readiness unknown, and no review required.
  assert.deepEqual(row([a], [signals(a, null, 'HAS_HOOKS')]), {
    shown: null,
    rest: ['No review required', 'Readiness unknown'],
  });
});

void test('a stack leads with its next merge over a shared default, and counts its review groups', () => {
  const [a, b, c] = [pr(376), pr(377), pr(378)];
  const values = [a, b, c].map((m) => signals(m, null, 'CLEAN', { state: 'neutral', passed: 0, total: 0 }));
  assert.deepEqual(row([a, b, c], values), { shown: 'Next: #376 ready to merge', rest: ['3 PRs · No review required'] });
  // One PR in the stack has changes requested: that leads.
  values[1] = signals(b, 'CHANGES_REQUESTED', 'CLEAN');
  assert.deepEqual(row([a, b, c], values), {
    shown: '1 PR · Changes requested',
    rest: ['2 PRs · No review required', 'Next: #376 ready to merge'],
  });
});

void test('a stack never speaks its review decision twice', () => {
  const [a, b, c] = [pr(376), pr(377), pr(378)];
  // Changes requested on the base PR: the stack's readiness names the next PR GitHub would merge, which is only ever
  // a ready one, so it never repeats "changes requested".
  const values = [signals(a, 'CHANGES_REQUESTED', 'CLEAN'), signals(b, null, 'CLEAN'), signals(c, null, 'CLEAN')];
  const { shown, rest } = row([a, b, c], values);
  assert.equal(shown, '1 PR · Changes requested');
  assert.deepEqual(rest, ['2 PRs · No review required', 'Next: #377 ready to merge']);
  assert.ok(![shown, ...rest].slice(1).some((label) => /changes requested/i.test(label)));
});

void test('out-of-date statuses read as their badges word them', () => {
  const a = pr(1);
  const old = { ...signals(a, 'APPROVED', 'UNSTABLE'), checkedAt: now - 60 * 60_000 };
  // Both are out of date: they rank by the tones GitHub reported, so the warning still leads the approval.
  assert.deepEqual(row([a], [old]), { shown: 'Checks need attention · Out of date', rest: ['Approved · Out of date'] });
  // A stale default never leads a stale blocker.
  const conflicts = { ...signals(a, null, 'DIRTY', undefined, 'CONFLICTING'), checkedAt: now - 60 * 60_000 };
  assert.deepEqual(row([a], [conflicts]), { shown: 'Merge conflicts · Out of date', rest: ['Not reviewed · Out of date'] });
  // Only stale defaults: no status shows.
  const quiet = { ...signals(a, null, 'HAS_HOOKS'), checkedAt: now - 60 * 60_000 };
  assert.equal(row([a], [quiet]).shown, null);
});

void test('a stack that says nothing to act on leads nothing, and merged stacks are not said twice', () => {
  const [a, b] = [pr(376), pr(377)];
  // GitHub has not finished evaluating either PR: "Stack readiness unknown" is a default, like "Readiness unknown".
  assert.deepEqual(row([a, b], [signals(a, null, 'HAS_HOOKS'), signals(b, null, 'HAS_HOOKS')]), {
    shown: null,
    rest: ['2 PRs · No review required', 'Stack readiness unknown'],
  });
  const merged = [{ ...a, merged: true }, { ...b, merged: true }] as ReviewMember[];
  // The review status already says "2 PRs · Merged": no "Also: Stack merged".
  assert.deepEqual(row(merged, merged.map((m) => signals(m, null, 'CLEAN'))), { shown: '2 PRs · Merged', rest: [] });
});

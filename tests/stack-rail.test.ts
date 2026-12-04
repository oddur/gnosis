import test from 'node:test';
import assert from 'node:assert/strict';
import { stackRail, railNode } from '../lib/stack-rail';
import type { QueueSignals } from '../lib/queue-signals';
import type { ReviewMember, ReviewSubject } from '../lib/workbench';

const member = (n: number, base: string, head: string, extra: Partial<ReviewMember> = {}): ReviewMember =>
  ({
    number: n,
    repo: 'o/r',
    headRepo: 'o/r',
    baseRepo: 'o/r',
    url: `https://github.com/o/r/pull/${n}`,
    title: `PR ${n}`,
    description: '',
    author: 'maya',
    role: 'review-requested',
    baseBranch: base,
    headBranch: head,
    baseSha: `base-${n}`,
    headSha: `head-${n}`,
    merged: false,
    state: 'open',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    labels: [],
    mergeable: true,
    isDraft: false,
    commitCount: 1,
    requestedReviewers: [],
    requestedTeams: [],
    mergeableState: 'clean',
    autoMerge: null,
    milestone: null,
    ...extra,
  }) as ReviewMember;

const signal = (m: ReviewMember, checks: QueueSignals['checks']['state'], readiness: Partial<NonNullable<QueueSignals['readiness']>> = {}, checkedAt = 1): QueueSignals => ({
  url: m.url,
  headSha: m.headSha,
  checkedAt,
  comments: 0,
  checks: { state: checks, passed: 3, total: 4 },
  readiness: { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', reviewDecision: null, baseBranch: m.baseBranch, baseSha: 'b', behindBy: 0, mergeQueue: false, queueState: null, ...readiness },
});

// A three-PR chain on develop, listed out of order: 10 ← 11 ← 12.
const a = member(10, 'develop', 'a');
const b = member(11, 'a', 'b', { requestedReviewers: ['Oddur'] });
const c = member(12, 'b', 'c', { isDraft: true });
const subject: ReviewSubject = {
  id: 'stack',
  kind: 'stack',
  title: 'Stack',
  members: [b, c, a],
  edges: [
    { parent: a.url, child: b.url, evidence: 'branch' },
    { parent: b.url, child: c.url, evidence: 'branch' },
  ],
  warnings: [],
};

void test('lists the top of the stack first, marks the current PR, and ends on the base branch', () => {
  const rail = stackRail(subject, b.url, [], 'oddur', 1);
  assert.deepEqual(rail.nodes.map((node) => node.member.number), [12, 11, 10]);
  assert.deepEqual(rail.nodes.map((node) => node.current), [false, true, false]);
  assert.equal(rail.base, 'develop');
  assert.equal(rail.linear, true);
  assert.deepEqual(rail.nodes.map((node) => node.state), ['draft', 'open', 'open']);
});

void test('maps checks, reviews and conflicts from the status read for each head', () => {
  const rail = stackRail(
    subject,
    b.url,
    [
      signal(a, 'failure', { mergeable: 'CONFLICTING', reviewDecision: 'APPROVED' }),
      signal(b, 'pending'),
      signal(c, 'success', { reviewDecision: 'CHANGES_REQUESTED' }),
    ],
    'oddur',
    1
  );
  const [top, middle, bottom] = rail.nodes;
  assert.deepEqual([top.checks, top.review, top.conflicts], ['passed', 'changes', undefined]);
  assert.deepEqual([middle.checks, middle.review, middle.conflicts], ['running', 'waiting-on-you', undefined]);
  assert.deepEqual([bottom.checks, bottom.review, bottom.conflicts], ['failing', 'approved', true]);
  assert.equal(bottom.statusText, 'Checks failing, Approved, Merge conflicts');
  assert.equal(top.statusText, 'Draft, Checks passed, Changes requested');
});

void test('leaves out what was not read: another head, no checks, or no decision', () => {
  const old = { ...signal(a, 'failure'), headSha: 'older' };
  const none = { ...signal(b, 'neutral'), checks: { state: 'neutral' as const, passed: 0, total: 0 } };
  const rail = stackRail(subject, a.url, [old, none], null, 1);
  const [, middle, bottom] = rail.nodes;
  assert.deepEqual([bottom.checks, bottom.review, bottom.conflicts, bottom.statusText], [undefined, undefined, undefined, '']);
  // Without a signed-in account nobody is waiting on "you".
  assert.deepEqual([middle.checks, middle.review], [undefined, undefined]);
});

void test('the freshest read for the head wins', () => {
  const rail = stackRail(subject, a.url, [signal(a, 'failure', {}, 1), signal(a, 'success', {}, 5)], null, 5);
  assert.equal(rail.nodes[2].checks, 'passed');
});

void test('your own PR never waits on you; a merged or closed PR shows only its state', () => {
  assert.equal(railNode(member(1, 'main', 'x', { author: 'oddur', requestedReviewers: ['oddur'] }), undefined, false, 'oddur').review, undefined);
  const merged = railNode(member(2, 'main', 'y', { merged: true, requestedReviewers: ['oddur'] }), signal(member(2, 'main', 'y'), 'failure', { mergeable: 'CONFLICTING' }), false, 'oddur');
  assert.deepEqual([merged.state, merged.checks, merged.review, merged.conflicts, merged.statusText], ['merged', undefined, undefined, undefined, 'Merged']);
  const closed = railNode(member(3, 'main', 'z', { state: 'closed' }), undefined, false, null);
  assert.deepEqual([closed.state, closed.statusText], ['closed', 'Closed']);
});

void test('a group that is not one chain still lists dependents above what they build on', () => {
  const d = member(13, 'a', 'd');
  const forked: ReviewSubject = { ...subject, members: [a, b, d], edges: [{ parent: a.url, child: b.url, evidence: 'branch' }, { parent: a.url, child: d.url, evidence: 'branch' }] };
  const rail = stackRail(forked, a.url, [], null, 1);
  assert.equal(rail.linear, false);
  assert.equal(rail.nodes.at(-1)?.member.number, 10);
  assert.equal(rail.base, 'develop');
});

void test('a group that cannot be ordered keeps its listed order, and the base only when its roots agree', () => {
  // #10 and #12 form a cycle, so there is no order; #11 has no edges.
  const cycle: ReviewSubject = {
    ...subject,
    members: [b, c, a],
    edges: [
      { parent: a.url, child: c.url, evidence: 'manual' },
      { parent: c.url, child: a.url, evidence: 'manual' },
    ],
  };
  const rail = stackRail(cycle, b.url, [], null, 1);
  assert.equal(rail.ordered, false);
  assert.deepEqual(rail.nodes.map((node) => node.member.number), [11, 12, 10]);
  // Only #11 has no parent in the group, and it merges into branch a.
  assert.equal(rail.base, 'a');
  const apart: ReviewSubject = { ...subject, members: [a, member(20, 'main', 'z')], edges: [] };
  assert.equal(stackRail(apart, a.url, [], null, 1).base, '', 'Two roots on different branches name no base');
  assert.equal(stackRail(subject, b.url, [], null, 1).ordered, true);
});

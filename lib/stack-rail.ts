/**
 * The stack rail in a stacked PR's Summary sidebar: one node per PR, the top of the stack first, then the branch the
 * stack merges into. Each node carries the status a reader wants at a glance, from the status reads Gnosis already
 * holds for the PR's current head (lib/queue-signals.ts); it adds no GitHub reads. A status nobody read stays absent.
 */
import { hasMergeConflicts } from './merge-conflicts';
import { queueSignalKey, type QueueSignals } from './queue-signals';
import { stackDependencyOrder, stackMergeTarget } from './stack-overview';
import type { ReviewMember, ReviewSubject } from './workbench';

export type RailChecks = 'failing' | 'running' | 'passed';
export type RailReview = 'approved' | 'changes' | 'waiting-on-you';
export type RailState = 'open' | 'draft' | 'merged' | 'closed';

export interface StackRailNode {
  member: ReviewMember;
  current: boolean;
  state: RailState;
  /** Absent when no status was read for this head, or the PR is merged or closed. */
  checks?: RailChecks;
  review?: RailReview;
  /** GitHub reports conflicts with the base. Absent when it does not, or nobody read it. */
  conflicts?: true;
  /** Every status in words, for the node's accessible name and tooltip. */
  statusText: string;
}
export interface StackRail {
  nodes: StackRailNode[];
  /** The branch the bottom PR merges into; the rail's last, hollow node. */
  base: string;
  /** False when the PRs are not one chain: the rail still lists them, dependents above what they build on. */
  linear: boolean;
}

export const RAIL_CHECKS_LABEL: Readonly<Record<RailChecks, string>> = { failing: 'Checks failing', running: 'Checks running', passed: 'Checks passed' };
export const RAIL_REVIEW_LABEL: Readonly<Record<RailReview, string>> = { approved: 'Approved', changes: 'Changes requested', 'waiting-on-you': 'Waiting on your review' };
export const RAIL_STATE_LABEL: Readonly<Record<RailState, string>> = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };

/** The freshest value read for the member's current head, whatever its age, as the stack page's chain reads it. */
function signalFor(member: ReviewMember, signals: readonly QueueSignals[]) {
  let freshest: QueueSignals | undefined;
  for (const value of signals)
    if (queueSignalKey(value) === queueSignalKey(member) && (!freshest || value.checkedAt > freshest.checkedAt)) freshest = value;
  return freshest;
}

export function railNode(member: ReviewMember, signal: QueueSignals | undefined, current: boolean, login: string | null): StackRailNode {
  const merged = member.merged || signal?.readiness?.state === 'MERGED';
  const closed = !merged && (member.state === 'closed' || signal?.readiness?.state === 'CLOSED');
  const state: RailState = merged ? 'merged' : closed ? 'closed' : member.isDraft ? 'draft' : 'open';
  const node: StackRailNode = { member, current, state, statusText: '' };
  if (state === 'open' || state === 'draft') {
    const checks = signal?.checks;
    if (checks && checks.total > 0)
      node.checks = checks.state === 'failure' ? 'failing' : checks.state === 'pending' ? 'running' : checks.state === 'success' ? 'passed' : undefined;
    const decision = signal?.readiness?.reviewDecision;
    const you = !!login && member.author.toLowerCase() !== login.toLowerCase() && member.requestedReviewers.some((name) => name.toLowerCase() === login.toLowerCase());
    node.review = decision === 'CHANGES_REQUESTED' ? 'changes' : decision === 'APPROVED' ? 'approved' : you ? 'waiting-on-you' : undefined;
    if (signal?.readiness && hasMergeConflicts(signal.readiness)) node.conflicts = true;
    if (!node.checks) delete node.checks;
    if (!node.review) delete node.review;
  }
  node.statusText = [
    state !== 'open' && RAIL_STATE_LABEL[state],
    node.checks && RAIL_CHECKS_LABEL[node.checks],
    node.review && RAIL_REVIEW_LABEL[node.review],
    node.conflicts && 'Merge conflicts',
  ]
    .filter(Boolean)
    .join(', ');
  return node;
}

/** The rail for `subject` with `currentUrl` marked: the top of the stack first, the base branch last. */
export function stackRail(subject: ReviewSubject, currentUrl: string, signals: readonly QueueSignals[], login: string | null, now = Date.now()): StackRail {
  const order = stackDependencyOrder(subject);
  const bottom = order.members.at(0);
  const nodes = [...order.members].reverse().map((member) => railNode(member, signalFor(member, signals), member.url === currentUrl, login));
  const base = bottom ? stackMergeTarget(subject, bottom, signalFor(bottom, signals), now).branch : '';
  return { nodes, base, linear: order.linear };
}

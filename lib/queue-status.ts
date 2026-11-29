import { readinessLabel, type MergeReadiness } from './merge-readiness';
import type { PrReviewStatus, ReviewStatusGroup } from './pr-review-status';

/** The review status badge already says these: the readiness slot keeps to merge eligibility. */
export const READINESS_REVIEW_LABELS = ['Changes requested', 'Approval required', 'Draft PR', 'Merged', 'Closed'];
/** In a queue row, a stack's review groups ("2 PRs · Merged") also say these. */
const SAID_BY_REVIEW = [...READINESS_REVIEW_LABELS, 'Stack merged', 'Stack closed'];

/** A review status as its badge words it: "Approved", or "3 PRs · Approved" for a stack's group. */
export function reviewStatusLabel(status: PrReviewStatus, count?: number, staleLabel = 'Out of date') {
  const label = count === undefined ? status.label : `${count} ${count === 1 ? 'PR' : 'PRs'} · ${status.label}`;
  return status.stale ? `${label} · ${staleLabel}` : label;
}

/** The status a queue row shows: one of its review status groups, or its merge readiness. */
export type QueueStatusLead = { kind: 'review'; index: number } | { kind: 'readiness' } | null;

const urgency: Record<string, number> = { danger: 0, warning: 1, success: 2, info: 3, muted: 4 };

/** The tone a review status had before it went out of date (an out-of-date status is muted). */
const reviewTones: Partial<Record<PrReviewStatus['kind'], PrReviewStatus['tone']>> = {
  'changes-requested': 'danger',
  'awaiting-review': 'warning',
  approved: 'success',
  merged: 'info',
};

/**
 * A queue row shows one status: the one that most needs action. Problems lead (danger, then warning), then good
 * news, then neutral states such as Draft. On a tie, a person's decision (Changes requested, Awaiting review) leads a
 * merge blocker, and "Ready to merge" leads "Approved", since merging is the next step. An out-of-date status ranks by
 * the tone it had when GitHub reported it, so a stale conflict still leads a stale default.
 *
 * Defaults lead nothing, out of date or not: an unknown review decision ("No review required", "Not reviewed"), and a
 * readiness that says nothing to act on (muted, such as "Readiness unknown" or "Stack readiness unknown"). When only
 * those remain, the row shows no status; the row still names them to assistive technology and in the lead's tooltip.
 */
export function queueStatusLead(groups: readonly ReviewStatusGroup[], readiness: MergeReadiness): QueueStatusLead {
  const candidates: { lead: NonNullable<QueueStatusLead>; tone: string; review: boolean }[] = [];
  groups.forEach((group, index) => {
    const { kind, stale, tone } = group.status;
    if (kind === 'unknown') return;
    candidates.push({
      lead: { kind: 'review', index },
      tone: stale ? (reviewTones[kind] ?? 'muted') : tone,
      review: true,
    });
  });
  const reported = readiness.stale ? (readiness.reportedTone ?? readiness.tone) : readiness.tone;
  if (!SAID_BY_REVIEW.includes(readiness.label) && reported !== 'muted')
    candidates.push({ lead: { kind: 'readiness' }, tone: reported, review: false });
  if (!candidates.length) return null;
  const rank = (c: (typeof candidates)[number]) =>
    (urgency[c.tone] ?? 4) * 2 + (c.tone === 'success' ? Number(c.review) : Number(!c.review));
  return candidates.reduce((best, c) => (rank(c) < rank(best) ? c : best)).lead;
}

/** Everything a row's status covers except its lead, in order: the review groups, then readiness. */
export function queueStatusRest(
  groups: readonly ReviewStatusGroup[],
  readiness: MergeReadiness,
  lead: QueueStatusLead,
  stacked: boolean,
  /** As the review badges word a stale status (`reviewStaleLabel`). Readiness uses the readiness badge's wording. */
  reviewStaleLabel?: string
): string[] {
  const review = groups.flatMap((group, index) =>
    lead?.kind === 'review' && lead.index === index
      ? []
      : [reviewStatusLabel(group.status, stacked ? group.members.length : undefined, reviewStaleLabel)]
  );
  const merge =
    lead?.kind === 'readiness' || SAID_BY_REVIEW.includes(readiness.label) ? [] : [readinessLabel(readiness)];
  return [...review, ...merge];
}

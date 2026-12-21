import { explanationStateLabel, explanationUpdate, explanationUpdateBadge } from './since-read';
import type { QueueItem, ReviewMember } from './workbench';

/**
 * Triage's row badges (components/TriagePage.tsx): what the reader has of a PR's explanation and files, at a glance.
 * Pure. In priority order, at most `TRIAGE_BADGE_CAP` of them:
 *
 * - **Updated**: the saved explanation, current for the PR's head, updates a version the reader opened, and they have
 *   not opened it. An explanation of an older head shows no badge. The words are
 *   the queue's (lib/since-read.ts `explanationUpdate`): "Updated · 2 rewritten", or "Updated since you read" when the
 *   reader is further behind.
 * - **Explanation ready**: a saved explanation for the PR's current head, unread and not opened. An update is
 *   Updated instead: both would name the same explanation.
 * - **Partly viewed**: some of the PR's files at this head are viewed, not all ("Partly viewed · 3 of 8 files").
 */
export const TRIAGE_BADGE_CAP = 2;

export type TriageBadgeKind = 'updated' | 'ready' | 'partly';
export interface TriageBadge {
  kind: TriageBadgeKind;
  /** The badge's words. */
  text: string;
  /** The longer words, for its tooltip and the row's name. */
  label: string;
}

export interface TriageBadgeInput {
  /** The PR's saved explanation, completed; `current` when it explains the PR's head now, `unread` until it is opened. */
  explanation?: { id: string; reuse?: { from: string; written: number }; current: boolean; unread: boolean };
  /** The version of the explanation the reader opened last (lib/use-since-read.ts `openedVersion`). */
  opened?: string;
  /** The PR's files at this head that read as viewed (lib/file-view-progress.ts `viewedFileCount`). */
  files?: { viewed: number; total: number };
}

export function triageBadges({ explanation, opened, files }: TriageBadgeInput, cap = TRIAGE_BADGE_CAP): TriageBadge[] {
  const badges: TriageBadge[] = [];
  // An explanation of an older head says nothing here: the PR changed since it.
  const shown = explanation?.current ? explanation : undefined;
  const update = shown && explanationUpdate(shown, opened);
  if (shown && update) badges.push({ kind: 'updated', text: explanationUpdateBadge(update), label: explanationStateLabel(shown, opened) });
  // Never opened: unread in the saved list, and not the version the read record names (a record can be missing for
  // one opened before records were kept, so unread decides).
  else if (shown?.unread && shown.id !== opened) badges.push({ kind: 'ready', text: 'Explanation ready', label: 'Explanation ready' });
  if (files && files.viewed > 0 && files.viewed < files.total) {
    const text = `Partly viewed · ${files.viewed.toLocaleString()} of ${files.total.toLocaleString()} files`;
    badges.push({ kind: 'partly', text, label: text });
  }
  return badges.slice(0, Math.max(0, cap));
}

/** What a row's badges read beyond the step: the key its read record is under, its explanation, and its PR's head. */
export interface TriageBadgeSource {
  /** The queue subject: "since you read" is saved under it (lib/since-read.ts `sinceReadKey`). */
  subject: string;
  explanation?: TriageBadgeInput['explanation'];
  pr: Pick<ReviewMember, 'url' | 'baseSha' | 'headSha'>;
}

/**
 * A step's source: its item's saved explanation when it is completed and on this PR or, for a stack, on the stack as a
 * whole, which every member's step shows. Current while it explains the subject as it is now (not `reviewOutdated`),
 * whatever the item's attention: a PR that changed since your GitHub review keeps its explanation's badges.
 */
export function triageBadgeSource(item: QueueItem, member: ReviewMember): TriageBadgeSource {
  const { review } = item;
  const members = item.subject.members;
  const owner = review && (members.some((one) => one.url === review.prUrl) ? review.prUrl : members[0]?.url);
  const wholeStack = item.subject.kind === 'stack' && review?.snapshot?.subject.id === item.subject.id;
  const explanation =
    review && (review.status ?? 'completed') === 'completed' && (owner === member.url || wholeStack)
      ? { id: review.id, ...(review.reuse ? { reuse: review.reuse } : {}), current: !item.reviewOutdated, unread: !!review.unread }
      : undefined;
  return { subject: item.subject.id, ...(explanation ? { explanation } : {}), pr: { url: member.url, baseSha: member.baseSha, headSha: member.headSha } };
}

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { readReviewState, reviewStateVersion, subscribeReviewState, writeReviewState } from './renderer-review-state';
import {
  openVersion,
  readSections,
  readSinceReadRecord,
  reuseChain,
  sinceRead,
  sinceReadKey,
  withSeen,
  type SinceRead,
} from './since-read';
import type { ReviewGuide, ReviewHistoryEntry } from './types';

export interface SinceReadState {
  reviewId: string;
  result: SinceRead;
  baselineHead?: string;
  /** What the reader had seen of this version when it opened (`ReadVersion.seen`). */
  seenAtOpen: ReadonlySet<string>;
  /** Saves sections the reader has now read in this version. */
  markSeen: (ids: readonly string[]) => void;
}

/**
 * "Since you read" for the explanation the tab shows (lib/since-read.ts). Each time the reader opens a version, it is
 * recorded per PR with the reading state; the version opened before it is the baseline it is compared against. The
 * result stays for that version, so the markers stay while the reader reads it. `review` is undefined while nothing
 * saved shows (a draft, a load); `active` is whether the tab shows it. It waits for saved review state and for the
 * history to list the version, whose save time orders versions.
 */
export function useSinceRead(
  review: ReviewGuide | undefined,
  subject: string,
  entries: readonly Pick<ReviewHistoryEntry, 'id' | 'savedAt' | 'reuse'>[],
  active: boolean
): SinceReadState | undefined {
  const [state, setState] = useState<{ reviewId: string; result?: SinceRead; baselineHead?: string; seenAtOpen: ReadonlySet<string> }>();
  const reviewId = review?.reviewId;
  // Saved review state may still be loading: the open is recorded once it has.
  const stateVersion = useSyncExternalStore(subscribeReviewState, reviewStateVersion);
  const entry = entries.find((one) => one.id === reviewId);
  // The versions each one updated, as the history lists them: a change there computes again.
  const chainKey = entries.map((one) => `${one.id}<${one.reuse?.from ?? ''}@${one.savedAt}`).join(',');
  useEffect(() => {
    if (!active || !review || !reviewId || !entry || state?.reviewId === reviewId) return;
    const key = sinceReadKey(subject);
    let saved: unknown;
    try {
      saved = readReviewState(key);
    } catch {
      return;
    }
    const opened = {
      reviewId,
      savedAt: entry.savedAt,
      ...(review.headSha ? { headSha: review.headSha } : {}),
      sections: readSections(review.slides),
    };
    const record = readSinceReadRecord(saved);
    const { save, baseline } = openVersion(record, opened);
    if (save) void writeReviewState(key, save).catch(() => {});
    // The version each one updated: this one's own, the others' from the history.
    const updatedFrom = (id: string) => (id === reviewId ? review.reuse?.from : entries.find((one) => one.id === id)?.reuse?.from);
    const result = baseline && sinceRead(opened, baseline, reuseChain(reviewId, baseline.reviewId, updatedFrom));
    const seenAtOpen = new Set(!save && record?.current.reviewId === reviewId ? (record.current.seen ?? []) : []);
    setState({ reviewId, ...(result ? { result } : {}), ...(baseline?.headSha ? { baselineHead: baseline.headSha } : {}), seenAtOpen });
  }, [active, reviewId, subject, stateVersion, !!entry, chainKey]);
  const markSeen = useCallback(
    (ids: readonly string[]) => {
      if (!reviewId || !ids.length) return;
      const key = sinceReadKey(subject);
      try {
        const next = withSeen(readSinceReadRecord(readReviewState(key)), reviewId, ids);
        if (next) void writeReviewState(key, next).catch(() => {});
      } catch {
        // Saved progress is still loading: the strip counts what was seen for this session.
      }
    },
    [reviewId, subject]
  );
  return state?.result && state.reviewId === reviewId
    ? { reviewId: state.reviewId, result: state.result, baselineHead: state.baselineHead, seenAtOpen: state.seenAtOpen, markSeen }
    : undefined;
}

/** The version of a PR's explanation the reader opened last, for the queue's line (`explanationStateLabel`). */
export function openedVersion(subject: string): string | undefined {
  try {
    return readSinceReadRecord(readReviewState(sinceReadKey(subject)))?.current.reviewId;
  } catch {
    // Saved progress is still loading.
    return undefined;
  }
}

/** `openedVersion`, followed: a row shows the new value once state loads or the reader opens a version. */
export function useOpenedVersion(subject: string): string | undefined {
  return useSyncExternalStore(subscribeReviewState, () => openedVersion(subject));
}

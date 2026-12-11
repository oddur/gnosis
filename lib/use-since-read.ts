import { useEffect, useState } from 'react';
import { readReviewState, writeReviewState } from './renderer-review-state';
import { openVersion, readSections, readSinceReadRecord, reuseChain, sinceRead, sinceReadKey, type SinceRead } from './since-read';
import type { ReviewGuide, ReviewHistoryEntry } from './types';

/**
 * "Since you read" for the explanation the tab shows (lib/since-read.ts). Each time the reader opens a version, it is
 * recorded per PR with the reading state; the version opened before it is the baseline it is compared against. The
 * result stays for that version, so the markers stay while the reader reads it. `review` is undefined while nothing
 * saved shows (a draft, a load); `active` is whether the tab shows it.
 */
export function useSinceRead(
  review: ReviewGuide | undefined,
  subject: string,
  entries: readonly Pick<ReviewHistoryEntry, 'id' | 'savedAt' | 'reuse'>[],
  active: boolean
): { reviewId: string; result: SinceRead; baselineHead?: string } | undefined {
  const [state, setState] = useState<{ reviewId: string; result?: SinceRead; baselineHead?: string }>();
  const reviewId = review?.reviewId;
  useEffect(() => {
    if (!active || !review || !reviewId || state?.reviewId === reviewId) return;
    const key = sinceReadKey(subject);
    let saved: unknown;
    try {
      saved = readReviewState(key);
    } catch {
      // Saved progress is still loading: this open is recorded the next time the tab shows it.
      return;
    }
    const savedAt = entries.find((entry) => entry.id === reviewId)?.savedAt ?? review.generatedAt;
    const opened = {
      reviewId,
      ...(savedAt ? { savedAt } : {}),
      ...(review.headSha ? { headSha: review.headSha } : {}),
      sections: readSections(review.slides),
    };
    const { save, baseline } = openVersion(readSinceReadRecord(saved), opened);
    if (save) void writeReviewState(key, save).catch(() => {});
    // The version each one updated: this one's own, the others' from the history.
    const updatedFrom = (id: string) => (id === reviewId ? review.reuse?.from : entries.find((entry) => entry.id === id)?.reuse?.from);
    const result = baseline && sinceRead(opened, baseline, reuseChain(reviewId, baseline.reviewId, updatedFrom));
    setState({ reviewId, ...(result ? { result } : {}), ...(baseline?.headSha ? { baselineHead: baseline.headSha } : {}) });
  }, [active, reviewId, subject]);
  return state?.result && state.reviewId === reviewId ? { reviewId: state.reviewId, result: state.result, baselineHead: state.baselineHead } : undefined;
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

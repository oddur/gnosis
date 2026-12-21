import { useEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import { readReviewState, reviewStateVersion, subscribeReviewState, writeReviewState } from './renderer-review-state';
import { loadExplanation, peekExplanation } from './explanation-workspace';
import {
  openVersion,
  readSections,
  readSinceReadRecord,
  reuseChain,
  seenOnOpen,
  seenRecorder,
  sinceRead,
  sinceReadKey,
  briefFingerprint,
  type ReadVersion,
  type SinceRead,
} from './since-read';
import type { ReviewGuide, ReviewHistoryEntry } from './types';

export interface SinceReadState {
  reviewId: string;
  result: SinceRead;
  baselineHead?: string;
  baselineId: string;
  /** The baseline's Brief fingerprint, when its record has one (lib/since-read.ts `briefFingerprint`). */
  baselineBrief?: string;
  /** What the reader had seen of this version when it opened (`ReadVersion.seen`). */
  seenAtOpen: ReadonlySet<string>;
  /** Saves sections the reader has now read in this version. */
  markSeen: (ids: readonly string[]) => void;
}

/** The longest chain of updates followed back to the baseline. */
const CHAIN_LIMIT = 100;

/**
 * "Since you read" for the explanation the tab shows (lib/since-read.ts). Each time the reader opens a version, it is
 * recorded per PR with the reading state; the version opened before it is the baseline it is compared against. The
 * baseline and what was seen stay for that version while it shows; the comparison follows the history as it loads.
 * `review` is undefined while nothing saved shows (a draft, a load); `active` is whether the tab shows it. It waits for
 * saved review state and for the history to list the version, whose save time orders versions.
 */
export function useSinceRead(
  review: ReviewGuide | undefined,
  subject: string,
  entries: readonly Pick<ReviewHistoryEntry, 'id' | 'savedAt' | 'reuse'>[],
  active: boolean
): SinceReadState | undefined {
  const [opened, setOpened] = useState<{
    reviewId: string;
    baseline?: ReadVersion;
    seenAtOpen: ReadonlySet<string>;
    markSeen: (ids: readonly string[]) => void;
  }>();
  const reviewId = review?.reviewId;
  // Saved review state may still be loading: the open is recorded once it has.
  const stateVersion = useSyncExternalStore(subscribeReviewState, reviewStateVersion);
  const entry = entries.find((one) => one.id === reviewId);
  useEffect(() => {
    if (!active || !review || !reviewId || !entry || opened?.reviewId === reviewId) return;
    const key = sinceReadKey(subject);
    let saved: unknown;
    try {
      saved = readReviewState(key);
    } catch {
      return;
    }
    const version = {
      reviewId,
      savedAt: entry.savedAt,
      ...(review.headSha ? { headSha: review.headSha } : {}),
      sections: readSections(review.slides),
      brief: briefFingerprint(review),
    };
    const record = readSinceReadRecord(saved);
    const { save, baseline } = openVersion(record, version);
    if (save) void writeReviewState(key, save).catch(() => {});
    const write = (next: unknown) => void writeReviewState(key, next).catch(() => {});
    setOpened({
      reviewId,
      ...(baseline ? { baseline } : {}),
      seenAtOpen: new Set(seenOnOpen(save ?? record, version)),
      markSeen: seenRecorder(reviewId, save ?? record, write),
    });
  }, [active, reviewId, subject, stateVersion, !!entry]);
  // A saved explanation loaded to learn which version it updated (one saved before the history kept `reuse`).
  const [loadedGuides, guideLoaded] = useReducer((count: number) => count + 1, 0);
  const updatedFrom = (id: string) =>
    id === reviewId ? review?.reuse?.from : (entries.find((one) => one.id === id)?.reuse?.from ?? peekExplanation(id)?.reuse?.from);
  const chainKey = entries.map((one) => `${one.id}<${one.reuse?.from ?? ''}`).join(',');
  const baseline = opened && opened.reviewId === reviewId ? opened.baseline : undefined;
  // The first version back from this one whose own record does not say what it updated, and that the history lists.
  const unknownHop = useMemo(() => {
    if (!baseline || !reviewId) return undefined;
    let id: string | undefined = reviewId;
    for (let step = 0; step < CHAIN_LIMIT && id && id !== baseline.reviewId; step++) {
      const from = updatedFrom(id);
      if (from === undefined) return id !== reviewId && entries.some((one) => one.id === id) ? id : undefined;
      id = from;
    }
    return undefined;
  }, [baseline, reviewId, chainKey, loadedGuides]);
  useEffect(() => {
    if (!unknownHop) return;
    let cancelled = false;
    void loadExplanation(unknownHop)
      .then(() => !cancelled && guideLoaded())
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [unknownHop]);
  const result = useMemo(
    () =>
      review && reviewId && baseline
        ? sinceRead({ reviewId, sections: readSections(review.slides) }, baseline, reuseChain(reviewId, baseline.reviewId, updatedFrom, CHAIN_LIMIT))
        : undefined,
    [baseline, review, chainKey, loadedGuides]
  );
  return opened && result && baseline && opened.reviewId === reviewId
    ? { reviewId, result, baselineId: baseline.reviewId, ...(baseline.headSha ? { baselineHead: baseline.headSha } : {}), ...(baseline.brief ? { baselineBrief: baseline.brief } : {}), seenAtOpen: opened.seenAtOpen, markSeen: opened.markSeen }
    : undefined;
}

// Parsed per state version, in one place: every queue row reads its subject's record during render.
let cachedVersion = -1;
const cachedOpened = new Map<string, string | undefined>();

/** The read-only baseline for a saved preview. */
export function lastReadVersion(subject: string): ReadVersion | undefined {
  try {
    return readSinceReadRecord(readReviewState(sinceReadKey(subject)))?.current;
  } catch {
    return undefined;
  }
}

export function openedVersion(subject: string): string | undefined {
  const version = reviewStateVersion();
  if (version !== cachedVersion) {
    cachedOpened.clear();
    cachedVersion = version;
  }
  if (cachedOpened.has(subject)) return cachedOpened.get(subject);
  try {
    const opened = readSinceReadRecord(readReviewState(sinceReadKey(subject)))?.current.reviewId;
    cachedOpened.set(subject, opened);
    return opened;
  } catch {
    // Saved progress is still loading: read again once it has.
    return undefined;
  }
}

/** `openedVersion`, followed: a row shows the new value once state loads or the reader opens a version. */
export function useOpenedVersion(subject: string): string | undefined {
  return useSyncExternalStore(subscribeReviewState, () => openedVersion(subject));
}

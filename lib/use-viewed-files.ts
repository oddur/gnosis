import { readReviewState, writeReviewState } from './renderer-review-state';
import { useCallback, useEffect, useState } from 'react';
import { sameSet, useHeld } from './stable-props';
import { sourceForPath, subjectForReview } from './workbench';
import type { ReviewGuide } from './types';
import { fileRevisionKey } from './pr-changes';
import { useFileProgress, registerChangeProgress } from './file-view-progress';

/** Shared per-file progress. A new manifest preserves only unchanged review content. */
const migratedLegacyViews = new Set<string>();
export function useViewedFiles(review: ReviewGuide) {
  const progress = useFileProgress();
  const revision = review.snapshot?.fingerprint ?? review.headSha ?? review.reviewId ?? '';
  const oldKey = `gnosis-viewed-files:${subjectForReview(review)}:${revision}`;
  const keyFor = (path: string) => {
    const source = sourceForPath(review, path);
    return fileRevisionKey(
      source.member?.url ?? review.prUrl,
      source.path,
      source.member?.baseSha ?? review.baseSha ?? '',
      source.member?.headSha ?? review.headSha ?? revision
    );
  };
  const paths = new Set([
    ...(review.changedFiles?.map((f) => f.filename) ?? []),
    ...review.slides.flatMap((s) => [...s.affectedFiles, ...s.diffHunks.map((h) => h.filePath)]),
  ]);
  // The PR's file lists have registered (or failed to): marks carried from an earlier head show by then
  // (lib/file-view-progress.ts `registerChanges`). "Since you read" reads which sections were viewed at open after it.
  const [registeredKey, setRegisteredKey] = useState<string>();
  useEffect(() => {
    const migrate = async () => {
      if (migratedLegacyViews.has(oldKey)) return;
      migratedLegacyViews.add(oldKey);
      try {
        const old: unknown = readReviewState(oldKey) ?? [];
        if (!Array.isArray(old)) return;
        const saved = await Promise.all(
          old
            .filter((path): path is string => typeof path === 'string')
            .map((path) => progress.markFileViewed(keyFor(path), true))
        );
        if (saved.every(Boolean)) await writeReviewState(oldKey, null);
      } catch {
        /* Keep legacy progress if persistence fails. */
      }
    };
    void migrate();
    const members = review.snapshot?.subject.members ?? [
      { url: review.prUrl, baseSha: review.baseSha, headSha: review.headSha },
    ];
    let cancelled = false;
    void Promise.allSettled(
      members
        .filter((member) => member.url.startsWith('https://github.com/'))
        .map((member) =>
          window.electronAPI.getPrChanges(member.url).then((snapshot) => {
            if (snapshot.metadata.baseSha === member.baseSha && snapshot.metadata.headSha === member.headSha)
              registerChangeProgress(snapshot);
          })
        )
    ).then(() => {
      if (!cancelled) setRegisteredKey(oldKey);
    });
    return () => {
      cancelled = true;
    };
  }, [oldKey]);
  // The same set while the same files are viewed, and one function per review: the Explanation's sections are memoized.
  const viewedFiles = useHeld(new Set([...paths].filter((path) => progress.isFileViewed(keyFor(path)))), sameSet);
  const setFileViewed = useCallback(
    (path: string, viewed: boolean) => progress.markFileViewed(keyFor(path), viewed),
    [review]
  );
  return { viewedFiles, setFileViewed, viewedSettled: registeredKey === oldKey };
}

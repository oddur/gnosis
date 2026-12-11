import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readReviewState, scheduleReviewStateWrite, writeReviewState } from './renderer-review-state';
import { subjectForReview } from './workbench';
import type { ReviewGuide } from './types';
import {
  carriedParts,
  carriedPartsValue,
  explanationFileParts,
  partCheckbox,
  readViewedParts,
  reconcileParts,
  sectionPartSeen,
  togglePart,
  viewedPartsKey,
  viewedPartsValue,
  type SavedParts,
} from './viewed-parts';
import {
  revertSectionChange,
  sectionChange,
  sectionChangeIntact,
  sectionViewedState,
  toggleSection,
  type SectionChange,
} from './section-viewed';
import { firstUnreadBlock, nextUnreadBlock, unreadBlock, viewedAndNext, type ReadingBlock } from './explanation-viewed-next';

/**
 * Viewed by parts (#564) for an explanation: its files' parts, the parts seen, and a section checkbox's state and
 * change. Seen parts persist per PR and head, like the other review state; a new head reads a new key, so they reset
 * as Viewed does. Without Focused sections, `parts` is undefined and the checkboxes work as before.
 */
export function useViewedParts(
  review: ReviewGuide,
  viewedFiles: ReadonlySet<string>,
  setFileViewed: (path: string, viewed: boolean) => unknown
) {
  const parts = useMemo(() => explanationFileParts(review), [review.slides, review.focusedSections, review.noiseReduction]);
  const revision = review.snapshot?.fingerprint ?? review.headSha ?? review.reviewId ?? '';
  const key = viewedPartsKey(subjectForReview(review), revision);
  const read = (): SavedParts => {
    try {
      const raw = readReviewState(key);
      const saved = readViewedParts(raw, revision);
      // An update after a push starts with the parts seen in the version it updated (lib/explanation-reuse.ts), once:
      // they are written under this version's key at once, so a part the reader clears later never comes back.
      const from = review.reuse?.fromRevision;
      if (raw != null || !from || from === revision || !parts) return saved;
      const carried = carriedParts(readViewedParts(readReviewState(viewedPartsKey(subjectForReview(review), from)), from), review.reuse?.units ?? [], parts);
      void writeReviewState(key, carriedPartsValue(revision, carried)).catch(() => {});
      return carried;
    } catch {
      // Saved progress may still be loading: start with no parts seen (fail closed).
      return { seen: new Set(), viewed: new Set() };
    }
  };
  const [state, setState] = useState(() => ({ key, ...read() }));
  const current = state.key === key ? state : { key, ...read() };
  if (state.key !== key) setState(current);
  const seen = current.seen;
  // The pending save, per key: a newer save of the same key replaces it; one of another key still runs.
  const pending = useRef<{ key: string; cancel: () => void } | undefined>(undefined);
  const save = useCallback(
    (next: SavedParts) => {
      setState({ key, ...next });
      if (pending.current?.key === key) pending.current.cancel();
      // Quit runs a pending save at once.
      const cancel = scheduleReviewStateWrite(
        // An updated explanation keeps an empty record, so its carried parts are not carried again (`read`).
        () => writeReviewState(key, review.reuse ? carriedPartsValue(revision, next) : viewedPartsValue(revision, next)).catch(() => {}),
        300
      );
      pending.current = { key, cancel };
    },
    [key, revision]
  );
  const checkbox = useCallback(
    (filePath: string, section: number) => partCheckbox(parts?.get(filePath), section, seen, viewedFiles.has(filePath)),
    [parts, seen, viewedFiles]
  );
  const partSeen = useCallback(
    (filePath: string, section: number) => sectionPartSeen(parts?.get(filePath), section, seen, viewedFiles.has(filePath)),
    [parts, seen, viewedFiles]
  );
  // This page's own Viewed changes until they apply: they are not un-views from elsewhere.
  const own = useRef(new Map<string, boolean>());
  const change = useCallback(
    (filePath: string, section: number, next: boolean) => {
      const result = togglePart(parts, filePath, section, next, seen, (path) => viewedFiles.has(path));
      for (const [path, value] of result.viewed) {
        own.current.set(path, value);
        void setFileViewed(path, value);
      }
      if (parts) save(reconcileParts(parts, { seen: result.seen, viewed: current.viewed }, viewedFiles, own.current));
    },
    [parts, seen, current.viewed, viewedFiles, setFileViewed, save]
  );
  // A whole section at once (its Section viewed checkbox, V): each of its files changes as its own box would.
  const sectionState = useCallback(
    (files: readonly string[], section: number) =>
      sectionViewedState(files, parts, section, seen, (path) => viewedFiles.has(path)),
    [parts, seen, viewedFiles]
  );
  const apply = useCallback(
    (result: { seen: Set<string>; viewed: Map<string, boolean> }, keepSeen: ReadonlySet<string> = new Set()) => {
      for (const [path, value] of result.viewed) {
        own.current.set(path, value);
        void setFileViewed(path, value);
      }
      // `keepSeen`: files whose un-view is an undo, not an un-view by hand, keep the parts the undo left seen.
      const saved = new Set([...current.viewed].filter((path) => !keepSeen.has(path)));
      if (parts) save(reconcileParts(parts, { seen: result.seen, viewed: saved }, viewedFiles, own.current));
    },
    [parts, current.viewed, viewedFiles, setFileViewed, save]
  );
  const changeSection = useCallback(
    (files: readonly string[], section: number, next: boolean): SectionChange => {
      const result = toggleSection(parts, files, section, next, seen, (path) => viewedFiles.has(path));
      apply(result);
      return sectionChange(section, seen, result.seen, result.viewed);
    },
    [parts, seen, viewedFiles, apply]
  );
  // Takes a section change back, unless its files changed by hand since; returns whether it did.
  const revertSection = useCallback(
    (change: SectionChange): boolean => {
      const viewedNow = (path: string) => own.current.get(path) ?? viewedFiles.has(path);
      if (!sectionChangeIntact(change, seen, viewedNow)) return false;
      const result = revertSectionChange(change, seen);
      apply(result, new Set([...result.viewed].filter(([, value]) => !value).map(([path]) => path)));
      return true;
    },
    [seen, viewedFiles, apply]
  );
  // Viewed & next on a block: its part marked as its checkbox would, and the next unread block by the marks after it.
  // Viewed marks this page set and that have not applied yet count as set, so V pressed again soon goes on from them.
  // Returns what changed, for Shift+V, and the next block.
  const viewedNext = useCallback(
    (blocks: readonly ReadingBlock[], from: ReadingBlock) => {
      const isViewed = (path: string) => own.current.get(path) ?? viewedFiles.has(path);
      const result = viewedAndNext(parts, blocks, from, seen, isViewed);
      apply(result);
      return { change: sectionChange(from.section, seen, result.seen, result.viewed), next: result.next };
    },
    [parts, seen, viewedFiles, apply]
  );
  // Where Viewed & next from a block stands now: read at render, so the end state follows marks made since.
  const nextFrom = useCallback(
    (blocks: readonly ReadingBlock[], from: ReadingBlock) =>
      nextUnreadBlock(blocks, from, unreadBlock(parts, seen, (path) => own.current.get(path) ?? viewedFiles.has(path))),
    [parts, seen, viewedFiles]
  );
  // The first unread block now, for "Go to first" at the end of Viewed & next.
  const firstUnread = useCallback(
    (blocks: readonly ReadingBlock[]) =>
      firstUnreadBlock(blocks, parts, seen, (path) => own.current.get(path) ?? viewedFiles.has(path)),
    [parts, seen, viewedFiles]
  );
  // On load, and whenever Viewed changes: a file un-viewed elsewhere since the parts were saved loses them (#564).
  useEffect(() => {
    for (const [path, value] of own.current) if (viewedFiles.has(path) === value) own.current.delete(path);
    if (!parts) return;
    const next = reconcileParts(parts, current, viewedFiles, own.current);
    const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));
    if (!same(next.seen, current.seen) || !same(next.viewed, current.viewed)) save(next);
  });
  return { parts, checkbox, partSeen, change, sectionState, changeSection, revertSection, viewedNext, firstUnread, nextFrom };
}

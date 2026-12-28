import { createContext, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { inspectionData } from './inspection-cache';
import { readReviewState, reviewStateVersion, subscribeReviewState, writeReviewState } from './renderer-review-state';
import { readSinceReadRecord, sinceReadKey } from './since-read';
import {
  chooseBaseline,
  comparisonPair,
  createRecordWriter,
  splitComparisonFiles,
  revertedFiles,
  forPair,
  lastReadHead,
  readSinceReviewRecord,
  sinceReviewKey,
  stackBaselines,
  type InterdiffFile,
  type SinceReviewBaseline,
  type SinceReviewRecord,
} from './since-review';
import { INTERDIFF_RETRY_MS, baselineFilesOf, interdiffState, loadInterdiff, registerComparisons, retryFailed, useSinceReviewStore, type InterdiffState } from './since-review-store';
import { viewerReview, type QueueSignals } from './queue-signals';
import type { ReviewSubject } from './workbench';

/** One PR of the subject: its baseline and the comparison from it to the head. */
export interface SinceReviewMember {
  url: string;
  number: number;
  title: string;
  headSha: string;
  baseline: SinceReviewBaseline;
  state?: InterdiffState;
  /** The comparison's files the PR's own diff has; all when the PR's files are not loaded. */
  files?: InterdiffFile[];
  /** The comparison's files the PR's diff no longer has: changes since the review took them back out. */
  reverted?: InterdiffFile[];
}
/** "Changes since your review" for the PR or stack the view shows (lib/since-review.ts). */
export interface SinceReviewSubject {
  subject: string;
  members: SinceReviewMember[];
  /** Some member's comparison is still loading. */
  loading: boolean;
  /** Some member's baseline is no longer in its history (a force-push or rebase): line-level changes are unknown. */
  rewritten: boolean;
  /** Files changed since the review, in any member. */
  changes: boolean;
  /** The comparison key the record is kept for (`comparisonPair`). */
  pair: string;
  /** The heads the comparisons end at, one string: "Show the whole explanation" holds until it changes. */
  head: string;
  /** The reader's state for this comparison. */
  record: SinceReviewRecord;
  /** The reader never opened an explanation of this subject before: everything shows, nothing folds. */
  firstVisit: boolean;
  /** Saves a change to the record. */
  update: (change: (record: SinceReviewRecord) => SinceReviewRecord) => void;
  /** Whether a PR file changed since the review: its path is in the member's comparison. */
  fileChanged: (url: string, path: string, previousPath?: string) => boolean;
}

/** Given by the PR view to its Changes and Explanation tabs. */
export const SinceReviewContext = createContext<SinceReviewSubject | undefined>(undefined);

const signalsFor = (signals: readonly QueueSignals[], url: string) => signals.filter((value) => value.url === url);

/**
 * The baselines and comparisons of a PR or stack, for its Changes and Explanation tabs. A PR's baseline is the reader's
 * last submitted review on GitHub, else the head of the explanation version they read last; a stack's members use
 * their reviews only. Local work compares nothing here: its "Since you read" badges stay as they are.
 */
export function useSinceReview(subject: ReviewSubject, login: string | null, signals: readonly QueueSignals[]): SinceReviewSubject | undefined {
  const stateVersion = useSyncExternalStore(subscribeReviewState, reviewStateVersion);
  const inspectionVersion = useSyncExternalStore(inspectionData.subscribe, inspectionData.getVersion);
  const storeVersion = useSinceReviewStore();
  const local = subject.kind === 'local';
  const stack = subject.kind === 'stack';
  const reviewOf = (url: string) => {
    if (!login) return undefined;
    // Pending reviews are not submitted; signals of an older head still name the reader's review.
    const review = signalsFor(signals, url).map((value) => viewerReview(value, login)).filter((one) => !!one).sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt))[0];
    return review ? { headSha: review.headSha, submittedAt: review.submittedAt } : undefined;
  };
  const readRecord = () => {
    try {
      return { since: readSinceReadRecord(readReviewState(sinceReadKey(subject.id))), own: readSinceReviewRecord(readReviewState(sinceReviewKey(subject.id))), loaded: true };
    } catch {
      return { since: undefined, own: {}, loaded: false };
    }
  };
  const saved = readRecord();
  const reviewKey = subject.members.map((member) => `${member.url}@${member.headSha}:${reviewOf(member.url)?.headSha ?? ''}`).join(',');
  const baselines = useMemo(() => {
    if (local || !saved.loaded) return new Map<string, SinceReviewBaseline>();
    if (stack) return stackBaselines(subject.members, reviewOf);
    const member = subject.members[0];
    if (!member) return new Map<string, SinceReviewBaseline>();
    const baseline = chooseBaseline({ head: member.headSha, review: reviewOf(member.url), lastRead: lastReadHead(saved.since, member.headSha) });
    return new Map(baseline ? [[member.url, baseline]] : []);
  }, [reviewKey, stateVersion, local, stack, saved.loaded]);
  const pairs = useMemo(
    () => subject.members.flatMap((member) => {
      const baseline = baselines.get(member.url);
      return baseline ? [{ url: member.url, from: baseline.sha, to: member.headSha, baseSha: member.baseSha }] : [];
    }),
    [baselines, subject.members]
  );
  const pairsKey = pairs.map((pair) => `${pair.url}:${pair.from}..${pair.to}@${pair.baseSha}`).join(',');
  useEffect(() => {
    if (!pairs.length) return;
    for (const pair of pairs) loadInterdiff(pair.url, pair.from, pair.to, false, pair.baseSha);
    return registerComparisons(Symbol(subject.id), pairs);
  }, [pairsKey]);
  // A failed read is tried again: on a timer while one has failed, at once when the window gets focus or the PR's
  // changes are read again (a refresh).
  const failed = pairs.some((one) => interdiffState(one.url, one.from, one.to, one.baseSha)?.kind === 'failed');
  useEffect(() => {
    if (!failed) return;
    const timer = setInterval(() => retryFailed(pairs), INTERDIFF_RETRY_MS);
    const focus = () => retryFailed(pairs, true);
    window.addEventListener('focus', focus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', focus);
    };
  }, [failed, pairsKey]);
  const refreshed = useRef(inspectionVersion);
  useEffect(() => {
    if (refreshed.current === inspectionVersion) return;
    refreshed.current = inspectionVersion;
    if (failed) retryFailed(pairs, true);
  }, [inspectionVersion]);
  const pair = comparisonPair(pairs);
  const head = subject.members.map((member) => member.headSha).join(',');
  const [written, setWritten] = useState<{ pair: string; record: SinceReviewRecord }>();
  const record = forPair(written?.pair === pair ? written.record : saved.own, pair, head);
  const update = useCallback(
    (change: (record: SinceReviewRecord) => SinceReviewRecord) => {
      const next = recordWriter(subject.id).update((latest) => change(forPair(latest, pair, head)));
      setWritten({ pair, record: next });
    },
    [pair, head, subject.id]
  );
  // Kept while nothing it reads changes, so the tabs' memos over it hold.
  const members = useMemo(() => subject.members.flatMap((member): SinceReviewMember[] => {
    const baseline = baselines.get(member.url);
    if (!baseline) return [];
    const state = interdiffState(member.url, baseline.sha, member.headSha, member.baseSha);
    const snapshot = inspectionData.peekChanges(member);
    const own = snapshot?.metadata.headSha === member.headSha ? new Set(snapshot.files.flatMap((file) => [file.path, ...(file.previousPath ? [file.previousPath] : [])])) : undefined;
    // Files the PR diff no longer has stay: the push since the review took them back out (reverted).
    // Only files the PR changed at the baseline count as reverted: a merge from the base brings in others. Without the
    // baseline's list, none are listed (fail closed).
    const split = state?.kind === 'files' ? splitComparisonFiles(state.files, own) : undefined;
    const atBaseline = split?.reverted.length ? (baselineFilesOf(member.url, member.baseSha, baseline.sha) ?? undefined) : undefined;
    const reverted = split ? revertedFiles(split.reverted, atBaseline) : undefined;
    return [{ url: member.url, number: member.number, title: member.title, headSha: member.headSha, baseline, ...(state ? { state } : {}), ...(split ? { files: split.files, reverted } : {}) }];
  }), [subject.members, baselines, storeVersion, inspectionVersion]);
  return useMemo((): SinceReviewSubject | undefined => {
    if (!pairs.length) return undefined;
    const changed = new Map(members.map((member) => [member.url, member.files ?? []]));
    return {
      subject: subject.id,
      members,
      loading: members.some((member) => !member.state || member.state.kind === 'loading'),
      rewritten: members.some((member) => member.state?.kind === 'rewritten'),
      changes: members.some((member) => (member.files?.length ?? 0) + (member.reverted?.length ?? 0) > 0),
      pair,
      head,
      record,
      firstVisit: !record.opened,
      update,
      fileChanged: (url, path, previousPath) =>
        !!changed.get(url)?.some((file) => file.path === path || (!!previousPath && file.path === previousPath) || file.previousPath === path),
    };
  }, [pairs.length, members, pair, head, JSON.stringify(record), update, subject.id]);
}

/**
 * Whether the reader opened an explanation of `subject` before, from saved review state; undefined while it loads.
 * The first open records it: a first visit shows the whole explanation, later ones open in return mode.
 */
export function explanationOpenedBefore(subject: string): boolean | undefined {
  try {
    return readSinceReviewRecord(readReviewState(sinceReviewKey(subject))).opened === true;
  } catch {
    return undefined;
  }
}
export function recordExplanationOpened(subject: string) {
  if (explanationOpenedBefore(subject) === false) recordWriter(subject).update((record) => ({ ...record, opened: true }));
}

/** One writer per subject (lib/since-review.ts `createRecordWriter`): the open and the tabs' updates share it. */
const writers = new Map<string, ReturnType<typeof createRecordWriter>>();
function recordWriter(subject: string) {
  let writer = writers.get(subject);
  if (!writer) {
    const key = sinceReviewKey(subject);
    writer = createRecordWriter(
      () => {
        try {
          return readSinceReviewRecord(readReviewState(key));
        } catch {
          return {};
        }
      },
      (record) => writeReviewState(key, record)
    );
    writers.set(subject, writer);
  }
  return writer;
}

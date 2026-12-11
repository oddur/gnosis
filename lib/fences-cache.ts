import { useEffect, useState, useSyncExternalStore } from 'react';
import { EMPTY_FENCES, buildFencesRequest, fencesKey, keepFencesResult, type FenceCard, type FencesRequest, type FencesResult } from './fences';
import { parseHunkHeader } from './diff-parse';
import { guardLanguage } from './fences-guards';
import { isWorktreeUrl } from './local-url';
import { syntaxLanguage } from './syntax-scope';
import type { InspectionRevision, PrChanges } from './pr-changes';
import type { ReviewGuide } from './types';

/**
 * Fences in the renderer (lib/fences.ts): one read per PR, comparison base and head, shared by Changes, the
 * Explanation's diffs, its fence line and an export. The read runs in the background in the main process
 * (src/fences-service.ts) once a diff has loaded, and never blocks it: until it answers, and on any failure, there are
 * no cards. A capped result is kept; a partial one (the time limit, a failed read) is shown but not kept, so the next
 * open reads again.
 */
const cached = new Map<string, FencesResult>();
const pending = new Map<string, Promise<FencesResult>>();
const LIMIT = 32;

const guardFile = (path: string) => {
  const language = syntaxLanguage(path);
  return !!language && guardLanguage(language);
};
/** Requests already built, by snapshot: a snapshot never changes, and every file of a PR asks with the same one. */
const snapshotRequests = new WeakMap<PrChanges, FencesRequest | null>();

/**
 * A PR's changes as a Fences request (lib/fences.ts `buildFencesRequest`, as the measurement script builds it);
 * undefined for anything Fences does not read (a commit, a stack, local work).
 */
export function snapshotFencesRequest(snapshot: PrChanges | undefined): FencesRequest | undefined {
  if (!snapshot) return undefined;
  const kept = snapshotRequests.get(snapshot);
  if (kept !== undefined) return kept ?? undefined;
  const request =
    snapshot.comparison || snapshot.stackComparison || !/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(snapshot.url)
      ? undefined
      : {
          ...buildFencesRequest(
            { url: snapshot.url, baseRepo: snapshot.metadata.baseRepo, baseSha: snapshot.comparisonBase, headSha: snapshot.metadata.headSha },
            snapshot.files,
            guardFile
          ),
          automatic: true,
        };
  snapshotRequests.set(snapshot, request ?? null);
  return request;
}

export function loadFences(request: FencesRequest): Promise<FencesResult> {
  const key = fencesKey(request);
  const value = cached.get(key);
  if (value) return Promise.resolve(value);
  const existing = pending.get(key);
  if (existing) return existing;
  // No guard-bearing files: nothing to ask.
  if (!request.files.length) return Promise.resolve(EMPTY_FENCES);
  const read = (() => {
    try {
      return window.electronAPI.fences(request);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  })();
  const work = read
    .then((result) => {
      if (keepFencesResult(result)) {
        cached.set(key, result);
        while (cached.size > LIMIT) cached.delete(cached.keys().next().value as string);
      }
      return result;
    })
    // A failed read shows no cards: Fences never guesses, and never stands in the diff's way.
    .catch(() => EMPTY_FENCES)
    .finally(() => {
      if (pending.get(key) === work) pending.delete(key);
    });
  pending.set(key, work);
  return work;
}

/** The cards for a request, once read; undefined while reading or for no request. */
export function useFences(request: FencesRequest | undefined): FencesResult | undefined {
  const key = request ? fencesKey(request) : '';
  const [state, setState] = useState<{ key: string; value: FencesResult }>();
  useEffect(() => {
    if (!request) return;
    let live = true;
    void loadFences(request).then((value) => live && setState({ key, value }));
    return () => {
      live = false;
    };
    // The key stands for the request.
  }, [key]);
  if (!request) return undefined;
  return cached.get(key) ?? (state?.key === key ? state.value : undefined);
}

/** A PR's cards as Changes reads them, from the snapshot its diff came from. */
export const usePrFences = (snapshot: PrChanges | undefined) => useFences(snapshot ? snapshotFencesRequest(snapshot) : undefined);

/** The revision an explanation was written at; undefined for a stack (each member has its own) or a worktree. */
function reviewRevision(review: ReviewGuide | undefined): InspectionRevision | undefined {
  if (!review?.baseSha || !review.headSha || isWorktreeUrl(review.prUrl)) return undefined;
  if ((review.snapshot?.subject.members.length ?? 0) > 1) return undefined;
  return { url: review.prUrl, baseSha: review.baseSha, headSha: review.headSha };
}

/** An explanation's PR as a Fences request: its own revision's file list, as Changes reads it. */
export async function reviewFencesRequest(
  review: ReviewGuide | undefined,
  readChanges: (revision: InspectionRevision) => Promise<PrChanges> = (revision) =>
    import('./inspection-cache').then(({ inspectionData }) => inspectionData.readChanges(revision, false, true))
): Promise<FencesRequest | undefined> {
  const revision = reviewRevision(review);
  if (!revision) return undefined;
  // A failed read throws: the caller keeps only what was read.
  const snapshot = await readChanges(revision);
  return snapshot.metadata.headSha === revision.headSha ? snapshotFencesRequest(snapshot) : undefined;
}

/** Explanations' requests already built, by revision: only reads that answered, at most REVIEW_REQUESTS. */
const reviewRequests = new Map<string, FencesRequest | undefined>();
const REVIEW_REQUESTS = 32;

/** An explanation's revision as a key, for its requests and for the notes its fence line opens. */
export function fenceRevisionKey(review: ReviewGuide | undefined): string {
  const revision = reviewRevision(review);
  return revision ? `${revision.url}\u0000${revision.baseSha}\u0000${revision.headSha}` : '';
}

/** The cards of an explanation's PR, read in the background; undefined until read. */
export function useReviewFences(review: ReviewGuide | undefined): FencesResult | undefined {
  const revisionKey = fenceRevisionKey(review);
  const [request, setRequest] = useState<{ key: string; value?: FencesRequest }>();
  useEffect(() => {
    if (!revisionKey) return;
    if (reviewRequests.has(revisionKey)) {
      setRequest({ key: revisionKey, value: reviewRequests.get(revisionKey) });
      return;
    }
    let live = true;
    void reviewFencesRequest(review).then(
      (value) => {
        reviewRequests.set(revisionKey, value);
        while (reviewRequests.size > REVIEW_REQUESTS) reviewRequests.delete(reviewRequests.keys().next().value as string);
        if (live) setRequest({ key: revisionKey, value });
      },
      // Not kept: the next open asks again.
      () => live && setRequest({ key: revisionKey, value: undefined })
    );
    return () => {
      live = false;
    };
    // The revision key stands for the review's revision.
  }, [revisionKey]);
  const known = request?.key === revisionKey ? request.value : reviewRequests.get(revisionKey);
  return useFences(known);
}

/**
 * How long an export waits for cards it has not read yet. The tab reads them in the background when the PR opens, so
 * they are almost always ready; an export never waits out a slow history read.
 */
export const EXPORT_FENCES_BUDGET_MS = 10_000;

/** An explanation's cards for an export: none when they cannot be read within the budget. */
export async function exportFences(review: ReviewGuide, budgetMs = EXPORT_FENCES_BUDGET_MS): Promise<FenceCard[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), budgetMs);
  });
  try {
    const read = reviewFencesRequest(review).then((request) => (request ? loadFences(request) : undefined)).catch(() => undefined);
    return (await Promise.race([read, late]))?.cards ?? [];
  } finally {
    clearTimeout(timer);
  }
}

// ── Opening a card from elsewhere ───────────────────────────────────────────

/**
 * The card the Explanation's fence line asked to open: its id, and the scope of the notes that may open it (one
 * explanation revision's one section, `fenceScope`). Exactly one note claims it; it lapses after FENCE_REQUEST_MS, or
 * when the reader asks for another card or goes away.
 */
interface FenceOpenRequest {
  token: number;
  scope: string;
  id: string;
}
let requested: FenceOpenRequest | undefined;
let lapse: ReturnType<typeof setTimeout> | undefined;
let tokens = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
export const FENCE_REQUEST_MS = 10_000;

/** The scope of an explanation section's notes. */
export const fenceScope = (revisionKey: string, sectionId: string) => `${revisionKey}\u0000${sectionId}`;

/** Asks the note of card `id` in `scope` to open, once it is on screen. */
export function requestFenceOpen(scope: string, id: string) {
  clearTimeout(lapse);
  requested = { token: ++tokens, scope, id };
  lapse = setTimeout(clearFenceRequest, FENCE_REQUEST_MS);
  notify();
}
/** Drops the request: it lapsed, or the reader went away. */
export function clearFenceRequest() {
  clearTimeout(lapse);
  if (!requested) return;
  requested = undefined;
  notify();
}
/** A note takes the request: true for the first note only. */
export function claimFenceRequest(token: number): boolean {
  if (requested?.token !== token) return false;
  clearFenceRequest();
  return true;
}
/** The request's token when it asks for card `id` in `scope`; undefined otherwise, and for a note with no scope. */
export function useFenceRequest(scope: string | undefined, id: string): number | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (scope !== undefined && requested?.scope === scope && requested.id === id ? requested.token : undefined)
  );
}

/** The cards of one file. */
export function fileFences(result: FencesResult | undefined, path: string): FenceCard[] | undefined {
  const cards = result?.cards.filter((card) => card.path === path);
  return cards?.length ? cards : undefined;
}

/** The section (from 1) whose hunks show a card's line on the old side, or undefined. */
export function fenceSection(review: Pick<ReviewGuide, 'slides'>, card: Pick<FenceCard, 'path' | 'line'>): number | undefined {
  for (const [index, slide] of review.slides.entries())
    for (const hunk of slide.diffHunks) {
      if (hunk.filePath !== card.path) continue;
      const header = parseHunkHeader(hunk.hunkHeader);
      if (header && card.line >= header.baseStart && card.line < header.baseStart + Math.max(1, header.baseCount)) return index + 1;
    }
  return undefined;
}

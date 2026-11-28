import { useEffect, useSyncExternalStore } from 'react';
import type { StagedEdit, StagedEditSaveRequest } from './staged-edits';
import type { SuggestionScope } from './suggestion-batch';

/**
 * The renderer's copy of each PR's staged quick edits (#405, phase 6), by the same account-and-PR scope as the
 * suggestion batch (lib/suggestion-batch.ts). Main owns them (src/staged-edit-store.ts); this mirrors its answers so
 * the file, the bar and the confirmation agree, and asks again when the head the reader sees changes.
 */
const lists = new Map<SuggestionScope, StagedEdit[]>();
const listeners = new Set<() => void>();
const EMPTY: StagedEdit[] = [];
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const urlOf = (scope: SuggestionScope) => scope.slice(scope.indexOf('\n') + 1);
/** Answers that arrive out of order: only the latest request per scope is kept. */
const epochs = new Map<SuggestionScope, number>();

function set(scope: SuggestionScope, list: StagedEdit[]) {
  if (list.length) lists.set(scope, list);
  else lists.delete(scope);
  emit();
}
async function track(scope: SuggestionScope, read: () => Promise<StagedEdit[]>) {
  const epoch = (epochs.get(scope) ?? 0) + 1;
  epochs.set(scope, epoch);
  const list = await read();
  if (epochs.get(scope) === epoch) set(scope, list);
  return list;
}
/**
 * A save or a discard: its answer is main's state after the write, so it always wins. Refreshes still in flight may
 * have read before it, so they are dropped, and the next read asks main again.
 */
async function write(scope: SuggestionScope, run: () => Promise<StagedEdit[]>) {
  const list = await run();
  epochs.set(scope, (epochs.get(scope) ?? 0) + 1);
  reads.delete(scope);
  set(scope, list);
  return list;
}

/** The last read per scope, so the many files of one PR on screen ask main once per head. */
const reads = new Map<SuggestionScope, { head: string; at: number; read: Promise<StagedEdit[]> }>();
const READ_TTL_MS = 5_000;

export const stagedEdits = {
  get: (scope: SuggestionScope) => lists.get(scope) ?? EMPTY,
  /** Asks main again; with the head the reader sees, edits made on another head are checked against it. */
  refresh: (scope: SuggestionScope, headSha?: string) =>
    track(scope, () => window.electronAPI.stagedEdits({ prUrl: urlOf(scope), ...(headSha ? { headSha } : {}) })),
  save: (scope: SuggestionScope, req: Omit<StagedEditSaveRequest, 'prUrl'>) =>
    write(scope, () => window.electronAPI.saveStagedEdit({ ...req, prUrl: urlOf(scope) })),
  discard: (scope: SuggestionScope, paths?: string[]) =>
    write(scope, () => window.electronAPI.discardStagedEdits({ prUrl: urlOf(scope), ...(paths ? { paths } : {}) })),
  /** `refresh`, once per scope and head for a short while. */
  ensure(scope: SuggestionScope, headSha?: string) {
    const last = reads.get(scope);
    if (last && last.head === (headSha ?? '') && Date.now() - last.at < READ_TTL_MS) return last.read;
    const read = stagedEdits.refresh(scope, headSha);
    reads.set(scope, { head: headSha ?? '', at: Date.now(), read });
    read.catch(() => reads.delete(scope));
    return read;
  },
};

/** The PR's staged edits, read when the scope or the head shown changes. Empty while unknown. */
export function useStagedEdits(scope: SuggestionScope | undefined, headSha?: string) {
  const list = useSyncExternalStore(subscribe, () => (scope ? stagedEdits.get(scope) : EMPTY));
  useEffect(() => {
    if (!scope) return;
    // A failed read leaves the last answer: main checks every edit again before it commits.
    stagedEdits.ensure(scope, headSha).catch(() => undefined);
  }, [scope, headSha]);
  return list;
}

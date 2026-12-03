import { useEffect, useState, useSyncExternalStore } from 'react';
import { inspectionData } from './inspection-cache';
import { currentChanges, memberRevisionKey } from './moved-symbols-plan';
import type { InspectionRevision, PrChanges } from './pr-changes';

export interface PrChangeFilesState {
  snapshot: PrChanges | undefined;
  /** Why the list could not be read; `retry` reads it again. */
  error: string | undefined;
  retry: () => void;
}

/** A read failure as the reader sees it, without Electron's IPC prefix. */
export const readFailure = (failure: unknown) =>
  failure instanceof Error ? failure.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(failure);

/**
 * A PR's changed-file list for its current revision, for Summary's file categories: the list the inspection cache
 * holds, else the background read symbol links and moved-symbol notes already make on every tab
 * (lib/use-symbol-link-changes.ts), which this shares. A read that answers for another revision than the member's
 * (the PR moved on since it was listed) is shown as it is, rather than waiting for a list nobody will read. A failed
 * read says so, with a retry.
 */
export function usePrChangeFiles(member: InspectionRevision, active: boolean): PrChangeFilesState {
  const key = memberRevisionKey(member);
  const [read, setRead] = useState<{ key: string; snapshot?: PrChanges; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active || currentChanges(member, inspectionData.peekChanges)) return;
    let cancelled = false;
    void inspectionData.readChanges(member, false, true).then(
      (snapshot) => {
        if (!cancelled) setRead({ key, snapshot });
      },
      (failure: unknown) => {
        if (!cancelled) setRead({ key, error: readFailure(failure) });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [key, active, attempt]);
  const held = useSyncExternalStore(inspectionData.subscribe, () => currentChanges(member, inspectionData.peekChanges));
  const mine = read?.key === key ? read : undefined;
  return {
    snapshot: held ?? mine?.snapshot,
    error: held ? undefined : mine?.error,
    retry: () => {
      setRead(undefined);
      setAttempt((n) => n + 1);
    },
  };
}

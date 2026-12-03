import { useEffect, useState, useSyncExternalStore } from 'react';
import { inspectionData } from './inspection-cache';
import { currentChanges, keptRead, memberRevisionKey } from './moved-symbols-plan';
import type { InspectionRevision, PrChanges } from './pr-changes';

/**
 * A PR's changed-file list for its current revision, for Summary's file categories: the list the inspection cache
 * holds, else the background read symbol links and moved-symbol notes already make on every tab
 * (lib/use-symbol-link-changes.ts), which this shares. Undefined until the list is in.
 */
export function usePrChangeFiles(member: InspectionRevision, active: boolean): PrChanges | undefined {
  const key = memberRevisionKey(member);
  const [read, setRead] = useState<{ key: string; snapshot: PrChanges }>();
  useEffect(() => {
    if (!active || currentChanges(member, inspectionData.peekChanges)) return;
    let cancelled = false;
    void inspectionData.readChanges(member, false, true).then(
      (snapshot) => {
        if (!cancelled && keptRead(member, snapshot)) setRead({ key, snapshot });
      },
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, [key, active]);
  const held = useSyncExternalStore(inspectionData.subscribe, () => currentChanges(member, inspectionData.peekChanges));
  return held ?? (read?.key === key ? read.snapshot : undefined);
}

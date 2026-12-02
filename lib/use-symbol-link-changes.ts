import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { inspectionData } from './inspection-cache';
import { currentChanges, keptRead, memberRevisionKey } from './moved-symbols-plan';
import type { InspectionRevision, PrChanges } from './pr-changes';
import type { SymbolLinkChanges } from './symbol-link-index';

/**
 * A PR view's members' changed files, for symbol links (lib/symbol-link-index.ts), whichever tab is open: the file list
 * the cache holds, else read once in the background, as the moved-symbols notes read it (lib/use-pr-moves.ts), which
 * shares the read. Each patch is in that list: no file is read for links.
 */
export function useSymbolLinkChanges(members: readonly InspectionRevision[], stack: boolean, active: boolean): SymbolLinkChanges {
  const version = useSyncExternalStore(inspectionData.subscribe, inspectionData.getVersion);
  const revisions = members.map((member) => `${member.url}\u0000${member.baseSha}\u0000${member.headSha}`).join('\n');
  const [read, setRead] = useState<ReadonlyMap<string, PrChanges>>(new Map());
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    for (const member of members) {
      if (currentChanges(member, inspectionData.peekChanges) || read.has(memberRevisionKey(member))) continue;
      void inspectionData.readChanges(member, false, true).then(
        (snapshot) => {
          if (!cancelled && keptRead(member, snapshot)) setRead((known) => new Map(known).set(memberRevisionKey(member), snapshot));
        },
        () => {}
      );
    }
    return () => {
      cancelled = true;
    };
  }, [revisions, active]);
  // The cache's version moves with every read of every PR: the same lists give the same object, so links stay put.
  const last = useRef<SymbolLinkChanges>(undefined);
  return useMemo(() => {
    const snapshots: PrChanges[] = [];
    let missing = false;
    for (const member of members) {
      const snapshot = currentChanges(member, inspectionData.peekChanges) ?? read.get(memberRevisionKey(member));
      if (snapshot) snapshots.push(snapshot);
      else missing = true;
    }
    const previous = last.current;
    if (
      previous &&
      previous.missing === missing &&
      previous.stack === stack &&
      previous.snapshots.length === snapshots.length &&
      previous.snapshots.every((one, index) => one === snapshots[index])
    )
      return previous;
    return (last.current = { snapshots, missing, stack, urls: members.map((member) => member.url) });
  }, [revisions, version, read, stack]);
}

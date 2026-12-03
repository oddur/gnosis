import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { inspectionData, onInspectionForget, onInspectionUses } from './inspection-cache';
import { diffOutlineUrls, forgetDiffOutlines } from './diff-outlines';
import { forgetPatchDefinitions, patchDefinitionUrls } from './patch-symbols';
import { currentChanges, keptRead, memberRevisionKey } from './moved-symbols-plan';
import type { InspectionRevision, PrChanges } from './pr-changes';
import type { SymbolLinkChanges } from './symbol-link-index';

// What symbol links keep per PR, whole-file text and patches, leaves with the PR's inspection data (a closed tab, an
// idle PR, a cache reset), and a PR only these still hold is swept when idle.
onInspectionForget((urls) => {
  forgetDiffOutlines(urls);
  forgetPatchDefinitions(urls);
});
onInspectionUses((into) => {
  for (const url of [...diffOutlineUrls(), ...patchDefinitionUrls()]) if (!into.has(url)) into.set(url, -Infinity);
});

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

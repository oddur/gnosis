import { isMergedOrClosedPr } from './pr-lifecycle';
import { stackDependencyOrder } from './stack-overview';
import type { QueueItem } from './workbench';

/** Starred and the inspector show the same open chain, even if a lane only lists a subset of it. */
export function overviewMembers(item: QueueItem, hidden?: ReadonlySet<string>, excluded?: ReadonlySet<string>) {
  const { subject } = item;
  const ordered = subject.kind === 'stack' ? stackDependencyOrder(subject).members : subject.members;
  return ordered.filter((member) => !isMergedOrClosedPr(member) && !hidden?.has(member.url) && !excluded?.has(member.url) && !item.snoozedUrls?.includes(member.url));
}

export interface Inspection {
  item: QueueItem;
  /** A stack header leads with the step the row acts on, not necessarily its base. */
  url: string;
}

export interface InspectionChoice {
  id: string;
  url?: string;
}

/** Resolve against the visible rows on every refresh. Never carry a stack index over to a different PR. */
export function overviewInspection(rows: ReadonlyMap<string, { inspect?: Inspection }>, choice: InspectionChoice | undefined, hidden?: ReadonlySet<string>, excluded?: ReadonlySet<string>) {
  const resolve = (id: string, { item, url }: Inspection, selectedUrl?: string) => {
    const members = overviewMembers(item, hidden, excluded);
    const member = members.find((m) => m.url === selectedUrl) ?? members.find((m) => m.url === url) ?? members[0];
    return member ? { id, item, member, members } : undefined;
  };
  if (choice) {
    const selected = rows.get(choice.id)?.inspect;
    const result = selected && resolve(choice.id, selected, choice.url);
    if (result) return result;
  }
  for (const [id, ref] of rows) {
    if (!ref.inspect || id === choice?.id) continue;
    const result = resolve(id, ref.inspect);
    if (result) return result;
  }
}

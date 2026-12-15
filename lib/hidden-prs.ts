import type { MutedPr } from './muted-prs';
import { prState } from './pr-state';
import { snoozeDeadline, type SnoozedPr } from './snooze';

export type HiddenPr = MutedPr | SnoozedPr;
export const mutedFilters = ['All', 'Open', 'Draft', 'Merged', 'Closed'] as const;
export const snoozedFilters = ['All', 'Scheduled', 'On activity', 'On checks'] as const;
export type HiddenFilter = typeof mutedFilters[number] | typeof snoozedFilters[number];

export function hiddenFilter(entry: HiddenPr): HiddenFilter {
  if ('mutedAt' in entry) {
    const state = prState(entry.member);
    return mutedFilters.find(label => label.toLowerCase() === state) ?? 'Open';
  }
  if (entry.until !== undefined) return 'Scheduled';
  return entry.own && entry.on.includes('checks') ? 'On checks' : 'On activity';
}

function midnight(at: number, days = 0) {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

export interface HiddenGroup {
  key: string;
  label: string;
  entries: HiddenPr[];
}

function groupFor(entry: HiddenPr, now: number) {
  if ('mutedAt' in entry) return { key: entry.member.repo, label: entry.member.repo, rank: 0 };
  if (entry.until === undefined) {
    const label = hiddenFilter(entry);
    return { key: label, label, rank: label === 'On checks' ? Infinity : Number.MAX_SAFE_INTEGER };
  }
  const rank = midnight(entry.until);
  const label = rank === midnight(now) ? 'Today' : rank === midnight(now, 1) ? 'Tomorrow'
    : new Date(rank).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  return { key: String(rank), label, rank };
}

export function hiddenList(entries: readonly HiddenPr[], filter: HiddenFilter, repository: string, search: string, now: number) {
  const counts = new Map<HiddenFilter, number>([['All', entries.length]]);
  const repositories = new Set<string>();
  const groups = new Map<string, HiddenGroup & { rank: number }>();
  const stacks = new Map<string, SnoozedPr[]>();
  const query = search.trim().toLowerCase();
  for (const entry of entries) {
    const { member: m } = entry;
    const type = hiddenFilter(entry);
    counts.set(type, (counts.get(type) ?? 0) + 1);
    repositories.add(m.repo);
    // A reschedule always applies to the whole snooze, even with a filter hiding siblings.
    if ('group' in entry) {
      const group = stacks.get(entry.group);
      if (group) group.push(entry);
      else stacks.set(entry.group, [entry]);
    }
    if ((filter !== 'All' && type !== filter) || (repository !== 'all' && m.repo !== repository)) continue;
    if (query && !`${m.title} ${m.repo} #${m.number} ${m.author} ${type}`.toLowerCase().includes(query)) continue;
    const group = groupFor(entry, now);
    const existing = groups.get(group.key);
    if (existing) existing.entries.push(entry);
    else groups.set(group.key, { ...group, entries: [entry] });
  }
  const sorted = [...groups.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));
  for (const group of sorted) {
    group.entries.sort((a, b) => {
      if ('mutedAt' in a && 'mutedAt' in b) return b.mutedAt.localeCompare(a.mutedAt);
      if ('group' in a && 'group' in b) return snoozeDeadline(a) - snoozeDeadline(b);
      return 0;
    });
  }
  return { counts, repositories: [...repositories].sort(), groups: sorted, stacks };
}

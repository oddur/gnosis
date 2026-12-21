import { isLocalUrl } from './local-url';
import { explanationUpdate } from './since-read';
import type { ReviewHistoryEntry } from './types';
import type { QueueItem } from './workbench';

export const savedFilters = ['All', 'Updated', 'Starred', 'Local'] as const;
export type SavedFilter = typeof savedFilters[number];

export function savedRepositories(entry: ReviewHistoryEntry): string[] {
  const members = entry.snapshot?.subject.members;
  if (members?.length) return [...new Set(members.map(member => member.repo).filter(Boolean))];
  const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\//i.exec(entry.prUrl)?.[1];
  if (repo) return [repo];
  const local = isLocalUrl(entry.prUrl) && entry.prUrl.slice(6).split('#')[0].split(/[\\/]/).pop();
  return local ? [local] : [];
}

export const canRead = (entry: ReviewHistoryEntry) => !entry.status || entry.status === 'completed';

// A PR may now be in a stack. Reading progress follows today's queue subject, but
// the saved stack and the individual PR must retain their own version lists.
export function groupSavedReviews(entries: readonly ReviewHistoryEntry[]) {
  const groups = new Map<string, ReviewHistoryEntry[]>();
  for (const entry of entries) {
    const subject = entry.snapshot?.subject;
    const key = subject?.kind === 'stack' ? 'stack:' + subject.id : entry.prUrl || entry.id;
    const versions = groups.get(key);
    if (versions) versions.push(entry);
    else groups.set(key, [entry]);
  }
  return [...groups.values()].map(versions => versions.sort((a, b) => b.savedAt.localeCompare(a.savedAt)));
}

export function savedLibrary(groups: ReviewHistoryEntry[][], items: QueueItem[], stars: ReadonlySet<string>,
  openedVersion: (subject: string) => string | undefined) {
  const byUrl = new Map<string, string>();
  const ids = new Set<string>();
  for (const { subject } of items) {
    ids.add(subject.id);
    for (const member of subject.members) if (!byUrl.has(member.url)) byUrl.set(member.url, subject.id);
  }
  const counts = { All: groups.length, Updated: 0, Starred: 0, Local: 0 };
  const repositories = new Set<string>();
  const rows = new Map<string, SavedGroup>();
  for (const versions of groups) {
    const head = versions[0];
    const subject = head.snapshot?.subject;
    const key = subject && ids.has(subject.id) ? subject.id : byUrl.get(head.prUrl) ?? subject?.id ?? head.prUrl;
    const opened = openedVersion(key);
    const filters = new Set<SavedFilter>(['All']);
    const updated = canRead(head)
      ? explanationUpdate(head, opened) : undefined;
    if (updated) filters.add('Updated');
    if (isLocalUrl(head.prUrl)) filters.add('Local');
    if (stars.has(head.prUrl) || subject?.members.some(m => stars.has(m.url))) filters.add('Starred');
    for (const f of filters) if (f !== 'All') counts[f]++;
    const repos = [...new Set(versions.flatMap(savedRepositories))];
    for (const repo of repos) repositories.add(repo);
    rows.set(head.id, { subjectKey: key, head, versions, filters, repos, opened, updated });
  }
  return { counts, rows, repositories: [...repositories].sort() };
}

export interface SavedGroup {
  subjectKey: string;
  head: ReviewHistoryEntry;
  versions: ReviewHistoryEntry[];
  filters: Set<SavedFilter>;
  repos: string[];
  opened?: string;
  updated?: { written?: number };
}

export function matchingSaved(rows: Map<string, SavedGroup>, filter: SavedFilter, repo: string, search: string) {
  const term = search.trim().toLowerCase();
  const matches = new Map<string, ReviewHistoryEntry>();
  for (const { head, versions, filters, repos } of rows.values()) {
    if (!filters.has(filter) || (repo !== 'all' && !repos.includes(repo))) continue;
    const match = versions.find(v => !term || [v.prTitle, v.prUrl, v.author, v.prHeadSha, ...repos].join(' ').toLowerCase().includes(term));
    if (match) matches.set(head.id, match);
  }
  return matches;
}

import type { PrSearchResult } from './types';
import type { ReviewMember } from './workbench';

export type PickerPR = Pick<
  PrSearchResult,
  'url' | 'title' | 'number' | 'author' | 'role' | 'isDraft' | 'updatedAt'
> & { repo: string; member?: ReviewMember };

export function pullRequestLink(input: string) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(input.trim());
  if (!match) return;
  return { repo: match[1], number: Number(match[2]), url: `https://github.com/${match[1]}/pull/${match[2]}` };
}

// Keep the queue's richer metadata when personal GitHub search returns the same PR.
export function pickerPRs(members: ReviewMember[], personal: PrSearchResult[]): PickerPR[] {
  const unique = new Map<string, PickerPR>();
  for (const member of members) {
    const key = member.url.toLowerCase();
    if (!unique.has(key)) unique.set(key, { ...member, member });
  }
  for (const pr of personal) {
    const key = pr.url.toLowerCase();
    if (!unique.has(key)) unique.set(key, { ...pr, repo: `${pr.repoOwner}/${pr.repoName}` });
  }
  return [...unique.values()];
}

export type PickerRole = 'All' | 'Requested' | 'By me';

export function filterPickerPRs(prs: PickerPR[], query: string, role: PickerRole, repo: string) {
  const link = pullRequestLink(query);
  if (link) return prs.filter((pr) => pr.url.toLowerCase() === link.url.toLowerCase());
  const text = query.trim().toLowerCase();
  return prs.filter(
    (pr) =>
      (!repo || repo === pr.repo) &&
      (role !== 'Requested' || pr.role === 'review-requested' || pr.role === 'assigned') &&
      (role !== 'By me' || pr.role === 'author') &&
      [pr.title, pr.repo, `#${pr.number}`, `@${pr.author}`, pr.member?.headBranch].some((value) =>
        value?.toLowerCase().includes(text)
      )
  );
}

export function repositoryChoices(prs: PickerPR[], selected: string[], query: string) {
  const counts = new Map<string, number>();
  const names = new Map<string, string>();
  for (const pr of prs) {
    const key = pr.repo.toLowerCase();
    names.set(key, pr.repo);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const repo of selected) if (!names.has(repo.toLowerCase())) names.set(repo.toLowerCase(), repo);
  const text = query.trim().toLowerCase();
  if (/^[\w.-]+\/[\w.-]+$/.test(text) && !names.has(text)) names.set(text, query.trim());
  return [...names]
    .filter(([key]) => key.includes(text))
    .map(([key, name]) => ({
      key,
      name,
      count: counts.get(key) ?? 0,
      selected: selected.includes(key),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

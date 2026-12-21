import type { ConflictSession } from './conflict-resolution';

export interface StackNode {
  url: string;
  number: number;
  title: string;
  branch: string;
  base: string;
  head: string;
  status: string;
  tone?: string;
  /** Only local replay nodes have a second column. A waiting PR has no new SHA. */
  replay?: { sha?: string };
}

export const prNumber = (url: string) => Number(url.split('/').pop());

/** The service validates a single, base-first chain before replay. Never infer a new
 * commit from the replay's temporary worktree HEAD or a blocked commit. */
export function restackNodes(session: ConflictSession, reviewed: string[], ready: boolean): StackNode[] {
  const plan = session.restack;
  if (!plan) return [];
  const expected = new Map(plan.expected.map(e => [e.url, e]));
  const updates = new Map(plan.branches.map(b => [b.url, b]));
  const urls = [...new Set([...expected.keys(), ...updates.keys(), ...(session.dependents ?? [])])];
  const paused = plan.blocked;
  const nodes = urls.map((url, i): StackNode => {
    const source = expected.get(url);
    const update = updates.get(url);
    const blocked = paused?.url === url;
    const branch = source?.headBranch ?? update?.branch ?? '';
    const done = reviewed.includes(url);
    const parent = urls[i - 1] ?? session.url;
    return {
      url, number: prNumber(url), branch,
      title: (blocked && paused.title) || update?.title || branch || 'Dependent pull request',
      head: source?.headSha ?? update?.oldSha ?? '',
      base: source?.baseBranch ?? update?.baseBranch ?? `#${prNumber(parent)}`,
      replay: { sha: blocked ? undefined : update?.newSha },
      status: blocked ? ready ? 'Ready to continue' : 'Needs resolution'
        : !update ? `Waiting on #${prNumber(parent)}`
        : plan.status === 'published' ? 'Pushed'
        : done ? 'Reviewed' : paused || update.review === false ? 'Replayed' : 'Review update',
      tone: blocked ? ready ? 'success' : 'warning'
        : !update ? 'muted' : done || plan.status === 'published' ? 'success' : 'accent',
    };
  });
  return [...nodes.reverse(), {
    url: session.url, number: prNumber(session.url), title: session.title,
    branch: session.headBranch, base: session.baseBranch, head: plan.rootSha,
    status: 'Fix pushed', tone: 'success',
  }];
}

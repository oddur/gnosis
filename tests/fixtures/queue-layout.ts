/**
 * `?queue-layout`: a queue with the variety real queues have, for reviewing the row layout. Long titles, many
 * labels, every check state, review decisions, drafts, conflicts, a four-PR stack and unread PRs, all recent so the
 * inactivity setting keeps them. Signals are keyed by PR number (see `queueLayoutSignals`).
 */
import { groupSubjects, type QueueItem, type ReviewMember } from '../../lib/workbench';
import type { QueueSignalRequest, QueueSignals } from '../../lib/queue-signals';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

interface Row {
  number: number;
  title: string;
  repo?: string;
  author?: string;
  labels?: string[];
  labelColors?: Record<string, string>;
  age: number;
  isDraft?: boolean;
  attention: QueueItem['attention'];
}

const rows: Row[] = [
  { number: 617, title: 'Show each explanation section’s changed symbols under its text', author: 'oddur', age: 29, attention: 'requested' },
  { number: 619, title: 'Let Explanation diffs take multi-line comments, as Changes does', author: 'oddur', age: 25, attention: 'requested' },
  {
    number: 1994, repo: 'klanggames/web-seed-portal', title: 'fix: only return to in-app paths after the consent page', labels: ['security'],
    labelColors: { security: 'b60205' }, age: 60 * 24 * 3, attention: 'updated',
  },
  {
    number: 1996, repo: 'klanggames/web-seed-portal', title: 'fix: build the health check’s fetch base from a fixed scheme', labels: ['api-routes', 'security'],
    labelColors: { 'api-routes': '1d76db', security: 'b60205' }, age: 60 * 24 * 3, attention: 'updated',
  },
  {
    number: 412, repo: 'klanggames/service-payment-bridge',
    title: 'docs: model store purchase claims and Epic refunds in TLA+ so the refund path can be checked before the next release train leaves',
    labels: ['publish-preview-artifacts', 'documentation', 'needs backport to release branches', 'area: payments'],
    labelColors: { 'publish-preview-artifacts': 'ffffff', documentation: '0075ca', 'area: payments': 'fbca04' }, age: 60 * 24 * 4, attention: 'requested',
  },
  { number: 620, title: 'Key diff slices for Pierre’s worker-pool render cache', author: 'lena', age: 21, attention: 'requested' },
  { number: 621, title: 'Draft: try a second layout for the stack overview', author: 'sam', age: 90, isDraft: true, attention: 'other' },
  { number: 622, title: 'Resolve the merge conflict markers the resolver left in package.json', author: 'owen', age: 300, attention: 'updated' },
  { number: 623, title: 'Run the five unit test files CI never ran, and guard the list', author: 'maya', age: 60 * 5, attention: 'requested' },
  {
    number: 624, repo: 'klanggames/service-payment-bridge', title: 'Retry refund webhooks with backoff', author: 'maximilian-vonderheide', age: 45, attention: 'requested',
  },
];

/** What GitHub reports for each synthetic PR: [checks, merge state, review decision, comments]. */
const status: Record<number, { checks: QueueSignals['checks']; mergeState: string; mergeable?: string; review: string | null; comments: number }> = {
  617: { checks: { state: 'pending', passed: 0, total: 1 }, mergeState: 'UNSTABLE', review: null, comments: 0 },
  619: { checks: { state: 'failure', passed: 5, failed: 2, total: 24 }, mergeState: 'UNSTABLE', review: null, comments: 3 },
  1994: { checks: { state: 'success', passed: 23, total: 23 }, mergeState: 'CLEAN', review: null, comments: 1 },
  1996: { checks: { state: 'success', passed: 23, total: 23 }, mergeState: 'CLEAN', review: 'APPROVED', comments: 12 },
  412: { checks: { state: 'success', passed: 12, total: 12 }, mergeState: 'CLEAN', review: null, comments: 1 },
  620: { checks: { state: 'pending', passed: 2, total: 24 }, mergeState: 'BLOCKED', review: 'REVIEW_REQUIRED', comments: 0 },
  621: { checks: { state: 'neutral', passed: 0, total: 0 }, mergeState: 'DRAFT', review: null, comments: 0 },
  622: { checks: { state: 'success', passed: 20, total: 24, skipped: 4 }, mergeState: 'DIRTY', mergeable: 'CONFLICTING', review: 'CHANGES_REQUESTED', comments: 128 },
  // Checks pass and GitHub allows the merge to nobody: the longest readiness label.
  624: { checks: { state: 'success', passed: 9, total: 9 }, mergeState: 'BLOCKED', review: null, comments: 0 },
  623: { checks: { state: 'success', passed: 23, total: 24, skipped: 1 }, mergeState: 'BLOCKED', review: 'REVIEW_REQUIRED', comments: 2 },
  376: { checks: { state: 'neutral', passed: 0, total: 0 }, mergeState: 'CLEAN', review: null, comments: 3 },
  377: { checks: { state: 'neutral', passed: 0, total: 0 }, mergeState: 'CLEAN', review: null, comments: 0 },
  378: { checks: { state: 'neutral', passed: 0, total: 0 }, mergeState: 'CLEAN', review: null, comments: 0 },
  379: { checks: { state: 'neutral', passed: 0, total: 0 }, mergeState: 'CLEAN', review: null, comments: 0 },
};

/** PRs that show as unread with `?queue-layout&unread`. */
export const QUEUE_LAYOUT_UNREAD = [1996, 622];

export function queueLayoutItems(base: ReviewMember): QueueItem[] {
  const member = (row: Row): ReviewMember => {
    const repo = row.repo ?? 'oddur/gnosis';
    return {
      ...base,
      number: row.number,
      repo,
      headRepo: repo,
      baseRepo: repo,
      url: `https://github.com/${repo}/pull/${row.number}`,
      title: row.title,
      author: row.author ?? 'oddur',
      baseBranch: 'main',
      headBranch: `layout-${row.number}`,
      baseSha: `layout-base-${row.number}`,
      headSha: `layout-head-${row.number}`,
      isDraft: !!row.isDraft,
      createdAt: minutesAgo(row.age),
      updatedAt: minutesAgo(row.age / 2),
      labels: row.labels ?? [],
      labelDetails: (row.labels ?? []).map((name) => ({ name, color: row.labelColors?.[name] })),
    };
  };
  const prs = rows.map((row) => ({ subject: groupSubjects([member(row)])[0], attention: row.attention }) as QueueItem);
  // A four-PR stack in another repository, each PR based on the one before.
  const stackRepo = 'klanggames/seed-launcher';
  const stack = [376, 377, 378, 379].map((number, i) => ({
    ...member({ number, repo: stackRepo, title: ['STACK: EPIC', 'Add Epic login to the launcher', 'Store the Epic token in the keychain', 'Show the Epic account in settings'][i], age: 60 * 24 * 6 - i * 60, attention: 'other' }),
    baseBranch: i ? `layout-${number - 1}` : 'main',
    labels: i ? [] : ['codesign'],
    labelDetails: i ? [] : [{ name: 'codesign', color: '0e3a75' }],
  }));
  const stackItem: QueueItem = { subject: groupSubjects(stack)[0], attention: 'other' };
  return [...prs.slice(0, 4), stackItem, ...prs.slice(4)];
}

/** GitHub's answer for a synthetic PR, or undefined for PRs this scenario does not own. */
export function queueLayoutSignals(request: QueueSignalRequest): QueueSignals | undefined {
  const number = Number(request.url.split('/').pop());
  const row = status[number] as (typeof status)[number] | undefined;
  if (!row || !request.headSha.startsWith('layout-head-')) return;
  return {
    ...request,
    checkedAt: Date.now(),
    comments: row.comments,
    checks: row.checks,
    readiness: {
      state: 'OPEN',
      isDraft: row.mergeState === 'DRAFT',
      mergeable: row.mergeable ?? 'MERGEABLE',
      mergeState: row.mergeState,
      reviewDecision: row.review,
      baseBranch: 'main',
      baseSha: 'base',
      behindBy: 0,
      mergeQueue: false,
      queueState: null,
    },
  } as QueueSignals;
}

import { useEffect, useState } from 'react';
import type { ReviewSubject } from './workbench';
import type { PrChecks } from './pr-checks';
import {
  isActionsJob,
  MAX_HISTORY_JOBS,
  MAX_HISTORY_WORKFLOWS,
  type CheckHistory,
  type CheckHistoryRequest,
} from './check-estimates';

/** The check results that may show estimates: an open PR's, for its current head commit only. */
export function currentCheckValues(
  subject: Pick<ReviewSubject, 'members'>,
  values: Partial<Record<string, PrChecks>>
): Partial<Record<string, PrChecks>> {
  const current: Partial<Record<string, PrChecks>> = {};
  for (const member of subject.members) {
    const snapshot = values[member.url];
    if (snapshot?.headSha === member.headSha && member.state === 'open' && !member.merged)
      current[member.url] = snapshot;
  }
  return current;
}

/** The history requests for a subject: each member with unfinished GitHub Actions jobs, by workflow. */
export function checkHistoryRequests(
  subject: Pick<ReviewSubject, 'kind' | 'members'>,
  values: Partial<Record<string, PrChecks>>
): CheckHistoryRequest[] {
  if (subject.kind === 'local') return [];
  return subject.members.flatMap((member) => {
    const snapshot = values[member.url];
    if (!snapshot || !member.headBranch || !member.headRepo) return [];
    const jobs = new Map<number, Set<string>>();
    for (const check of snapshot.checks) {
      const id = check.workflowRun?.workflowId;
      if (!isActionsJob(check) || check.status === 'completed' || id === undefined) continue;
      jobs.set(id, (jobs.get(id) ?? new Set()).add(check.name));
    }
    const workflows = [...jobs]
      .sort(([a], [b]) => a - b)
      .slice(0, MAX_HISTORY_WORKFLOWS)
      .map(([id, names]) => ({ id, jobs: [...names].sort().slice(0, MAX_HISTORY_JOBS) }));
    return workflows.length
      ? [
          {
            url: member.url,
            headSha: snapshot.headSha,
            branch: member.headBranch,
            headRepo: member.headRepo,
            workflows,
          },
        ]
      : [];
  });
}

/**
 * Past job durations for the subject's unfinished GitHub Actions jobs, by PR URL. It asks only while `active` (the
 * estimates are on screen), and again only when the set of unfinished jobs changes; the backend answers from history
 * it reads at most once an hour, so a running check makes no GitHub request.
 */
export function useCheckHistory(
  subject: Pick<ReviewSubject, 'kind' | 'members'>,
  values: Partial<Record<string, PrChecks>>,
  active = true
): Partial<Record<string, CheckHistory>> {
  const signature = active ? JSON.stringify(checkHistoryRequests(subject, values)) : '[]';
  const [history, setHistory] = useState<Partial<Record<string, CheckHistory>>>({});
  useEffect(() => {
    const read = window.electronAPI.getCheckHistory;
    const wanted = JSON.parse(signature) as CheckHistoryRequest[];
    if (!read || !wanted.length) return;
    let live = true;
    void Promise.all(wanted.map(async (request) => [request.url, await read(request).catch(() => ({}))] as const)).then(
      (entries) => {
        if (live) setHistory(Object.fromEntries(entries));
      }
    );
    return () => {
      live = false;
    };
  }, [signature]);
  // History read for other jobs still holds for the jobs this request shares, so it shows until the new answer.
  return history;
}

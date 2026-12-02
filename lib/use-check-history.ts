import { useEffect, useState } from 'react';
import type { ReviewSubject } from './workbench';
import type { PrChecks } from './pr-checks';
import { isActionsJob, MAX_HISTORY_WORKFLOWS, type CheckHistory, type CheckHistoryRequest } from './check-estimates';

/** The history requests for a subject: each member with an unfinished GitHub Actions job, and its jobs' workflows. */
export function checkHistoryRequests(
  subject: Pick<ReviewSubject, 'kind' | 'members'>,
  values: Partial<Record<string, PrChecks>>
): CheckHistoryRequest[] {
  if (subject.kind === 'local') return [];
  return subject.members.flatMap((member) => {
    const snapshot = values[member.url];
    if (!snapshot || !member.headBranch) return [];
    const workflowIds = [
      ...new Set(
        snapshot.checks
          .filter((check) => isActionsJob(check) && check.status !== 'completed')
          .map((check) => check.workflowRun?.workflowId ?? 0)
      ),
    ]
      .sort((a, b) => a - b)
      .slice(0, MAX_HISTORY_WORKFLOWS);
    return workflowIds.length
      ? [{ url: member.url, headSha: snapshot.headSha, branch: member.headBranch, workflowIds }]
      : [];
  });
}

/**
 * Past job durations for the subject's unfinished GitHub Actions jobs, by PR URL. It asks again only when the set of
 * running workflows changes; the backend answers from history it reads at most once an hour, so a running check
 * makes no GitHub request.
 */
export function useCheckHistory(
  subject: Pick<ReviewSubject, 'kind' | 'members'>,
  values: Partial<Record<string, PrChecks>>
): Partial<Record<string, CheckHistory>> {
  const requests = checkHistoryRequests(subject, values);
  const signature = JSON.stringify(requests);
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
  // History read for other workflows still holds for jobs this request shares, so it shows until the new answer.
  return history;
}

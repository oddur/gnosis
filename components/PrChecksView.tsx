import { LoadingState, LoadingIndicator } from './LoadingState';
import { CheckEstimate } from './CheckEstimate';
import { checkEstimate } from '../lib/check-estimates';
import { currentCheckValues, useCheckHistory } from '../lib/use-check-history';
import { SubjectIcon } from './SubjectIcon';
import { checkGroupIcons } from '../lib/interface-icons';
import { preferredChecksView, rememberChecksView, type ChecksView } from '../lib/checks-view';
import { Suspense } from 'react';
import { WorkflowGraphView } from '../src/lazy-screens';
import { checkLinkLabel } from '../lib/workflow-external';
import { BulkCheckRerun } from './BulkCheckRerun';
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, List, RefreshCw, LoaderCircle, Workflow, X } from 'lucide-react';
import type { ReviewSubject } from '../lib/workbench';
import {
  actionsRunId,
  checkCounts,
  checkVersion,
  checkDetailsKey,
  checkDuration,
  checkGroup,
  checkLabel,
  orderedChecks,
  type PrChecks,
  type PrCheck,
  type CheckFilter,
  type CheckDetails,
  type CheckLog,
} from '../lib/pr-checks';
import { WorkflowEvidence } from './WorkflowEvidence';
import { CheckJobSteps } from './CheckJobSteps';
import { Markdown } from './Markdown';
import { Button } from './ui/button';
import { timeAgo } from '../lib/utils';
import { countRender } from '../lib/render-count';
import { usePrArtifacts } from '../lib/use-pr-artifacts';
import { PrArtifactDetail, PrArtifactRows, type ArtifactSelection } from './PrArtifacts';
export interface CheckFocus {
  url: string;
  id?: string;
  nonce: number;
}
type Selection = { snapshot: PrChecks; check: PrCheck };
export function CheckIcon({ check }: { check: PrCheck }) {
  const group = checkGroup(check),
    Icon = checkGroupIcons[group];
  return <Icon size={16} className={`check-${group}`} aria-hidden="true" />;
}
export function PrChecksView({
  subject,
  values,
  errors,
  busy,
  refresh,
  focus,
  onSource,
  stateKey,
  active = true,
}: {
  subject: ReviewSubject;
  stateKey?: string;
  /** Whether Checks is the open tab. Estimates read run history only then. */
  active?: boolean;
  values: Partial<Record<string, PrChecks>>;
  errors: Partial<Record<string, string>>;
  busy: boolean;
  refresh: (url?: string) => void;
  focus?: CheckFocus;
  onSource: (url: string, path: string, line: number, headSha: string) => void;
}) {
  countRender('PrChecksView');
  const [view, setView] = useState<ChecksView>(preferredChecksView);
  const [graphDetails, setGraphDetails] = useState(false);
  const [graphVisited, setGraphVisited] = useState(() => preferredChecksView() === 'graph');
  const [viewPreferenceError, setViewPreferenceError] = useState('');
  const viewChoice = useRef(0);
  function chooseView(next: ChecksView) {
    const choice = ++viewChoice.current;
    setView(next);
    setViewPreferenceError('');
    void rememberChecksView(next).catch(() => {
      if (choice === viewChoice.current)
        setViewPreferenceError('Could not save the Checks view. Your choice is kept for this session.');
    });
  }
  const graphButton = useRef<HTMLButtonElement>(null);
  const graphSelection = useRef<Selection | undefined>(undefined);
  const detailOrigin = useRef<HTMLElement | null>(null);
  const restoreGraphFocus = useRef(false);
  const panes = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [detailNavigation, setDetailNavigation] = useState<HTMLDivElement | null>(null);
  const [graphToolbar, setGraphToolbar] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!panes.current) return;
    // Changing the inspector mode updates graph nodes and their observed bounds.
    // Avoid re-rendering the graph in the ResizeObserver delivery that triggered it.
    let frame = 0;
    const observer = new ResizeObserver(([entry]) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setNarrow(entry.contentRect.width <= 650));
    });
    observer.observe(panes.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  const closeGraphDetails = () => {
    restoreGraphFocus.current = true;
    setGraphDetails(false);
  };
  useEffect(() => {
    if (graphDetails || view !== 'graph' || !restoreGraphFocus.current) return;
    const frame = requestAnimationFrame(() => {
      restoreGraphFocus.current = false;
      const origin =
        panes.current?.querySelector<HTMLElement>('.workflow-job[data-selected] .workflow-job-open') ??
        detailOrigin.current;
      if (origin?.isConnected && origin.getClientRects().length) origin.focus({ preventScroll: true });
      else graphButton.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [graphDetails, view]);
  const firstMember =
    subject.members.find((m) => values[m.url]?.checks.some((c) => checkGroup(c) === 'attention')) ??
    subject.members.at(0);
  const warmUrl = firstMember?.url;
  const warmSha = (warmUrl && values[warmUrl]?.headSha) || firstMember?.headSha;
  useEffect(() => {
    if (!warmUrl || !warmSha) return;
    void window.electronAPI.prepareWorkflowGraph?.({ url: warmUrl, headSha: warmSha }).catch(() => {});
    return () => {
      void window.electronAPI.prepareWorkflowGraph?.().catch(() => {});
    };
  }, [warmUrl, warmSha]);
  const [graphRefresh, setGraphRefresh] = useState(0);
  const detailPane = useRef<HTMLDivElement>(null);
  const operation = useRef(0);
  const [requested, setRequested] = useState(false);
  const [filter, setFilter] = useState<CheckFilter>('all');
  const [selected, setSelected] = useState<Selection>();
  // An artifact chosen in the list shows in the detail pane instead of the check, until a check is chosen again.
  const [artifact, setArtifact] = useState<ArtifactSelection>();
  const artifacts = usePrArtifacts(
    subject.members.map((m) => ({ url: m.url, headSha: values[m.url]?.headSha ?? m.headSha })),
    stateKey ?? subject.id,
    active
  );
  const artifactResult = artifact && artifacts.values[artifact.url];
  // One scope prompt per subject: the first PR GitHub refused shows it, the others a short line.
  const promptUrl = subject.members.find((m) => artifacts.values[m.url]?.state === 'forbidden')?.url;
  const shownArtifact =
    view === 'list' && artifact && artifactResult?.state === 'ok'
      ? artifactResult.artifacts.find((a) => a.number === artifact.number)
      : undefined;
  useEffect(() => {
    if (view !== 'graph' || !graphDetails) return;
    const frame = requestAnimationFrame(() => {
      if (detailPane.current) detailPane.current.scrollTop = 0;
      detailPane.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [view, graphDetails, selected?.check.id]);
  const [detailCache, setDetailCache] = useState<Partial<Record<string, { value: CheckDetails; receivedAt: number }>>>(
    {}
  );
  const previousAttempt = useRef(0);
  const [error, setError] = useState('');
  const [detailsBusy, setDetailsBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [log, setLog] = useState<CheckLog>();
  const [logBusy, setLogBusy] = useState(false);
  const [logError, setLogError] = useState('');
  const [rerunning, setRerunning] = useState(false);
  const [rerunMessage, setRerunMessage] = useState('');
  const [handledFocus, setHandledFocus] = useState<number>();
  useEffect(() => {
    if (focus && handledFocus !== focus.nonce) {
      const snapshot = values[focus.url];
      const check =
        snapshot && (snapshot.checks.find((c) => c.id === focus.id) ?? orderedChecks(snapshot.checks, 'all').at(0));
      if (snapshot && check) {
        setSelected({ snapshot, check });
        setArtifact(undefined);
        setFilter('all');
        if (focus.id) setView('list');
        setHandledFocus(focus.nonce);
      }
    } else if (!selected) {
      const snapshots = subject.members.flatMap((m) => values[m.url] ?? []);
      const snapshot =
        snapshots.find((s) => s.checks.some((c) => checkGroup(c) === 'attention')) ??
        snapshots.find((s) => s.checks.length);
      const check = snapshot && orderedChecks(snapshot.checks, 'all').at(0);
      if (snapshot && check) setSelected({ snapshot, check });
    }
  }, [values, focus, handledFocus, selected]);
  useEffect(() => {
    operation.current++;
    setRequested(false);
    setError('');
    setLog(undefined);
    setLogError('');
    setLogBusy(false);
    setRerunMessage('');
    setRerunning(false);
    return () => {
      operation.current++;
    };
  }, [selected]);
  // A selected, failed Actions job starts its log read beside its details, so "Load log" opens at once (#431). Only
  // a check run whose URL names its own job is that job.
  const logTarget =
    selected &&
    checkGroup(selected.check) === 'attention' &&
    actionsRunId(selected.check) !== undefined &&
    /\/job\/(\d+)(?:[?#]|$)/.exec(selected.check.url ?? '')?.[1] === String(selected.check.databaseId)
      ? JSON.stringify([selected.snapshot.url, selected.snapshot.headSha, selected.check.id])
      : undefined;
  useEffect(() => {
    if (!logTarget) return;
    const [url, headSha, id] = JSON.parse(logTarget) as [string, string, string];
    window.electronAPI.prefetchCheckLog?.({ url, headSha, id });
  }, [logTarget]);
  const latest = selected && values[selected.snapshot.url];
  const stale = !!selected && !!latest && latest.headSha !== selected.snapshot.headSha;
  const latestCheck =
    selected &&
    latest &&
    (latest.checks.find((c) => c.id === selected.check.id) ??
      (() => {
        const matches = latest.checks.filter(
          (c) =>
            c.kind === selected.check.kind && c.name === selected.check.name && c.provider === selected.check.provider
        );
        // Names can repeat across workflows. Never jump to an ambiguous result.
        const workflow = selected.check.url?.match(/\/actions\/runs\/(\d+)\//)?.[1];
        const sameWorkflow = workflow && matches.filter((c) => c.url?.includes(`/actions/runs/${workflow}/`));
        return sameWorkflow && sameWorkflow.length === 1
          ? sameWorkflow[0]
          : matches.length === 1
            ? matches[0]
            : undefined;
      })());
  const selectionChanged =
    !!selected &&
    !!latest &&
    !!latestCheck &&
    !stale &&
    latest.checkedAt >= selected.snapshot.checkedAt &&
    (latestCheck.id !== selected.check.id ||
      latestCheck.status !== selected.check.status ||
      latestCheck.conclusion !== selected.check.conclusion ||
      latestCheck.startedAt !== selected.check.startedAt ||
      latestCheck.completedAt !== selected.check.completedAt);
  // Follow attempts on this commit; new commits still require an explicit transition.
  useEffect(() => {
    if (selectionChanged) setSelected({ snapshot: latest, check: latestCheck });
  }, [selectionChanged, latest, latestCheck]);
  const detailKey = selected && checkDetailsKey({ ...selected.snapshot, id: selected.check.id }, selected.check);
  const savedDetail = detailKey ? detailCache[detailKey] : undefined;
  const preparedDetail =
    selected &&
    latest?.headSha === selected.snapshot.headSha &&
    latestCheck &&
    checkVersion(latestCheck) === checkVersion(selected.check)
      ? latest.details?.[selected.check.id]
      : undefined;
  const details =
    preparedDetail && (preparedDetail.checkedAt ?? 0) >= (savedDetail?.receivedAt ?? 0)
      ? { value: preparedDetail, receivedAt: preparedDetail.checkedAt ?? 0 }
      : savedDetail;
  const detail = details?.value;
  // Reuse the existing checks subscription to update only the active job. No new polling loop.
  const detailRefreshAt =
    selected &&
    selected.check.status !== 'completed' &&
    values[selected.snapshot.url]?.headSha === selected.snapshot.headSha
      ? values[selected.snapshot.url]?.checkedAt
      : undefined;
  useEffect(() => {
    let live = true;
    setError('');
    if (!selected || selected.check.kind === 'status' || selectionChanged) {
      setDetailsBusy(false);
      return;
    }
    const force = attempt !== previousAttempt.current;
    previousAttempt.current = attempt;
    if (!force && selected.check.status === 'completed' && detail?.state?.status === 'completed' && !detail.warning) {
      setDetailsBusy(false);
      return;
    }
    setDetailsBusy(true);
    const target = { url: selected.snapshot.url, headSha: selected.snapshot.headSha, id: selected.check.id };
    const accept = (value: CheckDetails | undefined) => {
      if (live && detailKey && value)
        setDetailCache((current) => {
          if ((current[detailKey]?.receivedAt ?? 0) > (value.checkedAt ?? Date.now())) return current;
          const next = { ...current, [detailKey]: { value, receivedAt: value.checkedAt ?? Date.now() } };
          while (Object.keys(next).length > 64) Reflect.deleteProperty(next, Object.keys(next)[0]);
          return next;
        });
    };
    void (async () => {
      if (!detail) accept(await window.electronAPI.getCachedCheckDetails(target));
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Cleanup can run while the cached IPC read is pending.
      if (!live) return;
      accept(await window.electronAPI.getCheckDetails(target, { force }));
    })()
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (live) setDetailsBusy(false);
      });
    return () => {
      live = false;
    };
  }, [selected, attempt, detailRefreshAt, selectionChanged]);
  const displayedCheck = selected && { ...selected.check, ...detail?.state };
  const selectedMember = selected && subject.members.find((m) => m.url === selected.snapshot.url);
  const awaitingCheck = (snapshot: PrChecks, check: PrCheck) =>
    requested &&
    selected?.snapshot.url === snapshot.url &&
    selected.snapshot.headSha === snapshot.headSha &&
    selected.check.id === check.id;
  const counts = checkCounts(subject.members.flatMap((m) => values[m.url]?.checks ?? []));
  // Estimates show only for an open PR's checks on its current head, as the header's do.
  const estimated = currentCheckValues(subject, values);
  const history = useCheckHistory(subject, estimated, active);
  async function loadLog() {
    if (!selected) return;
    const token = operation.current;
    setLogBusy(true);
    setLogError('');
    try {
      const value = await window.electronAPI.getCheckLog({
        url: selected.snapshot.url,
        headSha: selected.snapshot.headSha,
        id: selected.check.id,
      });
      if (operation.current === token) setLog(value);
    } catch (e) {
      if (operation.current === token) setLogError(e instanceof Error ? e.message : String(e));
    } finally {
      if (operation.current === token) setLogBusy(false);
    }
  }
  // The graph inspector opens the failed job's evidence. Main joins the existing log prefetch.
  const inspecting = view === 'graph' && graphDetails && !!selectedMember;
  useEffect(() => {
    if (inspecting && logTarget && detail?.job && !log && !logBusy && !logError && !requested && !stale) void loadLog();
  }, [inspecting, logTarget, detail?.job, log, logBusy, logError, requested, stale]);
  async function rerun(mode: 'all' | 'failed') {
    if (!selected || rerunning) return;
    const token = operation.current;
    setRerunning(true);
    setRerunMessage('');
    try {
      await window.electronAPI.rerunChecks({
        url: selected.snapshot.url,
        headSha: selected.snapshot.headSha,
        id: selected.check.id,
        mode,
      });
      if (operation.current !== token) return;
      setRequested(true);
      setRerunMessage('');
      // The backend follows this write; avoid a duplicate forced refresh of the whole stack.
      if (window.electronAPI.githubSyncVersion !== 1) refresh(selected.snapshot.url);
    } catch (e) {
      if (operation.current === token)
        setRerunMessage(
          `${e instanceof Error ? e.message : String(e)} Use GitHub if your token does not have Actions write access.`
        );
    } finally {
      if (operation.current === token) setRerunning(false);
    }
  }
  const hasChecks = subject.members.some((member) => values[member.url]?.checks.length);
  const loaded = subject.members.every((member) => values[member.url]);
  return (
    <section className="pr-checks-workspace" aria-label="PR checks">
      {viewPreferenceError && (
        <p className="checks-notice" role="status">
          {viewPreferenceError}
        </p>
      )}
      <div className="checks-toolbar">
        <div className="checks-view-switch" role="group" aria-label="Checks view">
          <Button size="sm" variant="ghost" aria-pressed={view === 'list'} onClick={() => chooseView('list')}>
            <List size={15} aria-hidden="true" /> List
          </Button>
          <Button
            size="sm"
            variant="ghost"
            ref={graphButton}
            aria-pressed={view === 'graph'}
            onClick={() => {
              setGraphVisited(true);
              chooseView('graph');
              if (graphSelection.current) setSelected(graphSelection.current);
            }}
          >
            <Workflow size={15} aria-hidden="true" /> Graph
          </Button>
        </div>
        <div className="checks-graph-controls" ref={setGraphToolbar} hidden={view !== 'graph'} />
        <BulkCheckRerun key={subject.id} members={subject.members} values={values} onChanged={() => refresh()} />
        <div role="group" aria-label="Filter checks" hidden={view === 'graph'}>
          {(['all', 'attention', 'running'] as const).map((value) => (
            <Button
              key={value}
              size="sm"
              variant={filter === value ? 'secondary' : 'ghost'}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {value === 'all'
                ? 'All checks'
                : value === 'attention'
                  ? view === 'graph'
                    ? 'Needs attention'
                    : `Needs attention (${counts.attention})`
                  : view === 'graph'
                    ? 'Running'
                    : `Running (${counts.running})`}
            </Button>
          ))}
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            refresh();
            artifacts.refresh();
            setGraphRefresh((n) => n + 1);
          }}
          disabled={busy}
          aria-label="Refresh checks"
          title="Refresh checks"
        >
          <RefreshCw size={15} className={busy ? 'animate-spin' : undefined} />
        </Button>
      </div>
      <div
        ref={panes}
        className={`checks-panes${view === 'graph' ? ` checks-graph-panes${graphDetails ? ' with-detail' : ''}` : ''}`}
      >
        {graphVisited && (
          <div className="workflow-host" hidden={view !== 'graph'} inert={view !== 'graph' || (graphDetails && narrow)}>
            <Suspense fallback={<LoadingState title="Loading graph view…" />}>
              <WorkflowGraphView
                key={`${stateKey ?? subject.id}:${subject.members.map((m) => values[m.url]?.headSha ?? m.headSha).join(':')}`}
                stateKey={`${stateKey ?? subject.id}:${subject.members.map((m) => values[m.url]?.headSha ?? m.headSha).join(':')}`}
                active={view === 'graph'}
                toolbarHost={view === 'graph' ? graphToolbar : null}
                detailHost={view === 'graph' && graphDetails ? detailNavigation : null}
                detailOverlay={narrow}
                onRevealContext={closeGraphDetails}
                onFilterChange={setFilter}
                subject={subject}
                values={values}
                detailCache={detailCache}
                filter={filter}
                refreshNonce={graphRefresh}
                onContextChange={() => {
                  setGraphDetails(false);
                  graphSelection.current = undefined;
                }}
                selectedId={graphSelection.current?.check.id}
                onSelect={(snapshot, check) => {
                  graphSelection.current = { snapshot, check };
                  if (!detailPane.current?.contains(document.activeElement))
                    detailOrigin.current =
                      document.activeElement instanceof HTMLElement ? document.activeElement : null;
                  setSelected({ snapshot, check });
                  setArtifact(undefined);
                  setGraphDetails(true);
                }}
              />
            </Suspense>
          </div>
        )}
        {view === 'list' && (
          <nav className="checks-list" aria-label="Checks by PR">
            {subject.members.map((member) => {
              const snapshot = values[member.url];
              const checks = snapshot
                ? orderedChecks(
                    snapshot.checks.map((check) =>
                      detail?.state &&
                      details &&
                      selected?.snapshot.url === snapshot.url &&
                      selected.snapshot.headSha === snapshot.headSha &&
                      selected.check.id === check.id &&
                      snapshot.checkedAt <= details.receivedAt
                        ? { ...check, ...detail.state }
                        : check
                    ),
                    filter
                  )
                : [];
              return (
                <section key={member.url} className="checks-pr-group">
                  <h2>
                    <SubjectIcon kind="pr" pr={member} />#{member.number} <span>{member.title}</span>
                  </h2>
                  <p className="checks-revision">
                    {snapshot ? (
                      <>
                        {snapshot.headSha.slice(0, 7)} · Checked {timeAgo(new Date(snapshot.checkedAt).toISOString())}
                      </>
                    ) : busy ? (
                      <LoadingIndicator>Loading checks…</LoadingIndicator>
                    ) : (
                      'Checks not loaded'
                    )}
                  </p>
                  {errors[member.url] && (
                    <p className="checks-notice checks-sync-status" role="status">
                      {snapshot ? 'Showing saved results. ' : ''}
                      {errors[member.url]}{' '}
                      <button
                        className="underline underline-offset-4"
                        disabled={busy}
                        onClick={() => refresh(member.url)}
                      >
                        Refresh this PR
                      </button>
                    </p>
                  )}
                  {snapshot?.warning && <p className="checks-notice">{snapshot.warning}</p>}
                  {checks.map((check) => (
                    <button
                      className="check-row"
                      key={check.id}
                      aria-current={
                        !shownArtifact &&
                        selected?.snapshot.url === member.url &&
                        selected.check.id === check.id &&
                        selected.snapshot.headSha === snapshot?.headSha
                          ? 'true'
                          : undefined
                      }
                      onClick={() => {
                        if (snapshot) setSelected({ snapshot, check });
                        setArtifact(undefined);
                      }}
                    >
                      <CheckIcon
                        check={
                          snapshot && awaitingCheck(snapshot, check)
                            ? { ...check, status: 'queued', conclusion: null }
                            : check
                        }
                      />
                      <span className="check-row-content">
                        <strong>{check.name}</strong>
                        <small>
                          {check.provider}{' '}
                          {/* The separator stays with the state, so a wrap never leaves "GitHub Actions ·" alone. */}
                          <span className="check-row-state">
                            ·{' '}
                            <span
                              className={`check-${snapshot && awaitingCheck(snapshot, check) ? 'running' : checkGroup(check)}`}
                            >
                              {snapshot && awaitingCheck(snapshot, check) ? 'Rerun requested' : checkLabel(check)}
                            </span>
                          </span>
                          {snapshot && estimated[member.url] === snapshot && !awaitingCheck(snapshot, check) && (
                            <CheckEstimate check={check} estimate={checkEstimate(check, history[member.url])} />
                          )}
                        </small>
                      </span>
                      <span className="check-duration">
                        {snapshot && awaitingCheck(snapshot, check) ? '' : checkDuration(check)}
                      </span>
                    </button>
                  ))}
                  {snapshot && !checks.length && (
                    <p className="checks-notice">
                      {snapshot.checks.length ? 'No checks match this filter. Choose All checks to see the full list.' : 'No checks reported for this commit.'}
                    </p>
                  )}
                  <PrArtifactRows
                    result={artifacts.values[member.url]}
                    selected={shownArtifact && artifact}
                    onSelect={setArtifact}
                    prompt={member.url === promptUrl}
                  />
                </section>
              );
            })}
          </nav>
        )}
        <div
          ref={detailPane}
          tabIndex={-1}
          role="region"
          hidden={view === 'graph' && !graphDetails}
          className="check-detail"
          aria-label={shownArtifact ? 'Selected artifact' : 'Selected check details'}
          onKeyDown={(event) => {
            if (view === 'graph' && event.key === 'Escape' && !event.defaultPrevented) {
              event.preventDefault();
              event.stopPropagation();
              closeGraphDetails();
            }
          }}
        >
          {view === 'graph' && (
            <div className="workflow-detail-toolbar">
              <Button
                className="workflow-close-detail"
                size="sm"
                variant="ghost"
                aria-label="Close job details"
                title="Close job details (Esc)"
                onClick={closeGraphDetails}
              >
                <X size={16} />
              </Button>
              <div className="workflow-detail-navigation" ref={setDetailNavigation} />
            </div>
          )}
          {shownArtifact && artifactResult?.state === 'ok' ? (
            <PrArtifactDetail
              key={`${artifactResult.url}:${shownArtifact.number}`}
              artifact={shownArtifact}
              result={artifactResult}
              member={subject.members.find((m) => m.url === artifactResult.url)}
            />
          ) : !selected || !displayedCheck ? (
            <div className="checks-empty">
              {hasChecks ? (
                <>
                  <h2>Select a check</h2>
                  <p>Choose a result to inspect its output and annotations.</p>
                </>
              ) : busy ? (
                <LoadingIndicator>Loading checks…</LoadingIndicator>
              ) : (
                <>
                  <h2>{loaded ? 'No checks reported' : 'Checks not loaded'}</h2>
                  <p>Refresh checks to get the latest results from GitHub.</p>
                </>
              )}
            </div>
          ) : (
            <>
              {stale && (
                <div className="checks-update" role="status">
                  <p>Showing results for an earlier commit ({selected.snapshot.headSha.slice(0, 7)}).</p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (latestCheck) setSelected({ snapshot: latest, check: latestCheck });
                      else setSelected(undefined);
                    }}
                  >
                    View latest results
                  </Button>
                </div>
              )}
              <header className="check-detail-header">
                <div>
                  {selectedMember && (
                    <p className="check-source">
                      <a href={selectedMember.url} target="_blank" rel="noopener noreferrer">
                        {selectedMember.repo} #{selectedMember.number}
                      </a>{' '}
                      · {selected.snapshot.headSha.slice(0, 7)}
                      <span>{selectedMember.title}</span>
                    </p>
                  )}
                  <h2>
                    <CheckIcon
                      check={requested ? { ...displayedCheck, status: 'queued', conclusion: null } : displayedCheck}
                    />
                    {selected.check.name}
                    {detailsBusy && detail && (
                      <span className="check-detail-refresh" role="status" title="Refreshing check details">
                        <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
                        <span className="sr-only">Refreshing check details</span>
                      </span>
                    )}
                  </h2>
                  <p>
                    {selected.check.provider} ·{' '}
                    <span className={`check-${requested ? 'running' : checkGroup(displayedCheck)}`}>
                      {requested ? 'Rerun requested' : checkLabel(displayedCheck)}
                    </span>{' '}
                    ·{' '}
                    {selected.check.required === true
                      ? 'Required'
                      : selected.check.required === false
                        ? 'Optional'
                        : 'Not known if required'}
                    {detail?.job && ` · ${requested ? 'Previous attempt' : 'Attempt'} ${detail.job.attempt}`}
                    {!requested &&
                      displayedCheck.status === 'completed' &&
                      checkDuration(displayedCheck) &&
                      ` · ${checkDuration(displayedCheck)}`}
                    {!requested &&
                      !stale &&
                      estimated[selected.snapshot.url]?.headSha === selected.snapshot.headSha && (
                        <CheckEstimate
                          check={displayedCheck}
                          estimate={checkEstimate(displayedCheck, history[selected.snapshot.url])}
                        />
                      )}
                  </p>
                </div>
                {selected.check.url && (
                  <a href={selected.check.url} target="_blank" rel="noopener noreferrer">
                    {checkLinkLabel(selected.check)} <ExternalLink size={13} />
                  </a>
                )}
              </header>
              {requested && (
                <p className="checks-notice" role="status">
                  Waiting for GitHub to report the new attempt. Results below are from the previous attempt (
                  {checkLabel(displayedCheck).toLowerCase()}).
                </p>
              )}
              {selected.check.kind === 'status' ? (
                <p>
                  {selected.check.description ||
                    'This provider has not supplied further details. Open its result to investigate.'}
                </p>
              ) : error && !detail ? (
                <p className="checks-error" role="alert">
                  {error} <button onClick={() => setAttempt((n) => n + 1)}>Retry details</button>
                </p>
              ) : !detail ? (
                <LoadingState compact title="Loading check details…" />
              ) : (
                <>
                  {error && (
                    <p className="checks-error" role="status">
                      Could not update job steps. Showing the last result. {error}
                    </p>
                  )}
                  {detail.warning && <p className="checks-notice">{detail.warning}</p>}
                  {inspecting && selectedMember && detail.job && (
                    <WorkflowEvidence
                      key={detailKey}
                      detail={detail}
                      revision={{
                        url: selected.snapshot.url,
                        headSha: selected.snapshot.headSha,
                        baseSha: selectedMember.baseSha,
                      }}
                      log={log}
                      busy={logBusy}
                      error={logError}
                      load={() => void loadLog()}
                      onSource={onSource}
                    />
                  )}
                  {detail.summary && <Markdown>{detail.summary}</Markdown>}
                  {detail.text && (
                    <details className="check-output">
                      <summary>Full check output</summary>
                      <Markdown>{detail.text}</Markdown>
                    </details>
                  )}
                  {!detail.summary && !detail.text && !detail.annotations.length && !detail.job && (
                    <p className="checks-notice">
                      {selected.check.url && checkLinkLabel(selected.check) !== 'Open on GitHub'
                        ? `This check did not supply further output. Open its result in ${selected.check.provider} for more details.`
                        : 'This check did not supply further output. Open GitHub for more details.'}
                    </p>
                  )}
                  {detail.job && (
                    <>
                      <CheckJobSteps busy={detailsBusy} job={detail.job} onRefresh={() => setAttempt((n) => n + 1)} />
                      <div className="check-rerun-actions">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={
                            stale || rerunning || requested || !detail.job.canRerun || detail.job.status !== 'completed'
                          }
                          onClick={() => void rerun(displayedCheck.conclusion === 'cancelled' ? 'all' : 'failed')}
                        >
                          {displayedCheck.conclusion === 'cancelled'
                            ? 'Re-run cancelled workflow'
                            : 'Re-run failed jobs'}
                        </Button>
                        {displayedCheck.conclusion !== 'cancelled' && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={
                              stale ||
                              rerunning ||
                              requested ||
                              !detail.job.canRerun ||
                              detail.job.status !== 'completed'
                            }
                            onClick={() => void rerun('all')}
                          >
                            Re-run all jobs
                          </Button>
                        )}
                      </div>
                      <p className="checks-notice">
                        Applies to this workflow run.{' '}
                        {!detail.job.canRerun && 'Repository write access is required to rerun jobs.'}
                      </p>
                      {rerunMessage && <p role="status">{rerunMessage}</p>}
                    </>
                  )}
                  {!!detail.annotations.length && (
                    <section className="check-annotations">
                      <h3>Annotations ({detail.annotations.length})</h3>
                      {detail.annotations.map((a, i) => (
                        <article key={i}>
                          <strong>{a.title || a.level}</strong>
                          <button
                            onClick={() =>
                              onSource(selected.snapshot.url, a.path, a.startLine, selected.snapshot.headSha)
                            }
                          >
                            {a.path}:{a.startLine}
                            {a.endLine !== a.startLine ? `–${a.endLine}` : ''}
                          </button>
                          <a
                            href={`${selected.snapshot.url.replace(/\/pull\/\d+$/, '')}/blob/${selected.snapshot.headSha}/${a.path.split('/').map(encodeURIComponent).join('/')}#L${a.startLine}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            Source on GitHub <ExternalLink size={12} />
                          </a>
                          <p>{a.message}</p>
                        </article>
                      ))}
                    </section>
                  )}
                  {detail.job && !inspecting && (
                    <section className="check-logs">
                      <h3>Job log</h3>
                      <Button size="sm" variant="outline" disabled={logBusy} onClick={() => void loadLog()}>
                        {logBusy ? <LoadingIndicator>Loading log…</LoadingIndicator> : log ? 'Reload log' : 'Load log'}
                      </Button>
                      {logError && (
                        <p role="alert" className="checks-error">
                          {logError}
                        </p>
                      )}
                      {log && (
                        <>
                          {log.truncated && (
                            <p className="checks-notice">Showing the first 2 MB. Open GitHub for the complete log.</p>
                          )}
                          <pre tabIndex={0} aria-label="Job log">
                            {log.text || 'No log output.'}
                          </pre>
                        </>
                      )}
                    </section>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

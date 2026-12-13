import { checkGroupIcons } from '../lib/interface-icons';
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from './ui/context-menu';
import { WorkflowViewMenu } from './WorkflowViewMenu';
import { WorkflowSidebar } from './WorkflowSidebar';
import { WorkflowGraphState } from './WorkflowGraphState';
import { WorkflowDetailNavigation } from './WorkflowDetailNavigation';
import { WorkflowExternalChecks } from './WorkflowExternalChecks';
import {
  actionsNeedAttention,
  externalCheckGroups,
  hiddenFailureNotice,
  workflowWarningSummary,
} from '../lib/workflow-external';
import { createPortal } from 'react-dom';
import {
  attentionJobs,
  nextAttentionJob,
  preferredWorkflow,
  prChecksHint,
  workflowSession,
} from '../lib/workflow-navigation';
import { workflowTrace } from '../lib/workflow-trace';
import { readableWorkflowViewport } from '../lib/workflow-viewport';
import { workflowEdgePath } from '../lib/workflow-edge-path';
import { createContext, useContext, useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  useUpdateNodeInternals,
  BaseEdge,
  type EdgeProps,
  Handle,
  Position,
  MarkerType,
  MiniMap,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  CircleAlert,
  Focus,
  Network,
  ArrowRight,
  Circle,
  Clock3,
  Expand,
  ExternalLink,
  LoaderCircle,
  Minus,
  Plus,
  PanelLeft,
  RefreshCw,
  FileText,
} from 'lucide-react';
import type { ReviewSubject } from '../lib/workbench';
import {
  checkDuration,
  checkGroup,
  checkLabel,
  type PrChecks,
  type PrCheck,
  type CheckFilter,
  type CheckDetails,
  checkDetailsKey,
} from '../lib/pr-checks';
import {
  workflowJobSteps,
  workflowVisibleSteps,
  workflowJobCheck,
  workflowJobDetails,
  workflowFailureInsight,
  workflowGrouping,
  type WorkflowGrouping,
  type WorkflowGraph as Graph,
  type WorkflowGraphNode,
  type WorkflowRuns,
  type WorkflowJob,
} from '../lib/workflow-graph';
import { SearchableSelect } from './SearchableSelect';
import { Button } from './ui/button';
import { timeAgo } from '../lib/utils';
import { settledObserver } from '../lib/resize-activity';
import { countRender } from '../lib/render-count';
import { registerSettled } from '../lib/test-settled';
import { useElapsedNow } from '../lib/status-clock';

let rememberedGrouping: WorkflowGrouping | undefined;
const noDetails = {};

/** Jobs outside the view, with status from a check snapshot newer than the graph. */
function currentOutsideJobs(
  item: Pick<WorkflowGraphNode, 'jobs'>,
  snapshot: PrChecks | undefined,
  graph: Pick<Graph, 'checkedAt'> | undefined
) {
  return item.jobs.map((job) => {
    const check = snapshot?.checks.find((c) => c.id === job.checkId);
    return check && snapshot && graph && snapshot.checkedAt > graph.checkedAt
      ? { ...job, status: check.status, conclusion: check.conclusion }
      : job;
  });
}

function outcome(jobs: WorkflowJob[]) {
  if (!jobs.length) return { group: 'unknown', label: 'Not reported', Icon: Circle };
  const counts = { attention: 0, running: 0, passed: 0, skipped: 0 };
  for (const job of jobs)
    counts[
      checkGroup({
        ...job,
        status: job.status === 'completed' ? 'completed' : job.status === 'in_progress' ? 'in_progress' : 'queued',
      })
    ]++;
  if (counts.attention)
    return {
      group: 'attention',
      label:
        jobs.length === 1
          ? checkLabel({ ...jobs[0], status: 'completed' })
          : `${counts.attention} ${counts.attention === 1 ? 'needs' : 'need'} attention`,
      Icon: checkGroupIcons.attention,
    };
  if (counts.running)
    return {
      group: 'running',
      label: jobs.some((j) => j.status === 'in_progress') ? 'Running' : 'Queued',
      Icon: jobs.some((j) => j.status === 'in_progress') ? LoaderCircle : checkGroupIcons.running,
    };
  if (counts.passed)
    return {
      group: 'passed',
      label: jobs.length === 1 ? 'Passed' : `${counts.passed} passed`,
      Icon: checkGroupIcons.passed,
    };
  return {
    group: 'skipped',
    label: jobs.length === 1 ? checkLabel({ ...jobs[0], status: 'completed' }) : `${counts.skipped} skipped / neutral`,
    Icon: checkGroupIcons.skipped,
  };
}
type JobNode = Node<
  {
    item: WorkflowGraphNode;
    tracing: boolean;
    dim: boolean;
    emphasized: boolean;
    selected: boolean;
    detail?: CheckDetails;
    canRerun: boolean;
    onRerun: (mode: 'all' | 'failed') => void;
    url?: string;
    prerequisite?: string;
    outsidePrerequisite?: string;
    onRevealPrerequisite: () => void;
    onOpen: () => void;
    onExpand: () => void;
    onToggleAnnotations: () => void;
    onToggleSteps: () => void;
    onFocusDependencies: () => void;
    onHighlight: (active: boolean, input: 'pointer' | 'focus') => void;
  },
  'job'
>;
function JobCard({ id, data }: NodeProps<JobNode>) {
  countRender('WorkflowJobCard');
  const { item } = data;
  const updateNodeInternals = useUpdateNodeInternals();
  const portSignature = item.ports?.map((port) => `${port.id}:${port.x}:${port.y}`).join('|');
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, portSignature, updateNodeInternals]);
  const { group, label, Icon } = outcome(item.jobs);
  const insight =
    !data.tracing && item.jobs.length === 1 ? workflowFailureInsight(item.jobs[0], data.detail) : undefined;
  const annotationText = useRef<HTMLDivElement>(null);
  const [annotationOverflow, setAnnotationOverflow] = useState(false);
  useEffect(() => {
    const text = annotationText.current;
    if (!text) return;
    const measure = () => setAnnotationOverflow(text.scrollHeight > text.clientHeight + 1);
    // The expand button takes space away from the text being observed. Commit its
    // visibility outside resize delivery so the new text height gets its own pass.
    let frame = 0;
    const observer = settledObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(text);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [insight?.annotation?.message, insight?.annotation?.title, item.annotationsExpanded]);
  const job = item.jobs.length === 1 && !item.stage && !item.collapsed ? item.jobs[0] : undefined;
  const steps = job && !data.tracing ? workflowJobSteps(job) : [];
  const visibleSteps = job && !data.tracing ? workflowVisibleSteps(job, item.stepsExpanded) : [];
  const active = item.jobs.flatMap((job) => job.steps).find((step) => step.status === 'in_progress');
  const stageCounts = item.stage
    ? [
        [item.jobs.filter((j) => j.status !== 'completed').length, 'active'],
        [item.jobs.filter((j) => j.status === 'completed' && j.conclusion === 'success').length, 'passed'],
        [
          item.jobs.filter(
            (j) => j.status === 'completed' && (j.conclusion === 'skipped' || j.conclusion === 'neutral')
          ).length,
          'skipped / neutral',
        ],
        [item.stage.unreported, 'not reported'],
      ]
        .filter(([count]) => Number(count) > 0)
        .map(([count, text]) => `${count} ${text}`)
        .join(' · ')
    : undefined;
  const secondary =
    data.tracing && job && group === 'attention'
      ? (workflowFailureInsight(job, data.detail)?.step ?? data.detail?.annotations.at(0)?.title)
      : item.stage
        ? stageCounts && stageCounts !== label
          ? stageCounts
          : 'Expand to inspect jobs'
        : item.unmapped
          ? 'Dependency mapping unavailable'
          : data.prerequisite
            ? `Prerequisite failed: ${data.prerequisite}`
            : item.jobs.length > 1
              ? `${item.jobs.length} jobs${item.jobs.some((j) => j.status !== 'completed') ? ` · ${item.jobs.filter((j) => j.status !== 'completed').length} running or queued` : ''}`
              : active
                ? active.name
                : item.group !== item.name
                  ? item.group
                  : undefined;
  const card = (
    <div
      className="workflow-job"
      style={{ height: item.height }}
      data-tracing={data.tracing || undefined}
      data-failure-context={!!insight || undefined}
      data-has-steps={!!steps.length || undefined}
      data-annotations-expanded={item.annotationsExpanded || undefined}
      data-stage={!!item.stage || undefined}
      data-collapsed={item.collapsed || undefined}
      data-dim={data.dim || undefined}
      data-emphasized={data.emphasized || undefined}
      data-selected={data.selected || undefined}
      data-outcome={group}
      onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          event.stopPropagation();
          const bounds = event.currentTarget.getBoundingClientRect();
          event.currentTarget.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, clientX: bounds.left + 20, clientY: bounds.top + 20 })
          );
        }
      }}
      onMouseEnter={() => data.onHighlight(true, 'pointer')}
      onMouseLeave={() => data.onHighlight(false, 'pointer')}
      onFocus={() => data.onHighlight(true, 'focus')}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) data.onHighlight(false, 'focus');
      }}
    >
      {item.ports?.map((port) => (
        <Handle
          key={port.id}
          id={port.id}
          type={port.type}
          position={
            port.x === 0
              ? Position.Left
              : port.x === 244
                ? Position.Right
                : port.type === 'source'
                  ? Position.Bottom
                  : Position.Top
          }
          style={port.x === 0 || port.x === 244 ? { top: port.y } : { left: port.x }}
          isConnectable={false}
        />
      ))}
      <button
        className="workflow-job-open nodrag"
        onClick={data.onOpen}
        disabled={!item.jobs.length && !item.expandable && !item.collapsed}
        aria-label={item.collapsed ? `${item.name}: Show ${item.collapsed} jobs` : `${item.name}: ${label}`}
        title={
          item.collapsed
            ? `${item.unmapped ? 'Dependency mapping unavailable\n' : ''}${item.jobs.map((job) => job.name).join('\n')}\nClick to show ${item.collapsed} jobs`
            : item.stage
              ? item.stage.names.join('\n')
              : item.name
        }
      >
        <span className="workflow-job-name">
          {item.collapsed && (group === 'attention' || group === 'running') ? `${label} · Show jobs` : item.name}
        </span>
        {item.collapsed && <Plus size={14} aria-hidden="true" />}
        {!item.collapsed && (
          <span className={`workflow-job-state check-${group}`}>
            <Icon size={15} className={label === 'Running' ? 'animate-spin' : undefined} />
            <span>{label}</span>
            <span className="workflow-job-duration">
              {item.jobs.length === 1 && <ElapsedDuration value={item.jobs[0]} />}
            </span>
          </span>
        )}
        {!item.collapsed && secondary && !data.outsidePrerequisite && (
          <span className="workflow-job-context" title={secondary}>
            {secondary}
          </span>
        )}
      </button>
      {job && steps.length > 0 && (
        <div className="workflow-job-steps nodrag nowheel">
          <div className="workflow-steps-heading">
            Steps{' '}
            <span>
              {steps.filter((step) => step.status === 'completed').length}/{steps.length} complete
            </span>
          </div>
          <ol aria-label={`${item.name} steps`}>
            {visibleSteps.map((step) => (
              <WorkflowStep key={step.number} job={job} step={step} />
            ))}
          </ol>
          {steps.length > 3 && (
            <button
              type="button"
              className="workflow-steps-toggle"
              aria-expanded={!!item.stepsExpanded}
              onClick={data.onToggleSteps}
            >
              {item.stepsExpanded ? 'Show fewer steps' : `Show all ${steps.length} steps`}
              {item.stepsExpanded ? <Minus size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
            </button>
          )}
        </div>
      )}
      {insight && (insight.annotation || insight.step) && (
        <div className="workflow-failure-context nodrag nowheel">
          {insight.step && (
            <strong className="workflow-failed-step" title={insight.step}>
              Step: {insight.step}
            </strong>
          )}
          {insight.annotation?.path && (
            <span className="workflow-failure-location" title={insight.annotation.path}>
              {insight.annotation.path}:{insight.annotation.startLine}
            </span>
          )}
          <div
            className="workflow-annotation-content"
            ref={annotationText}
            tabIndex={item.annotationsExpanded ? 0 : undefined}
            aria-label="Failure annotations"
          >
            {(item.annotationsExpanded ? insight.annotations : insight.annotations.slice(0, 1)).map(
              (annotation, index) => (
                <div className="workflow-inline-annotation" key={index}>
                  {annotation.title &&
                    !['failure', 'error'].includes(annotation.title.toLowerCase()) &&
                    annotation.title !== annotation.message && <strong>{annotation.title}</strong>}
                  <p>{annotation.message || annotation.title}</p>
                </div>
              )
            )}
          </div>
          {(item.annotationsExpanded || annotationOverflow || insight.count > 1) && (
            <button
              type="button"
              className="workflow-annotation-toggle"
              aria-expanded={!!item.annotationsExpanded}
              onClick={data.onToggleAnnotations}
            >
              {item.annotationsExpanded
                ? 'Show less'
                : insight.count > 1
                  ? `Show all ${insight.count} annotations`
                  : 'Show full annotation'}
              {item.annotationsExpanded ? <Minus size={12} /> : <Plus size={12} />}
            </button>
          )}
        </div>
      )}
      {data.outsidePrerequisite && (
        <button
          className="workflow-outside-prerequisite nodrag"
          onClick={data.onRevealPrerequisite}
          title={`Failed prerequisite outside this view: ${data.outsidePrerequisite}. Reveal in workflow.`}
          aria-label={`Reveal failed prerequisite outside this view: ${data.outsidePrerequisite}`}
        >
          Failed outside view: {data.outsidePrerequisite}
        </button>
      )}
      {!item.collapsed && (
        <button
          className="workflow-focus nodrag"
          onClick={data.onFocusDependencies}
          aria-label={`Show dependencies for ${item.name}`}
          title="Show this job, its prerequisites, and dependants"
        >
          <Network size={14} />
        </button>
      )}
      {item.expandable && (
        <button
          className="workflow-expand nodrag"
          onClick={data.onExpand}
          aria-label={`Expand ${item.name}`}
          title={`Expand ${item.name}`}
        >
          <Plus size={14} />
        </button>
      )}
    </div>
  );
  return (
    <ContextMenu>
      <ContextMenuTrigger render={card} />
      <ContextMenuContent onKeyDown={(event) => event.stopPropagation()} aria-label={`Actions for ${item.name}`}>
        <ContextMenuItem
          className="entry-menu-item"
          onClick={data.onOpen}
          disabled={!item.jobs.length && !item.expandable && !item.collapsed}
        >
          <FileText size={15} />
          {item.expandable ? 'Expand jobs' : item.collapsed ? 'Show jobs' : 'View job details'}
        </ContextMenuItem>
        {!item.collapsed && (
          <ContextMenuItem className="entry-menu-item" onClick={data.onFocusDependencies}>
            <Network size={15} />
            Show dependencies
          </ContextMenuItem>
        )}
        {data.url && (
          <ContextMenuItem
            className="entry-menu-item"
            render={<a href={data.url} target="_blank" rel="noopener noreferrer" />}
          >
            <ExternalLink size={15} />
            Open on GitHub
          </ContextMenuItem>
        )}
        {item.jobs.length === 1 && (
          <>
            <ContextMenuSeparator className="entry-menu-separator" />
            <ContextMenuItem
              className="entry-menu-item"
              disabled={!data.canRerun}
              onClick={() => data.onRerun('failed')}
            >
              <RefreshCw size={15} />
              Re-run failed jobs in workflow
            </ContextMenuItem>
            <ContextMenuItem className="entry-menu-item" disabled={!data.canRerun} onClick={() => data.onRerun('all')}>
              <RefreshCw size={15} />
              Re-run entire workflow
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
/** Whether the graph is in the active tab. Durations in a kept, hidden Checks tab do not tick. */
const ClockActive = createContext(true);
/** A job's elapsed time. While the job runs, only this label re-renders each second, not the card or graph. */
function ElapsedDuration({ value }: { value: Parameters<typeof checkDuration>[0] }) {
  countRender('WorkflowDuration');
  const active = useContext(ClockActive);
  const now = useElapsedNow(active && value.status === 'in_progress');
  return checkDuration(value, now);
}
function WorkflowStep({ job, step }: { job: WorkflowJob; step: WorkflowJob['steps'][number] }) {
  countRender('WorkflowStep');
  const active = useContext(ClockActive);
  const now = useElapsedNow(active && step.status === 'in_progress');
  const state = outcome([{ ...job, status: step.status, conclusion: step.conclusion }]);
  const duration = checkDuration(step, now);
  return (
    <li
      className={`check-${state.group}`}
      title={`${step.number}. ${step.name} — ${state.label}${duration ? ` · ${duration}` : ''}`}
    >
      <state.Icon size={13} className={step.status === 'in_progress' ? 'animate-spin' : undefined} aria-hidden="true" />
      <span className="sr-only">{state.label}: </span>
      <span className="workflow-step-name">{step.name}</span>
      <span className="workflow-step-duration">{duration}</span>
    </li>
  );
}
const nodeTypes = { job: JobCard };
function RoutedEdge({ id, data, markerEnd, style }: EdgeProps) {
  const points = data?.points as { x: number; y: number }[] | undefined;
  return points?.length ? (
    <BaseEdge id={id} path={workflowEdgePath(points)} markerEnd={markerEnd} style={style} />
  ) : null;
}
const edgeTypes = { routed: RoutedEdge };

export function WorkflowGraphView({
  subject,
  values,
  detailCache = noDetails,
  filter,
  refreshNonce,
  selectedId,
  onSelect,
  onContextChange,
  onFilterChange,
  active = true,
  stateKey,
  detailHost,
  detailOverlay,
  toolbarHost,
  onRevealContext,
}: {
  subject: ReviewSubject;
  detailCache?: Partial<Record<string, { value: CheckDetails; receivedAt: number }>>;
  active?: boolean;
  stateKey: string;
  detailHost?: HTMLElement | null;
  detailOverlay: boolean;
  toolbarHost?: HTMLElement | null;
  onRevealContext: () => void;
  onFilterChange: (value: CheckFilter) => void;
  values: Partial<Record<string, PrChecks>>;
  filter: CheckFilter;
  refreshNonce: number;
  selectedId?: string;
  onSelect: (snapshot: PrChecks, check: PrCheck) => void;
  onContextChange: () => void;
}) {
  countRender('WorkflowGraphView');
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const highlight = hovered ?? focused;
  const session = useMemo(() => workflowSession(stateKey), [stateKey]);
  const sidebarId = useId();
  const workflowToggle = useRef<HTMLButtonElement>(null);
  const [workflowsOpen, setWorkflowsOpen] = useState(session.workflowsOpen);
  const [sidebarFocus, setSidebarFocus] = useState(0);
  const [compactSidebar, setCompactSidebar] = useState(() => window.matchMedia('(max-width:1000px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width:1000px)');
    const change = () => setCompactSidebar(media.matches);
    // A kept Checks tab misses resizes while hidden; apply the current width when shown.
    change();
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  const closeWorkflows = () => {
    setWorkflowsOpen(false);
    workflowToggle.current?.focus();
  };
  const [jobCounts, setJobCounts] = useState<Record<string, number>>({});
  const [memberUrl, setMemberUrl] = useState(
    session.memberUrl ??
      subject.members.find((m) => values[m.url]?.checks.some((c) => checkGroup(c) === 'attention'))?.url ??
      subject.members.at(0)?.url ??
      ''
  );
  const member = subject.members.find((m) => m.url === memberUrl) ?? subject.members.at(0);
  const snapshot = member && values[member.url];
  const sha = snapshot?.headSha ?? member?.headSha;
  const scope = `${member?.url}@${sha}`;
  const [runsState, setRuns] = useState<{ scope: string; value: WorkflowRuns }>();
  const [runId, setRunId] = useState<number | undefined>(session.runId);
  const runs = runsState?.scope === scope ? runsState.value : undefined;
  const latestRuns = useRef(runs);
  latestRuns.current = runs;
  const run = runs?.runs.find((r) => r.id === runId) ?? runs?.runs[0];
  // Checks the Actions graph cannot draw still count toward the Checks tab, so Graph lists them too.
  const externalGroups = useMemo(() => externalCheckGroups(snapshot, runs?.runs), [snapshot, runs]);
  const [externalId, setExternalId] = useState<string | undefined>(session.externalId);
  const external =
    externalGroups.find((group) => group.id === externalId) ??
    (runs && !runs.runs.length ? externalGroups.at(0) : undefined);
  const sidebarCount = (runs?.runs.length ?? 0) + externalGroups.length;
  // Without a saved choice, open a failing provider when GitHub Actions has nothing to fix.
  const chosen = useRef(session.runId !== undefined || session.externalId !== undefined);
  useEffect(() => {
    if (chosen.current || !runs || !snapshot) return;
    chosen.current = true;
    const failing = externalGroups.find((group) => group.outcome === 'attention');
    if (failing && !actionsNeedAttention(snapshot, runs.runs)) setExternalId(failing.id);
  }, [runs, snapshot, externalGroups]);
  const chooseExternal = (id: string) => {
    chosen.current = true;
    switchGeneration.current++;
    setPendingWorkflow(undefined);
    if (id !== external?.id) onContextChange();
    setExternalId(id);
    if (compactSidebar) closeWorkflows();
  };
  const sidebarOpen = !detailHost && (workflowsOpen ?? (!!runs && sidebarCount > 1 && !compactSidebar));
  const switchGeneration = useRef(0);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [pendingWorkflow, setPendingWorkflow] = useState<number>();
  const preparedGraphs = useRef(new Map<string, Graph>());
  const preparedKey = (id: number, attempt: number) =>
    JSON.stringify([scope, id, attempt, grouping, showSkipped, showCompleted]);
  const chooseWorkflow = (id: number) => {
    const generation = ++switchGeneration.current;
    chosen.current = true;
    setPendingWorkflow(undefined);
    if (id === run?.id) {
      if (external) onContextChange();
      setExternalId(undefined);
      if (compactSidebar) closeWorkflows();
      return;
    }
    const next = runs?.runs.find((value) => value.id === id);
    if (!next || !member || !sha) return;
    const input = {
      url: member.url,
      headSha: sha,
      runId: id,
      expanded: [],
      expandedAnnotations: [],
      expandedSteps: [],
      grouping,
      showSkipped,
      showCompleted,
    };
    const commit = (value: Graph) => {
      if (switchGeneration.current !== generation || currentScope.current !== scope) return;
      if (value.run.attempt < (latestRuns.current?.runs.find((r) => r.id === id)?.attempt ?? 0)) {
        setPendingWorkflow(undefined);
        setGraphError('This workflow has a newer attempt. Select it again to open the latest results.');
        return;
      }
      const key = `${scope}:${value.run.id}:${value.run.attempt}`;
      // Reject an old workflow's response even before React commits the selection change.
      latestView.current = {
        graphKey: key,
        viewKey: JSON.stringify([[], [], '', showSkipped, showCompleted, undefined, grouping]),
        input: { ...input, focusNodeId: undefined },
      };
      // React Flow debounces move-end events; capture the outgoing viewport now.
      if (flow && graph) rememberViewport(viewportKey, flow.getViewport());
      onContextChange();
      setRuns((current) =>
        current?.scope === scope
          ? {
              ...current,
              value: { ...current.value, runs: current.value.runs.map((r) => (r.id === id ? value.run : r)) },
            }
          : current
      );
      setRunId(id);
      setExternalId(undefined);
      setExpanded([]);
      setExpandedAnnotations([]);
      setExpandedSteps([]);
      setFocusNodeId(undefined);
      setNavigationNodeId(undefined);
      setGraph({ key, value });
      setGraphError('');
      setPendingWorkflow(undefined);
      if (compactSidebar) closeWorkflows();
    };
    const memory = preparedGraphs.current.get(preparedKey(id, next.attempt));
    if (memory) {
      commit(memory);
      return;
    }
    setPendingWorkflow(id);
    void (async () => {
      const saved = await window.electronAPI.getWorkflowGraph(input, { cachedOnly: true });
      if (switchGeneration.current !== generation || currentScope.current !== scope) return;
      const value =
        saved && saved.run.attempt >= next.attempt ? saved : await window.electronAPI.getWorkflowGraph(input);
      if (!value) throw Error('Workflow data is unavailable. Try selecting it again.');
      commit(value);
    })().catch((error: unknown) => {
      if (switchGeneration.current === generation && currentScope.current === scope) {
        setPendingWorkflow(undefined);
        setGraphError(`Could not open ${next.name}. ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  };
  const [expanded, setExpanded] = useState<string[]>(session.expanded);
  const [expandedSteps, setExpandedSteps] = useState<string[]>(session.expandedSteps ?? []);
  const [expandedAnnotations, setExpandedAnnotations] = useState<string[]>(session.expandedAnnotations ?? []);
  const [grouping, setGrouping] = useState<WorkflowGrouping>(rememberedGrouping ?? 'adaptive');
  const [groupingReady, setGroupingReady] = useState(rememberedGrouping !== undefined);
  const [preferenceError, setPreferenceError] = useState('');
  const preferenceWrites = useRef(Promise.resolve());
  const preferenceEdited = useRef(false);
  useEffect(() => {
    if (rememberedGrouping !== undefined) return;
    let live = true;
    void window.electronAPI
      .loadPreferences()
      .then((prefs) => {
        if (!live || preferenceEdited.current) return;
        rememberedGrouping = workflowGrouping(prefs.workflowGrouping);
        setGrouping(rememberedGrouping);
      })
      .catch(() => {})
      .finally(() => {
        if (live) setGroupingReady(true);
      });
    return () => {
      live = false;
    };
  }, []);
  function chooseGrouping(value: string) {
    const next = workflowGrouping(value);
    preferenceEdited.current = true;
    rememberedGrouping = next;
    setGrouping(next);
    setFocusNodeId(undefined);
    setPreferenceError('');
    preferenceWrites.current = preferenceWrites.current
      .catch(() => {})
      .then(async () => {
        const prefs = await window.electronAPI.loadPreferences();
        await window.electronAPI.savePreferences({ ...prefs, workflowGrouping: next });
      })
      .catch(() => setPreferenceError('Could not save grouping. Your choice is kept for this session.'));
  }
  const [showSkipped, setShowSkipped] = useState(session.showSkipped);
  const [showCompleted, setShowCompleted] = useState(session.showCompleted);
  useEffect(() => {
    switchGeneration.current++;
    setPendingWorkflow(undefined);
    return () => {
      switchGeneration.current++;
    };
  }, [scope, active, grouping, showSkipped, showCompleted]);

  const [focusNodeId, setFocusNodeId] = useState<string | undefined>(session.focusNodeId);
  const [navigationNodeId, setNavigationNodeId] = useState<string>();
  useEffect(() => {
    Object.assign(session, {
      memberUrl,
      runId,
      externalId,
      expanded,
      showSkipped,
      showCompleted,
      focusNodeId,
      workflowsOpen,
      expandedAnnotations,
      expandedSteps,
    });
  }, [
    session,
    memberUrl,
    runId,
    externalId,
    expanded,
    showSkipped,
    showCompleted,
    focusNodeId,
    workflowsOpen,
    expandedAnnotations,
    expandedSteps,
  ]);
  const [graphState, setGraph] = useState<{ key: string; value: Graph }>();
  const [runError, setRunError] = useState('');
  const [graphError, setGraphError] = useState('');
  const error = runError || graphError;
  const [loadingRuns, setLoadingRuns] = useState(false);
  // For the browser checks: graph and run reads not answered yet, and a live answer whose render has not committed.
  const graphAnswers = useRef({ waiting: 0, rendering: false });
  useLayoutEffect(() => {
    graphAnswers.current.rendering = false;
  });
  const [loadingGraph, setLoadingGraph] = useState(false);
  const [retry, setRetry] = useState(0);
  const requests = useRef({ runs: refreshNonce, graph: refreshNonce, retry: 0, graphRetry: 0 });
  const graphKey = `${scope}:${run?.id}:${run?.attempt}`;
  const projection = graphState?.key === graphKey ? graphState.value : undefined;
  const graph = useMemo(() => projection && workflowTrace(projection), [projection]);
  const previousGraphKey = useRef(graphKey);
  useEffect(() => {
    if (previousGraphKey.current !== graphKey && previousGraphKey.current.split(':').at(-1) !== 'undefined')
      setFocusNodeId(undefined);
    setNavigationNodeId(undefined);
    previousGraphKey.current = graphKey;
  }, [graphKey]);
  useEffect(() => {
    setHovered(undefined);
    setFocused(undefined);
  }, [graphKey, showSkipped, showCompleted]);
  const expansions = expanded.join('|');
  const observedAt = snapshot?.checkedAt;
  useEffect(() => {
    if (!active || !member || !sha) return;
    let live = true;
    const target = { url: member.url, headSha: sha };
    const force = requests.current.runs !== refreshNonce || requests.current.retry !== retry;
    requests.current.runs = refreshNonce;
    requests.current.retry = retry;
    setLoadingRuns(true);
    setRunError('');
    const apply = (value?: WorkflowRuns) => {
      if (live && value) {
        setRuns({ scope, value });
        setRunId((current) => (value.runs.some((r) => r.id === current) ? current : preferredWorkflow(value.runs)?.id));
      }
    };
    graphAnswers.current.waiting++;
    void (async () => {
      const saved = await window.electronAPI.getWorkflowRuns(target, { cachedOnly: true });
      apply(saved);
      apply(await window.electronAPI.getWorkflowRuns(target, { force, background: !force && !!saved }));
    })()
      .catch((e: unknown) => {
        if (live) setRunError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        graphAnswers.current.waiting--;
        if (live) {
          // Loading was on, so this always renders; the commit clears the mark.
          graphAnswers.current.rendering = true;
          setLoadingRuns(false);
        }
      });
    return () => {
      live = false;
    };
  }, [scope, observedAt, refreshNonce, retry, active]);
  const viewKey = JSON.stringify([
    expandedAnnotations,
    expandedSteps,
    expansions,
    showSkipped,
    showCompleted,
    focusNodeId,
    grouping,
  ]);
  const requestedView = {
    graphKey,
    viewKey,
    input: {
      url: member?.url ?? '',
      headSha: sha ?? '',
      runId: run?.id ?? 0,
      expanded,
      expandedAnnotations,
      expandedSteps,
      grouping,
      showSkipped,
      showCompleted,
      focusNodeId,
    },
  };
  const latestView = useRef(requestedView);
  latestView.current = requestedView;
  const applyGraph = (value: Graph | undefined, request: typeof requestedView) => {
    if (
      !value ||
      !run ||
      value.run.attempt < run.attempt ||
      request.graphKey !== latestView.current.graphKey ||
      request.viewKey !== latestView.current.viewKey
    )
      return;
    if (value.run.attempt > run.attempt)
      setRuns((current) =>
        current?.scope === scope
          ? {
              ...current,
              value: { ...current.value, runs: current.value.runs.map((r) => (r.id === value.run.id ? value.run : r)) },
            }
          : current
      );
    const key = `${scope}:${value.run.id}:${value.run.attempt}`;
    if (value.run.jobCount !== undefined) {
      const count = value.run.jobCount;
      setJobCounts((current) => (current[key] === count ? current : { ...current, [key]: count }));
    }
    if (
      !request.input.expanded.length &&
      !request.input.expandedAnnotations.length &&
      !request.input.expandedSteps.length &&
      !request.input.focusNodeId
    ) {
      const cacheKey = preparedKey(value.run.id, value.run.attempt);
      preparedGraphs.current.delete(cacheKey);
      preparedGraphs.current.set(cacheKey, value);
      while (preparedGraphs.current.size > 12)
        preparedGraphs.current.delete(preparedGraphs.current.keys().next().value as string);
    }
    setGraph((current) => {
      if (current?.key === key && current.value.checkedAt > value.checkedAt) return current;
      // A new graph renders; the commit clears the mark (for the browser checks).
      graphAnswers.current.rendering = true;
      return { key, value };
    });
  };
  // Network refresh follows check freshness and explicit refresh, never canvas navigation.
  useEffect(() => {
    if (!active || !member || !sha || !run || !groupingReady) return;
    const lifecycle = new AbortController();
    const isLive = () => !lifecycle.signal.aborted;
    const request = latestView.current;
    const force = requests.current.graph !== refreshNonce || requests.current.graphRetry !== retry;
    requests.current.graphRetry = retry;
    requests.current.graph = refreshNonce;
    setLoadingGraph(true);
    setGraphError('');
    graphAnswers.current.waiting++;
    void (async () => {
      const saved = await window.electronAPI.getWorkflowGraph(request.input, { cachedOnly: true });
      if (isLive()) applyGraph(saved, request);
      const fresh = await window.electronAPI.getWorkflowGraph(request.input, { force, background: !force && !!saved });
      if (!isLive()) return;
      const current = latestView.current;
      if (request.viewKey === current.viewKey) applyGraph(fresh, request);
      else {
        // Navigation during refresh must get the fresh results in the currently requested view.
        const projected = await window.electronAPI.getWorkflowGraph(current.input, { cachedOnly: true });
        if (isLive()) applyGraph(projected, current);
      }
    })()
      .catch((e: unknown) => {
        if (isLive()) setGraphError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        graphAnswers.current.waiting--;
        if (isLive()) {
          // Loading was on, so this always renders; the commit clears the mark.
          graphAnswers.current.rendering = true;
          setLoadingGraph(false);
        }
      });
    return () => {
      lifecycle.abort();
    };
  }, [graphKey, runs?.checkedAt, refreshNonce, retry, groupingReady, active]);
  const previousProjection = useRef(requestedView);
  useEffect(() => {
    const previous = previousProjection.current;
    const request = latestView.current;
    previousProjection.current = request;
    if (!active || previous.graphKey !== request.graphKey || previous.viewKey === request.viewKey || !run) return;
    let live = true;
    setGraphError('');
    graphAnswers.current.waiting++;
    void window.electronAPI
      .getWorkflowGraph(request.input, { cachedOnly: true })
      .then((value) => {
        if (!live) return;
        if (value) applyGraph(value, request);
        else setGraphError('Saved workflow data is unavailable. Retry workflow to load it again.');
      })
      .catch((e: unknown) => {
        if (live) setGraphError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        graphAnswers.current.waiting--;
      });
    return () => {
      live = false;
    };
  }, [graphKey, viewKey, active]);
  const canvas = useRef<HTMLDivElement>(null);
  const [canvasSize, setCanvasSize] = useState('');
  /** The canvas size the ResizeObserver last reported, for the browser checks: canvasSize once it has rendered. */
  const observedSize = useRef('');
  /** The size the graph fits in (canvasBounds: the canvas less an overlaid check detail), so the fit follows it too. */
  const [fitSize, setFitSize] = useState('');
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    // The graph re-fits to the canvas once a window resize settles, not on every step of the drag.
    // State changes wait for the next frame, outside the observer's delivery: a render they start can resize an observed
    // element, and inside the delivery that is a ResizeObserver loop error. Unchanged sizes change nothing.
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const size = observedSize.current;
        if (size) setCanvasSize((previous) => (previous === size ? previous : size));
        const bounds = canvasBounds();
        const fit = bounds ? `${bounds.width}x${bounds.height}` : '';
        if (fit) setFitSize((previous) => (previous === fit ? previous : fit));
      });
    };
    const observer = settledObserver((entries) => {
      const entry = entries.find((item) => item.target === element);
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0)
        observedSize.current = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
      update();
    });
    observer.observe(element);
    // The check detail can overlay the canvas. Its width follows the panes (min(460px, 100%)), not its content, so the
    // panes are observed rather than the detail: the detail's box changes with React Flow's own render in the same frame,
    // and observing it was a ResizeObserver loop error. It opens and closes by a class on the panes and its `hidden`.
    const panes = element.closest('.checks-panes');
    if (panes) observer.observe(panes);
    const toggles = new MutationObserver(update);
    if (panes) toggles.observe(panes, { attributes: true, attributeFilter: ['class'] });
    const detail = panes?.querySelector('.check-detail');
    if (detail) toggles.observe(detail, { attributes: true, attributeFilter: ['hidden'] });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      toggles.disconnect();
    };
  }, []);
  const [mountedFlow, setMountedFlow] = useState<{ tracing: boolean; instance: ReactFlowInstance<JobNode> }>();
  const flow = mountedFlow?.tracing === !!graph?.focus ? mountedFlow.instance : undefined;
  const selectedNode = graph?.nodes.find((node) => selectedId && node.jobs.some((job) => job.checkId === selectedId));
  const initialAnchor = useRef<{ key: string; id?: string } | undefined>(undefined);
  if (graph && initialAnchor.current?.key !== graphKey)
    initialAnchor.current = {
      key: graphKey,
      id:
        attentionJobs(graph.nodes)[0]?.node.id ??
        graph.nodes.find((n) => n.jobs.some((j) => j.status !== 'completed'))?.id,
    };
  const anchorId =
    (graph?.nodes.some((n) => n.id === navigationNodeId) ? navigationNodeId : undefined) ??
    selectedNode?.id ??
    (graph?.focus ? undefined : initialAnchor.current?.id);
  const anchor = graph?.nodes.find((n) => n.id === anchorId);
  const viewportGraph = graph && anchor ? { ...graph, focus: { id: anchor.id, name: anchor.name } } : graph;
  const topology = graph?.nodes.map((n) => `${n.id}:${n.x}:${n.y}`).join('|');
  const viewportKey = `${graphKey}:${topology}:${graph?.focus?.id ?? ''}`;
  const currentViewport = useRef({ session, key: viewportKey });
  currentViewport.current = { session, key: viewportKey };
  const rememberViewport = (key: string, viewport: { x: number; y: number; zoom: number }) => {
    const target = currentViewport.current.session;
    target.viewport = viewport;
    target.viewportKey = key;
    target.viewports = Object.fromEntries(
      [
        ...Object.entries(target.viewports ?? {}).filter(([savedKey]) => savedKey !== key),
        [key, viewport] as const,
      ].slice(-16)
    );
  };
  const fitted = useRef('');
  /** The canvas size the last fit used, as its key spells it. */
  const fittedBounds = useRef('');
  const fittedGraph = useRef('');
  const beforeTrace = useRef<{ key: string; viewport: ReturnType<ReactFlowInstance['getViewport']> } | undefined>(
    undefined
  );
  const canvasBounds = () => {
    const bounds = canvas.current?.getBoundingClientRect();
    const detail = canvas.current?.closest('.checks-panes')?.querySelector<HTMLElement>('.check-detail:not([hidden])');
    if (!bounds) return;
    const overlay = detail && getComputedStyle(detail).position === 'absolute';
    const width =
      overlay && detail.getBoundingClientRect().width < bounds.width
        ? Math.max(268, bounds.width - detail.getBoundingClientRect().width)
        : bounds.width;
    return { width, height: bounds.height };
  };
  useLayoutEffect(() => {
    if (!active || !flow || !graph || !topology) return;
    const bounds = canvasBounds();
    if (!bounds?.width || !bounds.height) return;
    // ResizeObserver state can still describe the previous workflow's toolbar.
    // Use the measured bounds so its later notification cannot fit a second time.
    const key = `${viewportKey}:${bounds.width}x${bounds.height}:${anchorId ?? ''}`;
    if (fitted.current === key) return;
    const returning =
      !graph.focus && !focusNodeId && beforeTrace.current?.key === viewportKey && !navigationNodeId
        ? beforeTrace.current.viewport
        : undefined;
    if (!graph.focus && !focusNodeId) beforeTrace.current = undefined;
    const restore =
      returning ||
      (fittedGraph.current !== graphKey &&
        (session.viewports?.[viewportKey] ?? (session.viewportKey === viewportKey ? session.viewport : undefined)));
    fitted.current = key;
    fittedBounds.current = `${bounds.width}x${bounds.height}`;
    fittedGraph.current = graphKey;
    void flow.setViewport(restore || readableWorkflowViewport(viewportGraph ?? graph, bounds.width, bounds.height));
  }, [flow, topology, graphKey, canvasSize, fitSize, anchorId, graph?.focus?.id, active]);
  // For the browser checks (lib/test-settled.ts): the viewport is placed for this graph at the canvas's current size,
  // React Flow draws that viewport, and every node is measured.
  const placed = useRef<() => true | string>(() => true);
  placed.current = () => {
    const element = canvas.current;
    if (!active || !element?.isConnected || !element.checkVisibility()) return true;
    const answers = graphAnswers.current;
    if (answers.waiting) return `${answers.waiting} graph answers are on their way`;
    if (answers.rendering) return 'a graph answer is not rendered yet';
    if (!flow || !graph || !topology) return 'the graph is not laid out yet';
    // A size the ResizeObserver reported that has not rendered yet.
    if (canvasSize !== observedSize.current)
      return `the canvas is ${observedSize.current}, the graph was laid out for ${canvasSize || 'no size'}`;
    const bounds = canvasBounds();
    const live = bounds ? `${bounds.width}x${bounds.height}` : '';
    if (live !== fittedBounds.current) return `the graph fits ${live || 'no size'}, the last fit used ${fittedBounds.current || 'none'}`;
    const key = `${viewportKey}:${fittedBounds.current}:${anchorId ?? ''}`;
    if (fitted.current !== key) return `the viewport is placed for ${fitted.current || 'nothing'}, not ${key}`;
    const { x, y, zoom } = flow.getViewport();
    const shown = element.querySelector<HTMLElement>('.react-flow__viewport')?.style.transform ?? '';
    const [sx, sy, sz] = (/translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)\s*scale\(([-\d.e]+)\)/.exec(shown) ?? []).slice(1).map(Number);
    if (!(Math.abs(sx - x) < 0.01 && Math.abs(sy - y) < 0.01 && Math.abs(sz - zoom) < 0.0001))
      return `the viewport shows '${shown}', not ${x},${y} at ${zoom}`;
    const unmeasured = [...element.querySelectorAll<HTMLElement>('.react-flow__node')].filter((n) => n.style.visibility === 'hidden').length;
    return unmeasured ? `${unmeasured} nodes are not measured yet` : true;
  };
  useEffect(() => registerSettled('workflow-graph', () => placed.current()), []);
  const displayed = useMemo(
    () =>
      graph?.nodes.map((n) => ({
        ...n,
        jobs: n.jobs.map((job) => {
          const check = snapshot?.checks.find((c) => c.id === job.checkId);
          return check && snapshot && snapshot.checkedAt > graph.checkedAt
            ? {
                ...job,
                status: check.status,
                conclusion: check.conclusion,
                startedAt: check.startedAt,
                completedAt: check.completedAt,
              }
            : job;
        }),
      })) ?? [],
    [graph, snapshot]
  );
  const byId = useMemo(() => new Map(displayed.map((n) => [n.id, n])), [displayed]);
  const outsideJobs = (item: Pick<WorkflowGraphNode, 'jobs'>) => currentOutsideJobs(item, snapshot, graph);
  const outsideFailures = useMemo(
    () =>
      new Map(
        displayed.map((node) => [
          node.id,
          node.outsidePrerequisites?.filter(
            (n) => outcome(currentOutsideJobs(n, snapshot, graph)).group === 'attention'
          ) ?? [],
        ])
      ),
    [displayed, snapshot, graph]
  );
  const revealPrerequisite = (id: string) => {
    setFocusNodeId(undefined);
    setNavigationNodeId(id);
    setHovered(undefined);
    setFocused(undefined);
    if (detailHost) onRevealContext();
  };
  const failureSources = useMemo(() => {
    const sources = new Map<string, string>();
    // Explain the prerequisite fact, not a guessed cause for skips (if/always may override it).
    for (const edge of graph?.edges ?? []) {
      const source = byId.get(edge.source);
      if (source && outcome(source.jobs).group === 'attention') sources.set(edge.target, source.name);
    }
    return sources;
  }, [graph, byId]);
  const toggle = (id: string) => {
    if (focusNodeId === id) setFocusNodeId(undefined);
    setHovered(undefined);
    setFocused(undefined);
    setExpanded((current) => (current.includes(id) ? current.filter((v) => v !== id) : [...current, id]));
  };
  const related = useMemo(() => {
    const ids = new Set(highlight ? [highlight] : []);
    for (const edge of graph?.edges ?? [])
      if (edge.source === highlight || edge.target === highlight) {
        ids.add(edge.source);
        ids.add(edge.target);
      }
    return ids;
  }, [graph, highlight]);
  const [rerunState, setRerunState] = useState<{ key: string; message: string; requested?: boolean }>();
  const rerunPending = useRef(false);
  const rerunScope = `${scope}:${run?.id}:${run?.attempt}`;
  const requestRerun = async (job: WorkflowJob, mode: 'all' | 'failed') => {
    if (!snapshot || !job.checkId || rerunPending.current || (rerunState?.key === rerunScope && rerunState.requested))
      return;
    const key = rerunScope;
    rerunPending.current = true;
    setRerunState({ key, message: 'Requesting workflow rerun…', requested: true });
    try {
      await window.electronAPI.rerunChecks({ url: snapshot.url, headSha: snapshot.headSha, id: job.checkId, mode });
      setRerunState({
        key,
        message: 'Workflow rerun requested. Waiting for GitHub to report the new attempt.',
        requested: true,
      });
    } catch (error) {
      setRerunState({ key, message: error instanceof Error ? error.message : String(error) });
    } finally {
      rerunPending.current = false;
    }
  };
  const pendingInspector = useRef<string | undefined>(undefined);
  const trace = (id: string | undefined, inspect = false) => {
    pendingInspector.current = inspect && !detailOverlay && graph?.focus?.id !== id ? id : undefined;
    if (detailOverlay && detailHost) onRevealContext();
    if (id && !graph?.focus && flow && detailHost && !detailOverlay)
      beforeTrace.current = { key: viewportKey, viewport: flow.getViewport() };
    setNavigationNodeId(undefined);
    setFocusNodeId(id);
    setHovered(undefined);
    setFocused(undefined);
  };
  const openNode = (item: WorkflowGraphNode) => {
    pendingInspector.current = undefined;
    setNavigationNodeId(undefined);
    if (item.collapsed) {
      if (item.collapsed === 'skipped') setShowSkipped(true);
      else setShowCompleted(true);
      return;
    }
    if (item.expandable) {
      toggle(item.id);
      return;
    }
    const job = item.jobs.at(0);
    if (!job || !snapshot || !graph) return;
    const check = workflowJobCheck(job, snapshot.checks);
    if (check) onSelect(snapshot, check);
  };
  // Node callbacks read the latest handlers, so node data only changes when what the cards show changes.
  const nodeActions = useRef({ openNode, toggle, requestRerun, revealPrerequisite, trace });
  nodeActions.current = { openNode, toggle, requestRerun, revealPrerequisite, trace };
  // A node's Trace action changes both the topology and the space available to it.
  // Mount the inspector with the prepared projection, before the browser measures either.
  useLayoutEffect(() => {
    const id = pendingInspector.current;
    if (!id) return;
    if (!active || detailOverlay || graphError || focusNodeId !== id) {
      pendingInspector.current = undefined;
    } else if (graph?.focus?.id === id) {
      const item = graph.nodes.find((node) => node.id === id);
      pendingInspector.current = undefined;
      if (item) nodeActions.current.openNode(item);
    }
  }, [graph, focusNodeId, active, detailOverlay, graphError]);
  const nodes = useMemo<JobNode[]>(
    () =>
      displayed.map((item) => {
        const job = item.jobs.length === 1 ? item.jobs[0] : undefined;
        const check = job && snapshot && workflowJobCheck(job, snapshot.checks);
        const saved = check ? detailCache[checkDetailsKey({ ...snapshot, id: check.id }, check)] : undefined;
        const prepared = check && snapshot.details?.[check.id];
        const value = prepared && (prepared.checkedAt ?? 0) >= (saved?.receivedAt ?? 0) ? prepared : saved?.value;
        const detail = job && run ? workflowJobDetails(job, run, value) : undefined;
        return {
          id: item.id,
          type: 'job',
          position: { x: item.x, y: item.y },
          draggable: false,
          width: 244,
          height: item.height ?? 112,
          measured: { width: 244, height: item.height ?? 112 },
          data: {
            item,
            tracing: !!graph?.focus,
            detail,
            canRerun:
              !!job?.checkId &&
              job.status === 'completed' &&
              run?.status === 'completed' &&
              detail?.job?.canRerun !== false &&
              !(rerunState?.key === rerunScope && rerunState.requested),
            onRerun: (mode) => {
              if (job) void nodeActions.current.requestRerun(job, mode);
            },
            url: job?.url,
            prerequisite: failureSources.get(item.id),
            outsidePrerequisite: outsideFailures
              .get(item.id)
              ?.map((n) => n.name)
              .join(', '),
            onRevealPrerequisite: () => {
              const first = outsideFailures.get(item.id)?.at(0);
              if (first) nodeActions.current.revealPrerequisite(first.id);
            },
            selected: !!selectedId && item.jobs.some((j) => j.checkId === selectedId),
            emphasized:
              (!!highlight && related.has(item.id)) ||
              (filter === 'attention' && !!attentionJobs([item]).length) ||
              (filter === 'running' && item.jobs.some((job) => job.status !== 'completed')),
            dim:
              (filter === 'attention' && !attentionJobs([item]).length) ||
              (filter === 'running' && !item.jobs.some((job) => job.status !== 'completed')) ||
              (!!highlight && !related.has(item.id)),
            onHighlight: (active, input) =>
              (input === 'pointer' ? setHovered : setFocused)((current) =>
                active ? item.id : current === item.id ? undefined : current
              ),
            onExpand: () => nodeActions.current.toggle(item.id),
            onToggleSteps: () =>
              setExpandedSteps((current) =>
                current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id]
              ),
            onToggleAnnotations: () =>
              setExpandedAnnotations((current) =>
                current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id]
              ),
            onFocusDependencies: () => {
              if (graph?.focus?.id === item.id && !item.expandable && !detailOverlay) nodeActions.current.openNode(item);
              else nodeActions.current.trace(item.id, !item.expandable);
            },
            onOpen: () => nodeActions.current.openNode(item),
          },
        };
      }),
    [
      displayed,
      graph?.focus,
      detailOverlay,
      failureSources,
      outsideFailures,
      related,
      highlight,
      snapshot,
      detailCache,
      run,
      rerunState,
      rerunScope,
      selectedId,
      filter,
    ]
  );
  const issues = attentionJobs(displayed);
  const activeCount = new Set(displayed.flatMap((n) => n.jobs.filter((j) => j.status !== 'completed').map((j) => j.id)))
    .size;
  const navigateIssue = (open: boolean, direction: 1 | -1 = 1) => {
    const target = open ? nextAttentionJob(issues, selectedId, direction) : issues.at(0);
    if (!target || !graph || !snapshot) return;
    setNavigationNodeId(target.node.id);
    if (open) {
      if (target.node.expandable)
        setExpanded((current) => (current.includes(target.node.id) ? current : [...current, target.node.id]));
      const check = workflowJobCheck(target.job, snapshot.checks);
      if (check) onSelect(snapshot, check);
    }
  };
  const edges = useMemo(
    () =>
      (graph?.edges ?? []).map((edge) => ({
        ...edge,
        ariaLabel: `${byId.get(edge.target)?.name ?? edge.target} requires ${byId.get(edge.source)?.name ?? edge.source}`,
        type: 'routed',
        sourceHandle: `source:${edge.id}`,
        targetHandle: `target:${edge.id}`,
        data: { points: edge.points },
        style: highlight
          ? edge.source === highlight || edge.target === highlight
            ? { stroke: 'var(--ring)', strokeWidth: 2, opacity: 1 }
            : { opacity: 0.18 }
          : undefined,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 12,
          height: 12,
          color:
            outcome(byId.get(edge.source)?.jobs ?? []).group === 'attention'
              ? 'var(--color-danger)'
              : 'var(--muted-foreground)',
        },
        className:
          failureSources.has(edge.target) && outcome(byId.get(edge.source)?.jobs ?? []).group === 'attention'
            ? 'workflow-edge-failed'
            : undefined,
      })),
    [graph, byId, highlight, failureSources]
  );
  const externalIssues = external?.checks.filter((check) => checkGroup(check) === 'attention') ?? [];
  const moveExternalIssue = (direction: 1 | -1) => {
    if (!snapshot || !externalIssues.length) return;
    const current = externalIssues.findIndex((check) => check.id === selectedId);
    const next =
      current < 0
        ? direction === 1
          ? 0
          : externalIssues.length - 1
        : (current + direction + externalIssues.length) % externalIssues.length;
    onSelect(snapshot, externalIssues[next]);
  };
  // Failures the current Actions graph does not show; never let a green graph stand in for a red tab.
  const hiddenFailures = external ? [] : externalGroups.filter((group) => group.counts.attention > 0);
  const toolbarControls = (
    <>
      <div className="workflow-selectors">
        {subject.members.length > 1 && (
          <SearchableSelect
            label="PR for workflow graph"
            value={member?.url ?? ''}
            options={subject.members.map((m) => ({
              value: m.url, kind: 'pr' as const, pr: m,
              label: `#${m.number} · ${prChecksHint(values[m.url])} · ${m.title}`,
            }))}
            onValueChange={(value) => {
              onContextChange();
              setMemberUrl(value);
              setRunId(undefined);
              setExternalId(undefined);
              chosen.current = false;
              setExpanded([]);
              setFocusNodeId(undefined);
            }}
          />
        )}
        {!!runs && sidebarCount > 0 && (
          <>
            <Button
              ref={workflowToggle}
              size="sm"
              variant={sidebarOpen ? 'secondary' : 'outline'}
              aria-label="Show workflows"
              aria-controls={sidebarId}
              aria-expanded={sidebarOpen}
              onClick={() => {
                if (sidebarOpen) closeWorkflows();
                else {
                  if (detailHost) onRevealContext();
                  setWorkflowsOpen(true);
                  setSidebarFocus((n) => n + 1);
                }
              }}
            >
              <PanelLeft size={15} /> Workflows ({sidebarCount})
            </Button>
            <span className="workflow-active-run" title={external?.name ?? run?.name}>
              {external?.name ?? run?.name}
            </span>
          </>
        )}
        {run && !external && (
          <a
            href={run.url}
            target="_blank"
            rel="noopener noreferrer"
            title="Open workflow on GitHub"
            aria-label="Open workflow on GitHub"
          >
            <ExternalLink size={15} />
          </a>
        )}
        {graph && !external && (
          <WorkflowViewMenu
            grouping={grouping}
            onGrouping={chooseGrouping}
            showSkipped={showSkipped}
            onSkipped={setShowSkipped}
            showCompleted={showCompleted}
            onCompleted={setShowCompleted}
            grouped={graph.nodes.filter((n) => n.stage).reduce((sum, n) => sum + n.jobs.length, 0)}
          >
            <span>
              {run?.sha.slice(0, 7)} · {graph.totalJobs ?? graph.nodes.flatMap((n) => n.jobs).length} jobs
            </span>
            {graph.definitionUrl && (
              <a href={graph.definitionUrl} target="_blank" rel="noopener noreferrer">
                Workflow source <ExternalLink size={12} />
              </a>
            )}
          </WorkflowViewMenu>
        )}
      </div>
      {graph && !external && (
        <div className="workflow-triage">
          <div role="group" aria-label="Highlight jobs in this workflow">
            <Button
              size="sm"
              variant={filter === 'all' ? 'secondary' : 'ghost'}
              aria-pressed={filter === 'all'}
              onClick={() => onFilterChange('all')}
            >
              All jobs
            </Button>
            <Button
              size="sm"
              variant={filter === 'attention' ? 'secondary' : 'ghost'}
              aria-pressed={filter === 'attention'}
              onClick={() => {
                onFilterChange('attention');
                navigateIssue(false);
              }}
            >
              Needs attention ({issues.length})
            </Button>
            <Button
              size="sm"
              variant={filter === 'running' ? 'secondary' : 'ghost'}
              aria-pressed={filter === 'running'}
              onClick={() => {
                onFilterChange('running');
                setNavigationNodeId(displayed.find((n) => n.jobs.some((j) => j.status !== 'completed'))?.id);
              }}
            >
              Running ({activeCount})
            </Button>
          </div>

          {!!issues.length && (
            <Button
              size="sm"
              variant={issues.length ? 'outline' : 'ghost'}
              disabled={!issues.length}
              onClick={() => navigateIssue(true)}
            >
              Next issue <ArrowRight size={14} />
            </Button>
          )}
        </div>
      )}
      <span
        className="workflow-updating"
        role="status"
        title={
          loadingRuns || loadingGraph
            ? 'Updating workflow'
            : graph
              ? `Checked ${timeAgo(new Date(graph.checkedAt).toISOString())}`
              : undefined
        }
      >
        {loadingRuns || loadingGraph ? (
          <>
            <LoaderCircle size={13} className="animate-spin" /> <span>Updating</span>
          </>
        ) : graph ? (
          <>
            <Clock3 size={13} aria-hidden="true" />
            <span>Checked {timeAgo(new Date(graph.checkedAt).toISOString())}</span>
          </>
        ) : (
          ''
        )}
      </span>
    </>
  );
  return (
    <section
      className="workflow-graph-view"
      data-trace={(!!graph?.focus && !external) || undefined}
      aria-label="Workflow dependency graph"
    >
      {detailHost &&
        external &&
        createPortal(
          <WorkflowDetailNavigation
            count={externalIssues.length}
            position={externalIssues.findIndex((check) => check.id === selectedId)}
            onMove={moveExternalIssue}
            onReveal={() => {}}
            onClose={onRevealContext}
            prerequisites={[]}
            dependants={[]}
            showRelations={false}
          />,
          detailHost
        )}
      {detailHost &&
        !external &&
        createPortal(
          <WorkflowDetailNavigation
            tracing={!!graph?.focus}
            onTrace={
              graph?.focus || selectedNode ? () => trace(graph?.focus ? undefined : selectedNode?.id) : undefined
            }
            count={issues.length}
            position={issues.findIndex((i) => i.job.checkId === selectedId)}
            onMove={(direction) => navigateIssue(true, direction)}
            onReveal={revealPrerequisite}
            onClose={onRevealContext}
            prerequisites={[
              ...(
                graph?.edges.filter((e) => e.target === selectedNode?.id).flatMap((e) => byId.get(e.source) ?? []) ?? []
              ).map((n) => ({ id: n.id, name: n.name, label: outcome(n.jobs).label })),
              ...(selectedNode?.outsidePrerequisites ?? []).map((n) => ({
                id: n.id,
                name: n.name,
                label: outcome(outsideJobs(n)).label,
                outside: true,
              })),
            ]}
            dependants={(
              graph?.edges.filter((e) => e.source === selectedNode?.id).flatMap((e) => byId.get(e.target) ?? []) ?? []
            ).map((n) => ({ id: n.id, name: n.name, label: outcome(n.jobs).label }))}
          />,
          detailHost
        )}
      {toolbarHost ? createPortal(toolbarControls, toolbarHost) : toolbarControls}
      {rerunState?.key === rerunScope && (
        <p className="workflow-notice" role="status">
          {rerunState.message}
        </p>
      )}
      <div className="workflow-browser">
        <WorkflowSidebar
          key={scope}
          id={sidebarId}
          runs={runs?.runs ?? []}
          external={externalGroups}
          selected={run?.id}
          selectedExternal={external?.id}
          pending={pendingWorkflow}
          snapshot={snapshot}
          counts={Object.fromEntries(
            Object.entries(jobCounts)
              .filter(([key]) => key.startsWith(`${scope}:`))
              .map(([key, count]) => [key.slice(scope.length + 1), count])
          )}
          open={sidebarOpen}
          focusRequest={sidebarFocus}
          onSelect={chooseWorkflow}
          onSelectExternal={chooseExternal}
          onClose={closeWorkflows}
        />
        {sidebarOpen && compactSidebar && (
          <button
            className="workflow-sidebar-backdrop"
            aria-label="Close workflow list"
            onClick={closeWorkflows}
            tabIndex={-1}
          />
        )}
        <div className="workflow-content" inert={sidebarOpen && compactSidebar}>
          {error && (
            <div className="workflow-notice" role="status">
              {graph ? 'Showing saved workflow. ' : ''}
              {error}{' '}
              <Button variant="ghost" size="sm" onClick={() => setRetry((n) => n + 1)}>
                Retry workflow
              </Button>
            </div>
          )}
          {runs?.warning && <p className="workflow-notice">{runs.warning}</p>}
          {hiddenFailures.length > 0 && (
            <div className="workflow-notice workflow-external-notice" role="status">
              <CircleAlert size={14} className="check-attention" aria-hidden="true" />
              <span>{hiddenFailureNotice(hiddenFailures)}</span>
              {hiddenFailures.map((group) => (
                <Button key={group.id} size="sm" variant="outline" onClick={() => chooseExternal(group.id)}>
                  Show {group.name}
                </Button>
              ))}
            </div>
          )}
          {!external && graph?.warnings.length ? (
            <details className="workflow-notice">
              <summary>{workflowWarningSummary(graph.warnings)}</summary>
              {graph.warnings.map((warning, i) => (
                <p key={i}>{warning}</p>
              ))}
              <p>Jobs without arrows still show their reported status.</p>
            </details>
          ) : null}
          {!external && (
            <span
              className={
                [...outsideFailures.values()].some((items) => items.length)
                  ? 'workflow-scope-status workflow-context-notice'
                  : 'sr-only workflow-scope-status'
              }
              role="status"
            >
              {filter === 'running' && !activeCount
                ? 'No active jobs in this view'
                : [...outsideFailures.values()].some((items) => items.length)
                  ? 'Failed prerequisites outside this view'
                  : issues.length
                    ? ''
                    : 'No jobs need attention in this view'}
            </span>
          )}
          {preferenceError && (
            <div className="workflow-notice" role="status">
              {preferenceError}
            </div>
          )}
          {!external && graph?.focus && (
            <div className="workflow-navigation">
              <Button variant="ghost" size="sm" onClick={() => trace(undefined)}>
                Back to workflow
              </Button>
              <span role="status" title={graph.focus.name}>
                Trace · {graph.focus.name}
              </span>
            </div>
          )}
          {!external && graph && !graph.focus && expanded.length > 0 && (
            <div className="workflow-expanded-groups" aria-label="Expanded job groups">
              {graph.groups
                .filter((g) => expanded.includes(g.id))
                .map((g) => (
                  <Button key={g.id} size="sm" variant="ghost" onClick={() => toggle(g.id)}>
                    <Minus size={13} /> Collapse {g.name}
                  </Button>
                ))}
            </div>
          )}
          <div className="workflow-canvas" ref={canvas}>
            {external ? (
              <WorkflowExternalChecks
                group={external}
                selectedId={selectedId}
                onOpen={(check) => {
                  if (snapshot) onSelect(snapshot, check);
                }}
              />
            ) : graph?.nodes.length ? (
              <ClockActive.Provider value={active}>
                <ReactFlow<JobNode>
                  // Trace has different ports and card heights. Its node observers must never
                  // measure the canvas cards while the flow store adopts the new projection.
                  key={graph.focus ? 'trace' : 'canvas'}
                  defaultViewport={(() => {
                    const bounds = canvasBounds();
                    return (
                      session.viewports?.[viewportKey] ??
                      (bounds
                        ? readableWorkflowViewport(viewportGraph ?? graph, bounds.width, bounds.height)
                        : undefined)
                    );
                  })()}
                  nodes={nodes}
                  edges={edges}
                  nodeTypes={nodeTypes}
                  edgeTypes={edgeTypes}
                  onInit={(instance) => {
                    fitted.current = '';
                    setMountedFlow({ tracing: !!graph.focus, instance });
                  }}
                  onMoveEnd={(_event, viewport) => {
                    rememberViewport(currentViewport.current.key, viewport);
                  }}
                  nodesDraggable={false}
                  nodesConnectable={false}
                  edgesFocusable={false}
                  elementsSelectable={false}
                  minZoom={0.1}
                  maxZoom={1.5}
                  panOnScroll
                  preventScrolling
                  aria-label="CI job dependencies"
                >
                  <Background gap={18} size={1} color="var(--workflow-grid)" />
                  {!graph.focus && (
                    <MiniMap
                      pannable
                      zoomable
                      ariaLabel="Workflow map. Drag to navigate."
                      nodeColor={(node) => {
                        const group = outcome(byId.get(node.id)?.jobs ?? []).group;
                        return group === 'attention'
                          ? 'var(--color-danger)'
                          : group === 'running'
                            ? 'var(--color-warning)'
                            : 'var(--muted-foreground)';
                      }}
                      maskColor="color-mix(in srgb, var(--background) 75%, transparent)"
                      style={{ width: 120, height: 72, background: 'var(--card)', border: '1px solid var(--border)' }}
                    />
                  )}
                </ReactFlow>
              </ClockActive.Provider>
            ) : (
              <WorkflowGraphState
                loading={loadingRuns || loadingGraph}
                readingRuns={!runs && loadingRuns}
                failed={!!error}
              />
            )}
          </div>
          {!external && !!graph?.nodes.length && (
            <div className="workflow-viewport-actions" role="group" aria-label="Graph zoom">
              <Button
                size="sm"
                variant="outline"
                aria-label="Zoom out"
                title="Zoom out"
                onClick={() => void flow?.zoomOut()}
              >
                <Minus size={15} />
              </Button>
              <Button
                size="sm"
                variant="outline"
                aria-label="Zoom in"
                title="Zoom in"
                onClick={() => void flow?.zoomIn()}
              >
                <Plus size={15} />
              </Button>
              <Button
                variant="outline"
                size="sm"
                title="Readable size"
                aria-label="Readable size"
                onClick={() => {
                  const bounds = canvasBounds();
                  if (flow && bounds)
                    void flow.setViewport(
                      readableWorkflowViewport(viewportGraph ?? graph, bounds.width, bounds.height)
                    );
                }}
              >
                <Focus size={16} />
                <span className="sr-only">Readable size</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                title="Fit entire workflow"
                aria-label="Fit entire workflow"
                onClick={() => void flow?.fitView({ padding: 0.15, minZoom: 0.1, maxZoom: 1 })}
              >
                <Expand size={16} />
                <span className="sr-only">Fit entire workflow</span>
              </Button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

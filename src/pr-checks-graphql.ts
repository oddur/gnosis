import type { Octokit } from '@octokit/rest';
import {
  currentChecks,
  type CheckDetails,
  type CheckStep,
  type CheckTarget,
  type PrCheck,
  type PrChecks,
} from '../lib/pr-checks';
import { prActionTarget } from './pr-actions-service';
import { noteWork } from '../lib/perf-trace';
import { notePushAccess } from './repo-push-access';

interface Context {
  __typename: 'CheckRun' | 'StatusContext';
  id: string;
  databaseId?: number;
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string | null;
  state?: string;
  isRequired?: boolean | null;
  url?: string;
  detailsUrl?: string | null;
  targetUrl?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  description?: string | null;
  checkSuite?: {
    app: { name: string } | null;
    workflowRun?: { databaseId: number | null; event: string; workflow: { databaseId: number | null } } | null;
  } | null;
  creator?: { login: string } | null;
}
interface PullChecks {
  headRefOid: string;
  commits: {
    nodes: {
      commit: {
        oid: string;
        statusCheckRollup: {
          contexts: { nodes: (Context | null)[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
        } | null;
      };
    }[];
  };
}
type Response = Record<string, { viewerPermission?: string | null; pullRequest: PullChecks | null } | null>;

/** GitHub reports a different head than the one requested, so these checks would describe another revision. */
export class CheckHeadChanged extends Error {
  constructor() {
    super('New commits arrived. Refresh the PR to load its latest checks.');
  }
}

function normalize(node: Context): PrCheck {
  const check = node.__typename === 'CheckRun';
  if (check && (!node.databaseId || !Number.isSafeInteger(node.databaseId)))
    throw Error('GitHub returned a check without a valid ID. Refresh checks.');
  const run = check ? node.checkSuite?.workflowRun : undefined;
  const workflowRun =
    run && Number.isSafeInteger(run.databaseId) && Number.isSafeInteger(run.workflow.databaseId)
      ? { id: run.databaseId as number, workflowId: run.workflow.databaseId as number, event: run.event }
      : undefined;
  const status = check ? node.status?.toLowerCase() : node.state === 'PENDING' ? 'in_progress' : 'completed';
  return {
    id: check ? `check:${node.databaseId}` : `status:${node.id}`,
    databaseId: node.databaseId ?? 0,
    nodeId: node.id,
    kind: check ? 'check' : 'status',
    name: (check ? node.name : node.context) ?? 'Check',
    provider: check ? (node.checkSuite?.app?.name ?? 'GitHub check') : (node.creator?.login ?? 'External CI'),
    required: typeof node.isRequired === 'boolean' ? node.isRequired : null,
    status: status === 'completed' ? 'completed' : status === 'in_progress' ? 'in_progress' : 'queued',
    conclusion: check
      ? (node.conclusion?.toLowerCase() ?? null)
      : status === 'completed'
        ? (node.state?.toLowerCase() ?? null)
        : null,
    url: check ? (node.detailsUrl ?? node.url ?? null) : (node.targetUrl ?? null),
    startedAt: check ? (node.startedAt ?? null) : (node.createdAt ?? null),
    completedAt: check ? (node.completedAt ?? null) : status === 'completed' ? (node.updatedAt ?? null) : null,
    ...(!check && node.description ? { description: node.description } : {}),
    ...(workflowRun ? { workflowRun } : {}),
  };
}

/** At most 500 contexts per round trip; paginate each PR independently and pin every page to its head. */
export async function readChecksGraphQL(client: Octokit, targets: CheckTarget[]): Promise<PrChecks[]> {
  if (!targets.length) return [];
  if (targets.length > 5) throw Error('Load at most five PR check lists together.');
  const states = targets.map((target) => ({
    target,
    parsed: prActionTarget(target.url),
    checks: new Map<string, PrCheck>(),
    cursor: null as string | null,
    done: false,
  }));
  while (states.some((state) => !state.done)) {
    const active = states.filter((state) => !state.done);
    const query = `query { rateLimit { cost } ${active
      .map(
        (
          { parsed: { owner, repo, pull_number }, cursor },
          i
        ) => `p${i}: repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(repo)}) { viewerPermission
      pullRequest(number:${pull_number}) { headRefOid commits(last:1) { nodes { commit { oid statusCheckRollup {
        contexts(first:100,after:${JSON.stringify(cursor)}) { pageInfo { hasNextPage endCursor } nodes {
          __typename
          ... on CheckRun { id databaseId name status conclusion isRequired(pullRequestNumber:${pull_number}) url detailsUrl startedAt completedAt checkSuite { app { name } workflowRun { databaseId event workflow { databaseId } } } }
          ... on StatusContext { id context state isRequired(pullRequestNumber:${pull_number}) targetUrl createdAt updatedAt description creator { login } }
        } }
      } } } } }
    }`
      )
      .join('\n')} }`;
    let data: Response;
    try {
      data = await client.graphql<Response>(query);
    } catch (error) {
      const partial = error as { data?: Response; errors?: { path?: (string | number)[] }[] };
      // Unknown requirements or workflow runs (a token without Actions access) must not erase otherwise usable
      // results. Other errors keep the old snapshot.
      if (
        !partial.data ||
        !partial.errors?.length ||
        partial.errors.some(
          (e) =>
            e.path?.at(-1) !== 'isRequired' && e.path?.at(-1) !== 'viewerPermission' && !e.path?.includes('workflowRun')
        )
      )
        throw error;
      data = partial.data;
    }
    const parseStarted = performance.now();
    for (const [i, state] of active.entries()) {
      // Rerun permission for check details, once per repository and list read (#431).
      notePushAccess(client, state.parsed.owner, state.parsed.repo, data[`p${i}`]?.viewerPermission);
      const pr = data[`p${i}`]?.pullRequest;
      const commit = pr?.commits.nodes[0]?.commit;
      if (!pr || !commit) throw Error('GitHub could not load this PR’s checks. Refresh checks.');
      if (pr.headRefOid !== state.target.headSha || commit.oid !== state.target.headSha) throw new CheckHeadChanged();
      const connection = commit.statusCheckRollup?.contexts;
      for (const node of connection?.nodes ?? []) {
        if (!node) throw Error('GitHub returned incomplete checks. Refresh checks.');
        const check = normalize(node);
        state.checks.set(check.id, check);
      }
      state.done = !connection?.pageInfo.hasNextPage;
      if (!state.done) {
        const cursor = connection?.pageInfo.endCursor;
        if (!cursor || cursor === state.cursor)
          throw Error('GitHub returned an incomplete check list. Refresh checks.');
        state.cursor = cursor;
      }
    }
    noteWork('checks parse', parseStarted);
  }
  return states.map(({ target, checks: all }) => {
    // Jobs of superseded workflow runs stay in GitHub's rollup but no longer count, so every view drops them here.
    const { checks } = currentChecks([...all.values()]);
    return {
      ...target,
      checkedAt: Date.now(),
      checks,
      ...(checks.some((check) => check.required === null)
        ? { warning: 'GitHub could not confirm which checks are required. Requirements are shown as unknown.' }
        : {}),
    };
  });
}

/** One job of a workflow run, as the run query reads it (#431). Statuses and conclusions are REST's lowercase. */
export interface RunJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  title: string | null;
  summary: string;
  text: string;
  steps: CheckStep[];
  /** False when the job has more steps or annotations than one query reads; REST reads that job instead. */
  complete: boolean;
  /** The job's own attempt, set by the caller; GraphQL reads only the run's. */
  attempt?: number;
  annotations: CheckDetails['annotations'];
}
export interface WorkflowRunJobs {
  runId: number;
  attempt: number;
  headSha: string;
  /** The check suite's app; only `github-actions` jobs are Actions jobs. */
  app: string | null;
  jobs: Map<number, RunJob>;
}
const RUN_JOBS = 100,
  RUN_STEPS = 100,
  RUN_ANNOTATIONS = 50;
interface RunResponse {
  resource: {
    __typename: string;
    databaseId?: number | null;
    runAttempt?: number;
    checkSuite?: {
      app: { slug: string } | null;
      commit: { oid: string };
      repository: { viewerPermission: string | null };
      checkRuns: {
        nodes: ({
          databaseId: number | null;
          name: string;
          status: string;
          conclusion: string | null;
          startedAt: string | null;
          completedAt: string | null;
          title: string | null;
          summary: string | null;
          text: string | null;
          steps: {
            totalCount: number;
            nodes: ({
              number: number;
              name: string;
              status: string;
              conclusion: string | null;
              startedAt: string | null;
              completedAt: string | null;
            } | null)[];
          } | null;
          annotations: {
            totalCount: number;
            nodes: ({
              path: string;
              location: { start: { line: number }; end: { line: number } };
              annotationLevel: string | null;
              title: string | null;
              message: string;
            } | null)[];
          } | null;
        } | null)[];
      } | null;
    };
  } | null;
}
const RUN_QUERY = `query($runUrl: URI!) { rateLimit { cost } resource(url: $runUrl) { __typename ... on WorkflowRun {
  databaseId runAttempt checkSuite { app { slug } commit { oid } repository { viewerPermission }
    checkRuns(first: ${RUN_JOBS}, filterBy: { checkType: LATEST }) { nodes {
      databaseId name status conclusion startedAt completedAt title summary text
      steps(first: ${RUN_STEPS}) { totalCount nodes { number name status conclusion startedAt completedAt } }
      annotations(first: ${RUN_ANNOTATIONS}) { totalCount nodes { path location { start { line } end { line } } annotationLevel title message } }
    } }
  }
} } }`;
const lower = (value: string | null | undefined) => (value ? value.toLowerCase() : null);

/**
 * Every job of one workflow run, with steps and annotations, in one GraphQL request. Undefined when GitHub does not
 * resolve the URL to a workflow run; the caller then reads REST. Errors other than `viewerPermission` reject.
 */
export async function readWorkflowRunJobs(
  client: Octokit,
  owner: string,
  repo: string,
  runId: number
): Promise<WorkflowRunJobs | undefined> {
  const runUrl = `https://github.com/${owner}/${repo}/actions/runs/${runId}`;
  let data: RunResponse;
  try {
    data = await client.graphql<RunResponse>(RUN_QUERY, { runUrl });
  } catch (error) {
    const partial = error as { data?: RunResponse; errors?: { path?: (string | number)[] }[] };
    if (!partial.data || !partial.errors?.length || partial.errors.some((e) => e.path?.at(-1) !== 'viewerPermission'))
      throw error;
    data = partial.data;
  }
  const run = data.resource;
  const suite = run?.checkSuite;
  if (run?.__typename !== 'WorkflowRun' || !suite || run.databaseId !== runId || !suite.checkRuns) return;
  notePushAccess(client, owner, repo, suite.repository.viewerPermission);
  const jobs = new Map<number, RunJob>();
  for (const node of suite.checkRuns.nodes) {
    if (!node?.databaseId || !Number.isSafeInteger(node.databaseId)) continue;
    const steps = (node.steps?.nodes ?? []).filter((step) => !!step);
    const annotations = (node.annotations?.nodes ?? []).filter((annotation) => !!annotation);
    jobs.set(node.databaseId, {
      id: node.databaseId,
      name: node.name,
      status: lower(node.status) ?? 'queued',
      conclusion: lower(node.conclusion),
      startedAt: node.startedAt,
      completedAt: node.completedAt,
      title: node.title,
      summary: node.summary ?? '',
      text: node.text ?? '',
      complete:
        !!node.steps &&
        !!node.annotations &&
        steps.length >= node.steps.totalCount &&
        annotations.length >= node.annotations.totalCount,
      steps: steps.map((step) => ({
        name: step.name,
        number: step.number,
        status: lower(step.status) ?? 'queued',
        conclusion: lower(step.conclusion),
        startedAt: step.startedAt,
        completedAt: step.completedAt,
      })),
      annotations: annotations.map((annotation) => ({
        path: annotation.path,
        startLine: annotation.location.start.line,
        endLine: annotation.location.end.line,
        level: lower(annotation.annotationLevel) ?? 'notice',
        title: annotation.title ?? '',
        message: annotation.message,
      })),
    });
  }
  return { runId, attempt: run.runAttempt ?? 1, headSha: suite.commit.oid, app: suite.app?.slug ?? null, jobs };
}

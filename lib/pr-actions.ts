export type MergeMethod = 'MERGE' | 'SQUASH' | 'REBASE';
export type PrActionKind =
  | 'merge'
  | 'enable-auto'
  | 'disable-auto'
  | 'update-merge'
  | 'update-rebase'
  | 'mark-ready'
  | 'convert-draft'
  /** Close without merging (#390, Needs a decision). It can be reopened on GitHub. */
  | 'close'
  /** A closed PR's header (#542). */
  | 'reopen'
  /** A merged or closed PR's header (#542): its head branch, while it still points at the PR's last commit. */
  | 'delete-branch';
export interface PrActionRevision {
  url: string;
  headSha: string;
  baseSha: string;
  baseBranch: string;
}
export interface PrActionMember extends PrActionRevision {
  number: number;
  title: string;
  headBranch: string;
  state: string;
  isDraft: boolean;
}
export interface PrActionState extends PrActionMember {
  id: string;
  account: string;
  checkedAt: number;
  headRepo: string | null;
  /** Whether this sign-in can push to the head repository. Undefined in states read before it was requested. */
  headRepoCanWrite?: boolean;
  /** Whether the head branch still exists. Undefined in states read before it was requested. */
  headBranchExists?: boolean;
  /** Whether the head branch is its repository's default branch. */
  headIsDefaultBranch?: boolean;
  /** Triage, write, maintain or admin on the repository: enough to reopen a PR. */
  canTriage?: boolean;
  /** Whether the author lets maintainers push to a fork's head branch. Undefined in states read before it was requested. */
  maintainerCanModify?: boolean;
  /** Whether the head branch is in another repository, such as a fork. Undefined in states read before it was requested. */
  isCrossRepository?: boolean;
  /**
   * Whether this sign-in may commit to the head branch (#405: apply a suggestion), and why not. See `headPushAccess`.
   * Undefined in states read before it was requested: treated as no.
   */
  canPushToHead?: boolean;
  pushBlockedReason?: string;
  repository: string;
  archived: boolean;
  canWrite: boolean;
  mergeable: string;
  mergeState: string;
  /** GitHub's review decision for this sign-in. Undefined in states read before it was requested. */
  reviewDecision?: string | null;
  /** The head commit's check rollup (`SUCCESS`, `FAILURE`, `PENDING`…); null when no checks are reported. */
  checkState?: string | null;
  methods: MergeMethod[];
  defaultMethod: MergeMethod;
  autoMerge: MergeMethod | null;
  canEnableAuto: boolean;
  canDisableAuto: boolean;
  canUpdateBranch: boolean;
  canChangeDraft: boolean;
  mergeQueue: boolean;
  inMergeQueue: boolean;
  stack: {
    number: number;
    baseBranch: string;
    members: PrActionMember[];
    complete: boolean;
    mergeQueue: boolean;
  } | null;
}
export interface PrMergePlan {
  target: PrActionState;
  members: PrActionMember[];
  baseBranch: string;
  methods: MergeMethod[];
  mergeQueue: boolean;
  createStack: boolean;
  blockedReason?: string;
}
export interface PrActionRequest {
  account: string;
  kind: PrActionKind;
  url: string;
  revisions: PrActionRevision[];
  method?: MergeMethod;
  commitTitle?: string;
  commitBody?: string;
  createStack?: boolean;
  /** Close only: a comment posted first, such as why. */
  comment?: string;
}
export interface PrActionResult {
  status: 'completed' | 'pending' | 'merged' | 'enqueued';
  message: string;
  operation?: { url: string; uuid: string; members: string[] };
}
export const mergeMethodLabels: Record<MergeMethod, string> = {
  SQUASH: 'Squash and merge',
  MERGE: 'Create a merge commit',
  REBASE: 'Rebase and merge',
};
/**
 * GitHub reports BLOCKED, but every requirement Gnosis can see is met: no review blocker, checks passed or none. GitHub
 * evaluates rules for the account and token asking, so its website can allow this merge while Gnosis's sign-in reads
 * BLOCKED. The merge stays available: GitHub refuses a merge it does not allow, and the dialog shows its reason.
 */
export function blockedButMet(state: Pick<PrActionState, 'mergeable' | 'mergeState' | 'reviewDecision' | 'checkState'>): boolean {
  return (
    state.mergeState === 'BLOCKED' &&
    state.mergeable === 'MERGEABLE' &&
    state.reviewDecision !== undefined &&
    state.reviewDecision !== 'CHANGES_REQUESTED' &&
    state.reviewDecision !== 'REVIEW_REQUIRED' &&
    (state.checkState === null || state.checkState === 'SUCCESS')
  );
}

export const WORKFLOW_MERGE_REASON = 'Needs the workflow permission. Sign in again, or merge on GitHub.';
export const WORKFLOW_REBASE_REASON = 'Needs the workflow permission. Sign in again, or update the branch on GitHub.';

/**
 * GitHub refuses a token without `workflow` any write that creates commits changing `.github/workflows/`. Merging this
 * PR does, and so does rebasing its branch, which rewrites its commits. A merge-commit update only writes the base
 * branch's changes, which Gnosis does not list, so it stays available and GitHub's refusal shows if it comes.
 * `lacksWorkflow` is from `missingScopes`; `workflowFiles` from `changedWorkflowFiles`, undefined while unknown.
 */
export function workflowPermissionReason(
  state: Pick<PrActionState, 'mergeable' | 'mergeState' | 'reviewDecision' | 'checkState' | 'stack'>,
  kind: 'merge' | 'update-rebase',
  lacksWorkflow: boolean,
  workflowFiles: readonly string[] | undefined
): string | undefined {
  if (!lacksWorkflow || !workflowFiles?.length) return undefined;
  if (kind === 'update-rebase') return WORKFLOW_REBASE_REASON;
  // Merging: GitHub's BLOCKED answer, with every visible requirement met, is the workflow scope's doing.
  if (!state.stack && blockedButMet(state)) return WORKFLOW_MERGE_REASON;
}

export function mergeBlockedReason(state: PrActionState): string | undefined {
  if (state.archived) return 'This repository is archived.';
  if (state.state !== 'OPEN') return state.state === 'MERGED' ? 'This PR is already merged.' : 'This PR is closed.';
  if (!state.canWrite) return 'You need write permission to merge this PR.';
  if (state.isDraft) return 'Mark this PR ready for review first.';
  if (state.inMergeQueue) return 'This PR is already in the merge queue.';
  if (state.mergeable === 'CONFLICTING') return 'Resolve merge conflicts before merging.';
  // Stack policy is evaluated atomically by GitHub, including its ultimate base branch.
  if (
    !state.stack &&
    (state.mergeable !== 'MERGEABLE' ||
      (!['CLEAN', 'HAS_HOOKS', 'UNSTABLE'].includes(state.mergeState) && !blockedButMet(state)))
  )
    return 'GitHub has not confirmed this PR is ready to merge. Refresh its status or inspect the merge requirements.';
}

export function singleMergePlan(state: PrActionState): PrMergePlan {
  const index = state.stack?.members.findIndex((m) => m.url === state.url) ?? -1;
  const members = state.stack ? state.stack.members.slice(0, index + 1).filter((m) => m.state !== 'MERGED') : [state];
  return {
    target: state,
    members,
    baseBranch: state.stack?.baseBranch ?? state.baseBranch,
    methods: state.methods,
    mergeQueue: state.stack?.mergeQueue ?? state.mergeQueue,
    createStack: false,
    blockedReason:
      state.stack && (!state.stack.complete || index < 0)
        ? 'The complete GitHub stack could not be loaded.'
        : members.some((m) => m.state !== 'OPEN' || m.isDraft)
          ? 'Every PR to merge must be open and ready for review.'
          : mergeBlockedReason(state),
  };
}

export function draftActionBlockedReason(
  state: PrActionState,
  kind: 'mark-ready' | 'convert-draft'
): string | undefined {
  if (state.archived || state.state !== 'OPEN') return 'Only open PRs in active repositories can change draft status.';
  if (!state.canChangeDraft) return 'Only the PR author or someone with write permission can change draft status.';
  if (state.isDraft !== (kind === 'mark-ready'))
    return state.isDraft
      ? 'This PR is already a draft. Refresh its status.'
      : 'This PR is already ready for review. Refresh its status.';
}

export function branchUpdateBlockedReason(state: PrActionState): string | undefined {
  if (state.archived || state.state !== 'OPEN') return 'Only open PRs in active repositories can update their branch.';
  if (state.mergeable === 'CONFLICTING' || state.mergeState === 'DIRTY')
    return 'Resolve merge conflicts locally or on GitHub before updating this branch.';
  if (!state.canUpdateBranch)
    return 'This branch is up to date, cannot be updated automatically, or you do not have permission.';
}

/** Close: open, in an active repository, and you wrote it or can write to the repository. */
export function closeBlockedReason(state: PrActionState): string | undefined {
  if (state.archived) return 'This repository is archived.';
  if (state.state !== 'OPEN') return state.state === 'MERGED' ? 'This PR is already merged.' : 'This PR is already closed.';
  if (!state.canChangeDraft) return 'Only the PR author or someone with write permission can close this PR.';
}

/** Reopen: closed without merging, in an active repository, and you wrote it or can write to the repository. */
export function reopenBlockedReason(state: PrActionState): string | undefined {
  if (state.archived) return 'This repository is archived.';
  if (state.state !== 'CLOSED') return state.state === 'MERGED' ? 'A merged PR cannot be reopened.' : 'This PR is already open.';
  if (state.headBranchExists === false) return 'Its branch is deleted. Restore the branch on GitHub first.';
  if (!state.canChangeDraft && !state.canTriage) return 'Only the PR author or someone with triage or write permission can reopen this PR.';
}

/**
 * Close PR… or Reopen PR, for the PR header's ⋯ menu and the command palette: only on one GitHub PR whose state this
 * sign-in can change now, as `closeBlockedReason` and `reopenBlockedReason` decide. Never on local work, on a whole
 * stack, or before GitHub's state is read.
 */
export function lifecycleAction(
  target: { url: string; stack: boolean },
  state: PrActionState | undefined
): 'close' | 'reopen' | undefined {
  if (target.stack || !target.url.startsWith('https://github.com/') || !state) return undefined;
  if (!closeBlockedReason(state)) return 'close';
  if (!reopenBlockedReason(state)) return 'reopen';
  return undefined;
}

/** Delete branch: the PR is merged or closed, and its head branch is still there for you to delete. */
export function deleteBranchBlockedReason(state: PrActionState): string | undefined {
  if (state.archived) return 'This repository is archived.';
  if (state.state === 'OPEN') return 'Merge or close this PR before deleting its branch.';
  if (!state.headRepo) return 'The branch’s repository no longer exists.';
  if (state.headBranchExists === false) return 'The branch is already deleted.';
  if (state.headBranchExists === undefined) return 'Refresh this PR to check its branch.';
  if (state.headIsDefaultBranch) return 'This is its repository’s default branch.';
  if (!state.headRepoCanWrite) return 'You need write permission to the branch’s repository.';
}

/** What `headPushAccess` reads: the PR read's own fields. Undefined fields were not read, and never grant access. */
export interface HeadPushInput {
  state: string;
  /** The base repository. */
  archived: boolean;
  repository: string;
  canWrite: boolean;
  headRepo: string | null;
  headRepoArchived?: boolean;
  headBranchExists?: boolean;
  isCrossRepository?: boolean;
  /** The head repository's `viewerPermission`: null when GitHub reports none, undefined when not read. */
  headRepoPermission?: string | null;
  maintainerCanModify?: boolean;
}
const WRITE_PERMISSIONS = ['WRITE', 'MAINTAIN', 'ADMIN'];
/**
 * Whether this sign-in can commit to the PR's head branch, and the one-line reason when it can't (#405, Permissions):
 * - the PR author or a collaborator with write access to the head repository can, subject to branch protection, which
 *   GitHub checks at the write;
 * - on a fork, a maintainer (write access to the base repository) can only when the author allows edits from
 *   maintainers;
 * - nobody can on a merged or closed PR, an archived repository, or a deleted branch.
 * Not `canUpdateBranch`, which is GitHub's answer for merging the base into the branch. Fails closed: a field the read
 * did not return means no.
 */
export function headPushAccess(input: HeadPushInput): { canPush: boolean; reason?: string } {
  const no = (reason: string) => ({ canPush: false, reason });
  if (input.archived) return no('This repository is archived.');
  if (input.state !== 'OPEN') return no(input.state === 'MERGED' ? 'This PR is merged.' : 'This PR is closed.');
  if (!input.headRepo) return no('The PR’s branch is in a repository that no longer exists.');
  if (input.headRepoArchived) return no('The branch’s repository is archived.');
  if (input.headBranchExists === false) return no('The PR’s branch was deleted.');
  if (input.isCrossRepository === undefined || input.headRepoPermission === undefined)
    return no('Refresh this PR to check whether you can commit to its branch.');
  if (WRITE_PERMISSIONS.includes(input.headRepoPermission ?? '')) return { canPush: true };
  if (!input.isCrossRepository) return no(`You need write access to ${input.repository} to commit to this branch.`);
  if (input.canWrite && input.maintainerCanModify === true) return { canPush: true };
  if (input.canWrite)
    return no('This PR is from a fork, and its author doesn’t allow edits from maintainers, so you can’t commit to its branch.');
  return no('This PR is from a fork you can’t push to.');
}

/**
 * How a close that failed after posting its comment begins its message (`PrCloseCommentPosted`). Errors reach the
 * renderer through IPC as their message alone, so this fixed opening carries the service's `commentPosted` field.
 */
export const COMMENT_POSTED = 'Your comment was posted, but GitHub did not close the PR:';
/** Whether a failed close already posted its comment: then Retry must not send it again. */
export function closeCommentPosted(error: unknown): boolean {
  if ((error as { commentPosted?: unknown } | null)?.commentPosted === true) return true;
  return (error instanceof Error ? error.message : String(error)).includes(COMMENT_POSTED);
}
/** Where a PR action's failure is kept: under the PR the reader acted on, whatever URL GitHub's state reports for it. */
export const prActionFailureKey = (memberUrl: string, action: string) => `pr-action:${memberUrl}:${action}`;

/** Close PR: the request, with the optional comment trimmed (empty means none). */
export function closeRequest(
  state: { account: string; url: string; headSha: string; baseSha: string; baseBranch: string },
  comment: string
): { account: string; kind: 'close'; url: string; revisions: { url: string; headSha: string; baseSha: string; baseBranch: string }[]; comment?: string } {
  const body = comment.trim();
  return {
    account: state.account,
    kind: 'close',
    url: state.url,
    revisions: [{ url: state.url, headSha: state.headSha, baseSha: state.baseSha, baseBranch: state.baseBranch }],
    ...(body ? { comment: body } : {}),
  };
}
export function closeConfirmation(member: { number: number; title: string; repo: string }): { title: string; body: string; action: string } {
  return {
    title: `Close #${member.number}?`,
    body: `${member.repo} #${member.number} “${member.title}” closes without merging. You can reopen it later.`,
    action: 'Close PR',
  };
}

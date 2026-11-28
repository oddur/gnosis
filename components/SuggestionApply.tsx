import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { GitCommitHorizontal, ListPlus, ListMinus, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { toast } from './ui/toast';
import { BranchBadge } from './EntityBadge';
import { GitHubScopePrompt } from './GitHubScopePrompt';
import { DiffRows, EditDiffView, SuggestionActionsContext } from './SuggestionDiff';
import { DiscardEditsDialog } from './QuickEdit';
import { editsSummary, STAGED_EDIT_STALE } from '../lib/staged-edits';
import { stagedEdits, useStagedEdits } from '../lib/staged-edits-client';
import { useCommandScope } from '../lib/command-center';
import { githubWriteError, WORKFLOW_WRITE_MESSAGE } from '../lib/github-access';
import type { GitHubReviewComment, GitHubReviewThread } from '../lib/review-threads';
import { parseSuggestions } from '../lib/suggestions';
import {
  batchProblem,
  batchSummary,
  suggestionApplyProblem,
  threadSuggestion,
  EDIT_CHANGED,
  SUGGESTION_CHANGED,
  SUGGESTION_HEAD_MOVED,
  type SuggestionCommitPreview,
  type SuggestionPick,
} from '../lib/suggestion-commit';
import {
  pushAccess,
  suggestionBatch,
  useAppliedSuggestion,
  usePushAccess,
  useSuggestionBatch,
  useSuggestionScope,
  type PushAccess,
  type SuggestionScope,
} from '../lib/suggestion-batch';

/**
 * Applying other people's suggestions (#405, phases 3 and 4): Apply and Add to batch under a thread's suggestion, the
 * confirmation that commits, and the batch bar. Main (src/pr-commit-service.ts) reads everything again from GitHub and
 * makes the commit; nothing here commits without the confirmation, and the confirmation has no single-key commit.
 *
 * Quick edits (phase 6, components/QuickEdit.tsx) share the bar and the confirmation: staged edits and batched
 * suggestions commit together, as one commit, through the same service and its digest check.
 */

/**
 * Gives a thread comment's suggestion blocks their actions, when this sign-in may commit to the PR's branch. The
 * confirmation lives here, outside the Markdown, so neither a re-render of the comment nor a change in access closes
 * it: a lost access shows inside it instead.
 */
export function ThreadSuggestionActions({
  prUrl,
  thread,
  comment,
  children,
}: {
  prUrl: string;
  thread: GitHubReviewThread;
  comment: GitHubReviewComment;
  children: ReactNode;
}) {
  const scope = useSuggestionScope(prUrl);
  const access = usePushAccess(scope);
  const [confirming, setConfirming] = useState<number>();
  const count = parseSuggestions(comment.body).length;
  // Absent while access is unknown, and for anyone who could never commit here (a reader, a closed PR).
  const shown = !!scope && !!access && (access.canPush || access.explain);
  const render = useCallback(
    (block: number) =>
      scope && (
        <SuggestionActions
          scope={scope}
          thread={thread}
          comment={comment}
          block={block}
          count={count}
          access={access}
          onApply={() => setConfirming(block)}
        />
      ),
    [scope, thread, comment, count, access]
  );
  return (
    <SuggestionActionsContext.Provider value={shown ? render : undefined}>
      {children}
      {scope && confirming !== undefined && (
        <SuggestionCommitDialog
          prUrl={prUrl}
          scope={scope}
          access={access}
          picks={[{ threadId: thread.id, commentId: comment.id, block: confirming }]}
          onClose={() => setConfirming(undefined)}
        />
      )}
    </SuggestionActionsContext.Provider>
  );
}

function SuggestionActions({
  scope,
  thread,
  comment,
  block,
  count,
  access,
  onApply,
}: {
  scope: SuggestionScope;
  thread: GitHubReviewThread;
  comment: GitHubReviewComment;
  block: number;
  count: number;
  access: PushAccess | undefined;
  onApply: () => void;
}) {
  const batch = useSuggestionBatch(scope);
  const applied = useAppliedSuggestion(scope, { commentId: comment.id, block });
  const label = count > 1 ? `Alternative ${block + 1} of ${count}` : undefined;
  if (applied)
    return (
      <div className="comment-suggestion-actions" data-suggestion-applied={applied}>
        {label && <span className="comment-suggestion-label">{label}</span>}
        <span role="status">
          Applied in <code>{applied.slice(0, 7)}</code>
        </span>
      </div>
    );
  const problem = access?.canPush ? suggestionApplyProblem(thread, comment, block) : access?.reason;
  const suggestion = problem ? undefined : threadSuggestion(thread, comment, block);
  const pick: SuggestionPick = { threadId: thread.id, commentId: comment.id, block };
  const inBatch = batch.some((s) => s.commentId === comment.id && s.block === block);
  const batchReason = suggestion && !inBatch ? batchProblem(batch, suggestion) : undefined;
  return (
    <div className="comment-suggestion-actions" data-suggestion-actions={block}>
      {label && <span className="comment-suggestion-label">{label}</span>}
      <Button
        size="sm"
        variant="outline"
        data-suggestion-apply
        // aria-disabled, not disabled: the reason stays in its tooltip and the button keeps its place in the tab order.
        aria-disabled={problem ? true : undefined}
        data-unavailable={problem ? '' : undefined}
        title={problem ?? 'Review the change, then commit it to the PR’s branch'}
        onClick={() => {
          if (!problem) onApply();
        }}
      >
        <GitCommitHorizontal size={14} aria-hidden="true" />
        Apply…
      </Button>
      {inBatch ? (
        <Button size="sm" variant="ghost" data-suggestion-batch="remove" onClick={() => suggestionBatch.remove(scope, [pick])}>
          <ListMinus size={14} aria-hidden="true" />
          Remove from batch
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          data-suggestion-batch="add"
          aria-disabled={problem || batchReason ? true : undefined}
          data-unavailable={problem || batchReason ? '' : undefined}
          title={problem ?? batchReason ?? 'Collect it with other suggestions into one commit'}
          onClick={() => {
            if (suggestion && !batchReason) suggestionBatch.add(scope, suggestion);
          }}
        >
          <ListPlus size={14} aria-hidden="true" />
          Add to batch
        </Button>
      )}
      {(problem || batchReason) && (
        <p className="comment-suggestion-reason" data-suggestion-reason>
          {problem ?? batchReason}
        </p>
      )}
    </div>
  );
}

type DialogState =
  | { kind: 'loading' }
  | { kind: 'ready'; preview: SuggestionCommitPreview }
  | { kind: 'refused'; message: string; moved: boolean; workflow: boolean };

/**
 * The confirmation, the only place that commits: the exact diff main will commit, the branch and repository, an
 * editable message, and what a commit does to the PR. A head that moves after it opened commits nothing.
 */
export function SuggestionCommitDialog({
  prUrl,
  scope,
  access,
  picks,
  edits,
  onClose,
}: {
  prUrl: string;
  scope: SuggestionScope;
  /** The latest push access. Lost while the dialog is open: it says why, and Commit stays disabled. */
  access: PushAccess | undefined;
  picks: SuggestionPick[];
  /** Files whose staged edits commit too. Main reads the edits themselves from its own store. */
  edits?: string[];
  onClose: () => void;
}) {
  const lost = access && !access.canPush ? (access.reason ?? 'You can’t commit to this PR’s branch.') : undefined;
  const [state, setState] = useState<DialogState>({ kind: 'loading' });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<DialogState & { kind: 'refused' }>();
  const messageId = useId();
  const epoch = useRef(0);
  const [editPaths, setEditPaths] = useState(edits);
  const typed = useRef(false);
  const picksKey = JSON.stringify([picks, editPaths]);
  const load = useCallback(() => {
    const run = ++epoch.current;
    setState({ kind: 'loading' });
    setFailure(undefined);
    window.electronAPI
      .previewSuggestionCommit({ prUrl, picks, ...(editPaths?.length ? { edits: editPaths } : {}) })
      .then((preview) => {
        if (run !== epoch.current) return;
        setState({ kind: 'ready', preview });
        // The default follows what's committed, until you type your own.
        if (!typed.current) setMessage(preview.message);
      })
      .catch((error: unknown) => {
        if (run === epoch.current) setState(refusal(error));
      });
    // Picks are compared by value: the dialog loads once per set.
  }, [prUrl, picksKey]);
  useEffect(() => {
    load();
    return () => {
      epoch.current++;
    };
  }, [load]);
  /** Check again: with edits, from main's staged list as it is now, not the set the confirmation opened with. */
  async function recheck() {
    if (!editPaths?.length) {
      load();
      return;
    }
    try {
      const list = await stagedEdits.refresh(scope);
      const next = list.filter((edit) => !edit.stale).map((edit) => edit.path);
      if (!next.length && !picks.length) {
        setState({ kind: 'refused', message: 'Nothing left to commit.', moved: false, workflow: false });
        return;
      }
      if (JSON.stringify(next) === JSON.stringify(editPaths)) load();
      else setEditPaths(next);
    } catch (error) {
      setState(refusal(error));
    }
  }
  const preview = state.kind === 'ready' ? state.preview : undefined;
  const count = preview?.files.reduce((n, f) => n + f.suggestions.length, 0) ?? picks.length;
  const editCount = preview?.files.filter((f) => f.edit).length ?? editPaths?.length ?? 0;
  const title = editCount
    ? count
      ? 'Review and commit'
      : editCount === 1
        ? 'Commit your edit'
        : `Commit your edits in ${editCount} files`
    : count === 1
      ? 'Apply suggestion'
      : `Apply ${count} suggestions`;
  async function commit() {
    if (!preview || busy || !message.trim() || preview.needsWorkflow || lost) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await window.electronAPI.commitSuggestions({
        prUrl,
        picks,
        ...(editPaths?.length ? { edits: editPaths } : {}),
        headSha: preview.headSha,
        message,
        digest: preview.digest,
      });
      if (picks.length) suggestionBatch.markApplied(scope, picks, result.oid);
      // Main removed the committed edits; the rest are on the old head now.
      if (editPaths?.length) void stagedEdits.refresh(scope).catch(() => undefined);
      pushAccess.expire(scope);
      toast.add({
        title: `Committed ${result.oid.slice(0, 7)} to ${preview.headBranch}`,
        description: result.unresolved.length
          ? `${result.unresolved.length === 1 ? 'A thread' : `${result.unresolved.length} threads`} couldn’t be resolved. Resolve ${result.unresolved.length === 1 ? 'it' : 'them'} on GitHub.`
          : 'Checks run again for the new commit.',
        type: 'success',
      });
      onClose();
    } catch (error) {
      setFailure(refusal(error));
    } finally {
      setBusy(false);
    }
  }
  const shown = failure ?? (state.kind === 'refused' ? state : undefined);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="review-submit-dialog suggestion-commit-dialog" showCloseButton={!busy}>
        <DialogHeader className="review-submit-header">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div className="submission-destination">
              {preview ? (
                <span>
                  Commits to <BranchBadge branch={preview.headBranch} repo={preview.headRepo} /> in{' '}
                  <code>{preview.headRepo}</code>
                </span>
              ) : (
                <span>Checking the PR’s branch and files on GitHub…</span>
              )}
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="review-submit-body suggestion-commit-body">
          {lost && (
            <div className="suggestion-commit-refusal" role="alert" data-suggestion-refusal="access">
              <p>{lost}</p>
            </div>
          )}
          {shown && (
            <div className="suggestion-commit-refusal" role="alert" data-suggestion-refusal={shown.moved ? 'moved' : shown.workflow ? 'workflow' : ''}>
              {shown.workflow ? (
                <GitHubScopePrompt message={WORKFLOW_WRITE_MESSAGE} disabled={busy} />
              ) : (
                <p>
                  {shown.moved
                    ? `${shown.message.includes(EDIT_CHANGED) ? EDIT_CHANGED : shown.message.includes(SUGGESTION_CHANGED) ? SUGGESTION_CHANGED : SUGGESTION_HEAD_MOVED}${editPaths?.length ? ' Your edits are kept.' : picks.length > 1 ? ' Your batch is kept.' : ''}`
                    : shown.message}
                </p>
              )}
              {shown.moved && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void recheck()}>
                  Check again
                </Button>
              )}
            </div>
          )}
          {preview?.needsWorkflow && !shown?.workflow && (
            <div data-workflow-push-warning>
              <GitHubScopePrompt message={WORKFLOW_WRITE_MESSAGE} disabled={busy} />
            </div>
          )}
          {preview && (
            <>
              <ul className="conflict-confirm-facts">
                <li>
                  Commits only if the branch is still at <code>{preview.headSha.slice(0, 7)}</code>. Checks run again.
                </li>
                <li>Approvals may be dismissed if the repository requires it.</li>
                {count > 0 && <li>{count === 1 ? 'The thread is resolved after the commit.' : 'Each thread is resolved after the commit.'}</li>}
                {editCount > 0 && <li>Committed edits leave this computer’s staged edits.</li>}
              </ul>
              {preview.files.map((file) => (
                <section key={file.path} className="suggestion-commit-file" aria-label={file.path}>
                  <h3>
                    <code>{file.path}</code>
                  </h3>
                  {file.suggestions.map((s) => (
                    <div key={`${s.commentId}:${s.block}`} className="comment-suggestion" data-suggestion="diff">
                      <span>
                        {s.startLine === s.line ? `Line ${s.line}` : `Lines ${s.startLine}–${s.line}`}
                        {s.author && <span className="comment-suggestion-detail"> · from @{s.author}</span>}
                      </span>
                      <DiffRows rows={s.rows} />
                    </div>
                  ))}
                  {file.edit && (
                    <div className="suggestion-commit-edit" data-commit-edit={file.path}>
                      <span className="comment-suggestion-detail">
                        Your edit · <ins>+{file.edit.added}</ins> <del>−{file.edit.removed}</del>
                      </span>
                      <EditDiffView diff={file.edit} />
                    </div>
                  )}
                </section>
              ))}
              <div className="review-submit-message">
                <label htmlFor={messageId}>Commit message</label>
                <textarea
                  id={messageId}
                  value={message}
                  maxLength={10_000}
                  rows={4}
                  disabled={busy}
                  // The message, not Commit, has focus: no single key commits.
                  autoFocus
                  onChange={(e) => {
                    typed.current = true;
                    setMessage(e.target.value);
                  }}
                />
              </div>
            </>
          )}
        </div>
        <DialogFooter className="review-submit-footer">
          <span className="review-submit-hint">Nothing is committed until you select Commit.</span>
          <div>
            <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button
              size="sm"
              data-suggestion-commit
              disabled={!preview || busy || !message.trim() || preview.needsWorkflow || !!shown?.moved || !!lost}
              onClick={() => void commit()}
            >
              {busy ? 'Committing…' : preview ? `Commit to ${preview.headBranch}` : 'Commit'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function refusal(error: unknown): DialogState & { kind: 'refused' } {
  const mapped = githubWriteError(error);
  return {
    kind: 'refused',
    message: mapped.message,
    // Either way nothing was committed, and Check again shows the PR as it is now. A stale edit is not: it needs
    // re-applying in its file first.
    moved:
      !mapped.message.includes(STAGED_EDIT_STALE) &&
      (mapped.message.includes(SUGGESTION_HEAD_MOVED) || mapped.message.includes(SUGGESTION_CHANGED) || mapped.message.includes(EDIT_CHANGED)),
    workflow: mapped.workflowPermission || mapped.message === WORKFLOW_WRITE_MESSAGE,
  };
}

/**
 * "Edits in 3 files · 2 suggestions in 1 file · Review and commit…", for each PR with staged edits or a batch: one bar,
 * one confirmation and one commit for both. `heads` are the heads the reader sees, so edits made on another head are
 * checked against them.
 */
export function SuggestionBatchBar({ urls, heads }: { urls: readonly string[]; heads?: Readonly<Record<string, string>> }) {
  return (
    <>
      {urls.map((url) => (
        <OneBatchBar key={url} prUrl={url} headSha={heads?.[url]} several={urls.length > 1} />
      ))}
    </>
  );
}
function OneBatchBar({ prUrl, headSha, several }: { prUrl: string; headSha?: string; several: boolean }) {
  const scope = useSuggestionScope(prUrl);
  const batch = useSuggestionBatch(scope);
  const edits = useStagedEdits(scope, headSha);
  const fresh = edits.filter((edit) => !edit.stale);
  const stale = edits.length - fresh.length;
  const access = usePushAccess(batch.length || edits.length ? scope : undefined);
  // The batch and the edits as they were when the bar opened the confirmation: it shows and commits that set.
  const [confirming, setConfirming] = useState<{ picks: SuggestionPick[]; edits: string[] }>();
  const [discarding, setDiscarding] = useState(false);
  // Each bar registers its own command: another view unmounting never takes this one's away.
  const commandScope = useId();
  const number = prUrl.split('/').pop();
  const committable = batch.length + fresh.length > 0;
  const open = () => {
    if (!committable) return;
    setConfirming({
      picks: batch.map(({ threadId, commentId, block }) => ({ threadId, commentId, block })),
      edits: fresh.map((edit) => edit.path),
    });
  };
  const suffix = several ? ` · PR #${number}` : '';
  useCommandScope(
    `suggestion-batch:${commandScope}`,
    [
      ...(committable
        ? [
            {
              id: `suggestion-batch:${prUrl}`,
              icon: GitCommitHorizontal,
              label: fresh.length ? `Review and commit edits${suffix}` : `Commit suggestion batch${suffix}`,
              keywords: 'suggestions batch apply commit review quick edits staged',
              group: 'Suggestions',
              afterClose: true,
              perform: open,
            },
          ]
        : []),
      ...(edits.length
        ? [
            {
              id: `staged-edits-discard:${prUrl}`,
              icon: Trash2,
              label: `Discard edits…${suffix}`,
              keywords: 'quick edits discard staged uncommitted',
              group: 'Suggestions',
              afterClose: true,
              perform: () => setDiscarding(true),
            },
          ]
        : []),
    ]
  );
  const dialog = scope && confirming && (
    <SuggestionCommitDialog
      prUrl={prUrl}
      scope={scope}
      access={access}
      picks={confirming.picks}
      edits={confirming.edits}
      onClose={() => setConfirming(undefined)}
    />
  );
  const discard = scope && discarding && <DiscardEditsDialog scope={scope} onClose={() => setDiscarding(false)} />;
  if (!scope || (!batch.length && !edits.length))
    return (
      <>
        {dialog}
        {discard}
      </>
    );
  const parts = [
    fresh.length ? editsSummary(fresh.length) : '',
    batch.length ? batchSummary(batch) : '',
    stale ? `${stale === 1 ? '1 edit' : `${stale} edits`} to re-apply` : '',
  ].filter(Boolean);
  return (
    <div className="suggestion-batch-bar" role="region" aria-label="Edits and suggestions to commit" data-suggestion-batch-bar={prUrl}>
      <span>
        {several && <strong>PR #{number} · </strong>}
        {parts.join(' · ')}
      </span>
      <Button
        size="sm"
        data-suggestion-batch-commit
        aria-disabled={committable ? undefined : true}
        title={committable ? undefined : 'Re-apply your edits in their files first.'}
        onClick={open}
      >
        {fresh.length ? 'Review and commit…' : 'Commit…'}
      </Button>
      {batch.length > 0 && (
        <Button size="sm" variant="ghost" onClick={() => scope && suggestionBatch.clear(scope)}>
          {edits.length ? 'Clear batch' : 'Clear'}
        </Button>
      )}
      {edits.length > 0 && (
        <Button size="sm" variant="ghost" data-staged-edits-discard onClick={() => setDiscarding(true)}>
          Discard edits…
        </Button>
      )}
      {dialog}
      {discard}
    </div>
  );
}

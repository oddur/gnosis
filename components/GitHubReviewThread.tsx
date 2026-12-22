import { createPortal } from 'react-dom';
import { Button } from './ui/button';
import { MarkdownCommentEditor } from './MarkdownCommentEditor';
import { GitHubAuthor } from './GitHubAuthor';
import { readSessionDraft, useSessionDraft, useSessionDraftId, writeSessionDraft } from '../lib/session-drafts';
import { useContext, useId, useState, useRef, useEffect } from 'react';
import { EditorPrContext } from '../lib/open-in-editor';
import { OpenInEditorThreadAction } from './OpenInEditor';
import { optimisticWrite, useWriteInFlight } from '../lib/write-failures';
import { WriteFailureNotice } from './WriteFailureNotice';
import { MessageSquare, Check, ChevronRight } from 'lucide-react';
import { CommentMarkdown } from './CommentMarkdown';
import { replyDraftSent, useKeptReplyDraft } from '../lib/notification-drafts';
import { timeAgo } from '../lib/utils';
import { hasSuggestion, threadSuggestionTarget } from '../lib/suggestions';
import { ThreadSuggestionActions } from './SuggestionApply';
import {
  isPendingComment,
  minimizedLabel,
  type GitHubReviewComment,
  type GitHubReviewThread as Thread,
  type ReviewThreadAction,
  type ReviewCommentAction,
} from '../lib/review-threads';

/**
 * What a reply or an edit may start a suggestion from: the thread's lines, unless the thread is outdated, when the lines
 * it was written on may no longer be in the file. Rendering still uses them: that diff is what the suggestion said.
 */
const suggestionSourceOf = (thread: Thread, lines: readonly string[] | undefined) =>
  lines && !thread.isOutdated ? { lines } : undefined;

/** Outside a background workspace tab: the reader sees this box, or it is not in a workspace panel at all. */
export const inFrontPanel = (element: Element | null) => {
  const panel = element?.closest('.workspace-panel');
  return !panel || panel.getAttribute('data-workspace-active') === 'true';
};

/** A comment hidden on GitHub stays collapsed behind its reason, as on GitHub. */
export function HiddenComment({ comment }: { comment: Pick<GitHubReviewComment, 'body' | 'minimizedReason'> }) {
  return (
    <details className="github-comment-hidden">
      <summary>{minimizedLabel(comment)}</summary>
      <CommentMarkdown>{comment.body}</CommentMarkdown>
    </details>
  );
}

interface Props {
  thread: Thread;
  /** The PR the thread is on. With it, a suggestion offers Apply and Add to batch when you can commit to its branch (#405). */
  prUrl?: string;
  expanded?: boolean;
  reason?: string;
  onResolvedNext?: () => void;
  actionContainer?: HTMLElement | null;
  onOpenFeedback?: () => void;
  onCommentAction?: (commentId: string, action: ReviewCommentAction['action'], body?: string) => Promise<void>;
  onAction?: (action: ReviewThreadAction['action'], body?: string) => Promise<void>;
}

export function GitHubReviewThread({
  thread,
  prUrl,
  reason,
  onAction,
  onCommentAction,
  expanded,
  onResolvedNext,
  actionContainer,
  onOpenFeedback,
}: Props) {
  const [replying, setReplying] = useSessionDraft(`thread-replying:${thread.id}`, false);
  const [draft, setDraft] = useSessionDraft(`thread-reply:${thread.id}`, '');
  const draftId = useSessionDraftId(`thread-reply:${thread.id}`);
  const replyingId = useSessionDraftId(`thread-replying:${thread.id}`);
  // A reply from a notification that GitHub refused comes back here as a draft.
  useKeptReplyDraft(
    `thread:${thread.id}`,
    (text) => { setDraft((current) => (current.trim() ? current : text)); setReplying(true); },
    (text) => { if (draft.trim() === text.trim()) { setDraft(''); setReplying(false); } },
    () => inFrontPanel(root.current)
  );
  // One reply per thread at a time: a second one waits until GitHub answers the first.
  const replySending = useWriteInFlight(`thread-reply:${thread.id}`);
  // Writes show at once: main applies them to the thread before GitHub answers, and rolls them back on failure.
  // Nothing here waits, so the controls stay available; a failure brings the typed text back with Retry.
  // Only an explicit Reply should take focus. Restoring a saved thread must not redirect a navigation.
  const [focusReply, setFocusReply] = useState(false);
  const replyForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!focusReply || !replying || !actionContainer) return;
    const frame = requestAnimationFrame(() => replyForm.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [focusReply, replying, actionContainer]);
  const inputId = useId();
  const root = useRef<HTMLDetailsElement>(null);
  // The thread can move between an inline diff and the index while an edit is in progress.
  const [editId, setEditing] = useSessionDraft<string | undefined>(`thread-editing:${thread.id}`, undefined);
  const editing = onCommentAction && thread.comments.some(c => c.id === editId && c.viewerCanUpdate) ? editId : undefined;
  const [focusEdit, setFocusEdit] = useState(false);
  const [deleting, setDeleting] = useState<string>();
  const [editBody, setEditBody] = useSessionDraft(`thread-edit:${thread.id}`, '');
  function changeComment(id: string, action: ReviewCommentAction['action']) {
    if (!onCommentAction) return;
    const body = action === 'edit' ? editBody : undefined;
    if (action === 'edit' && !body?.trim()) return;
    void optimisticWrite({
      key: `comment-change:${id}`,
      action: action === 'edit' ? 'comment-edit' : 'comment-delete',
      body,
      clear: () => {
        setEditing(undefined);
        setDeleting(undefined);
        if (action === 'edit') setEditBody('');
      },
      restore: (text) => {
        setEditing(id);
        setEditBody(text);
      },
      write: () => onCommentAction(id, action, body),
    });
  }
  function act(action: ReviewThreadAction['action'], advance = false) {
    if (!onAction) return;
    if (action === 'reply') {
      const body = draft;
      if (!body.trim()) return;
      void optimisticWrite({
        key: `thread-reply:${thread.id}`,
        action: 'thread-reply',
        body,
        clear: () => {
          setDraft('');
          setReplying(false);
        },
        // Written by id: the thread may have remounted since, for example after the file was collapsed and
        // expanded. Text typed since stays; the failed reply is kept in the notice and sent again by Retry.
        restore: (text) => {
          const current = readSessionDraft(draftId);
          if (typeof current !== 'string' || !current.trim()) writeSessionDraft(draftId, text);
          writeSessionDraft(replyingId, true);
        },
        write: async () => {
          await onAction('reply', body);
          // A kept notification draft with this text is sent now; other boxes stop offering it.
          replyDraftSent(`thread:${thread.id}`, body);
        },
      });
      return;
    }
    // The thread shows its new state at once. "Resolve & next" moves on once GitHub accepted it, so a failure stays
    // beside the thread it belongs to.
    void optimisticWrite({
      key: `thread-state:${thread.id}`,
      action: action === 'resolve' ? 'thread-resolve' : 'thread-unresolve',
      write: async () => {
        await onAction(action);
        if (advance) onResolvedNext?.();
      },
    });
  }
  const actionButton = (label: string, onClick: () => void, primary = false) =>
    actionContainer ? (
      <Button size="sm" variant={primary ? 'default' : 'outline'} onClick={onClick}>
        {label}
      </Button>
    ) : (
      <button data-reply={label === 'Reply' || undefined} onClick={onClick}>
        {label}
      </button>
    );
  // Open in editor (#405 phase 2), inside a PR's diff: the thread's file at its line.
  const editorPr = useContext(EditorPrContext);
  const editorLine = thread.line ?? thread.startLine;
  const actions = (
    <div className="github-thread-actions" aria-label="Thread actions">
      {onOpenFeedback && actionButton('Address feedback', onOpenFeedback)}
      {editorPr && editorLine && thread.diffSide !== 'LEFT' && (
        <OpenInEditorThreadAction target={{ ...editorPr, path: thread.path, line: editorLine }} large={!!actionContainer} />
      )}
      {!replying && actionButton('Reply', () => { setFocusReply(true); setReplying(true); })}
      {replying && actionContainer && (
        <>
          <Button size="sm" type="submit" form={`${inputId}-form`} disabled={!draft.trim() || replySending}
            title={replySending ? 'Your previous reply is still sending.' : undefined}>
            Reply on GitHub
          </Button>
          {actionButton('Cancel', () => setReplying(false))}
        </>
      )}
      {((thread.isResolved && thread.viewerCanUnresolve) || (!thread.isResolved && thread.viewerCanResolve)) &&
        actionButton(
          thread.isResolved ? 'Reopen thread' : 'Resolve thread',
          () => act(thread.isResolved ? 'unresolve' : 'resolve')
        )}
      {onResolvedNext &&
        !thread.isResolved &&
        thread.viewerCanResolve &&
        actionButton('Resolve & next', () => act('resolve', true), true)}
    </div>
  );
  const first = thread.comments.length ? thread.comments[0] : undefined;
  const pendingCount = thread.comments.filter(isPendingComment).length;
  const published = thread.comments.length - pendingCount;
  return (
    <details
      ref={root}
      className="github-thread"
      data-thread-id={thread.id}
      data-resolved={thread.isResolved}
      data-sending={thread.sending}
      open={expanded ?? !thread.isResolved}
    >
      <summary>
        <ChevronRight className="github-thread-chevron" size={12} aria-hidden="true" />
        <MessageSquare size={14} aria-hidden="true" />
        <span>
          <span className="github-thread-author">{first?.author?.login ?? 'GitHub'} · </span>{published}{' '}
          {published === 1 ? 'comment' : 'comments'}
          {pendingCount > 0 && ` · ${pendingCount} pending`}
        </span>
        <span className="github-thread-state">
          {thread.sending === 'resolving' ? (
            <span className="github-sending" role="status">Resolving…</span>
          ) : thread.sending === 'reopening' ? (
            <span className="github-sending" role="status">Reopening…</span>
          ) : thread.isResolved ? (
            <span className="github-thread-resolution">
              <Check size={13} aria-hidden="true" />
              Resolved
            </span>
          ) : published ? (
            'Unresolved'
          ) : (
            'Not submitted'
          )}
          {thread.isOutdated ? ' · Earlier revision' : ''}
        </span>
      </summary>
      {reason && <p className="github-thread-reason">{reason}</p>}
      <div className="github-thread-comments">
        {thread.comments.map((comment) => (
          <article key={comment.id} data-pending={isPendingComment(comment) || undefined} data-sending={comment.sending}>
            <header>
              <strong>{comment.author ? <GitHubAuthor login={comment.author.login} bot={comment.author.__typename === 'Bot'} /> : 'Deleted account'}</strong>
              {comment.sending ? (
                // The reader's write, before GitHub confirmed it. A new comment has no URL yet; an edited one keeps its own.
                <span className="github-sending" role="status">{comment.url ? 'Saving…' : 'Sending…'}</span>
              ) : isPendingComment(comment) ? (
                <span className="github-comment-pending" title="Only you can see this comment until you submit your review on GitHub">
                  Pending · not submitted
                </span>
              ) : (
                <time dateTime={comment.createdAt} title={new Date(comment.createdAt).toLocaleString()}>
                  {timeAgo(comment.createdAt)}
                </time>
              )}
              {comment.url && <button data-pr-link={comment.url} onClick={() => void window.electronAPI.openExternal(comment.url)}>On GitHub</button>}
            </header>
            {editing === comment.id ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  changeComment(comment.id, 'edit');
                }}
              >
                <label htmlFor={`${inputId}-edit`}>Edit your comment</label>
                <MarkdownCommentEditor
                  id={`${inputId}-edit`}
                  value={editBody}
                  onValueChange={setEditBody}
                  suggestionSource={suggestionSourceOf(thread, threadSuggestionTarget(thread, comment))}
                  maxLength={65536}
                  rows={3}
                  autoFocus={focusEdit}
                />
                <div className="github-thread-actions">
                  <button disabled={!editBody.trim()}>Save changes</button>
                  <button type="button" onClick={() => setEditing(undefined)}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : comment.isMinimized ? (
              <HiddenComment comment={comment} />
            ) : prUrl && onAction && hasSuggestion(comment.body) ? (
              <ThreadSuggestionActions prUrl={prUrl} thread={thread} comment={comment}>
                <CommentMarkdown suggestion={threadSuggestionTarget(thread, comment)}>{comment.body}</CommentMarkdown>
              </ThreadSuggestionActions>
            ) : (
              <CommentMarkdown suggestion={threadSuggestionTarget(thread, comment)}>{comment.body}</CommentMarkdown>
            )}
            <WriteFailureNotice failureKey={`comment-change:${comment.id}`} className="github-thread-error" />
            {onCommentAction && !editing && !comment.sending && (
              <div className="github-thread-actions">
                {comment.viewerCanUpdate && (
                  <button
                   
                    onClick={() => {
                      setFocusEdit(true);
                      setEditing(comment.id);
                      setEditBody(comment.body);
                      setDeleting(undefined);
                    }}
                  >
                    Edit
                  </button>
                )}
                {comment.viewerCanDelete &&
                  (deleting === comment.id ? (
                    <>
                      <span>Delete this comment from GitHub?</span>
                      <button onClick={() => changeComment(comment.id, 'delete')}>
                        Delete comment
                      </button>
                      <button onClick={() => setDeleting(undefined)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button onClick={() => setDeleting(comment.id)}>
                      Delete
                    </button>
                  ))}
              </div>
            )}
          </article>
        ))}
      </div>
      {onAction && (actionContainer ? createPortal(actions, actionContainer) : actions)}
      {onAction && replying && (
        <form
          id={`${inputId}-form`}
          ref={replyForm}
          onSubmit={(e) => {
            e.preventDefault();
            act('reply');
          }}
        >
          <label htmlFor={inputId}>Reply to this GitHub thread</label>
          <MarkdownCommentEditor
            id={inputId}
            value={draft}
            onValueChange={setDraft}
            rows={3}
            maxLength={65536}
            // A reply's suggestion applies to the thread's lines, which its first comment was written on.
            suggestionSource={suggestionSourceOf(thread, thread.comments[0] && threadSuggestionTarget(thread, thread.comments[0]))}
            autoFocus={focusReply}
          />
          {!actionContainer && (
            <div className="github-thread-actions">
              <button type="submit" disabled={!draft.trim() || replySending}
            title={replySending ? 'Your previous reply is still sending.' : undefined}>
                Reply on GitHub
              </button>
              <button type="button" onClick={() => setReplying(false)}>
                Cancel
              </button>
            </div>
          )}
        </form>
      )}
      <WriteFailureNotice failureKey={`thread-reply:${thread.id}`} className="github-thread-error" />
      <WriteFailureNotice failureKey={`thread-state:${thread.id}`} className="github-thread-error" />
    </details>
  );
}

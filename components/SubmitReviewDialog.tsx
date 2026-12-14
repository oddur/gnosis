import { DockTabs, useReviewDock } from './ReviewDock';
import { CommentMarkdown } from './CommentMarkdown';
import { MarkdownCommentEditor } from './MarkdownCommentEditor';
import { CommitBadge } from './EntityBadge';
import { useSessionDraft } from '../lib/session-drafts';
import { useState, useEffect, useRef, useCallback, useId, useLayoutEffect } from 'react';
import { ChangesDraftComment } from './ChangesDraftComment';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CircleAlert,
  CircleCheck,
  ExternalLink,
  FileCode2,
  MessageSquare,
  X,
} from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { PendingReviewComment, ReviewEvent } from '@/lib/types';
import { writeErrorDetail } from '@/lib/write-failures';
import { failureTitle } from '@/lib/optimistic-patches';
import { draftSuggestionTarget } from '@/lib/suggestions';

interface Props {
  open: boolean;
  docked?: boolean;
  selected?: string;
  focusDraft?: { id?: string };
  onInspect?: (draft: PendingReviewComment) => void;
  stale?: boolean;
  onOpenChange: (open: boolean) => void;
  comments: PendingReviewComment[];
  prUrl: string;
  prTitle: string;
  headSha?: string;
  isOwnPr: boolean;
  onEditComment?: (id: string, body: string) => void | Promise<void>;
  onRemoveComment?: (id: string) => void | Promise<void>;
  onSubmit: (event: ReviewEvent, body: string) => Promise<{ reviewUrl: string; droppedCommentCount: number }>;
}

export function SubmitReviewDialog({
  open,
  docked = false,
  selected,
  focusDraft,
  onInspect,
  stale = false,
  onOpenChange,
  comments,
  prUrl,
  prTitle,
  headSha,
  isOwnPr,
  onSubmit,
  onEditComment,
  onRemoveComment,
}: Props) {
  const target = prUrl.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  const destination = target ? `${target[1]}/${target[2]} #${target[3]}` : prUrl;
  const [body, setBody] = useSessionDraft(`submission:${prUrl}:${headSha ?? ''}`, '');
  const [submitting, setSubmitting] = useState(false);
  const dock = useReviewDock();
  const [error, setError] = useState<string | null>(null);
  const [successUrl, setSuccessUrl] = useState<string | null>(null);
  const [droppedCount, setDroppedCount] = useState(0);
  const [submittedCount, setSubmittedCount] = useState(0);
  const [reviewSignature, setReviewSignature] = useState(true);
  const [signatureState, setSignatureState] = useState<'loading' | 'saving' | 'ready' | 'error'>('loading');
  const [signatureError, setSignatureError] = useState('');
  const signatureIntent = useRef<boolean | undefined>(undefined);
  const signatureEpoch = useRef(0);
  const signaturePending = useRef(false);
  const pending = useRef(false);
  /** The decision last submitted, for Retry after a failure. */
  const lastEvent = useRef<ReviewEvent | undefined>(undefined);
  const decisionId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef(typeof document === 'undefined' ? null : document.activeElement);
  // A return on a wide window uses the mounted panel. Compact windows remount
  // its focus scope, so handle the same request during Radix autofocus too.
  const focusReview = useCallback(() => {
    if (!panel.current) return;
    const link = Array.from(panel.current.querySelectorAll<HTMLButtonElement>('[data-review-draft]')).find(
      (button) => button.dataset.reviewDraft === focusDraft?.id
    );
    const el = link ?? panel.current.querySelector<HTMLElement>('input[type=radio]:checked');
    el?.focus({ preventScroll: true });
    const row = link?.closest('.review-submit-comment');
    (row ?? el)?.scrollIntoView?.({ block: 'nearest' });
  }, [focusDraft]);
  useLayoutEffect(() => {
    if (open && focusDraft) focusReview();
  }, [open, focusDraft, focusReview]);
  const failure = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (error) failure.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);
  const [decision, setDecision] = useState<ReviewEvent>('COMMENT');
  const [busyDraftIds, setBusyDraftIds] = useState<Set<string>>(() => new Set());
  const onDraftBusyChange = useCallback((id: string, busy: boolean) => {
    setBusyDraftIds((previous) => {
      if (previous.has(id) === busy) return previous;
      const next = new Set(previous);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const draftsBusy = comments.some((comment) => busyDraftIds.has(comment.id));
  const needsMessage = decision !== 'APPROVE' && !comments.length;
  const canSubmit =
    !submitting &&
    !stale &&
    signatureState === 'ready' &&
    !draftsBusy &&
    !(isOwnPr && decision !== 'COMMENT') &&
    (!needsMessage || !!body.trim());
  const decisions: { value: ReviewEvent; label: string; description: string; icon: typeof MessageSquare }[] = [
    { value: 'COMMENT', icon: MessageSquare, label: 'Comment', description: 'Give feedback without approval.' },
    { value: 'APPROVE', icon: CircleCheck, label: 'Approve', description: 'Approve these changes.' },
    {
      value: 'REQUEST_CHANGES',
      icon: CircleAlert,
      label: 'Request changes',
      description: 'Ask the author to revise these changes.',
    },
  ];

  async function syncSignature(desired?: boolean) {
    if (signaturePending.current) return;
    const epoch = ++signatureEpoch.current;
    signaturePending.current = true;
    signatureIntent.current = desired;
    if (desired !== undefined) setReviewSignature(desired);
    setSignatureState(desired === undefined ? 'loading' : 'saving');
    setSignatureError('');
    try {
      const prefs = await window.electronAPI.loadPreferences();
      if (signatureEpoch.current !== epoch) return;
      if (desired !== undefined) await window.electronAPI.savePreferences({ ...prefs, reviewSignature: desired });
      if (signatureEpoch.current !== epoch) return;
      setReviewSignature(desired ?? prefs.reviewSignature);
      setSignatureState('ready');
    } catch {
      if (signatureEpoch.current !== epoch) return;
      setSignatureState('error');
      setSignatureError(
        desired === undefined
          ? 'Could not load the signature setting. Retry before posting your review.'
          : 'Could not save the signature setting. Your review has not been posted. Retry saving before submitting.'
      );
    } finally {
      if (signatureEpoch.current === epoch) signaturePending.current = false;
    }
  }

  useEffect(() => {
    if (!open) return;
    void syncSignature();
    return () => {
      signatureEpoch.current++;
      signaturePending.current = false;
    };
  }, [open]);

  const fileCount = new Set(comments.map((comment) => comment.filePath)).size;
  const commentCount = `${comments.length} comment${comments.length === 1 ? '' : 's'}`;
  async function handleSubmit(event: ReviewEvent) {
    if (stale || pending.current || signaturePending.current || signatureState !== 'ready' || successUrl || draftsBusy)
      return;
    if (event !== 'COMMENT' && isOwnPr) return;
    if (event !== 'APPROVE' && !comments.length && !body.trim()) return;
    pending.current = true;
    if (docked) dock?.lock(true);
    setSubmitting(true);
    setError(null);
    try {
      setSubmittedCount(comments.length);
      lastEvent.current = event;
      const result = await onSubmit(event, body);
      setSuccessUrl(result.reviewUrl);
      setDroppedCount(result.droppedCommentCount);
    } catch (err) {
      setError(writeErrorDetail(err));
    } finally {
      pending.current = false;
      if (docked) dock?.lock(false);
      setSubmitting(false);
    }
  }

  function handleClose() {
    // Don't allow closing while a submit is in flight — the user
    // might think the review wasn't posted and retry, creating a
    // duplicate. The dialog stays open until the operation finishes.
    if (pending.current) return;
    if (successUrl) {
      setSuccessUrl(null);
      setBody('');
    }
    onOpenChange(false);
  }

  // Success state
  if (successUrl) {
    return (
      <Dialog open={open} onOpenChange={handleClose}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="editorial-heading flex items-center gap-2">
              <Check className="h-4 w-4 text-[var(--color-success)]" />
              Feedback submitted to GitHub
            </DialogTitle>
            <DialogDescription className="slide-meta">
              Your review of {destination} has been posted
              {submittedCount > 0 ? ` with ${submittedCount} comment${submittedCount !== 1 ? 's' : ''}` : ''}.
            </DialogDescription>
          </DialogHeader>
          {droppedCount > 0 && (
            <div className="staleBanner-warn flex items-start gap-2 rounded-md p-3 text-sm">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                {droppedCount} comment{droppedCount !== 1 ? 's were' : ' was'} on lines outside the diff range and{' '}
                {droppedCount !== 1 ? 'were' : 'was'} included in the review body instead.
              </span>
            </div>
          )}
          <div className="flex justify-center">
            <a
              href={successUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm text-[var(--ring)] hover:opacity-80 underline underline-offset-2"
            >
              View on GitHub <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <DialogFooter>
            <Button onClick={handleClose}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  const content = (
    <>
      {docked && <DockTabs current="review" disabled={submitting} />}
      <DialogHeader className="review-submit-header">
        {docked && (
          <DialogPrimitive.Close
            className="review-drawer-close"
            data-slot="dialog-close"
            disabled={submitting}
            aria-label="Close"
          >
            <X size={16} aria-hidden="true" />
          </DialogPrimitive.Close>
        )}
        <DialogTitle>{target ? `Review PR #${target[3]}` : 'Submit review'}</DialogTitle>
        <DialogDescription asChild>
          <div className="submission-destination">
            <strong className="submission-title" title={prTitle}>
              {prTitle}
            </strong>
            <a
              href={prUrl}
              onClick={(event) => {
                event.preventDefault();
                void window.electronAPI.openExternal(prUrl);
              }}
              aria-label={`Open ${destination} on GitHub`}
            >
              {target ? `${target[1]}/${target[2]}` : prUrl} <ExternalLink size={13} aria-hidden="true" />
            </a>
            {headSha && (
              <span title={`Reviewing revision ${headSha}`}>
                Revision <CommitBadge sha={headSha} repo={target ? `${target[1]}/${target[2]}` : undefined} />
              </span>
            )}
          </div>
        </DialogDescription>
      </DialogHeader>

      <div className="review-submit-body">
        {stale && (
          <p className="review-submit-notice" role="alert">
            Drafts refer to a different revision. Close the review and check your drafts before submitting.
          </p>
        )}
        {!headSha && (
          <p className="review-submit-notice" role="status">
            <AlertTriangle size={16} aria-hidden="true" />
            This saved review has no commit reference. Open the current changes before posting line comments.
          </p>
        )}
        <fieldset className="review-decision" disabled={submitting}>
          <legend>Review decision</legend>
          {decisions.map((option) => (
            <label
              key={option.value}
              className="review-decision-option"
              title={option.description}
              data-selected={decision === option.value}
            >
              <input
                type="radio"
                name={decisionId}
                value={option.value}
                checked={decision === option.value}
                disabled={isOwnPr && option.value !== 'COMMENT'}
                aria-describedby={`${decisionId}-${option.value}-description`}
                onChange={() => {
                  setDecision(option.value);
                  setError(null);
                }}
              />
              <option.icon size={14} aria-hidden="true" />
              <strong>{option.label}</strong>
              <span className="sr-only" id={`${decisionId}-${option.value}-description`}>
                {option.description}
              </span>
            </label>
          ))}
          {isOwnPr && (
            <p className="review-submit-hint">
              You can comment on your own PR, but cannot approve it or request changes.
            </p>
          )}
        </fieldset>

        <div className="review-submit-message">
          <label htmlFor="review-summary">
            Review message <span>{needsMessage ? 'Required' : 'Optional'}</span>
          </label>
          <MarkdownCommentEditor
            id="review-summary"
            value={body}
            disabled={submitting}
            rows={3}
            maxLength={65536}
            aria-required={needsMessage}
            aria-describedby={needsMessage ? 'review-message-hint' : undefined}
            onValueChange={setBody}
            placeholder={
              decision === 'REQUEST_CHANGES'
                ? 'Describe the changes you need…'
                : decision === 'APPROVE'
                  ? 'Add an approval note…'
                  : 'Share your feedback…'
            }
          />
          {needsMessage && (
            <p id="review-message-hint" className="review-submit-hint">
              Add a message or an inline comment before submitting.
            </p>
          )}
        </div>
        <label className="review-submit-signature">
          <input
            type="checkbox"
            checked={reviewSignature}
            disabled={submitting || signatureState === 'loading' || signatureState === 'saving'}
            onChange={(event) => {
              void syncSignature(event.target.checked);
            }}
          />
          <span>Add “Reviewed using gnosis.to” signature</span>
        </label>
        {signatureError && (
          <div className="review-submit-error" role="alert">
            <p>{signatureError}</p>
            <Button variant="link" size="sm" onClick={() => void syncSignature(signatureIntent.current)}>
              Retry signature setting
            </Button>
          </div>
        )}
        {comments.length > 0 && (
          <section className="review-submit-comments" aria-label="Pending inline comments">
            <div className="review-comments-heading">
              <strong>Inline comments</strong>
              <h3>
                {commentCount} in {fileCount} file{fileCount === 1 ? '' : 's'}
              </h3>
            </div>
            {comments.map((comment) => {
              const side = comment.side === 'LEFT' ? 'Old' : 'New';
              const lines = comment.startLine ? `${comment.startLine}–${comment.line}` : comment.line;
              const location = `${comment.filePath} · ${side} ${comment.startLine ? 'lines' : 'line'} ${lines}`;
              const label = (
                <>
                  <FileCode2 size={14} aria-hidden="true" />
                  <span>{comment.filePath}</span>
                  <code>
                    {side} L{lines}
                  </code>
                  {onInspect && <ArrowUpRight size={13} aria-hidden="true" />}
                </>
              );
              return (
                <div key={comment.id} className="review-submit-comment" data-selected={selected === comment.id}>
                  {onInspect ? (
                    <button
                      type="button"
                      className="review-submit-line"
                      data-review-draft={comment.id}
                      aria-label={`Show in Changes · ${location}`}
                      title={location}
                      disabled={submitting}
                      onClick={() => onInspect(comment)}
                    >
                      {label}
                    </button>
                  ) : (
                    <div className="review-submit-line" title={location}>
                      {label}
                    </div>
                  )}
                  {comment.codeSnippet && (
                    <pre className="review-submit-snippet">
                      <code>{comment.codeSnippet}</code>
                    </pre>
                  )}
                  {onEditComment && onRemoveComment ? (
                    <ChangesDraftComment
                      comment={comment}
                      contextLabel={location}
                      compactActions
                      onEdit={onEditComment}
                      onRemove={onRemoveComment}
                      disabled={submitting}
                      onBusyChange={onDraftBusyChange}
                      suggestionTarget={draftSuggestionTarget(comment)}
                    />
                  ) : (
                    <CommentMarkdown suggestion={draftSuggestionTarget(comment)}>{comment.body}</CommentMarkdown>
                  )}
                </div>
              );
            })}
          </section>
        )}
        {error && (
          // The review was rolled back everywhere it showed. The text and comments stay here for Retry.
          <div ref={failure} className="review-submit-error write-failure" role="alert">
            <p>
              <strong>{failureTitle('submit-review')}</strong> <span className="write-failure-detail">{error}</span>
            </p>
            {lastEvent.current && (
              <div className="write-failure-actions">
                <button
                  type="button"
                  disabled={!canSubmit}
                  onClick={() => lastEvent.current && void handleSubmit(lastEvent.current)}
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <DialogFooter className="review-submit-footer">
        <span className="review-submit-hint" role="status">
          {submitting
            ? 'Posting to GitHub…'
            : draftsBusy
              ? 'Finish editing to submit.'
              : comments.length
                ? commentCount
                : ''}
        </span>
        <div>
          <Button variant="outline" size="sm" onClick={handleClose} disabled={submitting}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => void handleSubmit(decision)} disabled={!canSubmit}>
            {submitting ? 'Submitting…' : 'Submit review'}
          </Button>
        </div>
      </DialogFooter>
    </>
  );

  // Outside interactions belong to the diff. Keep the drawer and its draft
  // mounted until explicitly dismissed, even when focus moves to a code line.
  return (
    <Dialog open={open} onOpenChange={handleClose} modal={!docked}>
      {docked ? (
        <DialogPrimitive.Content
          className="review-submit-dialog review-drawer"
          ref={panel}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            focusReview();
          }}
          onInteractOutside={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (open && !panel.current && document.activeElement === document.body && opener.current instanceof HTMLElement && opener.current.isConnected)
              opener.current.focus({ preventScroll: true });
          }}
        >
          {content}
        </DialogPrimitive.Content>
      ) : (
        <DialogContent className="review-submit-dialog review-standalone" showCloseButton={!submitting}>
          {content}
        </DialogContent>
      )}
    </Dialog>
  );
}

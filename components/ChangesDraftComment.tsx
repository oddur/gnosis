import { Pencil, Trash2 } from 'lucide-react';
import { MarkdownCommentEditor } from './MarkdownCommentEditor';
import { useEffect, useId, useRef, useState } from 'react';
import { CommentMarkdown } from './CommentMarkdown';
import { useSessionDraft } from '../lib/session-drafts';
import { Button } from './ui/button';
import type { PendingReviewComment } from '../lib/types';
export function ChangesDraftComment({
  comment,
  onEdit,
  onRemove,
  disabled = false,
  onBusyChange,
  noun = 'draft',
  contextLabel,
  compactActions,
  suggestionTarget,
  onCommitInstead,
  commitInsteadProblem,
}: {
  comment: Pick<PendingReviewComment, 'id' | 'body'>;
  noun?: 'draft' | 'comment' | 'note';
  contextLabel?: string;
  compactActions?: boolean;
  onEdit: (id: string, body: string) => void | Promise<void>;
  onRemove: (id: string) => void | Promise<void>;
  disabled?: boolean;
  onBusyChange?: (id: string, busy: boolean) => void;
  /** The lines the comment is on, when known for certain: its suggestion renders as a diff against them (#405). */
  suggestionTarget?: readonly string[];
  /**
   * Commit instead (#405): turns the draft's suggestion into a staged edit of its file and drops the draft. Offered with
   * push access only; `commitInsteadProblem` says why it can't be done here.
   */
  onCommitInstead?: () => Promise<void>;
  commitInsteadProblem?: string;
}) {
  const [editing, setEditing] = useSessionDraft(`changes-draft-editing:${comment.id}`, false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  disabled = disabled || saving;
  const [body, setBody] = useSessionDraft(`changes-draft-edit:${comment.id}`, comment.body);
  const id = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const returnFocus = useRef(false);
  const finishEditing = () => {
    returnFocus.current = true;
    setEditing(false);
  };
  useEffect(() => {
    if (!editing && !disabled && returnFocus.current) {
      returnFocus.current = false;
      editButton.current?.focus();
    }
  }, [editing, disabled]);
  useEffect(() => {
    onBusyChange?.(comment.id, editing || saving);
    return () => onBusyChange?.(comment.id, false);
  }, [comment.id, editing, saving, onBusyChange]);
  return (
    <div className="changes-draft-comment">
      {editing ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (disabled || pending.current || !body.trim()) return;
            pending.current = true;
            setSaving(true);
            try {
              await onEdit(comment.id, body.trim());
              finishEditing();
              setError('');
            } catch {
              setError('Could not save this edit. Your text is still here.');
            } finally {
              pending.current = false;
              setSaving(false);
            }
          }}
        >
          <label htmlFor={id}>{noun === 'draft' ? 'Edit draft comment' : `Edit ${noun}`}</label>
          <MarkdownCommentEditor
            id={id}
            rows={3}
            maxLength={65536}
            autoFocus
            value={body}
            disabled={disabled}
            onValueChange={setBody}
            suggestionSource={suggestionTarget ? { lines: suggestionTarget } : undefined}
          />
          {error && <p role="alert">{error}</p>}
          <div className="changes-comment-buttons">
            <Button variant="ghost" size="sm" type="button" disabled={disabled} onClick={finishEditing}>
              Cancel
            </Button>
            <Button size="sm" disabled={disabled || !body.trim()}>
              {saving ? 'Saving…' : `Save ${noun}`}
            </Button>
          </div>
        </form>
      ) : (
        <>
          <CommentMarkdown suggestion={suggestionTarget}>{comment.body}</CommentMarkdown>
          <div className="changes-comment-buttons" data-compact={compactActions}>
            <Button
              ref={editButton}
              aria-label={contextLabel ? `Edit ${noun} · ${contextLabel}` : undefined}
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => {
                setBody(comment.body);
                setEditing(true);
              }}
            >
              {compactActions && <Pencil size={14} aria-hidden="true" />}
              <span className={compactActions ? 'sr-only' : undefined}>Edit {noun}</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              aria-label={contextLabel ? `Remove ${noun} · ${contextLabel}` : undefined}
              onClick={async () => {
                if (pending.current) return;
                pending.current = true;
                setSaving(true);
                try {
                  await onRemove(comment.id);
                  setError('');
                } catch {
                  setError(`Could not remove this ${noun}. Try again.`);
                } finally {
                  pending.current = false;
                  setSaving(false);
                }
              }}
            >
              {compactActions && <Trash2 size={14} aria-hidden="true" />}
              <span className={compactActions ? 'sr-only' : undefined}>Remove {noun}</span>
            </Button>
            {onCommitInstead && (
              <Button
                variant="ghost"
                size="sm"
                data-commit-instead=""
                disabled={disabled}
                aria-disabled={commitInsteadProblem ? true : undefined}
                data-unavailable={commitInsteadProblem ? '' : undefined}
                title={
                  commitInsteadProblem ??
                  'Stage this suggestion as an edit of the file and drop the comment. Nothing is pushed until you commit.'
                }
                aria-label={contextLabel ? `Commit instead · ${contextLabel}` : undefined}
                onClick={async () => {
                  if (commitInsteadProblem || pending.current) return;
                  pending.current = true;
                  setSaving(true);
                  try {
                    await onCommitInstead();
                  } finally {
                    pending.current = false;
                    setSaving(false);
                  }
                }}
              >
                Commit instead
              </Button>
            )}
          </div>
          {onCommitInstead && commitInsteadProblem && (
            <p className="comment-suggestion-reason" data-commit-instead-reason="">
              {commitInsteadProblem}
            </p>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}

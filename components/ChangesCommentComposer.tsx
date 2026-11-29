import { closeReviewComment, reviewCommentOpen } from '../lib/review-comment';
import { MarkdownCommentEditor } from './MarkdownCommentEditor';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { hasSuggestion, insertSuggestion, type SuggestionSource } from '../lib/suggestions';
import { useSessionDraft, useSessionDraftId, writeSessionDraft } from '../lib/session-drafts';
import { WriteFailureNotice } from './WriteFailureNotice';
import { Button } from './ui/button';
import { useDraftedSuggestion } from './DraftedSuggestion';

export function ChangesCommentComposer({
  draftKey,
  label,
  onSave,
  onAddToBrief,
  onCancel,
  note,
  failureKey,
  suggestionSource,
  suggest,
  onSuggested,
}: {
  draftKey: string;
  label: string;
  /** Absent when GitHub cannot represent this comparison or selection. */
  /**
   * `now` posts to GitHub at once. That write does not wait: the comment shows as sending, and on failure the
   * caller reopens this composer after `restore` put the text back.
   */
  onSave?: (body: string, now: boolean, restore: (text: string) => void) => Promise<void>;
  /** A failed post of this comment, shown with Retry. */
  failureKey?: string;
  onAddToBrief?: (body: string) => Promise<void>;
  onCancel: () => void;
  note?: string;
  /** The lines the comment is on, for a suggestion (components/MarkdownCommentEditor.tsx). */
  suggestionSource?: SuggestionSource;
  /**
   * Opened by Suggest change (#405): the text starts with a suggestion holding `suggestionSource`'s lines, the caret
   * inside it. Text already typed here is kept, and a suggestion already in it is not added again. `onSuggested` runs
   * once it is in, so a later remount does not add it again.
   */
  suggest?: boolean;
  onSuggested?: () => void;
}) {
  const id = useId();
  const [body, setBody] = useSessionDraft(`changes-comment:${draftKey}`, '');
  const draftId = useSessionDraftId(`changes-comment:${draftKey}`);
  const restore = (text: string) => writeSessionDraft(draftId, text);
  // Remember intent across files and comparison views, not the immediate-post action.
  const [preferred, setPreferred] = useSessionDraft<'local' | 'review'>('changes-comment-destination', 'review');
  const destination = preferred === 'local' && onAddToBrief ? 'local' : onSave ? 'review' : 'local';
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const pending = useRef(false);
  const actions = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<{ at: number; text: string } | undefined>(undefined);
  const lines = suggestionSource?.lines;
  const linesKey = lines?.join('\n');
  // Whenever Suggest change asks (on opening, or again while this composer is open on the same lines), the text gains
  // a suggestion of the lines, unless it already holds one; the request is always cleared.
  useLayoutEffect(() => {
    if (!suggest) return;
    const next = lines && !hasSuggestion(body) ? insertSuggestion(body.trimEnd(), lines) : undefined;
    // The editor's limit, as the toolbar's insert checks it.
    if (next && next.text.length <= 65536) {
      caret.current = { at: next.caret, text: next.text };
      setBody(next.text);
    } else field.current?.focus({ preventScroll: true });
    onSuggested?.();
    // On the request only: typing must not run it again.
  }, [suggest, linesKey]);
  // The editor wrote the text into its field first (its own layout effect), so the caret can go inside the suggestion.
  useLayoutEffect(() => {
    const textarea = field.current;
    if (!caret.current || !textarea || textarea.value !== caret.current.text) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(caret.current.at, caret.current.at);
    caret.current = undefined;
  });
  // Suggest a change… and Use as suggestion (#405): a chat-drafted suggestion for these lines, keyed by this draft.
  const drafted = useDraftedSuggestion(draftKey, lines, body, (text, at) => {
    caret.current = { at, text };
    setBody(text);
  });
  useEffect(() => {
    const frame = requestAnimationFrame(() => actions.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, []);
  // Opened for the item under review (Enter, lib/review-comment.ts): closing hands the keyboard back, or goes on.
  const next = useRef(false);
  const cancel = () => {
    drafted.discard();
    onCancel();
    closeReviewComment('cancelled');
  };
  async function run(action: (text: string) => Promise<void>) {
    if (pending.current || !body.trim()) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await action(body.trim());
      drafted.discard();
      setBody('');
      onCancel();
      closeReviewComment(next.current ? 'next' : 'saved');
      next.current = false;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const submit = (target = destination) => {
    if (target === 'local' && onAddToBrief) {
      setPreferred('local');
      return run(onAddToBrief);
    }
    if (target === 'review' && onSave) {
      setPreferred('review');
      return run((text) => onSave(text, false, restore));
    }
  };
  const shortcut = /Macintosh|Mac OS X/i.test(navigator.userAgent) ? '⌘' : 'Ctrl+';
  return (
    <form
      className="changes-comment-composer"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={id}>{!onSave ? label.replace(/^Comment on /, 'Local note on ') : label}</label>
      {onAddToBrief && onSave && (
        <fieldset className="changes-comment-destination" disabled={busy}>
          <legend>Save as</legend>
          <label>
            <input
              type="radio"
              name={`${id}-destination`}
              value="local"
              checked={destination === 'local'}
              onChange={() => setPreferred('local')}
            />
            Local note
          </label>
          <label>
            <input
              type="radio"
              name={`${id}-destination`}
              value="review"
              checked={destination === 'review'}
              onChange={() => setPreferred('review')}
            />
            Review draft
          </label>
        </fieldset>
      )}
      <MarkdownCommentEditor
        id={id}
        value={body}
        onValueChange={setBody}
        textareaRef={field}
        suggestionSource={suggestionSource}
        rows={4}
        maxLength={65536}
        disabled={busy}
        autoFocus
        placeholder={
          destination === 'local'
            ? 'Write a local note… Markdown supported.'
            : 'Write a review comment… Markdown supported.'
        }
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            cancel();
            return;
          }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            // Opened for the item under review, ⌘⇧↩ saves and then does what V does; elsewhere it saves a local note.
            if (e.shiftKey && reviewCommentOpen()) {
              next.current = true;
              void submit(destination);
              return;
            }
            void submit(e.shiftKey && onAddToBrief ? 'local' : destination);
          }
        }}
      />
      {drafted.status}
      <p className="changes-comment-help">
        {destination === 'local'
          ? 'Saved on this computer, never posted to GitHub. Copy it with code context from Local notes.'
          : 'Saved as a draft until you submit your GitHub review.'}
        {note && ` ${note}`}
      </p>
      {error && (
        <p role="alert" className="github-thread-error">
          {error}
        </p>
      )}
      <WriteFailureNotice failureKey={failureKey} />
      <div ref={actions} className="changes-comment-buttons">
        <span className="changes-comment-shortcut">
          {shortcut}Enter to {destination === 'local' ? 'add local note' : 'add to review'}
          {reviewCommentOpen() && ` · ${shortcut}⇧Enter to add and go on`}
        </span>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        {onSave && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !body.trim()}
            onClick={() => void run((text) => onSave(text, true, restore))}
          >
            Post to GitHub now
          </Button>
        )}
        <Button type="submit" size="sm" disabled={busy || !body.trim()}>
          {busy ? 'Saving…' : destination === 'local' ? 'Add local note' : 'Add to review'}
        </Button>
      </div>
    </form>
  );
}

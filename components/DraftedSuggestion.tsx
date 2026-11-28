import { useEffect, useLayoutEffect, useState } from 'react';
import { Bot } from 'lucide-react';
import { draftedLinesCurrent, hasSuggestion, insertSuggestion } from '../lib/suggestions';
import { useSessionDraft } from '../lib/session-drafts';
import { clearSuggestionDraft, stopSuggestionDraft, useSuggestionDraft } from '../lib/use-suggestion-draft';
import { Button } from './ui/button';

const LIMIT = 65536;
export const DRAFTED_LINES_CHANGED =
  'The selected lines changed since the suggestion was drafted, so it wasn’t inserted. Select them again.';

/**
 * A chat-drafted suggestion arriving in a comment composer (#405, phase 5). A ready draft goes into the text, after
 * anything already typed, only when the lines it was drafted from still read as the composer's lines (`current`);
 * otherwise the composer says so and the text is unchanged. Once in, it is the composer's unsaved text like any other,
 * labelled as generated while it holds a suggestion. Nothing here posts, saves or commits.
 *
 * `insert` puts the new text in and the caret at `caret`, as the composer does.
 */
export function useDraftedSuggestion(
  key: string,
  current: readonly string[] | undefined,
  body: string,
  insert: (text: string, caret: number) => void
) {
  const draft = useSuggestionDraft(key);
  // Which model drafted the suggestion in the text: kept with the composer's text, across remounts.
  const [generated, setGenerated] = useSessionDraft<string | null>(`drafted-suggestion:${key}`, null);
  const [notice, setNotice] = useState('');
  useLayoutEffect(() => {
    if (draft?.status !== 'ready') return;
    clearSuggestionDraft(key);
    if (!draftedLinesCurrent(draft.sent, current)) {
      setNotice(DRAFTED_LINES_CHANGED);
      return;
    }
    const next = insertSuggestion(body.trimEnd(), draft.lines);
    if (next.text.length > LIMIT) {
      setNotice('The drafted suggestion is too long for a comment, so it wasn’t inserted.');
      return;
    }
    setNotice('');
    insert(next.text, next.caret);
    setGenerated(draft.label);
    // On a new draft only.
  }, [draft]);
  // Text cleared (posted, saved or emptied): the label goes with it.
  useEffect(() => {
    if (generated && !body.trim()) setGenerated(null);
  }, [body, generated]);
  return {
    running: draft?.status === 'running',
    /** Closing the composer stops a run for it and forgets its label. */
    discard: () => {
      stopSuggestionDraft(key);
      setGenerated(null);
    },
    status: (
      <DraftedSuggestionStatus
        draft={draft}
        generated={generated && hasSuggestion(body) ? generated : undefined}
        notice={notice}
        onStop={() => stopSuggestionDraft(key)}
        onDismiss={() => {
          setNotice('');
          clearSuggestionDraft(key);
        }}
      />
    ),
  };
}

function DraftedSuggestionStatus({
  draft,
  generated,
  notice,
  onStop,
  onDismiss,
}: {
  draft: ReturnType<typeof useSuggestionDraft>;
  generated?: string;
  notice: string;
  onStop: () => void;
  onDismiss: () => void;
}) {
  const problem = notice || (draft?.status === 'failed' ? draft.message : '');
  return (
    <>
      {draft?.status === 'running' && (
        <div className="drafted-suggestion" role="status" data-drafted-suggestion="running">
          <Bot size={14} aria-hidden="true" />
          <span>Drafting a suggestion with {draft.label}…</span>
          <Button type="button" variant="ghost" size="sm" onClick={onStop}>
            Stop
          </Button>
        </div>
      )}
      {generated && draft?.status !== 'running' && (
        <p className="drafted-suggestion" data-drafted-suggestion="generated">
          <Bot size={14} aria-hidden="true" />
          <span>
            <strong>Drafted by {generated}.</strong> Read and edit it before you post. Nothing is posted until you
            choose.
          </span>
        </p>
      )}
      {problem && (
        <div className="drafted-suggestion" role="alert" data-drafted-suggestion="problem">
          <Bot size={14} aria-hidden="true" />
          <span>{problem}</span>
          <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      )}
    </>
  );
}

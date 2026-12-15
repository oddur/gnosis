import { Suspense, useCallback, useMemo, useEffect, useRef, useState, type RefObject } from 'react';
import { chatSuggestions } from '../lib/chat-context';
import { createPortal } from 'react-dom';
import { ChatSources, SourceButton } from './ChatSources';
import type { FileCitation } from '../lib/chat-citations';
import { FileCode2, MessageSquareCode } from 'lucide-react';
import { answerSuggestion, type ChatAnswerSuggestion } from '../lib/suggestions';
import { Button } from './ui/button';
import { CommitBadge } from './EntityBadge';
import { useSessionDraft } from '../lib/session-drafts';
import { ChatPanel } from './ChatPanel';
import { ChatComposerFallback, ChatConversationFallback, LazyChatComposer, LazyChatConversation } from './chat-lazy';
import {
  rememberChatContextBudget,
  rememberChatModel,
  rememberedChatContextBudget,
  rememberedChatModel,
  type ChatModelChoice,
} from '../lib/chat-preferences';
import { useFileChat } from '../lib/use-file-chat';
import { fileRevisionKey, type PrFileRequest } from '../lib/pr-changes';
import type { Preferences } from '../lib/types';
import type { ChatTraceStep } from '../lib/chat-trace';
import type { ChatCitationSource } from './ChatCitation';

export function fileConversationId(request: PrFileRequest) {
  return `${request.stackComparison ? `stack:${request.stackComparison}:` : request.comparison ? 'commit:' : ''}${fileRevisionKey(request.url, request.path, request.baseSha, request.headSha)}`;
}

export const fileQuestionKey = (conversationId: string) => `file-question:${conversationId}`;

export function PrFileChat(props: {
  sourcePane?: HTMLDivElement | null;
  request: PrFileRequest;
  preferences: Preferences;
  selection: string;
  focusRequest?: number;
  onClose: () => void;
  onOpenTraceStep?: (step: ChatTraceStep) => void;
  /** The PR's files, for citations in answers. */
  citations?: ChatCitationSource;
  /** Use as suggestion: an answer's replacement for the selection goes to the comment composer as a draft. */
  onUseSuggestion?: (suggestion: ChatAnswerSuggestion) => void;
}) {
  const { request } = props;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  // The composer loads with the chat (components/chat-lazy.tsx): a focus request made before it mounts waits for it.
  const focusPending = useRef(false);
  const focusComposer = useCallback(() => {
    const input = textareaRef.current;
    if (!input) return;
    focusPending.current = false;
    const dialog = [...document.querySelectorAll('[role="dialog"][data-state="open"]')]
      .filter((element) => element.checkVisibility())
      .at(-1);
    if (!dialog || dialog.contains(input)) input.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const active = document.activeElement;
    // Focus returns where the reader was; a selection's transient Ask button is not such a place.
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !active.closest('.changes-chat, .review-selection-actions')
    )
      origin.current = active;
    focusPending.current = true;
    focusComposer();
  }, [props.focusRequest, focusComposer]);
  const close = () => {
    props.onClose();
    requestAnimationFrame(() => {
      if (origin.current?.isConnected) origin.current.focus({ preventScroll: true });
    });
  };
  const key = fileConversationId(request);
  // A revision owns its composer and async draft updates, even during file navigation.
  return (
    <FileConversation
      key={key}
      {...props}
      onClose={close}
      conversationId={key}
      textareaRef={textareaRef}
      onComposerReady={() => {
        if (focusPending.current) focusComposer();
      }}
    />
  );
}
function FileConversation({
  sourcePane,
  request,
  preferences,
  selection,
  onClose,
  onOpenTraceStep,
  citations,
  onUseSuggestion,
  conversationId,
  textareaRef,
  onComposerReady,
}: {
  sourcePane?: HTMLDivElement | null;
  request: PrFileRequest;
  preferences: Preferences;
  selection: string;
  onClose: () => void;
  onOpenTraceStep?: (step: ChatTraceStep) => void;
  citations?: ChatCitationSource;
  onUseSuggestion?: (suggestion: ChatAnswerSuggestion) => void;
  conversationId: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onComposerReady: () => void;
}) {
  const chat = useFileChat(conversationId);
  const [reader, setReader] = useState<{ id: string; sources: FileCitation[]; trigger: HTMLButtonElement }>();
  const closeReader = () => {
    setReader(undefined);
    requestAnimationFrame(() => reader?.trigger.focus({ preventScroll: true }));
  };
  const links = useMemo<ChatCitationSource | undefined>(
    () =>
      citations && {
        ...citations,
        open: (target) => {
          setReader(undefined);
          citations.open?.(target);
        },
      },
    [citations]
  );
  const [question, setQuestion] = useSessionDraft(fileQuestionKey(conversationId), '');
  const [dismissedSelection, setDismissedSelection] = useState<string | null>(null);
  // Code selected in an answer's diff replaces the selection from Changes until it is sent or removed.
  const [answerQuote, setAnswerQuote] = useState('');
  const quote = answerQuote || (selection !== dismissedSelection ? selection : '');
  // The model chosen in this surface's prompt input, else the chat model preference (lib/chat-preferences.ts).
  // Read on every render: with no choice saved for this surface it follows the chat model preference as it changes.
  const [picked, setModel] = useState<ChatModelChoice>();
  const model = picked ?? rememberedChatModel(preferences, 'file');
  const [budget, setBudget] = useState<number>();
  const contextTokens = budget ?? rememberedChatContextBudget(preferences);
  const context = {
    ...request,
    provider: model.provider,
    model: model.model,
    effort: preferences.effort,
    contextTokens,
  };
  const send = (value = question) => {
    if (!value.trim() || chat.busy) return;
    setQuestion('');
    setDismissedSelection(selection);
    setAnswerQuote('');
    void chat.send({ ...context, question: value.trim(), selection: quote });
  };
  return (
    <>
      {reader &&
        sourcePane &&
        links &&
        createPortal(
          <ChatSources key={reader.id} pane={sourcePane} sources={reader.sources} citations={links} onBack={closeReader} />,
          sourcePane
        )}
      <ChatPanel
        className="changes-chat"
        surface="file"
        label="Ask about this file"
        onClose={onClose}
        contextTitle={request.path}
        context={
          <>
            <FileCode2 size={14} aria-hidden="true" />
            <span className="chat-file-path">{request.path}</span>
            <span>#{request.url.split('/').pop()}</span>
            {(request.comparison || request.stackComparison) && (
              <>
                <CommitBadge sha={request.baseSha} /> →{' '}
              </>
            )}
            <CommitBadge sha={request.headSha} />
          </>
        }
      >
        <Suspense fallback={<ChatConversationFallback />}>
          <LazyChatConversation
            conversationId={conversationId}
            messages={chat.messages}
            busy={chat.busy}
            onRetry={(id) => void chat.retry(context, id)}
            onOpenTraceStep={
              onOpenTraceStep &&
              ((step) => {
                setReader(undefined);
                onOpenTraceStep(step);
              })
            }
            citations={links}
            answerActions={(message, index) => {
              const suggestion =
                onUseSuggestion &&
                !request.comparison &&
                !request.stackComparison &&
                answerSuggestion(chat.messages, index, request.path);
              return (
                <>
                  {sourcePane && citations && (
                    <SourceButton
                      content={message.content}
                      citable={message.citable}
                      citations={citations}
                      active={reader?.id === message.id}
                      onShow={(sources, trigger) => setReader({ sources, trigger, id: message.id })}
                      onBack={closeReader}
                    />
                  )}
                  {suggestion && onUseSuggestion && (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-use-as-suggestion
                      title="Put this answer’s code in a comment on the selected lines, as an unsaved draft"
                      onClick={() => {
                        setReader(undefined);
                        onUseSuggestion(suggestion);
                      }}
                    >
                      <MessageSquareCode size={14} aria-hidden="true" />
                      Use as suggestion
                    </Button>
                  )}
                </>
              );
            }}
            onAskAboutSelection={(code) => {
              setAnswerQuote(code);
              textareaRef.current?.focus({ preventScroll: true });
            }}
            empty={
              <div className="chat-suggestions" role="group" aria-label="Suggested questions">
                {chatSuggestions({ path: request.path, selection: !!quote }).map((text) => (
                  <button className="chat-suggestion" key={text} onClick={() => send(text)}>
                    {text}
                  </button>
                ))}
              </div>
            }
          />
        </Suspense>
        <Suspense fallback={<ChatComposerFallback />}>
          <LazyChatComposer
            id="changes-question"
            textareaRef={textareaRef}
            value={question}
            onChange={setQuestion}
            onSend={() => send()}
            busy={chat.busy}
            onStop={chat.stop}
            label="Your question"
            quote={quote}
            quotePath={request.path}
            onRemoveQuote={() => {
              if (answerQuote) setAnswerQuote('');
              else setDismissedSelection(selection);
            }}
            model={model}
            onModelChange={(choice) => {
              setModel(choice);
              void rememberChatModel('file', choice).catch(() => {});
            }}
            contextBudget={contextTokens}
            onContextBudgetChange={(tokens) => {
              setBudget(tokens);
              void rememberChatContextBudget(tokens).catch(() => {});
            }}
            onReady={onComposerReady}
          />
        </Suspense>
      </ChatPanel>
    </>
  );
}

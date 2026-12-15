import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, Loader2, RotateCcw } from 'lucide-react';
import { lazyMarkdownComponent } from './LazyMarkdown';
import { Button } from './ui/button';
import { Tooltip, TooltipProvider, TooltipTrigger, TooltipContent } from './ui/tooltip';
import { Message, MessageContent, MessageHeader, MessageFooter } from './ui/message';
import {
  MessageScrollerProvider,
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerButton,
} from './ui/message-scroller';
import type { ChatMessage } from '../lib/use-slide-chat';
import type { ChatTraceStep } from '../lib/chat-trace';
import { ChatTraceView } from './ChatTrace';
import { ChatCitationContext, type ChatCitationSource } from './ChatCitation';
import { ReviewSelectionActions } from './ReviewSelectionActions';
import { answerBounds } from '../lib/chat-citations';
import { chatSelectionLabel, chatSelectionLineCount, parseChatSelection } from '../lib/chat-selection';

// Words and its Highlights wasm load when a chat opens, not with every PR (components/ChatMarkdown.tsx). A message
// shows its plain text until then, and if the renderer fails to load.
const ChatMarkdown = lazyMarkdownComponent(
  () => import('./ChatMarkdown').then((module) => module.ChatMarkdown),
  'markdown-body chat-markdown select-text'
);

function AnswerCopy({ content }: { content: string }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={copied ? 'Answer copied' : 'Copy answer'}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(content);
                setCopied(true);
                setError(false);
              } catch {
                setError(true);
              }
            }}
            onBlur={() => setCopied(false)}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{copied ? 'Copied' : 'Copy answer'}</TooltipContent>
      </Tooltip>
      {error && <span role="alert">Could not copy. Select the answer to copy it.</span>}
    </>
  );
}

/**
 * An answer's citations resolve against what its question actually sent: the PR-wide context's lines, when the main
 * process reported them. Anything else is plain text. Without such a report (a local topic, an older answer), the
 * chat's own bounds apply.
 */
function AnswerCitations({
  citations,
  citable,
  children,
}: {
  citations?: ChatCitationSource;
  citable?: Record<string, [number, number][]>;
  children: ReactNode;
}) {
  const value = useMemo<ChatCitationSource | undefined>(
    () => (citations && citable ? { ...citations, bounds: answerBounds(citable) } : citations),
    [citations, citable]
  );
  return <ChatCitationContext.Provider value={value}>{children}</ChatCitationContext.Provider>;
}

/** The code a question was about: its file and lines, the code on request. */
function SentSelection({ selection }: { selection: string }) {
  const parsed = parseChatSelection(selection);
  const lines = chatSelectionLineCount(parsed);
  return (
    <details className="chat-quote">
      <summary>
        {chatSelectionLabel(parsed)} · {lines} {lines === 1 ? 'line' : 'lines'}
      </summary>
      <pre>{parsed.code}</pre>
    </details>
  );
}

export function ChatConversation({
  conversationId,
  messages,
  busy,
  onRetry,
  onOpenTraceStep,
  citations,
  onAskAboutSelection,
  answerActions,
  empty,
}: {
  conversationId: string;
  messages: ChatMessage[];
  busy: boolean;
  onRetry?: (id: string) => void;
  /** Opens a file step in the PR's Changes view. Without it, file chips are plain labels. */
  onOpenTraceStep?: (step: ChatTraceStep) => void;
  /** The PR's files, for the answers' citations. Without it, every file citation shows as plain text. */
  citations?: ChatCitationSource;
  /** Code selected in an answer's diff, to quote in the next question. */
  onAskAboutSelection?: (selection: string) => void;
  /** More actions on a finished answer, after Copy, such as file chat's Use as suggestion. */
  answerActions?: (message: ChatMessage, index: number) => ReactNode;
  empty: ReactNode;
}) {
  useEffect(() => void ChatMarkdown.preload(), []);
  const scroller = useRef<HTMLDivElement>(null);
  const streaming = messages.some((message) => message.isStreaming);
  const latest = messages.at(-1);
  const status = streaming
    ? 'Answer in progress'
    : latest?.stopped
      ? 'Answer stopped'
      : latest?.error
        ? 'Answer interrupted. Retry is available.'
        : latest?.role === 'assistant'
          ? 'Answer complete'
          : '';
  return (
    <TooltipProvider delayDuration={350}>
      <ChatCitationContext.Provider value={citations}>
        <MessageScrollerProvider
          key={conversationId}
          // No follow: a new question scrolls once to the top of the panel, and its answer grows below it while the
          // reader reads from the top. Scrolling frees the anchor; Jump to latest reaches the end.
          defaultScrollPosition="last-anchor"
          scrollPreviousItemPeek={12}
        >
          <MessageScroller className="chat-conversation flex-1">
            {onAskAboutSelection && (
              <ReviewSelectionActions containerRef={scroller} resetKey={conversationId} onAsk={onAskAboutSelection} />
            )}
            <MessageScrollerViewport ref={scroller} aria-label="Conversation">
              <MessageScrollerContent className="chat-transcript" aria-live="off">
                {!messages.length && <div className="chat-empty">{empty}</div>}
                {messages.map((message, index) => (
                  <MessageScrollerItem key={message.id} messageId={message.id} scrollAnchor={message.role === 'user'}>
                    <Message align={message.role === 'user' ? 'end' : 'start'} className="chat-message">
                      <MessageContent>
                        <MessageHeader>{message.role === 'user' ? 'You' : 'Gnosis'}</MessageHeader>
                        {message.role === 'assistant' && message.trace?.steps.length ? (
                          <ChatTraceView
                            trace={message.trace}
                            timing={message.timing}
                            streaming={message.isStreaming}
                            answered={!!message.content}
                            onOpen={onOpenTraceStep}
                          />
                        ) : null}
                        {message.selection && <SentSelection selection={message.selection} />}
                        {message.content && (
                          <AnswerCitations citations={citations} citable={message.citable}>
                            <ChatMarkdown className="reading-prose chat-message-body" streaming={message.isStreaming}>
                              {message.content}
                            </ChatMarkdown>
                          </AnswerCitations>
                        )}
                        {message.isStreaming && (
                          <div className="chat-answer-status">
                            <Loader2 size={14} className="motion-safe:animate-spin" />
                            {message.content ? 'Answering…' : 'Thinking…'}
                          </div>
                        )}
                        {message.error && (
                          <p role="alert" className="chat-answer-error">
                            Answer interrupted. {message.error}
                          </p>
                        )}
                        {message.stopped && <p className="chat-answer-status">Answer stopped.</p>}
                        {message.role === 'assistant' && !message.isStreaming && (
                          <MessageFooter className="chat-message-actions">
                            {message.content && <AnswerCopy content={message.content} />}
                            {answerActions?.(message, index)}
                            {(message.error || message.stopped) && index === messages.length - 1 && onRetry && (
                              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRetry(message.id)}>
                                <RotateCcw size={14} />
                                Retry answer
                              </Button>
                            )}
                          </MessageFooter>
                        )}
                      </MessageContent>
                    </Message>
                  </MessageScrollerItem>
                ))}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton behavior="instant" aria-label="Jump to latest" />
          </MessageScroller>
          <span className="sr-only" role="status" aria-live="polite">
            {status}
          </span>
        </MessageScrollerProvider>
      </ChatCitationContext.Provider>
    </TooltipProvider>
  );
}

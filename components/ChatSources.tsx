import { useLayoutEffect, useMemo, useRef } from 'react';
import { ArrowUpRight, BookOpen, FileCode2, X } from 'lucide-react';
import { answerBounds, chatFileCitations, type FileCitation } from '../lib/chat-citations';
import type { ChatCitationSource } from './ChatCitation';
import { Button } from './ui/button';

export function SourceButton({
  content,
  citable,
  citations,
  active,
  onShow,
  onBack,
}: {
  content: string;
  citable?: Record<string, [number, number][]>;
  citations: ChatCitationSource;
  active: boolean;
  onShow: (sources: FileCitation[], trigger: HTMLButtonElement) => void;
  onBack: () => void;
}) {
  const sources = useMemo(
    () => chatFileCitations(content, citations.files, answerBounds(citable, citations.bounds)),
    [content, citable, citations]
  );
  if (!sources.length) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      data-chat-sources
      aria-expanded={active}
      onClick={(event) => (active ? onBack() : onShow(sources, event.currentTarget))}
    >
      <BookOpen size={14} aria-hidden="true" /> Sources {sources.length}
    </Button>
  );
}

const maxLines = 24;

function Excerpt({ source, citations }: { source: FileCitation; citations: ChatCitationSource }) {
  const { path, startLine, endLine } = source;
  const last =
    startLine !== undefined && endLine !== undefined ? Math.min(startLine + maxLines - 1, endLine) : undefined;
  const excerpt = useMemo(
    () => (startLine !== undefined && last !== undefined ? citations.preview?.(path, startLine, last) : undefined),
    [citations, path, startLine, last]
  );
  return (
    <section aria-label={source.label}>
      <header>
        <FileCode2 size={14} aria-hidden="true" />
        <strong title={path}>{path}</strong>
        {startLine !== undefined && (
          <span>
            {startLine}
            {endLine !== startLine && `–${endLine}`}
          </span>
        )}
        <Button size="sm" variant="ghost" onClick={() => citations.open?.(source)}>
          Open diff <ArrowUpRight size={14} aria-hidden="true" />
        </Button>
      </header>
      {excerpt !== undefined && startLine !== undefined ? (
        <pre tabIndex={0}>
          {excerpt.split('\n').map((line, i) => (
            <code key={startLine + i}>
              <span aria-hidden="true">{startLine + i}</span>
              {line}
              {'\n'}
            </code>
          ))}
        </pre>
      ) : (
        <p>
          {startLine === undefined
            ? 'This answer cites the whole file.'
            : 'These lines are outside the available patch.'}
        </p>
      )}
      {last !== undefined && last !== endLine && excerpt !== undefined && (
        <p>Showing the first {maxLines} lines. Open the diff for the full range.</p>
      )}
    </section>
  );
}

/** Sits over the mounted diff, preserving its scroll position and the adjacent conversation. */
export function ChatSources({
  pane,
  sources,
  citations,
  onBack,
}: {
  pane: HTMLElement;
  sources: FileCitation[];
  citations: ChatCitationSource;
  onBack: () => void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    // Don't query the entire diff with :has() as each slice mounts.
    pane.dataset.showingSources = 'true';
    back.current?.focus({ preventScroll: true });
    return () => { delete pane.dataset.showingSources; };
  }, [pane]);
  return (
    <section
      className="chat-sources"
      aria-label="Answer sources"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          event.preventDefault();
          onBack();
        }
      }}
    >
      <header>
        <BookOpen size={15} aria-hidden="true" />
        <strong>Sources</strong> {sources.length}
        <Button ref={back} size="sm" variant="ghost" onClick={onBack} title="Return to the full diff (Esc)">
          <span className="source-wide">Full diff</span>
          <span className="source-compact">Back to chat</span>
          <X size={14} aria-hidden="true" />
        </Button>
      </header>
      <div className="chat-source-list">
        {sources.map((source) => (
          <Excerpt key={source.raw} source={source} citations={citations} />
        ))}
      </div>
    </section>
  );
}

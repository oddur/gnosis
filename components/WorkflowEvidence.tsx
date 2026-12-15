import { ArrowDown, ArrowUp, Copy, FileCode2, RefreshCw, Search, Terminal } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { inspectionFiles } from '../lib/inspection-cache';
import type { CheckDetails, CheckLog } from '../lib/pr-checks';
import type { InspectionRevision } from '../lib/pr-changes';
import { Button } from './ui/button';

type Annotation = CheckDetails['annotations'][number];

function SourceExcerpt({ revision, annotation }: { revision: InspectionRevision; annotation: Annotation }) {
  const { url, baseSha, headSha } = revision;
  const { path, startLine, endLine } = annotation;
  const [lines, setLines] = useState<string[]>();
  useEffect(() => {
    let live = true;
    void inspectionFiles.readAfter({ url, baseSha, headSha, path }).then(
      (side) => {
        if (live) setLines(side.kind === 'text' ? side.content.split(/\r?\n/) : []);
      },
      () => {
        if (live) setLines([]);
      }
    );
    return () => {
      live = false;
    };
  }, [url, baseSha, headSha, path]);
  if (!lines) return <p role="status">Loading source…</p>;
  if (!lines.length || startLine < 1 || startLine > lines.length)
    return <p role="status">No source preview for this revision. Open the annotation in Changes or on GitHub.</p>;
  const start = Math.max(0, startLine - 6);
  return (
    <pre tabIndex={0} aria-label="Annotated source">
      {lines.slice(start, startLine + 5).map((text, index) => {
        const line = start + index + 1;
        return (
          <span
            key={line}
            className="evidence-line"
            data-selected={(line >= startLine && line <= endLine) || undefined}
          >
            <i>{line}</i>
            {text}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
}

function LogOutput({ log }: { log: CheckLog }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [copied, setCopied] = useState('');
  const lines = useMemo(() => log.text.split(/\r?\n/), [log.text]);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? lines.flatMap((line, i) => (line.toLowerCase().includes(needle) ? [i] : [])) : [];
  }, [lines, query]);
  const firstError = useMemo(
    () => lines.findIndex((line) => /##\[error\]|::error|\bFAIL(?:ED)?\b|\berror(?:\s+\w+)?:/i.test(line)),
    [lines]
  );
  const current = query.trim() ? matches[index] : firstError < 0 ? undefined : firstError;
  const output = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const pre = output.current;
    const hit = pre?.querySelector('mark');
    if (pre) pre.scrollTop = hit ? Math.max(0, hit.offsetTop - pre.clientHeight / 3) : 0;
  }, [current, log]);
  const move = (step: number) => {
    if (matches.length) setIndex((index + step + matches.length) % matches.length);
  };
  return (
    <>
      <div className="evidence-search">
        <Search size={14} />
        <input
          type="search"
          aria-label="Find in job log"
          placeholder="Find in log…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              move(e.shiftKey ? -1 : 1);
            }
          }}
        />
        {query.trim() && (
          <>
            <span role="status">
              {matches.length ? index + 1 : 0} / {matches.length}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={!matches.length}
              aria-label="Previous matching line"
              onClick={() => move(-1)}
            >
              <ArrowUp size={14} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!matches.length}
              aria-label="Next matching line"
              onClick={() => move(1)}
            >
              <ArrowDown size={14} />
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label="Copy job log"
          title="Copy job log"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(log.text);
              setCopied('Copied');
            } catch {
              setCopied('Copy unavailable');
            }
          }}
        >
          <Copy size={14} />
        </Button>
        {copied && <span role="status">{copied}</span>}
      </div>
      {log.truncated && <p>Showing the first 2 MB. Open GitHub for the complete log.</p>}
      <pre tabIndex={0} aria-label="Job log" ref={output}>
        {current === undefined ? (
          log.text || 'No log output.'
        ) : (
          <>
            {lines.slice(0, current).join('\n')}
            {current > 0 ? '\n' : ''}
            <mark data-error={!query.trim() || undefined}>{lines[current]}</mark>
            {'\n'}
            {lines.slice(current + 1).join('\n')}
          </>
        )}
      </pre>
    </>
  );
}

export function WorkflowEvidence({
  detail,
  revision,
  log,
  busy,
  error,
  load,
  onSource,
}: {
  detail: CheckDetails;
  revision: InspectionRevision;
  log?: CheckLog;
  busy: boolean;
  error: string;
  load: () => void;
  onSource: (url: string, path: string, line: number, sha: string) => void;
}) {
  const [source, setSource] = useState(false);
  const [selected, setSelected] = useState(0);
  const annotations = detail.annotations.filter((a) => a.path && a.startLine > 0);
  const annotation = annotations[selected] ?? annotations[0];
  const showSource = !!annotation && source;
  const failed = detail.job?.steps.find((s) => s.conclusion === 'failure');
  return (
    <section className="workflow-evidence" aria-label="Job evidence">
      {failed && <strong className="workflow-step-failure">{failed.name} failed</strong>}
      <div className="evidence-reader">
        <div className="evidence-toolbar">
          <Button size="sm" variant="ghost" aria-pressed={!showSource} onClick={() => setSource(false)}>
            <Terminal size={14} /> Log
          </Button>
          {annotation && (
            <Button size="sm" variant="ghost" aria-pressed={showSource} onClick={() => setSource(true)}>
              <FileCode2 size={14} /> Source
            </Button>
          )}
          {!showSource && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={load}>
              <RefreshCw size={13} />
              {busy ? 'Loading log…' : log ? 'Reload log' : 'Load log'}
            </Button>
          )}
        </div>
        {showSource ? (
          <>
            {annotations.length > 1 && (
              <select aria-label="Annotation" value={selected} onChange={(e) => setSelected(Number(e.target.value))}>
                {annotations.map((a, i) => (
                  <option key={i} value={i}>
                    {a.path}:{a.startLine}
                  </option>
                ))}
              </select>
            )}
            <SourceExcerpt key={annotation.path} revision={revision} annotation={annotation} />
          </>
        ) : (
          <>
            {error && <p role="alert">{error}</p>}
            {log && <LogOutput log={log} />}
          </>
        )}
        {annotation && (
          <div className="evidence-location">
            <button
              title={showSource ? 'Open in Changes' : 'Preview source'}
              onClick={() =>
                showSource
                  ? onSource(revision.url, annotation.path, annotation.startLine, revision.headSha)
                  : setSource(true)
              }
            >
              {annotation.path}:{annotation.startLine}
              {showSource ? ' · Open in Changes' : ''}
            </button>
            {showSource && <p>{annotation.message}</p>}
          </div>
        )}
      </div>
    </section>
  );
}

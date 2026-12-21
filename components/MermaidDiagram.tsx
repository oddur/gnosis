import { LoadingIndicator } from './LoadingState';
import { useEffect, useRef, useState } from 'react';
import { DiagramCanvas } from './DiagramCanvas';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { renderMermaid } from '../lib/mermaid';

export function MermaidDiagram({
  chart,
  title = 'Diagram',
  expanded,
  onExpandedChange,
}: {
  chart: string;
  title?: string;
  expanded?: boolean;
  onExpandedChange?: (open: boolean) => void;
}) {
  const expandButton = useRef<HTMLButtonElement>(null);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const [result, setResult] = useState<{ chart: string; dark: boolean; svg?: string; failed?: boolean }>();
  const [localOpen, setLocalOpen] = useState(false);
  const open = expanded ?? localOpen;
  const setOpen = onExpandedChange ?? setLocalOpen;
  const current = result?.chart === chart && result.dark === dark ? result : undefined;

  useEffect(() => {
    const observer = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void renderMermaid(chart, dark).then(
      (svg) => {
        if (!cancelled) setResult({ chart, dark, svg });
      },
      () => {
        if (!cancelled) setResult({ chart, dark, failed: true });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [chart, dark]);

  return (
    <figure className="mermaid-diagram" data-theme={dark ? 'dark' : 'light'} aria-label="Mermaid diagram">
      {current?.svg ? (
        <DiagramCanvas
          svg={current.svg}
          source={chart}
          mode="preview"
          onExpand={() => setOpen(true)}
          expandRef={expandButton}
          expanded={open}
        />
      ) : (
        <p className="text-sm text-muted-foreground" role="status">
          {current?.failed ? (
            'Could not render this diagram. Its source is shown below.'
          ) : (
            <LoadingIndicator announce={false}>Rendering diagram…</LoadingIndicator>
          )}
        </p>
      )}
      {current?.failed ? (
        <pre>
          <code>{chart}</code>
        </pre>
      ) : (
        <details className="mermaid-source">
          <summary>Diagram source</summary>
          <pre>
            <code>{chart}</code>
          </pre>
        </details>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="mermaid-dialog"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            expandButton.current?.focus({ preventScroll: true });
          }}
        >
          <DialogTitle className="mermaid-dialog-title">{title}</DialogTitle>
          {open && current?.svg && <DiagramCanvas svg={current.svg} source={chart} mode="expanded" />}
        </DialogContent>
      </Dialog>
    </figure>
  );
}

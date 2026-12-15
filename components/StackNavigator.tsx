import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, ChevronUp, CircleAlert, CircleCheck, Clock3, GitBranch, GitPullRequest, Minus, Network, PanelLeft, PanelRight, Plus } from 'lucide-react';
import type { StackNode } from '../lib/restack-navigation';

export interface StackSelection {
  url: string;
  original?: boolean;
}

/** One selection and one mounted inspector across the rail and the graph. */
export function StackNavigator({ nodes, selected, onSelect, children, summary, graphOnly = false, linear = true, action }: {
  nodes: StackNode[];
  selected: StackSelection;
  onSelect: (selection: StackSelection) => void;
  children: ReactNode;
  summary?: ReactNode;
  action?: ReactNode;
  graphOnly?: boolean;
  linear?: boolean;
}) {
  const [graph, setGraph] = useState(graphOnly);
  const [collapsed, setCollapsed] = useState(false);
  const [inspector, setInspector] = useState(true);
  const [zoom, setZoom] = useState(1);
  const list = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const index = nodes.findIndex(n => n.url === selected.url);
  const current = nodes[index];
  const dual = nodes.some(n => n.replay);
  function choose(node: StackNode, original = false) {
    onSelect({ url: node.url, original: original && !!node.replay });
    setInspector(true);
  }
  useEffect(() => {
    const rail = list.current;
    const active = rail?.querySelector<HTMLElement>('[aria-current=true]');
    if (!active || !rail) return;
    const rect = active.getBoundingClientRect();
    const viewport = rail.getBoundingClientRect();
    if (rect.top < viewport.top || rect.bottom > viewport.bottom)
      rail.scrollTop += rect.top - viewport.top - (viewport.height - rect.height) / 2;
    if (rect.left < viewport.left || rect.right > viewport.right)
      rail.scrollLeft += rect.left - viewport.left - (viewport.width - rect.width) / 2;
  }, [selected.url, selected.original, graph, collapsed, zoom, inspector]);
  useEffect(() => { if (detail.current) detail.current.scrollTop = 0; }, [selected.url, selected.original]);
  function fit() {
    const viewport = list.current;
    const content = viewport?.firstElementChild;
    if (!viewport || !content) return;
    const rect = content.getBoundingClientRect();
    const scale = Math.min(viewport.clientWidth / rect.width, viewport.clientHeight / rect.height);
    // Keep labels legible on very long stacks. The selected node scrolls into view after zoom.
    setZoom(Math.min(1, Math.max(.7, zoom * scale)));
  }
  function move(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const key = event.key;
    const direction = key === 'j' || key === 'ArrowDown' ? 1 : key === 'k' || key === 'ArrowUp' ? -1 : 0;
    const horizontal = graph && current?.replay && (key === 'ArrowLeft' || key === 'ArrowRight');
    if (!direction && !horizontal) return;
    event.preventDefault();
    event.stopPropagation();
    const node = nodes[index + direction];
    if (!node) return;
    const original = horizontal ? key === 'ArrowLeft' : selected.original;
    choose(node, original);
    const row = list.current?.querySelectorAll<HTMLElement>('.stack-map-row')[index + direction];
    row?.querySelector<HTMLElement>(original && node.replay ? '[data-original]' : '[data-plan]')?.focus({ preventScroll: true });
  }
  function card(node: StackNode, original = false) {
    const active = node.url === selected.url && original === !!selected.original;
    const sha = original || !node.replay ? node.head : node.replay.sha;
    const Icon = node.tone === 'success' ? CircleCheck : node.tone === 'warning' || node.tone === 'danger' ? CircleAlert
      : node.replay && !node.replay.sha ? Clock3 : GitPullRequest;
    return <button type="button" className="stack-map-node" data-tone={original ? 'muted' : node.tone}
      data-original={original ? '' : undefined} data-plan={!original ? '' : undefined}
      data-pr-link={node.url} aria-current={active} onClick={() => choose(node, original)}
      title={`#${node.number} ${node.title}\n${node.branch} → ${node.base}${sha ? '\n' + sha : ''}`}>
      {!graph && <Icon size={15} aria-hidden="true" />}
      <span className="stack-map-label"><span>#{node.number}</span> <strong>{node.title}</strong></span>
      <span className="stack-map-state">{original ? node.branch || 'On GitHub' : node.status}</span>
      {graph && sha && <code>{sha.slice(0, 7)}</code>}
    </button>;
  }
  return <div className="stack-navigator" data-mode={graph ? 'graph' : 'workbench'} data-dual={dual} data-linear={linear}
    data-collapsed={!graph && collapsed} data-inspector={!graph || inspector}>
    <div className="stack-map-bar">
      {!graphOnly && <>
        <button type="button" aria-label="Pull request navigator" aria-expanded={!collapsed} hidden={graph}
          title="Toggle pull requests" onClick={() => setCollapsed(!collapsed)}><PanelLeft size={15} /></button>
        <button type="button" aria-pressed={graph} onClick={() => {
          if (graph && selected.original && current) choose(current);
          setGraph(!graph);
          setInspector(true);
        }}><Network size={15} />Graph</button>
      </>}
      {graph && <>
        <button type="button" aria-label="Zoom out" disabled={zoom <= 0.7} onClick={() => setZoom(Math.max(.7, zoom - .1))}><Minus size={14} /></button>
        <button type="button" title="Fit graph" onClick={fit}>Fit</button>
        <button type="button" aria-label="Zoom in" disabled={zoom >= 1.5} onClick={() => setZoom(Math.min(1.5, zoom + .1))}><Plus size={14} /></button>
        <button type="button" aria-label="Branch inspector" aria-expanded={inspector} onClick={() => setInspector(!inspector)}><PanelRight size={15} /></button>
      </>}
      <span className="stack-map-summary">{summary}</span>
      {action}
      <span className="stack-map-current">#{current?.number}</span>
      <button type="button" title="Previous PR (K)" aria-label="Previous pull request" disabled={index <= 0} onClick={() => choose(nodes[index - 1])}><ChevronUp size={15} /></button>
      <button type="button" title="Next PR (J)" aria-label="Next pull request" disabled={index < 0 || index === nodes.length - 1} onClick={() => choose(nodes[index + 1])}><ChevronDown size={15} /></button>
    </div>
    <div className="stack-map-panes">
      <div className="stack-map-scroll" ref={list} role="navigation" aria-label="Stack pull requests" onKeyDown={move}>
        <div className="stack-map-list" style={graph ? { zoom } : undefined}>
          {graph && dual && <div className="stack-map-legend"><span>On GitHub</span><span>Restack plan</span></div>}
          {nodes.map(node => <div className="stack-map-row" data-pair={!!node.replay} key={node.url}>
            {graph && node.replay && <>{card(node, true)}<ArrowRight size={14} aria-hidden="true" /></>}
            {card(node)}
          </div>)}
          {linear && <div className="stack-map-base"><GitBranch size={13} />{nodes.at(-1)?.base}</div>}
        </div>
      </div>
      <div className="stack-map-inspector" ref={detail} data-diff-scroller="" role="region" aria-label="Branch inspector">{children}</div>
    </div>
  </div>;
}

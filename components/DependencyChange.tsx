import { useCallback, useId, useMemo, useRef, useState } from 'react';
import { Button } from './ui/button';
import {
  LEGEND_LIMIT,
  MARK_GLYPH,
  MARK_WORD,
  changeList,
  changeSummary,
  dependencyMermaid,
  displayGraph,
  foldLabel,
  legendMarks,
  listText,
  summaryPartWords,
  summaryText,
  type ChangeMark,
  type DependencyDiagramData,
  type FoldGroup,
  type LegendMark,
  type ListGroup,
  type SummaryPart,
} from '../lib/dependency-graph-display';
import type { ExplanationDiagram } from '../lib/explanation-diagrams';

/**
 * How a dependency graph diagram (lib/dependency-graph-display.ts) shows its change around the picture: the legend
 * and the Show as list switch above it, the summary line under it, and the folds. The diagram card
 * (components/ExplanationDiagrams.tsx) draws them for any diagram that carries `dependency`, in the app and in an
 * export alike.
 */

export interface DependencyView {
  data: DependencyDiagramData;
  /** The diagram with its picture for the folds now open. */
  diagram: ExplanationDiagram;
  /** Closed folds by their Mermaid node id. */
  foldNodes: Map<string, FoldGroup>;
  folds: FoldGroup[];
  open: ReadonlySet<string>;
  toggle: (fold: string) => void;
  asList: boolean;
  setAsList: (on: boolean) => void;
  /** A fold can open: false in an export that has no drawing for it. */
  foldable: boolean;
  /** What a fold toggle left to focus (`hide:<fold>` or `show:<fold>`), until `focused`. */
  focus?: string;
  focused: () => void;
  /** The Text version of the picture. */
  text: string;
}

/** The dependency view state of a diagram card, or undefined for any other diagram. */
export function useDependencyView(diagram: ExplanationDiagram): DependencyView | undefined {
  const data = diagram.dependency;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [asList, setAsList] = useState(false);
  // After a fold opens or closes, focus goes to its counterpart: the Hide button, or the fold's node or Show button.
  const [focus, setFocus] = useState<string>();
  const openRef = useRef(open);
  openRef.current = open;
  const toggle = useCallback((fold: string) => {
    const next = new Set(openRef.current);
    const closing = next.delete(fold);
    if (!closing) next.add(fold);
    setOpen(next);
    setFocus(`${closing ? 'show' : 'hide'}:${fold}`);
  }, []);
  const focused = useCallback(() => setFocus(undefined), []);
  // A pending focus belongs to the view it was asked in: another diagram (Modules | Calls) or the list switch drops it.
  const [focusKey, setFocusKey] = useState(diagram.id);
  if (focusKey !== diagram.id) {
    setFocusKey(diagram.id);
    setFocus(undefined);
  }
  const switchList = useCallback((on: boolean) => {
    setAsList(on);
    setFocus(undefined);
  }, []);
  const drawn = useMemo(() => {
    if (!data) return undefined;
    const { source, links, folds } = dependencyMermaid(data, open);
    return {
      diagram: { ...diagram, mermaid: source, ...(links.length ? { links } : {}) },
      foldNodes: new Map(folds.map(({ node, fold }) => [node, fold])),
      folds: displayGraph(data, open).folds,
      // The Text version: the summary line and its notes, then the list as text, glyphs and all.
      text: [summaryText(changeSummary(data)), (data.notes ?? []).join('\n'), listText(changeList(data, open))].filter(Boolean).join('\n\n'),
    };
  }, [data, diagram, open]);
  if (!data || !drawn) return undefined;
  // Too large to draw (the overview's list fallback): only the list.
  return { data, ...drawn, open, toggle, asList: asList || !!data.listOnly, setAsList: switchList, foldable: data.foldable !== false, focus, focused };
}

/** Above the picture: the Show as list switch and the legend. */
export function DependencyChangeBar({ view }: { view: DependencyView }) {
  const marks = useMemo(() => legendMarks(displayGraph(view.data, view.open)), [view.data, view.open]);
  // A list with no picture to switch to: its glyphs say each change, so there is no legend either.
  if (view.data.listOnly) return null;
  return (
    <div className="dependency-change-bar">
      <button
        type="button"
        role="switch"
        aria-checked={view.asList}
        className="dependency-list-switch"
        data-on={view.asList || undefined}
        onClick={() => view.setAsList(!view.asList)}
      >
        <span className="dependency-list-switch-track" aria-hidden="true">
          <span className="dependency-list-switch-thumb" />
        </span>
        Show as list
      </button>
      <DependencyLegend marks={marks} view={view.data.view} foldable={view.foldable} />
    </div>
  );
}

/** Under the picture: the summary line, and a Hide button for each open fold. */
export function DependencyChangeFooter({ view }: { view: DependencyView }) {
  const parts = useMemo(() => changeSummary(view.data), [view.data]);
  const opened = view.folds.filter((fold) => view.open.has(fold.id));
  return (
    <div className="dependency-change-footer">
      <DependencySummary parts={parts} />
      {!!view.data.notes?.length && (
        <ul className="dependency-change-notes" data-testid="dependency-notes">
          {view.data.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {!view.asList && opened.length > 0 && (
        <div className="dependency-fold-controls">
          {opened.map((fold) => (
            <Button key={fold.id} variant="outline" size="sm" aria-expanded="true" data-fold-focus={`hide:${fold.id}`} onClick={() => view.toggle(fold.id)}>
              Hide {foldLabel(fold)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** "6 modules +1 · 14 imports +3 −2 · 1 moved": + in the added colour, − in the removed one, each said in words. */
export function DependencySummary({ parts }: { parts: readonly SummaryPart[] }) {
  if (!parts.length) return null;
  return (
    <p className="dependency-summary" data-testid="dependency-summary">
      {parts.map((part, index) => (
        <span key={part.kind} className="dependency-summary-part" data-kind={part.kind} data-count={part.count} data-added={part.added} data-removed={part.removed}>
          {index > 0 && (
            <span className="dependency-summary-sep" aria-hidden="true">
              {' · '}
            </span>
          )}
          <span className="sr-only">{summaryPartWords(part)}</span>
          <span aria-hidden="true">
            {part.count} {part.noun}
            {part.added > 0 && <span className="dependency-summary-added"> +{part.added}</span>}
            {part.removed > 0 && <span className="dependency-summary-removed"> −{part.removed}</span>}
          </span>
        </span>
      ))}
    </p>
  );
}

const Glyph = ({ mark }: { mark: ChangeMark }) => (
  <>
    <span className="dependency-glyph" data-mark={mark} aria-hidden="true">
      {MARK_GLYPH[mark]}
    </span>
    <span className="sr-only">{MARK_WORD[mark]}: </span>
  </>
);

/** The same graph as a list, grouped by module, with the folds the picture has. */
export function DependencyList({ view }: { view: DependencyView }) {
  const groups = useMemo(() => changeList(view.data, view.open), [view.data, view.open]);
  const label = view.data.view === 'modules' ? 'Module dependencies as a list' : 'Calls as a list';
  // An open fold's members follow its Hide button, where the fold was.
  const firstOfFold = useMemo(() => {
    const first = new Map<string, FoldGroup>();
    for (const fold of view.folds)
      if (view.open.has(fold.id)) {
        const group = groups.find((candidate) => (view.data.view === 'modules' ? fold.members.includes(candidate.id) : candidate.id === fold.parent));
        if (group) first.set(group.id, fold);
      }
    return first;
  }, [groups, view.folds, view.open, view.data.view]);
  return (
    <ul className="dependency-list" aria-label={label} data-testid="dependency-list">
      {groups.map((group) => (
        <DependencyListGroup key={group.id} group={group} view={view} openedHere={firstOfFold.get(group.id)} />
      ))}
    </ul>
  );
}

function DependencyListGroup({ group, view, openedHere }: { group: ListGroup; view: DependencyView; openedHere?: FoldGroup }) {
  const headingId = useId();
  return (
    <li className="dependency-list-group" data-group={group.id} data-mark={group.mark} aria-labelledby={headingId}>
      {openedHere && (
        <Button variant="outline" size="sm" className="dependency-list-fold" aria-expanded="true" data-fold-focus={`hide:${openedHere.id}`} onClick={() => view.toggle(openedHere.id)}>
          Hide {foldLabel(openedHere)}
        </Button>
      )}
      <p className="dependency-list-heading" id={headingId}>
        {view.data.view === 'modules' && <Glyph mark={group.mark} />}
        <span className="dependency-list-name" data-mark={view.data.view === 'modules' ? group.mark : undefined}>
          {group.title}
        </span>
        {group.detail && <span className="dependency-list-note">{group.detail}</span>}
        {view.data.view === 'modules' && group.fold && view.foldable && (
          <Button variant="outline" size="sm" className="dependency-list-fold" aria-expanded="false" data-fold-focus={`show:${group.fold.id}`} onClick={() => view.toggle((group.fold as FoldGroup).id)}>
            Show {group.fold.members.length} {group.fold.noun}
          </Button>
        )}
      </p>
      {group.rows.length > 0 && (
        <ul>
          {group.rows.map((row) => (
            <li key={row.ref} className="dependency-list-row" data-mark={row.mark} data-nested={row.nested || undefined} data-ref={row.ref}>
              <Glyph mark={row.mark} />
              <span className="dependency-list-name" data-mark={row.mark}>
                {row.text}
              </span>
              {row.note && <span className="dependency-list-note">{row.note}</span>}
              {row.fold && view.foldable && (
                <Button variant="outline" size="sm" className="dependency-list-fold" aria-expanded="false" data-fold-focus={`show:${row.fold.id}`} onClick={() => view.toggle((row.fold as FoldGroup).id)}>
                  Show {row.fold.members.length} {row.fold.noun}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

const EDGE = (dash?: string, width = 1.5) => (
  <svg aria-hidden="true" width="28" height="8" viewBox="0 0 28 8">
    <line x1="1" y1="4" x2="27" y2="4" strokeWidth={width} {...(dash ? { strokeDasharray: dash } : {})} />
  </svg>
);

/** What each mark means, in words: a line style or a labelled chip, never a colour alone. */
function legendItem(mark: LegendMark, view: DependencyDiagramData['view'], foldable: boolean) {
  const edge = view === 'modules' ? 'import' : 'call';
  switch (mark) {
    case 'edge-added':
      return (
        <>
          {EDGE(undefined, 3)}Added {edge}
        </>
      );
    case 'edge-removed':
      return (
        <>
          {EDGE('3 3')}Removed {edge}
        </>
      );
    case 'edge-unchanged':
      return (
        <>
          {EDGE()}Unchanged {edge}
        </>
      );
    case 'edge-moved':
      return (
        <>
          {EDGE('3 3')}
          {EDGE()}
          {view === 'modules' ? 'Imports' : 'Calls'} before and after a move
        </>
      );
    case 'node-added':
      return (
        <>
          <span className="dependency-legend-chip" data-kind="added">
            Added
          </span>
          New {view === 'modules' ? 'module' : 'definition'}
        </>
      );
    case 'node-removed':
      return (
        <>
          <span className="dependency-legend-chip" data-kind="removed">
            Removed
          </span>
          <span>
            <s>Struck</s>, dashed outline
          </span>
        </>
      );
    case 'node-changed':
      return (
        <>
          <span className="dependency-legend-chip" data-kind="changed">
            Changed
          </span>
          Changed in this PR
        </>
      );
    case 'node-moved':
      return (
        <>
          <span className="dependency-legend-chip" data-kind="moved">
            Moved
          </span>
          with “moved from”, and its
          <span className="dependency-legend-chip" data-kind="old">
            Old place
          </span>
        </>
      );
    case 'fold':
      return foldable ? <>A folded group of 10 or more: select it to show them</> : <>A folded group of 10 or more</>;
    case 'cycle':
      return <>“cycle”: an edge on a new import cycle</>;
  }
}

/** The legend: the marks the picture draws, the first few shown and the rest behind "N more". */
export function DependencyLegend({ marks, view, foldable = true }: { marks: readonly LegendMark[]; view: DependencyDiagramData['view']; foldable?: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? marks : marks.slice(0, LEGEND_LIMIT);
  const more = marks.length - shown.length;
  return (
    <ul className="dependency-legend" aria-label="Legend">
      {shown.map((mark) => (
        <li key={mark} data-mark={mark}>
          {legendItem(mark, view, foldable)}
        </li>
      ))}
      {(more > 0 || (all && marks.length > LEGEND_LIMIT)) && (
        <li>
          <Button variant="ghost" size="sm" className="dependency-legend-more" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Fewer' : `${more} more`}
          </Button>
        </li>
      )}
    </ul>
  );
}

/** A fold node in the picture as a button: its label and what it does. */
export const foldNodeLabel = (fold: FoldGroup) => `${foldLabel(fold)} in ${fold.parent || 'the root'}: show them`;


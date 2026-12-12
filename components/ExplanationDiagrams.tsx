import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { ChevronDown, ChevronRight, Maximize2 } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { DiagramViewport } from './DiagramViewport';
import { SvgIllustration } from './SvgIllustration';
import { MermaidDiagram } from './MermaidDiagram';
import { LoadingIndicator } from './LoadingState';
import { renderDiagramMermaid } from '../lib/mermaid';
import { looksLikeIdentifier, markBandNotes } from '../lib/diagram-theme';
import { columnBucket, preferredDirection, svgNaturalSize, topToBottomSource } from '../lib/diagram-direction';
import { settledObserver } from '../lib/resize-activity';
import { mermaidNodeId, outlineFlowchart, outlineSequence, type MermaidKind } from '../lib/mermaid-diagram';
import { outlineState } from '../lib/state-diagram';
import { outlineClass } from '../lib/class-diagram';
import {
  diagramTextAlternative,
  drawableIntents,
  mermaidKindOf,
  orderDiagrams,
  type DiagramIntent,
  type DiagramKind,
  type DiagramLink,
  type ExplanationDiagram,
} from '../lib/explanation-diagrams';
import { registerSettled } from '../lib/test-settled';
import { DependencyChangeBar, DependencyChangeFooter, DependencyList, foldNodeLabel, useDependencyView } from './DependencyChange';
import type { FoldGroup } from '../lib/dependency-graph-display';
import { DiagramSourceContext } from '../lib/diagram-sources';
import type { DiagramPlan } from '../lib/types';

/**
 * Explanation diagrams in the reader (docs/diagrams.md): a stack above a section's code, or full width under the
 * overview. Each diagram has its title and takeaway, a text version, an expanded view, and click-to-code on linked
 * nodes. While a diagram is drawn, a placeholder holds its height; a dropped one leaves no slot.
 */

/** How long a fold's counterpart may take to be drawn before its focus is dropped. */
const FOLD_FOCUS_MS = 5000;

/** The smallest scale a diagram is shown at inline; labels stay at least 85% of their 14px. */
const READABLE_SCALE = 0.85;

const KIND_LABEL: Record<DiagramKind, string> = {
  architecture: 'Architecture',
  class: 'Types',
  decision: 'Decision',
  state: 'States',
  sequence: 'Sequence',
  illustration: 'Illustration',
};
const DRAWING_LABEL: Record<DiagramKind, string> = {
  architecture: 'Drawing architecture diagram…',
  decision: 'Drawing decision diagram…',
  state: 'Drawing state diagram…',
  class: 'Drawing type diagram…',
  sequence: 'Drawing sequence diagram…',
  illustration: 'Drawing illustration…',
};

// ── Fold, per place, for this session ────────────────────────────────────────────────────────────────────────────

// Diagrams open by default. Folding a stack folds only its place (the overview or one section), and only for this
// session: the choice lives in memory, never in storage, so a restart opens every diagram again. Before this, one
// fold for every stack was kept in storage, and a reader who folded once never saw a diagram again; that key goes.
const LEGACY_COLLAPSED_KEY = 'gnosis-explanation-diagrams-collapsed';
try {
  if (typeof localStorage !== 'undefined') localStorage.removeItem(LEGACY_COLLAPSED_KEY);
} catch {
  // Storage unavailable: nothing was kept there either.
}
const foldedPlaces = new Set<string>();
const foldListeners = new Set<() => void>();
function subscribeFolds(listener: () => void) {
  foldListeners.add(listener);
  return () => foldListeners.delete(listener);
}
function setPlaceFolded(key: string, folded: boolean) {
  if (folded === foldedPlaces.has(key)) return;
  if (folded) {
    foldedPlaces.add(key);
    // A long session keeps only the latest folds.
    while (foldedPlaces.size > 200) foldedPlaces.delete(foldedPlaces.values().next().value as string);
  } else foldedPlaces.delete(key);
  for (const listener of foldListeners) listener();
}
/** Whether this place's diagrams are folded: open unless the reader folded them in this session. */
function usePlaceFolded(key: string): [boolean, (folded: boolean) => void] {
  const folded = useSyncExternalStore(subscribeFolds, () => foldedPlaces.has(key), () => false);
  return [folded, useCallback((next: boolean) => setPlaceFolded(key, next), [key])];
}

// ── Theme ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function useDarkTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

// For the browser checks: every Mermaid diagram on the page has rendered for the current theme.
const rendering = new Set<string>();
let settledRegistered = false;
function trackRendering(id: string, busy: boolean) {
  if (busy) rendering.add(id);
  else rendering.delete(id);
  if (!settledRegistered) {
    settledRegistered = true;
    registerSettled('explanation-diagrams', () => (rendering.size ? `${rendering.size} diagrams are rendering` : true));
  }
}

// ── The stack ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** One place's diagrams: "overview" or a section's slide id, where a Draw saves its diagram. */
export interface DiagramPlace {
  placeId: string;
  diagrams: readonly ExplanationDiagram[];
  plan?: DiagramPlan;
}

export interface DiagramStackProps {
  /**
   * The places this stack shows: one, or, in a single-section explanation (no overview), the overview's and the
   * section's together.
   */
  places: readonly DiagramPlace[];
  /** The saved explanation, for Draw. Unset while generating. */
  reviewId?: string;
  variant: 'section' | 'overview';
  /** Whether a link lands in this place's code. */
  canShowCode?: (link: DiagramLink) => boolean;
  /** Scrolls this place's code to a link. */
  onShowCode?: (link: DiagramLink) => void;
  /** Opens a link elsewhere in the PR in Changes. */
  onOpenInChanges?: (link: DiagramLink) => void;
  /**
   * The section's schema diff (components/SchemaDiffCards.tsx), first in the stack: drawn by code from its migrations,
   * never by the diagram pipeline. The stack shows for it alone.
   */
  schema?: ReactNode;
  /**
   * The PR's dependency graph (components/DependencyGraphCard.tsx), after the schema: built from the code, never by
   * the diagram pipeline. The stack shows for it alone.
   */
  dependencies?: ReactNode;
  /**
   * Which explanation this stack belongs to, for its fold: the same for a draft and the review it saves as (the PR and
   * its head). Unset in an exported reader, which holds one explanation.
   */
  foldKey?: string;
  /** False when an outer fold already wraps the stack (the exported reader on a phone): the stack has no fold of its own. */
  foldable?: boolean;
}

type PlacedIntent = DiagramIntent & { placeId: string; key: string };

export function DiagramStack({ places, reviewId, variant, canShowCode, onShowCode, onOpenInChanges, schema, dependencies, foldKey = '', foldable = true }: DiagramStackProps) {
  // One place's fold, by explanation and place: the overview and each section fold on their own.
  const [placeFolded, setCollapsed] = usePlaceFolded(`${foldKey}\u0000${places.map((place) => place.placeId).join(' ')}`);
  // Folding or showing swaps one button for the other: focus follows to the one that is shown.
  const toggleRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const toggle = (next: boolean) => {
    refocus.current = true;
    setCollapsed(next);
  };
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    toggleRef.current?.focus();
  }, [placeFolded]);
  const [drawing, setDrawing] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState('');
  // Draws that ended without a diagram: their slot goes at once, before the saved explanation reloads.
  const [gone, setGone] = useState<Set<string>>(new Set());
  const shown = useMemo(() => orderDiagrams(places.flatMap((place) => place.diagrams)), [places]);
  const placeholders = useMemo(
    () =>
      places.flatMap((place) =>
        (place.plan?.drawing ?? []).flatMap((id): PlacedIntent[] => {
          const intent = place.plan?.intents.find((candidate) => candidate.id === id);
          return intent ? [{ ...intent, placeId: place.placeId, key: `${place.placeId}\u0000${id}` }] : [];
        })
      ),
    [places]
  );
  const drawable = useMemo(
    () =>
      reviewId
        ? places.flatMap((place) =>
            drawableIntents(place.plan, place.diagrams)
              .map((intent): PlacedIntent => ({ ...intent, placeId: place.placeId, key: `${place.placeId}\u0000${intent.id}` }))
              .filter((intent) => !gone.has(intent.key))
          )
        : [],
    [places, reviewId, gone]
  );
  // A Draw that finished: the reader reloads the explanation, which drops the intent from the plan.
  useEffect(() => {
    setDrawing((current) => {
      const next = new Set([...current].filter((key) => drawable.some((intent) => intent.key === key)));
      return next.size === current.size ? current : next;
    });
  }, [drawable]);
  const draw = useCallback(
    (intent: PlacedIntent) => {
      if (!reviewId) return;
      setNotice('');
      setDrawing((current) => new Set(current).add(intent.key));
      window.electronAPI.drawExplanationDiagram(reviewId, intent.placeId, intent.id).then(
        (result) => {
          if (result.status === 'ready') return;
          setGone((current) => new Set(current).add(intent.key));
          setNotice(`“${intent.title}” was not drawn. Details are in Activity.`);
        },
        (error: unknown) => {
          setDrawing((current) => {
            const next = new Set(current);
            next.delete(intent.key);
            return next;
          });
          setNotice(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(error));
        }
      );
    },
    [reviewId]
  );
  const pending = [...placeholders, ...drawable.filter((intent) => drawing.has(intent.key))];
  const offered = drawable.filter((intent) => !drawing.has(intent.key));
  const count = (schema ? 1 : 0) + (dependencies ? 1 : 0) + shown.length + pending.length + offered.length;
  if (!count && !notice) return null;
  // A stack with only a notice has nothing to fold: it shows the notice alone.
  const canFold = foldable && count > 0;
  const collapsed = canFold && placeFolded;
  // Folded, the button counts and names what is drawn; diagrams still to draw are counted after it.
  const titles = [...(schema ? ['Schema'] : []), ...(dependencies ? ['Dependencies'] : []), ...shown.map((diagram) => diagram.title)];
  const plural = (n: number) => `${n} ${n === 1 ? 'diagram' : 'diagrams'}`;
  const extras = [...(pending.length ? [`${pending.length} drawing`] : []), ...(offered.length ? [`${offered.length} to draw`] : [])];
  // "Show 1 diagram · 2 drawing · 1 to draw"; with nothing drawn yet, "Show 2 diagrams drawing" or "Show 2 diagrams to draw".
  const lead = titles.length ? plural(titles.length) : pending.length ? `${plural(pending.length)} drawing` : `${plural(offered.length)} to draw`;
  const showLabel = `Show ${[lead, ...(titles.length ? extras : extras.slice(1))].join(' · ')}`;
  const label = count === 1 ? 'Diagram' : 'Diagrams';
  return (
    <section
      className="explanation-diagrams"
      data-variant={variant}
      data-collapsed={collapsed || undefined}
      aria-label={label}
      data-diagram-place={places.map((place) => place.placeId).join(' ')}
    >
      {collapsed ? (
        // Folded: a real button that says what it brings back, with the titles beside it.
        <div className="explanation-diagrams-folded">
          <Button ref={toggleRef} variant="secondary" className="explanation-diagrams-show" aria-expanded={false} onClick={() => toggle(false)}>
            <ChevronRight aria-hidden="true" />
            {showLabel}
          </Button>
          {titles.length > 0 && <span className="explanation-diagrams-titles" title={titles.join(' · ')}>{titles.join(' · ')}</span>}
        </div>
      ) : canFold ? (
        <div className="explanation-diagrams-header">
          <button
            ref={toggleRef}
            type="button"
            className="explanation-diagrams-toggle"
            aria-expanded
            onClick={() => toggle(true)}
            title={count === 1 ? 'Hide this diagram' : 'Hide these diagrams'}
          >
            <ChevronDown aria-hidden="true" size={14} className="explanation-diagrams-chevron" />
            <span>{label}</span>
          </button>
        </div>
      ) : null}
      {notice && (
        <p className="explanation-diagrams-notice" role="status">
          {notice}
        </p>
      )}
      {!collapsed && (
        <div className="explanation-diagrams-list">
          {schema}
          {dependencies}
          {shown.map((diagram) => (
            <DiagramCard
              key={diagram.id}
              diagram={diagram}
              canShowCode={canShowCode}
              onShowCode={onShowCode}
              onOpenInChanges={onOpenInChanges}
            />
          ))}
          {pending.map((intent) => (
            <div
              key={intent.key}
              className="explanation-diagram-card explanation-diagram-placeholder"
              data-kind={intent.kind}
              data-diagram-id={intent.id}
            >
              <header className="explanation-diagram-head">
                <h3 className="explanation-diagram-title">{intent.title}</h3>
                <span className="explanation-diagram-kind">{KIND_LABEL[intent.kind]}</span>
              </header>
              <div className="explanation-diagram-reserve">
                <LoadingIndicator>{DRAWING_LABEL[intent.kind]}</LoadingIndicator>
              </div>
            </div>
          ))}
          {offered.map((intent) => (
            <div key={intent.key} className="explanation-diagram-card explanation-diagram-offer" data-kind={intent.kind} data-diagram-id={intent.id}>
              <div className="explanation-diagram-offer-text">
                <header className="explanation-diagram-head">
                  <h3 className="explanation-diagram-title">{intent.title}</h3>
                  <span className="explanation-diagram-kind">{KIND_LABEL[intent.kind]}</span>
                </header>
                <p className="explanation-diagram-takeaway">{intent.question}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => draw(intent)} aria-label={`Draw ${intent.title}`}>
                Draw
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ── One diagram ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One diagram: its title, kind and takeaway, the drawing, and its text version. A diagram built from the code
 * (`computed`, the dependency graph) says so where the kind goes; `children` go under the takeaway (its legend).
 */
export function DiagramCard({
  diagram,
  canShowCode,
  onShowCode,
  onOpenInChanges,
  children,
}: {
  diagram: ExplanationDiagram;
  canShowCode?: (link: DiagramLink) => boolean;
  onShowCode?: (link: DiagramLink) => void;
  onOpenInChanges?: (link: DiagramLink) => void;
  children?: ReactNode;
}) {
  const textId = useId();
  const [expanded, setExpanded] = useState(false);
  // A dependency graph (lib/dependency-graph-display.ts) draws the picture for its open folds, and can show a list.
  const dependency = useDependencyView(diagram);
  const drawn = dependency?.diagram ?? diagram;
  const text = useMemo(() => dependency?.text ?? diagramTextAlternative(drawn), [drawn, dependency?.text]);
  // After a fold opens or closes, its counterpart takes focus once it is drawn (components/DependencyChange.tsx).
  const figure = useRef<HTMLElement>(null);
  const pendingFocus = dependency?.focus;
  const focused = dependency?.focused;
  useEffect(() => {
    const root = figure.current;
    if (!pendingFocus || !root) return;
    const attempt = () => {
      const target = [...root.querySelectorAll<HTMLElement | SVGElement>('[data-fold-focus]')].find((element) => element.dataset.foldFocus === pendingFocus);
      if (!target) return false;
      target.focus();
      focused?.();
      return true;
    };
    if (attempt()) return;
    const observer = new MutationObserver(() => {
      if (attempt()) stop();
    });
    // A target that never comes (the drawing failed) gives up soon, rather than taking focus much later.
    const timer = setTimeout(() => {
      observer.disconnect();
      focused?.();
    }, FOLD_FOCUS_MS);
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
    };
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-fold-focus'] });
    return stop;
  }, [pendingFocus, focused]);
  // A linked node opens its code: here when the section shows it, else in Changes. A closed fold opens in place.
  const activate = useMemo(() => {
    const links = new Map((drawn.links ?? []).map((link) => [link.node, link]));
    const act = (node: string) => {
      const link = links.get(node);
      if (!link) return;
      if (canShowCode?.(link)) onShowCode?.(link);
      else onOpenInChanges?.(link);
    };
    const reachable = new Set(
      [...links.values()].filter((link) => canShowCode?.(link) || !!onOpenInChanges).map((link) => link.node)
    );
    const folds = dependency?.foldable ? dependency.foldNodes : undefined;
    return { act, reachable, links, ...(folds?.size ? { folds, toggle: dependency?.toggle } : {}) };
  }, [drawn.links, canShowCode, onShowCode, onOpenInChanges, dependency?.foldNodes, dependency?.foldable, dependency?.toggle]);
  return (
    <figure ref={figure} className="explanation-diagram-card" data-kind={diagram.kind} data-diagram-id={diagram.id} aria-describedby={textId}>
      <header className="explanation-diagram-head">
        <h3 className="explanation-diagram-title">{diagram.title}</h3>
        <span className="explanation-diagram-kind">{diagram.computed ? 'Built from the code' : KIND_LABEL[diagram.kind]}</span>
        {diagram.mermaid && !diagram.legacy && !dependency?.asList && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="explanation-diagram-expand"
            aria-label={`Expand ${diagram.title}`}
            title="Expand diagram"
            aria-haspopup="dialog"
            onClick={() => setExpanded(true)}
          >
            <Maximize2 aria-hidden="true" />
          </Button>
        )}
      </header>
      {diagram.takeaway && <p className="explanation-diagram-takeaway">{diagram.takeaway}</p>}
      {children}
      {dependency && <DependencyChangeBar view={dependency} />}
      {dependency?.asList ? (
        <DependencyList view={dependency} />
      ) : diagram.mermaid && diagram.legacy ? (
        // A saved Mermaid diagram keeps its renderer (DESIGN.md): the author's chart, with pan, zoom and its source.
        <div className="explanation-diagram-art explanation-diagram-legacy">
          <MermaidDiagram chart={diagram.mermaid} title={diagram.title} />
        </div>
      ) : diagram.mermaid ? (
        <MermaidArt diagram={drawn} activate={activate} expanded={expanded} onExpandedChange={setExpanded} />
      ) : diagram.svgIllustration ? (
        <div className="explanation-diagram-art explanation-diagram-svg">
          <SvgIllustration
            illustration={diagram.svgIllustration}
            canShowCode={(evidence) => !!canShowCode?.({ node: '', ...evidence })}
            onShowCode={(evidence) => onShowCode?.({ node: '', ...evidence })}
          />
        </div>
      ) : null}
      {dependency && <DependencyChangeFooter view={dependency} />}
      <details className="explanation-diagram-text">
        <summary>Text version</summary>
        <pre id={textId}>{text}</pre>
      </details>
    </figure>
  );
}

// Each drawing's last height in the reader, by source: kept for the session and across launches (a small, capped
// store), so a diagram mounts at its own height.
const HEIGHTS_KEY = 'gnosis-explanation-diagram-heights';
let heights: Map<string, number> | undefined;
const heightKey = (source: string) => {
  let hash = 0;
  for (let i = 0; i < source.length; i++) hash = (Math.imul(hash, 31) + source.charCodeAt(i)) | 0;
  return `${source.length}:${hash}`;
};
function storedHeights(): Map<string, number> {
  if (heights) return heights;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(HEIGHTS_KEY) ?? '[]');
    heights = new Map(Array.isArray(saved) ? (saved as [string, number][]).filter(([k, v]) => typeof k === 'string' && v > 0) : []);
  } catch {
    heights = new Map();
  }
  return heights;
}
function rememberHeight(source: string, height: number) {
  if (!(height > 0)) return;
  const map = storedHeights();
  const key = heightKey(source);
  if (map.get(key) === Math.round(height)) return;
  map.delete(key);
  map.set(key, Math.round(height));
  while (map.size > 200) map.delete(map.keys().next().value as string);
  try {
    localStorage.setItem(HEIGHTS_KEY, JSON.stringify([...map]));
  } catch {
    // Storage full or unavailable: the session still remembers.
  }
}
/** The reserve before a drawing renders: its last height, else a rough estimate from its outline. */
function reservedHeight(source: string, kind: MermaidKind): number {
  const known = storedHeights().get(heightKey(source));
  if (known) return known;
  if (kind === 'state') {
    const outline = outlineState(source);
    return Math.min(900, 90 + 70 * Math.ceil(outline.states.length / (outline.direction === 'LR' ? 3 : 2)));
  }
  if (kind === 'class') {
    const outline = outlineClass(source);
    return Math.min(900, 120 + 60 * Math.ceil(outline.types.length / 3) + 18 * Math.max(0, ...outline.types.map((type) => type.members.length)));
  }
  if (kind === 'sequence') {
    const outline = outlineSequence(source);
    return Math.min(1200, 110 + 46 * outline.messages.length + 24 * outline.blocks.length + 30 * outline.notes.length);
  }
  const outline = outlineFlowchart(source);
  const tall = /^(TB|TD|BT)$/.test(outline.direction);
  return Math.min(900, tall ? 90 + 70 * Math.ceil(outline.nodes.length / 2) : 140 + 30 * outline.subgraphs.length + 18 * outline.nodes.length);
}

// ── Too wide for the column: top to bottom ────────────────────────────────────────────────────────────────────────

// An architecture diagram that would scale below a readable label size in its column is drawn again top to bottom
// (lib/diagram-direction.ts); the expanded view keeps the author's direction. Top-to-bottom drawings are cached by theme
// and source, and the choice by theme, source and column bucket, so a resize decides again only across a bucket.
type InlineChoice = { svg: string; direction: 'original' | 'TB' };
const CACHE_LIMIT = 100;
const topToBottomRenders = new Map<string, Promise<string | undefined>>();
const inlineChoices = new Map<string, InlineChoice>();
function remember<T>(map: Map<string, T>, key: string, value: T): T {
  map.delete(key);
  map.set(key, value);
  while (map.size > CACHE_LIMIT) map.delete(map.keys().next().value as string);
  return value;
}
type MermaidRender = (source: string, dark: boolean, kind: MermaidKind) => Promise<string>;
const appMermaid: MermaidRender = (source, dark, kind) => renderDiagramMermaid(source, dark, kind);
function renderTopToBottom(source: string, dark: boolean, kind: MermaidKind, render: MermaidRender = appMermaid): Promise<string | undefined> {
  const turned = topToBottomSource(source);
  if (!turned) return Promise.resolve(undefined);
  // An exported reader draws from its snapshot (lib/diagram-sources.ts), never from this page's renders.
  if (render !== appMermaid) return render(turned, dark, kind).catch(() => undefined);
  const key = `${dark ? 'dark' : 'light'}\u0000${source}`;
  return (
    topToBottomRenders.get(key) ??
    remember(
      topToBottomRenders,
      key,
      appMermaid(turned, dark, kind).catch(() => undefined)
    )
  );
}

/** The width the drawing has in its column (content box), in buckets; 0 until measured or while hidden. */
function useColumnBucket(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  const [bucket, setBucket] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !enabled) return;
    const measure = (width: number) => setBucket(columnBucket(width));
    const style = getComputedStyle(element);
    measure(element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    // Held while the window or the split is being dragged, then delivered once (lib/resize-activity.ts).
    const observer = settledObserver((entries) => measure(entries[entries.length - 1].contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, enabled]);
  return bucket;
}

type Activation = {
  act: (node: string) => void;
  reachable: Set<string>;
  links: Map<string, DiagramLink>;
  /** A dependency graph's closed folds, by node: each opens in place. */
  folds?: Map<string, FoldGroup>;
  toggle?: (fold: string) => void;
};

/** A node as Mermaid drew it: the button wiring removed, so a drawing still shown never keeps a stale action. */
function unwire(element: SVGElement) {
  element.classList.remove('dg-linked', 'dg-fold');
  for (const name of ['tabindex', 'role', 'aria-expanded', 'aria-label', 'data-fold-focus']) element.removeAttribute(name);
}

/** A node id from Mermaid's markup (lib/mermaid-diagram.ts mermaidNodeId). */
const nodeIdOf = (element: Element, kind: MermaidKind) => mermaidNodeId(element.getAttribute('data-id') ?? element.id, kind);

function MermaidArt({
  diagram,
  activate,
  expanded,
  onExpandedChange,
}: {
  diagram: ExplanationDiagram;
  activate: Activation;
  expanded: boolean;
  onExpandedChange: (open: boolean) => void;
}) {
  const dark = useDarkTheme();
  const render = useContext(DiagramSourceContext).mermaid ?? appMermaid;
  const host = useRef<HTMLDivElement>(null);
  const art = useRef<HTMLDivElement>(null);
  const kind = mermaidKindOf(diagram.kind);
  // Flowcharts, state and class diagrams are turned top to bottom when too wide for the column; sequences never are.
  const turnable = kind !== 'sequence';
  const source = diagram.mermaid ?? '';
  const [result, setResult] = useState<{ key: string; svg?: string; failed?: boolean }>();
  const key = `${dark ? 'dark' : 'light'}\u0000${source}`;
  const current = result?.key === key ? result : undefined;
  // While a theme switch renders again, the previous drawing stays, so nothing below it moves.
  const display = current ?? (result?.svg ? result : undefined);
  const trackId = useId();
  // Rendered again whenever the theme switches: Mermaid bakes its colours into the SVG.
  useEffect(() => {
    let cancelled = false;
    trackRendering(trackId, true);
    void render(source, dark, kind).then(
      (svg) => {
        if (!cancelled) setResult({ key, svg });
      },
      () => {
        if (!cancelled) setResult({ key, failed: true });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [key]);
  useEffect(() => {
    if (current) trackRendering(trackId, false);
  }, [current, trackId]);
  useEffect(() => () => trackRendering(trackId, false), [trackId]);
  // Inline, an architecture diagram too wide for its column is drawn top to bottom when that reads better. Until the
  // choice for this theme and width is ready, the drawing shown before stays, so nothing below it moves.
  const column = useColumnBucket(art, turnable);
  const [inline, setInline] = useState<InlineChoice & { key: string }>();
  const inlineKey = `${key}\u0000${column}`;
  const inlineCurrent = inline?.key === inlineKey ? inline : undefined;
  const directionTrackId = `${trackId}-direction`;
  const originalSvg = current?.svg;
  useLayoutEffect(() => {
    if (!turnable || !originalSvg) return;
    const choose = (choice: InlineChoice) => {
      remember(inlineChoices, inlineKey, choice);
      setInline((shown) => (shown?.key === inlineKey && shown.svg === choice.svg ? shown : { key: inlineKey, ...choice }));
    };
    const cached = inlineChoices.get(inlineKey);
    if (cached) {
      choose(cached);
      return;
    }
    const size = svgNaturalSize(originalSvg);
    if (!size || !column || preferredDirection(size, column) === 'original') {
      choose({ svg: originalSvg, direction: 'original' });
      return;
    }
    let cancelled = false;
    trackRendering(directionTrackId, true);
    void renderTopToBottom(source, dark, kind, render).then((turned) => {
      if (cancelled) return;
      const turnedSize = turned ? svgNaturalSize(turned) : undefined;
      choose(
        turned && turnedSize && preferredDirection(size, column, turnedSize) === 'TB'
          ? { svg: turned, direction: 'TB' }
          : { svg: originalSvg, direction: 'original' }
      );
      trackRendering(directionTrackId, false);
    });
    return () => {
      cancelled = true;
      trackRendering(directionTrackId, false);
    };
  }, [kind, turnable, inlineKey, originalSvg, column, source, dark, directionTrackId, render]);
  useEffect(() => () => trackRendering(directionTrackId, false), [directionTrackId]);
  // Sequences show the drawing as rendered; an architecture diagram shows its inline choice, once there is one.
  const inlineSvg = turnable ? (current?.failed ? undefined : inline?.svg) : display?.svg;
  const settled = turnable ? !!inlineCurrent : !!current?.svg;
  // One object per drawing: React 19 sets innerHTML again whenever the object changes, even to the same markup, and
  // that drops the wiring below (data-node, dg-linked, listeners) without running it again. A re-render (a jump to
  // code, say) then left every diagram's nodes inert.
  const inlineHtml = useMemo(() => (inlineSvg ? { __html: inlineSvg } : undefined), [inlineSvg]);
  // Linked nodes and participants become keyboard-reachable buttons; hovering a node lights its edges.
  useEffect(() => {
    const svg = host.current?.querySelector('svg');
    if (!svg || !inlineSvg) return;
    // Fit the column, but never below a readable scale: a wider diagram scrolls sideways in its card.
    const width = Number(svg.getAttribute('viewBox')?.split(/[\s,]+/)[2]);
    if (width > 0) {
      svg.style.width = `${Math.ceil(width)}px`;
      svg.style.minWidth = `${Math.ceil(width * READABLE_SCALE)}px`;
    }
    // Participants named by an identifier read in the code font, as flowchart nodes do (lib/diagram-theme.ts).
    if (kind === 'sequence') {
      for (const text of svg.querySelectorAll<SVGTextElement>('text.actor'))
        if (looksLikeIdentifier(text.textContent)) text.classList.add('dg-ident-text');
      markBandNotes(svg);
    }
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', diagram.title);
    svg.removeAttribute('aria-roledescription');
    const cleanups: (() => void)[] = [];
    const outline = kind === 'architecture' ? outlineFlowchart(source) : kind === 'sequence' ? outlineSequence(source) : undefined;
    const edges = outline?.kind === 'architecture' ? outline.edges : [];
    // Each linkable thing's name, for its button label: nodes, participants, states or types.
    const named =
      kind === 'state'
        ? outlineState(source).states
        : kind === 'class'
          ? outlineClass(source).types.map((type) => ({ id: type.id, label: type.id }))
          : outline?.kind === 'architecture'
            ? outline.nodes
            : (outline?.participants ?? []);
    const names = new Map(named.map((n) => [n.id, n.label.replace(/\n/g, ', ')]));
    // Mermaid draws edges in the order they are defined, with ids "L_<from>_<to>_<n>". Ids may hold "_", so an edge
    // is matched by its place in that order, and its id only confirms the match.
    const edgeElements = [...svg.querySelectorAll<SVGElement>('path[data-edge]')];
    const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const edgeOf = (edge: (typeof edges)[number], id: string) => new RegExp(`^L_${escape(edge.from)}_${escape(edge.to)}_\\d+$`).test(id);
    const ends = new Map<Element, string[]>();
    edgeElements.forEach((element, index) => {
      const id = element.getAttribute('data-id') ?? '';
      const edge = edges.at(index);
      const matched = edge && edgeOf(edge, id) ? edge : edges.filter((candidate) => edgeOf(candidate, id)).at(0);
      if (matched) ends.set(element, [matched.from, matched.to]);
    });
    const edgeEnds = (element: Element) => ends.get(element);
    // Each edge's label (Mermaid tags it with the edge's data-id): a hot edge's label stays at full strength.
    const labelOf = (element: Element) => {
      const id = element.getAttribute('data-id');
      return id ? svg.querySelector(`.edgeLabel .label[data-id="${CSS.escape(id)}"]`)?.closest('.edgeLabel') : null;
    };
    const targets =
      kind !== 'sequence'
        ? [...svg.querySelectorAll<SVGGElement>('g.node')].map((element) => ({ element, node: nodeIdOf(element, kind) }))
        : [...svg.querySelectorAll<SVGElement>('rect.actor[name], g[name]')].map((element) => ({
            element: (element.tagName.toLowerCase() === 'rect' ? element.parentElement : element) as unknown as SVGElement,
            node: element.getAttribute('name') ?? '',
          }));
    const seen = new Set<Element>();
    for (const { element, node } of targets) {
      if (seen.has(element)) continue;
      seen.add(element);
      element.dataset.node = node;
      if (kind === 'architecture') {
        const enter = () => {
          svg.dataset.hover = node;
          for (const edge of edgeElements) {
            const hot = !!edgeEnds(edge)?.includes(node);
            edge.classList.toggle('dg-hot', hot);
            labelOf(edge)?.classList.toggle('dg-hot', hot);
          }
          element.classList.add('dg-hot');
        };
        const leave = () => {
          delete svg.dataset.hover;
          for (const edge of edgeElements) {
            edge.classList.remove('dg-hot');
            labelOf(edge)?.classList.remove('dg-hot');
          }
          element.classList.remove('dg-hot');
        };
        element.addEventListener('pointerenter', enter);
        element.addEventListener('pointerleave', leave);
        element.addEventListener('focus', enter);
        element.addEventListener('blur', leave);
        cleanups.push(() => {
          element.removeEventListener('pointerenter', enter);
          element.removeEventListener('pointerleave', leave);
          element.removeEventListener('focus', enter);
          element.removeEventListener('blur', leave);
        });
      }
      const fold = activate.folds?.get(node);
      if (fold && activate.toggle) {
        const toggle = activate.toggle;
        element.classList.add('dg-linked', 'dg-fold');
        element.setAttribute('tabindex', '0');
        element.setAttribute('role', 'button');
        element.setAttribute('aria-expanded', 'false');
        element.setAttribute('aria-label', foldNodeLabel(fold));
        element.dataset.foldFocus = `show:${fold.id}`;
        const open = () => toggle(fold.id);
        const key = (event: KeyboardEvent) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          open();
        };
        element.addEventListener('click', open);
        element.addEventListener('keydown', key);
        cleanups.push(() => {
          element.removeEventListener('click', open);
          element.removeEventListener('keydown', key);
          unwire(element);
        });
        continue;
      }
      const link = activate.links.get(node);
      if (!link || !activate.reachable.has(node)) continue;
      element.classList.add('dg-linked');
      element.setAttribute('tabindex', '0');
      element.setAttribute('role', 'button');
      element.setAttribute('aria-label', `${names.get(node) ?? node}: open ${link.filePath.split('/').pop()} line ${link.startLine}`);
      const click = () => activate.act(node);
      const key = (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        activate.act(node);
      };
      element.addEventListener('click', click);
      element.addEventListener('keydown', key);
      cleanups.push(() => {
        element.removeEventListener('click', click);
        element.removeEventListener('keydown', key);
        unwire(element);
      });
    }
    // Remember the drawing's height, so the next mount reserves it and nothing below moves (lib/diagram-heights).
    rememberHeight(source, host.current?.getBoundingClientRect().height ?? 0);
    return () => cleanups.forEach((cleanup) => cleanup());
  }, [inlineSvg, activate, kind, source, diagram.title]);
  return (
    <>
      <div
        ref={art}
        className="explanation-diagram-art explanation-diagram-mermaid"
        data-theme={dark ? 'dark' : 'light'}
        data-rendered={current?.svg && settled ? (dark ? 'dark' : 'light') : undefined}
        data-direction={inlineCurrent?.direction}
      >
        {inlineHtml ? (
          <div ref={host} className="explanation-diagram-svg-host" dangerouslySetInnerHTML={inlineHtml} />
        ) : current?.failed ? (
          <p className="explanation-diagram-error">This diagram could not be drawn. Its text version is below.</p>
        ) : (
          // The drawing's last height, or an estimate from its outline: deep links and code jumps below stay put.
          <div className="explanation-diagram-reserve" data-short="" style={{ height: reservedHeight(source, kind) }}>
            <LoadingIndicator announce={false}>Rendering diagram…</LoadingIndicator>
          </div>
        )}
      </div>
      <Dialog open={expanded} onOpenChange={onExpandedChange}>
        <DialogContent className="mermaid-dialog" aria-describedby={undefined}>
          <DialogTitle className="mermaid-dialog-title">{diagram.title}</DialogTitle>
          {expanded && display?.svg && <DiagramViewport svg={display.svg} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

import { CANONICAL_BAND, outlineFlowchart, type DiagramRole, type MermaidKind } from './mermaid-diagram';
import { outlineState } from './state-diagram';
import { outlineClass } from './class-diagram';
import { MOVE_EDGE_MARK } from './dependency-graph-display';

/**
 * The fixed visual language of explanation diagrams (docs/diagrams.md), from the app's tokens (src/tokens.css). The
 * model assigns roles; everything here decides how they look, in light and dark, the same in the reader and in the
 * offscreen render the reviewer sees (src/diagram-render.ts).
 *
 * - changed: accent outline, thicker border, a "changed" marker.
 * - added: accent tint, a "new" marker.
 * - removed: muted, dashed, struck label, a "removed" marker.
 * - context: normal ink, a thin neutral border, no fill (it is part of the picture, not disabled).
 * - external: dashed outline, no fill.
 * Every role has a mark besides colour. The dependency graph alone (lib/dependency-graph-display.ts) draws its change
 * in the diff hues, green for added and red for removed (`dependencyGraphClassDefs`); the model's diagrams keep the
 * accent and muted ink.
 */
export interface DiagramTokens {
  background: string;
  foreground: string;
  card: string;
  secondary: string;
  mutedForeground: string;
  accent: string;
  accentForeground: string;
  border: string;
  input: string;
  ring: string;
  /** The diff's added ink and tint (components/DiffStats.tsx), for the dependency graph. */
  success: string;
  successTint: string;
  /** The diff's removed ink and tint. */
  danger: string;
  dangerTint: string;
  fontSans: string;
  fontMono: string;
}

const FONT_SANS = "'Onest', 'Plus Jakarta Sans', ui-sans-serif, system-ui, -apple-system, sans-serif";
const FONT_MONO = "'JetBrains Mono', ui-monospace, 'Cascadia Code', 'Fira Code', monospace";

/** The workbench values in src/tokens.css (tests/diagram-theme.test.ts keeps them in step). */
export const DIAGRAM_TOKENS: Record<'light' | 'dark', DiagramTokens> = {
  light: {
    background: '#fdfdfd',
    foreground: '#28282b',
    card: '#fff',
    secondary: '#f6f6f7',
    mutedForeground: '#54545c',
    accent: '#e4edff',
    accentForeground: '#214da9',
    border: '#dddde0',
    input: '#cacace',
    ring: '#345fc1',
    success: '#146436',
    successTint: '#e4f4e8',
    danger: '#a62d3a',
    dangerTint: '#fce9e9',
    fontSans: FONT_SANS,
    fontMono: FONT_MONO,
  },
  dark: {
    background: '#1a1a1c',
    foreground: '#e2e2e5',
    card: '#222225',
    secondary: '#222225',
    mutedForeground: '#ababb1',
    accent: '#24314b',
    accentForeground: '#99bcff',
    border: '#363638',
    input: '#47474c',
    ring: '#9bb8ff',
    success: '#8acfa0',
    successTint: '#1c3025',
    danger: '#ff9f9e',
    dangerTint: '#382426',
    fontSans: FONT_SANS,
    fontMono: FONT_MONO,
  },
};

/** CSS variable for each token, read from the document so the reader follows the live theme. */
export const TOKEN_VARIABLES: Record<keyof DiagramTokens, string> = {
  background: '--background',
  foreground: '--foreground',
  card: '--card',
  secondary: '--secondary',
  mutedForeground: '--muted-foreground',
  accent: '--accent',
  accentForeground: '--accent-foreground',
  border: '--border',
  input: '--input',
  ring: '--ring',
  success: '--color-success',
  successTint: '--status-success-bg',
  danger: '--color-danger',
  dangerTint: '--status-danger-bg',
  fontSans: '--font-sans',
  fontMono: '--font-mono',
};

/**
 * The tokens as the document computes them, falling back to the table when a value is not one Mermaid's colour
 * functions read (hex or rgb). `read` is `getComputedStyle(document.documentElement).getPropertyValue`.
 */
export function readDiagramTokens(dark: boolean, read: (name: string) => string): DiagramTokens {
  const fallback = DIAGRAM_TOKENS[dark ? 'dark' : 'light'];
  const tokens = { ...fallback };
  for (const key of Object.keys(TOKEN_VARIABLES) as (keyof DiagramTokens)[]) {
    const value = read(TOKEN_VARIABLES[key]).trim();
    if (!value) continue;
    if (key === 'fontSans' || key === 'fontMono') tokens[key] = value;
    else if (/^(#[0-9a-f]{3,8}|rgba?\([^)]*\))$/i.test(value)) tokens[key] = value;
  }
  return tokens;
}

/** "#345fc1" → "rgba(52, 95, 193, a)". Other forms come back unchanged. */
export function withAlpha(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1];
  if (!hex) return color;
  const full = hex.length === 3 ? hex.replace(/./g, '$&$&') : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** The band behind new or changed sequence messages. */
export const bandColor = (tokens: DiagramTokens, dark: boolean) => withAlpha(tokens.ring, dark ? 0.14 : 0.08);

/** Mermaid's `themeVariables` for the base theme. */
export function mermaidThemeVariables(tokens: DiagramTokens, dark: boolean): Record<string, string | boolean> {
  return {
    darkMode: dark,
    background: tokens.card,
    fontFamily: tokens.fontSans,
    fontSize: '14px',
    primaryColor: tokens.card,
    primaryTextColor: tokens.foreground,
    primaryBorderColor: tokens.input,
    secondaryColor: tokens.secondary,
    secondaryTextColor: tokens.foreground,
    secondaryBorderColor: tokens.border,
    tertiaryColor: tokens.secondary,
    tertiaryTextColor: tokens.foreground,
    tertiaryBorderColor: tokens.border,
    mainBkg: tokens.card,
    nodeBorder: tokens.input,
    nodeTextColor: tokens.foreground,
    lineColor: tokens.mutedForeground,
    textColor: tokens.foreground,
    titleColor: tokens.mutedForeground,
    clusterBkg: withAlpha(tokens.secondary, dark ? 0.55 : 0.7),
    clusterBorder: tokens.border,
    edgeLabelBackground: tokens.card,
    // Sequence.
    actorBkg: tokens.card,
    actorBorder: tokens.input,
    actorTextColor: tokens.foreground,
    actorLineColor: tokens.border,
    signalColor: tokens.mutedForeground,
    signalTextColor: tokens.foreground,
    labelBoxBkgColor: tokens.secondary,
    labelBoxBorderColor: tokens.input,
    labelTextColor: tokens.foreground,
    // Guards and section labels (alt, else, loop) carry the conditions: full ink, like the messages.
    loopTextColor: tokens.foreground,
    noteBkgColor: tokens.secondary,
    noteBorderColor: tokens.border,
    noteTextColor: tokens.mutedForeground,
    activationBkgColor: tokens.accent,
    activationBorderColor: tokens.ring,
    sequenceNumberColor: tokens.card,
    // State and class diagrams: states and class boxes on the card, transitions in the edge colour, start and end
    // markers in ink.
    stateBkg: tokens.card,
    stateLabelColor: tokens.foreground,
    stateBorder: tokens.input,
    transitionColor: tokens.mutedForeground,
    transitionLabelColor: tokens.foreground,
    labelBackgroundColor: tokens.card,
    specialStateColor: tokens.foreground,
    innerEndBackground: tokens.card,
    compositeBackground: tokens.card,
    altBackground: tokens.secondary,
    classText: tokens.foreground,
  };
}

/** Our fixed classDefs for the architecture roles. Any the model wrote were stripped. */
export function roleClassDefs(tokens: DiagramTokens): string {
  return [
    `classDef changed fill:${tokens.card},stroke:${tokens.ring},stroke-width:2.5px,color:${tokens.foreground}`,
    `classDef added fill:${tokens.accent},stroke:${tokens.ring},stroke-width:1.5px,color:${tokens.accentForeground}`,
    `classDef removed fill:transparent,stroke:${tokens.mutedForeground},stroke-width:1.25px,stroke-dasharray:5 4,color:${tokens.mutedForeground}`,
    // Context is part of the picture, not disabled: normal ink, a thin neutral border, no fill. Only removed is muted.
    `classDef context fill:transparent,stroke:${tokens.input},stroke-width:1px,color:${tokens.foreground}`,
    `classDef external fill:transparent,stroke:${tokens.mutedForeground},stroke-width:1px,stroke-dasharray:6 4,color:${tokens.mutedForeground}`,
  ].join('\n');
}

/**
 * The dependency graph's classDefs: added and removed in the diff's hues, each tint bordered in its own ink, removed
 * dashed; changed as everywhere (the accent ring); `old`, a moved node's old place, muted and dashed, as a move is not a
 * removal.
 */
export function dependencyGraphClassDefs(tokens: DiagramTokens): string {
  return [
    `classDef changed fill:${tokens.card},stroke:${tokens.ring},stroke-width:2.5px,color:${tokens.foreground}`,
    `classDef added fill:${tokens.successTint},stroke:${tokens.success},stroke-width:1.5px,color:${tokens.foreground}`,
    `classDef removed fill:${tokens.dangerTint},stroke:${tokens.danger},stroke-width:1.25px,stroke-dasharray:5 4,color:${tokens.foreground}`,
    `classDef old fill:transparent,stroke:${tokens.mutedForeground},stroke-width:1.25px,stroke-dasharray:5 4,color:${tokens.mutedForeground}`,
    `classDef context fill:transparent,stroke:${tokens.input},stroke-width:1px,color:${tokens.foreground}`,
  ].join('\n');
}

/**
 * The dependency graph's edge colours by index (lib/dependency-graph-display.ts writes one edge per line): added
 * (`==>`) in the diff's added ink, removed (`-.->`) in its removed ink. Unchanged edges, and a move's edges (after
 * `MOVE_EDGE_MARK`, or labelled "before the move" or "after the move" in a source saved before the mark), keep the line
 * colour: a move is not an added or removed import.
 */
function dependencyGraphLinkStyles(source: string, tokens: DiagramTokens): string[] {
  const added: number[] = [];
  const removed: number[] = [];
  let index = 0;
  let moved = false;
  for (const line of source.split('\n')) {
    if (line.trim() === MOVE_EDGE_MARK) {
      moved = true;
      continue;
    }
    const edge = /\s==>/.test(line) ? 'added' : /\s-\.->/.test(line) ? 'removed' : /\s-->/.test(line) ? 'unchanged' : undefined;
    if (!edge) continue;
    if (/\|(?:before|after) the move\|/.test(line)) moved = true;
    if (!moved && edge === 'added') added.push(index);
    else if (!moved && edge === 'removed') removed.push(index);
    index++;
    moved = false;
  }
  return [
    ...(added.length ? [`linkStyle ${added.join(',')} stroke:${tokens.success}`] : []),
    ...(removed.length ? [`linkStyle ${removed.join(',')} stroke:${tokens.danger}`] : []),
  ];
}

/**
 * CSS inside the SVG (Mermaid's `themeCSS`, scoped to the diagram): the marks that are not colour, the code font for
 * identifiers, and quieter clusters. The reader adds hover and focus states in src/globals.css.
 */
export function diagramThemeCss(tokens: DiagramTokens): string {
  return [
    `.nodeLabel,.edgeLabel,.cluster-label,.messageText,.noteText,.labelText,.loopText,.actor{font-family:${tokens.fontSans};}`,
    `.dg-ident{font-family:${tokens.fontMono};font-size:.92em;font-weight:500;letter-spacing:0;background:none;padding:0;}`,
    `.dg-changed{display:inline-block;margin-top:3px;padding:0 5px;border:1px solid ${tokens.ring};border-radius:3px;font-size:10.5px;line-height:15px;font-weight:600;letter-spacing:.02em;color:${tokens.foreground};background:transparent;}`,
    `.dg-new{display:inline-block;margin-top:3px;padding:0 5px;border:1px solid ${tokens.ring};border-radius:3px;font-size:10.5px;line-height:15px;font-weight:600;letter-spacing:.02em;color:${tokens.accentForeground};}`,
    `.dg-removed{display:inline-block;margin-top:3px;padding:0 5px;border:1px dashed ${tokens.mutedForeground};border-radius:3px;font-size:10.5px;line-height:15px;font-weight:600;letter-spacing:.02em;color:${tokens.mutedForeground};text-decoration:none;}`,
    `.dg-role{font-size:11px;font-weight:500;color:${tokens.mutedForeground};}`,
    // The dependency graph's change words: a chip in the role's own colour, never struck with a removed name.
    `.dg-status{display:inline-block;margin-top:3px;padding:0 5px;border:1px solid ${tokens.ring};border-radius:3px;font-size:10.5px;line-height:15px;font-weight:600;letter-spacing:.02em;font-family:${tokens.fontSans};text-decoration:none;}`,
    // Added and removed in the diff's hues; changed and moved keep the accent ring; an old place stays muted.
    `.dg-status-added{color:${tokens.success};border-color:${tokens.success};}`,
    `.dg-status-changed{color:${tokens.foreground};}`,
    `.dg-status-removed{color:${tokens.danger};border-color:${tokens.danger};border-style:dashed;}`,
    `.dg-status-old{color:${tokens.mutedForeground};border-color:${tokens.mutedForeground};border-style:dashed;}`,
    `.dg-status-none{visibility:hidden;}`,
    `.dg-fold-label{display:inline-block;text-decoration:none;}`,
    `.node.removed .nodeLabel,.node.old .nodeLabel{text-decoration:line-through;text-decoration-thickness:1px;}`,
    `.node.changed .nodeLabel{font-weight:600;}`,
    `.edgeLabel,.edgeLabel p{color:${tokens.mutedForeground};font-size:12px;}`,
    `.edgeLabel rect,.labelBkg{background:${tokens.card};}`,
    `.cluster-label .nodeLabel,.cluster-label span{color:${tokens.mutedForeground};font-size:12px;font-weight:600;letter-spacing:.01em;}`,
    `.cluster rect{rx:8px;ry:8px;}`,
    `.node rect{rx:6px;ry:6px;}`,
    // Mermaid writes sequence text sizes inline; these win so a sequence reads at the flowchart's scale.
    `.messageText{font-size:13px !important;}`,
    // A band's "new" or "changed" note is a chip in the accent tint (markBandNotes), not a blank grey row.
    `rect.note.dg-band-note{fill:${tokens.accent} !important;stroke:${tokens.ring} !important;stroke-width:1px !important;}`,
    `text.noteText.dg-band-note-text,text.noteText.dg-band-note-text>tspan{fill:${tokens.accentForeground} !important;font-weight:600 !important;letter-spacing:.02em;}`,
    `.noteText,.noteText>tspan{font-size:12px !important;color:${tokens.mutedForeground};}`,
    // Every guard and section label (the first branch and each else) at one weight and full ink, in both themes.
    `.loopText,.loopText>tspan,.labelText,.labelText>tspan{font-size:12px !important;font-weight:600 !important;fill:${tokens.foreground} !important;opacity:1 !important;}`,
    `text.actor,text.actor>tspan{font-size:13px !important;font-weight:600;}`,
  ].join('\n');
}

/** The Mermaid configuration for one theme. `securityLevel: 'strict'` keeps labels as text and markup we add. */
/** The graph layout: ELK for architecture flowcharts when it loads, dagre otherwise (and always for sequences). */
export type DiagramLayout = 'dagre' | 'elk';

/**
 * ELK's options for architecture flowcharts (Mermaid passes these to ELK's layered algorithm; its wrapper places edge
 * labels inline at the centre of their own edge and routes orthogonally, which keeps each label on its edge):
 * - mergeEdges false: every edge keeps its own route and its own label, so a label never sits on a shared trunk;
 * - BRANDES_KOEPF node placement: straight, aligned edges, so labels sit on long straight runs;
 * - NODES_AND_EDGES model order: the layout follows the order the source defines nodes and edges in, which the prompt
 *   asks to be reading order, so a pipeline reads left to right as written;
 * - GREEDY_MODEL_ORDER cycle breaking: a back edge (a retry, an ack) is the one reversed, not a forward call.
 */
export const ELK_OPTIONS = {
  mergeEdges: false,
  nodePlacementStrategy: 'BRANDES_KOEPF',
  considerModelOrder: 'NODES_AND_EDGES',
  cycleBreakingStrategy: 'GREEDY_MODEL_ORDER',
  forceNodeModelOrder: false,
} as const;

/**
 * Renders with ELK for an architecture diagram when it loads, and falls back to dagre when ELK can't load or its
 * layout fails. Sequence, state and class diagrams use dagre. `render` draws with the given layout.
 */
export async function withLayoutFallback(
  kind: MermaidKind,
  loadElk: () => Promise<boolean>,
  render: (layout: DiagramLayout) => Promise<string>
): Promise<string> {
  if (kind !== 'architecture') return render('dagre');
  const elk = await loadElk().catch(() => false);
  if (!elk) return render('dagre');
  try {
    return await render('elk');
  } catch {
    return render('dagre');
  }
}

export function mermaidConfig(tokens: DiagramTokens, dark: boolean, layout: DiagramLayout = 'dagre') {
  return {
    ...(layout === 'elk' ? { layout: 'elk', elk: ELK_OPTIONS } : {}),
    startOnLoad: false,
    securityLevel: 'strict' as const,
    suppressErrorRendering: true,
    theme: 'base' as const,
    darkMode: dark,
    fontFamily: tokens.fontSans,
    themeVariables: mermaidThemeVariables(tokens, dark),
    themeCSS: diagramThemeCss(tokens),
    flowchart: {
      htmlLabels: true,
      curve: 'basis' as const,
      padding: 14,
      nodeSpacing: 44,
      rankSpacing: 56,
      diagramPadding: 12,
      useMaxWidth: false,
    },
    sequence: {
      useMaxWidth: false,
      mirrorActors: false,
      actorMargin: 44,
      // Mermaid 11 spaces messages and a guard's first message by boxMargin and boxTextMargin (messageMargin is unused):
      // tight enough that a guard sits just above its first message, loose enough that labels never touch.
      messageMargin: 24,
      boxMargin: 6,
      boxTextMargin: 3,
      noteMargin: 6,
      diagramMarginX: 12,
      diagramMarginY: 12,
      width: 140,
      height: 40,
      wrap: false,
      messageFontSize: 13,
      noteFontSize: 12,
      actorFontSize: 13,
      actorFontWeight: 600,
    },
  };
}

/** A name a reader would type in code: `SnapshotCache`, `loadSnapshot()`, `cache.get`, `snapshot_cache`. */
export function looksLikeIdentifier(text: string): boolean {
  const value = text.trim();
  if (!/^[A-Za-z_$][\w$]*(?:(?:\.|::|#|\/)[A-Za-z_$][\w$]*)*(?:\(\))?$/.test(value)) return false;
  return (
    // A lowercase single word names a function or module; plain words in a diagram are capitalized.
    /^[a-z_$][\w$]*$/.test(value) ||
    /\(\)$/.test(value) ||
    /[.#:/_]/.test(value) ||
    /[a-z][A-Z]/.test(value) ||
    /^[A-Z][a-z]+[A-Z]/.test(value)
  );
}

const escapeLabel = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '#quot;');

/**
 * The saved source as the renderer draws it: our classDefs added, identifiers in the code font, a "new", "changed" or
 * "removed" marker on marked nodes, and bands in the theme's tint. The saved source itself stays plain Mermaid (exports, Copy source).
 */
export function prepareMermaid(source: string, kind: MermaidKind, tokens: DiagramTokens, dark: boolean): string {
  if (kind === 'state') return prepareState(source, tokens);
  if (kind === 'class') return prepareClass(source, tokens);
  if (kind === 'sequence') {
    const band = bandColor(tokens, dark);
    return source
      .split('\n')
      .map((line) => (/^\s*rect\b/.test(line) ? line.replace(/rect\b.*$/, `rect ${band}`) : line))
      .join('\n');
  }
  const outline = outlineFlowchart(source);
  // The dependency graph (lib/dependency-graph-display.ts) names every node's change in words, and reserves that row
  // on an unchanged node too, so the marks never change a node's size or the layout.
  const graph = isDependencyGraph(source);
  let prepared = source;
  for (const node of outline.nodes) {
    const lines = node.label.split('\n');
    const identifier = looksLikeIdentifier(lines[0]);
    if (!graph && !identifier && node.role !== 'added' && node.role !== 'changed' && node.role !== 'removed') continue;
    const [open, close] = node.shape ?? ['[', ']'];
    const parts = lines.map((line, index) =>
      index === 0 && identifier
        ? `<code class='dg-ident'>${escapeLabel(line)}</code>`
        : index === 0
          ? escapeLabel(line)
          : `<span class='dg-role'>${escapeLabel(line)}</span>`
    );
    // A fold's label is a count, not a name: it is never struck (an inline block takes no decoration from its node).
    if (graph && /^f[0-9a-z]+$/.test(node.id)) parts.forEach((part, index) => (parts[index] = `<span class='dg-fold-label'>${part}</span>`));
    if (graph) parts.push(graphStatus(node.id, node.role));
    else if (node.role === 'added') parts.push(`<span class='dg-new'>new</span>`);
    else if (node.role === 'changed') parts.push(`<span class='dg-changed'>changed</span>`);
    else if (node.role === 'removed') parts.push(`<span class='dg-removed'>removed</span>`);
    const label = `"${parts.join('<br/>')}"`;
    prepared = node.shape
      ? replaceNodeLabel(prepared, node.id, open, close, label)
      : // Defined without a label: give it one where it is first used.
        prepared.replace(new RegExp(`(^|[^\\w])${node.id}(?![\\w\\[({>])`, 'm'), `$1${node.id}${open}${label}${close}`);
  }
  if (graph) {
    // A moved node's old place (its `g` id) is drawn as `old`, not removed: muted, never red.
    prepared = prepared.replace(/^(\s*g[0-9a-z]+\[.*\]):::removed$/gm, '$1:::old');
    return [prepared, dependencyGraphClassDefs(tokens), ...dependencyGraphLinkStyles(source, tokens)].join('\n');
  }
  return `${prepared}\n${roleClassDefs(tokens)}`;
}

/** A dependency graph's source (lib/dependency-graph-display.ts `DEPENDENCY_GRAPH_MARK`). */
const isDependencyGraph = (source: string) => /^\s*%% dependency-graph\s*$/m.test(source);

/**
 * A dependency graph node's change, in words: "Added", "Removed", "Changed", "Moved" on a moved node (its `m` id), and
 * "Old place" where it was (its `g` id). An unchanged node gets the same row, hidden, so every node keeps the same height.
 */
function graphStatus(id: string, role: DiagramRole | undefined): string {
  if (/^g[0-9a-z]+$/.test(id)) return `<span class='dg-status dg-status-old'>Old place</span>`;
  if (/^m[0-9a-z]+$/.test(id)) return `<span class='dg-status dg-status-changed'>Moved</span>`;
  if (role === 'added') return `<span class='dg-status dg-status-added'>Added</span>`;
  if (role === 'removed') return `<span class='dg-status dg-status-removed'>Removed</span>`;
  if (role === 'changed') return `<span class='dg-status dg-status-changed'>Changed</span>`;
  return `<span class='dg-status dg-status-none'>Old place</span>`;
}

/** The words a marked state or type shows, so colour is never the only signal (the flowchart's "new" chip). */
const ROLE_WORD: Partial<Record<DiagramRole, string>> = { added: 'new', changed: 'changed', removed: 'removed' };

/**
 * A state diagram as the renderer draws it (lib/state-diagram.ts): each marked state as a `class X role` line (Mermaid
 * applies those, not a `state X:::role` statement), its name with the role's word ("Refunded (new)"), and our
 * classDefs. Transitions keep their [new], [changed] or [removed] tag as text.
 */
function prepareState(source: string, tokens: DiagramTokens): string {
  const outline = outlineState(source);
  const lines = source.split('\n').map((line) => line.replace(/:::([\w-]+)/g, ''));
  for (const node of outline.states) {
    if (!node.role) continue;
    lines.push(`  class ${node.id} ${node.role}`);
    const word = ROLE_WORD[node.role];
    if (!word) continue;
    // A second `state "…" as Id` for an aliased state draws a titled box: its own alias line is rewritten instead.
    const named = `state "${node.label.replace(/["#;]/g, '')} (${word})" as ${node.id}`;
    const alias = new RegExp(String.raw`^(\s*)state\s+"[^"]*"\s+as\s+${node.id}\s*$`);
    const at = lines.findIndex((line) => alias.test(line));
    if (at >= 0) lines[at] = lines[at].replace(alias, `$1${named}`);
    else lines.push(`  ${named}`);
  }
  return `${lines.join('\n')}\n${roleClassDefs(tokens)}`;
}

/**
 * A class diagram as the renderer draws it (lib/class-diagram.ts): an added or removed type without an annotation gets
 * <<new>> or <<removed>> above its name, and our classDefs style the roles. Members keep their [new], [changed] or
 * [removed] tag as text.
 */
function prepareClass(source: string, tokens: DiagramTokens): string {
  const outline = outlineClass(source);
  const lines = [source];
  for (const node of outline.types)
    if ((node.role === 'added' || node.role === 'removed') && !node.annotation) lines.push(`  <<${ROLE_WORD[node.role]}>> ${node.id}`);
  return `${lines.join('\n')}\n${roleClassDefs(tokens)}`;
}

/** The source with the first labelled definition of `id` given a new label, in place, so it stays in its subgraph. */
function replaceNodeLabel(source: string, id: string, open: string, close: string, label: string): string {
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(^|[^\\w])${escaped(id)}${escaped(open)}`, 'gm');
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const start = match.index + match[1].length + id.length + open.length;
    let end: number;
    if (source[start] === '"') {
      const quote = source.indexOf('"', start + 1);
      end = quote < 0 ? -1 : source.indexOf(close, quote + 1);
    } else end = source.indexOf(close, start);
    if (end < 0 || source.slice(start, end).includes('\n')) continue;
    return source.slice(0, start) + label + source.slice(end);
  }
  return source;
}

export const MERMAID_BAND = CANONICAL_BAND;

/**
 * Marks a sequence band's note ("new …" or "changed …") as a chip: the accent tint, sized to its text, centred where
 * Mermaid drew the note. Self-contained (no imports, no closure), so the offscreen renderer runs it from its source
 * (src/diagram-render.ts) as the reader runs it.
 */
export function markBandNotes(root: Element): void {
  const texts = Array.from(root.querySelectorAll('text.noteText'));
  for (const text of texts) {
    const label = (text.textContent || '').trim();
    if (!/^(?:new|changed)\b/i.test(label)) continue;
    const group = text.parentElement;
    const rect = group ? group.querySelector('rect.note') : null;
    text.setAttribute('class', `${text.getAttribute('class') || ''} dg-band-note-text`);
    if (!rect) continue;
    rect.setAttribute('class', `${rect.getAttribute('class') || ''} dg-band-note`);
    try {
      const box = (text as SVGGraphicsElement).getBBox();
      const width = Math.ceil(box.width + 20);
      const height = Math.ceil(box.height + 8);
      rect.setAttribute('x', String(Math.round(box.x + box.width / 2 - width / 2)));
      rect.setAttribute('y', String(Math.round(box.y + box.height / 2 - height / 2)));
      rect.setAttribute('width', String(width));
      rect.setAttribute('height', String(height));
      rect.setAttribute('rx', String(Math.round(height / 2)));
    } catch {
      // Not laid out (a detached node): the tint alone marks it.
    }
  }
}

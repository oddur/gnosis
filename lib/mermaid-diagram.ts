/**
 * Model-written Mermaid for explanation diagrams (lib/explanation-diagrams.ts): what we keep of it, and the free checks
 * it passes before a reviewer sees it. Mermaid's own parser runs where a DOM exists (the renderer, or the main
 * process's offscreen window in src/diagram-render.ts); this module is pure, so it runs anywhere and in unit tests.
 *
 * The model only assigns roles. Every `style`, `classDef`, `linkStyle`, `click` and init directive it writes is
 * stripped, and `rect` bands get one canonical colour that the renderer replaces with the theme's (lib/diagram-theme.ts).
 */

/**
 * How Mermaid draws a diagram: a sequence diagram, a flowchart (architecture and decision diagrams), a
 * `stateDiagram-v2` (lib/state-diagram.ts) or a `classDiagram` (lib/class-diagram.ts).
 */
export type MermaidKind = 'sequence' | 'architecture' | 'state' | 'class';
/** The architecture roles. The renderer owns how each looks (lib/diagram-theme.ts). */
export const DIAGRAM_ROLES = ['changed', 'added', 'removed', 'context', 'external'] as const;
export type DiagramRole = (typeof DIAGRAM_ROLES)[number];
const isRole = (value: string): value is DiagramRole => (DIAGRAM_ROLES as readonly string[]).includes(value);

/** Hard limits. The prompts state them; validation enforces them. */
export const MERMAID_LIMITS = {
  sequence: { participants: 7, messages: 14 },
  architecture: { nodes: 10, subgraphs: 3, edges: 14 },
  /** Characters on one line of a node or participant label. */
  labelLine: 36,
  /** Characters in a whole node label, all lines together. */
  label: 72,
  /** Words and characters in an edge label's verb, and characters in its optional "(condition)". */
  edgeWords: 3,
  edgeChars: 32,
  edgeCondition: 40,
  /** Characters in a sequence message or note. */
  message: 64,
  note: 90,
  /** Characters of source. */
  source: 6000,
} as const;

/** A band around this share of the messages or more is refused: the whole flow is new, so the title says "(new)". */
export const BAND_COVERAGE_LIMIT = 0.8;
/** A band's note states its point: "new — one shared refresh", not a bare "new". */
const BAND_POINT = /^note\s+over\s+[^:]+:\s*(?:new|changed)\s*(?:—|–|-|:)\s*\S+(?:\s+\S+)+/i;

/** The colour `rect` bands are saved with. The renderer swaps it for the theme's accent tint. */
export const CANONICAL_BAND = 'rgba(52, 95, 193, 0.08)';

export interface FlowNode {
  id: string;
  label: string;
  role?: DiagramRole;
  subgraph?: string;
  /** The opening and closing brackets of the node's shape, as written. */
  shape?: [string, string];
}
export interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}
export interface FlowSubgraph {
  id: string;
  label: string;
}
export interface SequenceMessage {
  from: string;
  to: string;
  text: string;
  /** Inside a `rect` band: new or changed, by the band's note. */
  band?: 'new' | 'changed';
  /** The enclosing `alt`/`opt`/`loop`/… block, as "alt: cache miss". */
  block?: string;
  reply?: boolean;
}
export interface FlowOutline {
  kind: 'architecture';
  direction: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  subgraphs: FlowSubgraph[];
}
export interface SequenceOutline {
  kind: 'sequence';
  participants: { id: string; label: string }[];
  messages: SequenceMessage[];
  notes: string[];
  /** Where each note sits, as written ("A,B"), beside `notes`. */
  noteOver: string[];
  blocks: string[];
}
export type MermaidOutline = FlowOutline | SequenceOutline;

export interface MermaidCheck {
  /** The kept source: fences, styling and directives removed, bands in the canonical colour. */
  source: string;
  outline: MermaidOutline;
  /** Problems a fix call is told about. Empty means it passed the free checks. */
  issues: string[];
}

const SHAPES: [string, string][] = [
  ['(((', ')))'],
  ['([', '])'],
  ['[[', ']]'],
  ['[(', ')]'],
  ['((', '))'],
  ['{{', '}}'],
  ['[/', '/]'],
  ['[\\', '\\]'],
  ['[/', '\\]'],
  ['[\\', '/]'],
  ['[', ']'],
  ['(', ')'],
  ['{', '}'],
  ['>', ']'],
];

/** The visible text of a label: quotes removed, `<br/>` as a line break, other markup dropped. */
export function labelText(raw: string): string {
  let text = raw.trim();
  if (/^".*"$/s.test(text)) text = text.slice(1, -1);
  if (/^`.*`$/s.test(text)) text = text.slice(1, -1);
  return text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/#quot;/g, '"')
    .replace(/#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

const ID = /^[A-Za-z0-9_][\w]*/;
const EDGE = /^<?(?:-\.+-|-{2,}|={2,}|~~~)[>ox]?/;

interface Token {
  ids: string[];
}

/**
 * One flowchart statement: nodes (with shapes, labels and roles) joined by edges. Lenient: what it cannot read is
 * left to Mermaid's parser. Returns the nodes it defined and the edges between them.
 */
function readFlowStatement(line: string, nodes: Map<string, FlowNode>, edges: FlowEdge[], subgraph?: string) {
  let i = 0;
  const skip = () => {
    while (i < line.length && /\s/.test(line[i])) i++;
  };
  const readNode = (): string | undefined => {
    skip();
    const id = ID.exec(line.slice(i))?.[0];
    if (!id) return undefined;
    i += id.length;
    let label: string | undefined;
    let shape: [string, string] | undefined;
    for (const [open, close] of SHAPES) {
      if (!line.startsWith(open, i)) continue;
      const start = i + open.length;
      // A quoted label may hold the closing sequence.
      let end: number;
      if (line[start] === '"') {
        const quote = line.indexOf('"', start + 1);
        end = quote < 0 ? -1 : line.indexOf(close, quote + 1);
      } else end = line.indexOf(close, start);
      if (end < 0) continue;
      label = labelText(line.slice(start, end));
      shape = [open, close];
      i = end + close.length;
      break;
    }
    let role: DiagramRole | undefined;
    const roleMatch = /^:::([\w-]+)/.exec(line.slice(i));
    if (roleMatch) {
      if (isRole(roleMatch[1])) role = roleMatch[1];
      i += roleMatch[0].length;
    }
    const existing = nodes.get(id);
    if (existing) {
      if (label !== undefined) existing.label = label;
      if (shape) existing.shape = shape;
      if (role) existing.role = role;
      if (subgraph && !existing.subgraph && label !== undefined) existing.subgraph = subgraph;
    } else
      nodes.set(id, {
        id,
        label: label ?? id,
        ...(role ? { role } : {}),
        ...(subgraph ? { subgraph } : {}),
        ...(shape ? { shape } : {}),
      });
    return id;
  };
  const readGroup = (): Token | undefined => {
    const first = readNode();
    if (!first) return undefined;
    const ids = [first];
    for (;;) {
      skip();
      if (line[i] !== '&') break;
      i++;
      const next = readNode();
      if (!next) break;
      ids.push(next);
    }
    return { ids };
  };
  let left = readGroup();
  while (left) {
    skip();
    const op = EDGE.exec(line.slice(i))?.[0];
    if (!op) break;
    i += op.length;
    let label: string | undefined;
    const arrowless = !/[>ox]$/.test(op) && /^(?:--|==|-\.)$/.test(op);
    if (arrowless) {
      // `A -- text --> B`: the text runs to the closing operator.
      const rest = line.slice(i);
      const close = /\s(-{2,}>|={2,}>|\.+->|-{3,}|={3,}|\.-)\s*/.exec(rest);
      if (!close) break;
      label = labelText(rest.slice(0, close.index));
      i += close.index + close[0].length;
    } else {
      skip();
      if (line[i] === '|') {
        const end = line.indexOf('|', i + 1);
        if (end < 0) break;
        label = labelText(line.slice(i + 1, end));
        i = end + 1;
      }
    }
    const right = readGroup();
    if (!right) break;
    for (const from of left.ids)
      for (const to of right.ids)
        edges.push({ from, to, ...(label ? { label } : {}), ...(op.includes('.') ? { dashed: true } : {}) });
    left = right;
  }
}

export function outlineFlowchart(source: string): FlowOutline {
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  const subgraphs: FlowSubgraph[] = [];
  const stack: string[] = [];
  let direction = 'LR';
  for (const raw of source.split('\n')) {
    const line = raw.trim().replace(/;\s*$/, '');
    if (!line || line.startsWith('%%')) continue;
    const header = /^(?:flowchart|graph)\s*(TB|TD|BT|RL|LR)?\b/i.exec(line);
    if (header) {
      direction = ((header[1] as string | undefined) ?? 'TB').toUpperCase();
      continue;
    }
    const sub = /^subgraph\s+(.+)$/.exec(line);
    if (sub) {
      const body = sub[1].trim();
      const withLabel = /^([\w-]+)\s*\[(.*)\]$/.exec(body);
      const id = withLabel ? withLabel[1] : /^[\w-]+$/.test(body) ? body : `subgraph${subgraphs.length + 1}`;
      subgraphs.push({ id, label: labelText(withLabel ? withLabel[2] : body) });
      stack.push(id);
      continue;
    }
    if (line === 'end') {
      stack.pop();
      continue;
    }
    if (/^direction\s/.test(line)) continue;
    const classLine = /^class\s+([\w,\s]+?)\s+([\w-]+)$/.exec(line);
    if (classLine) {
      if (isRole(classLine[2]))
        for (const id of classLine[1].split(',').map((s) => s.trim())) {
          const node = nodes.get(id);
          if (node) node.role = classLine[2];
        }
      continue;
    }
    if (/^(?:style|classDef|linkStyle|click|accTitle|accDescr)\b/.test(line)) continue;
    readFlowStatement(line, nodes, edges, stack.at(-1));
  }
  // A subgraph's id is not a node.
  for (const sub of subgraphs) nodes.delete(sub.id);
  return {
    kind: 'architecture',
    direction,
    nodes: [...nodes.values()],
    edges: edges.filter((edge) => nodes.has(edge.from) && nodes.has(edge.to)),
    subgraphs,
  };
}

const ARROW = /^(.+?)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))([+-]?)\s*(.+?)\s*:\s*(.*)$/;

export function outlineSequence(source: string): SequenceOutline {
  const participants = new Map<string, { id: string; label: string }>();
  const messages: SequenceMessage[] = [];
  const notes: string[] = [];
  const noteOver: string[] = [];
  const blocks: string[] = [];
  const stack: { kind: string; label: string; band?: 'new' | 'changed' }[] = [];
  const participant = (id: string) => {
    if (!participants.has(id)) participants.set(id, { id, label: id });
  };
  for (const raw of source.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('%%') || /^sequenceDiagram\b/.test(line)) continue;
    const declared = /^(?:participant|actor)\s+(\S+?)(?:\s+as\s+(.+))?$/.exec(line);
    if (declared) {
      participants.set(declared[1], { id: declared[1], label: labelText((declared[2]) ?? declared[1]) });
      continue;
    }
    const block = /^(alt|else|opt|loop|par|and|critical|option|break|rect|box)\b\s*(.*)$/.exec(line);
    if (block) {
      if (block[1] === 'else' || block[1] === 'and' || block[1] === 'option') {
        const top = stack.at(-1);
        if (top) top.label = labelText(block[2]) || block[1];
        if (top) blocks.push(`${block[1]}: ${top.label}`);
        continue;
      }
      const label = block[1] === 'rect' ? '' : labelText(block[2]);
      stack.push({ kind: block[1], label });
      if (block[1] !== 'rect' && block[1] !== 'box') blocks.push(`${block[1]}${label ? `: ${label}` : ''}`);
      continue;
    }
    if (line === 'end') {
      stack.pop();
      continue;
    }
    const note = /^note\s+(?:over|left of|right of)\s+([^:]+):\s*(.*)$/i.exec(line);
    if (note) {
      const text = labelText(note[2]);
      notes.push(text);
      noteOver.push(note[1].trim());
      const band = stack.at(-1);
      if (band?.kind === 'rect' && !band.band) {
        const mark = /^(new|changed)\b/i.exec(text)?.[1].toLowerCase();
        if (mark === 'new' || mark === 'changed') band.band = mark;
      }
      continue;
    }
    const arrow = ARROW.exec(line);
    if (arrow) {
      const from = arrow[1].trim();
      const to = arrow[4].trim().replace(/^[+-]/, '');
      participant(from);
      participant(to);
      const rect = [...stack].reverse().find((entry) => entry.kind === 'rect');
      const enclosing = [...stack].reverse().find((entry) => entry.kind !== 'rect' && entry.kind !== 'box');
      messages.push({
        from,
        to,
        text: labelText(arrow[5]),
        ...(rect?.band ? { band: rect.band } : {}),
        ...(enclosing ? { block: `${enclosing.kind}${enclosing.label ? `: ${enclosing.label}` : ''}` } : {}),
        ...(arrow[2].startsWith('--') ? { reply: true } : {}),
      });
    }
  }
  return { kind: 'sequence', participants: [...participants.values()], messages, notes, noteOver, blocks };
}

/** The prefix Mermaid gives a node's DOM id, by diagram kind: "flowchart-<id>-<n>", "state-<id>-<n>", "classId-<id>-<n>". */
const NODE_ID_PREFIX: Record<MermaidKind, string> = { architecture: 'flowchart', sequence: 'flowchart', state: 'state', class: 'classId' };

/**
 * A node's id from Mermaid's markup: its `data-id`, or its DOM id without the diagram's prefix and counter. Only the
 * diagram kind's own prefix is removed, up to its first occurrence, so a flowchart node "app-state-store" keeps its id.
 */
export function mermaidNodeId(raw: string, kind: MermaidKind): string {
  const prefix = NODE_ID_PREFIX[kind];
  return new RegExp(String.raw`^(?:.*?-)?${prefix}-(.+)-\d+$`).exec(raw)?.[1] ?? raw;
}

export const outlineMermaid = (source: string, kind: MermaidKind): MermaidOutline =>
  kind === 'sequence' ? outlineSequence(source) : outlineFlowchart(source);

/** `#` and `;` in label text as Mermaid entity codes (`#35;`, `#59;`); entities already written are kept. */
export function escapeLabelEntities(text: string): string {
  return text
    .split(/(#(?:\d{2,}|[a-zA-Z]{2,});)/)
    .map((part, index) => (index % 2 ? part : part.replace(/[#;]/g, (char) => (char === '#' ? '#35;' : '#59;'))))
    .join('');
}

const UNSAFE_LABEL = /[;#"()[\]{}|]/;

/** A node label Mermaid reads as written: quoted with its specials as entities when it holds any. */
function safeNodeLabel(raw: string): string {
  const trimmed = raw.trim();
  if (/^".*"$/s.test(trimmed)) return `"${escapeLabelEntities(trimmed.slice(1, -1).replace(/"/g, '#quot;'))}"`;
  if (!UNSAFE_LABEL.test(trimmed.replace(/<br\s*\/?>/gi, ''))) return raw;
  return `"${escapeLabelEntities(trimmed.replace(/"/g, '#quot;'))}"`;
}

const CLOSERS: Record<string, string> = { '[': ']', '(': ')', '{': '}' };

/**
 * One flowchart line with every label safe to parse: a node label holding `;`, `#`, quotes or brackets is quoted
 * with entities (`A[for (;;)]` → `A["for (#59;#59;)"]`), and edge labels get entities. Mermaid otherwise reads `;` as
 * the end of a statement and `#` as the start of an entity, and drops or breaks the label.
 */
export function safeFlowchartLine(line: string): string {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const char = line[i];
    if (char === '|') {
      const end = line.indexOf('|', i + 1);
      if (end < 0) return out + line.slice(i);
      out += `|${escapeLabelEntities(line.slice(i + 1, end))}|`;
      i = end + 1;
      continue;
    }
    const id = /^[A-Za-z0-9_]\w*/.exec(line.slice(i))?.[0];
    if (!id || (i > 0 && /\w/.test(line[i - 1]))) {
      out += char;
      i++;
      continue;
    }
    out += id;
    i += id.length;
    const shape = SHAPES.find(([open]) => line.startsWith(open, i));
    if (!shape || line.startsWith(':::', i)) continue;
    const [open, close] = shape;
    const start = i + open.length;
    let end = -1;
    if (line[start] === '"') {
      const quote = line.indexOf('"', start + 1);
      end = quote < 0 ? -1 : line.indexOf(close, quote + 1);
    } else {
      // The label runs to the shape's close at depth 0, so brackets inside it stay with it.
      const bracket = open.at(-1) ?? '';
      const closer = CLOSERS[bracket];
      let depth = 0;
      for (let j = start; j < line.length; j++) {
        if (line.startsWith(close, j) && depth === 0) {
          end = j;
          break;
        }
        if (closer && line[j] === bracket) depth++;
        else if (closer && line[j] === closer) depth = Math.max(0, depth - 1);
      }
    }
    if (end < 0) {
      out += line.slice(i);
      return out;
    }
    out += open + safeNodeLabel(line.slice(start, end)) + close;
    i = end + close.length;
  }
  return out;
}

const SEQUENCE_TEXT = /^(\s*(?:note\s+(?:over|left of|right of)\s+[^:]+|.+?(?:-->>|->>|-->|->|--x|-x|--\)|-\))[+-]?\s*[^:]+?)\s*:)(.*)$/i;
const SEQUENCE_BLOCK = /^(\s*(?:alt|else|opt|loop|par|and|critical|option|break)\b)(.*)$/;

/** One sequence line with its message, note or block text safe to parse (`loop for (;;)` → `loop for (#59;#59;)`). */
export function safeSequenceLine(line: string): string {
  if (/^\s*rect\b/.test(line)) return line;
  const alias = /^(\s*(?:participant|actor)\s+\S+\s+as\s+)(.*)$/.exec(line);
  if (alias) return alias[1] + escapeLabelEntities(alias[2]);
  const text = SEQUENCE_TEXT.exec(line);
  if (text) return text[1] + escapeLabelEntities(text[2]);
  const block = SEQUENCE_BLOCK.exec(line);
  if (block) return block[1] + escapeLabelEntities(block[2]);
  return line;
}

/**
 * The source we keep: fences, init directives, comments, styling (`style`, `classDef`, `linkStyle`), `click` lines and
 * unknown roles removed; markup other than `<br/>` dropped from labels; every `rect` band in the canonical colour.
 */
export function sanitizeMermaid(raw: string, kind: MermaidKind): string {
  let source = raw
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/^```(?:mermaid)?\s*\n([\s\S]*?)\n?```$/i, '$1')
    .replace(/^---\n[\s\S]*?\n---\n/, '');
  // Init directives: the renderer owns every setting. Removed until none is left, since removing one can join the
  // pieces around it into another ("%%%%{a}%%{init:…}%%"). Whatever survives is rejected (mermaidHazards).
  for (let previous = ''; previous !== source; ) {
    previous = source;
    source = source.replace(/%%\{[\s\S]*?\}%%/g, '');
  }
  const lines: string[] = [];
  for (const rawLine of source.split('\n')) {
    let line = rawLine.replace(/\s+$/, '');
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('%%')) continue;
    if (/^(?:style|classDef|linkStyle|click|callback|themeVariables)\b/.test(trimmed)) continue;
    if (kind === 'state' || kind === 'class') {
      // Roles only: the renderer adds the classDefs (lib/diagram-theme.ts). A class diagram's `cssClass`, `link` and
      // `callback` lines go; `class X` declares a class there, and a state diagram's `class X role` keeps known roles.
      if (kind === 'class' && /^(?:cssClass|link)\b/.test(trimmed)) continue;
      const classLine = kind === 'state' ? /^class\s+[\w,\s]+?\s+([\w-]+)$/.exec(trimmed) : null;
      if (classLine && !isRole(classLine[1])) continue;
      line = line.replace(/:::([\w-]+)/g, (match, role: string) => (isRole(role) ? match : ''));
      // A class diagram writes generics with tildes: `Arc<dyn BlobStore>` would lose its type to the markup strip
      // below, so it becomes `Arc~dyn BlobStore~`, innermost first.
      if (kind === 'class')
        for (let previous = ''; previous !== line; ) {
          previous = line;
          line = line.replace(/([A-Za-z_]\w*)<(?!br\s*\/?>|[-.|*])([^<>\n]+)>/g, '$1~$2~');
        }
      // Markup other than <br/>, but never a class annotation (<<interface>>).
      lines.push(line.replace(/(?<!<)<(?!<|br\s*\/?>)\/?[a-z][^>]*>/gi, ''));
      continue;
    }
    if (kind === 'architecture') {
      const classLine = /^class\s+[\w,\s]+?\s+([\w-]+)$/.exec(trimmed);
      if (classLine && !isRole(classLine[1])) continue;
      line = line.replace(/:::([\w-]+)/g, (match, role: string) => (isRole(role) ? match : ''));
    } else {
      // The band's colour is ours, whatever the model wrote.
      if (/^rect\b/.test(trimmed)) line = line.replace(/rect\b.*$/, `rect ${CANONICAL_BAND}`);
    }
    // Inline styling the model may put in a label.
    line = line.replace(/<(?!br\s*\/?>)\/?[a-z][^>]*>/gi, '');
    // Labels Mermaid would misread: ";" ends a statement and "#" starts an entity.
    line = kind === 'sequence' ? safeSequenceLine(line) : safeFlowchartLine(line.replace(/;\s*$/, ''));
    lines.push(line);
  }
  source = lines.join('\n');
  return source;
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/**
 * An edge label within limits: a 1–3 word verb, plus an optional trailing condition in parentheses that is not
 * counted as words ("upsert on miss (prefsReadFromTable)"). A conditional call carries its condition.
 */
function edgeLabelFits(label: string): boolean {
  return !edgeLabelProblem(label);
}

/** Which edge-label limit a label fails, in words for a fix call, or undefined when it fits. */
function edgeLabelProblem(label: string): string | undefined {
  const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(label);
  const verb = (match ? match[1] : label).trim();
  const condition = match ? match[2].trim() : '';
  if (words(verb) > MERMAID_LIMITS.edgeWords)
    return `has ${words(verb)} words before its condition (limit ${MERMAID_LIMITS.edgeWords}; a short condition in parentheses is not counted)`;
  if (verb.length > MERMAID_LIMITS.edgeChars) return `has ${verb.length} characters before its condition (limit ${MERMAID_LIMITS.edgeChars})`;
  if (condition.length > MERMAID_LIMITS.edgeCondition)
    return `has a condition of ${condition.length} characters (limit ${MERMAID_LIMITS.edgeCondition})`;
  return undefined;
}

/**
 * Syntax that can configure the renderer or make it fetch: init directives, front matter, node data (`@{ img: … }`),
 * sequence `link`/`links`/`properties`/`details` lines, CSS `url(…)`, script URLs and styling lines. The renderer
 * never draws a source with any of them (lib/mermaid.ts), and a saved or imported diagram with one is not shown
 * (lib/explanation-diagrams.ts). Each entry names the problem, for a fix call.
 */
export function mermaidHazards(source: string): string[] {
  const hazards: string[] = [];
  if (/%%\{|\}%%/.test(source)) hazards.push('Remove every %%{ … }%% directive.');
  if (/@\{/.test(source)) hazards.push('Remove node data (@{ … }).');
  if (/^\s*---/m.test(source)) hazards.push('Remove front matter (--- lines).');
  if (/^\s*(?:links?|properties|details)\b/m.test(source)) hazards.push('Remove link, links, properties and details lines.');
  if (/^\s*(?:style|classDef|linkStyle|click|callback)\b/m.test(source)) hazards.push('Remove style, classDef, linkStyle and click lines.');
  if (/url\s*\(/i.test(source)) hazards.push('Remove url(…).');
  if (/\b(?:https?|ftp|file|javascript):|\bdata:[\w.+-]+\//i.test(source)) hazards.push('Remove URLs from labels.');
  if (/<\s*(?:img|image|script|iframe|object|embed|a|link|style)\b/i.test(source)) hazards.push('Remove HTML other than <br/>.');
  return hazards;
}

/** The free checks for a kept source: header, limits, label lengths, band notes. Mermaid's parser runs separately. */
/**
 * Edge labels that describe construction or wiring rather than a call (lintMermaid). Not "build" or "create": they are
 * common method names (`build(accountId)`), and a real call must not be removed.
 */
export const WIRING_EDGE = /^(constructs?|instantiates?|wires?|injects?)\b/i;
/** Whether an edge label is construction or wiring. A label with "(" reads as a call or a condition, so it never is. */
export const isWiringEdge = (label: string) => !label.includes('(') && WIRING_EDGE.test(label);

export function lintMermaid(source: string, kind: MermaidKind, options: { title?: string } = {}): { outline: MermaidOutline; issues: string[] } {
  const issues: string[] = [];
  const first = source.split('\n').find((line) => line.trim())?.trim() ?? '';
  if (source.length > MERMAID_LIMITS.source) issues.push(`Source too long (${source.length} characters, limit ${MERMAID_LIMITS.source}).`);
  issues.push(...mermaidHazards(source));
  const outline = outlineMermaid(source, kind);
  if (outline.kind === 'sequence') {
    if (!/^sequenceDiagram\b/.test(first)) issues.push('A sequence diagram must start with "sequenceDiagram".');
    const limits = MERMAID_LIMITS.sequence;
    if (outline.participants.length < 2) issues.push('A sequence needs at least 2 participants.');
    if (outline.participants.length > limits.participants)
      issues.push(`Too many participants (${outline.participants.length}, limit ${limits.participants}). Keep the ones the takeaway needs.`);
    if (!outline.messages.length) issues.push('A sequence needs at least one message.');
    if (outline.messages.length > limits.messages)
      issues.push(`Too many messages (${outline.messages.length}, limit ${limits.messages}). Omit what does not serve the takeaway.`);
    for (const p of outline.participants)
      for (const line of p.label.split('\n'))
        if (line.length > MERMAID_LIMITS.labelLine) issues.push(`Participant label too long: ${p.id} "${line.slice(0, 50)}".`);
    for (const m of outline.messages) {
      if (!m.text) issues.push(`Message ${m.from} → ${m.to} has no text.`);
      if (m.text.length > MERMAID_LIMITS.message) issues.push(`Message text too long: ${m.from} → ${m.to} "${m.text.slice(0, 50)}…".`);
    }
    outline.notes.forEach((n, i) => {
      if (n.length > MERMAID_LIMITS.note) issues.push(`Note too long: over ${outline.noteOver[i]} "${n.slice(0, 50)}…".`);
    });
    // Every band says what it marks, so colour is never the only signal: its first line is the note. A sequence
    // here explains a change, so it has at least one band, as an architecture diagram has a changed node.
    const lines = source.split('\n').map((line) => line.trim()).filter(Boolean);
    const bands = lines.flatMap((line, index) => (/^rect\b/.test(line) ? [lines[index + 1] ?? ''] : []));
    // A flow that is new as a whole has no band: its title says "(new)". Bands mark the new part of an existing flow.
    const wholeFlowNew = /\(new\)/i.test(options.title ?? '');
    if (!bands.length && !wholeFlowNew)
      issues.push('Mark the new or changed messages with a rect band that starts with "Note over A,B: new" (or "changed"). If the whole flow is new, use no band and end the title with "(new)".');
    // A band marks the new part of an existing flow. Around most of the flow it adds height and says nothing.
    const banded = outline.messages.filter((m) => m.band).length;
    if (bands.length && (wholeFlowNew || (outline.messages.length > 0 && banded / outline.messages.length >= BAND_COVERAGE_LIMIT)))
      issues.push(
        `The band covers ${banded} of ${outline.messages.length} messages: nearly all of the flow is new. Remove the band and end the title with "(new)". Bands mark only the new or changed part of an existing flow.`
      );
    if (bands.length > 1) issues.push(`Use one band, not ${bands.length}: merge the new or changed parts into one rect.`);
    if (bands.some((first) => !/^note\s+over\s+[^:]+:\s*(?:new|changed)\b/i.test(first)))
      issues.push('Each rect band must start with a note "new" or "changed" (Note over A,B: new — the point).');
    else if (bands.some((first) => !BAND_POINT.test(first)))
      issues.push('The band\'s note must state the point after "new" or "changed", e.g. "Note over A,B: new — one shared refresh (TokenStore.inFlight)".');
    if (/^\s*box\b/m.test(source)) issues.push('Do not use box groups; use participant order instead.');
  } else {
    if (!/^(?:flowchart|graph)\s+(?:LR|TB|TD|RL|BT)\b/.test(first))
      issues.push('An architecture diagram must start with "flowchart LR" or "flowchart TB".');
    const limits = MERMAID_LIMITS.architecture;
    if (outline.nodes.length < 2) issues.push('An architecture diagram needs at least 2 nodes.');
    if (outline.nodes.length > limits.nodes)
      issues.push(`Too many nodes (${outline.nodes.length}, limit ${limits.nodes}). Keep the smallest connected slice.`);
    if (outline.subgraphs.length > limits.subgraphs)
      issues.push(`Too many subgraphs (${outline.subgraphs.length}, limit ${limits.subgraphs}).`);
    if (outline.edges.length > limits.edges) issues.push(`Too many edges (${outline.edges.length}, limit ${limits.edges}).`);
    for (const node of outline.nodes) {
      if (node.label.length > MERMAID_LIMITS.label) issues.push(`Node label too long: ${node.id} "${node.label.slice(0, 50)}…".`);
      for (const line of node.label.split('\n'))
        if (line.length > MERMAID_LIMITS.labelLine) issues.push(`Node label line too long: ${node.id} "${line.slice(0, 50)}".`);
    }
    for (const edge of outline.edges) {
      const problem = edge.label ? edgeLabelProblem(edge.label) : undefined;
      if (problem) issues.push(`Edge label "${edge.label}" (${edge.from} → ${edge.to}) ${problem}.`);
    }
    // Sibling edges from one node, some labelled and some not, read as different relationships. Dashed edges (an old
    // path, a removed call) already look different, so they don't count.
    const outgoing = new Map<string, FlowEdge[]>();
    for (const edge of outline.edges)
      if (!edge.dashed) outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);
    for (const [from, edges] of outgoing)
      if (edges.some((edge) => edge.label) && edges.some((edge) => !edge.label))
        issues.push(
          `Edges from ${from} are partly labelled: label every edge from ${from}, or group its targets in a subgraph with one labelled edge to the group.`
        );
    // Construction and wiring (who creates whom at startup) is not a path the reader follows; it crowds the map and was
    // the commonest clarity complaint in the diagram eval. The fix call removes it.
    for (const edge of outline.edges)
      if (edge.label && isWiringEdge(edge.label))
        issues.push(`Edge "${edge.label}" (${edge.from} → ${edge.to}) is construction or wiring, not a call the reader follows. Omit it, unless the PR is about how parts are wired together.`);
    if (!outline.nodes.some((node) => node.role === 'changed' || node.role === 'added' || node.role === 'removed'))
      issues.push('Mark the changed, added or removed nodes with :::changed, :::added or :::removed.');
  }
  return { outline, issues: [...new Set(issues)] };
}

/** Within design §6's limits: participants and messages, or nodes, subgraphs and 1–3 word edge labels (plus a condition). */
export function mermaidWithinLimits(outline: MermaidOutline): boolean {
  if (outline.kind === 'sequence')
    return (
      outline.participants.length <= MERMAID_LIMITS.sequence.participants &&
      outline.messages.length <= MERMAID_LIMITS.sequence.messages
    );
  return (
    outline.nodes.length <= MERMAID_LIMITS.architecture.nodes &&
    outline.subgraphs.length <= MERMAID_LIMITS.architecture.subgraphs &&
    outline.edges.length <= MERMAID_LIMITS.architecture.edges &&
    outline.edges.every((edge) => !edge.label || edgeLabelFits(edge.label))
  );
}

/** Sanitize, then lint. */
export function checkMermaid(raw: string, kind: MermaidKind, options: { title?: string } = {}): MermaidCheck {
  const source = sanitizeMermaid(raw, kind);
  const { outline, issues } = lintMermaid(source, kind, options);
  return { source, outline, issues };
}

/** The diagram as text: nodes and edges, or the steps in order. For screen readers, chat and the reviewer. */
export function mermaidOutlineText(outline: MermaidOutline): string {
  if (outline.kind === 'sequence') {
    const name = new Map(outline.participants.map((p) => [p.id, p.label.replace(/\n/g, ' ')]));
    const lines = [`Participants: ${outline.participants.map((p) => name.get(p.id)).join(', ')}.`];
    outline.messages.forEach((m, index) => {
      const marks = [m.band, m.block].filter(Boolean).join(', ');
      lines.push(
        `${index + 1}. ${name.get(m.from) ?? m.from} ${m.reply ? 'replies to' : 'to'} ${name.get(m.to) ?? m.to}: ${m.text}${marks ? ` (${marks})` : ''}`
      );
    });
    return lines.join('\n');
  }
  const label = new Map(outline.nodes.map((n) => [n.id, n.label.replace(/\n/g, ' — ')]));
  const groups = new Map(outline.subgraphs.map((s) => [s.id, s.label]));
  const lines = outline.nodes.map((node) => {
    const parts = [node.role && node.role !== 'context' ? node.role : undefined, node.subgraph ? `in ${groups.get(node.subgraph) ?? node.subgraph}` : undefined].filter(Boolean);
    return `- ${label.get(node.id)}${parts.length ? ` (${parts.join(', ')})` : ''}`;
  });
  const edges = outline.edges.map(
    (edge) => `- ${label.get(edge.from)} → ${label.get(edge.to)}${edge.label ? `: ${edge.label}` : ''}`
  );
  return [`Components:`, ...lines, ...(edges.length ? ['Connections:', ...edges] : [])].join('\n');
}

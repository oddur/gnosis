import { normalizeSvgIllustration, type SvgIllustration } from './svg-illustration';
import type { DependencyDiagramData } from './dependency-graph-display';
import { checkMermaid, mermaidHazards, mermaidOutlineText, outlineFlowchart, outlineMermaid, sanitizeMermaid, type MermaidKind } from './mermaid-diagram';
import { decisionOutlineText, lintDecision, readDecision } from './decision-diagram';
import { STATE_LIMITS, lintState, outlineState, stateLinkTargets, stateOutlineText } from './state-diagram';
import { classLinkTargets, classOutlineText, lintClass, outlineClass } from './class-diagram';
import { explainerIdeaBeside } from './explainer';
import type { DiagramPlan, ReviewGuide } from './types';

/**
 * Explanation diagrams (docs/diagrams.md): the planner names where a diagram helps a reader build a mental model
 * (`DiagramIntent`), one dedicated model call draws each, and the reader shows the ones that pass validation and
 * review (`ExplanationDiagram`) above the code. Pure: the main process, the renderer and the eval share it.
 */
export const DIAGRAM_KINDS = ['sequence', 'architecture', 'decision', 'state', 'class', 'illustration'] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];
export const DIAGRAM_NEEDS = ['motion', 'concrete-state', 'proportion', 'before-after', 'timeline', 'interactive'] as const;
export type DiagramNeed = (typeof DIAGRAM_NEEDS)[number];

export interface DiagramEvidence {
  filePath: string;
  startLine: number;
}

/** What the planner asks for: a diagram's question and takeaway, before it is drawn. */
export interface DiagramIntent {
  /** Unique in the explanation, e.g. "overview-arch", "t2-seq". */
  id: string;
  kind: DiagramKind;
  /** A short title the writers and the reader see, e.g. "Who waits for the lock". */
  title: string;
  /** The reader's question it answers. */
  question: string;
  /** What the reader can explain or predict afterwards. */
  takeaway: string;
  /** Participants or components to include, named as in the source. At most 8. */
  focus: string[];
  /** Required for an illustration: what Mermaid cannot show. `interactive` makes an architecture an explorable map. */
  needs?: DiagramNeed[];
  /** Where it comes from, checked against the section's scope. */
  evidence: DiagramEvidence[];
}

export interface DiagramLink {
  /** A flowchart node id or a sequence participant id. */
  node: string;
  filePath: string;
  startLine: number;
}

export interface ExplanationDiagram {
  id: string;
  kind: DiagramKind;
  title: string;
  question: string;
  takeaway: string;
  /** Sequence, architecture, decision, state or class. */
  mermaid?: string;
  /** Illustration, or an architecture whose intent needs `interactive` (an explorable map). */
  svgIllustration?: SvgIllustration;
  /** Node or participant → source. */
  links?: DiagramLink[];
  status: 'ready' | 'failed';
  /** Mapped from a saved `mermaidDiagram` or `svgIllustration` on read; never saved. */
  legacy?: true;
  /** Built from the code, not drawn by a model: the dependency graph (lib/dependency-graph.ts). Never saved. */
  computed?: true;
  /** The dependency graph's view it draws (lib/dependency-graph-display.ts): the summary, folds and list come from it. */
  dependency?: DependencyDiagramData;
}

/** Diagrams: Automatic, On request (Draw buttons for the planned intents), or Off. */
export const DIAGRAM_MODES = [
  { value: 'automatic', label: 'Automatic', description: 'Draw the diagrams the plan asks for while the sections are written.' },
  { value: 'on-request', label: 'On request', description: 'Plan diagrams, and draw one when you choose Draw.' },
  { value: 'off', label: 'Off', description: 'No diagrams.' },
] as const;
export type DiagramsMode = (typeof DIAGRAM_MODES)[number]['value'];
export const normalizeDiagramsMode = (value: unknown): DiagramsMode =>
  value === 'on-request' || value === 'off' ? value : 'automatic';

/** At most one diagram of each kind in a place, two in a place, and about six in an explanation. */
export const DIAGRAMS_PER_PLACE = 2;
export const DIAGRAMS_PER_EXPLANATION = 6;
export const FOCUS_LIMIT = 8;
/** The order a place shows its diagrams in: architecture first. */
export const KIND_ORDER: Record<DiagramKind, number> = { architecture: 0, class: 1, decision: 2, state: 3, sequence: 4, illustration: 5 };
/**
 * Which intents a place keeps when the plan offers more than two: architecture, decision and sequence before the newer
 * state and class kinds, and illustration last. A sequence is never dropped for a state or class diagram.
 */
export const KEEP_ORDER: Record<DiagramKind, number> = { architecture: 0, decision: 1, sequence: 2, state: 3, class: 4, illustration: 5 };

/** How Mermaid draws a kind: a sequence, state or class diagram, or a flowchart (architecture and decision, themed alike). */
export const mermaidKindOf = (kind: DiagramKind): MermaidKind =>
  kind === 'sequence' || kind === 'state' || kind === 'class' ? kind : 'architecture';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, limit: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, limit) : '');
const isKind = (v: unknown): v is DiagramKind => (DIAGRAM_KINDS as readonly unknown[]).includes(v);
const isNeed = (v: unknown): v is DiagramNeed => (DIAGRAM_NEEDS as readonly unknown[]).includes(v);

function evidenceList(value: unknown, limit = 8): DiagramEvidence[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: DiagramEvidence[] = [];
  for (const item of value) {
    if (!object(item)) continue;
    const filePath = text(item.filePath, 500);
    const startLine = Number(item.startLine);
    if (!filePath || !Number.isSafeInteger(startLine) || startLine < 1) continue;
    const key = `${filePath}:${startLine}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ filePath, startLine });
    if (out.length >= limit) break;
  }
  return out;
}

/** An id the explanation can use: letters, digits and dashes. */
const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

/**
 * One intent from the planner, or null. Fail closed: an illustration without a `needs` entry is dropped (SVG has to
 * earn its place), and so is any intent without a question and takeaway.
 */
export function normalizeDiagramIntent(value: unknown, fallbackId: string): DiagramIntent | null {
  if (!object(value) || !isKind(value.kind)) return null;
  const question = text(value.question, 300);
  const takeaway = text(value.takeaway, 400);
  if (!question || !takeaway) return null;
  const needs = Array.isArray(value.needs) ? [...new Set(value.needs.filter(isNeed))] : [];
  if (value.kind === 'illustration' && !needs.length) return null;
  const title = text(value.title, 80) || question.replace(/\?$/, '').slice(0, 80);
  const focus = Array.isArray(value.focus)
    ? [...new Set(value.focus.map((item) => text(item, 80)).filter(Boolean))].slice(0, FOCUS_LIMIT)
    : [];
  return {
    id: slug(text(value.id, 60)) || fallbackId,
    kind: value.kind,
    title,
    question,
    takeaway,
    focus,
    ...(needs.length ? { needs } : {}),
    evidence: evidenceList(value.evidence),
  };
}

/** A place's intents: valid ones, one per kind, at most two by KEEP_ORDER, shown architecture first. */
export function normalizeDiagramIntents(value: unknown, place: string): DiagramIntent[] {
  if (!Array.isArray(value)) return [];
  const out: DiagramIntent[] = [];
  for (const [index, item] of value.entries()) {
    const intent = normalizeDiagramIntent(item, `${place}-${index + 1}`);
    if (!intent || out.some((other) => other.kind === intent.kind)) continue;
    out.push(intent);
  }
  // Which two are kept follows the priority from before state and class existed; the display order is KIND_ORDER.
  return out
    .sort((a, b) => KEEP_ORDER[a.kind] - KEEP_ORDER[b.kind])
    .slice(0, DIAGRAMS_PER_PLACE)
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

/**
 * The plan's intents with the explanation-wide caps: unique ids, and at most DIAGRAMS_PER_EXPLANATION, kept in reading
 * order (overview first). A later architecture map over the same focus as an earlier one is dropped: a component map
 * belongs once.
 */
export function capDiagramIntents<T extends { diagrams: DiagramIntent[] }>(places: T[]): T[] {
  const ids = new Set<string>();
  const maps: string[][] = [];
  let total = 0;
  return places.map((place, placeIndex) => {
    const kept: DiagramIntent[] = [];
    for (const intent of place.diagrams) {
      if (total >= DIAGRAMS_PER_EXPLANATION) break;
      if (intent.kind === 'architecture' && !intent.needs?.includes('interactive')) {
        const focus = intent.focus.map((f) => f.toLowerCase());
        // The same components again: most of this map was already drawn.
        if (focus.length >= 2 && maps.some((other) => focus.filter((f) => other.includes(f)).length / focus.length >= 0.75)) continue;
        maps.push(focus);
      }
      let id = intent.id;
      for (let n = 2; ids.has(id); n++) id = `${intent.id}-${placeIndex}-${n}`;
      ids.add(id);
      kept.push(id === intent.id ? intent : { ...intent, id });
      total++;
    }
    return { ...place, diagrams: kept };
  });
}

/** Which prompt draws an intent: Mermaid for sequence, architecture, decision, state and class, SVG for illustrations and explorable maps. */
export function diagramFormat(intent: Pick<DiagramIntent, 'kind' | 'needs'>): 'mermaid' | 'svg' {
  if (intent.kind === 'illustration') return 'svg';
  if (intent.kind === 'architecture' && intent.needs?.includes('interactive')) return 'svg';
  return 'mermaid';
}

/**
 * The most links a diagram keeps: a state diagram needs one for each of its 10 states and 16 transitions
 * (lib/state-diagram.ts STATE_LIMITS), more than any other kind.
 */
export const LINK_LIMIT = STATE_LIMITS.states + STATE_LIMITS.transitions;

/** A diagram's links, without duplicates; with `known`, only links to its nodes count toward the limit. */
function linkList(value: unknown, known?: ReadonlySet<string>): DiagramLink[] {
  if (!Array.isArray(value)) return [];
  const out: DiagramLink[] = [];
  for (const item of value) {
    if (!object(item)) continue;
    const node = text(item.node, 80);
    const evidence = evidenceList([item]).at(0);
    if (!node || !evidence || (known && !known.has(node)) || out.some((link) => link.node === node)) continue;
    out.push({ node, ...evidence });
    if (out.length >= LINK_LIMIT) break;
  }
  return out;
}

/** A saved diagram, or null. Never throws on malformed saved data. */
export function normalizeExplanationDiagram(value: unknown): ExplanationDiagram | null {
  if (!object(value) || !isKind(value.kind)) return null;
  const id = text(value.id, 60);
  const title = text(value.title, 120);
  if (!id || !title) return null;
  const status = value.status === 'failed' ? 'failed' : 'ready';
  const base = {
    id,
    kind: value.kind,
    title,
    question: text(value.question, 300),
    takeaway: text(value.takeaway, 400),
    status,
    ...(value.computed === true ? { computed: true as const } : {}),
  } as const;
  if (status === 'failed') return { ...base };
  const links = linkList(value.links);
  if (typeof value.mermaid === 'string' && value.mermaid.trim() && value.kind !== 'illustration') {
    if (value.mermaid.length > 12000) return null;
    // Saved and imported explanations can carry anything: kept as drawing allows, and never shown when it could
    // configure the renderer or make it fetch (lib/mermaid-diagram.ts mermaidHazards).
    const mermaid = sanitizeMermaid(value.mermaid, mermaidKindOf(value.kind));
    if (mermaidHazards(mermaid).length) return null;
    return { ...base, mermaid, ...(links.length ? { links } : {}) };
  }
  const svg = normalizeSvgIllustration(value.svgIllustration);
  if (svg) return { ...base, svgIllustration: svg, ...(links.length ? { links } : {}) };
  return null;
}

export const normalizeExplanationDiagrams = (value: unknown): ExplanationDiagram[] =>
  Array.isArray(value)
    ? value
        .map(normalizeExplanationDiagram)
        .filter((d): d is ExplanationDiagram => !!d)
        .slice(0, 4)
    : [];

/** "sequenceDiagram" → sequence; any other saved chart reads as architecture. */
export const legacyMermaidKind = (chart: string): MermaidKind =>
  /^\s*(?:%%.*\n\s*)*sequenceDiagram\b/.test(chart) ? 'sequence' : 'architecture';

/**
 * A place's diagrams as the reader shows them: its `diagrams`, or one diagram mapped from an older explanation's
 * `mermaidDiagram` or `svgIllustration`. The saved file is not rewritten.
 */
export function readExplanationDiagrams(place: {
  id?: string;
  title?: string;
  diagrams?: unknown;
  mermaidDiagram?: string | null;
  svgIllustration?: SvgIllustration | null;
}): ExplanationDiagram[] {
  if (place.diagrams !== undefined) return normalizeExplanationDiagrams(place.diagrams).filter((d) => d.status === 'ready');
  const svg = place.svgIllustration ? normalizeSvgIllustration(place.svgIllustration) : null;
  if (svg)
    return [
      {
        id: `${place.id ?? 'section'}-saved`,
        kind: svg.exploration && ['architecture', 'component'].includes(svg.exploration.kind) ? 'architecture' : 'illustration',
        title: svg.title,
        question: svg.plan.question,
        takeaway: svg.takeaway,
        svgIllustration: svg,
        status: 'ready',
        legacy: true,
      },
    ];
  const chart = typeof place.mermaidDiagram === 'string' ? place.mermaidDiagram.trim() : '';
  if (chart && !mermaidHazards(chart).length)
    return [
      {
        id: `${place.id ?? 'section'}-saved`,
        kind: legacyMermaidKind(chart),
        title: place.title || 'Diagram',
        question: '',
        takeaway: '',
        mermaid: chart,
        status: 'ready',
        legacy: true,
      },
    ];
  return [];
}

/** The order the stack shows: architecture first, then class, decision, state, sequence and illustration. */
export const orderDiagrams = <T extends { kind: DiagramKind }>(diagrams: readonly T[]): T[] =>
  [...diagrams].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);

/**
 * The diagram as text: its title and takeaway, then the components and connections, the steps in order, or the
 * illustration's frames. Screen readers, chat and the reviewer read this.
 */
export function diagramTextAlternative(diagram: ExplanationDiagram): string {
  const head = [diagram.title, diagram.takeaway].filter(Boolean).join('. ');
  let body = '';
  if (diagram.mermaid && diagram.kind === 'decision') {
    const outline = outlineFlowchart(diagram.mermaid);
    body = decisionOutlineText(readDecision(outline).decision, outline);
  } else if (diagram.mermaid && diagram.kind === 'state') {
    body = stateOutlineText(outlineState(diagram.mermaid));
  } else if (diagram.mermaid && diagram.kind === 'class') {
    body = classOutlineText(outlineClass(diagram.mermaid));
  } else if (diagram.mermaid) {
    body = mermaidOutlineText(outlineMermaid(diagram.mermaid, mermaidKindOf(diagram.kind)));
  } else if (diagram.svgIllustration) {
    const svg = diagram.svgIllustration;
    const lines: string[] = [];
    if (svg.exploration) {
      const names = new Map(svg.exploration.entities.map((e) => [e.id, e.label]));
      lines.push('Components:', ...svg.exploration.entities.map((e) => `- ${e.label}${e.change === 'changed' ? ' (changed)' : ''}: ${e.summary}`));
      if (svg.exploration.relationships.length)
        lines.push(
          'Connections:',
          ...svg.exploration.relationships.map((r) => `- ${names.get(r.from) ?? r.from} → ${names.get(r.to) ?? r.to}: ${r.label}`)
        );
    }
    for (const scenario of svg.scenarios) {
      if (svg.scenarios.length > 1) lines.push(`${scenario.title}:`);
      scenario.frames.forEach((frame, index) =>
        lines.push(`${scenario.frames.length > 1 ? `${index + 1}. ` : ''}${frame.title}: ${frame.caption}`)
      );
    }
    body = lines.join('\n');
  }
  return [head ? `${head}.`.replace(/\.\.$/, '.') : '', body].filter(Boolean).join('\n');
}

/** The diagrams a chat about a section can read: each one's text version. */
export function diagramsChatText(diagrams: readonly ExplanationDiagram[]): string {
  if (!diagrams.length) return '';
  return `\n\nDiagrams shown beside this section (text versions):\n${diagrams
    .map((d) => `[${d.kind}] ${diagramTextAlternative(d)}`)
    .join('\n\n')}`;
}

/** A diagram the model drew, checked for shape: its Mermaid kept and linted, or its SVG normalized. */
export function draftDiagram(
  intent: DiagramIntent,
  value: unknown
): { diagram?: ExplanationDiagram; issues: string[] } {
  if (!object(value)) return { issues: ['Return a JSON object.'] };
  const title = text(value.title, 80) || intent.title;
  const base = { id: intent.id, kind: intent.kind, title, question: intent.question, takeaway: intent.takeaway, status: 'ready' as const };
  if (diagramFormat(intent) === 'mermaid') {
    if (typeof value.mermaid !== 'string' || !value.mermaid.trim()) return { issues: ['"mermaid" must be the diagram source.'] };
    const kind = mermaidKindOf(intent.kind);
    // Decision, state and class diagrams have their own rules (lib/decision-diagram.ts, lib/state-diagram.ts,
    // lib/class-diagram.ts). A state diagram links transitions ("Pending->Paid"), a class diagram relations.
    const own = (lint: (source: string) => { issues: string[] }, targets: (source: string) => string[]) => {
      const source = sanitizeMermaid(value.mermaid as string, kind);
      return { source, issues: lint(source).issues, known: targets(source) };
    };
    const checked =
      intent.kind === 'decision'
        ? own(lintDecision, (source) => outlineFlowchart(source).nodes.map((n) => n.id))
        : intent.kind === 'state'
          ? own(lintState, (source) => stateLinkTargets(outlineState(source)))
          : intent.kind === 'class'
            ? own(lintClass, (source) => classLinkTargets(outlineClass(source)))
            : (() => {
                const mermaid = checkMermaid(value.mermaid, kind, { title });
                const outline = mermaid.outline;
                return { ...mermaid, known: outline.kind === 'sequence' ? outline.participants.map((p) => p.id) : outline.nodes.map((n) => n.id) };
              })();
    const known = new Set(checked.known);
    const issues = [...checked.issues];
    // Unknown nodes go before the limit is applied, so they never crowd out real links.
    const kept = linkList(value.links, known);
    return { diagram: { ...base, mermaid: checked.source, ...(kept.length ? { links: kept } : {}) }, issues };
  }
  const svg = normalizeSvgIllustration(withoutHostAttributes(value.svgIllustration));
  if (!svg) return { issues: ['"svgIllustration" is missing or invalid: check version, plan, scenarios, frames and size limits.'] };
  return { diagram: { ...base, svgIllustration: svg }, issues: illustrationStructureIssues(svg, intent) };
}

/** Presentation attributes the host owns (fonts, text rendering): removed, not rejected. */
const HOST_ATTRIBUTES = /\s(?:font-family|font-style|font-stretch|letter-spacing|word-spacing|text-rendering|shape-rendering)\s*=\s*(?:"[^"]*"|'[^']*')/gi;

/** The model's illustration with the attributes the host owns removed from every frame. */
export function withoutHostAttributes(value: unknown): unknown {
  if (!object(value) || !Array.isArray(value.scenarios)) return value;
  return {
    ...value,
    scenarios: value.scenarios.map((scenario: unknown) =>
      object(scenario) && Array.isArray(scenario.frames)
        ? {
            ...scenario,
            frames: scenario.frames.map((frame: unknown) =>
              object(frame) && typeof frame.svg === 'string' ? { ...frame, svg: frame.svg.replace(HOST_ATTRIBUTES, '') } : frame
            ),
          }
        : scenario
    ),
  };
}

/** Connectors in a frame: lines, polylines and paths with an arrow marker. */
export const connectorCount = (svg: string) =>
  (svg.match(/<(?:line|polyline)\b/gi)?.length ?? 0) + (svg.match(/<path\b[^>]*marker-(?:end|start)/gi)?.length ?? 0);

/**
 * The structure stays visible in every frame: frames change emphasis, values and position, never which connectors
 * exist. A map or a state diagram shows its connectors from the first, resting frame.
 */
export function illustrationStructureIssues(svg: SvgIllustration, intent: Pick<DiagramIntent, 'needs' | 'title' | 'question'>): string[] {
  const issues: string[] = [];
  const structural = !!intent.needs?.includes('interactive') || /\bstates?\b|state machine|lifecycle|transition/i.test(`${intent.title} ${intent.question}`);
  for (const scenario of svg.scenarios) {
    const counts = scenario.frames.map((frame) => connectorCount(frame.svg));
    if (structural && counts[0] === 0)
      issues.push(`Scenario "${scenario.title}": the first frame must show the whole structure, with every transition or link drawn.`);
    if (counts.some((count) => count !== counts[0]))
      issues.push(
        `Scenario "${scenario.title}": keep every connector in every frame (${counts.join(', ')} by frame). Frames change emphasis, values and positions, never the structure.`
      );
  }
  return issues;
}

/** A place's planned diagrams that can still be drawn: not drawn yet, not dropped, with the code to draw from. */
export function drawableIntents(plan: DiagramPlan | undefined, drawn: readonly { id: string }[]): DiagramIntent[] {
  if (!plan?.context && !plan?.canDraw) return [];
  const dropped = new Set([...(plan.dropped ?? []), ...(plan.drawing ?? [])]);
  const done = new Set(drawn.map((d) => d.id));
  return (Array.isArray(plan.intents) ? plan.intents : [])
    .map((intent, index) => normalizeDiagramIntent(intent, `planned-${index + 1}`))
    .filter((intent): intent is DiagramIntent => !!intent && !dropped.has(intent.id) && !done.has(intent.id));
}

/** The explanation as the reader gets it: each plan says it can draw, without the code (up to 60k characters a place). */
export function withoutDrawContext(review: Pick<ReviewGuide, 'slides' | 'overviewDiagramPlan'>): void {
  for (const plan of [review.overviewDiagramPlan, ...review.slides.map((slide) => slide.diagramPlan)]) {
    if (!plan?.context) continue;
    delete plan.context;
    plan.canDraw = true;
  }
}

/** Where a place keeps its diagrams in a saved explanation: the overview's fields, or a section's. */
function placeFields(review: ReviewGuide, placeId: string) {
  if (placeId === 'overview')
    return {
      diagrams: () => review.overviewDiagrams ?? [],
      setDiagrams: (value: ExplanationDiagram[]) => (review.overviewDiagrams = value),
      plan: () => review.overviewDiagramPlan,
      setPlan: (value: DiagramPlan | undefined) => {
        if (value) review.overviewDiagramPlan = value;
        else delete review.overviewDiagramPlan;
      },
    };
  const slide = review.slides.find((s) => s.id === placeId);
  if (!slide) return undefined;
  return {
    diagrams: () => slide.diagrams ?? [],
    setDiagrams: (value: ExplanationDiagram[]) => (slide.diagrams = value),
    plan: () => slide.diagramPlan,
    setPlan: (value: DiagramPlan | undefined) => {
      if (value) slide.diagramPlan = value;
      else delete slide.diagramPlan;
    },
  };
}

/** The planned intent a Draw asks for, with the code it reads; undefined when it can no longer be drawn. */
export function plannedIntent(
  review: ReviewGuide,
  placeId: string,
  intentId: string
): { intent: DiagramIntent; context: string } | undefined {
  const place = placeFields(review, placeId);
  const plan = place?.plan();
  const intent = drawableIntents(plan, place?.diagrams() ?? []).find((i) => i.id === intentId);
  return intent && plan?.context ? { intent, context: plan.context } : undefined;
}

/**
 * A Draw's outcome applied to a saved explanation: a drawn diagram joins its place, architecture first; a dropped one
 * leaves no slot. The plan is removed once nothing is left to draw. Returns whether anything changed.
 */
export function applyDiagramOutcome(
  review: ReviewGuide,
  placeId: string,
  intentId: string,
  outcome: { status: 'ready' | 'dropped' | 'skipped'; diagram?: ExplanationDiagram }
): boolean {
  const place = placeFields(review, placeId);
  const plan = place?.plan();
  if (!place || !plan || outcome.status === 'skipped') return false;
  // Only an intent the plan holds: a stale or forged id changes nothing.
  if (!Array.isArray(plan.intents) || !plan.intents.some((intent) => intent.id === intentId)) return false;
  if (outcome.diagram && outcome.diagram.id !== intentId) return false;
  const diagram = outcome.status === 'ready' ? outcome.diagram : undefined;
  if (diagram) place.setDiagrams(orderDiagrams([...place.diagrams().filter((d) => d.id !== diagram.id), diagram]));
  // A decision diagram drawn later replaces the section's Explore simulation, once it is shown (lib/explainer.ts).
  const slide = diagram && placeId !== 'overview' ? review.slides.find((s) => s.id === placeId) : undefined;
  if (slide && diagram) slide.explainerIdea = explainerIdeaBeside(slide.explainerIdea, [diagram.kind]);
  const dropped = outcome.status === 'dropped' ? [...new Set([...(plan.dropped ?? []), intentId])] : (plan.dropped ?? []);
  const next: DiagramPlan = { ...plan, ...(dropped.length ? { dropped } : {}) };
  place.setPlan(drawableIntents(next, place.diagrams()).length ? next : undefined);
  return true;
}

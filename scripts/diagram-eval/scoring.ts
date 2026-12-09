import { DECISION_LIMITS, readDecision } from '../../lib/decision-diagram';
import { STATE_LIMITS, STATE_MARKER, outlineState } from '../../lib/state-diagram';
import { CLASS_LIMITS, outlineClass } from '../../lib/class-diagram';
import { evidenceInSection } from '../../lib/diagram-evidence';
import { outlineFlowchart } from '../../lib/mermaid-diagram';
import type { IndexedHunk } from '../../lib/diff-parse';
import type { DiffHunk } from '../../lib/types';
import type { EvalDiagram, EvalDiagramIntent, EvalPipelineResult, EvalPlace } from './pipeline-adapter';
import {
  checkNames,
  isNoneScenario,
  type DecisionExpectation,
  type DiagramKind,
  type DiagramLabel,
  type PlaceLabel,
  type Scenario,
  type StateExpectation,
  type TypeExpectation,
} from './scenarios';
import type { JudgeVerdict } from './judge';

/**
 * The diagram eval's automatic scores and the quality bar (design §7 and §8.7). Everything here is pure: the harness
 * (run.ts) feeds it the pipeline's result, the renders and the judge's verdicts.
 */

// ── Places: which planned section is which labelled topic ───────────────────────────────────────────────────────────

/** Labelled places and the planned places that landed on them. A group without labels is "other sections": none. */
export interface PlaceGroup {
  name: string;
  labels: PlaceLabel[];
  places: EvalPlace[];
}

const overlap = (a: readonly string[], b: readonly string[]) => a.filter((file) => b.includes(file)).length;

/**
 * Matches planned places to labelled ones. The overview matches the overview. A section matches the labelled topic that
 * shares the most files with it (the first on a tie); a section that shares none goes to "other sections", which should
 * have no diagram. With a single section the explanation has no separate overview (design §2: the single-section
 * context is the overview), so every label and every planned place is pooled into one group.
 */
export function groupPlaces(scenario: Pick<Scenario, 'places'>, result: EvalPipelineResult): PlaceGroup[] {
  const sections = result.places.filter((place) => place.key !== 'overview');
  if (sections.length <= 1) return [{ name: 'whole explanation', labels: scenario.places, places: result.places }];
  const groups: PlaceGroup[] = scenario.places.map((label) => ({
    name: label.place === 'overview' ? 'overview' : (label.hint ?? 'topic'),
    labels: [label],
    places: [],
  }));
  const other: PlaceGroup = { name: 'other sections', labels: [], places: [] };
  for (const place of result.places) {
    if (place.key === 'overview') {
      groups[0].places.push(place);
      continue;
    }
    let best: PlaceGroup | undefined;
    let bestOverlap = 0;
    for (const [index, label] of scenario.places.entries()) {
      const shared = label.place === 'topic' ? overlap(place.files, label.files ?? []) : 0;
      if (shared > bestOverlap) {
        best = groups[index];
        bestOverlap = shared;
      }
    }
    (best ?? other).places.push(place);
  }
  return other.places.length ? [...groups, other] : groups;
}

// ── Kind choice ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type KindResult = 'hit' | 'acceptable' | 'neutral' | 'unexpected';

export interface KindChoice {
  /** Planned intents that match a label: true positives. */
  tp: number;
  /** Planned intents that match no label and no `alsoAcceptable` kind: false positives. */
  fp: number;
  /** Labels no planned intent matched: false negatives. */
  fn: number;
  /** Planned intents of an `alsoAcceptable` kind: neither. */
  neutral: number;
  /** Per planned intent (by place key and intent id): how it scored, and the label it matched. */
  intents: Map<string, { result: KindResult; label?: DiagramLabel; group: string }>;
  missed: Array<{ group: string; kind: DiagramKind }>;
  /** Groups labelled "none" (or other sections), and how many of them got no unexpected intent. */
  noneGroups: number;
  noneRespected: number;
}

export const intentKey = (placeKey: string, intentId: string) => `${placeKey}::${intentId}`;

/**
 * Kind precision and recall per place (design §7). Within a group, an intent of a label's kind matches it first; then
 * one of the label's `acceptableKinds`. Each label and each intent matches at most once, so a second intent of a kind
 * is a false positive: redundancy counts against the plan.
 *
 * Then across places: a label still unmatched is a hit for a free intent of its kind in another place whose labels
 * accept that kind (`alsoAcceptable`). A PR whose whole point is one type change may draw its class diagram in the
 * overview instead of the section: right kind, accepted place. Otherwise that intent stays neutral and the label a miss.
 */
export function scoreKindChoice(groups: readonly PlaceGroup[]): KindChoice {
  const score: KindChoice = {
    tp: 0,
    fp: 0,
    fn: 0,
    neutral: 0,
    intents: new Map(),
    missed: [],
    noneGroups: 0,
    noneRespected: 0,
  };
  const states = groups.map((group) => {
    const labels = group.labels.flatMap((place) => (place.diagrams === 'none' ? [] : place.diagrams));
    const neutralKinds = new Set(group.labels.flatMap((place) => place.alsoAcceptable ?? []));
    const intents = group.places.flatMap((place) => place.intents.map((intent) => ({ place, intent })));
    const free = new Set(intents.map((_, index) => index));
    const matched = new Set<DiagramLabel>();
    for (const pass of ['hit', 'acceptable'] as const)
      for (const label of labels) {
        if (matched.has(label)) continue;
        const index = [...free].find((i) =>
          pass === 'hit'
            ? intents[i].intent.kind === label.kind
            : (label.acceptableKinds ?? []).includes(intents[i].intent.kind)
        );
        if (index === undefined) continue;
        free.delete(index);
        matched.add(label);
        score.tp++;
        const { place, intent } = intents[index];
        score.intents.set(intentKey(place.key, intent.id), { result: pass, label, group: group.name });
      }
    return { group, labels, neutralKinds, intents, free, matched };
  });
  for (const state of states)
    for (const label of state.labels) {
      if (state.matched.has(label)) continue;
      for (const other of states) {
        if (other === state || !other.neutralKinds.has(label.kind)) continue;
        const index = [...other.free].find((i) => other.intents[i].intent.kind === label.kind);
        if (index === undefined) continue;
        other.free.delete(index);
        state.matched.add(label);
        score.tp++;
        const { place, intent } = other.intents[index];
        score.intents.set(intentKey(place.key, intent.id), { result: 'hit', label, group: other.group.name });
        break;
      }
    }
  for (const { group, labels, neutralKinds, intents, free, matched } of states) {
    let unexpected = 0;
    for (const index of free) {
      const { place, intent } = intents[index];
      const neutral = neutralKinds.has(intent.kind);
      if (neutral) score.neutral++;
      else unexpected++;
      score.intents.set(intentKey(place.key, intent.id), {
        result: neutral ? 'neutral' : 'unexpected',
        group: group.name,
      });
    }
    score.fp += unexpected;
    for (const label of labels)
      if (!matched.has(label)) {
        score.fn++;
        score.missed.push({ group: group.name, kind: label.kind });
      }
    if (!labels.length) {
      score.noneGroups++;
      if (!unexpected) score.noneRespected++;
    }
  }
  return score;
}

/** A ratio, or null when there is nothing to count. Precision with no planned intent, or recall with no label, is 1. */
export const ratio = (part: number, total: number): number | null => (total ? part / total : null);
export const precision = (tp: number, fp: number) => (tp + fp ? tp / (tp + fp) : 1);
export const recall = (tp: number, fn: number) => (tp + fn ? tp / (tp + fn) : 1);

// ── Limits and caps ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Design §6's hard limits. */
export const LIMITS = { participants: 7, messages: 14, nodes: 10, subgraphs: 3, edgeLabelWords: 3 };
/** Design §8.1's caps: per place, and per explanation. */
export const CAPS = { perPlace: 2, perKindPerPlace: 1, perExplanation: 6 };

export interface MermaidCounts {
  type: 'sequence' | 'flowchart' | 'other';
  participants: number;
  messages: number;
  nodes: number;
  subgraphs: number;
  /** Edge labels longer than the limit. */
  longEdgeLabels: string[];
}

const SEQUENCE_MESSAGE = /^\s*([^\s:]+?)\s*(?:<<)?-{1,2}(?:>>|>|x|\))\s*[+-]?\s*([^\s:]+?)\s*:/;

/**
 * An independent count of a Mermaid diagram's participants, messages, nodes, subgraphs and edge labels. It is a rough
 * reading, not Mermaid's parser: enough to tell a diagram over the limits from one within them.
 */
export function countMermaid(source: string): MermaidCounts {
  const lines = source
    .split('\n')
    .map((line) => line.replace(/%%.*$/, '').trim())
    .filter(Boolean);
  const header = lines[0] ?? '';
  const counts: MermaidCounts = {
    type: 'other',
    participants: 0,
    messages: 0,
    nodes: 0,
    subgraphs: 0,
    longEdgeLabels: [],
  };
  if (/^sequenceDiagram\b/.test(header)) {
    counts.type = 'sequence';
    const participants = new Set<string>();
    for (const line of lines.slice(1)) {
      const declared = /^(?:participant|actor)\s+(\S+)/.exec(line);
      if (declared) participants.add(declared[1]);
      const message = SEQUENCE_MESSAGE.exec(line);
      if (message) {
        counts.messages++;
        participants.add(message[1]);
        participants.add(message[2]);
      }
    }
    counts.participants = participants.size;
    return counts;
  }
  if (!/^(?:flowchart|graph)\b/.test(header)) return counts;
  counts.type = 'flowchart';
  const nodes = new Set<string>();
  const subgraphs = new Set<string>();
  for (const raw of lines.slice(1)) {
    if (/^subgraph\b/.test(raw)) {
      counts.subgraphs++;
      const id = /^subgraph\s+([A-Za-z_][\w-]*)/.exec(raw);
      if (id) subgraphs.add(id[1]);
      continue;
    }
    if (/^(?:end|direction|classDef|class|style|linkStyle|click)\b/.test(raw)) continue;
    let line = raw.replace(/"[^"]*"/g, '');
    for (const label of [...line.matchAll(/\|([^|]*)\|/g), ...line.matchAll(/--\s+([^-][^>]*?)\s+-->/g)].map((match) =>
      match[1].trim()
    ))
      // A trailing "(condition)" is not counted: a conditional call carries its condition.
      if (
        label
          .replace(/\s*\([^()]*\)\s*$/, '')
          .split(/\s+/)
          .filter(Boolean).length > LIMITS.edgeLabelWords
      )
        counts.longEdgeLabels.push(label);
    line = line
      .replace(/\|[^|]*\|/g, ' ')
      .replace(/--\s+[^-][^>]*?\s+-->/g, ' --> ')
      .replace(/:::[\w-]+/g, '');
    // Drop node shapes and their labels, innermost first: A[Label], B((Label)), C{Label}, D[(Label)].
    for (let previous = ''; previous !== line; ) {
      previous = line;
      line = line.replace(/\[[^[\]]*\]|\([^()]*\)|\{[^{}]*\}|>[^\]]*\]/g, ' ');
    }
    for (const token of line.split(/\s*(?:<?[-=.]{2,}[->ox]?|&|;)\s*|\s+/))
      if (/^[A-Za-z_][\w-]*$/.test(token)) nodes.add(token);
  }
  for (const id of subgraphs) nodes.delete(id);
  counts.nodes = nodes.size;
  return counts;
}

/** Whether a diagram keeps design §6's limits. Illustrations have none here: their layout lint is scored apart. */
export function checkLimits(diagram: Pick<EvalDiagram, 'kind' | 'mermaid'>): { ok: boolean; problems: string[] } {
  if (diagram.kind === 'illustration') return { ok: true, problems: [] };
  if (!diagram.mermaid) return { ok: false, problems: ['no Mermaid source'] };
  const counts = countMermaid(diagram.mermaid);
  const problems: string[] = [];
  if (diagram.kind === 'decision') {
    // A chain of checks has its own limits (lib/decision-diagram.ts): more nodes, no subgraphs, yes/no edges.
    if (counts.type !== 'flowchart') problems.push('not a flowchart');
    const diamonds = new Set([...diagram.mermaid.matchAll(/(?:^|[\s>|&])([A-Za-z_][\w-]*)\{(?!\{)/gm)].map((match) => match[1])).size;
    if (diamonds > DECISION_LIMITS.decisions) problems.push(`${diamonds} checks (max ${DECISION_LIMITS.decisions})`);
    if (counts.nodes > DECISION_LIMITS.nodes) problems.push(`${counts.nodes} nodes (max ${DECISION_LIMITS.nodes})`);
    if (counts.subgraphs) problems.push(`${counts.subgraphs} subgraphs (none allowed)`);
  } else if (diagram.kind === 'state') {
    // A lifecycle has its own limits (lib/state-diagram.ts): states and transitions, no composites.
    const outline = outlineState(diagram.mermaid);
    if (!/^\s*stateDiagram/.test(diagram.mermaid)) problems.push('not a stateDiagram-v2');
    if (outline.states.length > STATE_LIMITS.states) problems.push(`${outline.states.length} states (max ${STATE_LIMITS.states})`);
    if (outline.transitions.length > STATE_LIMITS.transitions)
      problems.push(`${outline.transitions.length} transitions (max ${STATE_LIMITS.transitions})`);
  } else if (diagram.kind === 'class') {
    // Types and relations have their own limits (lib/class-diagram.ts).
    const outline = outlineClass(diagram.mermaid);
    if (!/^\s*classDiagram/.test(diagram.mermaid)) problems.push('not a classDiagram');
    if (outline.types.length > CLASS_LIMITS.types) problems.push(`${outline.types.length} types (max ${CLASS_LIMITS.types})`);
    if (outline.relations.length > CLASS_LIMITS.relations) problems.push(`${outline.relations.length} relations (max ${CLASS_LIMITS.relations})`);
    for (const type of outline.types)
      if (type.members.length > CLASS_LIMITS.members) problems.push(`${type.id}: ${type.members.length} members (max ${CLASS_LIMITS.members})`);
  } else if (diagram.kind === 'sequence') {
    if (counts.type !== 'sequence') problems.push('not a sequenceDiagram');
    if (counts.participants > LIMITS.participants)
      problems.push(`${counts.participants} participants (max ${LIMITS.participants})`);
    if (counts.messages > LIMITS.messages) problems.push(`${counts.messages} messages (max ${LIMITS.messages})`);
  } else {
    if (counts.type !== 'flowchart') problems.push('not a flowchart');
    if (counts.nodes > LIMITS.nodes) problems.push(`${counts.nodes} nodes (max ${LIMITS.nodes})`);
    if (counts.subgraphs > LIMITS.subgraphs) problems.push(`${counts.subgraphs} subgraphs (max ${LIMITS.subgraphs})`);
    for (const label of counts.longEdgeLabels)
      problems.push(`edge label over ${LIMITS.edgeLabelWords} words: "${label}"`);
  }
  return { ok: !problems.length, problems };
}

/** Design §8.1's caps on the plan: two per place, one per kind per place, six per explanation. */
export function checkCaps(result: EvalPipelineResult): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  let total = 0;
  for (const place of result.places) {
    total += place.intents.length;
    if (place.intents.length > CAPS.perPlace)
      problems.push(`${place.title || place.key}: ${place.intents.length} diagrams (max ${CAPS.perPlace})`);
    const kinds = place.intents.map((intent) => intent.kind);
    for (const kind of new Set(kinds))
      if (kinds.filter((other) => other === kind).length > CAPS.perKindPerPlace)
        problems.push(`${place.title || place.key}: more than one ${kind}`);
  }
  if (total > CAPS.perExplanation) problems.push(`${total} diagrams in the explanation (max ${CAPS.perExplanation})`);
  return { ok: !problems.length, problems };
}

// ── Coverage and evidence ───────────────────────────────────────────────────────────────────────────────────────────

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The words a reader sees in a diagram: the Mermaid source, or an illustration's titles, frame text and entity labels. */
export function diagramText(diagram: Pick<EvalDiagram, 'mermaid' | 'svgIllustration' | 'title'>): string {
  if (diagram.mermaid) return diagram.mermaid;
  const svg = diagram.svgIllustration;
  if (!svg) return diagram.title;
  const parts = [svg.title, svg.takeaway];
  for (const scenario of svg.scenarios)
    for (const frame of scenario.frames) parts.push(frame.title, frame.caption, frame.svg.replace(/<[^>]*>/g, ' '));
  for (const entity of svg.exploration?.entities ?? []) parts.push(entity.label);
  return parts.join(' ');
}

/** Which names a diagram shows. A name matches ignoring case and punctuation: "RecipeCache.set" matches "recipeCache set". */
export function nameCoverage(names: readonly string[], text: string): { found: string[]; missing: string[] } {
  const haystack = normalize(text);
  const found: string[] = [];
  const missing: string[] = [];
  for (const name of names) {
    const plain = normalize(name);
    const withoutExtension = normalize(name.replace(/\.[a-z]+$/i, ''));
    (plain && (haystack.includes(plain) || haystack.includes(withoutExtension)) ? found : missing).push(name);
  }
  return { found, missing };
}

/** The hunks a place's evidence may point into: the place's files, or every hunk for the overview. */
export function placeHunks(place: EvalPlace, hunks: readonly IndexedHunk[]): DiffHunk[] {
  const inPlace =
    place.key === 'overview' || !place.files.length
      ? hunks
      : hunks.filter((hunk) => place.files.includes(hunk.filePath));
  return inPlace.map((hunk) => ({ ...hunk, renderedHtml: '' }));
}

/** Evidence the pipeline kept, checked again against the place's code (lib/diagram-evidence.ts). */
export function checkEvidence(intent: EvalDiagramIntent | undefined, hunks: DiffHunk[]) {
  const evidence = intent?.evidence ?? [];
  return {
    total: evidence.length,
    inScope: evidence.filter((item) => evidenceInSection(item, hunks)).length,
  };
}

// ── Decision diagrams ───────────────────────────────────────────────────────────────────────────────────────────────

export interface DecisionScore {
  /** Every expected check is drawn, in the code's order along the chain. */
  order: boolean;
  /** Each expected check's "no" leads to its expected outcome. */
  outcomes: boolean;
  /** The checks as drawn, first to last. */
  drawn: string[];
  problems: string[];
}

/**
 * A decision diagram against its label: the expected checks must appear along the chain in order (other checks
 * may sit between them), and each one's "no" must lead to its expected outcome. Names match ignoring case and
 * punctuation, as must-include does.
 */
export function scoreDecision(mermaid: string, expected: DecisionExpectation): DecisionScore {
  const outline = outlineFlowchart(mermaid);
  const { decision, issues } = readDecision(outline);
  const label = new Map(outline.nodes.map((node) => [node.id, node.label]));
  const has = (text: string, names: readonly string[]) =>
    names.some((name) => !!normalize(name) && normalize(text).includes(normalize(name)));
  const problems = issues.map((issue) => `structure: ${issue}`);
  let order = true;
  let outcomes = true;
  let at = -1;
  expected.checks.forEach((check, index) => {
    const names = checkNames(check);
    const found = decision.checks.findIndex((drawn, position) => position > at && has(drawn.label, names));
    if (found < 0) {
      order = false;
      outcomes = false;
      const anywhere = decision.checks.some((drawn) => has(drawn.label, names));
      problems.push(`check ${names.join(' / ')} ${anywhere ? 'is drawn out of order' : 'is not drawn'}`);
      return;
    }
    at = found;
    const refusal = decision.checks[found].refusal;
    const outcome = checkNames(expected.outcomes[index] ?? []);
    if (!refusal || !has(label.get(refusal) ?? '', outcome)) {
      outcomes = false;
      problems.push(
        `check ${names.join(' / ')} must refuse with ${outcome.join(' / ')}, drawn: ${refusal ? (label.get(refusal) ?? refusal) : 'nothing'}`
      );
    }
  });
  return { order, outcomes, drawn: decision.checks.map((check) => check.label.replace(/\n/g, ' ')), problems };
}

// ── State and class diagrams ────────────────────────────────────────────────────────────────────────────────────────

export interface StateScore {
  /** Every expected state is drawn. */
  states: boolean;
  /** Every expected transition is drawn, from and to the right states. */
  transitions: boolean;
  problems: string[];
}

/**
 * A state diagram against its label: each expected state is a drawn state (by its name or id, ignoring case and
 * punctuation), and each expected transition is drawn between them. Extra states and transitions are not counted.
 */
export function scoreState(mermaid: string, expected: StateExpectation): StateScore {
  const outline = outlineState(mermaid);
  const idOf = (names: readonly string[]) =>
    outline.states.find((state) => names.some((name) => normalize(name) && (normalize(state.label) === normalize(name) || normalize(state.id) === normalize(name))))?.id;
  const problems: string[] = [];
  let states = true;
  for (const state of expected.states) {
    if (idOf(checkNames(state))) continue;
    states = false;
    problems.push(`state ${checkNames(state).join(' / ')} is not drawn`);
  }
  // A transition's ends name any of a state's names.
  const namesOf = (name: string) => checkNames(expected.states.find((state) => checkNames(state).includes(name)) ?? name);
  let transitions = true;
  for (const [from, to] of expected.transitions) {
    const a = idOf(namesOf(from));
    const b = idOf(namesOf(to));
    if (a && b && outline.transitions.some((t) => t.from === a && t.to === b && t.from !== STATE_MARKER)) continue;
    transitions = false;
    problems.push(`transition ${from} → ${to} is not drawn`);
  }
  return { states, transitions, problems };
}

export interface ClassScore {
  /** Every expected type is drawn. */
  types: boolean;
  /** Every expected relation is drawn between the right types, of a kind the label accepts. */
  relations: boolean;
  problems: string[];
}

/**
 * A class diagram against its label: each expected type is drawn, and each expected relation joins its two types with
 * the subject and object the right way round (either way for a plain link), of a kind the label accepts.
 */
export function scoreClass(mermaid: string, expected: TypeExpectation): ClassScore {
  const outline = outlineClass(mermaid);
  const same = (a: string, b: string) => normalize(a) === normalize(b);
  const problems: string[] = [];
  let types = true;
  for (const type of expected.types) {
    if (outline.types.some((drawn) => same(drawn.id, type))) continue;
    types = false;
    problems.push(`type ${type} is not drawn`);
  }
  let relations = true;
  for (const relation of expected.relations) {
    const drawn = outline.relations.find(
      (r) => (same(r.subject, relation.from) && same(r.object, relation.to)) || (r.kind === 'link' && same(r.subject, relation.to) && same(r.object, relation.from))
    );
    if (drawn && (!relation.kinds || relation.kinds.includes(drawn.kind))) continue;
    relations = false;
    problems.push(
      drawn
        ? `relation ${relation.from} → ${relation.to} is drawn as ${drawn.kind}, expected ${relation.kinds?.join(' or ')}`
        : `relation ${relation.from} → ${relation.to} is not drawn`
    );
  }
  return { types, relations, problems };
}

// ── Records and the summary ─────────────────────────────────────────────────────────────────────────────────────────

/** Paths of a diagram's PNGs, relative to the gallery. */
export interface RenderFiles {
  /** The first frame of an illustration. */
  light?: string;
  dark?: string;
  /** Every frame of an illustration with more than one, in order. */
  frames?: Array<{ label: string; light?: string; dark?: string }>;
  error?: string;
  lintIssues?: string[];
}

export interface DiagramRecord {
  placeKey: string;
  placeTitle: string;
  group: string;
  diagram: EvalDiagram;
  intent?: EvalDiagramIntent;
  kindResult: KindResult;
  label?: DiagramLabel;
  coverage?: { found: string[]; missing: string[] };
  limits: { ok: boolean; problems: string[] };
  evidence: { total: number; inScope: number };
  render: RenderFiles;
  /** Shown and valid: Mermaid parsed and rendered in both themes, or the SVG passed its checks. */
  valid: boolean;
  repaired: boolean;
  judge?: JudgeVerdict;
  judgeError?: string;
  /** A decision diagram matched to a decision label: its order and outcomes against the label. */
  decision?: DecisionScore;
  /** A state diagram matched to a state label: its states and transitions against the label. */
  state?: StateScore;
  /** A class diagram matched to a class label: its types and relations against the label. */
  types?: ClassScore;
}

export interface ScenarioRecord {
  id: string;
  title: string;
  change: string;
  description: string;
  none: boolean;
  places: PlaceLabel[];
  run: number;
  error?: string;
  planned: Array<{ key: string; title: string; files: string[]; group: string; intents: EvalDiagramIntent[] }>;
  kinds: {
    tp: number;
    fp: number;
    fn: number;
    neutral: number;
    missed: Array<{ group: string; kind: DiagramKind }>;
    noneGroups: number;
    noneRespected: number;
  };
  caps: { ok: boolean; problems: string[] };
  /** Decision labels in the scenario, and how many the plan matched with a decision intent. */
  decisions?: { labels: number; chosen: number };
  /** State labels, and how many the plan matched with a state intent. */
  states?: { labels: number; chosen: number };
  /** Class labels, and how many the plan matched with a class intent. */
  classes?: { labels: number; chosen: number };
  diagrams: DiagramRecord[];
  /**
   * Calls the harness counted (every pipeline call goes through its `generate`), and what the pipeline itself
   * reported, when it does: the two should agree, and a gap means a call bypassed the injected `generate`.
   */
  calls: {
    pipeline: number;
    judge: number;
    approxTokens: number;
    pipelineReported?: number;
    pipelineReportedTokens?: number;
  };
}

/** Whether a diagram counts as valid: what the pipeline's shown attempt says, and what our own render found. */
export function isValid(diagram: EvalDiagram, render: RenderFiles): boolean {
  // The shown candidate's checks: after a repair that failed its checks, the pipeline shows an earlier attempt.
  const last = [...diagram.attempts].reverse().find((attempt) => attempt.shown) ?? diagram.attempts.at(-1);
  if (render.error || !render.light || !render.dark) return false;
  if (diagram.kind === 'illustration') return !(render.lintIssues?.length ?? 0) && last?.svgLintPassed !== false;
  return last?.mermaidParsed !== false;
}

export interface Metric {
  passed: number;
  total: number;
  rate: number | null;
}
const metric = (passed: number, total: number): Metric => ({ passed, total, rate: ratio(passed, total) });

export interface RunSummary {
  run: number;
  scenarios: number;
  failedScenarios: string[];
  kind: { tp: number; fp: number; fn: number; neutral: number; precision: number; recall: number };
  noneScenarios: Metric;
  nonePlaces: Metric;
  planned: number;
  shown: number;
  dropRate: Metric;
  repairRate: Metric;
  mermaidParse: Metric;
  svgLint: Metric;
  limits: Metric;
  caps: Metric;
  evidence: Metric;
  coverage: Metric;
  shownValid: Metric;
  /**
   * Guard chains: decision labels the plan answered with a decision intent, and the shown decision diagrams whose
   * checks are in the code's order and whose outcomes match.
   */
  decision: { kindChosen: Metric; order: Metric; outcomes: Metric };
  /** Lifecycles: state labels the plan answered with a state intent, and shown state diagrams with every state and transition. */
  state: { kindChosen: Metric; states: Metric; transitions: Metric };
  /** Types: class labels the plan answered with a class intent, and shown class diagrams with every type and relation. */
  types: { kindChosen: Metric; types: Metric; relations: Metric };
  judge: {
    judged: number;
    errors: number;
    accuracy: number | null;
    /** The mean, for information: the bar reads the floor and the median. */
    clarity: number | null;
    clarityMedian: number | null;
    /** The lowest clarity any shown diagram got, and how many scored below the floor (3). */
    clarityMin: number | null;
    clarityBelowFloor: number;
    mentalModel: number | null;
    kindFit: number | null;
    wrong: number;
  };
  calls: {
    pipeline: number;
    judge: number;
    total: number;
    approxTokens: number;
    /** The pipeline's own count, summed over the scenarios that report one; null when none does. */
    pipelineReported: number | null;
  };
}

const mean = (values: number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

/** The middle value, or the mean of the two middle values; null when there are none. */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** No shown diagram may score clarity below this. */
export const CLARITY_FLOOR = 3;

/**
 * One run's scores over every scenario. Given every run's records, it pools them: kind TP, FP and FN are summed and the
 * judge's scores are taken over every shown diagram of every run (`run` 0 by convention).
 */
export function summarize(records: readonly ScenarioRecord[], run = 1): RunSummary {
  const diagrams = records.flatMap((record) => record.diagrams);
  const shown = diagrams.filter((record) => record.diagram.status === 'shown');
  const attempts = diagrams.flatMap((record) => record.diagram.attempts.map((attempt) => ({ attempt, record })));
  // Parse and lint rates count every attempt the pipeline reports. A pipeline that reports none is scored on our own
  // render of what it returned, one per diagram.
  const parse = (kind: 'mermaid' | 'svg') => {
    const reported = attempts.filter(
      ({ attempt }) => (kind === 'mermaid' ? attempt.mermaidParsed : attempt.svgLintPassed) !== undefined
    );
    if (reported.length)
      return metric(
        reported.filter(({ attempt }) => (kind === 'mermaid' ? attempt.mermaidParsed : attempt.svgLintPassed)).length,
        reported.length
      );
    const own = diagrams.filter((record) =>
      kind === 'mermaid' ? record.diagram.kind !== 'illustration' : record.diagram.kind === 'illustration'
    );
    const rendered = own.filter((record) => record.diagram.mermaid || record.diagram.svgIllustration);
    return metric(
      rendered.filter((record) => !record.render.error && !(record.render.lintIssues?.length ?? 0)).length,
      rendered.length
    );
  };
  const tp = records.reduce((sum, record) => sum + record.kinds.tp, 0);
  const fp = records.reduce((sum, record) => sum + record.kinds.fp, 0);
  const fn = records.reduce((sum, record) => sum + record.kinds.fn, 0);
  const none = records.filter((record) => record.none && !record.error);
  const judged = shown.flatMap((record) => (record.judge ? [record.judge] : []));
  const scores = (key: 'accuracy' | 'clarity' | 'mentalModel' | 'kindFit') =>
    mean(judged.map((verdict) => verdict[key]));
  const withSource = diagrams.filter((record) => record.diagram.mermaid || record.diagram.svgIllustration);
  const covered = diagrams.flatMap((record) => (record.coverage ? [record.coverage] : []));
  const pipelineCalls = records.reduce((sum, record) => sum + record.calls.pipeline, 0);
  const decisionScores = shown.flatMap((record) => (record.decision ? [record.decision] : []));
  const stateScores = shown.flatMap((record) => (record.state ? [record.state] : []));
  const classScores = shown.flatMap((record) => (record.types ? [record.types] : []));
  const chosen = (key: 'states' | 'classes') =>
    metric(
      records.reduce((sum, record) => sum + (record[key]?.chosen ?? 0), 0),
      records.reduce((sum, record) => sum + (record[key]?.labels ?? 0), 0)
    );
  const judgeCalls = records.reduce((sum, record) => sum + record.calls.judge, 0);
  return {
    run,
    scenarios: records.length,
    failedScenarios: records.filter((record) => record.error).map((record) => record.id),
    kind: {
      tp,
      fp,
      fn,
      neutral: records.reduce((sum, record) => sum + record.kinds.neutral, 0),
      precision: precision(tp, fp),
      recall: recall(tp, fn),
    },
    noneScenarios: metric(none.filter((record) => record.kinds.fp === 0).length, none.length),
    nonePlaces: metric(
      records.reduce((sum, record) => sum + record.kinds.noneRespected, 0),
      records.reduce((sum, record) => sum + record.kinds.noneGroups, 0)
    ),
    planned: diagrams.length,
    shown: shown.length,
    dropRate: metric(diagrams.length - shown.length, diagrams.length),
    repairRate: metric(diagrams.filter((record) => record.repaired).length, diagrams.length),
    mermaidParse: parse('mermaid'),
    svgLint: parse('svg'),
    limits: metric(withSource.filter((record) => record.limits.ok).length, withSource.length),
    caps: metric(
      records.filter((record) => !record.error && record.caps.ok).length,
      records.filter((record) => !record.error).length
    ),
    evidence: {
      ...metric(
        diagrams.reduce((sum, record) => sum + record.evidence.inScope, 0),
        diagrams.reduce((sum, record) => sum + record.evidence.total, 0)
      ),
    },
    coverage: metric(
      covered.reduce((sum, coverage) => sum + coverage.found.length, 0),
      covered.reduce((sum, coverage) => sum + coverage.found.length + coverage.missing.length, 0)
    ),
    shownValid: metric(shown.filter((record) => record.valid).length, shown.length),
    decision: {
      kindChosen: metric(
        records.reduce((sum, record) => sum + (record.decisions?.chosen ?? 0), 0),
        records.reduce((sum, record) => sum + (record.decisions?.labels ?? 0), 0)
      ),
      order: metric(decisionScores.filter((score) => score.order).length, decisionScores.length),
      outcomes: metric(decisionScores.filter((score) => score.outcomes).length, decisionScores.length),
    },
    state: {
      kindChosen: chosen('states'),
      states: metric(stateScores.filter((score) => score.states).length, stateScores.length),
      transitions: metric(stateScores.filter((score) => score.transitions).length, stateScores.length),
    },
    types: {
      kindChosen: chosen('classes'),
      types: metric(classScores.filter((score) => score.types).length, classScores.length),
      relations: metric(classScores.filter((score) => score.relations).length, classScores.length),
    },
    judge: {
      judged: judged.length,
      errors: shown.filter((record) => record.judgeError).length,
      accuracy: scores('accuracy'),
      clarity: scores('clarity'),
      clarityMedian: median(judged.map((verdict) => verdict.clarity)),
      clarityMin: judged.length ? Math.min(...judged.map((verdict) => verdict.clarity)) : null,
      clarityBelowFloor: judged.filter((verdict) => verdict.clarity < CLARITY_FLOOR).length,
      mentalModel: scores('mentalModel'),
      kindFit: scores('kindFit'),
      wrong: judged.filter((verdict) => verdict.wrong).length,
    },
    calls: {
      pipeline: pipelineCalls,
      judge: judgeCalls,
      total: pipelineCalls + judgeCalls,
      approxTokens: records.reduce((sum, record) => sum + record.calls.approxTokens, 0),
      pipelineReported: records.some((record) => record.calls.pipelineReported !== undefined)
        ? records.reduce((sum, record) => sum + (record.calls.pipelineReported ?? 0), 0)
        : null,
    },
  };
}

// ── The bar ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface BarCriterion {
  id: string;
  label: string;
  value: string;
  target: string;
  /** Null when a person decides: the coordinator's sign-off on the gallery. */
  pass: boolean | null;
  /**
   * In the pooled bar: `pooled` reads the numbers over every run (kind counts summed, judge means and the clarity
   * median over every shown diagram); `every-run` passes only when the criterion passes in each run on its own.
   */
  scope?: 'pooled' | 'every-run';
}

const fixed = (value: number | null, digits = 2) => (value === null ? 'n/a' : value.toFixed(digits));
const atLeast = (value: number | null, target: number) => value !== null && value >= target;

/**
 * Design §8.7's bar for one run (or one pooled summary), criterion by criterion. A criterion with nothing to measure
 * fails: a bar needs evidence. Clarity is recalibrated (2026-12): no shown diagram below 3, and the median at least 4;
 * the mean is reported for information.
 */
export function checkBar(summary: RunSummary): BarCriterion[] {
  const judgeComplete = summary.judge.judged === summary.shown && summary.shown > 0;
  return [
    {
      id: 'kind-precision',
      label: 'Kind precision',
      value: fixed(summary.kind.precision),
      target: '≥ 0.85',
      pass: summary.kind.precision >= 0.85,
    },
    {
      id: 'kind-recall',
      label: 'Kind recall',
      value: fixed(summary.kind.recall),
      target: '≥ 0.85',
      pass: summary.kind.recall >= 0.85,
    },
    {
      id: 'none-respected',
      label: '"None" scenarios get no diagram',
      value: `${summary.noneScenarios.passed} of ${summary.noneScenarios.total}`,
      target: 'all',
      pass: summary.noneScenarios.total > 0 && summary.noneScenarios.passed === summary.noneScenarios.total,
    },
    {
      id: 'shown-valid',
      label: 'Shown diagrams valid',
      value: `${summary.shownValid.passed} of ${summary.shownValid.total}`,
      target: '100%',
      pass: summary.shownValid.total > 0 && summary.shownValid.passed === summary.shownValid.total,
    },
    {
      id: 'judge-accuracy',
      label: 'Judge accuracy (mean)',
      value: fixed(summary.judge.accuracy),
      target: '≥ 4.5',
      pass: judgeComplete && atLeast(summary.judge.accuracy, 4.5),
    },
    {
      id: 'judge-wrong',
      label: 'Shown diagrams judged wrong',
      value: String(summary.judge.wrong),
      target: '0',
      pass: judgeComplete && summary.judge.wrong === 0,
    },
    {
      id: 'judge-clarity-floor',
      label: 'Judge clarity, lowest',
      value: `${summary.judge.clarityMin ?? 'n/a'}${summary.judge.clarityBelowFloor ? ` (${summary.judge.clarityBelowFloor} below ${CLARITY_FLOOR})` : ''}`,
      target: `none below ${CLARITY_FLOOR}`,
      pass: judgeComplete && summary.judge.clarityBelowFloor === 0,
    },
    {
      id: 'judge-clarity-median',
      label: 'Judge clarity, median',
      value: `${fixed(summary.judge.clarityMedian, 1)} (mean ${fixed(summary.judge.clarity)})`,
      target: '≥ 4',
      pass: judgeComplete && atLeast(summary.judge.clarityMedian, 4),
    },
    {
      id: 'judge-mental-model',
      label: 'Judge mental-model value (mean)',
      value: fixed(summary.judge.mentalModel),
      target: '≥ 4',
      pass: judgeComplete && atLeast(summary.judge.mentalModel, 4),
    },
    {
      id: 'sign-off',
      label: 'Coordinator sign-off on the light and dark gallery',
      value: 'pending',
      target: 'signed off',
      pass: null,
    },
  ];
}

/**
 * Criteria whose verdict comes from the numbers pooled over every run: kind TP, FP and FN summed, and the judge's means
 * and clarity median over every run's shown diagrams. Averages are what run-to-run noise moves, so they are pooled.
 */
export const POOLED_CRITERIA: ReadonlySet<string> = new Set([
  'kind-precision',
  'kind-recall',
  'none-respected',
  'judge-accuracy',
  'judge-clarity-median',
  'judge-mental-model',
]);

/**
 * The bar for a whole invocation. Kind precision and recall, "none" respected, the accuracy and mental-model means and
 * the clarity median are judged on `pooled`. The hard rules (shown diagrams valid, none judged wrong, no clarity below
 * the floor) must hold in every run: one violation in any run fails, and each run's value is shown.
 */
export function checkPooledBar(pooled: RunSummary, runs: readonly RunSummary[]): BarCriterion[] {
  const perRun = runs.map((summary) => checkBar(summary));
  return checkBar(pooled).map((criterion): BarCriterion => {
    if (criterion.pass === null) return criterion;
    if (POOLED_CRITERIA.has(criterion.id)) return { ...criterion, scope: 'pooled' };
    const each = perRun.map((bar) => bar.find((item) => item.id === criterion.id));
    return {
      ...criterion,
      scope: 'every-run',
      value: runs.length > 1 ? each.map((item) => item?.value ?? 'n/a').join(' · ') : criterion.value,
      target: runs.length > 1 ? `${criterion.target}, every run` : criterion.target,
      pass: each.length > 0 && each.every((item) => item?.pass === true),
    };
  });
}

/** Whether a set of criteria passes every automatic criterion (the sign-off is the person's). */
export const barPasses = (criteria: readonly BarCriterion[]) => criteria.every((criterion) => criterion.pass !== false);

/** Runs one invocation needs: the tuning is done when a single `--runs 3` invocation's pooled bar passes. */
export const DONE_RUNS = 3;

/** Whether an invocation finishes the tuning: at least DONE_RUNS runs, all of them run, and the pooled bar passes. */
export const isDone = (runs: number, pooledBar: readonly BarCriterion[], stopped = false) =>
  runs >= DONE_RUNS && !stopped && barPasses(pooledBar);

const percent = (value: Metric) =>
  value.rate === null ? 'n/a' : `${Math.round(value.rate * 100)}% (${value.passed}/${value.total})`;

/**
 * The concise stdout summary of one run, or of every run pooled. `bar` names the bar line: a run's own bar is
 * information once the pooled bar decides.
 */
export function formatSummary(
  summary: RunSummary,
  criteria: readonly BarCriterion[],
  heading = `Run ${summary.run}`,
  bar = 'Bar'
): string {
  const lines = [
    `${heading}: ${summary.scenarios} scenarios${summary.failedScenarios.length ? `, failed: ${summary.failedScenarios.join(', ')}` : ''}`,
    `  Kind choice   precision ${fixed(summary.kind.precision)}, recall ${fixed(summary.kind.recall)} (tp ${summary.kind.tp}, fp ${summary.kind.fp}, fn ${summary.kind.fn}, neutral ${summary.kind.neutral})`,
    `  "None"        scenarios ${percent(summary.noneScenarios)}, places ${percent(summary.nonePlaces)}`,
    `  Diagrams      ${summary.planned} planned, ${summary.shown} shown; drop ${percent(summary.dropRate)}, repair ${percent(summary.repairRate)}`,
    `  Checks        Mermaid parse ${percent(summary.mermaidParse)}, SVG lint ${percent(summary.svgLint)}, limits ${percent(summary.limits)}, caps ${percent(summary.caps)}`,
    ...(summary.decision.kindChosen.total
      ? [
          `  Decisions     kind chosen ${percent(summary.decision.kindChosen)}, check order ${percent(summary.decision.order)}, outcomes ${percent(summary.decision.outcomes)}`,
        ]
      : []),
    ...(summary.state.kindChosen.total
      ? [`  States        kind chosen ${percent(summary.state.kindChosen)}, states ${percent(summary.state.states)}, transitions ${percent(summary.state.transitions)}`]
      : []),
    ...(summary.types.kindChosen.total
      ? [`  Types         kind chosen ${percent(summary.types.kindChosen)}, types ${percent(summary.types.types)}, relations ${percent(summary.types.relations)}`]
      : []),
    `  Grounding     evidence in scope ${percent(summary.evidence)} (what the pipeline dropped is not reported), must-include ${percent(summary.coverage)}`,
    `  Judge         accuracy ${fixed(summary.judge.accuracy)}, clarity median ${fixed(summary.judge.clarityMedian, 1)} (mean ${fixed(summary.judge.clarity)}, lowest ${summary.judge.clarityMin ?? 'n/a'}), mental model ${fixed(summary.judge.mentalModel)}, kind ${fixed(summary.judge.kindFit)}, wrong ${summary.judge.wrong} (${summary.judge.judged} judged${summary.judge.errors ? `, ${summary.judge.errors} failed` : ''})`,
    `  Calls         ${summary.calls.total} (${summary.calls.pipeline} pipeline, ${summary.calls.judge} judge), ~${Math.round(summary.calls.approxTokens / 1000)}k tokens${summary.calls.pipelineReported === null ? '' : `; the pipeline reports ${summary.calls.pipelineReported}`}`,
    `  ${bar.padEnd(13)} ${criteria.map((criterion) => `${criterion.pass === null ? '?' : criterion.pass ? 'PASS' : 'FAIL'} ${criterion.id}${criterion.scope ? ` (${criterion.scope})` : ''}`).join(', ')}`,
  ];
  return lines.join('\n');
}

/** Builds a scenario's record from the pipeline's result, the renders and the judge's verdicts. */
export function scenarioRecord(options: {
  scenario: Scenario;
  run: number;
  result: EvalPipelineResult;
  hunks: readonly IndexedHunk[];
  renders: Map<EvalDiagram, RenderFiles>;
  judges: Map<EvalDiagram, { verdict?: JudgeVerdict; error?: string }>;
  calls: ScenarioRecord['calls'];
}): ScenarioRecord {
  const { scenario, result } = options;
  const groups = groupPlaces(scenario, result);
  const kinds = scoreKindChoice(groups);
  // A kind's labels, and how many of them the plan answered with an intent of that kind.
  const chosenOf = (kind: DiagramKind) => ({
    labels: kindLabels(scenario, kind),
    chosen: [...kinds.intents.values()].filter((choice) => choice.result === 'hit' && choice.label?.kind === kind).length,
  });
  const groupOf = new Map(groups.flatMap((group) => group.places.map((place) => [place.key, group.name] as const)));
  const diagrams: DiagramRecord[] = result.places.flatMap((place) =>
    place.diagrams.map((diagram) => {
      const intent = place.intents.find((candidate) => candidate.id === diagram.intentId);
      const choice = kinds.intents.get(intentKey(place.key, diagram.intentId));
      const render = options.renders.get(diagram) ?? {};
      const judge = options.judges.get(diagram);
      const hasSource = !!(diagram.mermaid || diagram.svgIllustration);
      return {
        placeKey: place.key,
        placeTitle: place.title,
        group: groupOf.get(place.key) ?? '',
        diagram,
        intent,
        kindResult: choice?.result ?? 'unexpected',
        label: choice?.label,
        coverage: choice?.label && hasSource ? nameCoverage(choice.label.mustInclude, diagramText(diagram)) : undefined,
        limits: hasSource ? checkLimits(diagram) : { ok: false, problems: ['no diagram returned'] },
        evidence: checkEvidence(intent, placeHunks(place, options.hunks)),
        render,
        valid: diagram.status === 'shown' && isValid(diagram, render),
        repaired: diagram.attempts.some((attempt) => attempt.stage !== 'generate'),
        ...(judge?.verdict ? { judge: judge.verdict } : {}),
        ...(judge?.error ? { judgeError: judge.error } : {}),
        ...(choice?.label?.decision && diagram.kind === 'decision' && diagram.mermaid
          ? { decision: scoreDecision(diagram.mermaid, choice.label.decision) }
          : {}),
        ...(choice?.label?.states && diagram.kind === 'state' && diagram.mermaid ? { state: scoreState(diagram.mermaid, choice.label.states) } : {}),
        ...(choice?.label?.types && diagram.kind === 'class' && diagram.mermaid ? { types: scoreClass(diagram.mermaid, choice.label.types) } : {}),
      };
    })
  );
  return {
    id: scenario.id,
    title: scenario.title,
    change: scenario.change,
    description: scenario.description,
    none: isNoneScenario(scenario),
    places: scenario.places,
    run: options.run,
    planned: result.places.map((place) => ({
      key: place.key,
      title: place.title,
      files: place.files,
      group: groupOf.get(place.key) ?? '',
      intents: place.intents,
    })),
    kinds: {
      tp: kinds.tp,
      fp: kinds.fp,
      fn: kinds.fn,
      neutral: kinds.neutral,
      missed: kinds.missed,
      noneGroups: kinds.noneGroups,
      noneRespected: kinds.noneRespected,
    },
    caps: checkCaps(result),
    decisions: chosenOf('decision'),
    states: chosenOf('state'),
    classes: chosenOf('class'),
    diagrams,
    calls: options.calls,
  };
}

/** How many diagrams a scenario labels with a kind. */
const kindLabels = (scenario: Pick<Scenario, 'places'>, kind: DiagramKind) =>
  scenario.places.reduce(
    (sum, place) => sum + (place.diagrams === 'none' ? 0 : place.diagrams.filter((diagram) => diagram.kind === kind).length),
    0
  );

/** A scenario whose pipeline run failed: every label is missed, and nothing was planned. */
export function failedScenarioRecord(
  scenario: Scenario,
  run: number,
  error: string,
  calls: ScenarioRecord['calls']
): ScenarioRecord {
  const fn = scenario.places.reduce((sum, place) => sum + (place.diagrams === 'none' ? 0 : place.diagrams.length), 0);
  return {
    id: scenario.id,
    title: scenario.title,
    change: scenario.change,
    description: scenario.description,
    none: isNoneScenario(scenario),
    places: scenario.places,
    run,
    error,
    planned: [],
    kinds: { tp: 0, fp: 0, fn, neutral: 0, missed: [], noneGroups: 0, noneRespected: 0 },
    caps: { ok: false, problems: ['the pipeline failed'] },
    decisions: { labels: kindLabels(scenario, 'decision'), chosen: 0 },
    states: { labels: kindLabels(scenario, 'state'), chosen: 0 },
    classes: { labels: kindLabels(scenario, 'class'), chosen: 0 },
    diagrams: [],
    calls,
  };
}

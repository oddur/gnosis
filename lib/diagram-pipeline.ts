import type { GenerateOptions, GenerationImage } from './provider';
import type { ModelId, PlannerOutput, Provider, TopicPlan } from './types';
import type { Effort } from './effort';
import type { IllustrationRender } from './illustration-review';
import { DIAGRAM_CRITIC_PROMPT, parseDiagramCritique, type DiagramCritique, type DiagramFinding } from './illustration-review';
import { parseModelJson } from './json-repair';
import { prioritizeDiff } from './prompt-budget';
import type { SvgIllustration } from './svg-illustration';
import { mermaidWithinLimits, outlineFlowchart, outlineMermaid, type MermaidKind } from './mermaid-diagram';
import { contextNewSideLines, decisionFallbackIssues, decisionLinkIssues, decisionWithinLimits, readDecision } from './decision-diagram';
import type { IndexedHunk } from './diff-parse';
import { buildTopicContext } from './context-builder';
import { extractDiagramIntents } from './diagram-intents';
import { evidenceInSection } from './diagram-evidence';
import {
  capDiagramIntents,
  diagramFormat,
  diagramTextAlternative,
  draftDiagram,
  mermaidKindOf,
  type DiagramEvidence,
  type DiagramIntent,
  type ExplanationDiagram,
} from './explanation-diagrams';
import { SEQUENCE_DIAGRAM_PROMPT } from './diagram-prompts/sequence';
import { ARCHITECTURE_DIAGRAM_PROMPT } from './diagram-prompts/architecture';
import { ILLUSTRATION_DIAGRAM_PROMPT } from './diagram-prompts/illustration';
import { DECISION_DIAGRAM_PROMPT } from './diagram-prompts/decision';
import { STATE_DIAGRAM_PROMPT } from './diagram-prompts/state';
import { CLASS_DIAGRAM_PROMPT } from './diagram-prompts/class';
import { diagramLabelLimits } from './diagram-prompts/shared';
import { readContextSource, type ContextSource, type DefinitionsIn } from './diagram-context-source';
import { outlineState, stateLinkIssues, stateWithinLimits } from './state-diagram';
import { classLinkIssues, classWithinLimits, outlineClass } from './class-diagram';

/**
 * The diagram pipeline (docs/diagrams.md): one dedicated model call per intent, the free checks (Mermaid's parser and
 * limits, the SVG sanitize-render-lint path, evidence in scope) with one automatic fix, then one review of the rendered
 * images with at most one repair round. A diagram still wrong after its repair gets one smaller fallback (the overview's
 * map a high-level one), checked and reviewed the same way. Fail closed: a diagram that does not pass is dropped, never
 * shown.
 * Everything model- or browser-facing is injected, so the app, the eval and the unit tests share this code.
 */

/** Where diagrams go: the overview, or a section. */
export interface DiagramPlace {
  /** "overview", or the section's slide id. */
  placeId: string;
  intents: DiagramIntent[];
  /** The code the diagram calls read: the section's hunks, whole definitions and `<affected_symbols>`. */
  context: string;
  /**
   * Whether evidence lands in the code the place shows (lib/diagram-evidence.ts). A link outside it is kept when
   * `linkable` accepts it (another file of the PR opens in Changes). Unset: every evidence is in scope.
   */
  inScope?: (evidence: DiagramEvidence) => boolean;
  linkable?: (evidence: DiagramEvidence) => boolean;
  /**
   * The definition a new-side line sits in, as a key (the explanation's outlines), for the decision diagram's order
   * check (lib/decision-diagram.ts). Unset or undefined: the file is the scope.
   */
  definitionOf?: (evidence: DiagramEvidence) => string | undefined;
  /**
   * A file's new-side definitions from the explanation's outlines (tree-sitter), for the state and class checks: the
   * functions that set a state, and where a type is defined. Unset or undefined: those checks read the code's lines.
   */
  definitionsIn?: DefinitionsIn;
}

export interface MermaidRender {
  /** Mermaid's parser errors and layout problems. Empty when it rendered cleanly. */
  issues: string[];
  /** The rendered PNGs, light first. */
  images: GenerationImage[];
  /** False when Mermaid's parser rejected the source. */
  parsed?: boolean;
}

/** What a generic renderer gets: the diagram as the reader would show it. */
export type RenderableDiagram = Pick<ExplanationDiagram, 'kind' | 'mermaid' | 'svgIllustration'>;

export interface DiagramPipelineDeps {
  /** One model call with the explanation's provider and model. */
  generate: (options: GenerateOptions) => Promise<string>;
  model: ModelId;
  effort?: Effort;
  /** Mermaid's parser plus a render to PNG (src/diagram-render.ts). */
  renderMermaid?: (source: string, kind: MermaidKind, signal?: AbortSignal) => Promise<MermaidRender>;
  /** The SVG sanitize, render and layout lint; throws with the problems (src/explainer-validation.ts). */
  renderSvg?: (illustration: SvgIllustration, signal?: AbortSignal) => Promise<IllustrationRender | undefined>;
  /**
   * One renderer for every kind, as the eval supplies it: PNGs for the reviewer, or a throw with the parse or lint
   * error. Used when `renderMermaid` or `renderSvg` is not given.
   */
  renderDiagram?: (diagram: RenderableDiagram, signal?: AbortSignal) => Promise<{ images: GenerationImage[] }>;
  /** Diagrams drawn at once. 3 by default. */
  concurrency?: number;
  /** Cancellation: every diagram stops and the run rejects. */
  signal?: AbortSignal;
  /** A soft stop (the grace after the writers ran out): diagrams in flight and not started resolve as skipped. */
  stop?: AbortSignal;
  /** The provider is paused at a usage limit: start no more diagrams. */
  paused?: () => boolean;
  /** Whether an error is a usage limit; records the pause. Stops new diagrams when true. */
  pauseFrom?: (error: unknown) => boolean;
  onStart?: (placeId: string, intent: DiagramIntent) => void;
  onResult?: (result: DiagramOutcome) => void;
  /** A diagram of this explanation is already shown (kept from an earlier attempt): no overview rescue is needed. */
  shownBefore?: boolean;
}

/** One generation, automatic fix or reviewer repair of a diagram, with its checks and the review it got. */
export interface DiagramAttempt {
  /**
   * `format`: one retry that only corrects an answer that was not valid JSON. `fallback`: the one smaller redraw after
   * a repair that stayed wrong, or the overview's high-level map when nothing else was shown. `shorten`: one more call
   * after the fix, when only labels were too long, that only shortens them.
   */
  stage: 'generate' | 'fix' | 'shorten' | 'repair' | 'format' | 'review-format' | 'review' | 'fallback';
  /** Mermaid only: Mermaid's parser accepted it. Unset when it never reached the parser. */
  mermaidParsed?: boolean;
  /** Illustration only: the sanitize, render and layout lint passed. */
  svgLintPassed?: boolean;
  /** Mermaid only: participants, messages, nodes, subgraphs and edge labels are within the limits. */
  withinLimits?: boolean;
  /** Every problem the free checks found. */
  issues: string[];
  /**
   * The candidate that was shown. With a repair that failed its checks, the reviewed candidate before it is shown, so
   * the last attempt is not always the shown one.
   */
  shown?: boolean;
  /**
   * The review of this attempt's render: ok (accepted), fix (repair asked) or reject (omit). `severity` runs beside
   * `findings`: "wrong" is false or misleading for the code, "fix" is clarity only.
   */
  review?: { verdict: 'ok' | 'fix' | 'reject'; findings: string[]; severity: ('wrong' | 'fix')[] };
}

export interface DiagramOutcome {
  placeId: string;
  intent: DiagramIntent;
  /** ready: passed and shown. dropped: failed a check or the review. skipped: not started (paused or stopped). */
  status: 'ready' | 'dropped' | 'skipped';
  diagram?: ExplanationDiagram;
  /** Why it was dropped or skipped, for Activity and the eval. */
  reason?: string;
  /** Model calls this diagram used. */
  calls: number;
  /** The automatic fix after the free checks ran. */
  fixed: boolean;
  /** After the fix, only labels were too long, and one more call shortened them (stage `shorten`). */
  shortened?: boolean;
  /** The reviewer asked for a repair. */
  repaired: boolean;
  /** A smaller fallback was drawn (at most one per diagram), shown only when it passed. */
  fallback?: boolean;
  /** Dropped because it failed its free checks or could not be rendered, not by the reviewer or the model. */
  failedChecks?: boolean;
  /**
   * Reported early: the overview map's drop, which a high-level rescue may still replace. A later `onResult` for the
   * same diagram settles it; don't save it until then.
   */
  held?: boolean;
  /** Each attempt, in order. */
  attempts: DiagramAttempt[];
}

export const DIAGRAM_CONCURRENCY = 3;

/** How long diagrams may keep drawing after the section writers finish; the rest are kept as not drawn. */
export const DIAGRAM_GRACE_MS = 3 * 60_000;

/** Characters of code a saved plan keeps for a later Draw (smaller than a live call's budget). */
export const DRAW_CONTEXT_BUDGET = 60_000;

/** Characters of code a diagram call reads. A diagram needs the shape of the code, not every neighbour. */
export const DIAGRAM_CONTEXT_BUDGET = 160_000;

/** A place's context within the budget: optional context goes first (lib/prompt-budget.ts), then the tail is cut. */
export function capDiagramContext(context: string, budget = DIAGRAM_CONTEXT_BUDGET): string {
  const kept = prioritizeDiff(context, budget);
  return kept.length <= budget
    ? kept
    : `${kept.slice(0, budget)}\n<truncated>The rest of the code was cut to fit. Draw only what the code above shows.</truncated>`;
}

/** The drawing calls' stages, each counted as its own kind of call (lib/model-usage.ts). */
type DiagramCallStage = 'generate' | 'fix' | 'shorten' | 'repair' | 'fallback' | 'format';

function promptFor(intent: DiagramIntent): string {
  if (diagramFormat(intent) === 'svg') return ILLUSTRATION_DIAGRAM_PROMPT;
  if (intent.kind === 'decision') return DECISION_DIAGRAM_PROMPT;
  if (intent.kind === 'state') return STATE_DIAGRAM_PROMPT;
  if (intent.kind === 'class') return CLASS_DIAGRAM_PROMPT;
  return intent.kind === 'sequence' ? SEQUENCE_DIAGRAM_PROMPT : ARCHITECTURE_DIAGRAM_PROMPT;
}

const intentBlock = (intent: DiagramIntent) =>
  `<diagram_intent>\n${JSON.stringify({
    kind: intent.kind,
    title: intent.title,
    question: intent.question,
    takeaway: intent.takeaway,
    focus: intent.focus,
    ...(intent.needs ? { needs: intent.needs } : {}),
    evidence: intent.evidence,
  })}\n</diagram_intent>`;

/** The diagram the model returned, as data for a fix or repair call. */
const previousBlock = (diagram: ExplanationDiagram) =>
  `<previous_diagram>\n${JSON.stringify(
    diagram.mermaid
      ? { title: diagram.title, mermaid: diagram.mermaid, links: diagram.links ?? [] }
      : { svgIllustration: diagram.svgIllustration }
  )}\n</previous_diagram>`;

const VERDICTS = { accept: 'ok', repair: 'fix', omit: 'reject' } as const;

/**
 * History note for a diagram the reviewer could not review, even after its format retry. Fail closed: it is not shown;
 * it stays in the plan as not drawn, so the reader can Draw it again.
 */
export const UNREVIEWED = 'The review was unavailable; not shown, and kept so it can be drawn again.';

class Dropped extends Error {
  /** `checks`: it failed its free checks or could not be rendered (not a review or a model omit). */
  constructor(message: string, readonly checks = false) {
    super(message);
  }
}
/** The review was unavailable: the diagram is not shown and stays drawable (status `skipped`). */
class Unreviewed extends Error {}

const skippedOutcome = (placeId: string, intent: DiagramIntent, reason: string): DiagramOutcome => ({
  placeId,
  intent,
  status: 'skipped',
  reason,
  calls: 0,
  fixed: false,
  repaired: false,
  attempts: [],
});

/**
 * Draw one diagram: generate, free checks with one fix (and one shortening call when only labels are still too long),
 * review with at most one repair, then at most one fallback.
 */
export async function drawDiagram(
  place: Pick<DiagramPlace, 'placeId' | 'context' | 'inScope' | 'linkable' | 'definitionOf' | 'definitionsIn'>,
  intent: DiagramIntent,
  deps: DiagramPipelineDeps
): Promise<DiagramOutcome> {
  const outcome: DiagramOutcome = { placeId: place.placeId, intent, status: 'dropped', calls: 0, fixed: false, repaired: false, attempts: [] };
  const { respond, review, show, fallback, base } = diagramSession(place, intent, deps, outcome);
  const fixNote = (issues: string[]) =>
    `\n\nYour previous answer failed these checks. Fix exactly these problems and keep everything else:\n${issues
      .slice(0, 12)
      .map((issue) => `- ${issue}`)
      .join('\n')}`;
  try {
    let checked = await respond('generate', base);
    if (checked.issues.length) {
      outcome.fixed = true;
      checked = await respond('fix', `${base}\n\n${checked.diagram ? previousBlock(checked.diagram) : ''}${fixNote(checked.issues)}`);
      // Only labels too long: one more call that only shortens them. Any other problem drops it as before.
      if (checked.issues.length && checked.diagram && diagramFormat(intent) === 'mermaid' && onlyLengthIssues(checked.issues)) {
        outcome.shortened = true;
        checked = await respond('shorten', `${base}\n\n${previousBlock(checked.diagram)}${shortenNote(checked.issues, intent.kind)}`);
        if (checked.issues.length)
          throw new Dropped(`Failed its checks after one fix and shortening labels once more: ${checked.issues.slice(0, 3).join('; ')}`, true);
      }
      if (checked.issues.length) throw new Dropped(`Failed its checks after one fix: ${checked.issues.slice(0, 3).join('; ')}`, true);
    }
    const first = await review(checked);
    if (first.critique.verdict === 'accept') return show(checked, first.diagram);
    if (first.critique.verdict === 'omit')
      throw new Dropped(`The reviewer rejected it: ${first.critique.findings[0]?.text ?? 'no faithful diagram'}`);
    // One repair for every finding at once.
    outcome.repaired = true;
    const repaired = await respond('repair', repairRequest(base, first.diagram, first.critique.findings, intent.kind), checked.images);
    // A repair that does not pass its checks keeps the reviewed candidate, judged by what the review found.
    if (repaired.issues.length || !repaired.diagram) {
      const wrong = wrongOf(first.critique);
      // Only clarity findings: the reviewed candidate passed its free checks, so it is shown.
      if (!wrong.length) return show(checked, first.diagram);
      return await fallback(`The repair failed its checks, and the diagram was wrong: ${wrong[0].text}`, wrong, first.diagram);
    }
    const second = await review(repaired, first.critique.findings);
    if (second.critique.verdict === 'omit')
      throw new Dropped(`The reviewer rejected the repair: ${second.critique.findings[0]?.text ?? 'no faithful diagram'}`);
    // Only what is still wrong drops a diagram; a remaining clarity finding does not.
    const wrong = wrongOf(second.critique);
    if (wrong.length) return await fallback(`Still wrong after one repair: ${wrong[0].text}`, wrong, second.diagram);
    return show(repaired, second.diagram);
  } catch (error) {
    return settle(outcome, error);
  }
}

/**
 * The free checks' length issues: a label, label line, name, message, note, condition, trigger, member or edge label
 * over its limit (lib/mermaid-diagram.ts, lib/decision-diagram.ts, lib/state-diagram.ts, lib/class-diagram.ts). The
 * checks return plain messages, so their openings are matched here, in one place; tests/diagram-pipeline.test.ts runs
 * each check on an over-long label to keep this list in step with them. Not here: "Source too long" (too much was
 * drawn, not a long label) and "State name too long" (a state is named as the code names it, so shortening can't help;
 * type names have no length check).
 */
const LENGTH_ISSUES = [
  /^Node label (?:line )?too long: /,
  /^Participant label too long: /,
  /^Message text too long: /,
  /^Note too long: /,
  /^Edge label "[^]*" \([^]*\) has (?:\d+ words|\d+ characters|a condition of \d+ characters)/,
  /^Condition "[^]*" is longer than \d+ words/,
  /^Trigger "[^]*" is longer than \d+ (?:words|characters)/,
  /^Member "[^]*" of \S+ is too long/,
  /^Relation label "[^]*" must be 1–\d+ words/,
];

export const isLengthIssue = (issue: string) => LENGTH_ISSUES.some((pattern) => pattern.test(issue));

/** Whether every issue left is a length issue, and there is at least one: then one call to shorten the labels may fix it. */
export const onlyLengthIssues = (issues: readonly string[]) => issues.length > 0 && issues.every(isLengthIssue);

/**
 * The shortening call's request: shorten only the labels the checks named, keep the code's names, change nothing else,
 * and the kind's limits again. Never cut in code: a label cut mid-name would misname the code.
 */
export function shortenNote(issues: readonly string[], kind: DiagramIntent['kind']): string {
  return `\n\nThese labels are still too long:\n${issues
    .slice(0, 12)
    .map((issue) => `- ${issue.replace(/\n/g, '<br/>')}`)
    .join('\n')}\n\nShorten only these labels so each fits its limit. Keep the names that identify code (functions, types, fields, routes, constants) and drop the other words. Change nothing else: the same nodes, edges, order, roles and links.\n\n${diagramLabelLimits(kind === 'illustration' ? 'architecture' : kind, { lineBreaks: issues.some(isLineIssue) })}`;
}

/** A per-line limit, the one a <br/> break can help. */
const isLineIssue = (issue: string) => /^(?:Node label line|Participant label) too long: /.test(issue);

/** A Dropped or Unreviewed error as the outcome's status and reason; anything else is rethrown. */
function settle(outcome: DiagramOutcome, error: unknown): DiagramOutcome {
  if (error instanceof Dropped || error instanceof Unreviewed) {
    outcome.status = error instanceof Unreviewed ? 'skipped' : 'dropped';
    outcome.reason = error.message;
    if (error instanceof Dropped && error.checks) outcome.failedChecks = true;
    else delete outcome.failedChecks;
    delete outcome.diagram;
    return outcome;
  }
  throw error;
}

const wrongOf = (critique: DiagramCritique) => critique.findings.filter((finding) => finding.severity === 'wrong');

/**
 * A sequence finding about the order of events ("out of order", "drawn after the write", "as part of the reply"): the
 * repair must move steps, not relabel them. Bare "before" or "reply" is not enough.
 */
const ORDER_FINDING =
  /\b(?:wrong order|out of order|order of (?:events|steps|messages|calls)|(?:drawn|shown|placed|happens?|occurs?|runs?|returns?|returned|replies|replied|sent|called|written|stored|emitted|fires?|fired|comes?) (?:before|after|later|earlier)|as part of (?:the|its) (?:reply|response))\b/i;

/** The repair call's content: every finding, and the order findings again, verbatim, as restructuring instructions. */
export function repairRequest(base: string, diagram: ExplanationDiagram, findings: DiagramFinding[], kind: DiagramIntent['kind']): string {
  const order = kind === 'sequence' || kind === 'decision' ? findings.filter((finding) => finding.severity === 'wrong' && ORDER_FINDING.test(finding.text)) : [];
  return `${base}\n\n${previousBlock(diagram)}\n\nA reviewer looked at the rendered diagram. Repair all of these findings and keep what works:\n${findings
    .map((finding) => `- [${finding.severity}] ${finding.text}`)
    .join('\n')}${
    order.length
      ? `\n\nThe order of events is wrong. Restructure the diagram exactly as the reviewer says: move the messages or steps to where the code does them; relabelling them is not a fix. The reviewer's words:\n${order
          .map((finding) => `> ${finding.text}`)
          .join('\n')}`
      : ''
  }`;
}

/** The overview's architecture diagram: its fallback is a high-level map. */
export const isOverviewMap = (placeId: string, intent: Pick<DiagramIntent, 'kind'>) => placeId === 'overview' && intent.kind === 'architecture';

/**
 * What the one fallback asks for: a smaller diagram without the disputed part, or the overview as a high-level map. A
 * decision diagram keeps every check (lib/decision-diagram.ts `decisionFallbackIssues` enforces it).
 */
export function fallbackRequest(findings: string[], highLevel: boolean, kind?: DiagramIntent['kind']): string {
  const disputed = findings.map((finding) => `- ${finding}`).join('\n');
  if (kind === 'decision')
    return `A reviewer found these parts of the decision diagram wrong, and one repair did not fix them:\n${disputed}\n\nRedraw it with EVERY check the code makes, in the code's order. Fix the disputed conditions or outcomes from the code. You may group adjacent checks into one diamond that says how many it stands for ("body fields valid (3 checks)?"), or draw only the first checks and end the title with "(first N checks)". Never leave out a check from the middle of the chain. If you cannot draw it faithfully, omit it.`;
  return highLevel
    ? `The full map could not be shown. Why:\n${disputed}\n\nDraw instead a HIGH-LEVEL map of this change for the overview: components, modules, files or processes, not functions or methods. 4 to 6 nodes and the few edges between them that the code shows; stack it top to bottom (flowchart TB) when a chain is longer than three nodes. Mark the changed and added parts. Leave out anything the reasons above dispute. Keep the intent's question and answer it at this level.`
    : `A reviewer found these parts of the diagram wrong, and one repair did not fix them:\n${disputed}\n\nDraw a SMALLER diagram of the same kind that shows only what the code verifiably supports. Leave the disputed steps, messages, edges or participants out entirely rather than guess at them, and do not draw anything the findings dispute. Use fewer participants, messages or nodes than the previous diagram. It must still answer part of the intent's question; if nothing faithful is left, omit it.`;
}

interface Candidate {
  diagram?: ExplanationDiagram;
  issues: string[];
  images: GenerationImage[];
  attempt: DiagramAttempt;
}

/**
 * The calls and checks one diagram shares between its first drawing, its repair and its fallback. Every model call
 * counts on `outcome.calls` and stops with the run's signal and the grace (`deps.stop`).
 */
function diagramSession(
  place: Pick<DiagramPlace, 'placeId' | 'context' | 'inScope' | 'linkable' | 'definitionOf' | 'definitionsIn'>,
  intent: DiagramIntent,
  deps: DiagramPipelineDeps,
  outcome: DiagramOutcome
) {
  const signals = [deps.signal, deps.stop].filter((s): s is AbortSignal => !!s);
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals.at(0);
  const system = promptFor(intent);
  const mermaidKind: MermaidKind = mermaidKindOf(intent.kind);
  const base = `${intentBlock(intent)}\n\n${place.context}`;
  // The lines the writer was given, read once: a decision diagram's checks must link to them (lib/decision-diagram.ts).
  let given: Map<string, Set<number>> | undefined;
  /**
   * The decision diagram's deterministic check, after out-of-scope links are dropped: every check links to a line the
   * writer read, and checks in one function are drawn in the order of their lines. Fail closed: its issues go to the
   * one fix like any free check's, and a diagram that still fails is dropped, never shown.
   */
  const decisionIssues = (diagram: ExplanationDiagram): string[] => {
    if (intent.kind !== 'decision' || !diagram.mermaid) return [];
    given ??= contextNewSideLines(place.context);
    const { decision } = readDecision(outlineFlowchart(diagram.mermaid));
    return decisionLinkIssues(decision, diagram.links ?? [], { lines: given, definitionOf: place.definitionOf });
  };
  // The code the writer was given, with its text, read once: state and class diagrams are checked against it.
  let source: ContextSource | undefined;
  /**
   * The state and class diagrams' deterministic checks, after out-of-scope links are dropped (lib/state-diagram.ts,
   * lib/class-diagram.ts): every state, transition, type and relation links to a line the writer read that shows it,
   * and every name drawn is in that code. Fail closed, like the decision check: the issues go to the one fix, and a
   * diagram that still fails is dropped with the reason.
   */
  const lifecycleIssues = (diagram: ExplanationDiagram): string[] => {
    if ((intent.kind !== 'state' && intent.kind !== 'class') || !diagram.mermaid) return [];
    source ??= readContextSource(place.context);
    const context = { source, definitionsIn: place.definitionsIn };
    return intent.kind === 'state'
      ? stateLinkIssues(outlineState(diagram.mermaid), diagram.links ?? [], context)
      : classLinkIssues(outlineClass(diagram.mermaid), diagram.links ?? [], context);
  };
  const call = async (stage: DiagramCallStage, content: string, images?: GenerationImage[]) => {
    signal?.throwIfAborted();
    outcome.calls++;
    return deps.generate({ usageKind: `diagram-${stage}`, content, systemPrompt: system, model: deps.model, effort: deps.effort, thinking: true, isolated: true, signal, ...(images ? { images } : {}) });
  };
  /** The model's answer as a diagram, or the reason it can't be one. */
  const read = (response: string): { diagram?: ExplanationDiagram; issues: string[]; parseError?: string } => {
    let value: unknown;
    try {
      value = parseModelJson(response);
    } catch (error) {
      const parseError = error instanceof Error ? error.message.slice(0, 300) : 'invalid JSON';
      return { issues: ['The answer was not valid JSON. Return only the JSON object.'], parseError };
    }
    if (value && typeof value === 'object' && 'omit' in value && typeof value.omit === 'string')
      throw new Dropped(`The model omitted it: ${value.omit.slice(0, 200)}`);
    return draftDiagram(intent, value);
  };
  /** Evidence out of scope is dropped, not an error: the diagram stays without that link. */
  const scoped = (diagram: ExplanationDiagram): ExplanationDiagram => {
    const links = diagram.links?.filter((link) => !place.inScope || place.inScope(link) || !!place.linkable?.(link));
    let svg = diagram.svgIllustration;
    const inScope = place.inScope;
    if (svg && inScope) {
      const keep = (e: DiagramEvidence | undefined) => !e || inScope(e);
      svg = {
        ...svg,
        scenarios: svg.scenarios.map((s) => ({
          ...s,
          frames: s.frames.map((f) => {
            if (keep(f.evidence)) return f;
            const copy = { ...f };
            delete copy.evidence;
            return copy;
          }),
        })),
        ...(svg.exploration
          ? {
              exploration: {
                ...svg.exploration,
                entities: svg.exploration.entities.map((e) => (keep(e.evidence) ? e : { ...e, evidence: undefined })),
                relationships: svg.exploration.relationships.map((r) => (keep(r.evidence) ? r : { ...r, evidence: undefined })),
              },
            }
          : {}),
      };
    }
    const result: ExplanationDiagram = { ...diagram, ...(svg ? { svgIllustration: svg } : {}) };
    if (links?.length) result.links = links;
    else delete result.links;
    return result;
  };
  /** Renders through whichever renderer was given. Mermaid's parse error or the SVG lint comes back as issues. */
  const render = async (diagram: ExplanationDiagram, attempt: DiagramAttempt): Promise<{ issues: string[]; images: GenerationImage[] }> => {
    const mermaid = !!diagram.mermaid;
    try {
      if (diagram.mermaid && deps.renderMermaid) {
        const rendered = await deps.renderMermaid(diagram.mermaid, mermaidKind, signal);
        attempt.mermaidParsed = rendered.parsed ?? !rendered.issues.some((issue) => /parse/i.test(issue));
        return rendered;
      }
      if (!mermaid && deps.renderSvg && diagram.svgIllustration) {
        const rendered = await deps.renderSvg(diagram.svgIllustration, signal);
        attempt.svgLintPassed = true;
        return { issues: [], images: rendered?.images ?? [] };
      }
      if (deps.renderDiagram) {
        const rendered = await deps.renderDiagram({ kind: diagram.kind, mermaid: diagram.mermaid, svgIllustration: diagram.svgIllustration }, signal);
        if (mermaid) attempt.mermaidParsed = true;
        else attempt.svgLintPassed = true;
        return { issues: [], images: rendered.images };
      }
      return { issues: ['No renderer is available to check this diagram.'], images: [] };
    } catch (error) {
      signal?.throwIfAborted();
      if (mermaid) attempt.mermaidParsed = false;
      else attempt.svgLintPassed = false;
      const message = error instanceof Error ? error.message : String(error);
      return { issues: [mermaid && !/mermaid/i.test(message) ? `Mermaid could not parse or render it: ${message}` : message], images: [] };
    }
  };
  /** The free checks: shape and limits, then Mermaid's parser or the SVG lint, rendering the images the review reads. */
  const check = async (stage: DiagramAttempt['stage'], draft: { diagram?: ExplanationDiagram; issues: string[] }): Promise<Candidate> => {
    const attempt: DiagramAttempt = { stage, issues: [] };
    outcome.attempts.push(attempt);
    if (!draft.diagram) {
      attempt.issues = draft.issues;
      return { issues: draft.issues, images: [], attempt };
    }
    const diagram = scoped(draft.diagram);
    if (diagram.mermaid)
      attempt.withinLimits =
        intent.kind === 'decision'
          ? decisionWithinLimits(outlineFlowchart(diagram.mermaid))
          : intent.kind === 'state'
            ? stateWithinLimits(outlineState(diagram.mermaid))
            : intent.kind === 'class'
              ? classWithinLimits(outlineClass(diagram.mermaid))
              : mermaidWithinLimits(outlineMermaid(diagram.mermaid, mermaidKind));
    const rendered = await render(diagram, attempt);
    attempt.issues = [...new Set([...draft.issues, ...decisionIssues(diagram), ...lifecycleIssues(diagram), ...rendered.issues])];
    return { diagram, issues: attempt.issues, images: rendered.images, attempt };
  };
  /**
   * One model answer, checked. An answer that is not valid JSON gets one format-only retry (stage `format`): the
   * parse error and the answer itself, asking for the corrected JSON and no other change.
   */
  const respond = async (stage: Exclude<DiagramCallStage, 'format'>, content: string, images?: GenerationImage[]) => {
    const raw = await call(stage, content, images);
    const draft = read(raw);
    if (!draft.parseError) return check(stage, draft);
    outcome.attempts.push({ stage, issues: draft.issues });
    const corrected = read(
      await call(
        'format',
        `<previous_answer>\n${raw.slice(0, 60_000)}\n</previous_answer>\n\nThat answer was not valid JSON (${draft.parseError}). Return only the corrected JSON object, with no other change.`
      )
    );
    return check('format', corrected);
  };
  const review = async (candidate: Candidate, previous?: DiagramFinding[]) => {
    const diagram = candidate.diagram;
    if (!diagram || !candidate.images.length) throw new Dropped('It could not be rendered for review.', true);
    const ask = (content: string, images?: GenerationImage[]) => {
      outcome.calls++;
      return deps.generate({
        usageKind: 'diagram-review',
        content,
        systemPrompt: DIAGRAM_CRITIC_PROMPT,
        model: deps.model,
        effort: deps.effort,
        thinking: true,
        isolated: true,
        signal,
        ...(images ? { images } : {}),
      });
    };
    const parse = (raw: string): { critique?: DiagramCritique; error?: string } => {
      try {
        return { critique: parseDiagramCritique(raw) };
      } catch (error) {
        return { error: error instanceof Error ? error.message.slice(0, 300) : 'invalid review' };
      }
    };
    let critique: DiagramCritique | undefined;
    try {
      const raw = await ask(
        JSON.stringify({
          intent: { kind: intent.kind, question: intent.question, takeaway: intent.takeaway, focus: intent.focus, needs: intent.needs ?? [] },
          diagram: diagram.mermaid ? { title: diagram.title, mermaid: diagram.mermaid } : { svgIllustration: diagram.svgIllustration },
          outline: diagramTextAlternative(diagram),
          code: place.context,
          ...(previous ? { previous_findings: previous } : {}),
        }),
        candidate.images
      );
      let parsed = parse(raw);
      if (!parsed.critique) {
        // The reviewer's reply gets the same one format-only retry as a drawing (stage `review-format`).
        const format: DiagramAttempt = { stage: 'review-format', issues: [`The review was not valid JSON: ${parsed.error ?? ''}`] };
        outcome.attempts.push(format);
        parsed = parse(
          await ask(
            `<previous_answer>\n${raw.slice(0, 60_000)}\n</previous_answer>\n\nThat review was not valid JSON (${parsed.error ?? 'not the expected shape'}). Return only the corrected JSON object, with no other change.`
          )
        );
      }
      critique = parsed.critique;
    } catch (error) {
      signal?.throwIfAborted();
      if (deps.pauseFrom?.(error)) throw error;
      outcome.attempts.push({ stage: 'review', issues: [`The review call failed: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`] });
    }
    if (!critique) {
      outcome.attempts.push({ stage: 'review', issues: [UNREVIEWED] });
      throw new Unreviewed(UNREVIEWED);
    }
    candidate.attempt.review = {
      verdict: VERDICTS[critique.verdict],
      findings: critique.findings.map((finding) => finding.text),
      severity: critique.findings.map((finding) => finding.severity),
    };
    return { diagram, critique };
  };
  /**
   * Fail closed: only a candidate that passed every free check is shown (no issues, parsed or linted, within limits;
   * evidence out of scope was already removed by `scoped`), whatever the reviewer said.
   */
  const show = (candidate: Candidate, diagram: ExplanationDiagram) => {
    const { attempt } = candidate;
    if (
      candidate.issues.length ||
      attempt.withinLimits === false ||
      attempt.mermaidParsed === false ||
      attempt.svgLintPassed === false ||
      (diagram.mermaid ? attempt.mermaidParsed !== true : attempt.svgLintPassed !== true)
    )
      throw new Dropped(`It failed its free checks: ${candidate.issues.slice(0, 3).join('; ') || 'not parsed, linted or within limits'}`, true);
    attempt.shown = true;
    outcome.status = 'ready';
    delete outcome.failedChecks;
    delete outcome.reason;
    outcome.diagram = diagram;
    return outcome;
  };
  /**
   * The one fallback (stage `fallback`): a smaller drawing without the disputed part, or for the overview's map a
   * high-level one, then the free checks (no fix) and one review. Shown only when it passes them and the review finds
   * nothing wrong; otherwise the diagram is dropped with `reason`. Never twice for one diagram, and not at a pause.
   */
  const fallback = async (reason: string, disputed: (DiagramFinding | string)[], previous?: ExplanationDiagram): Promise<DiagramOutcome> => {
    if (outcome.fallback || deps.paused?.()) throw new Dropped(reason);
    outcome.fallback = true;
    const why = disputed.map((item) => (typeof item === 'string' ? item : item.text));
    const highLevel = isOverviewMap(place.placeId, intent);
    let failure: string;
    try {
      const checked = await respond('fallback', `${base}\n\n${previous ? `${previousBlock(previous)}\n\n` : ''}${fallbackRequest(why, highLevel, intent.kind)}`);
      // A decision fallback never drops a check silently: it keeps every one, groups them, or says the chain is cut.
      const dropsChecks = intent.kind === 'decision' && previous && checked.diagram ? decisionFallbackIssues(previous, checked.diagram) : [];
      if (checked.issues.length || !checked.diagram) failure = `it failed its checks: ${checked.issues.slice(0, 2).join('; ') || 'no diagram'}`;
      else if (dropsChecks.length) failure = dropsChecks[0];
      else {
        const verdict = await review(checked);
        const wrong = wrongOf(verdict.critique);
        if (verdict.critique.verdict === 'omit') failure = `the reviewer rejected it: ${verdict.critique.findings[0]?.text ?? 'no faithful diagram'}`;
        else if (wrong.length) failure = `it was still wrong: ${wrong[0].text}`;
        // Accepted, or only clarity findings: shown when its free checks passed.
        else return show(checked, verdict.diagram);
      }
    } catch (error) {
      // Cancellation and a usage pause end the run as before; anything else leaves the diagram dropped for `reason`.
      if (deps.signal?.aborted || (!(error instanceof Dropped || error instanceof Unreviewed) && deps.pauseFrom?.(error))) throw error;
      failure =
        error instanceof Unreviewed
          ? 'its review was unavailable'
          : deps.stop?.aborted
            ? 'the time for diagrams ran out'
            : error instanceof Error
              ? error.message.slice(0, 300)
              : String(error);
    }
    throw new Dropped(`${reason} ${highLevel ? 'A high-level map' : 'A smaller fallback'} was not shown: ${failure}`);
  };
  return { respond, review, show, fallback, base };
}

/**
 * The overview guarantee: when nothing of the explanation was shown and its overview map was dropped without a
 * fallback (it failed its free checks, say), one high-level map is drawn and reviewed in its place.
 */
async function rescueOverviewMap(place: DiagramPlace, dropped: DiagramOutcome, deps: DiagramPipelineDeps): Promise<DiagramOutcome> {
  const outcome: DiagramOutcome = { ...dropped, attempts: [...dropped.attempts] };
  // The high-level map is a new drawing: the dropped map's shortening is not its own.
  delete outcome.shortened;
  const reason = dropped.reason ?? 'It did not pass its checks.';
  try {
    return await diagramSession(place, dropped.intent, deps, outcome).fallback(reason, [reason]);
  } catch (error) {
    return settle(outcome, error);
  }
}

/**
 * Draw every place's intents, a few at a time. Results stream through `onResult` as each finishes. Cancellation
 * rejects; a usage pause stops new diagrams (the rest are skipped); any other failure drops only that diagram. A
 * dropped overview map that failed its free checks is reported at once; when no diagram was shown, it is redrawn once
 * as a high-level map afterwards (`rescueOverviewMap`), reported again with `onStart` and `onResult`.
 */
export async function drawDiagrams(places: DiagramPlace[], deps: DiagramPipelineDeps): Promise<DiagramOutcome[]> {
  const queue = places.flatMap((place) => place.intents.map((intent) => ({ place, intent })));
  const results: DiagramOutcome[] = new Array<DiagramOutcome>(queue.length);
  let cursor = 0;
  let stopped = false;
  const held: { index: number; place: DiagramPlace }[] = [];
  const PAUSED = 'The provider is paused at its usage limit.';
  const LATE = 'Not finished in time; it can be drawn from the explanation.';
  const worker = async () => {
    while (cursor < queue.length) {
      const index = cursor++;
      deps.signal?.throwIfAborted();
      const { place, intent } = queue[index];
      if (deps.stop?.aborted) {
        results[index] = skippedOutcome(place.placeId, intent, LATE);
        deps.onResult?.(results[index]);
        continue;
      }
      if (stopped || deps.paused?.()) {
        stopped = true;
        results[index] = skippedOutcome(place.placeId, intent, PAUSED);
        deps.onResult?.(results[index]);
        continue;
      }
      deps.onStart?.(place.placeId, intent);
      try {
        results[index] = await drawDiagram(place, intent, deps);
        // An overview map that failed its checks is reported now; if nothing else is shown, it is redrawn as a map later.
        const outcome = results[index];
        if (outcome.status === 'dropped' && outcome.failedChecks && !outcome.fallback && isOverviewMap(place.placeId, intent) && !deps.shownBefore) {
          held.push({ index, place });
          results[index] = { ...outcome, held: true };
        }
      } catch (error) {
        deps.signal?.throwIfAborted();
        if (deps.stop?.aborted) results[index] = skippedOutcome(place.placeId, intent, LATE);
        else if (deps.pauseFrom?.(error)) {
          stopped = true;
          results[index] = skippedOutcome(place.placeId, intent, PAUSED);
        } else
          results[index] = {
            ...skippedOutcome(place.placeId, intent, error instanceof Error ? error.message : String(error)),
            status: 'dropped',
          };
      }
      deps.onResult?.(results[index]);
    }
  };
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(Math.max(1, deps.concurrency ?? DIAGRAM_CONCURRENCY), queue.length) }, worker)
  );
  deps.signal?.throwIfAborted();
  const failure = settled.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  // The overview rescue: only when no diagram was shown. It starts again and its result replaces the reported drop.
  // Every held drop gets a final `onResult`: kept (something was shown, or the grace ran out), not drawn (a pause, so
  // it keeps a Draw button), or the rescue's result.
  const unheld = (previous: DiagramOutcome): DiagramOutcome => {
    const outcome = { ...previous };
    delete outcome.held;
    return outcome;
  };
  const notDrawn = (previous: DiagramOutcome): DiagramOutcome => {
    const outcome: DiagramOutcome = { ...unheld(previous), status: 'skipped', reason: PAUSED };
    delete outcome.failedChecks;
    delete outcome.diagram;
    return outcome;
  };
  for (const { index, place } of held) {
    const shown = results.some((result) => result.status === 'ready');
    if (shown || deps.stop?.aborted) results[index] = unheld(results[index]);
    else if (stopped || deps.paused?.()) {
      stopped = true;
      results[index] = notDrawn(results[index]);
    } else {
      deps.onStart?.(place.placeId, results[index].intent);
      try {
        results[index] = await rescueOverviewMap(place, unheld(results[index]), deps);
      } catch (error) {
        deps.signal?.throwIfAborted();
        // A pause leaves it not drawn; the grace keeps the drop and its first reason.
        if (deps.pauseFrom?.(error)) {
          stopped = true;
          results[index] = notDrawn(results[index]);
        } else results[index] = unheld(results[index]);
      }
    }
    deps.onResult?.(results[index]);
  }
  return results;
}

/** The plan's intents by place, with the explanation-wide caps applied. Sections are in the planner's order. */
export function plannedDiagramPlaces(
  plan: Pick<PlannerOutput, 'overviewDiagrams' | 'topics'>
): { placeId: string; title: string; topic?: TopicPlan; diagrams: DiagramIntent[] }[] {
  const topics = [...plan.topics].sort((a, b) => a.order - b.order);
  return capDiagramIntents([
    { placeId: 'overview', title: 'Change overview', diagrams: plan.overviewDiagrams ?? [] },
    ...topics.map((topic, index) => ({ placeId: `slide-${index + 1}`, title: topic.title, topic, diagrams: topic.diagrams ?? [] })),
  ]);
}

// ── The eval's hook (docs/diagrams.md) ────────────────────────────────────────────────────────────────────────────

export interface ExplanationDiagramsInput {
  title: string;
  description: string;
  /** The PR's hunks, as src/main.ts indexes them (lib/diff-parse.ts `buildIndexedHunks`). */
  hunks: IndexedHunk[];
  /** The planner's inputs, as the app builds them (lib/context-builder.ts `buildPlannerContext`, the hunk index). */
  hunkIndex: string;
  plannerContext: string;
  provider: Provider;
  model: ModelId;
  effort?: Effort;
  /** Every file's contents, when the caller has them: whole definitions join the diagram calls' context. */
  fileContents?: Record<string, string>;
  headFileContents?: Record<string, string>;
}

export interface ExplanationDiagramsDeps {
  /** Every model call: the planner, each diagram, each fix, review and repair. */
  generate: (options: GenerateOptions) => Promise<string>;
  /** PNGs for the reviewer, or a throw with Mermaid's parse error or the SVG lint's issues. */
  renderDiagram: (diagram: RenderableDiagram, signal?: AbortSignal) => Promise<{ images: GenerationImage[] }>;
  signal?: AbortSignal;
  /** Progress, as plain objects: `{ type: 'plan' | 'start' | 'result', … }`. */
  onEvent?: (event: Record<string, unknown>) => void;
  /** Diagrams drawn at once; 3 by default, as the app. */
  concurrency?: number;
}

export interface ExplanationDiagramsOutput {
  overview: { intents: DiagramIntent[]; diagrams: ExplanationDiagram[] };
  sections: { id: string; title: string; files: string[]; intents: DiagramIntent[]; diagrams: ExplanationDiagram[] }[];
  /** Every attempt of every diagram, in order. */
  history: (DiagramAttempt & { diagramId: string })[];
  /** Diagrams that were not shown, and why. */
  dropped: { diagramId: string; reason: string }[];
  /** The planner's output, for inspection. */
  plan: PlannerOutput;
  /** Model calls the diagrams used, besides the planner's. */
  calls: number;
}

/**
 * Plan, then draw, check and review every diagram exactly as the app does (src/main.ts), with every model call going
 * through `deps.generate` and every render through `deps.renderDiagram`. The eval imports this.
 */
export async function generateExplanationDiagrams(
  input: ExplanationDiagramsInput,
  deps: ExplanationDiagramsDeps
): Promise<ExplanationDiagramsOutput> {
  const { planReview } = await import('./agent');
  const plan = await planReview(input.hunkIndex, input.plannerContext, input.provider, input.model, undefined, false, deps.signal, {
    effort: input.effort,
    generate: deps.generate,
  });
  const hunkMap = new Map(input.hunks.map((hunk) => [hunk.id, hunk]));
  // The intent call, as the app makes it once the plan exists (lib/diagram-intents.ts).
  const ordered = [...plan.topics].sort((a, b) => a.order - b.order);
  const intents = await extractDiagramIntents(
    {
      plan,
      plannerContext: input.plannerContext,
      hunkIndex: input.hunkIndex,
      files: ordered.map((topic) => [...new Set(topic.hunkIds.flatMap((id) => hunkMap.get(id)?.filePath ?? []))]),
    },
    { generate: deps.generate, model: input.model, effort: input.effort, signal: deps.signal }
  );
  plan.overviewDiagrams = intents.overview;
  ordered.forEach((topic, index) => (topic.diagrams = intents.sections[index] ?? []));
  deps.onEvent?.({ type: 'plan', overview: intents.overview.length, topics: plan.topics.length, ...(intents.error ? { intentsError: intents.error } : {}) });
  const prFiles = new Set(input.hunks.map((hunk) => hunk.filePath));
  const topics = [...plan.topics].sort((a, b) => a.order - b.order);
  // As the reader's hunks (DiffHunk): the evidence check reads their headers and lines only.
  const hunksOf = (ids: readonly string[]) =>
    [...new Set(ids)].flatMap((id) => {
      const hunk = hunkMap.get(id);
      return hunk ? [{ ...hunk, renderedHtml: '' }] : [];
    });
  const places = plannedDiagramPlaces(plan);
  const context = (topic: TopicPlan, diagrams: DiagramIntent[]) =>
    capDiagramContext(
      buildTopicContext(topic, hunkMap, input.fileContents ?? {}, input.headFileContents ?? {}, {}, input.title, input.description, plan.storyArc, topics, undefined, [], new Map(), undefined, undefined, [], undefined, [], diagrams.map((d) => ({ kind: d.kind, title: d.title, takeaway: d.takeaway })))
    );
  const overviewTopic: TopicPlan = {
    title: 'Change overview',
    slideType: 'feature',
    importance: 'important',
    hunkIds: topics.flatMap((topic) => topic.hunkIds),
    dependsOn: [],
    order: 0,
    narrativeBrief: plan.summary,
  };
  const drawPlaces: DiagramPlace[] = places.map((place) => {
    const topic = place.topic ?? overviewTopic;
    const hunks = hunksOf(topic.hunkIds);
    return {
      placeId: place.placeId,
      intents: place.diagrams,
      context: context(topic, place.diagrams),
      inScope: (evidence) => evidenceInSection(evidence, hunks),
      linkable: (evidence) => prFiles.has(evidence.filePath),
    };
  });
  const outcomes = await drawDiagrams(drawPlaces, {
    generate: deps.generate,
    model: input.model,
    effort: input.effort,
    renderDiagram: deps.renderDiagram,
    signal: deps.signal,
    concurrency: deps.concurrency,
    onStart: (placeId, intent) => deps.onEvent?.({ type: 'start', placeId, diagramId: intent.id, kind: intent.kind }),
    onResult: (outcome) =>
      deps.onEvent?.({
        type: 'result',
        placeId: outcome.placeId,
        diagramId: outcome.intent.id,
        status: outcome.status,
        reason: outcome.reason,
        calls: outcome.calls,
        ...(outcome.shortened ? { shortened: true } : {}),
      }),
  });
  const shown = (placeId: string) =>
    outcomes.flatMap((o) => (o.placeId === placeId && o.status === 'ready' && o.diagram ? [o.diagram] : []));
  return {
    overview: { intents: places[0].diagrams, diagrams: shown('overview') },
    sections: places.slice(1).map((place) => ({
      id: place.placeId,
      title: place.title,
      files: [...new Set(hunksOf(place.topic?.hunkIds ?? []).map((hunk) => hunk.filePath))],
      intents: place.diagrams,
      diagrams: shown(place.placeId),
    })),
    history: outcomes.flatMap((o) => o.attempts.map((attempt) => ({ diagramId: o.intent.id, ...attempt }))),
    dropped: outcomes.filter((o) => o.status !== 'ready').map((o) => ({ diagramId: o.intent.id, reason: o.reason ?? o.status })),
    plan,
    calls: outcomes.reduce((sum, o) => sum + o.calls, 0),
  };
}

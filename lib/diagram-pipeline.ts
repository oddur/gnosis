import type { GenerateOptions, GenerationImage } from './provider';
import type { ModelId, PlannerOutput, TopicPlan } from './types';
import type { Effort } from './effort';
import type { IllustrationRender } from './illustration-review';
import { critiqueDiagram } from './illustration-review';
import { parseModelJson } from './json-repair';
import type { SvgIllustration } from './svg-illustration';
import type { MermaidKind } from './mermaid-diagram';
import {
  capDiagramIntents,
  diagramFormat,
  diagramTextAlternative,
  draftDiagram,
  type DiagramEvidence,
  type DiagramIntent,
  type ExplanationDiagram,
} from './explanation-diagrams';
import { SEQUENCE_DIAGRAM_PROMPT } from './diagram-prompts/sequence';
import { ARCHITECTURE_DIAGRAM_PROMPT } from './diagram-prompts/architecture';
import { ILLUSTRATION_DIAGRAM_PROMPT } from './diagram-prompts/illustration';

/**
 * The diagram pipeline (docs/diagrams.md): one dedicated model call per intent, the free checks (Mermaid's parser and
 * limits, the SVG sanitize-render-lint path, evidence in scope) with one automatic fix, then one review of the rendered
 * images with at most one repair round. Fail closed: a diagram that does not pass is dropped, never shown.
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
}

export interface MermaidRender {
  /** Mermaid's parser errors and layout problems. Empty when it rendered cleanly. */
  issues: string[];
  /** The rendered PNGs, light first. */
  images: GenerationImage[];
}

export interface DiagramPipelineDeps {
  /** One model call with the explanation's provider and model. */
  generate: (options: GenerateOptions) => Promise<string>;
  model: ModelId;
  effort?: Effort;
  /** Mermaid's parser plus a render to PNG (src/diagram-render.ts). */
  renderMermaid?: (source: string, kind: MermaidKind, signal?: AbortSignal) => Promise<MermaidRender>;
  /** The SVG sanitize, render and layout lint; throws with the problems (src/explainer-validation.ts). */
  renderSvg?: (illustration: SvgIllustration, signal?: AbortSignal) => Promise<IllustrationRender | undefined>;
  /** Diagrams drawn at once. 3 by default. */
  concurrency?: number;
  signal?: AbortSignal;
  /** The provider is paused at a usage limit: start no more diagrams. */
  paused?: () => boolean;
  /** Whether an error is a usage limit; records the pause. Stops new diagrams when true. */
  pauseFrom?: (error: unknown) => boolean;
  onStart?: (placeId: string, intent: DiagramIntent) => void;
  onResult?: (result: DiagramOutcome) => void;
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
  /** The reviewer asked for a repair. */
  repaired: boolean;
  /** Each review's verdict, in order. */
  verdicts: ('accept' | 'repair' | 'omit')[];
}

export const DIAGRAM_CONCURRENCY = 3;

function promptFor(intent: DiagramIntent): string {
  if (diagramFormat(intent) === 'svg') return ILLUSTRATION_DIAGRAM_PROMPT;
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

class Dropped extends Error {}

/** Draw one diagram: generate, free checks with one fix, review with at most one repair. */
export async function drawDiagram(
  place: Pick<DiagramPlace, 'placeId' | 'context' | 'inScope' | 'linkable'>,
  intent: DiagramIntent,
  deps: DiagramPipelineDeps
): Promise<DiagramOutcome> {
  const outcome: DiagramOutcome = { placeId: place.placeId, intent, status: 'dropped', calls: 0, fixed: false, repaired: false, verdicts: [] };
  const signal = deps.signal;
  const system = promptFor(intent);
  const base = `${intentBlock(intent)}\n\n${place.context}`;
  const call = async (content: string, systemPrompt = system, images?: GenerationImage[]) => {
    signal?.throwIfAborted();
    outcome.calls++;
    return deps.generate({ content, systemPrompt, model: deps.model, effort: deps.effort, thinking: true, isolated: true, signal, ...(images ? { images } : {}) });
  };
  /** The model's answer as a diagram, or the reason it can't be one. */
  const read = (response: string): { diagram?: ExplanationDiagram; issues: string[] } => {
    let value: unknown;
    try {
      value = parseModelJson(response);
    } catch {
      return { issues: ['The answer was not valid JSON. Return only the JSON object.'] };
    }
    if (value && typeof value === 'object' && 'omit' in value && typeof value.omit === 'string')
      throw new Dropped(`The model omitted it: ${value.omit.slice(0, 200)}`);
    return draftDiagram(intent, value);
  };
  /** Evidence out of scope is dropped, not an error: the diagram stays without that link. */
  const scoped = (diagram: ExplanationDiagram): ExplanationDiagram => {
    const links = diagram.links?.filter((link) => !place.inScope || place.inScope(link) || !!place.linkable?.(link));
    let svg = diagram.svgIllustration;
    if (svg && place.inScope) {
      const keep = (e: DiagramEvidence | undefined) => !e || place.inScope!(e);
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
  /** The free checks: shape and limits, then Mermaid's parser or the SVG lint, rendering the images the review reads. */
  const check = async (draft: { diagram?: ExplanationDiagram; issues: string[] }): Promise<{ diagram?: ExplanationDiagram; issues: string[]; images: GenerationImage[] }> => {
    if (!draft.diagram) return { issues: draft.issues, images: [] };
    const diagram = scoped(draft.diagram);
    if (diagram.mermaid) {
      if (!deps.renderMermaid) return { diagram, issues: [...draft.issues, 'No Mermaid renderer is available to check this diagram.'], images: [] };
      const kind: MermaidKind = intent.kind === 'sequence' ? 'sequence' : 'architecture';
      const rendered = await deps.renderMermaid(diagram.mermaid, kind, signal);
      return { diagram, issues: [...draft.issues, ...rendered.issues], images: rendered.images };
    }
    if (!deps.renderSvg || !diagram.svgIllustration)
      return { diagram, issues: [...draft.issues, 'No SVG renderer is available to check this illustration.'], images: [] };
    try {
      const rendered = await deps.renderSvg(diagram.svgIllustration, signal);
      return { diagram, issues: draft.issues, images: rendered?.images ?? [] };
    } catch (error) {
      signal?.throwIfAborted();
      return { diagram, issues: [...draft.issues, error instanceof Error ? error.message : String(error)], images: [] };
    }
  };
  const fixNote = (issues: string[]) =>
    `\n\nYour previous answer failed these checks. Fix exactly these problems and keep everything else:\n${issues
      .slice(0, 12)
      .map((issue) => `- ${issue}`)
      .join('\n')}`;
  try {
    let checked = await check(read(await call(base)));
    if (checked.issues.length) {
      outcome.fixed = true;
      checked = await check(read(await call(`${base}\n\n${checked.diagram ? previousBlock(checked.diagram) : ''}${fixNote(checked.issues)}`)));
      if (checked.issues.length) throw new Dropped(`Failed its checks after one fix: ${checked.issues.slice(0, 3).join('; ')}`);
    }
    for (let round = 0; ; round++) {
      const diagram = checked.diagram!;
      if (!checked.images.length) throw new Dropped('It could not be rendered for review.');
      outcome.calls++;
      const critique = await critiqueDiagram({
        content: JSON.stringify({
          intent: { kind: intent.kind, question: intent.question, takeaway: intent.takeaway, focus: intent.focus, needs: intent.needs ?? [] },
          diagram: diagram.mermaid ? { title: diagram.title, mermaid: diagram.mermaid } : { svgIllustration: diagram.svgIllustration },
          outline: diagramTextAlternative(diagram),
          code: place.context,
        }),
        images: checked.images,
        model: deps.model,
        effort: deps.effort,
        generate: deps.generate,
        signal,
      }).catch((error: unknown) => {
        signal?.throwIfAborted();
        if (deps.pauseFrom?.(error)) throw error;
        throw new Dropped(`The review was unavailable: ${error instanceof Error ? error.message : String(error)}`);
      });
      outcome.verdicts.push(critique.verdict);
      if (critique.verdict === 'accept') {
        outcome.status = 'ready';
        outcome.diagram = diagram;
        return outcome;
      }
      if (critique.verdict === 'omit') throw new Dropped(`The reviewer rejected it: ${critique.findings[0] ?? 'no faithful diagram'}`);
      if (round > 0) throw new Dropped(`The reviewer still found problems after one repair: ${critique.findings[0] ?? ''}`);
      outcome.repaired = true;
      const repair = `${base}\n\n${previousBlock(diagram)}\n\nA reviewer looked at the rendered diagram. Repair exactly these findings and keep what works:\n${critique.findings
        .map((finding) => `- ${finding}`)
        .join('\n')}`;
      checked = await check(read(await call(repair, system, checked.images)));
      if (checked.issues.length) throw new Dropped(`The repair failed its checks: ${checked.issues.slice(0, 3).join('; ')}`);
    }
  } catch (error) {
    if (error instanceof Dropped) {
      outcome.status = 'dropped';
      outcome.reason = error.message;
      delete outcome.diagram;
      return outcome;
    }
    throw error;
  }
}

/**
 * Draw every place's intents, a few at a time. Results stream through `onResult` as each finishes. Cancellation
 * rejects; a usage pause stops new diagrams (the rest are skipped); any other failure drops only that diagram.
 */
export async function drawDiagrams(places: DiagramPlace[], deps: DiagramPipelineDeps): Promise<DiagramOutcome[]> {
  const queue = places.flatMap((place) => place.intents.map((intent) => ({ place, intent })));
  const results: DiagramOutcome[] = new Array<DiagramOutcome>(queue.length);
  let cursor = 0;
  let stopped = false;
  const skip = (index: number, reason: string) => {
    const { place, intent } = queue[index];
    results[index] = { placeId: place.placeId, intent, status: 'skipped', reason, calls: 0, fixed: false, repaired: false, verdicts: [] };
    deps.onResult?.(results[index]);
  };
  const worker = async () => {
    while (cursor < queue.length) {
      const index = cursor++;
      deps.signal?.throwIfAborted();
      if (stopped || deps.paused?.()) {
        stopped = true;
        skip(index, 'The provider is paused at its usage limit.');
        continue;
      }
      const { place, intent } = queue[index];
      deps.onStart?.(place.placeId, intent);
      try {
        results[index] = await drawDiagram(place, intent, deps);
      } catch (error) {
        deps.signal?.throwIfAborted();
        if (deps.pauseFrom?.(error)) {
          stopped = true;
          results[index] = { placeId: place.placeId, intent, status: 'skipped', reason: 'The provider is paused at its usage limit.', calls: 0, fixed: false, repaired: false, verdicts: [] };
        } else
          results[index] = {
            placeId: place.placeId,
            intent,
            status: 'dropped',
            reason: error instanceof Error ? error.message : String(error),
            calls: 0,
            fixed: false,
            repaired: false,
            verdicts: [],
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
  return results;
}

/** The plan's intents by place, with the explanation-wide caps applied. */
export function plannedDiagramPlaces(plan: Pick<PlannerOutput, 'overviewDiagrams' | 'topics'>): { placeId: string; topic?: TopicPlan; diagrams: DiagramIntent[] }[] {
  return capDiagramIntents([
    { placeId: 'overview', diagrams: plan.overviewDiagrams ?? [] },
    ...plan.topics.map((topic, index) => ({ placeId: `topic-${index + 1}`, topic, diagrams: topic.diagrams ?? [] })),
  ]);
}

export interface ExplanationDiagramsInput {
  /** The planner's inputs, as the app builds them (lib/context-builder.ts `buildPlannerContext`, the hunk index). */
  hunkIndex: string;
  plannerContext: string;
  /** The code a place's diagram calls read: for "overview" every planned hunk, else the topic's (lib/context-builder.ts). */
  contextFor: (place: { placeId: string; topic?: TopicPlan; plan: PlannerOutput }) => string;
  /** Optional evidence scope per place. */
  scopeFor?: (place: { placeId: string; topic?: TopicPlan }) => Pick<DiagramPlace, 'inScope' | 'linkable'>;
}

export interface ExplanationDiagramsResult {
  plan: PlannerOutput;
  outcomes: DiagramOutcome[];
}

/**
 * The eval's hook (docs/diagrams.md): plan, then draw, check and review every diagram exactly as the app does, with
 * every model call going through `deps.generate`. The planner is `planReview` with the same injected call.
 */
export async function generateExplanationDiagrams(
  input: ExplanationDiagramsInput,
  deps: DiagramPipelineDeps & {
    plan?: (input: ExplanationDiagramsInput, generate: DiagramPipelineDeps['generate']) => Promise<PlannerOutput>;
  }
): Promise<ExplanationDiagramsResult> {
  const plan = deps.plan
    ? await deps.plan(input, deps.generate)
    : await (await import('./agent')).planReview(input.hunkIndex, input.plannerContext, 'claude', deps.model, undefined, false, deps.signal, {
        effort: deps.effort,
        generate: deps.generate,
      });
  const places = plannedDiagramPlaces(plan).map(
    (place): DiagramPlace => ({
      placeId: place.placeId,
      intents: place.diagrams,
      context: input.contextFor({ placeId: place.placeId, topic: place.topic, plan }),
      ...(input.scopeFor?.(place) ?? {}),
    })
  );
  const outcomes = await drawDiagrams(places, deps);
  return { plan, outcomes };
}

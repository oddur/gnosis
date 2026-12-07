import type { GenerateOptions, GenerationImage } from './provider';
import type { ModelId, PlannerOutput, Provider, TopicPlan } from './types';
import type { Effort } from './effort';
import type { IllustrationRender } from './illustration-review';
import { DIAGRAM_CRITIC_PROMPT, parseDiagramCritique, type DiagramCritique, type DiagramFinding } from './illustration-review';
import { parseModelJson } from './json-repair';
import { prioritizeDiff } from './prompt-budget';
import type { SvgIllustration } from './svg-illustration';
import { mermaidWithinLimits, outlineMermaid, type MermaidKind } from './mermaid-diagram';
import type { IndexedHunk } from './diff-parse';
import { buildTopicContext } from './context-builder';
import { extractDiagramIntents } from './diagram-intents';
import { evidenceInSection } from './diagram-evidence';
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
}

/** One generation, automatic fix or reviewer repair of a diagram, with its checks and the review it got. */
export interface DiagramAttempt {
  /** `format`: one retry that only corrects an answer that was not valid JSON. */
  stage: 'generate' | 'fix' | 'repair' | 'format' | 'review-format' | 'review';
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
  /** The reviewer asked for a repair. */
  repaired: boolean;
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

const VERDICTS = { accept: 'ok', repair: 'fix', omit: 'reject' } as const;

/**
 * History note for a diagram the reviewer could not review, even after its format retry. Fail closed: it is not shown;
 * it stays in the plan as not drawn, so the reader can Draw it again.
 */
export const UNREVIEWED = 'The review was unavailable; not shown, and kept so it can be drawn again.';

class Dropped extends Error {}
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

/** Draw one diagram: generate, free checks with one fix, review with at most one repair. */
export async function drawDiagram(
  place: Pick<DiagramPlace, 'placeId' | 'context' | 'inScope' | 'linkable'>,
  intent: DiagramIntent,
  deps: DiagramPipelineDeps
): Promise<DiagramOutcome> {
  const outcome: DiagramOutcome = { placeId: place.placeId, intent, status: 'dropped', calls: 0, fixed: false, repaired: false, attempts: [] };
  const signals = [deps.signal, deps.stop].filter((s): s is AbortSignal => !!s);
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals.at(0);
  const system = promptFor(intent);
  const mermaidKind: MermaidKind = intent.kind === 'sequence' ? 'sequence' : 'architecture';
  const base = `${intentBlock(intent)}\n\n${place.context}`;
  const call = async (content: string, images?: GenerationImage[]) => {
    signal?.throwIfAborted();
    outcome.calls++;
    return deps.generate({ content, systemPrompt: system, model: deps.model, effort: deps.effort, thinking: true, isolated: true, signal, ...(images ? { images } : {}) });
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
  const check = async (
    stage: DiagramAttempt['stage'],
    draft: { diagram?: ExplanationDiagram; issues: string[] }
  ): Promise<{ diagram?: ExplanationDiagram; issues: string[]; images: GenerationImage[]; attempt: DiagramAttempt }> => {
    const attempt: DiagramAttempt = { stage, issues: [] };
    outcome.attempts.push(attempt);
    if (!draft.diagram) {
      attempt.issues = draft.issues;
      return { issues: draft.issues, images: [], attempt };
    }
    const diagram = scoped(draft.diagram);
    if (diagram.mermaid) attempt.withinLimits = mermaidWithinLimits(outlineMermaid(diagram.mermaid, mermaidKind));
    const rendered = await render(diagram, attempt);
    attempt.issues = [...draft.issues, ...rendered.issues];
    return { diagram, issues: attempt.issues, images: rendered.images, attempt };
  };
  /**
   * One model answer, checked. An answer that is not valid JSON gets one format-only retry (stage `format`): the
   * parse error and the answer itself, asking for the corrected JSON and no other change.
   */
  const respond = async (stage: DiagramAttempt['stage'], content: string, images?: GenerationImage[]) => {
    const raw = await call(content, images);
    const draft = read(raw);
    if (!draft.parseError) return check(stage, draft);
    outcome.attempts.push({ stage, issues: draft.issues });
    const corrected = read(
      await call(
        `<previous_answer>\n${raw.slice(0, 60_000)}\n</previous_answer>\n\nThat answer was not valid JSON (${draft.parseError}). Return only the corrected JSON object, with no other change.`
      )
    );
    return check('format', corrected);
  };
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
      if (checked.issues.length) throw new Dropped(`Failed its checks after one fix: ${checked.issues.slice(0, 3).join('; ')}`);
    }
    const review = async (candidate: typeof checked, previous?: DiagramFinding[]) => {
      const diagram = candidate.diagram;
      if (!diagram || !candidate.images.length) throw new Dropped('It could not be rendered for review.');
      const ask = (content: string, images?: GenerationImage[]) => {
        outcome.calls++;
        return deps.generate({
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
    const wrongOf = (critique: DiagramCritique) => critique.findings.filter((finding) => finding.severity === 'wrong');
    /**
     * Fail closed: only a candidate that passed every free check is shown (no issues, parsed or linted, within limits;
     * evidence out of scope was already removed by `scoped`), whatever the reviewer said.
     */
    const show = (candidate: typeof checked, diagram: ExplanationDiagram) => {
      const { attempt } = candidate;
      if (
        candidate.issues.length ||
        attempt.withinLimits === false ||
        attempt.mermaidParsed === false ||
        attempt.svgLintPassed === false ||
        (diagram.mermaid ? attempt.mermaidParsed !== true : attempt.svgLintPassed !== true)
      )
        throw new Dropped(`It failed its free checks: ${candidate.issues.slice(0, 3).join('; ') || 'not parsed, linted or within limits'}`);
      attempt.shown = true;
      outcome.status = 'ready';
      outcome.diagram = diagram;
      return outcome;
    };
    const first = await review(checked);
    if (first.critique.verdict === 'accept') return show(checked, first.diagram);
    if (first.critique.verdict === 'omit')
      throw new Dropped(`The reviewer rejected it: ${first.critique.findings[0]?.text ?? 'no faithful diagram'}`);
    // One repair for every finding at once.
    outcome.repaired = true;
    const repair = `${base}\n\n${previousBlock(first.diagram)}\n\nA reviewer looked at the rendered diagram. Repair all of these findings and keep what works:\n${first.critique.findings
      .map((finding) => `- [${finding.severity}] ${finding.text}`)
      .join('\n')}`;
    const repaired = await respond('repair', repair, checked.images);
    // A repair that does not pass its checks keeps the reviewed candidate, judged by what the review found.
    if (repaired.issues.length || !repaired.diagram) {
      const wrong = wrongOf(first.critique);
      if (wrong.length) throw new Dropped(`The repair failed its checks, and the diagram was wrong: ${wrong[0].text}`);
      return show(checked, first.diagram);
    }
    const second = await review(repaired, first.critique.findings);
    if (second.critique.verdict === 'omit')
      throw new Dropped(`The reviewer rejected the repair: ${second.critique.findings[0]?.text ?? 'no faithful diagram'}`);
    // Only what is still wrong drops a diagram; a remaining clarity finding does not.
    const wrong = wrongOf(second.critique);
    if (wrong.length) throw new Dropped(`Still wrong after one repair: ${wrong[0].text}`);
    return show(repaired, second.diagram);
  } catch (error) {
    if (error instanceof Dropped || error instanceof Unreviewed) {
      outcome.status = error instanceof Unreviewed ? 'skipped' : 'dropped';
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
      deps.onEvent?.({ type: 'result', placeId: outcome.placeId, diagramId: outcome.intent.id, status: outcome.status, reason: outcome.reason, calls: outcome.calls }),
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

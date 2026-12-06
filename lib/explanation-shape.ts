/**
 * The kind of change an explanation explains (its shape). The planner picks one per explanation; each writer gets that
 * shape's recipe, after the Review Studio guidance: a small fix explains its trigger, wrong outcome, guard and test; an
 * API change a usage example, ownership and failure behaviour; a concurrency change ownership, ordering, failure
 * boundaries and costs. A small fix can be a single section with no separate overview (`singleSection`). Explanations
 * saved before shapes existed, or with an unknown value, read as "feature", which changes nothing about how they show.
 */
export const EXPLANATION_SHAPES = ['small-fix', 'api', 'concurrency', 'refactor', 'feature'] as const;
export type ExplanationShape = (typeof EXPLANATION_SHAPES)[number];
export const DEFAULT_EXPLANATION_SHAPE: ExplanationShape = 'feature';

export function normalizeExplanationShape(value: unknown): ExplanationShape {
  return EXPLANATION_SHAPES.includes(value as ExplanationShape) ? (value as ExplanationShape) : DEFAULT_EXPLANATION_SHAPE;
}

/** The planner's (and the single-pass writer's) classification of the whole change. */
export const SHAPE_PLANNER_DIRECTIVE = `SHAPE: Classify the whole change by the main question its reviewer must answer, and return it as "shape":
- "small-fix": a narrow correction. A condition produced a wrong outcome, and a changed guard, predicate or value fixes it.
- "api": a new or changed interface that other code or people use: a function signature, endpoint, configuration, command-line option, component properties, a plugin or hosting surface.
- "concurrency": ordering, locking, queues, asynchronous work, retries, cancellation, caching between actors, or a protocol between sender and receiver.
- "refactor": structure or responsibility moves, and behavior is meant to stay the same.
- "feature": new behavior, or several mechanisms. Use it when none of the others fits.
Choose the shape of the main change; a fix with a test is still "small-fix". The shape sets the writers' recipe, not a chapter count: do not aim for a chapter count. A "small-fix" is usually ONE topic that holds the fix, its callers and its test. Then the explanation has no separate overview, so keep the summary to one sentence.`;

const RECIPES: Record<ExplanationShape, string> = {
  'small-fix': `SHAPE — small fix
This is a small fix. Explain, in this order and without architecture background:
- the triggering condition: which input, state or lifecycle step reaches the bug;
- the wrong outcome before the change, as the reader would observe it;
- the changed guard, predicate or value, as a before/after excerpt: one excerpt whose new-side range covers the changed lines shows the removed lines beside the added ones. Do not paraphrase the code instead;
- the test that pins it: what it sets up and what it asserts. Do not claim it passed.
Mention a remaining effect or limit only when the code shows one.`,
  api: `SHAPE — API change
This changes an interface that other code or people use. Explain:
- a short usage example. Use an excerpt of a real call site, test or definition from this section's hunks; never write example code of your own;
- ownership and lifetime: who creates, holds and releases what the interface hands out, and what the caller must supply;
- failure behavior: what a caller sees on an error, a cancellation or misuse, and what is cleaned up.
Do not present an internal helper as a public usage path.`,
  concurrency: `SHAPE — concurrency or protocol change
Explain these as separate points; each answers a different question:
- ownership and ordering: which actor owns which state, and where order actually comes from. Order, consistency, durability and authority are different properties;
- failure boundaries: what blocks, retries, times out, queues, keeps memory or loses work, and where a failure stops;
- costs: the waiting, memory or extra work the change adds.
Never imply a synchronous call, an ordering guarantee or durability the code does not give.`,
  refactor: `SHAPE — refactor
Name the responsibility or structure that moved and the behavior meant to stay the same. Show where the code keeps that behavior. State any behavior difference the code shows; do not assume a move or rename is harmless.`,
  feature: `SHAPE — feature
Lead with the new behavior in one or two concrete sentences. Then give only the context needed to understand it, the mechanism, and the constraints or side effects that matter. Split by reader question, not by file.`,
};

/** The writer's recipe for one shape. */
export function shapeDirective(shape: ExplanationShape): string {
  return RECIPES[shape];
}

/** Every recipe, for the single-pass writer, which picks the shape and writes the slides in one call. */
export const SHAPE_RECIPES_DIRECTIVE = `${SHAPE_PLANNER_DIRECTIVE}
Write every slide with the recipe of the shape you chose:
${EXPLANATION_SHAPES.map((shape) => RECIPES[shape]).join('\n\n')}`;

/**
 * A small fix explained in one section: the reader shows that section alone, with the overview's context (reading
 * help, review context, glossary, provenance) under it, and no separate Change overview.
 */
export function singleSection(review: { shape?: unknown; slides: readonly unknown[] }): boolean {
  return normalizeExplanationShape(review.shape) === 'small-fix' && review.slides.length === 1;
}

/** Words only, for comparing two texts: no Markdown punctuation, term markers or case. */
function words(text: string): string {
  return text
    .replace(/\[\[([a-z][a-z0-9-]*)(?:\|([^\]]*))?\]\]/g, (_, id: string, shown?: string) => shown ?? id.replace(/-/g, ' '))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();
}

/**
 * The overview's summary for a single-section explanation, shown above the section's context; undefined when it is
 * empty or only repeats the section's first line (the section then says it already).
 */
export function singleSectionSummary(summary: string, narrative: string): string | undefined {
  const text = summary.trim();
  if (!text) return undefined;
  const first = narrative.split('\n').find((line) => line.trim() && !/^\s*(?:`{3,}|~{3,})/.test(line)) ?? '';
  const a = words(text);
  const b = words(first);
  if (!a || (b && (a === b || b.includes(a) || a.includes(b)))) return undefined;
  return text;
}

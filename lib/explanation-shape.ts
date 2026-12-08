/**
 * Explanation shapes. Every explanation follows the baseline recipe (`BASELINE_RECIPE`). A shape only adds required
 * points to it, or changes its order; it never replaces it. With no shape the explanation is "General": the baseline
 * only.
 *
 * The planner (and the single-pass writer) detects the shapes in the same call that plans the explanation: at most one
 * primary shape, which sets the order, and up to two extra shapes, which only add their required points. Each comes
 * with a one-line reason and a confidence. `resolveShapeDetection` enforces the caps and fails closed: low confidence,
 * a missing reason or an unknown shape gives General. A shape the reader set in the options (`ShapeChoice`) replaces
 * detection: the planner is told the shape and does not detect.
 *
 * Saved explanations are mapped when read (`readExplanationShape`); the file is never rewritten. Explanations from
 * before #691 have no shape and show no shape line; ones from #691 read "small-fix" as bugfix and "feature" as General.
 */
export const EXPLANATION_SHAPES = [
  'bugfix',
  'refactor',
  'performance',
  'ui',
  'api',
  'data',
  'dependency',
  'mechanical',
  'revert',
  'concurrency',
  'security',
] as const;
export type ExplanationShape = (typeof EXPLANATION_SHAPES)[number];
export type ShapeConfidence = 'high' | 'low';
/** Where an explanation's shapes came from: the planner's detection, or the reader's Shape setting. */
export type ShapeSource = 'detected' | 'user';
/** The Shape setting: General or one shape. Absent means Detect. Never remembered for a repository. */
export type ShapeChoice = 'general' | ExplanationShape;
export const MAX_EXTRA_SHAPES = 2;
/** A longer reason is not one line: it is refused, and the shape with it. */
export const MAX_SHAPE_REASON = 400;

export const isExplanationShape = (value: unknown): value is ExplanationShape =>
  EXPLANATION_SHAPES.includes(value as ExplanationShape);
export const isShapeChoice = (value: unknown): value is ShapeChoice => value === 'general' || isExplanationShape(value);

export const SHAPE_LABELS: Record<ExplanationShape, string> = {
  bugfix: 'Bugfix',
  refactor: 'Refactor',
  performance: 'Performance',
  ui: 'UI',
  api: 'API',
  data: 'Data',
  dependency: 'Dependency',
  mechanical: 'Mechanical',
  revert: 'Revert',
  concurrency: 'Concurrency',
  security: 'Security',
};
export const GENERAL_LABEL = 'General';
/** A shape's name inside a sentence: "also concurrency", "also API". */
export function shapeName(shape: ExplanationShape): string {
  const label = SHAPE_LABELS[shape];
  return label === label.toUpperCase() ? label : label.toLowerCase();
}

interface ShapeDefinition {
  /** When the shape applies. The planner returns a shape only when its entry test is true. */
  entry: string;
  /** What the shape adds to the baseline, or how it reorders it. */
  recipe: string[];
}

export const SHAPES: Record<ExplanationShape, ShapeDefinition> = {
  bugfix: {
    entry: 'corrects a wrong outcome for a specific input or state.',
    recipe: [
      'Lead with the trigger: the input, state or lifecycle step that reaches the bug, and the wrong outcome before the change, as the reader would see it.',
      'When the fix is a changed guard, predicate or value, show exactly those lines as one before/after excerpt whose new-side range covers the changed condition or value, and name it in backticks in the paragraph above. Do not paraphrase the code instead.',
      'Evidence is required: name the test that pins the fix, and what it sets up and asserts. When no test pins it, say so.',
    ],
  },
  refactor: {
    entry: 'moves or restructures code, and the diff itself shows the behavior stays the same. A description that says "no behavior change" is the author\'s claim, not evidence: check the changed conditions, comparisons, defaults and return values. When any of them changes what a caller gets, it is not a refactor.',
    recipe: [
      'Name the behavior that must stay the same, and show where the code keeps it.',
      'Name the responsibility or structure that moved, and where it is now.',
      'Flag any behavior that changed. Do not assume that a move or a rename is harmless.',
    ],
  },
  performance: {
    entry: 'makes the same work faster or cheaper: less time, memory, I/O or network.',
    recipe: [
      'Name what was slow or costly, and where in the code.',
      'State the trade-off: memory, staleness, complexity, or a new failure mode.',
      'Credit measurements to the author when they come from the PR description. Never state a number that neither the code nor the description gives.',
    ],
  },
  ui: {
    entry: 'changes what a user sees or does on screen: layout, components, styles, text or interaction.',
    recipe: [
      'Lead with before and after, as the user sees them.',
      'Cover the empty, loading and error states. Say when the change does not handle one.',
      'Cover keyboard use and accessibility.',
      'Cover narrow widths and both the light and the dark theme.',
    ],
  },
  api: {
    entry:
      'exists to add or change an interface that other code or people use: an endpoint, command-line option, configuration, event or plugin surface, or a public function, type or component signature that existing callers must adapt to. A new endpoint or command-line option is an API change on its own. New public functions or types that only serve a new feature in the same change do not make it an API change, even when <public_api_changes> lists them as added.',
    recipe: [
      'Show usage with an excerpt of a real call site or signature from the hunks: only the lines that hold the call or the signature, named in backticks in the paragraph above. Never write example code of your own, and do not present an internal helper as a public usage path.',
      'Ownership and lifetime: who creates, holds and releases what the interface hands out, and what the caller must supply.',
      'What existing callers must change. Say so when they need no change.',
      'Required: what is guaranteed and what is not (baseline point 4), and before vs after (baseline point 6).',
    ],
  },
  data: {
    entry: 'changes the shape of stored or sent data: a schema, a saved file or cache format, a table, or a wire format.',
    recipe: [
      'Show the change to the stored shape as a before/after excerpt of only the fields that change, named in backticks in the paragraph above: at most 3 lines of a data or schema file, never a whole block.',
      'The migration path: what converts old data, and when it runs.',
      'Whether old data is still readable, and what happens to a value that the new code does not know.',
      'Rollback: what an older version does with data that the new version wrote.',
    ],
  },
  dependency: {
    entry: 'adds, removes or updates a third-party dependency or a toolchain version.',
    recipe: [
      'Name the upstream changes that touch our code: the APIs, defaults or behavior that our code uses. Do not claim upstream changes that the diff and the PR description do not show.',
      'Show the places in our code that changed because of the update.',
      'Name what is only lockfile or generated noise, and do not explain it.',
    ],
  },
  mechanical: {
    entry: 'the same rule applied in many places, such as a rename, a codemod, a formatter or a lint fix.',
    recipe: [
      'State the rule that was applied, once. One excerpt of a single place may show it, only the lines the rule changed.',
      'List every place that departs from the rule, and explain each one.',
      'Do not explain each place where the rule was applied as written.',
    ],
  },
  revert: {
    entry: 'undoes an earlier commit or PR, fully or in part.',
    recipe: [
      'Name what is undone: the commit or PR, and the behavior that goes away.',
      'Why: credit the reason to the author when it comes from the PR description.',
      'What depended on the reverted code, and what still does.',
    ],
  },
  concurrency: {
    entry:
      'changes ordering, locking, queues, asynchronous work, retries, cancellation, caching between actors, or a protocol between a sender and a receiver.',
    recipe: [
      'Ownership and ordering: which actor owns which state, and where order actually comes from. Order, consistency, durability and authority are different properties.',
      'Failure boundaries: what blocks, retries, times out, queues, keeps memory or loses work, and where a failure stops.',
      'Costs: the waiting, memory or extra work that the change adds.',
      'Never imply a synchronous call, an ordering guarantee or durability that the code does not give.',
      'Required: what is guaranteed and what is not (baseline point 4), and before vs after (baseline point 6).',
    ],
  },
  security: {
    entry:
      'changes a trust boundary: authentication, authorization, input validation, secrets, sandboxing, or how untrusted data is handled.',
    recipe: [
      'Name the trust boundary, and the side that each input comes from.',
      'Name the input that is now handled, and show the check\'s condition as an excerpt: only its lines, named in backticks in the paragraph above.',
      'Name the attack surface that is left. Do not call the code secure.',
    ],
  },
};

/** The recipe every explanation follows, General or shaped. Shapes add to it; they never replace it. */
export const BASELINE_RECIPE = `EXPLANATION RECIPE (the baseline for every explanation)
Explain the mechanism. Answer these questions in this order, only where they are relevant. They are questions for connected prose, not a template: never answer them one bullet each, and never use their names as headings. The same holds for a shape's points.
1. Outcome: what changes, and for whom? Answer in one or two concrete sentences.
2. Needed context: what must the reader know first to follow the change? When the reason comes from the PR description, credit it to the author. State a reason plainly only when the code shows it.
3. How it works: how does the mechanism produce the outcome? Split it by reader question, not by file. Show an excerpt only where a claim depends on exact code text that the reader cannot confirm from the prose: a condition or guard, a specific value or constant, a signature, or an order of calls. Then show only those lines. No excerpt is better than a weak one.
4. Guaranteed and not guaranteed: what does the change now ensure, which component ensures it, and what does it not ensure?
5. What callers must now do: what must code or people that use this change? Say so when they need no change.
6. Before vs after: how did the behavior differ before the change, when there is a before?
7. Costs or failure modes: what does the change add in waiting, memory or work, and how does it fail?
8. Evidence: what do the tests set up and assert? Do not claim that they passed. When no test covers the new behavior, say so.
9. Open questions: what does the code leave uncertain? Write it as a question.
Points 1 and 3 are always required. Answer the other points only when the code shows something for them; never add filler. In a section, apply the points to that section's question, and do not repeat a point that another section covers.
HEADINGS: when you use a heading, it states a mechanism or a consequence as a claim ("Retries stop at the deadline"), never a topic label ("Changes to retry.ts").`;

/** One section when one reader question covers the change: for the planner and the single-pass writer. */
export const SINGLE_SECTION_DIRECTIVE = `SECTIONS FOR A SMALL CHANGE: If the whole change answers one reader question, write one section; do not split a small change to fill an overview. Such a change is usually under about 80 changed lines in 1–3 files. This is guidance, not a limit. Do not aim for a chapter count.`;

const entryTests = EXPLANATION_SHAPES.map((shape) => `- "${shape}": the change ${SHAPES[shape].entry}`).join('\n');

/** The planner's (and the single-pass writer's) detection, when the reader left Shape on Detect. */
export const SHAPE_DETECTION_DIRECTIVE = `SHAPES: Decide the shape of the whole change. A shape adds required points to the baseline recipe; it never replaces it. Return "shapes" as a list:
- At most one entry with "role": "primary": the shape of the main change. It sets the order of the explanation.
- Up to two entries with "role": "extra": other shapes that also apply. They only add their required points. Add an extra only when that part of the change is significant on its own, so a reviewer would check it differently; an entry test that passes only in a minor way is not enough. An "api" extra needs a changed or removed public signature that existing callers use, or a new endpoint, option or configuration. A "bugfix" extra needs a wrong outcome that the change corrects. Most changes have no extras.
- "reason": one line that cites the change (a file, a symbol or a line) and shows why the entry test is true. Do not repeat the entry test.
- "confidence": "high" only when the diff clearly passes the entry test; otherwise "low". Only high-confidence shapes are used.
- Return [] when no shape passes its entry test. The explanation then uses the baseline only. That is a correct answer.
The shapes and their entry tests:
${entryTests}`;

/** The schema field for detection. */
export const SHAPES_SCHEMA_FIELD = `  "shapes": [{ "shape": ${EXPLANATION_SHAPES.map((shape) => `"${shape}"`).join(' | ')}, "role": "primary" | "extra", "reason": string, "confidence": "high" | "low" }],`;

/** What the planner was told instead of detecting: a shape the reader set, or the one an update keeps. */
export function fixedShapeDirective(shape: Pick<ShapeInfo, 'primary' | 'extras'>): string {
  const extras = shape.extras.length ? `, with the extra ${shape.extras.length === 1 ? 'shape' : 'shapes'} ${shape.extras.map((s) => `"${s}"`).join(' and ')}` : '';
  const what = shape.primary
    ? `The shape of this explanation is already set: "${shape.primary}"${extras}.`
    : 'This explanation is already set to the baseline recipe only, with no specific shape.';
  return `SHAPES: ${what} Do not classify the change, and do not return "shapes".`;
}

function recipeBlock(heading: string, shape: ExplanationShape): string {
  return `${heading}\n${SHAPES[shape].recipe.map((line) => `- ${line}`).join('\n')}`;
}

/**
 * A writer's recipe: the baseline, then the primary shape's changes to it, then what each extra shape adds. With no
 * primary, the baseline alone (General).
 */
export function shapeDirective(shape: { primary?: ExplanationShape; extras?: readonly ExplanationShape[] } = {}): string {
  if (!shape.primary) return `${BASELINE_RECIPE}\nThis explanation has no specific shape: use the baseline only.`;
  return [
    BASELINE_RECIPE,
    recipeBlock(
      `SHAPE — ${shape.primary} (primary). Keep every baseline point; this shape sets the order and adds these required points:`,
      shape.primary
    ),
    ...(shape.extras ?? []).map((extra) =>
      recipeBlock(`ALSO — ${extra}. Add these required points where they fit; do not change the order:`, extra)
    ),
  ].join('\n\n');
}

/** The single-pass writer detects and writes in one call: the baseline, detection and every shape's recipe. */
export const SHAPE_RECIPES_DIRECTIVE = `${BASELINE_RECIPE}

${SINGLE_SECTION_DIRECTIVE}

${SHAPE_DETECTION_DIRECTIVE}
Write every slide with the baseline and the recipes of the shapes you returned: the primary shape sets the order, and an extra shape only adds its points. With [] use the baseline only.

${EXPLANATION_SHAPES.map((shape) => recipeBlock(`SHAPE — ${shape}:`, shape)).join('\n\n')}`;

/** The single-pass writer, when the shape is set: no detection, and only the set recipe. */
export function fixedShapeRecipes(shape: Pick<ShapeInfo, 'primary' | 'extras'>): string {
  return `${shapeDirective(shape)}\n\n${SINGLE_SECTION_DIRECTIVE}\n\n${fixedShapeDirective(shape)}`;
}

/** The shapes an explanation is written with, as it saves them. */
export interface ShapeInfo {
  /** Absent: General, the baseline only. */
  primary?: ExplanationShape;
  extras: ExplanationShape[];
  /** The planner's one-line reason for each applied shape. A shape the reader set has none. */
  reasons: Partial<Record<ExplanationShape, string>>;
  confidence: Partial<Record<ExplanationShape, ShapeConfidence>>;
  source: ShapeSource;
}
export const GENERAL_DETECTED: ShapeInfo = Object.freeze({
  extras: [],
  reasons: {},
  confidence: {},
  source: 'detected',
}) as ShapeInfo;

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const reasonText = (value: unknown) => {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  return text && text.length <= MAX_SHAPE_REASON ? text : undefined;
};

/**
 * The planner's `shapes`, with the rules enforced in code, whatever the prompt said. An entry applies only with a known
 * shape, a role, a one-line reason and high confidence. The first valid primary sets the order; up to two valid extras
 * add to it. Without a valid primary the explanation is General, extras and all: fail closed.
 */
export function resolveShapeDetection(value: unknown): ShapeInfo {
  const entries = (Array.isArray(value) ? value : []).flatMap((entry) => {
    if (!record(entry) || !isExplanationShape(entry.shape)) return [];
    const reason = reasonText(entry.reason);
    if (!reason || entry.confidence !== 'high' || (entry.role !== 'primary' && entry.role !== 'extra')) return [];
    return [{ shape: entry.shape, role: entry.role, reason }];
  });
  const primary = entries.find((entry) => entry.role === 'primary');
  if (!primary) return { ...GENERAL_DETECTED, extras: [], reasons: {}, confidence: {} };
  const extras: typeof entries = [];
  for (const entry of entries)
    if (
      entry.role === 'extra' &&
      entry.shape !== primary.shape &&
      !extras.some((extra) => extra.shape === entry.shape) &&
      extras.length < MAX_EXTRA_SHAPES
    )
      extras.push(entry);
  const applied = [primary, ...extras];
  return {
    primary: primary.shape,
    extras: extras.map((entry) => entry.shape),
    reasons: Object.fromEntries(applied.map((entry) => [entry.shape, entry.reason])),
    confidence: Object.fromEntries(applied.map((entry) => [entry.shape, 'high'])),
    source: 'detected',
  };
}

/** The Shape setting as the explanation's shapes: exactly that primary shape, or General, with no extras. */
export function userShape(choice: ShapeChoice): ShapeInfo {
  return { ...(choice === 'general' ? {} : { primary: choice }), extras: [], reasons: {}, confidence: {}, source: 'user' };
}

/** The fields an explanation saves for its shapes (lib/types.ts ReviewGuide). */
export interface SavedShapeFields {
  /** The primary shape. In explanations from #691 (no `shapeSource`), one of that release's five shapes. */
  shape?: string;
  shapeExtras?: ExplanationShape[];
  shapeReasons?: Partial<Record<ExplanationShape, string>>;
  shapeConfidence?: Partial<Record<ExplanationShape, ShapeConfidence>>;
  shapeSource?: ShapeSource;
}
export function shapeFields(info: ShapeInfo): SavedShapeFields {
  return {
    ...(info.primary ? { shape: info.primary } : {}),
    shapeExtras: info.extras,
    shapeReasons: info.reasons,
    shapeConfidence: info.confidence,
    shapeSource: info.source,
  };
}
/** The saved fields as they are, for an update that keeps them. */
export function pickShapeFields(review: SavedShapeFields): SavedShapeFields {
  const out: SavedShapeFields = {};
  for (const key of ['shape', 'shapeExtras', 'shapeReasons', 'shapeConfidence', 'shapeSource'] as const)
    if (review[key] !== undefined) (out as Record<string, unknown>)[key] = review[key];
  return out;
}

/** How a saved explanation's shape reads. `earlier`: saved by #691, before reasons and the setting existed. */
export interface ShapeView {
  primary?: ExplanationShape;
  extras: ExplanationShape[];
  reasons: Partial<Record<ExplanationShape, string>>;
  source: ShapeSource | 'earlier';
}
/** #691's five shapes, as they read now. "feature" and anything unknown read as General. */
const LEGACY_SHAPES: Partial<Record<string, ExplanationShape>> = {
  'small-fix': 'bugfix',
  api: 'api',
  concurrency: 'concurrency',
  refactor: 'refactor',
};

/**
 * A saved explanation's shape, mapped when read; the file is never rewritten. Undefined for an explanation saved before
 * shapes (#691): it reads as General and shows no shape line. Values that are not what they claim are dropped.
 */
export function readExplanationShape(review: SavedShapeFields): ShapeView | undefined {
  const source = review.shapeSource;
  if (source !== 'detected' && source !== 'user') {
    if (review.shape === undefined) return undefined;
    const primary = typeof review.shape === 'string' ? LEGACY_SHAPES[review.shape] : undefined;
    return { ...(primary ? { primary } : {}), extras: [], reasons: {}, source: 'earlier' };
  }
  const primary = isExplanationShape(review.shape) ? review.shape : undefined;
  const extras: ExplanationShape[] = [];
  if (primary)
    for (const extra of Array.isArray(review.shapeExtras) ? review.shapeExtras : [])
      if (isExplanationShape(extra) && extra !== primary && !extras.includes(extra) && extras.length < MAX_EXTRA_SHAPES)
        extras.push(extra);
  const reasons: Partial<Record<ExplanationShape, string>> = {};
  if (source === 'detected' && record(review.shapeReasons))
    for (const shape of primary ? [primary, ...extras] : []) {
      const reason = reasonText(review.shapeReasons[shape]);
      if (reason) reasons[shape] = reason;
    }
  return { ...(primary ? { primary } : {}), extras, reasons, source };
}

/** The shapes a saved explanation's writers follow; General for one saved before shapes. */
export function viewShapeInfo(view: ShapeView | undefined): Pick<ShapeInfo, 'primary' | 'extras'> {
  return { ...(view?.primary ? { primary: view.primary } : {}), extras: view?.extras ?? [] };
}

/**
 * What a generation does about shapes. A shape the reader set wins: no detection. Else an update of a local
 * explanation keeps the explanation's shapes, without detecting again. Else the planner detects (undefined).
 */
export function fixedShape(choice: ShapeChoice | undefined, kept?: SavedShapeFields): Pick<ShapeInfo, 'primary' | 'extras'> | undefined {
  if (choice) return userShape(choice);
  if (kept) return viewShapeInfo(readExplanationShape(kept));
  return undefined;
}

/** How an explanation was written: its primary shape (or General), and where that came from. */
export interface WrittenShape {
  shape: ShapeChoice;
  source: ShapeSource | 'earlier';
}
export function writtenShape(previous: SavedShapeFields): WrittenShape {
  const view = readExplanationShape(previous);
  return { shape: view?.primary ?? 'general', source: view?.source ?? 'earlier' };
}
/**
 * Whether a Shape choice writes the explanation differently from how it was written: another shape or General, or
 * Detect in place of a shape the reader had set. Detect on a detected explanation, or the same shape again, is no change.
 */
export function shapeChoiceChanges(written: WrittenShape, choice: ShapeChoice | undefined): boolean {
  return choice ? choice !== written.shape : written.source === 'user';
}
/**
 * The shape fields a local Update keeps from the explanation it updates, so it does not detect again. None when the
 * reader chose a shape (it is used), or when the previous shape was set by the reader and the choice is now Detect:
 * then the update detects.
 */
export function keptUpdateShape(previous: SavedShapeFields, choice: ShapeChoice | undefined): SavedShapeFields | undefined {
  if (choice || previous.shapeSource === 'user') return undefined;
  return pickShapeFields(previous);
}

/**
 * The shape side of a local Update (src/main.ts): whether it may keep the previous sections, the shape fields it keeps,
 * and the shapes its writers follow. A Shape choice that writes differently (`shapeChoiceChanges`) rewrites every
 * section, even when no file changed: sections written with the old recipe never sit under the new label.
 */
export function localUpdateShape(previous: SavedShapeFields | undefined, choice: ShapeChoice | undefined) {
  const rewrite = !!previous && shapeChoiceChanges(writtenShape(previous), choice);
  const kept = previous ? keptUpdateShape(previous, choice) : undefined;
  return { reuseSections: !rewrite, kept, preset: fixedShape(choice, kept) };
}

/** The muted line at the top of an explanation: its shape, any extras, and where they came from. */
export interface ShapeLine {
  label: string;
  also: string[];
  note: string;
}
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
export function shapeLine(view: ShapeView): ShapeLine {
  const label = view.primary ? SHAPE_LABELS[view.primary] : GENERAL_LABEL;
  const also = view.extras.map(shapeName);
  if (view.source === 'user') return { label, also, note: 'Set by you' };
  if (view.source === 'earlier') return { label, also, note: 'Detected earlier.' };
  if (!view.primary) return { label, also, note: 'No specific shape matched, so this uses the general explanation.' };
  const reason = view.reasons[view.primary];
  if (!reason) return { label, also, note: 'Detected earlier.' };
  const extraReasons = view.extras.flatMap((extra) => {
    const text = view.reasons[extra];
    return text ? [` Also ${shapeName(extra)}: ${sentence(text)}`] : [];
  });
  return { label, also, note: `Detected: ${sentence(reason)}${extraReasons.join('')}` };
}
/** The line as plain text, for tests and labels: "Bugfix · also concurrency — Detected: … · Change". */
export function shapeLineText(line: ShapeLine): string {
  return `${line.label}${line.also.length ? ` · also ${line.also.join(', ')}` : ''} — ${line.note}`;
}

/** Shape setting options: Detect, General, then the shapes. */
export const SHAPE_CHOICES: { value: 'detect' | ShapeChoice; label: string; description: string }[] = [
  { value: 'detect', label: 'Detect', description: 'Gnosis picks the shape from the change and shows why.' },
  { value: 'general', label: GENERAL_LABEL, description: 'The general explanation only, with no specific shape.' },
  ...EXPLANATION_SHAPES.map((shape) => ({
    value: shape,
    label: SHAPE_LABELS[shape],
    description: `For a change that ${SHAPES[shape].entry}`,
  })),
];

/** The local log of detected shapes the reader changed: never sent anywhere, shown in the diagnostics export. */
export interface ShapeOverride {
  detected: ShapeChoice;
  chosen: ShapeChoice;
  prUrl: string;
  at: string;
}
export const MAX_SHAPE_OVERRIDES = 200;
/**
 * The override to log when a regeneration sets a shape: only when the explanation it replaces had a detected shape and
 * the reader chose another one.
 */
export function shapeOverride(
  previous: SavedShapeFields | undefined,
  choice: ShapeChoice | undefined,
  prUrl: string,
  at: string
): ShapeOverride | undefined {
  const view = previous && readExplanationShape(previous);
  if (!choice || !view || view.source === 'user') return undefined;
  const detected: ShapeChoice = view.primary ?? 'general';
  return detected === choice ? undefined : { detected, chosen: choice, prUrl, at };
}
/** The saved log with one more entry, newest last, at most `max` entries. Invalid saved entries drop. */
export function appendShapeOverride(saved: unknown, entry: ShapeOverride, max = MAX_SHAPE_OVERRIDES): ShapeOverride[] {
  const entries = (record(saved) && Array.isArray(saved.entries) ? saved.entries : []).filter(
    (value): value is ShapeOverride =>
      record(value) &&
      isShapeChoice(value.detected) &&
      isShapeChoice(value.chosen) &&
      typeof value.prUrl === 'string' &&
      typeof value.at === 'string'
  );
  return [...entries, entry].slice(-max);
}

/**
 * One section shows alone, with no separate overview: the reader shows that section, with the overview's context
 * (reading help, review context, glossary, shape and provenance) under it. Any shape, General included.
 */
export function singleSection(review: { slides: readonly unknown[] }): boolean {
  return review.slides.length === 1;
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

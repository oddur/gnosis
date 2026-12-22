/**
 * Typed open questions (cross-file research). With cross-file research on, the planner picks each open question's
 * kind from a short fixed list and names its target: a symbol or a path. Each kind maps to a recipe the researcher
 * follows (which tools, in which order, and when to stop), and the writers are told, per kind, what research covered.
 * A free-form question stays possible as `other`, the fallback. Kinds outside the list are dropped. Pure.
 */

export const RESEARCH_QUESTION_KINDS = [
  'callers-contract',
  'previous-behaviour',
  'tested',
  'config-readers',
  'removed-dependents',
] as const;
export type ResearchQuestionKind = (typeof RESEARCH_QUESTION_KINDS)[number];
/** A typed kind, or the free-form fallback. */
export type QuestionKindOrOther = ResearchQuestionKind | 'other';

export const isResearchQuestionKind = (value: unknown): value is ResearchQuestionKind =>
  typeof value === 'string' && (RESEARCH_QUESTION_KINDS as readonly string[]).includes(value);

export interface TypedQuestion {
  kind: QuestionKindOrOther;
  /** The symbol or path it is about; empty only for `other`. */
  target: string;
  /** The question in the planner's words: its default for the kind when the planner gave none. */
  question: string;
  /**
   * About something outside the repository: a library, an API, a CVE, a spec or a framework's behaviour. Only such a
   * question's research call may look things up on the web (lib/research-web-filter.ts).
   */
  external?: boolean;
}

/** The marker an external question's text starts with: what research reads to give its call web lookups. */
export const EXTERNAL_MARKER = '[external]';
/** Whether a question's text is marked external. */
export const isExternalQuestion = (text: string) => text.trimStart().toLowerCase().startsWith(EXTERNAL_MARKER);
/** A question's text without its external marker. */
const unmarked = (text: string) =>
  isExternalQuestion(text) ? text.trimStart().slice(EXTERNAL_MARKER.length).trim() : text;

/** What each kind asks, as one short question: the default wording, and what the planner's list says. */
export const QUESTION_KIND_ASKS: Record<ResearchQuestionKind, string> = {
  'callers-contract': 'Do its callers outside the diff still hold with the new contract?',
  'previous-behaviour': 'What did it do before this change?',
  tested: 'Is the new behaviour tested?',
  'config-readers': 'What else reads this key or constant?',
  'removed-dependents': 'Does anything still use what was removed?',
};

/**
 * Each kind's recipe for the researcher: tools in order, and when to stop. In the researcher's system prompt, the same
 * for every topic, so it is cached across a run's calls.
 */
export const QUESTION_RECIPES: Record<QuestionKindOrOther, string> = {
  'callers-contract':
    "references on the target at head (start from the callers the topic's <impact> lists) → read each call site, at most 3 → per caller, a fact on whether it still holds with the new arguments, return value, errors or nulls, citing the call lines. Stop when every listed caller is read, or after 3.",
  'previous-behaviour':
    'read the target at base (search at base first when you do not know its file) → a fact on what it did, citing the base lines. Stop once you have read it.',
  tested:
    'tests_for on the target at head → read the assertion of the closest match → a fact on what the test asserts, citing it. No test names it: an open-question that says no test was found. Stop at the first test that covers the new behaviour.',
  'config-readers':
    "search for the key or constant at head (wholeRepo when the topic's folders show none) → read each reader, at most 3 → a fact per reader on how it uses the value, citing the line. Stop when the readers are listed.",
  'removed-dependents':
    'references on the target at head (search for anything that is not code) → each remaining use is a fact citing its line. Nothing found after one wholeRepo search: an open-question that says so. Stop after that search.',
  other: 'answer it as asked, with the fewest lookups that settle it.',
};

export const MAX_TYPED_QUESTIONS = 3;
const MAX_TARGET = 200;
const MAX_QUESTION = 300;

const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

/**
 * A topic's open questions as the planner returned them, typed: objects with a known kind and a target, or a plain
 * string, kept as `other`. Unknown kinds are dropped, as is a typed question without a target or an `other` without
 * its question. A typed question without its own wording gets its kind's. Duplicates (same kind and target) go. At most
 * three. Undefined when none are left.
 */
export function normalizeTypedQuestions(value: unknown): TypedQuestion[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: TypedQuestion[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    let question: TypedQuestion | undefined;
    if (typeof raw === 'string') {
      const text = oneLine(unmarked(raw));
      if (text && text.length <= MAX_QUESTION)
        question = {
          kind: 'other',
          target: '',
          question: text,
          ...(isExternalQuestion(raw) ? { external: true } : {}),
        };
    } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const item = raw as Record<string, unknown>;
      const kind = typeof item.kind === 'string' ? item.kind.trim().toLowerCase() : '';
      const target = typeof item.target === 'string' ? oneLine(item.target).replace(/^`|`$/g, '') : '';
      const asked = typeof item.question === 'string' ? oneLine(unmarked(item.question)) : '';
      // Only a literal true marks a question external: anything else reads as internal (no web).
      const external =
        item.external === true || (typeof item.question === 'string' && isExternalQuestion(item.question));
      if (asked.length > MAX_QUESTION || target.length > MAX_TARGET) continue;
      if (isResearchQuestionKind(kind)) {
        if (target) question = { kind, target, question: asked || QUESTION_KIND_ASKS[kind] };
      } else if (kind === 'other' && asked) question = { kind: 'other', target, question: asked };
      if (question && external) question.external = true;
    }
    if (!question) continue;
    const key =
      question.kind === 'other' ? `other\0${question.question.toLowerCase()}` : `${question.kind}\0${question.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(question);
    if (out.length >= MAX_TYPED_QUESTIONS) break;
  }
  return out.length ? out : undefined;
}

/**
 * A typed question as one line of text: what the researcher's message numbers, and what the findings cache keys on.
 * `[callers-contract] orderTotal: Do its callers … ?`. An `other` question is its own text.
 */
export function questionText(question: TypedQuestion): string {
  const text =
    question.kind === 'other'
      ? question.target
        ? `${question.question} (about ${question.target})`
        : question.question
      : `[${question.kind}] ${question.target}: ${question.question}`;
  return question.external ? `${EXTERNAL_MARKER} ${text}` : text;
}

/**
 * The planner's rule for external questions, in both question directives: what counts as external, and that the
 * question names public things only, since its words may become a web search.
 */
export const PLANNER_EXTERNAL_RULE = `Mark a question external when the answer is outside this repository: how a library or framework behaves, an API's contract, a CVE, a spec. Only external questions get web lookups. Write an external question with public names only (package names, versions, public API names, error strings), never code, file paths or this repository's own names.`;

/** The planner's directive for typed questions (cross-file research on), in place of the free-form one. */
export const PLANNER_TYPED_QUESTIONS_DIRECTIVE = `OPEN QUESTIONS per topic: at most 3, only for what the diff alone cannot answer and a reviewer needs. Each has a "kind" from this list, a "target" (the symbol or path it is about, as the diff or <impact_map> names it), and an optional short "question":
${RESEARCH_QUESTION_KINDS.map((kind) => `- "${kind}": ${QUESTION_KIND_ASKS[kind]}`).join('\n')}
- "other": anything else; then "question" is required. Use it only when no kind fits.
Set "external": true on a question about something outside the repository. ${PLANNER_EXTERNAL_RULE}
Prefer a kind the <impact_map> points to: callers outside the diff (callers-contract), implementers (callers-contract), readers of a changed key (config-readers), uses of a removed symbol (removed-dependents), no test found (tested). Do not ask about style, naming, or anything the diff already shows. Return [] when the diff answers it: most topics need none, and each question costs research.`;

/** The planner schema's field for typed open questions. */
export const TYPED_QUESTIONS_SCHEMA_FIELD = `      "openQuestions": [{ "kind": ${[...RESEARCH_QUESTION_KINDS, 'other'].map((kind) => `"${kind}"`).join(' | ')}, "target": string, "question": string, "external": boolean }]`;

/** The researcher's recipes, one line per kind: the system prompt's QUESTION KINDS section. */
export function questionRecipesSection(): string {
  return `QUESTION KINDS: each open question starts with its kind in brackets and its target (an external one with ${EXTERNAL_MARKER} first). Follow the kind's recipe, then go on to the next question:
${[...RESEARCH_QUESTION_KINDS, 'other' as const].map((kind) => `- ${kind}: ${QUESTION_RECIPES[kind]}`).join('\n')}`;
}

// ── What research covered, for the writers ──────────────────────────────────────────────────────────────────────

/** What research did with one question kind of a section. */
export type CoverageStatus = 'answered' | 'open' | 'not-researched';

export interface QuestionCoverage {
  kind: QuestionKindOrOther;
  target: string;
  status: CoverageStatus;
  /** The checked findings that answer it, for `answered`. */
  ids?: string[];
}

const STATUS_RANK: Record<CoverageStatus, number> = { answered: 2, open: 1, 'not-researched': 0 };

/**
 * The writer's line: per question kind, answered (with its finding ids), open, or not researched. A kind asked more
 * than once whose questions ended differently reads as "partly answered" (with every id) or "partly open", never as
 * all answered. Kinds the impact map flags but no question asked read as not researched. Empty when there is nothing
 * to say.
 */
export function researchCoveredLine(
  coverage: readonly QuestionCoverage[] | undefined,
  flagged: readonly ResearchQuestionKind[] = []
): string {
  const byKind = new Map<QuestionKindOrOther, { status: CoverageStatus; ids: string[]; mixed: boolean }>();
  for (const item of coverage ?? []) {
    const known = byKind.get(item.kind);
    const ids = [...(known?.ids ?? []), ...(item.ids ?? [])];
    const status = !known || STATUS_RANK[item.status] > STATUS_RANK[known.status] ? item.status : known.status;
    byKind.set(item.kind, {
      status,
      ids: [...new Set(ids)],
      mixed: !!known && (known.mixed || known.status !== item.status),
    });
  }
  for (const kind of flagged)
    if (!byKind.has(kind)) byKind.set(kind, { status: 'not-researched', ids: [], mixed: false });
  if (!byKind.size) return '';
  const order = [...RESEARCH_QUESTION_KINDS, 'other' as const];
  const parts = order.flatMap((kind) => {
    const entry = byKind.get(kind);
    if (!entry) return [];
    // Questions of one kind that ended differently: some answered, the rest not, so the rest stay open points.
    const said =
      entry.status === 'answered'
        ? `${entry.mixed ? 'partly answered' : 'answered'}${entry.ids.length ? ` [${entry.ids.join(', ')}]` : ''}`
        : entry.status === 'open'
          ? entry.mixed
            ? 'partly open, partly not researched'
            : 'open'
          : 'not researched';
    return [`${kind}: ${said}`];
  });
  return `\n\n<research_covered>${parts.join(' · ')}</research_covered>`;
}

/** The writers' shared directive (system prompt, one line, so every writer's prompt stays the same). */
export const RESEARCH_COVERED_DIRECTIVE =
  'RESEARCH COVERED: <research_covered>, when present, says per question kind whether research answered it (with finding ids), left it open, or did not research it. State an open or unresearched cross-file point (callers, implementers, readers of a key, tests, uses of removed code) as an open question in reviewChecks, never as a guess.';

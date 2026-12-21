import { FINDING_REF } from './explanation-grounding';

/**
 * Inline term definitions (the Review Studio's dotted-underline terms). A section writer returns the few terms a
 * reviewer needs, keyed by a lowercase hyphenated id, and marks a term's first use in its text:
 *
 *     The queue keeps a [[retry-budget]] per worker.          shows the term's name
 *     Each worker spends its [[retry-budget|budget]] first.   shows the writer's words
 *
 * Parallel writers can define the same id, so the explanation keeps one review-level map (`ReviewGuide.terms`) with the
 * first definition, in section order (`mergeSectionTerms`). Fail closed: a marker whose id the map does not define reads
 * as plain text, never as a broken marker or a link to nothing. Markers inside code are left alone.
 *
 * The Educational style folds into this: it allows more terms per section. Explanations saved with `educationNotes`
 * keep their Background notes as they were.
 */

export interface ExplanationTerm {
  /** The term as a glossary names it. */
  name: string;
  /** One or two plain sentences: what it is and why it matters in this change. */
  text: string;
  /** The section whose writer defined it, when known: the definition links back to it. */
  sectionId?: string;
}
export type ExplanationTerms = Record<string, ExplanationTerm>;
/** A writer's terms for its own section, before they join the review's map. */
export type SectionTerms = Record<string, { name: string; text: string }>;

export const TERMS_PER_SECTION = 3;
export const EDUCATIONAL_TERMS_PER_SECTION = 5;
/** A ceiling for a saved map; a writer's cap keeps real explanations far below it. */
export const MAX_REVIEW_TERMS = 200;
const TERM_ID = /^[a-z][a-z0-9-]{0,59}$/;
const NAME_MAX = 80;
const TEXT_MAX = 600;
/** A marker's id and optional shown text. The text cannot hold brackets, bars or line breaks. */
const MARKER = /\[\[([a-z][a-z0-9-]{0,59})(?:\|([^[\]|\n]{1,120}))?\]\]/g;
/** The link a defined marker becomes for Markdown; components/Markdown.tsx renders it as the term. */
export const TERM_HREF_PREFIX = '#gnosis-term:';

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const clean = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max).trim() : '';

/** One definition, or undefined when it is not usable. */
function term(id: unknown, value: unknown): [string, { name: string; text: string }] | undefined {
  if (typeof id !== 'string' || !TERM_ID.test(id) || !record(value)) return undefined;
  const name = clean(value.name, NAME_MAX);
  const text = clean(value.text, TEXT_MAX);
  return name && text ? [id, { name, text }] : undefined;
}

/**
 * A writer's `terms`, cleaned: valid ids and non-empty names and texts, at most `cap`, the first of a repeated id. Also
 * reads a list of `{ id, name, text }`, which writers sometimes return instead of a map.
 */
export function normalizeSectionTerms(value: unknown, cap = TERMS_PER_SECTION): SectionTerms | undefined {
  const entries = Array.isArray(value)
    ? value.map((item) => (record(item) ? term(item.id, item) : undefined))
    : record(value)
      ? Object.entries(value).map(([id, item]) => term(id, item))
      : [];
  const result: SectionTerms = {};
  let count = 0;
  for (const entry of entries) {
    if (!entry || Object.hasOwn(result, entry[0])) continue;
    if (count++ >= cap) break;
    result[entry[0]] = entry[1];
  }
  return count ? result : undefined;
}

/** A saved review's map, cleaned. Undefined when it has no usable term, as explanations saved before terms. */
export function normalizeReviewTerms(value: unknown): ExplanationTerms | undefined {
  if (!record(value)) return undefined;
  const result: ExplanationTerms = {};
  let count = 0;
  for (const [id, item] of Object.entries(value)) {
    const entry = term(id, item);
    if (!entry || !record(item)) continue;
    if (count++ >= MAX_REVIEW_TERMS) break;
    const sectionId = typeof item.sectionId === 'string' && item.sectionId.length <= 200 ? item.sectionId : undefined;
    result[id] = { ...entry[1], ...(sectionId ? { sectionId } : {}) };
  }
  return count ? result : undefined;
}

/**
 * The review's map from its sections' terms, in section order. A repeated id keeps its first definition: parallel
 * writers can each define a term, and the first section to use it is where a reader meets it.
 */
export function mergeSectionTerms(
  sections: readonly { sectionId: string; terms?: SectionTerms | ExplanationTerms }[],
  base: ExplanationTerms = {}
): ExplanationTerms | undefined {
  const result: ExplanationTerms = { ...base };
  for (const { sectionId, terms } of sections)
    for (const [id, definition] of Object.entries(terms ?? {})) {
      if (Object.hasOwn(result, id) || Object.keys(result).length >= MAX_REVIEW_TERMS) continue;
      const entry = term(id, definition);
      if (entry) result[id] = { ...entry[1], sectionId };
    }
  return Object.keys(result).length ? result : undefined;
}

/** `retry-budget` as words, for a marker with neither a definition nor shown text. */
const humanize = (id: string) => id.replace(/-+/g, ' ');
/** Text placed in Markdown as written, not read as emphasis, code or a link. */
const literal = (text: string) => text.replace(/([\\`*_{}[\]()#+!<>|~])/g, '\\$1');

/**
 * A line split into text and inline code spans: a span opens with a run of backticks and closes at the next run of
 * the same length (CommonMark), so ``a ` b`` is one span. Odd indexes are code.
 */
export function splitCodeSpans(line: string): string[] {
  const parts: string[] = [];
  let text = 0;
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let run = i;
    while (line[run] === '`') run++;
    const length = run - i;
    // The closing run: the next run of exactly `length` backticks.
    let close = -1;
    for (let j = run; j < line.length; ) {
      if (line[j] !== '`') {
        j++;
        continue;
      }
      let end = j;
      while (line[end] === '`') end++;
      if (end - j === length) {
        close = j;
        break;
      }
      j = end;
    }
    if (close < 0) {
      // No closing run: the backticks are text.
      i = run;
      continue;
    }
    parts.push(line.slice(text, i), line.slice(i, close + length));
    i = text = close + length;
  }
  parts.push(line.slice(text));
  return parts;
}

/**
 * Runs `replace` on the text outside code, line by line: fenced blocks, indented code blocks (four spaces or a tab
 * after a blank line, outside a list) and inline code spans.
 */
function outsideCode(markdown: string, replace: (text: string) => string): string {
  return markdown.includes('[[') ? replaceOutsideCode(markdown, replace) : markdown;
}

/** `replace` run on the Markdown outside code (fences, indented blocks, inline spans), line by line. */
export function replaceOutsideCode(markdown: string, replace: (text: string) => string): string {
  let fence: string | undefined;
  let list = false;
  let indented = false;
  let previousBlank = true;
  return markdown
    .split('\n')
    .map((line) => {
      const blank = !line.trim();
      const wasBlank = previousBlank;
      previousBlank = blank;
      const open = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})/.exec(line);
      if (fence) {
        if (open && open[1][0] === fence[0] && open[1].length >= fence.length && !line.slice(open[0].length).trim())
          fence = undefined;
        return line;
      }
      if (open) {
        fence = open[1];
        return line;
      }
      const deep = /^(?: {4}|\t)/.test(line);
      if (blank) return line;
      // An indented block continues while its lines stay indented; it starts only after a blank line, outside a list.
      indented = deep && (indented || (wasBlank && !list));
      if (indented) return line;
      if (/^[ \t]{0,3}(?:[-*+]|\d+[.)])[ \t]/.test(line)) list = true;
      else if (!deep && !/^[ \t]/.test(line)) list = false;
      return splitCodeSpans(line)
        .map((part, index) => (index % 2 ? part : replace(part)))
        .join('');
    })
    .join('\n');
}

/**
 * Markdown with its markers resolved: a defined term becomes a link the Markdown renderer shows as the term (its shown
 * text, else its name); an undefined one becomes its shown text, else its id as words. Fail closed.
 */
export function termMarkdown(markdown: string, terms: ExplanationTerms | undefined): string {
  return outsideCode(markdown, (text) =>
    text.replace(MARKER, (_, id: string, shown?: string) => {
      const definition = terms && Object.hasOwn(terms, id) ? terms[id] : undefined;
      const label = literal(shown?.trim() || definition?.name || humanize(id));
      return definition ? `[${label}](${TERM_HREF_PREFIX}${id})` : label;
    })
  );
}

/**
 * Text with its markers as plain words, for chat, search and other places that are not the reader. The cross-check's
 * Unconfirmed marks (lib/narrative-review.ts) go too, and so do finding references (`[F3]`) when the explanation saved
 * findings; without findings, `[F3]` is just text.
 */
export function plainTermText(markdown: string, terms?: ExplanationTerms, findings?: readonly unknown[]): string {
  let plain = markdown.replace(/\s?\[Unconfirmed\]\(#gnosis-check:\d+\)/g, '');
  if (findings?.length && /\[F\d/.test(plain))
    plain = replaceOutsideCode(plain, (text) => text.replace(new RegExp(`\\s?${FINDING_REF.source}`, 'g'), ''));
  return outsideCode(plain, (text) =>
    text.replace(MARKER, (_, id: string, shown?: string) => {
      const definition = terms && Object.hasOwn(terms, id) ? terms[id] : undefined;
      return shown?.trim() || definition?.name || humanize(id);
    })
  );
}

/** The term ids a text marks, in order, outside code. */
export function termIdsIn(markdown: string): string[] {
  const ids: string[] = [];
  outsideCode(markdown, (text) => {
    for (const match of text.matchAll(MARKER)) ids.push(match[1]);
    return text;
  });
  return ids;
}

/** The writer's directive: which terms to define, the marker syntax and the cap. */
export function termsDirective(educational: boolean): string {
  const cap = educational ? EDUCATIONAL_TERMS_PER_SECTION : TERMS_PER_SECTION;
  return `TERMS — terms, narrative
Define only the terms a reviewer needs to follow this section: a domain concept, a named pattern, or a project-specific name the section relies on that a competent engineer new to this subsystem may not know. Skip common programming words and names the code makes obvious.
- At most ${cap} terms in this section. Most sections need none or one.${educational ? '\n- Educational style: define the concepts the change assumes, so a reader new to this area can follow. Keep each definition tied to this code; do not write a tutorial.' : ''}
- Return them in "terms", keyed by a lowercase hyphenated id: {"retry-budget": {"name": "Retry budget", "text": "One or two plain sentences: what it is and why it matters in this change."}}. Return {} when no term is needed.
- Mark a term where the text first uses it: [[retry-budget]] shows its name, [[retry-budget|retry budgets]] shows your words. Mark each term once. Never mark inside code, an excerpt fence or a heading.
- A definition supplements the sentence. The sentence must make sense without it: keep an essential assumption or qualification in the text.
- Another section can define the same concept: use the same id for it.
`;
}

/**
 * A local Update keeps sections whose code did not change (src/main.ts `previousLocalSections`). They keep the terms
 * they define or mark, from the previous explanation's map; numberSections gives kept sections the first ids, so a
 * term's section moves with it. A term whose section is not kept, but that a kept section marks, keeps its definition
 * without the link.
 */
export function carriedTerms(
  previous: unknown,
  kept: readonly { id: string; narrative: string; details?: string }[],
  /** Each kept section's new id by its earlier one, when they are not numbered first (an update after a push). */
  placed?: ReadonlyMap<string, string>
): ExplanationTerms | undefined {
  const terms = normalizeReviewTerms(previous);
  if (!terms) return undefined;
  const ids = placed ?? new Map(kept.map((slide, index) => [slide.id, `slide-${index + 1}`]));
  const used = new Set(kept.flatMap((slide) => termIdsIn(`${slide.narrative}\n${slide.details ?? ''}`)));
  const result: ExplanationTerms = {};
  for (const [id, definition] of Object.entries(terms)) {
    const sectionId = definition.sectionId ? ids.get(definition.sectionId) : undefined;
    if (sectionId || used.has(id))
      result[id] = { name: definition.name, text: definition.text, ...(sectionId ? { sectionId } : {}) };
  }
  return Object.keys(result).length ? result : undefined;
}

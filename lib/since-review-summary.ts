import { buildGroundingMaterial, checkGrounding, splitSentences } from './explanation-grounding';
import { parseModelJson } from './json-repair';
import { checkProseMeaning, meaningSources } from './prose-meaning-checks';
import type { Effort } from './effort';
import type { GenerateOptions } from './provider';
import type { InterdiffHunk } from './since-review';
import type { ModelId } from './types';

/**
 * The generated summary of "Changes since your review" (docs/since-your-review.md, design §3): one or two sentences
 * per changed section, from the section's comparison since the review and its current text, in one model call for all
 * of them. The sentences are checked before they show (fail closed):
 *
 * - Grounding (lib/explanation-grounding.ts): every name, path and literal must be in the comparison.
 * - Meaning (lib/prose-meaning-checks.ts): every number must be in the comparison or the section's text, and modal,
 *   condition, negation, hedge and strengthener words must come from their prose.
 * - At most two sentences, of reasonable length.
 *
 * A sentence that fails, or that the model gives as unknown, reads "Can't tell what this change is for". A call that
 * fails or times out shows nothing more: the facts line stays. Summaries are cached by the subject, the baseline, the
 * head and the section's stable id (`summaryCacheKey`), so an explanation updated at the same head keeps them.
 */

export { CANT_TELL } from './since-review';
/** What the model answers for a section it cannot explain from its comparison. */
const UNKNOWN = 'UNKNOWN';
const MAX_SENTENCES = 2;
const MAX_LENGTH = 400;

export interface SummarySection {
  /** The section's stable id. */
  id: string;
  title: string;
  /** The section's current text. */
  text: string;
  /** Its comparison since the review, file by file. */
  hunks: readonly { path: string; hunk: InterdiffHunk }[];
}

export const summaryCacheKey = (key: { subject: string; baseline: string; head: string; section: string }) =>
  JSON.stringify(['since-review-summary', 1, key.subject, key.baseline, key.head, key.section]);

/** A section's comparison as unified diff text, file by file. */
export function sectionPatch(hunks: SummarySection['hunks']): string {
  const out: string[] = [];
  let path: string | undefined;
  for (const { path: file, hunk } of hunks) {
    if (file !== path) {
      out.push(`--- a/${file}`, `+++ b/${file}`);
      path = file;
    }
    out.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@${hunk.context ? ` ${hunk.context}` : ''}`);
    for (const row of hunk.rows) out.push(`${row.type}${row.text}`);
  }
  return out.join('\n');
}

export const SUMMARY_SYSTEM_PROMPT = `You summarize what changed in a pull request since a reviewer last reviewed it.

For each section you get its title, the explanation text the reviewer reads (which describes the pull request as a whole), and the diff of that section's code since the review (the interdiff). Lines starting with "-" were in the code at the review; lines starting with "+" are in the code now.

For each section, write one or two short plain sentences, at most 50 words in all, that say what the interdiff changes: which value, name, condition, call or branch went from what to what. Rules:
- Describe only what the interdiff shows. The explanation text is background: never claim it changed, and never repeat its claims as if they were the change.
- Name code exactly as the interdiff writes it, in backticks. Use numbers only as they appear in the interdiff.
- Do not guess why the change was made, what it fixes or what it affects beyond the lines shown.
- Do not use "should", "must", "always", "never", "only", "probably", "likely" or other hedges and judgments. Describe the change with verbs such as adds, removes, renames, moves, changes, reformats.
- If the change moves, reformats or renames code, say what moved, was reformatted or was renamed, and that the code itself stays the same.
- For a long change, name the most important parts; do not list every line.
- If the interdiff alone does not show what the change does, answer exactly "${UNKNOWN}" for that section.

Answer with JSON only: {"sections":[{"id":"<section id>","summary":"<one or two sentences, or ${UNKNOWN}>"}]}`;

export const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    sections: {
      type: 'array',
      items: { type: 'object', properties: { id: { type: 'string' }, summary: { type: 'string' } }, required: ['id', 'summary'], additionalProperties: false },
    },
  },
  required: ['sections'],
  additionalProperties: false,
} as const;

export function summaryContent(sections: readonly SummarySection[]): string {
  return sections
    .map((section) =>
      [`<section id="${section.id}">`, `<title>${section.title}</title>`, `<explanation_text>\n${section.text}\n</explanation_text>`, `<interdiff>\n${sectionPatch(section.hunks)}\n</interdiff>`, '</section>'].join('\n')
    )
    .join('\n\n');
}

/** The model's answer, by section id: its text, or undefined for a section it left out or answered badly. */
export function parseSummaries(response: string, ids: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  let value: unknown;
  try {
    value = parseModelJson(response);
  } catch {
    return out;
  }
  const list = (value as { sections?: unknown } | null)?.sections;
  if (!Array.isArray(list)) return out;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, summary } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || typeof summary !== 'string' || !ids.includes(id) || out.has(id)) continue;
    out.set(id, summary.trim());
  }
  return out;
}

/** Why a sentence may not show, or undefined when it passes. */
export type SummaryRejection = 'unknown' | 'empty' | 'too-long' | 'ungrounded' | 'meaning';

/**
 * Checks one section's summary against its comparison and text. Returns the reason it may not show; undefined when
 * it may.
 */
export function checkSummary(summary: string, section: SummarySection): SummaryRejection | undefined {
  const text = summary.trim();
  if (!text) return 'empty';
  if (/^\W*unknown\W*$/i.test(text)) return 'unknown';
  if (text.length > MAX_LENGTH || splitSentences(text).length > MAX_SENTENCES) return 'too-long';
  const patch = sectionPatch(section.hunks);
  // Every line of the comparison counts as code, removed ones too (a summary may name what was there at the review),
  // and so does each hunk header's context, which names the enclosing definition.
  const byFile = new Map<string, string[]>();
  for (const { path, hunk } of section.hunks)
    byFile.set(path, [...(byFile.get(path) ?? []), ...(hunk.context ? [hunk.context] : []), ...hunk.rows.map((row) => row.text)]);
  const material = buildGroundingMaterial({
    diff: [...byFile].map(([filePath, lines]) => ({ filePath, content: lines.map((line) => ` ${line}`).join('\n') })),
  });
  if (checkGrounding(text, material).length) return 'ungrounded';
  // The comparison's own words (its code, comments and docs) and the section's text may support condition, negation
  // and modal words; numbers must come from them too.
  const lines = [...byFile.values()].flat();
  const sources = meaningSources(`${patch}\n<context>\n${lines.join('\n')}\n${section.text}\n</context>`);
  if (checkProseMeaning('', text, { sources, mode: 'narrow' })) return 'meaning';
  return undefined;
}

/** One section's outcome: a checked sentence, or "Can't tell" (with why). */
export type SummaryOutcome = { kind: 'ready'; text: string } | { kind: 'cant-tell'; reason: SummaryRejection | 'missing' };

export interface SummarizeOptions {
  model: ModelId;
  effort?: Effort;
  signal?: AbortSignal;
  generate: (options: GenerateOptions) => Promise<string>;
}

/** One call for every section; each answer checked. A failed call rejects: the caller keeps the facts line alone. */
export async function summarizeSections(sections: readonly SummarySection[], options: SummarizeOptions): Promise<Map<string, SummaryOutcome>> {
  const out = new Map<string, SummaryOutcome>();
  if (!sections.length) return out;
  const response = await options.generate({
    usageKind: 'since-review',
    model: options.model,
    ...(options.effort ? { effort: options.effort } : {}),
    thinking: false,
    isolated: true,
    signal: options.signal,
    systemPrompt: SUMMARY_SYSTEM_PROMPT,
    content: summaryContent(sections),
  });
  options.signal?.throwIfAborted();
  const answers = parseSummaries(
    response,
    sections.map((section) => section.id)
  );
  for (const section of sections) {
    const answer = answers.get(section.id);
    if (answer === undefined) {
      out.set(section.id, { kind: 'cant-tell', reason: 'missing' });
      continue;
    }
    const rejection = checkSummary(answer, section);
    out.set(section.id, rejection ? { kind: 'cant-tell', reason: rejection } : { kind: 'ready', text: answer });
  }
  return out;
}

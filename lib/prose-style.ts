/**
 * The shared prose style for every prompt that writes text a reader sees: section writers, the overview, the planner,
 * grounding rewrites, diagram text and the explainer. Two blocks, kept short because models follow short rules better:
 * - `PROSE_FORM_RULES`: paragraphs or lists, for the writers of Markdown prose fields (narrative, details, summary).
 *   Passes that edit finished text (grounding rewrites, refinement) do not get it: they keep unchanged text as it is;
 * - `PROSE_STYLE_RULES`: sentence rules from ASD-STE100 Simplified Technical English, pragmatic mode (domain words stay).
 * `lib/prose-style-check.ts` measures the same rules on finished text, with no model.
 */

export const PROSE_FORM_RULES = `FORM — all prose fields (narratives, details, summary)
- Write short, connected paragraphs. Each paragraph carries one idea from cause to consequence. Link the steps with words such as "because", "so", "then" and "as a result".
- Use a bullet list only for parallel items: ordered steps, a set of files, independent options or risks, or three or more things of the same kind. Never split one line of reasoning into bullets.
- Use a table only for a real mapping or comparison.
- "What to check" (reviewFocus and reviewChecks) stays a checklist.`;

export const PROSE_STYLE_RULES = `SIMPLE ENGLISH (ASD-STE100, pragmatic: technical names stay)
- At most 25 words per sentence. Backticked code and numbers count as one word. Give one new fact per sentence.
- One topic per paragraph, at most six sentences.
- Use the active voice and the simple present, past or future. No present perfect. Use an "-ing" word only as a noun, never as a verb.
- Use a verb for an action: "compress the file", not "perform compression of the file".
- Use only the modals can, will and must. Never write should, would, may, might or could: a requirement becomes "must", and a possibility becomes "can" or a plain fact.
- Give each thing one name, and keep it. Do not rotate synonyms.
- Keep articles and "that". No telegraph style, no contractions.
- No semicolons: write two sentences.
- Use a single verb, not a phrasal verb: "configure", not "set up".
- Write "for example" and "that is", never "e.g." or "i.e.". Do not write "etc.": name the items.
- No hedges, filler or sales words.
- Never change code, identifiers, commands, quoted errors or \`backticked\` text.`;

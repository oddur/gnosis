import fs from 'node:fs';
import path from 'node:path';
import { BASELINE_RECIPE } from '../../lib/explanation-shape';
import { REVIEW_OVERVIEW_DIRECTIVE, SLIDE_NARRATIVE_DIRECTIVE } from '../../lib/review-overview';

/**
 * Variants: a way to try other explanation directives without editing code. A variant is a JSON file in
 * evals/comprehension-variants/<name>.json (or any path given to --variant), with at least one of three fields:
 *
 *   { "description": "Answer first", "overviewDirective": "{{BASELINE}}\nANSWER FIRST: …" }
 *
 * - `overviewDirective` replaces REVIEW_OVERVIEW_DIRECTIVE (lib/review-overview.ts): the planner's prompt, which drafts
 *   the overview, and the final overview pass's.
 * - `writerDirective` replaces SLIDE_NARRATIVE_DIRECTIVE (lib/review-overview.ts), the section writer's prose
 *   directive for its narrative.
 * - `sectionRecipe` replaces BASELINE_RECIPE (lib/explanation-shape.ts) wherever it is: the writer's recipe, and the
 *   planner's, which plans the sections by it.
 *
 * In each, `{{BASELINE}}` stands for today's text, so a variant can add to it rather than restate it. The eval
 * applies the variant where the model calls go out, so no pipeline code changes. "baseline" (the default) changes
 * nothing.
 */
export const VARIANTS_DIR = path.resolve(__dirname, '../../evals/comprehension-variants');
export const BASELINE_VARIANT = 'baseline';

/** The variant fields, and the text each one replaces. */
export const VARIANT_TARGETS = {
  overviewDirective: REVIEW_OVERVIEW_DIRECTIVE,
  writerDirective: SLIDE_NARRATIVE_DIRECTIVE,
  sectionRecipe: BASELINE_RECIPE,
} as const;
export type VariantField = keyof typeof VARIANT_TARGETS;
export const VARIANT_FIELDS = Object.keys(VARIANT_TARGETS) as VariantField[];

export interface Variant extends Partial<Record<VariantField, string>> {
  name: string;
  description: string;
}

/** Checks a variant's JSON and expands {{BASELINE}}. Throws on anything malformed. */
export function parseVariant(name: string, value: unknown): Variant {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`Variant ${name}: not a JSON object`);
  const item = value as Record<string, unknown>;
  const unknown = Object.keys(item).filter(
    (key) => key !== 'description' && !VARIANT_FIELDS.includes(key as VariantField)
  );
  if (unknown.length) throw new Error(`Variant ${name}: unknown field ${unknown.join(', ')}`);
  const variant: Variant = { name, description: typeof item.description === 'string' ? item.description : '' };
  for (const field of VARIANT_FIELDS) {
    const text = item[field];
    if (text === undefined) continue;
    if (typeof text !== 'string' || !text.trim()) throw new Error(`Variant ${name}: "${field}" must be text`);
    variant[field] = text.replaceAll('{{BASELINE}}', VARIANT_TARGETS[field]);
  }
  if (!VARIANT_FIELDS.some((field) => variant[field]))
    throw new Error(`Variant ${name}: set at least one of ${VARIANT_FIELDS.join(', ')}`);
  return variant;
}

/** The variant by name (a file in VARIANTS_DIR) or by path to a .json file. */
export function loadVariant(nameOrPath: string = BASELINE_VARIANT, dir = VARIANTS_DIR): Variant {
  if (nameOrPath === BASELINE_VARIANT) return { name: BASELINE_VARIANT, description: "Today's directives" };
  const file = nameOrPath.endsWith('.json') ? path.resolve(nameOrPath) : path.join(dir, `${nameOrPath}.json`);
  if (!fs.existsSync(file)) {
    const names = fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((entry) => entry.endsWith('.json'))
          .map((entry) => entry.slice(0, -5))
          .sort()
      : [];
    throw new Error(`No variant ${nameOrPath}. Variants: ${[BASELINE_VARIANT, ...names].join(', ')}`);
  }
  return parseVariant(path.basename(file, '.json'), JSON.parse(fs.readFileSync(file, 'utf8')));
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A system prompt with the variant applied, and the fields it applied. All targets are replaced in one pass, so text
 * a field puts in is never replaced again by another field.
 */
export function applyVariant(
  systemPrompt: string,
  variant: Variant
): { systemPrompt: string; applied: VariantField[] } {
  const fields = VARIANT_FIELDS.filter((field) => variant[field] && systemPrompt.includes(VARIANT_TARGETS[field]));
  if (!fields.length) return { systemPrompt, applied: [] };
  const byTarget = new Map<string, string>(fields.map((field) => [VARIANT_TARGETS[field], variant[field] as string]));
  const pattern = new RegExp(fields.map((field) => escape(VARIANT_TARGETS[field])).join('|'), 'g');
  return { systemPrompt: systemPrompt.replace(pattern, (match) => byTarget.get(match) ?? match), applied: fields };
}

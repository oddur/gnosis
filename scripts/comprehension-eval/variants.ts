import fs from 'node:fs';
import path from 'node:path';
import { REVIEW_OVERVIEW_DIRECTIVE } from '../../lib/review-overview';

/**
 * Variants: a way to try another overview directive without editing code. A variant is a JSON file in
 * evals/comprehension-variants/<name>.json (or any path given to --variant):
 *
 *   { "description": "Answer first", "overviewDirective": "CHANGE OVERVIEW — summary\n…" }
 *
 * `overviewDirective` replaces the app's REVIEW_OVERVIEW_DIRECTIVE (lib/review-overview.ts) in every system prompt
 * that holds it: the planner's, which drafts the overview, and the final overview pass's. `{{BASELINE}}` in it stands
 * for today's directive, so a variant can add to it rather than restate it. The eval applies it where the model
 * calls go out, so no pipeline code changes. "baseline" (the default) changes nothing.
 */
export const VARIANTS_DIR = path.resolve(__dirname, '../../evals/comprehension-variants');
export const BASELINE_VARIANT = 'baseline';

export interface Variant {
  name: string;
  description: string;
  /** The directive that replaces REVIEW_OVERVIEW_DIRECTIVE, with {{BASELINE}} expanded. Unset for the baseline. */
  overviewDirective?: string;
}

/** Checks a variant's JSON. Throws on anything malformed. */
export function parseVariant(name: string, value: unknown): Variant {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`Variant ${name}: not a JSON object`);
  const item = value as Record<string, unknown>;
  const known = new Set(['description', 'overviewDirective']);
  const unknown = Object.keys(item).filter((key) => !known.has(key));
  if (unknown.length) throw new Error(`Variant ${name}: unknown field ${unknown.join(', ')}`);
  if (typeof item.overviewDirective !== 'string' || !item.overviewDirective.trim())
    throw new Error(`Variant ${name}: "overviewDirective" is required`);
  return {
    name,
    description: typeof item.description === 'string' ? item.description : '',
    overviewDirective: item.overviewDirective.replaceAll('{{BASELINE}}', REVIEW_OVERVIEW_DIRECTIVE),
  };
}

/** The variant by name (a file in VARIANTS_DIR) or by path to a .json file. */
export function loadVariant(nameOrPath: string = BASELINE_VARIANT, dir = VARIANTS_DIR): Variant {
  if (nameOrPath === BASELINE_VARIANT) return { name: BASELINE_VARIANT, description: "Today's overview directive" };
  const file = nameOrPath.endsWith('.json') ? path.resolve(nameOrPath) : path.join(dir, `${nameOrPath}.json`);
  if (!fs.existsSync(file)) {
    const names = fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((entry) => entry.endsWith('.json'))
          .map((entry) => entry.slice(0, -5))
      : [];
    throw new Error(`No variant ${nameOrPath}. Variants: ${[BASELINE_VARIANT, ...names].join(', ')}`);
  }
  return parseVariant(path.basename(file, '.json'), JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** A system prompt with the variant applied, and whether it held the directive. */
export function applyVariant(systemPrompt: string, variant: Variant): { systemPrompt: string; replaced: boolean } {
  if (!variant.overviewDirective || !systemPrompt.includes(REVIEW_OVERVIEW_DIRECTIVE))
    return { systemPrompt, replaced: false };
  const directive = variant.overviewDirective;
  return { systemPrompt: systemPrompt.replaceAll(REVIEW_OVERVIEW_DIRECTIVE, () => directive), replaced: true };
}

import fs from 'node:fs';
import path from 'node:path';
import {
  isExplanationShape,
  isShapeChoice,
  MAX_EXTRA_SHAPES,
  type ExplanationShape,
  type ShapeChoice,
  type ShapeInfo,
} from '../lib/explanation-shape';

/**
 * The shape eval (docs/explanation-shapes.md): a labelled set of changes, the planner's detection for each, and the
 * hits and confusions. The set file is JSON: `{ "cases": [ ... ] }`. Each case names its change by `prUrl` (read with
 * the GitHub CLI) or `diffPath` (a unified diff file, relative to the set file), and its labels. The shipped set is
 * synthetic: every diff, title and description in it was written for the set (docs/explanation-shapes.md).
 */
export const DEFAULT_SET = path.resolve(__dirname, '../tests/fixtures/shape-eval.json');

/** What a case tests: a clear case of one label, a deliberately ambiguous one, or a trap (a misleading title or description). */
export const SHAPE_EVAL_KINDS = ['clear', 'ambiguous', 'trap'] as const;
export type ShapeEvalKind = (typeof SHAPE_EVAL_KINDS)[number];

export interface ShapeEvalCase {
  /** A unique name, shown in the report. A case's diff file is `shape-eval/<id>.diff`. */
  id?: string;
  prUrl?: string;
  diffPath?: string;
  /** Shown in the report; a diff file's title for the planner. Defaults to the URL or path. */
  title?: string;
  /** A diff file's PR description for the planner. A `prUrl` case reads the PR's own. */
  description?: string;
  /** The primary shape the change should get, or "general" when no shape should apply. */
  expectedPrimary: ShapeChoice;
  /** The extra shapes it should get; none by default. */
  expectedExtras?: ExplanationShape[];
  /** Other primaries that reasonable people could pick: the report counts them as acceptable, not as a confusion. */
  acceptablePrimary?: ShapeChoice[];
  /** One line on why the labels are right, for whoever audits them. */
  why?: string;
  kind?: ShapeEvalKind;
  /**
   * The case has no extras, and a second shape whose entry test passes only in a minor way must not be added. The
   * report counts these cases' unexpected extras separately, as extras precision.
   */
  noExtras?: boolean;
}

/** Reads and checks a set file. Throws with the case's number when a case is not valid. */
export function loadShapeEvalSet(file = DEFAULT_SET): ShapeEvalCase[] {
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as { cases?: unknown };
  if (!Array.isArray(value.cases)) throw new Error(`${file}: "cases" must be a list`);
  const ids = new Set<string>();
  return value.cases.map((raw, index) => {
    const item = raw as Partial<ShapeEvalCase>;
    const where = `${file}: case ${index + 1}${item.id ? ` (${item.id})` : ''}`;
    if (item.id !== undefined) {
      if (typeof item.id !== 'string' || !item.id) throw new Error(`${where}: "id" must be a name`);
      if (ids.has(item.id)) throw new Error(`${where}: "id" is used twice`);
      ids.add(item.id);
    }
    if (!item.prUrl === !item.diffPath) throw new Error(`${where}: give one of "prUrl" or "diffPath"`);
    if (!isShapeChoice(item.expectedPrimary)) throw new Error(`${where}: "expectedPrimary" must be "general" or a shape`);
    const extras = item.expectedExtras ?? [];
    if (!Array.isArray(extras) || !extras.every(isExplanationShape)) throw new Error(`${where}: "expectedExtras" must list shapes`);
    if (extras.length > MAX_EXTRA_SHAPES) throw new Error(`${where}: at most ${MAX_EXTRA_SHAPES} "expectedExtras"`);
    if (new Set(extras).size < extras.length || extras.includes(item.expectedPrimary as ExplanationShape))
      throw new Error(`${where}: "expectedExtras" repeats a shape`);
    // General has no extras: without a primary shape, detection drops them (resolveShapeDetection).
    if (item.expectedPrimary === 'general' && extras.length) throw new Error(`${where}: a "general" case has no "expectedExtras"`);
    const acceptable = item.acceptablePrimary ?? [];
    if (!Array.isArray(acceptable) || !acceptable.every(isShapeChoice) || acceptable.includes(item.expectedPrimary))
      throw new Error(`${where}: "acceptablePrimary" must list other shapes or "general"`);
    // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare -- JSON input: only a real true counts
    if (item.noExtras !== undefined && (item.noExtras !== true || extras.length))
      throw new Error(`${where}: "noExtras" is true, and only on a case with no "expectedExtras"`);
    if (item.kind !== undefined && !SHAPE_EVAL_KINDS.includes(item.kind)) throw new Error(`${where}: "kind" must be ${SHAPE_EVAL_KINDS.join(', ')}`);
    return {
      ...item,
      ...(item.diffPath ? { diffPath: path.resolve(path.dirname(file), item.diffPath) } : {}),
      expectedPrimary: item.expectedPrimary,
      expectedExtras: extras,
      ...(acceptable.length ? { acceptablePrimary: acceptable } : {}),
    };
  });
}

export interface ShapeEvalResult {
  name: string;
  expectedPrimary: ShapeChoice;
  expectedExtras: ExplanationShape[];
  acceptablePrimary?: ShapeChoice[];
  /** A no-extras case (`ShapeEvalCase.noExtras`): its unexpected extras are also reported on their own. */
  noExtras?: boolean;
  /** Undefined when the planner call failed. */
  detected?: ShapeInfo;
  error?: string;
}

/**
 * The hits and confusions: primary accuracy, a confusion table (expected → detected) and extras found or missed. A
 * primary from the case's `acceptablePrimary` counts as right, is marked OK, and is not a confusion. Its extras are then
 * scored against the expected primary and extras, less the detected primary. No-extras cases get their own line: how
 * many came back with no unexpected extra, and which extras were added.
 */
export function scoreShapeEval(results: readonly ShapeEvalResult[]): string {
  const lines: string[] = [];
  const done = results.filter((result) => result.detected);
  let hits = 0,
    acceptable = 0;
  const confusions = new Map<string, number>();
  let extraHits = 0,
    extraMissed = 0,
    extraWrong = 0;
  let noExtrasDone = 0,
    noExtrasClean = 0;
  const noExtrasAdded = new Map<string, number>();
  for (const result of results) {
    if (!result.detected) {
      lines.push(`ERROR  ${result.name}: ${result.error ?? 'no answer'}`);
      continue;
    }
    const primary: ShapeChoice = result.detected.primary ?? 'general';
    const exact = primary === result.expectedPrimary;
    const alternative = !exact && (result.acceptablePrimary ?? []).includes(primary);
    const hit = exact || alternative;
    if (hit) hits++;
    if (alternative) acceptable++;
    if (!hit) confusions.set(`${result.expectedPrimary} → ${primary}`, (confusions.get(`${result.expectedPrimary} → ${primary}`) ?? 0) + 1);
    const extras = result.detected.extras;
    // With an acceptable primary, the expected primary may come back as an extra: a swapped primary and extra is
    // not a second mistake. General is never an extra.
    const expectedExtras: ShapeChoice[] = alternative
      ? [result.expectedPrimary, ...result.expectedExtras].filter((shape) => shape !== primary && shape !== 'general')
      : result.expectedExtras;
    extraHits += extras.filter((extra) => expectedExtras.includes(extra)).length;
    extraMissed += expectedExtras.filter((extra) => !(extras as ShapeChoice[]).includes(extra)).length;
    const unexpected = extras.filter((extra) => !expectedExtras.includes(extra));
    extraWrong += unexpected.length;
    if (result.noExtras) {
      noExtrasDone++;
      if (!unexpected.length) noExtrasClean++;
      for (const extra of unexpected) noExtrasAdded.set(extra, (noExtrasAdded.get(extra) ?? 0) + 1);
    }
    const reason = result.detected.primary ? result.detected.reasons[result.detected.primary] : undefined;
    lines.push(
      `${exact ? 'HIT  ' : alternative ? 'OK   ' : 'MISS '}  ${result.name}: expected ${result.expectedPrimary}${result.expectedExtras.length ? ` + ${result.expectedExtras.join(', ')}` : ''}, detected ${primary}${extras.length ? ` + ${extras.join(', ')}` : ''}${reason ? ` (${reason})` : ''}`
    );
  }
  lines.push('');
  lines.push(
    `Primary: ${hits} of ${done.length} right${acceptable ? `, ${acceptable} of them an acceptable alternative` : ''}${results.length > done.length ? ` (${results.length - done.length} failed)` : ''}.`
  );
  lines.push(`Extras: ${extraHits} found, ${extraMissed} missed, ${extraWrong} not expected.`);
  if (noExtrasDone) {
    const added = [...noExtrasAdded].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([shape, count]) => `${shape} ${count}`);
    lines.push(
      `Extras precision (no-extras cases): ${noExtrasClean} of ${noExtrasDone} with no unexpected extra${added.length ? `; added: ${added.join(', ')}` : ''}.`
    );
  }
  if (confusions.size) {
    lines.push('Confusions (expected → detected):');
    for (const [pair, count] of [...confusions].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) lines.push(`  ${pair}: ${count}`);
  }
  return lines.join('\n');
}

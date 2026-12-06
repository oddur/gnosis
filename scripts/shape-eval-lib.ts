import fs from 'node:fs';
import path from 'node:path';
import { isExplanationShape, isShapeChoice, type ExplanationShape, type ShapeChoice, type ShapeInfo } from '../lib/explanation-shape';

/**
 * The shape eval (docs/explanation-shapes.md): a labelled set of changes, the planner's detection for each, and the
 * hits and confusions. The set file is JSON: `{ "cases": [ ... ] }`. Each case names its change by `prUrl` (read with
 * the GitHub CLI) or `diffPath` (a unified diff file, relative to the set file), and its labels.
 */
export const DEFAULT_SET = path.resolve(__dirname, '../tests/fixtures/shape-eval.json');

export interface ShapeEvalCase {
  prUrl?: string;
  diffPath?: string;
  /** Shown in the report; a diff file's title for the planner. Defaults to the URL or path. */
  title?: string;
  /** The primary shape the change should get, or "general" when no shape should apply. */
  expectedPrimary: ShapeChoice;
  /** The extra shapes it should get; none by default. */
  expectedExtras?: ExplanationShape[];
}

/** Reads and checks a set file. Throws with the case's number when a case is not valid. */
export function loadShapeEvalSet(file = DEFAULT_SET): ShapeEvalCase[] {
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as { cases?: unknown };
  if (!Array.isArray(value.cases)) throw new Error(`${file}: "cases" must be a list`);
  return value.cases.map((raw, index) => {
    const item = raw as Partial<ShapeEvalCase>;
    const where = `${file}: case ${index + 1}`;
    if (!item.prUrl === !item.diffPath) throw new Error(`${where}: give one of "prUrl" or "diffPath"`);
    if (!isShapeChoice(item.expectedPrimary)) throw new Error(`${where}: "expectedPrimary" must be "general" or a shape`);
    const extras = item.expectedExtras ?? [];
    if (!Array.isArray(extras) || !extras.every(isExplanationShape)) throw new Error(`${where}: "expectedExtras" must list shapes`);
    return {
      ...item,
      ...(item.diffPath ? { diffPath: path.resolve(path.dirname(file), item.diffPath) } : {}),
      expectedPrimary: item.expectedPrimary,
      expectedExtras: extras,
    } as ShapeEvalCase;
  });
}

export interface ShapeEvalResult {
  name: string;
  expectedPrimary: ShapeChoice;
  expectedExtras: ExplanationShape[];
  /** Undefined when the planner call failed. */
  detected?: ShapeInfo;
  error?: string;
}

/** The hits and confusions: primary accuracy, a confusion table (expected → detected) and extras found or missed. */
export function scoreShapeEval(results: readonly ShapeEvalResult[]): string {
  const lines: string[] = [];
  const done = results.filter((result) => result.detected);
  let hits = 0;
  const confusions = new Map<string, number>();
  let extraHits = 0,
    extraMissed = 0,
    extraWrong = 0;
  for (const result of results) {
    if (!result.detected) {
      lines.push(`ERROR  ${result.name}: ${result.error ?? 'no answer'}`);
      continue;
    }
    const primary: ShapeChoice = result.detected.primary ?? 'general';
    const hit = primary === result.expectedPrimary;
    if (hit) hits++;
    else confusions.set(`${result.expectedPrimary} → ${primary}`, (confusions.get(`${result.expectedPrimary} → ${primary}`) ?? 0) + 1);
    const extras = result.detected.extras;
    extraHits += extras.filter((extra) => result.expectedExtras.includes(extra)).length;
    extraMissed += result.expectedExtras.filter((extra) => !extras.includes(extra)).length;
    extraWrong += extras.filter((extra) => !result.expectedExtras.includes(extra)).length;
    const reason = result.detected.primary ? result.detected.reasons[result.detected.primary] : undefined;
    lines.push(
      `${hit ? 'HIT  ' : 'MISS '}  ${result.name}: expected ${result.expectedPrimary}${result.expectedExtras.length ? ` + ${result.expectedExtras.join(', ')}` : ''}, detected ${primary}${extras.length ? ` + ${extras.join(', ')}` : ''}${reason ? ` (${reason})` : ''}`
    );
  }
  lines.push('');
  lines.push(`Primary: ${hits} of ${done.length} right${results.length > done.length ? ` (${results.length - done.length} failed)` : ''}.`);
  lines.push(`Extras: ${extraHits} found, ${extraMissed} missed, ${extraWrong} not expected.`);
  if (confusions.size) {
    lines.push('Confusions (expected → detected):');
    for (const [pair, count] of [...confusions].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) lines.push(`  ${pair}: ${count}`);
  }
  return lines.join('\n');
}

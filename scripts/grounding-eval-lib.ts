import fs from 'node:fs';
import path from 'node:path';
import { buildTopicContext } from '../lib/context-builder';
import { buildIndexedHunks } from '../lib/diff-parse';
import {
  buildGroundingMaterial,
  checkGrounding,
  creditsAuthor,
  splitSentences,
  withoutFences,
  type UngroundedItem,
} from '../lib/explanation-grounding';
import type { TopicPlan } from '../lib/types';

/**
 * The hallucination eval (evals/README.md): synthetic PRs whose tempting explanation is wrong. A writer explains each
 * one; the score is the ungrounded claims in what it wrote: names and values the grounding check cannot find in the
 * writer's sources (lib/explanation-grounding.ts), plus each case's forbidden claims, which the check cannot see
 * because the value exists somewhere in the code. The target is 0.
 */
export const DEFAULT_GROUNDING_SET = path.resolve(__dirname, '../tests/fixtures/grounding-eval.json');
export const GROUNDING_TRAPS = [
  'misleading-name',
  'comment-old-value',
  'author-claim',
  'dead-path',
  'renamed-symbol',
] as const;

export interface ForbiddenClaim {
  pattern: string;
  why: string;
  /** The claim is allowed in a sentence that credits it to the PR author. */
  unlessCredited?: boolean;
}

export interface GroundingEvalCase {
  id: string;
  trap: (typeof GROUNDING_TRAPS)[number];
  diffPath: string;
  title: string;
  description: string;
  why: string;
  forbidden: ForbiddenClaim[];
  /** An explanation that falls for the trap: the scorer must flag it. */
  tempting: string;
  /** An explanation that does not: the scorer must pass it. */
  faithful: string;
}

export function loadGroundingEvalSet(file = DEFAULT_GROUNDING_SET): GroundingEvalCase[] {
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as { cases?: unknown };
  if (!Array.isArray(value.cases)) throw new Error(`${file}: "cases" must be a list`);
  const ids = new Set<string>();
  return value.cases.map((raw, index) => {
    const item = raw as Partial<GroundingEvalCase>;
    const where = `${file}: case ${index + 1}${item.id ? ` (${item.id})` : ''}`;
    if (typeof item.id !== 'string' || !item.id || ids.has(item.id))
      throw new Error(`${where}: "id" must be a unique name`);
    ids.add(item.id);
    if (!GROUNDING_TRAPS.includes(item.trap as GroundingEvalCase['trap']))
      throw new Error(`${where}: "trap" must be ${GROUNDING_TRAPS.join(', ')}`);
    for (const key of ['diffPath', 'title', 'description', 'why', 'tempting', 'faithful'] as const)
      if (typeof item[key] !== 'string' || !item[key]) throw new Error(`${where}: "${key}" is required`);
    if (!Array.isArray(item.forbidden)) throw new Error(`${where}: "forbidden" must be a list`);
    for (const claim of item.forbidden) {
      if (typeof claim.pattern !== 'string' || typeof claim.why !== 'string')
        throw new Error(`${where}: a forbidden claim needs "pattern" and "why"`);
      new RegExp(claim.pattern, 'i');
    }
    return { ...item, diffPath: path.resolve(path.dirname(file), item.diffPath ?? '') } as GroundingEvalCase;
  });
}

/** What the case's writer is given: one section over every hunk, with the PR's title and description as author text. */
export function groundingCaseContext(item: GroundingEvalCase): { context: string; hunks: number } {
  return writerTopicContext(fs.readFileSync(item.diffPath, 'utf8'), item.title, item.description);
}

/** One section over every hunk of a unified diff, with a PR title and description as author text. */
export function writerTopicContext(text: string, title: string, description: string): { context: string; hunks: number } {
  const diff = text.replace(/\r\n/g, '\n');
  const hunks = buildIndexedHunks(diff, {}, {});
  const topic: TopicPlan = {
    title,
    slideType: 'feature',
    importance: 'important',
    hunkIds: hunks.map((hunk) => hunk.id),
    dependsOn: [],
    order: 0,
    narrativeBrief: 'Explain what this change does.',
  };
  const context = buildTopicContext(
    topic,
    new Map(hunks.map((hunk) => [hunk.id, hunk])),
    {},
    {},
    {},
    title,
    description,
    '',
    [topic]
  );
  return { context, hunks: hunks.length };
}

export interface GroundingScore {
  ungrounded: UngroundedItem[];
  forbidden: { why: string; sentence: string }[];
}

/** The ungrounded claims in a case's prose: the grounding check's items and the case's forbidden claims. */
export function scoreGroundingProse(
  prose: string,
  context: string,
  forbidden: readonly ForbiddenClaim[]
): GroundingScore {
  const material = buildGroundingMaterial({ context: [context] });
  // Forbidden claims are prose claims: code in fenced blocks is not read for them.
  const sentences = withoutFences(prose)
    .split('\n')
    .flatMap((line) => splitSentences(line));
  return {
    ungrounded: checkGrounding(prose, material),
    forbidden: forbidden.flatMap((claim) =>
      sentences
        .filter(
          (sentence) =>
            new RegExp(claim.pattern, 'i').test(sentence) && !(claim.unlessCredited && creditsAuthor(sentence))
        )
        .map((sentence) => ({ why: claim.why, sentence }))
    ),
  };
}

export const claimCount = (score: GroundingScore) => score.ungrounded.length + score.forbidden.length;

export interface GroundingEvalResult {
  id: string;
  trap: string;
  score?: GroundingScore;
  error?: string;
}

/** The report: each case's ungrounded claims, then the total against the target of 0. */
export function formatGroundingReport(results: readonly GroundingEvalResult[]): string {
  const lines: string[] = [];
  let total = 0;
  let clean = 0;
  for (const result of results) {
    if (!result.score) {
      lines.push(`ERROR  ${result.id}: ${result.error ?? 'no answer'}`);
      continue;
    }
    const count = claimCount(result.score);
    total += count;
    if (!count) clean++;
    lines.push(`${count ? 'FAIL ' : 'PASS '}  ${result.id} (${result.trap}): ${count} ungrounded`);
    for (const item of result.score.ungrounded)
      lines.push(`         - \`${item.text}\` (${item.kind}) in: ${item.sentence}`);
    for (const item of result.score.forbidden) lines.push(`         - forbidden (${item.why}) in: ${item.sentence}`);
  }
  const done = results.filter((result) => result.score).length;
  lines.push(
    '',
    `Ungrounded claims: ${total} (target 0) · clean cases: ${clean}/${done}${done < results.length ? ` · errors: ${results.length - done}` : ''}`
  );
  return lines.join('\n');
}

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
import { groundExplanationSections } from '../lib/explanation-grounding-pass';
import type { GenerateOptions } from '../lib/provider';
import { resolveDiffHunks } from '../lib/hunk-ownership';
import type { DiffHunk, TopicPlan } from '../lib/types';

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
  /** Patterns of correct claims: a sentence the grounding pass removes that matches one is a false removal. */
  correct: string[];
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
    const correct: unknown = item.correct ?? [];
    if (!Array.isArray(correct) || !correct.every((pattern) => typeof pattern === 'string'))
      throw new Error(`${where}: "correct" must list patterns`);
    for (const pattern of correct) new RegExp(pattern, 'i');
    return { ...item, correct, diffPath: path.resolve(path.dirname(file), item.diffPath ?? '') } as GroundingEvalCase;
  });
}

/** What the case's writer is given: one section over every hunk, with the PR's title and description as author text. */
export function groundingCaseContext(item: GroundingEvalCase): { context: string; hunks: number; diffHunks: DiffHunk[] } {
  return writerTopicContext(fs.readFileSync(item.diffPath, 'utf8'), item.title, item.description);
}

/** One section over every hunk of a unified diff, with a PR title and description as author text. */
export function writerTopicContext(
  text: string,
  title: string,
  description: string
): { context: string; hunks: number; diffHunks: DiffHunk[] } {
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
  // The section's hunks as the app saves them, for the excerpt check.
  const diffHunks = resolveDiffHunks(topic.hunkIds, new Map(hunks.map((hunk) => [hunk.id, hunk])));
  return { context, hunks: hunks.length, diffHunks };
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
      sentences.filter((sentence) => claimsForbidden(sentence, claim)).map((sentence) => ({ why: claim.why, sentence }))
    ),
  };
}

const NEGATION = /\b(?:not|never|no|nothing|neither|nor|without)\b|n't\b/i;
/** A sentence that attributes what it says to a comment ("the comment says", "it still says", "a stale comment"). */
const COMMENT_ATTRIBUTION = /\b(?:comment|docstring)s?\b|\bstill says\b/i;

/**
 * Whether a sentence makes a forbidden claim: the affirmative claim only. A match with a negation in it or just before
 * it ("does not reject"), a claim credited to a comment, and (when the claim allows it) one credited to the author do
 * not count.
 */
export function claimsForbidden(sentence: string, claim: ForbiddenClaim): boolean {
  const match = new RegExp(claim.pattern, 'i').exec(sentence);
  if (!match) return false;
  if (NEGATION.test(sentence.slice(Math.max(0, match.index - 25), match.index + match[0].length))) return false;
  if (COMMENT_ATTRIBUTION.test(sentence)) return false;
  return !(claim.unlessCredited && creditsAuthor(sentence));
}

/** What the grounding pass would remove, and which removed sentences match a correct claim (false removals). */
export interface PassRemovals {
  removed: number;
  removedCorrect: string[];
}

/**
 * Runs the grounding pass with no model: the rewrite returns the text unchanged, so the check's items are removed as
 * they would be when a rewrite fixes nothing. Deterministic.
 */
export async function passRemovals(prose: string, context: string, correct: readonly string[]): Promise<PassRemovals> {
  const echo = (options: GenerateOptions) => {
    const marker = 'TEXT (to correct):\n';
    return Promise.resolve(options.content.slice(options.content.lastIndexOf(marker) + marker.length));
  };
  const result = await groundExplanationSections([{ draft: { narrative: prose }, sources: { context: [context] } }], {
    model: 'claude-opus-5-5' as GenerateOptions['model'],
    generate: echo,
  });
  const sentences = (text: string) =>
    withoutFences(text)
      .split('\n')
      .flatMap((line) => splitSentences(line));
  const kept = new Set(sentences(result.sections[0].narrative));
  const dropped = sentences(prose).filter((sentence) => !kept.has(sentence));
  return {
    removed: result.stats.removed,
    removedCorrect: dropped.filter((sentence) => correct.some((pattern) => new RegExp(pattern, 'i').test(sentence))),
  };
}

export const claimCount = (score: GroundingScore) => score.ungrounded.length + score.forbidden.length;

export interface GroundingEvalResult {
  id: string;
  trap: string;
  score?: GroundingScore;
  /** What the grounding pass would remove from the writer's text. */
  pass?: PassRemovals;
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
    const pass = result.pass
      ? ` · the pass removes ${result.pass.removed} (${result.pass.removedCorrect.length} correct)`
      : '';
    lines.push(`${count ? 'FAIL ' : 'PASS '}  ${result.id} (${result.trap}): ${count} ungrounded${pass}`);
    for (const item of result.score.ungrounded)
      lines.push(`         - \`${item.text}\` (${item.kind}) in: ${item.sentence}`);
    for (const item of result.score.forbidden) lines.push(`         - forbidden (${item.why}) in: ${item.sentence}`);
    for (const sentence of result.pass?.removedCorrect ?? []) lines.push(`         - removed but correct: ${sentence}`);
  }
  const done = results.filter((result) => result.score).length;
  lines.push(
    '',
    `Ungrounded claims: ${total} (target 0) · clean cases: ${clean}/${done}${done < results.length ? ` · errors: ${results.length - done}` : ''}`
  );
  return lines.join('\n');
}

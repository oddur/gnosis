import type { GroundingStats } from '../../lib/explanation-grounding-pass';
import { briefTexts, type ExplanationBrief } from '../../lib/explanation-brief';
import { KNOWN_FACTS_DIRECTIVE, verifyProseCounts, type KnownFacts } from '../../lib/known-facts';
import { CALL_TOKENS, estimatedTopics, type CaseCost } from './cli';
import { computeMetrics, formatMetrics, type GradedRun } from './metrics';
import type { EvalExplanation } from './render';

/**
 * The facts comparison (`--facts`): does stamping known facts over model output (lib/known-facts.ts) leave no wrong
 * count about the diff, without hurting the prose? Two arms explain each case with its Brief:
 * - before: the pipeline with the known-facts directive taken out of every system prompt, and no facts in the
 *   grounding pass (no placeholders filled, no count check), as the app wrote before;
 * - after: the pipeline as the app runs it now.
 * For each arm: the count claims about the diff in the Brief, the overview and the sections, checked against what code
 * counted (the same deterministic checker, `verifyProseCounts`); the placeholders filled and the sentences removed; and
 * the reader's accuracy and misleads on the case's questions, from the explanation as usual.
 *
 * The bar: no wrong diff count after; accuracy after not lower than before; no question misled after that was not
 * misled before.
 */

export type ClaimPlace = 'brief' | 'overview' | 'sections';

export interface ClaimTally {
  checked: number;
  correct: number;
  wrong: { place: ClaimPlace; text: string; reason: string }[];
}

/** One arm of one case run. */
export interface FactsArm {
  graded?: GradedRun;
  claims: Record<ClaimPlace, ClaimTally>;
  /** Placeholders filled in the sections, the overview and the Brief. */
  filled: number;
  /** Sentences removed for a placeholder code could not fill. */
  unfilled: number;
  /** Wrong counts the check found on its first pass (each got a rewrite, then removal). */
  miscounted: number;
  /** Every sentence the grounding pass removed, for names and counts alike. */
  removed: number;
  /** The Brief was not written, and why. */
  briefUnavailable?: string;
}

export interface FactsRun {
  caseId: string;
  run: number;
  before?: FactsArm;
  after?: FactsArm;
}

/** The directive taken out of a system prompt, for the "before" arm. Prompts without it are unchanged. */
export const withoutFactsDirective = (systemPrompt: string) =>
  systemPrompt.replaceAll(`\n\n${KNOWN_FACTS_DIRECTIVE}`, '').replaceAll(KNOWN_FACTS_DIRECTIVE, '');

const tally = (place: ClaimPlace, texts: readonly string[], facts: KnownFacts): ClaimTally => {
  const verdicts = texts.flatMap((text) => (text ? verifyProseCounts(text, facts) : []));
  return {
    checked: verdicts.length,
    correct: verdicts.filter((verdict) => verdict.correct).length,
    wrong: verdicts.flatMap((verdict) =>
      verdict.correct ? [] : [{ place, text: verdict.claim.text, reason: verdict.reason }]
    ),
  };
};

/** The count claims of one explanation and its Brief, by place, checked against the facts. Pure. */
export function claimTallies(
  explanation: EvalExplanation,
  brief: ExplanationBrief | undefined,
  facts: KnownFacts
): Record<ClaimPlace, ClaimTally> {
  return {
    brief: tally('brief', brief ? briefTexts(brief) : [], facts),
    overview: tally('overview', [explanation.overview], facts),
    sections: tally(
      'sections',
      explanation.sections.flatMap((section) => [
        section.title,
        section.narrative,
        section.details ?? '',
        ...section.checks.map((check) => check.text),
      ]),
      facts
    ),
  };
}

/** One arm's counts, from the pipeline's grounding stats and the Brief's. */
export function factsArm(input: {
  graded?: GradedRun;
  explanation: EvalExplanation;
  brief?:
    | { brief: ExplanationBrief; facts?: { filled: number; unfilled: number; miscounted: number } }
    | { unavailable: string };
  facts: KnownFacts;
  grounding: GroundingStats;
}): FactsArm {
  const written = input.brief && 'brief' in input.brief ? input.brief : undefined;
  return {
    ...(input.graded ? { graded: input.graded } : {}),
    claims: claimTallies(input.explanation, written?.brief, input.facts),
    filled: (input.grounding.filled ?? 0) + (written?.facts?.filled ?? 0),
    unfilled: (input.grounding.unfilled ?? 0) + (written?.facts?.unfilled ?? 0),
    miscounted: (input.grounding.miscounted ?? 0) + (written?.facts?.miscounted ?? 0),
    removed: input.grounding.removed,
    ...(input.brief && 'unavailable' in input.brief ? { briefUnavailable: input.brief.unavailable } : {}),
  };
}

/**
 * The calls one case takes: two arms, each an explanation (planner 1, writers T, text edit 1, grounding rewrites 0 to
 * T + 1, overview 1), a Brief (1, plus a tighten 0 to 1), a reader and a judge.
 */
export function factsCaseCost(files: number): CaseCost {
  const topics = estimatedTopics(files);
  const t = CALL_TOKENS;
  const brief = { input: 6_000, output: 1_200 };
  // Per arm: planner, text edit, overview, Brief, reader, judge.
  const fixed = 6;
  const sum = (key: 'input' | 'output') =>
    2 *
    (t.planner[key] +
      topics * t.writer[key] +
      t.textEdit[key] +
      t.rewrite[key] +
      t.overview[key] +
      brief[key] +
      t.reader[key] +
      t.judge[key]);
  return {
    low: 2 * (fixed + topics),
    typical: 2 * (fixed + topics + 1),
    high: 2 * (fixed + topics + topics + 1 + 1),
    typicalInputTokens: sum('input'),
    typicalOutputTokens: sum('output'),
  };
}

export function factsRunCost(fileCounts: readonly number[], runs: number): CaseCost {
  const total: CaseCost = { low: 0, typical: 0, high: 0, typicalInputTokens: 0, typicalOutputTokens: 0 };
  for (const files of fileCounts) {
    const cost = factsCaseCost(files);
    for (const key of Object.keys(total) as (keyof CaseCost)[]) total[key] += cost[key] * runs;
  }
  return total;
}

export function formatFactsCost(cost: CaseCost, cases: number, runs: number, provider: string, model: string): string {
  const k = (tokens: number) => `${Math.round(tokens / 1000)}k`;
  return (
    `The facts comparison explains ${cases} case${cases === 1 ? '' : 's'} × ${runs} run${runs === 1 ? '' : 's'} twice (before and after known facts) with ${provider} ${model}, within your usage limits.\n` +
    `Per case and arm: planner 1 + writers (one per topic) + text edit 1 + grounding rewrites (0 to sections + 1) + overview 1 + Brief 1 (+ 1 tighten rewrite when it fails a check) + reader 1 + judge 1.\n` +
    `About ${cost.typical} model calls (typical range ${cost.low}–${cost.high}; the typical high is not a maximum), about ${k(cost.typicalInputTokens)} input and ${k(cost.typicalOutputTokens)} output tokens.`
  );
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const PLACES: readonly ClaimPlace[] = ['brief', 'overview', 'sections'];
const sumClaims = (arms: readonly FactsArm[], place?: ClaimPlace) => {
  const places = place ? [place] : PLACES;
  const checked = arms.reduce((sum, arm) => sum + places.reduce((n, p) => n + arm.claims[p].checked, 0), 0);
  const correct = arms.reduce((sum, arm) => sum + places.reduce((n, p) => n + arm.claims[p].correct, 0), 0);
  return { checked, correct, share: checked ? correct / checked : 1 };
};
const claimLine = (arms: readonly FactsArm[]) =>
  PLACES.map((place) => {
    const claims = sumClaims(arms, place);
    return `${place} ${claims.correct}/${claims.checked}`;
  }).join(' · ');

/** Questions misled after that were not misled before, in the same case run. */
export function newMisleads(runs: readonly FactsRun[]): { caseId: string; run: number; question: string }[] {
  const out: { caseId: string; run: number; question: string }[] = [];
  for (const run of runs) {
    if (!run.before?.graded || !run.after?.graded) continue;
    const before = new Map(run.before.graded.answers.map((answer) => [answer.id, answer.verdict]));
    for (const answer of run.after.graded.answers)
      if (answer.verdict === 'wrong' && before.get(answer.id) !== 'wrong')
        out.push({ caseId: run.caseId, run: run.run, question: answer.id });
  }
  return out;
}

/** The report: count claims per arm and place, the placeholders, the prose metrics and the bar. */
export function formatFactsReport(all: readonly FactsRun[]): string {
  const runs = all.filter((run) => run.before?.graded && run.after?.graded);
  const failed = all.filter((run) => !run.before?.graded || !run.after?.graded);
  const before = runs.flatMap((run) => (run.before ? [run.before] : []));
  const after = runs.flatMap((run) => (run.after ? [run.after] : []));
  const beforeMetrics = computeMetrics(before.flatMap((arm) => (arm.graded ? [arm.graded] : [])));
  const afterMetrics = computeMetrics(after.flatMap((arm) => (arm.graded ? [arm.graded] : [])));
  const beforeClaims = sumClaims(before);
  const afterClaims = sumClaims(after);
  const wrongAfter = after.flatMap((arm) =>
    arm.claims.brief.wrong.concat(arm.claims.overview.wrong, arm.claims.sections.wrong)
  );
  const misleads = newMisleads(runs);
  const sum = (arms: readonly FactsArm[], key: 'filled' | 'unfilled' | 'miscounted' | 'removed') =>
    arms.reduce((total, arm) => total + arm[key], 0);
  const label = (run: FactsRun) => `${run.caseId}${run.run > 1 ? ` (run ${run.run})` : ''}`;
  const lines = [
    'FACTS COMPARISON: count claims about the diff, before and after known facts',
    '',
    formatMetrics('Before', beforeMetrics),
    formatMetrics('After', afterMetrics),
    '',
    `Count claims correct: before ${beforeClaims.correct}/${beforeClaims.checked} (${percent(beforeClaims.share)}) · after ${afterClaims.correct}/${afterClaims.checked} (${percent(afterClaims.share)})`,
    `  by place, before: ${claimLine(before)}`,
    `  by place, after:  ${claimLine(after)}`,
    `After: ${sum(after, 'filled')} placeholders filled, ${sum(after, 'unfilled')} sentences removed for an unknown fact, ${sum(after, 'miscounted')} wrong counts found and rewritten or removed; ${sum(after, 'removed')} sentences removed by grounding in all (before: ${sum(before, 'removed')}).`,
    '',
    'Per case (claims correct/checked · placeholders · removed · accuracy):',
    ...all.map((run) => {
      if (!run.before?.graded || !run.after?.graded) return `  ${label(run).padEnd(30)} failed`;
      const arm = (value: FactsArm) => {
        const claims = sumClaims([value]);
        return `${claims.correct}/${claims.checked}`;
      };
      const accuracy = (value: FactsArm) => percent(computeMetrics(value.graded ? [value.graded] : []).accuracy);
      return `  ${label(run).padEnd(30)} claims ${arm(run.before)} → ${arm(run.after)} · placeholders ${run.after.filled} · removed ${run.before.removed} → ${run.after.removed} · accuracy ${accuracy(run.before)} → ${accuracy(run.after)}${run.after.briefUnavailable ? ` · no Brief after: ${run.after.briefUnavailable}` : ''}`;
    }),
    ...(wrongAfter.length
      ? [
          '',
          'Wrong counts left after:',
          ...wrongAfter.map((claim) => `  ${claim.place}: "${claim.text}" (${claim.reason})`),
        ]
      : []),
    '',
    ...(failed.length
      ? [`Failed runs, left out of the numbers above: ${failed.map(label).join(', ')}. Bar: FAIL`]
      : []),
    `Wrong diff counts after: ${wrongAfter.length}. Bar: 0. ${wrongAfter.length || failed.length ? 'FAIL' : 'pass'}`,
    `Accuracy: ${percent(beforeMetrics.accuracy)} → ${percent(afterMetrics.accuracy)}. Bar: not lower. ${afterMetrics.accuracy >= beforeMetrics.accuracy && !failed.length ? 'pass' : 'FAIL'}`,
    `New misleads after: ${misleads.length}${misleads.length ? ` (${misleads.map((m) => `${m.caseId}/${m.question}`).join(', ')})` : ''}. Bar: 0. ${misleads.length || failed.length ? 'FAIL' : 'pass'}`,
  ];
  return lines.join('\n');
}

import type { CallRecord } from './calls';
import { caseCost, type CaseCost } from './cli';
import type { ScoredAnswer } from './judge';
import { computeMetrics, type GradedRun, type Metrics } from './metrics';
import { armCost } from './update';

/**
 * The cross-file comparison (`--cross-file`): does cross-file research (the impact map, typed open questions, lookups
 * by risk, and the writers' research-covered line) help a reader understand effects in other files? Two arms explain
 * the same cases, both with research before writing against each case's repository: the baseline (all of it off, as
 * today) and the new arm (on). The same reader and judge grade both. Pure: the runs come in, the report goes out.
 *
 * The bar: fewer misleads on cross-file questions; no new mislead on any other question (one the baseline did not get
 * wrong, in the same case and run); accuracy not lower over all questions; and at most about 20% more explanation
 * calls (the app's own calls: the reader's and the judge's are the eval's, the same in both arms).
 */

/** The bar: explanation calls the new arm may add, as a share of the baseline's. */
export const CROSS_FILE_CALL_GROWTH = 0.2;

export type CrossFileArm = 'baseline' | 'crossFile';
export const CROSS_FILE_ARMS: readonly CrossFileArm[] = ['baseline', 'crossFile'];
export const ARM_LABEL: Record<CrossFileArm, string> = {
  baseline: 'Baseline (cross-file off)',
  crossFile: 'Cross-file research on',
};

/** One case run of the comparison: each arm's graded answers, calls and research counts. */
export interface CrossFileRun {
  caseId: string;
  run: number;
  baseline?: GradedRun;
  crossFile?: GradedRun;
  calls: Record<CrossFileArm, CallRecord[]>;
  /** Research's own counts per arm: researcher calls and lookups. */
  research: Partial<Record<CrossFileArm, { calls: number; lookups: number }>>;
}

/** The runs where both arms finished: only these count. */
export const completedCrossFileRuns = (runs: readonly CrossFileRun[]) => runs.filter((run) => run.baseline && run.crossFile);

/** A graded run with only the answers `keep` keeps. */
const only = (run: GradedRun, keep: (answer: ScoredAnswer) => boolean): GradedRun => ({
  ...run,
  answers: run.answers.filter(keep),
});

export interface ArmSummary {
  all: Metrics;
  crossFile: Metrics;
  other: Metrics;
  research: { calls: number; lookups: number };
  cost: ReturnType<typeof armCost>;
}

export function armSummary(runs: readonly CrossFileRun[], arm: CrossFileArm): ArmSummary {
  const graded = runs.flatMap((run) => (run[arm] ? [run[arm]] : []));
  return {
    all: computeMetrics(graded),
    crossFile: computeMetrics(graded.map((run) => only(run, (answer) => !!answer.crossFile))),
    other: computeMetrics(graded.map((run) => only(run, (answer) => !answer.crossFile))),
    research: runs.reduce(
      (sum, run) => ({
        calls: sum.calls + (run.research[arm]?.calls ?? 0),
        lookups: sum.lookups + (run.research[arm]?.lookups ?? 0),
      }),
      { calls: 0, lookups: 0 }
    ),
    cost: armCost(runs.flatMap((run) => run.calls[arm])),
  };
}

/** A question the new arm got wrong that the baseline did not, in the same case and run. */
export interface NewMislead {
  caseId: string;
  run: number;
  question: string;
  crossFile: boolean;
  baseline?: ScoredAnswer['verdict'];
}

export function newMisleads(runs: readonly CrossFileRun[]): NewMislead[] {
  const out: NewMislead[] = [];
  for (const run of completedCrossFileRuns(runs)) {
    const before = new Map((run.baseline?.answers ?? []).map((answer) => [answer.id, answer.verdict]));
    for (const answer of run.crossFile?.answers ?? [])
      if (answer.verdict === 'wrong' && before.get(answer.id) !== 'wrong')
        out.push({ caseId: run.caseId, run: run.run, question: answer.id, crossFile: !!answer.crossFile, baseline: before.get(answer.id) });
  }
  return out;
}

export type BarVerdict = 'pass' | 'FAIL' | 'inconclusive';

export interface CrossFileBar {
  crossFileMisleads: BarVerdict;
  otherMisleads: BarVerdict;
  accuracy: BarVerdict;
  calls: BarVerdict;
  /** Explanation calls of the new arm over the baseline's, minus one: 0.1 is 10% more. */
  callGrowth: number;
  overall: BarVerdict;
}

/**
 * The bar on the completed runs. Fewer cross-file misleads is inconclusive when the baseline had none to remove. A
 * failed run fails the bar: it is unproven.
 */
export function crossFileBar(runs: readonly CrossFileRun[]): CrossFileBar {
  const done = completedCrossFileRuns(runs);
  const baseline = armSummary(done, 'baseline');
  const crossFile = armSummary(done, 'crossFile');
  const crossFileMisleads: BarVerdict =
    crossFile.crossFile.wrong < baseline.crossFile.wrong ? 'pass' : baseline.crossFile.wrong === 0 && crossFile.crossFile.wrong === 0 ? 'inconclusive' : 'FAIL';
  const otherMisleads: BarVerdict = newMisleads(done).some((item) => !item.crossFile) ? 'FAIL' : 'pass';
  const accuracy: BarVerdict = crossFile.all.accuracy + 1e-9 >= baseline.all.accuracy ? 'pass' : 'FAIL';
  const callGrowth = baseline.cost.explanationCalls ? crossFile.cost.explanationCalls / baseline.cost.explanationCalls - 1 : 0;
  const calls: BarVerdict = callGrowth <= CROSS_FILE_CALL_GROWTH + 1e-9 ? 'pass' : 'FAIL';
  const verdicts = [crossFileMisleads, otherMisleads, accuracy, calls];
  const overall: BarVerdict =
    done.length < runs.length || verdicts.includes('FAIL') ? 'FAIL' : verdicts.includes('inconclusive') ? 'inconclusive' : 'pass';
  return { crossFileMisleads, otherMisleads, accuracy, calls, callGrowth, overall };
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const k = (tokens: number) => `${Math.round(tokens / 1000)}k`;

/** One arm's line for a question group: accuracy, misleads (count) and not stated. */
const metricsLine = (label: string, metrics: Metrics) =>
  `  ${label.padEnd(28)} accuracy ${percent(metrics.accuracy).padStart(4)} · misled ${percent(metrics.misledRate).padStart(4)} (${metrics.wrong}) · not stated ${percent(metrics.notStatedRate).padStart(4)} (${metrics.notStated}) · n=${metrics.scored}`;

/** The report: per arm, cross-file questions and all questions; research and cost; per case; then the bar. */
export function formatCrossFileReport(all: readonly CrossFileRun[]): string {
  const runs = completedCrossFileRuns(all);
  const failed = all.filter((run) => !run.baseline || !run.crossFile);
  const arms = Object.fromEntries(CROSS_FILE_ARMS.map((arm) => [arm, armSummary(runs, arm)])) as Record<CrossFileArm, ArmSummary>;
  const bar = crossFileBar(all);
  const regressions = newMisleads(runs);
  const lines = ['Cross-file comparison: the same cases explained with research, cross-file research off and on.', ''];
  for (const group of [
    ['Cross-file questions', 'crossFile'],
    ['Other questions', 'other'],
    ['All questions', 'all'],
  ] as const) {
    lines.push(`${group[0]}:`);
    for (const arm of CROSS_FILE_ARMS) lines.push(metricsLine(ARM_LABEL[arm], arms[arm][group[1]]));
  }
  lines.push('', 'Research and cost:');
  for (const arm of CROSS_FILE_ARMS) {
    const { research, cost } = arms[arm];
    lines.push(
      `  ${ARM_LABEL[arm].padEnd(28)} research ${research.calls} calls, ${research.lookups} lookups · ${cost.explanationCalls} explanation calls (${cost.calls} with reader and judge) · about ${k(cost.explanationInputTokens)} explanation input tokens (${k(cost.inputTokens)} in all)`
    );
  }
  // With several runs: each run's numbers per arm, so the spread between runs shows beside the pooled numbers above.
  const runNumbers = [...new Set(all.map((run) => run.run))].sort((a, b) => a - b);
  if (runNumbers.length > 1) {
    lines.push('', 'Per run (cross-file accuracy · misled · all-question accuracy):');
    for (const number of runNumbers)
      for (const arm of CROSS_FILE_ARMS) {
        const summary = armSummary(
          runs.filter((run) => run.run === number),
          arm
        );
        lines.push(
          `  run ${number} ${ARM_LABEL[arm].padEnd(28)} ${percent(summary.crossFile.accuracy).padStart(4)} · ${summary.crossFile.wrong} · ${percent(summary.all.accuracy).padStart(4)}`
        );
      }
  }
  lines.push(
    '',
    `Per case${runNumbers.length > 1 ? `, over ${runNumbers.length} runs` : ''} (cross-file questions: misled baseline → on · accuracy baseline → on · explanation calls):`
  );
  const cross = (graded: readonly GradedRun[]) =>
    computeMetrics(graded.map((one) => only(one, (answer) => !!answer.crossFile)));
  for (const caseId of [...new Set(all.map((run) => run.caseId))]) {
    const name = caseId.padEnd(32);
    const done = runs.filter((run) => run.caseId === caseId);
    const failedRuns = all.filter((run) => run.caseId === caseId).length - done.length;
    if (!done.length) {
      lines.push(`  ${name} failed`);
      continue;
    }
    const before = cross(done.flatMap((run) => (run.baseline ? [run.baseline] : [])));
    const after = cross(done.flatMap((run) => (run.crossFile ? [run.crossFile] : [])));
    const calls = (arm: CrossFileArm) => armCost(done.flatMap((run) => run.calls[arm])).explanationCalls;
    lines.push(
      `  ${name} misled ${before.wrong} → ${after.wrong} · accuracy ${percent(before.accuracy)} → ${percent(after.accuracy)} · calls ${calls('baseline')} → ${calls('crossFile')}${failedRuns ? ` · ${failedRuns} failed` : ''}`
    );
  }
  if (regressions.length)
    lines.push(
      '',
      'New misleads with cross-file research on (the baseline was not wrong):',
      ...regressions.map((item) => `  ${item.caseId}#${item.run} ${item.question}${item.crossFile ? ' (cross-file)' : ''}: baseline ${item.baseline ?? 'unscored'}`)
    );
  const base = arms.baseline;
  const next = arms.crossFile;
  lines.push(
    '',
    ...(failed.length
      ? [`Failed runs, left out of the numbers above: ${failed.map((run) => `${run.caseId}${run.run > 1 ? ` (run ${run.run})` : ''}`).join(', ')}. Bar: FAIL`]
      : []),
    `Cross-file misleads: ${base.crossFile.wrong} → ${next.crossFile.wrong}. Bar: fewer. ${bar.crossFileMisleads}${bar.crossFileMisleads === 'inconclusive' ? ' (the baseline had none to remove)' : ''}`,
    `New misleads on other questions: ${regressions.filter((item) => !item.crossFile).length}. Bar: 0. ${bar.otherMisleads}`,
    `Accuracy on all questions: ${percent(base.all.accuracy)} → ${percent(next.all.accuracy)}. Bar: not lower. ${bar.accuracy}`,
    `Explanation calls: ${base.cost.explanationCalls} → ${next.cost.explanationCalls} (${bar.callGrowth >= 0 ? '+' : ''}${percent(bar.callGrowth)}). Bar: at most +${percent(CROSS_FILE_CALL_GROWTH)}. ${bar.calls}`,
    `Bar overall: ${bar.overall}`
  );
  return lines.join('\n');
}

/**
 * The estimate: each case explained twice with research (caseCost with research, per arm), read and judged twice. The
 * new arm's researchers may use more lookups on risky topics, not more calls; a chore or test topic makes none.
 */
export function crossFileRunCost(fileCounts: readonly number[], runs: number): CaseCost {
  const total: CaseCost = { low: 0, typical: 0, high: 0, typicalInputTokens: 0, typicalOutputTokens: 0 };
  for (const files of fileCounts) {
    const cost = caseCost(files, true);
    for (const key of Object.keys(total) as (keyof CaseCost)[]) total[key] += 2 * cost[key] * runs;
  }
  return total;
}

export function formatCrossFileCost(cost: CaseCost, cases: number, runs: number, provider: string, model: string): string {
  return (
    `The cross-file comparison explains ${cases} case${cases === 1 ? '' : 's'} × ${runs} run${runs === 1 ? '' : 's'} twice (cross-file research off, then on) with ${provider} ${model}, within your usage limits.\n` +
    'Per case and arm: planner 1 + researchers (one per topic with open questions; none for a chore or test topic with cross-file research on) + writers (one per topic) + text edit 1 + grounding rewrites (0 to sections + 1) + overview 1 + reader 1 + judge 1. The impact map makes no model call.\n' +
    `About ${cost.typical} model calls (typical range ${cost.low}–${cost.high}; the typical high is not a maximum), about ${k(cost.typicalInputTokens)} input and ${k(cost.typicalOutputTokens)} output tokens.`
  );
}

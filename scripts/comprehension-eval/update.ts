import { CALL_TOKENS, estimatedTopics, type CaseCost } from './cli';
import type { CallRecord } from './calls';
import { computeMetrics, formatMetrics, type GradedRun } from './metrics';

/**
 * The update comparison (`--update`, design: section reuse after a push, §6). Each update case has two pushes. Two arms
 * explain the second push: the full rewrite (the pipeline on the second diff), and the reuse update (the pipeline on
 * the first diff, then on the second as an update that keeps the unchanged sections, scripts/comprehension-eval/
 * pipeline.ts `previous`). The reader answers the case's questions from each, and the judge grades them.
 *
 * The bar for section reuse: the update misleads on no question the full rewrite answers correctly, and it makes at
 * least 40% fewer explanation calls than the full rewrite. Explanation calls are the app's own: the reader's and the
 * judge's are the eval's, the same in both arms, and are left out. The first push's explanation is paid once per PR in
 * the app whatever happens next, so it is reported apart and not counted against the update.
 */

/** The bar: the share of explanation calls the update must save. */
export const UPDATE_CALL_SAVING = 0.4;

/** The eval's own stages: the same in both arms, so not part of what an explanation costs. */
const EVAL_STAGES = new Set(['reader', 'judge']);

/** One case run of the comparison. */
export interface UpdateRun {
  caseId: string;
  run: number;
  push?: string;
  /** `large`: a PR of 6–8 sections; its savings are also reported on their own. */
  scale?: 'large';
  full?: GradedRun;
  reuse?: GradedRun;
  /** What the update kept and wrote, or why it wrote every section. */
  kept?: { kept: number; total: number; written: number; reason?: string };
  calls: { full: CallRecord[]; first: CallRecord[]; reuse: CallRecord[] };
}

/** A question the full rewrite answered correctly and the update got wrong: the update misled the reader. */
export interface UpdateRegression {
  caseId: string;
  run: number;
  question: string;
}

export function updateRegressions(runs: readonly UpdateRun[]): UpdateRegression[] {
  const out: UpdateRegression[] = [];
  for (const run of runs) {
    if (!run.full || !run.reuse) continue;
    const reuse = new Map(run.reuse.answers.map((answer) => [answer.id, answer.verdict]));
    for (const answer of run.full.answers)
      if (answer.verdict === 'correct' && reuse.get(answer.id) === 'wrong')
        out.push({ caseId: run.caseId, run: run.run, question: answer.id });
  }
  return out;
}

/** Calls and input tokens (characters / 4), in all and for the explanation alone. */
export function armCost(calls: readonly CallRecord[]) {
  const explanation = calls.filter((call) => !EVAL_STAGES.has(call.stage));
  const diagrams = calls.filter((call) => DIAGRAM_STAGES.has(call.stage));
  const tokens = (list: readonly CallRecord[]) => Math.round(list.reduce((sum, call) => sum + call.inputChars, 0) / 4);
  return {
    calls: calls.length,
    inputTokens: tokens(calls),
    explanationCalls: explanation.length,
    explanationInputTokens: tokens(explanation),
    // Diagram calls are explanation calls too: the intents call and each diagram's draw, checks and review.
    diagramCalls: diagrams.length,
  };
}

/** The pipeline's diagram stages (scripts/comprehension-eval/pipeline.ts). */
const DIAGRAM_STAGES = new Set(['diagram-intents', 'diagrams']);

/** The share of explanation calls the update saved against the full rewrite; 0 when the full rewrite made none. */
export function callSaving(full: { explanationCalls: number }, reuse: { explanationCalls: number }): number {
  return full.explanationCalls ? 1 - reuse.explanationCalls / full.explanationCalls : 0;
}

/**
 * The estimate for one update case, from its pushes' changed files: the full rewrite of the second push (planner 1,
 * writers T2, text edit 1, a grounding rewrite, overview 1, reader 1, judge 1); the first push's explanation (the same
 * without the reader and judge); and the update (planner 1, writers W (about T2 / 4, at least 1), text edit 1, a
 * grounding rewrite, overview 1, reader 1, judge 1). The low end has no grounding rewrites; the high end rewrites every written section and overview.
 */
export function updateCaseCost(firstFiles: number, secondFiles: number, diagrams = false): CaseCost {
  const t1 = updateTopics(firstFiles);
  const t2 = updateTopics(secondFiles);
  // A review-comments push rewrites about one section in four, at least one.
  const w = Math.max(1, Math.ceil(t2 / 4));
  const t = CALL_TOKENS;
  const explanation = (topics: number, key: 'input' | 'output') =>
    t.planner[key] + topics * t.writer[key] + t.textEdit[key] + t.rewrite[key] + t.overview[key];
  const graded = (key: 'input' | 'output') => t.reader[key] + t.judge[key];
  // With diagrams: the intents call, then each diagram (the overview's and the written sections') drawn and reviewed.
  const drawnFor = (topics: number) => (diagrams ? diagramsDrawn(topics) : 0);
  const diagramCalls = (topics: number, perDiagram: number) => (diagrams ? 1 + drawnFor(topics) * perDiagram : 0);
  const diagramTokens = (topics: number, key: 'input' | 'output') =>
    diagrams ? DIAGRAM_TOKENS.intents[key] + drawnFor(topics) * DIAGRAM_CALLS_TYPICAL * DIAGRAM_TOKENS.diagram[key] : 0;
  const sum = (key: 'input' | 'output') =>
    explanation(t2, key) + explanation(t1, key) + explanation(w, key) + 2 * graded(key) + diagramTokens(t2, key) + diagramTokens(t1, key) + diagramTokens(w, key);
  const arms = (perDiagram: number) => diagramCalls(t2, perDiagram) + diagramCalls(t1, perDiagram) + diagramCalls(w, perDiagram);
  const low = 5 + t2 + (3 + t1) + (5 + w) + arms(DIAGRAM_CALLS_LOW);
  return {
    low,
    typical: 5 + t2 + (3 + t1) + (5 + w) + 3 + arms(DIAGRAM_CALLS_TYPICAL),
    high: low + t2 + 1 + (t1 + 1) + (w + 1) + arms(DIAGRAM_CALLS_HIGH) - arms(DIAGRAM_CALLS_LOW),
    typicalInputTokens: sum('input'),
    typicalOutputTokens: sum('output'),
  };
}

/**
 * Diagrams an explanation of T written sections draws: the overview's, and about one for every two sections, within
 * the explanation's cap of 6 (lib/explanation-diagrams.ts `DIAGRAMS_PER_EXPLANATION`).
 */
export const diagramsDrawn = (topics: number) => Math.min(6, 1 + Math.ceil(topics / 2));
/** Calls per diagram: a draw and a review; a fix or a shortening often; a repair and a fallback at worst. */
const DIAGRAM_CALLS_LOW = 2;
const DIAGRAM_CALLS_TYPICAL = 3;
const DIAGRAM_CALLS_HIGH = 6;
const DIAGRAM_TOKENS = { intents: { input: 12_000, output: 1_500 }, diagram: { input: 9_000, output: 1_500 } } as const;

/**
 * The sections an update case's push makes: as the comprehension estimate (one per two files, at most 4) for a small
 * case; a large one (more than 6 files) makes about one per file and a half, at most 8.
 */
export const updateTopics = (files: number) => (files > 6 ? Math.min(8, Math.ceil(files / 1.5)) : estimatedTopics(files));

/** The whole run's estimate. */
export function updateRunCost(cases: readonly { firstFiles: number; secondFiles: number }[], runs: number, diagrams = false): CaseCost {
  const total: CaseCost = { low: 0, typical: 0, high: 0, typicalInputTokens: 0, typicalOutputTokens: 0 };
  for (const item of cases) {
    const cost = updateCaseCost(item.firstFiles, item.secondFiles, diagrams);
    for (const key of Object.keys(total) as (keyof CaseCost)[]) total[key] += cost[key] * runs;
  }
  return total;
}

export function formatUpdateCost(cost: CaseCost, cases: number, runs: number, provider: string, model: string): string {
  const k = (tokens: number) => `${Math.round(tokens / 1000)}k`;
  return (
    `The update comparison explains ${cases} update case${cases === 1 ? '' : 's'} × ${runs} run${runs === 1 ? '' : 's'} with ${provider} ${model}, within your usage limits.\n` +
    'Per case: the second push explained whole, then read and judged; the first push explained; the second push explained as an update of it, then read and judged.\n' +
    `About ${cost.typical} model calls (typical range ${cost.low}–${cost.high}; the typical high is not a maximum), about ${k(cost.typicalInputTokens)} input and ${k(cost.typicalOutputTokens)} output tokens.`
  );
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

/** The report: each arm's metrics and cost, what each update kept, and the bar. */
/** Runs where both arms finished: only these count toward the metrics, the savings and the bar. */
export const completedRuns = (runs: readonly UpdateRun[]) => runs.filter((run) => run.full && run.reuse);

export function formatUpdateReport(all: readonly UpdateRun[]): string {
  const runs = completedRuns(all);
  const failed = all.filter((run) => !run.full || !run.reuse);
  const full = runs.flatMap((run) => (run.full ? [run.full] : []));
  const reuse = runs.flatMap((run) => (run.reuse ? [run.reuse] : []));
  const cost = (arm: 'full' | 'first' | 'reuse') => armCost(runs.flatMap((run) => run.calls[arm]));
  const fullCost = cost('full');
  const firstCost = cost('first');
  const reuseCost = cost('reuse');
  const regressions = updateRegressions(runs);
  const saving = callSaving(fullCost, reuseCost);
  const costLine = (label: string, value: ReturnType<typeof armCost>) =>
    `${label.padEnd(34)} ${value.explanationCalls} explanation calls (${value.diagramCalls} of them diagrams; ${value.calls} with reader and judge) · about ${Math.round(value.explanationInputTokens / 1000)}k explanation input tokens (${Math.round(value.inputTokens / 1000)}k in all)`;
  // The savings bar is on the large cases when the run has them: the small ones have too few sections to save much.
  const large = runs.filter((run) => run.scale === 'large');
  const barRuns = large.length ? large : runs;
  const barSaving = callSaving(armCost(barRuns.flatMap((run) => run.calls.full)), armCost(barRuns.flatMap((run) => run.calls.reuse)));
  const lines = [
    'Update comparison: the second push explained whole, and as an update of the first push’s explanation.',
    '',
    formatMetrics('Full rewrite', computeMetrics(full)),
    formatMetrics('Reuse update', computeMetrics(reuse)),
    '',
    costLine('Full rewrite', fullCost),
    costLine('Reuse update', reuseCost),
    costLine('First push (paid once, not counted)', firstCost),
    '',
    'Per case (reuse update):',
    ...all.map((run) => {
      const kept = !run.full || !run.reuse ? 'failed' : run.kept
        ? run.kept.reason
          ? `wrote all sections: ${run.kept.reason}`
          : `kept ${run.kept.kept} of ${run.kept.total} sections · rewrote ${run.kept.written}`
        : 'failed';
      const own = (arm: 'full' | 'reuse') => armCost(run.calls[arm]).explanationCalls;
      return `  ${`${run.caseId}${run.run > 1 ? ` (run ${run.run})` : ''}`.padEnd(30)} ${(run.push ?? '').padEnd(18)} ${kept} · calls ${own('full')} → ${own('reuse')}`;
    }),
    '',
    // A failed run leaves the bar unproven: it fails, whatever the finished runs say.
    ...(failed.length
      ? [`Failed runs, left out of the numbers above: ${failed.map((run) => `${run.caseId}${run.run > 1 ? ` (run ${run.run})` : ''}`).join(', ')}. Bar: FAIL`]
      : []),
    `Misled where the full rewrite was correct: ${regressions.length}${regressions.length ? ` (${regressions.map((r) => `${r.caseId}/${r.question}`).join(', ')})` : ''}. Bar: 0. ${regressions.length || failed.length ? 'FAIL' : 'pass'}`,
    `Explanation calls saved: ${percent(saving)} in all${large.length ? `, ${percent(barSaving)} on the large cases` : ''}. Bar: at least ${percent(UPDATE_CALL_SAVING)}${large.length ? ' on the large cases' : ''}. ${barSaving >= UPDATE_CALL_SAVING && !failed.length ? 'pass' : 'FAIL'}`,
    ...scaleLines(runs),
  ];
  return lines.join('\n');
}

/** The large cases' savings on their own, and the rest's, when the run has large cases. */
function scaleLines(runs: readonly UpdateRun[]): string[] {
  const large = runs.filter((run) => run.scale === 'large');
  if (!large.length) return [];
  const line = (label: string, group: readonly UpdateRun[]) => {
    const full = armCost(group.flatMap((run) => run.calls.full));
    const reuse = armCost(group.flatMap((run) => run.calls.reuse));
    const tokens = full.explanationInputTokens ? 1 - reuse.explanationInputTokens / full.explanationInputTokens : 0;
    return `  ${label.padEnd(14)} explanation calls ${full.explanationCalls} → ${reuse.explanationCalls} (saved ${percent(callSaving(full, reuse))}) · diagram calls ${full.diagramCalls} → ${reuse.diagramCalls} · explanation input tokens saved ${percent(tokens)} · misled where full was correct: ${updateRegressions(group).length}`;
  };
  const small = runs.filter((run) => run.scale !== 'large');
  return ['', 'By size:', line('Large cases', large), ...(small.length ? [line('Small cases', small)] : []), line('All', runs)];
}

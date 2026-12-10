import { ALL_QUESTION_KINDS, type QuestionKind } from './cases';
import type { ScoredAnswer } from './judge';
import { readingCost, type RenderedExplanation } from './render';

/**
 * The comprehension metrics, per case and pooled. Pure.
 * - accuracy: (correct + 0.5 × partial) / scored answers;
 * - misled rate: wrong / scored. The most important number: a wrong answer means the explanation misled the reader;
 * - not-stated rate: not-stated / scored. Scores 0 for accuracy, but is counted apart from wrong;
 * - accuracy by question kind;
 * - accuracy and misled rate split by whether the question needs facts outside the diff (`needsContext`), when any
 *   question does;
 * - reading cost, over correct and partial answers that cite a known passage: the words before the deepest passage
 *   relied on (mean and median), and the share answered from the first screen (the overview's first ~120 words);
 * - explanation length in words (mean per explanation).
 * Unscored answers (the judge failed) are counted and left out of every rate.
 */

/** One explanation's graded answers: a case in one run. */
export interface GradedRun {
  caseId: string;
  run: number;
  answers: ScoredAnswer[];
  rendered: RenderedExplanation;
}

export interface Counts {
  questions: number;
  scored: number;
  correct: number;
  partial: number;
  wrong: number;
  notStated: number;
  unscored: number;
}

export interface Metrics extends Counts {
  /** Explanations pooled. */
  explanations: number;
  accuracy: number;
  misledRate: number;
  notStatedRate: number;
  byKind: Partial<Record<QuestionKind, Split>>;
  /** Questions that need facts outside the diff, and the rest. Each key only when such questions were asked. */
  byContext: { needsContext?: Split; inDiff?: Split };
  readingCost: {
    /** Answers with a cost: correct or partial, citing a known passage. */
    answered: number;
    /** Correct or partial answers that cite no known passage. */
    uncited: number;
    meanWordsBefore: number;
    medianWordsBefore: number;
    firstScreenShare: number;
  };
  meanWords: number;
}

export interface Split {
  scored: number;
  accuracy: number;
  misledRate: number;
}

const ratio = (part: number, whole: number) => (whole ? part / whole : 0);

export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function countVerdicts(answers: readonly ScoredAnswer[]): Counts {
  const counts: Counts = {
    questions: answers.length,
    scored: 0,
    correct: 0,
    partial: 0,
    wrong: 0,
    notStated: 0,
    unscored: 0,
  };
  for (const answer of answers) {
    if (!answer.verdict) {
      counts.unscored++;
      continue;
    }
    counts.scored++;
    if (answer.verdict === 'correct') counts.correct++;
    else if (answer.verdict === 'partial') counts.partial++;
    else if (answer.verdict === 'wrong') counts.wrong++;
    else counts.notStated++;
  }
  return counts;
}

export const accuracyOf = (counts: Counts) => ratio(counts.correct + 0.5 * counts.partial, counts.scored);

/** The metrics over any set of graded runs: one case's runs, one run's cases, or all of them. */
export function computeMetrics(runs: readonly GradedRun[]): Metrics {
  const answers = runs.flatMap((run) => run.answers);
  const counts = countVerdicts(answers);
  const split = (subset: readonly ScoredAnswer[]): Split | undefined => {
    const subsetCounts = countVerdicts(subset);
    if (!subsetCounts.questions) return undefined;
    return {
      scored: subsetCounts.scored,
      accuracy: accuracyOf(subsetCounts),
      misledRate: ratio(subsetCounts.wrong, subsetCounts.scored),
    };
  };
  const byKind: Metrics['byKind'] = {};
  for (const kind of ALL_QUESTION_KINDS) {
    const entry = split(answers.filter((answer) => answer.kind === kind));
    if (entry) byKind[kind] = entry;
  }
  const byContext: Metrics['byContext'] = {};
  if (answers.some((answer) => answer.needsContext)) {
    byContext.needsContext = split(answers.filter((answer) => answer.needsContext));
    const inDiff = split(answers.filter((answer) => !answer.needsContext));
    if (inDiff) byContext.inDiff = inDiff;
  }
  const costs: { wordsBefore: number; firstScreen: boolean }[] = [];
  let uncited = 0;
  for (const run of runs)
    for (const answer of run.answers) {
      if (answer.verdict !== 'correct' && answer.verdict !== 'partial') continue;
      const cost = readingCost(run.rendered, answer.passages);
      if (cost) costs.push(cost);
      else uncited++;
    }
  const before = costs.map((cost) => cost.wordsBefore);
  return {
    ...counts,
    explanations: runs.length,
    accuracy: accuracyOf(counts),
    misledRate: ratio(counts.wrong, counts.scored),
    notStatedRate: ratio(counts.notStated, counts.scored),
    byKind,
    byContext,
    readingCost: {
      answered: costs.length,
      uncited,
      meanWordsBefore: ratio(
        before.reduce((sum, value) => sum + value, 0),
        before.length
      ),
      medianWordsBefore: median(before),
      firstScreenShare: ratio(costs.filter((cost) => cost.firstScreen).length, costs.length),
    },
    meanWords: ratio(
      runs.reduce((sum, run) => sum + run.rendered.words, 0),
      runs.length
    ),
  };
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

/** One line of metrics. */
export function formatMetrics(label: string, metrics: Metrics): string {
  const extra = [
    metrics.unscored ? `${metrics.unscored} unscored` : '',
    metrics.readingCost.uncited ? `${metrics.readingCost.uncited} uncited` : '',
  ].filter(Boolean);
  return (
    `${label.padEnd(34)} accuracy ${percent(metrics.accuracy).padStart(4)} · misled ${percent(metrics.misledRate).padStart(4)}` +
    ` (${metrics.wrong}) · not stated ${percent(metrics.notStatedRate).padStart(4)} · reach ${Math.round(metrics.readingCost.meanWordsBefore)}` +
    ` words (median ${Math.round(metrics.readingCost.medianWordsBefore)}) · first screen ${percent(metrics.readingCost.firstScreenShare)}` +
    ` · length ${Math.round(metrics.meanWords)} words${extra.length ? ` · ${extra.join(', ')}` : ''}`
  );
}

/** A split's line: "n/a" for its rates when none of its answers was scored, never a misleading 0%. */
const splitLine = (label: string, entry: Split) => {
  const rate = (value: number) => (entry.scored ? percent(value) : 'n/a').padStart(4);
  return `  ${label.padEnd(14)} accuracy ${rate(entry.accuracy)} · misled ${rate(entry.misledRate)} (n=${entry.scored})`;
};

/** Accuracy and misled rate per question kind. */
export function formatByKind(metrics: Metrics): string {
  return ALL_QUESTION_KINDS.flatMap((kind) => {
    const entry = metrics.byKind[kind];
    return entry ? [splitLine(kind, entry)] : [];
  }).join('\n');
}

/** Accuracy and misled rate for the questions that need facts outside the diff, and the rest; '' when none do. */
export function formatByContext(metrics: Metrics): string {
  const { needsContext, inDiff } = metrics.byContext;
  return [
    ...(needsContext ? [splitLine('needs context', needsContext)] : []),
    ...(inDiff ? [splitLine('in the diff', inDiff)] : []),
  ].join('\n');
}

/**
 * The report: each case pooled over its runs, each run pooled over its cases when there are several, then all. `mode`
 * (baseline or research) labels the split by needs-context, so two runs' reports compare line by line.
 */
export function formatReport(runs: readonly GradedRun[], mode?: string): string {
  const lines: string[] = ['COMPREHENSION'];
  const caseIds = [...new Set(runs.map((run) => run.caseId))];
  for (const id of caseIds) lines.push(formatMetrics(id, computeMetrics(runs.filter((run) => run.caseId === id))));
  const runNumbers = [...new Set(runs.map((run) => run.run))].sort((a, b) => a - b);
  if (runNumbers.length > 1) {
    lines.push('');
    for (const run of runNumbers)
      lines.push(formatMetrics(`run ${run}`, computeMetrics(runs.filter((item) => item.run === run))));
  }
  const pooled = computeMetrics(runs);
  lines.push('', formatMetrics('POOLED', pooled), formatByKind(pooled));
  const byContext = formatByContext(pooled);
  if (byContext) lines.push('', `By context${mode ? ` (${mode})` : ''}:`, byContext);
  const misled = runs.flatMap((run) =>
    run.answers
      .filter((answer) => answer.verdict === 'wrong')
      .map((answer) => `  ${run.caseId}#${run.run} ${answer.id} (${answer.kind}): ${answer.answer}`)
  );
  if (misled.length) lines.push('', 'Misled answers (wrong):', ...misled);
  const flagged = runs.flatMap((run) =>
    run.answers
      .filter((answer) => answer.wrongFacts.length && answer.verdict !== 'wrong')
      .map(
        (answer) =>
          `  ${run.caseId}#${run.run} ${answer.id}: ${answer.verdict ?? 'unscored'} but matches ${answer.wrongFacts.join(', ')}`
      )
  );
  if (flagged.length)
    lines.push('', 'Check by hand (a wrong-fact pattern matched an answer not graded wrong):', ...flagged);
  return lines.join('\n');
}

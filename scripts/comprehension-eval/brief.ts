import { parseModelJson } from '../../lib/json-repair';
import { ALL_QUESTION_KINDS, type ComprehensionQuestion } from './cases';
import { CALL_TOKENS, estimatedTopics, type CaseCost } from './cli';
import type { ScoredAnswer } from './judge';
import { computeMetrics, type GradedRun, type Metrics } from './metrics';
import { countWords, markdownBlocks, type Passage, type RenderedExplanation } from './render';

/**
 * The Brief comparison (`--brief`; docs: The Brief, "Quality"): for each case, the pipeline writes the explanation and
 * its Brief, and the reader answers the case's high-level questions (purpose, behaviour change, impact, risk) twice:
 * from the Brief alone, and from the overview alone. The judge grades both against the same expected answers. A soft
 * rubric judge reads the Brief alone for "readable without the code" and "no nitty-gritty".
 *
 * The bar: the Brief answers more (higher accuracy than the overview) and misleads on none (no wrong answer).
 */

/** One text as the reader gets it: Markdown cut into passages, all on the first page. */
export function renderDocument(markdown: string): RenderedExplanation {
  const passages: Passage[] = [];
  let words = 0;
  for (const block of markdownBlocks(markdown)) {
    const count = countWords(block);
    passages.push({ id: `P${passages.length + 1}`, place: 'overview', part: 'overview', text: block, wordsBefore: words, words: count });
    words += count;
  }
  return {
    passages,
    markdown: passages.map((passage) => passage.text).join('\n\n'),
    marked: passages.map((passage) => `[${passage.id}] ${passage.text}`).join('\n\n'),
    words,
  };
}

/** The overview alone, as the reader gets it: its heading and text. */
export const overviewDocument = (overview: string) => renderDocument(`# Overview\n\n${overview}`);

/**
 * Every question answered "not stated", graded so with no judge call: the Brief arm of a case whose Brief failed its
 * checks. The reader of the app gets no Brief then, so it answers nothing.
 */
export function unansweredRun(caseId: string, run: number, questions: readonly ComprehensionQuestion[]): GradedRun {
  return {
    caseId,
    run,
    rendered: renderDocument(''),
    answers: questions.map(
      (question): ScoredAnswer => ({
        id: question.id,
        kind: question.kind,
        answer: 'not stated',
        passages: [],
        verdict: 'not-stated',
        keyFacts: (question.keyFacts ?? []).map(() => false),
        wrongFacts: [],
      })
    ),
  };
}

export const RUBRIC_PROMPT = `You grade a one-page summary of a code change, written for a reviewer who will not read the code. You see only the summary.

Score two things from 1 to 5:
- "readableWithoutCode": can a reader who never sees the code follow it? 5: every idea makes sense without the code; code names, when used, are explained by their context. 1: it depends on knowing the code: unexplained identifiers, file paths or line-level steps.
- "noNittyGritty": does it stay at the level of concepts and consequences? 5: purpose, behaviour, impact and risk only. 1: it walks through functions, parameters, control flow or fixture values.

Give each score a one-sentence reason. Return only JSON: {"readableWithoutCode":{"score":number,"reason":string},"noNittyGritty":{"score":number,"reason":string}}.`;

export interface RubricScore {
  score: number;
  reason: string;
}
export interface Rubric {
  readableWithoutCode: RubricScore;
  noNittyGritty: RubricScore;
}

/** The rubric judge's reply, read leniently: a score of 1–5 (a number or a numeric string) for each criterion. */
export function parseRubric(response: string): Rubric {
  const value = parseModelJson(response) as Record<string, unknown> | null;
  const read = (key: keyof Rubric): RubricScore => {
    const raw = value?.[key];
    const item = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : { score: raw };
    const score = Number(item.score);
    if (!Number.isFinite(score) || score < 1 || score > 5) throw new Error(`The rubric judge gave no 1–5 score for ${key}`);
    return { score, reason: typeof item.reason === 'string' ? item.reason.trim() : '' };
  };
  return { readableWithoutCode: read('readableWithoutCode'), noNittyGritty: read('noNittyGritty') };
}

/** One case in one run: both arms, graded. */
export interface BriefRun {
  caseId: string;
  run: number;
  /** The explanation's sections: the app writes a Brief only for 2 or more. */
  sections: number;
  brief: GradedRun;
  overview: GradedRun;
  /** Why the Brief is missing, when it failed its checks. */
  unavailable?: string;
  /** The Brief's word count, when written. */
  briefWords?: number;
  rubric?: Rubric;
}

/**
 * The calls one case takes in the comparison: the explanation (planner 1, writers T, text edit 1, grounding rewrites
 * 0 to T + 1, overview 1), the Brief (1, plus a tighten rewrite 0 to 1), then two readers, two judges and the rubric.
 */
export function briefCaseCost(files: number): CaseCost {
  const topics = estimatedTopics(files);
  const t = CALL_TOKENS;
  const brief = { input: 6_000, output: 1_200 };
  const fixed = 9;
  const sum = (key: 'input' | 'output') =>
    t.planner[key] +
    topics * t.writer[key] +
    t.textEdit[key] +
    t.rewrite[key] +
    t.overview[key] +
    brief[key] +
    2 * t.reader[key] +
    3 * t.judge[key];
  return {
    low: fixed + topics,
    typical: fixed + topics + 1,
    high: fixed + topics + topics + 1 + 1,
    typicalInputTokens: sum('input'),
    typicalOutputTokens: sum('output'),
  };
}

export function briefRunCost(fileCounts: readonly number[], runs: number): CaseCost {
  const total: CaseCost = { low: 0, typical: 0, high: 0, typicalInputTokens: 0, typicalOutputTokens: 0 };
  for (const files of fileCounts) {
    const cost = briefCaseCost(files);
    for (const key of Object.keys(total) as (keyof CaseCost)[]) total[key] += cost[key] * runs;
  }
  return total;
}

export function formatBriefCost(cost: CaseCost, cases: number, runs: number, questions: number, provider: string, model: string): string {
  const k = (tokens: number) => `${Math.round(tokens / 1000)}k`;
  return (
    `The Brief comparison explains ${cases} case${cases === 1 ? '' : 's'} × ${runs} run${runs === 1 ? '' : 's'} with ${provider} ${model}, within your usage limits, and asks ${questions} high-level questions per run (purpose, behaviour change, impact, risk).\n` +
    `Per case: planner 1 + writers (one per topic) + text edit 1 + grounding rewrites (0 to sections + 1) + overview 1 + Brief 1 (+ 1 tighten rewrite when it fails a check) + reader 2 (Brief only, overview only) + judge 2 + rubric 1.\n` +
    `About ${cost.typical} model calls (typical range ${cost.low}–${cost.high}; the typical high is not a maximum), about ${k(cost.typicalInputTokens)} input and ${k(cost.typicalOutputTokens)} output tokens.`
  );
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const mean = (values: readonly number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
const armLine = (label: string, metrics: Metrics) =>
  `${label.padEnd(10)} accuracy ${percent(metrics.accuracy).padStart(4)} · misled ${percent(metrics.misledRate).padStart(4)} (${metrics.wrong}) · not stated ${percent(metrics.notStatedRate).padStart(4)} · length ${Math.round(metrics.meanWords)} words`;

export interface BriefVerdict {
  brief: Metrics;
  overview: Metrics;
  /** The Brief answers more: higher accuracy than the overview. */
  answersMore: boolean;
  /** No wrong answer from the Brief. */
  misleadsOnNone: boolean;
  passes: boolean;
}

export function briefVerdict(runs: readonly BriefRun[]): BriefVerdict {
  const brief = computeMetrics(runs.map((run) => run.brief));
  const overview = computeMetrics(runs.map((run) => run.overview));
  const answersMore = brief.accuracy > overview.accuracy;
  const misleadsOnNone = brief.wrong === 0;
  return { brief, overview, answersMore, misleadsOnNone, passes: answersMore && misleadsOnNone };
}

/** The comparison's report: per case, pooled, by kind, the misled answers, the rubric and the bar. */
export function formatBriefReport(runs: readonly BriefRun[]): string {
  const lines = ['BRIEF VS OVERVIEW (high-level questions)'];
  for (const id of [...new Set(runs.map((run) => run.caseId))]) {
    const mine = runs.filter((run) => run.caseId === id);
    const b = computeMetrics(mine.map((run) => run.brief));
    const o = computeMetrics(mine.map((run) => run.overview));
    const notes = [
      mine.some((run) => run.sections < 2) && 'one section: the app writes no Brief',
      mine.some((run) => run.unavailable) && `Brief unavailable ×${mine.filter((run) => run.unavailable).length}`,
    ].filter(Boolean);
    lines.push(
      `${id.padEnd(28)} Brief ${percent(b.accuracy).padStart(4)} (${b.wrong} wrong) · overview ${percent(o.accuracy).padStart(4)} (${o.wrong} wrong)${notes.length ? ` · ${notes.join(', ')}` : ''}`
    );
  }
  const verdict = briefVerdict(runs);
  lines.push('', armLine('Brief', verdict.brief), armLine('Overview', verdict.overview), '', 'By kind (Brief / overview):');
  for (const kind of ALL_QUESTION_KINDS) {
    const b = verdict.brief.byKind[kind];
    const o = verdict.overview.byKind[kind];
    if (!b || !o) continue;
    lines.push(
      `  ${kind.padEnd(14)} accuracy ${percent(b.accuracy).padStart(4)} / ${percent(o.accuracy).padStart(4)} · misled ${percent(b.misledRate).padStart(4)} / ${percent(o.misledRate).padStart(4)} (n=${b.scored})`
    );
  }
  const misled = runs.flatMap((run) =>
    run.brief.answers
      .filter((answer) => answer.verdict === 'wrong')
      .map((answer) => `  ${run.caseId}#${run.run} ${answer.id} (${answer.kind}): ${answer.answer}`)
  );
  if (misled.length) lines.push('', 'Brief misled answers (wrong):', ...misled);
  const rubrics = runs.flatMap((run) => (run.rubric ? [run.rubric] : []));
  if (rubrics.length)
    lines.push(
      '',
      `Rubric (soft, 1–5, ${rubrics.length} Brief${rubrics.length === 1 ? '' : 's'}): readable without the code ${mean(rubrics.map((r) => r.readableWithoutCode.score)).toFixed(1)} · no nitty-gritty ${mean(rubrics.map((r) => r.noNittyGritty.score)).toFixed(1)}`
    );
  const words = runs.flatMap((run) => (run.briefWords ? [run.briefWords] : []));
  const unavailable = runs.filter((run) => run.unavailable);
  lines.push(
    `Briefs written: ${words.length} of ${runs.length}${words.length ? `, mean ${Math.round(mean(words))} words` : ''}${unavailable.length ? `; unavailable: ${unavailable.map((run) => `${run.caseId}#${run.run} (${run.unavailable})`).join('; ')}` : ''}`
  );
  lines.push(
    '',
    `Bar: the Brief answers more (${percent(verdict.brief.accuracy)} vs ${percent(verdict.overview.accuracy)}): ${verdict.answersMore ? 'yes' : 'no'}. It misleads on none (${verdict.brief.wrong} wrong): ${verdict.misleadsOnNone ? 'yes' : 'no'}. ${verdict.passes ? 'PASS' : 'FAIL'}.`
  );
  return lines.join('\n');
}

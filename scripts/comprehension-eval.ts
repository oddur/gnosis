import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { getProvider } from '../lib/provider';
import { instrumentProvider, inStage, recordCalls, summarizeCalls, type CallRecord } from './comprehension-eval/calls';
import {
  CASE_SETS,
  briefQuestionSet,
  caseDiff,
  casePreviousDiff,
  loadBriefQuestions,
  loadComprehensionCases,
  type ComprehensionCase,
  type ComprehensionQuestion,
} from './comprehension-eval/cases';
import {
  briefRunCost,
  formatBriefCost,
  formatBriefReport,
  overviewDocument,
  parseRubric,
  renderDocument,
  RUBRIC_PROMPT,
  unansweredRun,
  type BriefRun,
} from './comprehension-eval/brief';
import { briefMarkdown, briefWords } from '../lib/explanation-brief';
import type { RenderedExplanation } from './comprehension-eval/render';
import {
  formatCost,
  parseComprehensionArgs,
  runCost,
  selectCases,
  USAGE,
  type ComprehensionOptions,
} from './comprehension-eval/cli';
import {
  JUDGE_PROMPT,
  judgeContent,
  judgeRetryNote,
  readJudgeGrades,
  scoreAnswers,
  ungraded,
  type JudgeGrade,
} from './comprehension-eval/judge';
import { computeMetrics, formatReport, type GradedRun } from './comprehension-eval/metrics';
import { explainCase, type PipelineInput } from './comprehension-eval/pipeline';
import { parseReaderAnswers, READER_PROMPT, READER_RETRY_NOTE, readerContent, type ReaderAnswer } from './comprehension-eval/reader';
import { renderExplanation } from './comprehension-eval/render';
import { caseRepoFiles, outsideDiffProblems } from './comprehension-eval/repo';
import { materializeResearchCase } from './research-eval-lib';
import { createOfflineResearch } from './research-offline';
import type { ResearchDeps } from '../lib/research-pipeline';
import type { ResearchPr } from '../lib/research-findings';
import { loadVariant, VARIANT_FIELDS, type Variant } from './comprehension-eval/variants';
import { buildIndexedHunks } from '../lib/diff-parse';
import { serialRenderer, startElectronRenderer } from './diagram-eval/render';
import { pipelineRender } from './diagram-eval/pipeline-adapter';
import { factsArm, factsRunCost, formatFactsCost, formatFactsReport, newMisleads, withoutFactsDirective, type FactsArm, type FactsRun } from './comprehension-eval/facts';
import { completedRuns, formatUpdateCost, formatUpdateReport, updateRegressions, updateRunCost, type UpdateRun } from './comprehension-eval/update';

/**
 * npm run eval:comprehension -- --yes [--dry-run] [--brief] [--update] [--facts] [--research] [--set default|context|update] [--runs N] [--parallel N] [--cases a,b] [--variant <name>]
 *
 * How well a reader understands a PR from its explanation alone. For each case in tests/fixtures/comprehension-eval/,
 * the app's explanation pipeline explains the diff (scripts/comprehension-eval/pipeline.ts); a reader model answers
 * the case's questions from the explanation's text only (no diff, no repository); a judge grades each answer against
 * the expected one, with deterministic checks on top. It prints accuracy, the misled rate (wrong answers: the most
 * important number), the not-stated rate, accuracy by question kind, the reading cost and the explanation length.
 * Per-case dumps go to .impeccable/comprehension-eval/<timestamp>/ (gitignored). Real model calls: it prints the cost
 * and asks first. See evals/README.md.
 *
 * `--brief` runs the Brief comparison instead (scripts/comprehension-eval/brief.ts): the high-level questions, answered
 * from the Brief alone and from the overview alone. `--dry-run` prints the estimate and the questions and calls nothing.
 *
 * `--update` runs the update comparison instead (scripts/comprehension-eval/update.ts), on the update set: each case's
 * second push explained whole, and as an update that keeps the first push's unchanged sections.
 *
 * `--facts` runs the facts comparison instead (scripts/comprehension-eval/facts.ts): each case explained with its Brief
 * before and after known facts (lib/known-facts.ts); the count claims about the diff checked in both, the placeholders
 * filled, the sentences removed, and accuracy and misleads.
 */

async function confirm(options: ComprehensionOptions, message: string): Promise<boolean> {
  console.log(message);
  if (options.yes) return true;
  if (!process.stdin.isTTY) {
    console.log('Nothing was called. Add --yes to run it without a terminal.');
    return false;
  }
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('Run it? [y/N] ');
  prompt.close();
  return /^y(es)?$/i.test(answer.trim());
}

const filesIn = (diff: string) => new Set(buildIndexedHunks(diff, {}, {}).map((hunk) => hunk.filePath)).size;
const changedFiles = (item: ComprehensionCase) => filesIn(caseDiff(item));

type Generate = ReturnType<typeof getProvider>['generate'];

/**
 * The reader answers the questions from one text, and the judge grades the answers (one retry for the questions it
 * left ungraded). Returns the graded run and what goes in the dump.
 */
async function readAndGrade(
  generate: Generate,
  item: ComprehensionCase,
  run: number,
  questions: readonly ComprehensionQuestion[],
  rendered: RenderedExplanation,
  options: ComprehensionOptions,
  signal: AbortSignal,
  prefix = ''
): Promise<{ graded: GradedRun; dump: Record<string, unknown> }> {
  const dump: Record<string, unknown> = {};
  // A reply that does not parse is asked for once more, with the exact form (the judge below retries the same way).
  const readerRaws: string[] = [];
  let answers: ReaderAnswer[] | undefined;
  for (let attempt = 0; !answers; attempt++) {
    const readerRaw = await inStage(`${prefix}reader`, () =>
      generate({
        systemPrompt: READER_PROMPT,
        content: readerContent(rendered.marked, questions) + (attempt ? READER_RETRY_NOTE : ''),
        model: options.model,
        effort: options.effort,
        thinking: false,
        isolated: true,
        signal,
      })
    );
    readerRaws.push(readerRaw);
    dump.readerRaw = readerRaws.length > 1 ? readerRaws : readerRaw;
    try {
      answers = parseReaderAnswers(readerRaw, questions);
    } catch (error) {
      if (attempt) throw error;
    }
  }
  const grades = new Map<string, JudgeGrade>();
  const judgeErrors: string[] = [];
  const judgeRaws: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const left = ungraded(questions, grades);
    if (!left.length) break;
    const judgeRaw = await inStage(`${prefix}judge`, () =>
      generate({
        systemPrompt: JUDGE_PROMPT,
        content: judgeContent(left, answers) + (attempt ? judgeRetryNote(left) : ''),
        model: options.model,
        effort: options.effort,
        thinking: true,
        isolated: true,
        signal,
      })
    );
    judgeRaws.push(judgeRaw);
    try {
      for (const [id, grade] of readJudgeGrades(judgeRaw, left)) grades.set(id, grade);
    } catch (error) {
      judgeErrors.push(error instanceof Error ? error.message : String(error));
    }
    const still = ungraded(left, grades);
    if (still.length) judgeErrors.push(`Attempt ${attempt + 1} did not grade ${still.map((q) => q.id).join(', ')}`);
  }
  dump.judgeRaws = judgeRaws;
  if (judgeErrors.length) dump.judgeErrors = judgeErrors;
  const scored = scoreAnswers(questions, answers, grades);
  dump.answers = scored.map((answer) => ({
    ...answer,
    question: questions.find((question) => question.id === answer.id)?.question,
    expected: questions.find((question) => question.id === answer.id)?.expected,
  }));
  return { graded: { caseId: item.id, run, answers: scored, rendered }, dump };
}

/**
 * The Brief comparison for one case and run: explain with the Brief, then read and grade the high-level questions from
 * the Brief alone and from the overview alone, and score the Brief on the rubric. Writes its dump.
 */
async function runBriefCase(
  item: ComprehensionCase,
  run: number,
  questions: readonly ComprehensionQuestion[],
  options: ComprehensionOptions,
  folder: string,
  signal: AbortSignal,
  research?: { deps: ResearchDeps; pr: ResearchPr }
): Promise<{ result?: BriefRun; calls: CallRecord[] }> {
  const calls: CallRecord[] = [];
  const name = options.runs > 1 ? `${item.id}.run${run}` : item.id;
  const dump: Record<string, unknown> = { id: item.id, run, mode: 'brief', provider: options.provider, model: options.model, effort: options.effort, title: item.title };
  let result: BriefRun | undefined;
  const generate: Generate = getProvider(options.provider).generate.bind(getProvider(options.provider));
  try {
    await recordCalls(calls, async () => {
      const { explanation, brief } = await explainCase({
        title: item.title,
        description: item.description,
        diff: caseDiff(item),
        provider: options.provider,
        model: options.model,
        effort: options.effort,
        signal,
        stage: inStage,
        brief: true,
        ...(research ? { research } : {}),
      });
      const titles = explanation.sections.map((section) => section.title);
      dump.sections = titles;
      dump.overview = explanation.overview;
      const overviewArm = await readAndGrade(generate, item, run, questions, overviewDocument(explanation.overview), options, signal, 'overview-');
      dump.overviewArm = overviewArm.dump;
      let briefArm: GradedRun;
      let rubric: BriefRun['rubric'];
      if (brief && 'brief' in brief) {
        const markdown = briefMarkdown(brief.brief, titles);
        dump.brief = { ...brief, markdown, words: briefWords(brief.brief) };
        const graded = await readAndGrade(generate, item, run, questions, renderDocument(markdown), options, signal, 'brief-');
        dump.briefArm = graded.dump;
        briefArm = graded.graded;
        const rubricRaw = await inStage('rubric', () =>
          generate({
            systemPrompt: RUBRIC_PROMPT,
            content: `<summary>
${markdown}
</summary>`,
            model: options.model,
            effort: options.effort,
            thinking: false,
            isolated: true,
            signal,
          })
        );
        dump.rubricRaw = rubricRaw;
        try {
          rubric = parseRubric(rubricRaw);
        } catch (error) {
          dump.rubricError = error instanceof Error ? error.message : String(error);
        }
      } else {
        dump.brief = brief ?? { unavailable: 'not written' };
        briefArm = unansweredRun(item.id, run, questions);
      }
      result = {
        caseId: item.id,
        run,
        sections: explanation.sections.length,
        brief: briefArm,
        overview: overviewArm.graded,
        ...(brief && 'unavailable' in brief ? { unavailable: brief.unavailable } : {}),
        ...(brief && 'brief' in brief ? { briefWords: briefWords(brief.brief) } : {}),
        ...(rubric ? { rubric } : {}),
      };
    });
  } catch (error) {
    dump.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.log(`[eval:comprehension] ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  dump.calls = { ...summarizeCalls(calls), list: calls };
  await fs.writeFile(path.join(folder, `${name}.json`), JSON.stringify(dump, null, 2) + '\n');
  return { ...(result ? { result } : {}), calls };
}

/** One case, one run: explain, read, judge. Writes its dump and returns the graded run (undefined when it failed). */
async function runCase(
  item: ComprehensionCase,
  run: number,
  options: ComprehensionOptions,
  variant: Variant,
  folder: string,
  signal: AbortSignal,
  research?: { deps: ResearchDeps; pr: ResearchPr }
): Promise<{ graded?: GradedRun; calls: CallRecord[]; lookups?: number }> {
  const calls: CallRecord[] = [];
  const name = options.runs > 1 ? `${item.id}.run${run}` : item.id;
  const dump: Record<string, unknown> = {
    id: item.id,
    change: item.change,
    run,
    variant: variant.name,
    research: !!research,
    provider: options.provider,
    model: options.model,
    effort: options.effort,
    title: item.title,
  };
  let graded: GradedRun | undefined;
  let lookups: number | undefined;
  const generate = getProvider(options.provider).generate.bind(getProvider(options.provider));
  try {
    await recordCalls(calls, async () => {
      const {
        explanation,
        plan,
        research: researched,
      } = await explainCase({
        title: item.title,
        description: item.description,
        diff: caseDiff(item),
        provider: options.provider,
        model: options.model,
        effort: options.effort,
        signal,
        stage: inStage,
        ...(research ? { research } : {}),
      });
      if (researched) {
        lookups = researched.summary.lookups;
        dump.research = { pr: research?.pr, ...researched };
      }
      const rendered = renderExplanation(explanation);
      dump.plan = {
        summary: plan.summary,
        topics: plan.topics.map((topic) => ({ title: topic.title, hunkIds: topic.hunkIds })),
      };
      dump.explanation = {
        words: rendered.words,
        markdown: rendered.markdown,
        passages: rendered.passages.map(({ id, place, part, wordsBefore, words }) => ({
          id,
          place,
          part,
          wordsBefore,
          words,
        })),
      };

      const readerRaw = await inStage('reader', () =>
        generate({
          systemPrompt: READER_PROMPT,
          content: readerContent(rendered.marked, item.questions),
          model: options.model,
          effort: options.effort,
          thinking: false,
          isolated: true,
          signal,
        })
      );
      dump.readerRaw = readerRaw;
      const answers: ReaderAnswer[] = parseReaderAnswers(readerRaw, item.questions);

      // The judge's reply is read leniently (judge.ts `readJudgeGrades`). One retry asks again for only the questions
      // still ungraded, with the exact form; a question it still leaves out is unscored.
      const grades = new Map<string, JudgeGrade>();
      const judgeErrors: string[] = [];
      const judgeRaws: string[] = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        const left = ungraded(item.questions, grades);
        if (!left.length) break;
        const judgeRaw = await inStage('judge', () =>
          generate({
            systemPrompt: JUDGE_PROMPT,
            content: judgeContent(left, answers) + (attempt ? judgeRetryNote(left) : ''),
            model: options.model,
            effort: options.effort,
            thinking: true,
            isolated: true,
            signal,
          })
        );
        judgeRaws.push(judgeRaw);
        try {
          for (const [id, grade] of readJudgeGrades(judgeRaw, left)) grades.set(id, grade);
        } catch (error) {
          judgeErrors.push(error instanceof Error ? error.message : String(error));
        }
        const still = ungraded(left, grades);
        if (still.length) judgeErrors.push(`Attempt ${attempt + 1} did not grade ${still.map((q) => q.id).join(', ')}`);
      }
      // Every judge reply in full, so a reply that could not be read can be read here.
      dump.judgeRaws = judgeRaws;
      if (judgeErrors.length) dump.judgeErrors = judgeErrors;
      const scored = scoreAnswers(item.questions, answers, grades);
      dump.answers = scored.map((answer) => ({
        ...answer,
        question: item.questions.find((question) => question.id === answer.id)?.question,
        expected: item.questions.find((question) => question.id === answer.id)?.expected,
      }));
      graded = { caseId: item.id, run, answers: scored, rendered };
      dump.metrics = computeMetrics([graded]);
    });
  } catch (error) {
    dump.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.log(`[eval:comprehension] ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  dump.calls = { ...summarizeCalls(calls), list: calls };
  await fs.writeFile(path.join(folder, `${name}.json`), JSON.stringify(dump, null, 2) + '\n');
  return { ...(graded ? { graded } : {}), calls, ...(lookups !== undefined ? { lookups } : {}) };
}

async function main() {
  const options = parseComprehensionArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const cases = selectCases(loadComprehensionCases(CASE_SETS[options.set]), options.cases);
  // A needs-context question whose facts the diff shows would measure nothing: refuse before any call.
  const problems = cases.flatMap(outsideDiffProblems);
  if (problems.length)
    throw new Error(`Needs-context questions that fail the outside-diff check:\n${problems.join('\n')}`);
  const mode = options.research ? 'research' : 'baseline';
  const variant = loadVariant(options.variant);
  if (options.brief) return runBriefComparison(options, cases, variant);
  if (options.update) return runUpdateComparison(options, cases, variant);
  if (options.facts) return runFactsComparison(options, cases, variant);
  const cost = runCost(cases.map(changedFiles), options.runs, options.research);
  const message =
    formatCost(cost, cases.length, options.runs, options.provider, options.model, options.research) +
    `\nCase set: ${options.set} (${cases.length} case${cases.length === 1 ? '' : 's'}).` +
    `\nVariant: ${variant.name}${variant.description ? ` (${variant.description})` : ''}. Research before writing: ${options.research ? 'on, against a repository made for each case' : 'off'}.`;
  if (options.dryRun) {
    console.log(`${message}\nDry run: nothing was called.`);
    return;
  }
  if (!(await confirm(options, message))) return;

  const folder = path.resolve(
    __dirname,
    '../.impeccable/comprehension-eval',
    new Date().toISOString().replace(/[:.]/g, '-')
  );
  await fs.mkdir(folder, { recursive: true });
  const abort = new AbortController();
  const interrupt = () => {
    if (abort.signal.aborted) process.exit(130);
    console.log('\nStopping: no more cases start. Press Ctrl-C again to quit at once.');
    abort.abort(new Error('Interrupted'));
  };
  process.on('SIGINT', interrupt);
  const restore = instrumentProvider(getProvider(options.provider), variant);

  // Research mode: one repository per case (its base and head commits), and the real research step, offline.
  const researchRoot = options.research ? await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-comprehension-eval-')) : '';
  const offlineResearch = options.research ? createOfflineResearch({ root: researchRoot }) : undefined;
  const researchFor = new Map<string, { deps: ResearchDeps; pr: ResearchPr }>();
  if (offlineResearch)
    for (const item of cases) {
      const made = await materializeResearchCase(
        { id: item.id, title: item.title, ...caseRepoFiles(item) },
        researchRoot
      );
      const repo = `eval/${item.id}`;
      offlineResearch.setRemote(repo, made.url);
      researchFor.set(item.id, {
        deps: offlineResearch.deps,
        pr: {
          repo,
          baseSha: made.baseSha,
          headSha: made.headSha,
          title: item.title,
          description: item.description,
          number: 1,
          touchedPaths: made.touched,
        },
      });
    }

  const jobs = Array.from({ length: options.runs }, (_, index) =>
    cases.map((item) => ({ item, run: index + 1 }))
  ).flat();
  const graded: GradedRun[] = [];
  const allCalls: CallRecord[] = [];
  const lookups = new Map<string, number>();
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !abort.signal.aborted) {
      const { item, run } = jobs[next++];
      console.log(`[eval:comprehension] ${item.id} (run ${run})`);
      const result = await runCase(item, run, options, variant, folder, abort.signal, researchFor.get(item.id));
      allCalls.push(...result.calls);
      if (result.lookups !== undefined) lookups.set(item.id, (lookups.get(item.id) ?? 0) + result.lookups);
      if (result.graded) graded.push(result.graded);
      else failed++;
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(options.parallel, jobs.length) }, worker));
  } finally {
    restore();
    process.off('SIGINT', interrupt);
    await offlineResearch?.dispose();
    if (researchRoot) await fs.rm(researchRoot, { recursive: true, force: true });
  }

  const order = new Map(cases.map((item, index) => [item.id, index]));
  graded.sort((a, b) => a.run - b.run || (order.get(a.caseId) ?? 0) - (order.get(b.caseId) ?? 0));
  const calls = summarizeCalls(allCalls);
  const summary = {
    variant: variant.name,
    provider: options.provider,
    model: options.model,
    effort: options.effort,
    runs: options.runs,
    research: options.research,
    mode,
    set: options.set,
    cases: cases.map((item) => item.id),
    failed,
    pooled: computeMetrics(graded),
    perCase: Object.fromEntries(
      cases.map((item) => [item.id, computeMetrics(graded.filter((run) => run.caseId === item.id))])
    ),
    calls,
    ...(options.research ? { researchLookups: Object.fromEntries(lookups) } : {}),
  };
  await fs.writeFile(path.join(folder, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`\n${formatReport(graded, mode)}`);
  if (failed) console.log(`\n${failed} case run${failed === 1 ? '' : 's'} failed; see their dumps.`);
  for (const field of VARIANT_FIELDS)
    if (variant[field] && !calls.variantApplied[field])
      console.log(`\nThe variant's ${field} was applied to no call: its text was not found in any system prompt.`);
  if (options.research) {
    const researchCalls = allCalls.filter((call) => call.stage === 'research').length;
    const total = [...lookups.values()].reduce((sum, value) => sum + value, 0);
    console.log(`\nResearch: ${researchCalls} researcher calls, ${total} lookups`);
    for (const item of cases) console.log(`  ${item.id.padEnd(30)} ${lookups.get(item.id) ?? 0} lookups`);
  }
  console.log(
    `\nCalls: ${calls.calls} (${Object.entries(calls.byStage)
      .map(([stage, count]) => `${stage} ${count}`)
      .join(
        ', '
      )}${calls.failed ? `; ${calls.failed} failed` : ''}), about ${Math.round(calls.approxInputTokens / 1000)}k input and ${Math.round(calls.approxOutputTokens / 1000)}k output tokens.`
  );
  console.log(`Per-case dumps: ${folder}`);
}

/** Research mode's repositories, one per case, and the offline research step. */
async function researchSetup(cases: readonly ComprehensionCase[]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-comprehension-eval-'));
  const offline = createOfflineResearch({ root });
  const byCase = new Map<string, { deps: ResearchDeps; pr: ResearchPr }>();
  for (const item of cases) {
    const made = await materializeResearchCase({ id: item.id, title: item.title, ...caseRepoFiles(item) }, root);
    const repo = `eval/${item.id}`;
    offline.setRemote(repo, made.url);
    byCase.set(item.id, {
      deps: offline.deps,
      pr: { repo, baseSha: made.baseSha, headSha: made.headSha, title: item.title, description: item.description, number: 1, touchedPaths: made.touched },
    });
  }
  return {
    byCase,
    dispose: async () => {
      await offline.dispose();
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

/** `--brief`: the Brief against the overview, on the high-level questions (scripts/comprehension-eval/brief.ts). */
async function runBriefComparison(options: ComprehensionOptions, cases: readonly ComprehensionCase[], variant: Variant) {
  const extra = loadBriefQuestions(cases);
  const questionsFor = new Map(cases.map((item) => [item.id, briefQuestionSet(item, extra)]));
  const empty = cases.filter((item) => !questionsFor.get(item.id)?.length);
  if (empty.length) throw new Error(`No high-level questions for ${empty.map((item) => item.id).join(', ')}`);
  const questions = [...questionsFor.values()].reduce((sum, list) => sum + list.length, 0);
  const cost = briefRunCost(cases.map(changedFiles), options.runs);
  const message =
    formatBriefCost(cost, cases.length, options.runs, Math.round(questions / cases.length), options.provider, options.model) +
    `\nCases: ${cases.length}, ${questions} questions (${cases.map((item) => `${item.id} ${questionsFor.get(item.id)?.map((q) => q.kind).join('/')}`).join('; ')}).` +
    `\nVariant: ${variant.name}${variant.description ? ` (${variant.description})` : ''}. Research before writing: ${options.research ? 'on' : 'off'}.`;
  if (options.dryRun) {
    console.log(`${message}\nDry run: nothing was called.`);
    return;
  }
  if (!(await confirm(options, message))) return;
  const folder = path.resolve(__dirname, '../.impeccable/comprehension-eval', `brief-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  await fs.mkdir(folder, { recursive: true });
  const abort = new AbortController();
  const interrupt = () => {
    if (abort.signal.aborted) process.exit(130);
    console.log('\nStopping: no more cases start. Press Ctrl-C again to quit at once.');
    abort.abort(new Error('Interrupted'));
  };
  process.on('SIGINT', interrupt);
  const restore = instrumentProvider(getProvider(options.provider), variant);
  const research = options.research ? await researchSetup(cases) : undefined;
  const jobs = Array.from({ length: options.runs }, (_, index) => cases.map((item) => ({ item, run: index + 1 }))).flat();
  const results: BriefRun[] = [];
  const allCalls: CallRecord[] = [];
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !abort.signal.aborted) {
      const { item, run } = jobs[next++];
      console.log(`[eval:comprehension] ${item.id} (Brief, run ${run})`);
      const outcome = await runBriefCase(item, run, questionsFor.get(item.id) ?? [], options, folder, abort.signal, research?.byCase.get(item.id));
      allCalls.push(...outcome.calls);
      if (outcome.result) results.push(outcome.result);
      else failed++;
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(options.parallel, jobs.length) }, worker));
  } finally {
    restore();
    process.off('SIGINT', interrupt);
    await research?.dispose();
  }
  const order = new Map(cases.map((item, index) => [item.id, index]));
  results.sort((a, b) => a.run - b.run || (order.get(a.caseId) ?? 0) - (order.get(b.caseId) ?? 0));
  const calls = summarizeCalls(allCalls);
  const report = formatBriefReport(results);
  await fs.writeFile(
    path.join(folder, 'summary.json'),
    JSON.stringify({ mode: 'brief', provider: options.provider, model: options.model, effort: options.effort, runs: options.runs, cases: cases.map((item) => item.id), failed, results, calls }, null, 2) + '\n'
  );
  console.log(`\n${report}`);
  if (failed) console.log(`\n${failed} case run${failed === 1 ? '' : 's'} failed; see their dumps.`);
  console.log(
    `\nCalls: ${calls.calls} (${Object.entries(calls.byStage)
      .map(([stage, count]) => `${stage} ${count}`)
      .join(', ')}${calls.failed ? `; ${calls.failed} failed` : ''}), about ${Math.round(calls.approxInputTokens / 1000)}k input and ${Math.round(calls.approxOutputTokens / 1000)}k output tokens.`
  );
  console.log(`Per-case dumps: ${folder}`);
}

/**
 * One update case and run: the full rewrite of the second push, read and judged; the first push's explanation; and the
 * second push as an update of it, read and judged. Each arm's calls are recorded apart. Writes its dump.
 */
async function runUpdateCase(
  item: ComprehensionCase,
  run: number,
  options: ComprehensionOptions,
  folder: string,
  signal: AbortSignal,
  diagrams?: PipelineInput['diagrams']
): Promise<UpdateRun> {
  const name = options.runs > 1 ? `${item.id}.run${run}` : item.id;
  const result: UpdateRun = { caseId: item.id, run, ...(item.push ? { push: item.push } : {}), ...(item.scale ? { scale: item.scale } : {}), calls: { full: [], first: [], reuse: [] } };
  const dump: Record<string, unknown> = { id: item.id, push: item.push, run, mode: 'update', provider: options.provider, model: options.model, effort: options.effort, title: item.title };
  const generate: Generate = getProvider(options.provider).generate.bind(getProvider(options.provider));
  const base = {
    title: item.title,
    description: item.description,
    provider: options.provider,
    model: options.model,
    effort: options.effort,
    signal,
    stage: inStage,
    ...(diagrams ? { diagrams } : {}),
  };
  try {
    await recordCalls(result.calls.full, async () => {
      const full = await explainCase({ ...base, diff: caseDiff(item) });
      const rendered = renderExplanation(full.explanation);
      dump.full = {
        sections: full.explanation.sections.map((section) => section.title),
        markdown: rendered.markdown,
        ...(diagrams ? { diagrams: full.slides.map((slide) => slide.diagrams?.length ?? 0), overviewDiagrams: full.overviewDiagrams?.length ?? 0 } : {}),
      };
      const graded = await readAndGrade(generate, item, run, item.questions, rendered, options, signal);
      dump.fullArm = graded.dump;
      result.full = graded.graded;
    });
    const first = await recordCalls(result.calls.first, () => explainCase({ ...base, diff: casePreviousDiff(item) }));
    dump.first = { sections: first.explanation.sections.map((section) => section.title) };
    await recordCalls(result.calls.reuse, async () => {
      const update = await explainCase({
        ...base,
        diff: caseDiff(item),
        previous: {
          slides: first.slides,
          overview: first.explanation.overview,
          description: item.description,
          terms: first.explanation.sections.map((section) => section.terms),
        },
      });
      if (update.reuse) result.kept = update.reuse;
      const rendered = renderExplanation(update.explanation);
      dump.reuse = {
        kept: update.reuse,
        sections: update.explanation.sections.map((section) => section.title),
        markdown: rendered.markdown,
        ...(diagrams ? { diagrams: update.slides.map((slide) => slide.diagrams?.length ?? 0), overviewDiagrams: update.overviewDiagrams?.length ?? 0 } : {}),
      };
      const graded = await readAndGrade(generate, item, run, item.questions, rendered, options, signal);
      dump.reuseArm = graded.dump;
      result.reuse = graded.graded;
    });
  } catch (error) {
    dump.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.log(`[eval:comprehension] ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  dump.calls = { full: summarizeCalls(result.calls.full), first: summarizeCalls(result.calls.first), reuse: summarizeCalls(result.calls.reuse) };
  await fs.writeFile(path.join(folder, `${name}.json`), JSON.stringify(dump, null, 2) + '\n');
  return result;
}

/** `--update`: the full rewrite against the reuse update, on the update set (scripts/comprehension-eval/update.ts). */
async function runUpdateComparison(options: ComprehensionOptions, cases: readonly ComprehensionCase[], variant: Variant) {
  const missing = cases.filter((item) => !item.previousDiffPath);
  if (missing.length) throw new Error(`Not update cases: ${missing.map((item) => item.id).join(', ')}`);
  const cost = updateRunCost(
    cases.map((item) => ({ firstFiles: filesIn(casePreviousDiff(item)), secondFiles: changedFiles(item) })),
    options.runs,
    options.diagrams === 'automatic'
  );
  const large = cases.filter((item) => item.scale === 'large');
  const largeCost = updateRunCost(
    large.map((item) => ({ firstFiles: filesIn(casePreviousDiff(item)), secondFiles: changedFiles(item) })),
    options.runs,
    options.diagrams === 'automatic'
  );
  const message =
    formatUpdateCost(cost, cases.length, options.runs, options.provider, options.model) +
    (large.length && large.length < cases.length
      ? `\nOf these, the ${large.length} large case${large.length === 1 ? '' : 's'} alone: about ${largeCost.typical} calls (typical range ${largeCost.low}–${largeCost.high}).`
      : '') +
    `\nCases: ${cases.map((item) => `${item.id} (${item.push ?? 'push'})`).join(', ')}.` +
    `\nVariant: ${variant.name}${variant.description ? ` (${variant.description})` : ''}. Diagrams: ${options.diagrams === 'automatic' ? 'Automatic, drawn and reviewed in both arms (an offscreen Electron renders them)' : 'off'}.`;
  if (options.dryRun) {
    console.log(`${message}\nDry run: nothing was called.`);
    return;
  }
  if (!(await confirm(options, message))) return;
  // Diagrams render in an offscreen Electron, as the diagram eval's do (scripts/diagram-eval/render.ts): one at a time.
  const renderer = options.diagrams === 'automatic' ? serialRenderer(await startElectronRenderer()) : undefined;
  const diagrams = renderer ? { render: pipelineRender((diagram, renderSignal) => renderer.render(diagram, renderSignal)) } : undefined;
  const folder = path.resolve(__dirname, '../.impeccable/comprehension-eval', `update-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  await fs.mkdir(folder, { recursive: true });
  const abort = new AbortController();
  const interrupt = () => {
    if (abort.signal.aborted) process.exit(130);
    console.log('\nStopping: no more cases start. Press Ctrl-C again to quit at once.');
    abort.abort(new Error('Interrupted'));
  };
  process.on('SIGINT', interrupt);
  const restore = instrumentProvider(getProvider(options.provider), variant);
  const jobs = Array.from({ length: options.runs }, (_, index) => cases.map((item) => ({ item, run: index + 1 }))).flat();
  const runs: UpdateRun[] = [];
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !abort.signal.aborted) {
      const { item, run } = jobs[next++];
      console.log(`[eval:comprehension] ${item.id} (update, run ${run})`);
      runs.push(await runUpdateCase(item, run, options, folder, abort.signal, diagrams));
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(options.parallel, jobs.length) }, worker));
  } finally {
    restore();
    process.off('SIGINT', interrupt);
    await renderer?.close();
  }
  const order = new Map(cases.map((item, index) => [item.id, index]));
  runs.sort((a, b) => a.run - b.run || (order.get(a.caseId) ?? 0) - (order.get(b.caseId) ?? 0));
  const failed = runs.filter((run) => !run.full || !run.reuse).length;
  const all = runs.flatMap((run) => [...run.calls.full, ...run.calls.first, ...run.calls.reuse]);
  await fs.writeFile(
    path.join(folder, 'summary.json'),
    JSON.stringify(
      {
        mode: 'update',
        provider: options.provider,
        model: options.model,
        effort: options.effort,
        runs: options.runs,
        cases: cases.map((item) => item.id),
        failed,
        full: computeMetrics(completedRuns(runs).flatMap((run) => (run.full ? [run.full] : []))),
        reuse: computeMetrics(completedRuns(runs).flatMap((run) => (run.reuse ? [run.reuse] : []))),
        failedCases: runs.filter((run) => !run.full || !run.reuse).map((run) => `${run.caseId}.${run.run}`),
        regressions: updateRegressions(runs),
        kept: Object.fromEntries(runs.map((run) => [`${run.caseId}.${run.run}`, run.kept])),
        calls: { full: summarizeCalls(runs.flatMap((run) => run.calls.full)), first: summarizeCalls(runs.flatMap((run) => run.calls.first)), reuse: summarizeCalls(runs.flatMap((run) => run.calls.reuse)), all: summarizeCalls(all) },
      },
      null,
      2
    ) + '\n'
  );
  console.log(`\n${formatUpdateReport(runs)}`);
  if (failed) console.log(`\n${failed} case run${failed === 1 ? '' : 's'} failed; see their dumps.`);
  console.log(`\nCalls in all: ${all.length}. Per-case dumps: ${folder}`);
}

/**
 * One case and run of the facts comparison: the "before" arm (no known-facts directive, no facts in the grounding pass)
 * and the "after" arm (as the app runs now), each explained with its Brief, read and judged. Writes its dump.
 */
async function runFactsCase(
  item: ComprehensionCase,
  run: number,
  options: ComprehensionOptions,
  folder: string,
  signal: AbortSignal,
  research?: { deps: ResearchDeps; pr: ResearchPr }
): Promise<{ result: FactsRun; calls: CallRecord[] }> {
  const name = options.runs > 1 ? `${item.id}.run${run}` : item.id;
  const result: FactsRun = { caseId: item.id, run };
  const calls: CallRecord[] = [];
  const dump: Record<string, unknown> = { id: item.id, run, mode: 'facts', provider: options.provider, model: options.model, effort: options.effort, title: item.title };
  const generate: Generate = getProvider(options.provider).generate.bind(getProvider(options.provider));
  for (const arm of ['before', 'after'] as const) {
    try {
      const armResult = await recordCalls(
        calls,
        async (): Promise<FactsArm> => {
          const explained = await explainCase({
            title: item.title,
            description: item.description,
            diff: caseDiff(item),
            provider: options.provider,
            model: options.model,
            effort: options.effort,
            signal,
            stage: inStage,
            brief: true,
            facts: arm === 'after',
            ...(research ? { research } : {}),
          });
          const rendered = renderExplanation(explained.explanation);
          const graded = await readAndGrade(generate, item, run, item.questions, rendered, options, signal, `${arm}-`);
          const value = factsArm({
            graded: graded.graded,
            explanation: explained.explanation,
            ...(explained.brief ? { brief: explained.brief } : {}),
            facts: explained.knownFacts,
            grounding: explained.grounding,
          });
          dump[arm] = {
            facts: explained.knownFacts,
            grounding: explained.grounding,
            claims: value.claims,
            brief: explained.brief && 'brief' in explained.brief ? briefMarkdown(explained.brief.brief, explained.explanation.sections.map((section) => section.title)) : explained.brief,
            markdown: rendered.markdown,
            reading: graded.dump,
          };
          return value;
        },
        arm === 'before' ? withoutFactsDirective : undefined
      );
      result[arm] = armResult;
    } catch (error) {
      dump[`${arm}Error`] = error instanceof Error ? (error.stack ?? error.message) : String(error);
      console.log(`[eval:comprehension] ${name} (${arm}) failed: ${error instanceof Error ? error.message : String(error)}`);
      if (signal.aborted) break;
    }
  }
  dump.calls = { ...summarizeCalls(calls), list: calls };
  await fs.writeFile(path.join(folder, `${name}.json`), JSON.stringify(dump, null, 2) + '\n');
  return { result, calls };
}

/** `--facts`: each case before and after known facts, with its Brief (scripts/comprehension-eval/facts.ts). */
async function runFactsComparison(options: ComprehensionOptions, cases: readonly ComprehensionCase[], variant: Variant) {
  const cost = factsRunCost(cases.map(changedFiles), options.runs);
  const message =
    formatFactsCost(cost, cases.length, options.runs, options.provider, options.model) +
    `\nCase set: ${options.set} (${cases.length} case${cases.length === 1 ? '' : 's'}: ${cases.map((item) => item.id).join(', ')}).` +
    `\nVariant: ${variant.name}${variant.description ? ` (${variant.description})` : ''}. Research before writing: ${options.research ? 'on' : 'off'}.`;
  if (options.dryRun) {
    console.log(`${message}\nDry run: nothing was called.`);
    return;
  }
  if (!(await confirm(options, message))) return;
  const folder = path.resolve(__dirname, '../.impeccable/comprehension-eval', `facts-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  await fs.mkdir(folder, { recursive: true });
  const abort = new AbortController();
  const interrupt = () => {
    if (abort.signal.aborted) process.exit(130);
    console.log('\nStopping: no more cases start. Press Ctrl-C again to quit at once.');
    abort.abort(new Error('Interrupted'));
  };
  process.on('SIGINT', interrupt);
  const restore = instrumentProvider(getProvider(options.provider), variant);
  const research = options.research ? await researchSetup(cases) : undefined;
  const jobs = Array.from({ length: options.runs }, (_, index) => cases.map((item) => ({ item, run: index + 1 }))).flat();
  const runs: FactsRun[] = [];
  const allCalls: CallRecord[] = [];
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !abort.signal.aborted) {
      const { item, run } = jobs[next++];
      console.log(`[eval:comprehension] ${item.id} (facts, run ${run})`);
      const outcome = await runFactsCase(item, run, options, folder, abort.signal, research?.byCase.get(item.id));
      allCalls.push(...outcome.calls);
      runs.push(outcome.result);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(options.parallel, jobs.length) }, worker));
  } finally {
    restore();
    process.off('SIGINT', interrupt);
    await research?.dispose();
  }
  const order = new Map(cases.map((item, index) => [item.id, index]));
  runs.sort((a, b) => a.run - b.run || (order.get(a.caseId) ?? 0) - (order.get(b.caseId) ?? 0));
  const calls = summarizeCalls(allCalls);
  const graded = (arm: 'before' | 'after') => runs.flatMap((run) => (run[arm]?.graded ? [run[arm].graded] : []));
  await fs.writeFile(
    path.join(folder, 'summary.json'),
    JSON.stringify(
      {
        mode: 'facts',
        provider: options.provider,
        model: options.model,
        effort: options.effort,
        runs: options.runs,
        cases: cases.map((item) => item.id),
        before: computeMetrics(graded('before')),
        after: computeMetrics(graded('after')),
        claims: runs.map((run) => ({ caseId: run.caseId, run: run.run, before: run.before?.claims, after: run.after?.claims })),
        newMisleads: newMisleads(runs),
        calls,
      },
      null,
      2
    ) + '\n'
  );
  console.log(`\n${formatFactsReport(runs)}`);
  console.log(
    `\nCalls: ${calls.calls} (${Object.entries(calls.byStage)
      .map(([stage, count]) => `${stage} ${count}`)
      .join(', ')}${calls.failed ? `; ${calls.failed} failed` : ''}), about ${Math.round(calls.approxInputTokens / 1000)}k input and ${Math.round(calls.approxOutputTokens / 1000)}k output tokens.`
  );
  console.log(`Per-case dumps: ${folder}`);
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

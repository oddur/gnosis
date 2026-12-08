import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { getProvider } from '../lib/provider';
import { instrumentProvider, inStage, recordCalls, summarizeCalls, type CallRecord } from './comprehension-eval/calls';
import { CASE_SETS, caseDiff, loadComprehensionCases, type ComprehensionCase } from './comprehension-eval/cases';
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
import { explainCase } from './comprehension-eval/pipeline';
import { parseReaderAnswers, READER_PROMPT, readerContent, type ReaderAnswer } from './comprehension-eval/reader';
import { renderExplanation } from './comprehension-eval/render';
import { caseRepoFiles, outsideDiffProblems } from './comprehension-eval/repo';
import { materializeResearchCase } from './research-eval-lib';
import { createOfflineResearch } from './research-offline';
import type { ResearchDeps } from '../lib/research-pipeline';
import type { ResearchPr } from '../lib/research-findings';
import { loadVariant, VARIANT_FIELDS, type Variant } from './comprehension-eval/variants';
import { buildIndexedHunks } from '../lib/diff-parse';

/**
 * npm run eval:comprehension -- --yes [--research] [--set default|context] [--runs N] [--parallel N] [--cases a,b] [--variant <name>]
 *
 * How well a reader understands a PR from its explanation alone. For each case in tests/fixtures/comprehension-eval/,
 * the app's explanation pipeline explains the diff (scripts/comprehension-eval/pipeline.ts); a reader model answers
 * the case's questions from the explanation's text only (no diff, no repository); a judge grades each answer against
 * the expected one, with deterministic checks on top. It prints accuracy, the misled rate (wrong answers: the most
 * important number), the not-stated rate, accuracy by question kind, the reading cost and the explanation length.
 * Per-case dumps go to .impeccable/comprehension-eval/<timestamp>/ (gitignored). Real model calls: it prints the cost
 * and asks first. See evals/README.md.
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

const changedFiles = (item: ComprehensionCase) =>
  new Set(buildIndexedHunks(caseDiff(item), {}, {}).map((hunk) => hunk.filePath)).size;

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
  const cost = runCost(cases.map(changedFiles), options.runs, options.research);
  const message =
    formatCost(cost, cases.length, options.runs, options.provider, options.model, options.research) +
    `\nCase set: ${options.set} (${cases.length} case${cases.length === 1 ? '' : 's'}).` +
    `\nVariant: ${variant.name}${variant.description ? ` (${variant.description})` : ''}. Research before writing: ${options.research ? 'on, against a repository made for each case' : 'off'}.`;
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

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

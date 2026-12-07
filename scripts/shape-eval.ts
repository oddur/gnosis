import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { planReview } from '../lib/agent';
import { buildPlannerContext } from '../lib/context-builder';
import { buildIndexedHunks, formatHunkIndexForPrompt } from '../lib/diff-parse';
import { explanationPublicApi } from '../lib/explanation-outlines';
import { DEFAULT_CLAUDE_MODEL, type ModelId, type Provider } from '../lib/models';
import type { ChangedFile, PrMetadata } from '../lib/types';
import { formatProseStyleReport, type ProseStyleItem } from './prose-style-eval-lib';
import { DEFAULT_SET, loadShapeEvalSet, scoreShapeEval, type ShapeEvalCase, type ShapeEvalResult } from './shape-eval-lib';

/**
 * npm run eval:shapes                      Runs the planner's shape detection over the labelled set
 *                                          (tests/fixtures/shape-eval.json) and prints the hits and confusions.
 *                                          It makes one real model call per case, so it asks first.
 * npm run eval:shapes -- --yes             Runs without asking.
 * Options: --set <file>, --provider claude|codex, --model <id>, --effort <level>.
 * It also prints the prose-style check of each overview summary (scripts/prose-style-eval-lib.ts), with no extra call.
 * See docs/explanation-shapes.md.
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

/** The case's diff and what the planner reads about it. A PR is read with the GitHub CLI (`gh`). */
function readCase(item: ShapeEvalCase): { title: string; description: string; diff: string } {
  if (item.diffPath) return { title: item.title ?? item.diffPath, description: item.description ?? '', diff: fs.readFileSync(item.diffPath, 'utf8').replace(/\r\n/g, '\n') };
  const url = item.prUrl ?? '';
  const view = JSON.parse(execFileSync('gh', ['pr', 'view', url, '--json', 'title,body'], { encoding: 'utf8' })) as { title: string; body: string };
  const diff = execFileSync('gh', ['pr', 'diff', url], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return { title: item.title ?? view.title, description: view.body, diff };
}

/** The planner's input, as src/main.ts builds it, without file contents: the hunks and the PR's metadata. */
function plannerInput(title: string, description: string, diff: string) {
  const hunks = buildIndexedHunks(diff, {}, {});
  const files = new Map<string, ChangedFile>();
  for (const hunk of hunks) {
    const file = files.get(hunk.filePath) ?? { filename: hunk.filePath, status: 'modified', additions: 0, deletions: 0 };
    file.additions += hunk.additions;
    file.deletions += hunk.deletions;
    files.set(hunk.filePath, file);
  }
  const prData = { title, description, author: 'eval', baseBranch: 'main' } as PrMetadata;
  const hunkIndex = formatHunkIndexForPrompt(hunks);
  // Public API changes (#397) as main finds them without file contents: from the hunks, marked partial.
  const publicApi = explanationPublicApi(hunks, new Map());
  return { hunkIndex, context: buildPlannerContext(prData, [...files.values()], hunkIndex, '', null, hunks, [], publicApi) };
}

async function confirm(count: number, provider: string, model: string): Promise<boolean> {
  console.log(`The shape eval makes ${count} real model ${count === 1 ? 'call' : 'calls'} with ${provider} ${model}, within your usage limits.`);
  if (args.includes('--yes')) return true;
  if (!process.stdin.isTTY) {
    console.log('Nothing was called. Add --yes to run it without a terminal.');
    return false;
  }
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('Run it? [y/N] ');
  prompt.close();
  return /^y(es)?$/i.test(answer.trim());
}

async function main() {
  const set = option('--set') ?? DEFAULT_SET;
  const provider = (option('--provider') ?? 'claude') as Provider;
  const model = (option('--model') ?? DEFAULT_CLAUDE_MODEL) as ModelId;
  const effort = option('--effort') as import('../lib/effort').Effort | undefined;
  const cases = loadShapeEvalSet(set);
  if (!cases.length) {
    console.log(`${set} has no cases. Add labelled changes to it (docs/explanation-shapes.md).`);
    return;
  }
  if (!(await confirm(cases.length, provider, model))) return;
  const results: ShapeEvalResult[] = [];
  const style: ProseStyleItem[] = [];
  for (const item of cases) {
    const name = item.id ?? item.title ?? item.prUrl ?? item.diffPath ?? '';
    const base = {
      name,
      expectedPrimary: item.expectedPrimary,
      expectedExtras: item.expectedExtras ?? [],
      acceptablePrimary: item.acceptablePrimary,
      noExtras: item.noExtras,
    };
    try {
      const { title, description, diff } = readCase(item);
      const input = plannerInput(title, description, diff);
      console.log(`[eval:shapes] ${name}`);
      const plan = await planReview(input.hunkIndex, input.context, provider, model, undefined, false, undefined, { effort });
      results.push({ ...base, detected: plan.shapeInfo });
      style.push({ id: name, text: plan.summary });
    } catch (error) {
      results.push({ ...base, error: error instanceof Error ? error.message : String(error) });
    }
  }
  console.log(`\n${scoreShapeEval(results)}`);
  // The planner's overview summary, checked for the prose style with no extra call.
  console.log(`\n${formatProseStyleReport(style)}`);
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

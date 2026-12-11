import readline from 'node:readline/promises';
import { generateSlide } from '../lib/agent';
import { HUNK_TAGS_WRITER_DIRECTIVE } from '../lib/hunk-tags';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, type ModelId, type Provider } from '../lib/models';
import { HUNK_TAG_EVAL_SET } from './hunk-tags-eval-set';
import { formatHunkTagReport, hunkTagCaseContext, passesBar, predictions, scoreHunkTags, type HunkTagPrediction } from './hunk-tags-eval-lib';

/**
 * npm run eval:hunk-tags                  Runs the real section writer on each synthetic PR in
 *                                         scripts/hunk-tags-eval-set.ts (10 cases, 60 hand-labelled hunks), merges its
 *                                         `hunkTags` with the rule tags as the app does, and scores them: "look closely"
 *                                         precision (bar 85%), risky hunks given a supporting tag, risky hunks tagged
 *                                         Chore (bar 0), and the share left untagged. One writer call per case per run
 *                                         (a second only when an answer fails to parse), 5 runs by default: about 50
 *                                         calls. It asks first.
 * npm run eval:hunk-tags -- --dry-run     Builds every case's writer context and checks its labels, then prints the
 *                                         plan and the call estimate. No model call.
 * Options: --yes, --runs <n>, --case <id>, --provider claude|codex, --model <id>, --effort <level>.
 * Run it from a fresh worktree on main (docs: code-class tags design, section 5).
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function confirm(calls: number, provider: string, model: string): Promise<boolean> {
  console.log(`The code-class tag eval makes about ${calls} real model calls (one writer call per case per run) with ${provider} ${model}, within your usage limits.`);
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
  const provider = (option('--provider') ?? 'claude') as Provider;
  const model = (option('--model') ?? (provider === 'codex' ? DEFAULT_CODEX_MODEL : DEFAULT_CLAUDE_MODEL)) as ModelId;
  const effort = option('--effort') as import('../lib/effort').Effort | undefined;
  const runs = Math.max(1, Math.trunc(Number(option('--runs') ?? 5)) || 5);
  const only = option('--case');
  const cases = HUNK_TAG_EVAL_SET.filter((item) => !only || item.id === only);
  if (!cases.length) throw Error(`No case ${only ?? ''}`);
  // Every context is built and every label checked before anything is called.
  const prepared = cases.map((item) => ({ item, ...hunkTagCaseContext(item) }));
  const calls = prepared.length * runs;
  if (args.includes('--dry-run')) {
    const hunks = prepared.reduce((total, { hunks }) => total + hunks.length, 0);
    const ruled = prepared.reduce((total, { hunks }) => total + hunks.filter((hunk) => hunk.rule).length, 0);
    console.log(`Dry run: ${prepared.length} cases, ${hunks} labelled hunks (${hunks - ruled} for the writer, ${ruled} tagged by rules), ${runs} ${runs === 1 ? 'run' : 'runs'}.`);
    for (const { item, hunks: list, context } of prepared)
      console.log(
        `- ${item.id}: ${list.length} hunks, ${context.length.toLocaleString()} characters of context; labels ${list.map((hunk) => `${hunk.id}=${hunk.label}${hunk.rule ? ' (rule)' : ''}${hunk.trap ? ` [${hunk.trap}]` : ''}`).join(', ')}`
      );
    console.log(`\nThe writer's tag instruction:\n${HUNK_TAGS_WRITER_DIRECTIVE}\n`);
    console.log(`A real run makes about ${calls} model calls (${prepared.length} cases × ${runs} runs) with ${provider} ${model}. Nothing was called.`);
    return;
  }
  if (!(await confirm(calls, provider, model))) return;
  const all: (HunkTagPrediction & { writer: boolean })[] = [];
  const failures: string[] = [];
  for (let run = 1; run <= runs; run++)
    for (const { item, context, hunks } of prepared) {
      console.log(`[eval:hunk-tags] run ${run}/${runs} ${item.id}`);
      try {
        const slide = await generateSlide({ topicContext: context, shownHunkIds: hunks.map((hunk) => hunk.id), providerName: provider, model, effort });
        const writer = new Set(hunks.filter((hunk) => !hunk.rule).map((hunk) => hunk.id));
        for (const prediction of predictions(hunks, slide.hunkTags))
          all.push({ ...prediction, id: `${item.id} ${prediction.id} (run ${run})`, writer: writer.has(prediction.id) });
      } catch (error) {
        failures.push(`${item.id} (run ${run}): ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  const score = scoreHunkTags(all);
  console.log(`\n${formatHunkTagReport(score, runs, failures)}`);
  if (!passesBar(score) || failures.length) process.exitCode = 1;
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

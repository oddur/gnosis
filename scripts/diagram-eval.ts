import path from 'node:path';
import readline from 'node:readline/promises';
import type { Effort } from '../lib/effort';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, type ModelId, type Provider } from '../lib/models';
import { getProvider } from '../lib/provider';
import { loadPipeline } from './diagram-eval/pipeline-adapter';
import { startElectronRenderer } from './diagram-eval/render';
import { runDiagramEval } from './diagram-eval/run';
import { loadScenarios } from './diagram-eval/scenarios';
import { formatSummary } from './diagram-eval/scoring';
import { createStubPipeline, stubJudge } from './diagram-eval/stub-pipeline';

/**
 * npm run eval:diagrams-v2                 Runs every diagram eval scenario through the diagram pipeline, renders each
 *                                          diagram in light and dark, asks a judge about each shown one, and writes
 *                                          .impeccable/diagram-eval/<timestamp>/ (index.html, summary.json, PNGs).
 *                                          It makes real model calls (about 150 a run), so it asks first.
 * npm run eval:diagrams-v2 -- --yes        Runs without asking. Without a terminal and without --yes it calls nothing.
 * Options: --provider claude|codex, --model <id>, --effort <level>, --concurrency N (diagram calls at a time),
 *          --only <id>[,<id>], --runs N, --stub (canned diagrams, no model calls).
 * See docs/diagram-evals.md.
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

/** About how many calls a scenario takes: the plan, then per diagram a generation, a review, a repair now and then, and the judge. */
export const CALLS_PER_SCENARIO = 12.5;

async function confirm(calls: number, provider: string, model: string): Promise<boolean> {
  console.log(
    `The diagram eval makes about ${calls} real model calls with ${provider} ${model}, within your usage limits.`
  );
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
  const stub = args.includes('--stub');
  const providerName = option('--provider') ?? 'claude';
  if (providerName !== 'claude' && providerName !== 'codex') throw new Error('--provider must be claude or codex');
  const provider: Provider = providerName;
  const model = (option('--model') ?? (provider === 'codex' ? DEFAULT_CODEX_MODEL : DEFAULT_CLAUDE_MODEL)) as ModelId;
  const effort = option('--effort') as Effort | undefined;
  const concurrency = option('--concurrency') ? Number(option('--concurrency')) : undefined;
  if (concurrency !== undefined && (!Number.isInteger(concurrency) || concurrency < 1))
    throw new Error('--concurrency must be a whole number of at least 1');
  const runs = Number(option('--runs') ?? 1);
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a whole number of at least 1');
  const only = option('--only')
    ?.split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  const all = loadScenarios();
  const unknown = only?.filter((id) => !all.some((scenario) => scenario.id === id)) ?? [];
  if (unknown.length)
    throw new Error(`No scenario ${unknown.join(', ')}. Scenarios: ${all.map((scenario) => scenario.id).join(', ')}`);
  const scenarios = only ? all.filter((scenario) => only.includes(scenario.id)) : all;

  const pipeline = stub ? createStubPipeline(scenarios) : await loadPipeline();
  if (!pipeline) {
    console.log(
      'The diagram pipeline (generateExplanationDiagrams) is not on this branch yet, so there is nothing to evaluate. ' +
        'Run with --stub to check the harness and the gallery without model calls (docs/diagram-evals.md).'
    );
    process.exitCode = 1;
    return;
  }
  if (!stub && !(await confirm(Math.round(scenarios.length * runs * CALLS_PER_SCENARIO), provider, model))) return;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.resolve(__dirname, '..', '.impeccable/diagram-eval', stamp);
  const renderer = await startElectronRenderer();
  try {
    const report = await runDiagramEval({
      scenarios,
      runs,
      pipeline,
      renderer,
      generate: stub ? stubJudge() : (options) => getProvider(provider).generate(options),
      provider,
      model,
      ...(effort ? { effort } : {}),
      ...(concurrency ? { concurrency } : {}),
      outDir,
      log: (line) => console.log(line),
    });
    console.log('');
    for (const run of report.runs) console.log(formatSummary(run.summary, run.bar));
    console.log(`\nPassing runs in a row: ${report.streak}. The sign-off on the gallery is yours.`);
    console.log(`Gallery: ${path.join(outDir, 'index.html')}`);
    console.log(`Summary: ${path.join(outDir, 'summary.json')}`);
  } finally {
    await renderer.close();
  }
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

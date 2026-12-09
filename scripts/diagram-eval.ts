import path from 'node:path';
import readline from 'node:readline/promises';
import type { Effort } from '../lib/effort';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, type ModelId, type Provider } from '../lib/models';
import { getProvider } from '../lib/provider';
import { loadPipeline } from './diagram-eval/pipeline-adapter';
import { startElectronRenderer } from './diagram-eval/render';
import { DEFAULT_PARALLEL, runDiagramEval } from './diagram-eval/run';
import { loadScenarios } from './diagram-eval/scenarios';
import { DONE_RUNS, formatSummary } from './diagram-eval/scoring';
import { createStubPipeline, stubJudge } from './diagram-eval/stub-pipeline';

/**
 * npm run eval:diagrams-v2                 Runs every diagram eval scenario through the diagram pipeline, renders each
 *                                          diagram in light and dark, asks a judge about each shown one, and writes
 *                                          .impeccable/diagram-eval/<timestamp>/ (index.html, summary.json, PNGs).
 *                                          It makes real model calls (about 150 a run), so it asks first.
 * npm run eval:diagrams-v2 -- --yes        Runs without asking. Without a terminal and without --yes it calls nothing.
 * Options: --provider claude|codex, --model <id>, --effort <level>, --concurrency N (diagram calls at a time),
 *          --only <id>[,<id>], --runs N (pooled into one verdict; --runs 3 can finish the tuning),
 *          --parallel N (scenario × run jobs at a time, 3 by default), --stub (canned diagrams, no model calls),
 *          --dry-run (lists the scenarios and the call estimate, calls nothing), --help.
 * Ctrl-C starts no more scenarios, stops the ones in flight, and still writes the summary and the gallery.
 * See docs/diagram-evals.md.
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

/** About how many calls a scenario takes: the plan, then per diagram a generation, a review, a repair now and then, and the judge. */
export const CALLS_PER_SCENARIO = 12.5;

const HELP = `npm run eval:diagrams-v2 -- [options]

Runs the diagram eval scenarios (tests/fixtures/diagram-eval) through the explanation diagram pipeline, renders each
diagram in light and dark, asks a judge about each shown one, and writes .impeccable/diagram-eval/<timestamp>/.
It makes real model calls and asks first. See docs/diagram-evals.md.

Options:
  --only <id>[,<id>]      Only these scenarios.
  --runs N                Runs, pooled into one verdict (--runs 3 can finish the tuning). 1 by default.
  --parallel N            Scenario × run jobs at a time. ${DEFAULT_PARALLEL} by default.
  --concurrency N         Diagram calls at a time inside the pipeline.
  --provider claude|codex The provider. claude by default.
  --model <id>            The model. The provider's default by default.
  --effort <level>        The reasoning effort.
  --yes                   Run without asking.
  --dry-run               List the scenarios and the estimated calls. Calls nothing.
  --stub                  Canned diagrams and judge: checks the renderer and gallery, no model calls.
  --help                  This text.`;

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
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    return;
  }
  const stub = args.includes('--stub');
  const providerName = option('--provider') ?? 'claude';
  if (providerName !== 'claude' && providerName !== 'codex') throw new Error('--provider must be claude or codex');
  const provider: Provider = providerName;
  const model = (option('--model') ?? (provider === 'codex' ? DEFAULT_CODEX_MODEL : DEFAULT_CLAUDE_MODEL)) as ModelId;
  const effort = option('--effort') as Effort | undefined;
  const concurrency = option('--concurrency') ? Number(option('--concurrency')) : undefined;
  if (concurrency !== undefined && (!Number.isInteger(concurrency) || concurrency < 1))
    throw new Error('--concurrency must be a whole number of at least 1');
  const parallel = Number(option('--parallel') ?? DEFAULT_PARALLEL);
  if (!Number.isInteger(parallel) || parallel < 1) throw new Error('--parallel must be a whole number of at least 1');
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
  if (args.includes('--dry-run')) {
    for (const scenario of scenarios)
      console.log(
        `${scenario.id}: ${scenario.places
          .flatMap((place) => (place.diagrams === 'none' ? [] : place.diagrams.map((diagram) => diagram.kind)))
          .join(', ') || 'none'}`
      );
    console.log(
      `Dry run: ${scenarios.length} scenarios × ${runs} runs, about ${Math.round(scenarios.length * runs * CALLS_PER_SCENARIO)} model calls with ${provider} ${model}. Nothing was called.`
    );
    return;
  }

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
  const abort = new AbortController();
  const interrupt = () => {
    if (abort.signal.aborted) process.exit(130);
    console.log('\nStopping: no more scenarios start. Press Ctrl-C again to quit at once.');
    abort.abort(new Error('Interrupted'));
  };
  process.on('SIGINT', interrupt);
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
      parallel,
      signal: abort.signal,
      outDir,
      log: (line) => console.log(line),
    });
    console.log('');
    const several = report.runs.length > 1;
    for (const run of report.runs)
      console.log(formatSummary(run.summary, run.bar, `Run ${run.summary.run}`, several ? 'Bar (info)' : 'Bar'));
    if (several)
      console.log(
        `\n${formatSummary(report.pooled.summary, report.pooled.bar, `All ${report.runs.length} runs pooled`, 'Pooled bar')}`
      );
    if (report.stopped) console.log(`\nStopped early: ${report.stopped}. Unrun scenarios count as failed.`);
    console.log(
      `\nPooled bar: ${report.pooled.passed ? 'passes' : 'fails'}. Done: ${report.done ? 'yes' : 'no'} (one invocation with --runs ${DONE_RUNS} whose pooled bar passes). The sign-off on the gallery is yours.`
    );
    console.log(`Gallery: ${path.join(outDir, 'index.html')}`);
    console.log(`Summary: ${path.join(outDir, 'summary.json')}`);
  } finally {
    process.off('SIGINT', interrupt);
    await renderer.close();
  }
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

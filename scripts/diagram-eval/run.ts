import fs from 'node:fs/promises';
import path from 'node:path';
import type { Effort } from '../../lib/effort';
import type { ModelId, Provider } from '../../lib/models';
import type { GenerateOptions, GenerationImage } from '../../lib/provider';
import { providerName, providerPause } from '../../lib/provider-limits';
import { writeGallery } from './gallery';
import { judgeContent, judgeDiagram, type JudgeVerdict } from './judge';
import {
  pipelineInput,
  reviewImages,
  type EvalDiagram,
  type EvalGenerate,
  type EvalPipeline,
  type EvalRender,
} from './pipeline-adapter';
import { serialRenderer, type DiagramRenderer } from './render';
import type { Scenario } from './scenarios';
import {
  barPasses,
  checkBar,
  checkPooledBar,
  failedScenarioRecord,
  groupPlaces,
  intentKey,
  isDone,
  scenarioRecord,
  scoreKindChoice,
  summarize,
  type BarCriterion,
  type RenderFiles,
  type RunSummary,
  type ScenarioRecord,
} from './scoring';

/** The harness (docs/diagram-evals.md): every scenario through the pipeline, rendered, judged, scored, and the gallery. */

export interface EvalOptions {
  scenarios: Scenario[];
  runs: number;
  pipeline: EvalPipeline;
  renderer: DiagramRenderer;
  /** Every model call, for the pipeline and the judge. */
  generate: EvalGenerate;
  provider: Provider;
  model: ModelId;
  outDir: string;
  /** Passed to the pipeline: the reasoning effort, and diagram calls at a time. */
  effort?: Effort;
  concurrency?: number;
  /** Judge calls at a time, per scenario. */
  judgeConcurrency?: number;
  /** Scenario × run jobs at a time, over every run: 3 by default. */
  parallel?: number;
  /** Aborts the eval: no new scenario starts, and the pipelines and judges in flight get the signal. */
  signal?: AbortSignal;
  log?: (line: string) => void;
  startedAt?: Date;
}

export interface EvalRun {
  summary: RunSummary;
  /** This run's own bar: information once there are several runs, because the pooled bar decides. */
  bar: BarCriterion[];
  passed: boolean;
  scenarios: ScenarioRecord[];
}

export interface EvalReport {
  startedAt: string;
  provider: Provider;
  model: ModelId;
  pipeline: string;
  /** Scenario × run jobs at a time. */
  parallel: number;
  runs: EvalRun[];
  /**
   * Every run pooled (`summary.run` is 0): kind precision, recall and "none" respected come from the summed TP, FP and
   * FN; every other criterion must pass in each run. This bar is the verdict.
   */
  pooled: { summary: RunSummary; bar: BarCriterion[]; passed: boolean };
  /** One invocation with at least three runs whose pooled bar passes: the tuning is done. */
  done: boolean;
  /** Why scenarios were left unrun: a usage limit or an abort. Unset when every job ran. */
  stopped?: string;
}

/** The default number of scenario × run jobs at a time. */
export const DEFAULT_PARALLEL = 3;

/** A rough token count: four characters a token, and about 1,600 a picture. */
export function approxTokens(options: GenerateOptions, response: string): number {
  return (
    Math.round((options.systemPrompt.length + options.content.length + response.length) / 4) +
    (options.images?.length ?? 0) * 1600
  );
}

/** Counts the calls and approximate tokens that go through a generate function. */
export function meter(generate: EvalGenerate) {
  const counts = { calls: 0, approxTokens: 0 };
  const counted: EvalGenerate = async (options) => {
    counts.calls++;
    const response = await generate(options);
    counts.approxTokens += approxTokens(options, response);
    return response;
  };
  return { counts, generate: counted };
}

/** Runs `work` over `items` in order, at most `limit` at a time; each finishes in its own time. */
export async function pool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    })
  );
}

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'x';

async function savePng(outDir: string, name: string, image: GenerationImage | undefined): Promise<string | undefined> {
  if (!image) return undefined;
  const relative = `img/${name}.png`;
  await fs.writeFile(path.join(outDir, relative), Buffer.from(image.base64, 'base64'));
  return relative;
}

/** One scenario in one run: the pipeline, a render of every diagram, the judge on every shown one. */
async function runScenario(
  options: EvalOptions,
  scenario: Scenario,
  run: number,
  log: (message: string) => void
): Promise<ScenarioRecord> {
  const pipelineCalls = meter(options.generate);
  const judgeCalls = meter(options.generate);
  const calls = () => ({
    pipeline: pipelineCalls.counts.calls,
    judge: judgeCalls.counts.calls,
    approxTokens: pipelineCalls.counts.approxTokens + judgeCalls.counts.approxTokens,
  });
  const input = pipelineInput(scenario, options.provider, options.model, options.effort);
  let result;
  try {
    result = await options.pipeline.run(input, {
      generate: pipelineCalls.generate,
      ...(options.concurrency ? { concurrency: options.concurrency } : {}),
      render: (diagram, signal) => options.renderer.render(diagram, signal),
      ...(options.signal ? { signal: options.signal } : {}),
      log,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`the pipeline failed: ${message}`);
    return failedScenarioRecord(scenario, run, message, calls());
  }

  const renders = new Map<EvalDiagram, RenderFiles>();
  const images = new Map<EvalDiagram, EvalRender>();
  for (const place of result.places)
    for (const diagram of place.diagrams) {
      if (!diagram.mermaid && !diagram.svgIllustration) continue;
      const render = await options.renderer.render(diagram);
      images.set(diagram, render);
      const name = `r${run}-${scenario.id}-${slug(place.key)}-${slug(diagram.intentId || diagram.kind)}`;
      renders.set(diagram, {
        light: await savePng(options.outDir, `${name}-light`, render.light),
        dark: await savePng(options.outDir, `${name}-dark`, render.dark),
        ...(render.frames && render.frames.length > 1
          ? {
              frames: await Promise.all(
                render.frames.map(async (frame, index) => ({
                  label: frame.label,
                  light: await savePng(options.outDir, `${name}-frame${index + 1}-light`, frame.light),
                  dark: await savePng(options.outDir, `${name}-frame${index + 1}-dark`, frame.dark),
                }))
              ),
            }
          : {}),
        ...(render.error ? { error: render.error } : {}),
        ...(render.lintIssues ? { lintIssues: render.lintIssues } : {}),
      });
    }

  // The judge sees what a reader sees, so it judges shown diagrams only. A diagram the eval could not render is not judged.
  const kinds = scoreKindChoice(groupPlaces(scenario, result));
  const judges = new Map<EvalDiagram, { verdict?: JudgeVerdict; error?: string }>();
  const toJudge = result.places.flatMap((place) =>
    place.diagrams.filter((diagram) => diagram.status === 'shown').map((diagram) => ({ place, diagram }))
  );
  await pool(toJudge, options.judgeConcurrency ?? 3, async ({ place, diagram }) => {
    const render = images.get(diagram);
    // Every frame of an illustration, light and dark: the resting frame alone hides what later frames add or lose.
    const pictures = render ? reviewImages(diagram.kind, render) : [];
    if (!pictures.length) {
      judges.set(diagram, { error: render?.error ?? 'not rendered' });
      return;
    }
    try {
      const verdict = await judgeDiagram({
        generate: judgeCalls.generate,
        model: options.model,
        images: pictures,
        signal: options.signal,
        content: judgeContent({
          pr: { title: scenario.title, description: scenario.description, diff: scenario.diff },
          place: place.key === 'overview' ? 'overview' : `section "${place.title}"`,
          diagram,
          label: kinds.intents.get(intentKey(place.key, diagram.intentId))?.label,
        }),
      });
      judges.set(diagram, { verdict });
    } catch (error) {
      judges.set(diagram, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  const reported = result.reportedCalls;
  return scenarioRecord({
    scenario,
    run,
    result,
    hunks: input.hunks,
    renders,
    judges,
    calls: {
      ...calls(),
      ...(reported?.calls !== undefined ? { pipelineReported: reported.calls } : {}),
      ...(reported?.tokens !== undefined ? { pipelineReportedTokens: reported.tokens } : {}),
    },
  });
}

/**
 * The whole eval: every scenario × run job through one pool of `parallel`, the summaries, summary.json and the gallery.
 * Jobs start scenario by scenario, each scenario's runs side by side, and land in their run and scenario order however
 * they finish. The renderer is shared and serialised. A usage limit or an abort starts no more jobs: the ones left are
 * recorded as not run, and the report says why.
 */
export async function runDiagramEval(options: EvalOptions): Promise<EvalReport> {
  const startedAt = (options.startedAt ?? new Date()).toISOString();
  await fs.mkdir(path.join(options.outDir, 'img'), { recursive: true });
  const parallel = options.parallel ?? DEFAULT_PARALLEL;
  let stopped: string | undefined;
  const stopReason = () => stopped ?? (options.signal?.aborted ? 'aborted' : undefined);
  // A usage limit repeats on every call until it resets: the first one stops the eval, and later calls fail at once.
  const generate: EvalGenerate = async (call) => {
    const reason = stopReason();
    if (reason) throw new Error(`Not called: ${reason}`);
    try {
      return await options.generate(call);
    } catch (error) {
      const pause = providerPause(options.provider, error, Date.now());
      if (pause?.kind === 'usage' && !stopped) {
        stopped = `${providerName(options.provider)} usage limit reached`;
        options.log?.(`${stopped}: no more scenarios start. ${pause.message}`);
      }
      throw error;
    }
  };
  const jobOptions: EvalOptions = { ...options, generate, renderer: serialRenderer(options.renderer) };

  const records: ScenarioRecord[][] = Array.from({ length: options.runs }, () => []);
  const jobs = options.scenarios.flatMap((scenario, index) =>
    Array.from({ length: options.runs }, (_, run) => ({ scenario, index, run: run + 1 }))
  );
  await pool(jobs, parallel, async ({ scenario, index, run }) => {
    const tag = `[run ${run}][${scenario.id}]`;
    const log = (message: string) => options.log?.(`${tag} ${message}`);
    const reason = stopReason();
    if (reason) {
      records[run - 1][index] = failedScenarioRecord(scenario, run, `Not run: ${reason}`, {
        pipeline: 0,
        judge: 0,
        approxTokens: 0,
      });
      return;
    }
    log('started');
    let record: ScenarioRecord;
    try {
      record = await runScenario(jobOptions, scenario, run, log);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`failed: ${message}`);
      record = failedScenarioRecord(scenario, run, message, { pipeline: 0, judge: 0, approxTokens: 0 });
    }
    const shown = record.diagrams.filter((diagram) => diagram.diagram.status === 'shown').length;
    log(`finished: ${shown} shown, ${record.calls.pipeline + record.calls.judge} calls`);
    records[run - 1][index] = record;
  });

  const runs: EvalRun[] = records.map((scenarios, index) => {
    const summary = summarize(scenarios, index + 1);
    const bar = checkBar(summary);
    return { summary, bar, passed: barPasses(bar), scenarios };
  });
  const pooledSummary = summarize(records.flat(), 0);
  const pooledBar = checkPooledBar(
    pooledSummary,
    runs.map((run) => run.summary)
  );
  const reason = stopReason();
  const report: EvalReport = {
    startedAt,
    provider: options.provider,
    model: options.model,
    pipeline: options.pipeline.name,
    parallel,
    runs,
    pooled: { summary: pooledSummary, bar: pooledBar, passed: barPasses(pooledBar) },
    done: isDone(runs.length, pooledBar, !!reason),
    ...(reason ? { stopped: reason } : {}),
  };
  await fs.writeFile(path.join(options.outDir, 'summary.json'), `${JSON.stringify(report, null, 2)}\n`);
  await writeGallery(report, options.outDir);
  return report;
}

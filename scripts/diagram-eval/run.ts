import fs from 'node:fs/promises';
import path from 'node:path';
import type { Effort } from '../../lib/effort';
import type { ModelId, Provider } from '../../lib/models';
import type { GenerateOptions, GenerationImage } from '../../lib/provider';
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
import type { DiagramRenderer } from './render';
import type { Scenario } from './scenarios';
import {
  barPasses,
  checkBar,
  failedScenarioRecord,
  groupPlaces,
  intentKey,
  passingStreak,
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
  /** Judge calls at a time. */
  judgeConcurrency?: number;
  log?: (line: string) => void;
  startedAt?: Date;
}

export interface EvalRun {
  summary: RunSummary;
  bar: BarCriterion[];
  passed: boolean;
  scenarios: ScenarioRecord[];
}

export interface EvalReport {
  startedAt: string;
  provider: Provider;
  model: ModelId;
  pipeline: string;
  runs: EvalRun[];
  /** Passing runs in a row at the end: design §8.7 stops at two. */
  streak: number;
}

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

/** Runs `work` over `items`, at most `limit` at a time, in order of completion. */
async function pool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>) {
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
async function runScenario(options: EvalOptions, scenario: Scenario, run: number): Promise<ScenarioRecord> {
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
      log: (message) => options.log?.(`  [${scenario.id}] ${message}`),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    options.log?.(`  [${scenario.id}] the pipeline failed: ${message}`);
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

/** The whole eval: every run of every scenario, the summary, summary.json and the gallery. */
export async function runDiagramEval(options: EvalOptions): Promise<EvalReport> {
  const startedAt = (options.startedAt ?? new Date()).toISOString();
  await fs.mkdir(path.join(options.outDir, 'img'), { recursive: true });
  const runs: EvalRun[] = [];
  for (let run = 1; run <= options.runs; run++) {
    const scenarios: ScenarioRecord[] = [];
    for (const scenario of options.scenarios) {
      options.log?.(`[run ${run}] ${scenario.id}`);
      scenarios.push(await runScenario(options, scenario, run));
    }
    const summary = summarize(scenarios, run);
    const bar = checkBar(summary);
    runs.push({ summary, bar, passed: barPasses(bar), scenarios });
  }
  const report: EvalReport = {
    startedAt,
    provider: options.provider,
    model: options.model,
    pipeline: options.pipeline.name,
    runs,
    streak: passingStreak(runs.map((run) => run.bar)),
  };
  await fs.writeFile(path.join(options.outDir, 'summary.json'), `${JSON.stringify(report, null, 2)}\n`);
  await writeGallery(report, options.outDir);
  return report;
}

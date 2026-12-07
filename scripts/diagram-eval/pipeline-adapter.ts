import fs from 'node:fs';
import path from 'node:path';
import { buildPlannerContext } from '../../lib/context-builder';
import { buildIndexedHunks, formatHunkIndexForPrompt, type IndexedHunk } from '../../lib/diff-parse';
import { explanationPublicApi } from '../../lib/explanation-outlines';
import type { ModelId, Provider } from '../../lib/models';
import type { GenerateOptions, GenerationImage } from '../../lib/provider';
import type { SvgIllustration } from '../../lib/svg-illustration';
import type { ChangedFile, PrMetadata } from '../../lib/types';
import { isDiagramKind, type DiagramKind, type Scenario } from './scenarios';

/**
 * The one file that knows the diagram pipeline (docs/diagram-evals.md). The harness speaks the Eval* types below; this
 * file turns a scenario into the pipeline's input and the pipeline's output into an EvalPipelineResult. When the
 * pipeline's interface changes, only this file changes.
 *
 * Assumed interface (design §3–§4; documented in docs/diagrams.md on the pipeline's branch):
 *
 *   generateExplanationDiagrams(input, deps): Promise<output>
 *     input:  { title, description, hunks, hunkIndex, plannerContext, provider, model }
 *     deps:   { generate(options: GenerateOptions): Promise<string>,       // every model call, injectable
 *               renderDiagram(diagram, signal?): Promise<{ images }>,       // PNGs for the reviewer, light and dark
 *               signal?, onEvent?(event) }
 *     output: { overview: { intents: DiagramIntent[], diagrams: ExplanationDiagram[] },
 *               sections: [{ id, title, files, intents, diagrams }],
 *               history?: [{ diagramId, stage: 'generate'|'fix'|'repair', valid, issues[], mermaidParsed?,
 *                            svgLintPassed?, withinLimits?, review?: { verdict, findings[] } }],
 *               dropped?: [{ diagramId, reason }] }
 *
 * `ExplanationDiagram` is design §4's (status 'ready' | 'failed'); `DiagramIntent` is design §3's, plus an optional
 * `evidenceDropped` count. Fields the pipeline does not report are read as unknown, never as a pass.
 */

/** Where the pipeline module may live, tried in order. The first that exports generateExplanationDiagrams wins. */
export const PIPELINE_MODULES = ['lib/diagram-pipeline.ts', 'lib/explanation-diagrams.ts', 'lib/diagrams/pipeline.ts'];

/**
 * The app's Mermaid renderer, bundled into the offscreen render page: `render(chart, dark)` resolves to SVG markup. The
 * page carries the app's tokens (src/tokens.css) and toggles `.dark` on <html>, as the app does.
 */
export const MERMAID_RENDERER = { module: 'lib/mermaid.ts', exportName: 'renderMermaid' };

export interface EvalDiagramIntent {
  id: string;
  kind: DiagramKind;
  question: string;
  takeaway: string;
  focus: string[];
  needs?: string[];
  evidence: Array<{ filePath: string; startLine: number }>;
  /** Evidence the pipeline dropped as out of the section's scope; undefined when it does not say. */
  evidenceDropped?: number;
}

/** One generation, automatic fix or reviewer repair of a diagram, with its checks. */
export interface EvalAttempt {
  stage: 'generate' | 'fix' | 'repair';
  /** Mermaid only. */
  mermaidParsed?: boolean;
  /** Illustration only: the sanitize, render and layout lint passed. */
  svgLintPassed?: boolean;
  withinLimits?: boolean;
  issues: string[];
  review?: { verdict: 'ok' | 'fix' | 'reject'; findings: string[] };
}

export interface EvalDiagram {
  intentId: string;
  kind: DiagramKind;
  title: string;
  question: string;
  takeaway: string;
  mermaid?: string;
  svgIllustration?: SvgIllustration;
  /** Shown to the reader, or dropped (failed checks, or the reviewer rejected it). */
  status: 'shown' | 'dropped';
  dropReason?: string;
  attempts: EvalAttempt[];
}

/** The overview or a section, with its planned intents and the diagrams that came of them. */
export interface EvalPlace {
  /** "overview", or the section's id. */
  key: string;
  title: string;
  files: string[];
  intents: EvalDiagramIntent[];
  diagrams: EvalDiagram[];
}

export interface EvalPipelineResult {
  places: EvalPlace[];
}

export interface EvalPipelineInput {
  scenarioId: string;
  title: string;
  description: string;
  diff: string;
  hunks: IndexedHunk[];
  hunkIndex: string;
  plannerContext: string;
  provider: Provider;
  model: ModelId;
}

export interface EvalRender {
  light?: GenerationImage;
  dark?: GenerationImage;
  /** Illustration contact sheets (every frame and transition, light), as the app's reviewer sees them. */
  sheets?: GenerationImage[];
  /** Set when the diagram did not render: a Mermaid parse error, or the SVG checks' issues. */
  error?: string;
  /** Illustration only: the layout lint's issues; empty when it passed. */
  lintIssues?: string[];
}

export type EvalGenerate = (options: GenerateOptions) => Promise<string>;
export type RenderableDiagram = Pick<EvalDiagram, 'kind' | 'mermaid' | 'svgIllustration'>;

export interface EvalPipelineDeps {
  generate: EvalGenerate;
  render: (diagram: RenderableDiagram, signal?: AbortSignal) => Promise<EvalRender>;
  signal?: AbortSignal;
  log?: (message: string) => void;
}

export interface EvalPipeline {
  name: string;
  run(input: EvalPipelineInput, deps: EvalPipelineDeps): Promise<EvalPipelineResult>;
}

/** The pipeline's input for a scenario, as src/main.ts builds it without file contents: the hunks and the PR's metadata. */
export function pipelineInput(scenario: Scenario, provider: Provider, model: ModelId): EvalPipelineInput {
  const hunks = buildIndexedHunks(scenario.diff, {}, {});
  const files = new Map<string, ChangedFile>();
  for (const hunk of hunks) {
    const file = files.get(hunk.filePath) ?? {
      filename: hunk.filePath,
      status: 'modified',
      additions: 0,
      deletions: 0,
    };
    file.additions += hunk.additions;
    file.deletions += hunk.deletions;
    files.set(hunk.filePath, file);
  }
  const prData = {
    title: scenario.title,
    description: scenario.description,
    author: 'eval',
    baseBranch: 'main',
  } as PrMetadata;
  const hunkIndex = formatHunkIndexForPrompt(hunks);
  const publicApi = explanationPublicApi(hunks, new Map());
  return {
    scenarioId: scenario.id,
    title: scenario.title,
    description: scenario.description,
    diff: scenario.diff,
    hunks,
    hunkIndex,
    plannerContext: buildPlannerContext(prData, [...files.values()], hunkIndex, '', null, hunks, [], publicApi),
    provider,
    model,
  };
}

// ── Reading the pipeline's output ────────────────────────────────────────────────────────────────────────────────

type Loose = Record<string, unknown>;
const record = (value: unknown): value is Loose => !!value && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const strings = (value: unknown) => list(value).filter((item): item is string => typeof item === 'string');
const flag = (value: unknown) => (typeof value === 'boolean' ? value : undefined);

function readIntent(raw: unknown): EvalDiagramIntent | undefined {
  if (!record(raw) || !isDiagramKind(raw.kind)) return undefined;
  return {
    id: text(raw.id),
    kind: raw.kind,
    question: text(raw.question),
    takeaway: text(raw.takeaway),
    focus: strings(raw.focus),
    ...(raw.needs ? { needs: strings(raw.needs) } : {}),
    evidence: list(raw.evidence).flatMap((item) =>
      record(item) && typeof item.filePath === 'string' && Number.isSafeInteger(item.startLine)
        ? [{ filePath: item.filePath, startLine: item.startLine as number }]
        : []
    ),
    ...(typeof raw.evidenceDropped === 'number' ? { evidenceDropped: raw.evidenceDropped } : {}),
  };
}

function readAttempt(raw: Loose): EvalAttempt {
  const stage = raw.stage === 'fix' || raw.stage === 'repair' ? raw.stage : 'generate';
  const review = record(raw.review) ? raw.review : {};
  const verdict =
    review.verdict === 'ok' || review.verdict === 'fix' || review.verdict === 'reject' ? review.verdict : undefined;
  return {
    stage,
    ...(flag(raw.mermaidParsed) !== undefined ? { mermaidParsed: flag(raw.mermaidParsed) } : {}),
    ...(flag(raw.svgLintPassed) !== undefined ? { svgLintPassed: flag(raw.svgLintPassed) } : {}),
    ...(flag(raw.withinLimits) !== undefined ? { withinLimits: flag(raw.withinLimits) } : {}),
    issues: strings(raw.issues),
    ...(verdict ? { review: { verdict, findings: strings(review.findings) } } : {}),
  };
}

/** The pipeline's output as the harness reads it. Exported for the tests; tolerant of missing optional fields. */
export function fromPipelineOutput(raw: unknown): EvalPipelineResult {
  if (!record(raw)) throw new Error('The diagram pipeline returned no result');
  const history = list(raw.history).filter(record);
  const dropped = new Map(
    list(raw.dropped)
      .filter(record)
      .map((item) => [text(item.diagramId), text(item.reason)] as const)
  );
  const place = (key: string, title: string, files: string[], value: unknown): EvalPlace => {
    const source = record(value) ? value : {};
    const intents = list(source.intents).flatMap((item) => readIntent(item) ?? []);
    const diagrams = list(source.diagrams).flatMap((item): EvalDiagram[] => {
      if (!record(item) || !isDiagramKind(item.kind)) return [];
      const id = text(item.id);
      const intent = intents.find((candidate) => candidate.id === id);
      const svg = record(item.svgIllustration) ? (item.svgIllustration as unknown as SvgIllustration) : undefined;
      const shown = item.status === 'ready' && !dropped.has(id);
      return [
        {
          intentId: id,
          kind: item.kind,
          title: text(item.title),
          question: text(item.question) || intent?.question || '',
          takeaway: text(item.takeaway) || intent?.takeaway || '',
          ...(typeof item.mermaid === 'string' ? { mermaid: item.mermaid } : {}),
          ...(svg ? { svgIllustration: svg } : {}),
          status: shown ? 'shown' : 'dropped',
          ...(!shown ? { dropReason: dropped.get(id) || text(item.error) || 'failed' } : {}),
          attempts: history.filter((entry) => text(entry.diagramId) === id).map(readAttempt),
        },
      ];
    });
    // An intent that never produced a diagram object was dropped before generation finished.
    for (const intent of intents)
      if (!diagrams.some((diagram) => diagram.intentId === intent.id))
        diagrams.push({
          intentId: intent.id,
          kind: intent.kind,
          title: '',
          question: intent.question,
          takeaway: intent.takeaway,
          status: 'dropped',
          dropReason: dropped.get(intent.id) || 'no diagram returned',
          attempts: history.filter((entry) => text(entry.diagramId) === intent.id).map(readAttempt),
        });
    return { key, title, files, intents, diagrams };
  };
  return {
    places: [
      place('overview', 'Overview', [], raw.overview),
      ...list(raw.sections)
        .filter(record)
        .map((section, index) =>
          place(text(section.id) || `section-${index + 1}`, text(section.title), strings(section.files), section)
        ),
    ],
  };
}

type PipelineFunction = (input: unknown, deps: unknown) => Promise<unknown>;

/**
 * The real pipeline, or undefined when it has not landed yet. Its model calls go through `deps.generate`, so the
 * harness counts them; its reviewer renders through `deps.render`, the same offscreen renderer the gallery uses.
 */
export async function loadPipeline(root = path.resolve(__dirname, '../..')): Promise<EvalPipeline | undefined> {
  for (const candidate of PIPELINE_MODULES) {
    const file = path.join(root, candidate);
    if (!fs.existsSync(file)) continue;
    const loaded = (await import(file)) as { generateExplanationDiagrams?: PipelineFunction };
    const generate = loaded.generateExplanationDiagrams;
    if (typeof generate !== 'function') continue;
    return {
      name: candidate,
      async run(input, deps) {
        const output = await generate(
          {
            title: input.title,
            description: input.description,
            hunks: input.hunks,
            hunkIndex: input.hunkIndex,
            plannerContext: input.plannerContext,
            provider: input.provider,
            model: input.model,
          },
          {
            generate: deps.generate,
            renderDiagram: async (diagram: RenderableDiagram, signal?: AbortSignal) => {
              const render = await deps.render(diagram, signal);
              if (render.error) throw new Error(render.error);
              const images =
                diagram.kind === 'illustration' && render.sheets?.length ? render.sheets : [render.light, render.dark];
              return { images: images.filter((image): image is GenerationImage => !!image) };
            },
            signal: deps.signal,
            onEvent: (event: unknown) => deps.log?.(typeof event === 'string' ? event : JSON.stringify(event)),
          }
        );
        return fromPipelineOutput(output);
      },
    };
  }
  return undefined;
}

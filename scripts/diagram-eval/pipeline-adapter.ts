import fs from 'node:fs';
import path from 'node:path';
import { buildPlannerContext } from '../../lib/context-builder';
import { buildIndexedHunks, formatHunkIndexForPrompt, type IndexedHunk } from '../../lib/diff-parse';
import { explanationPublicApi } from '../../lib/explanation-outlines';
import type { Effort } from '../../lib/effort';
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
 * The pipeline's interface (confirmed with the pipeline's author; docs/diagrams.md documents it):
 *
 *   generateExplanationDiagrams(input, deps) from lib/diagram-pipeline.ts
 *     input:  { title, description, hunks, hunkIndex, plannerContext, provider, model, effort?, files? }
 *     deps:   { generate(options: GenerateOptions): Promise<string>,       // every model call, injectable
 *               renderDiagram(diagram, signal?): Promise<{ images }>,       // PNGs for the reviewer; a throw counts
 *                                                                           // as a failed parse or lint
 *               signal?, onEvent?(event), concurrency? }
 *     output: { overview: { intents: DiagramIntent[], diagrams: ExplanationDiagram[] },
 *               sections: [{ id: 'slide-N', title, files, intents, diagrams }],   // in plan order
 *               history: [{ diagramId, stage: 'generate'|'fix'|'repair'|'fallback', mermaidParsed? | svgLintPassed?,
 *                           withinLimits?, issues[], review?: { verdict: 'ok'|'fix'|'reject', findings[] },
 *                           shown?: true }],   // shown marks the candidate that was shown
 *               dropped: [{ diagramId, reason, ... }],   // a diagram that was not shown is only here
 *               plan, calls }
 *
 * `DiagramIntent` is design §3's plus a `title`; `ExplanationDiagram` is design §4's. The pipeline does not report how
 * much evidence it dropped, so that stays unknown. The scenarios carry diffs only, so `files` (file contents) is not
 * passed. Fields the pipeline does not report are read as unknown, never as a pass.
 */

/** Where the pipeline module lives. */
export const PIPELINE_MODULES = ['lib/diagram-pipeline.ts'];

/**
 * The app's diagram renderer, bundled into the offscreen render page: `renderDiagramMermaid(chart, dark, kind)` applies
 * the app's tokens, the role classDefs and the themed bands, and resolves to SVG markup. Before the pipeline lands it is
 * missing, and the page falls back to the plain `fallbackExportName` (only `--stub` gets that far). The page carries
 * src/tokens.css and toggles `.dark` on <html>, as the app does.
 */
export const MERMAID_RENDERER = {
  module: 'lib/mermaid.ts',
  exportName: 'renderDiagramMermaid',
  fallbackExportName: 'renderMermaid',
};

export interface EvalDiagramIntent {
  id: string;
  kind: DiagramKind;
  /** The diagram's planned title. */
  title?: string;
  question: string;
  takeaway: string;
  focus: string[];
  needs?: string[];
  evidence: Array<{ filePath: string; startLine: number }>;
}

/** One generation, automatic fix, reviewer repair or smaller fallback of a diagram, with its checks. */
export interface EvalAttempt {
  stage: 'generate' | 'fix' | 'repair' | 'fallback';
  /** Mermaid only. */
  mermaidParsed?: boolean;
  /** Illustration only: the sanitize, render and layout lint passed. */
  svgLintPassed?: boolean;
  withinLimits?: boolean;
  issues: string[];
  review?: { verdict: 'ok' | 'fix' | 'reject'; findings: string[] };
  /** The candidate the pipeline showed: after a repair that failed its checks, an earlier attempt, not the last. */
  shown?: boolean;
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
  /** What the pipeline itself counted, when it says: its model calls and tokens. */
  reportedCalls?: { calls?: number; tokens?: number };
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
  effort?: Effort;
}

export interface EvalRender {
  light?: GenerationImage;
  dark?: GenerationImage;
  /** Illustration only: the first frame is `light`/`dark`; these are every authored frame, in order. */
  frames?: Array<{ label: string; light?: GenerationImage; dark?: GenerationImage }>;
  /** Illustration contact sheets (every frame and transition, light), as the app's reviewer sees them. */
  sheets?: GenerationImage[];
  /** Illustration contact sheets of every frame in dark. */
  darkSheets?: GenerationImage[];
  /** Set when the diagram did not render: a Mermaid parse error, or the SVG checks' issues. */
  error?: string;
  /** Illustration only: the layout lint's issues; empty when it passed. */
  lintIssues?: string[];
}

export type EvalGenerate = (options: GenerateOptions) => Promise<string>;
export type RenderableDiagram = Pick<EvalDiagram, 'kind' | 'mermaid' | 'svgIllustration'>;

export interface EvalPipelineDeps {
  generate: EvalGenerate;
  /** Diagram calls at a time; the pipeline's default when unset. */
  concurrency?: number;
  render: (diagram: RenderableDiagram, signal?: AbortSignal) => Promise<EvalRender>;
  signal?: AbortSignal;
  log?: (message: string) => void;
}

export interface EvalPipeline {
  name: string;
  run(input: EvalPipelineInput, deps: EvalPipelineDeps): Promise<EvalPipelineResult>;
}

/** The pipeline's input for a scenario, as src/main.ts builds it without file contents: the hunks and the PR's metadata. */
export function pipelineInput(
  scenario: Scenario,
  provider: Provider,
  model: ModelId,
  effort?: Effort
): EvalPipelineInput {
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
    ...(effort ? { effort } : {}),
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
    ...(text(raw.title) ? { title: text(raw.title) } : {}),
    question: text(raw.question),
    takeaway: text(raw.takeaway),
    focus: strings(raw.focus),
    ...(raw.needs ? { needs: strings(raw.needs) } : {}),
    evidence: list(raw.evidence).flatMap((item) =>
      record(item) && typeof item.filePath === 'string' && Number.isSafeInteger(item.startLine)
        ? [{ filePath: item.filePath, startLine: item.startLine as number }]
        : []
    ),
  };
}

function readAttempt(raw: Loose): EvalAttempt {
  // The shortening call after a fix is a fix too.
  const stage = raw.stage === 'shorten' ? 'fix' : raw.stage === 'fix' || raw.stage === 'repair' || raw.stage === 'fallback' ? raw.stage : 'generate';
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
    ...(raw.shown === true ? { shown: true } : {}),
  };
}

const svgOf = (value: unknown) => (record(value) ? (value as unknown as SvgIllustration) : undefined);

/** A count from the pipeline's `calls`: a number, or an object with calls (or count) and tokens. */
function readCalls(value: unknown): EvalPipelineResult['reportedCalls'] {
  if (typeof value === 'number') return { calls: value };
  if (!record(value)) return undefined;
  const number = (...keys: string[]) =>
    keys.map((key) => value[key]).find((item): item is number => typeof item === 'number');
  const calls = number('calls', 'count', 'total');
  const tokens = number('tokens', 'approxTokens', 'totalTokens');
  if (calls === undefined && tokens === undefined) return undefined;
  return { ...(calls !== undefined ? { calls } : {}), ...(tokens !== undefined ? { tokens } : {}) };
}

/**
 * The pipeline's output as the harness reads it. Exported for the tests; tolerant of missing optional fields.
 *
 * A shown diagram is in its place's `diagrams`. A diagram that was not shown is only in `dropped`: it is placed by its
 * intent, keeps its last candidate when the entry carries one, and keeps its reason. Kind choice scores intents, so a
 * dropped diagram still counts for the plan; the drop is scored apart.
 */
export function fromPipelineOutput(raw: unknown): EvalPipelineResult {
  if (!record(raw)) throw new Error('The diagram pipeline returned no result');
  const history = list(raw.history).filter(record);
  const attempts = (id: string) => history.filter((entry) => text(entry.diagramId) === id).map(readAttempt);
  const dropped = new Map(
    list(raw.dropped)
      .filter(record)
      .map((item) => {
        const candidate = record(item.diagram) ? item.diagram : item;
        return [text(item.diagramId) || text(candidate.id), { reason: text(item.reason), candidate }] as const;
      })
  );
  const place = (key: string, title: string, files: string[], value: unknown): EvalPlace => {
    const source = record(value) ? value : {};
    const intents = list(source.intents).flatMap((item) => readIntent(item) ?? []);
    const diagrams = list(source.diagrams).flatMap((item): EvalDiagram[] => {
      if (!record(item) || !isDiagramKind(item.kind)) return [];
      const id = text(item.id);
      const intent = intents.find((candidate) => candidate.id === id);
      const svg = svgOf(item.svgIllustration);
      // `diagrams` holds the shown ones; a failed status or an entry in `dropped` still means not shown.
      const shown = item.status !== 'failed' && !dropped.has(id);
      return [
        {
          intentId: id,
          kind: item.kind,
          title: text(item.title) || intent?.title || '',
          question: text(item.question) || intent?.question || '',
          takeaway: text(item.takeaway) || intent?.takeaway || '',
          ...(typeof item.mermaid === 'string' ? { mermaid: item.mermaid } : {}),
          ...(svg ? { svgIllustration: svg } : {}),
          status: shown ? 'shown' : 'dropped',
          ...(!shown ? { dropReason: dropped.get(id)?.reason || text(item.error) || 'failed' } : {}),
          attempts: attempts(id),
        },
      ];
    });
    for (const intent of intents) {
      if (diagrams.some((diagram) => diagram.intentId === intent.id)) continue;
      const drop = dropped.get(intent.id);
      const candidate: Record<string, unknown> = drop?.candidate ?? {};
      const svg = svgOf(candidate.svgIllustration);
      diagrams.push({
        intentId: intent.id,
        kind: intent.kind,
        title: text(candidate.title) || intent.title || '',
        question: intent.question,
        takeaway: intent.takeaway,
        ...(typeof candidate.mermaid === 'string' ? { mermaid: candidate.mermaid } : {}),
        ...(svg ? { svgIllustration: svg } : {}),
        status: 'dropped',
        dropReason: drop?.reason || 'no diagram returned',
        attempts: attempts(intent.id),
      });
    }
    return { key, title, files, intents, diagrams };
  };
  const reportedCalls = readCalls(raw.calls);
  return {
    places: [
      place('overview', 'Overview', [], raw.overview),
      ...list(raw.sections)
        .filter(record)
        .map((section, index) =>
          place(text(section.id) || `slide-${index + 1}`, text(section.title), strings(section.files), section)
        ),
    ],
    ...(reportedCalls ? { reportedCalls } : {}),
  };
}

/**
 * The pictures of a rendered diagram a reviewer or judge sees: a Mermaid diagram in light and dark; an illustration's
 * every frame, as the light contact sheets (with transition midpoints) and the dark ones. Never only the first frame.
 */
export function reviewImages(kind: DiagramKind, render: EvalRender): GenerationImage[] {
  const sheets = kind === 'illustration' ? [...(render.sheets ?? []), ...(render.darkSheets ?? [])] : [];
  const images = sheets.length ? sheets : [render.light, render.dark];
  return images.filter((image): image is GenerationImage => !!image);
}

/**
 * The pipeline's `renderDiagram` from the eval's renderer: the reviewer's images, or a throw that the pipeline counts as
 * a failed parse or lint. The app's SVG check runs the strict layout lint and throws on any issue (src/main.ts
 * `renderSvg`); the eval's renderer reports those as `lintIssues`, so they fail the pipeline's check here too, as they
 * fail the scorer's `valid`.
 */
export function pipelineRender(render: EvalPipelineDeps['render']) {
  return async (diagram: RenderableDiagram, signal?: AbortSignal): Promise<{ images: GenerationImage[] }> => {
    const rendered = await render(diagram, signal);
    if (rendered.error) throw new Error(rendered.error);
    if (rendered.lintIssues?.length) throw new Error(`SVG illustration validation: ${rendered.lintIssues.join('; ')}`);
    return { images: reviewImages(diagram.kind, rendered) };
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
            ...(input.effort ? { effort: input.effort } : {}),
          },
          {
            generate: deps.generate,
            renderDiagram: pipelineRender(deps.render),
            signal: deps.signal,
            ...(deps.concurrency ? { concurrency: deps.concurrency } : {}),
            onEvent: (event: unknown) => deps.log?.(typeof event === 'string' ? event : JSON.stringify(event)),
          }
        );
        return fromPipelineOutput(output);
      },
    };
  }
  return undefined;
}

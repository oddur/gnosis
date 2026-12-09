import type { IndexedHunk } from '../../lib/diff-parse';
import type { SvgIllustration } from '../../lib/svg-illustration';
import { fromPipelineOutput, type EvalGenerate, type EvalPipeline } from './pipeline-adapter';
import { checkNames, type DiagramLabel, type Scenario } from './scenarios';

/**
 * A pipeline with canned answers, for the unit tests and `--stub`: it plans exactly the labelled diagrams, draws each
 * from its label's names, and asks the renderer for each as the real reviewer would. It makes no model calls.
 */

/** The first added line of a place's files: in-scope evidence for its diagrams. */
function firstAddedLine(hunks: readonly IndexedHunk[], files: readonly string[] | undefined) {
  for (const hunk of hunks) {
    if (files?.length && !files.includes(hunk.filePath)) continue;
    const start = Number(/\+(\d+)/.exec(hunk.hunkHeader)?.[1] ?? 1);
    let line = start;
    for (const text of hunk.content.split('\n')) {
      if (text.startsWith('+')) return { filePath: hunk.filePath, startLine: line };
      if (!text.startsWith('-')) line++;
    }
  }
  return undefined;
}

const quote = (name: string) => name.replace(/"/g, "'");

export function stubMermaid(label: Pick<DiagramLabel, 'kind' | 'mustInclude' | 'decision' | 'states' | 'types'>): string {
  if (label.kind === 'state' && label.states) {
    // The label's states by their first name and its transitions between them. The must-include names ride on a
    // comment, so coverage reads them.
    const { states, transitions } = label.states;
    const id = (name: string) => `S${states.findIndex((state) => checkNames(state).includes(name))}`;
    const lines = ['stateDiagram-v2', ...states.map((state, index) => `  state "${quote(checkNames(state)[0])}" as S${index}`)];
    for (const [from, to] of transitions) lines.push(`  ${id(from)} --> ${id(to)} : moves [new]`);
    lines.push(`  %% ${label.mustInclude.join(' ')}`);
    return lines.join('\n');
  }
  if (label.kind === 'class' && label.types) {
    // The label's types and each relation with the arrow of its first kind, the subject on the arrow's tail side.
    const lines = ['classDiagram', ...label.types.types.map((type) => `  class ${type}:::changed`)];
    for (const relation of label.types.relations) {
      const kind = relation.kinds?.[0] ?? 'association';
      const { from, to } = relation;
      if (kind === 'implements') lines.push(`  ${to} <|.. ${from}`);
      else if (kind === 'inherits') lines.push(`  ${to} <|-- ${from}`);
      else if (kind === 'composition') lines.push(`  ${from} *-- ${to}`);
      else if (kind === 'aggregation') lines.push(`  ${from} o-- ${to}`);
      else if (kind === 'dependency') lines.push(`  ${from} ..> ${to}`);
      else if (kind === 'link') lines.push(`  ${from} -- ${to}`);
      else lines.push(`  ${from} --> ${to}`);
    }
    lines.push(`  %% ${label.mustInclude.join(' ')}`);
    return lines.join('\n');
  }
  if (label.kind === 'decision' && label.decision) {
    // The label's checks in order, each exiting on "yes" to its outcome, the last "no" to the rounded success action.
    const { checks, outcomes } = label.decision;
    // The label's names ride on the success node, so must-include coverage reads them.
    const lines = ['flowchart TD'];
    checks.forEach((check, index) => {
      const name = quote(checkNames(check)[0]);
      const outcome = quote(checkNames(outcomes[index] ?? 'refused')[0]);
      lines.push(`  C${index}{"${name} fails?"} -->|yes| R${index}["${outcome}"]`);
      lines.push(`  C${index} -->|no| ${index + 1 < checks.length ? `C${index + 1}` : `S("${label.mustInclude.map(quote).join('<br/>')}")`}`);
    });
    return lines.join('\n');
  }
  const names = label.mustInclude.slice(0, 7);
  if (label.kind === 'sequence') {
    const lines = ['sequenceDiagram', ...names.map((name, index) => `  participant P${index} as ${quote(name)}`)];
    for (let index = 1; index < names.length; index++) lines.push(`  P${index - 1}->>P${index}: calls`);
    if (names.length > 1) lines.push(`  P${names.length - 1}-->>P0: result`);
    return lines.join('\n');
  }
  const lines = ['flowchart LR', ...names.map((name, index) => `  N${index}["${quote(name)}"]`)];
  for (let index = 1; index < names.length; index++) lines.push(`  N${index - 1} -->|uses| N${index}`);
  return lines.join('\n');
}

export function stubIllustration(title: string, label: Pick<DiagramLabel, 'mustInclude'>): SvgIllustration {
  const rows = label.mustInclude
    .slice(0, 6)
    .map((name, index) => `<text x="40" y="${60 + index * 40}" font-size="16">${name.replace(/[<&]/g, '')}</text>`)
    .join('');
  return {
    version: 1,
    title,
    takeaway: 'A canned illustration from the label.',
    assumptions: 'Synthetic.',
    plan: { question: title, visualApproach: 'list', whyThisForm: 'canned', encodings: 'text rows', motion: '' },
    scenarios: [
      {
        id: 'stub',
        title: 'Canned',
        input: '',
        frames: [
          {
            title: 'Only frame',
            caption: 'The names the label asks for.',
            svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 320">${rows}</svg>`,
          },
        ],
      },
    ],
  };
}

/** The pipeline's raw output, in the shape lib/diagram-pipeline.ts returns (pipeline-adapter.ts). */
export interface StubOutput {
  overview: { intents: Array<Record<string, unknown>>; diagrams: Array<Record<string, unknown>> };
  sections: Array<{
    id: string;
    title: string;
    files: string[];
    intents: Array<Record<string, unknown>>;
    diagrams: Array<Record<string, unknown>>;
  }>;
  history: Array<Record<string, unknown>>;
  dropped: Array<Record<string, unknown>>;
  plan: unknown;
  calls: { calls: number; tokens: number };
}

export interface StubOptions {
  /** Changes a scenario's raw output before the adapter reads it, to simulate a pipeline's mistakes. */
  tweak?: (scenarioId: string, output: StubOutput) => StubOutput;
}

/**
 * Emits the real pipeline's output shape, so the adapter's mapping runs on every stub result: shown diagrams in their
 * place's `diagrams`, a diagram the reviewer could not see (its render failed) only in `dropped`, sections `slide-N`.
 */
export function createStubPipeline(scenarios: readonly Scenario[], options: StubOptions = {}): EvalPipeline {
  return {
    name: 'stub (canned diagrams from the labels)',
    async run(input, deps) {
      const scenario = scenarios.find((item) => item.id === input.scenarioId);
      if (!scenario) throw new Error(`No scenario ${input.scenarioId}`);
      const output: StubOutput = {
        overview: { intents: [], diagrams: [] },
        sections: [],
        history: [],
        dropped: [],
        plan: { stub: true },
        calls: { calls: 0, tokens: 0 },
      };
      for (const label of scenario.places) {
        let place: StubOutput['overview'] = output.overview;
        let key = 'overview';
        if (label.place === 'topic') {
          key = `slide-${output.sections.length + 1}`;
          const section = {
            id: key,
            title: label.hint ?? 'Topic',
            files: label.files ?? [],
            intents: [],
            diagrams: [],
          };
          output.sections.push(section);
          place = section;
        }
        const evidence = firstAddedLine(input.hunks, label.files);
        for (const diagramLabel of label.diagrams === 'none' ? [] : label.diagrams) {
          const id = `${key}-${diagramLabel.kind}`;
          const title = `${diagramLabel.kind} of ${label.hint ?? 'the change'}`;
          place.intents.push({
            id,
            kind: diagramLabel.kind,
            title,
            question: diagramLabel.mustShow[0],
            takeaway: diagramLabel.why,
            focus: diagramLabel.mustInclude,
            ...(diagramLabel.kind === 'illustration' ? { needs: ['concrete-state'] } : {}),
            evidence: evidence ? [evidence] : [],
          });
          const diagram = {
            id,
            kind: diagramLabel.kind,
            title,
            question: diagramLabel.mustShow[0],
            takeaway: diagramLabel.why,
            ...(diagramLabel.kind === 'illustration'
              ? { svgIllustration: stubIllustration(title, diagramLabel) }
              : { mermaid: stubMermaid(diagramLabel) }),
            status: 'ready',
          };
          // The reviewer's render, as the real pipeline asks for one.
          const render = await deps.render(diagram, deps.signal);
          output.history.push({
            diagramId: id,
            stage: 'generate',
            ...(diagramLabel.kind === 'illustration'
              ? { svgLintPassed: !render.error && !render.lintIssues?.length }
              : { mermaidParsed: !render.error }),
            withinLimits: true,
            issues: render.error ? [render.error] : [],
            ...(render.error ? {} : { review: { verdict: 'ok', findings: [] } }),
          });
          if (render.error)
            output.dropped.push({ diagramId: id, reason: render.error, diagram: { ...diagram, status: 'failed' } });
          else place.diagrams.push(diagram);
        }
      }
      return fromPipelineOutput(options.tweak ? options.tweak(scenario.id, output) : output);
    },
  };
}

/** A judge that answers without a model: every diagram scores `score`, and none is wrong. */
export function stubJudge(score = 5): EvalGenerate {
  return () =>
    Promise.resolve(
      JSON.stringify({
        accuracy: score,
        clarity: score,
        mentalModel: score,
        kindFit: score,
        wrong: false,
        wrongReason: '',
        mustShowMissing: [],
        notes: ['Canned verdict.'],
      })
    );
}

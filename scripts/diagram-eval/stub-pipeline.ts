import type { IndexedHunk } from '../../lib/diff-parse';
import type { SvgIllustration } from '../../lib/svg-illustration';
import type {
  EvalDiagram,
  EvalDiagramIntent,
  EvalGenerate,
  EvalPipeline,
  EvalPipelineResult,
  EvalPlace,
} from './pipeline-adapter';
import type { DiagramLabel, Scenario } from './scenarios';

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

export function stubMermaid(label: Pick<DiagramLabel, 'kind' | 'mustInclude'>): string {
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

export interface StubOptions {
  /** Changes a scenario's canned result before it is returned, to simulate a pipeline's mistakes. */
  tweak?: (scenarioId: string, result: EvalPipelineResult) => EvalPipelineResult;
}

export function createStubPipeline(scenarios: readonly Scenario[], options: StubOptions = {}): EvalPipeline {
  return {
    name: 'stub (canned diagrams from the labels)',
    async run(input, deps) {
      const scenario = scenarios.find((item) => item.id === input.scenarioId);
      if (!scenario) throw new Error(`No scenario ${input.scenarioId}`);
      const places: EvalPlace[] = [];
      for (const [index, label] of scenario.places.entries()) {
        const key = label.place === 'overview' ? 'overview' : `t${index}`;
        const evidence = firstAddedLine(input.hunks, label.files);
        const intents: EvalDiagramIntent[] = [];
        const diagrams: EvalDiagram[] = [];
        for (const diagramLabel of label.diagrams === 'none' ? [] : label.diagrams) {
          const id = `${key}-${diagramLabel.kind}`;
          const title = `${diagramLabel.kind} of ${label.hint ?? 'the change'}`;
          intents.push({
            id,
            kind: diagramLabel.kind,
            question: diagramLabel.mustShow[0],
            takeaway: diagramLabel.why,
            focus: diagramLabel.mustInclude,
            ...(diagramLabel.kind === 'illustration' ? { needs: ['concrete-state'] } : {}),
            evidence: evidence ? [evidence] : [],
            evidenceDropped: 0,
          });
          const diagram: EvalDiagram = {
            intentId: id,
            kind: diagramLabel.kind,
            title,
            question: diagramLabel.mustShow[0],
            takeaway: diagramLabel.why,
            ...(diagramLabel.kind === 'illustration'
              ? { svgIllustration: stubIllustration(title, diagramLabel) }
              : { mermaid: stubMermaid(diagramLabel) }),
            status: 'shown',
            attempts: [],
          };
          // The reviewer's render, as the real pipeline asks for one.
          const render = await deps.render(diagram, deps.signal);
          diagram.attempts.push({
            stage: 'generate',
            ...(diagram.kind === 'illustration'
              ? { svgLintPassed: !render.error && !render.lintIssues?.length }
              : { mermaidParsed: !render.error }),
            withinLimits: true,
            issues: render.error ? [render.error] : [],
            review: { verdict: render.error ? 'reject' : 'ok', findings: [] },
          });
          if (render.error) Object.assign(diagram, { status: 'dropped', dropReason: render.error });
          diagrams.push(diagram);
        }
        places.push({
          key,
          title: label.place === 'overview' ? 'Overview' : (label.hint ?? key),
          files: label.files ?? [],
          intents,
          diagrams,
        });
      }
      const result = { places };
      return options.tweak ? options.tweak(scenario.id, result) : result;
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

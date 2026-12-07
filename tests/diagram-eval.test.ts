import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { JUDGE_PROMPT, parseJudgeVerdict } from '../scripts/diagram-eval/judge';
import {
  fromPipelineOutput,
  reviewImages,
  type EvalDiagramIntent,
  type RenderableDiagram,
  type EvalPipelineResult,
  type EvalPlace,
} from '../scripts/diagram-eval/pipeline-adapter';
import type { DiagramRenderer } from '../scripts/diagram-eval/render';
import { runDiagramEval } from '../scripts/diagram-eval/run';
import { loadScenarios, type PlaceLabel } from '../scripts/diagram-eval/scenarios';
import {
  barPasses,
  checkBar,
  checkCaps,
  checkLimits,
  countMermaid,
  groupPlaces,
  nameCoverage,
  passingStreak,
  precision,
  recall,
  scoreKindChoice,
  summarize,
  type RunSummary,
} from '../scripts/diagram-eval/scoring';
import { createStubPipeline, stubJudge } from '../scripts/diagram-eval/stub-pipeline';

// The diagram eval's scoring and harness (docs/diagram-evals.md), with a canned pipeline, renderer and judge: no model
// calls and no Electron.

const intent = (id: string, kind: EvalDiagramIntent['kind']): EvalDiagramIntent => ({
  id,
  kind,
  question: 'q',
  takeaway: 't',
  focus: [],
  evidence: [],
});
const place = (key: string, files: string[], ...intents: EvalDiagramIntent[]): EvalPlace => ({
  key,
  title: key,
  files,
  intents,
  diagrams: [],
});
const labels: PlaceLabel[] = [
  { place: 'overview', why: 'w', diagrams: [{ kind: 'architecture', mustInclude: ['A'], mustShow: ['x'], why: 'w' }] },
  {
    place: 'topic',
    hint: 'flow',
    files: ['src/flow.ts', 'src/cache.ts'],
    why: 'w',
    diagrams: [{ kind: 'sequence', acceptableKinds: ['illustration'], mustInclude: ['B'], mustShow: ['y'], why: 'w' }],
  },
  {
    place: 'topic',
    hint: 'config',
    files: ['config.yaml'],
    why: 'w',
    diagrams: 'none',
    alsoAcceptable: ['illustration'],
  },
];

void test('kind choice matches sections to topics by files, and counts redundancy and stray diagrams as false positives', () => {
  const result: EvalPipelineResult = {
    places: [
      place('overview', [], intent('o1', 'architecture')),
      place('s1', ['src/flow.ts'], intent('a', 'sequence'), intent('b', 'sequence')),
      place('s2', ['config.yaml'], intent('c', 'illustration')),
      place('s3', ['README.md'], intent('d', 'architecture')),
    ],
  };
  const groups = groupPlaces({ places: labels }, result);
  assert.deepEqual(
    groups.map((group) => [group.name, group.places.map((item) => item.key)]),
    [
      ['overview', ['overview']],
      ['flow', ['s1']],
      ['config', ['s2']],
      ['other sections', ['s3']],
    ]
  );
  const score = scoreKindChoice(groups);
  assert.deepEqual(
    [score.tp, score.fp, score.fn, score.neutral],
    [2, 2, 0, 1],
    'a second sequence and a stray architecture are false positives'
  );
  assert.equal(score.intents.get('s2::c')?.result, 'neutral', 'an alsoAcceptable kind is neither a hit nor a mistake');
  assert.deepEqual([score.noneGroups, score.noneRespected], [2, 1], 'config is respected, other sections is not');
  assert.equal(precision(score.tp, score.fp), 0.5);
  assert.equal(recall(score.tp, score.fn), 1);
});

void test('an acceptable kind matches a label, and a missed label is a false negative', () => {
  const score = scoreKindChoice(
    groupPlaces(
      { places: labels },
      {
        places: [
          place('overview', []),
          place('s1', ['src/cache.ts'], intent('a', 'illustration')),
          place('s2', ['config.yaml']),
        ],
      }
    )
  );
  assert.equal(score.intents.get('s1::a')?.result, 'acceptable');
  assert.deepEqual([score.tp, score.fp, score.fn], [1, 0, 1]);
  assert.deepEqual(score.missed, [{ group: 'overview', kind: 'architecture' }]);
  assert.equal(precision(0, 0), 1, 'no diagram planned: nothing wrong');
  assert.equal(recall(0, 0), 1, 'no diagram expected: nothing missed');
});

void test('a single-section explanation pools the overview and the section', () => {
  const groups = groupPlaces(
    { places: labels },
    {
      places: [
        place('overview', []),
        place('s1', ['src/flow.ts'], intent('a', 'architecture'), intent('b', 'sequence')),
      ],
    }
  );
  assert.equal(groups.length, 1);
  const score = scoreKindChoice(groups);
  assert.deepEqual([score.tp, score.fp, score.fn], [2, 0, 0]);
});

void test('Mermaid counts and limits catch diagrams over the design limits', () => {
  const sequence = [
    'sequenceDiagram',
    ...Array.from({ length: 8 }, (_, index) => `  participant P${index}`),
    '  P0->>P1: call',
    '  P1-->>P0: reply',
  ].join('\n');
  assert.deepEqual([countMermaid(sequence).participants, countMermaid(sequence).messages], [8, 2]);
  assert.match(checkLimits({ kind: 'sequence', mermaid: sequence }).problems.join(), /8 participants/);
  const flowchart = [
    'flowchart LR',
    ...['a', 'b', 'c', 'd'].map((name) => `  subgraph ${name.toUpperCase()}[Group ${name}]`),
    '  A1["Route (GET)"] -->|reads first| B1[(Cache)]',
    '  B1 -- falls back to the store when missing --> C1{Store}',
    '  C1 --> D1 & E1',
    '  F1 --- G1 -.-> H1 ==> I1 --> J1 --> K1',
    '  classDef changed stroke-width:2px',
    '  class A1 changed',
    '  end',
  ].join('\n');
  const counts = countMermaid(flowchart);
  assert.equal(counts.subgraphs, 4);
  assert.equal(counts.nodes, 11);
  assert.deepEqual(counts.longEdgeLabels, ['falls back to the store when missing']);
  const problems = checkLimits({ kind: 'architecture', mermaid: flowchart }).problems.join('; ');
  assert.match(problems, /11 nodes/);
  assert.match(problems, /4 subgraphs/);
  assert.match(problems, /edge label/);
  assert.ok(checkLimits({ kind: 'architecture', mermaid: 'flowchart TB\n  A[One] -->|uses| B[Two]' }).ok);
  assert.ok(
    !checkLimits({ kind: 'architecture', mermaid: 'sequenceDiagram\n  A->>B: x' }).ok,
    'the wrong Mermaid type for the kind'
  );
});

void test('caps allow two diagrams per place, one per kind, six per explanation', () => {
  assert.ok(checkCaps({ places: [place('overview', [], intent('a', 'architecture'), intent('b', 'sequence'))] }).ok);
  assert.match(
    checkCaps({ places: [place('overview', [], intent('a', 'sequence'), intent('b', 'sequence'))] }).problems.join(),
    /more than one sequence/
  );
  const many = Array.from({ length: 4 }, (_, index) =>
    place(`s${index}`, [], intent('a', 'architecture'), intent('b', 'sequence'))
  );
  assert.match(checkCaps({ places: many }).problems.join(), /8 diagrams in the explanation/);
});

void test('name coverage ignores case and punctuation', () => {
  assert.deepEqual(
    nameCoverage(
      ['RecipeCache.set', 'notes.ts', '/auth/token/refresh', 'Missing'],
      'recipeCache set → notes | POST /auth/token/refresh'
    ),
    {
      found: ['RecipeCache.set', 'notes.ts', '/auth/token/refresh'],
      missing: ['Missing'],
    }
  );
});

const passing = (): RunSummary => {
  const summary = summarize([], 1);
  return {
    ...summary,
    kind: { tp: 10, fp: 1, fn: 1, neutral: 0, precision: 10 / 11, recall: 10 / 11 },
    noneScenarios: { passed: 2, total: 2, rate: 1 },
    shown: 10,
    shownValid: { passed: 10, total: 10, rate: 1 },
    judge: { judged: 10, errors: 0, accuracy: 4.6, clarity: 4.2, mentalModel: 4.1, kindFit: 4.5, wrong: 0 },
  };
};

void test('the bar passes design §8.7 criterion by criterion, and leaves the sign-off to a person', () => {
  const bar = checkBar(passing());
  assert.ok(bar.filter((criterion) => criterion.id !== 'sign-off').every((criterion) => criterion.pass === true));
  assert.equal(bar.find((criterion) => criterion.id === 'sign-off')?.pass, null);
  assert.ok(barPasses(bar));
  const fails = (change: (summary: RunSummary) => void, id: string) => {
    const summary = passing();
    change(summary);
    const failed = checkBar(summary)
      .filter((criterion) => criterion.pass === false)
      .map((criterion) => criterion.id);
    assert.ok(failed.includes(id), `${id} fails: ${failed.join(', ')}`);
  };
  fails((s) => (s.kind = { ...s.kind, precision: 0.84 }), 'kind-precision');
  fails((s) => (s.kind = { ...s.kind, recall: 0.8 }), 'kind-recall');
  fails((s) => (s.noneScenarios = { passed: 1, total: 2, rate: 0.5 }), 'none-respected');
  fails((s) => (s.shownValid = { passed: 9, total: 10, rate: 0.9 }), 'shown-valid');
  fails((s) => (s.judge = { ...s.judge, accuracy: 4.4 }), 'judge-accuracy');
  fails((s) => (s.judge = { ...s.judge, wrong: 1 }), 'judge-wrong');
  fails((s) => (s.judge = { ...s.judge, clarity: 3.9 }), 'judge-clarity');
  fails((s) => (s.judge = { ...s.judge, mentalModel: 3.9 }), 'judge-mental-model');
  fails((s) => (s.judge = { ...s.judge, judged: 9 }), 'judge-accuracy');
  fails((s) => ((s.shown = 0), (s.shownValid = { passed: 0, total: 0, rate: null })), 'shown-valid');
  assert.equal(
    passingStreak([
      checkBar(passing()),
      checkBar({ ...passing(), kind: { ...passing().kind, recall: 0 } }),
      checkBar(passing()),
      checkBar(passing()),
    ]),
    2
  );
});

void test('the judge prompt asks for the rubric, and its verdict is checked', () => {
  for (const field of ['accuracy', 'clarity', 'mentalModel', 'kindFit', 'wrong', 'wrongReason', 'mustShowMissing'])
    assert.ok(JUDGE_PROMPT.includes(field), field);
  assert.match(JUDGE_PROMPT, /rendered/);
  assert.match(JUDGE_PROMPT, /Frame 1 must answer the question on its own/);
  assert.match(JUDGE_PROMPT, /structure must be visible in every frame/);
  assert.match(JUDGE_PROMPT, /clarity and mentalModel at most 2/);
  const verdict = parseJudgeVerdict(
    '```json\n{"accuracy":5,"clarity":4,"mentalModel":4,"kindFit":5,"wrong":false,"wrongReason":"","notes":["a"]}\n```'
  );
  assert.deepEqual([verdict.accuracy, verdict.wrong, verdict.mustShowMissing, verdict.notes], [5, false, [], ['a']]);
  assert.throws(
    () => parseJudgeVerdict('{"accuracy":6,"clarity":4,"mentalModel":4,"kindFit":5,"wrong":false}'),
    /accuracy/
  );
  assert.throws(
    () => parseJudgeVerdict('{"accuracy":2,"clarity":4,"mentalModel":4,"kindFit":5,"wrong":true,"wrongReason":""}'),
    /reason/
  );
});

void test('the adapter reads the confirmed pipeline output: shown in diagrams, drops only in dropped, history and calls kept', () => {
  const result = fromPipelineOutput({
    overview: {
      intents: [
        {
          id: 'o-arch',
          kind: 'architecture',
          title: 'Where the cache sits',
          question: 'q',
          takeaway: 't',
          focus: ['A'],
          evidence: [{ filePath: 'a.ts', startLine: 3 }],
        },
        { id: 'o-seq', kind: 'sequence', title: 'Who waits', question: 'q2', takeaway: 't2', focus: [], evidence: [] },
      ],
      diagrams: [
        {
          id: 'o-arch',
          kind: 'architecture',
          title: 'Map',
          question: 'q',
          takeaway: 't',
          mermaid: 'flowchart LR\n A-->B',
          status: 'ready',
        },
      ],
    },
    sections: [
      {
        id: 'slide-1',
        title: 'Flow',
        files: ['a.ts'],
        intents: [
          {
            id: 's1-ill',
            kind: 'illustration',
            title: 'The race',
            question: 'q',
            takeaway: 't',
            focus: [],
            needs: ['timeline'],
            evidence: [],
          },
        ],
        diagrams: [],
      },
    ],
    history: [
      { diagramId: 'o-arch', stage: 'generate', mermaidParsed: false, issues: ['parse error'] },
      {
        diagramId: 'o-arch',
        stage: 'fix',
        mermaidParsed: true,
        withinLimits: true,
        issues: [],
        review: { verdict: 'ok', findings: [] },
      },
      {
        diagramId: 's1-ill',
        stage: 'generate',
        svgLintPassed: true,
        issues: [],
        review: { verdict: 'fix', findings: ['wrong order'] },
      },
      {
        diagramId: 's1-ill',
        stage: 'repair',
        svgLintPassed: true,
        issues: [],
        review: { verdict: 'reject', findings: ['still wrong'] },
      },
    ],
    dropped: [
      {
        diagramId: 's1-ill',
        reason: 'the reviewer rejected it',
        diagram: { id: 's1-ill', kind: 'illustration', title: 'Race (last try)' },
      },
      { diagramId: 'o-seq', reason: 'Mermaid did not parse after one fix' },
    ],
    plan: { topics: [] },
    calls: { calls: 7, tokens: 12000 },
  });
  const [overview, section] = result.places;
  assert.equal(overview.intents[1].title, 'Who waits');
  assert.deepEqual(
    overview.diagrams.map((diagram) => [diagram.intentId, diagram.status, diagram.attempts.length, diagram.title]),
    [
      ['o-arch', 'shown', 2, 'Map'],
      ['o-seq', 'dropped', 0, 'Who waits'],
    ]
  );
  assert.equal(overview.diagrams[1].dropReason, 'Mermaid did not parse after one fix');
  assert.equal(overview.diagrams[0].attempts[1].stage, 'fix');
  assert.deepEqual(
    [section.key, section.files, section.diagrams[0].status, section.diagrams[0].dropReason, section.diagrams[0].title],
    ['slide-1', ['a.ts'], 'dropped', 'the reviewer rejected it', 'Race (last try)']
  );
  assert.deepEqual(
    section.diagrams[0].attempts.map((attempt) => attempt.review?.verdict),
    ['fix', 'reject']
  );
  assert.deepEqual(result.reportedCalls, { calls: 7, tokens: 12000 });

  // A dropped intent still counts for kind choice; the drop is scored apart.
  const score = scoreKindChoice(
    groupPlaces(
      {
        places: [
          {
            place: 'overview',
            why: 'w',
            diagrams: [{ kind: 'architecture', mustInclude: ['A'], mustShow: ['x'], why: 'w' }],
          },
          {
            place: 'topic',
            hint: 'flow',
            files: ['a.ts'],
            why: 'w',
            diagrams: [{ kind: 'illustration', mustInclude: ['B'], mustShow: ['y'], why: 'w' }],
          },
        ],
      },
      result
    )
  );
  assert.deepEqual(
    [score.tp, score.fp, score.fn],
    [2, 1, 0],
    'the dropped illustration is a hit; the dropped sequence a stray'
  );
});

void test('the reviewer and the judge see every frame of an illustration, never only the first', () => {
  const image = (base64: string) => ({ mediaType: 'image/png' as const, base64 });
  const render = {
    light: image('first-light'),
    dark: image('first-dark'),
    frames: [{ label: 'Frame 1', light: image('first-light'), dark: image('first-dark') }],
    sheets: [image('sheet-1'), image('sheet-2')],
    darkSheets: [image('dark-sheet-1')],
  };
  assert.deepEqual(
    reviewImages('illustration', render).map((item) => item.base64),
    ['sheet-1', 'sheet-2', 'dark-sheet-1']
  );
  assert.deepEqual(
    reviewImages('sequence', { light: image('l'), dark: image('d') }).map((item) => item.base64),
    ['l', 'd']
  );
});

// A 1×1 PNG: the canned renderer's picture for every diagram.
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const cannedRenderer = (): DiagramRenderer & { count: number } => {
  const renderer = {
    count: 0,
    render(diagram: RenderableDiagram) {
      renderer.count++;
      const image = { mediaType: 'image/png' as const, base64: PIXEL };
      // An illustration renders three frames, two light sheets and one dark sheet, as the Electron renderer would.
      return Promise.resolve({
        light: image,
        dark: image,
        lintIssues: [],
        ...(diagram.kind === 'illustration'
          ? {
              frames: [1, 2, 3].map((n) => ({ label: `Frame ${n}`, light: image, dark: image })),
              sheets: [image, image],
              darkSheets: [image],
            }
          : {}),
      });
    },
    async close() {},
  };
  return renderer;
};

void test('the stub pipeline runs end to end into a passing summary and a gallery', async () => {
  const scenarios = loadScenarios();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diagram-eval-test-'));
  try {
    const renderer = cannedRenderer();
    let judgeCalls = 0;
    const judgeImages: number[] = [];
    const judge = stubJudge(5);
    const report = await runDiagramEval({
      scenarios,
      runs: 1,
      pipeline: createStubPipeline(scenarios),
      renderer,
      generate: async (options) => {
        judgeCalls++;
        judgeImages.push(options.images?.length ?? 0);
        return judge(options);
      },
      provider: 'claude',
      model: 'claude-opus-5-5',
      outDir,
      startedAt: new Date('2026-12-07T10:00:00Z'),
    });
    const [run] = report.runs;
    const expected = scenarios.reduce(
      (sum, scenario) =>
        sum + scenario.places.reduce((count, item) => count + (item.diagrams === 'none' ? 0 : item.diagrams.length), 0),
      0
    );
    assert.equal(run.summary.planned, expected);
    assert.equal(run.summary.shown, expected);
    assert.equal(judgeCalls, expected, 'one judge call per shown diagram');
    assert.equal(renderer.count, expected * 2, 'one render for the reviewer, one for the gallery');
    assert.deepEqual([run.summary.kind.precision, run.summary.kind.recall], [1, 1]);
    assert.deepEqual(run.summary.noneScenarios, { passed: 2, total: 2, rate: 1 });
    assert.equal(run.summary.coverage.rate, 1, 'the canned diagrams draw every must-include name');
    assert.equal(run.summary.evidence.rate, 1, 'the canned evidence is in scope');
    assert.equal(run.summary.limits.rate, 1);
    assert.ok(run.passed, run.bar.map((criterion) => `${criterion.id}=${criterion.pass}`).join(', '));
    assert.equal(report.streak, 1);
    assert.equal(run.summary.calls.pipelineReported, 0, "the pipeline's own count is kept beside the harness's");

    const summary = JSON.parse(fs.readFileSync(path.join(outDir, 'summary.json'), 'utf8')) as {
      runs: Array<{ summary: { planned: number } }>;
    };
    assert.equal(summary.runs[0].summary.planned, expected);
    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    for (const scenario of scenarios) {
      assert.ok(html.includes(`id="s-${scenario.id}"`), `${scenario.id} has a section`);
      assert.ok(html.includes(`href="#s-${scenario.id}"`), `${scenario.id} is in the nav`);
    }
    assert.match(html, /Kind precision/);
    assert.match(html, /Coordinator sign-off/);
    const images = [...html.matchAll(/<img src="([^"]+)"/g)].map((match) => match[1]);
    const illustrations = scenarios.reduce(
      (sum, scenario) =>
        sum +
        scenario.places.reduce(
          (count, item) =>
            count +
            (item.diagrams === 'none' ? 0 : item.diagrams.filter((diagram) => diagram.kind === 'illustration').length),
          0
        ),
      0
    );
    assert.ok(illustrations >= 2);
    assert.equal(
      images.length,
      (expected - illustrations) * 2 + illustrations * 3 * 2,
      'light and dark for every diagram, and for every frame of an illustration'
    );
    assert.equal((html.match(/Frame 3/g) ?? []).length, illustrations, 'each illustration shows its last frame too');
    assert.equal(
      judgeImages.filter((count) => count === 3).length,
      illustrations,
      'the judge sees every sheet, light and dark'
    );
    assert.equal(
      judgeImages.filter((count) => count === 2).length,
      expected - illustrations,
      'a Mermaid diagram in light and dark'
    );
    for (const image of images) assert.ok(fs.existsSync(path.join(outDir, image)), image);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

void test('a pipeline that draws for a "none" scenario and drops a diagram fails the bar, and the gallery shows why', async () => {
  const scenarios = loadScenarios().filter((scenario) =>
    ['docs-config-only', 'cache-read-through'].includes(scenario.id)
  );
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diagram-eval-test-'));
  try {
    const pipeline = createStubPipeline(scenarios, {
      tweak(id, output) {
        if (id === 'docs-config-only') {
          output.overview.intents.push({
            id: 'stray',
            kind: 'architecture',
            title: 'Config map',
            question: 'q',
            takeaway: 't',
            focus: [],
            evidence: [],
          });
          output.overview.diagrams.push({
            id: 'stray',
            kind: 'architecture',
            title: 'Config map',
            question: 'q',
            takeaway: 't',
            mermaid: 'flowchart LR\n  A[Config] --> B[Server]',
            status: 'ready',
          });
        } else {
          // The topic's sequence was rejected after a repair: it leaves `diagrams` and appears only in `dropped`.
          const [diagram] = output.sections[0].diagrams.splice(0, 1);
          output.history.push({
            diagramId: diagram.id,
            stage: 'repair',
            mermaidParsed: true,
            issues: [],
            review: { verdict: 'reject', findings: ['the miss path is missing'] },
          });
          output.dropped.push({ diagramId: diagram.id, reason: 'the reviewer rejected it', diagram });
        }
        return output;
      },
    });
    const report = await runDiagramEval({
      scenarios,
      runs: 2,
      pipeline,
      renderer: cannedRenderer(),
      generate: stubJudge(5),
      provider: 'claude',
      model: 'claude-opus-5-5',
      outDir,
    });
    const [first, second] = report.runs;
    assert.equal(first.summary.kind.fp, 1);
    assert.equal(first.summary.dropRate.passed, 1);
    assert.equal(first.summary.repairRate.passed, 1);
    const failed = first.bar.filter((criterion) => criterion.pass === false).map((criterion) => criterion.id);
    assert.deepEqual(failed, ['kind-precision', 'none-respected']);
    assert.ok(!second.passed);
    assert.equal(report.streak, 0);
    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    assert.match(html, /the reviewer rejected it/);
    assert.match(html, /the miss path is missing/);
    assert.match(html, /Run 2/);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

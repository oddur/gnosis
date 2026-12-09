import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { JUDGE_PROMPT, parseJudgeVerdict } from '../scripts/diagram-eval/judge';
import {
  fromPipelineOutput,
  pipelineRender,
  reviewImages,
  type EvalDiagramIntent,
  type RenderableDiagram,
  type EvalPipelineResult,
  type EvalPlace,
} from '../scripts/diagram-eval/pipeline-adapter';
import { serialize, type DiagramRenderer } from '../scripts/diagram-eval/render';
import { runDiagramEval, type EvalReport } from '../scripts/diagram-eval/run';
import { loadScenarios, type PlaceLabel } from '../scripts/diagram-eval/scenarios';
import {
  barPasses,
  checkBar,
  checkCaps,
  checkPooledBar,
  checkLimits,
  countMermaid,
  groupPlaces,
  isDone,
  isValid,
  median,
  nameCoverage,
  precision,
  recall,
  scoreClass,
  scoreDecision,
  scoreState,
  scoreKindChoice,
  summarize,
  type RunSummary,
  type ScenarioRecord,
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

void test('a label met in another place that accepts its kind is a hit: a class diagram in the overview, a state in its table section', () => {
  const scenarios = loadScenarios();
  const byId = (id: string) => scenarios.find((scenario) => scenario.id === id) as (typeof scenarios)[number];
  const blob = scoreKindChoice(
    groupPlaces(byId('blob-store-trait'), {
      places: [
        place('overview', [], intent('o', 'class')),
        place('s1', ['src/storage/mod.rs', 'src/upload.rs']),
        place('s2', ['src/storage/disk.rs']),
      ],
    })
  );
  assert.deepEqual([blob.tp, blob.fp, blob.fn, blob.neutral], [1, 0, 0, 0]);
  assert.equal(blob.intents.get('overview::o')?.result, 'hit');
  assert.equal(blob.intents.get('overview::o')?.label?.kind, 'class', 'the label is scored against the drawing');
  const tickets = scoreKindChoice(
    groupPlaces(byId('state-machine'), {
      places: [
        place('overview', []),
        place('s1', ['src/tickets/ticket-lifecycle.ts'], intent('t', 'state')),
        place('s2', ['src/tickets/ticket-service.ts']),
      ],
    })
  );
  assert.deepEqual([tickets.tp, tickets.fp, tickets.fn], [1, 0, 0]);
  // Drawn in both places: the label's own place is the hit, the other one stays neutral.
  const both = scoreKindChoice(
    groupPlaces(byId('blob-store-trait'), {
      places: [
        place('overview', [], intent('o', 'class')),
        place('s1', ['src/storage/mod.rs', 'src/upload.rs'], intent('t', 'class')),
        place('s2', ['src/storage/disk.rs']),
      ],
    })
  );
  assert.deepEqual([both.tp, both.fp, both.fn, both.neutral], [1, 0, 0, 1]);
  assert.equal(both.intents.get('s1::t')?.result, 'hit');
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
    judge: {
      judged: 10,
      errors: 0,
      accuracy: 4.6,
      clarity: 4.2,
      clarityMedian: 4,
      clarityMin: 3,
      clarityBelowFloor: 0,
      mentalModel: 4.1,
      kindFit: 4.5,
      wrong: 0,
    },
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
  fails((s) => (s.judge = { ...s.judge, clarityMedian: 3.5 }), 'judge-clarity-median');
  fails((s) => (s.judge = { ...s.judge, clarityMin: 2, clarityBelowFloor: 1 }), 'judge-clarity-floor');
  fails((s) => (s.judge = { ...s.judge, mentalModel: 3.9 }), 'judge-mental-model');
  fails((s) => (s.judge = { ...s.judge, judged: 9 }), 'judge-accuracy');
  fails((s) => ((s.shown = 0), (s.shownValid = { passed: 0, total: 0, rate: null })), 'shown-valid');
  // The mean is information only: a 3.7 mean with a median of 4 and nothing below 3 passes.
  assert.ok(barPasses(checkBar({ ...passing(), judge: { ...passing().judge, clarity: 3.7 } })));
});

void test('the judge prompt asks for the rubric, and its verdict is checked', () => {
  for (const field of ['accuracy', 'clarity', 'mentalModel', 'kindFit', 'wrong', 'wrongReason', 'mustShowMissing'])
    assert.ok(JUDGE_PROMPT.includes(field), field);
  assert.match(JUDGE_PROMPT, /rendered/);
  assert.match(JUDGE_PROMPT, /Frame 1 must answer the question on its own/);
  assert.match(JUDGE_PROMPT, /structure must be visible in every frame/);
  assert.match(JUDGE_PROMPT, /clarity and mentalModel at most 2/);
  assert.match(JUDGE_PROMPT, /Do not default to 4: a diagram with no real problems gets 5/);
  assert.match(JUDGE_PROMPT, /clarity 5: a sequence diagram of 4 participants/);
  assert.match(JUDGE_PROMPT, /clarity 3: an architecture map/);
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
    assert.ok(report.pooled.passed);
    assert.equal(report.done, false, 'one run is never done');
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
    assert.ok(!report.pooled.passed);
    assert.deepEqual(
      report.pooled.bar.filter((criterion) => criterion.pass === false).map((criterion) => criterion.id),
      ['kind-precision', 'none-respected']
    );
    assert.equal(report.pooled.summary.kind.fp, 2, 'pooled over both runs');
    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    assert.match(html, /the reviewer rejected it/);
    assert.match(html, /the miss path is missing/);
    assert.match(html, /Run 2/);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

// ── The recalibrated bar (2026-12): clarity floor and median, pooled kind scores, the done rule ────────────────────

/** A scenario record with shown diagrams the judge scored, and the given kind counts: enough for summarize. */
const judgedRecord = (
  run: number,
  scores: Array<{ clarity: number; accuracy?: number }>,
  kinds: { tp: number; fp: number; fn: number } = { tp: 1, fp: 0, fn: 0 },
  none = false
): ScenarioRecord =>
  ({
    id: `s${run}`,
    title: 't',
    change: 'c',
    description: 'd',
    none,
    places: [],
    run,
    planned: [],
    kinds: { ...kinds, neutral: 0, missed: [], noneGroups: 0, noneRespected: 0 },
    caps: { ok: true, problems: [] },
    calls: { pipeline: 0, judge: 0, approxTokens: 0 },
    diagrams: scores.map(({ clarity, accuracy = 5 }) => ({
      placeKey: 'overview',
      placeTitle: 'Overview',
      group: 'overview',
      diagram: { kind: 'sequence', status: 'shown', attempts: [], mermaid: 'sequenceDiagram' },
      kindResult: 'hit',
      limits: { ok: true, problems: [] },
      evidence: { total: 0, inScope: 0 },
      render: { light: 'l.png', dark: 'd.png' },
      valid: true,
      repaired: false,
      judge: {
        accuracy,
        clarity,
        mentalModel: 5,
        kindFit: 5,
        wrong: false,
        wrongReason: '',
        mustShowMissing: [],
        notes: [],
      },
    })),
  }) as unknown as ScenarioRecord;
const noneRecord = (run: number) => judgedRecord(run, [], { tp: 0, fp: 0, fn: 0 }, true);
const failing = (summary: RunSummary) =>
  checkBar(summary)
    .filter((criterion) => criterion.pass === false)
    .map((criterion) => criterion.id);

void test('clarity: no shown diagram below 3, and the median at least 4; the mean is information', () => {
  assert.equal(median([4, 4, 5]), 4);
  assert.equal(median([5, 3, 4, 4]), 4);
  assert.equal(median([3, 4]), 3.5);
  assert.equal(median([]), null);

  // A 3 sits on the floor and passes it; the median of 3, 4, 4, 5 is 4.
  const onFloor = summarize([
    judgedRecord(1, [{ clarity: 3 }, { clarity: 4 }, { clarity: 4 }, { clarity: 5 }]),
    noneRecord(1),
  ]);
  assert.equal(onFloor.judge.clarityMin, 3);
  assert.equal(onFloor.judge.clarityMedian, 4);
  assert.deepEqual(failing(onFloor), []);

  // A 2 fails the floor even when the median and the mean are fine.
  const belowFloor = summarize([
    judgedRecord(1, [{ clarity: 2 }, { clarity: 5 }, { clarity: 5 }, { clarity: 5 }, { clarity: 5 }]),
    noneRecord(1),
  ]);
  assert.equal(belowFloor.judge.clarityBelowFloor, 1);
  assert.equal(belowFloor.judge.clarityMedian, 5);
  assert.deepEqual(failing(belowFloor), ['judge-clarity-floor']);

  // Half the diagrams at 3: the median is 3.5, which fails, though nothing is below the floor.
  const lowMedian = summarize([
    judgedRecord(1, [{ clarity: 3 }, { clarity: 3 }, { clarity: 4 }, { clarity: 4 }]),
    noneRecord(1),
  ]);
  assert.equal(lowMedian.judge.clarityMedian, 3.5);
  assert.deepEqual(failing(lowMedian), ['judge-clarity-median']);
  const median4 = checkBar(onFloor).find((criterion) => criterion.id === 'judge-clarity-median');
  assert.match(median4?.value ?? '', /mean 4\.00/, 'the mean is reported beside the median');
});

void test('kind scores, judge means and the clarity median are pooled over the runs; the hard rules hold in every run', () => {
  const runs = [
    // Precision 6/8 = 0.75, recall 6/8, accuracy 4 and clarity median 3.5 alone: this run fails all four on its own.
    [
      judgedRecord(
        1,
        [
          { clarity: 3, accuracy: 4 },
          { clarity: 4, accuracy: 4 },
        ],
        { tp: 6, fp: 2, fn: 2 }
      ),
      noneRecord(1),
    ],
    [judgedRecord(2, [{ clarity: 5 }, { clarity: 5 }], { tp: 10, fp: 0, fn: 0 }), noneRecord(2)],
    [judgedRecord(3, [{ clarity: 4 }, { clarity: 5 }], { tp: 10, fp: 1, fn: 1 }), noneRecord(3)],
  ];
  const summaries = runs.map((records, index) => summarize(records, index + 1));
  assert.deepEqual(failing(summaries[0]), ['kind-precision', 'kind-recall', 'judge-accuracy', 'judge-clarity-median']);
  const pooled = summarize(runs.flat(), 0);
  assert.deepEqual([pooled.kind.tp, pooled.kind.fp, pooled.kind.fn], [26, 3, 3], 'TP, FP and FN summed over runs');
  assert.equal(pooled.kind.precision, 26 / 29);
  assert.deepEqual(pooled.noneScenarios, { passed: 3, total: 3, rate: 1 });
  // Accuracy (4 + 4 + 5 · 4) / 6 ≈ 4.67 and the clarity median of 3, 4, 4, 5, 5, 5 is 4.5, over every shown diagram.
  assert.ok(pooled.judge.accuracy !== null && pooled.judge.accuracy > 4.5);
  assert.equal(pooled.judge.clarityMedian, 4.5);
  const bar = checkPooledBar(pooled, summaries);
  const byId = (id: string) => bar.find((criterion) => criterion.id === id);
  for (const id of [
    'kind-precision',
    'kind-recall',
    'none-respected',
    'judge-accuracy',
    'judge-clarity-median',
    'judge-mental-model',
  ]) {
    assert.equal(byId(id)?.scope, 'pooled', id);
    assert.equal(byId(id)?.pass, true, id);
  }
  for (const id of ['shown-valid', 'judge-wrong', 'judge-clarity-floor']) {
    assert.equal(byId(id)?.scope, 'every-run', id);
    assert.equal(byId(id)?.pass, true, id);
  }
  assert.equal(byId('judge-clarity-floor')?.value, '3 · 5 · 4', 'each run shows its own value');
  assert.equal(byId('sign-off')?.pass, null);
  assert.ok(barPasses(bar));

  // A hard rule broken in one run fails the invocation, however good the pool is.
  const wrongRun = summarize(runs[1], 2);
  wrongRun.judge = { ...wrongRun.judge, wrong: 1 };
  const withWrong = checkPooledBar(pooled, [summaries[0], wrongRun, summaries[2]]);
  assert.equal(withWrong.find((criterion) => criterion.id === 'judge-wrong')?.pass, false);
  const lowRun = [judgedRecord(3, [{ clarity: 2 }, { clarity: 5 }, { clarity: 5 }, { clarity: 5 }]), noneRecord(3)];
  const withLow = checkPooledBar(summarize([...runs[0], ...runs[1], ...lowRun], 0), [
    summaries[0],
    summaries[1],
    summarize(lowRun, 3),
  ]);
  assert.equal(withLow.find((criterion) => criterion.id === 'judge-clarity-floor')?.pass, false);
  assert.equal(withLow.find((criterion) => criterion.id === 'judge-clarity-median')?.pass, true);

  // One "none" scenario that got a diagram in one run fails "none" for the whole invocation.
  const strayNone = judgedRecord(2, [], { tp: 0, fp: 1, fn: 0 }, true);
  const pooledStray = summarize(
    [...runs[0], judgedRecord(2, [{ clarity: 5 }], { tp: 10, fp: 0, fn: 0 }), strayNone],
    0
  );
  assert.equal(
    checkPooledBar(pooledStray, summaries).find((criterion) => criterion.id === 'none-respected')?.pass,
    false
  );
});

void test('done is one invocation of at least three runs, all run, whose pooled bar passes', () => {
  const runs = [1, 2, 3].map((run) => [judgedRecord(run, [{ clarity: 5 }], { tp: 10, fp: 1, fn: 1 }), noneRecord(run)]);
  const summaries = runs.map((records, index) => summarize(records, index + 1));
  const bar = checkPooledBar(summarize(runs.flat(), 0), summaries);
  assert.ok(barPasses(bar));
  assert.equal(isDone(3, bar), true);
  assert.equal(isDone(2, checkPooledBar(summarize(runs.slice(0, 2).flat(), 0), summaries.slice(0, 2))), false);
  assert.equal(isDone(3, bar, true), false, 'an invocation that stopped early is not done');
  const failingBar = checkPooledBar(summarize([...runs.flat(), judgedRecord(3, [{ clarity: 2 }])], 0), [
    ...summaries.slice(0, 2),
    summarize([...runs[2], judgedRecord(3, [{ clarity: 2 }])], 3),
  ]);
  assert.equal(isDone(3, failingBar), false);
});

/** Yields `turns` event-loop turns: work that finishes in a set order without a timed wait. */
const tick = async (turns: number) => {
  for (let turn = 0; turn < turns; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
};

void test('serialize runs calls one at a time in call order, and a failure does not block the queue', async () => {
  let active = 0;
  let most = 0;
  const finished: number[] = [];
  const work = serialize(async (index: number) => {
    active++;
    most = Math.max(most, active);
    await tick(5 - index);
    active--;
    if (index === 2) throw new Error('boom');
    finished.push(index);
    return index;
  });
  const results = await Promise.allSettled([0, 1, 2, 3, 4].map((index) => work(index)));
  assert.equal(most, 1);
  assert.deepEqual(finished, [0, 1, 3, 4]);
  assert.equal(results[2].status, 'rejected');
  assert.deepEqual(
    results.filter((result) => result.status === 'fulfilled').map((result) => result.value),
    [0, 1, 3, 4]
  );
});

void test('--parallel runs scenario × run jobs in one pool of N, serialises renders, and reports in a fixed order', async () => {
  const scenarios = loadScenarios().slice(0, 5);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diagram-eval-test-'));
  try {
    const stub = createStubPipeline(scenarios);
    let active = 0;
    let most = 0;
    let started = 0;
    const pipeline = {
      name: stub.name,
      async run(...args: Parameters<typeof stub.run>) {
        active++;
        most = Math.max(most, active);
        // Later jobs finish sooner, so completion order differs from start order.
        await tick(12 - (started++ % 6) * 2);
        try {
          return await stub.run(...args);
        } finally {
          active--;
        }
      },
    };
    const canned = cannedRenderer();
    let rendering = 0;
    let mostRendering = 0;
    const renderer: DiagramRenderer = {
      async render(diagram, signal) {
        rendering++;
        mostRendering = Math.max(mostRendering, rendering);
        await tick(1);
        rendering--;
        return canned.render(diagram, signal);
      },
      close: () => canned.close(),
    };
    const lines: string[] = [];
    const report: EvalReport = await runDiagramEval({
      scenarios,
      runs: 2,
      parallel: 3,
      pipeline,
      renderer,
      generate: stubJudge(5),
      provider: 'claude',
      model: 'claude-opus-5-5',
      outDir,
      log: (line) => lines.push(line),
    });
    assert.equal(most, 3, 'three jobs at a time, never more');
    assert.equal(mostRendering, 1, 'the shared renderer gets one request at a time');
    assert.equal(report.parallel, 3);
    for (const [index, run] of report.runs.entries()) {
      assert.deepEqual(
        run.scenarios.map((record) => record.id),
        scenarios.map((scenario) => scenario.id),
        'scenarios in their own order'
      );
      assert.ok(run.scenarios.every((record) => record.run === index + 1));
    }
    assert.ok(lines.length > 0 && lines.every((line) => /^\[run [12]\]\[[a-z0-9-]+\] /.test(line)), lines.join('\n'));
    // Runs are interleaved: the first scenario's second run starts before the last scenario's first run.
    const firstStart = (tag: string) => lines.findIndex((line) => line.startsWith(tag) && line.endsWith('started'));
    assert.ok(firstStart(`[run 2][${scenarios[0].id}]`) < firstStart(`[run 1][${scenarios[4].id}]`));
    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    const sections = [...html.matchAll(/<section class="scenario" id="s-([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(
      sections,
      scenarios.map((scenario) => scenario.id),
      'the gallery keeps the scenario order'
    );
    assert.match(html, /All 2 runs/);
    const summary = JSON.parse(fs.readFileSync(path.join(outDir, 'summary.json'), 'utf8')) as EvalReport;
    assert.equal(summary.pooled.summary.run, 0);
    assert.equal(summary.done, false, 'two runs are not done');
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

void test('a usage limit or an abort starts no more scenarios, and the report says why', async () => {
  const scenarios = loadScenarios().slice(0, 4);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diagram-eval-test-'));
  try {
    let calls = 0;
    const report = await runDiagramEval({
      scenarios,
      runs: 1,
      parallel: 1,
      judgeConcurrency: 1,
      pipeline: createStubPipeline(scenarios),
      renderer: cannedRenderer(),
      generate: () => {
        calls++;
        return Promise.reject(new Error("You've hit your usage limit. Resets at 5pm."));
      },
      provider: 'claude',
      model: 'claude-opus-5-5',
      outDir,
    });
    assert.equal(calls, 1, 'the first usage limit stops every later call');
    assert.match(report.stopped ?? '', /usage limit/);
    assert.equal(report.done, false);
    const notRun = report.runs[0].scenarios.filter((record) => record.error?.startsWith('Not run'));
    assert.ok(notRun.length >= 2, `${notRun.length} not run`);

    const controller = new AbortController();
    controller.abort();
    const aborted = await runDiagramEval({
      scenarios,
      runs: 2,
      pipeline: createStubPipeline(scenarios),
      renderer: cannedRenderer(),
      generate: stubJudge(5),
      provider: 'claude',
      model: 'claude-opus-5-5',
      outDir,
      signal: controller.signal,
    });
    assert.equal(aborted.stopped, 'aborted');
    assert.ok(aborted.runs.every((run) => run.scenarios.every((record) => record.error === 'Not run: aborted')));
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

void test("the pipeline's render fails an illustration with layout lint issues, as the app's strict check does", async () => {
  const image = { mediaType: 'image/png' as const, base64: PIXEL };
  const render = pipelineRender(() =>
    Promise.resolve({ light: image, dark: image, lintIssues: ['Label touches the edge of its box: t1'] })
  );
  await assert.rejects(render({ kind: 'illustration' }), /SVG illustration validation: Label touches the edge/);
  const clean = pipelineRender(() => Promise.resolve({ light: image, dark: image, lintIssues: [] }));
  assert.equal((await clean({ kind: 'sequence', mermaid: 'sequenceDiagram' })).images.length, 2);
});

void test('validity reads the shown attempt, not a later repair that failed and was not shown', () => {
  const diagram = {
    kind: 'architecture',
    status: 'shown',
    mermaid: 'flowchart LR',
    attempts: [
      { stage: 'fix', mermaidParsed: true, withinLimits: true, issues: [], shown: true },
      { stage: 'repair', mermaidParsed: false, withinLimits: false, issues: ['bad'] },
    ],
  } as unknown as EvalPipelineResult['places'][number]['diagrams'][number];
  assert.equal(isValid(diagram, { light: 'l.png', dark: 'd.png' }), true);
  const unmarked = { ...diagram, attempts: diagram.attempts.map((attempt) => ({ ...attempt, shown: undefined })) };
  assert.equal(
    isValid(unmarked, { light: 'l.png', dark: 'd.png' }),
    false,
    'without the mark, the last attempt counts'
  );
});

void test('decision diagrams are scored for check order and each check outcome; their limits are their own', () => {
  const expected = {
    checks: [['INVITE_ROLES', 'role'], 'archivedAt', ['inviteQuota', 'quota']],
    outcomes: [['403', 'forbidden_role'], 'project_archived', ['429']],
  };
  const outcome = (check: string) => (check === 'archivedAt unset?' ? '409 project_archived' : '429 invite_quota_exceeded');
  const chain = (first: string, second: string) => `flowchart TD
  C1{INVITE_ROLES has role?} -->|no| R1[403 forbidden_role]
  C1 -->|yes| C2{${first}}
  C2 -->|no| R2[${outcome(first)}]
  C2 -->|yes| C3{${second}}
  C3 -->|no| R3[${outcome(second)}]
  C3 -->|yes| S(sendInvite)`;
  const right = scoreDecision(chain('archivedAt unset?', 'inviteQuota left?'), expected);
  assert.deepEqual([right.order, right.outcomes, right.problems], [true, true, []]);
  assert.deepEqual(right.drawn, ['INVITE_ROLES has role?', 'archivedAt unset?', 'inviteQuota left?']);
  const swapped = scoreDecision(chain('inviteQuota left?', 'archivedAt unset?'), expected);
  assert.equal(swapped.order, false);
  assert.ok(swapped.problems.some((problem) => problem.includes('inviteQuota')), 'the misplaced check is named');
  const wrongOutcome = scoreDecision(chain('archivedAt unset?', 'inviteQuota left?').replace('403 forbidden_role', '401 login'), expected);
  assert.deepEqual([wrongOutcome.order, wrongOutcome.outcomes], [true, false]);
  assert.equal(wrongOutcome.problems.length, 1);
  assert.ok(['forbidden_role', '401 login'].every((label) => wrongOutcome.problems[0].includes(label)), 'the expected and drawn outcomes');
  // A chain of 11 checks is over the decision limit; 8 is within it, though an architecture map caps at 10 nodes.
  const checks = (n: number) =>
    [
      'flowchart TD',
      ...Array.from({ length: n }, (_, i) => `  C${i}{c${i}?} -->|no| R${i}[e${i}]\n  C${i} -->|yes| ${i < n - 1 ? `C${i + 1}` : 'S(done)'}`),
    ].join('\n');
  assert.deepEqual(checkLimits({ kind: 'decision', mermaid: checks(8) }).problems, []);
  assert.match(checkLimits({ kind: 'decision', mermaid: checks(11) }).problems.join('\n'), /11 checks/);
});

void test('state diagrams are scored for their states and transitions, class diagrams for types and relations', () => {
  const states = {
    states: [['Queued', 'queued'], 'Running', ['RetryScheduled', 'retry_scheduled'], 'DeadLettered'],
    transitions: [['Queued', 'Running'], ['Running', 'RetryScheduled'], ['RetryScheduled', 'Queued'], ['Running', 'DeadLettered']] as Array<[string, string]>,
  };
  const lifecycle = `stateDiagram-v2
  [*] --> Queued
  Queued --> Running : run()
  Running --> RetryScheduled : scheduleRetry() [new]
  RetryScheduled --> Queued : requeueDue() [new]
  Running --> DeadLettered : deadLetter() [new]
  state "retry_scheduled" as RetryScheduled`;
  assert.deepEqual(scoreState(lifecycle, states), { states: true, transitions: true, problems: [] }, 'a state matches by its id or its shown name');
  const reversed = scoreState(lifecycle.replace('RetryScheduled --> Queued', 'Queued --> RetryScheduled'), states);
  assert.deepEqual([reversed.states, reversed.transitions], [true, false]);
  assert.match(reversed.problems.join('\n'), /RetryScheduled → Queued is not drawn/);
  const missing = scoreState(lifecycle.replace(/.*DeadLettered.*\n?/g, ''), states);
  assert.deepEqual([missing.states, missing.transitions], [false, false]);
  assert.deepEqual(checkLimits({ kind: 'state', mermaid: lifecycle }).problems, []);
  const many = ['stateDiagram-v2', ...Array.from({ length: 11 }, (_, i) => `  S${i} --> S${i + 1} : next()`)].join('\n');
  assert.match(checkLimits({ kind: 'state', mermaid: many }).problems.join('\n'), /12 states/);

  const types = {
    types: ['PaymentGateway', 'StripeGateway', 'CheckoutService'],
    relations: [
      { from: 'StripeGateway', to: 'PaymentGateway', kinds: ['implements'] },
      { from: 'CheckoutService', to: 'PaymentGateway' },
    ],
  };
  const map = `classDiagram
  class PaymentGateway:::added
  class StripeGateway:::changed
  class CheckoutService:::changed
  PaymentGateway <|.. StripeGateway
  CheckoutService *-- PaymentGateway`;
  assert.deepEqual(scoreClass(map, types), { types: true, relations: true, problems: [] });
  const inherits = scoreClass(map.replace('<|..', '<|--'), types);
  assert.deepEqual([inherits.types, inherits.relations], [true, false]);
  assert.match(inherits.problems.join('\n'), /drawn as inherits, expected implements/);
  const backwards = scoreClass(map.replace('PaymentGateway <|.. StripeGateway', 'StripeGateway <|.. PaymentGateway'), types);
  assert.equal(backwards.relations, false, 'the interface does not implement its implementation');
  assert.deepEqual(checkLimits({ kind: 'class', mermaid: map }).problems, []);
  const nine = ['classDiagram', ...Array.from({ length: 9 }, (_, i) => `  class T${i}`)].join('\n');
  assert.match(checkLimits({ kind: 'class', mermaid: nine }).problems.join('\n'), /9 types/);
});

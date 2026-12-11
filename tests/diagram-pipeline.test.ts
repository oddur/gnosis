import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  drawDiagram,
  drawDiagrams,
  generateExplanationDiagrams,
  isLengthIssue,
  shortenNote,
  onlyLengthIssues,
  repairRequest,
  UNREVIEWED,
  type DiagramPipelineDeps,
  type DiagramPlace,
} from '../lib/diagram-pipeline';
import { MERMAID_LIMITS, lintMermaid } from '../lib/mermaid-diagram';
import { DECISION_LIMITS, lintDecision } from '../lib/decision-diagram';
import { STATE_LIMITS, lintState } from '../lib/state-diagram';
import { CLASS_LIMITS, lintClass } from '../lib/class-diagram';
import { diagramLabelLimits, type MermaidDiagramKind } from '../lib/diagram-prompts/shared';
import { DECISION_DIAGRAM_PROMPT } from '../lib/diagram-prompts/decision';
import { STATE_DIAGRAM_PROMPT } from '../lib/diagram-prompts/state';
import { CLASS_DIAGRAM_PROMPT } from '../lib/diagram-prompts/class';
import { DIAGRAM_CRITIC_PROMPT, parseDiagramCritique } from '../lib/illustration-review';
import { normalizeDiagramIntent, type DiagramIntent, type ExplanationDiagram } from '../lib/explanation-diagrams';
import type { GenerateOptions } from '../lib/provider';
import { SEQUENCE_DIAGRAM_PROMPT } from '../lib/diagram-prompts/sequence';
import { ARCHITECTURE_DIAGRAM_PROMPT } from '../lib/diagram-prompts/architecture';
import { ILLUSTRATION_DIAGRAM_PROMPT } from '../lib/diagram-prompts/illustration';
import { DEFAULT_CODEX_MODEL } from '../lib/models';
import { DIAGRAM_INTENT_PROMPT } from '../lib/diagram-prompts/intents';
import type { IndexedHunk } from '../lib/diff-parse';

const intent = (id: string, kind: 'sequence' | 'architecture' = 'architecture') =>
  normalizeDiagramIntent(
    { id, kind, title: `Diagram ${id}`, question: 'How do the parts relate?', takeaway: 'The cache answers first.', focus: ['Cache'], evidence: [] },
    id
  ) as DiagramIntent;

const ARCH = JSON.stringify({
  title: 'Cache first',
  mermaid: 'flowchart LR\n  H[handleRequest]:::changed -->|reads| C[SnapshotCache]:::added',
  links: [
    { node: 'C', filePath: 'src/cache.ts', startLine: 4 },
    { node: 'H', filePath: 'src/elsewhere.ts', startLine: 9 },
    { node: 'Z', filePath: 'src/cache.ts', startLine: 4 },
  ],
});
const SEQ = JSON.stringify({
  title: 'Fetch',
  mermaid: 'sequenceDiagram\n  A->>B: get()\n  rect rgb(0, 0, 0)\n    Note over A,B: new — value from the cache\n    B-->>A: value\n  end',
});
const accept = JSON.stringify({ verdict: 'accept', findings: [] });
const repair = JSON.stringify({ verdict: 'repair', findings: ['Label the edge from H to C with the call.'] });
const omit = JSON.stringify({ verdict: 'omit', findings: ['The code does not show this call.'] });
const image = { mediaType: 'image/png' as const, base64: 'png' };

/** A stub model: drawing calls answer from `draws`, review calls from `reviews`, in order. */
function stub(draws: string[], reviews: string[]) {
  const calls: GenerateOptions[] = [];
  const generate = (options: GenerateOptions) => {
    calls.push(options);
    const next = options.systemPrompt === DIAGRAM_CRITIC_PROMPT ? reviews.shift() : draws.shift();
    return next === undefined ? Promise.reject(new Error('unexpected call')) : Promise.resolve(next);
  };
  return { calls, generate };
}
const deps = (generate: DiagramPipelineDeps['generate'], extra: Partial<DiagramPipelineDeps> = {}): DiagramPipelineDeps => ({
  generate,
  model: DEFAULT_CODEX_MODEL,
  renderMermaid: () => Promise.resolve({ issues: [], images: [image] }),
  renderSvg: () => Promise.resolve({ images: [image] }),
  ...extra,
});
const place = (intents: DiagramIntent[], extra: Partial<DiagramPlace> = {}): DiagramPlace => ({
  placeId: 'slide-1',
  intents,
  context: '<diff_hunks>…</diff_hunks>',
  ...extra,
});

void test('each kind gets its own prompt, the intent and the section code; an accepted diagram is ready', async () => {
  const { calls, generate } = stub([ARCH, SEQ], [accept, accept]);
  const outcomes = await drawDiagrams([place([intent('a'), intent('b', 'sequence')])], deps(generate, { concurrency: 1 }));
  assert.deepEqual(outcomes.map((o) => o.status), ['ready', 'ready']);
  assert.equal(calls[0].systemPrompt, ARCHITECTURE_DIAGRAM_PROMPT);
  assert.match(calls[0].content, /<diagram_intent>[\s\S]*"takeaway":"The cache answers first\."[\s\S]*<diff_hunks>/);
  assert.equal(calls[1].systemPrompt, DIAGRAM_CRITIC_PROMPT);
  assert.deepEqual(calls[1].images, [image], 'the reviewer sees the rendered PNG');
  assert.match(calls[1].content, /"outline":"Cache first\./);
  assert.equal(calls[2].systemPrompt, SEQUENCE_DIAGRAM_PROMPT);
  assert.ok(calls.every((c) => c.isolated && c.model === DEFAULT_CODEX_MODEL));
  assert.equal(outcomes[0].calls, 2);
  // Links to unknown nodes go; out-of-scope ones go unless the PR can open them.
  assert.deepEqual(outcomes[0].diagram?.links?.map((l) => l.node), ['C', 'H']);
  const scoped = await drawDiagram(
    { placeId: 'slide-1', context: '', inScope: (e) => e.filePath === 'src/cache.ts', linkable: () => false },
    intent('c'),
    deps(stub([ARCH], [accept]).generate)
  );
  assert.deepEqual(scoped.diagram?.links?.map((l) => l.node), ['C']);
  assert.ok(!/style|classDef/.test(JSON.stringify(scoped.diagram)));
});

void test('an illustration uses the SVG prompt and the SVG render path', async () => {
  let rendered = 0;
  const illustration = {
    version: 1,
    title: 'Slots',
    takeaway: 'The fourth job waits.',
    assumptions: 'Illustrative.',
    plan: { question: 'q', visualApproach: 'v', whyThisForm: 'w', encodings: 'e', motion: '' },
    scenarios: [{ id: 's', title: 'S', input: 'i', frames: [{ title: 'F', caption: 'C', svg: '<svg viewBox="0 0 560 320"></svg>' }] }],
  };
  const { calls, generate } = stub([JSON.stringify({ svgIllustration: illustration })], [accept]);
  const svgIntent = normalizeDiagramIntent(
    { id: 'i', kind: 'illustration', title: 'Slots', question: 'When does a job wait?', takeaway: 'At capacity.', needs: ['concrete-state'], focus: [], evidence: [] },
    'i'
  ) as DiagramIntent;
  const outcome = await drawDiagram(place([]), svgIntent, deps(generate, { renderSvg: () => (rendered++, Promise.resolve({ images: [image] })) }));
  assert.equal(outcome.status, 'ready');
  assert.equal(calls[0].systemPrompt, ILLUSTRATION_DIAGRAM_PROMPT);
  assert.equal(rendered, 1);
  assert.equal(outcome.diagram?.svgIllustration?.title, 'Slots');
});

void test('a failed free check gets one automatic fix, then is dropped', async () => {
  const bad = JSON.stringify({ title: 'x', mermaid: 'flowchart LR\n  A[One] --> B[Two]' });
  let fixed = stub([bad, ARCH], [accept]);
  let outcome = await drawDiagram(place([]), intent('a'), deps(fixed.generate));
  assert.equal(outcome.status, 'ready');
  assert.equal(outcome.fixed, true);
  assert.match(fixed.calls[1].content, /failed these checks[\s\S]*:::changed/);
  assert.match(fixed.calls[1].content, /<previous_diagram>/);
  fixed = stub([bad, bad], []);
  outcome = await drawDiagram(place([]), intent('a'), deps(fixed.generate));
  assert.equal(outcome.status, 'dropped');
  assert.match(outcome.reason ?? '', /after one fix/);
  assert.equal(outcome.calls, 2, 'no review for a diagram that never passed its checks');
  // Mermaid's own parser is a free check too.
  const parse = stub([ARCH, ARCH], []);
  outcome = await drawDiagram(place([]), intent('a'), deps(parse.generate, { renderMermaid: () => Promise.resolve({ issues: ['Parse error on line 2'], images: [] }) }));
  assert.equal(outcome.status, 'dropped');
  assert.match(parse.calls[1].content, /Parse error on line 2/);
});

void test('the reviewer gets one repair round; a second rejection or an omit drops the diagram', async () => {
  let run = stub([ARCH, ARCH], [repair, accept]);
  let outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.equal(outcome.repaired, true);
  assert.deepEqual(
    outcome.attempts.map((a) => [a.stage, a.review?.verdict, a.mermaidParsed, a.withinLimits]),
    [
      ['generate', 'fix', true, true],
      ['repair', 'ok', true, true],
    ]
  );
  assert.match(run.calls[2].content, /Repair all of these findings[\s\S]*\[wrong\] Label the edge/);
  assert.match(run.calls[3].content, /"previous_findings":\[\{"severity":"wrong","text":"Label the edge/, 'the second review checks the first');
  assert.deepEqual(run.calls[2].images, [image], 'the repair call sees the rendered diagram');
  assert.equal(outcome.calls, 4);
  run = stub([ARCH, ARCH], [repair, repair]);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.equal(outcome.diagram, undefined, 'fail closed: never shown');
  run = stub([ARCH], [omit]);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.match(outcome.reason ?? '', /rejected/);
  // A review that is not valid JSON gets one format-only retry.
  run = stub([ARCH], ['{"verdict":"accept","findings":[]}\n{"extra":1}', accept]);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.deepEqual(outcome.attempts.map((a) => a.stage), ['generate', 'review-format']);
  assert.match(run.calls[2].content, /<previous_answer>[\s\S]*not valid JSON/);
  assert.equal(run.calls[2].systemPrompt, DIAGRAM_CRITIC_PROMPT);
  // Still unreadable, or the call fails: fail closed. Not shown, and skipped (not dropped), so it stays drawable.
  run = stub([ARCH], ['looks fine', 'still fine']);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'skipped');
  assert.equal(outcome.diagram, undefined);
  assert.equal(outcome.reason, UNREVIEWED);
  assert.deepEqual(outcome.attempts.map((a) => a.stage), ['generate', 'review-format', 'review']);
  assert.deepEqual(outcome.attempts.at(-1)?.issues, [UNREVIEWED]);
  run = stub([ARCH], []);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'skipped');
  assert.match(outcome.attempts[1].issues[0], /review call failed/);
  // After a repair too: an unavailable second review never shows the repaired diagram.
  run = stub([ARCH, ARCH], [JSON.stringify({ verdict: 'repair', findings: [{ severity: 'fix', text: 'Edges cross.' }] }), 'nope', 'nope']);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'skipped');
  // The model may decline.
  run = stub([JSON.stringify({ omit: 'No such flow in this code.' })], []);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.match(outcome.reason ?? '', /No such flow/);
});

void test('only a finding that is still wrong after the repair drops a diagram; clarity findings never do', async () => {
  const fix = (text: string) => JSON.stringify({ verdict: 'repair', findings: [{ severity: 'fix', text }] });
  const wrong = (text: string) =>
    JSON.stringify({ verdict: 'repair', findings: [{ severity: 'wrong', text }, { severity: 'fix', text: 'Labels overlap.' }] });
  // A new cosmetic finding after the repair still shows the diagram.
  let run = stub([ARCH, ARCH], [fix('Edges cross.'), fix('One label is long.')]);
  let outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.deepEqual(outcome.attempts.map((a) => a.review?.severity), [['fix'], ['fix']]);
  // The first review lists every finding; the repair gets them all.
  run = stub([ARCH, ARCH], [wrong('It invents a call.'), fix('Edges cross.')]);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'ready', 'the wrong finding was repaired');
  assert.match(run.calls[2].content, /\[wrong\] It invents a call\.\n- \[fix\] Labels overlap\./);
  run = stub([ARCH, ARCH], [wrong('It invents a call.'), wrong('It still invents a call.')]);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.match(outcome.reason ?? '', /Still wrong after one repair: It still invents a call/);
  // A repair that is not valid keeps the reviewed diagram when it was only unclear, and drops it when it was wrong.
  run = stub([ARCH, 'not json', 'still not json'], [fix('Edges cross.')]);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.deepEqual(outcome.attempts.map((a) => a.stage), ['generate', 'repair', 'format']);
  // Invalid JSON gets one format-only retry, with the parse error and the answer itself.
  run = stub([ARCH, 'not json', ARCH], [fix('Edges cross.'), accept]);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.deepEqual(outcome.attempts.map((a) => [a.stage, a.review?.verdict]), [
    ['generate', 'fix'],
    ['repair', undefined],
    ['format', 'ok'],
  ]);
  const format = run.calls.find((c) => c.content.startsWith('<previous_answer>'));
  assert.match(format?.content ?? '', /<previous_answer>\nnot json\n<\/previous_answer>[\s\S]*not valid JSON[\s\S]*Return only the corrected JSON object/);
  run = stub([ARCH, 'not json', 'still not json'], [wrong('It invents a call.')]);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  // A plain-text finding has no severity: it counts as wrong.
  assert.deepEqual(parseDiagramCritique(JSON.stringify({ verdict: 'repair', findings: ['Unclear.'] })).findings, [
    { severity: 'wrong', text: 'Unclear.' },
  ]);
});

void test('diagrams run a few at a time and stream their results', async () => {
  let active = 0;
  let peak = 0;
  const generate = async (options: GenerateOptions) => {
    if (options.systemPrompt === DIAGRAM_CRITIC_PROMPT) return accept;
    active++;
    peak = Math.max(peak, active);
    // Let the other workers reach their own call before this one answers.
    await Promise.resolve();
    await Promise.resolve();
    active--;
    return ARCH;
  };
  const streamed: string[] = [];
  const intents = ['a', 'b', 'c', 'd', 'e'].map((id) => intent(id));
  const outcomes = await drawDiagrams([place(intents.slice(0, 2)), place(intents.slice(2), { placeId: 'overview' })], {
    ...deps(generate),
    concurrency: 3,
    onResult: (result) => streamed.push(`${result.placeId}:${result.intent.id}`),
  });
  assert.equal(peak, 3);
  assert.equal(outcomes.length, 5);
  assert.deepEqual(
    outcomes.map((o) => o.intent.id),
    ['a', 'b', 'c', 'd', 'e'],
    'results keep plan order'
  );
  assert.equal(streamed.length, 5);
  assert.ok(streamed.includes('overview:e'));
});

void test('cancellation stops every diagram and rejects', async () => {
  const controller = new AbortController();
  let started = 0;
  const generate = (options: GenerateOptions) => {
    started++;
    if (started === 1) controller.abort();
    options.signal?.throwIfAborted();
    return Promise.resolve(ARCH);
  };
  await assert.rejects(
    drawDiagrams([place(['a', 'b', 'c', 'd'].map((id) => intent(id)))], { ...deps(generate), concurrency: 1, signal: controller.signal })
  );
  assert.equal(started, 1, 'no diagram starts after cancellation');
});

void test('a usage pause skips the rest; another failure drops only its diagram', async () => {
  let paused = false;
  const generate = (options: GenerateOptions) => {
    if (options.systemPrompt === DIAGRAM_CRITIC_PROMPT) return Promise.resolve(accept);
    if (options.content.includes('"title":"Diagram b"')) return Promise.reject(new Error('socket hang up'));
    if (options.content.includes('"title":"Diagram c"')) return Promise.reject(new Error('You hit your usage limit'));
    return Promise.resolve(ARCH);
  };
  const outcomes = await drawDiagrams([place(['a', 'b', 'c', 'd'].map((id) => intent(id)))], {
    ...deps(generate),
    concurrency: 1,
    paused: () => paused,
    pauseFrom: (error) => (paused = /usage limit/.test(String(error))),
  });
  assert.deepEqual(
    outcomes.map((o) => o.status),
    ['ready', 'dropped', 'skipped', 'skipped']
  );
  assert.match(outcomes[1].reason ?? '', /socket hang up/);
});

void test('the eval hook plans with the injected model, then draws, checks and reviews each planned diagram', async () => {
  const hunk = {
    id: 'hunk-0',
    filePath: 'src/cache.ts',
    fileStatus: 'modified',
    hunkHeader: '@@ -1,2 +1,5 @@',
    content: ' a\n+b\n+c\n+d\n e',
    expandedHunkHeader: '@@ -1,2 +1,5 @@',
    expandedContent: ' a\n+b\n+c\n+d\n e',
    language: 'typescript',
    additions: 3,
    deletions: 0,
  } as unknown as IndexedHunk;
  const plan = {
    summary: 's',
    riskLevel: 'low',
    storyArc: '',
    topics: [{ title: 'Cache', slideType: 'feature', importance: 'important', hunkIds: ['hunk-0'], dependsOn: [], order: 1, narrativeBrief: '' }],
  };
  // The intent call comes right after the plan, then the diagrams.
  const intents = {
    overview: [{ ...intent('overview-arch'), evidence: [{ filePath: 'src/cache.ts', startLine: 2 }] }],
    sections: [{ section: 1, diagrams: [intent('t1-seq', 'sequence')] }],
  };
  const bad = JSON.stringify({ title: 'x', mermaid: 'flowchart LR\n  A[One] --> B[Two]' });
  const draws = [JSON.stringify(plan), JSON.stringify(intents), bad, ARCH, SEQ];
  const calls: GenerateOptions[] = [];
  const events: string[] = [];
  const rendered: string[] = [];
  const result = await generateExplanationDiagrams(
    { title: 'Cache', description: '', hunks: [hunk], hunkIndex: 'hunk-0', plannerContext: 'PR', provider: 'codex', model: DEFAULT_CODEX_MODEL },
    {
      generate: (options) => {
        calls.push(options);
        return Promise.resolve(options.systemPrompt === DIAGRAM_CRITIC_PROMPT ? accept : (draws.shift() ?? ''));
      },
      renderDiagram: (diagram) => (rendered.push(diagram.kind), Promise.resolve({ images: [image] })),
      onEvent: (event) => events.push(String(event.type)),
      concurrency: 1,
    }
  );
  assert.equal(result.overview.intents[0].id, 'overview-arch');
  assert.equal(result.overview.diagrams[0].status, 'ready');
  assert.deepEqual(result.sections.map((s) => [s.id, s.title, s.files, s.diagrams.length]), [['slide-1', 'Cache', ['src/cache.ts'], 1]]);
  assert.deepEqual(
    result.history.map((h) => [h.diagramId, h.stage, h.review?.verdict]),
    [
      ['overview-arch', 'generate', undefined],
      ['overview-arch', 'fix', 'ok'],
      ['t1-seq', 'generate', 'ok'],
    ]
  );
  assert.equal(result.history[0].withinLimits, true);
  assert.ok(result.history[0].issues.some((issue) => /:::changed/.test(issue)));
  assert.deepEqual(result.dropped, []);
  assert.deepEqual(rendered, ['architecture', 'architecture', 'sequence']);
  assert.equal(calls[1].systemPrompt, DIAGRAM_INTENT_PROMPT, 'the intent call follows the plan');
  assert.match(calls[1].content, /<plan>[\s\S]*"files":\["src\/cache\.ts"\]/);
  assert.match(calls[2].content, /<diagram_intent>[\s\S]*src\/cache\.ts/);
  assert.deepEqual(events, ['plan', 'start', 'result', 'start', 'result']);
  // A render that throws is a failed parse, fixed once, then dropped.
  const broken = await generateExplanationDiagrams(
    { title: 'Cache', description: '', hunks: [hunk], hunkIndex: 'hunk-0', plannerContext: 'PR', provider: 'codex', model: DEFAULT_CODEX_MODEL },
    {
      generate: (() => {
        const answers = [JSON.stringify(plan), JSON.stringify({ overview: intents.overview, sections: [] }), ARCH, ARCH, ARCH];
        return () => Promise.resolve(answers.shift() ?? accept);
      })(),
      renderDiagram: () => Promise.reject(new Error('Parse error on line 2')),
    }
  );
  assert.deepEqual(broken.dropped.map((d) => d.diagramId), ['overview-arch']);
  // Nothing else was shown, so the overview map got its one high-level fallback; it failed its checks too.
  assert.deepEqual(broken.history.map((h) => [h.stage, h.mermaidParsed]), [
    ['generate', false],
    ['fix', false],
    ['fallback', false],
  ]);
  assert.match(broken.dropped[0].reason, /^Failed its checks after one fix: .* A high-level map was not shown: it failed its checks/);
});

void test('fail closed: a candidate whose final attempt fails a free check is never shown', async () => {
  // An edge label over the limit (4 words before the condition), at the first draw, after the fix and after the one
  // shortening call: dropped.
  const long = JSON.stringify({
    title: 'Cache first',
    mermaid: 'flowchart LR\n  H[handleRequest]:::changed -->|"load: upsert on miss (flag)"| C[SnapshotCache]:::added',
  });
  let run = stub([long, long, long], [accept]);
  let outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.equal(outcome.diagram, undefined);
  assert.deepEqual(outcome.attempts.map((a) => [a.stage, a.withinLimits]), [
    ['generate', false],
    ['fix', false],
    ['shorten', false],
  ]);
  assert.ok(outcome.attempts.every((a) => !a.shown));

  // A repair over the limit is not shown: the reviewed candidate before it, which passed every check, is (marked shown).
  run = stub([ARCH, long], [JSON.stringify({ verdict: 'repair', findings: [{ severity: 'fix', text: 'Edges cross.' }] })]);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.deepEqual(outcome.attempts.map((a) => [a.stage, a.withinLimits, a.shown ?? false]), [
    ['generate', true, true],
    ['repair', false, false],
  ]);
  assert.doesNotMatch(outcome.diagram?.mermaid ?? '', /upsert on miss/);

  // A render that says it did not parse, with no issue text, is still a failed check: never shown, even if accepted.
  run = stub([ARCH, ARCH], [accept, accept]);
  outcome = await drawDiagram(
    place([]),
    intent('a'),
    deps(run.generate, { renderMermaid: () => Promise.resolve({ issues: [], images: [image], parsed: false }) })
  );
  assert.equal(outcome.status, 'dropped');
  assert.match(outcome.reason ?? '', /free checks/);
});

void test('the eval hook gives a planner reply without the required fields the app planner\'s one retry', async () => {
  const hunk = {
    id: 'hunk-0',
    filePath: 'src/cache.ts',
    fileStatus: 'modified',
    hunkHeader: '@@ -1,2 +1,5 @@',
    content: ' a\n+b\n+c\n+d\n e',
    language: 'typescript',
    additions: 3,
    deletions: 0,
  } as unknown as IndexedHunk;
  const plan = {
    summary: 's',
    riskLevel: 'low',
    storyArc: '',
    topics: [{ title: 'Cache', slideType: 'feature', importance: 'important', hunkIds: ['hunk-0'], dependsOn: [], order: 1, narrativeBrief: '' }],
  };
  const answers = [JSON.stringify({ summary: 's' }), JSON.stringify(plan), JSON.stringify({ overview: [], sections: [] })];
  const calls: GenerateOptions[] = [];
  const result = await generateExplanationDiagrams(
    { title: 'Cache', description: '', hunks: [hunk], hunkIndex: 'hunk-0', plannerContext: 'PR', provider: 'codex', model: DEFAULT_CODEX_MODEL },
    {
      generate: (options) => (calls.push(options), Promise.resolve(answers.shift() ?? accept)),
      renderDiagram: () => Promise.resolve({ images: [image] }),
    }
  );
  assert.equal(result.plan.topics.length, 1);
  assert.match(calls[1].content, /missing required fields/);
  assert.equal(calls.length, 3, 'the plan, its one retry, then the intent call');
});

// ── Rescue: one smaller fallback after a repair that stays wrong (C), and the overview map (D) ─────────────────────

const SMALL_SEQ = JSON.stringify({
  title: 'Enqueue only (new)',
  mermaid: 'sequenceDiagram\n  A->>B: enqueue(job)\n  B-->>A: accepted',
});
const findings = (...items: ['wrong' | 'fix', string][]) =>
  JSON.stringify({ verdict: 'repair', findings: items.map(([severity, text]) => ({ severity, text })) });
const ORDER = 'The reply is drawn after the store step, but enqueue returns at once; draw the reply right after enqueue and the store as a later step.';

void test('a diagram still wrong after its repair gets one smaller fallback, shown when it passes', async () => {
  const run = stub([SEQ, SEQ, SMALL_SEQ], [findings(['wrong', ORDER]), findings(['wrong', ORDER]), accept]);
  const outcome = await drawDiagram(place([]), intent('s', 'sequence'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.equal(outcome.fallback, true);
  assert.equal(outcome.reason, undefined);
  assert.match(outcome.diagram?.mermaid ?? '', /enqueue\(job\)/, 'the fallback is what is shown');
  assert.deepEqual(outcome.attempts.map((a) => [a.stage, a.review?.verdict, a.shown ?? false]), [
    ['generate', 'fix', false],
    ['repair', 'fix', false],
    ['fallback', 'ok', true],
  ]);
  // The repair quotes an order finding verbatim as a restructuring instruction.
  assert.match(run.calls[2].content, /order of events/i);
  assert.ok(run.calls[2].content.includes(`\n> ${ORDER}`), 'the order finding is quoted verbatim');
  // The fallback asks for a smaller diagram without the disputed part, from the repaired one.
  const fallback = run.calls[4];
  assert.equal(fallback.systemPrompt, SEQUENCE_DIAGRAM_PROMPT);
  assert.match(fallback.content, /<previous_diagram>[\s\S]*SMALLER/);
  assert.ok(fallback.content.includes(`- ${ORDER}`));
  assert.doesNotMatch(fallback.content, /HIGH-LEVEL/, 'a section diagram is not turned into a map');
  // A fresh review of the fallback, not a re-check of the repair's findings.
  assert.doesNotMatch(run.calls[5].content, /previous_findings/);
  assert.equal(outcome.calls, 6);
});

void test('a fallback that fails its checks or its review is dropped, and there is never a second one', async () => {
  // The review finds it still wrong: dropped, with the first reason and why the fallback failed.
  let run = stub([SEQ, SEQ, SMALL_SEQ], [findings(['wrong', ORDER]), findings(['wrong', ORDER]), findings(['wrong', 'It invents a call.'])]);
  let outcome = await drawDiagram(place([]), intent('s', 'sequence'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.equal(outcome.diagram, undefined);
  assert.match(outcome.reason ?? '', /^Still wrong after one repair: /);
  assert.ok(outcome.reason?.includes(ORDER), 'the first reason is kept');
  assert.match(outcome.reason ?? '', /fallback[\s\S]*It invents a call\./);
  assert.equal(outcome.calls, 6, 'one fallback and one review, then stop');
  assert.equal(outcome.attempts.filter((a) => a.stage === 'fallback').length, 1);
  // It fails a free check: no fix and no review for it.
  run = stub([SEQ, SEQ, SMALL_SEQ], [findings(['wrong', ORDER]), findings(['wrong', ORDER])]);
  let renders = 0;
  outcome = await drawDiagram(
    place([]),
    intent('s', 'sequence'),
    deps(run.generate, {
      renderMermaid: () => Promise.resolve(++renders === 3 ? { issues: ['Parse error on line 2'], images: [] } : { issues: [], images: [image] }),
    })
  );
  assert.equal(outcome.status, 'dropped');
  assert.match(outcome.reason ?? '', /A smaller fallback was not shown: it failed its checks: .*Parse error/);
  assert.equal(outcome.calls, 5);
  // The reviewer rejects it outright.
  run = stub([SEQ, SEQ, SMALL_SEQ], [findings(['wrong', ORDER]), findings(['wrong', ORDER]), omit]);
  outcome = await drawDiagram(place([]), intent('s', 'sequence'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.match(outcome.reason ?? '', /was not shown: the reviewer rejected it/);
  // A repair that failed its checks, on a diagram that was wrong, also gets the fallback (from the reviewed diagram).
  run = stub([SEQ, 'not json', 'still not json', SMALL_SEQ], [findings(['wrong', ORDER]), accept]);
  outcome = await drawDiagram(place([]), intent('s', 'sequence'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.deepEqual(outcome.attempts.map((a) => a.stage), ['generate', 'repair', 'format', 'fallback']);
  // Worst case: the fallback adds one drawing, one format retry, one review and one review-format retry.
  run = stub([SEQ, SEQ, 'not json', 'still not json'], [findings(['wrong', ORDER]), findings(['wrong', ORDER])]);
  outcome = await drawDiagram(place([]), intent('s', 'sequence'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.equal(outcome.calls, 6);
  run = stub([SEQ, SEQ, SMALL_SEQ], [findings(['wrong', ORDER]), findings(['wrong', ORDER]), 'nope', 'nope']);
  outcome = await drawDiagram(place([]), intent('s', 'sequence'), deps(run.generate));
  assert.equal(outcome.status, 'dropped', 'an unavailable review of the fallback keeps the drop, not a skip');
  assert.match(outcome.reason ?? '', /its review was unavailable/);
  assert.equal(outcome.calls, 7);
});

void test('no fallback at a usage pause; a pause during it skips the diagram; the grace keeps it dropped', async () => {
  let run = stub([SEQ, SEQ], [findings(['wrong', ORDER]), findings(['wrong', ORDER])]);
  let outcome = await drawDiagram(place([]), intent('s', 'sequence'), deps(run.generate, { paused: () => true }));
  assert.equal(outcome.status, 'dropped');
  assert.equal(outcome.fallback, undefined);
  assert.match(outcome.reason ?? '', /^Still wrong after one repair: /);
  assert.doesNotMatch(outcome.reason ?? '', /fallback/);
  assert.equal(outcome.calls, 4);
  // A usage limit hit by the fallback call is a pause: the diagram is skipped, so it stays drawable.
  let paused = false;
  run = stub([SEQ, SEQ], [findings(['wrong', ORDER]), findings(['wrong', ORDER])]);
  const limited = (options: GenerateOptions) =>
    options.content.includes('SMALLER') ? Promise.reject(new Error('You hit your usage limit')) : run.generate(options);
  const [result] = await drawDiagrams([place([intent('s', 'sequence')])], {
    ...deps(limited),
    paused: () => paused,
    pauseFrom: (error) => (paused = /usage limit/.test(String(error))),
  });
  assert.equal(result.status, 'skipped');
  // The grace ran out during the fallback: still dropped for its first reason, not lost.
  const stop = new AbortController();
  run = stub([SEQ, SEQ], [findings(['wrong', ORDER]), findings(['wrong', ORDER])]);
  const late = (options: GenerateOptions) => {
    if (options.content.includes('SMALLER')) {
      stop.abort();
      options.signal?.throwIfAborted();
    }
    return run.generate(options);
  };
  outcome = await drawDiagram(place([]), intent('s', 'sequence'), deps(late, { stop: stop.signal }));
  assert.equal(outcome.status, 'dropped');
  assert.match(outcome.reason ?? '', /^Still wrong after one repair: .* was not shown: the time for diagrams ran out/);
});

void test('clarity findings never drop a diagram: a self-call, a missing participant, a misplaced loop note', async () => {
  // As the reviewer now grades them (lib/illustration-review.ts): all "fix", so the repaired diagram is shown.
  const clarity = findings(
    ['fix', 'The read through Scheduler.status() is drawn as a self-call on Worker; add Scheduler as a participant.'],
    ['fix', 'The loop note after the loop does not say which wake reason ends each poll.']
  );
  let run = stub([SEQ, SEQ], [clarity, findings(['fix', 'Scheduler is still drawn as a self-call.'])]);
  let outcome = await drawDiagram(place([]), intent('s', 'sequence'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.equal(outcome.fallback, undefined);
  assert.equal(outcome.calls, 4);
  assert.deepEqual(outcome.attempts.map((a) => [a.stage, a.shown ?? false]), [
    ['generate', false],
    ['repair', true],
  ]);
  // The repair carries no order instruction for clarity findings.
  assert.doesNotMatch(run.calls[2].content, /order of events/i);
  // The critic's definitions: "wrong" only for what the code contradicts; the rest is "fix".
  const severity = (name: string) => DIAGRAM_CRITIC_PROMPT.split('\n').find((line) => line.startsWith(`- "${name}":`)) ?? '';
  assert.match(severity('wrong'), /contradicts/);
  assert.match(severity('fix'), /self-call/);
  assert.match(severity('fix'), /missing participant/);
  // An omission that makes the picture false (a part looks unreachable) is "wrong"; plain incompleteness is "fix".
  assert.match(severity('wrong'), /omission/);
  assert.match(severity('wrong'), /unreachable/);
  // So a reviewed diagram missing an edge the question depends on is not shown when its repair fails its checks.
  const missing = findings(['wrong', 'InvoiceBuilder looks unreachable: the edge from ClosePeriodJob (build) is missing.']);
  run = stub([ARCH, 'not json', 'still not json', 'not json', 'still not json'], [missing]);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.equal(outcome.diagram, undefined);
  assert.ok(outcome.attempts.every((a) => !a.shown), 'the reviewed diagram without the edge is never shown');
  assert.match(outcome.reason ?? '', /unreachable/);
  // A repair whose answer fails its checks keeps a fix-only reviewed diagram, with no fallback.
  run = stub([SEQ, 'not json', 'still not json'], [clarity]);
  outcome = await drawDiagram(place([]), intent('s', 'sequence'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.equal(outcome.fallback, undefined);
});

void test('when nothing else is shown, a dropped overview map gets one high-level map; otherwise it stays dropped', async () => {
  const wide = 'Too wide to read beside the code (1900px).';
  const overview = intent('overview-arch');
  const section = intent('t1-seq', 'sequence');
  const MAP = JSON.stringify({ title: 'Map', mermaid: 'flowchart TB\n  W[worker module]:::changed --> S[scheduler module]:::context' });
  /** The overview's full map is too wide twice; the section gets `sectionReview`; the high-level map renders. */
  const scenario = (sectionReview: string) => {
    const calls: GenerateOptions[] = [];
    const generate = (options: GenerateOptions) => {
      calls.push(options);
      if (options.systemPrompt === DIAGRAM_CRITIC_PROMPT)
        return Promise.resolve(options.content.includes('"kind":"sequence"') ? sectionReview : accept);
      if (options.content.includes('HIGH-LEVEL')) return Promise.resolve(MAP);
      return Promise.resolve(options.systemPrompt === SEQUENCE_DIAGRAM_PROMPT ? SEQ : ARCH);
    };
    const renderMermaid = (source: string) =>
      Promise.resolve(source.startsWith('flowchart LR') ? { issues: [wide], images: [] } : { issues: [], images: [image] });
    return { calls, deps: deps(generate, { renderMermaid, concurrency: 2 }) };
  };
  let s = scenario(omit);
  const streamed: string[] = [];
  const started: string[] = [];
  let outcomes = await drawDiagrams([place([overview], { placeId: 'overview' }), place([section])], {
    ...s.deps,
    onStart: (_placeId, i) => started.push(i.id),
    onResult: (result) => streamed.push(`${result.intent.id}:${result.status}`),
  });
  assert.deepEqual(outcomes.map((o) => o.status), ['ready', 'dropped']);
  // The drop is reported at once (so it is saved); the rescue starts it again and its result replaces the drop.
  assert.deepEqual(streamed.filter((line) => line.startsWith('overview-arch')), ['overview-arch:dropped', 'overview-arch:ready']);
  assert.equal(streamed.at(-1), 'overview-arch:ready');
  assert.equal(started.filter((id) => id === 'overview-arch').length, 2);
  assert.equal(outcomes[0].fallback, true);
  assert.equal(outcomes[0].failedChecks, undefined, 'a shown map is not marked as failed');
  assert.equal(outcomes[0].held, undefined);
  assert.match(outcomes[0].diagram?.mermaid ?? '', /^flowchart TB/);
  assert.deepEqual(outcomes[0].attempts.map((a) => [a.stage, a.shown ?? false]), [
    ['generate', false],
    ['fix', false],
    ['fallback', true],
  ]);
  const ask = s.calls.find((c) => c.content.includes('HIGH-LEVEL'));
  assert.match(ask?.content ?? '', /HIGH-LEVEL/);
  assert.match(ask?.content ?? '', /not functions/);
  assert.match(ask?.content ?? '', /4 to 6 nodes/);
  assert.ok(ask?.content.includes(wide), 'the map is told why the full one failed');
  assert.equal(outcomes[0].calls, 4, 'two drawings, the map and its review');

  // A section diagram was shown: the overview stays dropped, with no extra call.
  s = scenario(accept);
  outcomes = await drawDiagrams([place([overview], { placeId: 'overview' }), place([section])], s.deps);
  assert.deepEqual(outcomes.map((o) => o.status), ['dropped', 'ready']);
  assert.equal(outcomes[0].calls, 2);
  assert.equal(s.calls.filter((c) => c.content.includes('HIGH-LEVEL')).length, 0);
  // So does one kept from an earlier attempt.
  s = scenario(omit);
  outcomes = await drawDiagrams([place([overview], { placeId: 'overview' }), place([section])], { ...s.deps, shownBefore: true });
  assert.equal(outcomes[0].status, 'dropped');
  assert.equal(outcomes[0].calls, 2);
  // A section architecture diagram is never turned into a map.
  s = scenario(omit);
  outcomes = await drawDiagrams([place([intent('t1-arch')])], s.deps);
  assert.equal(outcomes[0].status, 'dropped');
  assert.equal(s.calls.length, 2);
  // Only a drop from failed checks or rendering is rescued: a reviewer's omit is not.
  const omitted = stub([ARCH, SEQ], [omit, omit]);
  outcomes = await drawDiagrams([place([overview], { placeId: 'overview' }), place([section])], deps(omitted.generate, { concurrency: 1 }));
  assert.deepEqual(outcomes.map((o) => o.status), ['dropped', 'dropped']);
  assert.equal(outcomes[0].failedChecks, undefined);
  assert.equal(omitted.calls.length, 4, 'no high-level map after an omit');
  // A usage pause during the rescue leaves the map not drawn, so it keeps a Draw button.
  s = scenario(omit);
  let paused = false;
  const pausing = (options: GenerateOptions) =>
    options.content.includes('HIGH-LEVEL') ? Promise.reject(new Error('You hit your usage limit')) : s.deps.generate(options);
  const last: string[] = [];
  outcomes = await drawDiagrams([place([overview], { placeId: 'overview' }), place([section])], {
    ...s.deps,
    generate: pausing,
    paused: () => paused,
    pauseFrom: (error) => (paused = /usage limit/.test(String(error))),
    onResult: (result) => last.push(`${result.intent.id}:${result.status}`),
  });
  assert.equal(outcomes[0].status, 'skipped');
  assert.match(outcomes[0].reason ?? '', /usage limit/);
  assert.equal(last.at(-1), 'overview-arch:skipped');
  assert.equal(outcomes[0].calls, 2, 'the drawings it used are kept');
  assert.equal(outcomes[0].attempts.length, 2);
  // Paused after the drop but before the rescue starts: not drawn, reported, its calls and attempts kept.
  s = scenario(omit);
  const held: (string | boolean | undefined)[][] = [];
  let sectionDone = false;
  outcomes = await drawDiagrams([place([overview], { placeId: 'overview' }), place([section])], {
    ...s.deps,
    concurrency: 1,
    paused: () => sectionDone,
    onResult: (result) => {
      held.push([result.intent.id, result.status, result.held]);
      if (result.intent.id === 't1-seq') sectionDone = true;
    },
  });
  assert.deepEqual(held, [
    ['overview-arch', 'dropped', true],
    ['t1-seq', 'dropped', undefined],
    ['overview-arch', 'skipped', undefined],
  ]);
  assert.equal(outcomes[0].reason, 'The provider is paused at its usage limit.');
  assert.equal(outcomes[0].calls, 2);
  assert.deepEqual(outcomes[0].attempts.map((a) => a.stage), ['generate', 'fix']);
  assert.equal(outcomes[0].failedChecks, undefined);
  assert.equal(s.calls.filter((c) => c.content.includes('HIGH-LEVEL')).length, 0);
  // Something else was shown: the held drop is settled as it was, once.
  s = scenario(accept);
  const settled: string[] = [];
  outcomes = await drawDiagrams([place([overview], { placeId: 'overview' }), place([section])], {
    ...s.deps,
    onResult: (result) => settled.push(`${result.intent.id}:${result.status}:${result.held ?? false}`),
  });
  assert.deepEqual(settled.filter((line) => line.startsWith('overview-arch')), ['overview-arch:dropped:true', 'overview-arch:dropped:false']);
});

void test('only a sequence repair quotes order findings, and only for findings about the order of events', () => {
  const diagram = { id: 'd', kind: 'sequence', title: 'T', status: 'ready', mermaid: 'sequenceDiagram\n  A->>B: x' } as ExplanationDiagram;
  const order = { severity: 'wrong' as const, text: 'The store step is drawn after the reply, but the code stores first.' };
  assert.match(repairRequest('base', diagram, [order], 'sequence'), /order of events/i);
  assert.doesNotMatch(repairRequest('base', diagram, [order], 'architecture'), /order of events/i, 'not for architecture');
  // Common words alone are not an order finding.
  const plain = { severity: 'wrong' as const, text: 'The reply label names the wrong value; it returns the count before tax.' };
  assert.doesNotMatch(repairRequest('base', diagram, [plain], 'sequence'), /order of events/i);
  assert.doesNotMatch(repairRequest('base', diagram, [{ ...order, severity: 'fix' }], 'sequence'), /order of events/i, 'not for a fix');
  for (const text of [
    'The release is called before the save, but the code saves first.',
    'The ack is returned after the write; the code returns it first.',
    'The event is emitted before the row is stored.',
    'The row is written after the reply in the diagram.',
    'The callback fires before the timer is set.',
    'The store occurs after the release here.',
  ])
    assert.match(repairRequest('base', diagram, [{ severity: 'wrong', text }], 'sequence'), /order of events/i, text);
});

const long = (n: number, letter = 'x') => letter.repeat(n);
const wordsOf = (n: number, word: string) => Array.from({ length: n }, () => word).join(' ');

void test('the length classifier knows every length issue the free checks report, and nothing else', () => {
  const name = long(MERMAID_LIMITS.labelLine + 4, 'n');
  const cases: { issues: string[]; expect: RegExp }[] = [
    { issues: lintMermaid(`flowchart LR\n  A[${name}]:::changed --> B[b]`, 'architecture').issues, expect: /^Node label line too long/ },
    { issues: lintMermaid(`flowchart LR\n  A["${name}<br/>${name}"]:::changed --> B[b]`, 'architecture').issues, expect: /^Node label too long/ },
    // Each edge-label limit says which one failed, and where.
    {
      issues: lintMermaid(`flowchart LR\n  A[a]:::changed -->|${wordsOf(MERMAID_LIMITS.edgeWords + 1, 'reads')}| B[b]`, 'architecture').issues,
      expect: new RegExp(`^Edge label .* \\(A → B\\) has ${MERMAID_LIMITS.edgeWords + 1} words`),
    },
    {
      issues: lintMermaid(`flowchart LR\n  A[a]:::changed -->|${long(MERMAID_LIMITS.edgeChars + 1, 'r')}| B[b]`, 'architecture').issues,
      expect: new RegExp(`^Edge label .* has ${MERMAID_LIMITS.edgeChars + 1} characters`),
    },
    {
      issues: lintMermaid(`flowchart LR\n  A[a]:::changed -->|reads (${long(MERMAID_LIMITS.edgeCondition + 1, 'c')})| B[b]`, 'architecture').issues,
      expect: new RegExp(`^Edge label .* has a condition of ${MERMAID_LIMITS.edgeCondition + 1} characters`),
    },
    { issues: lintMermaid(`sequenceDiagram\n  participant A as ${name}\n  A->>B: go`, 'sequence').issues, expect: /^Participant label too long/ },
    { issues: lintMermaid(`sequenceDiagram\n  A->>B: ${long(MERMAID_LIMITS.message + 1)}`, 'sequence').issues, expect: /^Message text too long/ },
    { issues: lintMermaid(`sequenceDiagram\n  A->>B: go\n  Note over A: ${long(MERMAID_LIMITS.note + 1)}`, 'sequence').issues, expect: /^Note too long: over A / },
    { issues: lintDecision(`flowchart TD\n  C1{${name}?} -->|yes| R1[no]`).issues, expect: /^Node label line too long/ },
    { issues: lintDecision(`flowchart TD\n  C1{${wordsOf(DECISION_LIMITS.conditionWords + 2, 'w')}?} -->|yes| R1[no]`).issues, expect: /^Condition/ },
    {
      issues: lintState(`stateDiagram-v2\n  [*] --> A\n  A --> B : ${wordsOf(STATE_LIMITS.triggerWords + 2, 'go')}`).issues,
      expect: new RegExp(`^Trigger .* longer than ${STATE_LIMITS.triggerWords} words`),
    },
    {
      issues: lintState(`stateDiagram-v2\n  [*] --> A\n  A --> B : go [${long(STATE_LIMITS.triggerChars, 'g')}]`).issues,
      expect: new RegExp(`^Trigger .* longer than ${STATE_LIMITS.triggerChars} characters`),
    },
    { issues: lintClass(`classDiagram\n  class A {\n    +${long(CLASS_LIMITS.member + 1, 'm')}()\n  }\n  A --> B`).issues, expect: /^Member .* too long/ },
    { issues: lintClass(`classDiagram\n  A --> B : ${wordsOf(CLASS_LIMITS.relationWords + 2, 'uses')}`).issues, expect: /^Relation label/ },
  ];
  for (const { issues, expect } of cases) {
    const found = issues.filter((issue) => expect.test(issue));
    assert.ok(found.length, `the check reports ${String(expect)}: ${issues.join(' | ')}`);
    assert.ok(found.every(isLengthIssue), `${found.join(' | ')} is a length issue`);
  }
  for (const issue of [
    'Too many nodes (12, limit 10). Keep the smallest connected slice.',
    `Source too long (7000 characters, limit ${MERMAID_LIMITS.source}).`,
    'Mark the changed, added or removed nodes with :::changed, :::added or :::removed.',
    'Member "+x()" of A is not in the code you were given.',
    'Check C1 ("x?") has no link: add one to the line of the code that makes this check.',
    'Mermaid could not parse or render it: Parse error on line 2',
    'The answer was not valid JSON. Return only the JSON object.',
    // A state is named as the code names it: shortening can't help.
    ...lintState(`stateDiagram-v2\n  [*] --> ${name}\n  ${name} --> B : go`).issues.filter((issue) => /^State name too long/.test(issue)),
  ])
    assert.equal(isLengthIssue(issue), false, issue);
  assert.equal(onlyLengthIssues([]), false);
  assert.equal(onlyLengthIssues(['Node label too long: "x…".', 'Node label line too long: "x".']), true);
  assert.equal(onlyLengthIssues(['Node label too long: "x…".', 'Too many nodes (12, limit 10).']), false);
});

void test('only labels still too long after the fix get one shortening call; anything else drops as before', async () => {
  const unmarked = JSON.stringify({ title: 'x', mermaid: 'flowchart LR\n  A[One] --> B[Two]' });
  const label = long(MERMAID_LIMITS.labelLine + 4, 'n');
  const tooLong = JSON.stringify({ title: 'Cache first', mermaid: `flowchart LR\n  H[handleRequest]:::changed --> C[${label}]:::added` });
  // Length only after the fix: one shortening call, then the usual review.
  let run = stub([unmarked, tooLong, ARCH], [accept]);
  let outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'ready');
  assert.equal(outcome.shortened, true);
  assert.equal(outcome.calls, 4);
  assert.deepEqual(outcome.attempts.map((a) => a.stage), ['generate', 'fix', 'shorten']);
  const shorten = run.calls[2].content;
  assert.match(shorten, /<previous_diagram>/);
  assert.ok(shorten.includes(label), 'it quotes the label to shorten');
  assert.match(shorten, /\bC "n+"/, 'and names its node');
  assert.ok(shorten.includes(diagramLabelLimits('architecture')), 'it restates the limits');
  // Mixed issues: dropped after the fix, with no extra call.
  const mixed = JSON.stringify({ title: 'x', mermaid: `flowchart LR\n  A[${label}] --> B[Two]` });
  run = stub([unmarked, mixed], []);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.equal(outcome.calls, 2);
  assert.equal(outcome.shortened, undefined);
  assert.equal(outcome.failedChecks, true);
  assert.deepEqual(outcome.attempts.map((a) => a.stage), ['generate', 'fix']);
  assert.ok(outcome.reason?.includes(label.slice(0, 30)), 'the reason names the long label');
  // Still too long after shortening: dropped.
  run = stub([unmarked, tooLong, tooLong], []);
  outcome = await drawDiagram(place([]), intent('a'), deps(run.generate));
  assert.equal(outcome.status, 'dropped');
  assert.equal(outcome.shortened, true);
  assert.equal(outcome.calls, 3);
  assert.equal(outcome.failedChecks, true);
  assert.deepEqual(outcome.attempts.map((a) => a.stage), ['generate', 'fix', 'shorten']);
  assert.ok(outcome.reason?.includes(label.slice(0, 30)), 'the reason names the label still too long');
});

void test("every Mermaid prompt states its label limits from the checks' constants", () => {
  const prompts: [MermaidDiagramKind, string, number[]][] = [
    ['architecture', ARCHITECTURE_DIAGRAM_PROMPT, [MERMAID_LIMITS.edgeWords, MERMAID_LIMITS.edgeChars, MERMAID_LIMITS.edgeCondition]],
    ['sequence', SEQUENCE_DIAGRAM_PROMPT, [MERMAID_LIMITS.message, MERMAID_LIMITS.note]],
    ['decision', DECISION_DIAGRAM_PROMPT, [DECISION_LIMITS.conditionWords]],
    ['state', STATE_DIAGRAM_PROMPT, [STATE_LIMITS.triggerWords, STATE_LIMITS.triggerChars]],
    ['class', CLASS_DIAGRAM_PROMPT, [CLASS_LIMITS.member, CLASS_LIMITS.relationWords]],
  ];
  for (const [kind, prompt, own] of prompts) {
    const limits = diagramLabelLimits(kind);
    assert.ok(prompt.includes(limits), `the ${kind} prompt carries its label limits`);
    for (const value of own) assert.match(limits, new RegExp(`(?<!\\d)${value}(?!\\d)`), `the ${kind} limits state ${value}`);
  }
});

void test('each kind\'s limits block states only what its checks enforce', () => {
  const states = (text: string, value: number) => new RegExp(`(?<!\\d)${value}(?!\\d)`).test(text);
  const { labelLine, label } = MERMAID_LIMITS;
  // Flowcharts check every node label's lines and its whole length, and allow <br/> breaks.
  for (const kind of ['architecture', 'decision'] as const) {
    const limits = diagramLabelLimits(kind);
    assert.ok(states(limits, labelLine) && states(limits, label), kind);
    assert.match(limits, /<br\/>/, kind);
  }
  // A sequence checks each line of a participant label, not its whole length.
  const sequence = diagramLabelLimits('sequence');
  assert.ok(states(sequence, labelLine));
  assert.ok(!states(sequence, label), 'no whole-label limit for a sequence');
  // A state name is checked whole against the line limit, and is the code's name: no <br/> advice.
  const state = diagramLabelLimits('state');
  assert.ok(states(state, labelLine));
  assert.doesNotMatch(state, /<br\/>/);
  // Type names have no length check: the class block states no name limit and no <br/> advice.
  const klass = diagramLabelLimits('class');
  assert.ok(!states(klass, labelLine) && !states(klass, label), 'no name limit for a class diagram');
  assert.doesNotMatch(klass, /<br\/>/);
  // A <br/> break helps only a per-line limit: the shortening call suggests it only when a line is too long.
  const breakTip = /can break with <br\/>/;
  assert.match(diagramLabelLimits('architecture'), breakTip);
  assert.doesNotMatch(diagramLabelLimits('architecture', { lineBreaks: false }), breakTip);
  assert.doesNotMatch(shortenNote(['Node label too long: C "x…".'], 'architecture'), breakTip);
  assert.doesNotMatch(shortenNote(['Message text too long: A → B "x…".'], 'sequence'), breakTip);
  assert.match(shortenNote(['Node label line too long: C "x".'], 'decision'), breakTip);
  assert.match(shortenNote(['Participant label too long: A "x".'], 'sequence'), breakTip);
});

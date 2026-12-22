import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  capDiagramIntents,
  diagramFormat,
  diagramTextAlternative,
  diagramsChatText,
  normalizeDiagramIntent,
  normalizeDiagramIntents,
  normalizeDiagramsMode,
  normalizeExplanationDiagrams,
  readExplanationDiagrams,
  applyDiagramOutcome,
  drawableIntents,
  plannedIntent,
  withoutDrawContext,
  draftDiagram,
  connectorCount,
  type DiagramIntent,
} from '../lib/explanation-diagrams';
import type { ReviewGuide } from '../lib/types';
import { EXPLORATION_CHANGE_LABEL, normalizeDiagramExploration } from '../lib/diagram-exploration';
import { DIAGRAM_TOKENS, TOKEN_VARIABLES } from '../lib/diagram-theme';
import { normalizeSvgIllustration } from '../lib/svg-illustration';
import { normalizeExplanationPreferences } from '../lib/explanation-options';
import { planReview } from '../lib/agent';
import { extractDiagramIntents } from '../lib/diagram-intents';
import { DIAGRAM_INTENT_PROMPT } from '../lib/diagram-prompts/intents';
import { buildTopicContext } from '../lib/context-builder';
import { DEFAULT_CODEX_MODEL } from '../lib/models';
import type { GenerateOptions } from '../lib/provider';

const intent = (kind: string, extra: Record<string, unknown> = {}) => ({
  id: `${kind}-1`,
  kind,
  title: `${kind} view`,
  question: `What does the ${kind} show?`,
  takeaway: 'The cache is read before the network.',
  focus: ['SnapshotCache', 'fetchSnapshot'],
  evidence: [{ filePath: 'src/cache.ts', startLine: 12 }],
  ...extra,
});

const svg = normalizeSvgIllustration({
  version: 1,
  title: 'Queue at capacity',
  takeaway: 'The fourth job waits.',
  assumptions: 'Illustrative values.',
  plan: { question: 'When does a job wait?', visualApproach: 'Slots', whyThisForm: 'Capacity', encodings: 'Boxes are slots', motion: '' },
  scenarios: [
    {
      id: 'full',
      title: 'Full queue',
      input: 'Three running',
      frames: [{ title: 'Full', caption: 'All three slots are busy.', svg: '<svg viewBox="0 0 560 320"></svg>' }],
    },
  ],
});

if (!svg) throw new Error('The illustration fixture must normalize');
const svgFixture = svg;

void test('an intent needs a kind, a question and a takeaway; an illustration needs a need', () => {
  assert.equal(normalizeDiagramIntent(intent('sequence'), 'x')?.kind, 'sequence');
  assert.equal(normalizeDiagramIntent(intent('pie'), 'x'), null);
  assert.equal(normalizeDiagramIntent(intent('sequence', { question: '' }), 'x'), null);
  assert.equal(normalizeDiagramIntent(intent('illustration'), 'x'), null, 'SVG has to earn its place');
  const drawn = normalizeDiagramIntent(intent('illustration', { needs: ['proportion', 'sparkle'] }), 'x');
  assert.deepEqual(drawn?.needs, ['proportion']);
  const long = normalizeDiagramIntent(intent('architecture', { focus: Array.from({ length: 12 }, (_, i) => `C${i}`), id: 'Over View!' }), 'x');
  assert.equal(long?.focus.length, 8);
  assert.equal(long.id, 'over-view');
  assert.equal(normalizeDiagramIntent(intent('architecture', { title: '' }), 'x')?.title, 'What does the architecture show');
  assert.deepEqual(
    normalizeDiagramIntent(intent('sequence', { evidence: [{ filePath: 'a.ts', startLine: 0 }, { filePath: 'a.ts', startLine: 3 }, 'x'] }), 'x')
      ?.evidence,
    [{ filePath: 'a.ts', startLine: 3 }]
  );
});

void test('a place keeps one intent per kind, two at most, architecture first', () => {
  const kept = normalizeDiagramIntents(
    [intent('sequence'), intent('sequence', { id: 'again' }), intent('illustration', { needs: ['motion'] }), intent('architecture')],
    't1'
  );
  assert.deepEqual(
    kept.map((i) => i.kind),
    ['architecture', 'sequence']
  );
  assert.deepEqual(normalizeDiagramIntents('none', 't1'), []);
});

void test('the explanation keeps about six diagrams, unique ids, and one component map', () => {
  const arch = (focus: string[], id = 'arch') => normalizeDiagramIntent(intent('architecture', { focus, id }), 'x') as DiagramIntent;
  const seq = (id: string) => normalizeDiagramIntent(intent('sequence', { id }), 'x') as DiagramIntent;
  const places = capDiagramIntents([
    { name: 'overview', diagrams: [arch(['A', 'B', 'C', 'D'])] },
    { name: 't1', diagrams: [arch(['A', 'B', 'C', 'D']), seq('seq')] },
    { name: 't2', diagrams: [arch(['E', 'F']), seq('seq')] },
    { name: 't3', diagrams: [seq('s3'), seq('s4')] },
    { name: 't4', diagrams: [seq('s5'), seq('s6')] },
  ]);
  assert.deepEqual(
    places.map((p) => p.diagrams.length),
    [1, 1, 2, 2, 0],
    'the repeated map goes, and the cap stops at six'
  );
  const ids = places.flatMap((p) => p.diagrams.map((d) => d.id));
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(places.reduce((n, p) => n + p.diagrams.length, 0), 6);
});

void test('the format follows the kind; an interactive architecture is an explorable SVG map', () => {
  assert.equal(diagramFormat({ kind: 'sequence' }), 'mermaid');
  assert.equal(diagramFormat({ kind: 'architecture' }), 'mermaid');
  assert.equal(diagramFormat({ kind: 'architecture', needs: ['interactive'] }), 'svg');
  assert.equal(diagramFormat({ kind: 'illustration', needs: ['motion'] }), 'svg');
});

void test('old mermaidDiagram and svgIllustration map into one diagram on read', () => {
  const sequence = readExplanationDiagrams({ id: 'slide-1', title: 'Fetch', mermaidDiagram: 'sequenceDiagram\n A->>B: hi' });
  assert.equal(sequence.length, 1);
  assert.equal(sequence[0].kind, 'sequence');
  assert.equal(sequence[0].legacy, true);
  assert.equal(readExplanationDiagrams({ mermaidDiagram: 'flowchart LR\n A --> B' })[0].kind, 'architecture');
  const illustration = readExplanationDiagrams({ id: 'slide-2', svgIllustration: svg, mermaidDiagram: 'flowchart LR\n A-->B' });
  assert.equal(illustration.length, 1, 'one diagram, the illustration first');
  assert.equal(illustration[0].kind, 'illustration');
  assert.equal(illustration[0].takeaway, 'The fourth job waits.');
  // New diagrams win, and failed ones are not shown.
  assert.deepEqual(
    readExplanationDiagrams({
      mermaidDiagram: 'flowchart LR\n A-->B',
      diagrams: [
        { id: 'a', kind: 'architecture', title: 'Map', question: 'q', takeaway: 't', mermaid: 'flowchart LR\n A-->B', status: 'ready' },
        { id: 'b', kind: 'sequence', title: 'Flow', question: 'q', takeaway: 't', status: 'failed' },
      ],
    }).map((d) => d.id),
    ['a']
  );
  assert.deepEqual(readExplanationDiagrams({}), []);
  assert.deepEqual(normalizeExplanationDiagrams([null, { kind: 'architecture' }, { id: 'x', kind: 'illustration', title: 'T', svgIllustration: {} }]), []);
});

void test('the text alternative has the title, takeaway and an outline', () => {
  const text = diagramTextAlternative({
    id: 'a',
    kind: 'architecture',
    title: 'Diagram pipeline',
    question: 'q',
    takeaway: 'Diagrams are drawn beside the writers',
    mermaid: 'flowchart LR\n  W[writeSections]:::changed --> D[drawDiagrams]:::added',
    status: 'ready',
  });
  assert.match(text, /^Diagram pipeline\. Diagrams are drawn beside the writers\./);
  assert.match(text, /drawDiagrams \(added\)/);
  assert.match(text, /writeSections → drawDiagrams/);
  const frames = diagramTextAlternative({ id: 'b', kind: 'illustration', title: 'Queue', question: '', takeaway: 'Waits', svgIllustration: svgFixture, status: 'ready' });
  assert.match(frames, /Full: All three slots are busy\./);
  assert.match(diagramsChatText([{ id: 'b', kind: 'illustration', title: 'Queue', question: '', takeaway: 'Waits', svgIllustration: svgFixture, status: 'ready' }]), /\[illustration\] Queue/);
  assert.equal(diagramsChatText([]), '');
});

void test('the Diagrams setting defaults to Automatic and is remembered with the explanation preferences', () => {
  assert.equal(normalizeDiagramsMode(undefined), 'automatic');
  assert.equal(normalizeDiagramsMode('off'), 'off');
  assert.equal(normalizeDiagramsMode('sometimes'), 'automatic');
  assert.equal(normalizeExplanationPreferences({}).diagrams, undefined, 'Automatic is not written');
  assert.equal(normalizeExplanationPreferences({ diagrams: 'on-request' }).diagrams, 'on-request');
  assert.equal(normalizeExplanationPreferences({ diagrams: 'automatic' }).diagrams, undefined);
});

void test('the diagram theme mirrors the workbench tokens in src/tokens.css', () => {
  const css = readFileSync('src/tokens.css', 'utf8');
  const block = (selector: string) => {
    const start = css.lastIndexOf(`${selector} {`);
    return css.slice(start, css.indexOf('}', start));
  };
  for (const [theme, selector] of [
    ['light', ':root'],
    ['dark', '.dark'],
  ] as const) {
    const values = block(selector);
    for (const [key, variable] of Object.entries(TOKEN_VARIABLES)) {
      if (key === 'fontSans' || key === 'fontMono') continue;
      const value = new RegExp(`${variable}:\\s*([^;]+);`).exec(values)?.[1].trim();
      assert.equal(DIAGRAM_TOKENS[theme][key as keyof typeof DIAGRAM_TOKENS.light], value, `${theme} ${variable}`);
    }
  }
});

void test('the planner no longer plans diagrams; the intent call returns capped intents per place', async () => {
  const plannerAnswer = {
    summary: 's',
    riskLevel: 'low',
    storyArc: 'arc',
    overviewDiagrams: [intent('architecture')],
    topics: [
      { title: 'T', slideType: 'feature', importance: 'important', hunkIds: ['hunk-0'], dependsOn: [], order: 1, narrativeBrief: 'b', diagrams: [intent('sequence')] },
      { title: 'U', slideType: 'test', importance: 'minor', hunkIds: ['hunk-1'], dependsOn: [], order: 2, narrativeBrief: 'c' },
    ],
  };
  const calls: GenerateOptions[] = [];
  const plan = await planReview('hunk-0', 'PR', 'codex', DEFAULT_CODEX_MODEL, undefined, false, undefined, {
    generate: (options) => (calls.push(options), Promise.resolve(JSON.stringify(plannerAnswer))),
  });
  assert.doesNotMatch(calls[0].systemPrompt, /DIAGRAMS:/, 'the planner prompt has no diagram directive');
  assert.doesNotMatch(calls[0].content, /"overviewDiagrams"|"diagrams"/, 'nor diagram fields in its schema');
  assert.equal(plan.overviewDiagrams, undefined, 'diagram fields a planner still returns are dropped');
  assert.equal(plan.topics[0].diagrams, undefined);
  const answer = {
    overview: [intent('architecture'), intent('architecture', { id: 'dup' }), intent('illustration')],
    sections: [{ section: 1, diagrams: [intent('sequence')] }, { section: 9, diagrams: [intent('sequence')] }],
  };
  const intentCalls: GenerateOptions[] = [];
  const result = await extractDiagramIntents(
    { plan, plannerContext: '<pr_metadata>PR</pr_metadata>\nhunk-0 hunk-1', affectedSymbols: '<affected_symbols>loadRecipe</affected_symbols>', files: [['src/a.ts'], ['test/a.test.ts']] },
    { generate: (options) => (intentCalls.push(options), Promise.resolve(JSON.stringify(answer))), model: DEFAULT_CODEX_MODEL }
  );
  assert.equal(intentCalls[0].systemPrompt, DIAGRAM_INTENT_PROMPT);
  assert.match(intentCalls[0].content, /<pr_metadata>[\s\S]*<affected_symbols>loadRecipe[\s\S]*<plan>[\s\S]*"section":1,"title":"T"[\s\S]*"files":\["src\/a\.ts"\]/);
  assert.deepEqual(result.overview.map((d) => d.kind), ['architecture'], 'one per kind; an illustration without needs is dropped');
  assert.deepEqual(result.sections.map((s) => s.map((d) => d.kind)), [['sequence'], []], 'an unknown section number is ignored');
  // Not valid JSON: one format-only retry, then no diagrams rather than a failed explanation.
  const replies = ['not json', JSON.stringify(answer)];
  const retried = await extractDiagramIntents({ plan, plannerContext: 'PR' }, { generate: () => Promise.resolve(replies.shift() ?? ''), model: DEFAULT_CODEX_MODEL });
  assert.equal(retried.overview.length, 1);
  const failed = await extractDiagramIntents({ plan, plannerContext: 'PR' }, { generate: () => Promise.resolve('still not json'), model: DEFAULT_CODEX_MODEL });
  assert.deepEqual([failed.overview, failed.sections], [[], [[], []]]);
  assert.match(failed.error ?? '', /not valid JSON/);
  for (const directive of ['Never repeat a component map', 'WORKED EXAMPLES', 'A small local change', 'Return [] for small, local or obvious changes'])
    assert.ok(DIAGRAM_INTENT_PROMPT.includes(directive), directive);
});

void test('writers are told their section diagrams', () => {
  const topic = { title: 'T', slideType: 'feature' as const, importance: 'important' as const, hunkIds: ['hunk-0'], dependsOn: [], order: 1, narrativeBrief: 'b' };
  const context = (diagrams: { kind: string; title: string; takeaway: string }[]) =>
    buildTopicContext(topic, new Map(), {}, {}, {}, 'PR', '', 'arc', [topic], undefined, [], undefined, undefined, undefined, [], undefined, [], diagrams);
  const withDiagrams = context([{ kind: 'sequence', title: 'Fetch order', takeaway: 'The cache answers first.' }]);
  assert.match(withDiagrams, /<section_diagrams>\n- sequence diagram \*Fetch order\*: The cache answers first\.\n<\/section_diagrams>/);
  assert.doesNotMatch(withDiagrams, /<diagram_brief>/);
  assert.match(context([]), /<section_diagrams>None\. Do not mention diagrams\.<\/section_diagrams>/);
});

void test('Draw finds a planned intent and saves its outcome: a drawn diagram joins the place, a dropped one leaves no slot', () => {
  const planned = [normalizeDiagramIntent(intent('sequence'), 'x'), normalizeDiagramIntent(intent('architecture'), 'y')] as DiagramIntent[];
  const review = {
    slides: [{ id: 'slide-1', diagramPlan: { intents: planned, context: '<code/>' } }],
    overviewDiagramPlan: { intents: [planned[1]] },
  } as unknown as ReviewGuide;
  assert.equal(plannedIntent(review, 'overview', 'architecture-1'), undefined, 'no context, nothing to draw from');
  assert.equal(plannedIntent(review, 'slide-1', 'sequence-1')?.context, '<code/>');
  const diagram = { id: 'architecture-1', kind: 'architecture' as const, title: 'Map', question: 'q', takeaway: 't', mermaid: 'flowchart LR\n A-->B', status: 'ready' as const };
  assert.equal(applyDiagramOutcome(review, 'slide-1', 'architecture-1', { status: 'ready', diagram }), true);
  assert.deepEqual(review.slides[0].diagrams?.map((d) => d.id), ['architecture-1']);
  assert.deepEqual(drawableIntents(review.slides[0].diagramPlan, review.slides[0].diagrams ?? []).map((i) => i.id), ['sequence-1']);
  assert.equal(applyDiagramOutcome(review, 'slide-1', 'sequence-1', { status: 'dropped' }), true);
  assert.equal(review.slides[0].diagramPlan, undefined, 'nothing left to draw');
  assert.equal(applyDiagramOutcome(review, 'slide-9', 'x', { status: 'dropped' }), false);
  // A diagram being drawn is not offered again.
  assert.deepEqual(drawableIntents({ intents: planned, context: 'c', drawing: ['sequence-1'] }, []).map((i) => i.id), ['architecture-1']);
});

void test('Draw only saves an intent its plan holds; the reader gets plans without their code', () => {
  const planned = [normalizeDiagramIntent(intent('sequence'), 'x')] as DiagramIntent[];
  const review = { slides: [{ id: 'slide-1', diagramPlan: { intents: planned, context: '<code/>' } }] } as unknown as ReviewGuide;
  const forged = { id: 'other', kind: 'sequence' as const, title: 'T', question: 'q', takeaway: 't', mermaid: 'sequenceDiagram\n A->>B: x', status: 'ready' as const };
  assert.equal(applyDiagramOutcome(review, 'slide-1', 'other', { status: 'ready', diagram: forged }), false);
  assert.equal(applyDiagramOutcome(review, 'slide-1', 'sequence-1', { status: 'ready', diagram: forged }), false, 'the diagram must be the intent’s');
  withoutDrawContext(review);
  assert.equal(review.slides[0].diagramPlan?.context, undefined);
  assert.equal(review.slides[0].diagramPlan?.canDraw, true);
  assert.deepEqual(drawableIntents(review.slides[0].diagramPlan, []).map((i) => i.id), ['sequence-1']);
});

void test('explorable maps name added and removed parts', () => {
  const exploration = normalizeDiagramExploration({
    kind: 'architecture',
    entities: [
      { id: 'a', label: 'Cache', summary: 'New cache.', change: 'added' },
      { id: 'b', label: 'Buffer', summary: 'Gone.', change: 'removed' },
      { id: 'c', label: 'Service', summary: 'Reads it.', change: 'context' },
    ],
    relationships: [],
  });
  assert.deepEqual(exploration?.entities.map((e) => EXPLORATION_CHANGE_LABEL[e.change].short), ['New', 'Removed', 'Context']);
  assert.equal(normalizeDiagramExploration({ kind: 'architecture', entities: [{ id: 'a', label: 'A', summary: 's', change: 'moved' }], relationships: [] }), null);
});

void test('illustrations: host-owned attributes are removed, and every frame keeps the structure', () => {
  const frame = (svg: string, title = 'F') => ({ title, caption: 'C', svg });
  const illustration = (frames: ReturnType<typeof frame>[]) => ({
    version: 1,
    title: 'States',
    takeaway: 'Closed opens after five failures.',
    assumptions: 'Illustrative.',
    plan: { question: 'q', visualApproach: 'v', whyThisForm: 'w', encodings: 'e', motion: '' },
    scenarios: [{ id: 's', title: 'Breaker', input: 'i', frames }],
  });
  const states = normalizeDiagramIntent(
    { id: 'st', kind: 'illustration', title: 'Breaker states', question: 'When does the breaker open?', takeaway: 't', needs: ['motion'], focus: [], evidence: [] },
    'st'
  ) as DiagramIntent;
  const arrow = '<path d="M0 0L10 10" marker-end="url(#a)"/>';
  // font-family is the host's: removed, and the drawing passes.
  const fonts = draftDiagram(states, {
    svgIllustration: illustration([frame(`<svg viewBox="0 0 560 320"><text font-family="Arial" font-weight="600">Open</text>${arrow}</svg>`)]),
  });
  assert.deepEqual(fonts.issues, []);
  assert.doesNotMatch(fonts.diagram?.svgIllustration?.scenarios[0].frames[0].svg ?? '', /font-family/);
  assert.match(fonts.diagram?.svgIllustration?.scenarios[0].frames[0].svg ?? '', /font-weight="600"/);
  // A first frame without the transitions teaches nothing; frames that add connectors reveal structure piece by piece.
  const empty = draftDiagram(states, {
    svgIllustration: illustration([frame('<svg viewBox="0 0 560 320"><rect/></svg>'), frame(`<svg viewBox="0 0 560 320"><rect/>${arrow}</svg>`)]),
  });
  assert.ok(empty.issues.some((issue) => /first frame must show the whole structure/.test(issue)));
  assert.ok(empty.issues.some((issue) => /keep every connector in every frame \(0, 1/.test(issue)));
  assert.equal(connectorCount(`<svg><line/><polyline/>${arrow}<path d="M0 0"/></svg>`), 3);
});

void test('the prompts and the reviewer carry the clarity rules; diagrams get the stricter layout lint', async () => {
  const { SEQUENCE_DIAGRAM_PROMPT } = await import('../lib/diagram-prompts/sequence');
  const { ARCHITECTURE_DIAGRAM_PROMPT } = await import('../lib/diagram-prompts/architecture');
  const { ILLUSTRATION_DIAGRAM_PROMPT } = await import('../lib/diagram-prompts/illustration');
  const { DIAGRAM_CRITIC_PROMPT } = await import('../lib/illustration-review');
  const { buildSvgIllustrationDocument } = await import('../lib/svg-illustration-document');
  for (const directive of ['At most ONE band', 'OUTCOMES AND GUARDS', 'attempts < maxAttempts', 'pass-through participants', 'is "changed", not "new"'])
    assert.ok(SEQUENCE_DIAGRAM_PROMPT.includes(directive), directive);
  for (const directive of [
    '"calls or depends on"',
    'looked up by',
    'wiring and construction',
    'never a data hand-off',
    '"upsert on miss (prefsReadFromTable)"',
    'group them in a subgraph',
    'in the order of the main path',
  ])
    assert.ok(ARCHITECTURE_DIAGRAM_PROMPT.includes(directive), directive);
  for (const directive of ['A reversed or invented direction', 'without its condition', 'makes a label ambiguous', 'Crossings:'])
    assert.ok(DIAGRAM_CRITIC_PROMPT.includes(directive), directive);
  assert.ok(ILLUSTRATION_DIAGRAM_PROMPT.includes('"event → state"'));
  for (const directive of ['Outcomes:', 'Guards:', 'Edges:', 'Change marks:']) assert.ok(DIAGRAM_CRITIC_PROMPT.includes(directive), directive);
  const strict = buildSvgIllustrationDocument(svgFixture, 'token', 'light', true);
  assert.match(strict, /"strictLayout":true/);
  assert.match(strict, /A shape edge crosses the label/);
  assert.match(buildSvgIllustrationDocument(svgFixture, 'token'), /"strictLayout":false/, 'saved illustrations keep the older checks');
});

void test('the drawing prompts and the reviewer ask for values, waits, the old path and concrete names', async () => {
  const { SEQUENCE_DIAGRAM_PROMPT } = await import('../lib/diagram-prompts/sequence');
  const { ARCHITECTURE_DIAGRAM_PROMPT } = await import('../lib/diagram-prompts/architecture');
  const { DIAGRAM_CRITIC_PROMPT } = await import('../lib/illustration-review');
  for (const prompt of [SEQUENCE_DIAGRAM_PROMPT, ARCHITECTURE_DIAGRAM_PROMPT])
    for (const directive of ['Configured values', 'Waits, sleeps and backoff', 'show the old one too', 'never "Caller"'])
      assert.ok(prompt.includes(directive), directive);
  for (const directive of ['An overview map has 6–8 nodes', '"flowchart TB" so it stacks', "the target node's second line"])
    assert.ok(ARCHITECTURE_DIAGRAM_PROMPT.includes(directive), directive);
  for (const directive of ['Values:', 'Waits:', 'Before and after:', 'Names:']) assert.ok(DIAGRAM_CRITIC_PROMPT.includes(directive), directive);
});

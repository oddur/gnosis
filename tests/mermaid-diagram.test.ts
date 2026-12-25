import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BAND_COVERAGE_LIMIT,
  CANONICAL_BAND,
  checkMermaid,
  escapeLabelEntities,
  isWiringEdge,
  lintMermaid,
  mermaidHazards,
  mermaidOutlineText,
  mermaidWithinLimits,
  outlineFlowchart,
  outlineSequence,
  sanitizeMermaid,
} from '../lib/mermaid-diagram';
import {
  DIAGRAM_TOKENS,
  diagramThemeCss,
  ELK_OPTIONS,
  looksLikeIdentifier,
  mermaidConfig,
  mermaidThemeVariables,
  prepareMermaid,
  roleClassDefs,
  withLayoutFallback,
} from '../lib/diagram-theme';
import { DIAGRAM_INTENT_DIRECTIVE } from '../lib/diagram-prompts/intents';
import { normalizeExplanationDiagram } from '../lib/explanation-diagrams';
import { renderDiagramMermaid } from '../lib/mermaid';
import {
  BASE_LABEL_PX,
  columnBucket,
  effectiveLabelPx,
  preferredDirection,
  READABLE_LABEL_PX,
  REVIEW_COLUMN_WIDTH,
  svgNaturalSize,
  topToBottomSource,
} from '../lib/diagram-direction';

const ARCH = `flowchart LR
  subgraph main [Main process]
    Gen[generateExplanation]:::changed
    Pipe[runDiagramPipeline]:::added
  end
  Model[(Model provider)]:::external
  Old[legacyWriterSvg]:::removed
  Gen -->|starts| Pipe
  Pipe -->|asks| Model
  Gen -.-> Old`;

const SEQ = `sequenceDiagram
  participant H as handleRequest()
  participant C as SnapshotCache
  participant F as fetchSnapshot()
  H->>C: get(repoId)
  alt fresh entry
    C-->>H: snapshot
  else missing or stale
    rect rgb(255, 0, 0)
      Note over H,F: new — revalidate with the etag
      H->>F: fetch(repoId, etag)
      F-->>H: 304 Not Modified
    end
  end`;

void test('a flowchart outline reads nodes, roles, subgraphs and labelled edges', () => {
  const outline = outlineFlowchart(ARCH);
  assert.deepEqual(
    outline.nodes.map((n) => [n.id, n.label, n.role, n.subgraph]),
    [
      ['Gen', 'generateExplanation', 'changed', 'main'],
      ['Pipe', 'runDiagramPipeline', 'added', 'main'],
      ['Model', 'Model provider', 'external', undefined],
      ['Old', 'legacyWriterSvg', 'removed', undefined],
    ]
  );
  assert.deepEqual(outline.subgraphs, [{ id: 'main', label: 'Main process' }]);
  assert.deepEqual(
    outline.edges.map((e) => [e.from, e.to, e.label ?? '', !!e.dashed]),
    [
      ['Gen', 'Pipe', 'starts', false],
      ['Pipe', 'Model', 'asks', false],
      ['Gen', 'Old', '', true],
    ]
  );
});

void test('a flowchart outline reads chains, groups, text labels and class lines', () => {
  const outline = outlineFlowchart(`flowchart TB
  A[One] & B[Two] --> C{Three} -- reads --> D
  class D context`);
  assert.deepEqual(
    outline.edges.map((e) => `${e.from}>${e.to}:${e.label ?? ''}`),
    ['A>C:', 'B>C:', 'C>D:reads']
  );
  assert.equal(outline.nodes.find((n) => n.id === 'D')?.role, 'context');
  assert.equal(outline.direction, 'TB');
});

void test('a sequence outline reads participants, messages, blocks and bands', () => {
  const outline = outlineSequence(SEQ);
  assert.deepEqual(
    outline.participants.map((p) => p.label),
    ['handleRequest()', 'SnapshotCache', 'fetchSnapshot()']
  );
  assert.equal(outline.messages.length, 4);
  assert.equal(outline.messages[1].block, 'alt: fresh entry');
  assert.equal(outline.messages[2].block, 'alt: missing or stale');
  assert.equal(outline.messages[2].band, 'new');
  assert.equal(outline.messages[0].band, undefined);
  assert.equal(outline.messages[3].reply, true);
});

void test('styling, directives, clicks and unknown roles are stripped; bands get the canonical colour', () => {
  const kept = sanitizeMermaid(
    '```mermaid\n%%{init: {"theme":"forest"}}%%\n' +
      ARCH +
      '\n  style Gen fill:#f00\n  classDef hot fill:#f00\n  linkStyle 0 stroke:red\n  click Gen "https://example.com"\n  class Pipe hot\n  X[<b>Bold</b>]:::hot\n```',
    'architecture'
  );
  assert.doesNotMatch(kept, /style|classDef|linkStyle|click|init|forest|:::hot|class Pipe hot|<b>/);
  assert.match(kept, /Gen\[generateExplanation\]:::changed/);
  assert.match(kept, /X\[Bold\]/);
  const seq = sanitizeMermaid(SEQ, 'sequence');
  assert.match(seq, new RegExp(`rect ${CANONICAL_BAND.replace(/[()]/g, '\\$&')}`));
  assert.doesNotMatch(seq, /rgb\(255, 0, 0\)/);
});

void test('limits and label lengths are enforced', () => {
  assert.deepEqual(checkMermaid(ARCH, 'architecture').issues, []);
  assert.deepEqual(checkMermaid(SEQ, 'sequence').issues, []);
  const crowded = `sequenceDiagram\n${Array.from({ length: 8 }, (_, i) => `  P${i}->>P${i + 1}: call ${i}`).join('\n')}`;
  assert.ok(lintMermaid(crowded, 'sequence').issues.some((issue) => /participants/.test(issue)));
  const chatty = `flowchart LR\n  A[One]:::changed -->|reads the whole cache from disk| B[Two]`;
  assert.ok(lintMermaid(chatty, 'architecture').issues.some((issue) => /^Edge label .* has \d+ words/.test(issue)));
  // A condition in parentheses is not counted as words: a conditional call carries it.
  const conditional = `flowchart LR\n  A[get]:::changed -->|upsert on miss (prefsReadFromTable)| B[table]\n  A -->|reads (flag off)| C[cache]`;
  assert.deepEqual(lintMermaid(conditional, 'architecture').issues, []);
  assert.ok(mermaidWithinLimits(lintMermaid(conditional, 'architecture').outline));
  // Sibling edges, some labelled and some not, read as different relationships.
  const siblings = `flowchart LR\n  R[register]:::changed -->|register| X[csv]\n  R --> Y[json]`;
  assert.ok(lintMermaid(siblings, 'architecture').issues.some((issue) => /partly labelled/.test(issue)));
  const grouped = `flowchart LR\n  R[register]:::changed -->|register| X[csv]\n  R -->|register| Y[json]`;
  assert.ok(!lintMermaid(grouped, 'architecture').issues.some((issue) => /partly labelled/.test(issue)));
  const unmarked = `flowchart LR\n  A[One] --> B[Two]`;
  assert.ok(lintMermaid(unmarked, 'architecture').issues.some((issue) => /:::changed/.test(issue)));
  assert.ok(lintMermaid(SEQ, 'architecture').issues.some((issue) => /flowchart LR/.test(issue)));
  const unlabelledBand = SEQ.replace('Note over H,F: new — revalidate with the etag', 'Note over H,F: fetch it');
  assert.ok(lintMermaid(unlabelledBand, 'sequence').issues.some((issue) => /rect band/.test(issue)));
  const many = `flowchart LR\n${Array.from({ length: 14 }, (_, i) => `  N${i}[Node ${i}]:::changed`).join('\n')}`;
  assert.ok(lintMermaid(many, 'architecture').issues.some((issue) => /Too many nodes/.test(issue)));
});

void test('the text outline lists components and connections, or the steps', () => {
  const arch = mermaidOutlineText(outlineFlowchart(ARCH));
  assert.match(arch, /runDiagramPipeline \(added, in Main process\)/);
  assert.match(arch, /generateExplanation → runDiagramPipeline: starts/);
  const seq = mermaidOutlineText(outlineSequence(SEQ));
  assert.match(seq, /3\. handleRequest\(\) to fetchSnapshot\(\): fetch\(repoId, etag\) \(new/);
});

void test('the renderer adds our classDefs, identifiers in the code font and a new marker, and themes bands', () => {
  const prepared = prepareMermaid(ARCH, 'architecture', DIAGRAM_TOKENS.light, false);
  assert.match(prepared, /classDef changed .*stroke:#345fc1/);
  assert.match(prepared, /Pipe\["<code class='dg-ident'>runDiagramPipeline<\/code><br\/><span class='dg-new'>new<\/span>"\]:::added/);
  // A plain-word label keeps the sans font.
  assert.match(prepared, /Model\[\(Model provider\)\]/);
  // The label is replaced in place, inside its subgraph.
  assert.ok(prepared.indexOf('Pipe["') < prepared.indexOf('  end'));
  const dark = prepareMermaid(sanitizeMermaid(SEQ, 'sequence'), 'sequence', DIAGRAM_TOKENS.dark, true);
  assert.match(dark, /rect rgba\(155, 184, 255, 0\.14\)/);
  assert.equal(looksLikeIdentifier('SnapshotCache'), true);
  assert.equal(looksLikeIdentifier('loadSnapshot()'), true);
  assert.equal(looksLikeIdentifier('cache.get'), true);
  assert.equal(looksLikeIdentifier('Cache'), false);
  assert.equal(looksLikeIdentifier('Model provider'), false);
});


void test('directives, node data, sequence links and URLs are rejected, however they are split', () => {
  const nested = 'flowchart LR\n%%%%{a}%%{init:{"themeCSS":".node{background:url(https://x)}"}}%%\n  A[One]:::changed --> B[Two]';
  const kept = sanitizeMermaid(nested, 'architecture');
  assert.doesNotMatch(kept, /%%\{|\}%%|init|url\(/);
  const inline = sanitizeMermaid('flowchart LR\n  A[One]:::changed --> B %%{init: {}}%%%%{x}%%', 'architecture');
  assert.deepEqual(mermaidHazards(inline), []);
  const bypasses: [string, string][] = [
    ['flowchart LR\n  A[One]:::changed --> B %%{init: {"theme":"dark"}}%%', 'architecture'],
    ['flowchart LR\n  C@{ img: "https://example.com/beacon.png", label: "x" }\n  C:::changed --> D', 'architecture'],
    ['sequenceDiagram\n  participant A\n  link A: Docs @ https://example.com\n  A->>B: hi', 'sequence'],
    ['sequenceDiagram\n  participant A\n  links A: {"Docs": "https://example.com"}\n  A->>B: hi', 'sequence'],
    ['sequenceDiagram\n  participant A\n  properties A: {"class": "x"}\n  A->>B: hi', 'sequence'],
    ['sequenceDiagram\n  participant A\n  details A: {"x": 1}\n  A->>B: hi', 'sequence'],
    ['---\nconfig:\n  theme: dark\n---\nflowchart LR\n  A[One]:::changed --> B', 'architecture'],
    ['flowchart LR\n  A["background:url(//x)"]:::changed --> B', 'architecture'],
    ['flowchart LR\n  A["see http://example.com"]:::changed --> B', 'architecture'],
  ];
  for (const [source, kind] of bypasses) {
    // Rejected before any sanitizing, and still rejected after it: the fix call and the reader never draw it.
    assert.ok(mermaidHazards(source).length > 0, source);
    const sanitized = sanitizeMermaid(source, kind as 'sequence' | 'architecture');
    const checked = checkMermaid(source, kind as 'sequence' | 'architecture');
    assert.ok(mermaidHazards(sanitized).length > 0 || !/@\{|https?:|url\(|%%\{|^\s*(links?|properties|details)\b|^---/m.test(sanitized), source);
    assert.ok(checked.issues.length > 0 || !/@\{|https?:|url\(|%%\{/.test(checked.source), source);
  }
  // A saved or imported diagram with any of them is not shown, unless sanitizing removed it whole.
  for (const [source, kind] of bypasses) {
    const saved = normalizeExplanationDiagram({ id: 'x', kind, title: 'T', question: 'q', takeaway: 't', mermaid: source, status: 'ready' });
    assert.ok(!saved || !/@\{|https?:|url\(|%%|^\s*(links?|properties|details)\b|^---/m.test(saved.mermaid ?? ''), source);
  }
  assert.equal(
    normalizeExplanationDiagram({ id: 'x', kind: 'sequence', title: 'T', question: 'q', takeaway: 't', mermaid: bypasses[2][0], status: 'ready' }),
    null
  );
  assert.equal(
    normalizeExplanationDiagram({ id: 'x', kind: 'architecture', title: 'T', question: 'q', takeaway: 't', mermaid: ARCH, status: 'ready' })?.mermaid,
    ARCH
  );
});

void test('the reader refuses to render a source that could configure Mermaid or fetch', async () => {
  await assert.rejects(renderDiagramMermaid('flowchart LR\n  C@{ img: "https://example.com/x.png" }', false), /not drawn/);
  await assert.rejects(renderDiagramMermaid('sequenceDiagram\n  link A: x @ https://example.com\n  A->>B: hi', true), /not drawn/);
});

void test('every sequence band starts with its note, and a sequence marks at least one band', () => {
  const noBand = 'sequenceDiagram\n  A->>B: get()\n  B-->>A: value';
  assert.ok(lintMermaid(noBand, 'sequence').issues.some((issue) => /rect band that starts/.test(issue)));
  const secondUnmarked =
    'sequenceDiagram\n  A->>B: start()\n  B-->>A: ok\n  A->>B: next()\n  B-->>A: ok\n  rect rgb(0,0,0)\n    Note over A,B: new — fetch once\n    A->>B: get()\n  end\n  rect rgb(0,0,0)\n    A->>B: again\n  end';
  assert.ok(lintMermaid(secondUnmarked, 'sequence').issues.some((issue) => /Each rect band must start/.test(issue)));
  assert.deepEqual(lintMermaid(SEQ, 'sequence').issues, []);
});

void test('labels Mermaid would misread are escaped before parsing: semicolons, # and brackets', () => {
  const seq = sanitizeMermaid(
    'sequenceDiagram\n  participant A as ApiClient.get() #1\n  loop for (;;)\n    W->>Q: claim(now); retry #2\n  end\n  Note over A,W: new; #3',
    'sequence'
  );
  assert.match(seq, /loop for \(#59;#59;\)/);
  assert.match(seq, /participant A as ApiClient.get\(\) #35;1/);
  assert.match(seq, /W->>Q: claim\(now\)#59; retry #35;2/);
  assert.match(seq, /Note over A,W: new#59; #35;3/);
  const outline = outlineSequence(seq);
  assert.equal(outline.messages[0].text, 'claim(now); retry #2', 'the text version reads the real characters');
  const flow = sanitizeMermaid('flowchart LR\n  A[run(for (;;))]:::changed -->|retry #2; later| B("quoted #1")\n  C[plain label]:::added;', 'architecture');
  assert.match(flow, /A\["run\(for \(#59;#59;\)\)"\]:::changed/);
  assert.match(flow, /\|retry #35;2#59; later\|/);
  assert.match(flow, /B\("quoted #35;1"\)/);
  assert.match(flow, /C\[plain label\]:::added$/m, 'a safe label and a trailing ";" separator');
  assert.deepEqual(outlineFlowchart(flow).nodes.map((n) => n.label), ['run(for (;;))', 'quoted #1', 'plain label']);
  assert.equal(escapeLabelEntities('#quot; and #35; stay'), '#quot; and #35; stay');
});

void test('a whole new flow has no band and says (new) in its title; a band around everything is refused', () => {
  const plain = 'sequenceDiagram\n  A->>B: get()\n  B-->>A: value';
  assert.deepEqual(lintMermaid(plain, 'sequence', { title: 'Token refresh (new)' }).issues, []);
  const banded = 'sequenceDiagram\n  rect rgb(0,0,0)\n    Note over A,B: new — fetch once\n    A->>B: get()\n    B-->>A: value\n  end';
  assert.ok(lintMermaid(banded, 'sequence').issues.some((issue) => /covers 2 of 2 messages/.test(issue)));
  assert.ok(lintMermaid(banded, 'sequence', { title: 'Refresh (new)' }).issues.some((issue) => /Remove the band/.test(issue)));
});

void test('one band, around under 80% of the flow, whose note states the point', () => {
  const flow = (banded: number, total: number, note = 'Note over A,B: new — one shared refresh') => {
    const plain = Array.from({ length: total - banded }, (_, i) => `  A->>B: step${i}()`);
    const inBand = Array.from({ length: banded }, (_, i) => `    A->>B: band${i}()`);
    return ['sequenceDiagram', ...plain, '  rect rgb(0,0,0)', `    ${note}`, ...inBand, '  end'].join('\n');
  };
  const issues = (source: string) => lintMermaid(source, 'sequence').issues;
  assert.deepEqual(issues(flow(3, 6)), []);
  assert.ok(issues(flow(5, 6)).some((issue) => /covers 5 of 6 messages/.test(issue)), '83% is the whole flow');
  assert.ok(issues(flow(4, 5)).some((issue) => /covers 4 of 5/.test(issue)), 'exactly 80% is refused');
  assert.ok(issues(flow(2, 6, 'Note over A,B: new')).some((issue) => /must state the point/.test(issue)), 'a bare "new" says nothing');
  assert.deepEqual(issues(flow(2, 6, 'Note over A,B: changed: retries twice now')), []);
  assert.equal(BAND_COVERAGE_LIMIT, 0.8);
});

void test('context nodes read in normal ink with a thin neutral border; only removed is muted', () => {
  for (const theme of ['light', 'dark'] as const) {
    const tokens = DIAGRAM_TOKENS[theme];
    const defs = roleClassDefs(tokens).split('\n');
    const context = defs.find((line) => line.startsWith('classDef context')) ?? '';
    assert.match(context, new RegExp(`stroke:${tokens.input},stroke-width:1px`));
    assert.match(context, new RegExp(`color:${tokens.foreground}`));
    assert.doesNotMatch(context, new RegExp(tokens.mutedForeground));
    assert.match(defs.find((line) => line.startsWith('classDef removed')) ?? '', new RegExp(`color:${tokens.mutedForeground}`));
    assert.match(defs.find((line) => line.startsWith('classDef external')) ?? '', /stroke-dasharray:6 4/);
  }
});

void test('architecture flowcharts lay out with ELK, sequences with dagre, and dagre is the fallback', async () => {
  const elk = mermaidConfig(DIAGRAM_TOKENS.light, false, 'elk');
  assert.equal(elk.layout, 'elk');
  assert.deepEqual(elk.elk, ELK_OPTIONS);
  assert.equal(ELK_OPTIONS.mergeEdges, false, 'every edge keeps its own route and label');
  const dagre = mermaidConfig(DIAGRAM_TOKENS.light, false);
  assert.equal('layout' in dagre, false);
  assert.equal('elk' in dagre, false);
  const layouts: string[] = [];
  const render = (layout: string) => (layouts.push(layout), Promise.resolve(`<svg data-layout="${layout}"/>`));
  // A sequence never loads ELK.
  let loads = 0;
  assert.equal(await withLayoutFallback('sequence', () => (loads++, Promise.resolve(true)), render), '<svg data-layout="dagre"/>');
  assert.equal(loads, 0);
  assert.equal(await withLayoutFallback('architecture', () => Promise.resolve(true), render), '<svg data-layout="elk"/>');
  // ELK that can't load, or whose loader throws: dagre.
  assert.equal(await withLayoutFallback('architecture', () => Promise.resolve(false), render), '<svg data-layout="dagre"/>');
  assert.equal(await withLayoutFallback('architecture', () => Promise.reject(new Error('chunk failed')), render), '<svg data-layout="dagre"/>');
  // ELK whose layout fails: dagre for that diagram.
  layouts.length = 0;
  const failing = (layout: string) => (layouts.push(layout), layout === 'elk' ? Promise.reject(new Error('layout')) : Promise.resolve('<svg/>'));
  assert.equal(await withLayoutFallback('architecture', () => Promise.resolve(true), failing), '<svg/>');
  assert.deepEqual(layouts, ['elk', 'dagre']);
});

void test('the planner maps the overview when a component is inserted between others or writes to a second place', () => {
  for (const directive of [
    'inserts a new component between existing ones',
    'write to or read from a second place',
    'dual writes, caches, fallbacks',
    'adds or rewires two or more components',
    'Return [] for small, local or obvious changes',
    'at most ONE diagram each, unless a second answers a clearly different question',
    'A sequence and an illustration of the same flow are redundant',
  ])
    assert.ok(DIAGRAM_INTENT_DIRECTIVE.includes(directive), directive);
});

void test('changed nodes get a "changed" marker; guards and section labels read in full ink at one weight', () => {
  const prepared = prepareMermaid('flowchart LR\n  A[Router]:::changed --> B[Cache]:::added', 'architecture', DIAGRAM_TOKENS.light, false);
  assert.match(prepared, /A\["Router<br\/><span class='dg-changed'>changed<\/span>"\]:::changed/);
  assert.match(prepared, /B\["Cache<br\/><span class='dg-new'>new<\/span>"\]:::added/);
  for (const theme of ['light', 'dark'] as const) {
    const tokens = DIAGRAM_TOKENS[theme];
    const css = diagramThemeCss(tokens);
    assert.match(css, new RegExp(`\\.loopText,\\.loopText>tspan,\\.labelText,\\.labelText>tspan\\{[^}]*font-weight:600 !important;fill:${tokens.foreground} !important`));
    assert.equal(mermaidThemeVariables(tokens, theme === 'dark').loopTextColor, tokens.foreground);
  }
  const sequence = mermaidConfig(DIAGRAM_TOKENS.light, false).sequence;
  assert.ok(sequence.boxMargin <= 6 && sequence.messageMargin <= 26, 'a guard sits close to its first message');
});

void test('architecture lint: construction and wiring edges are flagged for removal', () => {
  const { issues } = checkMermaid(
    'flowchart LR\n  S[startServer]:::changed -->|constructs| C[RecipeCache]:::added\n  R[route]:::changed -->|getRecipe| V[RecipeService]:::added\n  V -->|get| C',
    'architecture'
  );
  assert.ok(issues.some((issue) => issue.includes('"constructs"') && issue.includes('wiring')), issues.join('\n'));
  const clean = checkMermaid('flowchart LR\n  R[route]:::changed -->|getRecipe| V[RecipeService]:::added\n  V -->|get| C[RecipeCache]:::added', 'architecture');
  assert.ok(!clean.issues.some((issue) => issue.includes('wiring')), clean.issues.join('\n'));
  // Real calls named build or create are kept; a label with "(" reads as a call or a condition.
  for (const label of ['build', 'build (each account)', 'create(order)', 'creates'])
    assert.equal(isWiringEdge(label), false, label);
  for (const label of ['constructs', 'wires', 'injects', 'instantiates']) assert.equal(isWiringEdge(label), true, label);
  const call = checkMermaid('flowchart LR\n  J[ClosePeriodJob]:::added -->|build| B[InvoiceBuilder]:::added', 'architecture');
  assert.ok(!call.issues.some((issue) => issue.includes('wiring')), call.issues.join('\n'));
});

// lib/diagram-direction.ts: an architecture diagram too wide for the code column is drawn top to bottom inline.
void test('a diagram too wide for its column prefers top to bottom, when that reads better', () => {
  const column = REVIEW_COLUMN_WIDTH;
  // An eight-node chain: 1400px wide scales its 14px labels to 6.4px in a 640px column.
  const wide = { width: 1400, height: 120 };
  assert.ok(effectiveLabelPx(wide.width, column) < READABLE_LABEL_PX);
  assert.equal(preferredDirection(wide, column), 'TB', 'worth trying top to bottom');
  assert.equal(preferredDirection(wide, column, { width: 260, height: 900 }), 'TB', 'top to bottom fits at full size');
  // Fits already: 700px in 640px keeps labels at 12.8px.
  assert.equal(preferredDirection({ width: 700, height: 300 }, column), 'original');
  assert.equal(preferredDirection({ width: 500, height: 300 }, column), 'original');
  assert.equal(effectiveLabelPx(500, column), BASE_LABEL_PX, 'never scaled up');
  // Top to bottom no better: as wide (a fan-out), or too tall once fitted.
  assert.equal(preferredDirection(wide, column, { width: 1380, height: 600 }), 'original');
  assert.equal(preferredDirection(wide, column, { width: 300, height: 4000 }), 'original');
  // Unmeasured: keep the original.
  assert.equal(preferredDirection(wide, 0), 'original');
  assert.equal(preferredDirection({ width: 0, height: 0 }, column), 'original');
  assert.equal(columnBucket(659), 640);
  assert.equal(columnBucket(640), 640);
});

void test('only the flowchart header turns top to bottom', () => {
  assert.equal(topToBottomSource('flowchart LR\n  A --> B'), 'flowchart TB\n  A --> B');
  assert.equal(topToBottomSource('flowchart RL\n  A --> B'), 'flowchart TB\n  A --> B');
  assert.equal(topToBottomSource('graph LR\n  A --> B'), 'graph TB\n  A --> B');
  assert.equal(topToBottomSource('%% note\n\n  graph RL;\n  A --> B'), '%% note\n\n  graph TB;\n  A --> B');
  // Subgraph directions and labels that mention LR stay as written.
  const nested = 'flowchart LR\n  subgraph s [LR flow]\n    direction LR\n    A[flowchart LR] --> B\n  end';
  assert.equal(topToBottomSource(nested), nested.replace(/^flowchart LR/, 'flowchart TB'));
  assert.equal(topToBottomSource('flowchart TB\n  A --> B'), undefined);
  assert.equal(topToBottomSource('flowchart\n  A --> B'), undefined);
  assert.equal(topToBottomSource('sequenceDiagram\n  A->>B: hi'), undefined);
  assert.equal(topToBottomSource('flowchart LRX\n  A --> B'), undefined);
});

void test('a rendered SVG reports its natural size from its viewBox', () => {
  assert.deepEqual(svgNaturalSize('<svg id="x" viewBox="0 0 1234.5 210" style="max-width: 1234px"><g/></svg>'), { width: 1234.5, height: 210 });
  assert.deepEqual(svgNaturalSize('<svg viewBox="-8,-8,300,90"></svg>'), { width: 300, height: 90 });
  assert.equal(svgNaturalSize('<svg width="10"><svg viewBox="0 0 5 5"/></svg>'), undefined, 'only the root counts');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CANONICAL_BAND,
  checkMermaid,
  escapeLabelEntities,
  lintMermaid,
  mermaidHazards,
  mermaidOutlineText,
  outlineFlowchart,
  outlineSequence,
  sanitizeMermaid,
} from '../lib/mermaid-diagram';
import { DIAGRAM_TOKENS, looksLikeIdentifier, prepareMermaid } from '../lib/diagram-theme';
import { normalizeExplanationDiagram } from '../lib/explanation-diagrams';
import { renderDiagramMermaid } from '../lib/mermaid';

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
      Note over H,F: new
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
  assert.ok(lintMermaid(chatty, 'architecture').issues.some((issue) => /1–3 words/.test(issue)));
  const unmarked = `flowchart LR\n  A[One] --> B[Two]`;
  assert.ok(lintMermaid(unmarked, 'architecture').issues.some((issue) => /:::changed/.test(issue)));
  assert.ok(lintMermaid(SEQ, 'architecture').issues.some((issue) => /flowchart LR/.test(issue)));
  const unlabelledBand = SEQ.replace('Note over H,F: new', 'Note over H,F: fetch it');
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
    'sequenceDiagram\n  rect rgb(0,0,0)\n    Note over A,B: new\n    A->>B: get()\n  end\n  rect rgb(0,0,0)\n    A->>B: again\n  end';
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
  const banded = 'sequenceDiagram\n  rect rgb(0,0,0)\n    Note over A,B: new\n    A->>B: get()\n    B-->>A: value\n  end';
  assert.ok(lintMermaid(banded, 'sequence').issues.some((issue) => /Every message is new/.test(issue)));
  assert.ok(lintMermaid(banded, 'sequence', { title: 'Refresh (new)' }).issues.some((issue) => /remove the band/.test(issue)));
});

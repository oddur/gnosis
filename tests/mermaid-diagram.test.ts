import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CANONICAL_BAND,
  checkMermaid,
  lintMermaid,
  mermaidOutlineText,
  outlineFlowchart,
  outlineSequence,
  sanitizeMermaid,
} from '../lib/mermaid-diagram';
import { DIAGRAM_TOKENS, looksLikeIdentifier, prepareMermaid } from '../lib/diagram-theme';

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

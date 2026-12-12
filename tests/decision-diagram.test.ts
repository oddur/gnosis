import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  contextNewSideLines,
  decisionFallbackIssues,
  decisionLinkIssues,
  decisionWithinLimits,
  definitionKey,
  lintDecision,
  readDecision,
  type DecisionLink,
} from '../lib/decision-diagram';
import { outlineFlowchart, sanitizeMermaid } from '../lib/mermaid-diagram';
import {
  applyDiagramOutcome,
  diagramTextAlternative,
  draftDiagram,
  normalizeDiagramIntent,
  normalizeDiagramIntents,
  normalizeExplanationDiagram,
  readExplanationDiagrams,
  type DiagramIntent,
} from '../lib/explanation-diagrams';
import { drawDiagram, fallbackRequest, type DiagramPipelineDeps } from '../lib/diagram-pipeline';
import { DIAGRAM_CRITIC_PROMPT } from '../lib/illustration-review';
import { DECISION_DIAGRAM_PROMPT } from '../lib/diagram-prompts/decision';
import { DIAGRAM_INTENT_PROMPT, DIAGRAM_INTENT_SCHEMA } from '../lib/diagram-prompts/intents';
import { DECISION_NOT_SIMULATION } from '../lib/diagram-prompts/shared';
import { EXPLAINER_IDEA_DIRECTIVE, explainerIdeaBeside } from '../lib/explainer';
import { MECHANISM_DIRECTIVE } from '../lib/mechanism';
import { DEFAULT_CODEX_MODEL } from '../lib/models';
import type { GenerateOptions } from '../lib/provider';
import type { ReviewGuide, Slide } from '../lib/types';
import { placeDiagramResults } from '../src/explanation-diagram-runs';

// A synthetic handler: three checks in one function, then the write.
const CHAIN = `flowchart TD
  H([createInvite]) --> C1
  C1{INVITE_ROLES has role?} -->|no| R1[403 forbidden_role]
  C1 -->|yes| C2{project found?}
  C2 -->|no| R2[404 project_not_found]
  C2 -->|yes| C3{archivedAt unset?}:::added
  C3 -->|no| R3[409 project_archived]
  C3 -->|yes| S(sendInvite)
  N1>no write before this point] -.- C3`;

const FILE = 'server/routes/invites.ts';
const CONTEXT = `<diff_hunks>
--- ${FILE} (added) [h1]
@@ -0,0 +1,12 @@
+export async function createInvite(req, res) {
+  if (!INVITE_ROLES.has(req.session.role)) {
+    return res.status(403).json({ error: 'forbidden_role' });
+  }
+  const project = await projects.find(req.params.projectId);
+  if (!project) {
+    return res.status(404).json({ error: 'project_not_found' });
+  }
+  if (project.archivedAt) {
+    return res.status(409).json({ error: 'project_archived' });
+  }
+  return sendInvite(project);

--- server/routes/index.ts (modified) [h2]
@@ -4,3 +4,3 @@
 router.use(requireSession);
-router.get('/old', oldHandler);
+router.post('/projects/:projectId/invites', createInvite);
 export default router;
</diff_hunks>

<file_contents_before>
  <file path="server/invites/quota.ts">
one
two
  </file>
</file_contents_before>

<file_contents_after>
  <file path="server/invites/quota.ts">
Source excerpts near changed ranges (original line numbers; omitted regions are not empty):
40: export const inviteQuota = {
41:   remaining() {}
  </file>
  <file path="server/store/members.ts">
export const members = {
  has() {},
};
  </file>
</file_contents_after>`;

const links = (map: Record<string, number | [string, number]>): DecisionLink[] =>
  Object.entries(map).map(([node, at]) =>
    typeof at === 'number' ? { node, filePath: FILE, startLine: at } : { node, filePath: at[0], startLine: at[1] }
  );
const decisionOf = (source: string) => readDecision(outlineFlowchart(source)).decision;
const lines = contextNewSideLines(CONTEXT);

void test('a decision flowchart reads as one chain: checks in yes order, each with its refusal, the success, entry and notes', () => {
  const { decision, issues } = readDecision(outlineFlowchart(CHAIN));
  assert.deepEqual(issues, []);
  assert.deepEqual(decision.checks.map((check) => [check.id, check.refusal]), [
    ['C1', 'R1'],
    ['C2', 'R2'],
    ['C3', 'R3'],
  ]);
  assert.equal(decision.success?.id, 'S');
  assert.equal(decision.entry?.id, 'H');
  assert.deepEqual(decision.notes.map((note) => note.label), ['no write before this point']);
  assert.deepEqual(decision.refusals.map((node) => node.id), ['R1', 'R2', 'R3']);
  assert.ok(decisionWithinLimits(outlineFlowchart(CHAIN)));
  // Declared out of order, the yes-path still decides the order.
  const shuffled = `flowchart TD\n  C2{b?} -->|yes| S(done)\n  C2 -->|no| R2[409]\n  C1{a?} -->|yes| C2\n  C1 -->|no| R1[403]`;
  assert.deepEqual(decisionOf(shuffled).checks.map((check) => check.id), ['C1', 'C2']);
});

void test('a check exits on whichever answer the code exits on; the other answer continues the chain', () => {
  const router = `flowchart TD
  C1{req.path is /healthz?} -->|yes| R1[200 ok]
  C1 -->|no| C2{req.method is OPTIONS?}
  C2 -->|yes| R2[preflight]
  C2 -->|no| C3{routes.match found no handler?}
  C3 -->|yes| R3[404 no_route]
  C3 -->|no| S("handler(req)")`;
  const { decision, issues } = readDecision(outlineFlowchart(router));
  assert.deepEqual(issues, []);
  assert.deepEqual(decision.checks.map((check) => [check.id, check.exit, check.refusal]), [
    ['C1', 'yes', 'R1'],
    ['C2', 'yes', 'R2'],
    ['C3', 'yes', 'R3'],
  ]);
  assert.equal(decision.success?.id, 'S');
  // Mixed polarity, where the code reads that way.
  const mixed = router
    .replace('req.method is OPTIONS?', 'keys.verify(apiKey) true?')
    .replace('C2 -->|yes| R2[preflight]', 'C2 -->|no| R2[401]')
    .replace('C2 -->|no| C3', 'C2 -->|yes| C3');
  assert.deepEqual(readDecision(outlineFlowchart(mixed)).decision.checks.map((check) => check.exit), ['yes', 'no', 'yes']);
  assert.match(lintDecision(router).issues.join('\n') || 'clean', /clean/);
});

void test('the structure check fails closed: header, one exit and one continue edge per check, one chain, sizes', () => {
  const issues = (source: string) => lintDecision(source).issues.join('\n');
  assert.deepEqual(lintDecision(CHAIN).issues, []);
  assert.match(issues(CHAIN.replace('flowchart TD', 'flowchart LR')), /flowchart TD/);
  // Both edges of a check lead to outcomes, or both continue.
  assert.match(issues(`flowchart TD\n  C1{a?} -->|no| R0[400]\n  C1 -->|yes| R1[403]\n  C2{b?} -->|yes| S(done)\n  C2 -->|no| R2[409]`), /exactly one edge to its outcome/);
  assert.match(issues(`flowchart TD\n  C1{a?} -->|no| C2{b?}\n  C1 -->|yes| C3{c?}\n  C2 -->|yes| R2[409]\n  C2 -->|no| C3\n  C3 -->|yes| R3[x]\n  C3 -->|no| S(done)`), /exactly one edge to its outcome/);
  // An outcome reached by an edge that is not a check's exit.
  assert.match(issues(`flowchart TD\n  C1{a?} -->|no| R[403]\n  C1 -->|yes| C2{b?}\n  C2 -->|yes| R2[409]\n  C2 -->|no| S(done)\n  R2 --> R`), /Outcome R .* only by the exit edges/);
  // The success action must be rounded: a rectangle after the last check reads as a second outcome.
  assert.match(issues(CHAIN.replace('S(sendInvite)', 'S[sendInvite]')), /exactly one edge to its outcome/);
  // An unlabelled edge from a check.
  assert.match(issues(`flowchart TD\n  C1{a?} --> C2{b?}\n  C1 -->|no| R1[403]\n  C2 -->|yes| S(done)\n  C2 -->|no| R2[409]`), /exactly two edges/);
  // Two separate chains.
  assert.match(issues(`flowchart TD\n  C1{a?} -->|yes| S1[x]\n  C1 -->|no| R1[403]\n  C2{b?} -->|yes| S2[y]\n  C2 -->|no| R2[409]`), /one chain/);
  // A stray node.
  assert.match(issues(`${CHAIN}\n  X[cache] --> S`), /Node X/);
  // A note joined by an arrow, and a dotted flow edge.
  assert.match(issues(`${CHAIN}\n  N2>a note] --> C1`), /dotted line/);
  // Long conditions, too many checks, subgraphs.
  assert.match(issues(CHAIN.replace('project found?', 'the project exists in the store and is visible?')), /longer than 5 words/);
  const many = ['flowchart TD', ...Array.from({ length: 11 }, (_, i) => `  C${i}{c${i}?} -->|no| R${i}[e${i}]\n  C${i} -->|yes| ${i < 10 ? `C${i + 1}` : 'S(done)'}`)].join('\n');
  assert.match(issues(many), /Too many checks \(11/);
  assert.equal(decisionWithinLimits(outlineFlowchart(many)), false);
  assert.match(issues(`flowchart TD\n  subgraph g [G]\n  C1{a?} -->|yes| C2{b?}\n  end\n  C1 -->|no| R1[x]\n  C2 -->|yes| S(done)\n  C2 -->|no| R2[y]`), /subgraphs/);
});

void test('the lines the writer was given: new-side hunk lines, numbered excerpts and whole files, never the old side', () => {
  assert.deepEqual([...(lines.get(FILE) ?? [])].filter((line) => line <= 12), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  // The modified hunk: context and added lines, not the removed one.
  assert.deepEqual([...(lines.get('server/routes/index.ts') ?? [])].sort((a, b) => a - b).slice(0, 3), [4, 5, 6]);
  assert.deepEqual([...(lines.get('server/invites/quota.ts') ?? [])], [40, 41], 'only the numbered excerpt; the old side is not read');
  assert.deepEqual([...(lines.get('server/store/members.ts') ?? [])], [1, 2, 3]);
  // A removed SQL comment ("--- x") inside a hunk is not a file header.
  const sql = contextNewSideLines(`--- db/a.sql (modified) [h1]\n@@ -1,2 +1,1 @@\n--- old comment\n select 1;`);
  assert.deepEqual([...(sql.get('db/a.sql') ?? [])], [1]);
});

void test('the order check: in order passes, swapped fails, a missing or ungiven link fails, other files and definitions are free', () => {
  const decision = decisionOf(CHAIN);
  assert.deepEqual(decisionLinkIssues(decision, links({ C1: 2, C2: 6, C3: 9, R1: 3, S: 12 }), { lines }), []);
  // Swapped: archivedAt is drawn before the project lookup.
  assert.match(decisionLinkIssues(decision, links({ C1: 2, C2: 9, C3: 6 }), { lines }).join('\n'), /C2 \(line 9\) and C3 \(line 6\).*out of the code's order/);
  // A check without a link is never shown.
  assert.match(decisionLinkIssues(decision, links({ C1: 2, C3: 9 }), { lines }).join('\n'), /Check C2 .* has no link/);
  // A line the writer never saw, in a known file and in an unknown one.
  assert.match(decisionLinkIssues(decision, links({ C1: 2, C2: 6, C3: 30 }), { lines }).join('\n'), /C3 links to server\/routes\/invites\.ts:30, which is not a line/);
  assert.match(decisionLinkIssues(decision, links({ C1: 2, C2: 6, C3: ['src/other.ts', 1] }), { lines }).join('\n'), /not a line of the code/);
  // An outcome's wrong link fails too; a missing one does not.
  assert.match(decisionLinkIssues(decision, links({ C1: 2, C2: 6, C3: 9, R3: 99 }), { lines }).join('\n'), /Outcome R3/);
  // Cross-file: a check in a helper of another file may have any line.
  assert.deepEqual(decisionLinkIssues(decision, links({ C1: 2, C2: 6, C3: ['server/invites/quota.ts', 40] }), { lines }), []);
  assert.deepEqual(decisionLinkIssues(decision, links({ C1: ['server/invites/quota.ts', 41], C2: ['server/invites/quota.ts', 40], C3: 9 }), { lines }).length, 1);
  // With outlines: two definitions in one file have no order between them; one definition does.
  const outlines = new Map([[FILE, { after: { definitions: [{ start: 1, end: 7 }, { start: 8, end: 12 }, { start: 1, end: 40 }] } }]]);
  const definitionOf = (link: { filePath: string; startLine: number }) => definitionKey(outlines, link);
  assert.equal(definitionKey(outlines, { filePath: FILE, startLine: 6 }), '1-7', 'the innermost definition');
  assert.equal(definitionKey(outlines, { filePath: 'x.ts', startLine: 6 }), undefined);
  assert.deepEqual(
    decisionLinkIssues(decision, links({ C1: 2, C2: 9, C3: 6 }), { lines, definitionOf }),
    [],
    'C1 and C3 share 1-7 (2 then 6), and C2 at 9 is alone in 8-12: the swap the file scope refuses is allowed'
  );
  assert.deepEqual(decisionLinkIssues(decision, links({ C1: 9, C2: 2, C3: 10 }), { lines, definitionOf }), [], 'each definition is in order on its own');
  assert.equal(decisionLinkIssues(decision, links({ C1: 6, C2: 2, C3: 10 }), { lines, definitionOf }).length, 1, 'swapped within 1-7');
  // A compound condition: two checks on one line are in order.
  assert.deepEqual(decisionLinkIssues(decision, links({ C1: 2, C2: 2, C3: 9 }), { lines }), []);
});

const decisionIntent = normalizeDiagramIntent(
  { id: 's1-decision', kind: 'decision', title: 'Which check refuses first', question: 'Which check refuses first, and with what?', takeaway: 'The role check answers 403 before any lookup.', focus: ['createInvite'], evidence: [{ filePath: FILE, startLine: 2 }] },
  'x'
) as DiagramIntent;

void test('intents accept "decision", ordered after architecture; the intent schema and prompt offer it', () => {
  assert.equal(decisionIntent.kind, 'decision');
  const intents = normalizeDiagramIntents(
    [
      { kind: 'sequence', question: 'q', takeaway: 't' },
      { kind: 'decision', question: 'q', takeaway: 't' },
      { kind: 'decision', question: 'again', takeaway: 't' },
    ],
    's1'
  );
  assert.deepEqual(intents.map((intent) => intent.kind), ['decision', 'sequence'], 'one per kind, decision before sequence');
  assert.match(DIAGRAM_INTENT_SCHEMA, /"decision"/);
  assert.match(DIAGRAM_INTENT_PROMPT, /"decision"/);
  // The prompt's example passes the check it will face.
  const example = /EXAMPLE \(the form, not facts\)\n([\s\S]*?)\nWhat it shows:/.exec(DECISION_DIAGRAM_PROMPT)?.[1] ?? '';
  assert.deepEqual(lintDecision(sanitizeMermaid(example, 'architecture')).issues, []);
});

void test('the explainer, mechanism and illustration routing exclude a fixed chain of checks from simulations', () => {
  assert.ok(EXPLAINER_IDEA_DIRECTIVE.includes(DECISION_NOT_SIMULATION));
  assert.ok(MECHANISM_DIRECTIVE.includes(DECISION_NOT_SIMULATION));
  assert.ok(DIAGRAM_INTENT_PROMPT.includes(DECISION_NOT_SIMULATION));
  // A section whose plan draws a decision diagram offers no Explore simulation, whatever its writer suggested.
  const idea = { title: 'Step through the checks', description: 'Change the role and see which check refuses.' };
  assert.equal(explainerIdeaBeside(idea, ['architecture', 'decision']), null);
  assert.equal(explainerIdeaBeside(idea, ['sequence']), idea);
});

void test('a drawn decision diagram: its own lint (no role marks needed), links kept for known nodes, a text version in order', () => {
  const drawn = draftDiagram(decisionIntent, { title: 'Invite checks', mermaid: CHAIN.replace(':::added', ''), links: links({ C1: 2, C2: 6, C3: 9, Z: 1 }) });
  assert.deepEqual(drawn.issues, []);
  assert.deepEqual(drawn.diagram?.links?.map((link) => link.node), ['C1', 'C2', 'C3']);
  // The text version: the checks in order, and every outcome.
  const text = diagramTextAlternative(drawn.diagram);
  const at = ['INVITE_ROLES has role?', 'project found?', 'archivedAt unset?'].map((check) => text.indexOf(check));
  assert.ok(at.every((index, i) => index >= 0 && (i === 0 || index > at[i - 1])), text);
  for (const label of ['403 forbidden_role', '404 project_not_found', '409 project_archived', 'sendInvite', 'no write before this point'])
    assert.ok(text.includes(label), label);
  const bad = draftDiagram(decisionIntent, { mermaid: 'flowchart TD\n  A[one] --> B[two]' });
  assert.ok(bad.issues.some((issue) => /at least 2 checks/.test(issue)));
});

void test('saved explanations: a decision diagram normalizes, older kinds and fields read as before', () => {
  const saved = normalizeExplanationDiagram({ id: 'd', kind: 'decision', title: 'Checks', question: 'q', takeaway: 't', mermaid: CHAIN, links: links({ C1: 2 }), status: 'ready' });
  assert.equal(saved?.kind, 'decision');
  assert.match(saved.mermaid ?? '', /C3\{archivedAt unset\?\}:::added/);
  assert.deepEqual(saved.links, [{ node: 'C1', filePath: FILE, startLine: 2 }]);
  assert.equal(normalizeExplanationDiagram({ id: 'd', kind: 'decision', title: 'Checks', mermaid: `${CHAIN}\n  %%{init: {}}%%`, status: 'ready' })?.kind, 'decision', 'directives are stripped');
  assert.equal(normalizeExplanationDiagram({ id: 'd', kind: 'flowchart', title: 'Checks', mermaid: CHAIN, status: 'ready' }), null, 'an unknown kind is dropped');
  // Older saved diagrams: architecture and sequence lists, and a single legacy mermaidDiagram field.
  const older = readExplanationDiagrams({
    diagrams: [
      { id: 'a', kind: 'architecture', title: 'Map', question: 'q', takeaway: 't', mermaid: 'flowchart LR\n  A[x]:::changed --> B[y]', status: 'ready' },
      { id: 's', kind: 'sequence', title: 'Flow', question: 'q', takeaway: 't', mermaid: 'sequenceDiagram\n  A->>B: go', status: 'ready' },
    ],
  });
  assert.deepEqual(older.map((diagram) => diagram.kind), ['architecture', 'sequence']);
  assert.equal(readExplanationDiagrams({ id: 's1', title: 'Old', mermaidDiagram: 'flowchart LR\n  A --> B' })[0]?.kind, 'architecture');
});

void test('the pipeline: a decision diagram in code order is shown; one still out of order after its fix is dropped with the reason', async () => {
  const image = { mediaType: 'image/png' as const, base64: 'png' };
  const answer = (map: Record<string, number>) => JSON.stringify({ title: 'Invite checks', mermaid: CHAIN, links: links(map) });
  const run = async (draws: string[]) => {
    const calls: GenerateOptions[] = [];
    const generate = (options: GenerateOptions) => {
      calls.push(options);
      const next = options.systemPrompt === DIAGRAM_CRITIC_PROMPT ? JSON.stringify({ verdict: 'accept', findings: [] }) : draws.shift();
      return next === undefined ? Promise.reject(new Error('unexpected call')) : Promise.resolve(next);
    };
    const deps: DiagramPipelineDeps = { generate, model: DEFAULT_CODEX_MODEL, renderMermaid: () => Promise.resolve({ issues: [], images: [image] }) };
    return { outcome: await drawDiagram({ placeId: 'slide-1', context: CONTEXT }, decisionIntent, deps), calls };
  };
  const shown = await run([answer({ C1: 2, C2: 6, C3: 9 })]);
  assert.equal(shown.outcome.status, 'ready');
  assert.equal(shown.calls[0].systemPrompt, DECISION_DIAGRAM_PROMPT);
  assert.equal(shown.outcome.attempts[0].withinLimits, true);
  // Swapped, then fixed: the fix call is told the order problem and the fixed diagram is shown.
  const fixed = await run([answer({ C1: 2, C2: 9, C3: 6 }), answer({ C1: 2, C2: 6, C3: 9 })]);
  assert.equal(fixed.outcome.status, 'ready');
  assert.ok(fixed.outcome.fixed);
  assert.match(fixed.calls[1].content, /out of the code's order/);
  // Still swapped after the one fix: dropped, never reviewed, with a reason for Activity.
  const dropped = await run([answer({ C1: 2, C2: 9, C3: 6 }), answer({ C1: 2, C2: 9, C3: 6 })]);
  assert.equal(dropped.outcome.status, 'dropped');
  assert.equal(dropped.outcome.failedChecks, true);
  assert.match(dropped.outcome.reason ?? '', /out of the code's order/);
  assert.ok(!dropped.calls.some((call) => call.systemPrompt === DIAGRAM_CRITIC_PROMPT));
  assert.equal(dropped.outcome.diagram, undefined);
  // A missing link after the fix is dropped too.
  const unlinked = await run([answer({ C1: 2, C3: 9 }), answer({ C1: 2, C3: 9 })]);
  assert.equal(unlinked.outcome.status, 'dropped');
  assert.match(unlinked.outcome.reason ?? '', /has no link/);
});

void test('the writer\'s lines: a cut <file> block credits what was read, a whole file is plain however its lines look', () => {
  // Cut at the end of the context, at a truncation marker, and by the next section tag.
  assert.deepEqual([...(contextNewSideLines('<file_contents_after>\n  <file path="cut.ts">\nconst a = 1;\nconst b = 2;').get('cut.ts') ?? [])], [1, 2]);
  const marker = contextNewSideLines('<neighbor_files>\n  <file path="n.ts">\nx\ny\n... [truncated after 200 lines]\n  </file>\n</neighbor_files>');
  assert.deepEqual([...(marker.get('n.ts') ?? [])], [1, 2]);
  const tag = contextNewSideLines('<file_contents_after>\n  <file path="t.ts">\nx\ny\nz\n</file_contents_after>\n<neighbor_files>');
  assert.deepEqual([...(tag.get('t.ts') ?? [])], [1, 2, 3]);
  // A whole file with a line that looks numbered is still plain; a numbered excerpt counts only its numbers.
  assert.deepEqual([...(contextNewSideLines('  <file path="w.ts">\nconst x = {\n12: 1,\n};\n  </file>').get('w.ts') ?? [])], [1, 2, 3]);
  assert.deepEqual([...(contextNewSideLines('  <file path="e.ts">\nSource near this section\'s code only (original line numbers):\n7: a\n8: b\n  </file>').get('e.ts') ?? [])], [7, 8]);
});

void test('the writer\'s lines: hunk headers only where the builder writes them; a moved definition\'s patch is not file lines', () => {
  // A removed line that looks like a header with an [id] stays a removed line of its hunk.
  const sql = contextNewSideLines('--- db/a.sql (modified) [h1]\n@@ -1,2 +1,2 @@\n--- see [ABC-12]\n+select 2;\n select 1;');
  assert.deepEqual([...(sql.get('db/a.sql') ?? [])], [1, 2]);
  assert.equal(sql.get('see'), undefined);
  // A path with spaces.
  assert.deepEqual([...(contextNewSideLines('--- docs/my file.md (modified) [h3]\n@@ -3,1 +3,2 @@\n a\n+b').get('docs/my file.md') ?? [])], [3, 4]);
  // Read-only hunks the model was also given: shown in another section (with or without a slice label), or left out.
  const readOnly = contextNewSideLines(
    '--- a.ts (added) [h1]\n@@ -0,0 +1,1 @@\n+x\n\n<shown_in_other_sections>\n--- b c.ts [h2] (shown in section 1)\n@@ -0,0 +50,2 @@\n+y\n+z\n\n--- d.ts [u3] lines 4-5 (shown in section 2)\n@@ -4,1 +4,2 @@\n a\n+b\n\n</shown_in_other_sections>\n<left_out_hunks>\n--- e.ts [h4]\n@@ -9,1 +9,1 @@\n-old\n+new\n\n</left_out_hunks>'
  );
  assert.deepEqual([...(readOnly.get('a.ts') ?? [])], [1]);
  assert.deepEqual([...(readOnly.get('b c.ts') ?? [])], [50, 51]);
  assert.deepEqual([...(readOnly.get('d.ts') ?? [])], [4, 5]);
  assert.deepEqual([...(readOnly.get('e.ts') ?? [])], [9]);
  // A moved and edited definition: its patch is numbered from the extracted body, so only the unit's lines count.
  const moved = contextNewSideLines(
    '--- src/new.ts (added) [u1]\n@@ -0,0 +40,3 @@\n+function f() {\n+  return 2;\n+}\nMoved from src/old.ts (old lines 1-3). Explain it as a move, on this new copy; the old copy is not shown. It was edited during the move; the edits against the old body:\n@@ -1,3 +1,3 @@\n function f() {\n-  return 1;\n+  return 2;\n }\n'
  );
  assert.deepEqual([...(moved.get('src/new.ts') ?? [])], [40, 41, 42]);
  // A focused unit's "Definitions:" lines sit between its header and its hunk.
  const focused = contextNewSideLines('--- src/a.ts (modified) [u2] lines 10-11\nDefinitions:\n- f(): `function f() {`\n@@ -10,1 +10,2 @@\n a\n+b');
  assert.deepEqual([...(focused.get('src/a.ts') ?? [])], [10, 11]);
});

void test('the order message names its scope: the function with outlines, the file without', () => {
  const decision = decisionOf(CHAIN);
  assert.match(decisionLinkIssues(decision, links({ C1: 2, C2: 9, C3: 6 }), { lines }).join('\n'), /same file/);
  const definitionOf = () => '1-12';
  assert.match(decisionLinkIssues(decision, links({ C1: 2, C2: 9, C3: 6 }), { lines, definitionOf }).join('\n'), /same function/);
});

void test('a decision fallback keeps every check: grouped or a cut end said in the title passes, a missing middle check does not', () => {
  const previous = { mermaid: CHAIN, links: links({ C1: 2, C2: 6, C3: 9 }) };
  const two = (first: string, second: string, map: Record<string, number>, title: string) => ({
    mermaid: `flowchart TD\n  C1{${first}} -->|no| R1[403 forbidden_role]\n  C1 -->|yes| C2{${second}}\n  C2 -->|no| R2[409 project_archived]\n  C2 -->|yes| S(sendInvite)`,
    links: links(map),
    title,
  });
  assert.deepEqual(decisionFallbackIssues(previous, { ...previous, title: 'Invite checks' }), []);
  // The lookup dropped from the middle.
  assert.equal(decisionFallbackIssues(previous, two('INVITE_ROLES has role?', 'archivedAt unset?', { C1: 2, C2: 9 }, 'Invite checks')).length, 1);
  // Grouped, and says so.
  assert.deepEqual(decisionFallbackIssues(previous, two('INVITE_ROLES has role?', 'project ok (2 checks)?', { C1: 2, C2: 6 }, 'Invite checks')), []);
  // The end cut: only with a title that says so.
  assert.equal(decisionFallbackIssues(previous, two('INVITE_ROLES has role?', 'project found?', { C1: 2, C2: 6 }, 'Invite checks')).length, 1);
  assert.deepEqual(decisionFallbackIssues(previous, two('INVITE_ROLES has role?', 'project found?', { C1: 2, C2: 6 }, 'Invite checks (first 2 checks)')), []);
  // The fallback request for a decision asks to keep every check.
  assert.notEqual(fallbackRequest(['x'], false, 'decision'), fallbackRequest(['x'], false));
});

void test('the pipeline: a decision fallback that drops a middle check is not shown', async () => {
  const image = { mediaType: 'image/png' as const, base64: 'png' };
  const full = JSON.stringify({ title: 'Invite checks', mermaid: CHAIN, links: links({ C1: 2, C2: 6, C3: 9 }) });
  const shorter = JSON.stringify({
    title: 'Invite checks',
    mermaid: 'flowchart TD\n  C1{INVITE_ROLES has role?} -->|no| R1[403 forbidden_role]\n  C1 -->|yes| C3{archivedAt unset?}\n  C3 -->|no| R3[409 project_archived]\n  C3 -->|yes| S(sendInvite)',
    links: links({ C1: 2, C3: 9 }),
  });
  const wrong = JSON.stringify({ verdict: 'repair', findings: [{ severity: 'wrong', text: 'The lookup returns 404, not 410.' }] });
  const draws = [full, full, shorter];
  const reviews = [wrong, wrong, JSON.stringify({ verdict: 'accept', findings: [] })];
  const generate = (options: GenerateOptions) => {
    const next = options.systemPrompt === DIAGRAM_CRITIC_PROMPT ? reviews.shift() : draws.shift();
    return next === undefined ? Promise.reject(new Error('unexpected call')) : Promise.resolve(next);
  };
  const outcome = await drawDiagram({ placeId: 'slide-1', context: CONTEXT }, decisionIntent, {
    generate,
    model: DEFAULT_CODEX_MODEL,
    renderMermaid: () => Promise.resolve({ issues: [], images: [image] }),
  });
  assert.equal(outcome.fallback, true);
  assert.equal(outcome.status, 'dropped');
  assert.match(outcome.reason ?? '', /project found/);
  assert.equal(reviews.length, 1, 'the fallback that drops a check is never reviewed');
});

void test('the Explore idea goes only once a decision diagram is shown: on placement and on a later Draw', () => {
  const idea = { title: 'Step through the checks', description: 'Change the role and see which check refuses.' };
  const decisionDiagram = { id: 's1-decision', kind: 'decision' as const, title: 'Checks', question: 'q', takeaway: 't', mermaid: CHAIN, status: 'ready' as const };
  const slide = (id: string) => ({ id, title: id, narrative: '', diffHunks: [], explainerIdea: idea }) as unknown as Slide;
  const shown = slide('slide-1');
  const dropped = slide('slide-2');
  placeDiagramResults({
    slides: [shown, dropped],
    places: [
      { placeId: 'slide-1', title: 's1', intents: [decisionIntent], context: '' },
      { placeId: 'slide-2', title: 's2', intents: [{ ...decisionIntent, id: 's2-decision' }], context: '' },
    ],
    run: { ready: new Map([['slide-1', [decisionDiagram]]]), dropped: new Map([['slide-2', ['s2-decision']]]), skipped: new Map(), notes: [] },
    mode: 'automatic',
    written: [shown, dropped],
  });
  assert.equal(shown.explainerIdea, null);
  assert.deepEqual(dropped.explainerIdea, idea, 'a dropped decision diagram keeps the idea');
  // On request: the plan alone keeps it; the Draw that shows the diagram removes it.
  const later = slide('slide-1');
  placeDiagramResults({ slides: [later], places: [{ placeId: 'slide-1', title: 's1', intents: [decisionIntent], context: 'code' }], mode: 'on-request', written: [later] });
  assert.deepEqual(later.explainerIdea, idea);
  const review = { slides: [later] } as unknown as ReviewGuide;
  assert.ok(applyDiagramOutcome(review, 'slide-1', decisionIntent.id, { status: 'ready', diagram: { ...decisionDiagram, id: decisionIntent.id } }));
  assert.equal(later.explainerIdea, null);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  contextNewSideLines,
  decisionLinkIssues,
  decisionWithinLimits,
  definitionKey,
  lintDecision,
  readDecision,
  type DecisionLink,
} from '../lib/decision-diagram';
import { outlineFlowchart } from '../lib/mermaid-diagram';
import {
  diagramTextAlternative,
  draftDiagram,
  normalizeDiagramIntent,
  normalizeDiagramIntents,
  normalizeExplanationDiagram,
  readExplanationDiagrams,
  type DiagramIntent,
} from '../lib/explanation-diagrams';
import { drawDiagram, type DiagramPipelineDeps } from '../lib/diagram-pipeline';
import { DIAGRAM_CRITIC_PROMPT } from '../lib/illustration-review';
import { DECISION_DIAGRAM_PROMPT } from '../lib/diagram-prompts/decision';
import { DIAGRAM_INTENT_PROMPT, DIAGRAM_INTENT_SCHEMA } from '../lib/diagram-prompts/intents';
import { DECISION_NOT_SIMULATION } from '../lib/diagram-prompts/shared';
import { EXPLAINER_IDEA_DIRECTIVE, explainerIdeaBeside } from '../lib/explainer';
import { MECHANISM_DIRECTIVE } from '../lib/mechanism';
import { DEFAULT_CODEX_MODEL } from '../lib/models';
import type { GenerateOptions } from '../lib/provider';

// A synthetic handler: three checks in one function, then the write.
const CHAIN = `flowchart TD
  H([createInvite]) --> C1
  C1{INVITE_ROLES has role?} -->|no| R1[403 forbidden_role]
  C1 -->|yes| C2{project found?}
  C2 -->|no| R2[404 project_not_found]
  C2 -->|yes| C3{archivedAt unset?}:::added
  C3 -->|no| R3[409 project_archived]
  C3 -->|yes| S[sendInvite]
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
  const shuffled = `flowchart TD\n  C2{b?} -->|yes| S[done]\n  C2 -->|no| R2[409]\n  C1{a?} -->|yes| C2\n  C1 -->|no| R1[403]`;
  assert.deepEqual(decisionOf(shuffled).checks.map((check) => check.id), ['C1', 'C2']);
});

void test('the structure check fails closed: header, yes/no edges, refusals only by "no", one chain, sizes', () => {
  const issues = (source: string) => lintDecision(source).issues.join('\n');
  assert.deepEqual(lintDecision(CHAIN).issues, []);
  assert.match(issues(CHAIN.replace('flowchart TD', 'flowchart LR')), /flowchart TD/);
  // "no" into another check: the chain must continue on "yes".
  assert.match(issues(`flowchart TD\n  C1{a?} -->|no| C2{b?}\n  C1 -->|yes| R1[403]\n  C2 -->|yes| S[done]\n  C2 -->|no| R2[409]`), /"no" edge of C1 leads to another check/);
  // A refusal also reached by "yes".
  assert.match(issues(`flowchart TD\n  C1{a?} -->|no| R[403]\n  C1 -->|yes| C2{b?}\n  C2 -->|yes| R\n  C2 -->|no| R2[409]`), /Outcome R .* only by "no" edges/);
  // An unlabelled edge from a check.
  assert.match(issues(`flowchart TD\n  C1{a?} --> C2{b?}\n  C1 -->|no| R1[403]\n  C2 -->|yes| S[done]\n  C2 -->|no| R2[409]`), /exactly two edges/);
  // Two separate chains.
  assert.match(issues(`flowchart TD\n  C1{a?} -->|yes| S1[x]\n  C1 -->|no| R1[403]\n  C2{b?} -->|yes| S2[y]\n  C2 -->|no| R2[409]`), /one chain/);
  // A stray node.
  assert.match(issues(`${CHAIN}\n  X[cache] --> S`), /Node X/);
  // A note joined by an arrow, and a dotted flow edge.
  assert.match(issues(`${CHAIN}\n  N2>a note] --> C1`), /dotted line/);
  // Long conditions, too many checks, subgraphs.
  assert.match(issues(CHAIN.replace('project found?', 'the project exists in the store and is visible?')), /longer than 5 words/);
  const many = ['flowchart TD', ...Array.from({ length: 11 }, (_, i) => `  C${i}{c${i}?} -->|no| R${i}[e${i}]\n  C${i} -->|yes| ${i < 10 ? `C${i + 1}` : 'S[done]'}`)].join('\n');
  assert.match(issues(many), /Too many checks \(11/);
  assert.equal(decisionWithinLimits(outlineFlowchart(many)), false);
  assert.match(issues(`flowchart TD\n  subgraph g [G]\n  C1{a?} -->|yes| C2{b?}\n  end\n  C1 -->|no| R1[x]\n  C2 -->|yes| S[done]\n  C2 -->|no| R2[y]`), /subgraphs/);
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
  assert.match(DECISION_DIAGRAM_PROMPT, /flowchart TD/);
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
  assert.match(diagramTextAlternative(drawn.diagram), /Checks in order in createInvite:\n1\. INVITE_ROLES has role\? If not: 403 forbidden_role\.\n2\. project found\?[\s\S]*All pass: sendInvite\.\nNote at archivedAt unset\?: no write before this point\./);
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

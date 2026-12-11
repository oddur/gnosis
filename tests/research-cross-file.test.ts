import assert from 'node:assert/strict';
import test from 'node:test';
import { planReview, plannerUserSuffix, writerSystemPrompt } from '../lib/agent';
import { DEFAULT_CODEX_MODEL } from '../lib/models';
import type { GenerateOptions } from '../lib/provider';
import { IMPACT_WRITER_DIRECTIVE, type ImpactMap } from '../lib/impact-map';
import { refineExplanationText, RESEARCH_EDIT_RULE } from '../lib/review-refinement';
import { REVIEW_CONTEXT_BUDGET } from '../lib/prompt-budget';
import type { RawFindings, ReadAtRev, RunResearch } from '../lib/research-findings';
import {
  allocateLookups,
  crossFileResearchEnabled,
  MIN_TOPIC_LOOKUPS,
  runTopicResearch,
  SMALL_CHANGE_LOOKUPS,
  SMALL_RISKY_LOOKUPS,
  topicRisk,
  type ResearchTopicInput,
  type TopicRisk,
} from '../lib/research-pipeline';
import { PLANNER_OPEN_QUESTIONS_DIRECTIVE, researcherMessage, researcherSystem } from '../lib/research-prompt';
import {
  normalizeTypedQuestions,
  PLANNER_TYPED_QUESTIONS_DIRECTIVE,
  QUESTION_RECIPES,
  questionText,
  RESEARCH_COVERED_DIRECTIVE,
  RESEARCH_QUESTION_KINDS,
  researchCoveredLine,
} from '../lib/research-questions';

// Cross-file research (typed questions, lookups by risk, what research covered): checked with fakes, no model call.

const HEAD = 'b'.repeat(40);
const BASE = 'a'.repeat(40);
const PR = { repo: 'acme/shop', baseSha: BASE, headSha: HEAD, title: 'Return cents from parseAmount' };

// ── Typed questions ─────────────────────────────────────────────────────────

void test('typed questions keep known kinds with a target, fall back to "other", and drop the rest', () => {
  assert.deepEqual(
    normalizeTypedQuestions([
      { kind: 'callers-contract', target: '`parseAmount`', question: '  Do  callers still hold? ' },
      { kind: 'tested', target: 'parseAmount' },
      { kind: 'made-up', target: 'x', question: 'y?' },
      { kind: 'config-readers', target: '' },
      { kind: 'other', question: 'Is the job reachable?' },
      'Who calls formatCents?',
    ]),
    [
      { kind: 'callers-contract', target: 'parseAmount', question: 'Do callers still hold?' },
      // Its kind's wording when the planner gave none.
      { kind: 'tested', target: 'parseAmount', question: 'Is the new behaviour tested?' },
      { kind: 'other', target: '', question: 'Is the job reachable?' },
    ]
  );
  // A duplicate kind and target goes; at most three; nothing left is undefined.
  assert.equal(
    normalizeTypedQuestions([
      { kind: 'tested', target: 'a' },
      { kind: 'tested', target: 'a', question: 'again?' },
      { kind: 'tested', target: 'b' },
      { kind: 'tested', target: 'c' },
      { kind: 'tested', target: 'd' },
    ])?.length,
    3
  );
  assert.equal(normalizeTypedQuestions([{ kind: 'nope', target: 'x' }]), undefined);
  assert.equal(normalizeTypedQuestions('x'), undefined);
  assert.match(questionText({ kind: 'removed-dependents', target: 'legacyRound', question: 'Still used?' }), /^\[removed-dependents\] legacyRound: /);
  assert.equal(questionText({ kind: 'other', target: '', question: 'Why?' }), 'Why?');
});

void test('the planner asks for typed questions only with cross-file research, and lists every kind', () => {
  const typed = plannerUserSuffix('off', undefined, 'typed');
  assert.ok(typed.includes(PLANNER_TYPED_QUESTIONS_DIRECTIVE));
  assert.ok(!typed.includes(PLANNER_OPEN_QUESTIONS_DIRECTIVE));
  for (const kind of [...RESEARCH_QUESTION_KINDS, 'other']) assert.ok(typed.includes(`"${kind}"`), kind);
  assert.match(typed, /"openQuestions": \[\{ "kind": /);
  // The directive points the planner at the impact map.
  assert.match(PLANNER_TYPED_QUESTIONS_DIRECTIVE, /<impact_map>/);
  // Free-form research, as before.
  assert.ok(plannerUserSuffix('off', undefined, true).includes(PLANNER_OPEN_QUESTIONS_DIRECTIVE));
});

void test('planReview types the questions it is given and keeps their text for research', async () => {
  const answer = {
    summary: 's',
    riskLevel: 'low',
    riskRationale: 'r',
    storyArc: 'a',
    topics: [
      {
        title: 'Cents',
        slideType: 'feature',
        importance: 'critical',
        hunkIds: ['hunk-0'],
        dependsOn: [],
        order: 1,
        narrativeBrief: 'b',
        openQuestions: [{ kind: 'callers-contract', target: 'parseAmount' }, { kind: 'bogus', target: 'x' }],
      },
      { title: 'Docs', slideType: 'docs', importance: 'minor', hunkIds: ['hunk-1'], dependsOn: [], order: 2, narrativeBrief: 'c', openQuestions: [] },
    ],
  };
  const calls: GenerateOptions[] = [];
  const generate = (options: GenerateOptions) => (calls.push(options), Promise.resolve(JSON.stringify(answer)));
  const plan = await planReview('hunk-0', 'PR\n<impact_map>…</impact_map>', 'codex', DEFAULT_CODEX_MODEL, undefined, false, undefined, {
    generate,
    openQuestions: true,
    typedQuestions: true,
  });
  assert.ok(calls[0].content.includes(PLANNER_TYPED_QUESTIONS_DIRECTIVE));
  // The impact map rides in the user message, never the system prompt (shared, so cached).
  assert.match(calls[0].content, /<impact_map>/);
  assert.doesNotMatch(calls[0].systemPrompt, /<impact_map>/);
  assert.deepEqual(plan.topics[0].typedQuestions, [
    { kind: 'callers-contract', target: 'parseAmount', question: 'Do its callers outside the diff still hold with the new contract?' },
  ]);
  assert.deepEqual(plan.topics[0].openQuestions, [questionText(plan.topics[0].typedQuestions[0])]);
  assert.equal(plan.topics[1].openQuestions, undefined);
  // Without the switch, the same answer's objects are not free-form questions.
  const free = await planReview('hunk-0', 'PR', 'codex', DEFAULT_CODEX_MODEL, undefined, false, undefined, { generate, openQuestions: true });
  assert.equal(free.topics[0].typedQuestions, undefined);
  assert.equal(free.topics[0].openQuestions, undefined);
});

void test('the researcher’s prompt carries a recipe per kind and no budget; the message carries the budget and the impact map', () => {
  const typed = researcherSystem(undefined, { typed: true });
  for (const kind of [...RESEARCH_QUESTION_KINDS, 'other'] as const) {
    assert.ok(typed.includes(`- ${kind}: `), kind);
    assert.ok(QUESTION_RECIPES[kind].includes('Stop') || kind === 'other', `${kind} says when to stop`);
  }
  assert.match(typed, /LOOKUP BUDGET the message gives/);
  assert.doesNotMatch(typed, /\d+ tool calls/);
  // The same for every call, whatever the budget: one prompt cache for the run.
  assert.equal(typed, researcherSystem(25, { typed: true }));
  // Without cross-file research, the budget stays in the system prompt, as before.
  assert.match(researcherSystem(10), /used 10 tool calls/);
  assert.doesNotMatch(researcherSystem(10), /QUESTION KINDS/);
  const message = researcherMessage(
    { id: 'slide-1', title: 'Cents', narrativeBrief: 'b', files: ['src/money/parse.ts'] },
    ['[callers-contract] parseAmount: Do callers still hold?'],
    PR,
    { lookups: 9, impact: '<impact>\nparseAmount callers\n</impact>' }
  );
  assert.match(message, /<\/topic>\n<impact>[\s\S]*<\/impact>\n<open_questions>/);
  assert.match(message, /LOOKUP BUDGET: 9 tool calls/);
});

// ── Budget by risk ──────────────────────────────────────────────────────────

const risk = (over: Partial<TopicRisk> = {}): TopicRisk => ({ lookClosely: false, outside: 0, choreOrTests: false, ...over });

void test('lookups by risk: none for chore or test topics, more for risky ones, never past the tier’s bound', () => {
  const perTopic = { kind: 'per-topic' as const, lookups: 15 };
  const plan = allocateLookups(perTopic, [
    { id: 'routine', questions: 2, risk: risk() },
    { id: 'callers', questions: 1, risk: risk({ outside: 3 }) },
    { id: 'critical', questions: 1, risk: risk({ lookClosely: true }) },
    { id: 'tests', questions: 1, risk: risk({ choreOrTests: true }) },
    { id: 'quiet', questions: 0, risk: risk({ lookClosely: true }) },
  ]);
  if (plan.kind !== 'per-topic') return assert.fail(`per-topic, not ${plan.kind}`);
  assert.equal(plan.lookups.get('tests'), undefined, 'a test topic is not researched');
  assert.equal(plan.lookups.get('quiet'), undefined, 'nor one with no questions');
  const risky = plan.lookups.get('callers') ?? 0;
  assert.ok(risky > 15 && risky === plan.lookups.get('critical'), `risky topics get more: ${risky}`);
  assert.ok((plan.lookups.get('routine') ?? 0) >= MIN_TOPIC_LOOKUPS);
  const sum = [...plan.lookups.values()].reduce((a, b) => a + b, 0);
  assert.ok(sum <= 4 * 15, `the sum ${sum} stays within what four researched topics spend today`);
  // Routine topics give way first when risky ones would pass the bound.
  const tight = allocateLookups(perTopic, [
    { id: 'a', questions: 1, risk: risk({ outside: 1 }) },
    { id: 'b', questions: 1, risk: risk({ outside: 1 }) },
    { id: 'c', questions: 1, risk: risk() },
  ]);
  if (tight.kind !== 'per-topic') return assert.fail('per-topic');
  assert.ok([...tight.lookups.values()].reduce((a, b) => a + b, 0) <= 45);
  assert.ok((tight.lookups.get('c') ?? 0) < 15 && (tight.lookups.get('a') ?? 0) > 15);
  // The small tier's one call: a little more when a topic is risky.
  assert.deepEqual(allocateLookups({ kind: 'combined', lookups: SMALL_CHANGE_LOOKUPS }, [{ id: 'a', questions: 1, risk: risk() }]), {
    kind: 'combined',
    lookups: SMALL_CHANGE_LOOKUPS,
    topics: ['a'],
  });
  assert.deepEqual(
    allocateLookups({ kind: 'combined', lookups: SMALL_CHANGE_LOOKUPS }, [
      { id: 'a', questions: 1, risk: risk({ lookClosely: true }) },
      { id: 'b', questions: 1, risk: risk({ choreOrTests: true }) },
    ]),
    { kind: 'combined', lookups: SMALL_RISKY_LOOKUPS, topics: ['a'] }
  );
  assert.deepEqual(allocateLookups({ kind: 'skip', reason: 'tiny' }, [{ id: 'a', questions: 1 }]), { kind: 'skip' });
  assert.deepEqual(allocateLookups(perTopic, [{ id: 'a', questions: 1, risk: risk({ choreOrTests: true }) }]), { kind: 'skip' });
});

void test('a topic’s risk: tests and docs are chore, critical or public API changes look closely', () => {
  assert.deepEqual(topicRisk({ files: ['tests/a.test.ts', 'docs/a.md'], outside: 2 }), { lookClosely: false, outside: 2, choreOrTests: true });
  assert.equal(topicRisk({ files: ['src/a.ts'], slideType: 'test', outside: 0 }).choreOrTests, true);
  assert.equal(topicRisk({ files: ['src/a.ts'], importance: 'critical', outside: 0 }).lookClosely, true);
  assert.equal(topicRisk({ files: ['src/a.ts'], apiFiles: new Set(['src/a.ts']), outside: 0 }).lookClosely, true);
  assert.deepEqual(topicRisk({ files: ['src/a.ts'], importance: 'important', slideType: 'feature', outside: 0 }), {
    lookClosely: false,
    outside: 0,
    choreOrTests: false,
  });
});

void test('the internal switch: on unless it says off', () => {
  assert.equal(crossFileResearchEnabled(undefined), true);
  assert.equal(crossFileResearchEnabled(''), true);
  assert.equal(crossFileResearchEnabled('off'), false);
  assert.equal(crossFileResearchEnabled(' OFF '), false);
});

// ── The research step with cross-file research on ───────────────────────────

const FILE = 'export function parseAmount(input: string) {\n  return 1;\n}\n';
const CALLER = 'export function addLineItem(price: string) {\n  return parseAmount(price) * 100;\n}\n';
const readAtRev: ReadAtRev = (_repo, path, rev) =>
  Promise.resolve(rev === HEAD ? ({ 'src/money/parse.ts': FILE, 'src/cart.ts': CALLER } as Record<string, string>)[path] : undefined);

const IMPACT: ImpactMap = {
  scope: 'repository',
  gaps: [],
  entries: [
    {
      label: 'parseAmount',
      name: 'parseAmount',
      path: 'src/money/parse.ts',
      kind: 'function',
      change: 'modified',
      callers: [{ path: 'src/cart.ts', line: 2, text: 'parseAmount(price) * 100', in: 'addLineItem' }],
      implementers: [],
      tests: [],
      readers: [],
      dependents: [],
      totals: { callers: 1, implementers: 0, tests: 0, readers: 0, dependents: 0 },
      testsChecked: true,
      usesChecked: true,
    },
  ],
};

void test('cross-file research: one shared system prompt, the topic’s impact in its message, lookups by risk, and what was covered', async () => {
  const typed = [
    { kind: 'callers-contract' as const, target: 'parseAmount', question: 'Do callers still hold?' },
    { kind: 'tested' as const, target: 'parseAmount', question: 'Is it tested?' },
  ];
  const topics: ResearchTopicInput[] = [
    {
      id: 'slide-1',
      title: 'Cents',
      narrativeBrief: 'b',
      files: ['src/money/parse.ts'],
      typedQuestions: typed,
      openQuestions: typed.map(questionText),
      risk: risk({ outside: 1 }),
    },
    {
      id: 'slide-2',
      title: 'Index',
      narrativeBrief: 'b',
      files: ['src/money/index.ts'],
      openQuestions: ['Who imports the index?'],
      risk: risk(),
    },
    {
      id: 'slide-3',
      title: 'Tests',
      narrativeBrief: 'b',
      files: ['tests/money/parse.test.ts'],
      openQuestions: ['[tested] parseAmount: Covered?'],
      typedQuestions: [{ kind: 'tested', target: 'parseAmount', question: 'Covered?' }],
      risk: risk({ choreOrTests: true }),
    },
  ];
  const seen: { topic: string; system: string; content: string; lookups: number }[] = [];
  const runResearch: RunResearch = (topic, _questions, options) => {
    seen.push({ topic: topic.id, system: options.systemPrompt, content: options.content, lookups: options.maxLookups });
    const answer: RawFindings =
      topic.id === 'slide-1'
        ? {
            output: JSON.stringify({
              findings: [
                {
                  id: 'F1',
                  claim: 'addLineItem still multiplies the result by 100.',
                  kind: 'fact',
                  citations: [{ repo: 'acme/shop', path: 'src/cart.ts', rev: HEAD, startLine: 2, endLine: 2 }],
                  checked: 'read the caller',
                  question: 1,
                },
                { id: 'F2', claim: 'No test was found for parseAmount.', kind: 'open-question', checked: 'tests_for', question: 2 },
              ],
            }),
            lookups: 5,
          }
        : { output: JSON.stringify({ findings: [] }), lookups: 2 };
    return Promise.resolve(answer);
  };
  const outcome = await runTopicResearch({
    topics,
    pr: PR,
    deps: { runResearch, readAtRev },
    change: { lines: 900, paths: ['src/money/parse.ts', 'src/money/index.ts', 'tests/money/parse.test.ts'] },
    crossFile: { impact: IMPACT },
  });
  assert.deepEqual(seen.map((call) => call.topic).sort(), ['slide-1', 'slide-2'], 'the test topic makes no call');
  assert.equal(seen[0].system, seen[1].system, 'every call sends the same system prompt');
  const first = seen.find((call) => call.topic === 'slide-1');
  const second = seen.find((call) => call.topic === 'slide-2');
  assert.ok(first && second);
  assert.match(first.content, /<impact>[\s\S]*addLineItem[\s\S]*<\/impact>/);
  assert.doesNotMatch(second.content, /<impact>/, 'no entry is about its files');
  assert.ok(first.lookups > second.lookups, `${first.lookups} lookups for the topic with callers outside the diff, ${second.lookups} for the other`);
  assert.match(first.content, new RegExp(`LOOKUP BUDGET: ${first.lookups} tool calls`));
  assert.deepEqual(outcome.coverage?.get('slide-1'), [
    { kind: 'callers-contract', target: 'parseAmount', status: 'answered', ids: ['F1'] },
    { kind: 'tested', target: 'parseAmount', status: 'open' },
  ]);
  assert.deepEqual(outcome.coverage.get('slide-2'), [{ kind: 'other', target: '', status: 'open' }]);
  assert.deepEqual(outcome.coverage.get('slide-3'), [{ kind: 'tested', target: 'parseAmount', status: 'not-researched' }]);
  assert.equal(
    researchCoveredLine(outcome.coverage.get('slide-1')),
    '\n\n<research_covered>callers-contract: answered [F1] · tested: open</research_covered>'
  );
});

void test('research that cannot run still says every question was not researched', async () => {
  const outcome = await runTopicResearch({
    topics: [{ id: 'slide-1', title: 'T', narrativeBrief: 'b', files: ['src/a.ts'], openQuestions: ['Why?'] }],
    pr: PR,
    deps: undefined,
    crossFile: {},
  });
  assert.deepEqual(outcome.coverage?.get('slide-1'), [{ kind: 'other', target: '', status: 'not-researched' }]);
  // Without cross-file research there is no coverage at all.
  const plain = await runTopicResearch({
    topics: [{ id: 'slide-1', title: 'T', narrativeBrief: 'b', files: ['src/a.ts'], openQuestions: ['Why?'] }],
    pr: PR,
    deps: undefined,
  });
  assert.equal(plain.coverage, undefined);
});

// ── What writers are told ───────────────────────────────────────────────────

void test('the research-covered line: answered with ids, open, not researched, and kinds only the impact map flags', () => {
  const line = researchCoveredLine(
    [
      { kind: 'callers-contract', target: 'a', status: 'open' },
      { kind: 'callers-contract', target: 'b', status: 'answered', ids: ['F2'] },
      { kind: 'other', target: '', status: 'not-researched' },
    ],
    ['removed-dependents', 'callers-contract']
  );
  assert.equal(
    line,
    '\n\n<research_covered>callers-contract: partly answered [F2] · removed-dependents: not researched · other: not researched</research_covered>'
  );
  assert.equal(researchCoveredLine(undefined), '');
  assert.equal(researchCoveredLine([], []), '');
});

void test('writers read the coverage by one shared directive: an unresolved cross-file point is an open question', () => {
  const on = writerSystemPrompt({ researchCovered: true });
  assert.ok(on.includes(RESEARCH_COVERED_DIRECTIVE));
  assert.match(RESEARCH_COVERED_DIRECTIVE, /<research_covered>/);
  assert.match(RESEARCH_COVERED_DIRECTIVE, /open question/);
  assert.match(RESEARCH_COVERED_DIRECTIVE, /never as a guess/);
  assert.ok(!writerSystemPrompt({}).includes(RESEARCH_COVERED_DIRECTIVE));
  // One line, the same for every writer of a run.
  assert.equal(RESEARCH_COVERED_DIRECTIVE.split('\n').length, 1);
  assert.equal(writerSystemPrompt({ researchCovered: true }), on);
});

void test('writers with cross-file research also get the impact directive, in the shared system prompt', () => {
  assert.ok(writerSystemPrompt({ researchCovered: true }).includes(IMPACT_WRITER_DIRECTIVE));
  assert.ok(!writerSystemPrompt({}).includes(IMPACT_WRITER_DIRECTIVE));
});

void test('the text edit reads the findings as evidence and is told to keep their references', async () => {
  const seen: GenerateOptions[] = [];
  const generate = (options: GenerateOptions) => (seen.push(options), Promise.resolve('{"edits":[]}'));
  const drafts = [{ title: 'TTL', narrative: '`RedisStore.set` ignores the TTL [F1].' }];
  const source = '<diff_hunks>\n+  set(key: string, value: string, ttlSeconds: number): Promise<void>;\n</diff_hunks>';
  const research = '<research_findings>\n[F1] fact: RedisStore.set takes only key and value.\n</research_findings>';
  await refineExplanationText({ drafts, source, research, model: DEFAULT_CODEX_MODEL, generate });
  assert.match(seen[0].content, /<research_findings>[\s\S]*\[F1\]/);
  assert.ok(seen[0].systemPrompt.includes(RESEARCH_EDIT_RULE));
  assert.match(RESEARCH_EDIT_RULE, /\[F#\]/);
  assert.match(RESEARCH_EDIT_RULE, /keep the claim and the reference/);
  // Without research, the edit is as before.
  await refineExplanationText({ drafts, source, model: DEFAULT_CODEX_MODEL, generate });
  assert.ok(!seen[1].systemPrompt.includes(RESEARCH_EDIT_RULE));
  assert.doesNotMatch(seen[1].content, /<research_findings>/);
});

void test('on a large PR the text edit drops the research, never the whole edit', async () => {
  const seen: GenerateOptions[] = [];
  const generate = (options: GenerateOptions) => (seen.push(options), Promise.resolve('{"edits":[]}'));
  const drafts = [{ title: 'TTL', narrative: 'The TTL is set [F1].' }];
  // A diff that fits the budget alone, but not with the research beside it.
  const diff = `<diff_hunks>\n${'+x\n'.repeat(Math.floor((REVIEW_CONTEXT_BUDGET - 2000) / 3))}</diff_hunks>`;
  const research = `<research_findings>\n${'[F1] fact: a long finding.\n'.repeat(400)}</research_findings>`;
  await refineExplanationText({ drafts, source: diff, research, model: DEFAULT_CODEX_MODEL, generate });
  assert.equal(seen.length, 1, 'the edit still runs');
  assert.doesNotMatch(seen[0].content, /<research_findings>/);
  assert.ok(!seen[0].systemPrompt.includes(RESEARCH_EDIT_RULE));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGroundingMaterial,
  checkGrounding,
  coveredSentences,
  removeUngroundedSentences,
} from '../lib/explanation-grounding';
import { FINDINGS_SCOPE_RULE, FINDINGS_WRITER_DIRECTIVE } from '../lib/research-prompt';
import { groundExplanationSections, type GroundingPassOptions } from '../lib/explanation-grounding-pass';
import { explanationSteps, initialExplanationProgress, reduceExplanationProgress } from '../lib/explanation-progress';
import { emptyGroundingStats } from '../lib/explanation-grounding-pass';
import { readVerification, researchText, verificationNote } from '../lib/explanation-verification';
import { ResearchUnavailableError, type RawFindings, type ReadAtRev, type RunResearch } from '../lib/research-findings';
import {
  cacheQuestion,
  findingMaterial,
  openPoints,
  researchActivityNote,
  researchBudget,
  researchMode,
  RESEARCH_TIMEOUT_MS,
  sectionFindingMaterial,
  runTopicResearch,
  type ResearchTopicInput,
} from '../lib/research-pipeline';
import type { GenerateOptions } from '../lib/provider';

const HEAD = 'b'.repeat(40);
const BASE = 'a'.repeat(40);
const PR = { repo: 'acme/shop', baseSha: BASE, headSha: HEAD, title: 'Cache prices' };

const DIFF = `--- src/cache.ts (modified) [h1]
@@ -1,3 +1,3 @@
 export class PriceCache {
-  ttlMs = 60_000;
+  ttlMs = 300_000;
 }
`;
// Lines only research found: a caller outside the diff.
const FINDINGS = [
  {
    id: 'F1',
    kind: 'fact' as const,
    path: 'src/jobs/warm.ts',
    text: 'export function warmPrices(cache: PriceCache) {\n  cache.refreshAll();\n}',
  },
  { id: 'F2', kind: 'author-claim' as const, text: '' },
  { id: 'F3', kind: 'open-question' as const, text: '' },
];
const sources = { diff: [DIFF], findings: FINDINGS };
const material = buildGroundingMaterial(sources);

// ── [F#] enforcement ────────────────────────────────────────────────────────

void test('a finding reference must name a checked finding that is not an open question', () => {
  assert.deepEqual(
    checkGrounding('The TTL is five minutes, and `warmPrices` refreshes it nightly [F1].', material),
    []
  );
  const unknown = checkGrounding('A job refreshes it [F7].', material);
  assert.deepEqual(
    unknown.map((item) => [item.text, item.kind]),
    [['[F7]', 'finding']]
  );
  assert.match(unknown[0].reason ?? '', /no checked finding/);
  const question = checkGrounding('Nothing else reads the cache [F3].', material);
  assert.match(question[0].reason ?? '', /open question/);
  // Inside code it is code, not a reference.
  assert.deepEqual(checkGrounding('`ttlMs` is set.', material), []);
});

void test('an author claim must be credited to the author', () => {
  const stated = checkGrounding('The change fixes stale prices [F2].', material);
  assert.deepEqual(
    stated.map((item) => item.text),
    ['[F2]']
  );
  assert.match(stated[0].reason ?? '', /author claim stated as fact/);
  assert.deepEqual(checkGrounding('The description says the change fixes stale prices [F2].', material), []);
});

void test('names only a finding shows ground only where the finding is referenced', () => {
  const uncited = checkGrounding('A nightly job calls `warmPrices`.', material);
  assert.deepEqual(
    uncited.map((item) => item.text),
    ['warmPrices']
  );
  assert.match(uncited[0].reason ?? '', /reference the finding/);
  assert.deepEqual(checkGrounding('A nightly job calls `warmPrices` [F1].', material), []);
  // A reference to another finding does not ground it.
  assert.equal(checkGrounding('The description says a job calls `warmPrices` [F2].', material).length, 1);
  // Without findings, a name nowhere in the sources has no finding reason.
  assert.equal(checkGrounding('It calls `warmPrices`.', buildGroundingMaterial({ diff: [DIFF] }))[0].reason, undefined);
});

void test('removal takes the sentences with a bad reference and keeps the rest', () => {
  const text = 'The TTL is five minutes. A job refreshes it [F7]. The description says it fixes stale prices [F2].';
  const result = removeUngroundedSentences(text, material);
  assert.equal(result.removed, 1);
  assert.equal(result.text, 'The TTL is five minutes. The description says it fixes stale prices [F2].');
});

function stub(answers: (string | Error)[]) {
  const calls: GenerateOptions[] = [];
  const options: GroundingPassOptions = {
    model: 'claude-opus-5-5',
    generate: (call) => {
      calls.push(call);
      const answer = answers.shift();
      if (answer === undefined) throw new Error('unexpected call');
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
  return { calls, options };
}

void test('a bad reference gets one rewrite that lists it with its reason', async () => {
  const { calls, options } = stub([
    JSON.stringify({ narrative: 'The description says the change fixes stale prices [F2].' }),
  ]);
  const out = await groundExplanationSections(
    [{ draft: { narrative: 'The change fixes stale prices [F2].' }, sources }],
    options
  );
  assert.equal(calls.length, 1);
  assert.match(calls[0].content, /\[F2\] \(an author claim stated as fact/);
  assert.match(calls[0].content, /<finding id="F1" kind="fact">/);
  assert.equal(out.sections[0].narrative, 'The description says the change fixes stale prices [F2].');
  assert.deepEqual([out.stats.rewritten, out.stats.removed], [1, 0]);
});

void test('a rewrite that still fails, or fails to run, ends in removal', async () => {
  const draft = { narrative: 'The TTL is five minutes. A job calls `warmPrices` nightly. Nothing else reads it [F3].' };
  const still = stub([JSON.stringify({ narrative: draft.narrative })]);
  const kept = await groundExplanationSections([{ draft, sources }], still.options);
  assert.equal(kept.sections[0].narrative, 'The TTL is five minutes.');
  assert.equal(kept.stats.removed, 2);
  const broken = stub([new Error('rate limited')]);
  const removed = await groundExplanationSections([{ draft, sources }], broken.options);
  assert.equal(removed.sections[0].narrative, 'The TTL is five minutes.');
});

// ── Open points ─────────────────────────────────────────────────────────────

void test('open questions become open points, checked and capped', () => {
  const q = (claim: string, id = 'F9') => ({
    id,
    topicId: 'slide-1',
    claim,
    kind: 'open-question' as const,
    citations: [],
    checked: '',
  });
  const points = openPoints(
    [
      q('Does any caller rely on the old one-minute TTL?'),
      q('Does `refreshAll` hold a lock [F1]?'),
      q('Does `inventedHelper` still run?'),
      q('Does any caller rely on the old one-minute TTL?'),
      ...Array.from({ length: 8 }, (_, i) => q(`Question ${i}?`)),
    ],
    {
      diff: [DIFF],
      findings: findingMaterial([{ id: 'F1', kind: 'fact', path: 'src/jobs/warm.ts', text: '  cache.refreshAll();' }]),
    }
  );
  assert.equal(points.length, 6);
  assert.equal(points[0], 'Does any caller rely on the old one-minute TTL?');
  // References are stripped, a name no source shows drops the point, repeats go.
  assert.equal(points[1], 'Does `refreshAll` hold a lock?');
  assert.ok(!points.some((point) => point.includes('inventedHelper')));
});

// ── Verification note ───────────────────────────────────────────────────────

const base = { head: HEAD, base: BASE, context: {}, grounding: { ...emptyGroundingStats(), checked: 2, grounded: 2 } };

void test('the verification note says what research did, from its counts', () => {
  const run = {
    topics: 3,
    planned: 3,
    lookups: 41,
    kept: 9,
    dropped: 2,
    downgraded: 0,
    callers: ['PriceCache.get', 'warmPrices'],
  };
  assert.equal(
    researchText(run),
    'Researched 3 topics with 41 lookups; 9 findings kept, 2 dropped; callers checked for PriceCache.get, warmPrices'
  );
  const note = verificationNote({ ...base, research: true, researchRun: run });
  assert.match(note, /^Read head bbbbbbb against base aaaaaaa, with the diff\. Researched 3 topics with 41 lookups;/);
  assert.ok(!note.includes('no research step'));
  assert.equal(
    researchText({ topics: 1, planned: 1, lookups: 1, kept: 1, dropped: 0, downgraded: 1 }),
    'Researched 1 topic with 1 lookup; 1 finding kept, 0 dropped, 1 uncited fact left as open points'
  );
  assert.equal(
    researchText({ topics: 2, planned: 4, lookups: 20, kept: 3, dropped: 0, downgraded: 0, skipped: 'timeout' }),
    'Researched 2 of 4 topics with 20 lookups; 3 findings kept, 0 dropped; stopped at the 2-minute limit'
  );
  const skipped = { topics: 0, planned: 2, lookups: 0, kept: 0, dropped: 0, downgraded: 0 };
  assert.equal(researchText({ ...skipped, skipped: 'unavailable' }), 'Research was unavailable, so it was skipped');
  assert.equal(
    researchText({ ...skipped, skipped: 'timeout' }),
    'Research was skipped: it ran past its 2-minute limit'
  );
  // Off: as before.
  assert.match(verificationNote(base), /No research step/);
});

void test('a saved research summary is read fail closed', () => {
  const saved = readVerification({
    ...base,
    research: true,
    researchRun: {
      topics: 2,
      planned: 2,
      lookups: 5,
      kept: 1,
      dropped: 0,
      downgraded: 0,
      callers: ['ok', 'bad name;', 4],
      skipped: 'nope',
    },
  });
  assert.deepEqual(saved?.researchRun, {
    topics: 2,
    planned: 2,
    lookups: 5,
    kept: 1,
    dropped: 0,
    downgraded: 0,
    callers: ['ok'],
  });
  assert.equal(readVerification({ ...base, research: true, researchRun: { topics: -1 } })?.researchRun, undefined);
});

// ── Pipeline wiring ─────────────────────────────────────────────────────────

const FILE = 'export class PriceCache {\n  ttlMs = 300_000;\n}\n';
const readAtRev: ReadAtRev = (repo, path, rev) =>
  Promise.resolve(path === 'src/cache.ts' && rev === HEAD ? FILE : undefined);
const topics: ResearchTopicInput[] = [
  {
    id: 'slide-1',
    title: 'TTL',
    narrativeBrief: 'Why five minutes.',
    files: ['src/cache.ts'],
    openQuestions: ['Who reads ttlMs?'],
  },
  { id: 'slide-2', title: 'Docs', narrativeBrief: 'Docs.', files: ['README.md'] },
  {
    id: 'slide-3',
    title: 'Warm',
    narrativeBrief: 'Warm.',
    files: ['src/cache.ts'],
    openQuestions: ['Is warmAll reachable?'],
  },
];
const answer = (findings: unknown[], lookups = 4): RawFindings => ({
  output: JSON.stringify({ findings }),
  lookups,
  callersChecked: ['PriceCache'],
});
const fact = {
  id: 'F1',
  claim: 'The TTL is five minutes.',
  kind: 'fact',
  citations: [{ repo: 'acme/shop', path: 'src/cache.ts', rev: HEAD, startLine: 2, endLine: 2 }],
  checked: 'read',
};

void test('research runs per topic with questions, checks findings and numbers them across topics', async () => {
  const seen: string[] = [];
  const runResearch: RunResearch = (topic, questions, options) => {
    seen.push(`${topic.id}:${questions.join('|')}:${options.maxLookups}`);
    assert.match(options.systemPrompt, /AGENTS\.md/);
    assert.match(options.content, /<open_questions>/);
    return Promise.resolve(
      topic.id === 'slide-1'
        ? answer([
            fact,
            { id: 'F2', claim: 'Who else reads it?', kind: 'open-question' },
            { ...fact, id: 'F3', citations: [{ ...fact.citations[0], startLine: 9, endLine: 9 }] },
          ])
        : answer([
            { ...fact, claim: 'Uncited.', citations: [] },
            { id: 'F2', claim: 'The description says it is faster.', kind: 'author-claim' },
          ])
    );
  };
  const events: string[] = [];
  const outcome = await runTopicResearch({
    topics,
    pr: PR,
    deps: { runResearch, readAtRev },
    onEvent: (event) => events.push(event.type),
  });
  // The topic with no open questions is not researched; budgets follow the plan's size.
  assert.deepEqual(seen.sort(), ['slide-1:Who reads ttlMs?:15', 'slide-3:Is warmAll reachable?:15']);
  assert.deepEqual(outcome.summary, {
    topics: 2,
    planned: 2,
    lookups: 8,
    kept: 4,
    dropped: 1,
    downgraded: 1,
    calls: 2,
    callers: ['PriceCache'],
  });
  assert.deepEqual(
    (outcome.findings.get('slide-1') ?? []).map((f) => [f.id, f.kind]),
    [['F1', 'fact']]
  );
  assert.deepEqual(
    (outcome.findings.get('slide-3') ?? []).map((f) => [f.id, f.kind]),
    [['F4', 'author-claim']]
  );
  assert.deepEqual(outcome.sources.get('slide-1'), [
    { id: 'F1', kind: 'fact', path: 'src/cache.ts', text: '  ttlMs = 300_000;' },
  ]);
  assert.deepEqual(
    outcome.openQuestions.map((f) => [f.id, f.claim]),
    [
      ['F2', 'Who else reads it?'],
      ['F3', 'Uncited.'],
    ]
  );
  assert.deepEqual(events, ['start', 'progress', 'progress', 'finish']);
  assert.equal(researchActivityNote(outcome.summary), '2 topics · 8 lookups · 4 findings · 1 dropped');
});

void test('research that runs past the limit is skipped; finished topics are kept', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const runResearch: RunResearch = (topic, _questions, options) =>
    topic.id === 'slide-1'
      ? Promise.resolve(answer([fact]))
      : new Promise((_, reject) =>
          options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        );
  // The limit passes once the first topic is checked, while the other still runs.
  let firstDone = () => {};
  const checked = new Promise<void>((resolve) => (firstDone = resolve));
  const running = runTopicResearch({
    topics,
    pr: PR,
    deps: { runResearch, readAtRev },
    onEvent: (event) => {
      if (event.type === 'progress') firstDone();
    },
  });
  await checked;
  t.mock.timers.tick(RESEARCH_TIMEOUT_MS);
  const partial = await running;
  assert.equal(partial.summary.skipped, 'timeout');
  assert.deepEqual([partial.summary.topics, partial.summary.planned], [1, 2]);
  assert.equal(partial.findings.get('slide-1')?.length, 1);
  // A call that ignores the signal does not hold writing either.
  const never: RunResearch = () => new Promise(() => {});
  const pending = runTopicResearch({ topics, pr: PR, deps: { runResearch: never, readAtRev } });
  t.mock.timers.tick(RESEARCH_TIMEOUT_MS);
  const none = await pending;
  assert.equal(none.summary.skipped, 'timeout');
  assert.equal(none.findings.size, 0);
  assert.equal(researchActivityNote(none.summary), 'Timed out; written without research');
});

void test('research that is unavailable or fails is skipped; cancellation still cancels', async () => {
  const unavailable = await runTopicResearch({ topics, pr: PR, deps: undefined });
  assert.equal(unavailable.summary.skipped, 'unavailable');
  const noTools: RunResearch = () => Promise.reject(new ResearchUnavailableError('No clone'));
  assert.equal(
    (await runTopicResearch({ topics, pr: PR, deps: { runResearch: noTools, readAtRev } })).summary.skipped,
    'unavailable'
  );
  const broken: RunResearch = () => Promise.resolve({ output: 'not json', lookups: 3 });
  const failed = await runTopicResearch({ topics, pr: PR, deps: { runResearch: broken, readAtRev } });
  assert.equal(failed.summary.skipped, 'failed');
  assert.equal(failed.findings.size, 0);
  const noQuestions = await runTopicResearch({ topics: [topics[1]], pr: PR, deps: { runResearch: broken, readAtRev } });
  assert.equal(noQuestions.summary.skipped, 'no-questions');
  const stop = new AbortController();
  const pending = runTopicResearch({
    topics,
    pr: PR,
    deps: { runResearch: () => new Promise(() => {}), readAtRev },
    signal: stop.signal,
  });
  stop.abort();
  await assert.rejects(pending);
});

void test('research runs 3 at a time', async () => {
  let running = 0;
  let most = 0;
  const many = Array.from({ length: 7 }, (_, i) => ({ ...topics[0], id: `slide-${i + 1}` }));
  const runResearch: RunResearch = async () => {
    most = Math.max(most, ++running);
    await Promise.resolve();
    running--;
    return answer([]);
  };
  const outcome = await runTopicResearch({ topics: many, pr: PR, deps: { runResearch, readAtRev } });
  assert.equal(most, 3);
  assert.equal(outcome.summary.topics, 7);
  assert.equal(researchBudget(1), 10);
  assert.equal(researchBudget(7), 25);
});

void test('the setting is Automatic unless Off, and Activity shows a research row after planning', () => {
  assert.equal(researchMode(undefined), 'automatic');
  assert.equal(researchMode('off'), 'off');
  assert.equal(researchMode('automatic'), 'automatic');
  let state = reduceExplanationProgress(initialExplanationProgress(), {
    type: 'plan',
    topics: [{ id: 'slide-1', title: 'A' }],
  });
  state = reduceExplanationProgress(state, { type: 'research', status: 'running', note: '2 topics · 0 lookups' });
  const steps = explanationSteps(state);
  const at = steps.findIndex((step) => step.id === 'research');
  assert.equal(steps[at - 1].id, 'plan');
  assert.deepEqual(
    [steps[at].title, steps[at].meta, steps[at].status],
    ['Research', '2 topics · 0 lookups', 'running']
  );
  state = reduceExplanationProgress(state, {
    type: 'research',
    status: 'skipped',
    note: 'Unavailable; written without research',
  });
  assert.equal(explanationSteps(state).find((step) => step.id === 'research')?.status, 'cancelled');
  assert.ok(!explanationSteps(initialExplanationProgress()).some((step) => step.id === 'research'));
});

void test('a reference right after the punctuation belongs to the sentence before it', () => {
  // Credited in the sentence it follows, so the author claim passes.
  assert.deepEqual(checkGrounding('The description says the change fixes stale prices. [F2]', material), []);
  assert.deepEqual(checkGrounding('A nightly job calls `warmPrices`. [F1] The TTL is five minutes.', material), []);
  // Removal takes the reference with its sentence.
  const result = removeUngroundedSentences('The TTL is five minutes. A job refreshes it. [F7] It is cached.', material);
  assert.equal(result.text, 'The TTL is five minutes. It is cached.');
});

void test('without findings, [F5] is text: never flagged or removed', () => {
  const plain = buildGroundingMaterial({ diff: [DIFF] });
  const text = 'Pressing [F5] now reloads the page.';
  assert.deepEqual(checkGrounding(text, plain), []);
  assert.deepEqual(removeUngroundedSentences(text, plain), { text, removed: 0 });
  // A link is never a reference, findings or not.
  assert.deepEqual(checkGrounding('See [F7](https://example.com).', material), []);
});

void test('every section checks references against every finding in the explanation', () => {
  const all = [
    { id: 'F1', kind: 'fact' as const },
    { id: 'F2', kind: 'open-question' as const },
  ];
  // A section research found nothing for: no lines of its own, but the ids are known.
  const bare = buildGroundingMaterial({ diff: [DIFF], findings: sectionFindingMaterial(all, undefined) });
  assert.deepEqual(
    checkGrounding('A job refreshes it [F9].', bare).map((item) => item.text),
    ['[F9]']
  );
  assert.match(checkGrounding('Nothing else reads it [F2].', bare)[0].reason ?? '', /open question/);
  assert.deepEqual(checkGrounding('The TTL is five minutes [F1].', bare), []);
  // Another section's lines never ground names here, referenced or not.
  const own = sectionFindingMaterial(all, [
    { id: 'F1', kind: 'fact', path: 'src/jobs/warm.ts', text: 'warmPrices();' },
  ]);
  assert.deepEqual(
    own.map((finding) => [finding.id, finding.text]),
    [
      ['F1', 'warmPrices();'],
      ['F2', ''],
    ]
  );
  assert.equal(checkGrounding('A job calls `warmPrices` [F1].', bare).length, 1);
  assert.deepEqual(
    checkGrounding('A job calls `warmPrices` [F1].', buildGroundingMaterial({ diff: [DIFF], findings: own })),
    []
  );
});

void test('a run of references after the punctuation stays with the sentence before it', () => {
  const result = removeUngroundedSentences(
    'The TTL is five minutes. A job refreshes it. [F1] [F7] It is cached.',
    material
  );
  assert.equal(result.text, 'The TTL is five minutes. It is cached.');
  assert.deepEqual(checkGrounding('The description says it fixes stale prices. [F1] [F2]', material), []);
});

// ── Citation scope ──────────────────────────────────────────────────────────

const PORT_DIFF = `--- src/config/port.ts (modified) [h1]
@@ -1,4 +1,4 @@
-export function parsePort(value: string | undefined): number {
+export function parsePort(value: string | undefined): number | undefined {
   const port = Number(value);
-  if (!Number.isInteger(port) || port <= 0) throw new Error(\`Invalid port: \${value}\`);
+  if (!Number.isInteger(port) || port <= 0) return undefined;
`;
const SERVER = [
  "import { createServer } from 'node:http';",
  "import { parsePort } from './config/port';",
  '',
  'export function start(env: Record<string, string | undefined>) {',
  '  const port = parsePort(env.PORT);',
  '  const admin = port + 1;',
  '  createServer().listen(port);',
  '  createServer().listen(admin);',
  '  return { port, admin };',
];
const portMaterial = buildGroundingMaterial({
  diff: [PORT_DIFF],
  findings: [
    { id: 'F2', kind: 'fact', path: 'src/server.ts', text: SERVER.slice(3, 5).join('\n') },
    { id: 'F3', kind: 'fact', path: 'src/server.ts', text: SERVER.slice(4, 9).join('\n') },
    { id: 'F4', kind: 'author-claim', text: '' },
  ],
});

void test('a reference covers the sentences before it in its paragraph, back to the previous reference', () => {
  const caller =
    'The only caller is `start` in `src/server.ts` [F2]. It does not check for `undefined`. It calculates `admin = port + 1`, which gives `NaN`. Then it passes both values to `listen` [F3].';
  assert.deepEqual(
    coveredSentences(caller).map(({ cover }) => cover.refs),
    [['F2'], ['F3'], ['F3'], ['F3']]
  );
  assert.deepEqual(checkGrounding(caller, portMaterial), []);
  // In a list item too.
  assert.deepEqual(checkGrounding(`- ${caller}`, portMaterial), []);

  const legacy = buildGroundingMaterial({
    diff: [
      '--- src/export/legacy.ts (modified) [h1]\n@@ -1 +1 @@\n+export function legacyExport(rows: Row[]): string {\n',
    ],
    findings: [
      {
        id: 'F1',
        kind: 'fact',
        path: 'tests/legacy.test.ts',
        text: "import { legacyExport } from '../src/export/legacy';\n\nassert.equal(legacyExport([{ cells: ['a', 'b'] }]), 'a;b');",
      },
    ],
  });
  const reach = 'But at the head commit, only a test calls `legacyExport`. No application code imports it [F1].';
  assert.deepEqual(
    coveredSentences(reach).map(({ cover }) => cover.refs),
    [['F1'], ['F1']]
  );
  assert.deepEqual(checkGrounding(reach, legacy), []);
  // A name only the finding shows, in the first sentence: covered by the [F1] after it.
  assert.deepEqual(checkGrounding('Only `tests/legacy.test.ts` calls it. Nothing else does [F1].', legacy), []);
  assert.equal(checkGrounding('Only `tests/legacy.test.ts` calls it. Nothing else does.', legacy).length, 1);
});

void test('sentences after the last reference, or in a block without one, are not covered', () => {
  const after = 'Then it passes both values to `listen` [F3]. Thus a bad `PORT` no longer fails early.';
  assert.deepEqual(
    checkGrounding(after, portMaterial).map((item) => item.text),
    ['PORT']
  );
  // Another paragraph or list item is another block.
  const blocks = 'Then it passes both values to `listen` [F3].\n\n- Thus a bad `PORT` no longer fails early.';
  assert.deepEqual(
    checkGrounding(blocks, portMaterial).map((item) => item.text),
    ['PORT']
  );
});

void test('crediting the author anywhere in a covered span credits all of it', () => {
  assert.deepEqual(
    checkGrounding('The description says ports are optional now. It ships today [F4].', portMaterial),
    []
  );
  assert.equal(checkGrounding('Ports are optional now. It ships today [F4].', portMaterial).length, 1);
});

void test('removing a bad reference takes the covered sentences that need it, and keeps the ones that do not', () => {
  const text = 'It reads `env.PORT`. It is called once. It ships today [F9].';
  const result = removeUngroundedSentences(text, portMaterial);
  // `env.PORT` is only in F3's lines, which [F9] does not give; "It is called once." needs nothing.
  assert.equal(result.text, 'It is called once.');
  assert.equal(result.removed, 2);
});

void test('the writer is told to end each finding-backed group with its reference, in every block that uses one', () => {
  assert.ok(FINDINGS_SCOPE_RULE.trim());
  assert.ok(FINDINGS_WRITER_DIRECTIVE.includes(FINDINGS_SCOPE_RULE));
});

void test('open points are cut to the length the export uses', () => {
  const claim = `Does any caller rely on it ${'y'.repeat(700)}?`;
  const [point] = openPoints(
    [{ id: 'F1', topicId: 'slide-1', claim, kind: 'open-question', citations: [], checked: '' }],
    { diff: [DIFF] }
  );
  assert.equal(point.length, 600);
  assert.ok(point.endsWith('…'));
});

// ── Web lookups ─────────────────────────────────────────────────────────────

const WEB_URL = 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Caching';
const webTopics: ResearchTopicInput[] = [
  { ...topics[0], openQuestions: ['[external] How long may a shared HTTP cache keep a response?'] },
  topics[2],
];

void test('only a call with an external question gets web lookups, and its web findings are checked against its pages', async () => {
  const calls: { topic: string; web: boolean; prompt: string }[] = [];
  const runResearch: RunResearch = (topic, _questions, options) => {
    calls.push({ topic: topic.id, web: options.web === true, prompt: options.systemPrompt });
    if (!options.web) return Promise.resolve(answer([]));
    return Promise.resolve({
      ...answer([
        {
          id: 'F1',
          kind: 'fact',
          claim: 'A shared cache may keep a response until it is stale.',
          citations: [],
          web: [{ url: WEB_URL, quote: 'a shared cache stores the response until it becomes stale' }],
          checked: 'read the caching guide',
        },
        {
          id: 'F2',
          kind: 'fact',
          claim: 'A shared cache keeps a response forever.',
          citations: [],
          web: [{ url: WEB_URL, quote: 'a shared cache keeps the response forever' }],
          checked: 'guessed',
        },
      ]),
      web: {
        pages: [{ url: WEB_URL, finalUrl: WEB_URL, text: 'In short, a shared cache stores the response until it becomes stale.' }],
        searches: 1,
        refused: 2,
        refusals: ['"PriceCache" names something in this repository', '"warmAll" names something in this repository'],
      },
    });
  };
  const outcome = await runTopicResearch({
    topics: webTopics,
    pr: PR,
    deps: { runResearch, readAtRev },
    web: { available: true },
  });
  const byTopic = new Map(calls.map((call) => [call.topic, call]));
  assert.equal(byTopic.get('slide-1')?.web, true);
  assert.match(byTopic.get('slide-1')?.prompt ?? '', /web_fetch/);
  assert.equal(byTopic.get('slide-3')?.web, false);
  assert.doesNotMatch(byTopic.get('slide-3')?.prompt ?? '', /web_fetch/);
  assert.deepEqual(
    (outcome.findings.get('slide-1') ?? []).map((finding) => finding.web?.[0].url),
    [WEB_URL]
  );
  assert.equal(outcome.summary.dropped, 1);
  assert.deepEqual(outcome.summary.web, {
    searches: 1,
    pages: 1,
    refused: 2,
    refusals: ['"PriceCache" names something in this repository', '"warmAll" names something in this repository'],
  });
  // Activity lists every reason the check gave.
  assert.match(researchActivityNote(outcome.summary), /PriceCache[\s\S]*warmAll/);
  assert.match(researchActivityNote(outcome.summary), /web/);
  assert.match(researchText(outcome.summary), /web/);
  // Saved and read back, the web counts survive; malformed ones are dropped.
  const base = { context: {}, grounding: emptyGroundingStats() };
  assert.deepEqual(readVerification({ ...base, research: true, researchRun: outcome.summary })?.researchRun?.web, outcome.summary.web);
  assert.equal(
    readVerification({ ...base, research: true, researchRun: { ...outcome.summary, web: { searches: -1 } } })?.researchRun?.web,
    undefined
  );
});

void test('a provider that cannot run checked web lookups researches external questions without them, and says so', async () => {
  const webs: boolean[] = [];
  const runResearch: RunResearch = (_topic, _questions, options) => {
    webs.push(options.web === true);
    return Promise.resolve(answer([fact]));
  };
  const outcome = await runTopicResearch({
    topics: webTopics,
    pr: PR,
    deps: { runResearch, readAtRev },
    web: { available: false, reason: 'Codex’s web search cannot be checked by Gnosis before it runs' },
  });
  assert.deepEqual(webs, [false, false]);
  assert.equal(outcome.summary.web, undefined);
  assert.ok(outcome.summary.webSkipped);
  assert.match(researchActivityNote(outcome.summary), /no web lookups/);
  assert.match(researchText(outcome.summary), /no web lookups/);
});

void test('an external question’s cached answer is not reused across runs with and without web lookups', () => {
  const external = '[external] How long may a shared HTTP cache keep a response?';
  assert.notEqual(cacheQuestion(external, true), cacheQuestion(external, false));
  assert.equal(cacheQuestion('Who reads ttlMs?', true), cacheQuestion('Who reads ttlMs?', false));
});

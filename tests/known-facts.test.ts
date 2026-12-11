import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkCountClaims,
  computeKnownFacts,
  countClaims,
  factSource,
  FACT_PLACEHOLDER_NAMES,
  fillFactPlaceholders,
  KNOWN_FACTS_DIRECTIVE,
  verifyProseCounts,
  type KnownFactsInput,
} from '../lib/known-facts';
import { buildGroundingMaterial, checkGrounding, removeUngroundedSentences } from '../lib/explanation-grounding';
import {
  emptyGroundingStats,
  groundedDraft,
  groundExplanationSections,
  groundingActivityNote,
  GROUNDING_REWRITE_DIRECTIVE,
  addGroundingStats,
  type GroundingPassOptions,
} from '../lib/explanation-grounding-pass';
import {
  BRIEF_DIRECTIVE,
  BRIEF_TIGHTEN_DIRECTIVE,
  briefActivityNote,
  checkBrief,
  type ExplanationBrief,
} from '../lib/explanation-brief';
import { fillBriefFacts, writeExplanationBrief } from '../lib/explanation-brief-pass';
import { REVIEW_PROSE_DIRECTIVE } from '../lib/review-overview';
import { plannerSystem, writerSystemPrompt } from '../lib/agent';
import type { GenerateOptions } from '../lib/provider';
import {
  claimTallies,
  factsArm,
  factsRunCost,
  formatFactsReport,
  newMisleads,
  withoutFactsDirective,
  type FactsRun,
} from '../scripts/comprehension-eval/facts';
import { parseComprehensionArgs } from '../scripts/comprehension-eval/cli';
import { renderDocument } from '../scripts/comprehension-eval/brief';
import type { GradedRun } from '../scripts/comprehension-eval/metrics';
import { fixtureBrief } from './fixtures/explanation-brief';

const INPUT: KnownFactsInput = {
  files: [
    { path: 'src/queue/dispatch.ts', status: 'modified', additions: 12, deletions: 3 },
    { path: 'src/queue/slots.ts', status: 'added', additions: 40, deletions: 0 },
    { path: 'lib/legacy.ts', status: 'deleted', additions: 0, deletions: 20 },
    { path: 'tests/queue.test.ts', status: 'added', additions: 30, deletions: 0 },
    { path: 'package.json', status: 'modified', additions: 1, deletions: 1 },
  ],
  commits: 3,
  headSha: '0123456789abcdef0123456789abcdef01234567',
  hunkTags: ['concurrency', 'behaviour', 'concurrency', 'tests'],
  sections: 3,
};
const facts = computeKnownFacts(INPUT);

// ── The facts ──────────────────────────────────────────────────────────────────────

void test('the facts come from the data: files, lines, test files, folders, commits, head, tags and sections', () => {
  assert.deepEqual(facts.files, { changed: 5, added: 2, removed: 1, renamed: 0, modified: 2 });
  assert.deepEqual(facts.lines, { added: 83, removed: 24 });
  // The shared test signal (lib/file-kinds.ts): tests/queue.test.ts only.
  assert.deepEqual(facts.testFiles, { changed: 1, added: 1, removed: 0 });
  assert.deepEqual(facts.modules, { names: ['lib', 'src', 'tests'], source: 'folders' });
  assert.ok(facts.moduleCounts.includes(3) && facts.moduleCounts.includes(4), 'with and without the root');
  assert.equal(facts.commits, 3);
  assert.equal(facts.tags?.concurrency, 2);
  assert.equal(facts.sections, 3);
});

void test('unknown data stays unknown: no commits, head or tags are guessed', () => {
  const local = computeKnownFacts({ files: INPUT.files });
  assert.equal(local.commits, undefined);
  assert.equal(local.headSha, undefined);
  assert.equal(local.tags, undefined);
  assert.equal(local.sections, undefined);
  assert.equal(computeKnownFacts({ files: INPUT.files, commits: 0, headSha: 'main' }).commits, undefined);
  // The dependency graph's modules win over folders when present.
  assert.deepEqual(computeKnownFacts({ files: INPUT.files, modules: ['queue', 'queue', 'legacy'] }).modules, {
    names: ['queue', 'legacy'],
    source: 'graph',
  });
});

void test('the files an explanation covers are a second right count', () => {
  const included = computeKnownFacts({ ...INPUT, includedPaths: ['src/queue/dispatch.ts', 'src/queue/slots.ts'] });
  assert.equal(included.included?.changed, 2);
  assert.deepEqual(checkCountClaims('The PR changes 2 files.', included), []);
  assert.deepEqual(checkCountClaims('The PR changes 5 files.', included), []);
  assert.equal(checkCountClaims('The PR changes 4 files.', included).length, 1);
});

// ── Placeholders ───────────────────────────────────────────────────────────────────

void test('placeholders are filled from the facts, with "1 files" read as "1 file"', () => {
  const out = fillFactPlaceholders(
    'The PR changes {{files_changed}} files and adds {{test_files_added}} tests in {{commits}} commits at {{head_sha}}.',
    facts
  );
  assert.equal(out.text, 'The PR changes 5 files and adds 1 test in 3 commits at 0123456.');
  assert.equal(out.filled, 4);
  assert.equal(
    fillFactPlaceholders('{{ hunks_tagged_concurrency }} hunks need a close look.', facts).text,
    '2 hunks need a close look.'
  );
});

void test('a placeholder that is a whole code span is filled without backticks; code is never filled', () => {
  const out = fillFactPlaceholders(
    'It touches `{{modules_touched}}` folders. The template `Hi {{name}}` stays.\n```\n{{files_changed}}\n```',
    facts
  );
  assert.equal(out.text, 'It touches 3 folders. The template `Hi {{name}}` stays.\n```\n{{files_changed}}\n```');
  assert.equal(out.filled, 1);
});

void test('an unknown placeholder, or one code cannot fill, stays for the grounding pass to remove', () => {
  const local = computeKnownFacts({ files: INPUT.files });
  const out = fillFactPlaceholders(
    'It has {{commits}} commits. It adds {{endpoints_added}} endpoints. It changes {{files_changed}} files.',
    local
  );
  assert.equal(out.text, 'It has {{commits}} commits. It adds {{endpoints_added}} endpoints. It changes 5 files.');
  const material = buildGroundingMaterial({ diff: ['+ x'] });
  const items = checkGrounding(out.text, material);
  assert.deepEqual(
    items.map((item) => [item.kind, item.text]),
    [
      ['placeholder', '{{commits}}'],
      ['placeholder', '{{endpoints_added}}'],
    ]
  );
  assert.equal(removeUngroundedSentences(out.text, material).text, 'It changes 5 files.');
  // A placeholder in code is code, never an item.
  assert.deepEqual(
    checkGrounding('The template is `{{name}}`.', buildGroundingMaterial({ diff: ['+ "{{name}}"'] })),
    []
  );
});

// ── Count claims ───────────────────────────────────────────────────────────────────

void test('count claims about the whole diff are found and checked', () => {
  const cases: [string, string[]][] = [
    ['The PR changes 12 files across 3 modules.', ['12 files']],
    ['This change adds two new files, removes 1 file and renames 3 files.', ['3 files']],
    ['The PR changes 5 files and adds 2 test files.', ['2 test files']],
    ['12 files changed in total.', ['12 files changed']],
    ['The PR has 4 commits.', ['4 commits']],
    ['Across 2 commits, the PR moves the queue.', ['2 commits']],
    ['This explanation has 4 sections.', ['4 sections']],
    ['Overall, the diff touches 7 folders.', ['7 folders']],
  ];
  for (const [sentence, wrong] of cases)
    assert.deepEqual(
      checkCountClaims(sentence, facts).map((item) => item.text),
      wrong,
      sentence
    );
  // Right counts pass.
  for (const sentence of [
    'The PR changes 5 files.',
    'The PR adds 2 files and removes one file.',
    'The PR has 3 commits.',
    'The diff touches 3 top-level folders.',
    'This explanation has 3 sections.',
    'The change adds one test file.',
  ])
    assert.deepEqual(checkCountClaims(sentence, facts), [], sentence);
});

void test('a mismatch names the right value and the placeholder to write', () => {
  const [item] = checkCountClaims('The PR changes 12 files.', facts);
  assert.match(item.reason, /5 changed files/);
  assert.match(item.reason, /\{\{files_changed\}\}/);
});

void test('counts narrowed to part of the diff, quoted, in code, approximate or credited are left alone', () => {
  for (const sentence of [
    'The PR adds 3 files in the fixture folder.',
    'The PR adds 3 files to `fixtures/`.',
    'The PR changes 3 Python files.',
    'The PR changes 9 migration files.',
    'It reads 3 files on startup.',
    'The script deletes 3 files on startup.',
    'The cleanup job removes 40 files each night.',
    'The PR touches about 12 files.',
    'The PR touches more than 12 files.',
    'The description says the PR changes 12 files.',
    'The PR changes `12` files.',
    'The log reads "the PR changes 12 files" after a run.',
    'For example, the PR changes 12 files when the flag is on.',
    'When 2 files change, the watcher reloads.',
    'The PR adds 3 endpoints.',
    'The PR adds 2 sections to the docs.',
    'The PR adds 2 modules.',
  ])
    assert.deepEqual(countClaims(sentence).length ? checkCountClaims(sentence, facts) : [], [], sentence);
  assert.deepEqual(countClaims('The PR adds 3 files in the fixture folder.'), []);
  assert.deepEqual(countClaims('The PR adds 3 endpoints.'), []);
});

void test('test cases are not counted: only "N tests" with no test file touched is wrong', () => {
  assert.deepEqual(checkCountClaims('The PR adds 4 new tests.', facts), []);
  const none = computeKnownFacts({ files: INPUT.files.filter((file) => !file.path.startsWith('tests/')) });
  assert.match(checkCountClaims('The PR adds 4 new tests.', none)[0].reason, /no test files/);
});

void test('commits and sections are checked only when known', () => {
  const local = computeKnownFacts({ files: INPUT.files });
  assert.deepEqual(checkCountClaims('The PR has 9 commits.', local), []);
  assert.deepEqual(checkCountClaims('This explanation has 9 sections.', local), []);
  const alternatives = computeKnownFacts({ ...INPUT, sections: 4, sectionAlternatives: [3] });
  assert.deepEqual(checkCountClaims('This explanation has 3 sections.', alternatives), []);
});

void test('prose counts are read sentence by sentence, outside fenced blocks', () => {
  const verdicts = verifyProseCounts(
    'The PR changes 5 files. It also has 9 commits.\n\n```\nThe PR changes 12 files.\n```\n\n- The PR has 9 commits.',
    facts
  );
  assert.deepEqual(
    verdicts.map((verdict) => [verdict.claim.text, verdict.correct]),
    [
      ['5 files', true],
      ['9 commits', false],
    ]
  );
});

// ── The grounding pass ─────────────────────────────────────────────────────────────

const DIFF =
  '--- src/queue/dispatch.ts\n+export async function dispatch(command) {\n+  const slot = await queue.acquire();\n';
const sources = { diff: [DIFF], facts: factSource(facts) };

function stub(answers: (string | Error)[]) {
  const calls: GenerateOptions[] = [];
  const options: GroundingPassOptions = {
    model: 'claude-opus-5-5',
    generate: (call) => {
      calls.push(call);
      const answer = answers.shift();
      if (answer === undefined) return Promise.reject(new Error('unexpected call'));
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
  return { calls, options };
}

void test('the pass fills placeholders with no model call, and counts them', async () => {
  const { calls, options } = stub([]);
  const result = await groundExplanationSections(
    [
      {
        draft: {
          title: 'Queue slots',
          narrative: 'The PR changes {{files_changed}} files. `dispatch` waits for a slot.',
          reviewChecks: [{ text: 'Check the {{sections}} sections.' }],
        },
        sources,
      },
    ],
    options
  );
  assert.equal(calls.length, 0);
  assert.equal(result.sections[0].narrative, 'The PR changes 5 files. `dispatch` waits for a slot.');
  assert.equal(result.sections[0].reviewChecks[0].text, 'Check the 3 sections.');
  assert.deepEqual(result.stats, { ...emptyGroundingStats(), checked: 1, grounded: 1, filled: 2 });
});

void test('an unfillable placeholder removes its sentence without a rewrite, fail closed', async () => {
  const { calls, options } = stub([]);
  const result = await groundExplanationSections(
    [{ draft: { narrative: 'It adds {{endpoints_added}} endpoints. `dispatch` waits for a slot.' }, sources }],
    options
  );
  assert.equal(calls.length, 0);
  assert.equal(result.sections[0].narrative, '`dispatch` waits for a slot.');
  assert.equal(result.stats.unfilled, 1);
  assert.equal(result.stats.removed, 1);
  assert.match(groundingActivityNote(result.stats) ?? '', /unknown fact/);
});

void test('a wrong count gets one rewrite that is told the right value; the fixed text is filled', async () => {
  const { calls, options } = stub([
    JSON.stringify({ narrative: 'The PR changes {{files_changed}} files. `dispatch` waits for a slot.' }),
  ]);
  const result = await groundExplanationSections(
    [{ draft: { narrative: 'The PR changes 12 files. `dispatch` waits for a slot.' }, sources }],
    options
  );
  assert.equal(calls.length, 1);
  assert.match(calls[0].content, /12 files \(code counted 5 changed files/);
  assert.equal(result.sections[0].narrative, 'The PR changes 5 files. `dispatch` waits for a slot.');
  assert.equal(result.stats.rewritten, 1);
  assert.equal(result.stats.miscounted, 1);
  assert.equal(result.stats.filled, 1);
  assert.equal(result.stats.removed, 0);
});

void test('a wrong count the rewrite keeps, or a failed rewrite, removes the sentence', async () => {
  const draft = { narrative: 'The PR changes 12 files. `dispatch` waits for a slot.' };
  for (const answer of [JSON.stringify(draft), new Error('timeout')]) {
    const { options } = stub([answer]);
    const result = await groundExplanationSections([{ draft, sources }], options);
    assert.equal(result.sections[0].narrative, '`dispatch` waits for a slot.');
    assert.equal(result.stats.removed, 1);
    assert.match(groundingActivityNote(result.stats) ?? '', /wrong count/);
  }
});

void test('without facts, counts are not checked; stats keep their old shape', async () => {
  const { calls, options } = stub([]);
  const result = await groundExplanationSections(
    [{ draft: { narrative: 'The PR changes 12 files.' }, sources: { diff: [DIFF] } }],
    options
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(result.stats, { ...emptyGroundingStats(), checked: 1, grounded: 1 });
  assert.deepEqual(addGroundingStats(result.stats, result.stats), {
    ...emptyGroundingStats(),
    checked: 2,
    grounded: 2,
  });
});

void test('a draft shown while writing is filled too', () => {
  const shown = groundedDraft({ narrative: 'The PR changes {{files_changed}} files. It has {{nope}} parts.' }, sources);
  assert.equal(shown.narrative, 'The PR changes 5 files.');
});

// ── The Brief ──────────────────────────────────────────────────────────────────────

void test('the Brief is filled, and a sentence with an unknown fact goes before any check', () => {
  const material = buildGroundingMaterial({ diff: [DIFF] });
  const brief: ExplanationBrief = fixtureBrief({
    lede: 'The PR changes {{files_changed}} files. It adds {{endpoints_added}} endpoints. Bursts no longer pile up.',
  });
  const out = fillBriefFacts(brief, material, factSource(facts));
  assert.equal(out.brief.lede, 'The PR changes 5 files. Bursts no longer pile up.');
  assert.equal(out.filled, 1);
  assert.equal(out.unfilled, 1);
});

void test('a wrong count in the Brief is a problem for the tighten rewrite, then removed', async () => {
  const material = buildGroundingMaterial({
    diff: ['+ export async function dispatch(command) {\n+  const slot = await queue.acquire();'],
    facts: factSource(facts),
  });
  const wrong = fixtureBrief({ lede: `${fixtureBrief().lede} The PR changes 12 files.` });
  const problems = checkBrief(wrong, 2, material);
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /counts that disagree/);
  const calls: GenerateOptions[] = [];
  const result = await writeExplanationBrief(
    {
      title: 'Bound the command queue',
      description: '',
      overview: 'The queue now has slots.',
      sections: [
        { title: 'Queue slots', narrative: 'Dispatch waits for a slot.' },
        { title: 'Adaptive batches', narrative: 'Batches shrink.' },
      ],
      sources: {
        diff: ['+ export async function dispatch(command) {\n+  const slot = await queue.acquire();'],
        facts: factSource(facts),
      },
    },
    {
      model: 'claude-opus-5-5',
      generate: (options) => {
        calls.push(options);
        // The tighten keeps the wrong count: the pass removes its sentence.
        return Promise.resolve(JSON.stringify(wrong));
      },
    }
  );
  assert.equal(calls.length, 2);
  assert.match(calls[1].content, /12 files \(code counted 5 changed files/);
  assert.ok('brief' in result);
  if ('brief' in result) {
    assert.ok(!result.brief.lede.includes('12 files'));
    assert.deepEqual(result.facts, { filled: 0, unfilled: 0, miscounted: 1 });
  }
  const note = briefActivityNote(fixtureBrief(), false, { filled: 2, unfilled: 0, miscounted: 1 });
  assert.match(note, /1 wrong count/);
  assert.match(note, /2 facts filled/);
});

// ── Prompts ────────────────────────────────────────────────────────────────────────

void test('the directive lists every placeholder, and sits in the shared system prompts', () => {
  for (const name of FACT_PLACEHOLDER_NAMES.filter((name) => !name.startsWith('hunks_tagged_')))
    assert.ok(KNOWN_FACTS_DIRECTIVE.includes(`{{${name}}}`), name);
  assert.ok(KNOWN_FACTS_DIRECTIVE.includes('{{hunks_tagged_<tag>}}'));
  assert.ok(FACT_PLACEHOLDER_NAMES.includes('hunks_tagged_security'));
  // Writers, the planner and the overview get it through the shared prose directive; the Brief through its own.
  assert.ok(REVIEW_PROSE_DIRECTIVE.includes(KNOWN_FACTS_DIRECTIVE));
  assert.ok(writerSystemPrompt({}).includes(KNOWN_FACTS_DIRECTIVE));
  assert.ok(plannerSystem().includes(KNOWN_FACTS_DIRECTIVE));
  assert.ok(BRIEF_DIRECTIVE.includes(KNOWN_FACTS_DIRECTIVE));
  // The fixes are told what to do with a listed count.
  assert.match(GROUNDING_REWRITE_DIRECTIVE, /listed count/);
  assert.match(BRIEF_TIGHTEN_DIRECTIVE, /wrong count/);
  // The same text for every writer and every PR: prompt caching holds.
  assert.equal(writerSystemPrompt({}), writerSystemPrompt({}));
  assert.ok(!/\d+ files/.test(KNOWN_FACTS_DIRECTIVE));
});

// ── The facts comparison (eval) ────────────────────────────────────────────────────

void test('the eval strips the directive for the "before" arm', () => {
  assert.ok(!withoutFactsDirective(writerSystemPrompt({})).includes('{{files_changed}}'));
  assert.ok(!withoutFactsDirective(BRIEF_DIRECTIVE).includes('KNOWN FACTS'));
  assert.equal(withoutFactsDirective('no directive here'), 'no directive here');
});

void test('the eval tallies count claims by place and reports the bar', () => {
  const explanation = {
    overview: 'The PR changes 12 files.',
    sections: [{ title: 'Slots', narrative: 'The PR has 3 commits.', checks: [], diffHunks: [] }],
  };
  const tallies = claimTallies(explanation, fixtureBrief({ lede: 'The PR changes 5 files.' }), facts);
  assert.deepEqual(
    [tallies.brief.correct, tallies.brief.checked, tallies.overview.wrong.length, tallies.sections.correct],
    [1, 1, 1, 1]
  );
  const graded = (wrong: boolean): GradedRun => ({
    caseId: 'a',
    run: 1,
    answers: [
      {
        id: 'q1',
        kind: 'what',
        answer: 'x',
        passages: [],
        verdict: wrong ? 'wrong' : 'correct',
        keyFacts: [],
        wrongFacts: [],
      },
    ],
    rendered: renderDocument('# Overview\n\nText.'),
  });
  const arm = (wrong: boolean, overview: string) =>
    factsArm({
      graded: graded(wrong),
      explanation: { overview, sections: [] },
      facts,
      grounding: { ...emptyGroundingStats(), checked: 1, filled: 2 },
    });
  const pass: FactsRun[] = [
    {
      caseId: 'a',
      run: 1,
      before: arm(false, 'The PR changes 12 files.'),
      after: arm(false, 'The PR changes 5 files.'),
    },
  ];
  const report = formatFactsReport(pass);
  assert.match(report, /Wrong diff counts after: 0\. Bar: 0\. pass/);
  assert.match(report, /New misleads after: 0\. Bar: 0\. pass/);
  const fail: FactsRun[] = [
    { caseId: 'a', run: 1, before: arm(false, 'x'), after: arm(true, 'The PR changes 12 files.') },
  ];
  assert.equal(newMisleads(fail).length, 1);
  assert.match(formatFactsReport(fail), /Wrong diff counts after: 1\. Bar: 0\. FAIL/);
  assert.ok(factsRunCost([2], 1).typical > 0);
});

void test('--facts parses, and refuses --brief and --update', () => {
  assert.equal(parseComprehensionArgs(['--facts', '--dry-run']).facts, true);
  assert.equal(parseComprehensionArgs([]).facts, false);
  assert.throws(() => parseComprehensionArgs(['--facts', '--brief']), /--facts runs without/);
});

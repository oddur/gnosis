import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { plannerSystem } from '../lib/agent';
import { buildIndexedHunks } from '../lib/diff-parse';
import { resolveDiffHunks } from '../lib/hunk-ownership';
import type { ReviewCheck } from '../lib/types';
import { BASELINE_RECIPE, shapeDirective } from '../lib/explanation-shape';
import { REVIEW_OVERVIEW_DIRECTIVE, SLIDE_NARRATIVE_DIRECTIVE } from '../lib/review-overview';
import {
  CASE_SETS,
  caseDiff,
  caseHunkCount,
  CHANGE_KINDS,
  loadComprehensionCase,
  loadComprehensionCases,
  MIN_CONTEXT_QUESTIONS,
  QUESTION_KINDS,
  REQUIRED_CHANGE_KINDS,
  type ComprehensionQuestion,
  weakKeyFact,
  briefQuestionSet,
  HIGH_LEVEL_KINDS,
  loadBriefQuestions,
} from '../scripts/comprehension-eval/cases';
import {
  briefRunCost,
  briefVerdict,
  formatBriefCost,
  formatBriefReport,
  overviewDocument,
  parseRubric,
  renderDocument,
  unansweredRun,
} from '../scripts/comprehension-eval/brief';
import {
  caseCost,
  estimatedTopics,
  formatCost,
  DEFAULT_PARALLEL,
  parseComprehensionArgs,
  runCost,
  selectCases,
} from '../scripts/comprehension-eval/cli';
import {
  finalVerdict,
  judgeContent,
  judgeRetryNote,
  keyFactsFound,
  namesFact,
  parseJudgeGrades,
  readJudgeGrades,
  readVerdict,
  scoreAnswers,
  ungraded,
  wrongFactsFound,
  type ScoredAnswer,
} from '../scripts/comprehension-eval/judge';
import { anchoredCheck } from '../scripts/comprehension-eval/pipeline';
import { caseRepoFiles, outsideDiffProblems } from '../scripts/comprehension-eval/repo';
import { materializeResearchCase } from '../scripts/research-eval-lib';
import { computeMetrics, formatReport, median, type GradedRun } from '../scripts/comprehension-eval/metrics';
import { isNotStated, NOT_STATED, parseReaderAnswers, readerContent } from '../scripts/comprehension-eval/reader';
import {
  countWords,
  FIRST_SCREEN_WORDS,
  markdownBlocks,
  readingCost,
  renderExplanation,
  type EvalExplanation,
} from '../scripts/comprehension-eval/render';
import { applyVariant, BASELINE_VARIANT, loadVariant, parseVariant } from '../scripts/comprehension-eval/variants';

// The comprehension eval (evals/README.md) is checked here without a model call: `npm run eval:comprehension` is what
// asks a model, and it is never run by tests.
const cases = loadComprehensionCases();
// The context set: cases whose key answers live outside the diff, run with --set context.
const contextCases = loadComprehensionCases(CASE_SETS.context);
const allCases = [...cases, ...contextCases];

void test('the cases validate, cover every required change kind, and every diff parses into hunks', () => {
  assert.ok(cases.length >= 8 && cases.length <= 10, `${cases.length} cases`);
  for (const kind of REQUIRED_CHANGE_KINDS)
    assert.ok(
      cases.some((item) => item.change === kind),
      `a ${kind} case`
    );
  for (const item of cases) {
    assert.ok(caseHunkCount(item) > 0, `${item.id}: the diff has hunks`);
    for (const kind of QUESTION_KINDS)
      assert.ok(
        item.questions.some((question) => question.kind === kind),
        `${item.id}: a ${kind} question`
      );
  }
});

void test('each expected answer names its own key facts and trips none of its wrong facts', () => {
  for (const item of allCases)
    for (const question of item.questions) {
      const found = keyFactsFound(question.expected, question.keyFacts);
      assert.ok(
        found.every(Boolean),
        `${item.id}/${question.id}: the expected answer names every key fact (${JSON.stringify(question.keyFacts)})`
      );
      assert.deepEqual(wrongFactsFound(question.expected, question.wrongFacts), [], `${item.id}/${question.id}`);
      for (const fact of question.keyFacts ?? [])
        for (const option of Array.isArray(fact) ? fact : [fact])
          assert.equal(weakKeyFact(option), undefined, `${item.id}/${question.id}: a specific key fact`);
    }
});

void test('the identifiers a case asks about are in its diff, not invented', () => {
  // Every `where` answer names code: at least one of its key facts' alternatives is in the diff.
  for (const item of allCases) {
    const diff = caseDiff(item).toLowerCase();
    for (const question of item.questions.filter((entry) => entry.kind === 'where'))
      for (const fact of question.keyFacts ?? [])
        assert.ok(
          (Array.isArray(fact) ? fact : [fact]).some((option) => diff.includes(option.toLowerCase())),
          `${item.id}/${question.id}: ${JSON.stringify(fact)} is in the diff`
        );
  }
});

void test('the context set: 6–8 cases apart from the default nine, each asking at least 3 questions that need context', () => {
  assert.equal(cases.length, 9, 'the default set is still the nine cases');
  assert.ok(contextCases.length >= 6 && contextCases.length <= 8, `${contextCases.length} context cases`);
  const defaultIds = new Set(cases.map((item) => item.id));
  for (const item of contextCases) {
    assert.ok(!defaultIds.has(item.id), `${item.id}: not in the default set`);
    assert.ok(CHANGE_KINDS.includes(item.change), item.id);
    assert.ok(caseHunkCount(item) > 0, `${item.id}: the diff has hunks`);
    // Its own diff, beside the case: never another eval's fixture.
    assert.equal(path.dirname(item.diffPath), path.join(CASE_SETS.context, 'diffs'), item.id);
    const needing = item.questions.filter((question) => question.needsContext);
    assert.ok(needing.length >= MIN_CONTEXT_QUESTIONS, `${item.id}: ${needing.length} questions need context`);
    assert.ok(needing.length < item.questions.length, `${item.id}: some questions are answered by the diff`);
    for (const question of needing) assert.ok(question.keyFacts?.length, `${item.id}/${question.id}: key facts`);
    for (const kind of QUESTION_KINDS)
      assert.ok(
        item.questions.some((question) => question.kind === kind),
        `${item.id}: a ${kind} question`
      );
  }
  // The default cases do not use the flag: their old code is in the diff.
  assert.ok(cases.every((item) => item.questions.every((question) => !question.needsContext)));
});

void test('each outside-diff fact is an identifier or value, absent from what the reader sees, and present in the base or head', () => {
  for (const item of contextCases) assert.deepEqual(outsideDiffProblems(item), [], item.id);
  // The check bites: a fact the diff shows, and a fact the repository lacks.
  const item = contextCases.find((entry) => entry.id === 'ledger-csv-export');
  assert.ok(item);
  const ask = (keyFacts: ComprehensionQuestion['keyFacts']) => ({
    ...item,
    questions: [{ ...item.questions[0], id: 'probe', needsContext: true, keyFacts }],
  });
  assert.deepEqual(outsideDiffProblems(ask(['escapeCsvField'])), [
    'ledger-csv-export/probe: "escapeCsvField" is in the diff',
  ]);
  assert.deepEqual(outsideDiffProblems(ask([['legacyCsvExport', 'RFC 4180']])), [
    'ledger-csv-export/probe: "RFC 4180" is in the diff',
  ]);
  assert.deepEqual(outsideDiffProblems(ask(['exportLedgerPdf'])), [
    'ledger-csv-export/probe: "exportLedgerPdf" is not in the base or head files',
  ]);
  // Every alternative must be in the repository, and none a common word, even one the repository holds.
  assert.deepEqual(outsideDiffProblems(ask([['legacyCsvExport', 'spreadsheet', 'flag is off']])), [
    'ledger-csv-export/probe: "spreadsheet" is a common word, not an identifier or value from the repository',
    'ledger-csv-export/probe: "flag is off" is a common word, not an identifier or value from the repository',
    'ledger-csv-export/probe: "flag is off" is not in the base or head files',
  ]);
  // The question's own text counts as shown: a fact it names gives the answer away.
  assert.deepEqual(
    outsideDiffProblems({
      ...item,
      questions: [
        {
          ...item.questions[0],
          id: 'probe',
          question: 'What does legacyCsvExport gate?',
          needsContext: true,
          keyFacts: ['legacyCsvExport'],
        },
      ],
    }),
    ['ledger-csv-export/probe: "legacyCsvExport" is in the diff']
  );
  // A file's path counts as in the repository: research can list it.
  assert.deepEqual(outsideDiffProblems(ask(['csv-export.test.ts'])), []);
  // A case with no needs-context question is not checked, so its repository is not even built.
  const unbuildable = { ...item, research: { context: { 'src/reports/csv-export.ts': 'x' } } };
  assert.throws(() => caseRepoFiles(unbuildable), /cannot be a context file/);
  assert.deepEqual(
    outsideDiffProblems({
      ...unbuildable,
      questions: item.questions.filter((question) => !question.needsContext),
    }),
    []
  );
  // Without its context files, the facts they held are nowhere.
  assert.ok(
    outsideDiffProblems({ ...item, research: { files: item.research?.files } }).some((problem) =>
      problem.includes('"exportLedgerXlsx" is not in the base or head files')
    )
  );
});

void test('the loader rejects a malformed case with the field it is about', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comprehension-cases-'));
  try {
    const good = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'fixtures/comprehension-eval/pagination-last-page.json'), 'utf8')
    ) as Record<string, unknown>;
    const write = (name: string, value: Record<string, unknown>) => {
      const file = path.join(dir, `${name}.json`);
      fs.writeFileSync(
        file,
        JSON.stringify({
          ...value,
          id: name,
          diffPath: path.join(__dirname, 'fixtures/shape-eval/bugfix-ts-pagination-last-page.diff'),
        })
      );
      return file;
    };
    assert.equal(loadComprehensionCase(write('fine', good)).questions.length, 6);
    const questions = good.questions as ComprehensionQuestion[];
    assert.throws(
      () => loadComprehensionCase(write('few', { ...good, questions: questions.slice(0, 5) })),
      /ask 6–8 questions/
    );
    assert.throws(
      () =>
        loadComprehensionCase(
          write('no-edge', {
            ...good,
            questions: [...questions.filter((q) => q.kind !== 'edge'), { ...questions[0], id: 'extra' }],
          })
        ),
      /no question of kind edge/
    );
    assert.throws(
      () => loadComprehensionCase(write('bad-kind', { ...good, change: 'feature' })),
      /"change" must be one of/
    );
    assert.throws(
      () => loadComprehensionCase(write('dup', { ...good, questions: [...questions.slice(0, 5), questions[0]] })),
      /"id" must be unique/
    );
    assert.throws(
      () =>
        loadComprehensionCase(
          write('fact', { ...good, questions: [{ ...questions[0], keyFacts: [[]] }, ...questions.slice(1)] })
        ),
      /key fact/
    );
    assert.throws(
      () =>
        loadComprehensionCase(
          write('flag', { ...good, questions: [{ ...questions[0], needsContext: 'yes' }, ...questions.slice(1)] })
        ),
      /"needsContext" must be true or false/
    );
    assert.throws(
      () =>
        loadComprehensionCase(
          write('flag-facts', {
            ...good,
            questions: [{ ...questions[0], needsContext: true, keyFacts: [] }, ...questions.slice(1)],
          })
        ),
      /names its outside-diff facts as key facts/
    );
    // Key facts that match almost any answer are refused: too short, or a common word.
    for (const weak of ['(', 'ab', 'now', 'Kept', '`now`', ' "Legacy" ', 'Unchanged'])
      assert.throws(
        () =>
          loadComprehensionCase(
            write('weak', {
              ...good,
              questions: [{ ...questions[0], keyFacts: [['Math.ceil', weak]] }, ...questions.slice(1)],
            })
          ),
        /matches almost any answer/,
        weak
      );
    // A bare number is specific: it matches only at word edges, so '4' never matches '40'.
    for (const number of ['4', '0', '8,000', '0.10']) assert.equal(weakKeyFact(number), undefined, number);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('key facts match at word edges, ignoring case, backticks and quotes', () => {
  assert.ok(namesFact('It now uses `Math.ceil`.', 'math.ceil'));
  assert.ok(namesFact('The limit was 40 rows.', '40'));
  assert.ok(!namesFact('The limit was 400 rows.', '40'));
  assert.ok(!namesFact('Items are kept', 'Item'));
  assert.ok(namesFact('returns [] at once', '[]'));
  assert.ok(namesFact('the "page: 1" result', 'page: 1'));
  assert.deepEqual(keyFactsFound('Err(SkuError::Item) and then Family', ['Item', ['Trailing', 'Family'], 'Result']), [
    true,
    true,
    false,
  ]);
  assert.deepEqual(wrongFactsFound('It held 32 rows', ['\\b32\\b', 'crash']), ['\\b32\\b']);
});

const question: ComprehensionQuestion = {
  id: 'q',
  kind: 'old-behaviour',
  question: 'What was the limit?',
  expected: '40 rows',
  keyFacts: ['40'],
  wrongFacts: ['\\b32\\b'],
};

void test('the deterministic rules: not stated wins, a correct answer without key facts is partial, wrong facts are only flagged', () => {
  const grade = (verdict: 'correct' | 'partial' | 'wrong' | 'not-stated') => ({ id: 'q', verdict, reason: '' });
  const answer = (text: string) => ({ id: 'q', answer: text, passages: [] });
  assert.equal(finalVerdict(question, answer('Not stated.'), grade('wrong')).verdict, 'not-stated');
  // Without the judge, "not stated" is unscored too: a failed judge leaves the whole case out of every rate.
  assert.equal(finalVerdict(question, answer('Not stated.'), undefined).verdict, undefined);
  assert.equal(finalVerdict(question, answer(''), undefined).verdict, undefined);
  const noFacts = finalVerdict(question, answer('It was smaller.'), grade('correct'));
  assert.equal(noFacts.verdict, 'partial');
  assert.match(noFacts.override ?? '', /none of the key facts/);
  assert.equal(finalVerdict(question, answer('It was 40.'), grade('correct')).verdict, 'correct');
  const flagged = finalVerdict(question, answer('40, though the comment says 32'), grade('correct'));
  assert.equal(flagged.verdict, 'correct');
  assert.deepEqual(flagged.wrongFacts, ['\\b32\\b']);
  assert.equal(finalVerdict(question, answer('It was 32.'), grade('wrong')).verdict, 'wrong');
  assert.equal(
    finalVerdict(question, answer('It was 40.'), undefined).verdict,
    undefined,
    'unscored without the judge'
  );
});

void test('sku empty-code: the right reasoning (an empty first part, not the default) grades correct', () => {
  const emptyCode = selectCases(cases, ['sku-parse-result'])[0].questions.find((entry) => entry.id === 'empty-code');
  assert.ok(emptyCode);
  // "".split('-') yields Some(""), so unwrap_or_default never takes its default; the empty family fails the length check.
  assert.match(emptyCode.expected, /never falls back/);
  const right = {
    id: emptyCode.id,
    answer:
      'Err(SkuError::Family): splitting "" on \'-\' gives one empty part, so the family is empty and fails the length check.',
    passages: [],
  };
  const result = finalVerdict(emptyCode, right, { id: emptyCode.id, verdict: 'correct', reason: '' });
  assert.equal(result.verdict, 'correct');
  assert.deepEqual(result.wrongFacts, []);
  // The old wrong reasoning, and a wrong variant, are flagged for a person to check.
  assert.equal(wrongFactsFound('unwrap_or_default returns the default empty string', emptyCode.wrongFacts).length, 1);
  assert.equal(wrongFactsFound('It returns Err(SkuError::Item).', emptyCode.wrongFacts).length, 1);
});

void test('a bare number counts as a key fact: "Before: 4 … after: 3" is correct', () => {
  const thirty = selectCases(cases, ['pagination-last-page'])[0].questions.find((entry) => entry.id === 'thirty-items');
  assert.ok(thirty);
  const answer = { id: thirty.id, answer: 'Before: 4, after: 3.', passages: [] };
  const result = finalVerdict(thirty, answer, { id: thirty.id, verdict: 'correct', reason: '' });
  assert.equal(result.verdict, 'correct');
  assert.deepEqual(result.keyFacts, [true, true]);
  // 40 and 30 are not 4 and 3.
  assert.deepEqual(keyFactsFound('Before: 40, after: 30.', thirty.keyFacts), [false, false]);
});

void test('the reader and judge replies parse, and a skipped question reads as not stated', () => {
  const questions = [question, { ...question, id: 'r' }];
  const answers = parseReaderAnswers(
    '```json\n{"answers":[{"id":"q","answer":"40 rows","passages":["p2","X9",3]}]}\n```',
    questions
  );
  assert.deepEqual(answers, [
    { id: 'q', answer: '40 rows', passages: ['P2'] },
    { id: 'r', answer: NOT_STATED, passages: [] },
  ]);
  assert.ok(
    isNotStated('"Not stated."') && isNotStated('not stated: the explanation does not say') && !isNotStated('40')
  );
  assert.throws(() => parseReaderAnswers('{"text":"no"}', questions), /no "answers" list/);
  assert.match(readerContent('[P1] # Overview', questions), /<questions>\n- q: What was the limit\?/);

  const grades = parseJudgeGrades(
    '{"grades":[{"id":"q","verdict":"correct","reason":"ok"},{"id":"r","verdict":"maybe"}]}',
    [question]
  );
  assert.equal(grades.get('q')?.verdict, 'correct');
  assert.throws(() => parseJudgeGrades('{"grades":[{"id":"q","verdict":"maybe"}]}', [question]), /did not grade q/);
  // Grades built as the eval builds them: the judge must grade every question.
  const both = parseJudgeGrades(
    '{"grades":[{"id":"q","verdict":"correct","reason":"ok"},{"id":"r","verdict":"wrong","reason":"x"}]}',
    questions
  );
  assert.deepEqual(
    scoreAnswers(questions, answers, both).map((item) => item.verdict),
    ['correct', 'not-stated']
  );
  // The judge failed: every answer is unscored, "not stated" included.
  assert.deepEqual(
    scoreAnswers(questions, answers, undefined).map((item) => item.verdict),
    [undefined, undefined]
  );
});

void test("the judge's reply is read leniently, and the retry asks only for what is left", () => {
  const thumbs = selectCases(cases, ['thumbnail-cancel'])[0].questions;
  const ids = thumbs.map((entry) => entry.id);
  // A verdict in other words, an id in other case or with underscores, and the question's id under another key.
  const reply = JSON.stringify({
    grades: [
      { id: 'what-changed', verdict: 'Correct', reason: 'ok' },
      { id: 'FATAL_ERRORS', verdict: 'incorrect', reason: 'x' },
      { questionId: 'where-unstarted', grade: 'partially correct', reason: 'x' },
      { id: 'cancel-midway', verdict: 'not stated', reason: 'x' },
      { id: 'waited-for-slot', verdict: 'mostly right', reason: 'not a verdict' },
      { id: 'old-pool', verdict: 'partial.', reason: 'x' },
      { id: 'returns-early', verdict: 'wrong', reason: 'x' },
    ],
  });
  const grades = readJudgeGrades(reply, thumbs);
  assert.deepEqual(
    ids.map((id) => grades.get(id)?.verdict),
    ['correct', 'wrong', 'partial', 'not-stated', undefined, 'partial', 'wrong']
  );
  assert.deepEqual(
    ungraded(thumbs, grades).map((entry) => entry.id),
    ['waited-for-slot']
  );
  assert.throws(() => parseJudgeGrades(reply, thumbs), /did not grade waited-for-slot/);
  const note = judgeRetryNote(ungraded(thumbs, grades));
  assert.match(note, /Grade exactly these question ids, one entry each: waited-for-slot\./);
  assert.match(note, /"correct", "partial", "wrong", "not-stated"/);
  // The retry's content holds only the questions left.
  const retry = JSON.parse(judgeContent(ungraded(thumbs, grades), [])) as { questions: { id: string }[] };
  assert.deepEqual(
    retry.questions.map((entry) => entry.id),
    ['waited-for-slot']
  );
  // An object keyed by id, and a full list in question order without ids.
  assert.equal(readJudgeGrades('{"what-changed":"correct"}', thumbs).get('what-changed')?.verdict, 'correct');
  const positional = readJudgeGrades(JSON.stringify({ grades: ids.map(() => ({ verdict: 'wrong' })) }), thumbs);
  assert.equal(positional.size, ids.length);
  assert.equal(readVerdict('Not_Stated'), 'not-stated');
  assert.equal(readVerdict('constructor'), undefined);
  assert.throws(() => readJudgeGrades('no json here', thumbs));
});

// A small explanation: the overview, then one section with an excerpt, a list, details and checks.
const paginateHunks = resolveDiffHunks(
  ['hunk-0'],
  new Map(
    buildIndexedHunks(caseDiff(selectCases(cases, ['pagination-last-page'])[0]), {}, {}).map((hunk) => [hunk.id, hunk])
  )
);
const explanation: EvalExplanation = {
  overview: 'The pager counted one page too many. Now `pageCount` rounds up.\n\nA zero page size throws.',
  sections: [
    {
      title: 'Round the page count up',
      narrative:
        '`pageCount` now uses `Math.ceil` and rejects `pageSize <= 0`:\n\n```excerpt\nsrc/lib/paginate.ts:18-19\n```\n\n- first item\n- second item\n\nA [[page-size|page size]] of zero throws.\n\n```excerpt\nsrc/lib/nowhere.ts:1-2\n```',
      details: 'More depth here.',
      checks: [{ text: 'Confirm callers never pass 0.', filePath: 'src/lib/paginate.ts', startLine: 18 }],
      diffHunks: paginateHunks,
      terms: { 'page-size': { name: 'page size', text: 'Items per page.' } },
    },
  ],
};

void test('the explanation renders in reading order, with excerpts resolved to their lines and unknown ones dropped', () => {
  const rendered = renderExplanation(explanation);
  const texts = rendered.passages.map((passage) => passage.text);
  assert.equal(texts[0], '# Overview');
  assert.equal(texts[1], 'The pager counted one page too many. Now `pageCount` rounds up.');
  const excerpt = texts.find((text) => text.includes('```diff'));
  assert.ok(excerpt);
  assert.ok(excerpt.startsWith('src/lib/paginate.ts lines 18-19:'), excerpt);
  assert.match(excerpt, /\+ {2}if \(pageSize <= 0\)/);
  assert.match(excerpt, /Math\.ceil/);
  assert.ok(
    !rendered.markdown.includes('```excerpt') && !rendered.markdown.includes('nowhere.ts'),
    'an unresolved excerpt is dropped'
  );
  assert.ok(texts.includes('- first item') && texts.includes('- second item'), 'list items are their own passages');
  assert.ok(texts.includes('A page size of zero throws.'), 'term markers read as plain words');
  assert.deepEqual(texts.slice(-4), [
    '### Details',
    'More depth here.',
    '### What to check',
    '- Confirm callers never pass 0. (src/lib/paginate.ts:18)',
  ]);
  assert.ok(rendered.marked.startsWith('[P1] # Overview\n\n[P2] The pager'));
  assert.equal(rendered.words, countWords(rendered.markdown));
  // Each passage's offset is the words before it.
  for (const [index, passage] of rendered.passages.entries())
    assert.equal(
      passage.wordsBefore,
      rendered.passages.slice(0, index).reduce((sum, item) => sum + item.words, 0)
    );
});

void test('markdown blocks keep fences whole, even with blank lines inside', () => {
  assert.deepEqual(markdownBlocks('Intro\n\n```ts\na();\n\nb();\n```\n\n## Head\nText'), [
    'Intro',
    '```ts\na();\n\nb();\n```',
    '## Head',
    'Text',
  ]);
  // A fence closes only on a bare fence of its character, at least as long as the opener.
  assert.deepEqual(markdownBlocks('````md\n```ts\na();\n```\n````\n\nAfter'), [
    '````md\n```ts\na();\n```\n````',
    'After',
  ]);
  assert.deepEqual(markdownBlocks('```ts\na(); ```\n~~~\n```\n\nAfter'), ['```ts\na(); ```\n~~~\n```', 'After']);
  // One still open runs to the end.
  assert.deepEqual(markdownBlocks('Intro\n\n```ts\na();\n\nb();'), ['Intro', '```ts\na();\n\nb();']);
});

void test('a quoted excerpt resolves to its code, as in the app', () => {
  const blocks = markdownBlocks(
    '> The guard:\n>\n> ```excerpt\n> src/lib/paginate.ts:18-19\n>   ```\n\nAfter',
    paginateHunks
  );
  assert.equal(blocks.length, 3, JSON.stringify(blocks));
  assert.ok(blocks[1].startsWith('src/lib/paginate.ts lines 18-19:'), blocks[1]);
  assert.match(blocks[1], /Math\.ceil/);
  assert.equal(blocks[2], 'After');
  // Never closed: the opener and its reference go, what follows stays as text.
  assert.deepEqual(markdownBlocks('```excerpt\nsrc/lib/paginate.ts:18\nTail text', paginateHunks), ['Tail text']);
});

void test('a malformed check is skipped, never a crash', () => {
  const section = explanation.sections[0];
  const checks = [{ text: 5 }, null, { text: 'Still shown.' }] as unknown as ReviewCheck[];
  const rendered = renderExplanation({ overview: 'Short.', sections: [{ ...section, checks }] });
  assert.deepEqual(
    rendered.passages.filter((passage) => passage.part === 'checks').map((passage) => passage.text),
    ['- Still shown.']
  );
});

void test("a check keeps its anchor only on a line of its section's hunks, as main saves it", () => {
  const check = (filePath: string, startLine: number) => ({ text: 'Check.', filePath, startLine });
  // Line 18 is an added line of the hunk; line 2 is outside it; the test file is not the section's.
  assert.deepEqual(anchoredCheck(check('src/lib/paginate.ts', 18), paginateHunks), check('src/lib/paginate.ts', 18));
  assert.deepEqual(anchoredCheck(check('src/lib/paginate.ts', 2), paginateHunks), { text: 'Check.' });
  assert.deepEqual(anchoredCheck(check('tests/paginate.test.ts', 25), paginateHunks), { text: 'Check.' });
  assert.deepEqual(anchoredCheck({ text: 'Check.', filePath: 'src/lib/paginate.ts' }, paginateHunks), {
    text: 'Check.',
  });
});

void test('the reading cost is the words before the deepest passage cited, and the first screen is the overview’s first words', () => {
  const rendered = renderExplanation(explanation);
  const byText = (start: string) => {
    const found = rendered.passages.find((passage) => passage.text.startsWith(start));
    assert.ok(found, start);
    return found;
  };
  const overview = byText('A zero page size');
  const later = byText('A page size of zero');
  assert.deepEqual(readingCost(rendered, [overview.id]), { wordsBefore: overview.wordsBefore, firstScreen: true });
  assert.deepEqual(readingCost(rendered, [later.id.toLowerCase(), overview.id, 'P999']), {
    wordsBefore: later.wordsBefore,
    firstScreen: false,
  });
  assert.equal(readingCost(rendered, ['P999']), undefined);
  // Past the first screen, an overview passage no longer counts as on it.
  const long = renderExplanation({ overview: `${'word '.repeat(FIRST_SCREEN_WORDS)}\n\nLate sentence.`, sections: [] });
  assert.equal(readingCost(long, ['P3'])?.firstScreen, false);
  assert.equal(readingCost(long, ['P2'])?.firstScreen, true);
});

void test('the metrics: accuracy, misled and not-stated rates, by kind, reading cost and length', () => {
  const rendered = renderExplanation(explanation);
  const later = rendered.passages.find((passage) => passage.text.startsWith('A page size of zero'));
  assert.ok(later);
  const answer = (
    id: string,
    kind: ScoredAnswer['kind'],
    verdict: ScoredAnswer['verdict'],
    passages: string[] = []
  ): ScoredAnswer => ({
    id,
    kind,
    answer: '',
    passages,
    ...(verdict ? { verdict } : {}),
    keyFacts: [],
    wrongFacts: verdict === 'wrong' ? ['x'] : [],
  });
  const runs: GradedRun[] = [
    {
      caseId: 'a',
      run: 1,
      rendered,
      answers: [
        answer('1', 'what', 'correct', ['P2']),
        answer('2', 'what', 'partial', [later.id]),
        answer('3', 'risk', 'wrong', ['P2']),
        answer('4', 'edge', 'not-stated'),
        answer('5', 'edge', undefined),
        answer('6', 'where', 'correct'),
      ],
    },
  ];
  const metrics = computeMetrics(runs);
  assert.equal(metrics.questions, 6);
  assert.equal(metrics.scored, 5);
  assert.equal(metrics.unscored, 1);
  assert.equal(metrics.accuracy, (2 + 0.5) / 5);
  assert.equal(metrics.misledRate, 1 / 5);
  assert.equal(metrics.notStatedRate, 1 / 5);
  assert.deepEqual(metrics.byKind.what, { scored: 2, accuracy: 0.75, misledRate: 0 });
  assert.deepEqual(metrics.byKind.risk, { scored: 1, accuracy: 0, misledRate: 1 });
  assert.deepEqual(metrics.byKind.edge, { scored: 1, accuracy: 0, misledRate: 0 });
  // Reading cost: the correct and the partial answer cite passages; the other correct one cites none.
  assert.equal(metrics.readingCost.answered, 2);
  assert.equal(metrics.readingCost.uncited, 1);
  assert.equal(metrics.readingCost.meanWordsBefore, (1 + later.wordsBefore) / 2);
  assert.equal(metrics.readingCost.medianWordsBefore, (1 + later.wordsBefore) / 2);
  assert.equal(metrics.readingCost.firstScreenShare, 0.5);
  assert.equal(metrics.meanWords, rendered.words);
  const pooled = computeMetrics([
    ...runs,
    { ...runs[0], run: 2, answers: runs[0].answers.map((item) => ({ ...item, verdict: 'correct' as const })) },
  ]);
  assert.equal(pooled.explanations, 2);
  assert.equal(pooled.scored, 11, 'five scored in the first run, six in the second');
  assert.equal(pooled.accuracy, (2.5 + 6) / 11);
  const report = formatReport(runs);
  assert.match(report, /POOLED\s+accuracy\s+50% · misled\s+20% \(1\) · not stated\s+20%/);
  assert.match(report, /Misled answers \(wrong\):\n {2}a#1 3 \(risk\)/);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([]), 0);
  // No question needs context: no split, and no split in the report.
  assert.deepEqual(metrics.byContext, {});
  assert.doesNotMatch(report, /By context/);
});

void test('the metrics split accuracy and the misled rate by needs-context, labelled with the mode', () => {
  const rendered = renderExplanation(explanation);
  const answer = (id: string, verdict: ScoredAnswer['verdict'], needsContext: boolean): ScoredAnswer => ({
    id,
    kind: 'risk',
    ...(needsContext ? { needsContext: true } : {}),
    answer: '',
    passages: [],
    ...(verdict ? { verdict } : {}),
    keyFacts: [],
    wrongFacts: [],
  });
  const runs: GradedRun[] = [
    {
      caseId: 'a',
      run: 1,
      rendered,
      answers: [
        answer('1', 'correct', false),
        answer('2', 'correct', false),
        answer('3', 'partial', false),
        answer('4', 'correct', true),
        answer('5', 'wrong', true),
        answer('6', 'not-stated', true),
        answer('7', 'wrong', true),
        answer('8', undefined, true),
      ],
    },
  ];
  const metrics = computeMetrics(runs);
  assert.deepEqual(metrics.byContext, {
    needsContext: { scored: 4, accuracy: 1 / 4, misledRate: 2 / 4 },
    inDiff: { scored: 3, accuracy: 2.5 / 3, misledRate: 0 },
  });
  const report = formatReport(runs, 'research');
  assert.match(report, /By context \(research\):\n {2}needs context {2}accuracy {2}25% · misled {2}50% \(n=4\)/);
  assert.match(report, /\n {2}in the diff {4}accuracy {2}83% · misled {3}0% \(n=3\)/);
  assert.match(formatReport(runs, 'baseline'), /By context \(baseline\):/);
  // A split with no scored answer reads n/a, never 0%.
  const unscored: GradedRun[] = [
    { ...runs[0], answers: [answer('1', 'correct', false), answer('2', undefined, true)] },
  ];
  assert.match(formatReport(unscored), /needs context {2}accuracy {2}n\/a · misled {2}n\/a \(n=0\)/);
  // The scorer carries the flag from the question, and only when it is set.
  const [flagged, plain] = scoreAnswers(
    [
      { id: 'x', kind: 'risk', question: 'q', expected: 'e', needsContext: true },
      { id: 'y', kind: 'what', question: 'q', expected: 'e' },
    ],
    [],
    undefined
  );
  assert.equal(flagged.needsContext, true);
  assert.equal('needsContext' in plain, false);
});

void test('the CLI parses its options and rejects bad ones', () => {
  const defaults = parseComprehensionArgs([]);
  assert.deepEqual(
    {
      yes: defaults.yes,
      runs: defaults.runs,
      parallel: defaults.parallel,
      cases: defaults.cases,
      variant: defaults.variant,
      provider: defaults.provider,
    },
    { yes: false, runs: 1, parallel: DEFAULT_PARALLEL, cases: undefined, variant: BASELINE_VARIANT, provider: 'claude' }
  );
  const options = parseComprehensionArgs([
    '--yes',
    '--runs',
    '3',
    '--parallel=4',
    '--cases',
    'a, b,',
    '--variant',
    'answer-first',
    '--effort',
    'high',
  ]);
  assert.equal(options.yes, true);
  assert.equal(options.runs, 3);
  assert.equal(options.parallel, 4);
  assert.deepEqual(options.cases, ['a', 'b']);
  assert.equal(options.variant, 'answer-first');
  assert.equal(options.effort, 'high');
  assert.equal(parseComprehensionArgs(['--provider', 'codex']).provider, 'codex');
  assert.throws(() => parseComprehensionArgs(['--runs', '0']), /--runs must be a whole number/);
  assert.throws(() => parseComprehensionArgs(['--parallel', '1.5']), /--parallel must be a whole number/);
  assert.throws(() => parseComprehensionArgs(['--runs']), /--runs needs a value/);
  assert.throws(() => parseComprehensionArgs(['--cases', '--yes']), /--cases needs a value/);
  assert.throws(() => parseComprehensionArgs(['--cases', ',']), /at least one case id/);
  assert.throws(() => parseComprehensionArgs(['--provider', 'other']), /--provider must be/);
  assert.throws(() => parseComprehensionArgs(['--effort', 'huge']), /--effort must be one of/);
  assert.throws(() => parseComprehensionArgs(['--colour']), /Unknown option --colour/);
  assert.equal(parseComprehensionArgs(['--research']).research, true);
  assert.equal(defaults.research, false);
  assert.equal(defaults.set, 'default');
  assert.equal(parseComprehensionArgs(['--set', 'context']).set, 'context');
  assert.equal(parseComprehensionArgs(['--set=context', '--research']).set, 'context');
  assert.throws(() => parseComprehensionArgs(['--set', 'all']), /--set must be one of default, context/);
  assert.deepEqual(
    selectCases(contextCases, ['low-stock-index']).map((item) => item.id),
    ['low-stock-index']
  );
  assert.throws(() => selectCases(contextCases, ['token-refresh']), /No case token-refresh/);
  assert.deepEqual(
    selectCases(cases, ['token-refresh']).map((item) => item.id),
    ['token-refresh']
  );
  assert.throws(() => selectCases(cases, ['nope']), /No case nope/);
});

void test('the cost: planner, writers, text edit, rewrites, overview, reader and judge per case, times the runs', () => {
  assert.deepEqual(
    { ...caseCost(1), typicalInputTokens: 0, typicalOutputTokens: 0 },
    { low: 6, typical: 7, high: 8, typicalInputTokens: 0, typicalOutputTokens: 0 }
  );
  // The range follows the estimated topics: one per two files, at most four. No rewrite, one, or one per section
  // and the overview.
  assert.deepEqual([estimatedTopics(5), caseCost(5).low, caseCost(5).typical, caseCost(5).high], [3, 8, 9, 12]);
  assert.deepEqual([estimatedTopics(20), caseCost(20).low, caseCost(20).high], [4, 9, 14]);
  assert.match(
    formatCost(caseCost(5), 1, 1, 'claude', 'm'),
    /About 9 model calls \(typical range 8–12; the typical high is not a maximum\)/
  );
  const total = runCost([1, 5], 2);
  assert.equal(total.typical, (7 + 9) * 2);
  assert.equal(total.typicalInputTokens, (caseCost(1).typicalInputTokens + caseCost(5).typicalInputTokens) * 2);
  // Research adds a researcher per topic with open questions: T typically, none at the low end.
  const researched = caseCost(5, true);
  assert.deepEqual([researched.low, researched.typical, researched.high], [8, 12, 15]);
  assert.equal(researched.typicalInputTokens - caseCost(5).typicalInputTokens, 3 * 75_000);
  assert.equal(runCost([5], 2, true).typical, 24);
  assert.match(formatCost(researched, 1, 1, 'claude', 'm', true), /planner 1 \+ researchers \(one per topic/);
});

void test('a variant replaces its targets in one pass: the overview directive, the writer directive, the recipe', () => {
  const variant = parseVariant('test', {
    overviewDirective: '{{BASELINE}}\nANSWER FIRST.',
    writerDirective: '{{BASELINE}}OLD FIRST.',
    sectionRecipe: 'NEW RECIPE. {{BASELINE}}',
  });
  assert.equal(variant.overviewDirective, `${REVIEW_OVERVIEW_DIRECTIVE}\nANSWER FIRST.`);
  assert.equal(variant.writerDirective, `${SLIDE_NARRATIVE_DIRECTIVE}OLD FIRST.`);
  assert.equal(variant.sectionRecipe, `NEW RECIPE. ${BASELINE_RECIPE}`);
  // The planner holds the overview directive and the recipe.
  const planner = applyVariant(plannerSystem(), variant);
  assert.deepEqual(planner.applied, ['overviewDirective', 'sectionRecipe']);
  assert.ok(planner.systemPrompt.includes('ANSWER FIRST.') && planner.systemPrompt.includes('NEW RECIPE.'));
  // Each target is replaced once: the recipe it puts back is not replaced again.
  assert.equal(planner.systemPrompt.split('NEW RECIPE.').length, 2);
  // A writer's prompt holds the narrative directive and the recipe (lib/explanation-shape.ts shapeDirective).
  const writer = applyVariant(`WRITER\n${SLIDE_NARRATIVE_DIRECTIVE}\n${shapeDirective(undefined)}`, variant);
  assert.deepEqual(writer.applied, ['writerDirective', 'sectionRecipe']);
  assert.ok(writer.systemPrompt.includes(`${SLIDE_NARRATIVE_DIRECTIVE}OLD FIRST.`));
  assert.deepEqual(applyVariant('Another prompt', variant), { systemPrompt: 'Another prompt', applied: [] });
  assert.deepEqual(applyVariant(plannerSystem(), loadVariant(BASELINE_VARIANT)), {
    systemPrompt: plannerSystem(),
    applied: [],
  });
  assert.throws(
    () => loadVariant('no-such-variant'),
    /No variant no-such-variant\. Variants: baseline, answer-first, answer-first-v2, old-behaviour-rule/
  );
  assert.throws(() => parseVariant('bad', { overviewDirective: 'x', extra: 1 }), /unknown field extra/);
  assert.throws(() => parseVariant('bad', {}), /set at least one of/);
  assert.throws(() => parseVariant('bad', { writerDirective: ' ' }), /"writerDirective" must be text/);
});

void test("the shipped variants load and keep today's text", () => {
  const answerFirst = loadVariant('answer-first-v2');
  assert.ok(answerFirst.overviewDirective?.startsWith(REVIEW_OVERVIEW_DIRECTIVE));
  assert.ok(answerFirst.overviewDirective);
  for (const label of ['**What changed:**', '**What can break:**', '**Look first:**'])
    assert.ok(answerFirst.overviewDirective.includes(label), label);
  assert.match(answerFirst.overviewDirective, /opening sentence must say what changed/);
  const oldFirst = loadVariant('old-behaviour-rule');
  assert.equal(oldFirst.overviewDirective, undefined);
  assert.ok(oldFirst.writerDirective?.startsWith(SLIDE_NARRATIVE_DIRECTIVE));
  assert.ok(oldFirst.writerDirective);
  assert.match(oldFirst.writerDirective, /what the old code did, before you say what changed/);
  assert.ok(loadVariant('answer-first').overviewDirective?.startsWith(REVIEW_OVERVIEW_DIRECTIVE));
});

void test("research mode: each case's repository holds the base and head the case's diff joins", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comprehension-repos-'));
  const files = (diff: string) => [...new Set(buildIndexedHunks(diff, {}, {}).map((hunk) => hunk.filePath))].sort();
  const show = (sha: string, file: string) =>
    execFileSync('git', ['show', `${sha}:${file}`], { cwd: path.join(root, `${item.id}.git`), encoding: 'utf8' });
  let item = allCases[0];
  try {
    for (item of allCases) {
      // caseRepoFiles checks that the case's hunks turn the base into the head at their line numbers.
      const repo = caseRepoFiles(item);
      // Context files are in the base only, and never a file the diff changes.
      for (const file of Object.keys(item.research?.context ?? {}))
        assert.ok(file in repo.base && !(file in repo.head), `${item.id}: ${file}`);
      const made = await materializeResearchCase({ id: item.id, title: item.title, ...repo }, root);
      assert.deepEqual(files(made.diff), files(caseDiff(item)), `${item.id}: the same files change`);
      for (const [file, text] of Object.entries(repo.base))
        assert.equal(show(made.baseSha, file), text, `${item.id} base ${file}`);
      for (const [file, text] of Object.entries(repo.head))
        assert.equal(show(made.headSha, file), text, `${item.id} head ${file}`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('research mode: the old code each old-behaviour question asks about is in the base commit', () => {
  // Old code named in the expected answers, by case: the base must hold it.
  const oldCode: Record<string, string> = {
    'pagination-last-page': 'Math.floor(total / pageSize) + 1',
    'import-batch-size': 'MAX_BATCH_ROWS = 40',
    'thumbnail-cancel': 'jobs := make(chan int)',
    'sku-parse-result': 'ok_or_else(|| anyhow!("line {line_no}: invalid SKU',
    'discount-policy': 'discount += 15m;',
    'prefs-dual-write': 'JSON.parse(stored)',
    'project-archived-at': 'Archived: p.Archived}',
    'customer-summary-queries': 'max((o.placed_at for o in orders), default=None)',
    'token-refresh': 'private accessToken: string,',
    // The context set: for several of these the old code is outside the diff, in a file the change no longer calls.
    'ledger-csv-export': "row.amount.toFixed(2)].join(',')",
    'low-stock-index': 'return sorted(low, key=lambda item: item.quantity)',
    'notify-retry-loop': 'if errors.As(err, &p) {',
    'upload-chunk-size': 'CHUNK_BYTES = 4 * 1024 * 1024',
    'session-touch-lock': '\ts.mu.Lock()\n\tdefer s.mu.Unlock()\n\ts.lastSeen[id] = time.Now()',
    'money-format-options': 'const symbol = SYMBOLS[currency]',
    'event-dedupe-redis': 'key = (event.source, event.id)',
  };
  for (const item of allCases) {
    const base = Object.values(caseRepoFiles(item).base).join('\n');
    assert.ok(base.includes(oldCode[item.id]), `${item.id}: ${oldCode[item.id]}`);
  }
});

void test('research mode: a given base text must fit the diff', () => {
  const item = selectCases(cases, ['pagination-last-page'])[0];
  const given = item.research?.files?.['src/lib/paginate.ts'];
  assert.ok(given);
  // The given text fills in the lines before the first hunk.
  assert.match(caseRepoFiles(item).base['src/lib/paginate.ts'], /^\/\/ Pagination helpers/);
  const broken = { ...item, research: { files: { 'src/lib/paginate.ts': given.replace('Math.floor', 'Math.round') } } };
  assert.throws(() => caseRepoFiles(broken), /does not hold the old side of the hunk at line 14/);
  assert.throws(
    () => caseRepoFiles({ ...item, research: { context: { 'src/lib/paginate.ts': 'x' } } }),
    /changes src\/lib\/paginate.ts, so it cannot be a context file/
  );
  assert.throws(
    () => caseRepoFiles({ ...item, research: { files: { 'src/other.ts': 'x' } } }),
    /src\/other.ts is not a file the diff changes/
  );
});

void test('a section lists the findings its text cites, with their lines', () => {
  const section = {
    ...explanation.sections[0],
    narrative: 'Callers pass the list setting [F2].',
    details: undefined,
    checks: [],
    findings: [
      { id: 'F1', claim: 'Not cited.', where: [] },
      {
        id: 'F2',
        claim: 'The pager passes a page size of 10 by default.',
        where: ['src/components/pager.ts:4-6 (base)'],
      },
    ],
  };
  const texts = renderExplanation({ overview: 'Short.', sections: [section] }).passages.map((passage) => passage.text);
  assert.deepEqual(texts.slice(-2), [
    '### Findings',
    '- [F2] The pager passes a page size of 10 by default. (src/components/pager.ts:4-6 (base))',
  ]);
});

// The Brief comparison (`--brief`, scripts/comprehension-eval/brief.ts): no model call here either.
void test('the Brief comparison asks each default case its high-level questions, impact ones included', () => {
  const extra = loadBriefQuestions(cases);
  for (const item of cases) {
    const questions = briefQuestionSet(item, extra);
    for (const kind of HIGH_LEVEL_KINDS)
      assert.ok(questions.some((question) => question.kind === kind), `${item.id}: a ${kind} question`);
    assert.ok(questions.every((question) => HIGH_LEVEL_KINDS.includes(question.kind)), `${item.id}: high-level only`);
    assert.equal(new Set(questions.map((question) => question.id)).size, questions.length, `${item.id}: unique ids`);
    for (const question of extra.get(item.id) ?? []) {
      assert.ok(keyFactsFound(question.expected, question.keyFacts).every(Boolean), `${item.id}/${question.id}: names its key facts`);
      assert.deepEqual(wrongFactsFound(question.expected, question.wrongFacts), [], `${item.id}/${question.id}`);
    }
  }
  // Impact questions are never asked in the normal run.
  assert.ok(cases.every((item) => item.questions.every((question) => question.kind !== 'impact')));
});

void test('--brief and --dry-run parse; --brief needs the default set; the estimate is about 100–150 calls', () => {
  const options = parseComprehensionArgs(['--brief', '--dry-run']);
  assert.equal(options.brief, true);
  assert.equal(options.dryRun, true);
  assert.equal(parseComprehensionArgs([]).dryRun, false);
  assert.throws(() => parseComprehensionArgs(['--brief', '--set', 'context']), /default set/);
  const cost = briefRunCost(cases.map((item) => new Set(buildIndexedHunks(caseDiff(item), {}, {}).map((hunk) => hunk.filePath)).size), 1);
  assert.ok(cost.typical >= 100 && cost.typical <= 150, `${cost.typical} calls`);
  assert.match(formatBriefCost(cost, 9, 1, 4, 'claude', 'm'), /reader 2 \(Brief only, overview only\) \+ judge 2 \+ rubric 1/);
});

void test('the Brief and the overview read as passages; a missing Brief answers nothing; the bar and the rubric', () => {
  const doc = renderDocument('# Headline\n\nLede one.\n\n## Why\n\nBecause.\n\n- a\n- b');
  assert.deepEqual(doc.passages.map((passage) => passage.text), ['# Headline', 'Lede one.', '## Why', 'Because.', '- a', '- b']);
  assert.match(overviewDocument('The overview.').marked, /^\[P1\] # Overview\n\n\[P2\] The overview\.$/);
  const questions: ComprehensionQuestion[] = [
    { id: 'q1', kind: 'what', question: 'q', expected: 'e' },
    { id: 'q2', kind: 'impact', question: 'q', expected: 'e' },
  ];
  const none = unansweredRun('c', 1, questions);
  assert.deepEqual(none.answers.map((answer) => answer.verdict), ['not-stated', 'not-stated']);
  const graded = (verdicts: ScoredAnswer['verdict'][]): GradedRun => ({
    caseId: 'c',
    run: 1,
    rendered: renderDocument('text'),
    answers: verdicts.map((verdict, index) => ({ id: `q${index + 1}`, kind: index ? 'impact' : 'what', answer: 'a', passages: [], verdict, keyFacts: [], wrongFacts: [] })),
  });
  const passing = briefVerdict([{ caseId: 'c', run: 1, sections: 2, brief: graded(['correct', 'correct']), overview: graded(['correct', 'not-stated']) }]);
  assert.ok(passing.passes && passing.answersMore && passing.misleadsOnNone);
  const misled = briefVerdict([{ caseId: 'c', run: 1, sections: 2, brief: graded(['correct', 'wrong']), overview: graded(['not-stated', 'not-stated']) }]);
  assert.ok(misled.answersMore && !misled.misleadsOnNone && !misled.passes);
  const report = formatBriefReport([
    { caseId: 'c', run: 1, sections: 1, brief: none, overview: graded(['correct', 'partial']), unavailable: 'The Brief took too long to write.' },
  ]);
  assert.match(report, /one section: the app writes no Brief/);
  assert.match(report, /impact {9}accuracy/);
  assert.match(report, /FAIL\.$/);
  assert.deepEqual(parseRubric('{"readableWithoutCode":{"score":"4","reason":"ok"},"noNittyGritty":5}'), {
    readableWithoutCode: { score: 4, reason: 'ok' },
    noNittyGritty: { score: 5, reason: '' },
  });
  assert.throws(() => parseRubric('{"readableWithoutCode":{"score":9}}'), /1–5/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finalizeReviewOverview, generateReviewGuide, generateSlide, PLANNER_SYSTEM } from '../lib/agent';
import { DIAGRAM_INTENT_PROMPT } from '../lib/diagram-prompts/intents';
import { ILLUSTRATION_DIAGRAM_PROMPT } from '../lib/diagram-prompts/illustration';
import { EXPLAINER_SYSTEM } from '../lib/explainer';
import { checkProseStyle, MAX_SENTENCE_WORDS, sentenceWords } from '../lib/prose-style-check';
import { DETAILS_DIRECTIVE } from '../lib/explanation-excerpts';
import { marksExample } from '../lib/explanation-grounding';
import { GROUNDING_REWRITE_DIRECTIVE } from '../lib/explanation-grounding-pass';
import { explanationInstructions } from '../lib/explanation-options';
import { BASELINE_RECIPE } from '../lib/explanation-shape';
import { DEFAULT_CODEX_MODEL } from '../lib/models';
import { PROSE_FORM_RULES, PROSE_STYLE_RULES } from '../lib/prose-style';
import { getProvider, type GenerateOptions } from '../lib/provider';
import { deriveSlideChecks } from '../lib/review-checks';
import { REVIEW_OVERVIEW_DIRECTIVE, REVIEW_PROSE_DIRECTIVE, SLIDE_NARRATIVE_DIRECTIVE } from '../lib/review-overview';
import { refineExplanationText } from '../lib/review-refinement';
import { SYMBOL_NOTES_DIRECTIVE } from '../lib/symbol-notes';
import { excerptTotals, formatProseStyleReport, proseStyleBar, proseStyleTotals } from '../scripts/prose-style-eval-lib';
import type { Slide } from '../lib/types';

/** The old directives that asked for bullets by default. */
const BULLET_DEFAULT =
  /short (?:Markdown )?bullets|useful bullets|bullets over long paragraphs|bullets to long paragraphs/i;

// ── The directives ───────────────────────────────────────────────

void test('the form rules default to connected paragraphs and keep lists for parallel items', () => {
  for (const key of [/paragraphs/, /parallel items/, /table only/, /What to check/])
    assert.match(PROSE_FORM_RULES, key);
});

void test('the Simple English rules cover the sentence, verb, word and punctuation rules', () => {
  for (const key of [
    /ASD-STE100/,
    /25 words/,
    /six sentences/,
    /active voice/,
    /present perfect/,
    /"-ing"/,
    /can, will and must/,
    /should, would, may, might or could/,
    /contractions/,
    /semicolons/,
    /phrasal verb/,
    /"for example"/,
    /"e\.g\."/,
    /"etc\."/,
    /filler/,
    /Never change code/,
  ])
    assert.match(PROSE_STYLE_RULES, key);
});

void test('writers get both blocks; the passes that edit finished text get only the sentence rules', async () => {
  assert.ok(REVIEW_PROSE_DIRECTIVE.includes(PROSE_STYLE_RULES));
  assert.ok(!REVIEW_PROSE_DIRECTIVE.includes(PROSE_FORM_RULES), 'the shared writing style has no form block');
  assert.ok(REVIEW_OVERVIEW_DIRECTIVE.includes(REVIEW_PROSE_DIRECTIVE));
  assert.ok(PLANNER_SYSTEM.includes(PROSE_FORM_RULES));
  assert.ok(!GROUNDING_REWRITE_DIRECTIVE.includes(PROSE_FORM_RULES), 'grounding rewrites keep unchanged text as it is');
  const calls: GenerateOptions[] = [];
  await refineExplanationText({
    drafts: [{ narrative: 'A draft.' }],
    source: 'const a = 1;',
    model: DEFAULT_CODEX_MODEL,
    generate: (options) => {
      calls.push(options);
      return Promise.resolve('{"edits":[]}');
    },
  });
  assert.ok(!calls[0].systemPrompt.includes(PROSE_FORM_RULES), 'refinement keeps unchanged text as it is');
  for (const prompt of [GROUNDING_REWRITE_DIRECTIVE, calls[0].systemPrompt])
    assert.match(prompt, /style rules only to sentences you change or add/);
  for (const text of [
    REVIEW_PROSE_DIRECTIVE,
    SLIDE_NARRATIVE_DIRECTIVE,
    REVIEW_OVERVIEW_DIRECTIVE,
    DETAILS_DIRECTIVE,
    BASELINE_RECIPE,
  ])
    assert.doesNotMatch(text, BULLET_DEFAULT);
  for (const text of [SLIDE_NARRATIVE_DIRECTIVE, REVIEW_OVERVIEW_DIRECTIVE, DETAILS_DIRECTIVE])
    assert.match(text, /paragraph/);
});

void test('the explanation style options no longer prefer bullets', () => {
  const prompt = explanationInstructions({ style: 'concise', customInstructions: '' } as Parameters<
    typeof explanationInstructions
  >[0]);
  assert.doesNotMatch(prompt, BULLET_DEFAULT);
  assert.match(prompt, /paragraphs/);
});

void test('the baseline recipe asks questions for prose, not one bullet per point', () => {
  for (const key of [/questions/, /not a template/, /one bullet each/, /shape's points/])
    assert.match(BASELINE_RECIPE, key);
  for (const point of ['1. Outcome:', '3. How it works:', '8. Evidence:']) {
    const line = BASELINE_RECIPE.split('\n').find((text) => text.startsWith(point)) ?? '';
    assert.match(line, /\?/, `${point} is a question`);
  }
});

void test('every prompt that writes reader text carries the Simple English rules', async () => {
  const prompts: Record<string, string> = {
    planner: PLANNER_SYSTEM,
    grounding: GROUNDING_REWRITE_DIRECTIVE,
    'diagram intents': DIAGRAM_INTENT_PROMPT,
    illustration: ILLUSTRATION_DIAGRAM_PROMPT,
    explainer: EXPLAINER_SYSTEM,
    'symbol notes': SYMBOL_NOTES_DIRECTIVE,
  };
  const calls: GenerateOptions[] = [];
  await refineExplanationText({
    drafts: [{ narrative: 'A draft.' }],
    source: 'const a = 1;',
    model: DEFAULT_CODEX_MODEL,
    generate: (options) => {
      calls.push(options);
      return Promise.resolve('{"edits":[]}');
    },
  });
  prompts.refinement = calls[0].systemPrompt;
  for (const [name, prompt] of Object.entries(prompts)) {
    assert.ok(prompt.includes(PROSE_STYLE_RULES), name);
    assert.doesNotMatch(prompt, BULLET_DEFAULT, name);
  }
});

void test('writers, the whole-review writer, their retries and the overview pass ask for paragraphs', async (t) => {
  const calls: GenerateOptions[] = [];
  let failNext = true;
  t.mock.method(getProvider('codex'), 'generate', (options: GenerateOptions) => {
    calls.push(options);
    if (failNext) {
      failNext = false;
      return Promise.reject(new Error('Temporary failure'));
    }
    failNext = true;
    return Promise.resolve(
      JSON.stringify({
        prTitle: 'T',
        narrative: 'A change.',
        reviewFocus: null,
        summary: 'A change.',
        riskLevel: 'low',
        slides: [],
      })
    );
  });
  const options = { providerName: 'codex' as const, model: DEFAULT_CODEX_MODEL };
  await generateSlide({ ...options, topicContext: 'Synthetic change' });
  await generateReviewGuide({
    ...options,
    contextPackage: 'Synthetic change',
    prUrl: 'https://github.com/example/repo/pull/1',
  });
  failNext = false;
  await finalizeReviewOverview({ ...options, title: 'T', draft: 'D', riskRationale: '', topics: [] });
  assert.equal(calls.length, 5, 'two writer attempts, two whole-review attempts, one overview pass');
  for (const call of calls) {
    assert.ok(call.systemPrompt.includes(PROSE_STYLE_RULES) && call.systemPrompt.includes(PROSE_FORM_RULES));
    assert.doesNotMatch(`${call.systemPrompt}\n${call.content}`, BULLET_DEFAULT);
  }
  for (const retry of [calls[1], calls[3]]) assert.match(retry.content, /paragraphs/, 'the retry suffix');
  assert.match(calls[2].content, /paragraphs/, 'the whole-review user suffix');
  const whole = calls[2].systemPrompt;
  assert.ok(
    whole.indexOf(PROSE_FORM_RULES) > whole.indexOf(SLIDE_NARRATIVE_DIRECTIVE),
    'the form block sits with the slide part'
  );
  assert.equal(whole.split(PROSE_FORM_RULES).length, 2, 'once');
  assert.match(PROSE_FORM_RULES, /^FORM — all prose fields/);
});

void test('illustrative values are marked with "for example", and the grounding check still accepts it and "e.g."', () => {
  assert.match(REVIEW_PROSE_DIRECTIVE, /illustrative value[^\n]*"for example"/);
  assert.doesNotMatch(REVIEW_PROSE_DIRECTIVE, /illustrative value[^\n]*"e\.g\."/);
  assert.ok(marksExample('A limit, for example `30`, stops the loop.'));
  assert.ok(marksExample('A limit, e.g. `30`, stops the loop.'), 'older text still reads as an example');
});

void test('"What to check" splitting reads only the checks, never the narrative', () => {
  const narrative = `The cache keeps one entry per key. So a second read returns the stored value. Then the writer clears the entry, because the value changed. As a result the next read loads it again from the store, and it stays fresh.`;
  const slide = { narrative, reviewChecks: [], reviewFocus: null, diffHunks: [] } as unknown as Slide;
  assert.deepEqual(deriveSlideChecks(slide), []);
  assert.equal(slide.narrative, narrative);
});

// ── The checker ──────────────────────────────────────────────────

void test('the checker counts bullet lines against prose lines, without headings, tables, rules or code', () => {
  const report = checkProseStyle(
    [
      '## The cache keeps entries',
      'The cache keeps one entry per key.',
      'It loads a missing entry from the store.',
      '',
      '- `a.ts`',
      '- `b.ts`',
      '  continues the second item',
      '',
      '| Key | Value |',
      '|---|---|',
      '| a | 1 |',
      '',
      '---',
      '```ts',
      '- not a bullet',
      'const x = 1; // not a semicolon in prose',
      '```',
    ].join('\n')
  );
  assert.equal(report.proseLines, 5);
  assert.equal(report.bulletLines, 3);
  assert.equal(report.bulletShare, 3 / 5);
  assert.equal(report.sections, 1);
  assert.deepEqual(report.bulletOnlySections, []);
  assert.deepEqual(report.semicolons, []);
  assert.equal(checkProseStyle('').bulletShare, 0);
  assert.equal(checkProseStyle('```\n- a\n```').proseLines, 0);
});

void test('the checker finds sections that are only bullets, and tells a real list from split reasoning', () => {
  const report = checkProseStyle(
    [
      'The opening is a paragraph.',
      '## Split reasoning',
      '- The cache keeps one entry per key.',
      '- So a second read returns the stored value. It skips the store.',
      '## Files',
      '- `lib/a.ts` reads the cache.',
      '- `lib/b.ts` writes the cache.',
      '- `lib/c.ts` clears the cache.',
      '## Steps',
      '1. Open the file.',
      '2. Save it.',
      '## Mixed',
      'A paragraph first.',
      '- then one bullet',
    ].join('\n')
  );
  assert.equal(report.sections, 5);
  assert.deepEqual(report.bulletOnlySections, [
    { heading: 'Split reasoning', items: 2, listLike: false },
    { heading: 'Files', items: 3, listLike: true },
    { heading: 'Steps', items: 2, listLike: true },
  ]);
  const leaning = checkProseStyle(
    '- The cache keeps entries.\n- This makes reads fast.\n- Then the writer clears them.'
  );
  assert.deepEqual(leaning.bulletOnlySections, [{ items: 3, listLike: false }], 'an item that continues with "Then"');
  assert.deepEqual(checkProseStyle('- One point only. It has two sentences.').bulletOnlySections, [
    { items: 1, listLike: true },
  ]);
  assert.equal(
    checkProseStyle('- A cache keeps entries.\n- **So** reads are fast.').bulletOnlySections[0].listLike,
    false,
    'emphasis'
  );
  for (const connector of [
    'So',
    'Therefore',
    'Thus',
    'Hence',
    'Which means',
    'As a result',
    'Because of this',
    'This means',
  ])
    assert.equal(
      checkProseStyle(`- The cache keeps entries.\n- ${connector} reads are fast.`).bulletOnlySections[0].listLike,
      false,
      connector
    );
  const text = checkProseStyle('- One item\n\n- Another item\n\nA closing paragraph.');
  assert.deepEqual(text.bulletOnlySections, [], 'a paragraph after a blank line ends the list');
  assert.equal(text.bulletLines, 2);
});

void test('the checker counts words with backticked spans, numbers, links and term markers as written', () => {
  assert.equal(sentenceWords('Run `npm run eval:grounding -- --yes` now.'), 3);
  assert.equal(sentenceWords('The limit is 1,000 rows or 3.5 MB.'), 8);
  assert.equal(sentenceWords('See [the docs](https://example.com/a b) and [[retry-budget|the budget]].'), 6);
  const long = Array.from({ length: MAX_SENTENCE_WORDS + 1 }, (_, i) => `word${i}`).join(' ') + '.';
  const exact = Array.from({ length: MAX_SENTENCE_WORDS - 1 }, (_, i) => `word${i}`).join(' ') + ' `a.b c d e`.';
  const report = checkProseStyle(`${long} A short one.\n\n- ${exact}`);
  assert.equal(report.sentences, 3);
  assert.deepEqual(
    report.longSentences.map((item) => item.words),
    [MAX_SENTENCE_WORDS + 1]
  );
});

void test('the checker reports banned modals, semicolons and Latin abbreviations outside code', () => {
  const report = checkProseStyle(
    [
      "The writer should retry. It may fail, and it couldn't stop.",
      'The cache can grow; the writer will clear it.',
      'Use a value, e.g. 30, i.e. the default, etc.',
      '`shouldRetry(); e.g.` is code, and so is this:',
      '```',
      'may; should; etc.',
      '```',
      'The `/etc/hosts` file and &amp; stay quiet. The service may be ~~old~~.',
    ].join('\n\n')
  );
  assert.deepEqual(
    report.bannedModals.map((item) => item.word),
    ['should', 'may', "couldn't", 'may']
  );
  assert.equal(report.semicolons.length, 1);
  assert.match(report.semicolons[0], /can grow; the writer/);
  assert.deepEqual(
    report.latinAbbreviations.map((item) => item.word),
    ['e.g.', 'i.e.', 'etc.']
  );
  const clean = checkProseStyle('The writer can retry. For example, it retries `3` times, that is, until the limit.');
  assert.deepEqual([clean.bannedModals, clean.semicolons, clean.latinAbbreviations], [[], [], []]);
});

void test('the checker reads list items inside quotes and fences inside lists as the Markdown does', () => {
  const report = checkProseStyle(
    '> A quoted paragraph.\n> - a quoted item\n\n- An item\n\n  ```ts\n  a; b;\n  ```\n\n  Its continuation.'
  );
  assert.equal(report.proseLines, 4);
  assert.equal(report.bulletLines, 3);
  assert.deepEqual(report.semicolons, []);
});

// ── The eval report ──────────────────────────────────────────────

void test('the eval report totals the run and applies the bar', () => {
  const prose = 'The cache keeps one entry per key. So a second read returns the stored value.';
  const bullets = '- The cache keeps one entry.\n- So a read returns it.';
  const good = proseStyleTotals([
    checkProseStyle(prose),
    checkProseStyle(`${prose}\n\n- \`a.ts\`\n- \`b.ts\`\n- \`c.ts\``),
  ]);
  assert.equal(good.texts, 2);
  assert.equal(good.bulletShare, 3 / 5);
  assert.deepEqual(proseStyleBar(proseStyleTotals([checkProseStyle(prose)])), { pass: true, misses: [] });
  const bad = proseStyleBar(proseStyleTotals([checkProseStyle(bullets), checkProseStyle('It should work; it may.')]));
  assert.equal(bad.pass, false);
  assert.equal(bad.misses.length, 4, 'bullet share, split reasoning, modals and semicolons');
  const text = formatProseStyleReport([
    { id: 'case-a', text: prose },
    { id: 'case-b', text: bullets },
  ]);
  assert.match(text, /case-a: bullets 0\/1 lines/);
  assert.match(text, /case-b: bullets 2\/2 lines \(100%\) · all-bullet sections 1 \(1 not a list\)/);
  assert.match(text, /Style bar: MISS/);
});

void test('the eval report adds the excerpt check per section: written, tied before trimming, trimmed, dropped', () => {
  const items = [
    { id: 'a', text: 'One.', excerpts: { seen: 3, tied: 2, kept: 2, trimmed: 1, dropped: 1 } },
    { id: 'a (details)', text: 'Two.' },
    { id: 'b', text: 'Three.', excerpts: { seen: 1, tied: 0, kept: 0, trimmed: 0, dropped: 1 } },
  ];
  assert.deepEqual(excerptTotals(items), { sections: 2, excerpts: 4, perSection: 2, tiedShare: 0.5, trimmedShare: 0.25, droppedShare: 0.5 });
  const text = formatProseStyleReport(items);
  for (const term of [/excerpts 3/, /tied 2/, /2\.0 per section/, /50%/, /25%/]) assert.match(text, term);
  assert.doesNotMatch(formatProseStyleReport([{ id: 'c', text: 'Plain.' }]), /Excerpts/, 'no line without excerpt counts');
});

void test('two one-sentence items are a list, also when they start with a pronoun', () => {
  const details = '- `retryDelayMs` resets after a success.\n- An empty queue returns at once.';
  assert.deepEqual(checkProseStyle(details).bulletOnlySections, [{ items: 2, listLike: true }]);
  for (const opener of ['It', 'That', 'Also', 'And', 'This'])
    assert.equal(
      checkProseStyle(`- The reader keeps the cache.\n- ${opener} writes go to the store.`).bulletOnlySections[0]
        .listLike,
      true,
      opener
    );
});

void test('separate edge cases with bold lead-in labels are a list; labelled reasoning is not', () => {
  // The shape the grounding eval flagged (author-claim-backoff details: 3/3 bullet lines, 4 sentences, 1 not a list):
  // the label "**Cancelled context.**" was counted as a sentence of its own.
  const details = [
    '- A success on the first call returns at once, with no sleep.',
    '- **Cancelled context.** The loop does not check `ctx` between attempts.',
    '- **Last failure:** after `MaxRetries` failures, `withRetry` returns the last error.',
  ].join('\n');
  assert.deepEqual(checkProseStyle(details).bulletOnlySections, [{ items: 3, listLike: true }]);
  // A label of up to three words counts whatever the length of the text after it.
  assert.deepEqual(checkProseStyle('- **Cancel.** Ignored.\n- **Retry.** Waits.').bulletOnlySections, [{ items: 2, listLike: true }]);
  for (const reasoning of [
    '- **Cache.** The cache keeps entries.\n- **Reads.** So reads are fast.',
    '- **Cache.** The cache keeps entries.\n- **Then.** The writer clears them.',
    '- **Cache.** The cache keeps entries.\n- **Reads.** Therefore reads are fast.',
    '- **Cache.** The cache keeps entries. It never expires them.\n- **Reads.** Reads are fast.',
    // A whole bold sentence is not a label: more than six words, or four to six with no more words after it.
    '- **The cache keeps one entry for each key in memory.** It never expires them.\n- **Reads.** Reads are fast.',
    '- **The retry loop stops early.** Always.\n- **Reads.** Reads are fast.',
  ])
    assert.equal(checkProseStyle(reasoning).bulletOnlySections[0].listLike, false, reasoning);
});

void test('a fence inside a list item ends lazy continuation', () => {
  const report = checkProseStyle('- An item\n  ```\n  code\n  ```\nNot a continuation.');
  assert.equal(report.bulletLines, 1);
  assert.equal(report.proseLines, 2);
  assert.deepEqual(report.bulletOnlySections, []);
  const indented = checkProseStyle('- An item\n  ```\n  code\n  ```\n  Its continuation.');
  assert.equal(indented.bulletLines, 2);
});

void test('a fence inside a blockquote is code too', () => {
  const report = checkProseStyle('> ```\n> a; b; should\n> ```\n> Quoted text.');
  assert.equal(report.proseLines, 1);
  assert.deepEqual([report.semicolons, report.bannedModals], [[], []]);
});

void test('the month May, hex entities and an unpaired backtick read as they should', () => {
  const month = checkProseStyle('The release ships in May. May 5 is the date. It changed by May 2024. It may slip.');
  assert.deepEqual(
    month.bannedModals.map((item) => item.word),
    ['may']
  );
  assert.equal(checkProseStyle('May the writer retry?').bannedModals.length, 1, 'a modal at the start of a sentence');
  assert.equal(
    checkProseStyle('The writer retries. Then it May fail.').bannedModals.length,
    1,
    'a capital May mid-sentence'
  );
  assert.equal(checkProseStyle('## Retries May fail\n\nText.').bannedModals.length, 1, 'headings too');
  assert.deepEqual(checkProseStyle('A hex entity &#x3B; and &#59; stay quiet.').semicolons, []);
  assert.equal(
    checkProseStyle('A stray ` backtick; no closer.').semicolons.length,
    1,
    'an unpaired backtick stays literal'
  );
});

void test('a bullet share of exactly 40% misses the bar', () => {
  const totals = proseStyleTotals([checkProseStyle('One.\n\nTwo.\n\nThree.\n\n- `a.ts`\n- `b.ts`')]);
  assert.equal(totals.bulletShare, 0.4);
  assert.equal(proseStyleBar(totals).pass, false);
});

void test('a quoted fence inside a quoted fence stays code, and a fence joins the item it is indented under', () => {
  const nested = checkProseStyle('> ```md\n> > ```\n> > a; b; should\n> > ```\n> ```\n> Text.');
  assert.deepEqual([nested.semicolons, nested.bannedModals, nested.proseLines], [[], [], 1]);
  const raw = checkProseStyle('```\n> ```\n> a; b\n```\nText.');
  assert.deepEqual([raw.semicolons, raw.proseLines], [[], 1], 'a quote inside a raw fence is code');
  const deep = checkProseStyle('10. An item\n\n    ```\n    code\n    ```\n\n    Its continuation.');
  assert.equal(deep.bulletLines, 2, 'the fence sits at the content column of "10. "');
  const shallow = checkProseStyle('10. An item\n  ```\n  code\n  ```\n    Not a continuation.');
  assert.equal(shallow.bulletLines, 1, 'a fence left of the content column ends the item');
});

void test('the miss message matches the bar condition', () => {
  const totals = proseStyleTotals([checkProseStyle('One.\n\nTwo.\n\nThree.\n\n- `a.ts`\n- `b.ts`')]);
  assert.match(proseStyleBar(totals).misses[0], /40% ≥ 40%/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  carriedTerms,
  EDUCATIONAL_TERMS_PER_SECTION,
  mergeSectionTerms,
  normalizeReviewTerms,
  normalizeSectionTerms,
  plainTermText,
  TERM_HREF_PREFIX,
  termIdsIn,
  termMarkdown,
  TERMS_PER_SECTION,
  termsDirective,
} from '../lib/explanation-terms';
import { generateReviewGuide, generateSlide } from '../lib/agent';
import { getProvider, type GenerateOptions } from '../lib/provider';
import { DEFAULT_CODEX_MODEL } from '../lib/models';

const budget = { name: 'Retry budget', text: 'How many retries a worker may still spend.' };
const slot = { name: 'Queue slot', text: 'A place a command holds while it runs.' };

void test("a writer's terms are cleaned and capped; invalid ones are dropped", () => {
  assert.deepEqual(normalizeSectionTerms({ 'retry-budget': budget }), { 'retry-budget': budget });
  assert.deepEqual(
    normalizeSectionTerms({
      'Retry Budget': budget,
      '1st': budget,
      'no-text': { name: 'No text', text: '  ' },
      'not-object': 'x',
      'queue-slot': { name: '  Queue   slot ', text: slot.text },
    }),
    { 'queue-slot': slot },
    'ids are lowercase and hyphenated, names and texts are trimmed'
  );
  assert.deepEqual(normalizeSectionTerms([{ id: 'queue-slot', ...slot }, { id: 'queue-slot', ...budget }]), { 'queue-slot': slot }, 'a list is read too, first wins');
  const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`term-${i}`, budget]));
  assert.equal(Object.keys(normalizeSectionTerms(many) ?? {}).length, TERMS_PER_SECTION);
  assert.equal(Object.keys(normalizeSectionTerms(many, EDUCATIONAL_TERMS_PER_SECTION) ?? {}).length, EDUCATIONAL_TERMS_PER_SECTION);
  assert.equal(normalizeSectionTerms(null), undefined);
  assert.equal(normalizeSectionTerms({}), undefined);
  assert.equal(normalizeSectionTerms({ x: { name: 'n'.repeat(500), text: 't' } })?.x.name.length, 80);
});

void test('parallel writers defining the same term keep the first definition, in section order', () => {
  const merged = mergeSectionTerms([
    { sectionId: 'slide-1', terms: { 'retry-budget': budget } },
    { sectionId: 'slide-2', terms: { 'retry-budget': { name: 'Budget', text: 'A second definition.' }, 'queue-slot': slot } },
    { sectionId: 'slide-3' },
  ]);
  assert.deepEqual(merged, {
    'retry-budget': { ...budget, sectionId: 'slide-1' },
    'queue-slot': { ...slot, sectionId: 'slide-2' },
  });
  assert.equal(mergeSectionTerms([{ sectionId: 'slide-1' }]), undefined);
  assert.deepEqual(
    mergeSectionTerms([{ sectionId: 'slide-2', terms: { 'retry-budget': slot } }], { 'retry-budget': { ...budget, sectionId: 'slide-1' } }),
    { 'retry-budget': { ...budget, sectionId: 'slide-1' } },
    'a kept definition comes first'
  );
});

void test('saved maps are read fail closed; older explanations have none', () => {
  assert.equal(normalizeReviewTerms(undefined), undefined);
  assert.equal(normalizeReviewTerms('terms'), undefined);
  assert.deepEqual(normalizeReviewTerms({ 'retry-budget': { ...budget, sectionId: 'slide-1' }, Bad: budget, 'no-name': { text: 'x' } }), {
    'retry-budget': { ...budget, sectionId: 'slide-1' },
  });
  assert.deepEqual(normalizeReviewTerms({ 'queue-slot': { ...slot, sectionId: 7 } }), { 'queue-slot': slot });
});

void test('markers become term links; undefined ones read as plain text, never as a broken marker', () => {
  const terms = { 'retry-budget': { ...budget, sectionId: 'slide-1' } };
  assert.equal(termMarkdown('Each worker has a [[retry-budget]].', terms), `Each worker has a [Retry budget](${TERM_HREF_PREFIX}retry-budget).`);
  assert.equal(termMarkdown('It spends its [[retry-budget|budget]] first.', terms), `It spends its [budget](${TERM_HREF_PREFIX}retry-budget) first.`);
  assert.equal(termMarkdown('A [[queue-slot]] and a [[queue-slot|slot]].', terms), 'A queue slot and a slot.');
  assert.equal(termMarkdown('No [[retry-budget]] here.', undefined), 'No retry budget here.');
  assert.equal(termMarkdown('Shown *text* [[retry-budget|a_b]].', terms), `Shown *text* [a\\_b](${TERM_HREF_PREFIX}retry-budget).`, 'shown text is literal');
  assert.equal(termMarkdown('Bash `[[ -f x ]]` and `[[retry-budget]]` stay code.', terms), 'Bash `[[ -f x ]]` and `[[retry-budget]]` stay code.');
  const fenced = '```ts\nconst a = [[retry-budget]];\n```\nAfter [[retry-budget]].';
  assert.equal(termMarkdown(fenced, terms), `\`\`\`ts\nconst a = [[retry-budget]];\n\`\`\`\nAfter [Retry budget](${TERM_HREF_PREFIX}retry-budget).`);
  assert.equal(termMarkdown('Not a marker: [[Upper]] or [[x|]].', terms), 'Not a marker: [[Upper]] or [[x|]].');
  assert.equal(termMarkdown('Plain text.', terms), 'Plain text.');
});

void test('plain text for chat and search, and the ids a text marks', () => {
  const terms = { 'retry-budget': budget };
  assert.equal(plainTermText('A [[retry-budget]], its [[retry-budget|budget]], a [[queue-slot]].', terms), 'A Retry budget, its budget, a queue slot.');
  assert.deepEqual(termIdsIn('A [[retry-budget]] and `[[queue-slot]]`, then [[queue-slot|slot]].'), ['retry-budget', 'queue-slot']);
});

void test('a local Update carries the terms its kept sections define or mark, under their new ids', () => {
  const previous = {
    'retry-budget': { ...budget, sectionId: 'slide-3' },
    'queue-slot': { ...slot, sectionId: 'slide-1' },
    unused: { name: 'Unused', text: 'Defined in a section that is gone.', sectionId: 'slide-2' },
  };
  const kept = [{ id: 'slide-3', narrative: 'Uses a [[queue-slot]].' }];
  assert.deepEqual(carriedTerms(previous, kept), {
    'retry-budget': { ...budget, sectionId: 'slide-1' },
    'queue-slot': slot,
  });
  assert.equal(carriedTerms(undefined, kept), undefined);
});

void test('every style defines terms; Educational allows more; writers return them cleaned', async (t) => {
  assert.match(termsDirective(false), new RegExp(`At most ${TERMS_PER_SECTION} terms`));
  assert.match(termsDirective(true), new RegExp(`At most ${EDUCATIONAL_TERMS_PER_SECTION} terms`));
  assert.match(termsDirective(false), /\[\[retry-budget\|retry budgets\]\]/);
  const calls: GenerateOptions[] = [];
  const outputs = [
    JSON.stringify({ narrative: 'A [[retry-budget]].', terms: { 'retry-budget': budget, BAD: slot }, educationNotes: [{ concept: 'x', explanation: 'y' }] }),
    JSON.stringify({ prTitle: 'T', summary: 'S', riskLevel: 'low', slides: [{ id: 's', narrative: 'N', terms: [{ id: 'queue-slot', ...slot }] }] }),
  ];
  t.mock.method(getProvider('codex'), 'generate', (options: GenerateOptions) => {
    calls.push(options);
    return Promise.resolve(outputs.shift() ?? '');
  });
  const slide = await generateSlide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, topicContext: 'Source.' });
  assert.deepEqual(slide.terms, { 'retry-budget': budget });
  assert.equal(slide.educationNotes, undefined, 'notes are no longer written');
  assert.ok(calls[0].systemPrompt.includes(termsDirective(false)));
  assert.match(calls[0].content, /"terms": \{ "<term-id>": \{ "name": string, "text": string \} \}/);
  assert.doesNotMatch(calls[0].content, /educationNotes/);
  const whole = await generateReviewGuide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, contextPackage: 'Diff', prUrl: 'u', educationMode: true });
  assert.deepEqual(whole.slides[0].terms, { 'queue-slot': slot });
  assert.ok(calls[1].systemPrompt.includes(termsDirective(true)));
});

void test('writers return optional details, and the prompt keeps essential qualifications in the narrative', async (t) => {
  const { DETAILS_DIRECTIVE } = await import('../lib/explanation-excerpts');
  assert.match(DETAILS_DIRECTIVE, /Essential qualifications stay in the narrative/);
  assert.match(DETAILS_DIRECTIVE, /Never restate the narrative/);
  assert.match(DETAILS_DIRECTIVE, /Return "" when there is nothing/);
  const calls: GenerateOptions[] = [];
  const outputs = [JSON.stringify({ narrative: 'N', details: '  - Also on retry.  ' }), JSON.stringify({ narrative: 'N', details: '' })];
  t.mock.method(getProvider('codex'), 'generate', (options: GenerateOptions) => {
    calls.push(options);
    return Promise.resolve(outputs.shift() ?? '');
  });
  assert.equal((await generateSlide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, topicContext: 'Source.' })).details, '- Also on retry.');
  assert.equal((await generateSlide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, topicContext: 'Source.' })).details, undefined);
  assert.ok(calls[0].systemPrompt.includes(DETAILS_DIRECTIVE));
  assert.match(calls[0].content, /"details": string/);
});

void test('markers inside code stay code: equal backtick runs and indented blocks', async () => {
  const { splitCodeSpans } = await import('../lib/explanation-terms');
  const terms = { 'retry-budget': budget };
  const link = `[Retry budget](${TERM_HREF_PREFIX}retry-budget)`;
  assert.deepEqual(splitCodeSpans('a ``x ` [[retry-budget]]`` b'), ['a ', '``x ` [[retry-budget]]``', ' b']);
  assert.equal(termMarkdown('Code ``x ` [[retry-budget]]`` then [[retry-budget]].', terms), `Code \`\`x \` [[retry-budget]]\`\` then ${link}.`);
  assert.equal(termMarkdown('An open ` tick then [[retry-budget]].', terms), `An open \` tick then ${link}.`);
  const block = 'Before.\n\n    const a = [[retry-budget]];\n    more();\n\nAfter [[retry-budget]].';
  assert.equal(termMarkdown(block, terms), `Before.\n\n    const a = [[retry-budget]];\n    more();\n\nAfter ${link}.`);
  const list = '- One:\n\n    a nested [[retry-budget]] paragraph';
  assert.equal(termMarkdown(list, terms), `- One:\n\n    a nested ${link} paragraph`, 'a list item’s indented text is text');
});

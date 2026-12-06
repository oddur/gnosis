import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EXPLANATION_SHAPES,
  normalizeExplanationShape,
  shapeDirective,
  SHAPE_PLANNER_DIRECTIVE,
  singleSection,
} from '../lib/explanation-shape';
import { CHAPTER_GROUPING_DIRECTIVE } from '../lib/review-planning';
import { generateReviewGuide, generateSlide, planReview, PLANNER_SYSTEM } from '../lib/agent';
import { getProvider, type GenerateOptions } from '../lib/provider';
import { DEFAULT_CODEX_MODEL } from '../lib/models';

void test('a missing or unknown shape reads as a feature, so older explanations keep their overview', () => {
  for (const shape of EXPLANATION_SHAPES) assert.equal(normalizeExplanationShape(shape), shape);
  for (const bad of [undefined, null, '', 'bugfix', 3, {}]) assert.equal(normalizeExplanationShape(bad), 'feature');
  assert.equal(singleSection({ slides: [{}] }), false, 'an explanation saved before shapes');
  assert.equal(singleSection({ shape: 'small-fix', slides: [{}] }), true);
  assert.equal(singleSection({ shape: 'small-fix', slides: [{}, {}] }), false, 'a second section brings the overview back');
  assert.equal(singleSection({ shape: 'api', slides: [{}] }), false);
});

void test('each shape has its recipe from the Review Studio guidance', () => {
  assert.match(shapeDirective('small-fix'), /triggering condition/);
  assert.match(shapeDirective('small-fix'), /wrong outcome/);
  assert.match(shapeDirective('small-fix'), /before\/after excerpt/);
  assert.match(shapeDirective('small-fix'), /test that pins it/);
  assert.match(shapeDirective('api'), /usage example/);
  assert.match(shapeDirective('api'), /ownership and lifetime/);
  assert.match(shapeDirective('api'), /failure behavior/);
  assert.match(shapeDirective('concurrency'), /ownership and ordering/);
  assert.match(shapeDirective('concurrency'), /failure boundaries/);
  assert.match(shapeDirective('concurrency'), /costs/);
  assert.match(shapeDirective('refactor'), /stay the same/);
  assert.match(shapeDirective('feature'), /new behavior/);
});

void test('the planner returns a shape, keeps "no chapter count", and a bad shape is a feature', async (t) => {
  assert.ok(PLANNER_SYSTEM.includes(SHAPE_PLANNER_DIRECTIVE));
  assert.ok(PLANNER_SYSTEM.includes(CHAPTER_GROUPING_DIRECTIVE));
  assert.match(SHAPE_PLANNER_DIRECTIVE, /do not aim for a chapter count/);
  const shapes = ['small-fix', 'nonsense', undefined];
  const contents: string[] = [];
  t.mock.method(getProvider('codex'), 'generate', (options: GenerateOptions) => {
    contents.push(options.content);
    const shape = shapes.shift();
    return Promise.resolve(
      JSON.stringify({ summary: 'S', riskLevel: 'low', ...(shape ? { shape } : {}), topics: [{ title: 'T', hunkIds: [] }] })
    );
  });
  assert.equal((await planReview('hunk-0', 'context', 'codex', DEFAULT_CODEX_MODEL)).shape, 'small-fix');
  assert.equal((await planReview('hunk-0', 'context', 'codex', DEFAULT_CODEX_MODEL)).shape, 'feature');
  assert.equal((await planReview('hunk-0', 'context', 'codex', DEFAULT_CODEX_MODEL)).shape, 'feature');
  assert.match(contents[0], /"shape": "small-fix" \| "api" \| "concurrency" \| "refactor" \| "feature"/);
});

void test("writers get the planned shape's recipe, and the single-pass writer picks one itself", async (t) => {
  const systems: string[] = [];
  const responses = [JSON.stringify({ narrative: 'N' }), JSON.stringify({ narrative: 'N' }), JSON.stringify({ prTitle: 'T', summary: 'S', riskLevel: 'low', shape: 'api', slides: [] })];
  t.mock.method(getProvider('codex'), 'generate', (options: GenerateOptions) => {
    systems.push(options.systemPrompt);
    return Promise.resolve(responses.shift() ?? '');
  });
  await generateSlide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, topicContext: 'Source.', shape: 'small-fix' });
  await generateSlide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, topicContext: 'Source.' });
  const whole = await generateReviewGuide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, contextPackage: 'Diff', prUrl: 'u' });
  assert.ok(systems[0].includes(shapeDirective('small-fix')));
  assert.ok(!systems[0].includes(shapeDirective('concurrency')), 'only the planned recipe');
  assert.ok(!systems[1].includes('SHAPE —'), 'no shape, no recipe');
  for (const shape of EXPLANATION_SHAPES) assert.ok(systems[2].includes(shapeDirective(shape)));
  assert.equal(whole.shape, 'api');
});

void test('a single section shows the summary unless its first line already says it', async () => {
  const { singleSectionSummary } = await import('../lib/explanation-shape');
  assert.equal(singleSectionSummary('Trims names before joining paths.', 'The bridge doubles one flush step.'), 'Trims names before joining paths.');
  assert.equal(singleSectionSummary('Trims **names** before joining paths.', 'Trims names before joining paths!\n\nMore.'), undefined);
  assert.equal(singleSectionSummary('Trims the [[path-name|names]].', 'Trims the names, then joins them.'), undefined);
  assert.equal(singleSectionSummary('  ', 'Anything.'), undefined);
});

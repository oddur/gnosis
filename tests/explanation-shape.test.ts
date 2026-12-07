import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendShapeOverride,
  BASELINE_RECIPE,
  EXPLANATION_SHAPES,
  fixedShape,
  localUpdateShape,
  shapeChoiceChanges,
  writtenShape,
  MAX_SHAPE_OVERRIDES,
  readExplanationShape,
  resolveShapeDetection,
  SHAPE_DETECTION_DIRECTIVE,
  SHAPES,
  shapeDirective,
  shapeFields,
  shapeLine,
  shapeLineText,
  shapeOverride,
  SINGLE_SECTION_DIRECTIVE,
  singleSection,
  singleSectionSummary,
  userShape,
} from '../lib/explanation-shape';
import { CHAPTER_GROUPING_DIRECTIVE } from '../lib/review-planning';
import { generateReviewGuide, generateSlide, planReview, PLANNER_SYSTEM, plannerSystem } from '../lib/agent';
import { getProvider, type GenerateOptions } from '../lib/provider';
import { DEFAULT_CODEX_MODEL } from '../lib/models';
import { normalizeExplanationOptions, normalizeExplanationPreferences } from '../lib/explanation-options';
import { rememberExplanationDefault } from '../lib/repository-settings';

/** A saved explanation's shape, which must read as one. */
const read = (fields: Parameters<typeof readExplanationShape>[0]) => {
  const view = readExplanationShape(fields);
  assert.ok(view);
  return view;
};
const entry = (shape: string, role: string, reason: unknown = `${shape} in src/a.ts`, confidence = 'high') => ({ shape, role, reason, confidence });

void test('eleven shapes, each with an entry test and a recipe of 3–5 lines', () => {
  assert.deepEqual([...EXPLANATION_SHAPES].sort(), ['api', 'bugfix', 'concurrency', 'data', 'dependency', 'mechanical', 'performance', 'refactor', 'revert', 'security', 'ui']);
  for (const shape of EXPLANATION_SHAPES) {
    assert.ok(SHAPES[shape].entry.length > 10, shape);
    assert.ok(SHAPES[shape].recipe.length >= 3 && SHAPES[shape].recipe.length <= 5, shape);
    assert.ok(SHAPE_DETECTION_DIRECTIVE.includes(`"${shape}": the change ${SHAPES[shape].entry}`), `${shape}'s entry test reaches the planner`);
  }
  assert.match(SHAPES.bugfix.entry, /wrong outcome for a specific input or state/);
  assert.match(SHAPES.mechanical.entry, /same rule applied in many places/);
  assert.match(SHAPES.revert.entry, /undoes an earlier commit/);
  // Concurrency (protocols included) and API changes require guaranteed / not guaranteed and before vs after.
  for (const shape of ['concurrency', 'api'] as const)
    assert.ok(SHAPES[shape].recipe.some((line) => /^Required:.*guaranteed.*before vs after/.test(line)), shape);
  assert.match(SHAPES.concurrency.entry, /protocol/);
});

void test('the baseline is always given, in order; a shape adds to it and General is the baseline only', () => {
  const order = [
    'Outcome',
    'Needed context',
    'How it works',
    'Guaranteed and not guaranteed',
    'What callers must now do',
    'Before vs after',
    'Costs or failure modes',
    'Evidence',
    'Open questions',
  ].map((point) => BASELINE_RECIPE.indexOf(point));
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), 'the mechanism-shaped points, in order');
  assert.match(BASELINE_RECIPE, /only where they are relevant/);
  assert.match(BASELINE_RECIPE, /Points 1 and 3 are always required/);
  assert.match(BASELINE_RECIPE, /never add filler/);
  assert.match(BASELINE_RECIPE, /HEADINGS:.*claim.*never a topic label/s, 'headings state a mechanism or consequence');
  const general = shapeDirective();
  assert.ok(general.startsWith(BASELINE_RECIPE));
  assert.ok(!general.includes('SHAPE —'), 'General adds no recipe');
  const shaped = shapeDirective({ primary: 'bugfix', extras: ['concurrency'] });
  assert.ok(shaped.startsWith(BASELINE_RECIPE), 'a shape never replaces the baseline');
  assert.ok(shaped.includes(SHAPES.bugfix.recipe[0]) && shaped.includes(SHAPES.concurrency.recipe[0]));
  assert.ok(!shaped.includes(SHAPES.api.recipe[0]), 'only the applied recipes');
  assert.ok(shaped.indexOf('bugfix (primary)') < shaped.indexOf('ALSO — concurrency'), 'the primary sets the order, the extra adds');
});

void test('detection parses; caps apply; anything doubtful falls back to General', () => {
  assert.deepEqual(resolveShapeDetection([entry('bugfix', 'primary', 'Guards the empty path in resolvePaths.'), entry('concurrency', 'extra')]), {
    primary: 'bugfix',
    extras: ['concurrency'],
    reasons: { bugfix: 'Guards the empty path in resolvePaths.', concurrency: 'concurrency in src/a.ts' },
    confidence: { bugfix: 'high', concurrency: 'high' },
    source: 'detected',
  });
  const general = { extras: [], reasons: {}, confidence: {}, source: 'detected' };
  for (const [why, value] of [
    ['low confidence', [entry('bugfix', 'primary', 'r', 'low')]],
    ['no reason', [entry('bugfix', 'primary', '')]],
    ['a missing reason', [{ shape: 'bugfix', role: 'primary', confidence: 'high' }]],
    ['a reason that is not one line', [entry('bugfix', 'primary', 'x'.repeat(401))]],
    ['an unknown shape', [entry('feature', 'primary')]],
    ['an old shape', [entry('small-fix', 'primary')]],
    ['no role', [{ shape: 'bugfix', reason: 'r', confidence: 'high' }]],
    ['only extras', [entry('ui', 'extra')]],
    ['an empty list', []],
    ['not a list', 'bugfix'],
    ['nothing', undefined],
  ] as const)
    assert.deepEqual(resolveShapeDetection(value), general, why);
  // A doubtful primary takes its extras with it: fail closed.
  assert.deepEqual(resolveShapeDetection([entry('bugfix', 'primary', 'r', 'low'), entry('ui', 'extra')]).extras, []);
  // One primary, at most two extras; a low extra or a repeat is dropped, a second primary is ignored.
  const capped = resolveShapeDetection([
    entry('ui', 'primary'),
    entry('api', 'primary'),
    entry('ui', 'extra'),
    entry('data', 'extra', 'r', 'low'),
    entry('security', 'extra'),
    entry('security', 'extra'),
    entry('performance', 'extra'),
    entry('revert', 'extra'),
  ]);
  assert.equal(capped.primary, 'ui');
  assert.deepEqual(capped.extras, ['security', 'performance']);
  assert.deepEqual(Object.keys(capped.reasons).sort(), ['performance', 'security', 'ui']);
});

void test('saved explanations map when read, without a rewrite', () => {
  const legacy = (shape: string) => readExplanationShape({ shape });
  assert.deepEqual(legacy('small-fix'), { primary: 'bugfix', extras: [], reasons: {}, source: 'earlier' });
  for (const same of ['api', 'concurrency', 'refactor'])
    assert.deepEqual(legacy(same), { primary: same, extras: [], reasons: {}, source: 'earlier' });
  assert.deepEqual(legacy('feature'), { extras: [], reasons: {}, source: 'earlier' }, 'feature reads as General');
  assert.equal(readExplanationShape({}), undefined, 'before shapes: no line at all');
  for (const value of ['small-fix', 'api', 'feature'])
    assert.equal(shapeLine(read({ shape: value })).note, 'Detected earlier.', `${value}: no reason`);
  assert.equal(shapeLine(read({ shape: 'feature' })).label, 'General');
  assert.equal(shapeLine(read({ shape: 'small-fix' })).label, 'Bugfix');
  const saved = { shape: 'refactor', shapeExtras: ['refactor', 'nonsense', 'ui', 'api', 'data'], shapeReasons: { refactor: 'Moves flush into Store.', ui: 7 }, shapeSource: 'detected' } as never;
  assert.deepEqual(readExplanationShape(saved), { primary: 'refactor', extras: ['ui', 'api'], reasons: { refactor: 'Moves flush into Store.' }, source: 'detected' }, 'invalid parts drop');
});

void test('the shape line: detected with reasons, set by you, and General', () => {
  const detected = read(shapeFields(resolveShapeDetection([entry('bugfix', 'primary', 'Trims names in resolvePaths'), entry('concurrency', 'extra', 'Flushes under the queue lock.')])));
  assert.equal(shapeLineText(shapeLine(detected)), 'Bugfix · also concurrency — Detected: Trims names in resolvePaths. Also concurrency: Flushes under the queue lock.');
  assert.equal(shapeLineText(shapeLine(read(shapeFields(userShape('bugfix'))))), 'Bugfix — Set by you');
  assert.equal(shapeLineText(shapeLine(read(shapeFields(userShape('general'))))), 'General — Set by you');
  assert.equal(
    shapeLineText(shapeLine(read(shapeFields(resolveShapeDetection([]))))),
    'General — No specific shape matched, so this uses the general explanation.'
  );
  assert.equal(shapeLine(read(shapeFields(userShape('api')))).also.length, 0);
});

void test('a set shape skips detection and is kept on Regenerate; Detect detects again; updates keep their shape', () => {
  assert.deepEqual(fixedShape('bugfix'), userShape('bugfix'));
  assert.deepEqual(userShape('bugfix'), { primary: 'bugfix', extras: [], reasons: {}, confidence: {}, source: 'user' }, 'exactly that primary, no extras');
  assert.deepEqual(userShape('general'), { extras: [], reasons: {}, confidence: {}, source: 'user' }, 'General forces the baseline');
  assert.equal(fixedShape(undefined), undefined, 'Detect: the planner detects');
  // An update keeps the explanation's shapes; the reader's setting still wins.
  const kept = shapeFields(resolveShapeDetection([entry('api', 'primary'), entry('ui', 'extra')]));
  assert.deepEqual(fixedShape(undefined, kept), { primary: 'api', extras: ['ui'] });
  assert.deepEqual(fixedShape('data', kept), userShape('data'));
  assert.deepEqual(fixedShape(undefined, {}), { extras: [] }, 'an update of one saved before shapes stays General');
  // Regenerate restores the explanation's options (src/main.ts explanationSetupOptions): the shape is among them.
  assert.equal(normalizeExplanationOptions({ shape: 'bugfix' }).shape, 'bugfix');
  assert.equal(normalizeExplanationOptions({ shape: 'general' }).shape, 'general');
  assert.equal('shape' in normalizeExplanationOptions({}), false, 'Detect is no value');
  assert.equal('shape' in normalizeExplanationOptions({ shape: 'feature' }), false, 'an unknown value is Detect');
});

void test('Shape is never remembered for a repository', () => {
  const options = { ...normalizeExplanationOptions({ style: 'in-depth' }), shape: 'security' as const };
  assert.equal('shape' in normalizeExplanationPreferences(options), false);
  const patch = rememberExplanationDefault({}, 'org/repo', options, false);
  assert.equal(patch.repositorySettings?.['org/repo']?.explanation?.style, 'in-depth');
  const saved: object | undefined = patch.repositorySettings['org/repo'].explanation;
  assert.ok(saved);
  assert.equal('shape' in saved, false);
  const local = rememberExplanationDefault({}, 'local:/tmp/repo', options, false);
  assert.equal('shape' in (local.localExplanationPreferences?.['local:/tmp/repo'] as object), false);
});

void test('the override log: only a changed detected shape, bounded, local', () => {
  const detected = shapeFields(resolveShapeDetection([entry('bugfix', 'primary')]));
  assert.deepEqual(shapeOverride(detected, 'ui', 'https://github.com/o/r/pull/1', 'T'), { detected: 'bugfix', chosen: 'ui', prUrl: 'https://github.com/o/r/pull/1', at: 'T' });
  assert.equal(shapeOverride(detected, 'bugfix', 'u', 'T'), undefined, 'the same shape is no change');
  assert.equal(shapeOverride(detected, undefined, 'u', 'T'), undefined, 'Detect again is no change');
  assert.equal(shapeOverride(shapeFields(userShape('ui')), 'api', 'u', 'T'), undefined, 'a shape the reader set was not detected');
  assert.equal(shapeOverride({}, 'api', 'u', 'T'), undefined, 'nothing was detected before shapes');
  assert.deepEqual(shapeOverride({ shape: 'feature' }, 'api', 'u', 'T')?.detected, 'general', 'an earlier feature was General');
  let saved: unknown = { entries: [{ bad: true }] };
  for (let i = 0; i < MAX_SHAPE_OVERRIDES + 5; i++) saved = { entries: appendShapeOverride(saved, { detected: 'general', chosen: 'ui', prUrl: `u${i}`, at: 'T' }) };
  const entries = (saved as { entries: { prUrl: string }[] }).entries;
  assert.equal(entries.length, MAX_SHAPE_OVERRIDES);
  assert.equal(entries.at(-1)?.prUrl, `u${MAX_SHAPE_OVERRIDES + 4}`, 'newest last; the oldest go');
});

void test('one section is a single page for any shape, General included', () => {
  assert.equal(singleSection({ slides: [{}] }), true);
  assert.equal(singleSection({ slides: [{}, {}] }), false, 'a second section brings the overview back');
  assert.equal(singleSection({ shape: 'api', slides: [{}] } as never), true);
  assert.equal(singleSection({ slides: [] }), false);
  assert.match(SINGLE_SECTION_DIRECTIVE, /If the whole change answers one reader question, write one section; do not split a small change to fill an overview\./);
  assert.match(SINGLE_SECTION_DIRECTIVE, /usually under about 80 changed lines in 1–3 files/);
  assert.match(SINGLE_SECTION_DIRECTIVE, /guidance, not a limit/);
});

void test('the planner detects in its own call, with the schema, and a stub answer is resolved in code', async (t) => {
  assert.ok(PLANNER_SYSTEM.includes(SHAPE_DETECTION_DIRECTIVE));
  assert.ok(PLANNER_SYSTEM.includes(BASELINE_RECIPE));
  assert.ok(PLANNER_SYSTEM.includes(SINGLE_SECTION_DIRECTIVE));
  assert.ok(PLANNER_SYSTEM.includes(CHAPTER_GROUPING_DIRECTIVE));
  const answers = [
    { shapes: [entry('bugfix', 'primary'), entry('ui', 'extra'), entry('api', 'extra'), entry('data', 'extra')] },
    { shapes: [entry('bugfix', 'primary', 'r', 'low')] },
    { shape: 'small-fix' },
    { shapes: [entry('bugfix', 'primary')] },
  ];
  const calls: GenerateOptions[] = [];
  t.mock.method(getProvider('codex'), 'generate', (options: GenerateOptions) => {
    calls.push(options);
    return Promise.resolve(JSON.stringify({ summary: 'S', riskLevel: 'low', ...answers.shift(), topics: [{ title: 'T', hunkIds: [] }] }));
  });
  const capped = await planReview('hunk-0', 'context', 'codex', DEFAULT_CODEX_MODEL);
  assert.deepEqual([capped.shapeInfo?.primary, capped.shapeInfo?.extras], ['bugfix', ['ui', 'api']]);
  assert.equal('shapes' in capped, false, 'the raw answer is replaced');
  assert.equal((await planReview('hunk-0', 'context', 'codex', DEFAULT_CODEX_MODEL)).shapeInfo?.primary, undefined, 'low confidence: General');
  assert.equal((await planReview('hunk-0', 'context', 'codex', DEFAULT_CODEX_MODEL)).shapeInfo?.primary, undefined, 'an old field: General');
  assert.match(calls[0].content, /"shapes": \[\{ "shape": "bugfix" \| /);
  assert.match(calls[0].content, /"role": "primary" \| "extra", "reason": string, "confidence": "high" \| "low"/);
  assert.equal(calls.length, 3, 'no extra model call for detection');
  // A shape the reader set: the planner is told it, is not asked to detect, and its answer is ignored.
  const set = await planReview('hunk-0', 'context', 'codex', DEFAULT_CODEX_MODEL, undefined, false, undefined, undefined, 'off', userShape('ui'));
  assert.equal(set.shapeInfo, undefined, 'nothing detected');
  assert.ok(!calls[3].systemPrompt.includes(SHAPE_DETECTION_DIRECTIVE));
  assert.match(calls[3].systemPrompt, /already set: "ui"\. Do not classify the change/);
  assert.ok(!calls[3].content.includes('"shapes"'), 'no shapes field in the schema');
  assert.equal(plannerSystem(userShape('general')).includes('baseline recipe only'), true);
});

void test('the planner JSON retry keeps the shapes form; a repaired answer without it is General', async (t) => {
  const replies = ['{"summary": "S", "riskLevel": "low", "n": 1 "topics": []}', JSON.stringify({ summary: 'S', riskLevel: 'low', topics: [{ title: 'T', hunkIds: [] }] })];
  const prompts: string[] = [];
  t.mock.method(getProvider('codex'), 'generate', (options: GenerateOptions) => {
    prompts.push(options.content);
    return Promise.resolve(replies.shift() ?? '');
  });
  const plan = await planReview('hunk-0', 'context', 'codex', DEFAULT_CODEX_MODEL);
  assert.match(prompts[1], /Keep "shapes": each entry has "shape", "role", "reason" and "confidence"/);
  assert.deepEqual(plan.shapeInfo, { extras: [], reasons: {}, confidence: {}, source: 'detected' });
});

void test("writers get the baseline and the shapes' recipes; the single-pass writer detects in its one call", async (t) => {
  const calls: GenerateOptions[] = [];
  const responses = [
    JSON.stringify({ narrative: 'N' }),
    JSON.stringify({ narrative: 'N' }),
    JSON.stringify({ prTitle: 'T', summary: 'S', riskLevel: 'low', shapes: [entry('api', 'primary'), entry('ui', 'extra', 'r', 'low')], slides: [] }),
    JSON.stringify({ prTitle: 'T', summary: 'S', riskLevel: 'low', shapes: [entry('api', 'primary')], slides: [] }),
  ];
  t.mock.method(getProvider('codex'), 'generate', (options: GenerateOptions) => {
    calls.push(options);
    return Promise.resolve(responses.shift() ?? '');
  });
  await generateSlide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, topicContext: 'Source.', shape: { primary: 'bugfix', extras: ['concurrency'] } });
  await generateSlide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, topicContext: 'Source.' });
  const whole = await generateReviewGuide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, contextPackage: 'Diff', prUrl: 'u' });
  const set = await generateReviewGuide({ providerName: 'codex', model: DEFAULT_CODEX_MODEL, contextPackage: 'Diff', prUrl: 'u', shape: userShape('general') });
  assert.ok(calls[0].systemPrompt.includes(shapeDirective({ primary: 'bugfix', extras: ['concurrency'] })));
  assert.ok(!calls[0].systemPrompt.includes(SHAPES.api.recipe[0]), 'only the planned recipes');
  assert.ok(calls[1].systemPrompt.includes(shapeDirective()), 'no shape: the baseline');
  assert.ok(calls[2].systemPrompt.includes(SHAPE_DETECTION_DIRECTIVE) && calls[2].systemPrompt.includes(BASELINE_RECIPE));
  for (const shape of EXPLANATION_SHAPES) assert.ok(calls[2].systemPrompt.includes(SHAPES[shape].recipe[0]), shape);
  assert.match(calls[2].content, /"shapes": \[/);
  assert.deepEqual([whole.shapeInfo?.primary, whole.shapeInfo?.extras], ['api', []], 'the low extra is dropped');
  assert.equal(set.shapeInfo, undefined, 'a set shape is not detected');
  assert.ok(!calls[3].systemPrompt.includes(SHAPE_DETECTION_DIRECTIVE));
  assert.ok(!calls[3].content.includes('"shapes"'));
});

void test('a single section shows the summary unless its first line already says it', () => {
  assert.equal(singleSectionSummary('Trims names before joining paths.', 'The bridge doubles one flush step.'), 'Trims names before joining paths.');
  assert.equal(singleSectionSummary('Trims **names** before joining paths.', 'Trims names before joining paths!\n\nMore.'), undefined);
  assert.equal(singleSectionSummary('Trims the [[path-name|names]].', 'Trims the names, then joins them.'), undefined);
  assert.equal(singleSectionSummary('  ', 'Anything.'), undefined);
});

void test('the shape eval set parses, and the score shows hits and confusions without a model call', async () => {
  const { DEFAULT_SET, loadShapeEvalSet, scoreShapeEval } = await import('../scripts/shape-eval-lib');
  assert.ok(loadShapeEvalSet(DEFAULT_SET).length > 0, 'the shipped set loads (tests/shape-eval-set.test.ts checks it)');
  const report = scoreShapeEval([
    { name: 'a', expectedPrimary: 'bugfix', expectedExtras: ['ui'], detected: resolveShapeDetection([entry('bugfix', 'primary'), entry('ui', 'extra')]) },
    { name: 'b', expectedPrimary: 'general', expectedExtras: [], detected: resolveShapeDetection([entry('refactor', 'primary')]) },
    { name: 'c', expectedPrimary: 'api', expectedExtras: [], error: 'gh failed' },
  ]);
  assert.match(report, /Primary: 1 of 2 right \(1 failed\)\./);
  assert.match(report, /general → refactor: 1/);
  assert.match(report, /Extras: 1 found, 0 missed, 0 not expected\./);
});

void test('the shape eval counts an acceptable primary as right, and the loader refuses bad labels', async () => {
  const { loadShapeEvalSet, scoreShapeEval } = await import('../scripts/shape-eval-lib');
  const report = scoreShapeEval([
    { name: 'a', expectedPrimary: 'performance', expectedExtras: [], acceptablePrimary: ['concurrency'], detected: resolveShapeDetection([entry('concurrency', 'primary')]) },
    { name: 'b', expectedPrimary: 'bugfix', expectedExtras: [], acceptablePrimary: ['data'], detected: resolveShapeDetection([entry('ui', 'primary')]) },
  ]);
  assert.match(report, /^OK {5}a: expected performance/m);
  assert.match(report, /^MISS {3}b:/m);
  assert.match(report, /Primary: 1 of 2 right, 1 of them an acceptable alternative\./);
  assert.match(report, /bugfix → ui: 1/);
  assert.doesNotMatch(report, /performance → concurrency/);
  const swapped = scoreShapeEval([
    {
      name: 'amb-ts-price-cache-single-flight',
      expectedPrimary: 'performance',
      expectedExtras: ['concurrency'],
      acceptablePrimary: ['concurrency'],
      detected: resolveShapeDetection([entry('concurrency', 'primary'), entry('performance', 'extra')]),
    },
  ]);
  assert.match(swapped, /Primary: 1 of 1 right, 1 of them an acceptable alternative\./);
  assert.match(swapped, /Extras: 1 found, 0 missed, 0 not expected\./, 'a swapped primary and extra is not penalised twice');
  const exact = scoreShapeEval([
    { name: 'x', expectedPrimary: 'performance', expectedExtras: ['concurrency'], detected: resolveShapeDetection([entry('performance', 'primary'), entry('ui', 'extra')]) },
  ]);
  assert.match(exact, /Extras: 0 found, 1 missed, 1 not expected\./, 'an exact primary scores extras as listed');
  assert.doesNotMatch(exact, /Extras precision/, 'no line without no-extras cases');
  const precision = scoreShapeEval([
    { name: 'p', expectedPrimary: 'bugfix', expectedExtras: [], noExtras: true, detected: resolveShapeDetection([entry('bugfix', 'primary'), entry('api', 'extra')]) },
    { name: 'q', expectedPrimary: 'ui', expectedExtras: [], noExtras: true, detected: resolveShapeDetection([entry('ui', 'primary'), entry('bugfix', 'extra'), entry('api', 'extra')]) },
    { name: 'r', expectedPrimary: 'refactor', expectedExtras: [], noExtras: true, detected: resolveShapeDetection([entry('refactor', 'primary')]) },
    { name: 's', expectedPrimary: 'data', expectedExtras: [], detected: resolveShapeDetection([entry('data', 'primary'), entry('api', 'extra')]) },
  ]);
  assert.match(precision, /Extras: 0 found, 0 missed, 4 not expected\./);
  assert.match(precision, /Extras precision \(no-extras cases\): 1 of 3 with no unexpected extra; added: api 2, bugfix 1\./, 'only no-extras cases count');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shape-eval-'));
  const load = (cases: unknown[]) => {
    const file = path.join(dir, 'set.json');
    fs.writeFileSync(file, JSON.stringify({ cases }));
    return () => loadShapeEvalSet(file);
  };
  const base = { diffPath: 'a.diff', expectedPrimary: 'bugfix' };
  assert.equal(load([{ ...base, id: 'a', acceptablePrimary: ['data', 'general'] }])()[0].acceptablePrimary?.length, 2);
  assert.throws(load([{ ...base, id: 'a' }, { ...base, id: 'a' }]), /"id" is used twice/);
  assert.throws(load([{ ...base, expectedExtras: ['ui', 'api', 'data'] }]), /at most 2/);
  assert.throws(load([{ ...base, expectedExtras: ['bugfix'] }]), /repeats a shape/);
  assert.throws(load([{ ...base, expectedPrimary: 'general', expectedExtras: ['ui'] }]), /no "expectedExtras"/);
  assert.throws(load([{ ...base, acceptablePrimary: ['bugfix'] }]), /"acceptablePrimary"/);
  assert.throws(load([{ ...base, acceptablePrimary: ['feature'] }]), /"acceptablePrimary"/);
  assert.throws(load([{ ...base, kind: 'easy' }]), /"kind"/);
  assert.equal(load([{ ...base, noExtras: true }])()[0].noExtras, true);
  assert.throws(load([{ ...base, noExtras: true, expectedExtras: ['ui'] }]), /"noExtras"/);
  assert.throws(load([{ ...base, noExtras: 'yes' }]), /"noExtras"/);
  fs.rmSync(dir, { recursive: true, force: true });
});

void test('a local Update with Detect detects again when the reader had set the shape; a detected one is kept', () => {
  const set = shapeFields(userShape('bugfix'));
  const detect = localUpdateShape(set, undefined);
  assert.equal(detect.kept, undefined, 'the old user shape is not carried over');
  assert.equal(detect.preset, undefined, 'the planner detects');
  assert.equal(detect.reuseSections, false, 'and every section is written again');
  const detected = shapeFields(resolveShapeDetection([entry('api', 'primary'), entry('ui', 'extra')]));
  const keep = localUpdateShape(detected, undefined);
  assert.deepEqual(keep.kept, detected, 'a detected shape is kept as saved, "Detected" and all');
  assert.deepEqual(keep.preset, { primary: 'api', extras: ['ui'] });
  assert.equal(keep.reuseSections, true);
  assert.deepEqual(localUpdateShape({}, undefined), { reuseSections: true, kept: {}, preset: { extras: [] } }, 'one saved before shapes stays General');
  assert.deepEqual(localUpdateShape(undefined, undefined), { reuseSections: true, kept: undefined, preset: undefined }, 'no update: detect');
});

void test('changing the shape on a local Update rewrites every section, even with no changed files', () => {
  const detected = shapeFields(resolveShapeDetection([entry('api', 'primary')]));
  // The decision reads only the shapes, never the files: with no changed file, src/main.ts plans every hunk again.
  for (const [previous, choice, reuse, why] of [
    [detected, 'bugfix', false, 'another shape'],
    [detected, 'general', false, 'General in place of a shape'],
    [detected, 'api', true, 'the same shape'],
    [detected, undefined, true, 'Detect on a detected explanation'],
    [shapeFields(userShape('ui')), 'ui', true, 'the shape the reader set, again'],
    [shapeFields(userShape('ui')), undefined, false, 'Detect in place of a shape the reader set'],
    [shapeFields(resolveShapeDetection([])), 'general', true, 'General on a detected General'],
    [{ shape: 'small-fix' }, 'bugfix', true, '#691 small-fix is bugfix'],
    [{}, 'general', true, 'before shapes, General'],
    [{}, 'data', false, 'before shapes, a shape'],
  ] as const) {
    const plan = localUpdateShape(previous, choice);
    assert.equal(plan.reuseSections, reuse, why);
    if (choice) assert.deepEqual(plan.preset, userShape(choice), `${why}: the chosen shape is used`);
  }
});

void test('the options say "out of date" only when the choice writes differently from how it was written', () => {
  const detectedApi = writtenShape(shapeFields(resolveShapeDetection([entry('api', 'primary')])));
  assert.deepEqual(detectedApi, { shape: 'api', source: 'detected' });
  assert.equal(shapeChoiceChanges(detectedApi, 'api'), false, 'choosing the detected shape changes nothing');
  assert.equal(shapeChoiceChanges(detectedApi, undefined), false, 'Detect on a detected explanation changes nothing');
  assert.equal(shapeChoiceChanges(detectedApi, 'ui'), true);
  const userGeneral = writtenShape(shapeFields(userShape('general')));
  assert.equal(shapeChoiceChanges(userGeneral, 'general'), false);
  assert.equal(shapeChoiceChanges(userGeneral, undefined), true, 'Detect in place of a set shape');
  assert.deepEqual(writtenShape({}), { shape: 'general', source: 'earlier' });
  assert.equal(shapeChoiceChanges(writtenShape({ shape: 'feature' }), 'general'), false, '#691 feature was General');
});

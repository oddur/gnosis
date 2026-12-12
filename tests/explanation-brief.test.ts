import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIEF_MAX_CODE_NAMES,
  briefCodeNames,
  briefMarkdown,
  briefProblemReason,
  briefWords,
  checkBrief,
  explanationTop,
  normalizeBrief,
  readBriefUnavailable,
  readSavedBrief,
  wantsBrief,
  type ExplanationBrief,
} from '../lib/explanation-brief';
import { removeUngroundedFromBrief, writeExplanationBrief, type BriefInput } from '../lib/explanation-brief-pass';
import { buildGroundingMaterial } from '../lib/explanation-grounding';
import { explanationSteps, initialExplanationProgress, reduceExplanationProgress } from '../lib/explanation-progress';
import { validateExplanationSnapshot } from '../lib/explanation-snapshot';
import { buildExplanationSnapshot, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import type { GenerateOptions, LLMProvider } from '../lib/provider';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBriefService } from '../src/brief-service';
import { createActivityService } from '../src/activity-service';
import type { Preferences, ReviewGuide } from '../lib/types';
import { exportFixtureReview } from './fixtures/explanation-export';
import { fixtureBrief } from './fixtures/explanation-brief';
import { showcaseBrief } from './fixtures/explanation-brief-showcase';

const material = () =>
  buildGroundingMaterial({ diff: ['+ export async function dispatch(command) {\n+  const slot = await queue.acquire();'] });

void test('a Brief with every part, in range, passes the fixed checks', () => {
  const brief = fixtureBrief();
  const words = briefWords(brief);
  assert.ok(words >= 150 && words <= 700, `${words} words`);
  assert.deepEqual(checkBrief(brief, 3, material()), []);
  assert.deepEqual(briefCodeNames(brief).sort(), ['dispatch', 'queue.acquire']);
});

void test('the screenshot Brief passes the fixed checks against the workbench diff, and repeats no sentence', () => {
  const diff = [
    ' export async function dispatch(command) {\n-  return worker.run(command);\n+  const slot = await queue.acquire();\n+  try {\n+    return await worker.run(command);\n+  } finally {\n+    slot.release();\n+  }\n }',
  ];
  const brief = showcaseBrief();
  assert.deepEqual(checkBrief(brief, 3, buildGroundingMaterial({ diff })), []);
  const sentences = [brief.lede, ...brief.whatChanged.map((idea) => idea.text), brief.why, brief.whatItMeans, ...brief.takeaways]
    .flatMap((text) => text.split(/(?<=\.)\s+/))
    .map((sentence) => sentence.trim());
  assert.equal(new Set(sentences).size, sentences.length, 'every sentence is different');
});

void test('the fixed checks fail closed on each rule, with a reason that names it', () => {
  const kinds = (brief: ExplanationBrief | undefined, sections = 3) => checkBrief(brief, sections, material()).map((p) => p.kind);
  assert.deepEqual(kinds(undefined), ['missing']);
  // Too short, and too long.
  assert.ok(kinds(fixtureBrief({ lede: 'Short.', why: 'Short.', whatItMeans: 'Short.', whatChanged: [{ title: 'a', text: 'b', section: 1 }, { title: 'c', text: 'd', section: 2 }] })).includes('length'));
  assert.ok(kinds(fixtureBrief({ why: 'word '.repeat(700) })).includes('length'));
  // A code block anywhere.
  assert.ok(kinds(fixtureBrief({ why: 'It does this:\n\n```ts\nconst slot = 1;\n```' })).includes('code-block'));
  // Too many code names, backticked or bare.
  const many = Array.from({ length: BRIEF_MAX_CODE_NAMES + 1 }, (_, i) => `\`name${i}\``).join(', ');
  const tooMany = checkBrief(fixtureBrief({ whatItMeans: `It touches ${many}.` }), 3);
  assert.ok(tooMany.some((p) => p.kind === 'code-names'));
  // Bare snake_case and calls count; product names in camelCase (iOS, macOS, iPhone, eBay) do not.
  const bare = briefCodeNames(fixtureBrief({ lede: 'It renames max_retries and calls parse() on iOS, macOS, iPhone and eBay.' }));
  assert.deepEqual(bare.filter((n) => !['dispatch', 'queue.acquire'].includes(n)).sort(), ['max_retries', 'parse()']);
  // Missing parts and counts.
  assert.ok(kinds(fixtureBrief({ headline: '' })).includes('missing'));
  assert.ok(kinds(fixtureBrief({ takeaways: ['one', 'two'] })).includes('missing'));
  assert.ok(kinds(fixtureBrief({ whatChanged: [fixtureBrief().whatChanged[0]] })).includes('missing'));
  // A section that does not exist.
  assert.ok(kinds(fixtureBrief(), 1).includes('section'));
  // A list or a heading outside the takeaways, and a headline on two lines.
  assert.ok(kinds(fixtureBrief({ why: 'Reasons:\n\n- one\n- two' })).includes('form'));
  assert.ok(kinds(fixtureBrief({ headline: 'One\nTwo' })).includes('form'));
  // Grounding: a code name the sources do not show.
  const ungrounded = checkBrief(fixtureBrief({ why: 'It calls `invented.helper` first. ' + fixtureBrief().why }), 3, material());
  assert.deepEqual(ungrounded.map((p) => p.kind), ['grounding']);
  assert.match(ungrounded[0].message, /invented\.helper/);
  assert.match(briefProblemReason(ungrounded), /failed its checks: .*invented\.helper/);
});

void test('the model’s JSON is read structurally; checks decide the rest', () => {
  assert.equal(normalizeBrief('text'), undefined);
  assert.equal(normalizeBrief(null), undefined);
  const brief = normalizeBrief({
    headline: '  A claim  ',
    lede: 'Lede.',
    whatChanged: [{ title: 'T', paragraph: 'P', section: 'section 2' }, 'junk', { title: 'U', text: 'Q', section: 1.5 }],
    why: 'Why.',
    whatItMeans: 'Means.',
    takeaways: ['- one', '2. two', '', 3],
    extra: 'dropped',
  });
  assert.deepEqual(brief, {
    headline: 'A claim',
    lede: 'Lede.',
    whatChanged: [
      { title: 'T', text: 'P', section: 2 },
      { title: 'U', text: 'Q', section: 0 },
    ],
    why: 'Why.',
    whatItMeans: 'Means.',
    takeaways: ['one', 'two'],
  });
  // A section of 0 fails the check, never a silent fix.
  assert.ok(checkBrief(brief, 3).some((p) => p.kind === 'section'));
});

void test('only explanations with two or more sections get a Brief, and only with the setting on', () => {
  assert.equal(wantsBrief(undefined, 1), false);
  assert.equal(wantsBrief(undefined, 2), true);
  assert.equal(wantsBrief(true, 3), true);
  assert.equal(wantsBrief(false, 3), false);
});

void test('a saved explanation without a Brief, or with a malformed one, reads as none', () => {
  assert.equal(readSavedBrief(undefined, 3), undefined);
  assert.equal(readSavedBrief({ headline: 'x' }, 3), undefined);
  assert.equal(readSavedBrief({ ...fixtureBrief(), whatChanged: [{ title: 1, text: 'x', section: 1 }] }, 3), undefined);
  // An idea pointing past the explanation's sections.
  assert.equal(readSavedBrief(fixtureBrief(), 1), undefined);
  assert.deepEqual(readSavedBrief(fixtureBrief(), 3), fixtureBrief());
  assert.equal(readBriefUnavailable(undefined), undefined);
  assert.equal(readBriefUnavailable('  The Brief took too long to write. '), 'The Brief took too long to write.');
});

void test('the Brief reads as Markdown in order, with each idea’s section', () => {
  const markdown = briefMarkdown(fixtureBrief(), ['Queue slots', 'Adaptive batches']);
  assert.match(markdown, /^# Commands now wait/);
  assert.ok(markdown.indexOf('## What changed') < markdown.indexOf('## Why'));
  assert.match(markdown, /### A bounded queue \(section 1: Queue slots\)/);
  assert.match(markdown, /## Key takeaways\n\n- Every command/);
});

const input = (): BriefInput => ({
  title: 'Bound the command queue',
  description: 'Bursts overloaded the worker.',
  overview: 'The queue now has a fixed number of slots.',
  sections: [
    { title: 'Queue slots', narrative: 'Dispatch waits for a slot.' },
    { title: 'Adaptive batches', narrative: 'Batches shrink after a slow dispatch.' },
  ],
  findings: [{ id: 'F1', kind: 'fact', claim: 'The worker has one connection.' }],
  sources: { diff: ['+ export async function dispatch(command) {\n+  const slot = await queue.acquire();'] },
});

/** A fake provider: answers in order, and records each call's options. */
function fakeGenerate(answers: (string | Error | ((options: GenerateOptions) => Promise<string>))[]) {
  const calls: GenerateOptions[] = [];
  const generate = (options: GenerateOptions) => {
    calls.push(options);
    if (calls.length > answers.length) return Promise.reject(new Error('no more answers'));
    const answer = answers[calls.length - 1];
    if (answer instanceof Error) return Promise.reject(answer);
    return typeof answer === 'function' ? answer(options) : Promise.resolve(answer);
  };
  return { generate, calls };
}

void test('the pass reads the finished text, not the code, and keeps a Brief that passes at once', async () => {
  const fake = fakeGenerate([JSON.stringify(fixtureBrief())]);
  const result = await writeExplanationBrief(input(), { model: 'claude-sonnet-4-5' as GenerateOptions['model'], conventions: 'Spell it "colour".', generate: fake.generate });
  assert.ok('brief' in result);
  assert.equal(result.rewritten, false);
  assert.equal(fake.calls.length, 1);
  const content = JSON.parse(fake.calls[0].content) as Record<string, unknown>;
  assert.deepEqual(Object.keys(content).sort(), ['description', 'overview', 'researchFindings', 'sections', 'title']);
  assert.ok(!fake.calls[0].content.includes('queue.acquire()'), 'the code is not in the call');
  assert.match(fake.calls[0].systemPrompt, /THE BRIEF/);
  assert.match(fake.calls[0].systemPrompt, /SIMPLE ENGLISH/);
  // The user's and repository's conventions come after the Brief's rules, and never outrank them.
  const prompt = fake.calls[0].systemPrompt;
  assert.ok(prompt.indexOf('Spell it "colour".') > prompt.indexOf('THE BRIEF'));
  assert.match(prompt, /do not conflict with the Brief's rules/);
  assert.doesNotMatch(prompt, /take priority/);
  // The directive keeps old behaviour to the sections and credits the description.
  assert.match(prompt, /old behaviour only as the sections state it/);
  assert.match(prompt, /"only", "every" or "no other"/);
});

void test('a draft that fails gets one tighten rewrite with its problems; a second failure means no Brief', async () => {
  const bad = JSON.stringify(fixtureBrief({ why: 'Short.', whatItMeans: 'Short.', lede: 'Short.' , whatChanged: [{ title: 'a', text: 'b', section: 1 }, { title: 'c', text: 'd', section: 2 }] }));
  const fixed = await writeExplanationBrief(input(), {
    model: 'claude-sonnet-4-5' as GenerateOptions['model'],
    generate: fakeGenerate([bad, JSON.stringify(fixtureBrief())]).generate,
  });
  assert.ok('brief' in fixed && fixed.rewritten);
  const twice = fakeGenerate([bad, bad]);
  const failed = await writeExplanationBrief(input(), { model: 'claude-sonnet-4-5' as GenerateOptions['model'], generate: twice.generate });
  assert.equal(twice.calls.length, 2);
  assert.match(twice.calls[1].systemPrompt, /TIGHTEN THE BRIEF/);
  assert.match(twice.calls[1].content, /PROBLEMS:\n- The Brief has \d+ words/);
  assert.ok('unavailable' in failed);
  assert.match(failed.unavailable, /failed its checks: The Brief has \d+ words/);
});

void test('ungrounded sentences are removed after the rewrite; a failed call means no Brief, and cancellation cancels', async () => {
  const named = fixtureBrief({ whatItMeans: `${fixtureBrief().whatItMeans} It also calls \`invented.helper\`.` });
  // The rewrite call fails: the draft's ungrounded sentence goes, and what is left passes.
  const kept = await writeExplanationBrief(input(), {
    model: 'claude-sonnet-4-5' as GenerateOptions['model'],
    generate: fakeGenerate([JSON.stringify(named), new Error('boom')]).generate,
  });
  assert.ok('brief' in kept);
  assert.ok(!kept.brief.whatItMeans.includes('invented.helper'));
  assert.deepEqual(removeUngroundedFromBrief(named, buildGroundingMaterial(input().sources)).whatItMeans, fixtureBrief().whatItMeans);
  // The first call fails: unavailable, with a reason.
  const failed = await writeExplanationBrief(input(), {
    model: 'claude-sonnet-4-5' as GenerateOptions['model'],
    generate: fakeGenerate([new Error('network')]).generate,
  });
  assert.deepEqual(failed, { unavailable: 'The Brief could not be written: the AI call failed.' });
  // A reply that is not JSON: unavailable, and said so.
  const unreadable = await writeExplanationBrief(input(), {
    model: 'claude-sonnet-4-5' as GenerateOptions['model'],
    generate: fakeGenerate(['Sorry, I cannot write that.', 'Still no.']).generate,
  });
  assert.deepEqual(unreadable, { unavailable: 'The Brief could not be written: the reply was not a valid Brief.' });
  // The deadline: unavailable, never a hang.
  const slow = await writeExplanationBrief(input(), {
    model: 'claude-sonnet-4-5' as GenerateOptions['model'],
    deadlineMs: 1,
    generate: (options) =>
      new Promise((_, reject) => options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })),
  });
  assert.deepEqual(slow, { unavailable: 'The Brief took too long to write.' });
  // The user cancels: the explanation is cancelled, not saved without a Brief.
  const stop = new AbortController();
  await assert.rejects(
    writeExplanationBrief(input(), {
      model: 'claude-sonnet-4-5' as GenerateOptions['model'],
      signal: stop.signal,
      generate: (options) => {
        stop.abort(new Error('GNOSIS_CANCELLED'));
        return Promise.reject(options.signal?.reason as Error);
      },
    })
  );
});

void test('section 0 is the Brief when a valid one is saved, else the overview with Write Brief when the setting is on', () => {
  const two = { slides: [{}, {}] };
  const brief = fixtureBrief();
  assert.deepEqual(explanationTop({ ...two, brief }, undefined), { kind: 'brief', brief });
  // The setting decides only whether to offer Write Brief: a saved Brief shows with it off.
  assert.equal(explanationTop({ ...two, brief }, false).kind, 'brief');
  // An older explanation: the overview, and Write Brief with no reason.
  assert.deepEqual(explanationTop(two, true), { kind: 'overview', offer: {} });
  // A Brief that failed: the overview, and Write Brief with the reason.
  assert.deepEqual(explanationTop({ ...two, briefUnavailable: '  The Brief took too long to write. ' }, undefined), {
    kind: 'overview',
    offer: { reason: 'The Brief took too long to write.' },
  });
  // Setting off: the overview alone.
  assert.deepEqual(explanationTop({ ...two, briefUnavailable: 'x' }, false), { kind: 'overview' });
  // A malformed Brief (an idea's section out of range) is no Brief.
  assert.deepEqual(explanationTop({ ...two, brief: { ...brief, whatChanged: [{ ...brief.whatChanged[0], section: 7 }, brief.whatChanged[1]] } }, true), {
    kind: 'overview',
    offer: {},
  });
  // One section, or a draft: no Brief and no offer.
  assert.deepEqual(explanationTop({ slides: [{}], brief }, true), { kind: 'overview' });
  assert.deepEqual(explanationTop({ ...two, brief, draft: { completed: 1, total: 2 } }, true), { kind: 'overview' });
});

/** A saved explanation of two sections, in a folder of its own, for Write Brief. */
function savedExplanation(t: { after: (fn: () => void) => void }, change: (review: ReviewGuide) => void = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-test-brief-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const review = exportFixtureReview();
  review.reviewId = 'review-1';
  review.generatedWith = { provider: 'codex', model: 'gpt-6.2-sol' } as ReviewGuide['generatedWith'];
  change(review);
  const file = path.join(dir, 'review-1.json');
  fs.writeFileSync(file, JSON.stringify(review));
  return { dir, file, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) as ReviewGuide };
}
const fakeProvider = (generate: LLMProvider['generate']): LLMProvider => ({ name: 'codex', models: [], quick: () => Promise.resolve(''), generate });
function briefService(dir: string, provider: LLMProvider, extra: Partial<Parameters<typeof createBriefService>[0]> = {}) {
  const activity = createActivityService();
  const saved: string[] = [];
  const service = createBriefService({
    reviewsDir: () => dir,
    preferences: () => ({ provider: 'claude', model: 'claude-fable-5', instructions: '' }) as unknown as Preferences,
    activity,
    provider: () => provider,
    installed: () => true,
    paused: () => undefined,
    pauseFrom: () => false,
    saved: (id) => saved.push(id),
    ...extra,
  });
  return { service, activity, saved };
}

void test('Write Brief saves the Brief into the saved explanation, with its own provider and model', async (t) => {
  const { dir, read } = savedExplanation(t, (review) => (review.briefUnavailable = 'The Brief took too long to write.'));
  const calls: GenerateOptions[] = [];
  const { service, activity, saved } = briefService(
    dir,
    fakeProvider((options) => {
      calls.push(options);
      return Promise.resolve(JSON.stringify(fixtureBrief()));
    })
  );
  const running = service.write('review-1');
  assert.equal(service.write('review-1'), running, 'a second click shares the run');
  assert.deepEqual(await running, { status: 'written' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'gpt-6.2-sol', "the explanation's model, not the one in Settings");
  assert.ok(calls[0].content.includes('"sections"'), 'written from the sections, as generation writes it');
  const review = read();
  assert.equal(review.brief?.headline, fixtureBrief().headline);
  assert.equal(review.briefUnavailable, undefined);
  assert.deepEqual(saved, ['review-1']);
  const [task] = activity.list();
  assert.deepEqual([task.title, task.status], ['Write Brief', 'completed']);
});

void test('Write Brief saves the reason when the Brief fails its checks', async (t) => {
  const { dir, read } = savedExplanation(t);
  let calls = 0;
  const { service, activity, saved } = briefService(
    dir,
    fakeProvider(() => {
      calls++;
      // Too short, both times: the draft and its one tighten.
      return Promise.resolve(JSON.stringify(fixtureBrief({ why: 'Short.', whatItMeans: 'Short.', lede: 'Short.', whatChanged: [{ title: 'a', text: 'b', section: 1 }, { title: 'c', text: 'd', section: 2 }] })));
    })
  );
  const result = await service.write('review-1');
  assert.equal(calls, 2, 'one draft and one tighten');
  const review = read();
  assert.equal(review.brief, undefined);
  assert.match(review.briefUnavailable ?? '', /words/);
  assert.deepEqual(result, { status: 'unavailable', reason: review.briefUnavailable });
  assert.deepEqual(saved, ['review-1']);
  const [task] = activity.list();
  assert.equal(task.status, 'completed');
  assert.deepEqual(task.warnings, [review.briefUnavailable]);
});

void test("Write Brief without the explanation's own model uses the repository default, then Settings", async (t) => {
  const ownless = () =>
    savedExplanation(t, (review) => {
      delete review.generatedWith;
      delete review.explanationOptions;
    }).dir;
  const models: unknown[] = [];
  const provider = fakeProvider((options) => (models.push(options.model), Promise.resolve(JSON.stringify(fixtureBrief()))));
  await briefService(ownless(), provider, { repositoryModel: () => ({ provider: 'codex', model: 'gpt-6.2-sol' }) }).service.write('review-1');
  await briefService(ownless(), provider).service.write('review-1');
  assert.deepEqual(models, ['gpt-6.2-sol', 'claude-fable-5']);
});

void test('cancelAll stops every running Write Brief', async (t) => {
  const { dir } = savedExplanation(t);
  const { service } = briefService(
    dir,
    fakeProvider((options) => new Promise((_, reject) => options.signal?.addEventListener('abort', () => reject(new Error('GNOSIS_CANCELLED')))))
  );
  const running = service.write('review-1');
  service.cancelAll();
  assert.deepEqual(await running, { status: 'cancelled' });
});

void test('Write Brief never replaces a valid saved Brief, and respects the setting', async (t) => {
  const failing = () => Promise.resolve(JSON.stringify(fixtureBrief({ why: 'Short.', whatItMeans: 'Short.', lede: 'Short.' })));
  // Already valid when it starts (Retry on an old Activity row, a second window): no call, nothing saved.
  const saved = savedExplanation(t, (review) => (review.brief = fixtureBrief()));
  const before = fs.readFileSync(saved.file, 'utf8');
  let calls = 0;
  const counting = fakeProvider(() => (calls++, failing()));
  assert.deepEqual(await briefService(saved.dir, counting).service.write('review-1'), { status: 'written' });
  assert.equal(calls, 0);
  assert.equal(fs.readFileSync(saved.file, 'utf8'), before);
  // Saved valid while it ran (another window): the failed run does not delete it.
  const racing = savedExplanation(t);
  const other = briefService(
    racing.dir,
    fakeProvider(() => {
      const review = racing.read();
      review.brief = fixtureBrief();
      fs.writeFileSync(racing.file, JSON.stringify(review));
      return failing();
    })
  );
  assert.deepEqual(await other.service.write('review-1'), { status: 'written' });
  assert.equal(racing.read().brief?.headline, fixtureBrief().headline);
  assert.equal(racing.read().briefUnavailable, undefined);
  assert.deepEqual(other.saved, []);
  // "Write a Brief" off: nothing is written or saved, and the outcome says why.
  const off = savedExplanation(t);
  const offBefore = fs.readFileSync(off.file, 'utf8');
  const result = await briefService(off.dir, counting, {
    preferences: () => ({ provider: 'claude', model: 'claude-fable-5', instructions: '', writeBrief: false }) as unknown as Preferences,
  }).service.write('review-1');
  assert.deepEqual(result, { status: 'skipped', reason: 'Write a Brief is off in Settings.' });
  assert.equal(calls, 0);
  assert.equal(fs.readFileSync(off.file, 'utf8'), offBefore);
});

void test('a cancelled Write Brief saves nothing', async (t) => {
  const { dir, file } = savedExplanation(t);
  const before = fs.readFileSync(file, 'utf8');
  let started!: () => void;
  const called = new Promise<void>((resolve) => (started = resolve));
  const { service, activity, saved } = briefService(
    dir,
    fakeProvider(
      (options) =>
        new Promise((_, reject) => {
          started();
          options.signal?.addEventListener('abort', () => reject(new Error('GNOSIS_CANCELLED')));
        })
    )
  );
  const running = service.write('review-1');
  await called;
  assert.equal(service.isRunning('review-1'), true);
  service.cancel('review-1');
  assert.deepEqual(await running, { status: 'cancelled' }, 'a cancel is an outcome, not an error');
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(saved, []);
  assert.equal(activity.list()[0].status, 'cancelled');
  assert.equal(service.isRunning('review-1'), false);
});

void test('Write Brief respects the usage pause and saves nothing at a limit', async (t) => {
  const { dir, file } = savedExplanation(t);
  const before = fs.readFileSync(file, 'utf8');
  let calls = 0;
  const provider = fakeProvider(() => {
    calls++;
    return Promise.reject(new Error('usage limit reached'));
  });
  // Paused: it does not start.
  const paused = briefService(dir, provider, { paused: () => 'Codex is paused until 14:00.' });
  await assert.rejects(paused.service.write('review-1'), /paused until 14:00/);
  assert.equal(calls, 0);
  // A limit reached while it runs pauses the provider; the reason is not saved as the Brief's.
  const pauses: string[] = [];
  const limited = briefService(dir, provider, {
    pauseFrom: (name, error) => (pauses.push(`${name}:${String(error)}`), true),
  });
  await assert.rejects(limited.service.write('review-1'), /usage limit/);
  assert.equal(calls, 1);
  assert.deepEqual(pauses, ['codex:Error: usage limit reached']);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(limited.saved, []);
  assert.equal(limited.activity.list()[0].status, 'failed');
});

void test('Write Brief refuses one section, a bad id, and an explanation that changed while it ran', async (t) => {
  const single = savedExplanation(t, (review) => (review.slides = review.slides.slice(0, 1)));
  const ok = () => Promise.resolve(JSON.stringify(fixtureBrief()));
  await assert.rejects(briefService(single.dir, fakeProvider(ok)).service.write('review-1'), /two or more sections/);
  assert.throws(() => briefService(single.dir, fakeProvider(ok)).service.write('../outside'), /Invalid/);
  const { dir, file, read } = savedExplanation(t);
  const changing = briefService(
    dir,
    fakeProvider(() => {
      const review = read();
      review.slides[0].narrative = 'Regenerated.';
      fs.writeFileSync(file, JSON.stringify(review));
      return ok();
    })
  );
  await assert.rejects(changing.service.write('review-1'), /changed while its Brief was being written/);
  assert.equal(read().brief, undefined);
});

void test('Activity shows the Brief row after the overview, with the reason when it is unavailable', () => {
  let state = reduceExplanationProgress(initialExplanationProgress(), { type: 'phase', phase: 'Writing overview' });
  state = reduceExplanationProgress(state, { type: 'brief', status: 'running' });
  const ids = explanationSteps(state).map((step) => step.id);
  assert.equal(ids[ids.indexOf('overview') + 1], 'brief');
  // While the Brief is written, the overview is done and Render waits.
  state = reduceExplanationProgress(state, { type: 'phase', phase: 'Writing Brief' });
  const statuses = Object.fromEntries(explanationSteps(state).map((step) => [step.id, step.status]));
  assert.deepEqual([statuses.overview, statuses.brief, statuses.render], ['done', 'running', 'queued']);
  state = reduceExplanationProgress(state, { type: 'brief', status: 'unavailable', note: 'The Brief took too long to write.' });
  const [row] = explanationSteps(state).filter((step) => step.id === 'brief');
  assert.deepEqual([row.status, row.meta, row.note], ['warning', 'Brief unavailable', 'The Brief took too long to write.']);
});

function renderers(): SnapshotRenderers {
  return {
    mermaid: (_source, dark) => Promise.resolve(`<svg viewBox="0 0 10 10" data-theme="${dark ? 'dark' : 'light'}"></svg>`),
    theme: () => 'gnosis-github-dark',
    diff: (file) => Promise.resolve(file.hunks.map(() => '<pre data-diff=""><code></code></pre>')),
  };
}
const NOW = new Date('2026-12-10T12:00:00Z');

void test('an export holds the Brief; old files with a view still validate, and the view is ignored', async () => {
  const review = { ...exportFixtureReview(), brief: fixtureBrief() };
  const brief = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '0.43.0', now: NOW }, renderers());
  const exported = brief.brief;
  assert.ok(exported);
  assert.equal(exported.headline, fixtureBrief().headline);
  assert.deepEqual(exported.whatChanged.map((idea) => idea.section), [1, 2]);
  assert.ok(brief.overview, 'the overview stays, for its diagrams and older readers');
  assert.equal('view' in brief, false, 'one document: no view');
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(brief)));
  assert.ok(read.ok);
  // A file exported with Brief · Full (`view`) still opens; the field is dropped.
  for (const view of ['brief', 'full', 'other']) {
    const old = validateExplanationSnapshot({ ...(JSON.parse(JSON.stringify(brief)) as object), view });
    assert.ok(old.ok, `view ${view}`);
    assert.equal('view' in old.snapshot, false);
  }
  const oldWithout = validateExplanationSnapshot({ ...(JSON.parse(JSON.stringify(brief)) as object), brief: undefined, view: 'brief' });
  assert.ok(oldWithout.ok && !oldWithout.snapshot.brief, 'a view without a Brief is ignored too');
  // Without a Brief (an older explanation), the snapshot is as before and validates.
  const old = await buildExplanationSnapshot(exportFixtureReview(), { code: 'none', gnosisVersion: '0.43.0', now: NOW }, renderers());
  assert.equal(old.brief, undefined);
  assert.ok(validateExplanationSnapshot(JSON.parse(JSON.stringify(old))).ok);
  // A malformed Brief, or a section out of range, rejects the file.
  const json = JSON.parse(JSON.stringify(brief)) as Record<string, unknown>;
  const broken = (change: (value: Record<string, unknown>) => void) => {
    const copy = structuredClone(json);
    change(copy);
    return validateExplanationSnapshot(copy).ok;
  };
  assert.equal(broken((value) => ((value.brief as ExplanationBrief).whatChanged[0].section = 9)), false);
  assert.equal(broken((value) => ((value.brief as Record<string, unknown>).headline = 4)), false);
  // Unknown fields in a Brief are dropped.
  const extra = structuredClone(json);
  (extra.brief as Record<string, unknown>).secret = 'dropped';
  const kept = validateExplanationSnapshot(extra);
  assert.ok(kept.ok && !JSON.stringify(kept.snapshot).includes('dropped'));
});

void test('a single-section explanation exports no Brief', async () => {
  const base = exportFixtureReview();
  const review = { ...base, slides: base.slides.slice(0, 1), brief: fixtureBrief({ whatChanged: [{ title: 'a', text: 'b', section: 1 }, { title: 'c', text: 'd', section: 1 }] }) };
  const snapshot = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '0.43.0', now: NOW }, renderers());
  assert.equal(snapshot.overview, undefined);
  assert.equal(snapshot.brief, undefined);
});

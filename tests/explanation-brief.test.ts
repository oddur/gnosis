import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIEF_MAX_CODE_NAMES,
  briefCodeNames,
  briefMarkdown,
  briefProblemReason,
  briefWords,
  checkBrief,
  normalizeBrief,
  readBriefUnavailable,
  readSavedBrief,
  wantsBrief,
  type ExplanationBrief,
} from '../lib/explanation-brief';
import { removeUngroundedFromBrief, writeExplanationBrief, type BriefInput } from '../lib/explanation-brief-pass';
import { buildGroundingMaterial } from '../lib/explanation-grounding';
import { explanationViewFor, explanationViewRepository, normalizeExplanationViews, withExplanationView } from '../lib/explanation-view';
import { explanationSteps, initialExplanationProgress, reduceExplanationProgress } from '../lib/explanation-progress';
import { validateExplanationSnapshot } from '../lib/explanation-snapshot';
import { buildExplanationSnapshot, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import type { GenerateOptions } from '../lib/provider';
import { exportFixtureReview } from './fixtures/explanation-export';
import { fixtureBrief } from './fixtures/explanation-brief';

const material = () =>
  buildGroundingMaterial({ diff: ['+ export async function dispatch(command) {\n+  const slot = await queue.acquire();'] });

void test('a Brief with every part, in range, passes the fixed checks', () => {
  const brief = fixtureBrief();
  const words = briefWords(brief);
  assert.ok(words >= 150 && words <= 700, `${words} words`);
  assert.deepEqual(checkBrief(brief, 3, material()), []);
  assert.deepEqual(briefCodeNames(brief).sort(), ['dispatch', 'queue.acquire']);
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

void test('the view is remembered per repository; only Brief is saved', () => {
  assert.equal(explanationViewRepository('https://github.com/Klang/Engine/pull/12'), 'klang/engine');
  assert.equal(explanationViewRepository('local:/Users/me/app#main..head'), 'local:/Users/me/app');
  assert.equal(explanationViewRepository('nonsense'), undefined);
  const saved = withExplanationView({ 'other/repo': 'brief' }, 'klang/engine', 'brief');
  assert.deepEqual(saved, { 'other/repo': 'brief', 'klang/engine': 'brief' });
  assert.equal(explanationViewFor(saved, 'klang/engine'), 'brief');
  assert.equal(explanationViewFor(saved, 'new/repo'), 'full');
  assert.deepEqual(withExplanationView(saved, 'klang/engine', 'full'), { 'other/repo': 'brief' });
  assert.deepEqual(normalizeExplanationViews({ a: 'brief', b: 'full', c: 3 }), { a: 'brief' });
  // Past the limit, the newest choices are kept, and a new one is never dropped.
  const many = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`r/${i}`, 'brief' as const]));
  const kept = withExplanationView(many, 'new/repo', 'brief');
  assert.equal(Object.keys(kept).length, 1000);
  assert.equal(explanationViewFor(kept, 'new/repo'), 'brief');
  assert.equal(explanationViewFor(kept, 'r/0'), 'full');
  assert.deepEqual(normalizeExplanationViews('x'), {});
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

void test('an export holds the Brief and opens on the view it was exported from; old files still validate', async () => {
  const review = { ...exportFixtureReview(), brief: fixtureBrief() };
  const brief = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '0.43.0', now: NOW, view: 'brief' }, renderers());
  assert.equal(brief.view, 'brief');
  const exported = brief.brief;
  assert.ok(exported);
  assert.equal(exported.headline, fixtureBrief().headline);
  assert.deepEqual(exported.whatChanged.map((idea) => idea.section), [1, 2]);
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(brief)));
  assert.ok(read.ok);
  assert.equal(read.snapshot.view, 'brief');
  // Exported from Full: the Brief is there, and the file opens on Full.
  const full = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '0.43.0', now: NOW, view: 'full' }, renderers());
  assert.ok(full.brief && full.view === undefined);
  // Without a Brief (an older explanation), the snapshot is as before and validates.
  const old = await buildExplanationSnapshot(exportFixtureReview(), { code: 'none', gnosisVersion: '0.43.0', now: NOW, view: 'brief' }, renderers());
  assert.equal(old.brief, undefined);
  assert.equal(old.view, undefined);
  assert.ok(validateExplanationSnapshot(JSON.parse(JSON.stringify(old))).ok);
  // A malformed Brief, a section out of range, or a view without a Brief rejects the file.
  const json = JSON.parse(JSON.stringify(brief)) as Record<string, unknown>;
  const broken = (change: (value: Record<string, unknown>) => void) => {
    const copy = structuredClone(json);
    change(copy);
    return validateExplanationSnapshot(copy).ok;
  };
  assert.equal(broken((value) => ((value.brief as ExplanationBrief).whatChanged[0].section = 9)), false);
  assert.equal(broken((value) => ((value.brief as Record<string, unknown>).headline = 4)), false);
  assert.equal(broken((value) => delete value.brief), false, 'view brief without a Brief');
  assert.equal(broken((value) => (value.view = 'other')), false);
  // Unknown fields in a Brief are dropped.
  const extra = structuredClone(json);
  (extra.brief as Record<string, unknown>).secret = 'dropped';
  const kept = validateExplanationSnapshot(extra);
  assert.ok(kept.ok && !JSON.stringify(kept.snapshot).includes('dropped'));
});

void test('a single-section explanation exports no Brief', async () => {
  const base = exportFixtureReview();
  const review = { ...base, slides: base.slides.slice(0, 1), brief: fixtureBrief({ whatChanged: [{ title: 'a', text: 'b', section: 1 }, { title: 'c', text: 'd', section: 1 }] }) };
  const snapshot = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '0.43.0', now: NOW, view: 'brief' }, renderers());
  assert.equal(snapshot.overview, undefined);
  assert.equal(snapshot.brief, undefined);
  assert.equal(snapshot.view, undefined);
});

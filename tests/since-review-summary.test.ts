import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CANT_TELL,
  checkSummary,
  parseSummaries,
  sectionPatch,
  summarizeSections,
  summaryCacheKey,
  summaryContent,
  type SummarySection,
} from '../lib/since-review-summary';
import { parseInterdiffPatch } from '../lib/since-review';
import { parseSummaryRequest } from '../src/since-review-service';

const hunks = (patch: string, path = 'src/queue.ts') => parseInterdiffPatch(patch).map((hunk) => ({ path, hunk }));
const LIMIT: SummarySection = {
  id: 'limits',
  title: 'Bound the queue',
  text: 'The queue puts a limit on pending commands. Producers wait when it is full.',
  hunks: hunks('@@ -10,3 +10,3 @@ function flush() {\n const a = 1;\n-const MAX_PENDING = 100;\n+const MAX_PENDING = 250;\n const b = 2;'),
};

void test('cache keys separate subjects, comparisons and sections, and ignore the explanation version', () => {
  const key = (subject: string, baseline: string, head: string, section: string) => summaryCacheKey({ subject, baseline, head, section });
  const one = key('pr', 'a', 'c', 'limits');
  assert.equal(one, key('pr', 'a', 'c', 'limits'));
  assert.notEqual(one, key('pr', 'b', 'c', 'limits'));
  assert.notEqual(one, key('pr', 'a', 'd', 'limits'));
  assert.notEqual(one, key('pr', 'a', 'c', 'drain'));
  assert.notEqual(one, key('stack', 'a', 'c', 'limits'));
});

void test('the request carries each section’s comparison and text', () => {
  const patch = sectionPatch(LIMIT.hunks);
  assert.ok(patch.startsWith('--- a/src/queue.ts\n+++ b/src/queue.ts\n@@ -10,3 +10,3 @@ function flush() {'), patch);
  assert.ok(patch.includes('-const MAX_PENDING = 100;') && patch.includes('+const MAX_PENDING = 250;'));
  const content = summaryContent([LIMIT]);
  assert.ok(content.includes('<section id="limits">') && content.includes(LIMIT.text) && content.includes(patch));
});

void test('answers parse by section id; unknown ids, duplicates and bad shapes are dropped', () => {
  const answers = parseSummaries(
    '```json\n{"sections":[{"id":"limits","summary":" Raises it. "},{"id":"limits","summary":"Again"},{"id":"other","summary":"x"},{"id":3}]}\n```',
    ['limits', 'drain']
  );
  assert.deepEqual([...answers], [['limits', 'Raises it.']]);
  assert.equal(parseSummaries('not json', ['limits']).size, 0);
  assert.equal(parseSummaries('{"sections":"no"}', ['limits']).size, 0);
});

void test('a sentence may claim only what the comparison shows', () => {
  assert.equal(checkSummary('`MAX_PENDING` goes from 100 to 250.', LIMIT), undefined);
  // A name the comparison does not hold.
  assert.equal(checkSummary('`MAX_PENDING` now matches `QUEUE_SIZE`.', LIMIT), 'ungrounded');
  // A number neither the comparison nor the section holds.
  assert.equal(checkSummary('`MAX_PENDING` goes from 100 to 300.', LIMIT), 'meaning');
  // A judgment word the sources never use.
  assert.equal(checkSummary('`MAX_PENDING` must be 250.', LIMIT), 'meaning');
  assert.equal(checkSummary('UNKNOWN', LIMIT), 'unknown');
  assert.equal(checkSummary('  ', LIMIT), 'empty');
  assert.equal(checkSummary('`MAX_PENDING` changes. It is 250. It was 100.', LIMIT), 'too-long');
});

void test('one call covers every section; checked answers show, the rest say can’t tell, left-out ones show nothing', async () => {
  const drain: SummarySection = { ...LIMIT, id: 'drain', title: 'Drain', hunks: hunks('@@ -40,2 +40,2 @@\n-drain(queue);\n+drainAll(queue);') };
  const moved: SummarySection = { ...LIMIT, id: 'moved', title: 'Moved', hunks: hunks('@@ -1,1 +1,1 @@\n-x();\n+y();') };
  const calls: string[] = [];
  const outcomes = await summarizeSections([LIMIT, drain, moved], {
    model: 'claude-opus-5-5',
    generate: (options) => {
      calls.push(options.usageKind ?? '');
      assert.ok(options.content.includes('<section id="drain">'));
      return Promise.resolve(JSON.stringify({ sections: [{ id: 'limits', summary: '`MAX_PENDING` goes from 100 to 250.' }, { id: 'drain', summary: 'UNKNOWN' }] }));
    },
  });
  assert.deepEqual(calls, ['since-review'], 'one call');
  assert.deepEqual(outcomes.get('limits'), { kind: 'ready', text: '`MAX_PENDING` goes from 100 to 250.' });
  assert.deepEqual(outcomes.get('drain'), { kind: 'cant-tell', reason: 'unknown' });
  assert.deepEqual(outcomes.get('moved'), { kind: 'cant-tell', reason: 'missing' });
  assert.ok(CANT_TELL.length > 0);
  // A failed call rejects: the caller keeps the facts line.
  await assert.rejects(summarizeSections([LIMIT], { model: 'claude-opus-5-5', generate: () => Promise.reject(new Error('timeout')) }));
});

void test('a summary request from the renderer is validated', () => {
  const valid = { reviewId: 'r-1', subject: 'pr', baseline: 'a', head: 'c', sections: [LIMIT] };
  assert.equal(parseSummaryRequest(valid)?.sections.length, 1);
  assert.equal(parseSummaryRequest({ ...valid, reviewId: '../x' }), undefined);
  assert.equal(parseSummaryRequest({ ...valid, sections: [{ ...LIMIT, hunks: [{ path: 'a', hunk: { rows: 'no' } }] }] }), undefined);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addMeaningCounts,
  alignSentences,
  checkProseMeaning,
  meaningIssueOf,
  meaningRejection,
  meaningSources,
  splitSentences,
} from '../lib/prose-meaning-checks';

const issue = (before: string, after: string, options: Parameters<typeof checkProseMeaning>[2] = {}) =>
  checkProseMeaning(before, after, options)?.issue;

const ORIGINAL =
  'The worker should retry a failed upload twice. Requests are cached unless the header disables caching. Compression is on by default. The queue keeps entries for 5 minutes.';

void test('a modal that changes in a reworded sentence is refused', () => {
  assert.equal(
    issue(ORIGINAL, ORIGINAL.replace('should retry a failed upload', 'must retry each failed upload')),
    'modal'
  );
  assert.equal(issue(ORIGINAL, ORIGINAL.replace('should retry', 'retries')), 'modal', 'a dropped modal too');
  assert.equal(
    issue('The cache should not expire pinned keys.', "The cache shouldn't expire any pinned keys."),
    undefined,
    'a contraction is the same modal'
  );
});

void test('a condition word that goes from a reworded sentence is refused', () => {
  assert.equal(issue(ORIGINAL, ORIGINAL.replace(' unless the header disables caching', '')), 'condition');
  assert.equal(issue(ORIGINAL, ORIGINAL.replace(' by default', '')), 'condition');
  assert.equal(
    issue('Old tokens are never refreshed.', 'Old tokens are refreshed later.'),
    'condition',
    'a lost "never"'
  );
});

void test('a number that is not in the original or the sources is refused', () => {
  assert.equal(issue(ORIGINAL, ORIGINAL.replace('5 minutes', '10 minutes')), 'number');
  assert.equal(issue(ORIGINAL, ORIGINAL.replace('5 minutes', '5 seconds')), 'number', 'a changed unit');
  assert.equal(issue(ORIGINAL, `${ORIGINAL} Version 2.4.1 adds it.`), 'number');
  assert.equal(
    issue(ORIGINAL, `${ORIGINAL} Version 2.4.1 adds it.`, { sources: meaningSources('"version": "2.4.1"') }),
    undefined,
    'a number the sources hold is not new'
  );
  assert.equal(
    issue(ORIGINAL, ORIGINAL.replace('5 minutes', '300 seconds')),
    undefined,
    'the same duration in other units'
  );
  assert.equal(
    issue('The limit is 60,000 rows.', 'The limit stays at 60_000 rows.'),
    undefined,
    'separators are normalised'
  );
});

void test('deleting whole sentences is allowed', () => {
  const sentences = splitSentences(ORIGINAL);
  for (let index = 0; index < sentences.length; index++) {
    const kept = sentences.filter((_, i) => i !== index).join(' ');
    assert.equal(issue(ORIGINAL, kept), undefined, sentences[index]);
  }
  assert.equal(issue(ORIGINAL, sentences[0]), undefined, 'all but one');
});

void test('splitting a sentence into two while keeping its words passes', () => {
  const before = 'The cache should expire stale entries unless they are pinned, and it must log each eviction.';
  const after = 'The cache should expire stale entries unless they are pinned. It must log each eviction.';
  assert.equal(issue(before, after), undefined);
  const { groups, added } = alignSentences(splitSentences(before), splitSentences(after));
  assert.deepEqual(groups, [{ original: [0], edited: [0, 1] }]);
  assert.deepEqual(added, []);
  // The split still may not change a modal.
  assert.equal(issue(before, after.replace('It must', 'It should')), 'modal');
});

void test('narrow mode: a rewrite may add a condition or weaken a modal, never strengthen one', () => {
  const before = 'The importer can skip invalid rows and will report each one.';
  const narrow = { mode: 'narrow' as const };
  assert.equal(
    issue(before, 'The importer can skip invalid rows only in lenient mode and will report each one.', narrow),
    undefined
  );
  assert.equal(issue(before, 'The importer can skip invalid rows and may report each one.', narrow), undefined);
  assert.equal(issue(before, 'The importer must skip invalid rows and will report each one.', narrow), 'modal');
  assert.equal(issue(before, 'The importer skips invalid rows and will report each one.', narrow), 'modal');
  assert.equal(
    issue(before, 'The importer can skip invalid rows and may report each one.'),
    'modal',
    'preserve mode keeps every modal'
  );
});

void test('a new sentence may only use modal and condition words the original or the sources hold', () => {
  const before = 'Uploads retry twice.';
  assert.equal(issue(before, 'Uploads retry twice. Operators must approve deletes.'), 'modal');
  assert.equal(
    issue(before, 'Uploads retry twice. Operators must approve deletes.', {
      sources: meaningSources('// must approve'),
    }),
    undefined
  );
  assert.equal(issue(before, 'Uploads retry twice. Deletes happen unless paused.'), 'condition');
});

void test('code spans, fenced blocks and markers are not prose', () => {
  const before = 'The handler calls `retry(3)` when the call fails.\n\n```excerpt\nsrc/a.ts:1-9\n```';
  assert.equal(
    issue(before, 'The handler calls `retry(3)` when the request fails.\n\n```excerpt\nsrc/a.ts:1-9\n```'),
    undefined
  );
  assert.equal(issue('A [[cache-key|key]] is reused [F2].', 'A [[cache-key|key]] is reused again [F2].'), undefined);
  assert.equal(issue('- The client must retry.\n- Errors are logged.', '- The client must retry.'), undefined);
});

void test('a rejection reason reads back its issue for counting', () => {
  assert.equal(meaningIssueOf(meaningRejection({ issue: 'number', detail: 'new number 7' })), 'number');
  assert.equal(meaningIssueOf('Edit lacks matching source evidence'), undefined);
  assert.deepEqual(addMeaningCounts({ modal: 1 }, { modal: 1, number: 2 }), { modal: 2, number: 2 });
  assert.equal(addMeaningCounts(undefined, undefined), undefined);
});

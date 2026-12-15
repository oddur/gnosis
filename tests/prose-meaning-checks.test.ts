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

const narrow = { mode: 'narrow' as const };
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
    issue('The cache should not expire pinned keys.', "The cache shouldn't expire the pinned keys."),
    undefined,
    'a contraction is the same modal'
  );
});

void test('a condition word that goes from a reworded sentence is refused', () => {
  assert.equal(issue(ORIGINAL, ORIGINAL.replace(' unless the header disables caching', '')), 'condition');
  assert.equal(issue(ORIGINAL, ORIGINAL.replace(' by default', '')), 'condition');
  assert.equal(
    issue('Old tokens are never refreshed.', 'Old tokens are refreshed later.'),
    'negation',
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
  const { groups, added } = alignSentences(before, after);
  assert.deepEqual(groups, [{ original: [0], edited: [0, 1] }]);
  assert.deepEqual(added, []);
  // The split still may not change a modal.
  assert.equal(issue(before, after.replace('It must', 'It should')), 'modal');
});

void test('narrow mode: a rewrite may add a condition or weaken a modal, never strengthen one', () => {
  const before = 'The importer can skip invalid rows and will report each one.';
  assert.equal(
    issue(before, 'The importer can skip invalid rows when in lenient mode and will report each one.', narrow),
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

void test('a negation that appears or goes is refused in both modes', () => {
  for (const options of [{}, narrow]) {
    assert.equal(
      issue('The cache expires stale entries.', 'The cache does not expire stale entries.', options),
      'negation'
    );
    assert.equal(issue('The client refreshes tokens.', 'The client never refreshes tokens.', options), 'negation');
    assert.equal(issue('Retries never stop.', 'Retries stop.', options), 'negation');
    assert.equal(
      issue("The cache doesn't expire pinned entries.", 'The cache never expires pinned entries.', options),
      undefined
    );
  }
});

void test('preserve mode keeps every condition count; narrow mode may add one but not drop one', () => {
  const before = 'The importer skips invalid rows.';
  const after = 'The importer skips invalid rows when in lenient mode.';
  assert.equal(issue(before, after), 'condition');
  assert.equal(issue(before, after, narrow), undefined);
  assert.equal(issue(after, before, narrow), 'condition');
});

void test('narrow mode: adding a weaker modal to an assertion passes; dropping one is still refused', () => {
  assert.equal(issue('The upload fails on a timeout.', 'The upload may fail on a timeout.', narrow), undefined);
  assert.equal(issue('The upload fails on a timeout.', 'The upload should fail on a timeout.', narrow), undefined);
  assert.equal(issue('The upload may fail on a timeout.', 'The upload fails on a timeout.', narrow), 'modal');
  assert.equal(issue('The upload must fail on a timeout.', 'The upload may fail on a timeout.', narrow), undefined);
});

void test('versions keep their digits', () => {
  assert.equal(issue('It needs Node 1.10 to build.', 'It needs Node 1.1 to build.', narrow), 'number');
  assert.equal(
    issue('The client needs v2.0 of the protocol.', 'The client needs v2 of the protocol.', narrow),
    'number'
  );
  assert.equal(
    issue('The client needs v2.0 of the protocol.', 'The client needs 2 of the protocol.', narrow),
    'number'
  );
  assert.equal(issue('It needs Node 1.10 to build.', 'Building it needs Node 1.10.', narrow), undefined);
  assert.equal(
    issue('The rate is 0.50 per call.', 'Each call costs 0.5.', narrow),
    undefined,
    'a decimal is normalised'
  );
});

void test('a sign is part of the number', () => {
  assert.equal(issue('The offset starts at -1.', 'The offset starts at 1.', narrow), 'number');
  assert.equal(issue('The offset starts at −1.', 'The offset begins at -1.', narrow), undefined);
});

void test('a plural like "500s" is not only a duration', () => {
  assert.equal(issue('The proxy returned 500 errors.', 'The proxy returned 500s.', narrow), undefined);
  assert.equal(issue('The proxy waits 30 seconds.', 'The proxy waits 30s.', narrow), undefined);
  assert.equal(issue('The proxy waits 30 seconds.', 'The proxy waits 40s.', narrow), 'number');
});

void test('a rewording that shares no words still gets the strict check', () => {
  assert.equal(
    issue('Saving may overwrite the remote copy.', 'A push will clobber whatever sits upstream.', narrow),
    'modal'
  );
  assert.equal(
    issue(
      'Saving may overwrite the remote copy.\n\nThe log rotates daily.',
      'A push will clobber whatever sits upstream.\n\nThe log rotates daily.',
      narrow
    ),
    'modal'
  );
});

void test('a new sentence takes its words from prose and comments, never code', () => {
  const before = 'Uploads retry twice.\n\nThe log rotates daily.';
  const after = 'Uploads retry twice.\n\nThe log rotates daily. Operators must approve deletes.';
  const code = '--- src/a.ts (modified) [h1]\n@@ -1 +1 @@\n+  const must = approve();';
  assert.equal(issue(before, after, { ...narrow, sources: meaningSources(code) }), 'modal');
  const comment = `${code}\n+  // Operators must approve every delete.`;
  assert.equal(issue(before, after, { ...narrow, sources: meaningSources(comment) }), undefined);
  const doc = '--- docs/ops.md (modified) [h2]\n@@ -1 +1 @@\n+Operators must approve deletes.';
  assert.equal(issue(before, after, { ...narrow, sources: meaningSources(doc) }), undefined);
  const finding = '<research_findings>\n[F1] fact: operators must approve deletes\n</research_findings>';
  assert.equal(issue(before, after, { ...narrow, sources: meaningSources(finding) }), undefined);
});

void test('known numbers come from added and unchanged diff lines and findings, never deleted lines or headers', () => {
  const diff =
    '<diff_hunks>\n--- src/cache.ts (modified) [h1]\n@@ -40,7 +40,7 @@\n-const TTL = "5 minutes";\n+const TTL = "10 minutes";\n const LIMIT = 250;\n</diff_hunks>';
  const sources = meaningSources(diff);
  const before = 'Entries expire after 10 minutes.';
  assert.equal(issue(before, 'Entries expire after 5 minutes.', { ...narrow, sources }), 'number');
  assert.equal(issue(before, 'Entries expire after 10 minutes, up to 250 of them.', { ...narrow, sources }), undefined);
  assert.equal(issue(before, 'Entries expire after 10 minutes, from line 40.', { ...narrow, sources }), 'number');
  assert.equal(
    issue(before, 'Entries expire after 10 minutes, 12 at a time.', { ...narrow, sources: meaningSources('[S12] x') }),
    'number',
    'an evidence id is not a number'
  );
  assert.equal(
    issue(before, 'Entries expire after 10 minutes, 12 at a time.', {
      ...narrow,
      sources: meaningSources('<research_findings>\n[F1] fact: batches hold 12 entries\n</research_findings>'),
    }),
    undefined
  );
  assert.equal(
    issue(before, 'Entries expire after 10 minutes, 12 at a time.', {
      ...narrow,
      sources: meaningSources('<file_contents_before>\nconst BATCH = 12;\n</file_contents_before>'),
    }),
    'number'
  );
});

void test('large inputs stay linear: many unclosed tags and many sentences', () => {
  // 100k lines that open a tag and never close it: a scan that searched for each close again would read ~10^11
  // characters and never finish. The bound is the input size, not a clock.
  const lines = Array.from(
    { length: 100_000 },
    (_, i) => `<number>\n+  get(k${i}): Promise<number> { return ${i % 50} }`
  );
  const sources = meaningSources(`${lines.join('\n')}\n<diff_hunks>\n+const LIMIT = 9999;\n</diff_hunks>`);
  assert.ok(sources.values.has('9999'), 'a closed section after them is still read');
  assert.ok(sources.values.has('49'));
  const prose = Array.from({ length: 2_000 }, (_, i) => `Worker ${i} should retry upload ${i} when it fails.`);
  const before = prose.join(' ');
  assert.equal(checkProseMeaning(before, before, { mode: 'narrow', sources }), undefined);
  assert.equal(
    checkProseMeaning(before, prose.slice(0, -1).join(' ') + ' Worker 1999 must retry upload 1999 when it fails.', {
      mode: 'narrow',
      sources,
    })?.issue,
    'modal'
  );
});

void test('round 2: quantifier negations and "fails to" count as negations', () => {
  assert.equal(issue('Every entry is cached.', 'Nothing is cached.', narrow), 'negation');
  assert.equal(issue('Some entries are cached.', 'None of the entries are cached.', narrow), 'negation');
  assert.equal(issue('The worker retries the upload.', 'The worker no longer retries the upload.', narrow), 'negation');
  assert.equal(issue('The parser reads the header.', 'The parser fails to read the header.', narrow), 'negation');
  assert.equal(
    issue('The parser fails to read the header.', 'The parser does not read the header.', narrow),
    undefined
  );
});

void test('round 2: a hedge may not go, and a strengthener needs the source', () => {
  assert.equal(issue('The client usually retries the call.', 'The client always retries the call.', narrow), 'hedge');
  assert.equal(issue('The client usually retries the call.', 'The client retries the call.', narrow), 'hedge');
  assert.equal(issue('The client retries the call.', 'The client usually retries the call.', narrow), undefined);
  assert.equal(issue('The client retries the call.', 'The client always retries the call.', narrow), 'hedge');
  assert.equal(
    issue('The client retries the call.', 'The client always retries the call.', {
      ...narrow,
      sources: meaningSources('+  // The client always retries.'),
    }),
    undefined
  );
  assert.equal(issue('The client retries the call.', 'The client usually retries the call.'), 'hedge', 'preserve');
});

void test('round 2: an added "only" or "except" needs the source prose; other conditions do not', () => {
  assert.equal(issue('Admins can delete projects.', 'Only admins can delete projects.', narrow), 'condition');
  assert.equal(
    issue('Admins can delete projects.', 'Only admins can delete projects.', {
      ...narrow,
      sources: meaningSources(
        '<research_findings>\n[F1] fact: only admins pass the delete check\n</research_findings>'
      ),
    }),
    undefined
  );
  assert.equal(
    issue('Admins can delete projects.', 'Admins can delete projects except archived ones.', narrow),
    'condition'
  );
  assert.equal(issue('Admins can delete projects.', 'Admins can delete projects when signed in.', narrow), undefined);
});

void test('round 2: negated modals have their own strength order', () => {
  assert.equal(issue('Callers should not retry.', 'Callers cannot retry.', narrow), 'modal');
  assert.equal(issue('Callers should not retry.', 'Callers must not retry.', narrow), 'modal');
  assert.equal(issue('Callers must not retry.', 'Callers should not retry.', narrow), undefined);
  assert.equal(issue('Callers cannot retry.', 'Callers need not retry.', narrow), undefined);
  assert.equal(issue('Callers do not retry.', 'Callers may not retry.', narrow), undefined);
});

void test('round 2: numbers stay with their own claim', () => {
  const before = 'Uploads retry 3 times. Downloads retry 5 times.';
  assert.equal(issue(before, 'Uploads retry 5 times. Downloads retry 3 times.', narrow), 'number');
  assert.equal(issue(before, 'Uploads retry 3 times, and downloads retry 5 times.', narrow), undefined, 'a merge');
  const sources = meaningSources('+  const DOWNLOAD_RETRIES = 3; // downloads retry 3 times');
  assert.equal(
    issue('Downloads retry 5 times.', 'Downloads retry 3 times.', { ...narrow, sources }),
    undefined,
    'a source line about the same thing supports the corrected number'
  );
});

void test('round 2: context bullets are prose, so their numbers and words are known', () => {
  const sources = meaningSources('<context>\n- Requests time out after 30 seconds unless retried.\n</context>');
  assert.equal(
    issue('Requests time out.', 'Requests time out after 30 seconds unless retried.', { ...narrow, sources }),
    undefined
  );
  assert.equal(
    issue('Requests time out.', 'Requests time out after 30 seconds.', {
      ...narrow,
      sources: meaningSources('- Requests time out after 30 seconds.'),
    }),
    'number',
    'untagged text is diff, and its "-" line is deleted'
  );
});

void test('round 2: deleting a short sentence beside a reworded one passes', () => {
  const before = 'The worker retries failed uploads quickly. Failed uploads must be logged.';
  assert.equal(issue(before, 'The worker retries failed uploads with backoff.', narrow), undefined);
  const { removed } = alignSentences(before, 'The worker retries failed uploads with backoff.');
  assert.deepEqual(removed, [1]);
  // A real merge still links both originals.
  assert.equal(
    issue(
      'The cache stores prices. The cache must expire stale quotes.',
      'The cache stores prices and expires stale quotes.',
      narrow
    ),
    'modal'
  );
});

void test('round 2: "no-op", a "No." answer and May the month are not checked words', () => {
  assert.equal(issue('The handler is a no-op for reads.', 'For reads, the handler is a no-op.', narrow), undefined);
  assert.equal(issue('The handler returns early.', 'The handler returns early for no-op reads.', narrow), undefined);
  assert.equal(issue('Did it retry? It retried twice.', 'Did it retry? No. It retried twice.', narrow), undefined);
  // Preserve mode refuses any added modal, so these show "May" is read as the month.
  assert.equal(issue('The flag shipped in 2026.', 'The flag shipped in May 2026.'), undefined);
  assert.equal(issue('The flag ships on June 3.', 'The flag ships on May 3.'), undefined);
  assert.equal(issue('The flag ships on June 3.', 'The flag may ship on June 3.'), 'modal');
});

void test('negation is one class: a group keeps its polarity, not its count or its words', () => {
  const allowed: [string, string][] = [
    ['The importer runs with no lock.', 'The importer runs without a lock.'],
    ['The importer does not keep stale rows.', 'The importer keeps none of the stale rows.'],
    [
      'The importer finishes without retrying or logging the row.',
      'The importer finishes. It does not retry the row, and it does not log the row.',
    ],
    ['The importer never logs a skipped row.', "The importer doesn't log a skipped row, and it no longer counts one."],
    [
      'Neither the importer nor the exporter locks the table.',
      'The importer does not lock the table. The exporter does not lock it.',
    ],
  ];
  for (const [before, after] of allowed) assert.equal(issue(before, after, narrow), undefined, after);
  const refused: [string, string][] = [
    ['The cache expires stale entries.', 'The cache does not expire stale entries.'],
    ['Every entry is cached.', 'Nothing is cached.'],
    ['The importer runs without a lock.', 'The importer runs with a lock.'],
    [
      'The importer finishes without retrying or logging the row.',
      'The importer finishes. It retries the row, and it logs the row.',
    ],
    ['The importer keeps stale rows.', 'The importer keeps stale rows. The importer never keeps stale rows longer.'],
  ];
  for (const [before, after] of refused) assert.equal(issue(before, after, narrow), 'negation', after);
});

void test('review round 1: flips that position links, new sentences and lost clauses hide are refused', () => {
  // A sentence linked to a lost one by position alone keeps its polarity.
  assert.equal(
    issue('Saving does not overwrite the remote copy.', 'A push will clobber whatever sits upstream.', narrow),
    'negation'
  );
  assert.equal(
    issue(
      'The importer reads the header first.\n\nThe log rotates daily. These hunks do not show the parser.',
      'The importer reads the header first.\n\nThe log rotates daily. The parser never sees a token twice.',
      narrow
    ),
    undefined,
    'a negated replacement of a negated sentence passes'
  );
  // A new sentence's negation word must be in the original or the sources, word for word.
  assert.equal(
    issue('The importer locks the table.', 'The importer locks the table. Nothing is held.', {
      ...narrow,
      sources: meaningSources('+  // do not touch'),
    }),
    'negation'
  );
  assert.equal(
    issue('The importer locks the table.', 'The importer locks the table. It does not retry.', {
      ...narrow,
      sources: meaningSources('+  // do not touch'),
    }),
    undefined
  );
  // Two negated clauses may not become one.
  assert.equal(
    issue(
      'The importer does not retry the row and does not log it.',
      'The importer does not retry the row and logs it.',
      narrow
    ),
    'negation'
  );
  assert.equal(
    issue('The importer does not retry the row or log it.', 'The importer does not retry the row. It logs it.', narrow),
    'negation'
  );
  assert.equal(
    issue(
      'The importer does not retry the row and does not log it.',
      'The importer neither retries the row nor logs it.',
      narrow
    ),
    undefined,
    'a known merge'
  );
});

void test('if, when, whenever, each time and every time are one condition class', () => {
  const before = 'The worker drops the job if the lease expires.';
  for (const after of [
    'The worker drops the job when the lease expires.',
    'The worker drops the job whenever the lease expires.',
    'Each time the lease expires, the worker drops the job.',
    'Every time the lease expires, the worker drops the job.',
  ])
    assert.equal(issue(before, after, narrow), undefined, after);
  assert.equal(issue(before, 'The worker drops the job.', narrow), 'condition', 'a dropped condition');
  assert.equal(
    issue(before, 'The worker drops the job before the lease expires.', narrow),
    'condition',
    '"before" is not the same logic'
  );
  assert.equal(issue(before, 'The worker then drops the job.', narrow), 'condition', '"then" is not either');
  assert.equal(issue(before, 'The worker drops the job when the lease expires.'), 'condition', 'preserve mode');
  assert.equal(
    issue(
      'The worker drops the job if the lease expires.',
      'The worker drops the job if the lease expires. Logs rotate when full.'
    ),
    'condition',
    'preserve mode: a new sentence takes its condition word for word'
  );
  // "every time" in the sources is not a source for "every".
  assert.equal(
    issue('The worker drops the job.', 'The worker drops every job.', {
      ...narrow,
      sources: meaningSources('+  // runs every time the lease expires'),
    }),
    'hedge'
  );
  // The class does not cover "only", "unless", "except" or "by default".
  assert.equal(issue('Only admins drop jobs.', 'Admins drop jobs when signed in.', narrow), 'condition');
  assert.equal(issue('Jobs drop unless pinned.', 'Jobs drop when idle.', narrow), 'condition');
  assert.equal(issue('Jobs drop by default.', 'Jobs drop when idle.', narrow), 'condition');
  assert.equal(issue('Jobs drop, except pinned ones.', 'Jobs drop when idle.', narrow), 'condition');
});

void test('a past "could not" may become an explicit past negation; a plain "could" may not lose its modal', () => {
  const before = 'Previously, the importer could not move files into the mirror.';
  for (const after of [
    'Previously, the importer did not move files into the mirror.',
    "Previously, the importer didn't move files into the mirror.",
    'Previously, the importer failed to move files into the mirror.',
    'Previously, the importer was not able to move files into the mirror.',
  ])
    assert.equal(issue(before, after, narrow), undefined, after);
  assert.equal(issue(before, 'Previously, the importer does not move files into the mirror.', narrow), 'modal');
  assert.equal(
    issue(
      'Previously, the importer did not lock the table, and it could not move files.',
      'Previously, the importer did not lock the table, and it did not move files.',
      narrow
    ),
    undefined
  );
  assert.equal(
    issue(
      'Previously, the importer did not lock the table, and it could not move files.',
      'Previously, the importer did not lock the table, and it does not move files.',
      narrow
    ),
    'modal',
    'only a new past negation stands for the "could not"'
  );
  assert.equal(issue(before, 'Previously, the importer moved files into the mirror.', narrow), 'negation');
  assert.equal(
    issue('Previously, the importer could return success.', 'Previously, the importer returned success.', narrow),
    'modal'
  );
  assert.equal(
    issue(before, 'Previously, the importer did not move files into the mirror.'),
    'modal',
    'preserve mode keeps every modal'
  );
});

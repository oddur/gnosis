import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyExplanationEdits,
  buildExplanationSource,
  refineExplanationText,
  TEXT_CHECK_BASE_MS,
  TEXT_CHECK_MAX_MS,
  textCheckDeadlineMs,
} from '../lib/review-refinement';
import { DEFAULT_CODEX_MODEL } from '../lib/models';
import { buildIndexedHunks } from '../lib/diff-parse';
import type { GenerateOptions } from '../lib/provider';

const source = '+const key = `${user}:${promptHash}`;\n // Client entries remain until the session ends.';
const anchor = {
  filePath: 'cache.ts',
  line: 5,
  side: 'RIGHT' as const,
  code: 'const key = `${user}:${promptHash}`;',
  text: 'Creates the key.',
};
const draft = {
  title: 'Cache translations',
  narrative: 'Changing the prompt clears all cached translations.',
  inlineExplanations: [anchor],
  diffHunkIds: ['hunk-0'],
  svgIllustration: { source: 'untouched' },
  reviewChecks: [],
};
const edit = {
  chapter: 0,
  evidence: ['// Client entries remain until the session ends.'],
  narrative: 'The service uses a new key when the prompt changes. The client session cache is unchanged.',
};

void test('source-supported edits replace prose while preserving coverage, anchors and illustrations', () => {
  const [result] = applyExplanationEdits(
    [draft],
    { edits: [{ ...edit, diffHunkIds: [], svgIllustration: null }] },
    source
  );
  assert.equal(result.narrative, edit.narrative);
  assert.equal(result.diffHunkIds, draft.diffHunkIds);
  assert.equal(result.svgIllustration, draft.svgIllustration);
  assert.equal(result.reviewChecks, draft.reviewChecks);
  assert.equal(applyExplanationEdits([draft], { edits: [] }, source)[0], draft);
  // Line notes are gone from new explanations (symbol notes replace them): an edit cannot touch an old one.
  const [kept] = applyExplanationEdits([draft], { edits: [{ ...edit, annotations: [] }] }, source);
  assert.deepEqual(kept.inlineExplanations, [anchor]);
});

void test('invalid citations and chapter mappings cannot replace finished work', () => {
  const invalid = [
    { ...edit, evidence: ['invented evidence absent from the supplied code'] },
    { ...edit, evidence: [] },
    { ...edit, chapter: 1 },
    { ...edit, chapter: -1 },
    { ...edit, narrative: '' },
  ];
  for (const candidate of invalid)
    assert.equal(applyExplanationEdits([draft], { edits: [candidate] }, source)[0], draft);
  assert.equal(applyExplanationEdits([draft], { edits: [edit, edit] }, source)[0], draft);
  assert.equal(draft.narrative, 'Changing the prompt clears all cached translations.');
});

void test('edit call uses selected model and source in isolation, never sends diagrams or changes reviewer preferences', async () => {
  const calls: GenerateOptions[] = [];
  const result = await refineExplanationText({
    drafts: [draft],
    source,
    model: DEFAULT_CODEX_MODEL,
    effort: 'high',
    instructions: 'Use short bullets.',
    generate: (options) => {
      calls.push(options);
      return Promise.resolve(JSON.stringify({ edits: [edit] }));
    },
  });
  assert.equal(result[0].narrative, edit.narrative);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, DEFAULT_CODEX_MODEL);
  assert.equal(calls[0].effort, 'high');
  assert.equal(calls[0].isolated, true);
  assert.equal(calls[0].allowedTools, undefined);
  for (const line of source.split('\n')) assert.ok(calls[0].content.includes(line));
  assert.ok(calls[0].content.includes('[S2]'));
  assert.ok(!calls[0].content.includes('svgIllustration'));
  assert.ok(calls[0].systemPrompt.includes('Use short bullets.'));
  assert.ok(calls[0].systemPrompt.includes('Keep every ```excerpt fenced block byte-for-byte'));
});

void test('failed or invalid optional edits retain drafts without retry; oversized source is not silently truncated', async () => {
  const drafts = [draft];
  let calls = 0;
  for (const response of [
    'invalid JSON',
    JSON.stringify({ edits: [{ ...edit, evidence: ['not present in source'] }] }),
    'throw',
  ]) {
    const result = await refineExplanationText({
      drafts,
      source,
      model: DEFAULT_CODEX_MODEL,
      generate: () => {
        calls++;
        if (response === 'throw') throw Error('Unavailable');
        return Promise.resolve(response);
      },
    });
    assert.equal(result, drafts);
  }
  assert.equal(calls, 3);
  const result = await refineExplanationText({
    drafts,
    source: source.repeat(10_000),
    model: DEFAULT_CODEX_MODEL,
    generate: () => {
      calls++;
      return Promise.resolve('{"edits":[]}');
    },
  });
  assert.equal(result, drafts);
  assert.equal(calls, 3);
});

void test('cancellation before and during editing cancels instead of publishing a fallback', async () => {
  const before = new AbortController();
  before.abort();
  let calls = 0;
  await assert.rejects(
    refineExplanationText({
      drafts: [draft],
      source,
      model: DEFAULT_CODEX_MODEL,
      signal: before.signal,
      generate: () => {
        calls++;
        return Promise.resolve('{"edits":[]}');
      },
    })
  );
  assert.equal(calls, 0);
  const during = new AbortController();
  await assert.rejects(
    refineExplanationText({
      drafts: [draft],
      source,
      model: DEFAULT_CODEX_MODEL,
      signal: during.signal,
      generate: () => {
        during.abort();
        return Promise.resolve(JSON.stringify({ edits: [edit] }));
      },
    })
  );
});

void test('old line notes are never sent to the edit pass and come back untouched', async () => {
  const drafts = [
    { ...draft, inlineExplanations: [null, { text: 'missing anchor' }, anchor] },
  ] as unknown as (typeof draft)[];
  const contents: string[] = [];
  const result = await refineExplanationText({
    drafts,
    source,
    model: DEFAULT_CODEX_MODEL,
    generate: (options) => {
      contents.push(options.content);
      return Promise.resolve(JSON.stringify({ edits: [edit] }));
    },
  });
  assert.equal(contents.length, 1);
  assert.doesNotMatch(contents[0], /annotations|missing anchor/);
  assert.equal(result[0].narrative, edit.narrative);
  assert.equal(result[0].inlineExplanations, drafts[0].inlineExplanations);
});

void test('source citations tolerate diff indentation but reject changed code and empty evidence', () => {
  const code = '+    if (entry.generation !== generation) return false;\n+    save(entry);';
  const correction = { ...edit, evidence: ['if (entry.generation !== generation) return false;\n    save(entry);'] };
  assert.equal(applyExplanationEdits([draft], { edits: [correction] }, code)[0].narrative, edit.narrative);
  for (const quote of ['if (entry.generation === generation) return false;', ' '.repeat(20)]) {
    assert.equal(applyExplanationEdits([draft], { edits: [{ ...edit, evidence: [quote] }] }, code)[0], draft);
  }
});

void test('planner assumptions and PR descriptions cannot serve as evidence for an edit', async () => {
  const assumption = 'All client cache entries are now deleted.';
  const drafts = [draft];
  const result = await refineExplanationText({
    drafts,
    model: DEFAULT_CODEX_MODEL,
    source: `<story_arc>${assumption}</story_arc>\n<diff_hunks>${source}</diff_hunks>`,
    generate: (options) => {
      assert.ok(!options.content.includes(assumption));
      return Promise.resolve(JSON.stringify({ edits: [{ ...edit, evidence: [assumption] }] }));
    },
  });
  assert.equal(result, drafts);
});

void test('whole-review editing preserves each chapter mapping and can restore a boundary found in another chapter', () => {
  const drafts = [draft, { ...draft, title: 'Client', narrative: 'The client caches results for the session.' }];
  const result = applyExplanationEdits(drafts, { edits: [{ ...edit, chapter: 0 }] }, source);
  assert.equal(result[0].narrative, edit.narrative);
  assert.equal(result[1], drafts[1]);
  assert.equal(result[0].diffHunkIds, drafts[0].diffHunkIds);
});

void test('whole-review source includes every hunk or explicitly declines an oversized edit', () => {
  const hunks = buildIndexedHunks(
    'diff --git a/cache.ts b/cache.ts\n--- a/cache.ts\n+++ b/cache.ts\n@@ -1 +1 @@\n-oldValue();\n+newValue();\n',
    {},
    {}
  );
  const evidence = buildExplanationSource(hunks);
  assert.ok(evidence?.includes('newValue();'));
  assert.ok(evidence?.includes(hunks[0].id));
  assert.equal(buildExplanationSource([{ ...hunks[0], expandedContent: 'x'.repeat(450_000) }]), null);
});

void test('a bad citation preserves that whole chapter but does not discard independent valid edits', () => {
  const drafts = [draft, { ...draft, title: 'Another chapter' }];
  for (const invalid of [
    { ...edit, chapter: 1, evidence: ['invented source quotation'] },
    { ...edit, chapter: 1, narrative: '' },
  ]) {
    for (const edits of [
      [edit, invalid],
      [invalid, edit],
    ]) {
      const rejected: (number | null)[] = [];
      const result = applyExplanationEdits(drafts, { edits }, source, (chapter) => rejected.push(chapter));
      assert.equal(result[0].narrative, edit.narrative);
      assert.equal(result[1], drafts[1], 'The rejected chapter does not change');
      assert.deepEqual(rejected, [1]);
    }
  }
});

void test('ambiguous duplicate chapter edits are all rejected while unrelated edits still apply', () => {
  const drafts = [draft, { ...draft, title: 'Another chapter' }];
  const result = applyExplanationEdits(
    drafts,
    { edits: [edit, { ...edit, narrative: 'Contradictory edit' }, { ...edit, chapter: 1 }, null, { chapter: 99 }] },
    source
  );
  assert.equal(result[0], draft, 'Do not pick an arbitrary duplicate');
  assert.equal(result[1].narrative, edit.narrative);
  assert.throws(() => applyExplanationEdits(drafts, { edits: {} }, source));
});

void test('numbered source citations accept real evidence and reject missing or non-source lines', () => {
  const evidence = `<diff_hunks>\n--- cache.ts (modified) [hunk-0]\n${source}\n</diff_hunks>`;
  const drafts = [draft];
  assert.equal(
    applyExplanationEdits(drafts, { edits: [{ ...edit, evidence: [3, 4] }] }, evidence)[0].narrative,
    edit.narrative
  );
  for (const bad of [0, -1, 1, 2, 5, 100, 3.5, NaN]) {
    assert.equal(applyExplanationEdits(drafts, { edits: [{ ...edit, evidence: [bad] }] }, evidence), drafts);
  }
});

void test('numbered evidence is stable after non-source context is removed and still preserves quote compatibility', async () => {
  const drafts = [draft];
  const result = await refineExplanationText({
    drafts,
    source: `<story_arc>Unsupported planner claim</story_arc>\n<diff_hunks>\n${source}\n</diff_hunks>`,
    model: DEFAULT_CODEX_MODEL,
    generate: (options) => {
      assert.ok(options.content.includes('[S3]  // Client entries remain until the session ends.'));
      assert.ok(!options.content.includes('Unsupported planner claim'));
      return Promise.resolve(JSON.stringify({ edits: [{ ...edit, evidence: [3] }] }));
    },
  });
  assert.equal(result[0].narrative, edit.narrative);
  assert.equal(applyExplanationEdits(drafts, { edits: [edit] }, source)[0].narrative, edit.narrative);
});

void test('cross-file edits can cite several short source references without accepting unknown evidence or oversized quotations', () => {
  const evidence = Array.from({ length: 12 }, (_, index) => `+establishBoundary${index}();`).join('\n');
  const references = Array.from({ length: 12 }, (_, index) => index + 1);
  const drafts = [draft];
  assert.equal(
    applyExplanationEdits(drafts, { edits: [{ ...edit, evidence: references }] }, evidence)[0].narrative,
    edit.narrative
  );
  assert.equal(
    applyExplanationEdits(drafts, { edits: [{ ...edit, evidence: [...references, 999] }] }, evidence),
    drafts
  );
  assert.equal(applyExplanationEdits(drafts, { edits: [{ ...edit, evidence: Array(513).fill(1) }] }, evidence), drafts);
  const longQuote = 'meaningful_source_'.repeat(20);
  assert.equal(
    applyExplanationEdits(drafts, { edits: [{ ...edit, evidence: Array(10).fill(longQuote) }] }, longQuote),
    drafts
  );
});

void test('an edit that changes meaning keeps the chapter and reports why; deleting a sentence still applies', () => {
  const original = {
    ...draft,
    narrative:
      'The client should keep entries until the session ends. Entries are shared unless the user signs out. The service caches results by default.',
  };
  const apply = (narrative: string) => {
    const reasons: string[] = [];
    const [result] = applyExplanationEdits([original], { edits: [{ ...edit, narrative }] }, source, (_, reason) =>
      reasons.push(reason)
    );
    return { result, reasons };
  };
  for (const narrative of [
    original.narrative.replace('should keep', 'must keep'),
    original.narrative.replace(' unless the user signs out', ''),
    original.narrative.replace(' by default', ''),
    original.narrative.replace('until the session ends', 'for 30 minutes'),
  ]) {
    const { result, reasons } = apply(narrative);
    assert.equal(result, original, narrative);
    assert.equal(reasons.length, 1);
    assert.match(reasons[0], /changed meaning/);
  }
  const deleted = 'The client should keep entries until the session ends. The service caches results by default.';
  const { result, reasons } = apply(deleted);
  assert.equal(result.narrative, deleted);
  assert.deepEqual(reasons, []);
});

void test('the edit may narrow a claim but never strengthen or negate one', async () => {
  const original = {
    ...draft,
    narrative: 'The client should keep entries until the session ends. A stale read fails the request.',
  };
  const apply = (narrative: string) =>
    applyExplanationEdits([original], { edits: [{ ...edit, narrative }] }, source)[0].narrative;
  for (const narrowed of [
    'The client may keep entries until the session ends. A stale read fails the request.',
    'The client should keep entries until the session ends. A stale read may fail the request.',
    'The client should keep entries until the session ends, unless it is cleared. A stale read fails the request.',
  ])
    assert.equal(apply(narrowed), narrowed);
  for (const changed of [
    'The client must keep entries until the session ends. A stale read fails the request.',
    'The client should not keep entries until the session ends. A stale read fails the request.',
    'The client should keep entries until the session ends. A stale read never fails the request.',
  ])
    assert.equal(apply(changed), original.narrative, changed);
  // The directive states the rule the check enforces.
  let prompt = '';
  await refineExplanationText({
    drafts: [original],
    source,
    model: DEFAULT_CODEX_MODEL,
    generate: (options) => {
      prompt = options.systemPrompt;
      return Promise.resolve('{"edits":[]}');
    },
  });
  assert.match(prompt, /never make a claim stronger/i);
  assert.match(prompt, /every negation/i);
});

void test('the text check deadline grows with its input, from 45 s to a 2-minute cap', () => {
  assert.equal(textCheckDeadlineMs(0, 0), TEXT_CHECK_BASE_MS);
  // A six-chapter explanation over a mid-size diff.
  assert.equal(textCheckDeadlineMs(100_000, 15_000), 85_000);
  assert.ok(textCheckDeadlineMs(10_000, 5_000) > textCheckDeadlineMs(10_000, 1_000));
  assert.ok(textCheckDeadlineMs(200_000, 1_000) > textCheckDeadlineMs(20_000, 1_000));
  // Reviewer instructions are read too.
  assert.equal(textCheckDeadlineMs(100_000, 15_000, 20_000), 87_000);
  assert.equal(textCheckDeadlineMs(450_000, 60_000), TEXT_CHECK_MAX_MS);
});

/** A generate that answers only when the test says, and fails at once when its signal aborts, as providers do. */
function pendingGenerate() {
  let answer: (text: string) => void = () => {};
  let signal: AbortSignal | undefined;
  const generate = (options: GenerateOptions) =>
    new Promise<string>((resolve, reject) => {
      signal = options.signal;
      answer = resolve;
      options.signal?.addEventListener('abort', () => reject(options.signal?.reason as Error), { once: true });
    });
  return { generate, answer: (text: string) => answer(text), signal: () => signal };
}

// Past the old fixed 45 s, a large explanation still gets its edits.
const largeSource = `${source}\n${'// unchanged context line\n'.repeat(6_000)}`;

void test('a slow text check within its budget still applies its edits', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const call = pendingGenerate();
  let timedOut = 0;
  const result = refineExplanationText({
    drafts: [draft],
    source: largeSource,
    model: DEFAULT_CODEX_MODEL,
    generate: call.generate,
    onTimeout: () => timedOut++,
  });
  t.mock.timers.tick(55_000);
  assert.equal(call.signal()?.aborted, false);
  call.answer(JSON.stringify({ edits: [edit] }));
  assert.equal((await result)[0].narrative, edit.narrative);
  assert.equal(timedOut, 0);
});

void test('a text check past its budget keeps the drafts and reports the timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const call = pendingGenerate();
  let timedOut = 0;
  const drafts = [draft];
  const result = refineExplanationText({
    drafts,
    source: largeSource,
    model: DEFAULT_CODEX_MODEL,
    generate: call.generate,
    onTimeout: () => timedOut++,
  });
  t.mock.timers.tick(TEXT_CHECK_MAX_MS);
  assert.equal(call.signal()?.aborted, true);
  assert.equal(await result, drafts);
  assert.equal(timedOut, 1);
});

void test('a late answer after the deadline is not applied', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer: (text: string) => void = () => {};
  let timedOut = 0;
  const drafts = [draft];
  const result = refineExplanationText({
    drafts,
    source,
    model: DEFAULT_CODEX_MODEL,
    // Ignores its signal: answers whenever the test says.
    generate: () => new Promise<string>((resolve) => (answer = resolve)),
    onTimeout: () => timedOut++,
  });
  t.mock.timers.tick(TEXT_CHECK_MAX_MS);
  answer(JSON.stringify({ edits: [edit] }));
  assert.equal(await result, drafts);
  assert.equal(timedOut, 1);
});

void test('a call that never answers and ignores its signal still times out at the budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let timedOut = 0;
  const drafts = [draft];
  const result = refineExplanationText({
    drafts,
    source,
    model: DEFAULT_CODEX_MODEL,
    generate: () => new Promise<string>(() => {}),
    onTimeout: () => timedOut++,
  });
  t.mock.timers.tick(TEXT_CHECK_MAX_MS);
  assert.equal(await result, drafts);
  assert.equal(timedOut, 1);
});

void test('cancelling during a slow text check stops it at once, without a timeout report', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const call = pendingGenerate();
  const cancel = new AbortController();
  let timedOut = 0;
  const result = refineExplanationText({
    drafts: [draft],
    source: largeSource,
    model: DEFAULT_CODEX_MODEL,
    signal: cancel.signal,
    generate: call.generate,
    onTimeout: () => timedOut++,
  });
  t.mock.timers.tick(30_000);
  cancel.abort();
  assert.equal(call.signal()?.aborted, true);
  await assert.rejects(result);
  assert.equal(timedOut, 0);
});

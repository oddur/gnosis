import assert from 'node:assert/strict';
import test from 'node:test';
import {
  emptyGroundingStats,
  groundedDraft,
  groundExplanationSections,
  groundingActivityNote,
  GROUNDING_REWRITE_DIRECTIVE,
  REMOVED_NARRATIVE,
  type GroundingPassOptions,
} from '../lib/explanation-grounding-pass';
import { checkGrounding, buildGroundingMaterial } from '../lib/explanation-grounding';
import { explanationSteps, initialExplanationProgress, reduceExplanationProgress } from '../lib/explanation-progress';
import { readVerification, verificationNote, writerAccess } from '../lib/explanation-verification';
import type { GenerateOptions } from '../lib/provider';
import { REVIEW_PROSE_DIRECTIVE } from '../lib/review-overview';

const DIFF = `--- src/cache/price-cache.ts (modified) [h1]
@@ -1,6 +1,9 @@
 export class PriceCache {
-  private ttlMs = 60_000;
+  private ttlMs = 5 * 60_000;
+  private inflight = new Map<string, Promise<number>>();
   get(sku: string): Promise<number> {
+    const pending = this.inflight.get(sku);
+    if (pending) return pending;
   }
 }
`;
const sources = { diff: [DIFF], context: ['<narrative_brief>Explain warmAll.</narrative_brief>'] };
const material = buildGroundingMaterial(sources);

function stub(answers: (string | Error)[]) {
  const calls: GenerateOptions[] = [];
  const options: GroundingPassOptions = {
    model: 'claude-opus-5-5',
    generate: (call) => {
      calls.push(call);
      const answer = answers.shift();
      if (answer === undefined) throw new Error('unexpected call');
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
  return { calls, options };
}

const draft = {
  title: 'Concurrent reads share one fetch',
  narrative:
    'Concurrent reads of one SKU share a request. `PriceCache` keeps them in `inflight`. It also calls `warmAll` on start.',
};

void test('a grounded section makes no model call', async () => {
  const { calls, options } = stub([]);
  const result = await groundExplanationSections(
    [{ draft: { narrative: '`PriceCache.get` reuses `inflight`.' }, sources }],
    options
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(result.stats, { ...emptyGroundingStats(), checked: 1, grounded: 1 });
});

void test('one targeted rewrite names the ungrounded items; a clean rewrite is kept and counted', async () => {
  const fixed = 'Concurrent reads of one SKU share a request. `PriceCache` keeps them in `inflight`.';
  const { calls, options } = stub([JSON.stringify({ title: draft.title, narrative: fixed })]);
  const result = await groundExplanationSections([{ draft, sources }], options);
  assert.equal(calls.length, 1, 'exactly one extra call');
  assert.ok(calls[0].systemPrompt.includes(GROUNDING_REWRITE_DIRECTIVE));
  assert.match(calls[0].systemPrompt, /do not appear in the sources you were given/);
  assert.match(calls[0].systemPrompt, /Do not invent replacements/);
  assert.match(calls[0].content, /NOT IN THE SOURCES:\n- `warmAll`/);
  assert.match(calls[0].content, /SOURCE[^\n]*\n[\s\S]*inflight/, 'the rewrite reads the sources');
  assert.equal(calls[0].isolated, true);
  assert.equal(result.sections[0].narrative, fixed);
  assert.deepEqual(result.stats, { checked: 1, grounded: 0, rewritten: 1, removed: 0, ungrounded: 1 });
});

void test('a rewrite that still names ungrounded code: those sentences are removed', async () => {
  const { options } = stub([JSON.stringify({ narrative: `${draft.narrative} Then \`refreshPrices\` runs.` })]);
  const result = await groundExplanationSections([{ draft, sources }], options);
  assert.equal(
    result.sections[0].narrative,
    'Concurrent reads of one SKU share a request. `PriceCache` keeps them in `inflight`.'
  );
  assert.deepEqual(checkGrounding(result.sections[0].narrative, material), []);
  assert.equal(result.stats.rewritten, 0);
  assert.equal(result.stats.removed, 2);
  // Each section's own counts, for its "Can't tell" line.
  assert.deepEqual(
    result.perSection.map((stats) => stats.removed),
    [2]
  );
});

void test('fail closed: a failed, timed-out or unusable rewrite removes the sentences', async () => {
  for (const answer of [
    new Error('provider down'),
    new DOMException('The operation timed out.', 'TimeoutError'),
    'not json',
    '{"narrative":""}',
  ]) {
    const { calls, options } = stub([answer]);
    const result = await groundExplanationSections([{ draft, sources }], options);
    assert.equal(calls.length, 1);
    assert.equal(
      result.sections[0].narrative,
      'Concurrent reads of one SKU share a request. `PriceCache` keeps them in `inflight`.',
      String(answer)
    );
    assert.deepEqual(result.stats, { checked: 1, grounded: 0, rewritten: 0, removed: 1, ungrounded: 1 });
  }
});

void test('cancellation still cancels', async () => {
  const controller = new AbortController();
  const { options } = stub([]);
  options.generate = () => {
    controller.abort();
    return Promise.reject(new Error('aborted'));
  };
  await assert.rejects(groundExplanationSections([{ draft, sources }], { ...options, signal: controller.signal }));
});

void test('every prose field is checked: title falls back, checks, focus and file notes lose what is ungrounded', async () => {
  const { options } = stub([new Error('down')]);
  const result = await groundExplanationSections(
    [
      {
        draft: {
          title: '`warmAll` primes the cache',
          narrative: 'It calls `warmAll`.',
          details: 'The TTL is `300000` ms.',
          reviewFocus: '- Check `refreshPrices`.\n- Check `inflight` cleanup.',
          reviewChecks: [{ text: 'Does `refreshPrices` run?' }, { text: 'Is `inflight` cleared on error?' }],
          fileSummaries: [{ filePath: 'src/cache/price-cache.ts', summary: 'Adds `inflight`. Calls `warmAll`.' }],
        },
        sources,
        fallbackTitle: 'Concurrent reads share one fetch',
      },
    ],
    options
  );
  const section = result.sections[0];
  assert.equal(section.title, 'Concurrent reads share one fetch');
  assert.equal(section.narrative, REMOVED_NARRATIVE);
  assert.equal(section.details, 'The TTL is `300000` ms.', '5 * 60_000 is in the code');
  assert.equal(section.reviewFocus, '- Check `inflight` cleanup.');
  assert.deepEqual(section.reviewChecks, [{ text: 'Is `inflight` cleared on error?' }]);
  assert.deepEqual(section.fileSummaries, [{ filePath: 'src/cache/price-cache.ts', summary: 'Adds `inflight`.' }]);
  assert.equal(result.stats.removed, 5);
});

void test('a draft shown while writing never shows ungrounded code, with no model call', () => {
  const shown = groundedDraft({ ...draft }, sources);
  assert.deepEqual(checkGrounding(shown.narrative, material), []);
  const clean = { narrative: '`PriceCache` keeps `inflight`.' };
  assert.equal(groundedDraft(clean, sources), clean);
});

void test('Activity note: removed claims, corrected sections, or all traced', () => {
  assert.equal(groundingActivityNote(emptyGroundingStats()), undefined);
  const removed = groundingActivityNote({ checked: 3, grounded: 2, rewritten: 0, removed: 1, ungrounded: 1 });
  assert.match(removed ?? '', /Removed 1 claim/);
  assert.match(
    groundingActivityNote({ checked: 3, grounded: 1, rewritten: 1, removed: 2, ungrounded: 4 }) ?? '',
    /Removed 2 claims.*1 section corrected/
  );
  assert.match(
    groundingActivityNote({ checked: 2, grounded: 2, rewritten: 0, removed: 0, ungrounded: 0 }) ?? '',
    /traced/
  );
  assert.doesNotMatch(
    groundingActivityNote({ checked: 2, grounded: 2, rewritten: 0, removed: 0, ungrounded: 0 }) ?? '',
    /Removed/
  );
});

void test('the check step shows the grounding note', () => {
  let state = initialExplanationProgress();
  state = reduceExplanationProgress(state, { type: 'phase', phase: 'Checking explanation text' });
  state = reduceExplanationProgress(state, {
    type: 'grounding',
    note: "Removed 1 claim we couldn't trace to the code",
  });
  const check = explanationSteps(state).find((step) => step.id === 'check');
  assert.equal(check?.meta, "Removed 1 claim we couldn't trace to the code");
  state = reduceExplanationProgress(state, { type: 'finish', status: 'completed' });
  assert.match(
    explanationSteps(state).find((step) => step.id === 'check')?.meta ?? '',
    /Removed 1 claim/,
    'kept after the build'
  );
});

void test('verification note: commits, context, grounding results and what was not done', () => {
  const base = {
    head: '0123456789abcdef',
    base: 'fedcba9876543210',
    context: { definitions: true, importedFiles: 0 },
    grounding: { checked: 4, grounded: 4, rewritten: 0, removed: 0, ungrounded: 0 },
  };
  const clean = verificationNote(base);
  assert.match(clean, /head 0123456/);
  assert.match(clean, /base fedcba9/);
  assert.match(clean, /the diff and the enclosing definitions/);
  assert.match(clean, /All named code traced/);
  assert.match(clean, /No research step/);
  assert.match(clean, /tests not run/);
  const removed = verificationNote({
    ...base,
    context: { fileContents: true, importedFiles: 2 },
    grounding: { ...base.grounding, removed: 1 },
  });
  assert.match(removed, /1 claim removed/);
  assert.match(removed, /2 imported files/);
  assert.doesNotMatch(removed, /All named code traced/);
  assert.match(verificationNote({ ...base, worktree: true, head: undefined }), /working tree against base fedcba9/);
  assert.equal(verificationNote(base), clean, 'deterministic');
});

void test('a saved verification note is checked when read', () => {
  assert.equal(readVerification(undefined), undefined);
  assert.equal(readVerification({ context: {}, grounding: { checked: -1 } }), undefined);
  const read = readVerification({
    head: 'abc1234',
    base: 'not a sha',
    context: { definitions: true },
    grounding: { checked: 1, grounded: 1, rewritten: 0, removed: 0, ungrounded: 0 },
  });
  assert.ok(read);
  assert.equal(read.head, 'abc1234');
  assert.equal(read.base, undefined);
  assert.equal(read.research, false);
});

void test('a rewrite that adds or changes a fenced block or a term marker is refused: the sentences are removed', async () => {
  const excerpt = '```excerpt\nsrc/cache/price-cache.ts:3-5\n```';
  const withExcerpt = {
    narrative: `\`PriceCache\` keeps [[inflight-map]] requests. It calls \`warmAll\`.\n\n${excerpt}`,
  };
  const kept = '`PriceCache` keeps [[inflight-map]] requests.';
  for (const narrative of [
    `${kept}\n\n${excerpt.replace('3-5', '1-9')}`,
    `${kept}\n\n${excerpt}\n\n\`\`\`ts\nwarmAll();\n\`\`\``,
    `\`PriceCache\` keeps [[warm-cache]] requests.\n\n${excerpt}`,
  ]) {
    const { calls, options } = stub([JSON.stringify({ narrative })]);
    const result = await groundExplanationSections([{ draft: withExcerpt, sources }], options);
    assert.equal(calls.length, 1);
    assert.equal(result.sections[0].narrative, `${kept}\n\n${excerpt}`, narrative);
    assert.equal(result.stats.rewritten, 0);
  }
  // Dropping an excerpt or a marker with its sentence is allowed.
  const { options } = stub([JSON.stringify({ narrative: '`PriceCache` keeps requests.' })]);
  const result = await groundExplanationSections([{ draft: withExcerpt, sources }], options);
  assert.equal(result.sections[0].narrative, '`PriceCache` keeps requests.');
  assert.equal(result.stats.rewritten, 1);
});

void test('a title is never empty or garbled: planner title, readable remainder, first heading, then Section N', async () => {
  const title = async (
    draft: { title: string; narrative: string },
    extra: { fallbackTitle?: string; position?: number } = {}
  ) => {
    const { options } = stub([new Error('down')]);
    return (await groundExplanationSections([{ draft, sources, ...extra }], options)).sections[0].title;
  };
  assert.equal(
    await title({ title: 'How `warmAll` retries', narrative: 'x' }, { fallbackTitle: 'Reads share a fetch' }),
    'Reads share a fetch'
  );
  assert.equal(await title({ title: 'Reads share one fetch (`warmAll`)', narrative: 'x' }), 'Reads share one fetch');
  assert.equal(
    await title({ title: 'How `warmAll` retries', narrative: '## `PriceCache` dedupes reads\n\nIt does.' }),
    '`PriceCache` dedupes reads'
  );
  assert.equal(
    await title({ title: 'Reads share one fetch through `warmAll`', narrative: 'x' }, { position: 4 }),
    'Section 4'
  );
  assert.equal(await title({ title: '`warmAll`', narrative: 'x' }, { position: 3 }), 'Section 3');
  assert.equal(
    groundedDraft({ title: 'How `warmAll` retries', narrative: 'x' }, sources, { position: 2 }).title,
    'Section 2'
  );
});

void test('verification note says what the writer could consult, and claims no untested run with local tools', () => {
  const base = {
    head: 'abc1234',
    context: {},
    grounding: { checked: 1, grounded: 1, rewritten: 0, removed: 0, ungrounded: 0 },
  };
  const web = verificationNote({ ...base, web: true, github: true });
  assert.match(web, /GitHub and web sources/);
  assert.match(web, /tests not run/);
  const tools = verificationNote({ ...base, tools: true });
  assert.match(tools, /local tools/);
  assert.doesNotMatch(tools, /tests not run/);
  assert.doesNotMatch(verificationNote(base), /web|GitHub|local tools/);
  assert.equal(readVerification({ ...base, tools: true })?.tools, true);
  assert.equal(readVerification({ ...base, web: 'yes' })?.web, undefined);
});

void test('a title keeps its words only when the cut name was at the end or in brackets', async () => {
  const title = async (text: string, extra: { fallbackTitle?: string; position?: number } = {}) => {
    const { options } = stub([new Error('down')]);
    return (await groundExplanationSections([{ draft: { title: text, narrative: 'x' }, sources, ...extra }], options))
      .sections[0].title;
  };
  for (const text of [
    'Why `retryLimit` moved to config',
    'How `parseEnv` reads the file',
    '`cacheKey` now includes the SKU',
  ]) {
    assert.equal(await title(text, { position: 2 }), 'Section 2', text);
    assert.equal(await title(text, { fallbackTitle: 'Reads share a fetch' }), 'Reads share a fetch', text);
  }
  assert.equal(await title('Reads share one fetch [`warmAll`]'), 'Reads share one fetch');
  assert.equal(await title('Reads share one fetch via `PriceCache` and `warmAll`'), 'Section 1');
});

void test('the first heading for a title is a real heading, never a comment in a fenced block', async () => {
  const { options } = stub([new Error('down')]);
  const result = await groundExplanationSections(
    [{ draft: { title: 'How `warmAll` retries', narrative: '```sh\n# install deps\n```\n\n## Use C#\n\nx' }, sources }],
    options
  );
  assert.equal(result.sections[0].title, 'Use C#');
});

void test("a section's own position wins; otherwise its place in the list", async () => {
  const { options } = stub([new Error('a'), new Error('b')]);
  const draftOf = () => ({ title: '`warmAll`', narrative: 'x' });
  const result = await groundExplanationSections(
    [
      { draft: draftOf(), sources, position: 5 },
      { draft: draftOf(), sources },
    ],
    options
  );
  assert.deepEqual(
    result.sections.map((section) => section.title),
    ['Section 5', 'Section 2']
  );
});

void test('a rewrite may not move an excerpt between the narrative and the details', async () => {
  const excerpt = '```excerpt\nsrc/cache/price-cache.ts:3-5\n```';
  const draft = { narrative: `\`PriceCache\` keeps requests. It calls \`warmAll\`.\n\n${excerpt}`, details: 'More.' };
  const { options } = stub([
    JSON.stringify({ narrative: '`PriceCache` keeps requests.', details: `More.\n\n${excerpt}` }),
  ]);
  const result = await groundExplanationSections([{ draft, sources }], options);
  assert.equal(result.sections[0].narrative, `\`PriceCache\` keeps requests.\n\n${excerpt}`);
  assert.equal(result.sections[0].details, 'More.');
});

void test('local tool mode counts as web access too; tools and sources are reported as they ran', () => {
  const none = { localTools: false, webTools: false, githubTools: false, webSources: 0 };
  assert.deepEqual(writerAccess(none), {});
  assert.deepEqual(writerAccess({ ...none, localTools: true }), { web: true, tools: true });
  assert.deepEqual(writerAccess({ ...none, webTools: true, githubTools: true }), { web: true, github: true });
  assert.deepEqual(writerAccess({ ...none, webSources: 2 }), { web: true });
});

void test('writers are told to mark illustrative values as examples', () => {
  assert.match(REVIEW_PROSE_DIRECTIVE, /illustrative value[^\n]*"for example"/);
});

void test('a rewrite that narrows a claim with "only" is kept', async () => {
  const before = { narrative: '`PriceCache` should reuse `inflight` requests and calls `warmAll` on start.' };
  const narrowed = '`PriceCache` should reuse `inflight` requests only for concurrent reads of one SKU.';
  // "only" narrows a claim when the source prose says it.
  const briefed = {
    ...sources,
    context: ['<narrative_brief>Only concurrent reads of one SKU share a fetch.</narrative_brief>'],
  };
  const { options } = stub([JSON.stringify({ narrative: narrowed })]);
  const result = await groundExplanationSections([{ draft: before, sources: briefed }], options);
  assert.equal(result.sections[0].narrative, narrowed);
  assert.equal(result.stats.rewritten, 1);
  assert.equal(result.stats.meaningFlagged, undefined);
  // With no "only" in the sources, the rewrite is still kept, and flagged.
  const flagged = stub([JSON.stringify({ narrative: narrowed })]);
  const plain = await groundExplanationSections([{ draft: before, sources }], flagged.options);
  assert.equal(plain.sections[0].narrative, narrowed);
  assert.deepEqual(plain.stats.meaningFlagged, { condition: 1 });
});

void test('grounding only reports the meaning checks: a flagged rewrite is kept and counted, never removed', async (t) => {
  const before = {
    narrative:
      'Concurrent reads of one SKU should share a request. `PriceCache` keeps them in `inflight`. It calls `warmAll`.',
  };
  const warn = t.mock.method(console, 'warn', () => {});
  for (const [narrative, reason] of [
    ['Concurrent reads of one SKU must share a request. `PriceCache` keeps them in `inflight`.', 'modal'],
    [
      'Concurrent reads of one SKU should share a request. `PriceCache` keeps them in `inflight` for 90 seconds.',
      'number',
    ],
  ] as const) {
    warn.mock.resetCalls();
    const { calls, options } = stub([JSON.stringify({ narrative })]);
    const result = await groundExplanationSections([{ draft: before, sources }], options);
    assert.equal(calls.length, 1);
    assert.equal(result.sections[0].narrative, narrative, 'the rewrite is kept');
    assert.equal(result.stats.rewritten, 1);
    assert.equal(result.stats.removed, 0);
    assert.deepEqual(result.stats.meaningFlagged, { [reason]: 1 });
    assert.match(groundingActivityNote(result.stats) ?? '', /1 rewrite flagged for a possible meaning change/);
    assert.doesNotMatch(groundingActivityNote(result.stats) ?? '', /refused/);
    // One brief console line with the reason and the changed sentence, never the whole section.
    const lines = warn.mock.calls.map((call) => String(call.arguments[0])).filter((line) => /flagged/.test(line));
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(`\\(${reason}\\)`));
    assert.ok(lines[0].length < 500);
    assert.doesNotMatch(lines[0], /It calls/);
  }
});

void test('a rewrite that brings back a value only a deleted line shows is kept and flagged', async () => {
  const diff = `--- src/cache/price-cache.ts (modified) [h1]
@@ -1,3 +1,3 @@
-  private ttlMinutes = 10;
+  private ttlMinutes = 5;
`;
  const before = { narrative: 'Prices stay cached for 5 minutes. `PriceCache` also calls `warmAll`.' };
  const { options } = stub([JSON.stringify({ narrative: 'Prices stay cached for 10 minutes.' })]);
  const result = await groundExplanationSections([{ draft: before, sources: { diff: [diff] } }], options);
  assert.equal(result.sections[0].narrative, 'Prices stay cached for 10 minutes.');
  assert.deepEqual(result.stats.meaningFlagged, { number: 1 });
});

void test('the verification note reads back and shows rewrites flagged for a possible meaning change', () => {
  const grounding = { checked: 2, grounded: 1, rewritten: 2, removed: 0, ungrounded: 2, meaningFlagged: { modal: 2 } };
  const read = readVerification({ head: 'abc1234', context: {}, grounding });
  assert.deepEqual(read?.grounding.meaningFlagged, { modal: 2 });
  const note = verificationNote({ head: 'abc1234', context: {}, grounding });
  assert.match(note, /2 rewrites flagged for a possible meaning change/);
  assert.doesNotMatch(note, /refused/);
  const old = readVerification({
    head: 'abc1234',
    context: {},
    grounding: { ...grounding, meaningFlagged: { modal: -1 } },
  });
  assert.equal(old?.grounding.meaningFlagged, undefined);
});

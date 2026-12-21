import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AUTO_UPDATE_QUIET_MS,
  REUSE_MIN_SHARE,
  arrangeSections,
  autoUpdateDue,
  countedSections,
  hunkBodyKey,
  keptSectionsBlock,
  keptUnits,
  matchPushSections,
  NOT_COVERED_NARRATIVE,
  notCoveredHunks,
  placedHunkIds,
  placeSections,
  pruneHeads,
  plannedPlacement,
  remapExcerpts,
  renumberSectionRefs,
  sectionRefs,
  withoutDanglingRefs,
  reuseActivityLine,
  reuseBlocker,
  sectionGist,
  staleNames,
  tooFewKept,
  type CurrentHunk,
  type HeadSeen,
  type ReuseSettings,
} from '../lib/explanation-reuse';
import { planReview } from '../lib/agent';
import { claudeProvider } from '../lib/providers/claude';
import { carriedParts, explanationFileParts, unitId } from '../lib/viewed-parts';
import type { DiffHunk, Slide } from '../lib/types';
import { hunkTagKey, slideTagPlaces } from '../lib/hunk-tags';
import { hunkOwners, ownedHunkIds } from '../lib/hunk-ownership';

const BODY = ' function total(items) {\n-  return items.length;\n+  return items.reduce((sum, item) => sum + item.price, 0);\n }';
const hunk = (filePath: string, header: string, content = BODY): DiffHunk => ({
  filePath,
  hunkHeader: header,
  content,
  language: 'typescript',
  renderedHtml: '<pre>old</pre>',
});
const current = (id: string, filePath: string, header: string, content = BODY): CurrentHunk => ({ id, filePath, hunkHeader: header, content });
const slide = (number: number, hunks: DiffHunk[], extra: Partial<Slide> = {}): Slide => ({
  id: `slide-${number}`,
  slideNumber: number,
  title: `Section ${number}`,
  slideType: 'feature',
  narrative: 'The `total` function now sums `price`.',
  reviewFocus: null,
  diffHunks: hunks,
  contextSnippets: [],
  affectedFiles: [...new Set(hunks.map((h) => h.filePath))],
  dependsOn: [],
  ...extra,
});

void test('a hunk matches across a push by path and lines, whatever its @@ numbers', () => {
  assert.equal(hunkBodyKey(hunk('a.ts', '@@ -10,4 +10,4 @@ class A')), hunkBodyKey(hunk('a.ts', '@@ -30,4 +42,4 @@ class A')));
  assert.notEqual(hunkBodyKey(hunk('a.ts', '@@ -10,4 +10,4 @@')), hunkBodyKey(hunk('b.ts', '@@ -10,4 +10,4 @@')));
  assert.notEqual(hunkBodyKey(hunk('a.ts', '@@ -10,4 +10,4 @@ class A')), hunkBodyKey(hunk('a.ts', '@@ -10,4 +10,4 @@ class B')));
});

void test('a section whose hunk only moved is kept, with the new header and its line numbers moved', () => {
  const excerpt = 'Now it sums prices:\n\n```excerpt\nsrc/cart.ts:11\n```\n\nThe old line:\n\n```excerpt\nsrc/cart.ts:-11\n```';
  const before = slide(1, [hunk('src/cart.ts', '@@ -10,3 +10,3 @@')], {
    narrative: excerpt,
    shownIn: [2],
    reviewChecks: [
      { text: 'Check the sum', filePath: 'src/cart.ts', startLine: 12 },
      { text: 'Elsewhere', filePath: 'src/cart.ts', startLine: 90 },
      // Line 11 is both the removed row and the added one: which one the check meant is not known.
      { text: 'Either line', filePath: 'src/cart.ts', startLine: 11 },
    ],
    diagrams: [{ id: 'd', kind: 'sequence', title: 'T', question: 'Q', takeaway: 'K', status: 'ready', links: [{ node: 'n', filePath: 'src/cart.ts', startLine: 11 }] }],
  });
  const { kept, hunkIds } = matchPushSections([before], [current('hunk-3', 'src/cart.ts', '@@ -10,3 +25,3 @@')]);
  assert.equal(kept.length, 1);
  assert.deepEqual([...hunkIds], ['hunk-3']);
  const moved = kept[0].slide;
  assert.equal(moved.diffHunks[0].hunkHeader, '@@ -10,3 +25,3 @@');
  assert.equal(moved.diffHunks[0].content, BODY);
  // The excerpt follows its line: new-side lines move with the head, base-side ones stay with the base.
  assert.match(moved.narrative, /src\/cart\.ts:26\n/);
  assert.match(moved.narrative, /src\/cart\.ts:-11\n/);
  const checks = moved.reviewChecks ?? [];
  assert.deepEqual(checks[0], { text: 'Check the sum', filePath: 'src/cart.ts', startLine: 27 });
  // A check outside the kept rows is kept as text only, as main's own check would leave it.
  assert.deepEqual(checks[1], { text: 'Elsewhere' });
  assert.deepEqual(checks[2], { text: 'Either line' });
  assert.equal(moved.diagrams?.[0].links?.[0].startLine, 26);
  assert.equal(moved.shownIn, undefined);
  // An explanation saved before stable ids: the kept section's id comes from its old number.
  assert.equal(moved.stableId, 'n1');
});

void test('a kept section keeps its code-class tags after a push, keyed by its moved hunks', () => {
  const old = hunk('src/cart.ts', '@@ -10,3 +10,3 @@');
  const before = slide(1, [old], { hunkTags: { [hunkTagKey(old)]: { tag: 'data', secondary: 'api', source: 'explanation' } } });
  const { kept } = matchPushSections([before], [current('hunk-3', 'src/cart.ts', '@@ -10,3 +25,3 @@')]);
  const moved = kept[0].slide;
  assert.deepEqual(moved.hunkTags, { [hunkTagKey(moved.diffHunks[0])]: { tag: 'data', secondary: 'api', source: 'explanation' } });
  // Placed among the written sections, it keeps them; and the view finds the tag at the moved hunk's line.
  const { slides } = placeSections([moved], [slide(2, [hunk('src/other.ts', '@@ -1,3 +1,3 @@')])], ['end']);
  assert.deepEqual(slides[0].hunkTags, moved.hunkTags);
  assert.deepEqual(slideTagPlaces(slides[0]).get('src/cart.ts'), [{ side: 'before', line: 11, entry: { tag: 'data', secondary: 'api', source: 'explanation' } }]);
  // A section without tags keeps none.
  assert.equal(matchPushSections([slide(1, [old])], [current('hunk-3', 'src/cart.ts', '@@ -10,3 +25,3 @@')]).kept[0].slide.hunkTags, undefined);
});

void test('a section keeps the stable id it has', () => {
  const before = slide(2, [hunk('a.ts', '@@ -1,3 +1,3 @@')], { stableId: 'sabc' });
  const { kept } = matchPushSections([before], [current('hunk-0', 'a.ts', '@@ -1,3 +4,3 @@')]);
  assert.equal(kept[0].slide.stableId, 'sabc');
});

void test('a changed added, removed or context line writes the section again', () => {
  const before = slide(1, [hunk('a.ts', '@@ -1,4 +1,4 @@')]);
  const added = BODY.replace('item.price', 'item.cost');
  const removed = BODY.replace('items.length', 'items.size');
  const context = BODY.replace(' function total(items) {', ' function total(list) {');
  for (const content of [added, removed, context])
    assert.equal(matchPushSections([before], [current('hunk-0', 'a.ts', '@@ -1,4 +1,4 @@', content)]).kept.length, 0, content);
});

void test('every hunk of a section must match; other changes, drafts, sections without code and slices never stay', () => {
  const two = slide(1, [hunk('a.ts', '@@ -1,4 +1,4 @@'), hunk('b.ts', '@@ -1,4 +1,4 @@')]);
  assert.equal(matchPushSections([two], [current('hunk-0', 'a.ts', '@@ -1,4 +1,4 @@')]).kept.length, 0);
  const hunks = [current('hunk-0', 'a.ts', '@@ -1,4 +1,4 @@')];
  const same = [hunk('a.ts', '@@ -1,4 +1,4 @@')];
  for (const never of [
    { ...slide(1, same), id: 'other-changes' },
    slide(1, same, { draftStatus: 'queued' }),
    slide(1, []),
    slide(1, [{ ...same[0], sliceId: 'hunk-0:abc' }]),
    slide(1, [{ ...same[0], lineRanges: [{ start: 0, end: 2 }] }]),
  ])
    assert.equal(matchPushSections([never], hunks).kept.length, 0);
});

void test('a hunk two current hunks share is ambiguous and keeps nothing', () => {
  const before = slide(1, [hunk('a.ts', '@@ -1,4 +1,4 @@')]);
  const twice = [current('hunk-0', 'a.ts', '@@ -1,4 +1,4 @@'), current('hunk-1', 'a.ts', '@@ -40,4 +40,4 @@')];
  assert.equal(matchPushSections([before], twice).kept.length, 0);
});

void test('an excerpt that names a line no kept hunk shows writes the section again', () => {
  const before = slide(1, [hunk('a.ts', '@@ -1,4 +1,4 @@')], { narrative: 'See:\n\n```excerpt\na.ts:300\n```' });
  assert.equal(matchPushSections([before], [current('hunk-0', 'a.ts', '@@ -1,4 +9,4 @@')]).kept.length, 0);
  assert.equal(remapExcerpts('No fences here.', []), 'No fences here.');
});

void test('the grounding recheck names code the push removed, and passes code that is still there', () => {
  const section = { title: 'Totals', narrative: 'The `total` function calls `sumPrices` from the cart.' };
  assert.deepEqual(staleNames(section, { diff: ['+export function sumPrices() {}', ' function total() { return sumPrices(); }'] }), []);
  // A rename elsewhere: the name the section mentions is gone from the current code.
  assert.deepEqual(staleNames(section, { diff: ['+export function addPrices() {}', ' function total() { return addPrices(); }'] }), ['sumPrices']);
  // Finding references are left to the findings the section carries.
  assert.deepEqual(staleNames({ narrative: 'It retries three times [F2].' }, { diff: [] }), []);
});

void test('fewer than 30% of the earlier sections kept writes them all', () => {
  assert.equal(REUSE_MIN_SHARE, 0.3);
  assert.equal(tooFewKept(3, 10), false);
  assert.equal(tooFewKept(2, 10), true);
  assert.equal(tooFewKept(1, 3), false);
  assert.equal(tooFewKept(0, 0), true);
  const sections = [slide(1, []), slide(2, [], { draftStatus: 'failed' }), { ...slide(3, []), id: 'other-changes' }];
  assert.equal(countedSections(sections), 1);
});

void test('Regenerate, a changed setting or another base branch writes every section', () => {
  const settings: ReuseSettings = { provider: 'claude', model: 'm', effort: 'high', style: 'concise', customInstructions: '', brief: true, reduceNoise: 'off', focusedSections: false, diagrams: 'automatic' };
  const base = { previousBase: { branch: 'main', sha: 'a' }, currentBase: { branch: 'main', sha: 'b' } };
  assert.equal(reuseBlocker({ previous: settings, current: settings, ...base }), undefined);
  assert.ok(reuseBlocker({ regenerate: true, previous: settings, current: settings, ...base }));
  for (const change of [{ provider: 'codex' }, { model: 'n' }, { effort: 'low' }, { style: 'in-depth' }, { shape: 'refactor' }, { brief: false }, { customInstructions: 'x' }]) {
    const reason = reuseBlocker({ previous: settings, current: { ...settings, ...change }, ...base });
    assert.ok(reason, JSON.stringify(change));
  }
  assert.ok(reuseBlocker({ previous: settings, current: settings, previousBase: { branch: 'main' }, currentBase: { branch: 'release' } }));
  // An explanation that saved no base branch compares its base commit: fail closed.
  assert.equal(reuseBlocker({ previous: settings, current: settings, previousBase: { sha: 'a' }, currentBase: { branch: 'main', sha: 'a' } }), undefined);
  assert.ok(reuseBlocker({ previous: settings, current: settings, previousBase: { sha: 'a' }, currentBase: { branch: 'main', sha: 'b' } }));
});

void test('Activity gets one line for an update', () => {
  const numbers = (line: string) => (line.match(/\d+/g) ?? []).map(Number);
  assert.deepEqual(numbers(reuseActivityLine({ kept: 5, total: 8, written: 3 })), [5, 8, 3]);
  assert.deepEqual(numbers(reuseActivityLine({ kept: 5, total: 8 })), [5, 8]);
  assert.ok(reuseActivityLine({ reason: 'the model changed' }).includes('the model changed'));
});

void test('a placement names a kept section, or it is the end', () => {
  assert.equal(plannedPlacement('K2', 3), 2);
  assert.equal(plannedPlacement(' k1 ', 3), 1);
  for (const bad of ['K0', 'K4', 'end', '2', 'after K1', 2, undefined, null]) assert.equal(plannedPlacement(bad, 3), 'end');
});

void test('kept sections keep their order and new ones go after the section they name', () => {
  // Kept 0 and 1; written 2 (after K2), 3 (end), 4 (after K1), 5 (after K2).
  assert.deepEqual(arrangeSections(2, [2, 'end', 1, 2]), [0, 4, 1, 2, 5, 3]);
  assert.deepEqual(arrangeSections(0, ['end', 'end']), [0, 1]);
  const kept = [slide(1, [], { stableId: 'k1' }), slide(4, [], { stableId: 'k2' })];
  // Written while numbered after the kept ones: 3 and 4. Section 4 is shown in section 3.
  const written = [slide(3, [], { title: 'New A' }), slide(4, [], { title: 'New B', shownIn: [3] })];
  const placed = placeSections(kept, written, [1, 'end']);
  assert.deepEqual(placed.slides.map((s) => [s.id, s.title]), [['slide-1', 'Section 1'], ['slide-2', 'New A'], ['slide-3', 'Section 4'], ['slide-4', 'New B']]);
  assert.deepEqual(placed.slides[3].shownIn, [2]);
  assert.equal(placed.ids.get(kept[1]), 'slide-3');
});

void test('the planner sees kept sections as fixed, with titles and gists, and places its topics', async (t) => {
  const prompts: string[] = [];
  t.mock.method(claudeProvider, 'generate', ({ content }: { content: string }) => {
    prompts.push(content);
    return Promise.resolve(
      JSON.stringify({ summary: 'S', riskLevel: 'low', riskRationale: '', storyArc: '', topics: [{ title: 'T', hunkIds: ['hunk-1'], order: 1, after: 'K1' }] })
    );
  });
  const kept = [{ title: 'Totals sum prices', narrative: '## Why\n\nThe `total` function now sums **prices**. It used to count items.' }];
  const plan = await planReview('index', 'meta', 'claude', 'claude-sonnet-5-5', undefined, false, undefined, { kept });
  assert.equal(plan.topics[0].after, 'K1');
  assert.ok(prompts[0].includes('<kept_sections>'));
  assert.match(prompts[0], /K1\. Totals sum prices/);
  assert.match(prompts[0], /"after"/);
  // The gist is the narrative's first sentence, without Markdown.
  assert.ok(!sectionGist(kept[0]).includes('**') && sectionGist(kept[0]).includes('total'));
  // Without kept sections: no block, and no placement survives.
  const plain = await planReview('index', 'meta', 'claude', 'claude-sonnet-5-5');
  assert.doesNotMatch(prompts[1], /kept_sections|"after"/);
  assert.equal(plain.topics[0].after, undefined);
  assert.match(keptSectionsBlock(kept), /K1/);
  assert.equal(sectionGist({ narrative: 'x'.repeat(300) }).length, 160);
});

void test('pushes in a row give one automatic update, once the head has been still', () => {
  const seen = new Map<string, HeadSeen>();
  const minute = 60_000;
  let now = Date.parse('2026-12-11T10:00:00Z');
  const pr = (headSha: string) => ({ url: 'https://github.com/o/r/pull/1', headSha, updatedAt: new Date(now).toISOString() });
  // A push now: wait.
  assert.equal(autoUpdateDue(seen, pr('a'), now), false);
  now += 5 * minute;
  // Another push 5 minutes later: the wait starts again.
  assert.equal(autoUpdateDue(seen, pr('b'), now), false);
  now += 5 * minute;
  const still = { ...pr('b'), updatedAt: new Date(now - 5 * minute).toISOString() };
  assert.equal(autoUpdateDue(seen, still, now), false);
  now += 5 * minute;
  // Still for 10 minutes: one update, of the latest head, and the record is gone.
  assert.equal(autoUpdateDue(seen, { ...still }, now), true);
  assert.equal(seen.size, 0);
  // A head pushed long ago (the app just started): due at once.
  assert.equal(autoUpdateDue(seen, { url: 'u', headSha: 'c', updatedAt: new Date(now - AUTO_UPDATE_QUIET_MS).toISOString() }, now), true);
  // No updatedAt: the first poll that saw the head counts.
  assert.equal(autoUpdateDue(seen, { url: 'v', headSha: 'd' }, now), false);
  assert.equal(autoUpdateDue(seen, { url: 'v', headSha: 'd' }, now + AUTO_UPDATE_QUIET_MS), true);
  // The poll forgets heads of PRs that are no candidates any more.
  autoUpdateDue(seen, { url: 'w', headSha: 'e' }, now);
  autoUpdateDue(seen, { url: 'x', headSha: 'f' }, now);
  pruneHeads(seen, ['x']);
  assert.deepEqual([...seen.keys()], ['x']);
});

void test('parts seen in a kept hunk stay seen under the new head; other parts never carry', () => {
  const before = slide(1, [hunk('a.ts', '@@ -1,4 +1,4 @@')]);
  const { kept } = matchPushSections([before], [current('hunk-0', 'a.ts', '@@ -1,4 +7,4 @@')]);
  const units = keptUnits(kept);
  assert.deepEqual(units, [[unitId(before.diffHunks[0]), unitId(kept[0].slide.diffHunks[0])]]);
  const review = {
    slides: [kept[0].slide, slide(2, [hunk('b.ts', '@@ -1,4 +1,4 @@')])],
    focusedSections: { repository: 'o/r', outside: [] },
  };
  const files = explanationFileParts(review);
  const carried = carriedParts({ seen: new Set([units[0][0], unitId(hunk('b.ts', '@@ -1,4 +1,4 @@'))]), viewed: new Set(['a.ts']) }, units, files);
  assert.deepEqual([...carried.seen], [units[0][1]]);
  assert.equal(carried.viewed.size, 0);
});

void test('a line note on the removed side moves with the base; a check on a removed-only line moves with the base too', () => {
  const body = ' a\n-b\n-c\n+d\n e';
  const before = slide(1, [hunk('a.ts', '@@ -40,4 +10,3 @@', body)], {
    inlineExplanations: [
      { filePath: 'a.ts', line: 42, side: 'LEFT', code: 'c', text: 'Removed.' },
      { filePath: 'a.ts', line: 11, side: 'RIGHT', code: 'd', text: 'Added.' },
      { filePath: 'a.ts', line: 300, side: 'RIGHT', code: 'x', text: 'Outside the hunk.' },
    ],
    reviewChecks: [{ text: 'The removed b', filePath: 'a.ts', startLine: 41 }],
  });
  const { kept } = matchPushSections([before], [current('hunk-0', 'a.ts', '@@ -60,4 +30,3 @@', body)]);
  const notes = kept[0].slide.inlineExplanations ?? [];
  assert.equal(notes[0].line, 62);
  assert.equal(notes[1].line, 31);
  assert.equal(notes.length, 2, 'a note no kept hunk shows goes');
  assert.equal((kept[0].slide.reviewChecks ?? [])[0].startLine, 61);
});

void test('section numbers in the text move with the sections; a kept section naming a rewritten one is rewritten', () => {
  assert.deepEqual(sectionRefs('As section 2 shows, and § 4.'), [2, 4]);
  // References to other documents are not this explanation's sections.
  for (const external of ['See RFC 9110 section 9 for the rules.', 'As section 4 of the spec says.', 'Per section 2.3.', 'The ISO 8601 standard, section 5.', 'Chapter 3, section 2 of the manual.'])
    assert.deepEqual(sectionRefs(external), [], external);
  assert.equal(renumberSectionRefs('RFC 9110 section 3; shown in section 3.', new Map([[3, 5]])), 'RFC 9110 section 3; shown in section 5.');
  assert.equal(renumberSectionRefs('Shown in section 3; see Section 2.', new Map([[3, 4], [2, 1]])), 'Shown in section 4; see Section 1.');
  const a = slide(1, [hunk('a.ts', '@@ -1,4 +1,4 @@')], { narrative: 'Builds on section 2.' });
  const b = slide(2, [hunk('b.ts', '@@ -1,4 +1,4 @@')]);
  const c = slide(3, [hunk('c.ts', '@@ -1,4 +1,4 @@')], { narrative: 'Uses section 1.' });
  const hunks = [current('h0', 'a.ts', '@@ -1,4 +1,4 @@'), current('h1', 'b.ts', '@@ -1,4 +1,4 @@'), current('h2', 'c.ts', '@@ -1,4 +1,4 @@')];
  const { kept } = matchPushSections([a, b, c], hunks);
  // b is written again: a names it, so a goes too, and then c, which names a.
  assert.deepEqual(withoutDanglingRefs(kept.filter((section) => section.previous !== b)), []);
  assert.equal(withoutDanglingRefs(kept).length, 3);
  // Placed after a new section, a kept section's reference follows its target.
  const written = [slide(4, [], { narrative: 'New; see section 4.' })];
  const placed = placeSections(kept.map((section) => section.slide).slice(0, 2), written, [1]);
  assert.deepEqual(placed.slides.map((s) => s.narrative), ['Builds on section 3.', 'New; see section 4.', 'The `total` function now sums `price`.']);
});

void test('after a push, every changed hunk is in a section or in the not-covered group, but those cut as noise', () => {
  // As src/main.ts runs an update: kept sections, then the planner's topics over the other hunks, then "Other changes".
  const body = (n: number) => ` function f${n}() {\n-  return ${n};\n+  return ${n + 1};\n }`;
  const header = (n: number) => `@@ -${n * 10 + 1},4 +${n * 10 + 1},4 @@`;
  const hunks = Array.from({ length: 9 }, (_, n) => current(`h${n}`, `src/f${n}.ts`, header(n), body(n)));
  const earlier = [
    // Its hunks only moved: kept.
    slide(1, [hunk('src/f0.ts', '@@ -3,4 +3,4 @@', body(0)), hunk('src/f1.ts', '@@ -5,4 +5,4 @@', body(1))]),
    // Its second hunk changed in the push: written again, and its first hunk with it.
    slide(2, [hunk('src/f2.ts', header(2), body(2)), hunk('src/f3.ts', header(3), ' changed before the push')]),
    // Names section 2, which is written again: written again too, though its hunk did not change.
    slide(3, [hunk('src/f4.ts', header(4), body(4))], { narrative: 'Builds on section 2.' }),
    { ...slide(4, [hunk('src/f5.ts', header(5), body(5))]), id: 'other-changes' },
  ];
  const matched = matchPushSections(earlier, hunks);
  assert.deepEqual([...matched.hunkIds].sort(), ['h0', 'h1', 'h4']);
  const kept = withoutDanglingRefs(matched.kept);
  const keptIds = new Set(kept.flatMap((section) => section.hunkIds));
  assert.deepEqual([...keptIds].sort(), ['h0', 'h1'], 'a section dropped after matching gives its hunks back');
  // The noise rules cut h8 on purpose; it keeps its own treatment (left out and listed).
  const cut = new Set(['h8']);
  const planning = hunks.filter((h) => !keptIds.has(h.id) && !cut.has(h.id));
  assert.ok(planning.some((h) => h.id === 'h4'), "the dropped section's hunk is planned again");
  // The planner lists a kept hunk, an unknown id and a cut hunk too, and leaves h5 and h7 out.
  const topics = [['h2', 'h3', 'h0', 'nope'], ['h4', 'h6', 'h8', 'h3']];
  const owners = hunkOwners(topics, new Map(hunks.map((h) => [h.id, h])), cut);
  const written = topics.map((ids, index) => ownedHunkIds(ids, owners, index));
  const placed = placedHunkIds({ cut: cut.keys(), written: owners.keys(), kept: keptIds });
  const notCovered = notCoveredHunks(hunks, placed).map((h) => h.id);
  assert.deepEqual(notCovered, ['h5', 'h7']);
  const shown = [...keptIds, ...written.flat(), ...notCovered];
  assert.deepEqual([...new Set(shown)].sort(), hunks.map((h) => h.id).filter((id) => !cut.has(id)).sort());
  assert.ok(!shown.includes('h8'), 'a hunk the noise rules cut is not shown as not covered');
  assert.ok(placed.has('h8') && placed.has('h0') && placed.has('h2') && !placed.has('h5'), 'cut, kept and written hunks have a place');
  assert.ok(NOT_COVERED_NARRATIVE.trim(), 'the group says what it holds');
});

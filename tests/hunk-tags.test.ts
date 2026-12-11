import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  HUNK_TAGS,
  HUNK_TAGS_WRITER_DIRECTIVE,
  LOOK_CLOSELY_TAGS,
  entryPlace,
  explanationTagRules,
  fileShownByTagFilter,
  hunkTagKey,
  hunkTagTitle,
  leftOutTagPlaces,
  lookCloselyFrom,
  placesInHunk,
  slideTagPlaces,
  lookCloselyText,
  mergeHunkTag,
  nextTarget,
  normalizeWriterHunkTags,
  parseHunkTag,
  placeInHunk,
  readHunkTags,
  reviewTagPlaces,
  ruleHunkTag,
  sectionHunkTags,
  shownByTagFilter,
  viewHunkTag,
  type HunkTagEntry,
} from '../lib/hunk-tags';
import { generateSlide } from '../lib/agent';
import { toolReadComment } from '../lib/tool-read-comments';
import { writerShownHunkIds } from '../lib/context-builder';
import { explanationFileRule } from '../lib/hunk-tags-changes';
import { OVERRIDE_REASON, fileOverrideKey } from '../lib/file-kinds';
import { reviewLookClosely } from '../lib/hunk-tags-reader';
import type { ReviewGuide } from '../lib/types';
import { keptSections } from '../lib/local-explanation';
import { pathFileKinds } from '../lib/file-kinds';
import type { GenerateOptions } from '../lib/provider';
import type { DiffHunk, Slide } from '../lib/types';

const entry = (filePath: string, hunkHeader: string, content: string, extra: Partial<DiffHunk> = {}): DiffHunk => ({
  filePath,
  hunkHeader,
  content,
  language: 'typescript',
  renderedHtml: '',
  ...extra,
});

const slide = (diffHunks: DiffHunk[], hunkTags?: Record<string, HunkTagEntry>): Slide => ({
  id: 'slide-1',
  slideNumber: 1,
  title: 'A section',
  slideType: 'feature',
  narrative: 'Text.',
  reviewFocus: null,
  diffHunks,
  contextSnippets: [],
  affectedFiles: [...new Set(diffHunks.map((h) => h.filePath))],
  dependsOn: [],
  ...(hunkTags ? { hunkTags } : {}),
});

void test('the list has twelve tags in three groups, each with a meaning', () => {
  assert.equal(HUNK_TAGS.length, 12);
  assert.deepEqual(LOOK_CLOSELY_TAGS, ['security', 'data', 'api', 'concurrency']);
  for (const tag of HUNK_TAGS) assert.ok(tag.meaning.length > 5, tag.id);
  assert.equal(new Set(HUNK_TAGS.map((tag) => tag.group)).size, 3);
});

void test('rules: the file type first, then a change that is only quiet', () => {
  assert.deepEqual(ruleHunkTag({ category: 'tests' }), { tag: 'tests', source: 'file' });
  assert.deepEqual(ruleHunkTag({ category: 'build' }), { tag: 'config', source: 'file' });
  assert.deepEqual(ruleHunkTag({ category: 'generated' }), { tag: 'chore', source: 'file' });
  // A test file stays Tests even when its change is only comments.
  assert.deepEqual(ruleHunkTag({ category: 'tests', noise: ['comments'] }), { tag: 'tests', source: 'file' });
  assert.deepEqual(ruleHunkTag({ category: 'implementation', noise: ['whitespace', 'formatting-comments'] }), { tag: 'chore', source: 'change' });
  // Not sure: code, an import, or a block whose kind is unknown gives no rule tag.
  assert.equal(ruleHunkTag({ category: 'implementation', noise: ['comments', 'code'] }), undefined);
  assert.equal(ruleHunkTag({ category: 'implementation', noise: ['imports'] }), undefined);
  assert.equal(ruleHunkTag({ category: 'implementation', noise: ['comments', undefined] }), undefined);
  assert.equal(ruleHunkTag({ category: 'implementation', noise: [] }), undefined);
  assert.equal(ruleHunkTag({ category: 'docs' }), undefined);
});

void test('the writer: only tags on the list, only hunks it shows, nothing when unsure', () => {
  const tags = normalizeWriterHunkTags(
    {
      'hunk-1': 'Security',
      'hunk-2': 'config & build',
      'hunk-3': 'Risky',
      'hunk-4': ['API', 'Behavior'],
      'hunk-5': ['Data', 'Data'],
      'hunk-6': ['Fix', 'Nonsense'],
      'hunk-7': null,
      'hunk-8': 'unsure',
      'hunk-99': 'Security',
      '[hunk-9]': 'ui',
    },
    new Set(['hunk-1', 'hunk-2', 'hunk-3', 'hunk-4', 'hunk-5', 'hunk-6', 'hunk-7', 'hunk-8', 'hunk-9'])
  );
  assert.deepEqual(Object.fromEntries(tags), {
    'hunk-1': { tag: 'security' },
    'hunk-2': { tag: 'config' },
    'hunk-4': { tag: 'api', secondary: 'behaviour' },
    'hunk-5': { tag: 'data' },
    'hunk-6': { tag: 'fix' },
    'hunk-9': { tag: 'ui' },
  });
  assert.equal(normalizeWriterHunkTags('Security', new Set(['hunk-1'])).size, 0);
  assert.equal(normalizeWriterHunkTags(['Security'], new Set(['0'])).size, 0);
  assert.equal(parseHunkTag('CONCURRENCY'), 'concurrency');
  assert.equal(parseHunkTag('Locking'), undefined);
});

void test('the merge: a rule wins whole, else the writer, else no tag', () => {
  const rule: HunkTagEntry = { tag: 'tests', source: 'file' };
  assert.deepEqual(mergeHunkTag(rule, { tag: 'security', secondary: 'api' }), rule);
  assert.deepEqual(mergeHunkTag(undefined, { tag: 'security', secondary: 'api' }), { tag: 'security', secondary: 'api', source: 'explanation' });
  assert.deepEqual(mergeHunkTag(undefined, { tag: 'security', secondary: 'security' }), { tag: 'security', source: 'explanation' });
  assert.equal(mergeHunkTag(undefined, undefined), undefined);
  // A writer tag that is not on the list (from a hand-edited save) is dropped.
  assert.equal(mergeHunkTag(undefined, { tag: 'risky' as never }), undefined);
});

void test('generation tags a section: rules from file kinds and quiet cuts, the writer for the rest', () => {
  const hunks = [
    { id: 'hunk-1', filePath: 'src/auth.ts', expandedHunkHeader: '@@ -1,3 +1,4 @@' },
    { id: 'hunk-2', filePath: 'tests/auth.test.ts', expandedHunkHeader: '@@ -1,2 +1,3 @@' },
    { id: 'hunk-3', filePath: 'src/util.ts', expandedHunkHeader: '@@ -5,2 +5,2 @@' },
    { id: 'hunk-4', filePath: 'src/plain.ts', expandedHunkHeader: '@@ -9,2 +9,3 @@' },
    { id: 'hunk-5', filePath: 'src/imports.ts', expandedHunkHeader: '@@ -1,2 +1,3 @@' },
  ];
  const files = hunks.map((hunk) => ({ path: hunk.filePath, kinds: pathFileKinds(hunk.filePath) }));
  const rules = explanationTagRules(hunks, files, new Map([['hunk-3', 'comments only'], ['hunk-5', 'import only']]));
  const entries = hunks.map((hunk) => entry(hunk.filePath, hunk.expandedHunkHeader, ' a\n+b\n'));
  const writer = normalizeWriterHunkTags(
    { 'hunk-1': 'Security', 'hunk-2': 'Security', 'hunk-3': 'Behaviour', 'hunk-5': 'Refactor' },
    new Set(hunks.map((h) => h.id))
  );
  const tags = sectionHunkTags(entries, rules.idOf, writer, rules.rule);
  assert.deepEqual(tags, {
    [hunkTagKey(entries[0])]: { tag: 'security', source: 'explanation' },
    [hunkTagKey(entries[1])]: { tag: 'tests', source: 'file' },
    [hunkTagKey(entries[2])]: { tag: 'chore', source: 'change' },
    [hunkTagKey(entries[4])]: { tag: 'refactor', source: 'explanation' },
  });
  // A slice is tagged by its own ID.
  const sliced = entry('src/auth.ts', '@@ -1,3 +1,4 @@', ' a\n+b\n', { sliceId: 'hunk-1:abc', lineRanges: [{ start: 1, end: 1 }] });
  assert.deepEqual(sectionHunkTags([sliced], rules.idOf, new Map([['hunk-1:abc', { tag: 'api' as const }]]), rules.rule), {
    'hunk-1:abc': { tag: 'api', source: 'explanation' },
  });
  assert.equal(sectionHunkTags([entries[3]], rules.idOf, new Map(), rules.rule), undefined);
});

void test('saved tags are read back fail closed', () => {
  assert.deepEqual(
    readHunkTags({
      a: { tag: 'security', source: 'explanation', secondary: 'api' },
      b: { tag: 'nope', source: 'explanation' },
      c: { tag: 'data', source: 'somewhere' },
      d: { tag: 'ui', source: 'explanation', secondary: 'ui' },
      e: 'security',
    }),
    { a: { tag: 'security', secondary: 'api', source: 'explanation' }, d: { tag: 'ui', source: 'explanation' } }
  );
  assert.equal(readHunkTags(undefined), undefined);
  assert.equal(readHunkTags([]), undefined);
});

void test('a place is the first changed line a view shows, and finds the same hunk cut differently', () => {
  const whole = entry('src/a.ts', '@@ -10,4 +10,5 @@', ' one\n-two\n+TWO\n+three\n four\n five\n');
  assert.deepEqual(entryPlace(whole), { side: 'before', line: 11 });
  const added = entry('src/a.ts', '@@ -10,2 +10,3 @@', ' one\n+new\n two\n');
  assert.deepEqual(entryPlace(added), { side: 'after', line: 11 });
  // A slice's place is in its own ranges.
  const slice = entry('src/a.ts', '@@ -10,5 +10,6 @@', ' one\n-two\n+TWO\n three\n+four\n five\n', { lineRanges: [{ start: 4, end: 5 }] });
  assert.deepEqual(entryPlace(slice), { side: 'after', line: 13 });
  assert.equal(entryPlace(entry('a', 'not a header', '+x\n')), undefined);
  // Changes' hunk with more context still holds the place.
  const places = [{ side: 'after' as const, line: 11, entry: { tag: 'api' as const, source: 'explanation' as const } }];
  const changesHunk = { oldStart: 7, newStart: 7, rows: [' ', ' ', ' ', ' ', '+', ' '].map((type) => ({ type: type as ' ' | '+' })) };
  assert.equal(placeInHunk(places, changesHunk), places[0]);
  // A context line at the place is not a match.
  const elsewhere = { oldStart: 9, newStart: 9, rows: [' ', ' ', ' '].map((type) => ({ type: type as ' ' })) };
  assert.equal(placeInHunk(places, elsewhere), undefined);
});

void test('a view: the file rule (live) wins, then the saved tags; views never classify quiet changes themselves', () => {
  const hunk = { oldStart: 1, newStart: 1, rows: [{ type: '+' as const }] };
  const places = [{ side: 'after' as const, line: 1, entry: { tag: 'security' as const, source: 'explanation' as const } }];
  assert.deepEqual(viewHunkTag({ fileRule: { tag: 'tests', source: 'file' }, places, hunk }), {
    entry: { tag: 'tests', source: 'file' },
    at: 'a1',
    tags: ['tests'],
  });
  assert.deepEqual(viewHunkTag({ places, hunk }), { entry: places[0].entry, at: 'a1', tags: ['security'] });
  // Generation's quiet-change Chore, saved, reads as saved.
  const chore = [{ side: 'after' as const, line: 1, entry: { tag: 'chore' as const, source: 'change' as const } }];
  assert.deepEqual(viewHunkTag({ places: chore, hunk }), { entry: chore[0].entry, at: 'a1', tags: ['chore'] });
  assert.equal(viewHunkTag({ hunk }), undefined);
});

void test('a saved file rule is not read back: a removed override takes its tag with it', () => {
  const a = entry('src/a.ts', '@@ -1,1 +1,2 @@', ' a\n+b\n');
  const b = entry('src/b.ts', '@@ -1,1 +1,2 @@', ' a\n+b\n');
  // Saved when the reader had marked src/a.ts a test file; src/b.ts was only comments.
  const places = slideTagPlaces(
    slide([a, b], { [hunkTagKey(a)]: { tag: 'tests', source: 'file' }, [hunkTagKey(b)]: { tag: 'chore', source: 'change' } })
  );
  assert.equal(places.get('src/a.ts'), undefined);
  assert.deepEqual(places.get('src/b.ts'), [{ side: 'after', line: 2, entry: { tag: 'chore', source: 'change' } }]);
  // With the override removed, the live rule gives no tag, so the hunk has none.
  const review = { prUrl: 'https://github.com/o/r/pull/1' } as ReviewGuide;
  const hunk = { oldStart: 1, newStart: 1, rows: [{ type: ' ' as const }, { type: '+' as const }] };
  assert.equal(viewHunkTag({ fileRule: explanationFileRule(review, 'src/a.ts', {}), places: places.get('src/a.ts'), hunk }), undefined);
});

void test('quiet hunks the rules left out are Chore in Changes; imports and planner cuts are not', () => {
  const places = leftOutTagPlaces([
    { filePath: 'src/a.ts', side: 'after', startLine: 4, reason: 'comments only', source: 'rules' },
    { filePath: 'src/a.ts', side: 'before', startLine: 9, reason: 'formatting', source: 'rules' },
    { filePath: 'src/a.ts', side: 'after', startLine: 20, reason: 'import only', source: 'rules' },
    { filePath: 'src/b.ts', side: 'after', startLine: 1, reason: 'not part of the main change', source: 'planner' },
  ]);
  assert.deepEqual(places.get('src/a.ts'), [
    { side: 'after', line: 4, entry: { tag: 'chore', source: 'change' } },
    { side: 'before', line: 9, entry: { tag: 'chore', source: 'change' } },
  ]);
  assert.equal(places.get('src/b.ts'), undefined);
  // A comment a tool reads (a JSDoc type) is never a quiet cut, so never Chore (lib/explanation-noise.ts ruleNoise).
  assert.equal(toolReadComment('a.js', '/** @type {string} */\nconst a = 1;\n', 1), true);
});

void test('a Changes hunk holding several sliced units: every tag filters, the riskiest group draws the chip', () => {
  // Focused sections slice one whole-file hunk into units; Changes shows the hunk once.
  const whole = entry('src/a.ts', '@@ -1,6 +1,6 @@', ' a\n-b\n+B\n c\n-d\n+D\n e\n-f\n+F\n');
  const ui = entry('src/a.ts', whole.hunkHeader, whole.content, { sliceId: 'hunk-1:ui', lineRanges: [{ start: 1, end: 2 }] });
  const fix = entry('src/a.ts', whole.hunkHeader, whole.content, { sliceId: 'hunk-1:fix', lineRanges: [{ start: 4, end: 5 }] });
  const api = entry('src/a.ts', whole.hunkHeader, whole.content, { sliceId: 'hunk-1:api', lineRanges: [{ start: 7, end: 8 }] });
  const places = slideTagPlaces(
    slide([ui, fix, api], {
      'hunk-1:ui': { tag: 'ui', source: 'explanation' },
      'hunk-1:fix': { tag: 'fix', source: 'explanation' },
      'hunk-1:api': { tag: 'api', source: 'explanation' },
    })
  ).get('src/a.ts') ?? [];
  const hunk = { oldStart: 1, newStart: 1, rows: [' ', '-', '+', ' ', '-', '+', ' ', '-', '+'].map((type) => ({ type: type as ' ' | '+' | '-' })) };
  assert.deepEqual(placesInHunk(places, hunk).map((p) => p.entry.tag), ['ui', 'fix', 'api'], 'in line order');
  const tag = viewHunkTag({ places, hunk });
  assert.equal(tag?.entry.tag, 'api', 'look closely beats main logic');
  assert.equal(tag.at, 'b6');
  assert.deepEqual(tag.tags, ['ui', 'fix', 'api']);
  assert.equal(shownByTagFilter(tag.tags, 'fix'), true, 'any unit with the tag shows the hunk');
  assert.equal(shownByTagFilter(tag.tags, 'security'), false);
  // Within one group, the first in line order.
  const mains = places.filter((p) => p.entry.tag !== 'api');
  assert.equal(viewHunkTag({ places: mains, hunk })?.entry.tag, 'ui');
});

void test('the hover names the meaning, the secondary tag and the source', () => {
  const title = hunkTagTitle({ tag: 'security', secondary: 'api', source: 'explanation' });
  assert.match(title, /^Security: /);
  assert.match(title, /API/);
  assert.match(title, /explanation/i);
  assert.match(hunkTagTitle({ tag: 'tests', source: 'file' }), /file type/i);
});

void test('the count line counts the drawn hunks by their chips, in list order, with jumps in reading order', () => {
  const security = { entry: { tag: 'security' as const }, at: 'a2' };
  const counts = lookCloselyFrom([
    { section: 1, filePath: 'src/auth.ts', run: 0, tag: security },
    { section: 1, filePath: 'src/store.ts', run: 0, tag: { entry: { tag: 'data' as const }, at: 'a5' } },
    { section: 2, filePath: 'src/ui.tsx', run: 0, tag: { entry: { tag: 'ui' as const }, at: 'a2' } },
    { section: 2, filePath: 'src/auth.ts', run: 1, tag: { entry: { tag: 'security' as const }, at: 'a21' } },
    // No place to jump to, or no tag: not counted.
    { section: 2, filePath: 'src/x.ts', run: 0, tag: { entry: { tag: 'security' as const } } },
    { section: 3, filePath: 'src/y.ts', run: 0 },
  ]);
  assert.deepEqual(
    counts.map(({ tag, count }) => [tag, count]),
    [
      ['security', 2],
      ['data', 1],
    ]
  );
  assert.deepEqual(counts[0].targets, [
    { section: 1, filePath: 'src/auth.ts', run: 0, at: 'a2' },
    { section: 2, filePath: 'src/auth.ts', run: 1, at: 'a21' },
  ]);
  assert.equal(lookCloselyText(counts), 'Look closely: 2 Security · 1 Data');
  assert.equal(lookCloselyText([]), '');
  // Each click goes to the next hunk, and round again.
  assert.equal(nextTarget(counts[0].targets, 0), counts[0].targets[0]);
  assert.equal(nextTarget(counts[0].targets, 1), counts[0].targets[1]);
  assert.equal(nextTarget(counts[0].targets, 2), counts[0].targets[0]);
  assert.equal(nextTarget<string>([], 0), undefined);
});

void test('the tab counts the hunks its code columns draw, with the chips’ tags: a file rule hides a saved tag', () => {
  const a = entry('src/auth.ts', '@@ -1,2 +1,3 @@', ' a\n+b\n c\n');
  const t = entry('tests/auth.test.ts', '@@ -1,2 +1,3 @@', ' a\n+b\n c\n');
  const review = {
    prUrl: 'https://github.com/o/r/pull/1',
    slides: [slide([a, t], { [hunkTagKey(a)]: { tag: 'security', source: 'explanation' }, [hunkTagKey(t)]: { tag: 'security', source: 'explanation' } })],
  } as unknown as ReviewGuide;
  const counts = reviewLookClosely(review, undefined, (filePath) => explanationFileRule(review, filePath, {}));
  assert.deepEqual(counts.map(({ tag, count }) => [tag, count]), [['security', 1]]);
  assert.deepEqual(counts[0].targets, [{ section: 1, filePath: 'src/auth.ts', run: 0, at: 'a2' }]);
});

void test('the Explanation reads file kinds and overrides as Changes does', () => {
  const review = { prUrl: 'https://github.com/o/r/pull/1' } as ReviewGuide;
  assert.equal(explanationFileRule(review, 'src/a.ts', {}), undefined);
  assert.deepEqual(explanationFileRule(review, 'tests/a.test.ts', {}), { tag: 'tests', source: 'file' });
  // The reader's "not a test file" for this repository and path wins, as in Changes.
  assert.equal(explanationFileRule(review, 'tests/a.test.ts', { [fileOverrideKey('o/r', 'tests/a.test.ts')]: { test: false } }), undefined);
  // A generated header Changes' inventory found, saved with the explanation.
  const saved = {
    ...review,
    fileKinds: { 'src/gen.ts': { generated: { value: true, reason: 'Generated header' }, test: { value: false, reason: 'No test-file signal' } } },
  } as ReviewGuide;
  assert.deepEqual(explanationFileRule(saved, 'src/gen.ts', {}), { tag: 'chore', source: 'file' });
  // An override saved then but removed since no longer counts.
  const overridden = {
    ...review,
    fileKinds: { 'src/b.ts': { generated: { value: true, reason: OVERRIDE_REASON }, test: { value: false, reason: 'No test-file signal' } } },
  } as ReviewGuide;
  assert.equal(explanationFileRule(overridden, 'src/b.ts', {}), undefined);
});

void test('Show only: a hunk shows with its tag; a file shows when it can hold one', () => {
  assert.equal(shownByTagFilter(undefined, undefined), true);
  assert.equal(shownByTagFilter(['api'], undefined), true);
  assert.equal(shownByTagFilter(['security'], 'security'), true);
  assert.equal(shownByTagFilter(['api'], 'security'), false);
  assert.equal(shownByTagFilter(undefined, 'security'), false);
  const places = [{ side: 'after' as const, line: 1, entry: { tag: 'security' as const, source: 'explanation' as const } }];
  assert.equal(fileShownByTagFilter(undefined, places, 'security'), true);
  assert.equal(fileShownByTagFilter(undefined, places, 'data'), false);
  assert.equal(fileShownByTagFilter({ tag: 'tests', source: 'file' }, places, 'security'), false);
  assert.equal(fileShownByTagFilter({ tag: 'tests', source: 'file' }, undefined, 'tests'), true);
  assert.equal(fileShownByTagFilter(undefined, undefined, undefined), true);
});

void test('every section’s places by file: the first section to tag a place wins', () => {
  const a = entry('src/a.ts', '@@ -1,1 +1,2 @@', ' a\n+b\n');
  const places = reviewTagPlaces([
    slide([a], { [hunkTagKey(a)]: { tag: 'api', source: 'explanation' } }),
    slide([a], { [hunkTagKey(a)]: { tag: 'fix', source: 'explanation' } }),
  ]);
  assert.deepEqual(places.get('src/a.ts'), [{ side: 'after', line: 2, entry: { tag: 'api', source: 'explanation' } }]);
});

void test('a kept section keeps its tags', () => {
  const a = entry('src/a.ts', '@@ -1,1 +1,2 @@', ' a\n+b\n');
  const tagged = slide([a], { [hunkTagKey(a)]: { tag: 'concurrency', source: 'explanation' } });
  const { kept } = keptSections([tagged], new Set(['src/a.ts']), [{ id: 'hunk-1', hunk: a }]);
  assert.deepEqual(kept[0]?.hunkTags, tagged.hunkTags);
});

void test('the writer is told the tag directives, and its tags are cleaned', async () => {
  for (const directive of [/hunkTags/, /Security/, /Config & build/, /Chore/, /only hunks in <diff_hunks>/i, /unsure, omit/i, /never tag .*test.*(config|build).*generated/i])
    assert.match(HUNK_TAGS_WRITER_DIRECTIVE, directive);
  const context = `<diff_hunks>\n--- src/auth.ts (modified) [hunk-1]\n@@ -1 +1 @@\n+x\n\n--- src/b.ts (modified) [hunk-2:abc] fn b\n+y\n</diff_hunks>\n<shown_in_other_sections>\n--- src/c.ts [hunk-3] (shown in section 1)\n</shown_in_other_sections>`;
  // The context builder lists what <diff_hunks> shows: not hunks an earlier section shows; with Focused sections, the units.
  const hunkMap = new Map([['hunk-1', {}], ['hunk-2', {}], ['hunk-3', {}]]);
  assert.deepEqual(writerShownHunkIds(['hunk-1', 'hunk-3', 'hunk-9'], hunkMap, new Map([['hunk-3', 1]])), ['hunk-1']);
  assert.deepEqual(
    writerShownHunkIds([], hunkMap, new Map(), { owned: ['hunk-1', 'hunk-2:abc', 'hunk-7:x'], unitHunk: (id) => id.split(':')[0] }),
    ['hunk-1', 'hunk-2:abc']
  );
  const calls: GenerateOptions[] = [];
  const output = await generateSlide({
    topicContext: context,
    shownHunkIds: ['hunk-1', 'hunk-2:abc'],
    providerName: 'codex',
    model: 'gpt-5.2' as never,
    generate: (options) => {
      calls.push(options);
      return Promise.resolve(
        JSON.stringify({
          narrative: 'Checks the token.',
          reviewFocus: null,
          contextSnippets: [],
          hunkTags: { 'hunk-1': 'Security', 'hunk-2:abc': 'Bogus', 'hunk-3': 'Data' },
        })
      );
    },
  });
  assert.match(calls[0].systemPrompt, /HUNK TAGS/);
  assert.match(calls[0].content, /"hunkTags"/);
  assert.deepEqual(output.hunkTags, { 'hunk-1': { tag: 'security' } });
});

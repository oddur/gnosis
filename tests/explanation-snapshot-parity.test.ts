import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DEFINITIONS_TIMEOUT_MS, SCHEMA_TIMEOUT_MS, buildExplanationSnapshot, noiseImports, sectionDiffInputs, type SnapshotNoiseInput, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import { DEFAULT_DIFF_APPEARANCE } from '../lib/review-diff';
import type { MoveMark } from '../lib/moved-symbols-core';
import type { SyntaxDefinition } from '../lib/syntax-scope';
import { noiseFilterOf } from '../lib/review-diff';
import { quietLines } from '../lib/semantic-noise';
import { validateExplanationSnapshot, type ExplanationSnapshot } from '../lib/explanation-snapshot';
import { exportedSchemaReport, snapshotSchemaReports } from '../lib/explanation-snapshot-schema';
import { outlineDefinitions } from '../lib/explanation-snapshot-code';
import { outlineListing } from '../lib/outline-listing';
import { outlineEntries, sectionSymbols } from '../lib/section-symbols';
import { TOP_LEVEL_ID } from '../lib/symbol-outline';
import { diffGaps, markElsewhere, markHidden } from '../lib/diff-gaps';
import { sectionSchemaGroups } from '../lib/schema-card-groups';
import type { MigrationReport } from '../lib/schema-diff';
import {
  LIMITS_FILE,
  MIGRATION_FILE,
  WORKER_DEFINITIONS,
  exportFixtureSymbols,
  exportParityDefinitions,
  exportParityFixtureReview,
  exportSchemaReport,
} from './fixtures/explanation-export';

/**
 * What an export precomputes beside a section's code, against the tab's own functions on the parity fixture
 * (tests/fixtures/explanation-export.ts): the file outlines and the Symbols line, the gaps over changes shown elsewhere
 * or left out (#563), and the schema view. Each is validated, and malformed data is refused.
 */

const NOW = new Date('2026-11-20T12:00:00Z');
const theme = () => 'gnosis-github-dark';

function renderers(overrides: Partial<SnapshotRenderers> = {}): SnapshotRenderers {
  return {
    mermaid: () => Promise.resolve('<svg viewBox="0 0 1 1"></svg>'),
    theme,
    diff: (file) => Promise.resolve(file.hunks.map(() => '<pre data-diff=""></pre>')),
    definitions: (file) => Promise.resolve(exportParityDefinitions(file.path)),
    schema: () => Promise.resolve(exportSchemaReport()),
    ...overrides,
  };
}

async function build(code: 'diffs' | 'none' = 'diffs', overrides: Partial<SnapshotRenderers> = {}) {
  const snapshot = await buildExplanationSnapshot(exportParityFixtureReview(), { code, gnosisVersion: '1', now: NOW, symbols: exportFixtureSymbols() }, renderers(overrides));
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(read.ok, read.ok ? '' : read.error);
  return snapshot;
}

const roundTrip = (snapshot: ExplanationSnapshot) => validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));

void test("each file's outline is the one the tab's diff lists, from the same definitions", async () => {
  const review = exportParityFixtureReview();
  const snapshot = await build();
  for (const [index, slide] of review.slides.entries()) {
    const inputs = sectionDiffInputs(review, slide, index + 1, theme);
    inputs.forEach((input, i) => {
      // The tab's listing (components/useDiffFileModel.tsx), from the file's definitions as its diff hands them on.
      const listing = outlineListing(input.gapHunks, outlineDefinitions(exportParityDefinitions(input.path), input.status));
      const file = snapshot.sections[index].files[i];
      assert.deepEqual(
        file.outline?.map((symbol) => [symbol.id, symbol.change, symbol.side, symbol.line, symbol.added, symbol.deleted]),
        listing?.symbols.map((symbol) => [symbol.id, symbol.change, symbol.first.side, symbol.first.line, symbol.added, symbol.deleted]),
        `${input.path} in section ${index + 1}`
      );
    });
  }
  // A file without a grammar has no outline, as in the tab; a parsed one names its changed functions.
  assert.equal(snapshot.sections[1].files.find((file) => file.path === MIGRATION_FILE)?.outline, undefined);
  assert.deepEqual(snapshot.sections[1].files[0].outline?.map((symbol) => symbol.crumb), ['function start', 'function pause']);
});

void test("an added file's symbols are added and a deleted file's removed, as the tab's diff hands its definitions on", () => {
  const defs = exportParityDefinitions('src/worker.ts');
  assert.deepEqual(outlineDefinitions(defs, 'added'), { after: defs?.after, before: [] });
  assert.deepEqual(outlineDefinitions(defs, 'deleted'), { after: [], before: defs?.before });
  assert.deepEqual(outlineDefinitions(undefined, 'added'), { after: undefined, before: undefined });
});

void test("the Symbols line under the prose is the tab's, from its blocks' outlines", async () => {
  const review = exportParityFixtureReview();
  const snapshot = await build();
  for (const [index, slide] of review.slides.entries()) {
    const listed = sectionDiffInputs(review, slide, index + 1, theme).flatMap((input) => {
      const listing = outlineListing(input.gapHunks, outlineDefinitions(exportParityDefinitions(input.path), input.status));
      if (!listing) return [];
      const lines = new Map(listing.lines);
      if (listing.top) lines.set(TOP_LEVEL_ID, listing.top.lines);
      return [outlineEntries({ symbols: listing.symbols, lines }, input.filePath)];
    });
    const expected = sectionSymbols(listed).map((symbol) => [symbol.name, symbol.change, symbol.goTo.side, symbol.goTo.line]);
    assert.deepEqual(
      (snapshot.sections[index].symbols ?? []).map((symbol) => [symbol.name, symbol.change, symbol.side, symbol.line]),
      expected,
      `section ${index + 1}`
    );
  }
  assert.deepEqual(snapshot.sections[1].symbols?.map((symbol) => [symbol.name, symbol.path]), [
    ['start', 'src/worker.ts'],
    ['pause', 'src/worker.ts'],
  ]);
});

void test('gaps say where the changes a section leaves out went, as the tab marks them (#563)', async () => {
  const review = exportParityFixtureReview();
  const snapshot = await build();
  // The tab's marks on section 2's worker block (components/useDiffFileModel.tsx).
  const [worker] = sectionDiffInputs(review, review.slides[1], 2, theme);
  const marked = markHidden(markElsewhere(diffGaps(worker.gapHunks, undefined, { partial: true }) ?? [], worker.elsewhere), worker.gapHunks, worker.hidden);
  const app = marked.filter((gap) => gap.hiddenIn?.length).map((gap) => [gap.index, gap.hiddenIn?.map((target) => target.kind)]);
  const file = snapshot.sections[1].files[0];
  const exported = [
    ...file.hunks.flatMap((hunk, i) => (hunk.gap?.hiddenIn ? [[i, hunk.gap.hiddenIn.map((target) => target.kind)]] : [])),
    ...(file.trailingGap?.hiddenIn ? [[file.hunks.length, file.trailingGap.hiddenIn.map((target) => target.kind)]] : []),
  ];
  assert.deepEqual(exported, app);
  // Section 2: the constant between `start` and `pause` is in no section; `stop`, after them, is in section 3.
  assert.deepEqual(file.hunks[1].gap, { hiddenIn: [{ kind: 'outside', lines: 1, side: 'after', start: 4, end: 4 }] });
  assert.deepEqual(file.trailingGap, { hiddenIn: [{ kind: 'section', section: 3, names: ['fn stop'], line: 9 }] });
  // Section 3: both of section 2's slices, named once, then the code left out.
  assert.deepEqual(snapshot.sections[2].files[1].hunks[0].gap, {
    hiddenIn: [
      { kind: 'section', section: 2, names: ['fn start', 'fn pause'], line: 2 },
      { kind: 'outside', lines: 1, side: 'after', start: 4, end: 4 },
    ],
  });
});

void test("a gap over another section's constants that heads a hunk carries that hunk's tag, lines and counts, and names the constants", async () => {
  const snapshot = await build();
  const limits = snapshot.sections[2].files.find((file) => file.path === LIMITS_FILE);
  assert.ok(limits);
  assert.deepEqual(
    limits.hunks.map((hunk) => [hunk.newStart, hunk.added, hunk.tag?.tag, hunk.tag?.at]),
    [
      [1, 2, 'chore', 'a1'],
      [6, 3, 'security', 'a6'],
    ]
  );
  // The gap hides section 2's constants by name; the tag, lines and counts are the struct's below it.
  assert.deepEqual(limits.hunks[1].gap, { hiddenIn: [{ kind: 'section', section: 2, names: ['const LIMIT_CODE', 'const LIMIT_TEXT'], line: 3 }] });
  const consts = snapshot.sections[1].files.find((file) => file.path === LIMITS_FILE);
  assert.deepEqual(consts?.hunks.map((hunk) => [hunk.newStart, hunk.added, hunk.tag?.tag]), [[3, 3, 'api']]);
});

void test('a gap names a section by its number in the export; a change a draft section shows stays hidden, unnamed', async () => {
  const review = exportParityFixtureReview();
  review.slides[2].draftStatus = 'writing' as never;
  const snapshot = await buildExplanationSnapshot(review, { code: 'diffs', gnosisVersion: '1', now: NOW }, renderers());
  assert.ok(roundTrip(snapshot).ok);
  assert.equal(snapshot.sections.length, 2);
  // Section 3 is a draft: nothing to point to, but the change is still marked hidden, never shown as nothing.
  assert.deepEqual(snapshot.sections[1].files[0].trailingGap, { unnamed: true });
  assert.deepEqual(snapshot.sections[1].files[0].hunks[1].gap, { hiddenIn: [{ kind: 'outside', lines: 1, side: 'after', start: 4, end: 4 }] });
});

void test('the schema view is the reports the tab shows for the section, code-derived and verified only', async () => {
  const review = exportParityFixtureReview();
  const asked: string[][] = [];
  const snapshot = await build('diffs', {
    schema: (request) => {
      asked.push(request.files.map((file) => file.path));
      return Promise.resolve(exportSchemaReport());
    },
  });
  // The tab's request (lib/schema-card-groups.ts), and only the section that has the migration.
  assert.deepEqual(asked, sectionSchemaGroups(review, review.slides[1].affectedFiles, review.prUrl).map((group) => group.request.files.map((file) => file.path)));
  assert.deepEqual(snapshot.sections.map((section) => section.schema?.map((report) => report.path)), [undefined, [MIGRATION_FILE], undefined]);
  assert.deepEqual(snapshot.sections[1].schema?.[0], exportSchemaReport().files[0]);

  // From the model path: what code verified, with its note, and never a model's engine note or a pending read.
  const model: MigrationReport = {
    ...exportSchemaReport().files[0],
    reader: 'model',
    risks: [...exportSchemaReport().files[0].risks, { rule: 'engine-note', severity: 'note', message: 'A guess.', line: 1, source: 'engine' }],
    unverified: [{ line: 7, reason: 'cites no line' }],
  };
  const kept = exportedSchemaReport(model);
  assert.deepEqual(kept?.risks.map((risk) => risk.rule), ['add-column-not-null']);
  assert.deepEqual(kept.unverified, [{ line: 7, reason: 'cites no line' }]);
  assert.equal(exportedSchemaReport({ ...model, retryable: true }), undefined);
  assert.equal(exportedSchemaReport({ ...model, tables: [], risks: [], summary: [], edges: [], context: [], unverified: undefined }), undefined, 'nothing to show');
  assert.equal(exportedSchemaReport({ ...model, unsupported: 'Not Postgres.', needsModel: true })?.needsModel, undefined);
  // A report of a file the section does not show, or a failed read, is left out.
  assert.deepEqual(snapshotSchemaReports([exportSchemaReport(), undefined], [[{ reportPath: 'db/other.sql' }], [{ reportPath: MIGRATION_FILE }]]), []);
  const failed = await build('diffs', { schema: () => Promise.reject(new Error('offline')) });
  assert.equal(failed.sections[1].schema, undefined);
});

void test('"No code" leaves out outlines, symbols, gaps and the schema cards', async () => {
  const snapshot = await build('none');
  const json = JSON.stringify(snapshot);
  for (const key of ['"outline"', '"symbols"', '"gap"', '"trailingGap"', '"schema"']) assert.ok(!json.includes(key), key);
  // And the validator refuses them there.
  const withCode = await build();
  const forged = structuredClone(snapshot);
  forged.sections[1].schema = withCode.sections[1].schema;
  assert.equal(roundTrip(forged).ok, false, 'schema without code');
  const symbols = structuredClone(snapshot);
  symbols.sections[1].symbols = withCode.sections[1].symbols;
  assert.equal(roundTrip(symbols).ok, false, 'symbols without code');
});

void test('the validator rejects malformed outlines, symbols, gaps and schema reports', async () => {
  const snapshot = await build();
  const outline = (s: ExplanationSnapshot) => s.sections[1].files[0].outline?.[0] as NonNullable<ExplanationSnapshot['sections'][number]['files'][number]['outline']>[number];
  const report = (s: ExplanationSnapshot) => (s.sections[1].schema as MigrationReport[])[0];
  const broken: [string, (s: ExplanationSnapshot) => void][] = [
    ['outline kind', (s) => (outline(s).kind = 'script')],
    ['outline change', (s) => ((outline(s) as { change: string }).change = 'moved')],
    ['outline line', (s) => (outline(s).line = 0)],
    ['outline id', (s) => (outline(s).id = 'x'.repeat(5000))],
    ['symbol side', (s) => (((s.sections[1].symbols ?? [])[0] as { side: string }).side = 'both')],
    ['gap section', (s) => (s.sections[1].files[0].trailingGap = { hiddenIn: [{ kind: 'section', section: 9, names: [] }] })],
    ['gap kind', (s) => (s.sections[1].files[0].trailingGap = { hiddenIn: [{ kind: 'changes' } as never] })],
    ['empty gap', (s) => (s.sections[1].files[0].trailingGap = {})],
    ['outside lines', (s) => (s.sections[1].files[0].hunks[1].gap = { hiddenIn: [{ kind: 'outside', lines: 1, side: 'after', start: 5, end: 4 }] })],
    ['engine note', (s) => report(s).risks.push({ rule: 'engine-note', severity: 'note', message: 'x', line: 1, source: 'engine' })],
    ['pending read', (s) => (report(s).retryable = true)],
    ['table change', (s) => ((report(s).tables[0] as { change: string }).change = 'exploded')],
    ['risk line', (s) => (report(s).risks[0].line = 0)],
    ['empty report', (s) => Object.assign(report(s), { summary: [], risks: [], tables: [] })],
    ['too many reports', (s) => (s.sections[1].schema = Array.from({ length: 51 }, () => report(s)))],
  ];
  for (const [name, mutate] of broken) {
    const copy = structuredClone(snapshot);
    mutate(copy);
    assert.equal(roundTrip(copy).ok, false, name);
  }
  // Unknown fields are dropped.
  const extra = structuredClone(snapshot) as unknown as { sections: { schema: Record<string, unknown>[] }[] };
  extra.sections[1].schema[0].secret = 'x';
  const read = roundTrip(extra as unknown as ExplanationSnapshot);
  assert.ok(read.ok && !('secret' in (read.snapshot.sections[1].schema?.[0] ?? {})));
});

/** Runs `build` under fake timers, advancing them by `step` until it settles: a read that never answers times out. */
async function settled<T>(t: TestContext, step: number, build: () => Promise<T>): Promise<T> {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = { done: false };
  const result = build().finally(() => (state.done = true));
  const finished = () => state.done;
  for (let round = 0; round < 200 && !finished(); round++) {
    for (let k = 0; k < 100 && !finished(); k++) await Promise.resolve();
    if (!finished()) t.mock.timers.tick(step);
  }
  assert.ok(finished(), 'the export settles');
  return result;
}

void test('a schema read that never answers leaves its card out and the export goes on; a shared migration is read once', async (t) => {
  const stalled = await settled(t, SCHEMA_TIMEOUT_MS, () => build('diffs', { schema: () => new Promise(() => {}) }));
  assert.equal(stalled.sections[1].schema, undefined);
  assert.ok(stalled.sections[1].files.some((file) => file.path === MIGRATION_FILE), 'the code is still there');
  // Sections 2 and 3 both show the migration: one request, one read.
  t.mock.timers.reset();
  const review = exportParityFixtureReview();
  review.slides[2].diffHunks = [...review.slides[2].diffHunks, ...review.slides[1].diffHunks.filter((hunk) => hunk.filePath.endsWith(MIGRATION_FILE))];
  review.slides[2].affectedFiles = [...review.slides[2].affectedFiles, ...review.slides[1].affectedFiles.filter((path) => path.endsWith(MIGRATION_FILE))];
  let reads = 0;
  const snapshot = await buildExplanationSnapshot(review, { code: 'diffs', gnosisVersion: '1', now: NOW }, renderers({ schema: () => (reads++, Promise.resolve(exportSchemaReport())) }));
  assert.equal(reads, 1);
  assert.deepEqual(snapshot.sections.map((section) => section.schema?.length), [undefined, 1, 1]);
});

void test("a slow old side never costs the new side's definitions", async (t) => {
  const snapshot = await settled(t, DEFINITIONS_TIMEOUT_MS, () =>
    build('diffs', { definitions: (file) => (file.before ? new Promise(() => {}) : Promise.resolve({ after: WORKER_DEFINITIONS.after })) })
  );
  // The worker's outline and breadcrumbs come from its new side, as without the old one.
  assert.deepEqual(snapshot.sections[1].files[0].outline?.map((symbol) => symbol.crumb), ['function start', 'function pause']);
  assert.ok(snapshot.sections[1].files[0].hunks[0].scope);
});

void test("the outline takes the file's moves and quiet changes, and the tab's gate, as the tab's diff does", async () => {
  const review = exportParityFixtureReview();
  const [, , third] = review.slides;
  const block = sectionDiffInputs(review, third, 3, theme)[1];
  // `stop` was `stopAll` before: removed there, unless the move store says it moved.
  const before: SyntaxDefinition[] = [...WORKER_DEFINITIONS.before.slice(0, 2), { ...WORKER_DEFINITIONS.before[2], name: 'stopAll', crumb: 'function stopAll' }];
  const definitions = { after: WORKER_DEFINITIONS.after, before };
  const mark: MoveMark = {
    side: 'before',
    kind: 'function',
    name: 'stopAll',
    label: 'stopAll()',
    start: 7,
    end: 9,
    signatureEnd: 7,
    other: { path: 'src/worker.ts', name: 'stop', start: 8, end: 10 } as MoveMark['other'],
    sameFile: true,
    exact: false,
    renamed: true,
    similarity: 0.9,
    commentsChanged: false,
  };
  const outline = async (overrides: Partial<SnapshotRenderers>) =>
    (await build('diffs', { definitions: (file) => Promise.resolve(file.path.endsWith('worker.ts') ? definitions : exportParityDefinitions(file.path)), ...overrides })).sections[2].files[1].outline?.map((symbol) => symbol.id);
  const expected = (marks?: MoveMark[]) => outlineListing(block.gapHunks, definitions, { marks })?.symbols.map((symbol) => symbol.id);
  assert.deepEqual(await outline({}), expected());
  assert.deepEqual(await outline({ moves: () => [mark] }), expected([mark]));
  assert.notDeepEqual(expected([mark]), expected(), 'the move leaves the old copy out');

  // Quiet changes the appearance hides (whitespace, by default) leave their symbol out, as the tab's outline does.
  const afterText = ['export function start() {', '  return begin();', '}', 'export const LIMIT = 4;', 'export function pause() {', '  await wait();', '}', 'export function stop() {', '  halt(true);', '}', ''].join('\n');
  const quiet = await build('diffs', {
    definitions: (file) => Promise.resolve(file.path.endsWith('worker.ts') ? { ...WORKER_DEFINITIONS, afterText } : exportParityDefinitions(file.path)),
    noise: () => Promise.resolve([{ oldStart: 5, oldCount: 1, newStart: 6, newCount: 1, kind: 'whitespace' as const }]),
  });
  const [second] = [review.slides[1]];
  const worker = sectionDiffInputs(review, second, 2, theme)[0];
  const lines = quietLines([{ oldStart: 5, oldCount: 1, newStart: 6, newCount: 1, kind: 'whitespace' }], noiseFilterOf(undefined));
  assert.deepEqual(
    quiet.sections[1].files[0].outline?.map((symbol) => symbol.id),
    outlineListing(worker.gapHunks, WORKER_DEFINITIONS, { quietLines: lines })?.symbols.map((symbol) => symbol.id)
  );
  assert.deepEqual(quiet.sections[1].files[0].outline?.map((symbol) => symbol.crumb), ['function start']);

  // The tab's gate: a language Settings turns off, or a generated file, has no outline and adds no symbols.
  const off = await build('diffs', { structure: (path) => !path.endsWith('worker.ts') });
  assert.equal(off.sections[1].files[0].outline, undefined);
  assert.equal(off.sections[1].symbols, undefined);
  const generated = JSON.parse(JSON.stringify(exportParityFixtureReview()).replaceAll('src/worker.ts', 'src/worker.generated.ts')) as typeof review;
  const snapshot = await buildExplanationSnapshot(generated, { code: 'diffs', gnosisVersion: '1', now: NOW }, renderers({ definitions: () => Promise.resolve(WORKER_DEFINITIONS) }));
  assert.equal(snapshot.sections[1].files[0].path, 'src/worker.generated.ts');
  assert.equal(snapshot.sections[1].files[0].outline, undefined);
});

/** The worker's new side, as the fixture's hunk shows it. */
const WORKER_AFTER = ['export function start() {', '  return begin();', '}', 'export const LIMIT = 4;', 'export function pause() {', '  await wait();', '}', 'export function stop() {', '  halt(true);', '}', ''].join('\n');

void test('a renamed file whose only change is whitespace has its quiet changes compared, as the tab compares them', async () => {
  const review = exportParityFixtureReview();
  const worker = review.changedFiles?.find((file) => file.filename.endsWith('src/worker.ts'));
  assert.ok(worker);
  Object.assign(worker, { status: 'renamed', previousFilename: worker.filename.replace('worker.ts', 'old-worker.ts') });
  const asked: SnapshotNoiseInput[] = [];
  const snapshot = await buildExplanationSnapshot(
    review,
    { code: 'diffs', gnosisVersion: '1', now: NOW },
    renderers({
      definitions: (file) => Promise.resolve(file.path.endsWith('worker.ts') ? { ...WORKER_DEFINITIONS, afterText: WORKER_AFTER } : exportParityDefinitions(file.path)),
      // Every change of the worker in section 2 is whitespace.
      noise: (file) => {
        asked.push(file);
        return Promise.resolve([
          { oldStart: 2, oldCount: 1, newStart: 2, newCount: 1, kind: 'whitespace' as const },
          { oldStart: 5, oldCount: 1, newStart: 6, newCount: 1, kind: 'whitespace' as const },
        ]);
      },
    })
  );
  assert.equal(snapshot.sections[1].files[0].status, 'renamed');
  assert.deepEqual(asked[0]?.status, 'renamed', 'compared, though not modified');
  assert.deepEqual(snapshot.sections[1].files[0].outline, [], 'its whitespace is quiet: no symbol');
  assert.equal(snapshot.sections[1].symbols, undefined);
  // A whole added or deleted side is never compared, as in the tab: the added test file is not asked for.
  assert.ok(!asked.some((file) => file.path.endsWith('command-queue.test.ts')));
});

void test('an import-only change gets no outline entry while imports are hidden, compared with the patch and old text', async () => {
  const review = exportParityFixtureReview();
  const prefix = review.changedFiles?.[0].filename.replace('src/command-queue.ts', '') ?? '';
  const path = `${prefix}src/imports.ts`;
  review.changedFiles = [...(review.changedFiles ?? []), { filename: path, status: 'modified', additions: 1, deletions: 1 }];
  review.slides[0].diffHunks = [
    ...review.slides[0].diffHunks,
    { filePath: path, hunkHeader: '@@ -1,2 +1,2 @@', content: ['-import { a } from "./a";', '+import { a, b } from "./a";', ' export function use() {}'].join('\n'), language: 'typescript', renderedHtml: '' },
  ];
  review.slides[0].affectedFiles = [...review.slides[0].affectedFiles, path];
  const beforeText = 'import { a } from "./a";\nexport function use() {}\n';
  const definitions = { after: [{ kind: 'function' as const, name: 'use', label: 'use()', crumb: 'function use', crumbKeyword: 'function', start: 2, end: 2, signatureEnd: 2 }] };
  const asked: SnapshotNoiseInput[] = [];
  const outline = async (hideImports: boolean) => {
    const snapshot = await buildExplanationSnapshot(
      review,
      { code: 'diffs', gnosisVersion: '1', now: NOW, appearance: { ...DEFAULT_DIFF_APPEARANCE, hideImports } },
      renderers({
        definitions: (file) =>
          Promise.resolve(file.path === 'src/imports.ts' ? { ...definitions, afterText: 'import { a, b } from "./a";\nexport function use() {}\n', beforeText } : exportParityDefinitions(file.path)),
        noise: (file) => {
          asked.push(file);
          return Promise.resolve(file.path === 'src/imports.ts' ? [{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, kind: 'imports' as const }] : []);
        },
      })
    );
    return snapshot.sections[0].files.find((file) => file.path === 'src/imports.ts')?.outline?.map((symbol) => symbol.id);
  };
  assert.deepEqual(await outline(false), [TOP_LEVEL_ID], 'shown, the import change is the top level');
  assert.deepEqual(await outline(true), [], 'hidden, it is quiet');
  // The tab's input (components/useDiffFileModel.tsx `importsRequest`): the shown hunks' patch and the old text.
  const input = asked.find((file) => file.path === 'src/imports.ts');
  assert.ok(input);
  assert.equal(input.beforeText, beforeText);
  assert.deepEqual(noiseImports(input), { path: 'src/imports.ts', patch: [{ oldStart: 1, newStart: 1, rows: [{ type: '-', text: 'import { a } from "./a";' }, { type: '+', text: 'import { a, b } from "./a";' }, { type: ' ', text: 'export function use() {}' }] }], before: beforeText });
});

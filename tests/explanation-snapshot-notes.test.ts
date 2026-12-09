import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExplanationSnapshot, createLimit, sectionDiffInputs, sectionLineNotes, splitDiffHtml, type SnapshotDiffInput, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import { isPlainDiffHtml, noteSlot, symbolChanges, validateExplanationSnapshot, type ExplanationSnapshot, type SnapshotNote } from '../lib/explanation-snapshot';
import { snapshotNotes } from '../lib/explanation-snapshot-code';
import { snapshotScopes } from '../lib/explanation-snapshot-symbols';
import { symbolNoteLines, type SymbolNote } from '../lib/symbol-notes';
import type { GapHunk, GapPart } from '../lib/diff-gaps';
import type { SyntaxDefinition } from '../lib/syntax-scope';
import { exportFixtureSymbols, exportParityDefinitions, exportParityFixtureReview, WORKER_LINE_NOTE } from './fixtures/explanation-export';

/**
 * Inline explanations and code navigation in an export (lib/explanation-snapshot.ts): each hunk's symbol and line notes,
 * placed as the tab's diff places them, with the annotation slots the reader fills; the ids the peek lists a symbol's
 * changes by; a deleted file's breadcrumbs; and the validator's rules for all of it, with older files still read.
 */

const NOW = new Date('2026-11-20T12:00:00Z');

/** Pierre in small: each row a line, and an annotation slot under each row the input annotates, as Pierre draws one. */
function renderers(asked: SnapshotDiffInput[] = []): SnapshotRenderers {
  return {
    mermaid: () => Promise.resolve('<svg viewBox="0 0 1 1"></svg>'),
    theme: () => 'gnosis-github-dark',
    diff: (file) => {
      asked.push(file);
      return Promise.resolve(
        file.hunks.map((hunk, i) => {
          const rows: string[] = [];
          let oldLine = hunk.oldStart,
            newLine = hunk.newStart;
          for (const row of hunk.rows) {
            const side = row.type === '-' ? 'before' : 'after';
            const line = side === 'before' ? oldLine : newLine;
            rows.push(`<div data-line="${line}">${row.text.replace(/</g, '&lt;')}</div>`);
            const slots = (file.annotations?.[i] ?? []).filter(
              (at) => (at.side === 'after' && row.type !== '-' && at.line === newLine) || (at.side === 'before' && row.type !== '+' && at.line === oldLine)
            );
            for (const at of slots) rows.push(`<div data-line-annotation="0,0"><div data-annotation-content=""><slot name="${noteSlot(at)}"></slot></div></div>`);
            if (row.type !== '+') oldLine++;
            if (row.type !== '-') newLine++;
          }
          return `<pre data-diff=""><code>${rows.join('')}</code></pre>`;
        })
      );
    },
    definitions: (file) => Promise.resolve(exportParityDefinitions(file.path)),
  };
}

async function build() {
  const asked: SnapshotDiffInput[] = [];
  const snapshot = await buildExplanationSnapshot(exportParityFixtureReview(), { code: 'diffs', gnosisVersion: '1', now: NOW, symbols: exportFixtureSymbols() }, renderers(asked));
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(read.ok, read.ok ? '' : read.error);
  return { snapshot: read.snapshot, asked };
}

const workerOf = (snapshot: ExplanationSnapshot, section: number) => snapshot.sections[section - 1].files.find((file) => file.path === 'src/worker.ts');

void test("each hunk carries the notes the tab's diff shows on it, placed as the tab places them", async () => {
  const { snapshot, asked } = await build();
  const review = exportParityFixtureReview();
  const worker = workerOf(snapshot, 2);
  assert.ok(worker);
  const notes = worker.hunks.flatMap((hunk) => hunk.notes ?? []);
  // The tab's own placement over the same shown hunks.
  const input = sectionDiffInputs(review, review.slides[1], 2, () => 'gnosis-github-dark').find((one) => one.path === 'src/worker.ts');
  assert.ok(input);
  const parts: GapPart[] = input.gapHunks.map((hunk, index) => ({ kind: 'hunk', key: String(index), hunk }));
  const placed = symbolNoteLines(parts, (review.symbolNotes ?? []));
  assert.deepEqual(
    notes.flatMap((note) => (note.kind === 'symbol' ? [[note.name, note.at]] : [])),
    [...placed].map(([note, at]) => [note.name, 'hunk' in at ? 'lead' : { side: at.side, line: at.line }])
  );
  // The note on a symbol no section changes is never shown.
  assert.ok(!JSON.stringify(snapshot).includes('Never placed.'));
  // The older explanation's line note, checked against its line's code as the tab checks it, under its line.
  assert.equal(sectionLineNotes(review, review.slides[1]).length, 1);
  const line = notes.flatMap((note) => (note.kind === 'line' ? [{ text: note.text, at: note.at }] : []));
  assert.deepEqual(line, [{ text: WORKER_LINE_NOTE, at: { side: 'after', line: 2 } }]);
  // Its row is annotated in the rendered hunk, and the slot kept as a plain mark the reader turns back into a slot.
  const block = asked.find((file) => file.path === 'src/worker.ts' && file.annotations);
  assert.deepEqual(block?.annotations?.flatMap((rows) => rows ?? []), [{ side: 'after', line: 2 }]);
  const html = worker.hunks.find((hunk) => hunk.notes?.some((note) => note.kind === 'line'))?.html ?? '';
  assert.match(html, /<span data-annotation-slot="annotation-additions-2"><\/span>/);
  assert.ok(isPlainDiffHtml(html));
  // A code span that names a changed symbol links where the tab's link goes: the section that shows it.
  const start = notes.find((note) => note.kind === 'symbol' && note.name === 'start');
  assert.deepEqual(start?.links, [{ code: 'dispatch', target: '#s=1&line=R1&path=src%2Fcommand-queue.ts', name: 'dispatch', path: 'src/command-queue.ts', kind: 'function' }]);
});

void test('"No code" has no notes, and a file without notes renders without annotations', async () => {
  const none = await buildExplanationSnapshot(exportParityFixtureReview(), { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  const json = JSON.stringify(none);
  assert.ok(!json.includes('"notes"') && !json.includes(WORKER_LINE_NOTE) && !json.includes('Starts the worker'));
  const { asked } = await build();
  assert.ok(asked.filter((file) => file.path !== 'src/worker.ts').every((file) => !file.annotations));
});

void test('a symbol note goes under the row before its symbol when the hunk shows that row, and a line note under its line', () => {
  const hunk: GapHunk = {
    oldStart: 10,
    newStart: 10,
    noEofOld: false,
    noEofNew: false,
    rows: [
      { type: ' ', text: 'const LIMIT = 4;' },
      { type: '+', text: 'function grow() {' },
      { type: '+', text: '  return LIMIT * 2;' },
      { type: '+', text: '}' },
      { type: '-', text: 'old();' },
    ],
  };
  const note: SymbolNote = { key: 'k', filePath: 'a.ts', kind: 'function', name: 'grow', change: 'added', side: 'after', start: 11, end: 13, does: 'Doubles `LIMIT`.' };
  const { notes, annotations } = snapshotNotes([hunk], { symbols: [note], lines: [{ side: 'LEFT', line: 11, text: 'Was the old call.' }] }, (text) =>
    text.includes('`LIMIT`') ? [{ code: 'LIMIT', target: '#s=1&line=R10&path=a.ts', name: 'LIMIT', path: 'a.ts' }] : []
  );
  assert.deepEqual(
    notes[0]?.map((one) => [one.kind, one.at]),
    [
      ['line', { side: 'before', line: 11 }],
      ['symbol', { side: 'after', line: 10 }],
    ]
  );
  assert.equal(notes[0]?.[1].links?.[0].code, 'LIMIT');
  assert.deepEqual(annotations[0], [
    { side: 'before', line: 11 },
    { side: 'after', line: 10 },
  ]);
  // A line note on a line no hunk shows has no place.
  assert.deepEqual(snapshotNotes([hunk], { symbols: [], lines: [{ side: 'RIGHT', line: 99, text: 'Gone.' }] }).notes, [undefined]);
});

void test("Pierre's annotation slot becomes a plain mark; anything else in a slot is not kept", () => {
  const styles = new Set<string>();
  assert.equal(
    splitDiffHtml('<pre><div data-line-annotation="0,1"><div data-annotation-content=""><slot name="annotation-deletions-7"></slot></div></div></pre>', styles),
    '<pre><div data-line-annotation="0,1"><div data-annotation-content=""><span data-annotation-slot="annotation-deletions-7"></span></div></div></pre>'
  );
  // A slot of another name is left as a slot, and the validator refuses it.
  assert.equal(isPlainDiffHtml(splitDiffHtml('<pre><slot name="x"></slot></pre>', styles)), false);
});

void test('the validator reads notes and symbol ids, rejects malformed ones, and still reads a file without them', async () => {
  const { snapshot } = await build();
  const clone = () => structuredClone(snapshot);
  const hunkWithNotes = (value: ExplanationSnapshot) => {
    const found = value.sections.flatMap((section) => section.files.flatMap((file) => file.hunks)).find((hunk) => hunk.notes?.length);
    assert.ok(found?.notes);
    return found as typeof found & { notes: SnapshotNote[] };
  };
  const rejects = (change: (value: ExplanationSnapshot) => void, message: RegExp) => {
    const value = clone();
    change(value);
    const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(value)));
    if (read.ok) assert.fail('the validator accepts it');
    else assert.match(read.error, message);
  };
  rejects((value) => (hunkWithNotes(value).notes[0] = { ...hunkWithNotes(value).notes[0], kind: 'script' } as unknown as SnapshotNote), /note kind is unknown/);
  rejects((value) => (hunkWithNotes(value).notes[0] = { kind: 'line', text: 'x', at: 'lead' }), /a line note has no line/);
  rejects((value) => (hunkWithNotes(value).notes[0] = { kind: 'line', text: 'x', at: { side: 'after', line: 0 } }), /note line is out of range/);
  rejects(
    (value) => (hunkWithNotes(value).notes[0] = { kind: 'line', text: 'x', at: { side: 'after', line: 2 }, links: [{ code: 'a', target: 'https://example.com/a', name: 'a', path: 'a' }] }),
    /symbol target is not in this export/
  );
  rejects((value) => (hunkWithNotes(value).notes = Array.from({ length: 51 }, () => ({ kind: 'line', text: 'x', at: { side: 'after', line: 2 } }))), /too many/);
  // A note link's kind, for its glyph: kept when the reader knows it, dropped (not a failure) when it does not.
  const kinds = (kind: unknown) => {
    const value = clone();
    const link = value.sections.flatMap((section) => section.files.flatMap((file) => file.hunks)).flatMap((hunk) => hunk.notes ?? []).flatMap((note) => note.links ?? [])[0] as { kind?: unknown } | undefined;
    assert.ok(link, 'a note link');
    link.kind = kind;
    const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(value)));
    assert.ok(read.ok);
    return read.snapshot.sections.flatMap((section) => section.files.flatMap((file) => file.hunks)).flatMap((hunk) => hunk.notes ?? []).flatMap((note) => note.links ?? [])[0];
  };
  assert.equal(kinds('struct').kind, 'struct');
  for (const kind of ['constant', 7, 'toString']) assert.ok(!('kind' in kinds(kind)), JSON.stringify(kind));
  // Without notes and symbol ids, as a file exported before them: read as it is.
  const older = clone();
  for (const section of older.sections)
    for (const file of section.files)
      for (const hunk of file.hunks) {
        delete hunk.notes;
        for (const symbol of hunk.symbols ?? []) delete symbol.id;
      }
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(older)));
  assert.ok(read.ok);
  assert.equal(read.snapshot.version, 1);
});

void test("a peek lists the sections whose outline changes the symbol, by its id; without one, none", async () => {
  const { snapshot } = await build();
  // ⌘-click names carry the id of the symbol they go to.
  const test = snapshot.sections[2].files.find((file) => file.path.endsWith('command-queue.test.ts'));
  const dispatch = test?.hunks[0].symbols?.find((symbol) => symbol.target.startsWith('#s=1&'));
  const id = dispatch?.id;
  assert.equal(id, 'function:dispatch');
  assert.deepEqual(symbolChanges(snapshot.sections, 'src/command-queue.ts', id), [{ section: 1, path: 'src/command-queue.ts', side: 'before', line: 2 }]);
  assert.deepEqual(symbolChanges(snapshot.sections, 'src/command-queue.ts', undefined), []);
  assert.deepEqual(symbolChanges(snapshot.sections, 'src/other.ts', id), []);
});

void test("a deleted or added file is read as the tab reads it once parsed: its whole-file hunk is at the file's top level", () => {
  const definition = (name: string, start: number, end: number): SyntaxDefinition => ({ kind: 'function', name, label: name, crumb: `fn ${name}`, crumbKeyword: 'fn', start, end, signatureEnd: start });
  const deleted: GapHunk = { oldStart: 1, newStart: 0, noEofOld: false, noEofNew: false, rows: ['fn gone() {', '  1', '}'].map((text) => ({ type: '-' as const, text })) };
  const patch = '@@ -1,3 +0,0 @@\n-fn gone() {\n-  1\n-}';
  // A deleted file has no new side: the tab takes its old definitions (components/useDiffFileModel.tsx), and a hunk
  // that removes every one of them is at the file's top level. Without the status, as exports read it before: nothing.
  assert.deepEqual(snapshotScopes([deleted], patch, { before: [definition('gone', 1, 3)] }, 'deleted'), [{ topLevel: true }]);
  assert.deepEqual(snapshotScopes([deleted], patch, { before: [definition('gone', 1, 3)] }), [undefined]);
  const added: GapHunk = { oldStart: 0, newStart: 1, noEofOld: false, noEofNew: false, rows: ['fn made() {', '}'].map((text) => ({ type: '+' as const, text })) };
  assert.deepEqual(snapshotScopes([added], '@@ -0,0 +1,2 @@\n+fn made() {\n+}', { after: [definition('made', 1, 2)] }, 'added'), [{ topLevel: true }]);
});

void test("an export's definition reads run a few at a time, in the order asked", async () => {
  const limit = createLimit(2);
  const started: number[] = [];
  const finish = new Map<number, () => void>();
  const work = (n: number) =>
    limit(
      () =>
        new Promise<number>((resolve) => {
          started.push(n);
          finish.set(n, () => resolve(n));
        })
    );
  const all = Promise.all([1, 2, 3, 4].map(work));
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(started, [1, 2], 'two at once');
  finish.get(1)?.();
  for (let i = 0; i < 4 && started.length < 3; i++) await Promise.resolve();
  assert.deepEqual(started, [1, 2, 3], 'the next starts when one ends');
  for (const n of [2, 3]) finish.get(n)?.();
  for (let i = 0; i < 8 && started.length < 4; i++) await Promise.resolve();
  finish.get(4)?.();
  assert.deepEqual(await all, [1, 2, 3, 4]);
  // A failure frees its place.
  await assert.rejects(limit(() => Promise.reject(new Error('x'))));
  assert.equal(await limit(() => Promise.resolve(6)), 6);
});

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, test } from 'node:test';
import { structuredPatch } from 'diff';
import type { GapPart } from '../lib/diff-gaps';
import type { GenerateOptions } from '../lib/provider';
import { claudeProvider } from '../lib/providers/claude';
import { codexProvider } from '../lib/providers/codex';
import { setBinaryOverride } from '../lib/providers/shared';
import {
  fileSymbolCandidates,
  parseSymbolNotes,
  placedSymbolNotes,
  reuseSymbolNotes,
  shownSymbolNotes,
  SYMBOL_NOTES_SCHEMA,
  symbolCandidates,
  symbolNoteBatches,
  symbolNoteLines,
  symbolNotesPrompt,
  type SymbolCandidate,
  type SymbolNote,
  type SymbolNoteFile,
} from '../lib/symbol-notes';
import { generateSymbolNotes } from '../lib/symbol-notes-generate';
import type { DefinitionKind, SyntaxDefinition } from '../lib/syntax-scope';

setBinaryOverride('claude', path.resolve('tests/fixtures/claude.mjs'));
setBinaryOverride('codex', path.resolve('tests/fixtures/codex.mjs'));
after(() => {
  setBinaryOverride('claude', '');
  setBinaryOverride('codex', '');
});

const def = (kind: DefinitionKind, name: string, start: number, end: number): SyntaxDefinition => ({
  kind,
  name,
  label: name,
  crumb: name,
  start,
  end,
  signatureEnd: start,
});
/** A file's hunks as the explanation reads them: a header and its +, - and context rows. */
const hunksOf = (before: string, afterText: string) =>
  structuredPatch('a', 'b', before, afterText, '', '', { context: 3 }).hunks.map((hunk) => ({
    hunkHeader: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    content: hunk.lines.join('\n'),
  }));

const BEFORE = `import { a } from './a';

export class Store {
  items: string[] = [];

  save(item: string) {
    this.items.push(item);
    return this.items.length;
  }

  load() {
    return this.items;
  }
}

function oldHelper(x: number) {
  const y = x * 2;
  return y + 1;
}
`;
const AFTER = `import { a } from './a';
import { b } from './b';

export class Store {
  items: string[] = [];

  save(item: string) {
    if (!item) return 0;
    this.items.push(item);
    return this.items.length;
  }

  load() {
    return this.items;
  }
}

export function newHelper(x: number) {
  const y = x * 3;
  return y - 1;
}
`;
const BEFORE_DEFS = [
  def('class', 'Store', 3, 14),
  def('method', 'save', 6, 9),
  def('method', 'load', 11, 13),
  def('function', 'oldHelper', 16, 19),
];
const AFTER_DEFS = [
  def('class', 'Store', 4, 16),
  def('method', 'save', 7, 11),
  def('method', 'load', 13, 15),
  def('function', 'newHelper', 18, 21),
];
const storeFile = (afterText = AFTER, afterDefs = AFTER_DEFS): SymbolNoteFile => ({
  filePath: 'src/store.ts',
  status: 'modified',
  before: { text: BEFORE, definitions: BEFORE_DEFS },
  after: { text: afterText, definitions: afterDefs },
  hunks: hunksOf(BEFORE, afterText),
});

void test('changed functions and methods are the candidates: modified, added and deleted, with qualified names', () => {
  const candidates = fileSymbolCandidates(storeFile());
  assert.deepEqual(
    candidates.map(({ name, kind, change, side, start, end }) => ({ name, kind, change, side, start, end })),
    [
      { name: 'Store.save', kind: 'method', change: 'modified', side: 'after', start: 7, end: 11 },
      { name: 'newHelper', kind: 'function', change: 'added', side: 'after', start: 18, end: 21 },
      { name: 'oldHelper', kind: 'function', change: 'deleted', side: 'before', start: 16, end: 19 },
    ],
    'the unchanged method, the import and the class around the changed method are left out'
  );
  const [save, added, deleted] = candidates;
  assert.ok(save.before?.includes('this.items.push(item);') && save.after?.includes('if (!item) return 0;'));
  assert.equal(added.before, undefined);
  assert.equal(deleted.after, undefined);
  assert.equal(save.changedLines, 1);
});

void test('a class counts only for changes outside its changed methods; tiny, generated and test code is left out', () => {
  const withField = AFTER.replace('  items: string[] = [];', '  items: string[] = [];\n  limit = 10;');
  const shifted = AFTER_DEFS.map((d) =>
    d.name === 'newHelper'
      ? def('function', 'newHelper', 19, 22)
      : d.start >= 5
        ? def(d.kind, d.name, d.start + 1, d.end + 1)
        : d.name === 'Store'
          ? def('class', 'Store', 4, 17)
          : d
  );
  const names = fileSymbolCandidates(storeFile(withField, shifted)).map((c) => c.name);
  assert.ok(names.includes('Store'), 'the new field is the class’s own change');
  assert.ok(names.includes('Store.save'));

  const tiny = 'export const one = () => 1;\nexport const two = () => 2;\n';
  assert.deepEqual(
    fileSymbolCandidates({
      filePath: 'src/tiny.ts',
      status: 'added',
      after: { text: tiny, definitions: [def('function', 'one', 1, 1), def('function', 'two', 2, 2)] },
      hunks: hunksOf('', tiny),
    }),
    [],
    'one-line definitions need no note'
  );
  assert.deepEqual(fileSymbolCandidates({ ...storeFile(), generated: true }), [], 'generated files get none');
  const testFile = { ...storeFile(), test: true };
  assert.deepEqual(fileSymbolCandidates(testFile), [], 'short helpers of a test file get none');
  const long = AFTER.replace('  return y - 1;\n}', `${'  y++;\n'.repeat(8)}  return y - 1;\n}`);
  const longDefs = AFTER_DEFS.map((d) => (d.name === 'newHelper' ? def('function', 'newHelper', 18, 29) : d));
  assert.deepEqual(
    fileSymbolCandidates({ ...storeFile(long, longDefs), test: true }).map((c) => c.name),
    ['newHelper'],
    'a test file’s long helper with logic is asked about'
  );
});

void test('a symbol keeps its content key wherever it moves; any edit to its code gives a new one', () => {
  const [save] = fileSymbolCandidates(storeFile());
  // Two more imports above: save moves down two lines, its code is the same.
  const moved = AFTER.replace(
    "import { b } from './b';",
    "import { b } from './b';\nimport { c } from './c';\nimport { d } from './d';"
  );
  const movedDefs = AFTER_DEFS.map((d) => def(d.kind, d.name, d.start + 2, d.end + 2));
  const [same] = fileSymbolCandidates(storeFile(moved, movedDefs));
  assert.equal(same.name, 'Store.save');
  assert.equal(same.start, save.start + 2);
  assert.equal(same.key, save.key);
  const edited = AFTER.replace('if (!item) return 0;', 'if (!item) return -1;');
  const [changed] = fileSymbolCandidates(storeFile(edited));
  assert.notEqual(changed.key, save.key);
  assert.notEqual(
    fileSymbolCandidates({ ...storeFile(), filePath: 'src/other.ts' })[0].key,
    save.key,
    'the path is part of the key'
  );
});

void test('saved notes are reused for unchanged keys and placed where the symbol is now; the rest are to write', () => {
  const candidates = fileSymbolCandidates(storeFile());
  const [save, added, deleted] = candidates;
  const previous: SymbolNote[] = [
    { ...save, start: 1, end: 3, does: 'Adds an item and returns the count.', changed: 'Rejects empty items.' },
    {
      key: deleted.key,
      filePath: deleted.filePath,
      kind: deleted.kind,
      name: deleted.name,
      change: 'deleted',
      side: 'before',
      start: 16,
      end: 19,
    },
    { ...added, key: 'stale', does: 'Old text' },
  ];
  const { kept, todo } = reuseSymbolNotes(candidates, previous);
  assert.deepEqual(kept[0], {
    key: save.key,
    filePath: save.filePath,
    kind: save.kind,
    name: save.name,
    change: 'modified',
    side: 'after',
    start: 7,
    end: 11,
    old: { start: 6, end: 9 },
    does: 'Adds an item and returns the count.',
    changed: 'Rejects empty items.',
  });
  assert.equal(kept[1].does, undefined, 'a skip is kept: the symbol is not asked about again');
  assert.deepEqual(todo, [added]);
  assert.deepEqual(reuseSymbolNotes(candidates, undefined).todo, candidates);
  assert.deepEqual(shownSymbolNotes(kept), [kept[0]], 'only written notes show');
  assert.deepEqual(shownSymbolNotes([null, { key: 1 }, ...kept], 'src/other.ts'), []);
});

void test('the answer schema suits both CLIs’ strict structured output: closed objects, every field required', () => {
  const objects: Record<string, unknown>[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const value = node as Record<string, unknown>;
    if (value.type === 'object') objects.push(value);
    for (const child of Object.values(value)) walk(child);
  };
  walk(SYMBOL_NOTES_SCHEMA);
  assert.equal(objects.length, 2);
  for (const object of objects) {
    assert.equal(object.additionalProperties, false);
    assert.deepEqual([...(object.required as string[])].sort(), Object.keys(object.properties as object).sort());
  }
});

void test('the prompt names each symbol by id and shows an edited one as a diff of its whole source', () => {
  const candidates = fileSymbolCandidates(storeFile());
  const prompt = symbolNotesPrompt(candidates);
  assert.match(prompt, /<symbol id="s1" path="src\/store.ts" kind="method" name="Store.save" change="modified">/);
  assert.match(prompt, /<diff>\n {3}save\(item: string\) \{\n\+ {4}if \(!item\) return 0;/);
  assert.match(prompt, /<symbol id="s3"[^>]*change="deleted">\n<source>\nfunction oldHelper/);
  const long: SymbolCandidate = {
    ...candidates[1],
    after: Array.from({ length: 400 }, (_, i) => `line${i}`).join('\n'),
  };
  assert.match(symbolNotesPrompt([long]), /… 240 more lines/);
});

void test('parsing keeps notes and skips, drops unknown, repeated and overlong entries, and never says "changed" of a new symbol', () => {
  const batch = fileSymbolCandidates(storeFile());
  const notes = parseSymbolNotes(
    {
      notes: [
        {
          id: 's1',
          skip: false,
          does: ' Adds an item  and returns the count. ',
          changed: 'Changed: Rejects empty items.',
        },
        { id: 's1', skip: false, does: 'Repeated', changed: null },
        { id: 's2', skip: false, does: 'Doubles and offsets a number.', changed: 'Should not show.' },
        { id: 's3', skip: true, does: null, changed: null },
        { id: 's9', skip: false, does: 'Unknown', changed: null },
        null,
      ],
    },
    batch
  );
  assert.deepEqual(
    notes.map(({ name, does, changed }) => ({ name, does, changed })),
    [
      { name: 'Store.save', does: 'Adds an item and returns the count.', changed: 'Rejects empty items.' },
      { name: 'newHelper', does: 'Doubles and offsets a number.', changed: undefined },
      { name: 'oldHelper', does: undefined, changed: undefined },
    ]
  );
  const wordy = parseSymbolNotes(
    { notes: [{ id: 's1', skip: false, does: 'word '.repeat(30), changed: 'word '.repeat(30) }] },
    batch
  );
  assert.deepEqual(wordy, [], 'over the word limit: no note, so the next update asks again');
  assert.deepEqual(parseSymbolNotes({ notes: 'nope' }, batch), []);
  assert.deepEqual(parseSymbolNotes(null, batch), []);
});

void test('batches keep a file’s symbols together and stay within their bounds', () => {
  const symbol = (filePath: string, index: number): SymbolCandidate => ({
    key: `${filePath}${index}`,
    filePath,
    kind: 'function',
    name: `f${index}`,
    change: 'added',
    side: 'after',
    start: index * 10,
    end: index * 10 + 5,
    after: 'x'.repeat(100),
    changedLines: 5,
  });
  const many = [
    ...Array.from({ length: 20 }, (_, i) => symbol('a.ts', i)),
    ...Array.from({ length: 3 }, (_, i) => symbol('b.ts', i)),
  ];
  const batches = symbolNoteBatches(many, 16, 40_000);
  assert.deepEqual(
    batches.map((b) => b.length),
    [16, 7],
    'a small file joins the rest of a large one'
  );
  assert.ok(batches.every((b) => b.length <= 16));
  assert.deepEqual(batches.flat(), many);
  assert.equal(symbolCandidates([storeFile()], 2).length, 2, 'the limit keeps the most changed symbols');
});

const hunk = (key: string, oldStart: number, newStart: number, rows: [' ' | '+' | '-', string][]): GapPart => ({
  kind: 'hunk',
  key,
  hunk: { oldStart, newStart, rows: rows.map(([type, text]) => ({ type, text })), noEofOld: false, noEofNew: false },
});

void test('a note goes right above its symbol where the diff shows its first line, else at the top of its first hunk', () => {
  const note = { side: 'after' as const, start: 7, end: 11 };
  // Lines 5–10: the signature at 7 shows as context, the change at 8.
  const shown = hunk('h0', 5, 5, [
    [' ', 'items'],
    [' ', ''],
    [' ', 'save() {'],
    ['+', 'if (!item) return 0;'],
    [' ', 'push'],
    [' ', 'return'],
  ]);
  assert.deepEqual([...symbolNoteLines([shown], [note]).values()], [{ side: 'after', line: 6 }]);
  // The hunk starts inside the method, below the breadcrumb that names it.
  const inside = hunk('h1', 7, 8, [
    ['+', 'if (!item) return 0;'],
    [' ', 'push'],
  ]);
  assert.deepEqual([...symbolNoteLines([inside], [note]).values()], [{ hunk: 'h1' }]);
  // The signature at the very top of a hunk: the note heads the hunk.
  const top = hunk('h2', 6, 7, [
    [' ', 'save() {'],
    ['+', 'if (!item) return 0;'],
  ]);
  assert.deepEqual([...symbolNoteLines([top], [note]).values()], [{ hunk: 'h2' }]);
  // A removal inside the method is its change too.
  const removal = hunk('h3', 7, 8, [
    ['-', 'old line'],
    [' ', 'push'],
  ]);
  assert.equal(symbolNoteLines([removal], [note]).size, 1);
});

void test('a diff without a change of the symbol shows no note: a section shows the notes of what it changes', () => {
  const note = { side: 'after' as const, start: 7, end: 11 };
  const elsewhere = hunk('h0', 18, 19, [
    [' ', 'a'],
    ['+', 'b'],
    [' ', 'c'],
  ]);
  assert.equal(symbolNoteLines([elsewhere], [note]).size, 0);
  // Its signature only as context of another change.
  const context = hunk('h1', 2, 3, [
    ['+', 'import b'],
    [' ', ''],
    [' ', 'class Store {'],
    [' ', 'items'],
    [' ', ''],
    [' ', 'save() {'],
  ]);
  assert.equal(symbolNoteLines([context], [note]).size, 0);
  // The signature shows in one hunk and the change in the next: the note goes above the signature.
  const later = hunk('h2', 9, 10, [
    [' ', 'push'],
    ['+', 'log()'],
  ]);
  assert.deepEqual([...symbolNoteLines([context, later], [note]).values()], [{ side: 'after', line: 7 - 1 }]);
  // A deleted symbol is placed by its old lines.
  const deleted = { side: 'before' as const, start: 16, end: 19 };
  const removed = hunk('h3', 15, 17, [
    [' ', ''],
    ['-', 'function oldHelper() {'],
    ['-', 'y'],
    ['-', 'return'],
    ['-', '}'],
  ]);
  assert.deepEqual([...symbolNoteLines([removed], [deleted]).values()], [{ side: 'before', line: 15 }]);
  assert.deepEqual([...symbolNoteLines([removed], [deleted], true).values()], [{ side: 'before', line: 15 }]);
});

const request = (generate: (options: GenerateOptions) => Promise<string>, previous?: SymbolNote[]) => ({
  candidates: fileSymbolCandidates(storeFile()),
  previous,
  model: 'claude-opus-5-5' as const,
  generate,
});

void test('generation asks only about symbols without a saved note, with structured output, in one call per batch', async () => {
  const calls: GenerateOptions[] = [];
  const candidates = fileSymbolCandidates(storeFile());
  const previous: SymbolNote[] = [{ ...candidates[0], does: 'Saved note.' }];
  const notes = await generateSymbolNotes(
    request((options) => {
      calls.push(options);
      return Promise.resolve(
        JSON.stringify({
          notes: [
            { id: 's1', skip: false, does: 'Doubles a number.', changed: null },
            { id: 's2', skip: true, does: null, changed: null },
          ],
        })
      );
    }, previous)
  );
  assert.equal(calls.length, 1);
  assert.ok(calls[0].jsonSchema && calls[0].isolated && !calls[0].thinking);
  assert.doesNotMatch(calls[0].content, /Store\.save/, 'the saved note is not asked again');
  assert.deepEqual(
    notes.map(({ name, does }) => ({ name, does })),
    [
      { name: 'Store.save', does: 'Saved note.' },
      { name: 'newHelper', does: 'Doubles a number.' },
      { name: 'oldHelper', does: undefined },
    ]
  );
  const none = await generateSymbolNotes(
    request(() => Promise.reject(Error('must not be called')), [...previous, ...notes])
  );
  assert.deepEqual(none, notes, 'nothing changed: no call at all');
});

void test('without structured output the batch asks again for plain JSON; a batch that still fails has no notes', async () => {
  const structured: boolean[] = [];
  const notes = await generateSymbolNotes(
    request((options) => {
      structured.push(!!options.jsonSchema);
      if (options.jsonSchema)
        return Promise.reject(Error("Claude CLI exited with code 1: error: unknown option '--json-schema'"));
      return Promise.resolve(
        'Sure:\n```json\n{"notes":[{"id":"s1","skip":false,"does":"Saves an item.","changed":"Rejects empty items."}]}\n```'
      );
    })
  );
  assert.deepEqual(structured, [true, false]);
  assert.deepEqual(
    notes.map((n) => n.does),
    ['Saves an item.']
  );
  const failed = await generateSymbolNotes(request(() => Promise.resolve('no json at all')));
  assert.deepEqual(failed, [], 'fail closed: no notes rather than a failed explanation');
});

void test('cancelling stops symbol note generation', async () => {
  const controller = new AbortController();
  await assert.rejects(
    generateSymbolNotes({
      ...request(() => {
        controller.abort();
        return Promise.reject(Error('GNOSIS_CANCELLED'));
      }),
      signal: controller.signal,
    })
  );
});

for (const [name, provider] of [
  ['Claude', claudeProvider],
  ['Codex', codexProvider],
] as const) {
  void test(`${name}: structured output reaches the notes, and a CLI without the flag falls back to plain JSON`, async () => {
    const generate = (options: GenerateOptions) => provider.generate(options);
    const notes = await generateSymbolNotes({
      ...request(generate),
      model: name === 'Claude' ? 'claude-opus-5-5' : 'gpt-6.2-sol',
    });
    assert.deepEqual(
      notes.map(({ name: symbol, does, changed }) => ({ symbol, does, changed })),
      [
        { symbol: 'Store.save', does: 'Does s1 (schema).', changed: 'Changed s1.' },
        { symbol: 'newHelper', does: undefined, changed: undefined },
        { symbol: 'oldHelper', does: 'Does s3 (schema).', changed: 'Changed s3.' },
      ]
    );
    const old = fileSymbolCandidates({ ...storeFile(), filePath: 'src/no-schema-flag.ts' });
    const plain = await generateSymbolNotes({
      ...request(generate),
      candidates: old,
      model: name === 'Claude' ? 'claude-opus-5-5' : 'gpt-6.2-sol',
    });
    assert.deepEqual(
      plain.map((n) => n.does),
      ['Does s1 (plain).', undefined, 'Does s3 (plain).']
    );
  });
}

void test('Claude: a structured answer reported only as the StructuredOutput call is still read', async () => {
  const candidates = fileSymbolCandidates({ ...storeFile(), filePath: 'src/tool-only.ts' });
  const text = await claudeProvider.generate({
    model: 'claude-opus-5-5',
    thinking: false,
    systemPrompt: 'Notes.',
    content: symbolNotesPrompt(candidates),
    jsonSchema: SYMBOL_NOTES_SCHEMA as unknown as Record<string, unknown>,
  });
  assert.deepEqual(
    parseSymbolNotes(JSON.parse(text), candidates).map((n) => n.does),
    ['Does s1 (schema).', undefined, 'Does s3 (schema).']
  );
});

void test('definitions that share a name pair by place: a getter and setter, overloads, a deleted overload', () => {
  // Two accessors named `value`: only the setter changes. The getter is no candidate, and nothing is called deleted.
  const accessors = (setter: string) =>
    `class Box {\n  get value() {\n    return this.v;\n  }\n  set value(next) {\n${setter}\n  }\n}\n`;
  const before = accessors('    this.v = next;');
  const afterText = accessors('    this.v = next;\n    this.changed = true;');
  const defs = (setterEnd: number) => [
    def('class', 'Box', 1, setterEnd + 1),
    def('method', 'value', 2, 4),
    def('method', 'value', 5, setterEnd),
  ];
  const pairs = fileSymbolCandidates({
    filePath: 'src/box.ts',
    status: 'modified',
    before: { text: before, definitions: defs(7) },
    after: { text: afterText, definitions: defs(8) },
    hunks: hunksOf(before, afterText),
  });
  assert.deepEqual(
    pairs.map(({ name, change, start, end }) => ({ name, change, start, end })),
    [{ name: 'Box.value', change: 'modified', start: 5, end: 8 }]
  );
  assert.ok(
    pairs[0].before?.includes('set value') && pairs[0].after?.includes('set value'),
    'the setter pairs with the setter'
  );

  // Overloads `run`: the second is removed, the first stays as it was.
  const overloads = 'function run(a: string) {\n  return a;\n}\n\nfunction run(a: number) {\n  return a * 2;\n}\n';
  const kept = 'function run(a: string) {\n  return a;\n}\n';
  const deleted = fileSymbolCandidates({
    filePath: 'src/run.ts',
    status: 'modified',
    before: { text: overloads, definitions: [def('function', 'run', 1, 3), def('function', 'run', 5, 7)] },
    after: { text: kept, definitions: [def('function', 'run', 1, 3)] },
    hunks: hunksOf(overloads, kept),
  });
  assert.deepEqual(
    deleted.map(({ name, change, side, start }) => ({ name, change, side, start })),
    [{ name: 'run', change: 'deleted', side: 'before', start: 5 }],
    'the deleted overload is not hidden by the one that stays'
  );
});

void test('a class whose only change is a removed field outside its methods is a candidate', () => {
  const before = 'class Store {\n  items = [];\n  limit = 10;\n  save() {\n    return 1;\n  }\n}\n';
  const afterText = 'class Store {\n  items = [];\n  save() {\n    return 1;\n  }\n}\n';
  const candidates = fileSymbolCandidates({
    filePath: 'src/store.ts',
    status: 'modified',
    before: { text: before, definitions: [def('class', 'Store', 1, 7), def('method', 'save', 4, 6)] },
    after: { text: afterText, definitions: [def('class', 'Store', 1, 6), def('method', 'save', 3, 5)] },
    hunks: hunksOf(before, afterText),
  });
  assert.deepEqual(
    candidates.map(({ name, change }) => ({ name, change })),
    [{ name: 'Store', change: 'modified' }]
  );
});

void test('when a symbol’s signature changed, its note goes above the old signature, not between old and new', () => {
  const note = { side: 'after' as const, start: 7, end: 11, old: { start: 7, end: 10 } };
  const signature = hunk('h0', 5, 5, [
    [' ', 'items'],
    [' ', ''],
    ['-', 'save(item) {'],
    ['+', 'save(item, force) {'],
    [' ', 'push'],
  ]);
  assert.deepEqual([...symbolNoteLines([signature], [note]).values()], [{ side: 'after', line: 6 }]);
  // The old signature heads the hunk: so does the note.
  const top = hunk('h1', 7, 7, [
    ['-', 'save(item) {'],
    ['+', 'save(item, force) {'],
    [' ', 'push'],
  ]);
  assert.deepEqual([...symbolNoteLines([top], [note]).values()], [{ hunk: 'h1' }]);
  // Split: the note sits under the new side's row before the symbol.
  assert.deepEqual([...symbolNoteLines([signature], [note], true).values()], [{ side: 'after', line: 6 }]);
  // A deleted function A right above an added function B: B's note stays right above B, below A's removed lines.
  const added = { side: 'after' as const, start: 7, end: 9 };
  const replaced = hunk('h2', 5, 5, [
    [' ', 'items'],
    [' ', ''],
    ['-', 'function a() {'],
    ['-', '  return 1;'],
    ['-', '}'],
    ['+', 'function b() {'],
    ['+', '  return 2;'],
    ['+', '}'],
  ]);
  assert.deepEqual([...symbolNoteLines([replaced], [added]).values()], [{ side: 'before', line: 9 }]);
});

void test('identical overloads get keys of their own; a pure insertion places old lines before it', () => {
  const twins = 'function run(a) {\n  return a;\n}\n\nfunction run(a) {\n  return a;\n}\n';
  const candidates = fileSymbolCandidates({
    filePath: 'src/twins.ts',
    status: 'added',
    after: { text: twins, definitions: [def('function', 'run', 1, 3), def('function', 'run', 5, 7)] },
    hunks: hunksOf('', twins),
  });
  assert.equal(candidates.length, 2);
  assert.notEqual(candidates[0].key, candidates[1].key);
  // Three lines inserted after old line 2: `save` (old 4–6) sits at new 7–9 and pairs, though it moved.
  const before = 'const a = 1;\nconst b = 2;\n\nfunction save() {\n  return 1;\n}\n';
  const afterText =
    'const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;\n\nfunction save() {\n  return 2;\n}\n';
  const [save] = fileSymbolCandidates({
    filePath: 'src/save.ts',
    status: 'modified',
    before: { text: before, definitions: [def('function', 'save', 4, 6)] },
    after: { text: afterText, definitions: [def('function', 'save', 7, 9)] },
    hunks: [
      { hunkHeader: '@@ -2,0 +3,3 @@', content: '+const c = 3;\n+const d = 4;\n+const e = 5;' },
      { hunkHeader: '@@ -5 +8 @@', content: '-  return 1;\n+  return 2;' },
    ],
  });
  assert.deepEqual({ change: save.change, old: save.old }, { change: 'modified', old: { start: 4, end: 6 } });
});

void test('the prompt keeps code rows that look like patch headers and escapes what could end a tag', () => {
  const symbol: SymbolCandidate = {
    key: 'k',
    filePath: 'src/"odd".ts',
    kind: 'function',
    name: 'a<b>',
    change: 'modified',
    side: 'after',
    start: 1,
    end: 4,
    before: 'function f() {\n-- old comment\n++ counter\n}',
    after: 'function f() {\n  return "</symbol>";\n}',
    changedLines: 3,
  };
  const prompt = symbolNotesPrompt([symbol]);
  assert.match(prompt, /path="src\/&quot;odd&quot;\.ts" kind="function" name="a&lt;b&gt;"/);
  assert.match(prompt, /\n--- old comment\n-\+\+ counter\n/, 'removed rows that start with -- or ++ stay');
  assert.match(prompt, /return "&lt;\/symbol>";/);
  assert.equal(prompt.match(/<\/symbol>/g)?.length, 1, 'the code cannot close the symbol');
});

void test('a section offers the checkbox only for notes its hunks place', () => {
  const notes = [
    { filePath: 'a.ts', side: 'after' as const, start: 7, end: 11 },
    { filePath: 'a.ts', side: 'after' as const, start: 40, end: 50 },
  ];
  const hunks = [{ filePath: 'a.ts', hunkHeader: '@@ -7,2 +7,3 @@', content: ' save() {\n+  check();\n   push();' }];
  assert.deepEqual(placedSymbolNotes(notes, hunks), [notes[0]]);
  assert.deepEqual(placedSymbolNotes(notes, [{ ...hunks[0], filePath: 'b.ts' }]), []);
});

void test('Claude: a structured run that ends in an error falls back to plain JSON, whatever it called before', async () => {
  const candidates = fileSymbolCandidates({ ...storeFile(), filePath: 'src/schema-error.ts' });
  const notes = await generateSymbolNotes({ ...request((options) => claudeProvider.generate(options)), candidates });
  assert.deepEqual(
    notes.map((n) => n.does),
    ['Does s1 (plain).', undefined, 'Does s3 (plain).']
  );
});

void test('stopping early keeps the finished batches and cancels the rest, without failing', async () => {
  const stop = new AbortController();
  const many: SymbolCandidate[] = Array.from({ length: 40 }, (_, i) => ({
    key: `k${i}`,
    filePath: `f${i}.ts`,
    kind: 'function',
    name: `f${i}`,
    change: 'added',
    side: 'after',
    start: 1,
    end: 5,
    after: 'x',
    changedLines: 1,
  }));
  let calls = 0;
  const notes = await generateSymbolNotes({
    candidates: many,
    model: 'claude-opus-5-5',
    stop: stop.signal,
    generate: (options) => {
      calls++;
      if (calls === 1)
        return Promise.resolve(JSON.stringify({ notes: [{ id: 's1', skip: false, does: 'First.', changed: null }] }));
      // The rest wait until stopped, as a slow model would.
      stop.abort();
      return new Promise((_, reject) => {
        if (options.signal?.aborted) reject(Error('GNOSIS_CANCELLED'));
        else options.signal?.addEventListener('abort', () => reject(Error('GNOSIS_CANCELLED')));
      });
    },
  });
  assert.deepEqual(
    notes.map((n) => n.does),
    ['First.']
  );
});

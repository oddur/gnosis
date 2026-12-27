import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { structuredPatch } from 'diff';
import * as TreeSitter from 'web-tree-sitter';
import { createSyntaxEngine, syntaxLanguage, type SyntaxLanguage } from '../lib/syntax-scope';
import { blockMarks, lineMarks, TOKEN_DIFF_MAX_LINE, type BlockMarks, type LineMark } from '../lib/token-diff';
import { paintLine, paintLines, TOKEN_DIFF_ATTRIBUTE } from '../lib/token-marks-paint';
import { flattenLine, type Hast } from '../lib/token-gradient';

/**
 * Token marks inside changed lines (lib/token-diff.ts), with the real tree-sitter runtime and the bundled grammars,
 * read from the same comparison that finds quiet changes; and their painting on Pierre's lines
 * (lib/token-marks-paint.ts).
 */
const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
const engine = createSyntaxEngine(TreeSitter, {
  runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
  grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
  tags: (name) => fs.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
});

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;
function hunksOf(before: string, after: string) {
  return structuredPatch('a', 'b', before, after, '', '', { context: 3 }).hunks.map((hunk) => ({
    oldStart: hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart,
    newStart: hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart,
    rows: hunk.lines.filter((line) => !line.startsWith('\\')).map((line) => ({ type: line[0] as ' ' | '+' | '-', text: line.slice(1) })),
  }));
}
/** The first block's marks, as compared in the worker. */
async function marksOf(language: SyntaxLanguage, before: string, after: string): Promise<{ marks?: BlockMarks; old: string[]; now: string[] }> {
  const hunks = hunksOf(before, after);
  assert.ok(hunks.length, 'The texts must differ');
  const { blocks } = await engine.noise(language, after, hunks);
  const rows = hunks.flatMap((hunk) => hunk.rows);
  return { marks: blocks[0]?.marks, old: rows.filter((r) => r.type === '-').map((r) => r.text), now: rows.filter((r) => r.type === '+').map((r) => r.text) };
}
/** The marked text of each line. */
const marked = (texts: readonly string[], marks: readonly LineMark[]) =>
  marks.map((mark, k) => {
    assert.equal(mark[0], texts[k].length, `line ${k} keeps its length`);
    const out: string[] = [];
    for (let i = 1; i + 1 < mark.length; i += 2) out.push(texts[k].slice(mark[i], mark[i + 1]));
    return out;
  });

void describe('token marks', () => {
  void test('an added argument marks only the argument', async () => {
    const { marks, old, now } = await marksOf('typescript', lines('const x = call(alpha, beta);'), lines('const x = call(alpha, beta, gamma);'));
    assert.ok(marks);
    assert.deepEqual(marked(old, marks.before), [[]]);
    assert.deepEqual(marked(now, marks.after), [[', gamma']]);
  });

  void test('a renamed identifier marks only the name', async () => {
    const { marks, old, now } = await marksOf(
      'typescript',
      lines('export function fooBar(value: number) {', '  return value;', '}'),
      lines('export function bazQux(value: number) {', '  return value;', '}')
    );
    assert.ok(marks);
    assert.deepEqual(marked(old, marks.before), [['fooBar']]);
    assert.deepEqual(marked(now, marks.after), [['bazQux']]);
  });

  void test('a changed string marks the changed word, not the whole string', async () => {
    const { marks, old, now } = await marksOf('python', lines('message = "hello world"'), lines('message = "hello there"'));
    assert.ok(marks);
    assert.deepEqual(marked(old, marks.before), [['world']]);
    assert.deepEqual(marked(now, marks.after), [['there']]);
  });

  void test('a reflowed call with the same tokens marks nothing', async () => {
    const { marks, old, now } = await marksOf(
      'typescript',
      lines('const x = 1;', 'call(alpha, beta);', 'const y = 2;'),
      lines('const x = 1;', 'call(', '  alpha,', '  beta', ');', 'const y = 2;')
    );
    assert.ok(marks, 'a reflow is read token by token');
    assert.deepEqual(marked(old, marks.before), [[]]);
    assert.deepEqual(marked(now, marks.after), [[], [], [], []]);
  });

  void test('a reflowed call with a new argument marks only the new tokens, across lines', async () => {
    const { marks, old, now } = await marksOf(
      'typescript',
      lines('call(alpha, beta);'),
      lines('call(', '  alpha,', '  beta,', '  gamma', ');')
    );
    assert.ok(marks);
    assert.deepEqual(marked(old, marks.before), [[]]);
    assert.deepEqual(marked(now, marks.after), [[], [], [','], ['gamma'], []]);
  });

  void test('a rewrite gets no marks: the line colour says it', async () => {
    const { marks, old, now } = await marksOf('typescript', lines('const total = sum(values);'), lines('throw new Error("unreachable branch");'));
    assert.ok(marks);
    assert.deepEqual(marked(old, marks.before), [[]]);
    assert.deepEqual(marked(now, marks.after), [[]]);
  });

  void test('columns are UTF-16, past a character outside the BMP', async () => {
    const { marks, now } = await marksOf('typescript', lines('const s = "😀 one";'), lines('const s = "😀 two";'));
    assert.ok(marks);
    assert.deepEqual(marked(now, marks.after), [['two']]);
  });

  void test('a language without a grammar keeps the word marks', () => {
    assert.equal(syntaxLanguage('lib/a.rb'), undefined, 'no comparison is asked for, so no block has marks');
    assert.equal(lineMarks(undefined), undefined);
    assert.equal(lineMarks([{ oldStart: 1, newStart: 1 }]), undefined);
    const side = { tree: null, text: 'a\n', starts: [0, 2], row: 0, count: 1 };
    assert.equal(blockMarks({ before: side, after: side }), undefined);
  });

  void test('a very long line keeps the word marks', async () => {
    const long = 'x'.repeat(TOKEN_DIFF_MAX_LINE);
    const { marks } = await marksOf('typescript', lines(`const s = "${long}";`), lines(`const s = "${long}!";`));
    assert.equal(marks, undefined);
  });

  void test('a large block that changed throughout gives up and keeps the word marks', async () => {
    const before = Array.from({ length: 300 }, (_, i) => `const a${i} = first(${i}, "x");`);
    const after = Array.from({ length: 300 }, (_, i) => `let b${i} = second[${i * 7}] ?? 'y';`);
    const { marks } = await marksOf('typescript', lines(...before), lines(...after));
    assert.equal(marks, undefined);
  });

  void test('a parse error in the block keeps the word marks', async () => {
    const { marks } = await marksOf('typescript', lines('const x = call(alpha);'), lines('const x = call(alpha,, ];'));
    assert.equal(marks, undefined);
  });

  void test('a block that only adds lines has no marks: Pierre marks nothing there either', async () => {
    const { marks } = await marksOf('typescript', lines('a();', 'b();'), lines('a();', 'x();', 'b();'));
    assert.equal(marks, undefined);
  });

  void test('marks key by side and line', () => {
    const blocks = [{ oldStart: 4, newStart: 5, marks: { before: [[3, 0, 1]], after: [[4, 1, 2], [2]] } }];
    const found = lineMarks(blocks);
    assert.ok(found);
    assert.deepEqual([...found.lines.keys()], ['b4', 'a5', 'a6']);
    assert.equal(lineMarks(blocks)?.key, found.key, 'the same blocks keep their key');
    assert.notEqual(lineMarks([...blocks])?.key, found.key, 'new blocks get a new key');
  });
});

const token = (value: string, style = 'color:#111111', properties: Record<string, unknown> = {}): Hast => ({
  type: 'element',
  tagName: 'span',
  properties: { style, ...properties },
  children: [{ type: 'text', value }],
});
const wordMark = (...children: Hast[]): Hast => ({ type: 'element', tagName: 'span', properties: { 'data-diff-span': '' }, children });
const line = (type: string, number: number, ...children: Hast[]): Hast => ({
  type: 'element',
  tagName: 'div',
  properties: { 'data-line': number, 'data-line-type': type },
  children,
});
/** A line's text, with each mark in brackets. */
function shown(node: Hast): string {
  if (node.type === 'text') return node.value ?? '';
  const inner = (node.children ?? []).map(shown).join('');
  return node.properties?.['data-diff-span'] != null ? `[${inner}]` : inner;
}

void describe('painting token marks', () => {
  void test('a mark splits token spans and keeps their styles', () => {
    const children = [token('call', 'color:#aa0000'), token('(alpha, '), token('gamma', 'color:#00aa00'), token(')')];
    const painted = paintLine(children, [18, 10, 17]);
    assert.ok(painted);
    assert.equal(shown({ type: 'element', children: painted }), 'call(alpha[, gamma])');
    const mark = painted.find((node) => node.properties?.['data-diff-span'] != null);
    assert.ok(mark);
    assert.equal(mark.properties?.[TOKEN_DIFF_ATTRIBUTE], '');
    assert.deepEqual(
      mark.children?.map((node) => node.properties?.style),
      ['color:#111111', 'color:#00aa00'],
      'each piece keeps its token colour'
    );
  });

  void test("Pierre's word marks come off; a line whose text differs keeps them", () => {
    const children = [token('call('), wordMark(token('alpha')), token(')')];
    assert.equal(shown({ type: 'element', children: paintLine(children, [11])! }), 'call(alpha)');
    assert.equal(paintLine(children, [12, 0, 4]), undefined, 'another length: not the compared text');
  });

  void test('marks that land later paint Pierre’s spans, not the flattened line, and leave again', () => {
    const changed = line('change-addition', 7, token('call', 'color:#aa0000'), token('(x)'));
    const lines = [changed, line('context', 8, token('ok'))];
    // First render: no marks yet; the flattening then makes the line one text node.
    paintLines(lines, undefined);
    flattenLine(changed);
    assert.equal(changed.children?.length, 1);
    // The marks land.
    paintLines(lines, { key: 't1', lines: new Map([['a7', [7, 5, 6]]]) });
    flattenLine(changed);
    assert.equal(shown(changed), 'call([x])');
    assert.equal(changed.properties?.[TOKEN_DIFF_ATTRIBUTE], '');
    // Painting twice gives the same line.
    paintLines(lines, { key: 't1', lines: new Map([['a7', [7, 5, 6]]]) });
    assert.equal(shown(changed), 'call([x])');
    // The marks leave (Syntax tokens off): Pierre's line again.
    paintLines(lines, undefined);
    assert.equal(shown(changed), 'call(x)');
    assert.equal(TOKEN_DIFF_ATTRIBUTE in (changed.properties ?? {}), false);
  });

  void test('sides key apart, and a line with no mark keeps Pierre’s word marks', () => {
    const removed = line('change-deletion', 3, token('a'), wordMark(token('b')));
    const added = line('change-addition', 3, token('a'), wordMark(token('c')));
    paintLines([removed, added], { key: 't2', lines: new Map([['a3', [2]]]) });
    assert.equal(shown(removed), 'a[b]', 'no mark for b3: the word mark stays');
    assert.equal(shown(added), 'ac', 'a3 has no changed tokens');
  });
});

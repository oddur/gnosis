import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import * as TreeSitter from 'web-tree-sitter';
import { createSyntaxEngine, syntaxLanguage } from '../lib/syntax-scope';
import { buildTopicContext } from '../lib/context-builder';
import { buildIndexedHunks } from '../lib/diff-parse';
import { readExplanationOutlines, outlineFiles } from '../lib/explanation-outlines';
import { enclosingDefinitionsText, prAffectedSymbols, withCitations } from '../lib/explanation-context';
import type { TopicPlan } from '../lib/types';
import { createPatch } from 'diff';

/** Whole functions and exact symbols for explanation writers (#399), with the real parser. */
const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
const engine = createSyntaxEngine(TreeSitter, {
  runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
  grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
  tags: (name) => fs.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
});

/** A PR of `files` (path → [before, after]) as main reads it: hunks, contents and outlines. */
async function pr(files: Record<string, [string, string]>) {
  const diff = Object.entries(files)
    .map(
      ([file, [before, after]]) =>
        `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${createPatch(file, before, after, '', '', { context: 3 }).replace(/^[\s\S]*?(?=@@)/, '')}`
    )
    .join('\n');
  const before = Object.fromEntries(Object.entries(files).map(([file, [text]]) => [file, text]));
  const after = Object.fromEntries(Object.entries(files).map(([file, [, text]]) => [file, text]));
  const hunks = buildIndexedHunks(diff, before, after);
  const outlines = await readExplanationOutlines(outlineFiles(hunks), before, after, async (file, text) => {
    const language = syntaxLanguage(file);
    return language ? (await engine.definitions(language, text)).definitions : undefined;
  });
  return { hunks, before, after, outlines, symbols: prAffectedSymbols(hunks, outlines) };
}
const topic = (hunkIds: string[]): TopicPlan =>
  ({ title: 'T', slideType: 'core', importance: 'high', narrativeBrief: 'b', hunkIds, dependsOn: [], order: 1 }) as unknown as TopicPlan;
async function context(files: Record<string, [string, string]>) {
  const read = await pr(files);
  const map = new Map(read.hunks.map((hunk) => [hunk.id, hunk]));
  const ids = read.hunks.map((hunk) => hunk.id);
  const build = (withOutlines: boolean) =>
    buildTopicContext(topic(ids), map, read.before, read.after, {}, 'PR', '', 'arc', [topic(ids)], null, [], new Map(), undefined, undefined, [],
      withOutlines ? read.outlines : undefined, withOutlines ? read.symbols : []);
  return { ...read, old: build(false), now: build(true) };
}

const filler = (count: number, prefix = 'helper') =>
  Array.from({ length: count }, (_, i) => `export function ${prefix}${i}(value: number): number {\n  return value + ${i};\n}\n`).join('\n');
/** Lines that put the change far from the function's signature, past the hunk's context. */
const steps = (name: string) => Array.from({ length: 30 }, (_, i) => `    const ${name}${i} = id.length + ${i};`).join('\n');
const store = (body: string, size = 300) => `${filler(size)}
export class Store {
  save(order: string): boolean {
    const id = order.trim();
${steps('before')}
${body}
${steps('after')}
    return true;
  }
}
${filler(size, 'tail')}`;

void test('A large file gives the writer the whole function around a change, not windows of the file', async () => {
  const before = store('    log(id);'),
    after = store('    log(id.toUpperCase());');
  assert.ok(after.length > 16_000, 'Over the whole-file threshold');
  const { old, now } = await context({ 'src/store.ts': [before, after] });
  assert.match(now, /The whole definitions around this section's changed lines/);
  assert.match(now, /\/\/ Store\.save\(\) \(lines \d+-\d+\)\n\d+: {3}save\(order: string\): boolean \{[\s\S]*return true;\n\d+: {3}\}/);
  assert.doesNotMatch(now, /helper3\b/, 'Unrelated functions are left out');
  assert.match(old, /Source excerpts near changed ranges/, 'Before #399 the large file went as windows');
});

void test('A small file stays whole: its imports, constants and helpers stay in view', async () => {
  const before = store('    log(id);', 10),
    after = store('    log(id.toUpperCase());', 10);
  assert.ok(after.length < 16_000);
  const { old, now } = await context({ 'src/store.ts': [before, after] });
  assert.doesNotMatch(now, /The whole definitions around/);
  assert.match(now, /<file_contents_after>\n {2}<file path="src\/store\.ts">\nexport function helper0/);
  assert.match(now, /<file_contents_before>\n {2}<file path="src\/store\.ts">\nexport function helper0/, 'The old side too');
  assert.match(now, /<affected_symbols>/, 'The symbols are listed all the same');
  assert.equal(old.replace(/\n\n<affected_symbols>[\s\S]*?<\/affected_symbols>/, ''), now.replace(/\n\n<affected_symbols>[\s\S]*?<\/affected_symbols>/, ''));
});

void test('A large file whose changed definitions the hunks show whole keeps its excerpts, never no source', async () => {
  const before = `${filler(300)}\nexport function short(a: number) {\n  return a;\n}\n${filler(300, 'tail')}`;
  const after = before.replace('  return a;\n}', '  return a + 1;\n}');
  const { now } = await context({ 'src/short.ts': [before, after] });
  assert.doesNotMatch(now, /The whole definitions around/);
  assert.match(now, /<file_contents_after>\n {2}<file path="src\/short\.ts">\nSource excerpts near changed ranges/);
});

void test('The exact symbols the section changes, with names that link to each alone', async () => {
  const { now, symbols } = await context({
    'src/store.ts': [store('    log(id);'), store('    log(id.toUpperCase());')],
    'src/cart.ts': ['export function save(a: number) {\n  return a;\n}\n', 'export function save(a: number) {\n  return a * 2;\n}\n'],
  });
  assert.deepEqual(
    symbols.map((symbol) => [symbol.path, symbol.change, symbol.cite]),
    [
      ['src/store.ts', 'modified', 'Store.save'],
      ['src/cart.ts', 'modified', 'src/cart.ts:save'],
    ]
  );
  assert.match(now, /<affected_symbols>[\s\S]*- `Store\.save`: method Store\.save, modified, src\/store\.ts:\d+-\d+/);
  assert.deepEqual(
    withCitations([{ path: 'a.ts', kind: 'function', name: 'run', change: 'added', side: 'after', start: 1, end: 2 }]).map((symbol) => symbol.cite),
    ['run']
  );
});

void test('Two hunks in one function show it once; code the hunks show whole is not repeated', async () => {
  const lines = Array.from({ length: 60 }, (_, i) => `  total += ${i};`);
  const before = `export function sum(): number {\n  let total = 0;\n${lines.join('\n')}\n  return total;\n}\n\nexport function gone(a: number) {\n  return a;\n}\n${filler(300)}`;
  const after = before.replace('  total += 2;', '  total += 2 * 2;').replace('  total += 57;', '  total += 57 * 2;').replace(/\nexport function gone\(a: number\) \{\n {2}return a;\n\}\n/, '\n');
  const { now, symbols } = await context({ 'src/sum.ts': [before, after] });
  assert.equal(now.match(/\/\/ sum\(\) \(lines/g)?.length, 1, 'One copy of sum()');
  assert.doesNotMatch(now, /\/\/ gone\(\)/, 'The removed function is whole in its hunk');
  assert.match(now, /<file_contents_before>\n {2}<file path="src\/sum\.ts">\nSource excerpts/, 'The old side keeps its excerpts');
  assert.deepEqual(symbols.map((symbol) => `${symbol.change} ${symbol.name}`), ['modified sum', 'removed gone']);
});

void test('Past the line limit or the budget: the signature and a note', () => {
  const text = ['export function big(a: number) {', ...Array.from({ length: 200 }, (_, i) => `  a += ${i};`), '  return a;', '}'].join('\n');
  const definitions = [{ kind: 'function' as const, name: 'big', label: 'big()', crumb: 'big()', start: 1, end: 203, signatureEnd: 1 }];
  const shown = enclosingDefinitionsText(text, definitions, [50]);
  assert.match(shown ?? '', /^\/\/ big\(\) \(lines 1-203\): signature only, 203 lines, too long to show whole; its changed lines are in the diff hunks\n1: export function big\(a: number\) \{$/);
  // Two short definitions: the first fills the budget, so the second shows its signature only.
  const two = [
    { ...definitions[0], end: 40 },
    { ...definitions[0], name: 'next', label: 'next()', start: 41, end: 80, signatureEnd: 41 },
  ];
  const budgeted = enclosingDefinitionsText(text, two, [5, 45], 900) ?? '';
  assert.match(budgeted, /^\/\/ big\(\) \(lines 1-40\)\n1: /);
  assert.match(budgeted, /\/\/ next\(\) \(lines 41-80\): signature only, left out to keep within the context budget/);
  assert.equal(enclosingDefinitionsText(text, definitions, []), undefined, 'No changed line inside a definition');
});

void test('A file without a parser keeps its source excerpts', async () => {
  const before = 'class Store\n  def save\n    1\n  end\nend\n',
    after = 'class Store\n  def save\n    2\n  end\nend\n';
  const { now, outlines } = await context({ 'lib/store.rb': [before, after] });
  assert.equal(outlines.size, 0);
  assert.match(now, /<file_contents_after>\n {2}<file path="lib\/store\.rb">\nclass Store/);
  assert.doesNotMatch(now, /affected_symbols/);
});

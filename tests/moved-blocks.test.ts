import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { structuredPatch } from 'diff';
import * as TreeSitter from 'web-tree-sitter';
import { createSyntaxEngine, syntaxLanguage, type SyntaxLanguage } from '../lib/syntax-scope';
import { languageFamily, matchMoves, moveEdits, type MoveFile } from '../lib/moved-symbols';
import { matchBlocks, pairMarks, type BlockMove } from '../lib/moved-blocks';
import { declarationRenames, provenRenames, renameSites, withRenameSites } from '../lib/rename-sites';
import { hidden, type NoiseBlock } from '../lib/semantic-noise';
import { DEFAULT_SWITCHES, NO_SWITCHES } from '../lib/noise-switches';
import { readingLoad } from '../lib/reading-load';
import { movedLineKeys, moveWords, withMoveTokens } from '../lib/moved-symbols-view';
import type { MoveMark } from '../lib/moved-symbols-core';

/**
 * Moved blocks and rename sites, with the real tree-sitter runtime: each case is a synthetic PR, its files' old and new
 * text read as the worker reads them (lib/syntax-scope.ts `symbols`), then the symbol pass and the block pass. A wrong
 * "moved from" makes a reviewer skip an edit, so every negative case expects no block at all.
 */
const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
const engine = createSyntaxEngine(TreeSitter, {
  runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
  grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
  tags: (name) => fs.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
});

const text = (lines: readonly string[]) => (lines.length ? `${lines.join('\n')}\n` : '');
interface FixtureFile {
  path: string;
  before?: string[];
  after?: string[];
}
function hunksOf(before: string, after: string) {
  return structuredPatch('a', 'b', before, after, '', '', { context: 3 }).hunks.map((hunk) => ({
    oldStart: hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart,
    newStart: hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart,
    rows: hunk.lines.filter((line) => !line.startsWith('\\')).map((line) => ({ type: line[0] as ' ' | '+' | '-', text: line.slice(1) })),
  }));
}
/** A file's patch as GitHub sends it. */
function patchOf(before: string[], after: string[]): string {
  return structuredPatch('a', 'b', text(before), text(after), '', '', { context: 3 })
    .hunks.map((hunk) => [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.lines.filter((line) => !line.startsWith('\\'))].join('\n'))
    .join('\n');
}
async function moveFile(file: FixtureFile): Promise<MoveFile> {
  const language = syntaxLanguage(file.path) as SyntaxLanguage;
  const before = text(file.before ?? []),
    after = text(file.after ?? []);
  const result = !file.before?.length
    ? await engine.symbols(language, { mode: 'added', text: after })
    : !file.after?.length
      ? await engine.symbols(language, { mode: 'deleted', text: before })
      : await engine.symbols(language, { mode: 'modified', text: after, hunks: hunksOf(before, after) });
  return { file: file.path, url: 'pr', headSha: 'head', path: file.path, family: languageFamily(language), prints: result.prints };
}
async function pr(files: FixtureFile[]) {
  const moveFiles = await Promise.all(files.map(moveFile));
  const symbols = matchMoves(moveFiles);
  return { symbols, blocks: matchBlocks(moveFiles, symbols.moves) };
}
/** A block in words: `a.ts:3-8 -> b.ts:5-10 move`. */
const spoken = (block: BlockMove) => `${block.from.path}:${block.from.start}-${block.from.end} -> ${block.to.path}:${block.to.start}-${block.to.end} ${block.block}`;

// ── Fixtures ────────────────────────────────────────────────────────────────

const filler = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `export const ${prefix}${i} = ${i};`);
/** Statements that differ by `seed`, long enough to compare. */
const statements = (seed: string, count: number, indent = '  ') =>
  Array.from({ length: count }, (_, i) => `${indent}totals.${seed}${i} = readings[${i}].value * scale${seed} - offsets.get("${seed}${i}") ?? fallback(${i}, "${seed}");`);
/** A function that stays, with `body` inside. */
const host = (name: string, body: string[]) => [`export function ${name}(readings: Reading[], totals: Totals): void {`, '  const scale = 2;', ...body, '  report(totals);', '}'];

void describe('moved blocks: true moves', () => {
  void test('statements moved from one function into another file are a block move, unchanged', async () => {
    const moved = statements('m', 6);
    const { blocks } = await pr([
      { path: 'src/a.ts', before: [...filler('a', 4), '', ...host('first', [...statements('k', 2), ...moved])], after: [...filler('a', 4), '', ...host('first', statements('k', 2))] },
      { path: 'src/b.ts', before: [...filler('b', 4), '', ...host('second', statements('j', 2))], after: [...filler('b', 4), '', ...host('second', [...statements('j', 2), ...moved])] },
    ]);
    assert.deepEqual(blocks.blocks.map(spoken), ['src/a.ts:10-15 -> src/b.ts:10-15 move']);
    const [block] = blocks.blocks;
    assert.equal(block.exact, true);
    assert.deepEqual(moveEdits(block), { before: [], after: [], kept: { before: [10, 11, 12, 13, 14, 15], after: [10, 11, 12, 13, 14, 15] } });
  });

  void test('a block moved and edited keeps its edit coloured, with token marks on the edited line only', async () => {
    const moved = statements('m', 8);
    const edited = [...moved];
    edited[4] = edited[4].replace('scalem', 'scaleNext');
    const { blocks } = await pr([
      { path: 'src/a.ts', before: [...filler('a', 3), '', ...host('first', moved)], after: [...filler('a', 3), '', ...host('first', [])] },
      { path: 'src/b.ts', before: [...filler('b', 3), '', ...host('second', [])], after: [...filler('b', 3), '', ...host('second', edited)] },
    ]);
    assert.equal(blocks.blocks.length, 1, JSON.stringify(blocks.blocks.map(spoken)));
    const [block] = blocks.blocks;
    assert.equal(block.exact, false);
    const edits = moveEdits(block);
    assert.deepEqual(edits && { before: edits.before, after: edits.after }, { before: [11], after: [11] });
    assert.equal(edits?.kept.after.length, 7);
    // The edited line's marks cover the renamed word, and nothing else.
    const [line, mark] = block.marks?.after[0] ?? [];
    assert.equal(line, 11);
    const word = edited[4].indexOf('scaleNext');
    assert.deepEqual(mark?.slice(1), [word, word + 'scaleNext'.length]);
  });

  void test('a block with an edit on every third line still matches by similarity, its edits coloured', async () => {
    const moved = statements('s', 10);
    const edited = moved.map((line, i) => (i % 3 === 2 ? line.replace('fallback(', 'fallbackOf(') : line));
    const { blocks } = await pr([
      { path: 'src/a.ts', before: [...filler('a', 3), '', ...moved, '', ...filler('c', 3)], after: [...filler('a', 3), '', ...filler('c', 3)] },
      { path: 'src/b.ts', before: filler('b', 3), after: [...filler('b', 3), '', ...edited] },
    ]);
    assert.equal(blocks.blocks.length, 1, JSON.stringify(blocks.blocks.map(spoken)));
    const [block] = blocks.blocks;
    assert.equal(block.exact, false);
    assert.ok(block.similarity >= 0.85 || block.similarity === 1, `similarity ${block.similarity}`);
    assert.deepEqual(moveEdits(block)?.after, [7, 10, 13]);
  });

  void test('a block moved within its file is a block move, up or down', async () => {
    const moved = statements('w', 5, '');
    const { blocks } = await pr([{ path: 'src/order.ts', before: [...moved, '', ...filler('m', 12)], after: [...filler('m', 12), '', ...moved] }]);
    assert.deepEqual(blocks.blocks.map(spoken), ['src/order.ts:1-5 -> src/order.ts:14-18 move']);
  });

  void test('a symbol the symbol pass moved is not a block move too', async () => {
    const fn = ['export function accumulate(input: number[], limit: number): number {', '  let total = 0;', ...statements('f', 6), '  return total;', '}'];
    const { symbols, blocks } = await pr([
      { path: 'src/a.ts', before: [...filler('a', 3), '', ...fn], after: filler('a', 3) },
      { path: 'src/b.ts', before: filler('b', 3), after: [...filler('b', 3), '', ...fn] },
    ]);
    assert.equal(symbols.moves.length, 1);
    assert.deepEqual(blocks.blocks, []);
  });
});

void describe('moved blocks: what never matches', () => {
  void test(`filler: 200 lines of "}," move nowhere (a window seen more than FILLER_WINDOWS times seeds nothing)`, async () => {
    const braces = Array.from({ length: 200 }, () => '  },');
    const { blocks } = await pr([
      { path: 'src/a.ts', before: ['export const a = [', ...braces, '];', ...filler('x', 3)], after: ['export const a = [', '];', ...filler('x', 3)] },
      { path: 'src/b.ts', before: ['export const b = [', '];'], after: ['export const b = [', ...braces, '];'] },
    ]);
    assert.deepEqual(blocks.blocks, []);
  });

  void test('an anagram block, the same lines in another order, does not match', async () => {
    const lines = statements('n', 8, '');
    const shuffled = [lines[7], lines[3], lines[5], lines[1], lines[6], lines[0], lines[4], lines[2]];
    const { blocks } = await pr([
      { path: 'src/a.ts', before: [...filler('a', 3), '', ...lines], after: filler('a', 3) },
      { path: 'src/b.ts', before: filler('b', 3), after: [...filler('b', 3), '', ...shuffled] },
    ]);
    assert.deepEqual(blocks.blocks.map(spoken), []);
    // In order, the same lines are a move.
    const ordered = await pr([
      { path: 'src/a.ts', before: [...filler('a', 3), '', ...lines], after: filler('a', 3) },
      { path: 'src/b.ts', before: filler('b', 3), after: [...filler('b', 3), '', ...lines] },
    ]);
    assert.equal(ordered.blocks.blocks.length, 1);
  });

  void test('sibling near-duplicates do not match: either could be the move', async () => {
    const base = statements('d', 7, '');
    const removed = [...base, '  totals.tail = finish(readings, "removed");'];
    const one = [...base, '  totals.tail = finish(readings, "first");'];
    const two = [...base, '  totals.tail = finish(readings, "second");'];
    const { blocks } = await pr([
      { path: 'src/a.ts', before: [...filler('a', 3), '', ...removed], after: filler('a', 3) },
      { path: 'src/b.ts', before: filler('b', 3), after: [...filler('b', 3), '', ...one, '', ...filler('c', 3), '', ...two] },
    ]);
    assert.deepEqual(blocks.blocks.map(spoken), []);
    // With one sibling only, it is the move: the rival is what stops it.
    const alone = await pr([
      { path: 'src/a.ts', before: [...filler('a', 3), '', ...removed], after: filler('a', 3) },
      { path: 'src/b.ts', before: filler('b', 3), after: [...filler('b', 3), '', ...one] },
    ]);
    assert.equal(alone.blocks.blocks.length, 1);
  });

  void test('a block re-indented in place (wrapped in an if) is not a move', async () => {
    const lines = statements('i', 5, '  ');
    const { blocks } = await pr([
      {
        path: 'src/a.ts',
        before: ['export function run(readings: Reading[], totals: Totals): void {', ...lines, '}'],
        after: ['export function run(readings: Reading[], totals: Totals): void {', '  if (readings.length) {', ...lines.map((line) => `  ${line}`), '  }', '}'],
      },
    ]);
    assert.deepEqual(blocks.blocks.map(spoken), []);
  });

  void test('a line dedented out of its block stops the match there: Python indentation is structure', async () => {
    const before = ['def run(items):', '    for item in items:', '        total = compute_total(item, weights)', '        record_value(item.name, total)', '        notify_listeners(item, total, "done")', '        archive_item(item, total, "archived")'];
    const after = ['def walk(items):', '    for item in items:', '        total = compute_total(item, weights)', '        record_value(item.name, total)', '        notify_listeners(item, total, "done")', '    archive_item(item, total, "archived")'];
    const { blocks } = await pr([
      { path: 'src/a.py', before: ['import os', '', ...before], after: ['import os'] },
      { path: 'src/b.py', before: ['import sys'], after: ['import sys', '', ...after] },
    ]);
    for (const block of blocks.blocks) {
      const edits = moveEdits(block);
      // The dedented line is never carried over unchanged.
      assert.ok(!edits?.kept.after.includes(8), `${spoken(block)} keeps the dedented line`);
    }
  });

  void test('a security-sensitive file and a line with a hidden character never compare', async () => {
    const moved = statements('z', 6, '');
    const { blocks } = await pr([
      { path: 'src/auth/session.ts', before: [...filler('a', 3), '', ...moved], after: filler('a', 3) },
      { path: 'src/b.ts', before: filler('b', 3), after: [...filler('b', 3), '', ...moved] },
    ]);
    assert.deepEqual(blocks.blocks, []);
    const trojan = [...moved];
    trojan[2] = trojan[2].replace('scale', 'sc\u202Eale');
    const hiddenChar = await pr([
      { path: 'src/a.ts', before: [...filler('a', 3), '', ...trojan], after: filler('a', 3) },
      { path: 'src/b.ts', before: filler('b', 3), after: [...filler('b', 3), '', ...trojan] },
    ]);
    // Two runs around the hidden line may move, but never the line itself.
    for (const block of hiddenChar.blocks.blocks) assert.ok(!moveEdits(block)?.kept.after.includes(7), spoken(block));
  });

  void test('a family with a file whose lines were not sent matches no block', async () => {
    const moved = statements('c', 6, '');
    const files = await Promise.all([
      moveFile({ path: 'src/a.ts', before: [...filler('a', 3), '', ...moved], after: filler('a', 3) }),
      moveFile({ path: 'src/b.ts', before: filler('b', 3), after: [...filler('b', 3), '', ...moved] }),
    ]);
    assert.equal(matchBlocks(files).blocks.length, 1);
    files[1] = { ...files[1], prints: { ...files[1].prints, changes: { runs: [], scopes: { before: [], after: [] }, capped: true } } };
    const capped = matchBlocks(files);
    assert.equal(capped.blocks.length, 0);
    assert.equal(capped.capped, true);
    assert.equal(matchBlocks(files.slice(0, 1).concat({ ...files[1], prints: { before: [], after: [] } })).blocks.length, 0);
  });
});

void describe('moved blocks: extract and inline', () => {
  const body = statements('e', 6, '    ');
  const withBody = ['export function flush(readings: Reading[], totals: Totals): void {', '  for (const batch of batches(readings)) {', ...body, '  }', '  report(totals);', '}'];
  const withCall = ['export function flush(readings: Reading[], totals: Totals): void {', '  for (const batch of batches(readings)) {', '    applyBatch(batch, totals);', '  }', '  report(totals);', '}'];
  const helper = ['function applyBatch(batch: Reading[], totals: Totals): void {', ...body.map((line) => line.slice(2)), '}'];

  void test('extract function: the new function holds lines from one that stays, which now calls it', async () => {
    const { blocks } = await pr([{ path: 'src/flush.ts', before: [...filler('f', 3), '', ...withBody], after: [...filler('f', 3), '', ...withCall, '', ...helper] }]);
    assert.deepEqual(blocks.blocks.map(spoken), ['src/flush.ts:7-12 -> src/flush.ts:13-18 extract']);
    assert.deepEqual(blocks.blocks[0].scopes, { from: 'flush()', to: 'applyBatch()' });
    assert.equal(blocks.blocks[0].exact, true);
  });

  void test('extract function into another file is an extract too', async () => {
    const { blocks } = await pr([
      { path: 'src/flush.ts', before: [...filler('f', 3), '', ...withBody], after: [...filler('f', 3), '', ...withCall] },
      { path: 'src/batch.ts', before: filler('g', 2), after: [...filler('g', 2), '', ...helper.map((line) => (line.startsWith('function') ? `export ${line}` : line))] },
    ]);
    assert.deepEqual(blocks.blocks.map(spoken), ['src/flush.ts:7-12 -> src/batch.ts:5-10 extract']);
  });

  void test('inline function: lines of a function that went now sit in its caller, which no longer calls it', async () => {
    const { blocks } = await pr([{ path: 'src/flush.ts', before: [...filler('f', 3), '', ...withCall, '', ...helper], after: [...filler('f', 3), '', ...withBody] }]);
    assert.deepEqual(blocks.blocks.map(spoken), ['src/flush.ts:13-18 -> src/flush.ts:7-12 inline']);
    assert.deepEqual(blocks.blocks[0].scopes, { from: 'applyBatch()', to: 'flush()' });
  });

  void test('lines moved between two functions that both stay are a plain move, not an extract', async () => {
    const { blocks } = await pr([
      {
        path: 'src/flush.ts',
        before: [...withBody, '', 'export function other(totals: Totals): void {', '  report(totals);', '}'],
        after: [...withCall.map((line) => line.replace('    applyBatch(batch, totals);', '    skip(batch);')), '', 'export function other(totals: Totals): void {', ...body.map((line) => line.slice(2)), '  report(totals);', '}'],
      },
    ]);
    assert.deepEqual(blocks.blocks.map((block) => block.block), ['move']);
  });
});

// ── Rename sites ────────────────────────────────────────────────────────────

void describe('rename sites', () => {
  const declBefore = ['export function loadConfig(path: string): Config {', '  return parse(read(path));', '}'];
  const declAfter = ['export function readConfig(path: string): Config {', '  return parse(read(path));', '}'];
  const site = (i: number, name: string, extra = '') => [`import { ${name} } from './config';`, '', `export const config${i} = ${name}(paths[${i}]${extra});`, `export const other${i} = ${i};`];

  void test('a 14-site rename folds every site but the one with another edit, and the declaration stays open', () => {
    const patches = [{ path: 'src/config.ts', patch: patchOf(declBefore, declAfter) }];
    for (let i = 0; i < 14; i++) patches.push({ path: `src/use${i}.ts`, patch: patchOf(site(i, 'loadConfig'), site(i, 'readConfig', i === 9 ? ', { strict: true }' : '')) });
    const renames = provenRenames(declarationRenames(patches));
    assert.deepEqual(renames, [{ from: 'loadConfig', to: 'readConfig', files: ['src/config.ts'] }]);
    const sites = patches.map((p) => renameSites(p.path, p.patch, renames));
    assert.deepEqual(sites[0], [], 'The declaration stays open');
    // Each use file: the import line and the call, two one-line blocks or one block of three lines.
    const folded = sites.slice(1).map((list) => list.length > 0);
    assert.deepEqual(folded, Array.from({ length: 14 }, () => true));
    // The edited site: its import folds, its call (which also gained an argument) stays open.
    const edited = sites[10];
    const call = patchOf(site(9, 'loadConfig'), site(9, 'readConfig', ', { strict: true }'));
    assert.ok(call.includes('{ strict: true }'));
    assert.ok(
      edited.every((s) => s.newStart !== 3),
      `the edited call stays open: ${JSON.stringify(edited)}`
    );
    // Folded through the Renamed names switch, listed with its count in the Hidden list.
    const blocks: NoiseBlock[] = [
      { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, kind: 'code', reason: 'tokens', plainRows: true },
      { oldStart: 3, oldCount: 1, newStart: 3, newCount: 1, kind: 'code', reason: 'tokens', plainRows: true },
    ];
    const plain = withRenameSites(blocks, sites[1]);
    assert.deepEqual(
      plain.map((block) => block.kind),
      ['rename', 'rename']
    );
    // Renamed names is off by default (sites are matched by text): they fold once the reader turns it on.
    const on = { ...DEFAULT_SWITCHES, renames: true };
    assert.equal(DEFAULT_SWITCHES.renames, false);
    assert.ok(plain.every((block) => !hidden(block, DEFAULT_SWITCHES)));
    assert.ok(plain.every((block) => hidden(block, on)));
    assert.ok(plain.every((block) => !hidden(block, NO_SWITCHES)));
    assert.equal(readingLoad([{ key: 'u', path: 'src/use0.ts', additions: 2, deletions: 2, blocks: plain }], DEFAULT_SWITCHES).toRead, 4);
    const load = readingLoad([{ key: 'u', path: 'src/use0.ts', additions: 2, deletions: 2, blocks: plain }], on);
    assert.equal(load.toRead, 0);
    assert.equal(load.hidden.renames, 4);
    assert.deepEqual(
      load.entries.map((entry) => entry.label),
      ['Renamed loadConfig → readConfig', 'Renamed loadConfig → readConfig']
    );
    const open = withRenameSites(blocks, edited);
    assert.deepEqual(
      open.map((block) => block.kind),
      ['rename', 'code']
    );
    // The same arrays give the same result: memos and token marks keep their keys.
    assert.equal(withRenameSites(blocks, sites[1]), plain);
  });

  void test('the old name inside a string, or a hidden character, keeps a site open', () => {
    const renames = [{ from: 'loadConfig', to: 'readConfig', files: ['src/a.ts'] }];
    assert.deepEqual(renameSites('src/a.ts', patchOf(['log("loadConfig failed");', 'x();'], ['log("readConfig failed");', 'x();']), renames), []);
    assert.deepEqual(renameSites('src/a.ts', patchOf(['loadConfig(a);\u200B', 'x();'], ['readConfig(a);\u200B', 'x();']), renames), []);
    assert.equal(renameSites('src/a.ts', patchOf(['loadConfig(a); // loadConfig', 'x();'], ['readConfig(a); // readConfig', 'x();']), renames).length, 1);
    // A space changed too: another edit.
    assert.deepEqual(renameSites('src/a.ts', patchOf(['loadConfig(a);', 'x();'], ['readConfig( a);', 'x();']), renames), []);
  });

  void test('a security-sensitive file never folds a site, and a code block kept open by a safety rule stays code', () => {
    const renames = [{ from: 'loadConfig', to: 'readConfig', files: ['src/a.ts', '.github/workflows/ci.yml', 'src/auth/token.ts'] }];
    assert.deepEqual(renameSites('.github/workflows/ci.yml', patchOf(['loadConfig(a);', 'x'], ['readConfig(a);', 'x']), renames), []);
    assert.deepEqual(renameSites('src/auth/token.ts', patchOf(['loadConfig(a);', 'x'], ['readConfig(a);', 'x']), renames), []);
    const sites = renameSites('src/a.ts', patchOf(['loadConfig(a);', 'x'], ['readConfig(a);', 'x']), renames);
    assert.equal(sites.length, 1);
    const kept = withRenameSites([{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, kind: 'code', reason: 'hidden-characters', plainRows: true }], sites);
    assert.equal(kept[0].kind, 'code');
  });

  void test('a name renamed two ways, two names renamed into one, short names and keywords prove nothing', () => {
    assert.deepEqual(provenRenames([{ from: 'loadAll', to: 'readAll' }], [{ from: 'loadAll', to: 'fetchAll' }]), []);
    assert.deepEqual(provenRenames([{ from: 'loadA', to: 'loadAll' }, { from: 'loadB', to: 'loadAll' }]), []);
    assert.deepEqual(provenRenames([{ from: 'id', to: 'key' }]), []);
    assert.deepEqual(provenRenames([{ from: 'default', to: 'fallback' }]), []);
    // A changed call is not a declaration: it proves no rename.
    const one = (path: string, before: string, after: string) => declarationRenames([{ path, patch: patchOf([before], [after]) }]);
    assert.deepEqual(one('a.ts', '  const x = loadConfig(p);', '  const x = readConfig(p);'), []);
    assert.deepEqual(one('a.py', 'def load_config(path):', 'def read_config(path):'), [{ from: 'load_config', to: 'read_config', files: ['a.py'] }]);
    assert.deepEqual(one('a.rs', 'pub fn load_config(path: &str) -> Config {', 'pub fn read_config(path: &str) -> Config {'), [{ from: 'load_config', to: 'read_config', files: ['a.rs'] }]);
  });

  void test('a local, a nested function, a method or a call before a block proves no rename', () => {
    const one = (before: string, after: string) => declarationRenames([{ path: 'src/a.ts', patch: patchOf([before], [after]) }]);
    assert.deepEqual(one('  const data = load(path);', '  const rows = load(path);'), [], 'An indented local');
    assert.deepEqual(one('    function loadAll() {', '    function readAll() {'), [], 'A nested function');
    assert.deepEqual(one('    public Config LoadConfig(string path)', '    public Config ReadConfig(string path)'), [], 'A method');
    assert.deepEqual(one('loadAll(items) {', 'readAll(items) {'), [], 'The method shorthand, which also reads a call before a block');
    assert.deepEqual(one('export const data = load(path);', 'export const rows = load(path);'), [{ from: 'data', to: 'rows', files: ['src/a.ts'] }]);
  });

  void test('a site folds only in the declaring file, or in one whose changed import names the name from it', () => {
    const renames = provenRenames(declarationRenames([{ path: 'src/a.ts', patch: patchOf(['export const data = load();'], ['export const rows = load();']) }]));
    // Another file's own `data`: no import of it from a.ts.
    assert.deepEqual(renameSites('src/b.ts', patchOf(['function f() {', '  return data;', '}'], ['function f() {', '  return rows;', '}']), renames), []);
    // An import from another module of the same name.
    const via = (module: string) =>
      renameSites('src/c.ts', patchOf([`import { data } from '${module}';`, '', 'export const n = data.length;'], [`import { rows } from '${module}';`, '', 'export const n = rows.length;']), renames);
    assert.deepEqual(via('./other'), []);
    assert.deepEqual(
      via('./a').map((site) => site.newStart),
      [1, 3]
    );
    // In the declaring file, a use folds; the declaration stays open.
    const own = renameSites('src/a.ts', patchOf(['export const data = load();', '', 'use(data);'], ['export const rows = load();', '', 'use(rows);']), renames);
    assert.deepEqual(
      own.map((site) => site.newStart),
      [3]
    );
  });

  void test('a property, shorthand, keyword argument or JSX attribute name never folds, nor a site where the name is also a parameter or local', () => {
    const renames = [{ from: 'loadAll', to: 'readAll', files: ['src/a.ts'] }];
    const site = (before: string, after: string) => renameSites('src/a.ts', patchOf(['x();', before, 'y();'], ['x();', after, 'y();']), renames);
    for (const [before, after] of [
      ['export const api = { loadAll };', 'export const api = { readAll };'],
      ['export const api = { loadAll: loadAll };', 'export const api = { readAll: readAll };'],
      ['const { loadAll, b } = api;', 'const { readAll, b } = api;'],
      ['run(loadAll=1)', 'run(readAll=1)'],
      ['export const v = <List loadAll={x} />;', 'export const v = <List readAll={x} />;'],
    ])
      assert.deepEqual(site(before, after), [], before);
    assert.equal(site('export const all = loadAll();', 'export const all = readAll();').length, 1);
    // An import's braces name the import: it folds.
    assert.equal(site("import { loadAll } from './a';", "import { readAll } from './a';").length, 1);

    // a.ts renames `load`, and also binds `load` as a parameter: that use is the parameter, not the function.
    const shadow = [{ from: 'load', to: 'readAll', files: ['src/a.ts'] }];
    const before = ['export function load(): Data {', '  return fetchData();', '}', '', 'export function run(load: Loader) {', '  return load();', '}'];
    const after = ['export function readAll(): Data {', '  return fetchData();', '}', '', 'export function run(load: Loader) {', '  return readAll();', '}'];
    assert.deepEqual(renameSites('src/a.ts', patchOf(before, after), shadow), []);
    const local = (name: string) => [`  const ${name} = pick();`, '  use(load);'];
    assert.deepEqual(renameSites('src/a.ts', patchOf(['function f() {', ...local('load'), '}'], ['function f() {', '  const load = pick();', '  use(readAll);', '}']), shadow), []);
    assert.deepEqual(renameSites('src/a.ts', patchOf(['function f() {', '  const readAll = pick();', '  use(load);', '}'], ['function f() {', '  const readAll = pick();', '  use(readAll);', '}']), shadow), []);
  });

  void test('an import reaches a declaring file only by a relative path from the importing file, never by a package name', () => {
    const renames = [{ from: 'load', to: 'readAll', files: ['src/utils.ts', 'lib/store/index.ts', 'pkg/config.py'] }];
    const use = (path: string, before: string, after: string) => renameSites(path, patchOf([before, '', 'export const v = load();'], [after, '', 'export const v = readAll();']), renames).length > 0;
    assert.equal(use('src/use.ts', "import { load } from './utils';", "import { readAll } from './utils';"), true);
    assert.equal(use('src/deep/use.ts', "import { load } from '../utils.js';", "import { readAll } from '../utils.js';"), true);
    assert.equal(use('lib/use.ts', "import { load } from './store';", "import { readAll } from './store';"), true, 'An index file’s folder');
    assert.equal(use('src/use.ts', "import { load } from 'vendor-sdk/utils';", "import { readAll } from 'vendor-sdk/utils';"), false, 'A package of the same name');
    assert.equal(use('lib/use.ts', "import { load } from './utils';", "import { readAll } from './utils';"), false, 'lib/utils is another file');
    const py = (before: string, after: string) => renameSites('pkg/use.py', patchOf([before, '', 'v = load()'], [after, '', 'v = readAll()']), renames).length > 0;
    assert.equal(py('from .config import load', 'from .config import readAll'), true);
    assert.equal(py('from pkg.config import load', 'from pkg.config import readAll'), false, 'An absolute module names no file here');
  });

  void test('a name read on a receiver never folds: it may be another method of the same name', () => {
    const renames = [{ from: 'load', to: 'readAll', files: ['src/cache.ts'] }];
    for (const [before, after] of [
      ['  return this.cache.load(key);', '  return this.cache.readAll(key);'],
      ['  return cache?.load(key);', '  return cache?.readAll(key);'],
      ['  return cache->load(key);', '  return cache->readAll(key);'],
      ['  return Cache::load(key);', '  return Cache::readAll(key);'],
    ])
      assert.deepEqual(renameSites('src/cache.ts', patchOf(['function f() {', before, '}'], ['function f() {', after, '}']), renames), [], before);
    assert.equal(renameSites('src/cache.ts', patchOf(['function f() {', '  return load(key);', '}'], ['function f() {', '  return readAll(key);', '}']), renames).length, 1);
  });

  void test('a row inside a multi-line string or comment never folds: the trees say so, and a block they did not read stays open', async () => {
    const compare = async (path: string, before: string[], after: string[]) =>
      (await engine.noise(syntaxLanguage(path) as SyntaxLanguage, text(after), hunksOf(text(before), text(after)))).blocks;
    const ts = await compare(
      'src/a.ts',
      ['const help = `', 'Run loadConfig first,', 'then start.', '`;', '', 'export const c = loadConfig(path);'],
      ['const help = `', 'Run readConfig first,', 'then start.', '`;', '', 'export const c = readConfig(path);']
    );
    assert.deepEqual(
      ts.map((block) => [block.newStart, !!block.plainRows]),
      [
        [2, false],
        [6, true],
      ]
    );
    const py = await compare(
      'src/a.py',
      ['HELP = """', 'Run load_config first,', 'then start.', '"""', '', 'c = load_config(path)'],
      ['HELP = """', 'Run read_config first,', 'then start.', '"""', '', 'c = read_config(path)']
    );
    assert.deepEqual(
      py.map((block) => [block.newStart, !!block.plainRows]),
      [
        [2, false],
        [6, true],
      ]
    );
    const comment = await compare('src/b.ts', ['/*', ' * Call loadConfig first.', ' */', 'x();'], ['/*', ' * Call readConfig first.', ' */', 'x();']);
    assert.equal(comment[0].plainRows, undefined);
    // The patch alone reads the string's row as code; the block stays code without the trees' word.
    const renames = [{ from: 'loadConfig', to: 'readConfig', files: ['src/a.ts'] }];
    const patch = patchOf(['const help = `', 'Run loadConfig first,', 'then start.', '`;'], ['const help = `', 'Run readConfig first,', 'then start.', '`;']);
    const sites = renameSites('src/a.ts', patch, renames);
    assert.equal(sites.length, 1);
    assert.deepEqual(
      withRenameSites(ts.slice(0, 1), sites).map((block) => block.kind),
      ['code']
    );
    assert.deepEqual(
      withRenameSites([{ oldStart: 2, oldCount: 1, newStart: 2, newCount: 1, kind: 'code', reason: 'tokens' }], sites).map((block) => block.kind),
      ['code'],
      'A block the trees did not read stays open'
    );
  });
});

// ── The view ────────────────────────────────────────────────────────────────

void describe('moved blocks: the note and the dimmed lines', () => {
  const mark = (over: Partial<MoveMark>): MoveMark => ({
    side: 'after',
    kind: 'block',
    name: '',
    label: '',
    start: 12,
    end: 17,
    signatureEnd: 12,
    other: { file: 'k', url: 'pr', headSha: 'h', path: 'src/flush.ts', diffPath: 'src/flush.ts', side: 'before', kind: 'block', name: '', label: '', start: 7, end: 12, signatureEnd: 7 },
    sameFile: false,
    exact: true,
    renamed: false,
    similarity: 1,
    commentsChanged: false,
    edits: { changed: [14], kept: [12, 13, 15, 16, 17] },
    block: { kind: 'move' },
    ...over,
  });

  void test('a block says it is lines, an extract or inline names its function, and only kept lines dim', () => {
    assert.equal(moveWords(mark({}), []).verb, 'Lines moved from');
    assert.equal(moveWords(mark({ side: 'before' }), []).verb, 'Lines moved to');
    assert.equal(moveWords(mark({ block: { kind: 'extract', here: 'applyBatch()', there: 'flush()' } }), []).verb, 'Extracted from');
    assert.equal(moveWords(mark({ side: 'before', block: { kind: 'inline', here: 'helper()', there: 'run()' } }), []).verb, 'Inlined into');
    assert.equal(moveWords(mark({}), []).place, 'src/flush.ts:7');
    assert.deepEqual([...movedLineKeys([mark({})])], ['a12', 'a13', 'a15', 'a16', 'a17']);
  });

  void test("a moved block's marks win on the lines it edited; elsewhere a line the comparison marked keeps its own", () => {
    const own = { key: 't1', lines: new Map<string, [number, number, number]>([['a14', [10, 0, 2]], ['a16', [6, 0, 1]]]) };
    // Line 14 is the move's edit (`edits.changed`); 16 is not.
    const marks = [mark({ tokens: [[14, [10, 3, 5]], [15, [8, 1, 2]], [16, [6, 2, 4]]] })];
    const merged = withMoveTokens(own, marks);
    assert.ok(merged);
    assert.deepEqual(merged.lines.get('a14'), [10, 3, 5], 'The move paired line 14 with the line it came from');
    assert.deepEqual(merged.lines.get('a15'), [8, 1, 2]);
    assert.deepEqual(merged.lines.get('a16'), [6, 0, 1], 'Not an edit of the move: the comparison keeps it');
    assert.notEqual(merged.key, own.key);
    assert.equal(withMoveTokens(own, [mark({})]), own);
  });

  void test('pair marks cover the changed words, and a rewrite gets none', () => {
    assert.deepEqual(pairMarks('total += weight * 2;', 'total += weight * 3;'), [
      [20, 18, 19],
      [20, 18, 19],
    ]);
    assert.deepEqual(pairMarks('alpha beta gamma', 'one two three'), [[16], [13]]);
  });
});

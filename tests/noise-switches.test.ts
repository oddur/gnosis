import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  BLOCK_SWITCHES,
  DEFAULT_SWITCHES,
  NOISE_SWITCHES,
  NO_SWITCHES,
  blockSwitches,
  fallbackSwitches,
  hiddenBy,
  legacySwitches,
  noiseSwitchesOf,
  ownSwitchesAfter,
  quietSwitches,
  savedSwitches,
  switchesLabel,
} from '../lib/noise-switches';

void describe('noise switches', () => {
  void test('each switch has a stable key, a label, a one-line description and a tooltip', () => {
    const keys = NOISE_SWITCHES.map((info) => info.key);
    assert.deepEqual(keys, [
      'diff.hide.whitespace',
      'diff.hide.line-breaks',
      'diff.hide.quotes',
      'diff.hide.trailing-commas',
      'diff.hide.semicolons',
      'diff.hide.comments',
      'diff.hide.imports',
      'diff.hide.import-reorder',
      'diff.hide.import-order',
      'diff.hide.renames',
      'diff.hide.dependency-bumps',
      'diff.hide.moved',
      'diff.hide.generated',
    ]);
    for (const info of NOISE_SWITCHES) {
      assert.ok(info.label && info.description && info.detail, info.id);
      assert.ok(!info.description.includes('\n'), `${info.id}: one line`);
    }
  });
  void test('the old toggles map onto the switches, so existing readers see what they saw', () => {
    assert.deepEqual(DEFAULT_SWITCHES, {
      whitespace: true,
      'line-breaks': true,
      quotes: true,
      commas: true,
      semicolons: true,
      comments: false,
      imports: false,
      // Order never changes the program in Rust, Java, C# and Go; it can in JS, TS and Python.
      reorder: true,
      'import-order': false,
      // Off by default: rename sites are matched by text, not by binding.
      renames: false,
      // A lockfile's bumps fold under its summary; what matters for security stays open.
      dependencies: true,
      moves: true,
      generated: false,
    });
    const off = legacySwitches({ hideWhitespace: false, hideFormatting: false });
    assert.equal(off.whitespace || off['line-breaks'] || off.quotes || off.commas || off.semicolons, false);
    const spacesOnly = legacySwitches({ hideWhitespace: true, hideFormatting: false });
    assert.equal(spacesOnly.whitespace && spacesOnly['line-breaks'], true);
    assert.equal(spacesOnly.quotes || spacesOnly.commas || spacesOnly.semicolons, false);
    assert.equal(legacySwitches({ hideComments: true, hideImports: true }).comments, true);
    assert.equal(legacySwitches({ hideComments: true, hideImports: true }).imports, true);
  });
  void test('saved switches come before the old toggles, and a repository’s before both', () => {
    assert.equal(noiseSwitchesOf({ hideWhitespace: true, hide: { 'diff.hide.whitespace': false } }).whitespace, false);
    assert.equal(noiseSwitchesOf({ hide: { 'diff.hide.generated': false } }, { 'diff.hide.generated': true }).generated, true);
    assert.equal(noiseSwitchesOf({}, { 'diff.hide.unknown': true }).generated, false, 'Unknown keys change nothing');
    assert.deepEqual(noiseSwitchesOf({ hide: savedSwitches(NO_SWITCHES) }), NO_SWITCHES);
  });
  void test('a change shown with a repository’s switches never saves them as the reader’s own', () => {
    const appearance = { hide: savedSwitches({ ...DEFAULT_SWITCHES, generated: false }) };
    const repository = { 'diff.hide.generated': true };
    const shown = noiseSwitchesOf(appearance, repository);
    const saved = ownSwitchesAfter({ ...shown, comments: true }, appearance, repository);
    assert.equal(saved['diff.hide.comments'], true);
    assert.equal(saved['diff.hide.generated'], false, 'The repository’s value stays the repository’s');
  });
});

void describe('which switches a quiet block names', () => {
  void test('spaces and indentation, or line breaks', () => {
    assert.deepEqual(quietSwitches('whitespace', ['f(a);'], ['  f(a);']), ['whitespace']);
    assert.deepEqual(quietSwitches('whitespace', ['a = 1', 'b = 2'], ['a = 1', '', 'b = 2']), ['whitespace'], 'A blank line is spacing');
    assert.deepEqual(quietSwitches('whitespace', ['f(a, b);'], ['f(', '  a,', '  b', ');']), ['line-breaks']);
  });
  void test('formatting names the equivalences that explain it', () => {
    assert.deepEqual(quietSwitches('formatting', ["x = 'a';"], ['x = "a";']), ['quotes']);
    assert.deepEqual(quietSwitches('formatting', ['x = 1_000;'], ['x = 1000;']), ['quotes'], 'Number spelling goes with quote style');
    assert.deepEqual(quietSwitches('formatting', ['f(a, b)'], ['f(a, b,)']), ['commas']);
    assert.deepEqual(quietSwitches('formatting', ['  b'], ['  b,']), ['commas'], 'A trailing comma before an unchanged closing line');
    assert.deepEqual(quietSwitches('formatting', ['const a = 1'], ['const a = 1;']), ['semicolons']);
    assert.deepEqual(quietSwitches('formatting', ['if (a) b();'], ['if (a) { b(); }']), ['semicolons'], 'Braces around one statement');
    assert.deepEqual(quietSwitches('formatting', ["f('a', b)"], ['f(', '  "a",', '  b,', ')']), ['line-breaks', 'quotes', 'commas']);
  });
  void test('a block it cannot read names every switch it could be: it hides only when all are on', () => {
    const unknown = quietSwitches('formatting', ['<p>hi  there</p>'], ['<p>hi there</p>']);
    assert.deepEqual(unknown, ['whitespace', 'line-breaks', 'quotes', 'commas', 'semicolons']);
    assert.equal(hiddenBy({ kind: 'formatting', switches: unknown }, { ...NO_SWITCHES, quotes: true }), false);
    assert.deepEqual(quietSwitches('formatting-comments', ['a'], ['b']), ['whitespace', 'line-breaks', 'quotes', 'commas', 'semicolons', 'comments']);
    assert.deepEqual(quietSwitches('whitespace-comments', ['a'], ['b']), ['whitespace', 'line-breaks', 'comments']);
    assert.deepEqual(quietSwitches('code', ['a'], ['b']), []);
  });
  void test('an older result without switches reads them from its kind', () => {
    assert.deepEqual(fallbackSwitches('whitespace'), ['whitespace', 'line-breaks']);
    assert.deepEqual(blockSwitches({ kind: 'imports' }), ['imports']);
    assert.deepEqual(blockSwitches({ kind: 'code', switches: ['quotes'] }), [], 'Code names nothing');
    for (const kind of ['whitespace', 'formatting', 'comments', 'whitespace-comments', 'formatting-comments', 'imports'] as const)
      assert.ok(fallbackSwitches(kind).every((id) => BLOCK_SWITCHES.includes(id)));
  });
  void test('labels name the switches in their order', () => {
    assert.equal(switchesLabel(['commas', 'line-breaks']), 'Line breaks and trailing commas');
    assert.equal(switchesLabel(['comments']), 'Comments only');
    assert.equal(switchesLabel(['imports', 'whitespace', 'comments']), 'Spaces, comments and imports');
  });
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  NERD_FONT_SAMPLE,
  cellSpacing,
  clampTerminalFontSize,
  clampTerminalLineHeight,
  cleanFamily,
  terminalFont,
  terminalFontLoads,
  terminalFontSettings,
  terminalZoomShortcut,
  zoomedSize,
} from '../lib/terminal-font';

const CODE = "'JetBrains Mono', ui-monospace, 'Cascadia Code', 'Fira Code', monospace";

void test('Same as code font: the code font leads, the symbols font follows it, then the rest of the code list', () => {
  const font = terminalFont(terminalFontSettings({}), CODE);
  assert.equal(
    font.family,
    "'JetBrains Mono', 'Symbols Nerd Font Mono', ui-monospace, 'Cascadia Code', 'Fira Code', monospace"
  );
  assert.equal(font.primary, 'JetBrains Mono');
  assert.equal(font.size, 13);
  assert.equal(font.lineHeight, 1.2);
  // Another code font (lib/code-font.ts sets `'Fira Code', 'JetBrains Mono', ui-monospace, monospace`).
  assert.equal(
    terminalFont(terminalFontSettings({}), "'Fira Code', 'JetBrains Mono', ui-monospace, monospace").family,
    "'Fira Code', 'Symbols Nerd Font Mono', 'JetBrains Mono', ui-monospace, monospace"
  );
});

void test('A chosen family leads, with the symbols font and the code font as fallbacks, each named once', () => {
  const font = terminalFont(terminalFontSettings({ terminalFont: { family: 'MesloLGS NF' } }), CODE);
  assert.equal(
    font.family,
    "'MesloLGS NF', 'Symbols Nerd Font Mono', 'JetBrains Mono', ui-monospace, 'Cascadia Code', 'Fira Code', monospace"
  );
  assert.equal(font.primary, 'MesloLGS NF');
  // Typed with quotes, or naming a family already in the code list: no duplicate, no broken quoting.
  assert.equal(
    terminalFont(terminalFontSettings({ terminalFont: { family: ' "fira code" ' } }), CODE).family,
    "'fira code', 'Symbols Nerd Font Mono', 'JetBrains Mono', ui-monospace, 'Cascadia Code', monospace"
  );
  // A Nerd Font of its own still gets the symbols fallback after it; it is simply not needed.
  assert.match(
    terminalFont(terminalFontSettings({ terminalFont: { family: 'JetBrainsMono Nerd Font' } }), CODE).family,
    /^'JetBrainsMono Nerd Font', 'Symbols Nerd Font Mono', /
  );
  // No code font list at all (a page without the token): monospace is the last resort.
  assert.equal(terminalFont(terminalFontSettings({}), '').family, "'Symbols Nerd Font Mono', monospace");
});

void test('A typed family loses CSS punctuation, so it cannot end the font declaration', () => {
  assert.equal(cleanFamily("Evil'; } body { color: red"), 'Evil body color: red');
  assert.equal(cleanFamily('  Iosevka   Term  '), 'Iosevka Term');
  assert.equal(cleanFamily('Hack, Menlo'), 'Hack, Menlo');
  assert.equal(cleanFamily(42), '');
  assert.equal(cleanFamily('x'.repeat(300)).length, 100);
});

void test('Size is a whole number from 9 to 24 and line height 1 to 2 in steps of 0.05; anything else is the default', () => {
  assert.equal(clampTerminalFontSize(13), 13);
  assert.equal(clampTerminalFontSize(3), 9);
  assert.equal(clampTerminalFontSize(99), 24);
  assert.equal(clampTerminalFontSize(14.6), 15);
  assert.equal(clampTerminalFontSize('16'), 16);
  assert.equal(clampTerminalFontSize(undefined), 13);
  assert.equal(clampTerminalFontSize('big'), 13);
  assert.equal(clampTerminalLineHeight(1.2), 1.2);
  assert.equal(clampTerminalLineHeight(0.5), 1);
  assert.equal(clampTerminalLineHeight(5), 2);
  assert.equal(clampTerminalLineHeight(1.333), 1.35);
  assert.equal(clampTerminalLineHeight(Number.NaN), 1.2);
  assert.deepEqual(terminalFontSettings({ terminalFont: { family: 'Hack', size: 40, lineHeight: 0 } }), {
    family: 'Hack',
    size: 24,
    lineHeight: 1,
  });
  assert.deepEqual(terminalFontSettings(null), { family: '', size: 13, lineHeight: 1.2 });
  assert.deepEqual(terminalFontSettings({ terminalFont: 'Hack' }), { family: '', size: 13, lineHeight: 1.2 });
});

void test('The terminal waits for its family in regular and bold, and for the symbols font with an icon', () => {
  const font = terminalFont(terminalFontSettings({ terminalFont: { size: 15 } }), CODE);
  assert.deepEqual(terminalFontLoads(font), [
    ["15px 'JetBrains Mono'", 'W'],
    ["bold 15px 'JetBrains Mono'", 'W'],
    ["15px 'Symbols Nerd Font Mono'", NERD_FONT_SAMPLE],
  ]);
  assert.match(NERD_FONT_SAMPLE, /[\uE000-\uF8FF]/, 'the sample holds icons');
});

void test('Under WebGL a cell gets the device pixel its floor drops, so a glyph is never wider than its cell', () => {
  // JetBrains Mono at 13 px is 7.8 px wide: 7 px cells at 1x, 15 device pixels at 2x, without the extra pixel.
  assert.equal(cellSpacing(7.8, 1), 1);
  assert.equal(cellSpacing(7.8, 2), 1);
  assert.equal(cellSpacing(8, 1), 0);
  assert.equal(cellSpacing(7.5, 2), 0);
  assert.equal(cellSpacing(7.9999999, 1), 0);
  assert.equal(cellSpacing(0, 2), 0);
});

void test('⌘+ / ⌘− / ⌘0 zoom a terminal on macOS, Control elsewhere; other modifiers leave the keys alone', () => {
  const key = (key: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey', boolean>> = {}) => ({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...mods,
  });
  assert.equal(terminalZoomShortcut(key('=', { metaKey: true }), true), 'in');
  assert.equal(terminalZoomShortcut(key('+', { metaKey: true }), true), 'in');
  assert.equal(terminalZoomShortcut(key('-', { metaKey: true }), true), 'out');
  assert.equal(terminalZoomShortcut(key('0', { metaKey: true }), true), 'reset');
  assert.equal(terminalZoomShortcut(key('0', { ctrlKey: true }), true), undefined, 'Control-0 is the shell’s on macOS');
  assert.equal(terminalZoomShortcut(key('=', { metaKey: true, altKey: true }), true), undefined);
  assert.equal(terminalZoomShortcut(key('=', { ctrlKey: true }), false), 'in');
  assert.equal(terminalZoomShortcut(key('-', { ctrlKey: true }), false), 'out');
  assert.equal(terminalZoomShortcut(key('=', { metaKey: true }), false), undefined);
  assert.equal(terminalZoomShortcut(key('k', { metaKey: true }), true), undefined);
  // Control-_ is undo in readline, zsh and Emacs: it reaches the shell.
  assert.equal(terminalZoomShortcut(key('_', { ctrlKey: true }), false), undefined);
  assert.equal(terminalZoomShortcut(key('_', { metaKey: true }), true), undefined);
  assert.equal(zoomedSize(13, 'in'), 14);
  assert.equal(zoomedSize(24, 'in'), 24);
  assert.equal(zoomedSize(9, 'out'), 9);
  assert.equal(zoomedSize(20, 'reset'), 13);
});

/**
 * The worktree terminal's font (Settings › Integrations › Terminal, docs/terminal.md): a family, or the code font when
 * none is chosen, its size and its line height. The bundled Symbols Nerd Font Mono (src/terminal-fonts.css) follows
 * the chosen family, so a prompt's or an editor's icons draw without a Nerd Font installed.
 */

/** What preferences.json keeps under `terminalFont`. An empty or missing family means "Same as code font". */
export interface TerminalFontPreferences {
  family?: string;
  size?: number;
  lineHeight?: number;
}

export interface TerminalFontSettings {
  /** The family the reader chose, as typed; '' for the code font. */
  family: string;
  size: number;
  lineHeight: number;
}

/** The font a terminal draws with: a CSS family list, and the one family it loads and measures. */
export interface TerminalFont {
  /** The CSS font-family list: the chosen family, the symbols fallback, then the code font's list. */
  family: string;
  /** The family the terminal waits for before it measures its cells (unquoted). */
  primary: string;
  size: number;
  lineHeight: number;
}

export const TERMINAL_FONT_SIZE = { min: 9, max: 24, default: 13 } as const;
export const TERMINAL_LINE_HEIGHT = { min: 1, max: 2, default: 1.2, step: 0.05 } as const;
/** Bundled (src/terminal-fonts.css); used for the glyphs the chosen family lacks, such as Nerd Font icons. */
export const SYMBOLS_FONT_FAMILY = 'Symbols Nerd Font Mono';
/** A few Nerd Font icons (folder, branch, GitHub, Node, bolt, Powerline arrow), for loading and the preview. */
export const NERD_FONT_SAMPLE = '\uf07c \ue725 \uf09b \ue718 \uf0e7 \ue0b0';
/** A family name is a short label: anything longer, or with CSS punctuation, is not one. */
const FAMILY_LIMIT = 100;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const number = (value: unknown) => (typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN);

/** A whole size from 9 to 24; anything else is the default 13. */
export function clampTerminalFontSize(value: unknown): number {
  const size = number(value);
  return Number.isFinite(size) ? clamp(Math.round(size), TERMINAL_FONT_SIZE.min, TERMINAL_FONT_SIZE.max) : TERMINAL_FONT_SIZE.default;
}

/** From 1 to 2 in steps of 0.05; anything else is the default 1.2. */
export function clampTerminalLineHeight(value: unknown): number {
  const height = number(value);
  if (!Number.isFinite(height)) return TERMINAL_LINE_HEIGHT.default;
  const stepped = Math.round(height / TERMINAL_LINE_HEIGHT.step) * TERMINAL_LINE_HEIGHT.step;
  return Number(clamp(stepped, TERMINAL_LINE_HEIGHT.min, TERMINAL_LINE_HEIGHT.max).toFixed(2));
}

/** One family name as typed: without quotes, CSS punctuation or extra spaces. Several names keep their commas. */
export function cleanFamily(value: unknown): string {
  if (typeof value !== 'string') return '';
  return splitFamilies(value).join(', ').slice(0, FAMILY_LIMIT);
}

export function terminalFontSettings(preferences: unknown): TerminalFontSettings {
  const saved =
    preferences && typeof preferences === 'object'
      ? (preferences as { terminalFont?: unknown }).terminalFont
      : undefined;
  const font = saved && typeof saved === 'object' ? (saved as TerminalFontPreferences) : {};
  return {
    family: cleanFamily(font.family),
    size: clampTerminalFontSize(font.size),
    lineHeight: clampTerminalLineHeight(font.lineHeight),
  };
}

/** The names in a CSS family list, unquoted; quotes, semicolons and braces are dropped. */
export function splitFamilies(list: string): string[] {
  return list
    .split(',')
    .map((name) => name.replace(/["';{}()<>\\]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

const GENERIC = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-monospace',
  'ui-serif',
  'ui-sans-serif',
  'ui-rounded',
  'math',
  'emoji',
  'fangsong',
]);
/** A name as CSS wants it: generic families bare, every other name quoted. */
const cssName = (name: string) => (GENERIC.has(name.toLowerCase()) ? name : `'${name}'`);

/**
 * The family list a terminal draws with: the chosen family (or the code font's first), the bundled symbols font, then
 * the rest of the code font's list as the fallback. `codeFonts` is the page's `--font-mono`.
 */
export function terminalFont(settings: TerminalFontSettings, codeFonts: string): TerminalFont {
  const code = splitFamilies(codeFonts);
  const chosen = splitFamilies(settings.family);
  const lead = chosen.length ? chosen : code.slice(0, 1);
  const names: string[] = [];
  for (const name of [...lead, SYMBOLS_FONT_FAMILY, ...code, 'monospace'])
    if (!names.some((seen) => seen.toLowerCase() === name.toLowerCase())) names.push(name);
  return {
    family: names.map(cssName).join(', '),
    primary: lead[0] ?? 'monospace',
    size: settings.size,
    lineHeight: settings.lineHeight,
  };
}

export type TerminalZoom = 'in' | 'out' | 'reset';

/**
 * ⌘+ / ⌘− / ⌘0 (Control on Windows and Linux) in a focused terminal: its font size, not the page's zoom. ⌘= counts
 * as ⌘+, as it does for the page zoom, since + needs Shift on most layouts.
 */
export function terminalZoomShortcut(
  event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean },
  mac: boolean
): TerminalZoom | undefined {
  if (event.altKey || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return undefined;
  if (event.key === '=' || event.key === '+') return 'in';
  // Not '_': Control-_ is undo in readline, zsh and Emacs, and stays the shell's.
  if (event.key === '-') return 'out';
  if (event.key === '0') return 'reset';
  return undefined;
}

export function zoomedSize(size: number, zoom: TerminalZoom): number {
  if (zoom === 'reset') return TERMINAL_FONT_SIZE.default;
  return clampTerminalFontSize(size + (zoom === 'in' ? 1 : -1));
}

/** Monospace fonts often installed, offered when the system's font list cannot be read. */
export const COMMON_MONOSPACE_FONTS = [
  'JetBrains Mono',
  'JetBrainsMono Nerd Font',
  'JetBrainsMono Nerd Font Mono',
  'MesloLGS NF',
  'MesloLGS Nerd Font',
  'FiraCode Nerd Font',
  'Hack Nerd Font',
  'CaskaydiaCove Nerd Font',
  'SF Mono',
  'Menlo',
  'Monaco',
  'Fira Code',
  'Cascadia Code',
  'Cascadia Mono',
  'Source Code Pro',
  'Iosevka',
  'Iosevka Term',
  'IBM Plex Mono',
  'Ubuntu Mono',
  'DejaVu Sans Mono',
  'Consolas',
  'Courier New',
] as const;

/** A family name for a CSS font shorthand: generic families bare, the rest quoted. */
export const cssFamilyName = (name: string) => cssName(name);

/**
 * The fonts a terminal waits for before it measures its cells, as `document.fonts.load` arguments: the family in its
 * regular and bold weights, and the symbols font for its icons (it covers only them, so it loads only for them).
 */
export function terminalFontLoads(font: TerminalFont): [font: string, text: string][] {
  const family = cssName(font.primary);
  return [
    [`${font.size}px ${family}`, 'W'],
    [`bold ${font.size}px ${family}`, 'W'],
    [`${font.size}px ${cssName(SYMBOLS_FONT_FAMILY)}`, NERD_FONT_SAMPLE],
  ];
}

/**
 * xterm's WebGL renderer floors a cell to whole device pixels, so a 7.8 px glyph gets a 7 px cell at 1x (letters crowd)
 * and a 7.5 px one at 2x. The extra device pixel, added as letter spacing, makes the cell at least as wide as the glyph.
 */
export function cellSpacing(charWidth: number, devicePixelRatio: number): number {
  const width = charWidth * devicePixelRatio;
  if (!(width > 0)) return 0;
  return Math.max(0, Math.ceil(width - 1e-3) - Math.floor(width + 1e-3));
}

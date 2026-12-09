/**
 * The worktree terminal's screen, behind a small interface (docs/terminal.md): the drawer talks to this, never to
 * xterm.js directly, so another renderer (a libghostty-vt one, say) can replace it without touching the PTY protocol or
 * the drawer.
 */
export interface TerminalTheme {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  /** The 16 ANSI colours: black, red, green, yellow, blue, magenta, cyan, white, then their bright forms. */
  ansi: string[];
  fontFamily: string;
  fontSize: number;
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalView {
  /** Which renderer drew it: WebGL, or the DOM when WebGL is unavailable or its context was lost. */
  readonly renderer: 'webgl' | 'dom';
  /** Draws output; `done` runs once it is parsed, and any reply the terminal sent to it has gone out. */
  write(data: string, done?: () => void): void;
  /** Fits the grid to the element; the new size, or undefined while the element has no size (hidden). */
  fit(): TerminalSize | undefined;
  focus(): void;
  /** The text on screen and in the scrollback, a wrapped line joined back into one. */
  text(): string;
  setTheme(theme: TerminalTheme): void;
  /** Keystrokes and pastes, encoded for the PTY. */
  onInput(listener: (data: string) => void): () => void;
  dispose(): void;
}

export interface TerminalViewOptions {
  theme: TerminalTheme;
  /** Keys the page keeps (the drawer toggle): the terminal neither sends nor swallows them. */
  passThrough: (event: KeyboardEvent) => boolean;
}

export type CreateTerminalView = (element: HTMLElement, options: TerminalViewOptions) => TerminalView;

const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const;

/**
 * The terminal's colours from Gnosis's tokens (`--terminal-*` in src/tokens.css, light and dark), read from the
 * drawer so they follow the theme it is drawn in.
 */
export function terminalTheme(element: Element): TerminalTheme {
  const style = getComputedStyle(element);
  const token = (name: string, fallback: string) => style.getPropertyValue(`--terminal-${name}`).trim() || fallback;
  const foreground = token('foreground', '#e3e7ef');
  const ansi = [
    ...ANSI_NAMES.map((name) => token(name, foreground)),
    ...ANSI_NAMES.map((name) => token(`bright-${name}`, foreground)),
  ];
  const size = parseFloat(style.getPropertyValue('--terminal-font-size')) || 13;
  return {
    background: token('background', '#171a20'),
    foreground,
    cursor: token('cursor', foreground),
    cursorAccent: token('background', '#171a20'),
    selectionBackground: token('selection', '#345fc180'),
    ansi,
    fontFamily: style.getPropertyValue('--font-mono').trim() || 'monospace',
    fontSize: size,
  };
}

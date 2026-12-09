import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import type { CreateTerminalView, TerminalTheme } from './terminal-view';

const xtermTheme = (theme: TerminalTheme): ITheme => {
  const [black, red, green, yellow, blue, magenta, cyan, white, ...bright] = theme.ansi;
  return {
    background: theme.background,
    foreground: theme.foreground,
    cursor: theme.cursor,
    cursorAccent: theme.cursorAccent,
    selectionBackground: theme.selectionBackground,
    black,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white,
    brightBlack: bright[0],
    brightRed: bright[1],
    brightGreen: bright[2],
    brightYellow: bright[3],
    brightBlue: bright[4],
    brightMagenta: bright[5],
    brightCyan: bright[6],
    brightWhite: bright[7],
  };
};

/**
 * xterm.js 6 with its WebGL renderer. Without WebGL, or once its context is lost, xterm's DOM renderer draws instead
 * (xterm.js 6 has no canvas renderer).
 */
export const createXtermView: CreateTerminalView = (element, { theme, passThrough }) => {
  const term = new Terminal({
    theme: xtermTheme(theme),
    fontFamily: theme.fontFamily,
    fontSize: theme.fontSize,
    cursorBlink: true,
    scrollback: 5000,
    allowProposedApi: false,
    macOptionIsMeta: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  // The page's own keys (the drawer toggle) are not the terminal's: xterm neither encodes nor cancels them.
  term.attachCustomKeyEventHandler((event) => !passThrough(event));
  term.open(element);
  let renderer: 'webgl' | 'dom' = 'dom';
  let webgl: WebglAddon | undefined;
  try {
    webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      webgl?.dispose();
      webgl = undefined;
      renderer = 'dom';
      element.dataset.terminalRenderer = 'dom';
    });
    term.loadAddon(webgl);
    renderer = 'webgl';
  } catch {
    webgl = undefined;
  }
  element.dataset.terminalRenderer = renderer;
  return {
    get renderer() {
      return renderer;
    },
    write: (data, done) => term.write(data, done),
    fit() {
      if (!element.clientWidth || !element.clientHeight) return undefined;
      fit.fit();
      return { cols: term.cols, rows: term.rows };
    },
    focus: () => term.focus(),
    text() {
      const buffer = term.buffer.active;
      const lines: string[] = [];
      for (let row = 0; row < buffer.length; row++) {
        const line = buffer.getLine(row);
        if (!line) continue;
        const text = line.translateToString(true);
        if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
        else lines.push(text);
      }
      return lines.join('\n');
    },
    setTheme(next) {
      term.options.theme = xtermTheme(next);
      term.options.fontFamily = next.fontFamily;
      term.options.fontSize = next.fontSize;
    },
    onInput(listener) {
      const subscription = term.onData(listener);
      return () => subscription.dispose();
    },
    dispose() {
      webgl?.dispose();
      term.dispose();
    },
  };
};

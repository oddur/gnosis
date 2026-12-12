import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import '../../src/terminal-fonts.css';
import { cellSpacing, splitFamilies, terminalFontLoads, type TerminalFont } from '../../lib/terminal-font';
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

/** A font that has not loaded by then is drawn with what has; it is measured again once it loads. */
const FONT_LOAD_LIMIT_MS = 3000;

/**
 * Waits for the font's faces. The bundled ones load lazily, only once a family is used, and a renderer that measures
 * before then measures the fallback and keeps that width.
 */
async function loadFont(font: TerminalFont) {
  const fonts = document.fonts as FontFaceSet | undefined;
  if (!fonts?.load) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(terminalFontLoads(font).map(([face, text]) => fonts.load(face, text).catch(() => []))),
    new Promise((resolve) => (timer = setTimeout(resolve, FONT_LOAD_LIMIT_MS))),
  ]);
  clearTimeout(timer);
}

let measureContext: CanvasRenderingContext2D | null | undefined;
/** The width of a W in the font, as xterm measures it (on a canvas), in CSS pixels. */
function charWidth(font: TerminalFont) {
  measureContext ??= document.createElement('canvas').getContext('2d');
  if (!measureContext) return 0;
  measureContext.font = `${font.size}px ${font.family}`;
  return measureContext.measureText('W').width;
}

/**
 * xterm.js 6 with its WebGL renderer. Without WebGL, or once its context is lost, xterm's DOM renderer draws instead
 * (xterm.js 6 has no canvas renderer). The screen opens once its font has loaded, so its cells are measured in it.
 */
export const createXtermView: CreateTerminalView = (element, { theme, font, passThrough, onKey, onGridChange }) => {
  let current = font;
  const term = new Terminal({
    theme: xtermTheme(theme),
    fontFamily: font.family,
    fontSize: font.size,
    lineHeight: font.lineHeight,
    cursorBlink: true,
    scrollback: 5000,
    allowProposedApi: false,
    macOptionIsMeta: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  // The page's own keys (the drawer toggle) are not the terminal's: xterm neither encodes nor cancels them. The font
  // zoom is the terminal's own, and never reaches the shell.
  term.attachCustomKeyEventHandler((event) => {
    if (passThrough(event)) return false;
    if (event.type === 'keydown' && onKey?.(event)) {
      event.preventDefault();
      return false;
    }
    return true;
  });
  let renderer: 'webgl' | 'dom' = 'dom';
  let webgl: WebglAddon | undefined;
  let opened = false;
  let disposed = false;
  let focusWhenOpen = false;

  // Under WebGL a cell is at least as wide as its glyph; the DOM renderer keeps fractional widths, so needs nothing.
  const space = () => {
    term.options.letterSpacing =
      renderer === 'webgl' ? cellSpacing(charWidth(current), window.devicePixelRatio || 1) : 0;
  };
  /** Measures the cells again in the current font, rebuilds the glyph atlas and redraws. */
  const apply = () => {
    term.options.fontFamily = current.family;
    term.options.fontSize = current.size;
    term.options.lineHeight = current.lineHeight;
    if (!opened) return;
    // xterm measures only when the family or size changes, and a font that loaded since keeps its name.
    term.options.fontFamily = `${current.family}, serif`;
    term.options.fontFamily = current.family;
    space();
    term.clearTextureAtlas();
    term.refresh(0, term.rows - 1);
    onGridChange?.();
  };
  // A face of the terminal's families that loads later (a script's subset, a font that took too long) replaces glyphs
  // drawn with a fallback. Faces of other families leave the terminal alone.
  const fontsLoaded = (event: Event) => {
    const faces = (event as FontFaceSetLoadEvent).fontfaces ?? [];
    const families = new Set(splitFamilies(current.family).map((name) => name.toLowerCase()));
    if (faces.some((face) => families.has(splitFamilies(face.family)[0]?.toLowerCase() ?? ''))) apply();
  };
  document.fonts?.addEventListener?.('loadingdone', fontsLoaded);
  // A display with another pixel ratio rounds the cells differently.
  let ratio: MediaQueryList | undefined;
  const ratioChanged = () => {
    watchRatio();
    if (!opened) return;
    space();
    onGridChange?.();
  };
  const watchRatio = () => {
    ratio?.removeEventListener('change', ratioChanged);
    ratio = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    ratio?.addEventListener('change', ratioChanged);
  };
  watchRatio();

  const ready = loadFont(font).then(() => {
    if (disposed) return;
    term.open(element);
    opened = true;
    try {
      webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        webgl?.dispose();
        webgl = undefined;
        renderer = 'dom';
        element.dataset.terminalRenderer = 'dom';
        space();
        onGridChange?.();
      });
      term.loadAddon(webgl);
      renderer = 'webgl';
    } catch {
      webgl = undefined;
    }
    element.dataset.terminalRenderer = renderer;
    space();
    if (focusWhenOpen) term.focus();
  });
  return {
    get renderer() {
      return renderer;
    },
    ready,
    write: (data, done) => term.write(data, done),
    fit() {
      if (!opened || !element.clientWidth || !element.clientHeight) return undefined;
      fit.fit();
      return { cols: term.cols, rows: term.rows };
    },
    focus() {
      if (opened) term.focus();
      else focusWhenOpen = true;
    },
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
    },
    async setFont(next) {
      current = next;
      await Promise.all([loadFont(next), ready]);
      if (!disposed && current === next) apply();
    },
    metrics() {
      if (!opened) return undefined;
      // xterm keeps the laid-out cell size on its render service, with no public way to read it.
      const core = (
        term as unknown as { _core?: { _renderService?: { dimensions?: { css: { cell: { width: number } } } } } }
      )._core;
      return {
        fontFamily: term.options.fontFamily ?? '',
        fontSize: term.options.fontSize ?? 0,
        lineHeight: term.options.lineHeight ?? 1,
        letterSpacing: term.options.letterSpacing ?? 0,
        cellWidth: core?._renderService?.dimensions?.css.cell.width ?? 0,
        charWidth: charWidth(current),
        devicePixelRatio: window.devicePixelRatio || 1,
      };
    },
    onInput(listener) {
      const subscription = term.onData(listener);
      return () => subscription.dispose();
    },
    dispose() {
      disposed = true;
      document.fonts?.removeEventListener?.('loadingdone', fontsLoaded);
      ratio?.removeEventListener('change', ratioChanged);
      webgl?.dispose();
      term.dispose();
    },
  };
};

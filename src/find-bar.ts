/**
 * Find on this screen (⌘F): the bar's view over each app window, and the IPC between the page, main and the bar
 * (lib/find-in-page.ts).
 *
 * The bar is its own small page in a WebContentsView at the top right of the window content, not part of the app's
 * page. Chromium's find searches every frame of a page, text fields too, so a field in the page would find its own
 * query; and a dialog in the page traps focus and closes on a click outside it, which a bar in the page would be.
 *
 * Security: the bar's preload (src/find-bar-preload.ts) is its only API. Every channel checks its sender: the page's
 * channels come from an app window's page, the bar's from that window's bar, and payloads are checked before they pass.
 */
import { ipcMain, WebContentsView, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { FIND_MAX_LENGTH, findShortcut, parseFindCommand, parseFindState, type FindBarState, type FindCommand, type FindKeyAction, type FindResult } from '../lib/find-in-page';
import { terminalHasFocus } from './terminal-zoom';
import { TITLEBAR_HEIGHT } from './window-chrome';
import { forwardWorkspaceShortcuts } from './window-workspace-navigation';

export interface FindBarDeps {
  preload: string;
  /** Loads the bar's page: the dev server or the packaged file. */
  load: (view: WebContentsView) => Promise<void>;
  devTools: boolean;
  /** ⌘ (macOS) or Ctrl (elsewhere) is the find keys' modifier. Defaults to this platform's. */
  mac?: boolean;
}

const WIDTH = 392;
const MIN_HEIGHT = 40;
const MAX_HEIGHT = 220;
const MARGIN = 10;
/** The bar's corner radius, as its page draws it (the 6px control radius, plus its border). */
const RADIUS = 8;

interface FindBar {
  page: WebContents;
  window: BrowserWindow;
  view?: WebContentsView;
  loaded?: Promise<void>;
  visible: boolean;
  height: number;
  dark: boolean;
  /** The page's last state, sent again once the bar's page has loaded. */
  state?: FindBarState;
  deps: FindBarDeps;
}

const byPage = new Map<number, FindBar>();
const byBar = new Map<number, FindBar>();
let registered = false;

function place(bar: FindBar) {
  if (!bar.view || bar.window.isDestroyed()) return;
  const { width } = bar.window.getContentBounds();
  const barWidth = Math.max(160, Math.min(WIDTH, width - 2 * MARGIN));
  bar.view.setBounds({ x: Math.max(0, width - barWidth - MARGIN), y: TITLEBAR_HEIGHT + MARGIN, width: barWidth, height: bar.height });
}

function create(bar: FindBar) {
  const { deps } = bar;
  const view = new WebContentsView({
    webPreferences: {
      preload: deps.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      devTools: deps.devTools,
      backgroundThrottling: false,
    },
  });
  view.setBackgroundColor('#00000000');
  view.setBorderRadius(RADIUS);
  view.setVisible(false);
  const contents = view.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  // ⌘W, ⌘T and ⌘1–9 with the field focused act on the tabs, as they do in the page; ⌘W would otherwise close the window.
  forwardWorkspaceShortcuts(contents, bar.page);
  byBar.set(contents.id, bar);
  bar.window.contentView.addChildView(view);
  bar.view = view;
  bar.loaded = deps.load(view).catch((error: unknown) => console.error('[find] The find bar failed to load:', error));
  return view;
}

async function show(bar: FindBar, dark: boolean) {
  const view = bar.view ?? create(bar);
  bar.dark = dark;
  bar.visible = true;
  place(bar);
  await bar.loaded;
  if (!bar.visible || bar.window.isDestroyed()) return;
  view.setVisible(true);
  view.webContents.focus();
  view.webContents.send('find-bar:open', dark);
  if (bar.state) view.webContents.send('find-bar:state', bar.state);
}

/** Hides the bar. Focus inside it goes back to the page, so keys never go to a hidden bar. */
function hide(bar: FindBar, refocus: boolean) {
  if (!bar.visible) return;
  bar.visible = false;
  const contents = bar.view?.webContents;
  const focused = !!contents && !contents.isDestroyed() && contents.isFocused();
  bar.view?.setVisible(false);
  if ((refocus || focused) && !bar.page.isDestroyed()) bar.page.focus();
}

/** The page loaded again: its query is gone, so the bar's field and count go empty too. */
function reset(bar: FindBar) {
  bar.state = undefined;
  const view = bar.view;
  if (view) void bar.loaded?.then(() => view.webContents.isDestroyed() || view.webContents.send('find-bar:reset'));
}

function pageOf(event: IpcMainEvent | IpcMainInvokeEvent) {
  const bar = byPage.get(event.sender.id);
  return bar && event.senderFrame === event.sender.mainFrame ? bar : undefined;
}

function barOf(event: IpcMainEvent) {
  const bar = byBar.get(event.sender.id);
  return bar && event.senderFrame === event.sender.mainFrame ? bar : undefined;
}

function register() {
  if (registered) return;
  registered = true;
  ipcMain.on('find:open', (event, dark: unknown) => {
    const bar = pageOf(event);
    if (bar) void show(bar, dark === true);
  });
  ipcMain.handle('find:search', (event, text: unknown, options: unknown) => {
    const bar = pageOf(event);
    if (!bar || typeof text !== 'string' || !text || text.length > FIND_MAX_LENGTH || !options || typeof options !== 'object') return 0;
    const { forward, newSession, matchCase } = options as Record<string, unknown>;
    return bar.page.findInPage(text, { forward: forward !== false, findNext: newSession === true, matchCase: matchCase === true });
  });
  ipcMain.on('find:stop', (event) => {
    const bar = pageOf(event);
    if (bar) bar.page.stopFindInPage('clearSelection');
  });
  ipcMain.on('find:state', (event, value: unknown) => {
    const bar = pageOf(event);
    const state = parseFindState(value);
    if (!bar || !state) return;
    bar.dark = state.dark;
    bar.state = state;
    const view = bar.view;
    if (view) void bar.loaded?.then(() => view.webContents.isDestroyed() || view.webContents.send('find-bar:state', state));
  });
  ipcMain.on('find-bar:command', (event, value: unknown) => {
    const bar = barOf(event);
    const command = parseFindCommand(value);
    if (!bar || !command || bar.page.isDestroyed()) return;
    if (command.type === 'close') hide(bar, true);
    bar.page.send('find:command', command satisfies FindCommand);
  });
  ipcMain.on('find-bar:resize', (event, height: unknown) => {
    const bar = barOf(event);
    if (!bar || typeof height !== 'number' || !Number.isFinite(height)) return;
    bar.height = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height)));
    place(bar);
  });
}

/**
 * Gives an app window its find bar. The view is made on the first ⌘F and kept, hidden, until the window closes.
 * Call once per window, before its page loads.
 */
export function attachFindBar(window: BrowserWindow, deps: FindBarDeps) {
  const page = window.webContents;
  const bar: FindBar = { page, window, visible: false, height: 48, dark: false, deps };
  const id = page.id;
  byPage.set(id, bar);
  register();
  // The find keys, from any frame of the page: an interactive explanation's iframe has focus of its own, and its keys
  // never reach the app's listeners. Taken here, the page does not see the key, so its own listener does not run too.
  const mac = deps.mac ?? process.platform === 'darwin';
  page.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const action = findShortcut(
      { key: input.key, metaKey: input.meta, ctrlKey: input.control, altKey: input.alt, shiftKey: input.shift, isComposing: input.isComposing },
      { mac, open: bar.visible, inTerminal: terminalHasFocus(id) }
    );
    if (!action) return;
    event.preventDefault();
    page.send('find:key', action satisfies FindKeyAction);
  });
  page.on('found-in-page', (_event, result) => {
    page.send('find:result', {
      requestId: result.requestId,
      activeMatchOrdinal: result.activeMatchOrdinal,
      matches: result.matches,
      finalUpdate: result.finalUpdate,
    } satisfies FindResult);
  });
  // A reload starts the page over: its find state is gone, so the bar goes too, with its query.
  page.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    hide(bar, false);
    reset(bar);
  });
  window.on('resize', () => place(bar));
  window.once('closed', () => {
    byPage.delete(id);
    const view = bar.view;
    if (!view) return;
    byBar.delete(view.webContents.id);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  });
  return {
    /** For the browser checks: the bar's page, once it exists. */
    contents: () => bar.view?.webContents,
    visible: () => bar.visible,
    bounds: () => bar.view?.getBounds(),
  };
}

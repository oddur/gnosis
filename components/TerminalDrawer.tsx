import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Maximize2, Minimize2, PanelBottomClose, PanelBottom, PanelRight, Plus, X } from 'lucide-react';
import { Button } from './ui/button';
import type { TerminalInfo } from '../lib/terminal-sessions';
import { TERMINALS_PER_WORKTREE } from '../lib/terminal-sessions';
import {
  DRAWER_MIN_HEIGHT,
  DRAWER_MIN_WIDTH,
  drawerState,
  isTerminalToggle,
  onTerminalExit,
  onTerminalOutput,
  setDrawerState,
  createSizeSender,
  withoutTerminal,
  writeTerminal,
} from '../lib/terminal-client';
import { registerSettled } from '../lib/test-settled';
import { createXtermView } from './terminal/xterm-view';
import { codeFonts, terminalTheme, type TerminalView } from './terminal/terminal-view';
import { currentTerminalFont, onTerminalFontChange, zoomTerminalFont } from '../lib/terminal-font-store';
import { terminalFont, terminalZoomShortcut } from '../lib/terminal-font';
import { isMac } from '../lib/platform';

const message = (reason: unknown) =>
  (reason instanceof Error ? reason.message : String(reason)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  );
/** Resizes reach the shell once the drawer stops moving, so it does not redraw its prompt on every drag step. */
const RESIZE_DEBOUNCE_MS = 80;

/**
 * The worktree terminal's drawer at the bottom of a Local work worktree (docs/terminal.md): up to four login shells in
 * the worktree, as tabs. The shells live in main, so closing the drawer, switching tabs or closing the window leaves
 * them running; opening it again shows their last 512 KB of output. Loaded only when the drawer first opens, with
 * xterm.js.
 */
export default function TerminalDrawer({
  repo,
  folder,
  size,
  right,
  onDock,
  expanded,
  autoFocus,
  onSize,
  onExpand,
  onClose,
}: {
  repo: string;
  folder: string;
  size: number;
  right: boolean;
  onDock?: () => void;
  expanded: boolean;
  /** Opened by the reader just now: the shell takes focus. */
  autoFocus: boolean;
  /** `commit`: the drag or key press ended, so the size is kept. */
  onSize: (size: number, commit: boolean) => void;
  onExpand: (expanded: boolean) => void;
  onClose: () => void;
}) {
  const [terminals, setTerminals] = useState<TerminalInfo[]>();
  const [active, setActive] = useState<string | undefined>(() => drawerState(folder).active);
  // `error`: the first shell could not open, so there is nothing to show. `note`: a later open or a close failed; the
  // running terminal stays on screen under it.
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [opening, setOpening] = useState(false);
  const [retry, setRetry] = useState(0);
  // The list and tab as they are now, for a close that resolves after other changes (a tab opened meanwhile).
  const latest = useRef({ terminals, active });
  latest.current = { terminals, active };
  const focusNext = useRef(autoFocus);
  const drawer = useRef<HTMLElement>(null);

  const show = useCallback(
    (id: string | undefined) => {
      setActive(id);
      setNote('');
      setDrawerState(folder, { open: true, active: id });
    },
    [folder]
  );
  const openNew = useCallback(async () => {
    setOpening(true);
    setError('');
    try {
      const opened = await window.electronAPI.openTerminal(repo, folder);
      setTerminals((list) => [...(list ?? []), opened]);
      focusNext.current = true;
      show(opened.id);
    } catch (reason) {
      if (latest.current.terminals?.length) setNote(`Couldn’t open another terminal. ${message(reason)}`);
      else setError(message(reason));
    } finally {
      setOpening(false);
    }
  }, [repo, folder, show]);

  // The worktree's terminals as main has them; the first opens when there is none.
  useEffect(() => {
    let alive = true;
    void window.electronAPI
      .listTerminals(repo, folder)
      .then((list) => {
        if (!alive) return;
        setError('');
        setTerminals(list);
        if (!list.length) void openNew();
        else if (!list.some((terminal) => terminal.id === drawerState(folder).active)) show(list.at(-1)?.id);
      })
      .catch((reason: unknown) => {
        if (alive) setError(message(reason));
      });
    return () => {
      alive = false;
    };
  }, [repo, folder, retry]);

  const close = async (id: string) => {
    const closed = await window.electronAPI.closeTerminal(repo, folder, id).catch(() => false);
    // Main did not close it: the tab stays, so its shell never runs on unseen.
    if (!closed) {
      setNote('Couldn’t close the terminal. Its shell is still running.');
      return;
    }
    setNote('');
    const { rest, next } = withoutTerminal(latest.current.terminals, id, latest.current.active);
    setTerminals((list) => withoutTerminal(list, id, undefined).rest);
    if (next !== latest.current.active) {
      focusNext.current = true;
      show(next);
    }
    // The last one closed: the drawer goes with it.
    if (!rest.length) onClose();
  };
  const exited = useCallback((id: string, exitCode: number | null) => {
    setTerminals((list) => list?.map((terminal) => (terminal.id === id ? { ...terminal, exitCode } : terminal)));
  }, []);
  // Every tab hears its shell exit, not only the one shown: a background tab says "· exited" too.
  const listed = terminals?.map((terminal) => terminal.id).join() ?? '';
  useEffect(() => {
    const offs = listed ? listed.split(',').map((id) => onTerminalExit(id, (code) => exited(id, code))) : [];
    return () => offs.forEach((off) => off());
  }, [listed, exited]);

  // The tab strip moves with the arrow keys, as a tab list does.
  const tabKey = (event: ReactKeyboardEvent, index: number) => {
    if (!terminals?.length || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    const next = terminals[(index + (event.key === 'ArrowRight' ? 1 : terminals.length - 1)) % terminals.length];
    show(next.id);
    drawer.current?.querySelector<HTMLElement>(`[data-terminal-tab="${next.id}"]`)?.focus();
  };

  // Keep the preferred dimensions when the workbench temporarily has less space.
  const drag = useRef<{ start: number; size: number }>(undefined);
  const [bounds, setBounds] = useState<DOMRectReadOnly>();
  const room = right ? bounds?.width : bounds?.height;
  const minimum = right ? DRAWER_MIN_WIDTH : DRAWER_MIN_HEIGHT;
  const maximum = room ? Math.max(minimum, room - (right ? 640 : DRAWER_MIN_HEIGHT)) : size;
  const limit = (value: number) => Math.round(Math.max(minimum, Math.min(maximum, value)));
  const extent = limit(size);
  const coordinate = (event: { clientX: number; clientY: number }) => right ? event.clientX : event.clientY;
  useEffect(() => {
    drag.current = undefined;
  }, [right]);
  useEffect(() => {
    const parent = drawer.current?.parentElement;
    if (!parent) return;
    const observer = new ResizeObserver(([entry]) => setBounds(entry.contentRect));
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  const atLimit = (terminals?.length ?? 0) >= TERMINALS_PER_WORKTREE;
  return (
    <section
      ref={drawer}
      className="terminal-drawer"
      data-terminal-drawer={folder}
      data-expanded={expanded || undefined}
      aria-label="Terminal"
      data-right={right || undefined}
      style={expanded ? undefined : right ? { width: extent } : { height: extent }}
      onKeyDown={(event) => {
        // Keys typed in a shell are the shell's: Escape and single-key shortcuts must not reach the page. The drawer
        // toggle is the page's, and goes on.
        if (!isTerminalToggle(event.nativeEvent)) event.stopPropagation();
      }}
    >
      {!expanded && (
        <div
          className="terminal-drawer-handle"
          role="separator"
          aria-orientation={right ? 'vertical' : 'horizontal'}
          aria-label={right ? 'Terminal width' : 'Terminal height'}
          aria-valuemin={minimum}
          aria-valuemax={maximum}
          aria-valuenow={extent}
          tabIndex={0}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { start: coordinate(event), size: extent };
          }}
          onPointerMove={(event) => {
            if (drag.current) onSize(limit(drag.current.size + drag.current.start - coordinate(event)), false);
          }}
          onPointerUp={(event) => {
            if (!drag.current) return;
            onSize(limit(drag.current.size + drag.current.start - coordinate(event)), true);
            drag.current = undefined;
          }}
          onPointerCancel={() => (drag.current = undefined)}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 64 : 16;
            if (event.key === (right ? 'ArrowLeft' : 'ArrowUp')) onSize(limit(extent + step), true);
            else if (event.key === (right ? 'ArrowRight' : 'ArrowDown')) onSize(limit(extent - step), true);
            else return;
            event.preventDefault();
          }}
        />
      )}
      <div className="terminal-drawer-bar">
        <div className="terminal-drawer-tabs" role="tablist" aria-label="Terminals">
          {terminals?.map((terminal, index) => (
            <div key={terminal.id} className="terminal-drawer-tab" data-active={terminal.id === active || undefined}>
              <button
                type="button"
                role="tab"
                id={`terminal-tab-${terminal.id}`}
                data-terminal-tab={terminal.id}
                aria-selected={terminal.id === active}
                aria-controls="terminal-drawer-panel"
                tabIndex={terminal.id === active ? 0 : -1}
                onClick={() => {
                  focusNext.current = true;
                  show(terminal.id);
                }}
                onKeyDown={(event) => tabKey(event, index)}
              >
                {terminal.title}
                {terminal.exitCode !== undefined && <span className="terminal-drawer-exited"> · exited</span>}
              </button>
              <button
                type="button"
                className="terminal-drawer-tab-close"
                aria-label={`Close ${terminal.title}`}
                title={
                  terminal.exitCode !== undefined
                    ? `Close ${terminal.title}`
                    : `Close ${terminal.title} and stop its shell`
                }
                onClick={() => void close(terminal.id)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="terminal-drawer-new"
          disabled={atLimit || opening}
          title={
            atLimit
              ? `A worktree can have ${TERMINALS_PER_WORKTREE} terminals. Close one to open another.`
              : 'Open another shell in this worktree'
          }
          onClick={() => void openNew()}
        >
          <Plus size={14} aria-hidden="true" />
          New terminal
        </Button>
        <span className="terminal-drawer-spacer" />
        {!right && <span className="terminal-drawer-folder" title={folder}>{folder}</span>}
        {onDock && !expanded && (
          <Button variant="ghost" size="icon-sm" onClick={onDock}
            aria-label={right ? 'Dock terminal below' : 'Dock terminal right'}
            title={right ? 'Dock terminal below' : 'Dock terminal right'}>
            {right ? <PanelBottom size={14} /> : <PanelRight size={14} />}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={expanded ? 'Restore terminal size' : 'Expand terminal'}
          aria-pressed={expanded}
          title={expanded ? 'Restore terminal size' : 'Expand terminal to fill the view'}
          onClick={() => {
            focusNext.current = true;
            onExpand(!expanded);
          }}
        >
          {expanded ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Hide terminal"
          aria-keyshortcuts="Control+`"
          title="Hide terminal (⌃`). Its shells keep running."
          onClick={onClose}
        >
          <PanelBottomClose size={14} aria-hidden="true" />
        </Button>
      </div>
      {note && (
        <p className="terminal-drawer-note" role="alert">
          {note}
        </p>
      )}
      <div
        className="terminal-drawer-panel"
        id="terminal-drawer-panel"
        role="tabpanel"
        aria-labelledby={active ? `terminal-tab-${active}` : undefined}
      >
        {error && !terminals?.length ? (
          <div className="terminal-drawer-message" role="alert">
            <strong>Couldn’t open a terminal</strong> {error}
            <Button variant="outline" size="sm" onClick={() => (terminals ? void openNew() : setRetry((n) => n + 1))}>
              Try again
            </Button>
          </div>
        ) : active && terminals?.some((terminal) => terminal.id === active) ? (
          <TerminalPane
            key={active}
            repo={repo}
            folder={folder}
            id={active}
            focus={focusNext}
            onExit={exited}
            expanded={expanded}
          />
        ) : (
          <div className="terminal-drawer-message" role="status">
            Starting a shell…
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * One terminal on screen. It attaches to main's session: the buffered output first, then live output newer than it.
 * Output that arrives while it attaches is held, and only what the snapshot does not have is shown.
 */
function TerminalPane({
  repo,
  folder,
  id,
  focus,
  expanded,
  onExit,
}: {
  repo: string;
  folder: string;
  id: string;
  focus: { current: boolean };
  expanded: boolean;
  onExit: (id: string, exitCode: number | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<TerminalView>(undefined);
  const [attached, setAttached] = useState(false);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    // The terminal font (Settings › Integrations › Terminal) over the code font, which it follows by default.
    const fontNow = () => terminalFont(currentTerminalFont(), codeFonts(element));
    let font = fontNow();
    let sendSize = () => {};
    const screen = createXtermView(element, {
      theme: terminalTheme(element),
      font,
      passThrough: isTerminalToggle,
      onKey: (event) => {
        const zoom = terminalZoomShortcut(event, isMac());
        if (zoom) zoomTerminalFont(zoom);
        return !!zoom;
      },
      onGridChange: () => sendSize(),
    });
    view.current = screen;
    let alive = true;
    let snapshotEnd = -1;
    const held: { data: string; end: number }[] = [];
    const record = (data: string) => screen.write(data);
    // The browser checks read what the terminal shows from here, as its screen has it: a WebGL screen has no text in
    // the page, and the raw output is full of a line editor's redraws.
    Object.assign(element, { gnosisTerminalText: () => screen.text(), gnosisTerminalFont: () => screen.metrics() });
    const exitLine = (code: number | null) =>
      `\r\n\x1b[2m[The shell exited${code === null ? '' : ` with code ${code}`}. Close this tab or open a new terminal.]\x1b[0m\r\n`;
    const offOutput = onTerminalOutput(id, (output) => {
      if (snapshotEnd < 0) held.push(output);
      else if (output.end > snapshotEnd) record(output.data);
    });
    // An exit while attaching is in the snapshot's answer: it is shown once, from there.
    const offExit = onTerminalExit(id, (code) => {
      if (snapshotEnd < 0) return;
      record(exitLine(code));
      onExit(id, code);
    });
    // Replayed output is history: the shell's old queries in it (ConPTY asks for the device attributes when it starts)
    // must not be answered again, or the answer lands in the shell's input as typed text ("^[[?1;2c").
    let replaying = true;
    const offInput = screen.onInput((data) => {
      if (!replaying) writeTerminal(id, data);
    });
    // Main takes a size only once this window owns the terminal: sizes wait for the attach.
    const sizes = createSizeSender((cols, rows) => window.electronAPI.resizeTerminal(id, cols, rows));
    sendSize = () => sizes.update(screen.fit());
    // The screen opens once its font has loaded; the snapshot is drawn into it then.
    void Promise.all([window.electronAPI.attachTerminal(repo, folder, id), screen.ready])
      .then(([snapshot]) => {
        if (!alive) return;
        // A first attach answers what the shell asked; a later one only redraws it.
        if (!snapshot.replay) replaying = false;
        screen.write(snapshot.data, () => (replaying = false));
        snapshotEnd = snapshot.end;
        for (const output of held.splice(0)) if (output.end > snapshotEnd) record(output.data);
        if (snapshot.exited) {
          record(exitLine(snapshot.exitCode ?? null));
          onExit(id, snapshot.exitCode ?? null);
        }
        sizes.attached(screen.fit());
        setAttached(true);
        if (focus.current) {
          focus.current = false;
          screen.focus();
        }
      })
      .catch((reason: unknown) => {
        if (alive) record(`\r\n[${message(reason)}]\r\n`);
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(sendSize, RESIZE_DEBOUNCE_MS);
    });
    observer.observe(element);
    // A font change applies at once: a new terminal font, or a new code font (an inline style on the root) it follows.
    const refont = () => {
      const next = fontNow();
      if (next.family === font.family && next.size === font.size && next.lineHeight === font.lineHeight) return;
      font = next;
      void screen.setFont(next);
    };
    const offFont = onTerminalFontChange(refont);
    // The theme follows the app's light and dark switch.
    const themes = new MutationObserver(() => screen.setTheme(terminalTheme(element)));
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    const codeFont = new MutationObserver(refont);
    codeFont.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    // Main takes the zoom keys before the app menu's page zoom only while a terminal has focus (src/terminal-zoom.ts).
    // Kept here too: a drawer closed with the shell focused unmounts without a focusout, and main must hear it.
    let hasFocus = false;
    const focused = (value: boolean) => () => {
      hasFocus = value;
      window.electronAPI.setTerminalFocus?.(value);
    };
    const focusIn = focused(true);
    const focusOut = focused(false);
    element.addEventListener('focusin', focusIn);
    element.addEventListener('focusout', focusOut);
    return () => {
      alive = false;
      clearTimeout(timer);
      observer.disconnect();
      themes.disconnect();
      codeFont.disconnect();
      offFont();
      element.removeEventListener('focusin', focusIn);
      element.removeEventListener('focusout', focusOut);
      if (hasFocus) window.electronAPI.setTerminalFocus?.(false);
      offOutput();
      offExit();
      offInput();
      Reflect.deleteProperty(element, 'gnosisTerminalText');
      Reflect.deleteProperty(element, 'gnosisTerminalFont');
      screen.dispose();
      view.current = undefined;
    };
  }, [repo, folder, id]);
  // Expanding or restoring keeps the shell focused.
  useEffect(() => {
    if (focus.current && attached) {
      focus.current = false;
      view.current?.focus();
    }
  }, [expanded, attached]);
  useEffect(() => registerSettled('terminal', () => (attached ? true : `terminal ${id} is attaching`)), [attached, id]);
  return (
    <div ref={host} className="terminal-drawer-screen" data-terminal-id={id} data-attached={attached || undefined} />
  );
}

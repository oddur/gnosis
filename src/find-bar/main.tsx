/**
 * The find bar's page (src/find-bar.ts): a search field, the count, previous and next, match case and close. It owns no
 * search: it sends each change to the page, which runs the find and sends back what to show.
 */
import { createRoot } from 'react-dom/client';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { CaseSensitive, ChevronDown, ChevronUp, X } from 'lucide-react';
import { findBarKey, FIND_MAX_LENGTH, type FindBarApi, type FindBarState } from '../../lib/find-in-page';
import './find-bar.css';

declare global {
  interface Window {
    gnosisFindBar: FindBarApi;
  }
}

function FindBar({ api }: { api: FindBarApi }) {
  const mac = api.platform === 'darwin';
  const [text, setText] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [state, setState] = useState<FindBarState>({ label: '', notes: [], dark: false });
  const field = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      api.onState((next) => {
        document.documentElement.classList.toggle('dark', next.dark);
        setState(next);
      }),
    [api]
  );
  // The page loaded again: its query is gone, so the field and the count are too.
  useEffect(
    () =>
      api.onReset(() => {
        setText('');
        setMatchCase(false);
        setState((old) => ({ label: '', notes: [], dark: old.dark }));
      }),
    [api]
  );
  useEffect(
    () =>
      api.onOpen((dark) => {
        document.documentElement.classList.toggle('dark', dark);
        field.current?.focus();
        field.current?.select();
      }),
    [api]
  );
  // Main sizes the view to the bar: one row, and a line for each note.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => api.resize(Math.ceil(entries[entries.length - 1].borderBoxSize[0].blockSize)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [api]);
  const query = (next: string, nextCase: boolean) => api.command({ type: 'query', text: next, matchCase: nextCase });
  const step = (forward: boolean) => api.command({ type: 'step', forward });
  const close = () => api.command({ type: 'close' });
  const found = /^\d/.test(state.label);
  // The buttons leave focus in the field, so typing goes on after a click.
  const keepFocus = (event: MouseEvent) => event.preventDefault();
  return (
    <div className="find-bar" ref={root} data-find-bar="">
      <div className="find-bar-row" role="search">
        <input
          ref={field}
          className="find-bar-field"
          data-find-input=""
          type="text"
          value={text}
          maxLength={FIND_MAX_LENGTH}
          placeholder="Find on this screen"
          aria-label="Find on this screen"
          aria-describedby="find-bar-count"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setText(event.target.value);
            query(event.target.value, matchCase);
          }}
          onKeyDown={(event) => {
            const action = findBarKey(event.nativeEvent, mac);
            if (!action) return;
            event.preventDefault();
            if (action === 'select') event.currentTarget.select();
            else if (action === 'close') close();
            else step(action === 'next');
          }}
        />
        <span id="find-bar-count" className="find-bar-count" data-find-count="" role="status" aria-live="polite">
          {state.label}
        </span>
        <button
          type="button"
          className="find-bar-button"
          data-find-case=""
          aria-pressed={matchCase}
          aria-label="Match case"
          title="Match case"
          onMouseDown={keepFocus}
          onClick={() => {
            setMatchCase(!matchCase);
            query(text, !matchCase);
          }}
        >
          <CaseSensitive aria-hidden="true" />
        </button>
        <span className="find-bar-divider" aria-hidden="true" />
        <button
          type="button"
          className="find-bar-button"
          data-find-previous=""
          aria-label="Previous match"
          title={mac ? 'Previous match (⇧↩ or ⇧⌘G)' : 'Previous match (Shift+Enter)'}
          disabled={!found}
          onMouseDown={keepFocus}
          onClick={() => step(false)}
        >
          <ChevronUp aria-hidden="true" />
        </button>
        <button
          type="button"
          className="find-bar-button"
          data-find-next=""
          aria-label="Next match"
          title={mac ? 'Next match (↩ or ⌘G)' : 'Next match (Enter)'}
          disabled={!found}
          onMouseDown={keepFocus}
          onClick={() => step(true)}
        >
          <ChevronDown aria-hidden="true" />
        </button>
        <button
          type="button"
          className="find-bar-button"
          data-find-close=""
          aria-label="Close find"
          title="Close (Esc)"
          onMouseDown={keepFocus}
          onClick={close}
        >
          <X aria-hidden="true" />
        </button>
      </div>
      {state.notes.length > 0 && (
        <ul className="find-bar-notes" data-find-notes="">
          {state.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

const root = document.getElementById('root');
if (root && window.gnosisFindBar) createRoot(root).render(<FindBar api={window.gnosisFindBar} />);

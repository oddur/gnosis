import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { PanelResizeHandle } from './PanelResizeHandle';
import { noteResizing, onResizeSettled } from '../lib/resize-activity';
import {
  DEFAULT_TEXT_SHARE,
  SPLIT_STEP,
  availableWidth,
  readTextShare,
  saveTextShare,
  separatorWidth,
  shareFromWidth,
  subscribeTextShare,
  textWidth,
  textWidthBounds,
} from '../lib/explanation-split';

/**
 * The Explanation document with the separator between its prose and code columns (lib/explanation-split.ts). The
 * stylesheet lays out every section from `--explanation-text-share`. A drag writes that property straight to this
 * frame, so it moves without a React render, and keeps the share once it ends. The document is the same element on
 * every render here, so React never renders it again for the separator.
 */
export function ExplanationSplit({ children, hidden }: { children: ReactNode; hidden?: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState(() => readTextShare());
  // Only the separator's pixel range follows the width; the layout itself needs no script. A resize only measures:
  // the separator renders again with the new range when the reader reaches for it (a pointer over it, focus), or once
  // a window resize settles while it has focus. Rendering it on every step changed its ARIA values each time, which
  // cost a style recalc per step wherever Chromium keeps an accessibility tree (lib/explanation-split.ts).
  const measured = useRef(0);
  const [available, setAvailable] = useState(0);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      measured.current = availableWidth(entries[entries.length - 1].contentRect.width);
      setAvailable((shown) => separatorWidth(shown, measured.current));
    });
    observer.observe(element);
    // Before the pointer press or key the event leads to, so a drag starts from the width on screen.
    const refresh = (event: Event) => {
      const target = event.target as Element | null;
      if (!target?.classList.contains('explanation-split-handle')) return;
      flushSync(() => setAvailable(measured.current));
    };
    element.addEventListener('pointerover', refresh);
    element.addEventListener('focusin', refresh);
    const stopSettled = onResizeSettled(() => {
      if (document.activeElement?.classList.contains('explanation-split-handle')) setAvailable(measured.current);
    });
    return () => {
      observer.disconnect();
      element.removeEventListener('pointerover', refresh);
      element.removeEventListener('focusin', refresh);
      stopSettled();
    };
  }, []);
  // The separator is not inside the scrolling document, so a wheel over its strip would not scroll it: pass it on.
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const target = event.target as Element | null;
      if (!target?.classList.contains('explanation-split-handle') || event.ctrlKey) return;
      const scroller = element.querySelector<HTMLElement>(':scope > .explanation-document');
      if (!scroller) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
      scroller.scrollBy({ left: event.deltaX * unit, top: event.deltaY * unit });
    };
    element.addEventListener('wheel', onWheel, { passive: true });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);
  // Arrow keys repeat: keep the share 300 ms after the last press. A drag keeps it when it ends; leaving flushes.
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; value: number } | undefined>(undefined);
  const cancelPending = () => {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = undefined;
  };
  // Follow a share saved by another Explanation, in this window or another, so a nudge here starts from it. A newer
  // share also drops a key nudge still waiting to be saved here, so it cannot overwrite it.
  useEffect(
    () =>
      subscribeTextShare((value) => {
        cancelPending();
        setShare(value);
      }),
    []
  );
  useEffect(
    () => () => {
      const waiting = pending.current;
      if (!waiting) return;
      clearTimeout(waiting.timer);
      saveTextShare(waiting.value);
    },
    []
  );
  const bounds = textWidthBounds(available);
  const show = (value: number) => frame.current?.style.setProperty('--explanation-text-share', String(value));
  return (
    <div
      ref={frame}
      className="explanation-split"
      hidden={hidden}
      style={{ '--explanation-text-share': String(share) } as CSSProperties}
    >
      {/* Before the document, so Tab reaches it from the toolbar. */}
      {available > 0 && (
        <PanelResizeHandle
          className="explanation-split-handle"
          edge="end"
          label="Resize explanation text"
          width={textWidth(share, available)}
          min={bounds.min}
          max={bounds.max}
          step={SPLIT_STEP}
          onChange={(width) => {
            // A drag moves the columns here, without a render; diagrams fit again once it rests. The separator's value
            // follows on the element too, so assistive technology reads the width being dragged.
            noteResizing();
            show(shareFromWidth(width, available));
            const handle = frame.current?.querySelector(':scope > .explanation-split-handle');
            handle?.setAttribute('aria-valuenow', String(width));
            handle?.setAttribute('aria-valuetext', `${width} pixels`);
          }}
          onCommit={(width, via) => {
            const value = shareFromWidth(width, available);
            show(value);
            setShare(value);
            cancelPending();
            if (via === 'pointer') saveTextShare(value);
            else
              pending.current = {
                value,
                timer: setTimeout(() => {
                  pending.current = undefined;
                  saveTextShare(value);
                }, 300),
              };
          }}
          onReset={() => {
            cancelPending();
            show(DEFAULT_TEXT_SHARE);
            setShare(DEFAULT_TEXT_SHARE);
            saveTextShare(undefined);
          }}
        />
      )}
      {children}
    </div>
  );
}

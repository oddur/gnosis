import { useEffect, useRef, useState } from 'react';
import { Popover } from 'radix-ui';
import { ListMinus } from 'lucide-react';
import type { SinceRemoved } from '../lib/since-viewed';

const lines = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'line' : 'lines'}`;
/** The popover shows this many removed lines at most, and says how many more there were. */
const SHOWN_LINES = 40;
/** How long the popover stays after the pointer or focus leaves: long enough to move the pointer onto it. */
const CLOSE_DELAY_MS = 200;

/**
 * Lines removed since the reader viewed the file (lib/since-viewed.ts), as one quiet code line where they were, in the
 * place and style of a move's note: "3 lines removed since you viewed", in the code's "changed since you viewed"
 * purple. Hovering, focusing or clicking it shows the removed lines, as code, as a hover card does: it stays while the
 * pointer moves onto it, so a long list can be scrolled, and a click never closes it.
 */
export function SinceRemovedNote({ run, lead, since = 'you viewed' }: { run: SinceRemoved; lead?: 'left' | 'right'; /** "you viewed", or "your review" (lib/since-review.ts). */ since?: string }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The pointer is over the popover: leaving the note, or its focus, does not close it.
  const inside = useRef(false);
  const show = () => {
    clearTimeout(timer.current);
    setOpen(true);
  };
  const hide = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!inside.current) setOpen(false);
    }, CLOSE_DELAY_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const label = `${lines(run.lines.length)} removed since ${since}`;
  const shown = run.lines.slice(0, SHOWN_LINES);
  return (
    <div
      className="diff-gap diff-move-note diff-since-note"
      role="note"
      data-trailing=""
      data-since-removed={run.at}
      data-move-lead={lead}
    >
      <span className="diff-gap-trailing">
        <ListMinus className="diff-noise-icon" size={13} strokeWidth={2} aria-hidden="true" />
        {/* Escape and a click outside close it (onOpenChange); the note itself only opens it. */}
        <Popover.Root open={open} onOpenChange={(next) => (next ? show() : setOpen(false))}>
          <Popover.Anchor asChild>
            <button
              type="button"
              className="diff-context-button diff-gap-text"
              data-since-removed-show=""
              aria-label={`${label}: show them`}
              aria-expanded={open}
              onClick={show}
              onPointerEnter={(event) => event.pointerType === 'mouse' && show()}
              onPointerLeave={(event) => event.pointerType === 'mouse' && hide()}
              onFocus={show}
              onBlur={hide}
            >
              {label}
            </button>
          </Popover.Anchor>
          <Popover.Portal>
            <Popover.Content
              side="bottom"
              align="start"
              // No gap between the note and the popover: the pointer crosses straight onto it.
              sideOffset={0}
              collisionPadding={8}
              className="diff-since-removed z-50 shadow-md"
              aria-label={label}
              // Hover and focus open it: focus stays on the note, and a pointer can move over the code to read it.
              onOpenAutoFocus={(event) => event.preventDefault()}
              onCloseAutoFocus={(event) => event.preventDefault()}
              onPointerEnter={() => {
                inside.current = true;
                show();
              }}
              onPointerLeave={() => {
                inside.current = false;
                hide();
              }}
            >
              <p className="diff-since-removed-title">{label}</p>
              <pre className="diff-since-removed-code">
                <code>
                  {shown.map((text, index) => (
                    <span key={index} className="diff-since-removed-line">
                      {text || ' '}
                      {'\n'}
                    </span>
                  ))}
                </code>
              </pre>
              {run.lines.length > shown.length && (
                <p className="diff-since-removed-more">and {lines(run.lines.length - shown.length)} more</p>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </span>
    </div>
  );
}

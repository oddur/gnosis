import { useState } from 'react';
import { Popover } from 'radix-ui';
import { ListMinus } from 'lucide-react';
import type { SinceRemoved } from '../lib/since-viewed';

const lines = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'line' : 'lines'}`;
/** The popover shows this many removed lines at most, and says how many more there were. */
const SHOWN_LINES = 40;

/**
 * Lines removed since the reader viewed the file (lib/since-viewed.ts), as one quiet code line where they were, in the
 * place and style of a move's note: "3 lines removed since you viewed", in the code's "changed since you viewed"
 * purple. Hovering or focusing it shows the removed lines, as code.
 */
export function SinceRemovedNote({ run, lead }: { run: SinceRemoved; lead?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const label = `${lines(run.lines.length)} removed since you viewed`;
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
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger asChild>
            <button
              type="button"
              className="diff-context-button diff-gap-text"
              data-since-removed-show=""
              aria-label={`${label}: show them`}
              onPointerEnter={(event) => event.pointerType === 'mouse' && setOpen(true)}
              onPointerLeave={(event) => event.pointerType === 'mouse' && setOpen(false)}
              onFocus={() => setOpen(true)}
              onBlur={() => setOpen(false)}
            >
              {label}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              side="bottom"
              align="start"
              sideOffset={4}
              collisionPadding={8}
              className="diff-since-removed z-50 shadow-md"
              aria-label={label}
              // Hover and focus open it: focus stays on the note, and a pointer can move over the code to read it.
              onOpenAutoFocus={(event) => event.preventDefault()}
              onCloseAutoFocus={(event) => event.preventDefault()}
              onPointerEnter={() => setOpen(true)}
              onPointerLeave={() => setOpen(false)}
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

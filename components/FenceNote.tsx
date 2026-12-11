import { useEffect, useRef, useState } from 'react';
import { Popover } from 'radix-ui';
import { ShieldOff } from 'lucide-react';
import { fenceMarkerLabel, type FenceCard } from '../lib/fences';
import { FenceCardBody } from './FenceCard';
import { claimFenceRequest, useFenceRequest } from '../lib/fences-cache';

/**
 * Fences (lib/fences.ts): a quiet code line right above a guard the PR removes, in the place and style of a move's note,
 * "Removes a guard from #312". The meaning is in the icon and the words, never in colour alone. A click opens the card:
 * when and where the guard was added, that PR's title as written, its author, and a link to it. The same note shows in
 * Changes and in Explanation diffs (ChangesDiff places it), and the Explanation's fence line opens it by its id.
 */
export function FenceNote({ card, lead, scope }: { card: FenceCard; lead?: 'left' | 'right'; scope?: string }) {
  const [open, setOpen] = useState(false);
  const label = fenceMarkerLabel(card);
  // The Explanation's fence line asked for this card in this note's section: the first such note comes into view and
  // opens it. Changes' notes have no scope and never answer.
  const requested = useFenceRequest(scope, card.id);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (requested === undefined || !claimFenceRequest(requested)) return;
    button.current?.scrollIntoView({ block: 'center' });
    button.current?.focus({ preventScroll: true });
    setOpen(true);
  }, [requested]);
  return (
    <div
      className="diff-gap diff-move-note diff-fence-note"
      role="note"
      data-trailing=""
      data-fence={card.id}
      data-fence-at={`old:${card.line}`}
      data-move-lead={lead}
    >
      <span className="diff-gap-trailing">
        <ShieldOff className="diff-noise-icon" size={13} strokeWidth={2} aria-hidden="true" />
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger asChild>
            <button ref={button} type="button" className="diff-context-button diff-gap-text" data-fence-open={card.id} aria-label={label}>
              Removes a guard from #{card.origin.number}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content side="bottom" align="start" sideOffset={2} collisionPadding={8} className="fence-card z-50 shadow-md" aria-label={`Why this guard was added: #${card.origin.number}`}>
              <FenceCardBody card={card} />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </span>
    </div>
  );
}

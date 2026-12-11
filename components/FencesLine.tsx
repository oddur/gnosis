import { Fragment, useState } from 'react';
import { ShieldOff } from 'lucide-react';
import { fenceLineItems, fenceLineText, type FenceCard } from '../lib/fences';
import { FenceCardBody } from './FenceCard';

/**
 * Fences' one quiet line under the Brief or the overview (lib/fences.ts): "This PR removes 2 earlier fixes: #312 · #298".
 * Each number opens its card: in the Explanation tab, `onOpen` goes to the guard's note in the code and opens it there;
 * in an export, which has no notes, the card opens under the line. Nothing shows without cards.
 */
export function FencesLine({ cards, onOpen, now }: { cards: readonly FenceCard[]; onOpen?: (card: FenceCard) => void; now?: number }) {
  const [shown, setShown] = useState<string>();
  const text = fenceLineText(cards);
  if (!text) return null;
  const items = fenceLineItems(cards);
  const open = shown ? items.find((item) => item.card.id === shown)?.card : undefined;
  return (
    <div className="fences-line" data-fences-line="">
      <p>
        <ShieldOff className="fences-line-icon" size={13} strokeWidth={2} aria-hidden="true" />
        <span>{text}:</span>{' '}
        {items.map((item, index) => (
          <Fragment key={item.card.id}>
            {index > 0 && <span aria-hidden="true"> · </span>}
            <button
              type="button"
              className="fences-line-item"
              data-fence-item={item.card.id}
              aria-label={`#${item.number}: ${item.card.origin.title}. Show the card`}
              aria-expanded={onOpen ? undefined : shown === item.card.id}
              onClick={() => (onOpen ? onOpen(item.card) : setShown((current) => (current === item.card.id ? undefined : item.card.id)))}
            >
              #{item.number}
            </button>
          </Fragment>
        ))}
      </p>
      {open && (
        <div className="fence-card fences-line-card">
          <FenceCardBody card={open} now={now} />
        </div>
      )}
    </div>
  );
}

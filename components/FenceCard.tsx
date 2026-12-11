import { fenceAddedText, type FenceCard } from '../lib/fences';

/** The card's content, shared by the popover and the exported reader. */
export function FenceCardBody({ card, now }: { card: FenceCard; now?: number }) {
  return (
    <div className="fence-card-body" data-fence-card={card.id}>
      <p className="fence-card-added">{fenceAddedText(card, now)}</p>
      <p className="fence-card-title">{card.origin.title}</p>
      {card.origin.author && <p className="fence-card-author">by {card.origin.author}</p>}
      <p className="fence-card-removes">This PR removes it.</p>
      <a className="fence-card-link" href={card.origin.url} target="_blank" rel="noopener noreferrer">
        Open #{card.origin.number} <span aria-hidden="true">↗</span>
        <span className="sr-only"> (opens on GitHub)</span>
      </a>
    </div>
  );
}

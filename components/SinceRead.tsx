import { useRef } from 'react';
import { ArrowDown, Check, ChevronDown, History, ListFilter } from 'lucide-react';
import { Popover } from 'radix-ui';
import { Button } from './ui/button';
import { sinceReadStrip, type SinceRead, type unreadTopics } from '../lib/since-read';

/**
 * "Since you read" in the Explanation tab (lib/since-read.ts): what changed since the version the reader last opened.
 * Computed per reader, so exports leave it out.
 */
export interface SinceReadView {
  result: SinceRead;
  /** Commits between the version the reader read and this one, when the PR's commit list says. */
  commits?: number;
  /** The baseline can predate the immediately preceding version, or no longer be saved. */
  lastRead?: { number: number; open: () => void };
  /**
   * Each section's Viewed state, in order; undefined for one without files. The strip clears once the reader has read
   * every new and rewritten section in this version (lib/since-read.ts `sectionsNowSeen`).
   */
  viewed: readonly (boolean | undefined)[];
  /** Viewed marks carried from an earlier head have arrived (lib/use-viewed-files.ts): `viewed` reads as it will. */
  viewedSettled: boolean;
  /** What the reader had already read of this version when it opened. */
  seenAtOpen: ReadonlySet<string>;
  /** Saves the sections the reader reads now. */
  markSeen: (ids: readonly string[]) => void;
}

/** A section's change, in words: New or Rewritten. Unchanged sections have no badge. */
export function SinceReadBadge({ change }: { change: 'new' | 'rewritten' }) {
  return (
    <span className="since-read-badge" data-since-read-badge={change}>
      {change === 'new' ? 'New' : 'Rewritten'}
    </span>
  );
}

/** Keep the summary above the scrolling reader. A transient list leaves the chat dock available. */
export function SinceReadStrip({
  view,
  titles,
  badges,
  unread,
  onNavigate,
  onlyChanges,
  onOnlyChanges,
  canCollapse,
}: {
  view: SinceReadView;
  titles: readonly string[];
  badges: readonly ('new' | 'rewritten' | undefined)[];
  unread: ReturnType<typeof unreadTopics>;
  onNavigate: (index: number) => void;
  onlyChanges: boolean;
  onOnlyChanges: (next: boolean) => void;
  canCollapse: boolean;
}) {
  const destination = useRef<number | null>(null);
  const strip = sinceReadStrip(view.result, view.commits);
  const { positions, next } = unread;
  const counts = view.result.kind === 'rewritten'
    ? [`${titles.length.toLocaleString()} rewritten`]
    : [...strip.counts, ...(strip.removed ? [`${strip.removed.titles.length.toLocaleString()} removed`] : [])];
  const pending = new Set(positions);
  return (
    <section className="since-read-strip" data-since-read="" aria-label="Since you last read">
      <Popover.Root>
        <Popover.Trigger asChild>
          <Button variant="ghost" size="sm" className="since-read-summary" aria-label="Since you last read" title={strip.lead}>
            <ChevronDown aria-hidden="true" />
            <span>Since you last read</span>
            <span className="since-read-counts">{counts.join(' · ')}</span>
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="since-read-menu"
            align="start"
            sideOffset={6}
            collisionPadding={12}
            aria-label="Explanation updates"
            onCloseAutoFocus={(event) => {
              // Restore the trigger on Escape. A jump gives focus to the destination heading instead.
              if (destination.current === null) return;
              event.preventDefault();
              onNavigate(destination.current);
              destination.current = null;
            }}
          >
            <div className="since-read-menu-heading">
              <strong>{strip.lead}</strong>
              <span>{counts.join(' · ')}</span>
            </div>
            {titles.map((title, i) => {
              const change = view.result.kind === 'rewritten' ? 'rewritten' : badges[i];
              if (!change) return null;
              const index = i + 1;
              return (
                <Popover.Close key={index} asChild>
                  <button type="button" className="since-read-topic" data-since-read-topic={index} onClick={() => { destination.current = index; }}>
                    {pending.has(index) ? <span className="since-read-dot" role="img" aria-label="Unread" /> : <Check size={14} aria-label="Read" />}
                    <span>{title}</span>
                    <SinceReadBadge change={change} />
                  </button>
                </Popover.Close>
              );
            })}
            {strip.removed && (
              <div className="since-read-removed" data-since-read-removed="">
                <strong>{strip.removed.label}</strong>
                <ul>{strip.removed.titles.map((title, i) => <li key={i}>{title}</li>)}</ul>
              </div>
            )}
            {view.lastRead && (
              <Popover.Close asChild>
                <Button variant="ghost" size="sm" onClick={view.lastRead.open}>
                  <History aria-hidden="true" /> Open version {view.lastRead.number}
                </Button>
              </Popover.Close>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <span className="sr-only" role="status">{counts.join(' · ')} · {positions.length} unread</span>
      {canCollapse && (
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={onlyChanges}
          data-since-read-only=""
          onClick={() => onOnlyChanges(!onlyChanges)}
        >
          <ListFilter aria-hidden="true" />
          {onlyChanges ? 'Show all' : 'Changes only'}
        </Button>
      )}
      {next !== undefined && (
        <Button
          size="sm"
          data-since-read-next={next}
          title={`Jump to ${titles[next - 1]}`}
          onClick={() => onNavigate(next)}
        >
          <ArrowDown aria-hidden="true" />
          Next unread <span>{positions.length.toLocaleString()}</span>
        </Button>
      )}
    </section>
  );
}

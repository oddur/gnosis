import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Popover } from 'radix-ui';
import { AlarmClock, Check, ChevronDown, Circle, ExternalLink, Hourglass, SkipForward, VolumeX, type LucideIcon } from 'lucide-react';
import { TRIAGE_GROUP_LABEL, type TallyLine, type TriageEntry, type TriageGroup } from '../lib/triage';
import type { StepKind, StepOutcome } from '../lib/guided-session';

/**
 * Triage's list (lib/triage.ts): one line per step, grouped Next up, More to do and To decide, then the steps that joined
 * later under New. Each line has its outcome mark, the PR's title, its repository and number, and what kind of step
 * it is. The selected line is the card beside it (components/GuidedSession.tsx). Lines are not tab stops: the list
 * moves with j and k from the Triage root, and a click selects.
 *
 * Narrower than `STRIP_WIDTH`, the list folds to one line above the card ("8 open · Next up"), which opens the list as
 * a popover. Its count is the page heading's and the sidebar badge's (`openCount`), never a position among every line.
 */
export const STRIP_WIDTH = 900;
const KIND_LABEL: Readonly<Record<StepKind, string>> = { reply: 'Reply', changes: 'Changes', review: 'Review', rereview: 'Re-review', merge: 'Merge', fix: 'Fix', decide: 'Decide' };
const MARK: Readonly<Record<StepOutcome, LucideIcon>> = { open: Circle, opened: ExternalLink, done: Check, skipped: SkipForward, snoozed: AlarmClock, muted: VolumeX, parked: Hourglass };
const SAID: Readonly<Record<StepOutcome, string>> = { open: 'open', opened: 'opened', done: 'moved', skipped: 'skipped', snoozed: 'snoozed', muted: 'muted', parked: 'waiting on checks' };
const GROUPS: readonly TriageGroup[] = ['next', 'more', 'decide', 'new'];

export interface TriageListProps {
  entries: readonly TriageEntry[];
  selected: string | undefined;
  onSelect: (id: string) => void;
  /** The repository as the Overview names it: its short name, or owner/repo where two share one. */
  repoLabel: (repo: string) => string;
  /** Each group's open steps, folded ones included: the group headings' counts. */
  openByGroup?: Partial<Record<TriageGroup, number>>;
  /** Decide is long: it folds after its first few until "Show all N", remembered for the day. */
  decide?: { total: number; open: boolean; toggle: () => void };
  /** The open steps the page heading and the sidebar badge count (lib/triage.ts, `openCount`). */
  openSteps?: number;
}

function TriageRows({ entries, selected, onSelect, repoLabel, decide, openByGroup }: TriageListProps) {
  return (
    <>
      {GROUPS.map((group) => {
        const rows = entries.filter((entry) => entry.group === group);
        if (!rows.length) return null;
        return (
          <section key={group} className="triage-group" data-triage-group={group} aria-label={TRIAGE_GROUP_LABEL[group]}>
            <h2 className="triage-group-heading">
              {TRIAGE_GROUP_LABEL[group]}
              <span className="triage-group-count">{(openByGroup?.[group] ?? rows.filter((entry) => entry.open).length) || ''}</span>
            </h2>
            <ul>
              {rows.map((entry) => {
                const outcome = entry.outcome ?? 'open';
                const Mark = MARK[outcome];
                const { kept } = entry;
                return (
                  <li key={entry.id}>
                    <button
                      type="button"
                      tabIndex={-1}
                      className="triage-row"
                      data-triage-row={entry.id}
                      data-outcome={entry.outcome}
                      data-open={entry.open || undefined}
                      aria-current={entry.id === selected ? 'true' : undefined}
                      aria-label={`#${kept.number} ${kept.title}, ${repoLabel(kept.repo)}, ${KIND_LABEL[kept.kind]}: ${SAID[outcome]}`}
                      title={`${kept.title} · ${kept.why}`}
                      onClick={() => onSelect(entry.id)}
                    >
                      <span className="triage-mark" aria-hidden="true">
                        <Mark size={outcome === 'open' ? 8 : 12} strokeWidth={outcome === 'open' ? 3 : 2.25} />
                      </span>
                      <span className="triage-row-text">
                        <span className="triage-row-title">{kept.title}</span>
                        <span className="triage-row-ref">
                          <span className="triage-row-repo">{repoLabel(kept.repo)}</span> #{kept.number} · <span className="triage-kind">{KIND_LABEL[kept.kind]}</span>
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {group === 'decide' && decide && (
              <button type="button" className="triage-more" aria-expanded={decide.open} data-triage-decide-more onClick={decide.toggle}>
                {decide.open ? 'Show fewer' : `Show all ${decide.total}`}
              </button>
            )}
          </section>
        );
      })}
    </>
  );
}

/** The list beside the card, or, narrow, the one-line strip above it that opens the list as a popover. */
export function TriageList(props: TriageListProps & { narrow: boolean }) {
  const { entries, selected, narrow } = props;
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  // The selected line stays in view as j and k move it.
  useEffect(() => {
    if (!selected) return;
    list.current?.querySelector(`[data-triage-row="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected, narrow]);
  useEffect(() => {
    if (!narrow) setOpen(false);
  }, [narrow]);
  if (!narrow)
    return (
      <nav ref={list} className="triage-list" aria-label="Triage steps" data-triage-list>
        <TriageRows {...props} />
      </nav>
    );
  const at = entries.findIndex((entry) => entry.id === selected);
  const group = at >= 0 ? TRIAGE_GROUP_LABEL[entries[at].group] : 'Done';
  const openSteps = props.openSteps ?? entries.filter((entry) => entry.open).length;
  const position = openSteps ? `${openSteps} open` : 'Nothing open';
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <div className="triage-strip" data-triage-strip data-triage-list>
        <Popover.Trigger asChild>
          <button type="button" className="triage-strip-trigger" aria-label={`Steps: ${position}, ${group}`}>
            <span className="triage-strip-position">{position}</span>
            <span className="triage-strip-group">{group}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </Popover.Trigger>
      </div>
      <Popover.Portal>
        <Popover.Content className="triage-popover" align="start" sideOffset={4} data-triage-popover>
          <div ref={list} className="triage-list">
            <TriageRows
              {...props}
              onSelect={(id) => {
                setOpen(false);
                props.onSelect(id);
              }}
            />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** True while `element` is narrower than `STRIP_WIDTH`, measured while `active`. */
export function useNarrow(element: RefObject<HTMLElement | null>, active: boolean) {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node || !active) return;
    const measure = () => setNarrow(node.getBoundingClientRect().width < STRIP_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [element, active]);
  return narrow;
}

export interface DoneLine {
  id: string;
  number: number;
  title: string;
  text: string;
}
/**
 * Nothing is left open: today's tally, what is snoozed and until when, and what is likely to land next (approved,
 * its checks running). Plain facts, no celebration.
 */
export function TriageDone({ tally, snoozed, likely }: { tally: readonly TallyLine[]; snoozed: readonly DoneLine[]; likely: readonly DoneLine[] }) {
  const lines = (heading: string, items: readonly DoneLine[], key: string): ReactNode =>
    items.length > 0 && (
      <section className="triage-done-group" data-triage-done-group={key}>
        <h3 className="triage-group-heading">{heading}</h3>
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <span className="triage-done-title">
                <span className="triage-done-number">#{item.number}</span> {item.title}
              </span>
              <span className="triage-done-when">{item.text}</span>
            </li>
          ))}
        </ul>
      </section>
    );
  return (
    <div className="triage-done" data-triage-done role="status">
      <h2 className="triage-done-heading">Triage done</h2>
      <p className="triage-done-tally" data-triage-tally>
        {tally.length ? `Today: ${tally.map((line) => line.text).join(' · ')}.` : 'Nothing needed you today.'}
      </p>
      {lines('Snoozed', snoozed, 'snoozed')}
      {lines('Likely to land next', likely, 'likely')}
    </div>
  );
}

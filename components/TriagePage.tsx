import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Popover } from 'radix-ui';
import { AlarmClock, Check, ChevronDown, ChevronRight, Circle, ExternalLink, Hourglass, SkipForward, VolumeX, type LucideIcon } from 'lucide-react';
import { TRIAGE_GROUPS, TRIAGE_GROUP_LABEL, type TallyLine, type TriageEntry } from '../lib/triage';
import type { StepKind, StepOutcome } from '../lib/guided-session';
import { triageBadges, type TriageBadgeSource } from '../lib/triage-badges';
import { useOpenedVersion } from '../lib/use-since-read';
import { useViewedFileCount } from '../lib/file-view-progress';

/**
 * Triage's list (lib/triage.ts): one line per step, grouped Next up, the buckets (Ready to merge, To reply, To review,
 * To fix) and To decide, then the steps that joined later under New, open steps only; what was handled today is under
 * Handled today at the bottom, folded until the reader unfolds it. Each line has its outcome mark, the PR's title, its repository and number, and what kind of step
 * it is. The selected line is the card beside it (components/GuidedSession.tsx). Lines are not tab stops: the list
 * moves with j and k from the Triage root, and a click selects.
 *
 * Narrower than `STRIP_WIDTH`, the list folds to one line above the card ("8 open · Next up"), which opens the list as
 * a popover. Its count is the page heading's and the sidebar badge's (`openCount`), never a position among every line.
 */
export const STRIP_WIDTH = 900;
const KIND_LABEL: Readonly<Record<StepKind, string>> = { reply: 'Reply', changes: 'Reply', review: 'Review', rereview: 'Re-review', merge: 'Merge', fix: 'Fix', decide: 'Decide' };
const MARK: Readonly<Record<StepOutcome, LucideIcon>> = { open: Circle, opened: ExternalLink, done: Check, skipped: SkipForward, snoozed: AlarmClock, muted: VolumeX, parked: Hourglass };
const SAID: Readonly<Record<StepOutcome, string>> = { open: 'open', opened: 'opened', done: 'moved', skipped: 'skipped', snoozed: 'snoozed', muted: 'muted', parked: 'waiting on checks' };

export interface TriageListProps {
  entries: readonly TriageEntry[];
  selected: string | undefined;
  onSelect: (id: string) => void;
  /** The repository as the Overview names it: its short name, or owner/repo where two share one. */
  repoLabel: (repo: string) => string;
  /** Decide is long: it folds after its first few until "Show all N", remembered for the day. */
  decide?: { total: number; open: boolean; toggle: () => void };
  /** Handled today: folded until the reader unfolds it, remembered for the day. Its count is every handled step. */
  handled?: { total: number; open: boolean; toggle: () => void };
  /** The open steps the page heading and the sidebar badge count (lib/triage.ts, `openCount`). */
  openSteps?: number;
  /** What a step's badges read (lib/triage-badges.ts): none for a step that is not on the page. */
  badgeSource?: (id: string) => TriageBadgeSource | undefined;
}

interface TriageRowProps {
  // The entry, flat, so the row's memo compares values and only a row that changed renders again.
  id: string;
  outcome?: StepOutcome;
  open: boolean;
  number: number;
  title: string;
  kind: StepKind;
  why: string;
  current: boolean;
  onSelect: (id: string) => void;
  repo: string;
  // The badge source (lib/triage-badges.ts `TriageBadgeSource`), flat, so the row's memo compares values.
  subject?: string;
  explanationId?: string;
  reuseFrom?: string;
  reuseWritten?: number;
  explanationCurrent?: boolean;
  explanationUnread?: boolean;
  url?: string;
  baseSha?: string;
  headSha?: string;
}

/**
 * One step's line. Its badges (lib/triage-badges.ts) say what the reader has of the PR's explanation and files, in
 * words: they read the opened version and the viewed count from their stores' caches, once per store change, never by
 * parsing saved state per render.
 */
const TriageRow = memo(function TriageRow(props: TriageRowProps) {
  const { id, open, number, title, kind, why, current, onSelect, repo, subject, explanationId, reuseFrom, reuseWritten, explanationCurrent, explanationUnread, url, baseSha, headSha } = props;
  const outcome = props.outcome ?? 'open';
  const Mark = MARK[outcome];
  // Only a row with an explanation reads its read record.
  const opened = useOpenedVersion(explanationId && subject ? subject : '');
  const files = useViewedFileCount(url && baseSha && headSha ? { url, baseSha, headSha } : undefined);
  const viewed = files?.viewed;
  const total = files?.total;
  const badges = useMemo(
    () =>
      triageBadges({
        ...(explanationId
          ? { explanation: { id: explanationId, current: !!explanationCurrent, unread: !!explanationUnread, ...(reuseFrom !== undefined && reuseWritten !== undefined ? { reuse: { from: reuseFrom, written: reuseWritten } } : {}) } }
          : {}),
        ...(opened ? { opened } : {}),
        ...(viewed !== undefined && total !== undefined ? { files: { viewed, total } } : {}),
      }),
    [explanationId, explanationCurrent, explanationUnread, reuseFrom, reuseWritten, opened, viewed, total]
  );
  const said = badges.length ? `, ${badges.map((badge) => badge.label).join(', ')}` : '';
  return (
    <li>
      <button
        type="button"
        tabIndex={-1}
        className="triage-row"
        data-triage-row={id}
        data-outcome={props.outcome}
        data-open={open || undefined}
        aria-current={current ? 'true' : undefined}
        aria-label={`#${number} ${title}, ${repo}, ${KIND_LABEL[kind]}: ${SAID[outcome]}${said}`}
        title={`${title} · ${why}`}
        onClick={() => onSelect(id)}
      >
        <span className="triage-mark" aria-hidden="true">
          <Mark size={outcome === 'open' ? 8 : 12} strokeWidth={outcome === 'open' ? 3 : 2.25} />
        </span>
        <span className="triage-row-text">
          <span className="triage-row-title">{title}</span>
          <span className="triage-row-ref">
            <span className="triage-row-repo">{repo}</span> #{number} · <span className="triage-kind">{KIND_LABEL[kind]}</span>
          </span>
          {badges.length > 0 && (
            <span className="triage-row-badges" data-triage-badges>
              {badges.map((badge) => (
                <span key={badge.kind} className="triage-badge" data-triage-badge={badge.kind} title={badge.label}>
                  {badge.text}
                </span>
              ))}
            </span>
          )}
        </span>
      </button>
    </li>
  );
});

/**
 * Each group's heading counts its rows, so the number is what the reader sees; To decide, folded, says how many of how
 * many ("5 of 9").
 */
function TriageRows({ entries, selected, onSelect, repoLabel, decide, handled, badgeSource }: TriageListProps) {
  return (
    <>
      {TRIAGE_GROUPS.map((group) => {
        const rows = entries.filter((entry) => entry.group === group);
        const folded = group === 'handled' && !!handled;
        if (!rows.length && !(folded && handled.total > 0)) return null;
        // Folded, Handled today still shows the selected step when it is a handled one: its name says so.
        const handledLabel = folded ? `${TRIAGE_GROUP_LABEL.handled}, ${handled.total}${!handled.open && rows.length ? ', showing the selected step' : ''}` : '';
        return (
          <section key={group} className="triage-group" data-triage-group={group} aria-label={TRIAGE_GROUP_LABEL[group]}>
            {folded ? (
              <h2 className="triage-group-heading">
                <button type="button" className="triage-group-toggle" aria-expanded={handled.open} aria-label={handledLabel} data-triage-handled-toggle onClick={handled.toggle}>
                  <ChevronRight size={12} aria-hidden="true" className="triage-group-chevron" />
                  {TRIAGE_GROUP_LABEL[group]}
                  <span className="triage-group-count">{handled.total}</span>
                </button>
              </h2>
            ) : (
              <h2 className="triage-group-heading">
                {TRIAGE_GROUP_LABEL[group]}
                <span className="triage-group-count">{group === 'decide' && decide && !decide.open ? `${rows.length} of ${decide.total}` : rows.length}</span>
              </h2>
            )}
            {rows.length > 0 && <ul>
              {rows.map((entry) => {
                const source = badgeSource?.(entry.id);
                return (
                  <TriageRow
                    key={entry.id}
                    id={entry.id}
                    {...(entry.outcome ? { outcome: entry.outcome } : {})}
                    open={entry.open}
                    number={entry.kept.number}
                    title={entry.kept.title}
                    kind={entry.kept.kind}
                    why={entry.kept.why}
                    current={entry.id === selected}
                    onSelect={onSelect}
                    repo={repoLabel(entry.kept.repo)}
                    subject={source?.subject}
                    explanationId={source?.explanation?.id}
                    reuseFrom={source?.explanation?.reuse?.from}
                    reuseWritten={source?.explanation?.reuse?.written}
                    explanationCurrent={source?.explanation?.current}
                    explanationUnread={source?.explanation?.unread}
                    url={source?.pr.url}
                    baseSha={source?.pr.baseSha}
                    headSha={source?.pr.headSha}
                  />
                );
              })}
            </ul>}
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
  const { entries, selected, narrow, onSelect } = props;
  const [open, setOpen] = useState(false);
  // One function while `onSelect` stays the same, so the popover's rows keep their memo.
  const selectAndClose = useCallback(
    (id: string) => {
      setOpen(false);
      onSelect(id);
    },
    [onSelect]
  );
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
              onSelect={selectAndClose}
            />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** True while `element` is narrower than the threshold, measured while `active`. */
export function useNarrow(element: RefObject<HTMLElement | null>, active: boolean, threshold = STRIP_WIDTH) {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node || !active) return;
    const measure = () => setNarrow(node.getBoundingClientRect().width < threshold);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [element, active, threshold]);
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

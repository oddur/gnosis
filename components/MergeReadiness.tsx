import { useRef, useState, type ReactNode } from 'react';
import { CloseWhenHidden } from './PrActionControls';
import { Popover } from 'radix-ui';
import { AlertCircle, CheckCircle2, ChevronDown, CircleHelp, Clock3 } from 'lucide-react';
import { conflictIcon } from '../lib/interface-icons';
import { readinessLabel, type MergeReadiness } from '../lib/merge-readiness';
import { timeAgo } from '../lib/utils';

import { READINESS_REVIEW_LABELS as REVIEW_LABELS } from '../lib/queue-status';
function readinessIcon(readiness: MergeReadiness) {
  return readiness.label === 'Merge conflicts'
    ? conflictIcon
    : readiness.mismatch
      ? CircleHelp
      : readiness.tone === 'success'
        ? CheckCircle2
        : readiness.tone === 'danger'
          ? AlertCircle
          : readiness.tone === 'warning'
            ? Clock3
            : CircleHelp;
}

export function ReadinessBadge({ readiness, reviewStatusShown = false, staleLabel = 'Out of date', note, compact = false }: {
  readiness: MergeReadiness;
  reviewStatusShown?: boolean;
  staleLabel?: string;
  /** A last sentence for the tooltip, such as the statuses a queue row does not show. */
  note?: string;
  /** Use short queue labels and keep the full verdict in the tooltip. */
  compact?: boolean;
}) {
  if (reviewStatusShown && REVIEW_LABELS.includes(readiness.label)) return null;
  const Icon = readinessIcon(readiness);
  const label = readinessLabel(readiness, staleLabel);
  const compactBlockers = compact && !readiness.stale && readiness.label === 'Stack has merge blockers';
  const shortLabel = compact && !readiness.stale && (
    compactBlockers ? (readiness.blockedCount ? `${readiness.blockedCount} blocked` : 'Blocked') :
    readiness.label === 'Merge conflicts' ? 'Conflicts' :
    readiness.label === 'Checks need attention' ? 'Check issues' : null
  );
  const description = [
    compact ? `${label}${readiness.blockedCount ? ` · ${readiness.blockedCount} blocked` : ''}.` : '',
    ...readiness.details,
    readiness.checkedAt ? `Last checked ${new Date(readiness.checkedAt).toLocaleString()}.` : '',
    note ?? '',
  ].filter(Boolean).join(' ');
  return (
    <><span className={`merge-readiness-badge is-${readiness.tone}`} title={description}>
      <Icon size={14} aria-hidden="true" />
      <span>{shortLabel || label}</span>
    </span>{!!readiness.blockedCount && !compactBlockers && <span className="merge-readiness-blocked">{readiness.blockedCount} blocked</span>}</>
  );
}

/**
 * Merge readiness in the PR header on every tab (#542): a chip with the verdict, such as "Checks running". Its popover
 * has the full sentences, the checks and when Gnosis last checked (`children`).
 */
export function ReadinessChip({ readiness, staleLabel = 'Out of date', reviewStatusShown = false, review, open, onOpenChange, children }: {
  readiness: MergeReadiness;
  staleLabel?: string;
  reviewStatusShown?: boolean;
  /**
   * The PR's review decision, said in the same sentence (#690): "Approved, ready to merge". One chip carries the merge
   * verdict and the review, both as GitHub reports them, so two pills can never disagree.
   */
  review?: { label: string; tone: MergeReadiness['tone'] | 'info' };
  /** Controls the popover, for a shortcut that opens an action inside it (the PR header's Update, ⌘⇧U). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: ReactNode;
}) {
  if (reviewStatusShown && REVIEW_LABELS.includes(readiness.label)) return null;
  const Icon = readinessIcon(readiness);
  const verdict = readinessLabel(readiness, staleLabel);
  // An out-of-date verdict already says so once: the review's own "· Out of date" is not repeated.
  const reviewLabel = review && (readiness.stale ? review.label.replace(/ · (Out of date|Status needs refresh)$/, '') : review.label);
  const label = reviewLabel && !REVIEW_LABELS.includes(readiness.label) && reviewLabel !== verdict ? `${reviewLabel}, ${lowerFirst(verdict)}` : verdict;
  // Fail closed: a review can only raise the chip's urgency (changes requested, awaiting review), never make it green.
  // An approved PR whose merge status is unknown stays muted.
  const raises = review && (review.tone === 'danger' || review.tone === 'warning') ? review.tone : undefined;
  const tone = raises && urgency(raises) < urgency(readiness.tone) ? raises : readiness.tone;
  return <ReadinessChipPopover readiness={{ ...readiness, tone }} label={label} Icon={Icon} sourced={!!review} open={open} onOpenChange={onOpenChange}>{children}</ReadinessChipPopover>;
}
/** A target inside an open menu, such as the Update menu the merge-status popover holds. */
const insideMenu = (target: EventTarget | null) => target instanceof Element && !!target.closest('[role=menu]');
/** "Ready to merge" reads "ready to merge" after a review; a name such as GitHub keeps its capital. */
const lowerFirst = (text: string) => (/^[A-Z][a-z]/.test(text) && !text.startsWith('GitHub') ? text[0].toLowerCase() + text.slice(1) : text);
const urgency = (tone: MergeReadiness['tone']) => ({ danger: 0, warning: 1, success: 2, muted: 4 })[tone];

function ReadinessChipPopover({ readiness, label, Icon, sourced = false, open: controlled, onOpenChange, children }: { readiness: MergeReadiness; label: string; Icon: ReturnType<typeof readinessIcon>; sourced?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode }) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = (value: boolean) => {
    setOwn(value);
    onOpenChange?.(value);
  };
  const content = useRef<HTMLDivElement>(null);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <CloseWhenHidden open={open} onClose={() => setOpen(false)} content={content} />
      <Popover.Trigger asChild>
        <button type="button" className={`merge-readiness-badge merge-readiness-chip is-${readiness.tone}`} aria-label={`${label}${sourced ? ', as GitHub reports it' : ''}. Merge readiness details`}>
          <Icon size={14} aria-hidden="true" />
          {label === 'All open PRs meet merge requirements' ? (
            <span><span className="sr-only">{label}</span><span aria-hidden="true">Requirements met</span></span>
          ) : <span>{label}</span>}
          {sourced && !label.includes('GitHub') && <span className="merge-readiness-source" aria-hidden="true">GitHub</span>}
          {!!readiness.blockedCount && <span className="merge-readiness-blocked">{readiness.blockedCount} blocked</span>}
          <ChevronDown size={12} aria-hidden="true" className="merge-readiness-chevron" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content ref={content} className="readiness-popover" align="end" sideOffset={6} collisionPadding={12} tabIndex={-1}
          onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }}
          // The PR's settings render here through a portal (components/PrActions.tsx), so their menus (Update, the
          // auto-merge method) are not React children of this popover: using one must not close it (#690).
          onFocusOutside={(event) => { if (insideMenu(event.target)) event.preventDefault(); }}
          onInteractOutside={(event) => { if (insideMenu(event.target)) event.preventDefault(); }}>
          <p className={`merge-readiness-badge is-${readiness.tone}`}>
            <Icon size={14} aria-hidden="true" />
            <span>{label}</span>
          </p>
          {readiness.details.length > 0 && (
            <ul>
              {readiness.details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          )}
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** `updating` marks a saved status that GitHub is confirming. */
export function ReadinessCheckedAt({ readiness, label = 'Checked', updating = false }: { readiness: MergeReadiness; label?: string; updating?: boolean }) {
  return (
    <span className="merge-readiness-checked">
      {readiness.checkedAt ? (
        <>
          {label}{' '}
          <time
            dateTime={new Date(readiness.checkedAt).toISOString()}
            title={new Date(readiness.checkedAt).toLocaleString()}
          >
            {timeAgo(new Date(readiness.checkedAt).toISOString())}
          </time>
        </>
      ) : (
        'Not checked for this revision'
      )}
      {updating && ' · updating'}
    </span>
  );
}

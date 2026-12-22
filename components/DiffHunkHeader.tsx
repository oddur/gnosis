import { Fragment, useId, type ReactNode } from 'react';
import { revealLabel, spokenChain, type HunkScope } from '../lib/hunk-scopes';
import type { DefinitionReveal } from '../lib/syntax-scope';
import { hiddenTargetText, type DiffGap, type HiddenTarget, type HunkCounts, type HunkRange } from '../lib/diff-gaps';
import { hunkTagInfo, hunkTagTitle, type HunkTagEntry } from '../lib/hunk-tags';

/**
 * A hunk header's parts (#393, #395): where the hunk is, its lines and what it changes. Changes' diff (ChangesDiff) and
 * the exported explanation's reader (components/ExplanationSnapshotView.tsx) both draw their hunk headers from these,
 * so the two read the same.
 */

const lines = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'line' : 'lines'}`;

/** A crumb's text: its kind word, tinted as the syntax theme tints keywords, then its name. */
function CrumbText({ crumb, keyword }: { crumb: string; keyword?: string }) {
  if (!keyword || !crumb.startsWith(`${keyword} `)) return <code>{crumb}</code>;
  return (
    <code>
      <span className="diff-gap-kind">{keyword}</span> {crumb.slice(keyword.length + 1)}
    </code>
  );
}

const PROVISIONAL_TITLE = "From GitHub's hunk header; the full location appears once the file is parsed.";

/**
 * Where the hunk below a bar is (#393): a breadcrumb of the definitions around the hunk, such as
 * `impl StoreBridge › fn save`. The file header above already names the file, so the file is only in the tooltip and the
 * accessible label. A long chain keeps the innermost two crumbs, with "…" for the outer ones. Each crumb whose
 * definition is not all on screen reveals it: whole up to the cap, else its signature. The breadcrumb starts at the
 * code's text column, in the code's type, so a provisional crumb resolves in place.
 */
export function HunkScopeLabel({
  scope,
  file,
  onShow,
}: {
  scope: HunkScope;
  file: string;
  onShow?: (reveal: DefinitionReveal) => void;
}) {
  const spoken = spokenChain(file, scope.chain);
  const crumbs = scope.chain;
  const innermost = scope.chain.at(-1);
  const separator = (
    <span className="diff-gap-crumb-separator" aria-hidden="true">
      ›
    </span>
  );
  return (
    <span
      className="diff-gap-scope"
      data-scope-kind={scope.provisional ? 'provisional' : scope.definition.kind}
      data-provisional={scope.provisional || undefined}
    >
      <span
        className="diff-gap-symbol"
        role="group"
        aria-label={spoken}
        title={scope.provisional ? `${spoken}\n${PROVISIONAL_TITLE}` : spoken}
      >
        {crumbs.length > 1 && (
          <span className="diff-gap-more" aria-hidden="true">
            …
          </span>
        )}
        {crumbs.map((crumb, index) => {
          const lead = index > 0 && separator;
          const last = crumb === innermost;
          const text = (
            <CrumbText crumb={crumb.definition.crumb} keyword={crumb.provisional ? undefined : crumb.definition.crumbKeyword} />
          );
          const { reveal } = crumb;
          return (
            <span key={index} className="diff-gap-crumb-group" data-last={last || undefined}>
              {lead}
              {reveal && onShow ? (
                <button
                  type="button"
                  className="diff-gap-crumb"
                  data-crumb=""
                  data-innermost={last || undefined}
                  title={revealLabel({ definition: crumb.definition, reveal })}
                  onClick={() => onShow(reveal)}
                >
                  {text}
                </button>
              ) : (
                <span className="diff-gap-crumb" data-crumb="" data-innermost={last || undefined}>
                  {text}
                </span>
              )}
            </span>
          );
        })}
      </span>
    </span>
  );
}

/**
 * A hunk outside every definition (imports, top-level statements): "top level", muted. Shown only once the file is
 * parsed, so it always means "outside every definition", never "not known yet".
 */
export function TopLevelLabel({ file }: { file: string }) {
  return (
    <span className="diff-gap-scope" data-scope-kind="file">
      <span className="diff-gap-symbol" role="group" aria-label={`In ${file}, outside any definition`} title={`${file}, outside any definition`}>
        <span className="diff-gap-crumb" data-crumb-file="" data-innermost="" data-top-level="">
          top level
        </span>
      </span>
    </span>
  );
}

/** The hunk's lines, at the bar's end: `L41–58`, or `old L12–20` for a hunk that only deletes. */
export function RangeLabel({ range }: { range: HunkRange }) {
  return (
    <span className="diff-gap-range" data-hunk-range="" title={range.spoken}>
      <span aria-hidden="true">{range.label}</span>
      <span className="sr-only">{range.spoken}</span>
    </span>
  );
}

/** What the hunk changes, beside its lines: `+12 −3` in the code's green and red; one side alone when the other is 0. */
export function CountsLabel({ counts }: { counts: HunkCounts }) {
  const { added, deleted } = counts;
  if (!added && !deleted) return null;
  const spoken = [added && `${lines(added)} added`, deleted && `${lines(deleted)} deleted`].filter(Boolean).join(', ');
  return (
    <span className="diff-gap-counts" title={spoken}>
      <span aria-hidden="true">
        {added > 0 && <span className="diff-gap-added">+{added}</span>}
        {deleted > 0 && <span className="diff-gap-deleted">−{deleted}</span>}
      </span>
      <span className="sr-only">{spoken}</span>
    </span>
  );
}

/** A hunk's code-class tag in its header (lib/hunk-tags.ts), and the place a count line's jump looks for. */
export interface HeaderTag {
  entry: HunkTagEntry;
  /** The explanation's place for this hunk (`a41`), when it has one. */
  at?: string;
}

/**
 * The code-class chip at the start of a hunk header: the tag's word, always, so colour is never the only signal. Its
 * meaning, a secondary tag and where the tag came from show on hover, and on keyboard focus: the chip is in the tab
 * order, describes itself to screen readers, and shows the same text in a small card while focused. Changes, the
 * Explanation and the exported reader draw the same chip.
 */
export function HunkTagChip({ tag }: { tag: HeaderTag }) {
  const id = useId();
  const info = hunkTagInfo(tag.entry.tag);
  const title = hunkTagTitle(tag.entry);
  return (
    <>
      <span
        className="hunk-tag"
        // A note with a description, not a control: focus only brings up its meaning.
        role="note"
        tabIndex={0}
        aria-label={`${info.label} tag`}
        aria-describedby={`${id}-meaning`}
        data-hunk-tag={info.id}
        data-tag-group={info.group}
        data-tag-source={tag.entry.source}
        data-hunk-tag-at={tag.at}
        title={title}
        onFocus={(event) => {
          const chip = event.currentTarget;
          placeMeaning(chip);
          // Again once styles have caught up with :focus-visible, should they not have when focus arrived.
          requestAnimationFrame(() => placeMeaning(chip));
        }}
      >
        {info.label}
      </span>
      {/* Not displayed until the chip has keyboard focus, so it is never read twice, copied or found in the page;
          aria-describedby still reads a hidden element's text. */}
      <span id={`${id}-meaning`} className="hunk-tag-meaning" data-hunk-tag-meaning="" aria-hidden="true">
        {title}
      </span>
    </>
  );
}

/**
 * Puts the focus card above the chip when the box that clips it (a file's frame, which clips overflow) has no room for
 * it below, as under a file's last short hunk.
 */
function placeMeaning(chip: HTMLElement) {
  const card = chip.nextElementSibling as HTMLElement | null;
  if (!card) return;
  delete card.dataset.above;
  // Shown only when focused from the keyboard (:focus-visible); otherwise there is nothing to place.
  if (getComputedStyle(card).display === 'none') return;
  let clip = chip.parentElement;
  while (clip && getComputedStyle(clip).overflowY === 'visible') clip = clip.parentElement;
  const bottom = clip ? clip.getBoundingClientRect().bottom : window.innerHeight;
  if (card.getBoundingClientRect().bottom > bottom) card.dataset.above = '';
}

/** A hunk header's "Changed since you viewed", with the way to its first such line when the diff can go there. */
export interface SinceLabel {
  onGo?: () => void;
  /**
   * The link's words and tooltip: "Changed since you viewed" by default. Changes since the review say "Go to change"
   * (lib/since-review.ts), with the tooltip naming the review. `null`: no label, only `toggle`.
   */
  label?: string | null;
  title?: string;
  /** Right after the label: "Only what changed" (components/SinceReviewDiff.tsx). */
  toggle?: ReactNode;
}

/**
 * A hunk header's contents, in DOM order as on screen: the expand chevrons in the line-number gutter, the breadcrumb
 * from the code's text column, the bar's other controls, and what the hunk changes and its lines at the end. Pinned,
 * the breadcrumb and the lines follow the reader: ChangesDiff writes the location of the top line in view into the
 * `-live` slots, which sit over the hunk's own in the same grid cell, so the swap never changes the bar's size. Only
 * the shown one of the two locations is in the tab order and the accessibility tree: pinned, the reader's crumbs are
 * buttons that scroll to their definitions (#417). Nothing is announced as the reader scrolls: there is no live
 * region, and the reader's line stays hidden from screen readers.
 */
export function HeaderRow({
  gutter,
  location,
  controls,
  range,
  counts,
  live,
  action,
  since,
  tag,
  lead,
}: {
  /** The hunk's code-class tag, first in the hunk's part of the bar, after `lead` (lib/hunk-tags.ts). */
  tag?: HeaderTag;
  /**
   * What the gap above the hunk leaves out (#563): changes another section, block or topic shows. It comes first, in a
   * segment of its own, so the hunk's tag, location and lines that follow never read as its label.
   */
  lead?: ReactNode;
  gutter?: ReactNode;
  location?: ReactNode;
  controls?: ReactNode;
  range?: HunkRange;
  counts?: HunkCounts;
  /**
   * The hunk holds lines changed since the reader viewed it (lib/since-viewed.ts), or an item that did
   * (lib/symbol-carry.ts): the label goes to the first of them.
   */
  since?: SinceLabel;
  /** The bar heads a hunk, and pins: it has the slots the reader's location is written into. */
  live?: boolean;
  /** What acts on the breadcrumb's definition ("Show whole function"), right after it. */
  action?: ReactNode;
}) {
  return (
    <>
      <span className="diff-gap-gutter">{gutter}</span>
      {lead && (
        <span className="diff-gap-lead" data-gap-lead="">
          {lead}
        </span>
      )}
      {tag && (
        <span className="diff-gap-tag">
          <HunkTagChip tag={tag} />
        </span>
      )}
      <span className="diff-gap-where">
        {location}
        {live && <span className="diff-gap-live" role="group" />}
      </span>
      {action && <span className="diff-gap-act">{action}</span>}
      {/* Hidden, not removed, while the bar is pinned, so pinning never changes its height. */}
      <span className="diff-gap-controls">{controls}</span>
      {(range || counts) && (
        <span className="diff-gap-end">
          {since &&
            since.label !== null &&
            (since.onGo ? (
              <button
                type="button"
                className="diff-gap-since"
                data-since-jump=""
                title={since.title ?? 'Go to the first line that changed since you viewed'}
                onClick={since.onGo}
              >
                {since.label ?? 'Changed since you viewed'}
              </button>
            ) : (
              <span className="diff-gap-since">{since.label ?? 'Changed since you viewed'}</span>
            ))}
          {since?.toggle}
          {counts && <CountsLabel counts={counts} />}
          <span className="diff-gap-lines">
            {range && <RangeLabel range={range} />}
            {live && <span className="diff-gap-live-line" aria-hidden="true" />}
          </span>
        </span>
      )}
    </>
  );
}

// ── Gaps over changes shown elsewhere (#563) ─────────────────────────────────────────────────────────────────────────
// Shared by the diff's gap bars (components/ChangesDiff.tsx) and the exported reader's (components/ExplanationSnapshotView.tsx).

/** What a gap says about the changes it holds: where they went, or the block of the topic that shows them. */
export type GapTargets = Pick<DiffGap, 'hiddenIn' | 'elsewhere' | 'elsewhereLine'>;

/** A section's gap over changes it leaves out (#563), as screen readers hear it: what it hides and where it went. */
export function hiddenLabel(part: { gap: GapTargets; hidden?: number }): string {
  const targets = (part.gap.hiddenIn ?? []).map(hiddenTargetText).join('; ');
  return `${part.hidden ? `${lines(part.hidden)} hidden` : 'Changes hidden'}: ${targets}`;
}

/**
 * Where the changes a section leaves out here went (#563): "fn supersede, fn adopt: section 3 ↗" jumps to the section
 * that shows them, and "40 lines left out: open in Changes ↗" opens them in Changes. A change another block of the
 * same section shows follows, as `elsewhereBody`.
 */
export function hiddenBody(
  gap: GapTargets,
  onOpenHidden?: (target: HiddenTarget) => (() => void) | undefined,
  onShowElsewhere?: (run: number, line?: number) => void
) {
  const dot = (
    <span className="diff-gap-dot" aria-hidden="true">
      ·
    </span>
  );
  return (
    <>
      {(gap.hiddenIn ?? []).map((target, index) => {
        const text = hiddenTargetText(target);
        const action = target.kind === 'section' ? `go to section ${target.section}` : 'open in Changes';
        const key = target.kind === 'section' ? `section-${target.section}-${target.filePath ?? ''}` : 'outside';
        const open = onOpenHidden?.(target);
        return (
          <Fragment key={key}>
            {index > 0 && dot}
            {open ? (
              <button
                type="button"
                className="diff-context-button diff-gap-text diff-gap-hidden"
                data-hidden-target={target.kind}
                data-section={target.kind === 'section' ? target.section : undefined}
                aria-label={`${text}: ${action}`}
                title={target.kind === 'section' ? `Shown in section ${target.section}` : 'Open these lines in Changes'}
                onClick={open}
              >
                <span className="diff-gap-hidden-text">{target.kind === 'outside' ? `${text}: open in Changes` : text}</span>
                <span aria-hidden="true"> ↗</span>
              </button>
            ) : (
              <span className="diff-gap-count" data-hidden-target={target.kind}>
                {text}
              </span>
            )}
          </Fragment>
        );
      })}
      {gap.elsewhere !== undefined && (
        <>
          {dot}
          {elsewhereBody(gap, onShowElsewhere)}
        </>
      )}
    </>
  );
}
export const ELSEWHERE = 'Shown in another part of this topic';

/** A topic's gap over a change another block of the file shows: it says so and offers the way there. */
export function elsewhereBody(gap: GapTargets, onShowElsewhere?: (run: number, line?: number) => void) {
  return (
    <>
      <span className="diff-gap-count">{ELSEWHERE}</span>
      {onShowElsewhere && (
        <>
          <span className="diff-gap-dot" aria-hidden="true">
            ·
          </span>
          <button type="button" className="diff-context-button diff-gap-text" onClick={() => gap.elsewhere !== undefined && onShowElsewhere(gap.elsewhere, gap.elsewhereLine)}>
            Go to it
          </button>
        </>
      )}
    </>
  );
}

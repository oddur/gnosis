import type { LinePoint } from './hunk-scopes';

/**
 * What holds "Only what changed since your review" (components/SinceReviewDiff.tsx): the comparison's rows, numbered
 * by the baseline and the head. They are not the PR diff's rows, so the PR diff's line lookups and marks skip them.
 */
export const COMPARISON_HOLDER = '[data-since-review-interdiff]';

/**
 * The diffs under `scope`, without a diff or an editor inside one's annotations, such as a conflict's in-place editor
 * (#445 item 11), and without the comparison's rows: marks and line lookups are for the diff's own rows, never for
 * code in a card under them.
 */
export function diffHosts(scope: ParentNode): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>('diffs-container')].filter(
    (host) => !host.parentElement?.closest('diffs-container') && !host.closest(COMPARISON_HOLDER)
  );
}

/**
 * The row of a line on one side, in the diffs under `scope`: deleted rows and the old column's rows carry old
 * numbers in `data-line`, the rest new ones, with the other side's number in `data-alt-line`.
 */
export function lineElement(scope: ParentNode, side: LinePoint['side'], line: number): HTMLElement | undefined {
  const selector = `[data-line="${line}"], [data-alt-line="${line}"]`;
  for (const host of diffHosts(scope))
    for (const row of host.shadowRoot?.querySelectorAll<HTMLElement>(selector) ?? []) {
      const type = row.dataset.lineType;
      if (type === (side === 'before' ? 'change-addition' : 'change-deletion')) continue;
      const own = type === 'change-addition' || type === 'change-deletion' || (side === 'before') === !!row.closest('[data-deletions]');
      if (Number(own ? row.dataset.line : row.dataset.altLine) === line) return row;
    }
  return undefined;
}

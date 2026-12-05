import { SINCE_BAR, SINCE_GUTTER_TINT, SINCE_INK, SINCE_NUMBER_INK, SINCE_TINT } from './code-palette';
import { describeLine } from './line-descriptions';

/**
 * "Since you viewed" (lib/since-viewed.ts) on a diff's rows: each new line changed since the reader viewed the file
 * keeps its line-number cell clearly tinted purple, with a small purple dot before its number (`--code-info-strong`) and the
 * number in a near-white purple (`--code-info-number`), and a faint purple tint under its text, over the line's own green, red or plain
 * surface, for as long as it shows. No bar on the cell's edge (DESIGN.md, No side-stripe
 * indicators). Purple is what the file tree and the outline say "changed since
 * you viewed" in. The code surface is a dark theme in both app themes, so the ink is the dark theme's `--color-info`,
 * as `--code-info` (tokens.css), like the code tier's other inks. All are backgrounds and inks of the cells
 * themselves: no element, nothing moves, and the transient "here" band still plays on top.
 *
 * The rows live in Pierre's shadow roots, so the CSS is part of ChangesDiff's.
 */
const SINCE_TINT_LAYER = (amount: number) =>
  `linear-gradient(color-mix(in srgb, var(--code-info, ${SINCE_BAR}) ${Math.round(amount * 100)}%, transparent), color-mix(in srgb, var(--code-info, ${SINCE_BAR}) ${Math.round(amount * 100)}%, transparent))`;
/**
 * The since mark on a line-number cell, as background layers (the dot, then the tint), so a cell that carries another
 * mark of its own (a line a resolver wrote, lib/diff-here.ts) can lay both. Each property lists one value per layer.
 */
export const SINCE_GUTTER_LAYERS = {
  image: `radial-gradient(circle, var(--code-info-strong, ${SINCE_INK}) 0 2.5px, transparent 3px), ${SINCE_TINT_LAYER(SINCE_GUTTER_TINT)}`,
  size: '8px 8px, auto',
  position: '0.5ch calc(0.5lh - 4px), 0 0',
  repeat: 'no-repeat, repeat',
};
export const SINCE_CSS = `
[data-line][data-since-line] {
  background-image: ${SINCE_TINT_LAYER(SINCE_TINT)};
}
[data-column-number][data-since-line] {
  background-image: ${SINCE_GUTTER_LAYERS.image};
  background-size: ${SINCE_GUTTER_LAYERS.size};
  background-position: ${SINCE_GUTTER_LAYERS.position};
  background-repeat: ${SINCE_GUTTER_LAYERS.repeat};
  color: var(--code-info-number, ${SINCE_NUMBER_INK});
}
@media (forced-colors: active) { [data-column-number][data-since-line] { outline: 1px solid Highlight; outline-offset: -1px; } }`;

/** What a marked line says to assistive technology, and in its line number's tooltip: read when the reader reaches it. */
export { SINCE_LINE_DESCRIPTION } from './line-descriptions';

/**
 * Marks the new side's rows changed since the reader viewed the file (`data-since-line`), context or added, with their
 * gutter cells; the first row of each run also carries `data-since-start`, for the browser checks. Each marked row is
 * described for assistive technology, with no live region, so nothing is announced as the reader scrolls. Attributes
 * change only where they differ; a diff with nothing to mark and nothing marked costs one query.
 */
export function markSince(host: Element, lines: ReadonlySet<number>) {
  const root = host.shadowRoot;
  if (!root) return;
  if (!lines.size && !root.querySelector('[data-since-line]')) return;
  const gutters = new Map<string, Element>();
  for (const cell of root.querySelectorAll('[data-column-number]'))
    if (!cell.closest('[data-deletions]')) gutters.set(cell.getAttribute('data-line-index') ?? '', cell);
  const write = (element: Element | undefined, on: boolean, attribute: string) => {
    if (!element || element.hasAttribute('data-since-line') === on) return;
    element.toggleAttribute('data-since-line', on);
    // With any other mark's text, such as a line a resolver wrote (lib/line-descriptions.ts).
    describeLine(element, attribute);
  };
  for (const row of root.querySelectorAll<HTMLElement>('[data-line]')) {
    if (row.closest('[data-deletions]')) continue;
    const line = Number(row.dataset.line);
    const on = row.dataset.lineType !== 'change-deletion' && lines.has(line);
    write(row, on, 'aria-description');
    write(gutters.get(row.getAttribute('data-line-index') ?? ''), on, 'title');
    const start = on && !lines.has(line - 1);
    if (row.hasAttribute('data-since-start') !== start) row.toggleAttribute('data-since-start', start);
  }
}

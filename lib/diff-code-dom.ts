import type { SelectedDiffLine } from './chat-selection';

/**
 * Reading a diff's rows from the DOM (Pierre's, inside each diff's shadow root): the selection actions
 * (components/ReviewSelectionActions.tsx) and ⌘-click on a name (components/DiffSymbolLinks.tsx) share these.
 */

/** The code row around a node: a diff's `[data-code] [data-line]`, or a row tagged with its file. */
export function codeLine(node: Node): HTMLElement | null {
  const element = node instanceof Element ? node : node.parentElement;
  return (
    element?.closest<HTMLElement>(
      '[data-code] [data-line], [data-file-path][data-line-number], [data-file-path][data-base-line]'
    ) ?? null
  );
}

/** A diff row's own line number and kind. Rows in a split diff's old column, and deleted rows, are old lines. */
export function lineOf(element: HTMLElement): SelectedDiffLine | undefined {
  const type = element.dataset.lineType ?? '';
  const old =
    type === 'change-deletion' || (!type.startsWith('change-addition') && !!element.closest('[data-deletions]'));
  const own = Number(element.dataset.line ?? (old ? element.dataset.baseLine : element.dataset.lineNumber));
  if (!Number.isInteger(own) || own < 1) return undefined;
  return { line: own, type: old ? 'deletion' : type === 'change-addition' ? 'addition' : 'context' };
}

/** A data attribute on a node or around it, out through the diff's shadow host. */
export function datasetUp(node: Node, key: 'filePath' | 'suggestScope'): string | undefined {
  let current: Node | null = node;
  while (current) {
    if (current instanceof HTMLElement && current.dataset[key]) return current.dataset[key];
    const parent: Node | null = current.parentNode;
    current = parent instanceof ShadowRoot ? parent.host : parent;
  }
  return undefined;
}

/** How many characters of a row's text come before a DOM position in it. */
export function textOffsetIn(row: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(row);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** A range over columns `start`..`end` of a row's text, across however many text nodes hold them. */
export function rangeIn(row: HTMLElement, start: number, end: number): Range | undefined {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let seen = 0,
    started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (!started && start <= seen + length) {
      range.setStart(node, start - seen);
      started = true;
    }
    if (started && end <= seen + length) {
      range.setEnd(node, end - seen);
      return range;
    }
    seen += length;
  }
  return undefined;
}

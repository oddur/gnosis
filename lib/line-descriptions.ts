/**
 * What a marked diff row says to assistive technology (`aria-description`) and in its line number's tooltip (`title`):
 * one text from every mark the row has, so marks never overwrite each other's. Each mark's writer toggles its own
 * attribute, then calls `describeLine`.
 */
export const WRITTEN_LINE_DESCRIPTION = 'Neither side had this line. Read it carefully.';
export const SINCE_LINE_DESCRIPTION = 'Changed since you viewed.';
const MARKS: readonly (readonly [attribute: string, text: string])[] = [
  ['data-written-line', WRITTEN_LINE_DESCRIPTION],
  ['data-since-line', SINCE_LINE_DESCRIPTION],
];

/** The text for an element's marks, or undefined with none. */
export function lineDescription(has: (attribute: string) => boolean): string | undefined {
  const text = MARKS.filter(([attribute]) => has(attribute))
    .map(([, value]) => value)
    .join(' ');
  return text || undefined;
}

/** Writes `attribute` from every mark the element has, or removes it when it has none. */
export function describeLine(element: Element, attribute: string) {
  const text = lineDescription((mark) => element.hasAttribute(mark));
  if (text === undefined) element.removeAttribute(attribute);
  else if (element.getAttribute(attribute) !== text) element.setAttribute(attribute, text);
}

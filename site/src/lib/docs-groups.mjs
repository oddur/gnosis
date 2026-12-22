// The docs sidebar groups, in sidebar order. Each page's `group` frontmatter names one; `order` sorts pages inside it.
// A .mjs file, so src/content.config.mjs can import it (see the note there).
export const DOCS_GROUPS = /** @type {const} */ (['Get started', 'Review', 'Merge', 'Set up']);

/**
 * Sorts docs entries by group, then by `order`, and returns them grouped. Empty groups are dropped.
 * @template {{ data: { group: string, order: number } }} T
 * @param {T[]} entries
 * @returns {{ label: string, entries: T[] }[]}
 */
export function groupDocs(entries) {
  const sorted = [...entries].sort((a, b) => a.data.order - b.data.order);
  return DOCS_GROUPS.map((label) => ({ label, entries: sorted.filter((entry) => entry.data.group === label) })).filter(
    (group) => group.entries.length > 0
  );
}

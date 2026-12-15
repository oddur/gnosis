import type { SearchDestination, SearchDocument, SearchHit } from './command-search';
import { hunkRows, rangeRows } from './explanation-ranges';
import type { ReviewGuide } from './types';

export const paletteFilters = ['All', 'PRs', 'Code', 'Explanations', 'Comments'] as const;
export type PaletteFilter = (typeof paletteFilters)[number];

const category = {
  pr: 'PRs',
  stack: 'PRs',
  file: 'Code',
  comment: 'Comments',
  briefing: 'Explanations',
  topic: 'Explanations',
  insight: 'Explanations',
  explainer: 'Explanations',
  view: 'Workspace',
  repository: 'Workspace',
} as const satisfies Record<SearchDocument['kind'], Exclude<PaletteFilter, 'All'> | 'Workspace'>;

/** Order sections by their best hit so Enter keeps opening the highest-ranked match.
 * Fold siblings only inside a section. A PR must never swallow its matching files. */
export function paletteSections(hits: readonly SearchHit[], filter: PaletteFilter, recent: boolean) {
  const counts = { All: hits.length, PRs: 0, Code: 0, Explanations: 0, Comments: 0 };
  const sections = new Map<string, Map<string, SearchHit[]>>();
  for (const hit of hits) {
    const kind = category[hit.document.kind];
    if (kind !== 'Workspace') counts[kind]++;
    if (!recent && filter !== 'All' && kind !== filter) continue;
    const name = recent ? 'Recent & available work' : kind === 'PRs' ? 'PRs & stacks' : kind;
    const groups = sections.get(name) ?? new Map<string, SearchHit[]>();
    const key = name + ':' + hit.document.groupId;
    if (recent && groups.size >= 4 && !groups.has(key)) continue;
    const group = groups.get(key) ?? [];
    group.push(hit);
    groups.set(key, group);
    sections.set(name, groups);
  }
  return {
    counts,
    sections: Array.from(sections, ([name, groups]) => ({
      name,
      groups: Array.from(groups, ([id, matches]) => ({ id, matches })),
    })),
  };
}

/** A short excerpt from the selected saved review, never from the index or a newer checkout.
 * Respect stack paths, slide slices and the exact side of a comment or insight. */
export function paletteExcerpt(review: ReviewGuide, target: SearchDestination) {
  if (target.kind !== 'review' || !target.filePath || !target.slideId) return [];
  const slide = review.slides.find((s) => s.id === target.slideId);
  for (const hunk of slide?.diffHunks ?? []) {
    if (hunk.filePath !== target.filePath || hunk.content.length > 256_000) continue;
    const parsed = hunkRows(hunk);
    if (!parsed) continue;
    const { rows, lines } = parsed;
    const slice = hunk.lineRanges?.length ? rangeRows(hunk.lineRanges, rows.length) : undefined;
    if (hunk.lineRanges?.length && !slice) continue;
    const focus = rows.findIndex((row, i) => {
      if ((slice && !slice.has(i)) || row.marker === '\\') return false;
      if (target.line == null) return row.marker === '+' || row.marker === '-';
      return target.side === 'LEFT'
        ? row.marker !== '+' && row.old === target.line
        : row.marker !== '-' && row.new === target.line;
    });
    if (focus < 0) continue;
    let start = focus,
      end = focus;
    while (start > 0 && focus - start < 3 && (!slice || slice.has(start - 1))) start--;
    while (end + 1 < rows.length && end - start < 7 && (!slice || slice.has(end + 1))) end++;
    return rows.slice(start, end + 1).flatMap((row, offset) => {
      if (row.marker === '\\') return [];
      const line = lines[start + offset];
      return [
        {
          number: row.marker === '-' || (row.marker === ' ' && target.side === 'LEFT') ? row.old : row.new,
          marker: row.marker,
          text: line.length > 241 ? line.slice(1, 241) + '…' : line.slice(1),
        },
      ];
    });
  }
  return [];
}

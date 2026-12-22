import { sectionStableId } from './section-ids';
import { sourceForPath } from './workbench';
import {
  interdiffViewOf,
  mapToSections,
  type InterdiffFile,
  type InterdiffHunk,
  type SectionChanges,
  type SectionCode,
  type SectionCoordinate,
  type SinceReviewBaseline,
} from './since-review';
import type { ReviewGuide } from './types';

/**
 * "Changes since your review" over an explanation (lib/since-review.ts): which sections the changes fall in, from the
 * saved sections' hunks. Pure and renderer-safe.
 */

const NEW_SIDE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/** Each section's code: the PR (a stack's member) and path of each hunk, and its new lines in the explanation. */
export function sectionCodes(review: Pick<ReviewGuide, 'prUrl' | 'slides' | 'snapshot'>): SectionCode[] {
  return review.slides.map((slide) => ({
    id: sectionStableId(slide),
    title: slide.title,
    hunks: slide.diffHunks.flatMap((hunk) => {
      const header = NEW_SIDE.exec(hunk.hunkHeader);
      if (!header) return [];
      const source = sourceForPath(review as ReviewGuide, hunk.filePath);
      const start = Number(header[1]);
      const count = header[2] === undefined ? 1 : Number(header[2]);
      return [
        {
          url: source.member?.url ?? review.prUrl,
          path: source.path,
          range: [start, start + Math.max(count, 1) - 1] as const,
          ...(hunk.label ? { label: hunk.label } : {}),
        },
      ];
    }),
  }));
}

/** The head each PR of the explanation was written at: a stack's members from its snapshot, else the explanation's. */
export function explanationHeads(review: Pick<ReviewGuide, 'prUrl' | 'headSha' | 'snapshot'>): Map<string, string> {
  const members = review.snapshot?.subject.members ?? [];
  if (members.length > 1) return new Map(members.map((member) => [member.url, member.headSha]));
  const head = members[0]?.headSha ?? review.headSha;
  return new Map(head ? [[members[0]?.url ?? review.prUrl, head]] : []);
}

/**
 * Whether the explanation is behind the head: some PR's head now is not the one the explanation was written at. The
 * one rule for "behind": the card's Update explanation and the page's banner both read it (components/PrExplanation.tsx).
 */
export function behindHead(review: Pick<ReviewGuide, 'prUrl' | 'headSha' | 'snapshot'>, members: readonly { url: string; headSha: string }[]): boolean {
  const heads = explanationHeads(review);
  return members.some((member) => heads.get(member.url) !== member.headSha);
}

/** One PR's comparison, as the explanation's mapping needs it. */
export interface MemberComparison {
  url: string;
  headSha: string;
  baseline: SinceReviewBaseline;
  files: readonly InterdiffFile[];
}
/** A changed section on the card. */
export interface ChangedSection {
  /** 1-based, as the reader numbers sections. */
  index: number;
  id: string;
  title: string;
  changes: SectionChanges;
  /** The explanation was not written at the PR's head: the section shows the code before these changes. */
  notInExplanation: boolean;
}
export interface ExplanationChanges {
  sections: ChangedSection[];
  /** Changes no section's code overlaps, by PR and file: "Not in any section". */
  uncovered: { url: string; path: string; added: number; removed: number; hunks: InterdiffHunk[] }[];
  /** Some PR's explanation is behind its head: Update explanation offers to catch up. */
  behind: boolean;
  /**
   * Files and lines changed, each comparison hunk counted once: a hunk two sections show, or one a section shows and
   * another file lists, is one change.
   */
  totals: { files: number; added: number; removed: number };
}

/** The explanation's sections the comparisons change, and the changes none of them shows. */
export function explanationChanges(
  review: Pick<ReviewGuide, 'prUrl' | 'headSha' | 'slides' | 'snapshot'>,
  comparisons: readonly MemberComparison[]
): ExplanationChanges {
  const heads = explanationHeads(review);
  const coordinate = (url: string): SectionCoordinate => {
    const comparison = comparisons.find((one) => one.url === url);
    const head = heads.get(url);
    if (!comparison || !head) return 'other';
    return head === comparison.headSha ? 'head' : head === comparison.baseline.sha ? 'baseline' : 'other';
  };
  const codes = sectionCodes(review);
  const mapping = mapToSections(codes, new Map(comparisons.map((one) => [one.url, one.files.map(interdiffViewOf)])), coordinate);
  const sections = codes.flatMap((code, i): ChangedSection[] => {
    const changes = mapping.sections.get(code.id);
    return changes ? [{ index: i + 1, id: code.id, title: code.title, changes, notInExplanation: coordinate(changes.url) !== 'head' }] : [];
  });
  const uncovered: ExplanationChanges['uncovered'] = [];
  for (const entry of mapping.uncovered) {
    let file = uncovered.find((one) => one.url === entry.url && one.path === entry.path);
    if (!file) uncovered.push((file = { url: entry.url, path: entry.path, added: 0, removed: 0, hunks: [] }));
    file.hunks.push(entry.hunk);
    for (const row of entry.hunk.rows) {
      if (row.type === '+') file.added++;
      else if (row.type === '-') file.removed++;
    }
  }
  const hunks = new Set<InterdiffHunk>();
  const files = new Set<string>();
  for (const entry of [...mapping.uncovered, ...[...mapping.sections.values()].flatMap((changes) => changes.hunks)]) {
    hunks.add(entry.hunk);
    files.add(`${entry.url}\u0000${entry.path}`);
  }
  const totals = { files: files.size, added: 0, removed: 0 };
  for (const hunk of hunks)
    for (const row of hunk.rows) {
      if (row.type === '+') totals.added++;
      else if (row.type === '-') totals.removed++;
    }
  return { sections, uncovered, behind: behindHead(review, comparisons), totals };
}

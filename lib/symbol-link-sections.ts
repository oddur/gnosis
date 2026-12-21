import { coveringSection, type SymbolLinkTarget } from './symbol-links';
import type { ReviewGuide } from './types';
import { sourceForPath } from './workbench';

/**
 * The explanation section a symbol link goes to (components/SymbolLink.tsx): one that shows the symbol, by its file and
 * lines, the one being read (`current`) when it is one of them. Lines only compare within one revision: an explanation
 * written for another head than the one the symbol was read from (or one that does not say) shows no section for it,
 * and the link opens Changes instead.
 */
export function explanationSection(
  review: Pick<ReviewGuide, 'slides' | 'snapshot' | 'headSha'>,
  target: SymbolLinkTarget,
  current?: number
): { section: number; filePath: string; line: number } | undefined {
  return coveringSection(
    review.slides.filter((slide) => !slide.draftStatus),
    target,
    (filePath) => {
      const source = sourceForPath(review as ReviewGuide, filePath);
      if (source.path !== target.path || (source.member && source.member.url !== target.url)) return false;
      const headSha = source.member?.headSha || review.headSha;
      return !!headSha && headSha === target.headSha;
    },
    current
  );
}

/**
 * Where a row of an explanation's diff is, for ⌘-click (lib/diff-symbol-jump.ts `DiffPlace`): the file's path in its
 * PR, the stack member it belongs to, and the head the explanation shows of it. A stack's file without a member, or an
 * explanation without a head, has no place, so nothing in it links. Shared by the Explanation tab
 * (src/pages/ReviewPage.tsx) and the exported explanation (lib/explanation-snapshot-symbols.ts).
 */
export function explanationDiffPlace(
  review: Pick<ReviewGuide, 'snapshot' | 'headSha' | 'slides' | 'prUrl'>,
  filePath: string
): { path: string; url?: string; headSha: string } | undefined {
  const stack = (review.snapshot?.subject.members.length ?? 0) >= 2;
  const source = sourceForPath(review as ReviewGuide, filePath);
  if (stack && !source.member) return undefined;
  const headSha = (stack ? source.member?.headSha : undefined) || review.headSha;
  if (!headSha) return undefined;
  return { path: source.path, url: stack ? source.member?.url : undefined, headSha };
}

/** Where the explanation's last symbol link went, and why: for the browser checks' state dumps. */
export type SymbolRoute =
  | { id: string; to: 'section'; section: number; line: number }
  | { id: string; to: 'changes'; why: string };
let lastRoute: SymbolRoute | undefined;
export const noteSymbolRoute = (route: SymbolRoute) => {
  lastRoute = route;
};
export const lastSymbolRoute = () => lastRoute;

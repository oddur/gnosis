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

/** Where the explanation's last symbol link went, and why: for the browser checks' state dumps. */
export type SymbolRoute =
  | { id: string; to: 'section'; section: number; line: number }
  | { id: string; to: 'changes'; why: string };
let lastRoute: SymbolRoute | undefined;
export const noteSymbolRoute = (route: SymbolRoute) => {
  lastRoute = route;
};
export const lastSymbolRoute = () => lastRoute;

import { replaceOutsideCode } from './explanation-terms';
import type { FindingCitation, SavedFinding } from './research-findings';

/**
 * Citation chips (research design Q3): a finding reference in the text, `[F3]`, becomes a small chip showing the cited
 * `File.ts:31`, which opens the code at that commit. A reference to a finding the explanation did not save is removed:
 * fail closed, nothing unchecked reads as cited.
 */

export const FINDING_HREF_PREFIX = '#gnosis-finding:';

const REF = /\s?\[(F\d+(?:\s*,\s*F\d+)*)\](?!\()/g;

/** What a chip shows: the first citation's file name and line, or "PR description" for an uncited author claim. */
export function findingChipLabel(finding: SavedFinding): string {
  const citation = finding.citations.at(0);
  if (!citation) return finding.kind === 'author-claim' ? 'PR description' : finding.id;
  return `${citation.path.split('/').pop()}:${citation.startLine}`;
}

/** Markdown with each `[F3]` as a chip link, or removed when no saved finding has that id. */
export function findingMarkdown(markdown: string, findings: readonly SavedFinding[] | undefined): string {
  if (!/\[F\d/.test(markdown)) return markdown;
  const byId = new Map((findings ?? []).map((finding) => [finding.id, finding]));
  return replaceOutsideCode(markdown, (text) =>
    text.replace(REF, (whole: string, ids: string) => {
      const chips = ids.split(/\s*,\s*/).flatMap((id) => {
        const finding = byId.get(id);
        // The label is a file name and a number: brackets and backslashes cannot occur, but are escaped anyway.
        return finding
          ? [`[${findingChipLabel(finding).replace(/[[\]\\]/g, '\\$&')}](${FINDING_HREF_PREFIX}${id})`]
          : [];
      });
      return chips.length ? `${whole.startsWith(' ') ? ' ' : ''}${chips.join(' ')}` : '';
    })
  );
}

/**
 * The GitHub address of a citation's lines at its commit: on the PR's host (github.com, or an Enterprise host the PR
 * lives on). Undefined when the PR address is unknown or not a web address.
 */
export function citationUrl(citation: FindingCitation, prUrl: string | undefined): string | undefined {
  let origin: string;
  try {
    const url = new URL(prUrl ?? '');
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    origin = url.origin;
  } catch {
    return undefined;
  }
  const path = citation.path.split('/').map(encodeURIComponent).join('/');
  const lines =
    citation.endLine > citation.startLine ? `#L${citation.startLine}-L${citation.endLine}` : `#L${citation.startLine}`;
  return `${origin}/${citation.repo}/blob/${citation.rev}/${path}${lines}`;
}

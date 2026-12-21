import { ABBREVIATIONS, FINDING_REF } from './explanation-grounding';
import { normalizeReviewTerms, replaceOutsideCode, termMarkdown, type ExplanationTerms } from './explanation-terms';
import { readSavedFindings } from './research-findings';
import type { FindingCitation, SavedFinding } from './research-findings';

/**
 * Citation chips (research design Q3): a finding reference in the text, `[F3]`, becomes a small chip showing the cited
 * `File.ts:31`, which opens the code at that commit. A reference to a finding the explanation did not save is removed:
 * fail closed, nothing unchecked reads as cited.
 */

export const FINDING_HREF_PREFIX = '#gnosis-finding:';

/**
 * A run of references (`[F1] [F2]`) with the space and any sentence punctuation before it: `Claim. [F1] [F2]` cites the
 * sentence before it.
 */
const REF_RUN = new RegExp(`([.!?])?(\\s?)((?:${FINDING_REF.source})(?:[ \\t]*${FINDING_REF.source})*)`, 'g');

/**
 * Whether punctuation before a reference ends a sentence the chip can move into: after a word character, not a list
 * marker (`1. [F1]` at a line's start), not an abbreviation (`e.g. [F1]`).
 */
function endsSentence(text: string, at: number): boolean {
  const before = text.slice(0, at);
  if (!/\w$/.test(before)) return false;
  if (/(?:^|\n)[ \t]*\d{1,9}$/.test(before)) return false;
  return !ABBREVIATIONS.test(text.slice(0, at + 1));
}

/** A web citation's host, as a chip shows it: `react.dev`. */
export function webHost(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.hostname.replace(/^www\./, '') : undefined;
  } catch {
    return undefined;
  }
}

/** The https address of a finding's first web page, when it cites no code. */
export function findingWebUrl(finding: SavedFinding): string | undefined {
  if (finding.citations.length) return undefined;
  const url = finding.web?.at(0)?.url;
  return url && webHost(url) ? url : undefined;
}

/**
 * What a chip shows: the first citation's file name and line, the web page's host for a finding that cites only the
 * web, or "PR description" for an uncited author claim.
 */
export function findingChipLabel(finding: SavedFinding): string {
  const citation = finding.citations.at(0);
  const web = findingWebUrl(finding);
  if (!citation && web) return webHost(web) ?? finding.id;
  if (!citation) return finding.kind === 'author-claim' ? 'PR description' : finding.id;
  return `${citation.path.split('/').pop()}:${citation.startLine}`;
}

/**
 * Markdown with each `[F3]` as a chip link, or removed when no saved finding has that id. A chip after sentence
 * punctuation moves before it (`Claim [chip].`). Without saved findings the text is left alone: `[F5]` is then text.
 */
export function findingMarkdown(
  markdown: string,
  findings: readonly SavedFinding[] | undefined,
  /** A chip's Markdown: the reader's chip link by default; an export's own (lib/finding-chips.ts). Undefined drops it. */
  render: (finding: SavedFinding, label: string) => string | undefined = (finding, label) =>
    `[${label.replace(/[[\]\\]/g, '\\$&')}](${FINDING_HREF_PREFIX}${finding.id})`
): string {
  if (!findings?.length || !/\[F\d/.test(markdown)) return markdown;
  const byId = new Map(findings.map((finding) => [finding.id, finding]));
  return replaceOutsideCode(markdown, (text) =>
    text.replace(
      REF_RUN,
      (_whole: string, punctuation: string | undefined, space: string, run: string, ...rest: unknown[]) => {
        const at = rest.find((value): value is number => typeof value === 'number') ?? 0;
        const ids = [...run.matchAll(FINDING_REF)].flatMap((match) => match[1].split(/\s*,\s*/));
        const chips = ids.flatMap((id) => {
          const finding = byId.get(id);
          // The label is a file name and a number: brackets and backslashes cannot occur, but are escaped anyway.
          const chip = finding && render(finding, findingChipLabel(finding));
          return chip ? [chip] : [];
        });
        if (!chips.length) return punctuation ?? '';
        if (punctuation && endsSentence(text, at)) return ` ${chips.join(' ')}${punctuation}`;
        return `${punctuation ?? ''}${space}${chips.join(' ')}`;
      }
    )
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

/**
 * Explanation prose as every view renders it: term markers resolved, finding references as chips. One helper, so no
 * view shows raw `[[term]]` or `[F3]` markers. `terms` may be normalized already or as saved.
 */
export function explanationMarkdown(
  markdown: string,
  review: { terms?: unknown; findings?: unknown },
  terms: ExplanationTerms | undefined = normalizeReviewTerms(review.terms)
): string {
  return findingMarkdown(termMarkdown(markdown, terms), readSavedFindings(review.findings));
}

/**
 * Prose for an export (lib/explanation-snapshot-build.ts): each `[F3]` as plain `File.ts:31` text, linked to the cited
 * lines on github.com at their commit only when they are in one of the exported PRs' repositories (`repos`); any
 * other citation is the label alone, so an export never names a repository it does not already show.
 */
export function exportFindingMarkdown(markdown: string, findings: unknown, repos: readonly string[]): string {
  const shown = new Set(repos.map((repo) => repo.toLowerCase()));
  return findingMarkdown(markdown, readSavedFindings(findings), (finding, label) => {
    const citation = finding.citations.at(0);
    // A public web page links to itself.
    const web = findingWebUrl(finding);
    if (!citation && web) return `[${label.replace(/[[\]\\]/g, '\\$&')}](${markdownLinkUrl(web)})`;
    // No citation, no label: the export has no claim panel to show it in.
    if (!citation) return undefined;
    if (shown.has(citation.repo.toLowerCase()))
      return `[${label.replace(/[[\]\\]/g, '\\$&')}](${citationUrl(citation, `https://github.com/${citation.repo}/`)})`;
    return codeSpan(label);
  });
}

/**
 * An address as a Markdown link target: parentheses and spaces percent-encoded, so neither ends the link early.
 * `encodeURIComponent` leaves `(` and `)` alone, so they are encoded by hand.
 */
export function markdownLinkUrl(url: string): string {
  return url.replace(/[()\s]/g, (char) => (char === '(' ? '%28' : char === ')' ? '%29' : encodeURIComponent(char)));
}

/** Text as an inline code span: no Markdown inside it applies. Its fence is longer than any backtick run in it. */
export function codeSpan(text: string): string {
  const fence = '`'.repeat(Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length)) + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

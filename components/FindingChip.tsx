import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { citationUrl, findingChipLabel, findingWebUrl } from '../lib/finding-chips';
import { readSavedFindings, type SavedFinding } from '../lib/research-findings';

/** The explanation's checked findings and its PR address, for the citation chips (lib/finding-chips.ts). */
export const FindingContext = createContext<{ findings: readonly SavedFinding[]; prUrl?: string } | null>(null);

/**
 * A finding reference in the text: a small mono chip with the cited `File.ts:31` that opens those lines at their commit
 * on GitHub. Its title carries the claim. Outside the reader (no FindingContext) it shows its label only: the Markdown
 * made a chip only for a saved finding. In the reader, an id the explanation did not save shows nothing.
 */
export function FindingChip({ id, children }: { id: string; children?: ReactNode }) {
  const source = useContext(FindingContext);
  if (!source)
    return (
      <span className="finding-chip" data-finding={id}>
        {children}
      </span>
    );
  const finding = source.findings.find((candidate) => candidate.id === id);
  if (!finding) return null;
  const label = findingChipLabel(finding);
  const citation = finding.citations.at(0);
  const web = findingWebUrl(finding);
  const url = citation ? citationUrl(citation, source.prUrl) : web;
  const where = citation
    ? `${citation.path}:${citation.startLine}${citation.endLine > citation.startLine ? `-${citation.endLine}` : ''} at ${citation.rev.slice(0, 7)}`
    : (web ?? 'the PR description');
  const title = `${finding.kind === 'author-claim' ? 'The author says: ' : ''}${finding.claim}\n${where}`;
  if (!url)
    return (
      <span className="finding-chip" data-finding={id} title={title}>
        {label}
      </span>
    );
  return (
    <a
      className="finding-chip"
      data-finding={id}
      href={url}
      title={title}
      aria-label={`Source ${where}`}
      onClick={(event) => {
        event.preventDefault();
        void window.electronAPI.openExternal(url);
      }}
    >
      {label}
    </a>
  );
}

/** Gives the chips inside it a review's saved findings and PR address, for views outside the reader. */
export function FindingScope({
  review,
  children,
}: {
  review: { findings?: unknown; prUrl?: string };
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ findings: readSavedFindings(review.findings), prUrl: review.prUrl }),
    [review.findings, review.prUrl]
  );
  return <FindingContext.Provider value={value}>{children}</FindingContext.Provider>;
}

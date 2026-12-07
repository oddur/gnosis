import { createContext, useContext } from 'react';
import { citationUrl, findingChipLabel } from '../lib/finding-chips';
import type { SavedFinding } from '../lib/research-findings';

/** The explanation's checked findings and its PR address, for the citation chips (lib/finding-chips.ts). */
export const FindingContext = createContext<{ findings: readonly SavedFinding[]; prUrl?: string } | null>(null);

/**
 * A finding reference in the text: a small mono chip with the cited `File.ts:31` that opens those lines at their commit
 * on GitHub. Its title carries the claim. Fail closed: an id the explanation did not save shows nothing.
 */
export function FindingChip({ id }: { id: string }) {
  const source = useContext(FindingContext);
  const finding = source?.findings.find((candidate) => candidate.id === id);
  if (!finding) return null;
  const label = findingChipLabel(finding);
  const citation = finding.citations.at(0);
  const url = citation ? citationUrl(citation, source?.prUrl) : undefined;
  const where = citation
    ? `${citation.path}:${citation.startLine}${citation.endLine > citation.startLine ? `-${citation.endLine}` : ''} at ${citation.rev.slice(0, 7)}`
    : 'the PR description';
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

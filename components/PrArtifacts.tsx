import { useState } from 'react';
import { Code, ExternalLink, Eye } from 'lucide-react';
import { Button } from './ui/button';
import { Markdown } from './Markdown';
import { GitHubScopePrompt } from './GitHubScopePrompt';
import { artifactIcons } from '../lib/interface-icons';
import { timeAgo } from '../lib/utils';
import {
  ARTIFACT_FRAME_SANDBOX,
  artifactFrameDocument,
  artifactStale,
  artifactTypeLabel,
  artifactsWebUrl,
  type PrArtifact,
  type PrArtifactsResult,
} from '../lib/pr-artifacts';
import type { ReviewMember } from '../lib/workbench';

export interface ArtifactSelection {
  url: string;
  number: number;
}

function ArtifactIcon({ artifact }: { artifact: PrArtifact }) {
  const Icon = artifactIcons[artifact.type];
  return <Icon size={16} aria-hidden="true" />;
}

/** The commit an artifact is pinned to, and whether it is the head. */
function pinLabel(artifact: PrArtifact, headSha: string) {
  if (!artifact.commitOid) return 'Not pinned to a commit';
  return artifactStale(artifact, headSha)
    ? `${artifact.commitOid.slice(0, 7)} · earlier commit`
    : `${artifact.commitOid.slice(0, 7)} · latest commit`;
}

/**
 * A PR's artifacts under its checks in the Checks list. Nothing shows when the PR has none, when the preview is off
 * (404), or before the first read. A refused read (403) shows the sign-in scope prompt.
 */
export function PrArtifactRows({
  result,
  selected,
  onSelect,
}: {
  result: PrArtifactsResult | undefined;
  selected?: ArtifactSelection;
  onSelect: (selection: ArtifactSelection) => void;
}) {
  if (!result || result.state === 'unavailable') return null;
  if (result.state === 'forbidden')
    return (
      <div className="artifacts-group">
        <GitHubScopePrompt message={result.message} />
      </div>
    );
  if (!result.artifacts.length) return null;
  return (
    <div className="artifacts-group" role="group" aria-label="Artifacts">
      <h3>
        Artifacts <span>{result.artifacts.length}</span>
      </h3>
      {result.artifacts.map((artifact) => {
        const stale = artifactStale(artifact, result.headSha);
        return (
          <button
            key={artifact.number}
            className="check-row artifact-row"
            data-artifact={artifact.number}
            data-stale={stale || undefined}
            aria-current={selected?.url === result.url && selected.number === artifact.number ? 'true' : undefined}
            onClick={() => onSelect({ url: result.url, number: artifact.number })}
          >
            <ArtifactIcon artifact={artifact} />
            <span className="check-row-content">
              <strong>{artifact.name}</strong>
              <small>
                {artifactTypeLabel(artifact.type)}
                {stale && <span className="artifact-stale"> · Earlier commit</span>}
                {artifact.updatedAt && <> · {timeAgo(artifact.updatedAt)}</>}
              </small>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * One artifact in the detail pane. Markdown renders like a PR description: sanitized, with Mermaid. HTML renders in a
 * frame with an opaque origin and a policy that blocks every network load (`lib/pr-artifacts.ts`), or as source.
 */
export function PrArtifactDetail({
  artifact,
  result,
  member,
}: {
  artifact: PrArtifact;
  result: Extract<PrArtifactsResult, { state: 'ok' }>;
  member: ReviewMember | undefined;
}) {
  const [source, setSource] = useState(false);
  const stale = artifactStale(artifact, result.headSha);
  const author = artifact.creator ?? 'Unknown author';
  return (
    <article className="artifact-detail" data-artifact-detail={artifact.number}>
      {stale && (
        <div className="checks-update" role="status">
          <p>
            This artifact is pinned to an earlier commit ({artifact.commitOid?.slice(0, 7)}). It may not describe the
            latest changes.
          </p>
        </div>
      )}
      <header className="check-detail-header">
        <div>
          {member && (
            <p className="check-source">
              <a href={member.url} target="_blank" rel="noopener noreferrer">
                {member.repo} #{member.number}
              </a>
              <span>{member.title}</span>
            </p>
          )}
          <h2>
            <ArtifactIcon artifact={artifact} />
            {artifact.name}
          </h2>
          <p className="artifact-facts">
            {artifactTypeLabel(artifact.type)} · {pinLabel(artifact, result.headSha)} · By {author}
            {artifact.updatedBy && artifact.updatedBy !== artifact.creator && <>, updated by {artifact.updatedBy}</>}
            {artifact.updatedAt && (
              <>
                {' '}
                · Updated <time dateTime={artifact.updatedAt}>{timeAgo(artifact.updatedAt)}</time>
              </>
            )}
          </p>
        </div>
        <a href={artifactsWebUrl(result.url)} target="_blank" rel="noopener noreferrer">
          Open on GitHub <ExternalLink size={13} />
        </a>
      </header>
      {artifact.type === 'generic' ? (
        <Markdown
          className="pr-markdown artifact-markdown"
          headingLevel={3}
          githubSource={{
            repo: member?.headRepo || member?.repo || new URL(result.url).pathname.split('/').slice(1, 3).join('/'),
            ref: artifact.commitOid ?? result.headSha,
          }}
        >
          {artifact.body}
        </Markdown>
      ) : (
        <>
          <div className="artifact-view-switch" role="group" aria-label="HTML artifact view">
            <Button size="sm" variant="ghost" aria-pressed={!source} onClick={() => setSource(false)}>
              <Eye size={15} aria-hidden="true" /> Preview
            </Button>
            <Button size="sm" variant="ghost" aria-pressed={source} onClick={() => setSource(true)}>
              <Code size={15} aria-hidden="true" /> Source
            </Button>
          </div>
          <p className="checks-notice">
            The preview runs the page’s scripts in an isolated frame. It can’t reach Gnosis, your GitHub sign-in or
            the network, so images and data from the web don’t load.
          </p>
          {source ? (
            <pre className="artifact-source" tabIndex={0} aria-label="HTML source">
              <code>{artifact.body}</code>
            </pre>
          ) : (
            <iframe
              key={`${result.url}:${artifact.number}:${artifact.updatedAt}`}
              className="artifact-frame"
              title={`${artifact.name} (HTML artifact)`}
              sandbox={ARTIFACT_FRAME_SANDBOX}
              referrerPolicy="no-referrer"
              srcDoc={artifactFrameDocument(artifact.body)}
            />
          )}
        </>
      )}
    </article>
  );
}

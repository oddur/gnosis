import { useState } from 'react';
import { Code, ExternalLink, Eye } from 'lucide-react';
import { Button } from './ui/button';
import { Markdown } from './Markdown';
import { GitHubScopePrompt } from './GitHubScopePrompt';
import { artifactIcons } from '../lib/interface-icons';
import { timeAgo } from '../lib/utils';
import {
  ARTIFACT_COMMIT_LABELS,
  ARTIFACT_FRAME_SANDBOX,
  artifactCommitStatus,
  PR_ARTIFACTS_LIMIT,
  artifactFrameDocument,
  artifactStale,
  artifactTypeLabel,
  artifactWebUrl,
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

/** GitHub's label for the artifact's commit, after the short SHA when it has one. */
function pinLabel(artifact: PrArtifact, headSha: string) {
  const label = ARTIFACT_COMMIT_LABELS[artifactCommitStatus(artifact, headSha)];
  return artifact.commitOid ? `${artifact.commitOid.slice(0, 7)} · ${label}` : label;
}

/**
 * A PR's artifacts under its checks in the Checks list. Nothing shows when the PR has none, when the preview is off
 * (404), or before the first read. A refused read (403) shows the sign-in scope prompt, once per subject: the first
 * refused PR gets it (`prompt`), the others a short line.
 */
export function PrArtifactRows({
  result,
  selected,
  onSelect,
  prompt = true,
}: {
  result: PrArtifactsResult | undefined;
  selected?: ArtifactSelection;
  onSelect: (selection: ArtifactSelection) => void;
  prompt?: boolean;
}) {
  if (!result || result.state === 'unavailable') return null;
  if (result.state === 'forbidden')
    return (
      <div className="artifacts-group" data-artifacts-forbidden>
        {prompt ? (
          <GitHubScopePrompt message={result.message} />
        ) : (
          <p className="checks-notice" data-artifacts-note="forbidden">
            {result.message} See the GitHub access note above.
          </p>
        )}
      </div>
    );
  if (!result.artifacts.length && !result.failed && !result.capped) return null;
  return (
    <div className="artifacts-group" role="group" aria-label="Artifacts" data-artifacts-outdated={result.outdated || undefined}>
      <h3>
        Artifacts <span>{result.artifacts.length}</span>
      </h3>
      {result.outdated &&
        (result.refreshFailed ? (
          <p className="checks-notice" role="status" data-artifacts-note="refresh-failed">
            Couldn’t refresh artifacts for the latest commit. Refresh to try again.
          </p>
        ) : (
          <p className="checks-notice" role="status" data-artifacts-note="outdated">
            These may be out of date: reading them for the latest commit.
          </p>
        ))}
      {!!result.failed && (
        <p className="checks-notice" data-artifacts-note="failed">
          Some artifacts couldn’t load.{' '}
          <a href={artifactsWebUrl(result.url)} target="_blank" rel="noopener noreferrer" data-artifact-open>
            Open on GitHub
          </a>
        </p>
      )}
      {result.capped && (
        <p className="checks-notice" data-artifacts-note="capped">
          Showing the first {PR_ARTIFACTS_LIMIT}.{' '}
          <a href={artifactsWebUrl(result.url)} target="_blank" rel="noopener noreferrer" data-artifact-open>
            Open on GitHub
          </a>{' '}
          for the rest.
        </p>
      )}
      {result.artifacts.map((artifact) => {
        const stale = artifactStale(artifact, result.headSha);
        return (
          <button
            key={artifact.number}
            className="check-row artifact-row"
            data-artifact={artifact.number}
            data-artifact-name={artifact.name}
            data-stale={stale || undefined}
            aria-current={selected?.url === result.url && selected.number === artifact.number ? 'true' : undefined}
            onClick={() => onSelect({ url: result.url, number: artifact.number })}
          >
            <ArtifactIcon artifact={artifact} />
            <span className="check-row-content">
              <strong>{artifact.name}</strong>
              <small>
                {artifactTypeLabel(artifact.type)}
                {' · '}
                <span className={stale ? 'artifact-stale' : undefined} data-artifact-commit={artifactCommitStatus(artifact, result.headSha)}>
                  {ARTIFACT_COMMIT_LABELS[artifactCommitStatus(artifact, result.headSha)]}
                </span>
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
  // Source first, as on GitHub; the preview, which runs scripts, is one click away.
  const [source, setSource] = useState(true);
  const stale = artifactStale(artifact, result.headSha);
  const author = artifact.creator ?? 'Unknown author';
  return (
    <article className="artifact-detail" data-artifact-detail={artifact.number}>
      {stale && (
        <div className="checks-update" role="status" data-artifact-stale-note>
          <p>
            Outdated: this artifact is for an earlier commit ({artifact.commitOid?.slice(0, 7)}). It may not describe the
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
        <a href={artifactWebUrl(result.url, artifact.number)} target="_blank" rel="noopener noreferrer" data-artifact-open>
          Open on GitHub <ExternalLink size={13} />
        </a>
      </header>
      {artifact.type === 'generic' ? (
        <Markdown
          className="pr-markdown artifact-markdown"
          headingLevel={3}
          // Relative links and images resolve at the head Checks shows. A pinned commit is not known to be in the PR:
          // GitHub accepts any SHA there, so it is only used when it is the head.
          githubSource={{
            repo: member?.headRepo || member?.repo || new URL(result.url).pathname.split('/').slice(1, 3).join('/'),
            ref: result.headSha,
          }}
        >
          {artifact.body}
        </Markdown>
      ) : (
        <>
          <div className="artifact-view-switch" role="group" aria-label="HTML artifact view">
            <Button size="sm" variant="ghost" aria-pressed={!source} data-artifact-view="preview" onClick={() => setSource(false)}>
              <Eye size={15} aria-hidden="true" /> Preview
            </Button>
            <Button size="sm" variant="ghost" aria-pressed={source} data-artifact-view="source" onClick={() => setSource(true)}>
              <Code size={15} aria-hidden="true" /> Source
            </Button>
          </div>
          <p className="checks-notice" data-artifact-preview-note>
            Preview shows the page without running its scripts, like GitHub. Images and fonts load only when the page
            carries them itself. Links don’t open in the preview.{' '}
            <a href={artifactWebUrl(result.url, artifact.number)} target="_blank" rel="noopener noreferrer">
              Open on GitHub
            </a>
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

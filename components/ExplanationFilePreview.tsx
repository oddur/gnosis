import { useEffect, useState } from 'react';
import { peekHunks } from '../lib/review-peek';
import type { ExplanationPreviewRequest } from '../lib/explanation-options';
import type { DiffHunk } from '../lib/types';
import { ReviewDiff } from './ReviewDiff';

/** Mounted only while inspecting a file. Never preload a patch for the rest of the tree. */
export default function ExplanationFilePreview({ request }: { request: ExplanationPreviewRequest }) {
  const [hunks, setHunks] = useState<DiffHunk[]>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    window.electronAPI
      .getExplanationPatch(request)
      .then((patch) => {
        if (!current) return;
        setHunks(
          peekHunks(patch).map(({ header, content }) => ({
            filePath: request.path,
            hunkHeader: header,
            content,
            language: '',
            renderedHtml: '',
          }))
        );
      })
      .catch((reason: unknown) => {
        if (current) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      current = false;
    };
  }, [request, attempt]);

  if (error)
    return (
      <p role="alert">
        {error}{' '}
        <button
          type="button"
          className="workbench-help-link"
          onClick={() => {
            setError('');
            setAttempt(attempt + 1);
          }}
        >
          Retry preview
        </button>
      </p>
    );
  if (!hunks) return <p role="status">Loading diff…</p>;
  if (!hunks.length)
    return (
      <p role="status">No text diff available. This file may be binary, too large, or unchanged after a rename.</p>
    );
  return (
    <div className="explanation-preview-code">
      <ReviewDiff
        filePath={request.path}
        hunks={hunks}
        diffLayout="unified"
        slideIndex={-1}
        keyScope={`setup:${request.url}:${request.headSha}`}
        expandable={false}
        outline={false}
        plainGaps
      />
    </div>
  );
}

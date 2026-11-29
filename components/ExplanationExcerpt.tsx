import { useMemo } from 'react';
import { DiffFileHeader } from './DiffFileHeader';
import { ReviewDiff, reviewDiffTheme } from './ReviewDiff';
import { Button } from './ui/button';
import { DiffStats } from './DiffStats';
import { resolveExcerptFence } from '../lib/explanation-excerpts';
import { threadSource } from '../lib/review-threads';
import { sourceForPath } from '../lib/workbench';
import type { DiffAppearance } from '../lib/review-diff';
import type { DiffHunk, ReviewGuide } from '../lib/types';

/**
 * A few lines of a section's code inside its narrative, where the text talks about them: the code-tier file header and
 * the lines, drawn by Changes' own diff (ReviewDiff), as a peek draws a symbol (SymbolPeek): unified, no outline, nothing
 * to expand. Only lines resolved from the section's own hunks show; a fence that does not resolve shows nothing.
 */
export function ExplanationExcerpt({
  body,
  hunks,
  review,
  appearance,
  onInspectCode,
}: {
  body: string;
  /** The section's hunks, as saved. */
  hunks: readonly DiffHunk[];
  review?: ReviewGuide;
  appearance?: DiffAppearance;
  onInspectCode?: (filePath: string, line?: number) => void;
}) {
  const excerpt = useMemo(() => resolveExcerptFence(body, hunks), [body, hunks]);
  const filePath = excerpt?.filePath;
  const diffHunks = useMemo<DiffHunk[]>(
    () =>
      excerpt && filePath
        ? excerpt.hunks.map((hunk) => ({
            filePath,
            hunkHeader: hunk.header,
            content: hunk.content,
            language: '',
            renderedHtml: '',
          }))
        : [],
    [excerpt, filePath]
  );
  // The code column's theme for this file, from its saved highlighting: the same palette beside the same lines.
  const theme = useMemo(() => reviewDiffTheme(hunks.filter((hunk) => hunk.filePath === filePath)), [hunks, filePath]);
  const source = useMemo(() => {
    if (!review || !filePath) return undefined;
    const thread = threadSource(review, filePath);
    const baseSha = thread?.baseSha ?? review.baseSha;
    const previous = review.changedFiles?.find((file) => file.filename === filePath)?.previousFilename;
    return thread && baseSha && thread.headSha
      ? {
          url: thread.prUrl,
          path: thread.path,
          previousPath: previous ? sourceForPath(review, previous).path : undefined,
          baseSha,
          headSha: thread.headSha,
        }
      : undefined;
  }, [review, filePath]);
  // The prose column is narrow: long lines wrap, as Feedback's code threads do.
  const wrapped = useMemo(() => (appearance ? { ...appearance, wrap: true } : undefined), [appearance]);
  if (!excerpt || !filePath) return null;
  const shownPath = review ? sourceForPath(review, filePath).path : filePath;
  const lines = excerpt.end > excerpt.start ? `lines ${excerpt.start}–${excerpt.end}` : `line ${excerpt.start}`;
  const where = excerpt.side === 'before' ? `Old ${lines}` : lines[0].toUpperCase() + lines.slice(1);
  return (
    <section
      // Not a `.review-file-group[data-file-path]`: jumps to a file's lines (findReviewBlock) land in the code column.
      className="explanation-excerpt"
      data-code-theme={theme}
      data-excerpt-path={filePath}
      aria-label={`Code excerpt, ${shownPath}, ${where.toLowerCase()}`}
    >
      <DiffFileHeader
        path={shownPath}
        stats={
          <>
            {where}
            <span className="changes-file-sep"> · </span>
            <DiffStats additions={excerpt.additions} deletions={excerpt.deletions} />
          </>
        }
        actions={
          onInspectCode && (
            <Button
              variant="ghost"
              size="sm"
              title="Show these lines in the section’s code"
              onClick={() => onInspectCode(filePath, excerpt.side === 'after' ? excerpt.start : undefined)}
            >
              Show in code
            </Button>
          )
        }
      />
      <ReviewDiff
        filePath={filePath}
        hunks={diffHunks}
        diffLayout="unified"
        appearance={wrapped}
        slideIndex={-1}
        keyScope={`excerpt:${review?.prUrl ?? ''}`}
        expandable={false}
        outline={false}
        plainGaps
        theme={theme}
        source={source}
      />
    </section>
  );
}

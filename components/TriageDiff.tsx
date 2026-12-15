import { diffThemeName } from '../lib/diff-worker-pool';
import { applyCodePalette } from '../lib/diff-code-palette';
import { useLayoutEffect, useMemo } from 'react';
import { useReaderCodeTheme } from '../lib/reader-code-theme';
import { useDiffAppearance } from '../lib/use-diff-appearance';
import { startupPreferences } from '../lib/startup-preferences';
import type { DiffHunk } from '../lib/types';
import { ReviewDiff } from './ReviewDiff';

export default function TriageDiff({ hunk, revision }: { hunk: DiffHunk; revision: string }) {
  const theme = diffThemeName(useReaderCodeTheme());
  useLayoutEffect(() => applyCodePalette(theme), [theme]);
  const saved = useDiffAppearance(startupPreferences()?.diffAppearance);
  const hunks = useMemo(() => [hunk], [hunk]);
  return (
    <div className="review-file-group" data-code-theme={theme}>
      <ReviewDiff filePath={hunk.filePath} hunks={hunks} diffLayout="unified" appearance={saved}
        keyScope={`triage:${revision}`} slideIndex={-1} theme={theme} plainGaps outline={false} expandable={false} />
    </div>
  );
}

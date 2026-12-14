import type { ChangesReviewDraft } from '../lib/changes-review-drafts';
import { plainCommentText } from '../lib/feedback';
import { minimizedLabel, type GitHubReviewThread, type GitHubReviewThreads } from '../lib/review-threads';
import { stackFileDiscussions } from '../lib/stack-changes';
import type { ChangeFileEntry } from './PrFileInspection';

export type ThreadRow = {
  key: string;
  entry: ChangeFileEntry;
  url: string;
  side: 'LEFT' | 'RIGHT';
  line?: number;
  start?: number;
  preview: string;
} & ({ thread: GitHubReviewThread; draft?: never } | { thread?: never; draft: ChangesReviewDraft });

/** File order matches Changes. A thread stays readable when only its file is safe to open. */
export function threadRows(
  entries: ChangeFileEntry[],
  discussions: Record<string, { data?: GitHubReviewThreads; error?: string } | undefined>
): ThreadRow[] {
  const rows: ThreadRow[] = [];
  for (const entry of entries) {
    const { snapshot, file } = entry;
    const add = (thread: GitHubReviewThread, url: string, inline: boolean) => {
      const first = thread.comments[0];
      rows.push({
        key: JSON.stringify([entry.key, url, thread.id]),
        entry, thread, url, side: thread.diffSide,
        line: inline ? thread.line ?? undefined : undefined,
        start: inline && (!thread.startDiffSide || thread.startDiffSide === thread.diffSide)
          ? thread.startLine ?? undefined : undefined,
        preview: (first?.isMinimized ? minimizedLabel(first) : plainCommentText(first?.body ?? '')).slice(0, 160) || 'GitHub comment',
      });
    };
    if (snapshot.stackComparison) {
      for (const { thread, source, inline } of stackFileDiscussions(snapshot, file, discussions).threads)
        add(thread, source.metadata.url, inline);
      continue;
    }
    const data = discussions[snapshot.url]?.data;
    if (!data) continue;
    for (const thread of data.threads) {
      if (thread.path !== file.path && thread.path !== file.previousPath) continue;
      add(thread, snapshot.url, !thread.isOutdated && thread.line !== null &&
        data.headSha === snapshot.metadata.headSha && (thread.diffSide === 'RIGHT' || data.baseSha === snapshot.metadata.baseSha));
    }
  }
  return rows;
}

export function draftRows(entries: ChangeFileEntry[], drafts: (url: string) => ChangesReviewDraft[]): ThreadRow[] {
  const rows: ThreadRow[] = [];
  const seen = new Set<string>();
  for (const { snapshot } of entries) {
    if (snapshot.stackComparison || seen.has(snapshot.url)) continue;
    seen.add(snapshot.url);
    const { url, metadata } = snapshot;
    for (const draft of drafts(url)) {
      if (draft.headSha !== metadata.headSha || draft.baseSha !== metadata.baseSha || draft.baseBranch !== metadata.baseBranch) continue;
      const entry = entries.find(e => e.snapshot === snapshot && e.file.path === draft.filePath);
      if (entry) rows.push({
        key: JSON.stringify(['draft', url, draft.id]), draft, entry, url, side: draft.side,
        line: draft.line, start: draft.startLine, preview: plainCommentText(draft.body).slice(0, 160),
      });
    }
  }
  return rows;
}

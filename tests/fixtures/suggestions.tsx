import { createRoot } from 'react-dom/client';
import { ChangesCommentComposer } from '../../components/ChangesCommentComposer';
import { ChangesDraftComment } from '../../components/ChangesDraftComment';
import { GitHubReviewThread } from '../../components/GitHubReviewThread';
import { draftSuggestionTarget } from '../../lib/suggestions';
import type { GitHubReviewThread as Thread } from '../../lib/review-threads';
import '../../src/globals.css';
import { applyFixtureTheme } from './fixture-theme';

/**
 * Suggestions (#405), synthetic: a composer opened by Suggest change, one on deleted lines, a GitHub thread whose
 * suggestions render as diffs (and one whose lines are unknown), and a draft suggestion. tests/suggestions-browser.ts.
 */
Object.assign(window, {
  electronAPI: {
    // The fixture platform (tests/fixtures/workbench.tsx), so keys and labels do not follow the runner.
    platform: 'darwin',
    openExternal: async () => {},
    loadPrImage: () => Promise.resolve(''),
    getGitHubProfile: () => Promise.resolve(null),
  },
});
// GitHub saves the hunk up to the commented line, the last of 41–43.
const hunk = [
  '@@ -40,6 +40,7 @@ export function drain(queue: Queue) {',
  '   const pending = queue.take();',
  '-  for (const task of pending) run(task);',
  '+  for (const task of pending) {',
  '+    run(task);',
  '+  }',
].join('\n');
const author = (login: string) => ({ login, avatarUrl: '' });
const thread: Thread = {
  id: 'thread-1',
  path: 'src/queue.ts',
  line: 43,
  startLine: 41,
  originalLine: 43,
  originalStartLine: 41,
  diffSide: 'RIGHT',
  startDiffSide: 'RIGHT',
  isResolved: false,
  isOutdated: false,
  viewerCanResolve: false,
  viewerCanUnresolve: false,
  comments: [
    {
      id: 'c1',
      body: 'Keep it on one line:\n\n```suggestion\n  for (const task of pending) run(task);\n```',
      createdAt: '2026-11-18T10:00:00Z',
      url: '',
      author: author('reviewer'),
      diffHunk: hunk,
      originalLine: 43,
      originalStartLine: 41,
      originalCommit: { oid: 'abc1234' },
    },
    {
      id: 'c2',
      body: 'Or drop the loop:\n\n```suggestion\n```',
      createdAt: '2026-11-18T11:00:00Z',
      url: '',
      author: author('maintainer'),
      diffHunk: hunk,
      originalLine: 43,
      originalStartLine: 41,
      originalCommit: { oid: 'abc1234' },
    },
  ],
};
// Saved before Gnosis read a comment's original lines: its target is unknown, so it never shows a diff.
const older: Thread = {
  ...thread,
  id: 'thread-2',
  comments: [{ ...thread.comments[0], id: 'c3', originalLine: undefined, originalStartLine: undefined, originalCommit: undefined }],
};
const draft = {
  id: 'draft-1',
  filePath: 'src/queue.ts',
  line: 44,
  side: 'RIGHT' as const,
  body: '```suggestion\n  return pending.length > 0 ? pending.length : 0;\n```',
  hunkHeader: '',
  codeSnippet: '',
  slideIndex: 0,
  targetLines: ['  return pending.length;'],
};
function Fixture() {
  return (
    <main style={{ maxWidth: 760, margin: '24px auto', padding: 16, display: 'grid', gap: 24 }}>
      <section id="composer">
        <ChangesCommentComposer
          draftKey="suggest-fixture"
          label="Comment on new lines 41–43 · PR #12"
          suggestionSource={{ lines: ['  for (const task of pending) {', '    run(task);', '  }'] }}
          suggest
          onSave={() => Promise.resolve()}
          onCancel={() => {}}
        />
      </section>
      <section id="deleted">
        <ChangesCommentComposer
          draftKey="suggest-fixture-deleted"
          label="Comment on old line 42 · PR #12"
          suggestionSource={{ problem: 'Suggestions replace new lines. Select lines on the new side.' }}
          onSave={() => Promise.resolve()}
          onCancel={() => {}}
        />
      </section>
      <section id="thread">
        <GitHubReviewThread thread={thread} />
      </section>
      <section id="older">
        <GitHubReviewThread thread={older} />
      </section>
      <section id="draft" className="changes-pending-comment">
        <span>Pending review · Only you can see this</span>
        <ChangesDraftComment comment={draft} suggestionTarget={draftSuggestionTarget(draft)} onEdit={() => {}} onRemove={() => {}} />
      </section>
    </main>
  );
}
const container = document.getElementById('root');
applyFixtureTheme();
if (container) createRoot(container).render(<Fixture />);

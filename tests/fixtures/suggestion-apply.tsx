import { createRoot } from 'react-dom/client';
import { GitHubReviewThread } from '../../components/GitHubReviewThread';
import { SuggestionBatchBar } from '../../components/SuggestionApply';
import type { GitHubReviewThread as Thread, GitHubReviewComment } from '../../lib/review-threads';
import type { PrActionState } from '../../lib/pr-actions';
import { parseSuggestions, suggestionDiff, threadSuggestionTarget } from '../../lib/suggestions';
import {
  suggestionCommitMessage,
  SUGGESTION_HEAD_MOVED,
  type SuggestionCommitPreview,
  type SuggestionCommitRequest,
  type SuggestionCommitWrite,
} from '../../lib/suggestion-commit';
import { WORKFLOW_WRITE_MESSAGE } from '../../lib/github-access';
import '../../src/globals.css';
import { applyFixtureTheme } from './fixture-theme';

/**
 * Applying suggestions (#405, phases 3 and 4), synthetic, with main mocked: threads on a PR you can commit to (one
 * suggestion, two alternatives in a comment, an overlapping one, another file, a workflow file, an outdated thread), a
 * thread on a fork PR without maintainer edits, and the batch bar. tests/suggestion-apply-browser.ts drives it.
 * `window.scenario` picks what main answers: `moved` refuses the commit because the head moved.
 */
const PR = 'https://github.com/acme/queue/pull/12';
const FORK = 'https://github.com/acme/queue/pull/13';
const HEAD = '1234567'.padEnd(40, '0');
const hunk = [
  '@@ -40,6 +40,7 @@ export function drain(queue: Queue) {',
  '   const pending = queue.take();',
  '-  for (const task of pending) run(task);',
  '+  for (const task of pending) {',
  '+    run(task);',
  '+  }',
].join('\n');
const comment = (id: string, login: string, body: string): GitHubReviewComment => ({
  id,
  body,
  createdAt: '2026-11-18T10:00:00Z',
  url: '',
  author: { login, avatarUrl: '' },
  diffHunk: hunk,
  originalLine: 43,
  originalStartLine: 41,
  originalCommit: { oid: 'abc1234' },
});
const thread = (id: string, path: string, comments: GitHubReviewComment[], overrides: Partial<Thread> = {}): Thread => ({
  id,
  path,
  line: 43,
  startLine: 41,
  originalLine: 43,
  originalStartLine: 41,
  diffSide: 'RIGHT',
  startDiffSide: 'RIGHT',
  isResolved: false,
  isOutdated: false,
  viewerCanResolve: true,
  viewerCanUnresolve: false,
  comments,
  ...overrides,
});
const threads: Record<string, Thread> = {
  single: thread('T-single', 'src/queue.ts', [comment('C-single', 'reviewer', 'One line:\n\n```suggestion\n  for (const task of pending) run(task);\n```')]),
  alternatives: thread('T-alt', 'src/worker.ts', [
    comment('C-alt', 'maintainer', 'Either:\n\n```suggestion\n  pending.forEach(run);\n```\n\nor:\n\n```suggestion\n  for (const task of pending) void run(task);\n```'),
  ]),
  overlap: thread(
    'T-overlap',
    'src/worker.ts',
    [comment('C-overlap', 'reviewer', '```suggestion\n  for (const task of pending) {\n    await run(task);\n  }\n```')]
  ),
  other: thread('T-other', 'src/drain.ts', [comment('C-other', 'reviewer', '```suggestion\n  for (const task of pending) run(task);\n```')]),
  workflow: thread('T-workflow', '.github/workflows/ci.yml', [comment('C-workflow', 'reviewer', '```suggestion\n  run: npm test\n```')]),
  outdated: thread('T-outdated', 'src/queue.ts', [comment('C-outdated', 'reviewer', '```suggestion\n  drain();\n```')], {
    isOutdated: true,
    line: null,
    startLine: null,
  }),
};
const forkThread = thread('T-fork', 'src/queue.ts', [comment('C-fork', 'reviewer', '```suggestion\n  drain();\n```')]);
const byId = new Map(Object.values(threads).map((t) => [t.id, t]));

const state = (url: string, overrides: Partial<PrActionState>): PrActionState =>
  ({ url, state: 'OPEN', archived: false, canWrite: true, headBranch: 'feature/drain', headSha: HEAD, ...overrides }) as PrActionState;
const fixture = window as unknown as {
  scenario: '' | 'moved';
  previews: SuggestionCommitRequest[];
  commits: SuggestionCommitWrite[];
};
fixture.scenario = '';
fixture.previews = [];
fixture.commits = [];
function preview(req: SuggestionCommitRequest): SuggestionCommitPreview {
  const files = new Map<string, SuggestionCommitPreview['files'][number]>();
  const authors: { login: string; databaseId: number }[] = [];
  for (const pick of req.picks) {
    const t = byId.get(pick.threadId);
    const c = t?.comments.find((x) => x.id === pick.commentId);
    if (!t || !c || t.line == null) throw new Error('A suggestion’s thread isn’t on this PR anymore. Refresh the comments.');
    const target = threadSuggestionTarget(t, c) ?? [];
    const lines = parseSuggestions(c.body)[pick.block].lines;
    const file = files.get(t.path) ?? { path: t.path, suggestions: [] };
    file.suggestions.push({ ...pick, path: t.path, startLine: t.startLine ?? t.line, line: t.line, author: c.author?.login ?? null, rows: suggestionDiff(target, lines, t.startLine ?? t.line) });
    files.set(t.path, file);
    authors.push({ login: c.author?.login ?? '', databaseId: c.author?.login === 'reviewer' ? 101 : 202 });
  }
  const workflowFiles = [...files.keys()].filter((p) => p.startsWith('.github/workflows/'));
  return {
    prUrl: req.prUrl,
    headSha: HEAD,
    headBranch: 'feature/drain',
    headRepo: 'acme/queue',
    repository: 'acme/queue',
    files: [...files.values()],
    message: suggestionCommitMessage(authors, 'author'),
    workflowFiles,
    needsWorkflow: workflowFiles.length > 0,
    digest: 'f'.repeat(64),
  };
}
Object.assign(window, {
  electronAPI: {
    // The fixture platform (tests/fixtures/workbench.tsx), so keys and labels do not follow the runner.
    platform: 'darwin',
    openExternal: async () => {},
    // Shared startup preferences (lib/startup-preferences.ts), which parts of the dialog read: the defaults.
    loadPreferences: () => Promise.resolve({}),
    loadPrImage: () => Promise.resolve(''),
    getGitHubProfile: () => Promise.resolve(null),
    getAuthState: () => Promise.resolve({ authenticated: true, login: 'author', scopes: ['repo', 'read:org'], tokenKind: 'oauth' }),
    getPrActionState: (url: string) =>
      Promise.resolve(
        url === FORK
          ? state(url, {
              canPushToHead: false,
              pushBlockedReason:
                'This PR is from a fork, and its author doesn’t allow edits from maintainers, so you can’t commit to its branch.',
            })
          : state(url, { canPushToHead: true })
      ),
    previewSuggestionCommit: (req: SuggestionCommitRequest) => {
      fixture.previews.push(req);
      return new Promise((resolve, reject) => {
        try {
          resolve(preview(req));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    commitSuggestions: (req: SuggestionCommitWrite) => {
      fixture.commits.push(req);
      if (fixture.scenario === 'moved') return Promise.reject(new Error(`Error invoking remote method 'suggestion-commit': Error: ${SUGGESTION_HEAD_MOVED}`));
      if (req.picks.some((p) => p.threadId === 'T-workflow')) return Promise.reject(new Error(WORKFLOW_WRITE_MESSAGE));
      const oid = (fixture.commits.length === 1 ? 'abc1234' : 'def5678').padEnd(40, '0');
      return Promise.resolve({ oid, url: '', resolved: req.picks.map((p) => p.threadId), unresolved: [] });
    },
  },
});
const onAction = () => Promise.resolve();
function Fixture() {
  return (
    <main style={{ maxWidth: 760, margin: '0 auto', padding: 16, display: 'grid', gap: 24 }}>
      <div id="bar">
        <SuggestionBatchBar urls={[PR]} />
      </div>
      {Object.entries(threads).map(([key, t]) => (
        <section key={key} id={key}>
          <GitHubReviewThread thread={t} prUrl={PR} onAction={onAction} />
        </section>
      ))}
      <section id="fork">
        <GitHubReviewThread thread={forkThread} prUrl={FORK} onAction={onAction} />
      </section>
      <section id="reader">
        {/* No PR: drafts, previews and read-only surfaces never offer Apply. */}
        <GitHubReviewThread thread={threads.single} />
      </section>
    </main>
  );
}
const container = document.getElementById('root');
applyFixtureTheme();
if (container) createRoot(container).render(<Fixture />);

import { createHash } from 'node:crypto';
import type { PrActionState } from '../lib/pr-actions';
import { CONFLICT_FILE_LIMIT } from '../lib/conflict-resolution';
import { lacksWorkflow, workflowPaths, WORKFLOW_WRITE_MESSAGE } from '../lib/github-access';
import { generatedHeader } from '../lib/file-kinds';
import { parseLfsPointer } from '../lib/git-lfs';
import {
  applySuggestions,
  parseSuggestions,
  suggestionDiff,
  threadSuggestionTarget,
  type SuggestionEdit,
} from '../lib/suggestions';
import { EDIT_UNSHOWN, editablePath, editDiff, STAGED_EDIT_STALE, type EditDiff, type StagedEdit } from '../lib/staged-edits';
import {
  commitMessage,
  EDIT_CHANGED,
  splitCommitMessage,
  suggestionApplyProblem,
  SUGGESTION_CHANGED,
  SUGGESTION_HEAD_MOVED,
  validateSuggestionRequest,
  validateSuggestionWrite,
  type PreparedSuggestion,
  type SuggestionCommitPreview,
  type SuggestionCommitRequest,
  type SuggestionCommitResult,
  type SuggestionCommitWrite,
} from '../lib/suggestion-commit';
import { prActionTarget } from './pr-actions-service';

/**
 * Commits to a PR's head branch from Gnosis (#405): applying review suggestions, one or a batch, and staged quick edits
 * (lib/staged-edits.ts), together as one commit.
 *
 * GitHub's GraphQL `createCommitOnBranch` makes the commit: one atomic commit for any number of files, attributed to the
 * signed-in user and signed by GitHub, with no Git process. `expectedHeadOid` is the head the confirmation showed, so a
 * branch that moved since is refused and nothing is committed.
 *
 * Everything the commit holds comes from GitHub, read again right before the write: the PR's permissions and head,
 * the threads and comments (never the renderer's copy), and each file's text at that head. It fails closed: an outdated
 * thread, lines that no longer read as the suggestion was written against, overlapping suggestions, a file that is not
 * UTF-8 text up to 1 MB, in Git LFS or generated, a workflow file without the `workflow` permission, or a head that moved
 * between those reads, and nothing is written.
 */

/** The GitHub client's one method this service uses. Tests pass a fake. */
export interface CommitGraphql {
  graphql: <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;
}
export interface PrCommitDeps {
  /** The PR's state and permissions, read again from GitHub (`force`). */
  readState: (url: string) => Promise<PrActionState>;
  /** A file's bytes at a commit of the head repository (src/github-file-content.ts `readGitHubFile`). */
  readFile: (source: { owner: string; repo: string; path: string; ref: string }) => Promise<Buffer>;
  /** The scopes GitHub reported for the sign-in: undefined or null when it reported none (never blocks). */
  scopes: () => readonly string[] | null | undefined;
  /** The commit landed: main moves the PR to its new head at once (lib/pr-heads.ts). */
  onCommitted?: (url: string, oid: string) => void;
  /** Resolves an applied thread through the existing mutation. A failure leaves it open and is reported. */
  resolveThread?: (url: string, threadId: string) => Promise<void>;
  /**
   * The PR's staged quick edits for `account` (src/staged-edit-store.ts), first moved to `head` where their files are
   * unchanged: `headRepo` is where those files are read. Without it, a request with edits is refused.
   */
  stagedEdits?: (account: string, prUrl: string, head: string, headRepo: string) => Promise<readonly StagedEdit[]>;
  /** The commit landed with these edits: they leave the store, unless saved again since. */
  onEditsCommitted?: (account: string, prUrl: string, edits: { path: string; savedAt: number }[]) => void;
}

interface ThreadNode {
  __typename?: string;
  id: string;
  path: string;
  line: number | null;
  startLine: number | null;
  diffSide: 'LEFT' | 'RIGHT';
  startDiffSide: 'LEFT' | 'RIGHT' | null;
  isOutdated: boolean;
  isResolved: boolean;
  viewerCanResolve: boolean;
  pullRequest: { url: string } | null;
  comments: {
    nodes: {
      id: string;
      body: string;
      diffHunk?: string;
      originalLine: number | null;
      originalStartLine: number | null;
      pullRequestReview?: { id: string; state?: string };
      author: { login: string; databaseId?: number | null } | null;
    }[];
    pageInfo?: { hasNextPage: boolean };
  };
}
interface ThreadsAnswer {
  repository: { pullRequest: { url: string; headRefOid: string; headRefName: string } | null } | null;
  nodes: (ThreadNode | Record<string, never> | null)[];
}
const THREADS_QUERY = `query($owner:String!,$repo:String!,$number:Int!,$ids:[ID!]!){
  repository(owner:$owner,name:$repo){ pullRequest(number:$number){ url headRefOid headRefName } }
  nodes(ids:$ids){ __typename ... on PullRequestReviewThread { id path line startLine diffSide startDiffSide isOutdated isResolved viewerCanResolve pullRequest { url }
    comments(first:100){ nodes { id body diffHunk originalLine originalStartLine pullRequestReview { id state } author { login ... on User { databaseId } } } pageInfo { hasNextPage } } } }
}`;
const COMMIT_MUTATION = `mutation($input:CreateCommitOnBranchInput!){ createCommitOnBranch(input:$input){ commit { oid url } } }`;

/** GitHub's refusal of `expectedHeadOid`: the branch is not at the head the confirmation showed. */
const HEAD_REFUSAL = /\bExpected branch to point to\b/i;

class CommitRefusal extends Error {}
function refuse(message: string): never {
  throw new CommitRefusal(message);
}

/** A file the commit changes: its new bytes, and the suggestions or the staged edit it holds. */
interface PreparedFile {
  path: string;
  contents: Buffer;
  suggestions: PreparedSuggestion[];
  edit?: { diff: EditDiff; savedAt: number };
}
interface Prepared {
  preview: SuggestionCommitPreview;
  state: PrActionState;
  changes: PreparedFile[];
  threads: Map<string, { isResolved: boolean; viewerCanResolve: boolean }>;
}

/**
 * The text of a file the commit may change, or the reason it can't: UTF-8 text up to 1 MB (`CONFLICT_FILE_LIMIT`), not
 * binary, not in Git LFS and not generated. `elsewhere` says where to make the change instead. The quick-edit editor
 * opens a file only through this check too.
 */
export function editableText(path: string, bytes: Buffer, elsewhere = 'Apply this suggestion on GitHub.'): string {
  if (bytes.length > CONFLICT_FILE_LIMIT) refuse(`${path} is larger than 1 MB. ${elsewhere}`);
  if (bytes.includes(0)) refuse(`${path} is a binary file. ${elsewhere}`);
  let text = '';
  try {
    // The byte order mark stays in the text, so the file is written back as it was.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    refuse(`${path} isn’t UTF-8 text. ${elsewhere}`);
  }
  if (parseLfsPointer(text)) refuse(`${path} is stored in Git LFS. ${elsewhere}`);
  if (generatedHeader(text)) refuse(`${path} is a generated file. Change what generates it instead.`);
  // Only text that encodes back to the same bytes is edited: what the suggestion leaves alone stays byte for byte.
  if (!Buffer.from(text, 'utf8').equals(bytes)) refuse(`${path} can’t be read back exactly. ${elsewhere}`);
  return text;
}
/** Where to change a file Gnosis can't edit. */
export const EDIT_ELSEWHERE = 'Edit it on GitHub or in your editor.';

/**
 * The threads query. GitHub fails a `nodes(ids:)` lookup whose thread was deleted with NOT_FOUND under `nodes`, and still
 * answers the rest: that partial answer is used, so the deleted thread is refused by name like any missing one.
 */
async function threadsAnswer(client: CommitGraphql, variables: Record<string, unknown>): Promise<ThreadsAnswer> {
  try {
    return await client.graphql<ThreadsAnswer>(THREADS_QUERY, variables);
  } catch (error) {
    const partial = error as { data?: ThreadsAnswer; errors?: { type?: string; path?: readonly (string | number)[] }[] };
    if (
      partial.data?.repository &&
      Array.isArray(partial.data.nodes) &&
      partial.errors?.length &&
      partial.errors.every((e) => e.type === 'NOT_FOUND' && e.path?.[0] === 'nodes')
    )
      return partial.data;
    throw error;
  }
}

/** What a commit writes, as one hash: each file's path and new bytes, in order. The confirmation's copy must match. */
function changesDigest(changes: readonly PreparedFile[]) {
  const hash = createHash('sha256');
  for (const change of changes) hash.update(`${change.path}\0${change.contents.length}\0`).update(change.contents);
  return hash.digest('hex');
}

export function createPrCommitService(deps: PrCommitDeps) {
  async function prepare(client: CommitGraphql, req: SuggestionCommitRequest, expectedHead?: string): Promise<Prepared> {
    validateSuggestionRequest(req);
    const target = prActionTarget(req.prUrl);
    const state = await deps.readState(req.prUrl);
    if (!state.canPushToHead) refuse(state.pushBlockedReason ?? 'You can’t commit to this PR’s branch.');
    if (!state.headRepo) refuse('The PR’s branch is in a repository that no longer exists.');
    if (expectedHead && state.headSha !== expectedHead) refuse(SUGGESTION_HEAD_MOVED);
    const ids = [...new Set(req.picks.map((pick) => pick.threadId))];
    const answer = await threadsAnswer(client, { owner: target.owner, repo: target.repo, number: target.pull_number, ids });
    const pr = answer.repository?.pullRequest;
    if (!pr) refuse('GitHub could not find this PR. Check your repository access.');
    const head = pr.headRefOid;
    // The threads and the PR answered together; the state was read just before. Any disagreement is a PR in motion.
    if (head !== state.headSha || pr.headRefName !== state.headBranch || (expectedHead && head !== expectedHead))
      refuse(SUGGESTION_HEAD_MOVED);
    const threads = new Map<string, ThreadNode>();
    for (const node of answer.nodes)
      if (node && 'id' in node && node.__typename !== undefined && node.__typename === 'PullRequestReviewThread')
        threads.set(node.id, node as ThreadNode);
    const byPath = new Map<string, { edits: SuggestionEdit[]; suggestions: PreparedSuggestion[] }>();
    const authors: ({ login: string; databaseId?: number | null } | null)[] = [];
    for (const pick of req.picks) {
      const thread = threads.get(pick.threadId);
      if (!thread || thread.pullRequest?.url.toLowerCase() !== req.prUrl.toLowerCase())
        refuse(
          `The thread of the suggestion${thread ? ` on ${thread.path}` : ''} was deleted or isn’t on this PR anymore. Refresh the comments.`
        );
      const comment = thread.comments.nodes.find((c) => c.id === pick.commentId);
      if (!comment)
        refuse(
          thread.comments.pageInfo?.hasNextPage
            ? 'This thread has more than 100 comments, too many for Gnosis to read. Apply this suggestion on GitHub.'
            : 'A suggestion’s comment was deleted. Refresh the comments.'
        );
      const problem = suggestionApplyProblem(thread, comment, pick.block);
      if (problem) refuse(problem);
      const block = parseSuggestions(comment.body)[pick.block];
      if (!block.closed) refuse('The suggestion block isn’t closed, so where it ends isn’t certain.');
      const expected = threadSuggestionTarget(thread, comment);
      if (!expected || thread.line == null) refuse('The lines it was written against aren’t available.');
      const startLine = thread.startLine ?? thread.line;
      const line = thread.line;
      const file = byPath.get(thread.path) ?? { edits: [], suggestions: [] };
      file.edits.push({ startLine, line, lines: block.lines, expected });
      file.suggestions.push({
        ...pick,
        path: thread.path,
        startLine,
        line,
        author: comment.author?.login ?? null,
        rows: suggestionDiff(expected, block.lines, startLine),
      });
      byPath.set(thread.path, file);
      authors.push(comment.author);
    }
    const editPaths = req.edits ?? [];
    for (const path of editPaths)
      if (byPath.has(path))
        refuse(`${path} has a staged edit and a suggestion. Make the suggestion’s change in your edit, or commit them separately.`);
    const workflowFiles = workflowPaths([...byPath.keys(), ...editPaths]);
    const [headOwner, headName] = state.headRepo.split('/');
    const changes: PreparedFile[] = [];
    for (const [path, file] of byPath) {
      if (!path || path.startsWith('/') || path.split('/').some((part) => part === '..' || part === '.' || part === ''))
        refuse('A suggestion is on a path Gnosis can’t write.');
      // Read at the head commit itself, right before the write: the same bytes GitHub will apply the commit on top of.
      const text = editableText(path, await deps.readFile({ owner: headOwner, repo: headName, path, ref: head }));
      const applied = applySuggestions(text, file.edits);
      if (!applied.ok)
        refuse(
          applied.reason === 'overlap'
            ? `Two suggestions in ${path} change the same lines. Apply one of them.`
            : applied.reason === 'changed'
              ? `The lines in ${path} changed since the suggestion was written.`
              : `A suggestion in ${path} is on lines the file doesn’t have at the PR’s head.`
        );
      if (applied.text === text) refuse(`The suggestion in ${path} matches the current lines. There’s nothing to commit.`);
      const contents = Buffer.from(applied.text, 'utf8');
      if (contents.length > CONFLICT_FILE_LIMIT) refuse(`${path} would be larger than 1 MB. Apply this suggestion on GitHub.`);
      changes.push({ path, contents, suggestions: file.suggestions });
    }
    if (editPaths.length) {
      if (!deps.stagedEdits || !state.account) refuse('Your staged edits aren’t available. Nothing was committed.');
      // Main's own copy, moved to this head where the file is unchanged: never the renderer's text.
      const staged = await deps.stagedEdits(state.account, req.prUrl, head, state.headRepo);
      for (const path of editPaths) {
        const edit = staged.find((e) => e.path === path);
        if (!edit) refuse(`Your edit to ${path} isn’t staged anymore. ${EDIT_CHANGED}`);
        if (!editablePath(path)) refuse('An edit is on a path Gnosis can’t write.');
        // Never an edit made on a head you haven't seen: it must be on this head, with the file as it was when you edited.
        if (edit.stale || edit.headSha !== head) refuse(`${path}: ${STAGED_EDIT_STALE}`);
        const text = editableText(path, await deps.readFile({ owner: headOwner, repo: headName, path, ref: head }), EDIT_ELSEWHERE);
        if (text !== edit.base) refuse(`${path}: ${STAGED_EDIT_STALE}`);
        if (edit.text === text) refuse(`Your edit to ${path} matches the file. There’s nothing to commit.`);
        if (edit.text.includes('\0')) refuse(`Your edit to ${path} holds a NUL character, so it would be a binary file.`);
        const contents = Buffer.from(edit.text, 'utf8');
        if (contents.length > CONFLICT_FILE_LIMIT) refuse(`Your edit to ${path} is larger than 1 MB.`);
        const diff = editDiff(text, edit.text);
        // Every byte it commits is in the confirmation's diff or named beside it.
        if (diff.notes.includes(EDIT_UNSHOWN))
          refuse(`Your edit to ${path} changes bytes Gnosis can’t show, so it isn’t committed. Edit it again, or discard it.`);
        changes.push({ path, contents, suggestions: [], edit: { diff, savedAt: edit.savedAt } });
      }
    }
    return {
      state,
      changes,
      threads: new Map(
        [...threads.values()].map((t) => [t.id, { isResolved: t.isResolved, viewerCanResolve: t.viewerCanResolve }])
      ),
      preview: {
        prUrl: req.prUrl,
        headSha: head,
        headBranch: state.headBranch,
        headRepo: state.headRepo,
        repository: state.repository,
        files: changes.map((c) => ({ path: c.path, suggestions: c.suggestions, ...(c.edit ? { edit: c.edit.diff } : {}) })),
        message: commitMessage(authors, editPaths, state.account),
        workflowFiles,
        needsWorkflow: workflowFiles.length > 0 && lacksWorkflow(deps.scopes()),
        digest: changesDigest(changes),
      },
    };
  }

  return {
    /** What the confirmation shows. Reads only. */
    async preview(client: CommitGraphql, req: SuggestionCommitRequest): Promise<SuggestionCommitPreview> {
      return (await prepare(client, req)).preview;
    },
    /**
     * Checks everything again at the confirmed head, then makes one commit. A head that moved, at any of the reads or at
     * GitHub, commits nothing and says the PR changed.
     */
    async commit(client: CommitGraphql, req: SuggestionCommitWrite): Promise<SuggestionCommitResult> {
      validateSuggestionWrite(req);
      const prepared = await prepare(client, req, req.headSha);
      // Blocked before the write, as the conflict push is: GitHub would refuse it.
      if (prepared.preview.needsWorkflow) refuse(WORKFLOW_WRITE_MESSAGE);
      // Exactly what the confirmation showed: a suggestion or an edit changed since, at the same head, is not committed
      // unseen.
      if (prepared.preview.digest !== req.digest) refuse(req.edits?.length ? EDIT_CHANGED : SUGGESTION_CHANGED);
      const { headline, body } = splitCommitMessage(req.message);
      let commit: { oid: string; url: string };
      try {
        const answer = await client.graphql<{ createCommitOnBranch: { commit: { oid: string; url: string } | null } | null }>(
          COMMIT_MUTATION,
          {
            input: {
              branch: { repositoryNameWithOwner: prepared.state.headRepo, branchName: prepared.state.headBranch },
              expectedHeadOid: req.headSha,
              message: body ? { headline, body } : { headline },
              fileChanges: {
                additions: prepared.changes.map((c) => ({ path: c.path, contents: c.contents.toString('base64') })),
              },
            },
          }
        );
        const made = answer.createCommitOnBranch?.commit;
        if (!made || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(made.oid))
          throw new Error('GitHub didn’t confirm the commit. Check the PR on GitHub before trying again.');
        commit = made;
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        if (HEAD_REFUSAL.test(text)) throw new CommitRefusal(SUGGESTION_HEAD_MOVED);
        throw error;
      }
      deps.onCommitted?.(req.prUrl, commit.oid);
      const edits = prepared.changes.flatMap((c) => (c.edit ? [{ path: c.path, savedAt: c.edit.savedAt }] : []));
      if (edits.length && prepared.state.account) {
        try {
          deps.onEditsCommitted?.(prepared.state.account, req.prUrl, edits);
        } catch (error) {
          // The commit landed; the edits on the old head are stale against the new one and can be discarded.
          console.warn('[commit] Committed edits could not be removed from saved work:', error instanceof Error ? error.message : error);
        }
      }
      const resolved: string[] = [],
        unresolved: string[] = [];
      for (const threadId of new Set(req.picks.map((pick) => pick.threadId))) {
        const thread = prepared.threads.get(threadId);
        if (!thread || thread.isResolved) continue;
        if (!thread.viewerCanResolve || !deps.resolveThread) {
          unresolved.push(threadId);
          continue;
        }
        try {
          await deps.resolveThread(req.prUrl, threadId);
          resolved.push(threadId);
        } catch {
          unresolved.push(threadId);
        }
      }
      return { oid: commit.oid, url: commit.url, resolved, unresolved, ...(edits.length ? { edits: edits.map((e) => e.path) } : {}) };
    },
  };
}

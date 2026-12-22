/* eslint-disable @typescript-eslint/require-await -- Async API test doubles. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrCommitService, editableText } from '../src/pr-commit-service';
import { createPrActionsService } from '../src/pr-actions-service';
import { headPushAccess, type HeadPushInput, type PrActionState } from '../lib/pr-actions';
import { SUGGESTION_CHANGED, SUGGESTION_HEAD_MOVED, type SuggestionCommitWrite } from '../lib/suggestion-commit';
import { WORKFLOW_WRITE_MESSAGE } from '../lib/github-access';
import type { Octokit } from '@octokit/rest';
import { createMemoryStorage } from '../src/app-data-store';
import { createStagedEditStore } from '../src/staged-edit-store';
import { EDIT_CHANGED } from '../lib/suggestion-commit';
import { STAGED_EDIT_STALE, type StagedEdit } from '../lib/staged-edits';

const PR = 'https://github.com/o/r/pull/7';
const HEAD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
// GitHub saves the hunk up to the commented line: the suggestion is on new lines 2–3, written at an earlier commit.
const hunk = ['@@ -1,2 +1,3 @@', ' first', '-old', '+second', '+third'].join('\n');

function thread(id: string, path: string, overrides: Record<string, unknown> = {}, comments?: unknown[]) {
  return {
    __typename: 'PullRequestReviewThread',
    id,
    path,
    line: 3,
    startLine: 2,
    diffSide: 'RIGHT',
    startDiffSide: 'RIGHT',
    isOutdated: false,
    isResolved: false,
    viewerCanResolve: true,
    pullRequest: { url: PR },
    comments: {
      nodes: comments ?? [
        {
          id: `${id}-c`,
          body: 'Tighter:\n\n```suggestion\nsecond and third\n```',
          diffHunk: hunk,
          originalLine: 3,
          originalStartLine: 2,
          pullRequestReview: { id: 'R1', state: 'COMMENTED' },
          author: { login: 'reviewer', databaseId: 42 },
        },
      ],
    },
    ...overrides,
  };
}

function state(overrides: Partial<PrActionState> = {}): PrActionState {
  return {
    url: PR,
    number: 7,
    title: 'Change',
    headBranch: 'feature',
    headSha: HEAD,
    baseSha: 'c'.repeat(40),
    baseBranch: 'main',
    state: 'OPEN',
    isDraft: false,
    id: 'PR_7',
    account: 'author',
    checkedAt: 0,
    headRepo: 'o/r',
    repository: 'o/r',
    archived: false,
    canWrite: true,
    mergeable: 'MERGEABLE',
    mergeState: 'CLEAN',
    methods: ['SQUASH'],
    defaultMethod: 'SQUASH',
    autoMerge: null,
    canEnableAuto: false,
    canDisableAuto: false,
    canUpdateBranch: true,
    canChangeDraft: true,
    mergeQueue: false,
    inMergeQueue: false,
    stack: null,
    canPushToHead: true,
    ...overrides,
  };
}

function fixture(
  options: {
    threads?: ReturnType<typeof thread>[];
    files?: Record<string, Buffer | string>;
    state?: Partial<PrActionState>;
    head?: string;
    scopes?: string[] | null;
    mutation?: () => unknown;
    /** Staged quick edits of the account `author` (#405, phase 6). */
    edits?: StagedEdit[];
  } = {}
) {
  const files = options.files ?? { 'src/a.ts': 'first\nsecond\nthird\nfourth\n' };
  const threads = options.threads ?? [thread('T1', 'src/a.ts')];
  const mutations: Record<string, unknown>[] = [];
  const reads: { path: string; ref: string; repo: string }[] = [];
  const committed: string[] = [];
  const resolved: string[] = [];
  const client = {
    graphql: async <T>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
      if (query.startsWith('mutation')) {
        mutations.push(variables.input as Record<string, unknown>);
        if (options.mutation) return options.mutation() as T;
        return { createCommitOnBranch: { commit: { oid: NEW, url: `https://github.com/o/r/commit/${NEW}` } } } as T;
      }
      const ids = variables.ids as string[];
      return {
        repository: { pullRequest: { url: PR, headRefOid: options.head ?? HEAD, headRefName: 'feature' } },
        nodes: ids.map((id) => threads.find((t) => t.id === id) ?? null),
      } as T;
    },
  };
  const store = createStagedEditStore(createMemoryStorage());
  for (const edit of options.edits ?? []) store.save('author', PR, edit);
  const raw = createPrCommitService({
    stagedEdits: async (account, url, head, headRepo) => {
      const [owner, repo] = headRepo.split('/');
      return store.carry(account, url, head, async (path) => {
        if (!(path in files)) return undefined;
        const file = files[path];
        reads.push({ path, ref: head, repo: `${owner}/${repo}` });
        return Buffer.isBuffer(file) ? file.toString('utf8') : file;
      });
    },
    onEditsCommitted: (account, url, edits) => store.committed(account, url, edits),
    readState: async () => state(options.state),
    readFile: async ({ owner, repo, path, ref }) => {
      reads.push({ path, ref, repo: `${owner}/${repo}` });
      if (!(path in files)) throw new Error('Not Found');
      const file = files[path];
      return Buffer.isBuffer(file) ? file : Buffer.from(file, 'utf8');
    },
    scopes: () => (options.scopes === undefined ? ['repo', 'read:org', 'workflow'] : options.scopes),
    onCommitted: (_url, oid) => committed.push(oid),
    resolveThread: async (_url, id) => {
      resolved.push(id);
    },
  });
  // As the renderer does: Commit sends back the digest of the confirmation it showed, unless a test gives its own.
  const service = {
    preview: (c: typeof client, req: Parameters<typeof raw.preview>[1]) => raw.preview(c, req),
    commit: async (c: typeof client, req: SuggestionCommitWrite) =>
      raw.commit(c, { ...req, digest: req.digest || (await raw.preview(c, req)).digest }),
  };
  return { client, service, raw, mutations, reads, committed, resolved, threads, store };
}
const write = (overrides: Partial<SuggestionCommitWrite> = {}): SuggestionCommitWrite => ({
  prUrl: PR,
  picks: [{ threadId: 'T1', commentId: 'T1-c', block: 0 }],
  headSha: HEAD,
  digest: '',
  message: 'Apply suggestion from @reviewer\n\nCo-authored-by: reviewer <42+reviewer@users.noreply.github.com>',
  ...overrides,
});
const decoded = (input: Record<string, unknown>, index = 0) =>
  Buffer.from(
    (input.fileChanges as { additions: { path: string; contents: string }[] }).additions[index].contents,
    'base64'
  ).toString('utf8');

void test('one suggestion is one commit on the head branch whose diff is exactly the suggestion', async () => {
  const f = fixture();
  const preview = await f.service.preview(f.client, { prUrl: PR, picks: write().picks });
  assert.equal(preview.headSha, HEAD);
  assert.equal(preview.headBranch, 'feature');
  assert.equal(preview.message, write().message, 'GitHub’s message, with the author’s noreply trailer');
  assert.deepEqual(
    preview.files[0].suggestions[0].rows.map((r) => `${r.kind}:${r.line}:${r.text}`),
    ['removed:2:second', 'removed:3:third', 'added:2:second and third']
  );
  assert.equal(f.mutations.length, 0, 'The preview writes nothing');
  const result = await f.service.commit(f.client, write());
  assert.equal(f.mutations.length, 1);
  const input = f.mutations[0];
  assert.deepEqual(input.branch, { repositoryNameWithOwner: 'o/r', branchName: 'feature' });
  assert.equal(input.expectedHeadOid, HEAD);
  assert.deepEqual(input.message, {
    headline: 'Apply suggestion from @reviewer',
    body: 'Co-authored-by: reviewer <42+reviewer@users.noreply.github.com>',
  });
  assert.equal(decoded(input), 'first\nsecond and third\nfourth\n');
  assert.ok(f.reads.every((r) => r.ref === HEAD && r.repo === 'o/r'), 'Files are read at the head commit');
  assert.deepEqual(f.committed, [NEW], 'The new head is reported at once');
  assert.deepEqual(result, { oid: NEW, url: `https://github.com/o/r/commit/${NEW}`, resolved: ['T1'], unresolved: [] });
});

void test('a head that moved commits nothing and says the PR changed', async () => {
  // Moved before the commit: the fresh read of the PR is elsewhere.
  const moved = fixture({ state: { headSha: NEW }, head: NEW });
  await assert.rejects(moved.service.commit(moved.client, write()), { message: SUGGESTION_HEAD_MOVED });
  assert.equal(moved.mutations.length, 0);
  // The thread read and the PR read disagree: a push in between.
  const racing = fixture({ head: NEW });
  await assert.rejects(racing.service.commit(racing.client, write()), { message: SUGGESTION_HEAD_MOVED });
  assert.equal(racing.mutations.length, 0);
  // Moved after the reads: GitHub refuses `expectedHeadOid`.
  const refused = fixture({
    mutation: () => {
      throw new Error(`Expected branch to point to "${HEAD}" but it did not. Pull and try again.`);
    },
  });
  await assert.rejects(refused.service.commit(refused.client, write()), { message: SUGGESTION_HEAD_MOVED });
  assert.deepEqual(refused.committed, [], 'No new head is reported');
  assert.deepEqual(refused.resolved, [], 'No thread is resolved');
});

void test('a workflow file without the workflow permission is refused before the write', async () => {
  const path = '.github/workflows/ci.yml';
  const f = fixture({ threads: [thread('T1', path)], files: { [path]: 'first\nsecond\nthird\n' }, scopes: ['repo', 'read:org'] });
  const preview = await f.service.preview(f.client, { prUrl: PR, picks: write().picks });
  assert.deepEqual(preview.workflowFiles, [path]);
  assert.equal(preview.needsWorkflow, true);
  await assert.rejects(f.service.commit(f.client, write()), { message: WORKFLOW_WRITE_MESSAGE });
  assert.equal(f.mutations.length, 0);
  // A token that reports no scopes is never blocked here: GitHub's refusal maps through githubWriteError instead.
  const fine = fixture({ threads: [thread('T1', path)], files: { [path]: 'first\nsecond\nthird\n' }, scopes: null });
  assert.equal((await fine.service.preview(fine.client, { prUrl: PR, picks: write().picks })).needsWorkflow, false);
  await fine.service.commit(fine.client, write());
  assert.equal(fine.mutations.length, 1);
});

void test('fork permissions: no commit without push access, and a fork with maintainer edits commits to the fork', async () => {
  const reason = 'This PR is from a fork, and its author doesn’t allow edits from maintainers, so you can’t commit to its branch.';
  const blocked = fixture({ state: { canPushToHead: false, pushBlockedReason: reason, headRepo: 'fork/r' } });
  await assert.rejects(blocked.service.preview(blocked.client, { prUrl: PR, picks: write().picks }), { message: reason });
  await assert.rejects(blocked.service.commit(blocked.client, write()), { message: reason });
  assert.equal(blocked.mutations.length, 0);
  // A state read before push access was requested never grants it.
  const unknown = fixture({ state: { canPushToHead: undefined } });
  await assert.rejects(unknown.service.commit(unknown.client, write()), /can’t commit/);
  const fork = fixture({ state: { headRepo: 'fork/r', maintainerCanModify: true, isCrossRepository: true } });
  await fork.service.commit(fork.client, write());
  assert.deepEqual(fork.mutations[0].branch, { repositoryNameWithOwner: 'fork/r', branchName: 'feature' });
  assert.ok(fork.reads.every((r) => r.repo === 'fork/r'), 'The file is read from the fork at its head');
});

void test('files over 1 MB, binary, LFS, generated or not UTF-8 are refused', async () => {
  const big = 'x\n'.repeat(600_000);
  const cases: [string, Buffer | string, RegExp][] = [
    ['big.txt', `first\nsecond\nthird\n${big}`, /larger than 1 MB/],
    ['bin.dat', Buffer.from([0x66, 0x0a, 0x00, 0x0a, 0x74, 0x0a]), /binary/],
    ['latin1.txt', Buffer.from([0x66, 0x0a, 0xe9, 0x0a, 0x74, 0x0a]), /UTF-8/],
    ['lfs.bin', `version https://git-lfs.github.com/spec/v1\noid sha256:${'1'.repeat(64)}\nsize 12\n`, /Git LFS/],
    ['gen.ts', '// Code generated by protoc. DO NOT EDIT.\nsecond\nthird\n', /generated/],
  ];
  for (const [path, bytes, message] of cases) {
    const f = fixture({ threads: [thread('T1', path)], files: { [path]: bytes } });
    await assert.rejects(f.service.commit(f.client, write()), message, path);
    assert.equal(f.mutations.length, 0, path);
  }
  assert.equal(editableText('a.txt', Buffer.from('\uFEFFkept\n', 'utf8')), '\uFEFFkept\n', 'A byte order mark stays');
});

void test('CRLF line endings and a missing final newline are kept outside the edited lines', async () => {
  const f = fixture({ files: { 'src/a.ts': 'first\r\nsecond\r\nthird\r\nfourth' } });
  await f.service.commit(f.client, write());
  assert.equal(decoded(f.mutations[0]), 'first\r\nsecond and third\r\nfourth');
});

void test('never on shifted lines: outdated threads and lines that changed are refused', async () => {
  const outdated = fixture({ threads: [thread('T1', 'src/a.ts', { isOutdated: true })] });
  await assert.rejects(outdated.service.commit(outdated.client, write()), /earlier revision/);
  // The thread says lines 2–3, but the head has other text there: a push changed them.
  const changed = fixture({ files: { 'src/a.ts': 'first\nsecond!\nthird\n' } });
  await assert.rejects(changed.service.commit(changed.client, write()), /changed since the suggestion was written/);
  // Same text, one line down: the thread's lines (2–3) hold something else, so nothing is applied anywhere.
  const shifted = fixture({ files: { 'src/a.ts': 'new\nfirst\nsecond\nthird\n' } });
  await assert.rejects(shifted.service.commit(shifted.client, write()), /changed since/);
  for (const f of [outdated, changed, shifted]) assert.equal(f.mutations.length, 0);
});

void test('a batch across two files is one commit with one trailer per author', async () => {
  const second = thread('T2', 'src/b.ts', {}, [
    {
      id: 'T2-c',
      body: '```suggestion\nSECOND\nTHIRD\n```',
      diffHunk: hunk,
      originalLine: 3,
      originalStartLine: 2,
      pullRequestReview: { id: 'R2', state: 'COMMENTED' },
      author: { login: 'maintainer', databaseId: 7 },
    },
  ]);
  const f = fixture({
    threads: [thread('T1', 'src/a.ts'), second],
    files: { 'src/a.ts': 'first\nsecond\nthird\n', 'src/b.ts': 'first\nsecond\nthird\n' },
  });
  const picks = [
    { threadId: 'T1', commentId: 'T1-c', block: 0 },
    { threadId: 'T2', commentId: 'T2-c', block: 0 },
  ];
  const preview = await f.service.preview(f.client, { prUrl: PR, picks });
  assert.equal(
    preview.message,
    'Apply suggestions from code review\n\nCo-authored-by: reviewer <42+reviewer@users.noreply.github.com>\nCo-authored-by: maintainer <7+maintainer@users.noreply.github.com>'
  );
  const result = await f.service.commit(f.client, write({ picks, message: preview.message }));
  assert.equal(f.mutations.length, 1);
  assert.deepEqual(
    (f.mutations[0].fileChanges as { additions: { path: string }[] }).additions.map((a) => a.path),
    ['src/a.ts', 'src/b.ts']
  );
  assert.equal(decoded(f.mutations[0], 1), 'first\nSECOND\nTHIRD\n');
  assert.deepEqual(result.resolved, ['T1', 'T2']);
});

void test('overlapping suggestions, two alternatives of one comment, or a thread of another PR are refused', async () => {
  const twin = thread('T2', 'src/a.ts', {}, [
    {
      id: 'T2-c',
      body: '```suggestion\nother\n```',
      diffHunk: hunk,
      originalLine: 3,
      originalStartLine: 2,
      author: { login: 'maintainer', databaseId: 7 },
    },
  ]);
  const overlap = fixture({ threads: [thread('T1', 'src/a.ts'), twin] });
  await assert.rejects(
    overlap.service.commit(
      overlap.client,
      write({
        picks: [
          { threadId: 'T1', commentId: 'T1-c', block: 0 },
          { threadId: 'T2', commentId: 'T2-c', block: 0 },
        ],
      })
    ),
    /change the same lines/
  );
  const alternatives = fixture();
  await assert.rejects(
    alternatives.service.commit(
      alternatives.client,
      write({
        picks: [
          { threadId: 'T1', commentId: 'T1-c', block: 0 },
          { threadId: 'T1', commentId: 'T1-c', block: 1 },
        ],
      })
    ),
    /one suggestion from each comment/
  );
  const elsewhere = fixture({ threads: [thread('T1', 'src/a.ts', { pullRequest: { url: 'https://github.com/o/r/pull/8' } })] });
  await assert.rejects(elsewhere.service.commit(elsewhere.client, write()), /isn’t on this PR anymore/);
  for (const f of [overlap, alternatives, elsewhere]) assert.equal(f.mutations.length, 0);
});

void test('a thread the viewer cannot resolve stays open and is reported', async () => {
  const f = fixture({ threads: [thread('T1', 'src/a.ts', { viewerCanResolve: false })] });
  const result = await f.service.commit(f.client, write());
  assert.deepEqual(result.resolved, []);
  assert.deepEqual(result.unresolved, ['T1']);
});

const access = (overrides: Partial<HeadPushInput> = {}) =>
  headPushAccess({
    state: 'OPEN',
    archived: false,
    repository: 'o/r',
    canWrite: true,
    headRepo: 'o/r',
    headBranchExists: true,
    isCrossRepository: false,
    headRepoPermission: 'WRITE',
    maintainerCanModify: false,
    ...overrides,
  });

void test('canPushToHead follows #405’s permission table', () => {
  assert.deepEqual(access(), { canPush: true }, 'author or collaborator, branch in the same repository');
  assert.equal(access({ canWrite: false, headRepoPermission: 'READ' }).canPush, false, 'anyone who can only comment');
  assert.match(access({ canWrite: false, headRepoPermission: 'READ' }).reason ?? '', /write access to o\/r/);
  const fork = { isCrossRepository: true, headRepo: 'fork/r', headRepoPermission: 'READ' };
  assert.deepEqual(access({ ...fork, maintainerCanModify: true }), { canPush: true }, 'maintainer, fork with maintainer edits');
  assert.match(access({ ...fork, maintainerCanModify: false }).reason ?? '', /doesn’t allow edits from maintainers/);
  assert.equal(access({ ...fork, maintainerCanModify: false }).canPush, false);
  assert.deepEqual(access({ ...fork, headRepoPermission: 'ADMIN' }), { canPush: true }, 'the fork’s own author');
  assert.match(access({ ...fork, canWrite: false, maintainerCanModify: true }).reason ?? '', /fork you can’t push to/);
  assert.deepEqual(access({ state: 'MERGED' }), { canPush: false, reason: 'This PR is merged.' });
  assert.deepEqual(access({ state: 'CLOSED' }), { canPush: false, reason: 'This PR is closed.' });
  assert.deepEqual(access({ archived: true }), { canPush: false, reason: 'This repository is archived.' });
  assert.equal(access({ headRepoArchived: true }).canPush, false);
  assert.equal(access({ headBranchExists: false }).canPush, false);
  assert.equal(access({ headRepo: null }).canPush, false);
  // Fails closed: fields the read did not return never grant access.
  assert.equal(access({ isCrossRepository: undefined }).canPush, false);
  assert.equal(access({ headRepoPermission: undefined }).canPush, false);
  assert.equal(access({ headRepoPermission: null }).canPush, false);
});

void test('the PR read asks for the fork fields and exposes canPushToHead, not canUpdateBranch', async () => {
  let asked = '';
  const pr = (overrides: Record<string, unknown>) => ({
    url: PR, number: 7, title: 'Change', id: 'PR_7', headRefName: 'feature', headRefOid: HEAD, baseRefName: 'main',
    baseRefOid: 'c', baseRef: { target: { oid: 'c' } }, state: 'OPEN', isDraft: false, headRef: { id: 'REF' },
    mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', viewerCanEnableAutoMerge: false, viewerCanDisableAutoMerge: false,
    // GitHub's answer for merging the base in: true here, and it must not grant a commit.
    viewerCanUpdateBranch: true, viewerDidAuthor: false, autoMergeRequest: null, mergeQueue: null, isInMergeQueue: false, stack: null,
    ...overrides,
  });
  let answer = pr({});
  const client = {
    graphql: async (query: string) => {
      asked = query;
      return {
        viewer: { login: 'maintainer' },
        repository: {
          nameWithOwner: 'o/r', isArchived: false, viewerPermission: 'WRITE', viewerDefaultMergeMethod: 'SQUASH',
          mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, pullRequest: answer,
        },
      };
    },
  } as unknown as Octokit;
  const service = createPrActionsService();
  answer = pr({ isCrossRepository: true, maintainerCanModify: false, headRepository: { nameWithOwner: 'fork/r', viewerPermission: 'READ', isArchived: false } });
  const blocked = await service.read(client, PR, true);
  assert.match(asked, /isCrossRepository/);
  assert.match(asked, /headRepository\{nameWithOwner viewerPermission isArchived/);
  assert.match(asked, /maintainerCanModify/);
  assert.equal(blocked.canPushToHead, false);
  assert.match(blocked.pushBlockedReason ?? '', /doesn’t allow edits from maintainers/);
  answer = pr({ isCrossRepository: true, maintainerCanModify: true, headRepository: { nameWithOwner: 'fork/r', viewerPermission: 'READ', isArchived: false } });
  assert.equal((await service.read(client, PR, true)).canPushToHead, true);
  answer = pr({ state: 'MERGED', isCrossRepository: false, maintainerCanModify: false, headRepository: { nameWithOwner: 'o/r', viewerPermission: 'WRITE', isArchived: false } });
  assert.deepEqual(
    [(await service.read(client, PR, true)).canPushToHead, (await service.read(client, PR, true)).pushBlockedReason],
    [false, 'This PR is merged.']
  );
});

void test('Commit writes only what the confirmation showed: an edited suggestion commits nothing', async () => {
  const f = fixture();
  const shown = await f.raw.preview(f.client, { prUrl: PR, picks: write().picks });
  assert.match(shown.digest, /^[a-f\d]{64}$/);
  // The reviewer edits the suggestion while the confirmation is open; the head stays where it was.
  const node = f.threads[0].comments.nodes[0] as { body: string };
  node.body = 'Tighter:\n\n```suggestion\nsomething else\n```';
  await assert.rejects(f.raw.commit(f.client, write({ digest: shown.digest })), { message: SUGGESTION_CHANGED });
  assert.equal(f.mutations.length, 0);
  // Unchanged, the same digest commits.
  const g = fixture();
  const again = await g.raw.preview(g.client, { prUrl: PR, picks: write().picks });
  await g.raw.commit(g.client, write({ digest: again.digest }));
  assert.equal(g.mutations.length, 1);
});

void test('only GitHub’s stale-head refusal reads as a moved head', async () => {
  const f = fixture({
    mutation: () => {
      throw new Error('Variable $input of type CreateCommitOnBranchInput! was provided invalid value for expectedHeadOid');
    },
  });
  await assert.rejects(f.service.commit(f.client, write()), (error: Error) => !error.message.includes(SUGGESTION_HEAD_MOVED));
  assert.deepEqual(f.committed, []);
});

void test('a comment past the first 100 of its thread says the thread is too long, not that it was deleted', async () => {
  const long = thread('T1', 'src/a.ts', {}, []);
  (long.comments as { pageInfo?: { hasNextPage: boolean } }).pageInfo = { hasNextPage: true };
  const f = fixture({ threads: [long] });
  await assert.rejects(f.service.commit(f.client, write()), /more than 100 comments/);
  const gone = fixture({ threads: [thread('T1', 'src/a.ts', {}, [])] });
  await assert.rejects(gone.service.commit(gone.client, write()), /was deleted/);
});

void test('a deleted thread is refused by name, from GitHub’s partial answer', async () => {
  const f = fixture();
  const graphql = f.client.graphql;
  f.client.graphql = async <T>(query: string, variables?: Record<string, unknown>): Promise<T> => {
    if (query.startsWith('mutation')) return graphql<T>(query, variables);
    // As Octokit's GraphqlResponseError carries it: the data GitHub sent, and its errors.
    throw Object.assign(new Error('Could not resolve to a node with the global id of \'T1\''), {
      data: { repository: { pullRequest: { url: PR, headRefOid: HEAD, headRefName: 'feature' } }, nodes: [null] },
      errors: [{ type: 'NOT_FOUND', path: ['nodes', 0] }],
    });
  };
  await assert.rejects(f.service.commit(f.client, write()), /thread of the suggestion was deleted or isn’t on this PR anymore/);
  assert.equal(f.mutations.length, 0);
  // Any other failure is GitHub's own.
  f.client.graphql = async () => {
    throw Object.assign(new Error('Something went wrong'), { errors: [{ type: 'INTERNAL' }] });
  };
  await assert.rejects(f.service.commit(f.client, write()), /Something went wrong/);
});

// ── Quick edits (#405, phase 6) ──
const edit = (path: string, base: string, text: string, overrides: Partial<StagedEdit> = {}): StagedEdit => ({
  path,
  headSha: HEAD,
  base,
  text,
  savedAt: 1,
  ...overrides,
});
const editWrite = (overrides: Partial<SuggestionCommitWrite> = {}) => write({ picks: [], edits: ['a.ts', 'b.ts', 'c.ts'], message: 'Update 3 files', ...overrides });

void test('a quick edit across three files commits as one commit after a confirmation that lists the three diffs', async () => {
  const files = { 'a.ts': 'one\ntwo\n', 'b.ts': 'alpha\nbeta\n', 'c.ts': 'x\n' };
  const f = fixture({
    files,
    threads: [],
    edits: [edit('a.ts', files['a.ts'], 'one\n2\n'), edit('b.ts', files['b.ts'], 'alpha\nbeta\ngamma\n'), edit('c.ts', files['c.ts'], 'y\n')],
  });
  const preview = await f.service.preview(f.client, { prUrl: PR, picks: [], edits: ['a.ts', 'b.ts', 'c.ts'] });
  assert.deepEqual(preview.files.map((file) => file.path), ['a.ts', 'b.ts', 'c.ts']);
  assert.deepEqual(
    preview.files.map((file) => file.edit?.hunks.flatMap((h) => h.rows.map((r) => `${r.kind}:${r.text}`))),
    [['context:one', 'removed:two', 'added:2'], ['context:alpha', 'context:beta', 'added:gamma'], ['removed:x', 'added:y']]
  );
  assert.equal(preview.message, 'Update 3 files');
  assert.equal(f.mutations.length, 0, 'The preview writes nothing');
  const result = await f.service.commit(f.client, editWrite());
  assert.equal(f.mutations.length, 1, 'One commit');
  assert.equal(f.mutations[0].expectedHeadOid, HEAD);
  assert.deepEqual([0, 1, 2].map((i) => decoded(f.mutations[0], i)), ['one\n2\n', 'alpha\nbeta\ngamma\n', 'y\n']);
  assert.deepEqual(result.edits, ['a.ts', 'b.ts', 'c.ts']);
  assert.deepEqual(f.store.list('author', PR), [], 'Committed edits leave the store');
});

void test('suggestions and quick edits go into the same commit, and its digest covers the edits', async () => {
  const f = fixture({ edits: [edit('b.ts', 'b\n', 'B\n')], files: { 'src/a.ts': 'first\nsecond\nthird\nfourth\n', 'b.ts': 'b\n' } });
  const req = { prUrl: PR, picks: write().picks, edits: ['b.ts'] };
  const preview = await f.service.preview(f.client, req);
  assert.deepEqual(preview.files.map((file) => [file.path, file.suggestions.length, !!file.edit]), [['src/a.ts', 1, false], ['b.ts', 0, true]]);
  assert.match(preview.message, /^Apply suggestions from code review\n\nCo-authored-by: reviewer/);
  // The edit is saved again after the confirmation opened: the digest no longer matches, and nothing commits.
  f.store.save('author', PR, edit('b.ts', 'b\n', 'BB\n', { savedAt: 2 }));
  await assert.rejects(f.raw.commit(f.client, { ...req, headSha: HEAD, message: 'm', digest: preview.digest }), { message: EDIT_CHANGED });
  assert.equal(f.mutations.length, 0);
  const again = await f.service.preview(f.client, req);
  await f.raw.commit(f.client, { ...req, headSha: HEAD, message: 'm', digest: again.digest });
  assert.equal(f.mutations.length, 1);
  assert.deepEqual([decoded(f.mutations[0], 0), decoded(f.mutations[0], 1)], ['first\nsecond and third\nfourth\n', 'BB\n']);
  assert.deepEqual(f.resolved, ['T1']);
  // An edit and a suggestion on the same file are refused: the suggestion's lines may have moved in the edit.
  const same = fixture({ edits: [edit('src/a.ts', 'first\nsecond\nthird\nfourth\n', 'zero\nfirst\nsecond\nthird\nfourth\n')] });
  await assert.rejects(same.service.preview(same.client, { prUrl: PR, picks: write().picks, edits: ['src/a.ts'] }), /a staged edit and a suggestion/);
});

void test('never an edit made against a head you have not seen', async () => {
  const base = 'one\ntwo\n';
  // The head moved and the file changed in it: the edit is stale, and nothing is committed.
  const changed = fixture({ files: { 'a.ts': 'one\nTWO\n' }, threads: [], edits: [edit('a.ts', base, 'one\n2\n')], state: { headSha: NEW }, head: NEW });
  await assert.rejects(
    changed.service.commit(changed.client, write({ picks: [], edits: ['a.ts'], headSha: NEW, digest: 'd'.repeat(64) })),
    { message: `a.ts: ${STAGED_EDIT_STALE}` }
  );
  assert.equal(changed.mutations.length, 0);
  assert.equal(changed.store.list('author', PR)[0].stale, true, 'Its text is kept, marked stale');
  assert.equal(changed.store.list('author', PR)[0].text, 'one\n2\n');
  // The head moved but the file is the same: the edit moves to the new head and commits there.
  const same = fixture({ files: { 'a.ts': base }, threads: [], edits: [edit('a.ts', base, 'one\n2\n')], state: { headSha: NEW }, head: NEW });
  await same.service.commit(same.client, write({ picks: [], edits: ['a.ts'], headSha: NEW }));
  assert.equal(same.mutations[0].expectedHeadOid, NEW);
  // An edit that isn't staged (discarded, or another account's) is refused by name.
  const gone = fixture({ threads: [] });
  await assert.rejects(gone.service.preview(gone.client, { prUrl: PR, picks: [], edits: ['a.ts'] }), /isn’t staged anymore/);
  // The confirmed head is the edit's: an older confirmation commits nothing.
  const older = fixture({ files: { 'a.ts': base }, threads: [], edits: [edit('a.ts', base, 'one\n2\n')] });
  await assert.rejects(older.service.commit(older.client, write({ picks: [], edits: ['a.ts'], headSha: NEW })), { message: SUGGESTION_HEAD_MOVED });
  assert.equal(older.mutations.length, 0);
});

void test('an edit that only removes the final newline commits with the change named in the confirmation', async () => {
  const f = fixture({ files: { 'a.ts': 'a\nb\n' }, threads: [], edits: [edit('a.ts', 'a\nb\n', 'a\nb')] });
  const preview = await f.service.preview(f.client, { prUrl: PR, picks: [], edits: ['a.ts'] });
  assert.deepEqual(preview.files[0].edit?.notes, ['Removes the final newline.']);
  await f.service.commit(f.client, write({ picks: [], edits: ['a.ts'] }));
  assert.equal(decoded(f.mutations[0]), 'a\nb');
});

void test('quick edits keep the limits: workflow files need the permission, and generated files are refused', async () => {
  const path = '.github/workflows/ci.yml';
  const f = fixture({ files: { [path]: 'on: push\n' }, threads: [], edits: [edit(path, 'on: push\n', 'on: pull_request\n')], scopes: ['repo'] });
  const preview = await f.service.preview(f.client, { prUrl: PR, picks: [], edits: [path] });
  assert.equal(preview.needsWorkflow, true);
  await assert.rejects(f.service.commit(f.client, write({ picks: [], edits: [path] })), { message: WORKFLOW_WRITE_MESSAGE });
  const generated = '// Code generated by protoc. DO NOT EDIT.\nx\n';
  const g = fixture({ files: { 'gen.go': generated }, threads: [], edits: [edit('gen.go', generated, `${generated}y\n`)] });
  await assert.rejects(g.service.preview(g.client, { prUrl: PR, picks: [], edits: ['gen.go'] }), /generated file/);
});

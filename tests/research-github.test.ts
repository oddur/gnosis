import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Octokit } from '@octokit/rest';
import { ResearchToolError } from '../lib/research-tools';
import type { ResearchRunSpec } from '../lib/research-tools-types';
import { createResearchGitHub, referencedRepos } from '../src/research-github';

/** Research's GitHub reads against a fake client: the discussion's shape, and which repositories gh_issue and gh_file may read. */
const spec: ResearchRunSpec = {
  repo: 'acme/shop',
  headRepo: 'forker/shop',
  number: 7,
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  touchedPaths: ['src/a.ts'],
};

const thread = (
  diffSide: 'LEFT' | 'RIGHT',
  line: number | null,
  startLine: number | null,
  originalLine: number,
  originalCommit: string
) => ({
  isResolved: false,
  isOutdated: line === null,
  path: 'src/a.ts',
  diffSide,
  line,
  startLine,
  originalLine,
  originalStartLine: null,
  comments: { nodes: [{ ...comment('Why?'), originalCommit: { oid: originalCommit } }] },
});

const comment = (body: string, createdAt: string | null = '2026-01-02T00:00:00Z') => ({
  author: { login: 'dev' },
  body,
  createdAt,
  url: 'https://github.com/acme/shop/pull/7#c',
});

function fakeClient(isPrivate = true) {
  const reads: string[] = [];
  const pullRequest = {
    headRefOid: spec.headSha,
    title: 'Fix totals',
    url: 'https://github.com/acme/shop/pull/7',
    body: 'Ports the fix from https://github.com/partner/lib/blob/main/a.ts.',
    author: { login: 'dev' },
    comments: { totalCount: 1, nodes: [comment('See other/tools#12 for context.', '2026-01-03T00:00:00Z')] },
    reviews: {
      totalCount: 3,
      nodes: [
        { ...comment('Looks good', '2026-01-01T00:00:00Z'), state: 'APPROVED' },
        // A draft review: no submission time, and its text names a private repository.
        { ...comment('Read secret/vault please', null), state: 'PENDING' },
        { ...comment('Odd', null), state: 'COMMENTED' },
      ],
    },
    reviewThreads: {
      totalCount: 4,
      nodes: [
        // On the new side: the head's current line.
        thread('RIGHT', 12, 10, 4, 'c'.repeat(40)),
        // On the old side: the base.
        thread('LEFT', 7, null, 7, spec.baseSha),
        // Outdated, written on the base: its original line there.
        thread('RIGHT', null, null, 3, spec.baseSha),
        // Outdated, written on a commit that is neither: no location.
        thread('RIGHT', null, null, 3, 'd'.repeat(40)),
      ],
    },
    closingIssuesReferences: {
      nodes: [{ number: 3, body: 'Also affects linked/one.', repository: { nameWithOwner: 'acme-issues/tracker' } }],
    },
  };
  const client = {
    graphql: () => Promise.resolve({ repository: { isPrivate, pullRequest } }),
    rest: {
      issues: {
        get: ({ owner, repo }: { owner: string; repo: string }) => {
          reads.push(`${owner}/${repo}`);
          return Promise.resolve({
            data: { html_url: 'u', title: 't', state: 'open', user: { login: 'x' }, body: 'b', comments: 0 },
          });
        },
        listComments: () => Promise.resolve({ data: [] }),
      },
      repos: {
        getCommit: ({ owner, repo }: { owner: string; repo: string }) => {
          reads.push(`${owner}/${repo}`);
          return Promise.resolve({ data: { sha: 'c'.repeat(40) } });
        },
        getContent: () =>
          Promise.resolve({
            data: { type: 'file', size: 6, content: Buffer.from('hello\n').toString('base64') },
          }),
      },
    },
  };
  return { client: client as unknown as Octokit, reads, pullRequest };
}

const at = (rev: string, startLine: number, endLine: number) => ({
  repo: 'acme/shop',
  path: 'src/a.ts',
  rev,
  startLine,
  endLine,
});

void test('the discussion leaves out pending reviews and places each thread at the base or head it belongs to', async () => {
  const { client } = fakeClient();
  const discussion = await createResearchGitHub({ client: () => client, spec }).gh_pr_discussion();
  assert.deepEqual(
    discussion.comments.map((value) => value.body),
    ['Looks good', 'See other/tools#12 for context.']
  );
  assert.deepEqual(
    discussion.reviewThreads.map((value) => value.location),
    [at(spec.headSha, 10, 12), at(spec.baseSha, 7, 7), at(spec.baseSha, 3, 3), undefined]
  );
  assert.deepEqual(discussion.linkedIssues, [3]);
});

void test('a thread on the new side is placed at the head only when GitHub’s head is this run’s head', async () => {
  const { client, pullRequest } = fakeClient();
  pullRequest.headRefOid = 'e'.repeat(40);
  const discussion = await createResearchGitHub({ client: () => client, spec }).gh_pr_discussion();
  // Its original commit is neither the base nor the head, so it has no location.
  assert.equal(discussion.reviewThreads[0].location, undefined);
  assert.deepEqual(discussion.reviewThreads[1].location, at(spec.baseSha, 7, 7));
});

void test('on a private repository, gh_issue and gh_file read the PR’s repositories, its owner’s, and ones its discussion names', async () => {
  const { client, reads } = fakeClient();
  const github = createResearchGitHub({ client: () => client, spec });
  const allowed = [
    'acme/shop', // the base repository
    'forker/shop', // the head repository
    'acme/billing', // the same owner
    'partner/lib', // a link in the PR body
    'other/tools', // a reference in a comment
    'acme-issues/tracker', // a linked issue's repository
    'linked/one', // named in a linked issue
  ];
  for (const repo of allowed) {
    await github.gh_issue({ number: 1, repo });
    await github.gh_file({ repo, path: 'a.ts', ref: repo === 'acme/shop' ? 'head' : 'main' });
  }
  assert.equal(reads.length, allowed.length * 2 - 1, 'the PR’s own repository is pinned, so no commit lookup');
  for (const repo of ['secret/vault', 'someone/private', 'acmex/shop']) {
    reads.length = 0;
    const refused = (error: unknown) =>
      error instanceof ResearchToolError && /Research reads only those/.test(error.message);
    await assert.rejects(github.gh_issue({ number: 1, repo }), refused, repo);
    await assert.rejects(github.gh_file({ repo, path: 'a.ts', ref: 'main' }), refused, repo);
    assert.deepEqual(reads, [], `nothing read from ${repo}`);
  }
});

void test('on a public repository, gh_issue and gh_file read only the PR’s own repositories', async () => {
  const { client, reads } = fakeClient(false);
  const github = createResearchGitHub({ client: () => client, spec });
  await github.gh_issue({ number: 1 });
  await github.gh_file({ repo: 'forker/shop', path: 'a.ts', ref: 'main' });
  assert.deepEqual(reads, ['acme/shop', 'forker/shop']);
  // Anyone can write a public PR's text, and the same owner may have private repositories.
  for (const repo of ['acme/billing', 'partner/lib', 'other/tools', 'acme-issues/tracker']) {
    const refused = (error: unknown) =>
      error instanceof ResearchToolError &&
      /Research on a public repository reads only the PR's own repositories/.test(error.message);
    await assert.rejects(github.gh_issue({ number: 1, repo }), refused, repo);
    await assert.rejects(github.gh_file({ repo, path: 'a.ts', ref: 'main' }), refused, repo);
  }
  assert.equal(reads.length, 2);
});

void test('repository references: links and owner/name, not paths', () => {
  assert.deepEqual(referencedRepos('See https://github.com/Partner/Lib.git and other/tools#12, also (x/y).'), [
    'partner/lib',
    'other/tools',
    'x/y',
  ]);
  assert.deepEqual(referencedRepos('Edit src/lib/a.ts and ./x/y'), []);
  assert.deepEqual(referencedRepos('Moved to https://github.com/acme/lib. Also https://github.com/acme/kit.git.'), [
    'acme/lib',
    'acme/kit',
  ]);
});

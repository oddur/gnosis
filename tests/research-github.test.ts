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

const comment = (body: string, createdAt: string | null = '2026-01-02T00:00:00Z') => ({
  author: { login: 'dev' },
  body,
  createdAt,
  url: 'https://github.com/acme/shop/pull/7#c',
});

function fakeClient() {
  const reads: string[] = [];
  const pullRequest = {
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
      totalCount: 2,
      nodes: [
        {
          isResolved: false,
          isOutdated: false,
          path: 'src/a.ts',
          line: 12,
          startLine: 10,
          comments: { nodes: [comment('Why?')] },
        },
        {
          isResolved: true,
          isOutdated: true,
          path: 'src/a.ts',
          line: null,
          startLine: null,
          comments: { nodes: [comment('Old')] },
        },
      ],
    },
    closingIssuesReferences: {
      nodes: [{ number: 3, body: 'Also affects linked/one.', repository: { nameWithOwner: 'acme-issues/tracker' } }],
    },
  };
  const client = {
    graphql: () => Promise.resolve({ repository: { pullRequest } }),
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
  return { client: client as unknown as Octokit, reads };
}

void test('the discussion leaves out pending reviews and gives a thread its head line, or none when outdated', async () => {
  const { client } = fakeClient();
  const discussion = await createResearchGitHub({ client: () => client, spec }).gh_pr_discussion();
  assert.deepEqual(
    discussion.comments.map((value) => value.body),
    ['Looks good', 'See other/tools#12 for context.']
  );
  assert.deepEqual(discussion.reviewThreads[0].location, {
    repo: 'acme/shop',
    path: 'src/a.ts',
    rev: spec.headSha,
    startLine: 10,
    endLine: 12,
  });
  assert.equal(discussion.reviewThreads[1].location, undefined);
  assert.deepEqual(discussion.linkedIssues, [3]);
});

void test('gh_issue and gh_file read only the PR’s repositories, its owner’s, and ones its discussion names', async () => {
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

void test('repository references: links and owner/name, not paths', () => {
  assert.deepEqual(referencedRepos('See https://github.com/Partner/Lib.git and other/tools#12, also (x/y).'), [
    'partner/lib',
    'other/tools',
    'x/y',
  ]);
  assert.deepEqual(referencedRepos('Edit src/lib/a.ts and ./x/y'), []);
});

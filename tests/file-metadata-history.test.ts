import test from 'node:test';
import assert from 'node:assert/strict';
import type { Octokit } from '@octokit/rest';
import { getFileMetadata } from '../lib/github';
import { GitHubBackoffError } from '../lib/github-client';
import type { ChangedFile } from '../lib/types';

/**
 * A synthetic commit graph served through the REST reads `getFileMetadata` used before (`pulls.listCommits`,
 * `repos.getCommit`, `repos.listCommits({ path })`) and through GraphQL `history(path:)`.
 *
 * `touched` is what a path-limited `git log` sees: every path the commit's diff to its first parent changes, both names
 * of a rename included. `files` is the REST file list: a rename under its new name only, and at most 300 entries, the
 * first page of `repos.getCommit`.
 */
interface FakeCommit {
  sha: string;
  parents: string[];
  date: string;
  touched: string[];
  files?: string[];
}

function fakeHistory(commits: FakeCommit[], prCommits: string[]) {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const counts = { graphql: 0, pullsListCommits: 0, getCommit: 0, listCommitsPath: 0 };
  // First-parent walk: the graphs here are linear except for the merge test, where history serves only the dates.
  const walk = (sha: string, path: string) => {
    const out: FakeCommit[] = [];
    for (let c = bySha.get(sha); c; c = bySha.get(c.parents[0])) if (c.touched.includes(path)) out.push(c);
    return out;
  };
  const listed = prCommits
    .slice(0, 30)
    .map((sha) => ({ sha, parents: (bySha.get(sha)?.parents ?? []).map((p) => ({ sha: p })) }));
  const octokit = {
    graphql: (query: string) => {
      counts.graphql++;
      const at = JSON.parse(/at: object\(expression:("(?:[^"\\]|\\.)*")\)/.exec(query)?.[1] ?? '""') as string;
      const commit = bySha.get(at);
      const fields: Record<string, unknown> = {};
      for (const [, alias, path, first] of query.matchAll(/(h\d+): history\(path:("(?:[^"\\]|\\.)*"), first:(\d+)\)/g))
        fields[alias] = {
          nodes: walk(at, JSON.parse(path) as string)
            .slice(0, Number(first))
            .map((c) => ({ oid: c.sha, committedDate: c.date })),
        };
      return Promise.resolve({ rateLimit: { cost: 1 }, repository: { at: commit ? fields : null } });
    },
    pulls: {
      listCommits: ({ per_page }: { per_page: number }) => {
        counts.pullsListCommits++;
        return Promise.resolve({ data: listed.slice(0, per_page) });
      },
    },
    repos: {
      getCommit: ({ ref }: { ref: string }) => {
        counts.getCommit++;
        const c = bySha.get(ref);
        return Promise.resolve({
          data: { files: (c?.files ?? c?.touched ?? []).slice(0, 300).map((filename) => ({ filename })) },
        });
      },
      listCommits: ({ path, sha, per_page }: { path: string; sha: string; per_page: number }) => {
        counts.listCommitsPath++;
        if (!bySha.has(sha)) return Promise.reject(Object.assign(new Error('No commit found'), { status: 422 }));
        return Promise.resolve({
          data: walk(sha, path)
            .slice(0, per_page)
            .map((c) => ({ sha: c.sha, commit: { committer: { date: c.date } } })),
        });
      },
    },
  };
  return { octokit: octokit as unknown as Octokit, counts };
}

/** `fake` with GraphQL failing outright, so every read takes the REST path `getFileMetadata` used before. */
const restOnly = (octokit: Octokit) =>
  Object.assign(Object.create(octokit) as Octokit, {
    graphql: () => Promise.reject(Object.assign(new Error('Bad gateway'), { status: 502 })),
  });

const date = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 3_600_000).toISOString().replace('.000Z', 'Z');
const file = (
  filename: string,
  status: ChangedFile['status'] = 'modified',
  previous_filename?: string
): ChangedFile => ({
  filename,
  status,
  additions: 1,
  deletions: 1,
  ...(previous_filename ? { previous_filename } : {}),
});

/**
 * A base branch of 40 commits, then `prCount` PR commits in one chain. Base commit `b{i}` touches `f{j}` when
 * `(i + j) % 7 === 0`; PR commit `p{i}` touches the files `touch(i)` names.
 */
function linearRepo(prCount: number, touch: (i: number) => string[], baseFiles = 200) {
  const commits: FakeCommit[] = [];
  for (let i = 0; i < 40; i++)
    commits.push({
      sha: `b${i}`,
      parents: i ? [`b${i - 1}`] : [],
      date: date(i),
      touched: Array.from({ length: baseFiles }, (_, j) => `f${j}`).filter((_, j) => (i + j) % 7 === 0),
    });
  const pr: string[] = [];
  for (let i = 0; i < prCount; i++) {
    pr.push(`p${i}`);
    commits.push({ sha: `p${i}`, parents: [i ? `p${i - 1}` : 'b39'], date: date(100 + i), touched: touch(i) });
  }
  return { commits, pr };
}

/** The issue's example: 30 commits and 200 files (190 modified, 5 renamed, 5 added). */
function examplePr() {
  const touch = (i: number) => [
    ...Array.from({ length: 200 }, (_, j) => `f${j}`).filter((_, j) => j % 30 === i || (j % 3 === 0 && i % 4 === 0)),
    ...(i === 7 ? Array.from({ length: 5 }, (_, k) => `new${k}`) : []),
  ];
  const { commits, pr } = linearRepo(30, touch);
  const changed = [
    ...Array.from({ length: 190 }, (_, j) => file(`f${j}`)),
    ...Array.from({ length: 5 }, (_, k) => file(`moved${k}`, 'renamed', `f${190 + k}`)),
    ...Array.from({ length: 5 }, (_, k) => file(`new${k}`, 'added')),
  ];
  return { commits, pr, changed };
}

void test('age and churn from history match the REST reads, in 1 REST call and 8 queries instead of 226 calls', async () => {
  const { commits, pr, changed } = examplePr();
  const old = fakeHistory(commits, pr);
  const expected = await getFileMetadata(restOnly(old.octokit), 'o', 'r', 1, 'b39', changed);
  // Before: the PR's commit list, one file list per commit, one dated listing per file that is not added.
  assert.deepEqual(old.counts, { graphql: 0, pullsListCommits: 1, getCommit: 30, listCommitsPath: 195 });

  const batched = fakeHistory(commits, pr);
  const actual = await getFileMetadata(batched.octokit, 'o', 'r', 1, 'b39', changed);
  assert.deepEqual(actual, expected);
  // After: the commit list, then ⌈195/50⌉ = 4 queries for the dates and ⌈200/50⌉ = 4 for churn.
  assert.deepEqual(batched.counts, { graphql: 8, pullsListCommits: 1, getCommit: 0, listCommitsPath: 0 });
  // The fixture exercises churn above 1, files no PR commit touches (1), and dates from the base and none at all.
  assert.ok(actual.some((m) => (m.prCommitCount ?? 0) > 5));
  assert.ok(actual.some((m) => m.status === 'renamed' && m.lastModified === null));
  assert.ok(actual.some((m) => m.lastModified !== null));
  assert.equal(actual.find((m) => m.filename === 'new0')?.prCommitCount, 1);
});

void test('a PR over 30 commits counts its first 30, as the commit file lists do', async () => {
  // Every PR commit touches f0 and f1; f2 only from the 20th on.
  const { commits, pr } = linearRepo(45, (i) => ['f0', 'f1', ...(i >= 20 ? ['f2'] : [])], 3);
  const changed = [file('f0'), file('f1'), file('f2')];
  const expected = await getFileMetadata(restOnly(fakeHistory(commits, pr).octokit), 'o', 'r', 1, 'b39', changed);
  assert.deepEqual(
    expected.map((m) => m.prCommitCount),
    [30, 30, 10]
  );
  const batched = fakeHistory(commits, pr);
  assert.deepEqual(await getFileMetadata(batched.octokit, 'o', 'r', 1, 'b39', changed), expected);

  // Why history starts at the 30th commit, not the head: from p44, the newest 30 commits touching f0 are p15–p44, and
  // only 15 of them are among the first 30 the PR lists.
  const first30 = new Set(pr.slice(0, 30));
  const fromHead = commits
    .filter((c) => c.sha.startsWith('p') && c.touched.includes('f0'))
    .reverse()
    .slice(0, 30);
  assert.equal(fromHead.filter((c) => first30.has(c.sha)).length, 15);
});

void test('a PR with a merge commit reads churn from the commit file lists', async () => {
  // p0 – p1 – m (merging side commit s0 into the branch) – p3.
  const commits: FakeCommit[] = [
    { sha: 'b0', parents: [], date: date(0), touched: ['a', 'b', 'c'] },
    { sha: 'p0', parents: ['b0'], date: date(1), touched: ['a'] },
    { sha: 'p1', parents: ['p0'], date: date(2), touched: ['a', 'b'] },
    { sha: 's0', parents: ['b0'], date: date(3), touched: ['c'] },
    { sha: 'm', parents: ['p1', 's0'], date: date(4), touched: ['c'] },
    { sha: 'p3', parents: ['m'], date: date(5), touched: ['a'] },
  ];
  const pr = ['p0', 'p1', 's0', 'm', 'p3'];
  const changed = [file('a'), file('b'), file('c')];
  const expected = await getFileMetadata(restOnly(fakeHistory(commits, pr).octokit), 'o', 'r', 1, 'b0', changed);
  const batched = fakeHistory(commits, pr);
  assert.deepEqual(await getFileMetadata(batched.octokit, 'o', 'r', 1, 'b0', changed), expected);
  // History simplification can hide one side of a merge, so a merge keeps the exact file lists; dates still batch.
  assert.deepEqual(batched.counts, { graphql: 1, pullsListCommits: 1, getCommit: 5, listCommitsPath: 0 });
});

void test('known differences: a rename away from a path, and commits over 300 files', async () => {
  // p0 renames f0 to f1, then p1 adds a new f0. The REST file list names the rename under f1 only; a path-limited
  // history of f0 includes p0, as f0 left there. A commit that touches 350 files lists only 300 through REST.
  const wide = Array.from({ length: 350 }, (_, j) => `w${j}`);
  const commits: FakeCommit[] = [
    { sha: 'b0', parents: [], date: date(0), touched: ['f0', ...wide] },
    { sha: 'p0', parents: ['b0'], date: date(1), touched: ['f0', 'f1'], files: ['f1'] },
    { sha: 'p1', parents: ['p0'], date: date(2), touched: ['f0'] },
    { sha: 'p2', parents: ['p1'], date: date(3), touched: wide },
    { sha: 'p3', parents: ['p2'], date: date(4), touched: ['w349'] },
  ];
  const changed = [file('f0'), file('f1', 'added'), file('w349')];
  const pr = ['p0', 'p1', 'p2', 'p3'];
  const old = await getFileMetadata(restOnly(fakeHistory(commits, pr).octokit), 'o', 'r', 1, 'b0', changed);
  const now = await getFileMetadata(fakeHistory(commits, pr).octokit, 'o', 'r', 1, 'b0', changed);
  assert.deepEqual(
    old.map((m) => m.prCommitCount),
    [1, 1, 1]
  );
  assert.deepEqual(
    now.map((m) => m.prCommitCount),
    [2, 1, 2]
  );
  assert.deepEqual(
    now.map((m) => m.lastModified),
    old.map((m) => m.lastModified)
  );
});

void test('a failed history alias reads that date through REST, and failed churn reads the commit file lists', async () => {
  const { commits, pr, changed } = examplePr();
  const expected = await getFileMetadata(restOnly(fakeHistory(commits, pr).octokit), 'o', 'r', 1, 'b39', changed);
  const repo = fakeHistory(commits, pr);
  const octokit = Object.assign(Object.create(repo.octokit) as Octokit, {
    graphql: async (query: string, variables: unknown) => {
      const data = await repo.octokit.graphql<{ repository: { at: Record<string, unknown> } }>(
        query,
        variables as never
      );
      // The first query of each kind loses its alias h3.
      if (!query.includes('"f3"')) return data;
      data.repository.at.h3 = null;
      throw Object.assign(new Error('partial'), {
        data,
        errors: [{ message: 'Timeout', path: ['repository', 'at', 'h3'] }],
      });
    },
  });
  assert.deepEqual(await getFileMetadata(octokit, 'o', 'r', 1, 'b39', changed), expected);
  assert.deepEqual(repo.counts, { graphql: 8, pullsListCommits: 1, getCommit: 30, listCommitsPath: 1 });
});

void test('a GraphQL rate limit leaves dates and churn unknown without turning into REST reads', async () => {
  const { commits, pr, changed } = examplePr();
  const repo = fakeHistory(commits, pr);
  const octokit = Object.assign(Object.create(repo.octokit) as Octokit, {
    graphql: () => Promise.reject(new GitHubBackoffError(Date.now() + 60_000)),
  });
  const metadata = await getFileMetadata(octokit, 'o', 'r', 1, 'b39', changed);
  assert.ok(metadata.every((m) => m.lastModified === null && m.prCommitCount === 1));
  assert.deepEqual(repo.counts, { graphql: 0, pullsListCommits: 1, getCommit: 0, listCommitsPath: 0 });
});

void test('an absent base commit reads as no dates, as the REST 422 did', async () => {
  const { commits, pr } = linearRepo(2, () => ['f0']);
  const changed = [file('f0'), file('f1')];
  const expected = await getFileMetadata(restOnly(fakeHistory(commits, pr).octokit), 'o', 'r', 1, 'gone', changed);
  const batched = fakeHistory(commits, pr);
  assert.deepEqual(await getFileMetadata(batched.octokit, 'o', 'r', 1, 'gone', changed), expected);
  assert.equal(batched.counts.listCommitsPath, 0);
});

void test('an aborted read rejects and passes the signal to every query', async () => {
  const { commits, pr, changed } = examplePr();
  const repo = fakeHistory(commits, pr);
  const controller = new AbortController();
  const signals: unknown[] = [];
  const octokit = Object.assign(Object.create(repo.octokit) as Octokit, {
    graphql: (query: string, variables: { request?: { signal?: AbortSignal } }) => {
      signals.push(variables.request?.signal);
      controller.abort();
      return Promise.reject(new Error('GitHub request was aborted'));
    },
  });
  await assert.rejects(getFileMetadata(octokit, 'o', 'r', 1, 'b39', changed, controller.signal));
  assert.ok(signals.length && signals.every((s) => s === controller.signal));
  assert.equal(repo.counts.listCommitsPath, 0, 'no REST fallback after the abort');
});

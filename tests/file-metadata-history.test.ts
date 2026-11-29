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
  /** Paths this commit deletes. GitHub's history of a path missing from the starting tree may read empty; so does this one. */
  deletes?: string[];
}

function fakeHistory(commits: FakeCommit[], prCommits: string[]) {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const counts = { graphql: 0, pullsListCommits: 0, getCommit: 0, listCommitsPath: 0 };
  const queries: string[] = [];
  // First-parent walk: the graphs here are linear except for the merge test, where history serves only the dates.
  const walk = (sha: string, path: string) => {
    const out: FakeCommit[] = [];
    for (let c = bySha.get(sha); c; c = bySha.get(c.parents[0])) if (c.touched.includes(path)) out.push(c);
    return out;
  };
  const listed = prCommits.slice(0, 30).map((sha) => ({
    sha,
    parents: (bySha.get(sha)?.parents ?? []).map((p) => ({ sha: p })),
    commit: { committer: { date: bySha.get(sha)?.date } },
  }));
  const octokit = {
    graphql: (query: string) => {
      counts.graphql++;
      queries.push(query);
      const at = JSON.parse(/at: object\(expression:("(?:[^"\\]|\\.)*")\)/.exec(query)?.[1] ?? '""') as string;
      const commit = bySha.get(at);
      const fields: Record<string, unknown> = {};
      for (const [, alias, quoted, first, sinceArg] of query.matchAll(
        /(h\d+): history\(path:("(?:[^"\\]|\\.)*"), first:(\d+)(?:, since:("[^"]*"))?\)/g
      )) {
        const path = JSON.parse(quoted) as string;
        // `since` ends the walk at the first older commit.
        const since = sinceArg ? Date.parse(JSON.parse(sinceArg) as string) : -Infinity;
        const history = walk(at, path).filter((c) => Date.parse(c.date) >= since);
        fields[alias] = {
          nodes: history.some((c) => c.deletes?.includes(path))
            ? []
            : history.slice(0, Number(first)).map((c) => ({ oid: c.sha, committedDate: c.date })),
        };
      }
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
  return { octokit: octokit as unknown as Octokit, counts, queries };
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

void test('age and churn from history match the REST reads, in 1 REST call and 20 queries instead of 226 calls', async () => {
  const { commits, pr, changed } = examplePr();
  const old = fakeHistory(commits, pr);
  const expected = await getFileMetadata(restOnly(old.octokit), 'o', 'r', 1, 'b39', changed);
  // Before: the PR's commit list, one file list per commit, one dated listing per file that is not added.
  assert.deepEqual(old.counts, { graphql: 0, pullsListCommits: 1, getCommit: 30, listCommitsPath: 195 });

  const batched = fakeHistory(commits, pr);
  const actual = await getFileMetadata(batched.octokit, 'o', 'r', 1, 'b39', changed);
  assert.deepEqual(actual, expected);
  // After: the commit list, then ⌈195/20⌉ = 10 queries for the dates and ⌈200/20⌉ = 10 for churn.
  assert.deepEqual(batched.counts, { graphql: 20, pullsListCommits: 1, getCommit: 0, listCommitsPath: 0 });
  // Churn walks stop a day before the oldest PR commit, so base commits (all older) are never walked.
  const churnQueries = batched.queries.filter((q) => q.includes('first:30'));
  assert.equal(churnQueries.length, 10);
  const since = JSON.stringify(new Date(Date.parse(date(100)) - 86_400_000).toISOString());
  assert.ok(churnQueries.every((q) => q.split('history(').length - 1 === q.split(`since:${since}`).length - 1));
  // Dates walk the base: renamed files by their old path, added files not at all.
  const dateQueries = batched.queries.filter((q) => q.includes('first:1)'));
  assert.ok(dateQueries.some((q) => q.includes('"f190"')));
  assert.ok(!dateQueries.some((q) => q.includes('"moved0"') || q.includes('"new0"')));
  // The fixture exercises churn above 1, files no PR commit touches (1), and dates from the base and none at all.
  assert.ok(actual.some((m) => (m.prCommitCount ?? 0) > 5));
  // moved0 was f190, which base commit b34 last touched.
  assert.equal(actual.find((m) => m.filename === 'moved0')?.lastModified, date(34));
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

/**
 * `repo` with the queries that `fail` picks answered as GitHub answers a failed history alias: `Commit.history` is
 * non-null, so the error nulls the whole commit object, with the error's path at the alias.
 */
function failing(repo: ReturnType<typeof fakeHistory>, fail: (query: string) => unknown) {
  return Object.assign(Object.create(repo.octokit) as Octokit, {
    graphql: async (query: string, variables: unknown) => {
      const data = await repo.octokit.graphql<{ repository: { at: unknown } }>(query, variables as never);
      const error = fail(query);
      if (!error) return data;
      if (error instanceof Error) throw error;
      data.repository.at = null;
      throw Object.assign(new Error('partial'), {
        data,
        errors: [{ message: 'Timeout', path: ['repository', 'at', 'h3'] }],
      });
    },
  });
}

void test('a failed history alias sends its whole query to REST for dates, and to the commit file lists for churn', async () => {
  const { commits, pr, changed } = examplePr();
  const expected = await getFileMetadata(restOnly(fakeHistory(commits, pr).octokit), 'o', 'r', 1, 'b39', changed);
  const repo = fakeHistory(commits, pr);
  // The first query of each kind (dates f0–f19, churn f0–f49) has an alias error, which nulls the commit.
  const octokit = failing(repo, (query) => query.includes('"f3"'));
  assert.deepEqual(await getFileMetadata(octokit, 'o', 'r', 1, 'b39', changed), expected);
  assert.deepEqual(repo.counts, { graphql: 20, pullsListCommits: 1, getCommit: 30, listCommitsPath: 20 });
});

void test('a GraphQL rate limit keeps the answers already read and reads the rest through REST', async () => {
  const { commits, pr, changed } = examplePr();
  const expected = await getFileMetadata(restOnly(fakeHistory(commits, pr).octokit), 'o', 'r', 1, 'b39', changed);
  const repo = fakeHistory(commits, pr);
  // The first query of each kind is rate-limited; the second, already running beside it, answers. No more are sent.
  const octokit = failing(repo, (query) => query.includes('"f3"') && new GitHubBackoffError(Date.now() + 60_000));
  // REST has its own budget: dates and churn the limited queries left come from REST, so everything matches.
  assert.deepEqual(await getFileMetadata(octokit, 'o', 'r', 1, 'b39', changed), expected);
  assert.deepEqual(repo.counts, { graphql: 4, pullsListCommits: 1, getCommit: 30, listCommitsPath: 175 });
});

void test('when the REST fallback is rate-limited too, the dates not yet read stay null', async () => {
  const { commits, pr, changed } = examplePr();
  const repo = fakeHistory(commits, pr);
  const limit = () => Promise.reject(new GitHubBackoffError(Date.now() + 60_000));
  const octokit = Object.assign(Object.create(repo.octokit) as Octokit, {
    graphql: limit,
    repos: {
      ...(repo.octokit.repos as object),
      listCommits: () => {
        repo.counts.listCommitsPath++;
        return limit();
      },
    },
  });
  const metadata = await getFileMetadata(octokit, 'o', 'r', 1, 'b39', changed);
  assert.ok(metadata.every((m) => m.lastModified === null));
  assert.ok(repo.counts.listCommitsPath <= 10, `reads stop after the first limit (${repo.counts.listCommitsPath})`);
});

void test('a query that fails for another reason after a rate limit answers failed, not limited', async () => {
  const { readPathHistories } = await import('../lib/github-graphql-batch');
  let call = 0;
  const client = {
    graphql: () =>
      Promise.reject(
        call++ === 0
          ? new GitHubBackoffError(Date.now() + 60_000)
          : Object.assign(new Error('Bad gateway'), { status: 502 })
      ),
  } as unknown as Octokit;
  const paths = Array.from({ length: 60 }, (_, i) => `p${i}`);
  const answers = await readPathHistories(client, 'o', 'r', 'sha', paths, { first: 1 });
  assert.equal(call, 2, 'the two queries running together; the third is never sent');
  assert.deepEqual(answers, [
    ...Array<string>(20).fill('limited'),
    ...Array<string>(20).fill('failed'),
    ...Array<string>(20).fill('limited'),
  ]);
});

void test('an abort while listing the commits rejects, even when every file is added', async () => {
  const { commits, pr } = linearRepo(2, () => ['f0']);
  const repo = fakeHistory(commits, pr);
  const controller = new AbortController();
  const octokit = Object.assign(Object.create(repo.octokit) as Octokit, {
    pulls: {
      listCommits: () => {
        controller.abort();
        return Promise.reject(new Error('GitHub request was aborted'));
      },
    },
  });
  await assert.rejects(getFileMetadata(octokit, 'o', 'r', 1, 'b39', [file('n.ts', 'added')], controller.signal));
});

void test('a file the PR deletes counts its churn from the commit file lists', async () => {
  // p0 and p1 edit d.ts, p2 deletes it.
  const commits: FakeCommit[] = [
    { sha: 'b0', parents: [], date: date(0), touched: ['d.ts', 'k.ts'] },
    { sha: 'p0', parents: ['b0'], date: date(1), touched: ['d.ts', 'k.ts'] },
    { sha: 'p1', parents: ['p0'], date: date(2), touched: ['d.ts'] },
    { sha: 'p2', parents: ['p1'], date: date(3), touched: ['d.ts'], deletes: ['d.ts'] },
  ];
  const pr = ['p0', 'p1', 'p2'];
  const changed = [file('d.ts', 'deleted'), file('k.ts')];
  const expected = await getFileMetadata(restOnly(fakeHistory(commits, pr).octokit), 'o', 'r', 1, 'b0', changed);
  const batched = fakeHistory(commits, pr);
  const actual = await getFileMetadata(batched.octokit, 'o', 'r', 1, 'b0', changed);
  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.map((m) => m.prCommitCount),
    [3, 1]
  );
  assert.deepEqual(batched.counts, { graphql: 2, pullsListCommits: 1, getCommit: 3, listCommitsPath: 0 });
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

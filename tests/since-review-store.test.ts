import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { parseInterdiffRequest } from '../src/since-review-service';

const A = 'A'.repeat(40);
const C = 'c'.repeat(40);
const URL = 'https://github.com/o/r/pull/1';

void test('a comparison request is lowercased, so one comparison has one cache key', () => {
  assert.deepEqual(parseInterdiffRequest({ url: URL, from: A, to: C.toUpperCase() }), { url: URL, from: A.toLowerCase(), to: C });
  assert.equal(parseInterdiffRequest({ url: URL, from: 'nope', to: C }), undefined);
});

void test('a failed comparison is tried again after a while or at once when forced; a missing API fails', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  let calls = 0;
  let answer: () => Promise<unknown> = () => Promise.reject(new Error('offline'));
  const globals = globalThis as unknown as { window?: unknown };
  globals.window = { electronAPI: { sinceReviewInterdiff: () => (calls++, answer()) } };
  const { loadInterdiff, interdiffState, retryFailed, INTERDIFF_RETRY_MS } = await import('../lib/since-review-store');
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const pair = { url: URL, from: 'a'.repeat(40), to: C };
  loadInterdiff(pair.url, pair.from, pair.to);
  await settled();
  assert.equal(interdiffState(pair.url, pair.from, pair.to)?.kind, 'failed');
  retryFailed([pair]);
  assert.equal(calls, 1, 'not again before the retry interval');
  mock.timers.tick(INTERDIFF_RETRY_MS);
  answer = () => Promise.resolve({ kind: 'files', ...pair, files: [] });
  retryFailed([pair]);
  await settled();
  assert.equal(calls, 2);
  assert.equal(interdiffState(pair.url, pair.from, pair.to)?.kind, 'files');
  // Forced, a failure is tried at once.
  const other = { ...pair, to: 'd'.repeat(40) };
  answer = () => Promise.reject(new Error('offline'));
  loadInterdiff(other.url, other.from, other.to);
  await settled();
  retryFailed([other], true);
  assert.equal(calls, 4);
  // No API: failed, never loading.
  globals.window = { electronAPI: {} };
  loadInterdiff(URL, 'e'.repeat(40), C);
  assert.equal(interdiffState(URL, 'e'.repeat(40), C)?.kind, 'failed');
  mock.timers.reset();
  delete globals.window;
});

void test('a 404 is cached as rewritten only when the baseline commit is gone and the head is there', async () => {
  const { createSinceReviewService } = await import('../src/since-review-service');
  const notFound = Object.assign(new Error('Not Found'), { status: 404 });
  const client = (exists: Record<string, boolean>) => {
    let compares = 0;
    return {
      compares: () => compares,
      repos: {
        compareCommits: () => {
          compares++;
          return Promise.reject(notFound);
        },
        getCommit: ({ ref }: { ref: string }) => (exists[ref] ? Promise.resolve({ data: {} }) : Promise.reject(notFound)),
      },
    };
  };
  const clones = { read: () => Promise.resolve(undefined) } as never;
  const request = { url: URL, from: 'a'.repeat(40), to: C };
  // The head is not there either (not pushed yet): the read fails and is tried again.
  const missingHead = client({});
  const service = createSinceReviewService(clones);
  await assert.rejects(service.read(missingHead as never, request));
  await assert.rejects(service.read(missingHead as never, request));
  assert.equal(missingHead.compares(), 2, 'not cached');
  // The baseline is gone and the head is there: a rewrite, cached.
  const gone = client({ [C]: true });
  assert.equal((await service.read(gone as never, request)).kind, 'rewritten');
  assert.equal((await service.read(gone as never, request)).kind, 'rewritten');
  assert.equal(gone.compares(), 1, 'cached');
});

void test('the PR files at the baseline are read once per baseline, and unreadable ones are null', async () => {
  const { createSinceReviewService } = await import('../src/since-review-service');
  let compares = 0;
  const ok = {
    repos: {
      compareCommits: (args: { base: string; head: string }) => {
        compares++;
        assert.equal(args.head, 'b'.repeat(40));
        return Promise.resolve({ data: { files: [{ filename: 'src/feature.ts' }, { filename: 'new.ts', previous_filename: 'old.ts' }], merge_base_commit: { sha: 'f'.repeat(40) } } });
      },
    },
  };
  const service = createSinceReviewService({ read: () => Promise.resolve(undefined) } as never);
  const request = { url: URL, baseSha: 'e'.repeat(40), baseline: 'b'.repeat(40) };
  assert.deepEqual(await service.baselineFiles(ok as never, request), ['src/feature.ts', 'new.ts', 'old.ts']);
  await service.baselineFiles(ok as never, request);
  assert.equal(compares, 1, 'cached per baseline');
  const failing = { repos: { compareCommits: () => Promise.reject(new Error('offline')) } };
  assert.equal(await service.baselineFiles(failing as never, { ...request, baseline: 'c'.repeat(40) }), null);
});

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

import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubClientPool } from '../lib/github-client';
import { createReviewComment, submitPrReview, validCommentRange, validSuggestionRange } from '../src/review-write-service';
import { parsePatchValidLines } from '../lib/diff-lines';
import { requestBarrier } from './request-barrier';
const request = {
  prUrl: 'https://github.com/o/r/pull/2',
  headSha: 'head',
  baseSha: 'base',
  baseBranch: 'main',
  path: 'queue.ts',
  side: 'RIGHT' as const,
  line: 4,
  startLine: 3,
  body: 'Preserve the retry boundary.',
};
function harness() {
  let head = 'head',
    reads = 0,
    fail = false,
    race = false;
  const writes: Record<string, unknown>[] = [];
  const headers: Headers[] = [];
  const client = createGitHubClientPool({
    fetch: ((url: string, init: RequestInit) => {
      headers.push(new Headers(init.headers));
      const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Record<string, unknown>;
      let data: unknown;
      if (init.method === 'POST') {
        writes.push(body);
        if (fail)
          return Promise.resolve(
            new Response(JSON.stringify({ message: 'Forbidden' }), {
              status: 403,
              headers: { 'content-type': 'application/json' },
            })
          );
        data = { html_url: 'https://github.com/o/r/pull/2#review' };
      } else if (url.includes('/files'))
        data = [
          { filename: 'queue.ts', patch: '@@ -2,3 +2,3 @@\n context\n-old\n+new\n end\n@@ -10 +10 @@\n-old\n+new' },
        ];
      else {
        reads++;
        data = {
          title: 'Test',
          user: { login: 'author' },
          base: { ref: 'main', sha: 'base', repo: { full_name: 'o/r' } },
          head: { ref: 'feature', sha: race && reads > 1 ? 'moved' : head, repo: { full_name: 'o/r' } },
          state: 'open',
          merged: false,
        };
      }
      return Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));
    }) as typeof fetch,
  }).client('test');
  return {
    client,
    writes,
    headers,
    move: () => {
      head = 'moved';
    },
    fail: () => {
      fail = true;
    },
    race: () => {
      race = true;
    },
  };
}
void test('immediate comments pin the owning revision and preserve multiline coordinates', async () => {
  const h = harness();
  await createReviewComment(h.client, request);
  assert.deepEqual(h.writes, [
    {
      commit_id: 'head',
      path: 'queue.ts',
      line: 4,
      side: 'RIGHT',
      body: request.body,
      start_line: 3,
      start_side: 'RIGHT',
    },
  ]);
  assert.ok(h.headers.slice(0, 3).every((h) => h.get('cache-control') === 'no-cache'));
});
void test('stale revisions and updates during validation never post comments or approval', async () => {
  for (const race of [false, true]) {
    const h = harness();
    if (race) h.race();
    else h.move();
    await assert.rejects(createReviewComment(h.client, request), /changed/);
    assert.equal(h.writes.length, 0);
  }
  const h = harness();
  h.move();
  await assert.rejects(
    submitPrReview(h.client, { ...request, event: 'APPROVE', body: '', comments: [] }, false),
    /changed/
  );
  assert.equal(h.writes.length, 0);
});
void test('immediate comments reject unknown files, invalid sides, omitted ranges and empty text', async () => {
  for (const patch of [
    { path: 'wrong.ts' },
    { startLine: 4, line: 10 },
    { startLine: 0 },
    { startLine: 5, line: 4 },
    { body: ' ' },
    { line: 999 },
  ]) {
    const h = harness();
    await assert.rejects(createReviewComment(h.client, { ...request, ...patch }));
    assert.equal(h.writes.length, 0);
  }
});
void test('review sends inline ranges and folds unsupported lines into its body without losing feedback', async () => {
  const h = harness();
  const result = await submitPrReview(
    h.client,
    {
      ...request,
      event: 'COMMENT',
      body: 'Summary',
      comments: [request, { ...request, line: 99, startLine: undefined, body: 'Outside' }],
    },
    true
  );
  assert.equal(result.droppedCommentCount, 1);
  assert.deepEqual(h.writes[0].comments, [
    { path: 'queue.ts', line: 4, side: 'RIGHT', body: request.body, start_line: 3, start_side: 'RIGHT' },
  ]);
  assert.match(String(h.writes[0].body), /Outside/);
  assert.match(String(h.writes[0].body), /gnosis.to/);
});
void test('failed comment writes are never automatically replayed', async () => {
  const h = harness();
  h.fail();
  await assert.rejects(createReviewComment(h.client, request), /Forbidden/);
  assert.equal(h.writes.length, 1);
});

void test('posting reads the revision and the changed lines together, and a moved head still wins', async () => {
  let inFlight = 0,
    peak = 0,
    head = 'head';
  let bothOpen!: () => void;
  const paired = new Promise<void>((resolve) => {
    bothOpen = resolve;
    setTimeout(resolve, 10_000).unref();
  });
  const client = createGitHubClientPool({
    fetch: (async (url: string, init: RequestInit) => {
      let data: unknown;
      if (init.method === 'POST') data = { html_url: 'https://github.com/o/r/pull/2#comment', node_id: 'C' };
      else {
        inFlight++;
        peak = Math.max(peak, inFlight);
        // The first reads are held until two are open at once; reads made one after another never get there, and the
        // backstop lets them go so the assertion below reports it instead of a hang.
        if (inFlight >= 2) bothOpen();
        await paired;
        inFlight--;
        if (url.includes('/files')) {
          if (head === 'moved') return new Response(JSON.stringify({ message: 'Server Error' }), { status: 500 });
          data = [{ filename: 'queue.ts', patch: '@@ -2,3 +2,3 @@\n context\n-old\n+new\n end' }];
        } else
          data = {
            title: 'Test',
            user: { login: 'author' },
            base: { ref: 'main', sha: 'base', repo: { full_name: 'o/r' } },
            head: { ref: 'feature', sha: head, repo: { full_name: 'o/r' } },
            state: 'open',
            merged: false,
          };
      }
      return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
  }).client('parallel');
  await createReviewComment(client, request);
  assert.equal(peak, 2, 'the first revision check and the file list run at the same time');
  head = 'moved';
  await assert.rejects(createReviewComment(client, { ...request, line: 3, startLine: undefined }), /changed/);
});

void test('suggestions go on new lines only: the RIGHT-side rule beside the diff range', () => {
  const lines = parsePatchValidLines('@@ -2,3 +2,3 @@\n context\n-old\n+new\n end');
  const comment = { path: 'queue.ts', body: '```suggestion\nx\n```', side: 'RIGHT' as const, line: 4, startLine: 2 };
  assert.equal(validSuggestionRange(comment, lines), true);
  // A deleted line takes a comment, never a suggestion.
  assert.equal(validCommentRange({ ...comment, side: 'LEFT', line: 3, startLine: undefined }, lines), true);
  assert.equal(validSuggestionRange({ ...comment, side: 'LEFT', line: 3, startLine: undefined }, lines), false);
  // Outside the diff, or not one range, neither does.
  assert.equal(validSuggestionRange({ ...comment, line: 9, startLine: undefined }, lines), false);
  assert.equal(validSuggestionRange({ ...comment, startLine: 5 }, lines), false);
  assert.equal(validSuggestionRange(comment, undefined), false);
});
void test('a suggestion on deleted lines is refused before anything is posted, alone or in a review', async () => {
  const suggestion = { ...request, side: 'LEFT' as const, line: 3, startLine: undefined, body: '```suggestion\nnew\n```' };
  const h = harness();
  await assert.rejects(createReviewComment(h.client, suggestion), /new lines/);
  await assert.rejects(
    submitPrReview(h.client, { ...request, event: 'COMMENT', body: '', comments: [request, suggestion] }, false),
    /new lines/
  );
  assert.equal(h.writes.length, 0);
  // The same text as a plain comment on that line still posts, and a RIGHT-side suggestion posts as written.
  await createReviewComment(h.client, { ...suggestion, body: 'Why was this removed?' });
  await createReviewComment(h.client, { ...request, body: '```suggestion\nnew\n```' });
  assert.deepEqual(
    h.writes.map((w) => [w.side, w.body]),
    [
      ['LEFT', 'Why was this removed?'],
      ['RIGHT', '```suggestion\nnew\n```'],
    ]
  );
});

void test('a suggestion that left the diff stops the review instead of folding into its body', async () => {
  const h = harness();
  await assert.rejects(
    submitPrReview(
      h.client,
      {
        ...request,
        event: 'COMMENT',
        body: 'Summary',
        comments: [request, { ...request, line: 99, startLine: undefined, body: '```suggestion\nx\n```' }],
      },
      false
    ),
    /queue\.ts:99.*Your drafts are kept/
  );
  assert.equal(h.writes.length, 0);
  // Alone, the same suggestion on lines outside the diff is refused too.
  await assert.rejects(createReviewComment(h.client, { ...request, line: 99, startLine: undefined, body: '```suggestion\nx\n```' }), /outside/);
  assert.equal(h.writes.length, 0);
});

/** A PR of `fileCount` files that records each request and how many run at once. */
function pagedPr(fileCount: number, options: { state?: string; count?: number; together?: number[] } = {}) {
  const log: string[] = [];
  const hold = requestBarrier(options.together ?? []);
  const client = createGitHubClientPool({
    fetch: (async (url: string, init: RequestInit) => {
      const path = new URL(url);
      let data: unknown;
      if (init.method === 'POST') {
        log.push('POST');
        data = { html_url: 'https://github.com/o/r/pull/2#comment', node_id: 'C' };
      } else {
        await hold();
        if (path.pathname.endsWith('/files')) {
          const page = Number(path.searchParams.get('page'));
          log.push(`files:${page}`);
          data = Array.from({ length: Math.max(0, Math.min(100, fileCount - (page - 1) * 100)) }, (_, i) => ({
            filename: `f${(page - 1) * 100 + i}.ts`,
            patch: '@@ -2,3 +2,3 @@\n context\n-old\n+new\n end',
          }));
        } else {
          log.push('pull');
          data = {
            title: 'Test',
            user: { login: 'author' },
            base: { ref: 'main', sha: 'base', repo: { full_name: 'o/r' } },
            head: { ref: 'feature', sha: 'head', repo: { full_name: 'o/r' } },
            state: options.state ?? 'open',
            merged: false,
            changed_files: options.count ?? fileCount,
          };
        }
      }
      return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
  }).client('pages');
  return { client, log };
}

void test('posting checks the revision twice around the line inventory, and loads a large PR’s file pages together', { timeout: 5_000 }, async () => {
  // The check and page 1 are held until both have started; then pages 2 and 3, likewise.
  const p = pagedPr(250, { together: [2, 2] });
  await createReviewComment(p.client, { ...request, path: 'f249.ts', line: 3, startLine: undefined });
  assert.deepEqual(p.log.slice(0, 2).sort(), ['files:1', 'pull'], 'The first check and the first page run together');
  assert.deepEqual(p.log.slice(2, 4).sort(), ['files:2', 'files:3'], 'The other pages load together');
  assert.deepEqual(p.log.slice(4), ['pull', 'POST'], 'A last head check comes right before the write');
});

void test('a lagging file count never leaves files out, and a failed revision check reads no more pages', async () => {
  // GitHub counts 150 files but lists 250: a full page is never the end.
  const lagging = pagedPr(250, { count: 150 });
  await createReviewComment(lagging.client, { ...request, path: 'f249.ts', line: 3, startLine: undefined });
  assert.deepEqual(lagging.log.filter((entry) => entry.startsWith('files')).sort(), ['files:1', 'files:2', 'files:3']);
  assert.equal(lagging.log.at(-1), 'POST');

  const closed = pagedPr(250, { state: 'closed' });
  await assert.rejects(createReviewComment(closed.client, { ...request, path: 'f249.ts', line: 3, startLine: undefined }), /no longer open/);
  assert.deepEqual(closed.log.sort(), ['files:1', 'pull']);
});

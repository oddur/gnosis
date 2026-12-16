// PR artifacts (GitHub preview): parsing GitHub's list, stale detection, the 404 and 403 fallbacks, and the HTML
// frame's document. The list fixture is a real response from the spike (docs/research/pr-artifacts-spike.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ARTIFACT_COMMIT_LABELS,
  artifactCommitStatus,
  ARTIFACT_FRAME_CSP,
  ARTIFACT_FRAME_SANDBOX,
  artifactFrameDocument,
  artifactStale,
  artifactWebUrl,
  artifactsWebUrl,
  parsePrArtifacts,
} from '../lib/pr-artifacts';
import { readPrArtifacts, resetArtifactsLog, validArtifactsTarget } from '../src/pr-artifacts-service';
import {
  artifactsAtHead,
  artifactsIdentity,
  owedArtifactRead,
  settleArtifactRead,
  type ArtifactReads,
} from '../lib/use-pr-artifacts';

const list: unknown = JSON.parse(readFileSync('tests/fixtures/pr-artifacts-list.json', 'utf8'));
const HEAD = '7dad9f07a9de34f2e678569bebe11c0adde14aee';
const EARLIER = 'b9ac4f84b33349987c4dca016818b933ba8ec43e';
const URL = 'https://github.com/oddur/gnosis/pull/841';

interface Call {
  route: string;
  params: Record<string, unknown>;
}
type Answer = { data: unknown; link?: string } | Error;
/** A client whose `request` answers from a list of responses or errors, one per call, or from a function of the call. */
function client(...answers: Answer[] | [(params: Record<string, unknown>) => Answer]) {
  const calls: Call[] = [];
  return {
    calls,
    request: (route: string, params: Record<string, unknown>) => {
      calls.push({ route, params });
      const first = answers[0];
      const answer = typeof first === 'function' ? first(params) : (answers as Answer[]).at(calls.length - 1);
      if (!answer) throw Error('Unexpected request');
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve({ status: 200, data: answer.data, headers: answer.link ? { link: answer.link } : {} });
    },
  } as unknown as Parameters<typeof readPrArtifacts>[0] & { calls: Call[] };
}
const httpError = (status: number, headers: Record<string, string> = {}, message = 'error') =>
  Object.assign(new Error(message), { status, response: { headers } });

void test('parses GitHub’s artifact list, newest first, and leaves out entries it cannot show', () => {
  const artifacts = parsePrArtifacts([
    ...(list as unknown[]),
    { number: 9, name: 'pdf', type: 'pdf', body: 'x' },
    { number: 'x', name: 'bad', type: 'generic', body: 'x' },
    null,
  ]);
  assert.deepEqual(
    artifacts.map((a) => [a.number, a.name, a.type, a.commitOid?.slice(0, 7) ?? null]),
    [
      [1, 'spike-markdown-pinned', 'generic', '7dad9f0'],
      [2, 'spike-markdown-unpinned', 'generic', null],
      [3, 'spike-html', 'embedded_html', 'b9ac4f8'],
    ]
  );
  assert.equal(artifacts[0].creator, 'oddur');
  assert.equal(artifacts[0].updatedBy, 'oddur');
  assert.equal(artifacts[0].updatedAt, '2026-12-16T11:24:15Z');
  assert.ok(artifacts[0].body.includes('```mermaid'));
  assert.deepEqual(parsePrArtifacts({ message: 'Not Found' }), []);
});

void test('an artifact is stale only when it is pinned to a commit other than the head', () => {
  const [pinned, unpinned, html] = parsePrArtifacts(list);
  assert.equal(artifactStale(pinned, HEAD), false);
  assert.equal(artifactStale(pinned, HEAD.toUpperCase()), false);
  assert.equal(artifactStale(unpinned, HEAD), false, 'An artifact pinned to no commit describes the PR');
  assert.equal(artifactStale(html, HEAD), true);
  assert.equal(artifactStale(html, EARLIER), false);
});

void test('commit labels match GitHub: Current commit, Outdated, No associated commit', () => {
  const [pinned, unpinned, html] = parsePrArtifacts(list);
  assert.deepEqual(
    [pinned, html, unpinned].map((a) => ARTIFACT_COMMIT_LABELS[artifactCommitStatus(a, HEAD)]),
    ['Current commit', 'Outdated', 'No associated commit']
  );
});

void test('reads every artifact at any commit with the preview API version', async () => {
  const github = client({ data: list });
  const result = await readPrArtifacts(github, { url: URL, headSha: HEAD });
  assert.equal(result.state, 'ok');
  assert.equal(result.artifacts.length, 3);
  assert.equal(result.headSha, HEAD);
  assert.equal(github.calls.length, 1);
  const { route, params } = github.calls[0];
  assert.equal(route, 'GET /repos/{owner}/{repo}/pulls/{pull_number}/artifacts');
  assert.deepEqual(
    { owner: params.owner, repo: params.repo, pull_number: params.pull_number, commit_oid: params.commit_oid },
    { owner: 'oddur', repo: 'gnosis', pull_number: 841, commit_oid: 'all' }
  );
  assert.deepEqual(params.headers, { 'x-github-api-version': '2026-03-10' }, 'A normal read may come from the cache');
});

void test('a forced read skips the HTTP cache', async () => {
  const github = client({ data: [] });
  await readPrArtifacts(github, { url: URL, headSha: HEAD }, { force: true });
  assert.equal((github.calls[0].params.headers as Record<string, string>)['cache-control'], 'no-cache');
});

void test('follows pages while GitHub links a next one', async () => {
  const page = (from: number) =>
    Array.from({ length: 100 }, (_, i) => ({
      number: from + i,
      name: `a${from + i}`,
      type: 'generic',
      body: 'x',
      commit_oid: null,
      updated_at: '2026-12-16T00:00:00Z',
    }));
  const github = client({ data: page(1), link: '<…&page=2>; rel="next"' }, { data: page(101).slice(0, 5) });
  const result = await readPrArtifacts(github, { url: URL, headSha: HEAD });
  assert.equal(github.calls.length, 2);
  assert.equal(github.calls[1].params.page, 2);
  assert.equal(result.state === 'ok' && result.artifacts.length, 105);
});

/** `total` synthetic artifacts, numbered from 1 with a gap after 3, as GitHub lists them. */
const artifactsList = (total: number) =>
  Array.from({ length: total }, (_, i) => ({
    number: i < 3 ? i + 1 : i + 2,
    name: `a${i}`,
    type: 'generic',
    body: 'x',
    commit_oid: null,
    updated_at: '2026-12-16T00:00:00Z',
  }));
/** GitHub's paging over `items`, with a 503 for any page that holds an index in `broken`. */
const pager = (items: unknown[], broken: Set<number>) => (params: Record<string, unknown>) => {
  const size = Number(params.per_page),
    page = Number(params.page);
  const from = (page - 1) * size;
  for (let i = from; i < Math.min(from + size, items.length); i++)
    if (broken.has(i)) return httpError(503, {}, 'Artifact storage is temporarily unavailable');
  const data = items.slice(from, from + size);
  return { data, ...(from + size < items.length ? { link: '<…>; rel="next"' } : {}) };
};

void test('a 503 retries with smaller pages and keeps what loaded', async () => {
  const logs: string[] = [];
  const items = artifactsList(25);
  const github = client(pager(items, new Set([12])));
  const result = await readPrArtifacts(github, { url: URL, headSha: HEAD }, {}, (m) => logs.push(m));
  assert.equal(result.state, 'ok');
  assert.equal(result.artifacts.length, 24, 'Every artifact but the broken one loads');
  assert.equal(result.failed, 1);
  assert.ok(!result.capped);
  assert.deepEqual(
    github.calls.map((c) => c.params.per_page),
    [100, 10, 10, ...Array<number>(10).fill(1), 10],
    'Then pages of 10, and pages of 1 only where a page of 10 failed'
  );
  assert.ok(logs.some((m) => m.includes('503')));
});

void test('when nothing loads, the result still says some artifacts could not', async () => {
  const github = client(pager(artifactsList(2), new Set([0, 1])));
  const result = await readPrArtifacts(github, { url: URL, headSha: HEAD });
  assert.equal(result.state, 'ok');
  assert.equal(result.artifacts.length, 0);
  assert.equal(result.failed, 2);
});

void test('reads at most 300 artifacts and says so', async () => {
  const logs: string[] = [];
  const github = client(pager(artifactsList(320), new Set()));
  const result = await readPrArtifacts(github, { url: URL, headSha: HEAD }, {}, (m) => logs.push(m));
  assert.equal(result.state, 'ok');
  assert.equal(result.artifacts.length, 300);
  assert.equal(result.capped, true);
  assert.equal(github.calls.length, 3);
  assert.ok(logs.some((m) => m.includes('more than 300')));
});

void test('a 404 hides the feature and logs once', async () => {
  resetArtifactsLog();
  const logs: string[] = [];
  const log = (message: string) => logs.push(message);
  const first = await readPrArtifacts(client(httpError(404)), { url: URL, headSha: HEAD }, {}, log);
  const second = await readPrArtifacts(client(httpError(404)), { url: URL, headSha: HEAD }, {}, log);
  assert.deepEqual(first, { state: 'unavailable', url: URL });
  assert.deepEqual(second, { state: 'unavailable', url: URL });
  assert.equal(logs.length, 1);
});

void test('a 403 asks for access, but a rate limit and other failures (not 503) still throw', async () => {
  const forbidden = await readPrArtifacts(client(httpError(403)), { url: URL, headSha: HEAD });
  assert.equal(forbidden.state, 'forbidden');
  await assert.rejects(
    readPrArtifacts(client(httpError(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1' })), {
      url: URL,
      headSha: HEAD,
    })
  );
  await assert.rejects(
    readPrArtifacts(client(httpError(500, {}, 'Server error')), {
      url: URL,
      headSha: HEAD,
    }),
    /Server error/
  );
});

void test('the IPC target must be a PR URL and a full head commit', () => {
  assert.deepEqual(validArtifactsTarget({ url: URL, headSha: HEAD, extra: 1 }), { url: URL, headSha: HEAD });
  assert.throws(() => validArtifactsTarget({ url: URL, headSha: 'new-head' }));
  assert.throws(() => validArtifactsTarget({ url: 'https://example.com/a/b/pull/1', headSha: HEAD }));
  assert.throws(() => validArtifactsTarget(null));
});

void test('an HTML artifact shows in a frame that runs no scripts, under a policy set before its own markup', () => {
  assert.equal(ARTIFACT_FRAME_SANDBOX, '', 'No sandbox tokens: no scripts, same origin, forms, popups or navigation');
  for (const directive of ["default-src 'none'", "img-src data:", "style-src 'unsafe-inline'", "form-action 'none'"])
    assert.ok(ARTIFACT_FRAME_CSP.includes(directive), directive);
  assert.ok(!ARTIFACT_FRAME_CSP.includes('script-src'), 'No script source: scripts fall back to none');
  const html = '<!DOCTYPE html><html><head><script>document.write(1)</script></head><body>x</body></html>';
  const document = artifactFrameDocument(html);
  assert.ok(document.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'));
  assert.ok(document.indexOf('Content-Security-Policy') < document.indexOf('<script>'));
  assert.ok(document.includes('x-dns-prefetch-control'));
  assert.equal((document.match(/<script/g) ?? []).length, 1, 'Gnosis adds no script of its own');
  assert.equal((document.match(/<!doctype/gi) ?? []).length, 1, 'The artifact’s own doctype is not repeated');
  assert.ok(artifactFrameDocument('<p>fragment</p>').endsWith('<p>fragment</p>'));
});

void test('Open on GitHub goes to the artifact’s own page, by its number; notes go to the Artifacts tab', () => {
  assert.equal(artifactsWebUrl(URL), `${URL}/artifacts`);
  assert.equal(artifactWebUrl(URL, 7), `${URL}/artifacts/7`);
  const [, , html] = parsePrArtifacts(list);
  assert.equal(artifactWebUrl(URL, html.number), `${URL}/artifacts/3`);
});

void test('bot creators show their login as GitHub gives it', () => {
  const [artifact] = parsePrArtifacts([
    { number: 4, name: 'Report', type: 'generic', body: 'x', commit_oid: null, creator: { login: 'github-actions[bot]' }, updated_by_actor: { login: 'Copilot' }, updated_at: '2026-12-16T00:00:00Z' },
  ]);
  assert.equal(artifact.creator, 'github-actions[bot]');
  assert.equal(artifact.updatedBy, 'Copilot');
});

void test('stale compares with the head Checks shows now, and a list read at another head is outdated', () => {
  const read = { state: 'ok' as const, url: URL, headSha: EARLIER, artifacts: parsePrArtifacts(list), checkedAt: 1 };
  const view = artifactsAtHead(read, HEAD);
  assert.equal(view?.state, 'ok');
  assert.equal(view.outdated, true);
  assert.equal(view.headSha, HEAD);
  assert.deepEqual(
    view.artifacts.filter((a) => artifactStale(a, view.headSha)).map((a) => a.name),
    ['spike-html'],
    'Pinned to the current head is not stale, even though the list was read at the earlier one'
  );
  const current = { ...read, headSha: HEAD };
  assert.equal(artifactsAtHead(current, HEAD.toUpperCase()), current, 'A list read at this head is shown as it is');
  assert.deepEqual(artifactsAtHead({ state: 'unavailable', url: URL }, HEAD), { state: 'unavailable', url: URL });
});

void test('a failed read at the current head says so instead of reading forever', () => {
  const read = { state: 'ok' as const, url: URL, headSha: EARLIER, artifacts: parsePrArtifacts(list), checkedAt: 1 };
  const waiting = artifactsAtHead(read, HEAD);
  assert.equal(waiting?.state === 'ok' && waiting.refreshFailed, undefined);
  const failed = artifactsAtHead(read, HEAD, HEAD.toUpperCase());
  assert.equal(failed?.state === 'ok' && failed.outdated && failed.refreshFailed, true);
  const older = artifactsAtHead(read, HEAD, EARLIER);
  assert.equal(older?.state === 'ok' && older.refreshFailed, undefined, 'A failure at an older head does not count');
});

void test('a failed forced read is settled, so it neither repeats nor keeps interactive priority', () => {
  const reads: ArtifactReads = { heads: new Map(), pending: new Map() };
  owedArtifactRead(reads, 'a', 'h1', false);
  const refresh = owedArtifactRead(reads, 'a', 'h1', true);
  settleArtifactRead(reads, 'a', refresh); // the read failed
  assert.equal(owedArtifactRead(reads, 'a', 'h1', false), undefined, 'The next run reads without forcing');
});

void test('a forced read stays owed until a forced read of that PR resolves', () => {
  const reads: ArtifactReads = { heads: new Map(), pending: new Map() };
  assert.equal(owedArtifactRead(reads, 'a', 'h1', false), undefined, 'The first read may come from the cache');
  const push = owedArtifactRead(reads, 'a', 'h2', false);
  assert.deepEqual(push, { user: false }, 'A new head forces a background read');
  // The effect runs again before that read resolves (a stack member changed): the force is not dropped.
  assert.equal(owedArtifactRead(reads, 'a', 'h2', false), push);
  const refresh = owedArtifactRead(reads, 'a', 'h2', true);
  assert.deepEqual(refresh, { user: true }, 'Refresh forces an interactive read');
  settleArtifactRead(reads, 'a', push);
  assert.equal(reads.pending.get('a'), refresh, 'The earlier forced read does not clear the refresh');
  assert.equal(owedArtifactRead(reads, 'a', 'h2', false), refresh);
  settleArtifactRead(reads, 'a', refresh);
  assert.equal(owedArtifactRead(reads, 'a', 'h2', false), undefined);
  assert.equal(owedArtifactRead(reads, 'b', 'h1', false), undefined, 'Each PR has its own');
});

void test('a new account, token kind or scope set is a new identity', () => {
  const base = artifactsIdentity({ login: 'octo', scopes: ['repo'], tokenKind: 'oauth' as never });
  assert.notEqual(base, artifactsIdentity({ login: 'other', scopes: ['repo'], tokenKind: 'oauth' as never }));
  assert.notEqual(base, artifactsIdentity({ login: 'octo', scopes: ['repo', 'read:org'], tokenKind: 'oauth' as never }));
  assert.equal(base, artifactsIdentity({ login: 'octo', scopes: ['repo'], tokenKind: 'oauth' as never }));
  assert.equal(artifactsIdentity(undefined), '');
});

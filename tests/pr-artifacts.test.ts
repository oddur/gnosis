// PR artifacts (GitHub preview): parsing GitHub's list, stale detection, the 404 and 403 fallbacks, and the HTML
// frame's document. The list fixture is a real response from the spike (docs/research/pr-artifacts-spike.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ARTIFACT_FRAME_CSP,
  ARTIFACT_FRAME_SANDBOX,
  artifactFrameDocument,
  artifactStale,
  artifactsWebUrl,
  parsePrArtifacts,
} from '../lib/pr-artifacts';
import { readPrArtifacts, resetArtifactsLog, validArtifactsTarget } from '../src/pr-artifacts-service';

const list: unknown = JSON.parse(readFileSync('tests/fixtures/pr-artifacts-list.json', 'utf8'));
const HEAD = '7dad9f07a9de34f2e678569bebe11c0adde14aee';
const EARLIER = 'b9ac4f84b33349987c4dca016818b933ba8ec43e';
const URL = 'https://github.com/oddur/gnosis/pull/841';

interface Call {
  route: string;
  params: Record<string, unknown>;
}
/** A client whose `request` answers from a list of responses or errors, one per call. */
function client(...answers: ({ data: unknown; link?: string } | Error)[]) {
  const calls: Call[] = [];
  return {
    calls,
    request: (route: string, params: Record<string, unknown>) => {
      calls.push({ route, params });
      const answer = answers.at(calls.length - 1);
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

void test('a 403 asks for access, but a rate limit and other failures still throw', async () => {
  const forbidden = await readPrArtifacts(client(httpError(403)), { url: URL, headSha: HEAD });
  assert.equal(forbidden.state, 'forbidden');
  await assert.rejects(
    readPrArtifacts(client(httpError(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1' })), {
      url: URL,
      headSha: HEAD,
    })
  );
  await assert.rejects(
    readPrArtifacts(client(httpError(503, {}, 'Artifact storage is temporarily unavailable')), {
      url: URL,
      headSha: HEAD,
    }),
    /temporarily unavailable/
  );
});

void test('the IPC target must be a PR URL and a full head commit', () => {
  assert.deepEqual(validArtifactsTarget({ url: URL, headSha: HEAD, extra: 1 }), { url: URL, headSha: HEAD });
  assert.throws(() => validArtifactsTarget({ url: URL, headSha: 'new-head' }));
  assert.throws(() => validArtifactsTarget({ url: 'https://example.com/a/b/pull/1', headSha: HEAD }));
  assert.throws(() => validArtifactsTarget(null));
});

void test('an HTML artifact runs in an opaque-origin frame under a policy set before its own markup', () => {
  assert.equal(ARTIFACT_FRAME_SANDBOX, 'allow-scripts', 'Never allow-same-origin, forms, popups or navigation');
  for (const directive of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "frame-src 'none'"])
    assert.ok(ARTIFACT_FRAME_CSP.includes(directive), directive);
  const html = '<!DOCTYPE html><html><head><script>document.write(1)</script></head><body>x</body></html>';
  const document = artifactFrameDocument(html);
  assert.ok(document.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'));
  assert.ok(document.indexOf('Content-Security-Policy') < document.indexOf('<script>'));
  assert.equal((document.match(/<!doctype/gi) ?? []).length, 1, 'The artifact’s own doctype is not repeated');
  assert.ok(artifactFrameDocument('<p>fragment</p>').endsWith('<p>fragment</p>'));
});

void test('Open on GitHub goes to the PR’s Artifacts tab', () => {
  assert.equal(artifactsWebUrl(URL), `${URL}/artifacts`);
});

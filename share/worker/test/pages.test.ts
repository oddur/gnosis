import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { SVG_ILLUSTRATION_SCRIPT } from '../../../lib/svg-illustration-document';
import { READER_TEMPLATE } from '../src/generated/reader';
import { MADE_WITH, readerParts } from '../src/page-html';
import { PRIVATE_TITLE, READER_SANDBOX } from '../src/pages';
import { CONTENT, SHELL, envelope, harness, type Harness } from './fakes';

async function create(h: Harness, token: string, preview?: unknown) {
  const response = await h.call('POST', '/api/links', {
    token,
    json: { envelope: envelope(), ...(preview === undefined ? {} : { preview }) },
  });
  return ((await response.json()) as { id: string }).id;
}

const sha = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const inlineHashes = (html: string, tag: 'script' | 'style') =>
  [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map(
    (match) => `'sha256-${createHash('sha256').update(match[1]).digest('base64')}'`
  );

void test('the shell frames the content origin under a strict policy', async () => {
  const h = harness();
  const { accessToken } = await h.signIn();
  const id = await create(h, accessToken);
  const response = await h.call('GET', `/e/${id}`);
  assert.equal(response.status, 200);
  const html = await response.text();
  const csp = response.headers.get('Content-Security-Policy') ?? '';
  assert.ok(html.includes(`<iframe id="reader"`) && html.includes(`src="${CONTENT}/c/${id}"`));
  assert.ok(html.includes(`sandbox="${READER_SANDBOX}"`));
  // A way back to gnosis.to, on the shell, after the frame: never inside the reader.
  assert.ok(html.includes(`<a href="https://gnosis.to">${MADE_WITH}</a>`));
  assert.ok(html.indexOf('</iframe>') < html.indexOf('https://gnosis.to"'));
  assert.ok(!READER_SANDBOX.includes('allow-top-navigation') && !READER_SANDBOX.includes('allow-forms'));
  const directives = new Map(csp.split('; ').map((part) => [part.split(' ')[0], part.split(' ').slice(1).join(' ')]));
  assert.equal(directives.get('default-src'), "'none'");
  assert.equal(directives.get('script-src'), inlineHashes(html, 'script').join(' '));
  assert.equal(directives.get('style-src'), inlineHashes(html, 'style').join(' '));
  assert.equal(directives.get('frame-src'), CONTENT);
  assert.equal(directives.get('img-src'), 'data:');
  assert.ok(html.includes('href="data:image/svg+xml;base64,'));
  assert.equal(directives.get('frame-ancestors'), "'none'");
  assert.equal(directives.get('form-action'), "'none'");
  assert.equal(directives.get('base-uri'), "'none'");
  assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(response.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  // The shell posts the fragment to the frame's exact origin, never to '*'.
  assert.ok(html.includes(`postMessage({type:'gnosis-fragment',fragment:location.hash},o)`));
  assert.ok(html.includes(`o=${JSON.stringify(CONTENT)}`));
  assert.ok(!html.includes("'*'"));
  // A new tab at another place opens this same page (path only), with the frame's fragment, which carries the key.
  assert.ok(
    html.includes(
      "d.type==='gnosis-open'&&typeof d.fragment==='string'&&d.fragment.length<2048)open(location.pathname+'#'"
    )
  );
});

void test('GET /e/:id shows preview text only when the owner opted in, and only while the link lives', async () => {
  const h = harness();
  const { accessToken } = await h.signIn();
  const hidden = await create(h, accessToken);
  const shown = await create(h, accessToken, {
    title: 'Move the queue to <SQLite> & "friends"',
    summary: 'One line about it.',
  });
  const page = async (id: string) => (await h.call('GET', `/e/${id}`)).text();

  const hiddenHtml = await page(hidden);
  assert.ok(hiddenHtml.includes(`<title>${PRIVATE_TITLE}</title>`));
  assert.ok(hiddenHtml.includes(`<meta property="og:title" content="${PRIVATE_TITLE}">`));
  assert.ok(!hiddenHtml.includes('og:description'));

  const shownHtml = await page(shown);
  const escaped = 'Move the queue to &lt;SQLite&gt; &amp; &quot;friends&quot;';
  assert.ok(shownHtml.includes(`<meta property="og:title" content="${escaped}">`));
  assert.ok(shownHtml.includes(`<meta property="og:description" content="One line about it.">`));
  assert.ok(!shownHtml.includes('<SQLite>'));
  // One link's preview never shows on another's page.
  assert.ok(!hiddenHtml.includes('SQLite') && !hiddenHtml.includes('One line'));

  // The owner turns previews off with the next version: the text is gone from the page and from the database.
  await h.call('PUT', `/api/links/${shown}/versions`, {
    token: accessToken,
    json: { envelope: envelope(), preview: null },
  });
  const offHtml = await page(shown);
  assert.ok(
    offHtml.includes(`<title>${PRIVATE_TITLE}</title>`) && !offHtml.includes('SQLite') && !offHtml.includes('One line')
  );
  assert.ok(!h.db.dump().includes('SQLite'));

  // A version without `preview` keeps it; one with a new preview replaces it.
  await h.call('PUT', `/api/links/${shown}/versions`, {
    token: accessToken,
    json: { envelope: envelope(), preview: { title: 'Renamed' } },
  });
  await h.call('PUT', `/api/links/${shown}/versions`, { token: accessToken, json: { envelope: envelope() } });
  assert.ok((await page(shown)).includes('<title>Renamed</title>'));

  // Expired or deleted: private again, though the row has not been cleaned up.
  const expiring = await create(h, accessToken, { title: 'Short-lived' });
  await h.call('POST', '/api/links', {
    token: accessToken,
    json: { envelope: envelope(), expiresInDays: 7, preview: { title: 'Week' } },
  });
  await h.call('DELETE', `/api/links/${expiring}`, { token: accessToken });
  assert.ok(!(await page(expiring)).includes('Short-lived'));
  const week = h.db.row<{ id: string }>("SELECT id FROM links WHERE preview_title = 'Week'")?.id ?? '';
  h.clock.now += 8 * 24 * 60 * 60 * 1000;
  assert.ok(!(await page(week)).includes('Week'));

  // An unknown id gets the same private page: the shell says nothing about whether a link exists.
  assert.ok((await page('Z'.repeat(22))).includes(PRIVATE_TITLE));
  assert.equal((await h.call('GET', '/e/not-an-id')).status, 404);
});

void test('the content page runs only its own script, talks only to this link, and is framed only by the shell', async () => {
  const h = harness();
  const { accessToken } = await h.signIn();
  const id = await create(h, accessToken, { title: 'Preview text' });
  const response = await h.call('GET', `/c/${id}`, { origin: CONTENT });
  assert.equal(response.status, 200);
  const html = await response.text();
  const csp = response.headers.get('Content-Security-Policy') ?? '';
  const directives = new Map(csp.split('; ').map((part) => [part.split(' ')[0], part.split(' ').slice(1).join(' ')]));
  assert.equal(directives.get('default-src'), "'none'");
  // Its two scripts (the reader, then the client) and the illustration frames' one, by hash, and nothing else.
  assert.equal(directives.get('script-src'), [...inlineHashes(html, 'script'), sha(SVG_ILLUSTRATION_SCRIPT)].join(' '));
  assert.equal(directives.get('frame-src'), "'none'");
  assert.equal(directives.get('base-uri'), "'none'");
  assert.ok(!csp.includes('unsafe-eval') && !/script-src[^;]*unsafe-inline/.test(csp));
  assert.equal(
    directives.get('connect-src'),
    `${CONTENT}/api/links/${id} ${CONTENT}/api/links/${id}/versions/ ${CONTENT}/api/report/${id}`
  );
  assert.equal(directives.get('frame-ancestors'), SHELL);
  assert.equal(directives.get('form-action'), "'none'");
  assert.equal(response.headers.get('X-Frame-Options'), null);
  assert.ok(html.includes(`data-link="${id}"`) && html.includes(`data-shell="${SHELL}"`));
  // The content page has no preview text: it gets everything from the decrypted snapshot.
  assert.ok(!html.includes('Preview text'));
  // The bundled client is inert inside its script element and checks the message origin.
  const [readerScript, script] = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.ok(script.length > 1000 && !/<\/script/i.test(script));
  assert.ok(script.includes('gnosis-ready') && script.includes('AES-GCM'));
  // Before it, the exported file's reader, as the app builds it, with its stylesheet: not a placeholder.
  // oxlint-disable-next-line typescript/no-unsafe-argument -- src/generated is built by the worker's own scripts; unbuilt, its type is unknown here
  const template = readerParts(READER_TEMPLATE);
  assert.equal(readerScript, template.script);
  assert.ok(html.includes(template.style));
  assert.ok(readerScript.includes('GNOSIS_READER') && !html.includes('GNOSIS_SNAPSHOT=null'));
});

void test('each origin serves only its own pages', async () => {
  const h = harness();
  const id = 'a'.repeat(22);
  assert.equal((await h.call('GET', `/c/${id}`)).status, 404);
  assert.equal((await h.call('GET', `/e/${id}`, { origin: CONTENT })).status, 404);
  assert.equal((await h.call('GET', '/api/me/links', { origin: CONTENT })).status, 404);
  assert.equal((await h.call('GET', `/e/${id}`, { origin: 'https://elsewhere.example' })).status, 404);
  const same = harness({ CONTENT_ORIGIN: SHELL });
  assert.equal((await same.call('GET', `/e/${id}`)).status, 500);
  const bad = harness({ CONTENT_ORIGIN: 'https://content.example/path' });
  assert.equal((await bad.call('GET', `/e/${id}`)).status, 500);
});

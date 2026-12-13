import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type https from 'node:https';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { checkFindings, parseFindings, readSavedFindings, savedFinding, type Finding } from '../lib/research-findings';
import { findingChipLabel, exportFindingMarkdown } from '../lib/finding-chips';
import { findingsBlock, normalizeOpenQuestions, PLANNER_OPEN_QUESTIONS_DIRECTIVE } from '../lib/research-prompt';
import {
  isExternalQuestion,
  normalizeTypedQuestions,
  PLANNER_TYPED_QUESTIONS_DIRECTIVE,
  questionText,
  TYPED_QUESTIONS_SCHEMA_FIELD,
} from '../lib/research-questions';
import { createWebFilter, manifestCandidates, manifestDependencies, unsafeWebUrl } from '../lib/research-web-filter';
import { htmlText, quotedIn } from '../lib/web-text';
import { fetchWebPage, isPublicAddress } from '../src/research-web';
import { builtinPublicNames } from '../src/research-service';

/**
 * Research's web lookups without a network or a model: the public-names filter (lib/research-web-filter.ts), the page
 * reader with its DNS and HTTP stubbed (src/research-web.ts), and the quote check on web findings.
 */

const CODE = `import { useEffect, useState as useLocalState } from 'react';
import { readFile } from 'node:fs/promises';
import { formatInvoiceTotal } from './billing/format';

export function applyLoyaltyDiscount(total: number) {
  const cleanup = () => undefined;
  useEffect(() => cleanup, []);
  throw new Error('Loyalty discount cannot exceed the configured ceiling for this account tier');
}
class InvoiceLedger {}
`;

function filter() {
  const web = createWebFilter({
    repo: 'acme/billing-engine',
    touchedPaths: ['src/billing/loyalty-discount.ts', 'src/components/Invoice.tsx'],
    dependencies: manifestDependencies('package.json', JSON.stringify({ dependencies: { react: '^19.0.0', 'date-fns': '3.0.0' } })),
    builtins: builtinPublicNames(),
  });
  web.read('Topic: loyalty discounts. [external] Does React 19 still run effect cleanup twice in strict mode?');
  web.read(JSON.stringify({ path: 'src/billing/loyalty-discount.ts', text: CODE }), {
    verbatim: true,
    paths: ['src/billing/loyalty-discount.ts'],
  });
  return web;
}

const allowed = (verdict: { ok: boolean }) => verdict.ok;

void test('a query of public names goes out: dependencies, names imported from them, versions, ids, plain words', () => {
  const web = filter();
  for (const query of [
    'react 19 useEffect cleanup runs twice in strict mode',
    'date-fns 3.0.0 format breaking changes',
    'node fs readFile encoding default',
    'CVE-2024-12345 react-dom',
    'TypeError Cannot read properties of undefined',
    'site:react.dev useEffect',
    'ECONNRESET retry fetch',
  ])
    assert.ok(allowed(web.checkQuery(query)), query);
});

void test('a query naming the repository is refused, whatever its case or spelling', () => {
  const web = filter();
  for (const query of [
    'applyLoyaltyDiscount react', // an identifier the code declares
    'applyloyaltydiscount', // the same identifier, spelled as a plain word
    'InvoiceLedger', // a declared class
    'formatInvoiceTotal behaviour', // an identifier the code imports from itself
    'useLocalState react', // a local alias, not the library's name
    'billing-engine react', // the repository's name
    'acme react hooks', // its owner
    'loyalty-discount.ts', // a touched file
    'src/billing/format react', // a path
    'react cleanup ./format', // a relative path
    'const x = useEffect', // code
    'exceed the configured ceiling for this account tier', // six words copied from the code
    'https://react.dev/reference', // an address belongs in web_fetch
  ])
    assert.equal(web.checkQuery(query).ok, false, query);
  // The refusal says why, for Activity.
  const verdict = web.checkQuery('applyLoyaltyDiscount react');
  assert.ok(!verdict.ok && verdict.reason.includes('applyLoyaltyDiscount'));
});

void test('an address is read only when it is public https and its words are public names', () => {
  const web = filter();
  assert.ok(web.checkUrl('https://react.dev/reference/react/useEffect').ok);
  assert.ok(web.checkUrl('https://nodejs.org/api/fs.html#fspromisesreadfilepath-options').ok);
  for (const url of [
    'http://react.dev/reference',
    'https://user:pass@react.dev/',
    'https://react.dev:8443/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://localhost/',
    'https://intranet.corp/',
    'https://printer.local/',
    'https://search.example.org/?q=applyLoyaltyDiscount',
    'https://github.com/acme/billing-engine/issues',
    'file:///etc/passwd',
  ])
    assert.equal(web.checkUrl(url).ok, false, url);
  assert.equal(unsafeWebUrl('https://react.dev/'), undefined);
  assert.ok(unsafeWebUrl('ftp://react.dev/'));
});

void test('only public dependencies count: not workspace, file or git ones, the manifest’s own name, or the owner’s scope', () => {
  const names = manifestDependencies(
    'package.json',
    JSON.stringify({
      name: 'secret-app',
      dependencies: { react: '^19', '@acme/ledger': '1.0.0', local: 'file:../local', shared: 'workspace:*' },
      devDependencies: { vitest: '^3', fork: 'github:someone/fork' },
    }),
    'acme'
  );
  assert.deepEqual(names.sort(), ['react', 'vitest']);
  assert.deepEqual(manifestDependencies('requirements.txt', 'requests==2.31\n# note\n-e ./local\nnumpy>=1.26\n'), [
    'requests',
    'numpy',
  ]);
  assert.deepEqual(
    manifestDependencies('go.mod', 'module example.com/acme/app\n\nrequire (\n\tgithub.com/spf13/cobra v1.8.0\n)\n'),
    ['github.com/spf13/cobra']
  );
  assert.deepEqual(
    manifestDependencies('Cargo.toml', '[package]\nname = "app"\n\n[dependencies]\nserde = "1"\nlocal = { path = "../x" }\n'),
    ['serde']
  );
  assert.deepEqual(manifestDependencies('package.json', '{ not json'), []);
  assert.ok(manifestCandidates(['packages/web/src/a.ts']).includes('packages/web/package.json'));
  assert.ok(manifestCandidates(['a.ts']).includes('package.json'));
});

void test('only public internet addresses are connected to', () => {
  for (const address of ['93.184.216.34', '2606:4700::6810:84e5', '8.8.8.8'])
    assert.ok(isPublicAddress(address), address);
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '64:ff9b::a00:1',
    '2002:a00:1::',
    'not-an-address',
  ])
    assert.equal(isPublicAddress(address), false, address);
});

/** A stubbed `https.get`: each call answers from `pages` by path, and records the address it would connect to. */
function stubGet(pages: Partial<Record<string, { status?: number; headers?: Record<string, string>; body?: Buffer | string }>>) {
  const connected: string[] = [];
  const get = ((options: https.RequestOptions, callback: (response: unknown) => void) => {
    const request = new EventEmitter();
    const lookup = options.lookup as unknown as (host: string, o: object, cb: (e: null, a: string) => void) => void;
    lookup(String(options.host), {}, (_error, address) => connected.push(`${String(options.host)}=${address}`));
    const page = pages[`${String(options.host)}${String(options.path)}`];
    queueMicrotask(() => {
      if (!page) {
        request.emit('error', new Error('no such page'));
        return;
      }
      const response = new PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> };
      response.statusCode = page.status ?? 200;
      response.headers = page.headers ?? { 'content-type': 'text/html; charset=utf-8' };
      callback(response);
      response.end(page.body ?? '');
    });
    return request;
  }) as unknown as typeof https.get;
  return { get, connected };
}

const resolveTo =
  (table: Record<string, string>) =>
  (host: string): Promise<{ address: string; family: number }[]> =>
    table[host] ? Promise.resolve([{ address: table[host], family: 4 }]) : Promise.reject(new Error('ENOTFOUND'));

void test('a page is read as text from the address that was checked', async () => {
  const html = `<html><head><title>useEffect – React</title><style>.x{}</style></head><body>
    <script>alert(1)</script><h1>useEffect</h1><p>React will run your cleanup function before the effect runs again &amp; when unmounted.</p></body></html>`;
  const stub = stubGet({ 'react.dev/reference/react/useEffect': { body: zlib.gzipSync(html), headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' } } });
  const page = await fetchWebPage('https://react.dev/reference/react/useEffect#cleanup', {
    resolve: resolveTo({ 'react.dev': '93.184.216.34' }),
    get: stub.get,
  });
  assert.equal(page.title, 'useEffect – React');
  assert.ok(page.text.includes('React will run your cleanup function before the effect runs again & when unmounted.'));
  assert.ok(!page.text.includes('alert'));
  assert.deepEqual(stub.connected, ['react.dev=93.184.216.34']);
});

void test('a page on a private address, a redirect away from https, or a binary type is not read', async () => {
  const stub = stubGet({
    'intranet.acme.dev/': {},
    'react.dev/old': { status: 301, headers: { location: 'http://react.dev/new' } },
    'react.dev/hop': { status: 302, headers: { location: 'https://metadata.cloud.dev/latest' } },
    'react.dev/logo': { headers: { 'content-type': 'image/png' }, body: 'PNG' },
    'react.dev/missing': { status: 404 },
  });
  const deps = {
    resolve: resolveTo({ 'react.dev': '93.184.216.34', 'intranet.acme.dev': '10.0.0.5', 'metadata.cloud.dev': '169.254.169.254' }),
    get: stub.get,
  };
  for (const url of [
    'https://intranet.acme.dev/',
    'https://react.dev/old',
    'https://react.dev/hop',
    'https://react.dev/logo',
    'https://react.dev/missing',
    'https://nowhere.dev/',
  ])
    await assert.rejects(fetchWebPage(url, deps), url);
  // Nothing connected to the private hosts.
  assert.ok(!stub.connected.some((entry) => entry.includes('10.0.0.5') || entry.includes('169.254')));
});

void test('text extraction drops scripts and tags and decodes entities', () => {
  const page = htmlText('<title>A &lt;b&gt;</title><p>One&nbsp;two</p><!-- x --><div>three &#x2014; four</div>');
  assert.equal(page.title, 'A <b>');
  assert.equal(page.text, 'One two\n\nthree — four');
  assert.equal(quotedIn('the cleanup runs only on unmount', 'the cleanup function before the "effect" runs'), false);
  assert.ok(quotedIn('cleanup function before the “effect”', 'the cleanup function before the "effect" runs'));
});

const PR = { repo: 'acme/billing-engine', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) };
const PAGE = {
  url: 'https://react.dev/reference/react/useEffect',
  finalUrl: 'https://react.dev/reference/react/useEffect',
  text: 'React will run your cleanup function before the effect runs again, and once more when the component unmounts.',
};
const webFinding = (quote: string, url = PAGE.url): Finding => ({
  id: 'F1',
  topicId: 'slide-1',
  claim: 'React runs an effect’s cleanup before the effect runs again.',
  kind: 'fact',
  citations: [],
  web: [{ url, quote }],
  checked: 'read the useEffect reference',
});

void test('a web finding is kept only when it quotes a page the call read', async () => {
  const readAtRev = () => Promise.resolve(undefined);
  const kept = await checkFindings([webFinding('run your cleanup function before the effect runs again')], {
    readAtRev,
    pr: PR,
    webPages: [PAGE],
  });
  assert.equal(kept.counts.kept, 1);
  assert.equal(kept.findings[0].kind, 'fact', 'a web citation is a citation: the fact is not downgraded');
  assert.deepEqual(
    kept.sources.map((source) => [source.url, source.text]),
    [[PAGE.url, 'run your cleanup function before the effect runs again']]
  );
  for (const [finding, pages] of [
    [webFinding('cleanup runs only when the component unmounts'), [PAGE]],
    [webFinding('run your cleanup function before the effect runs again', 'https://react.dev/other'), [PAGE]],
    [webFinding('run your cleanup function before the effect runs again'), []],
  ] as const) {
    const checked = await checkFindings([finding], { readAtRev, pr: PR, webPages: pages });
    assert.equal(checked.counts.dropped, 1);
  }
});

void test('web citations are parsed strictly, saved, and shown as a chip on the page’s host', () => {
  const output = (web: unknown) =>
    JSON.stringify({ findings: [{ id: 'F1', kind: 'fact', claim: 'A claim.', citations: [], web, checked: 'x' }] });
  assert.equal(parseFindings(output([{ url: PAGE.url, quote: 'run your cleanup function before' }]), 's').findings.length, 1);
  for (const bad of [
    [{ url: 'http://react.dev/', quote: 'run your cleanup function before' }],
    [{ url: PAGE.url, quote: 'too short' }],
    [{ url: PAGE.url }],
    'not a list',
  ])
    assert.equal(parseFindings(output(bad), 's').rejected, 1, JSON.stringify(bad));
  const saved = readSavedFindings([savedFinding(webFinding('run your cleanup function before the effect'))]);
  assert.equal(saved[0].web?.[0].url, PAGE.url);
  assert.equal(findingChipLabel(saved[0]), 'react.dev');
  assert.match(exportFindingMarkdown('It does [F1].', saved, []), /\]\(https:\/\/react\.dev\/reference\/react\/useEffect\)/);
  // The writer sees the page and its passage.
  assert.ok(findingsBlock([webFinding('run your cleanup function before the effect')], []).includes(PAGE.url));
});

void test('the planner marks external questions, and only a literal marker counts', () => {
  const typed = normalizeTypedQuestions([
    { kind: 'other', question: 'Does React 19 run effect cleanup twice in strict mode?', external: true },
    { kind: 'callers-contract', target: 'applyDiscount', external: 'yes' },
    '[external] Is CVE-2024-1234 fixed in lodash 4.17.21?',
  ]);
  assert.ok(typed);
  assert.deepEqual(
    typed.map((question) => question.external === true),
    [true, false, true]
  );
  const texts = typed.map(questionText);
  assert.deepEqual(texts.map(isExternalQuestion), [true, false, true]);
  // The marker is not doubled when the planner wrote it in the text too.
  assert.equal(texts[2].match(/\[external\]/g)?.length, 1);
  assert.match(TYPED_QUESTIONS_SCHEMA_FIELD, /"external"/);
  assert.match(PLANNER_TYPED_QUESTIONS_DIRECTIVE, /external/);
  assert.match(PLANNER_OPEN_QUESTIONS_DIRECTIVE, /\[external\]/);
  assert.equal(normalizeOpenQuestions(['[external] Is CVE-2024-1234 fixed?'])?.every(isExternalQuestion), true);
});

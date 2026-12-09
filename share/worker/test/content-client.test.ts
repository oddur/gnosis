import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { encryptPayload, exportShareKey, generateShareKey } from '../../../lib/share-crypto';
import { CONTENT_CLIENT } from '../src/generated/content-client';
import { CONTENT, SHELL, harness, type Harness } from './fakes';

/**
 * The bundled content-page script, run in a VM with a small fake DOM: the frame's side of the postMessage handshake,
 * the fetches to its own origin, and decryption with the key from the fragment.
 */
function frame(h: Harness, id: string, serverError = false) {
  const posted: { message: Record<string, unknown>; origin: string }[] = [];
  const listeners: ((event: unknown) => void)[] = [];
  const shown: { title: string; text: string }[] = [];
  let waiting: (() => void) | null = null;
  const element = () => ({ textContent: '', dataset: {} as Record<string, string>, addEventListener() {} });
  const root = {
    replaceChildren(...children: { textContent: string }[]) {
      shown.push({ title: children[0].textContent, text: children[1].textContent });
      waiting?.();
    },
  };
  const parent = {
    // Copied out of the VM's realm, so deepEqual compares plain objects.
    postMessage: (message: Record<string, unknown>, origin: string) =>
      posted.push({ message: JSON.parse(JSON.stringify(message)) as Record<string, unknown>, origin }),
  };
  const fetched: string[] = [];
  const context = vm.createContext({
    document: {
      body: { dataset: { link: id, shell: SHELL } },
      documentElement: { dataset: {} as Record<string, string> },
      getElementById: (name: string) => (name === 'root' ? root : null),
      createElement: element,
    },
    parent,
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === 'message') listeners.push(listener);
    },
    fetch: (path: string, init?: RequestInit) => {
      fetched.push(path);
      if (serverError) return Promise.resolve(new Response('{}', { status: 503 }));
      return h.call(init?.method ?? 'GET', path, { origin: CONTENT });
    },
    crypto,
    CompressionStream,
    DecompressionStream,
    Blob,
    TextEncoder,
    TextDecoder,
    Response,
    URLSearchParams,
  });
  context.window = context;
  // oxlint-disable-next-line typescript/no-unsafe-argument -- src/generated is built by the worker's own scripts; unbuilt, its type is unknown here
  vm.runInContext(CONTENT_CLIENT, context);
  const send = (data: unknown, origin = SHELL, source: unknown = parent) => {
    for (const listener of listeners) listener({ origin, source, data });
  };
  const next = () =>
    new Promise<void>((resolve) => {
      waiting = resolve;
    });
  return { posted, shown, fetched, send, next, context };
}

void test('the frame says it is ready, takes the fragment only from the shell, and decrypts the latest version', async () => {
  const h = harness();
  const { accessToken } = await h.signIn();
  const key = await generateShareKey();
  const keyText = await exportShareKey(key);
  const created = await h.call('POST', '/api/links', {
    token: accessToken,
    json: { envelope: await encryptPayload({ meta: { title: 'First' } }, key) },
  });
  const { id } = (await created.json()) as { id: string };
  await h.call('PUT', `/api/links/${id}/versions`, {
    token: accessToken,
    json: { envelope: await encryptPayload({ meta: { title: 'Second' } }, key) },
  });

  const f = frame(h, id);
  assert.deepEqual(f.posted, [{ message: { type: 'gnosis-ready' }, origin: SHELL }]);

  // A message from any other origin or window is ignored.
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}` }, 'https://evil.example');
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}` }, SHELL, {});
  assert.deepEqual(f.fetched, []);

  let shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&s=2` });
  await shown;
  assert.equal(f.shown.at(-1)?.title, 'Second');
  assert.deepEqual(f.fetched, [`/api/links/${id}`, `/api/links/${id}/versions/2`]);
  assert.deepEqual(f.posted.at(-1), {
    message: { type: 'gnosis-title', title: 'Second · Gnosis explanation' },
    origin: SHELL,
  });

  // `v=` opens an earlier version.
  shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&v=1` });
  await shown;
  assert.equal(f.shown.at(-1)?.title, 'First');
});

void test('the frame explains a missing or wrong key, and a deleted link', async () => {
  const h = harness();
  const { accessToken } = await h.signIn();
  const key = await generateShareKey();
  const created = await h.call('POST', '/api/links', {
    token: accessToken,
    json: { envelope: await encryptPayload({ meta: { title: 'T' } }, key) },
  });
  const { id } = (await created.json()) as { id: string };
  const f = frame(h, id);

  let shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: '#s=1' });
  await shown;
  assert.equal(f.shown.at(-1)?.title, 'This link is missing its key');

  shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${await exportShareKey(await generateShareKey())}` });
  await shown;
  assert.equal(f.shown.at(-1)?.title, 'This explanation can’t be opened');
  assert.match(f.shown.at(-1)?.text ?? '', /key does not open/);

  await h.call('DELETE', `/api/links/${id}`, { token: accessToken });
  shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${await exportShareKey(key)}` });
  await shown;
  assert.equal(f.shown.at(-1)?.title, 'This explanation was deleted by its owner');
});

void test('a server error reads as a retryable load failure, not a broken link', async () => {
  const h = harness();
  const f = frame(h, 'a'.repeat(22), true);
  const shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${await exportShareKey(await generateShareKey())}` });
  await shown;
  assert.equal(f.shown.at(-1)?.title, 'This explanation didn’t load');
  assert.match(f.shown.at(-1)?.text ?? '', /Reload the page to try again/);
});

void test('a newer fragment drops an older open’s result, and section updates keep the key', async () => {
  const h = harness();
  const { accessToken } = await h.signIn();
  const key = await generateShareKey();
  const keyText = await exportShareKey(key);
  const created = await h.call('POST', '/api/links', {
    token: accessToken,
    json: { envelope: await encryptPayload({ meta: { title: 'Current' } }, key) },
  });
  const { id } = (await created.json()) as { id: string };
  const f = frame(h, id);
  const shown = f.next();
  // The first fragment has a wrong key; the second, sent before the first finishes, has the right one.
  f.send({ type: 'gnosis-fragment', fragment: `#key=${await exportShareKey(await generateShareKey())}` });
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&s=1` });
  await shown;
  assert.deepEqual(f.shown, [
    { title: 'Current', text: 'Version 1 of 1 decrypted. The explanation reader is not part of this page yet.' },
  ]);

  const share = f.context.GNOSIS_SHARE as { updateSection(section: string): void };
  share.updateSection('4');
  share.updateSection('5');
  assert.deepEqual(f.posted.at(-1), {
    message: { type: 'gnosis-fragment-update', fragment: `key=${keyText}&s=5` },
    origin: SHELL,
  });
});

void test('section updates build on the fragment that rendered, not on a later one that did not', async () => {
  const h = harness();
  const { accessToken } = await h.signIn();
  const key = await generateShareKey();
  const keyText = await exportShareKey(key);
  const created = await h.call('POST', '/api/links', {
    token: accessToken,
    json: { envelope: await encryptPayload({ meta: { title: 'Shown' } }, key) },
  });
  const { id } = (await created.json()) as { id: string };
  const f = frame(h, id);
  let shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&s=1` });
  await shown;
  // A fragment without the key arrives; it renders nothing new.
  shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: '#s=2' });
  await shown;
  const share = f.context.GNOSIS_SHARE as { updateSection(section: string): void };
  share.updateSection('3');
  assert.deepEqual(f.posted.at(-1), {
    message: { type: 'gnosis-fragment-update', fragment: `key=${keyText}&s=3` },
    origin: SHELL,
  });
});

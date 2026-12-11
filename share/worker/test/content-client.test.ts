import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { encryptPayload, exportShareKey, generateShareKey } from '../../../lib/share-crypto';
import { CONTENT_CLIENT } from '../src/generated/content-client';
import { CONTENT, SHELL, harness, type Harness } from './fakes';

/**
 * The bundled content-page script, run in a VM with a small fake DOM: the frame's side of the postMessage handshake,
 * the fetches to its own origin, and decryption with the key from the fragment. A fake reader stands in for
 * src/explanation-reader.tsx (the app's browser suite renders the real one): it records what it is given.
 */
function frame(h: Harness, id: string, serverError = false) {
  const posted: { message: Record<string, unknown>; origin: string }[] = [];
  const listeners: ((event: unknown) => void)[] = [];
  const shown: { title: string; text: string }[] = [];
  const rendered: { snapshot: { meta?: { title?: string } }; version: number; fragment: string }[] = [];
  const followed: string[] = [];
  let unmounts = 0;
  const requests: { path: string; init: string }[] = [];
  let waiting: (() => void) | null = null;
  const element = () => {
    const node = {
      textContent: '',
      className: '',
      children: [] as { textContent: string }[],
      dataset: {} as Record<string, string>,
      addEventListener() {},
      setAttribute() {},
      append(...children: { textContent: string }[]) {
        node.children.push(...children);
      },
    };
    return node;
  };
  const root = {
    replaceChildren(box: { children: { textContent: string }[] }) {
      shown.push({ title: box.children[0].textContent, text: box.children[1].textContent });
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
      requests.push({ path, init: JSON.stringify(init ?? {}) });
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
  // The reader's script comes after the client's, as in the page.
  context.GNOSIS_READER = {
    render(snapshot: { meta?: { title?: string } }, view: { version: number; fragment: string }) {
      rendered.push({
        snapshot: JSON.parse(JSON.stringify(snapshot)) as typeof snapshot,
        version: view.version,
        fragment: view.fragment,
      });
      waiting?.();
      return snapshot.meta?.title ?? null;
    },
    follow(fragment: string) {
      followed.push(fragment);
      waiting?.();
    },
    unmount() {
      unmounts++;
    },
  };
  const send = (data: unknown, origin = SHELL, source: unknown = parent) => {
    for (const listener of listeners) listener({ origin, source, data });
  };
  const next = () =>
    new Promise<void>((resolve) => {
      waiting = resolve;
    });
  const share = context.GNOSIS_SHARE as {
    updateFragment(fragment: string): void;
    openFragment(fragment: string): void;
  };
  const documentData = (context.document as { documentElement: { dataset: Record<string, string> } }).documentElement
    .dataset;
  return {
    posted,
    shown,
    rendered,
    followed,
    fetched,
    requests,
    send,
    next,
    context,
    share,
    documentData,
    unmounts: () => unmounts,
  };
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
  assert.equal(f.rendered.at(-1)?.snapshot.meta?.title, 'Second');
  assert.equal(f.rendered.at(-1)?.version, 2);
  // The reader gets its own keys only, never the key.
  assert.equal(f.rendered.at(-1)?.fragment, 's=2');
  assert.deepEqual(f.fetched, [`/api/links/${id}`, `/api/links/${id}/versions/2`]);
  assert.deepEqual(f.posted.at(-1), {
    message: { type: 'gnosis-title', title: 'Second · Gnosis explanation' },
    origin: SHELL,
  });

  // `v=` opens an earlier version.
  shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&v=1` });
  await shown;
  assert.equal(f.rendered.at(-1)?.snapshot.meta?.title, 'First');

  // The same key and version again: the reader follows the new place without a fetch.
  const before = f.fetched.length;
  shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&v=1&s=3&sid=abc` });
  await shown;
  assert.deepEqual(f.followed, ['s=3&sid=abc']);
  assert.equal(f.fetched.length, before);

  // The key never left the frame: no request's path or options held it.
  assert.ok(f.requests.length > 0);
  for (const request of f.requests) assert.ok(!request.path.includes(keyText) && !request.init.includes(keyText));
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
  assert.deepEqual(f.shown, []);
  assert.deepEqual(
    f.rendered.map((item) => item.snapshot.meta?.title),
    ['Current']
  );

  f.share.updateFragment('s=4');
  f.share.updateFragment('s=5&sid=xyz&line=R12&path=a.ts');
  assert.deepEqual(f.posted.at(-1), {
    message: { type: 'gnosis-fragment-update', fragment: `key=${keyText}&s=5&sid=xyz&line=R12&path=a.ts` },
    origin: SHELL,
  });
  // The reader can't change or drop the key, or add keys of its own; a key it no longer has is dropped.
  f.share.updateFragment(`key=other&v=9&evil=1&s=6`);
  assert.deepEqual(f.posted.at(-1), {
    message: { type: 'gnosis-fragment-update', fragment: `key=${keyText}&s=6` },
    origin: SHELL,
  });
  // No change, no message.
  const count = f.posted.length;
  f.share.updateFragment('s=6');
  assert.equal(f.posted.length, count);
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
  f.share.updateFragment('s=3');
  assert.deepEqual(f.posted.at(-1), {
    message: { type: 'gnosis-fragment-update', fragment: `key=${keyText}&s=3` },
    origin: SHELL,
  });
});

void test('a message in place of the view takes it down, and the same key then opens again', async () => {
  const h = harness();
  const { accessToken } = await h.signIn();
  const key = await generateShareKey();
  const keyText = await exportShareKey(key);
  const created = await h.call('POST', '/api/links', {
    token: accessToken,
    json: { envelope: await encryptPayload({ meta: { title: 'Again' } }, key) },
  });
  const { id } = (await created.json()) as { id: string };
  const f = frame(h, id);
  let shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&s=1` });
  await shown;
  assert.equal(f.documentData.shareReady, '1');
  // Back to a fragment without the key: a message, the view unmounted, ready cleared.
  shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: '#s=1' });
  await shown;
  assert.equal(f.unmounts(), 1);
  assert.equal(f.documentData.shareReady, undefined);
  // Forward to the same key: it opens and renders again, not a follow of a view that is gone.
  shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&s=2` });
  await shown;
  assert.equal(f.rendered.length, 2);
  assert.deepEqual(f.followed, []);
});

void test('a section link opened in a new tab goes to the shell with the key, never to this frame’s own URL', async () => {
  const h = harness();
  const { accessToken } = await h.signIn();
  const key = await generateShareKey();
  const keyText = await exportShareKey(key);
  const created = await h.call('POST', '/api/links', {
    token: accessToken,
    json: { envelope: await encryptPayload({ meta: { title: 'Tabs' } }, key) },
  });
  const { id } = (await created.json()) as { id: string };
  const f = frame(h, id);
  const shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&v=1&s=1` });
  await shown;
  f.share.openFragment('s=3&sid=abc&key=other');
  assert.deepEqual(f.posted.at(-1), {
    message: { type: 'gnosis-open', fragment: `key=${keyText}&v=1&s=3&sid=abc` },
    origin: SHELL,
  });
});

void test('while a newer fragment is still loading, the reader’s place changes are dropped, so its v= is not undone', async () => {
  const h = harness();
  const { accessToken } = await h.signIn();
  const key = await generateShareKey();
  const keyText = await exportShareKey(key);
  const created = await h.call('POST', '/api/links', {
    token: accessToken,
    json: { envelope: await encryptPayload({ meta: { title: 'One' } }, key) },
  });
  const { id } = (await created.json()) as { id: string };
  await h.call('PUT', `/api/links/${id}/versions`, {
    token: accessToken,
    json: { envelope: await encryptPayload({ meta: { title: 'Two' } }, key) },
  });
  const f = frame(h, id);
  let shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&v=1&s=1` });
  await shown;
  const count = f.posted.length;
  shown = f.next();
  f.send({ type: 'gnosis-fragment', fragment: `#key=${keyText}&v=2&s=1` });
  // The view still shows v=1 and reports a move: nothing goes to the shell while v=2 loads.
  f.share.updateFragment('s=4');
  assert.equal(f.posted.length, count);
  await shown;
  assert.equal(f.rendered.at(-1)?.snapshot.meta?.title, 'Two');
});

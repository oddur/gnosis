import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { BrowserWindow, session, type WebFrameMain } from 'electron';
import { inlineScript } from '../lib/explanation-export-html';
import type { ExplanationSnapshot } from '../lib/explanation-snapshot';
import { encryptPayload, exportShareKey, generateShareKey, parseShareFragment } from '../lib/share-crypto';
import { PRIVATE_TITLE, contentDocument, readerParts, shellDocument } from '../share/worker/src/page-html';

/**
 * A shared link (`https://gnosis.to/e/<id>#key=…&s=2`), served as the Worker serves it (share/worker/src/page-html.ts)
 * on two stand-in origins: the shell frames the content page, which decrypts the snapshot and renders it with the
 * exported file's reader. Checks: the reader opens at the fragment's section, J writes the section back into the
 * shell's address bar with the key kept, a section link opened with a modifier opens the shell's page with the key, a
 * new fragment in the shell moves the reader, a section marked Viewed folds and opens again at `#s=`, the key never
 * reaches a server
 * (no request's URL or headers hold it), and neither page's policy refuses anything.
 */
const SHELL = 'https://gnosis.test';
const CONTENT = 'https://share.gnosis.test';
const ID = 'Ab3dEf6hIj9kLm2nOp5qRs';

export async function checkSharedReader(snapshot: ExplanationSnapshot, template: string, clientFile: string): Promise<void> {
  const key = await generateShareKey();
  const keyText = await exportShareKey(key);
  const envelope = await encryptPayload(snapshot, key);
  const hash = (text: string) => Promise.resolve(`'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`);
  const shell = await shellDocument({ id: ID, contentOrigin: CONTENT, preview: { title: PRIVATE_TITLE, description: null } }, hash);
  // Built by scripts/test-workbench.mjs from share/worker/src/client/content.ts, as the Worker's build makes it inert.
  const client = inlineScript(fs.readFileSync(clientFile, 'utf8').trim());
  const content = await contentDocument({ id: ID, contentOrigin: CONTENT, shellOrigin: SHELL, client, reader: readerParts(template) }, hash);

  // The stand-in server: every request it gets, with its headers.
  const requests: string[] = [];
  const partition = session.fromPartition('share-reader-check');
  const page = (doc: { html: string; csp: string }, extra: Record<string, string> = {}) =>
    new Response(doc.html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': doc.csp, ...extra } });
  partition.protocol.handle('https', (request) => {
    const url = new URL(request.url);
    // What goes over HTTP: browsers never send the fragment, though Electron hands the navigation's to the handler.
    requests.push(`${request.method} ${url.origin}${url.pathname}${url.search} ${JSON.stringify([...request.headers])} ${request.referrer}`);
    if (url.origin === SHELL && url.pathname === `/e/${ID}`) return page(shell, { 'X-Frame-Options': 'DENY' });
    if (url.origin === CONTENT && url.pathname === `/c/${ID}`) return page(content);
    if (url.origin === CONTENT && url.pathname === `/api/links/${ID}`)
      return Response.json({ id: ID, deleted: false, latest: 1, versions: [{ n: 1, size: envelope.ct.length, createdAt: '2026-12-01T00:00:00.000Z' }], preview: null });
    if (url.origin === CONTENT && url.pathname === `/api/links/${ID}/versions/1`) return Response.json(envelope);
    return new Response('not found', { status: 404 });
  });
  const win = new BrowserWindow({ width: 1440, height: 900, show: true, webPreferences: { session: partition, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  // New tabs the pages ask for, recorded and not opened.
  const newTabs: string[] = [];
  win.webContents.setWindowOpenHandler(({ url }) => {
    newTabs.push(url);
    return { action: 'deny' };
  });
  const policy: string[] = [];
  win.webContents.on('console-message', (event) => {
    if (/Content Security Policy|Refused to/i.test(event.message)) policy.push(event.message);
  });
  const frame = (): WebFrameMain | undefined => win.webContents.mainFrame.frames[0];
  const inFrame = async <T = unknown>(code: string): Promise<T | undefined> => {
    const target = frame();
    return target ? ((await target.executeJavaScript(code).catch(() => undefined)) as T) : undefined;
  };
  const shellHash = () => win.webContents.executeJavaScript('location.hash') as Promise<string>;
  const dump = async () =>
    JSON.stringify({
      shellHash: await shellHash(),
      frame: await inFrame("({ready:document.documentElement.dataset.shareReady,snapshot:document.documentElement.dataset.snapshotReady,error:document.documentElement.dataset.snapshotError,section:document.documentElement.dataset.readerSection,hash:location.hash,text:document.body.innerText.slice(0,300)})"),
      requests: requests.map((line) => line.slice(0, 120)),
      policy,
      newTabs,
    });
  const until = async (check: () => Promise<boolean>, label: string) => {
    const deadline = Date.now() + 30_000;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}: ${await dump()}`);
      await new Promise((resolve) => setTimeout(resolve, 50)); // timing-ok: poll
    }
  };
  try {
    await win.loadURL(`${SHELL}/e/${ID}#key=${keyText}&s=2`);
    await until(
      async () => (await inFrame("document.documentElement.dataset.shareReady==='1'&&document.documentElement.dataset.snapshotReady!==undefined&&document.documentElement.dataset.readerSection==='2'")) === true,
      'the shared link to open at section 2'
    );
    assert.equal(await inFrame('document.documentElement.dataset.snapshotError ?? ""'), '', 'the snapshot reads');
    assert.equal(
      await inFrame("document.querySelectorAll('[data-snapshot-section]').length"),
      snapshot.sections.length + (snapshot.overview ? 1 : 0),
      'every section renders'
    );
    assert.deepEqual(
      await inFrame<string[]>(`[...document.querySelectorAll('.snapshot-prose > h2')].slice(${snapshot.overview ? 1 : 0}).map(h=>h.textContent)`),
      snapshot.sections.map((section) => section.title),
      'the sections are the snapshot’s'
    );
    // The reader's frame never holds the key in its URL; the shell's title comes from the snapshot.
    assert.equal((await inFrame<string>('location.href'))?.includes(keyText), false, 'the frame’s URL has no key');
    await until(async () => (await win.webContents.executeJavaScript('document.title') as string).startsWith(snapshot.meta.title), 'the shell’s title');

    // J: the next section, written into the shell's fragment with the key kept.
    await inFrame("window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',bubbles:true}))");
    await until(async () => {
      const pairs = parseShareFragment(await shellHash());
      return pairs.get('key') === keyText && pairs.get('s') === '3';
    }, 'J to write s=3 into the shell’s fragment, key kept');
    // The reader scrolls inside its own box: the content page itself stays at its top, header in view.
    assert.equal(await inFrame('document.scrollingElement.scrollTop'), 0, 'the page itself does not scroll');
    // A section link opened with a modifier: the shell opens its own page there, key kept, not the frame's URL.
    await inFrame("document.querySelector('a[href^=\"#s=\"]').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,metaKey:true,button:0}))");
    await until(async () => newTabs.length > 0, 'the modified click to open a new tab');
    const tab = new URL(newTabs[0]);
    assert.equal(`${tab.origin}${tab.pathname}`, `${SHELL}/e/${ID}`, 'the shell’s page, not the frame’s');
    assert.equal(parseShareFragment(tab.hash).get('key'), keyText, 'with the key');
    assert.ok(parseShareFragment(tab.hash).has('s'), 'at the link’s section');
    // A new fragment in the shell's address bar: the reader follows without loading again.
    const loads = requests.length;
    await win.webContents.executeJavaScript(`location.hash=${JSON.stringify(`#key=${keyText}&s=1`)}`);
    await until(async () => (await inFrame("document.documentElement.dataset.readerSection==='1'")) === true, 'the reader to follow s=1');
    assert.equal(requests.length, loads, 'no new request for a section change');

    // Viewed: a section's checkbox folds it to its heading. The marks stay in the frame: in its own origin's storage
    // under opaque ids, or in memory where the browser gives it none. Either way no request carries them.
    const section = (n: number) => `document.querySelector('[data-snapshot-section="${n}"]')`;
    await until(async () => (await inFrame('document.documentElement.dataset.viewedStorage!==undefined')) === true, "the marks' ids to be ready");
    await inFrame(`${section(2)}.querySelector('[data-section-viewed]').click()`);
    await until(
      async () => (await inFrame(`${section(2)}.dataset.collapsed!==undefined&&document.querySelector('[data-viewed-progress]').dataset.sectionsViewed==='1'`)) === true,
      'a viewed section to fold in the shared reader'
    );
    const storage = await inFrame<string>('document.documentElement.dataset.viewedStorage');
    assert.ok(storage === 'local' || storage === 'memory', `the marks' store: ${storage}`);
    const stored = (await inFrame<string>('(()=>{try{return JSON.stringify({...localStorage})}catch{return ""}})()')) ?? '';
    for (const text of [snapshot.sections[1].title, snapshot.meta.repo, ...snapshot.sections.flatMap((s) => s.files.map((file) => file.path))])
      assert.equal(stored.includes(text), false, `"${text}" is not stored`);
    // `#s=` to the viewed section opens it.
    await win.webContents.executeJavaScript(`location.hash=${JSON.stringify(`#key=${keyText}&s=2`)}`);
    await until(
      async () => (await inFrame(`document.documentElement.dataset.readerSection==='2'&&${section(2)}.dataset.viewed==='all'&&${section(2)}.dataset.collapsed===undefined`)) === true,
      'the shell’s #s=2 to open the viewed section'
    );
    await inFrame(`${section(2)}.querySelector('[data-section-viewed]').click()`);
    await until(async () => (await inFrame(`${section(2)}.dataset.viewed==='none'`)) === true, 'the section to be unmarked');
    assert.equal(requests.length, loads, 'no request for Viewed marks');

    // The key reached no server, and the pages asked only for themselves, the link's metadata and its one version.
    assert.deepEqual(requests.filter((line) => line.includes(keyText) || line.includes(encodeURIComponent(keyText))), [], 'the key is in no request');
    assert.deepEqual(
      [...new Set(requests.map((line) => line.split(' ')[1]))].sort(),
      [`${CONTENT}/api/links/${ID}`, `${CONTENT}/api/links/${ID}/versions/1`, `${CONTENT}/c/${ID}`, `${SHELL}/e/${ID}`].sort(),
      'only the pages, the metadata and the version'
    );
    assert.deepEqual(policy, [], 'no policy violations');
  } finally {
    win.destroy();
    partition.protocol.unhandle('https');
  }
}

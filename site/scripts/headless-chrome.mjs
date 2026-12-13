// Starts a throwaway headless Chrome and drives it over the DevTools protocol. Used by the scripts that capture
// images for the homepage (showcase-thumbnails.mjs, before-after-captures.mjs).
//
// Needs Node 22 or later (for WebSocket) and Google Chrome. Set CHROME to use another Chrome or Chromium binary.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const chromeHelp = 'Set CHROME to a Chrome or Chromium binary.';

/**
 * Starts Chrome with a window of `viewport` CSS pixels at `scale` device pixels per CSS pixel, in the light theme.
 * Returns `send` (a DevTools command), `js` (evaluate in the page, awaiting a promise), `setViewport` and `close`.
 */
export async function launch(viewport, scale) {
  const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-captures-'));
  // The explanation is in a cross-origin iframe (share.gnosis.to). These flags keep it in the page's process and let
  // the script read its layout. They apply only to this throwaway profile.
  const proc = spawn(
    chrome,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--disable-web-security',
      '--disable-site-isolation-trials',
      '--disable-features=IsolateOrigins,site-per-process',
      '--hide-scrollbars',
      '--no-first-run',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  const wsUrl = await new Promise((resolve, reject) => {
    let text = '';
    proc.stderr.on('data', (chunk) => {
      text += chunk;
      const match = /ws:\/\/\S+/.exec(text);
      if (match) resolve(match[0]);
    });
    proc.on('error', (error) => reject(Error(`Could not start Chrome (${error.message}). ${chromeHelp}`)));
    proc.on('exit', () => reject(Error(`Chrome exited. ${chromeHelp}`)));
  });
  const targets = await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json`)).json();
  const ws = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve));
  let id = 0;
  const pending = new Map();
  // When Chrome or the connection goes away, fail every waiting command, so a script stops instead of hanging.
  let gone;
  const fail = (reason) => {
    gone ??= Error(reason);
    for (const request of pending.values()) request.reject(gone);
    pending.clear();
  };
  ws.addEventListener('close', () => fail('The connection to Chrome closed.'));
  ws.addEventListener('error', () => fail('The connection to Chrome failed.'));
  proc.on('exit', () => fail('Chrome exited.'));
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(Error(message.error.message));
    else request.resolve(message.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (gone) return reject(gone);
      pending.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const js = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? 'Script failed');
    return result.result.value;
  };
  const setViewport = (size, factor = scale) =>
    send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: factor, mobile: false });
  await setViewport(viewport);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  const close = async () => {
    ws.close();
    if (proc.exitCode === null) {
      const exited = new Promise((resolve) => proc.once('exit', resolve));
      proc.kill();
      await exited;
    }
    fs.rmSync(profile, { recursive: true, force: true });
  };
  return { send, js, setViewport, close };
}

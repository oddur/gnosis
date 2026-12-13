// Makes the "See it on real PRs" thumbnails (public/showcase/*.webp) from the public share links in
// src/data/showcase.json. For each example it opens the share link in headless Chrome, finds the diagram card whose
// title is `thumbnail.diagram` (or the Brief when that is not set), and saves that part of the page as WebP.
//
//   node scripts/showcase-thumbnails.mjs            every example
//   node scripts/showcase-thumbnails.mjs tokio      only examples whose repository contains "tokio"
//
// Needs Node 22 or later (for WebSocket) and Google Chrome. Set CHROME to use another Chrome or Chromium binary.
// The share pages are public explanations of public OSS PRs; the script sends nothing but the page requests.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(fs.readFileSync(path.join(root, 'src/data/showcase.json'), 'utf8'));
const outDir = path.join(root, 'public/showcase');
const only = process.argv[2];
/** Output widths in pixels: the lead card is about twice as wide as the others. */
const LEAD_WIDTH = 1200;
const WIDTH = 600;
const SCALE = 2;
/** The window is tall enough for the tallest diagram card, so the whole thumbnail is on screen. */
const VIEWPORT = { width: 1440, height: 2400 };
const chromeHelp = 'Set CHROME to a Chrome or Chromium binary.';

function thumbnailFile(example) {
  return `${example.repo.split('/')[1]}-${example.number}.webp`;
}

async function launch() {
  const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-thumbs-'));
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
      pending.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const js = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? 'Script failed');
    return result.result.value;
  };
  await send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, deviceScaleFactor: SCALE, mobile: false });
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
  return { send, js, close };
}

// Runs in the share page. Returns the page rectangle of the diagram's art, or of the top of the Brief. `keep` is the
// part of the width to keep, from the left, for a diagram too wide to read at thumbnail size. `withTitle` also keeps
// the diagram card's title and summary above the diagram.
const locate = (diagram, keep = 1, withTitle = false) => `(async () => {
  const frame = document.getElementById('reader');
  const doc = frame?.contentDocument;
  if (!doc) return { error: 'The explanation frame is not readable.' };
  // The thumbnail runs from the top of "from" to the bottom of "target".
  let target;
  let from;
  if (${JSON.stringify(diagram ?? null)}) {
    const card = [...doc.querySelectorAll('.explanation-diagram-card')].find(
      (card) => card.querySelector('.explanation-diagram-title')?.textContent.trim() === ${JSON.stringify(diagram ?? '')}
    );
    if (!card) return { error: 'No diagram card has the title ' + ${JSON.stringify(diagram ?? '')} };
    // An illustration's stage leaves out its caption and controls. withTitle keeps the card's title and summary.
    target = card.querySelector('.svg-illustration-stage') ?? card.querySelector('.explanation-diagram-art') ?? card;
    if (${withTitle}) from = card;
  } else {
    // The Brief: from its header (label, headline and summary) into its What changed list.
    from = doc.querySelector('.explanation-brief-header');
    if (!from) return { error: 'The explanation has no Brief.' };
    target = from.parentElement;
  }
  from ??= target;
  from.scrollIntoView({ block: 'start' });
  await new Promise((resolve) => setTimeout(resolve, 600));
  const outer = frame.getBoundingClientRect();
  const box = from.getBoundingClientRect();
  const width = Math.min(box.width * ${keep}, 1400);
  const bottom = target.getBoundingClientRect().bottom;
  // A Brief is long: keep its top, at the card's shape. Never past the bottom of the window.
  const wanted = ${diagram ? 'bottom - box.top' : 'Math.min(bottom - box.top, width * 0.5)'};
  const height = Math.min(wanted, innerHeight - (box.top + outer.top));
  if (height < wanted) return { error: 'The thumbnail is taller than the window. Make VIEWPORT taller.' };
  return { x: box.left + outer.left, y: box.top + outer.top, width, height };
})()`;

// Runs in the share page: true when the named diagram card (or the Brief) is there and every diagram has drawn.
const ready = (diagram) => `(() => {
  const doc = document.getElementById('reader')?.contentDocument;
  if (!doc) return false;
  const name = ${JSON.stringify(diagram ?? null)};
  const found = name
    ? [...doc.querySelectorAll('.explanation-diagram-title')].some((title) => title.textContent.trim() === name)
    : !!doc.querySelector('.explanation-brief-header');
  const arts = [...doc.querySelectorAll('.explanation-diagram-art')];
  return found && arts.every((art) => art.querySelector('svg, img, canvas') || art.textContent.trim());
})()`;

const browser = await launch();
fs.mkdirSync(outDir, { recursive: true });
let failed = false;
try {
  for (const [index, example] of data.examples.entries()) {
    if (only && !example.repo.includes(only)) continue;
    await browser.send('Page.navigate', { url: example.shareUrl });
    const deadline = Date.now() + 30000;
    while (!(await browser.js(ready(example.thumbnail?.diagram)).catch(() => false))) {
      if (Date.now() > deadline) throw Error(`${example.repo}: the explanation did not load in 30 s.`);
      await pause(500);
    }
    await pause(1500);
    const box = await browser.js(
      locate(example.thumbnail?.diagram, example.thumbnail?.keepWidth, example.thumbnail?.withTitle)
    );
    if (box.error) {
      console.error(`${example.repo}: ${box.error}`);
      failed = true;
      continue;
    }
    const width = index === 0 ? LEAD_WIDTH : WIDTH;
    const shot = await browser.send('Page.captureScreenshot', {
      format: 'webp',
      quality: 82,
      clip: { ...box, scale: width / (box.width * SCALE) },
    });
    const file = path.join(outDir, thumbnailFile(example));
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    console.log(`${path.relative(root, file)}  ${Math.round(fs.statSync(file).size / 1024)} KB`);
  }
} finally {
  await browser.close();
}
if (failed) process.exitCode = 1;

// Makes the "See it on real PRs" thumbnails (public/showcase/*.webp) from the public share links in
// src/data/showcase.json. For each example it opens the share link in headless Chrome, finds the diagram card whose
// title is `thumbnail.diagram` (or the Brief when that is not set), and saves that part of the page as WebP.
//
//   node scripts/showcase-thumbnails.mjs            every example
//   node scripts/showcase-thumbnails.mjs tokio      only examples whose repository contains "tokio"
//
// Needs Node 22 or later (for WebSocket) and Google Chrome. Set CHROME to use another Chrome or Chromium binary.
// The share pages are public explanations of public OSS PRs; the script sends nothing but the page requests.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { launch } from './headless-chrome.mjs';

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

function thumbnailFile(example) {
  return `${example.repo.split('/')[1]}-${example.number}.webp`;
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

const browser = await launch(VIEWPORT, SCALE);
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

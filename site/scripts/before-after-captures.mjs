// Makes the before-and-after images for the homepage (public/before-after/*.webp): the GitHub Files changed page of a
// public PR, and the Brief of its shared Gnosis explanation. src/data/before-after.json names the PR, and
// src/data/showcase.json gives its links. The script also writes the PR's file and line counts, from the GitHub API,
// into before-after.json, so the label matches the images.
//
//   node scripts/before-after-captures.mjs
//
// Each side has a wide image (the desktop page) and a narrow image (the phone page, a tighter crop that stays
// readable), each at 2x and 1x. Needs Node 22 or later and Google Chrome (see headless-chrome.mjs). The script opens
// only public pages, signed out, and sends nothing but the page requests.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { launch } from './headless-chrome.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataFile = path.join(root, 'src/data/before-after.json');
const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
const showcase = JSON.parse(fs.readFileSync(path.join(root, 'src/data/showcase.json'), 'utf8'));
const example = showcase.examples.find((item) => item.repo === data.repo && item.number === data.number);
if (!example) throw Error(`${data.repo} #${data.number} is not in showcase.json.`);
const outDir = path.join(root, 'public/before-after');
const SCALE = 2;
/**
 * The two layouts. `width` is the browser window in CSS pixels, `height` the part of the page to keep, and `shown` the
 * widest that the homepage shows the image. The wide image is the desktop page in a column about half as wide, so a
 * 1280px window gives the long diff of a desktop. The narrow image is a phone layout at about its real size: the diff
 * header and first hunk, or the Brief title and What changed.
 */
const LAYOUTS = {
  wide: { width: 1280, height: 1120, shown: 640 },
  narrow: { width: 420, height: 640, shown: 420 },
};

const response = await fetch(`https://api.github.com/repos/${data.repo}/pulls/${data.number}`, {
  headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'gnosis-site-captures' },
});
if (!response.ok) throw Error(`GitHub API: ${response.status} ${response.statusText}`);
const pr = await response.json();

// Runs in the GitHub page: the top of the PR title (wide) or of the first file's diff (narrow), in page pixels.
const githubTop = (narrow) => `(() => {
  const target = ${narrow} ? document.querySelector('.file.js-file') : (document.querySelector('main h1') ?? document.querySelector('h1'));
  if (!target) return null;
  return target.getBoundingClientRect().top + scrollY;
})()`;
const githubReady = `!!document.querySelector('.file.js-file .blob-code')`;

// Runs in the share page: the top of the Brief, in page pixels. The explanation is in a frame (see headless-chrome.mjs).
const briefTop = `(() => {
  const frame = document.getElementById('reader');
  const header = frame?.contentDocument?.querySelector('.explanation-brief-header');
  if (!header) return null;
  return header.getBoundingClientRect().top + frame.getBoundingClientRect().top + scrollY;
})()`;
const briefReady = `!!document.getElementById('reader')?.contentDocument?.querySelector('.explanation-brief-header')`;

const sides = [
  { name: 'github', url: `${example.url}/files`, ready: githubReady, top: githubTop, margin: 16 },
  { name: 'brief', url: example.shareUrl, ready: briefReady, top: () => briefTop, margin: 12 },
];

const browser = await launch({ ...LAYOUTS.wide, height: 2400 }, SCALE);
fs.mkdirSync(outDir, { recursive: true });
try {
  for (const side of sides) {
    for (const [layout, size] of Object.entries(LAYOUTS)) {
      await browser.setViewport({ width: size.width, height: 2400 });
      // A blank page first, so the ready check below never sees the page of the last capture.
      await browser.send('Page.navigate', { url: 'about:blank' });
      await browser.send('Page.navigate', { url: side.url });
      const deadline = Date.now() + 40000;
      while (!(await browser.js(side.ready).catch(() => false))) {
        if (Date.now() > deadline) throw Error(`${side.url}: the page did not load in 40 s.`);
        await pause(500);
      }
      // Let late layout (fonts, diagrams, GitHub's lazy parts) settle.
      await pause(2500);
      const top = await browser.js(side.top(layout === 'narrow'));
      if (top === null) throw Error(`${side.url}: could not find where to start the ${layout} image.`);
      const clip = { x: 0, y: Math.max(0, top - side.margin), width: size.width, height: size.height };
      // Two files: sharp at 2x the shown width, and 1x for small screens and slow links.
      for (const [suffix, density] of [
        ['', 2],
        ['-small', 1],
      ]) {
        const factor = (size.shown * density) / (size.width * SCALE);
        const shot = await browser.send('Page.captureScreenshot', {
          format: 'webp',
          quality: 78,
          captureBeyondViewport: true,
          clip: { ...clip, scale: factor },
        });
        const file = path.join(outDir, `${side.name}-${layout}${suffix}.webp`);
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        console.log(`${path.relative(root, file)}  ${Math.round(fs.statSync(file).size / 1024)} KB`);
      }
    }
  }
} finally {
  await browser.close();
}

data.files = pr.changed_files;
data.additions = pr.additions;
data.deletions = pr.deletions;
data.capturedAt = new Date().toISOString().slice(0, 10);
fs.writeFileSync(dataFile, JSON.stringify(data, null, 2) + '\n');
console.log(`${path.relative(root, dataFile)}: ${pr.changed_files} files, +${pr.additions} −${pr.deletions}`);

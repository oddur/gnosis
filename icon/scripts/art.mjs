// SVG masters have no type dependencies. Both brackets turn about the pupil at (0, 0).
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
// Ink's strong foregrounds and dark card surface. The mark stays neutral in both themes.
export const ink = '#131316',
  chalk = '#f6f6f7',
  graphite = '#222225';
export const themes = { light: [ink, ink], dark: [chalk, chalk], white: ['#fff', '#fff'], black: ['#000', '#000'] };
function contents(name) {
  return readFileSync(new URL(`../brand/${name}.svg`, import.meta.url), 'utf8')
    .trim()
    .replace(/^<svg[^>]*>|<\/svg>$/g, '')
    .trim();
}
export const mark = contents('mark');
export const pupil = mark.match(/<circle[^>]*\/>/)[0];
export const brackets = mark.replace(pupil, '').trim();
export const letters = contents('wordmark');
export const group = (attributes, body) => `<g ${attributes}>${body}</g>`;
export const place = (x, y, scale, fill, body) =>
  group(`fill="${fill}" transform="translate(${x} ${y}) scale(${scale})"`, body);
export const svg = (width, height, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n${body}\n</svg>\n`;
export const symbol = (x, y, width, color) => place(x, y, width / 160, color, mark);
export const lockup = (color, text) =>
  svg(590, 145, symbol(80, 67, 160, color) + place(171, 0, 419 / 425, text, letters));
export function save(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}
export function render(art, size, format = 'png') {
  return execFileSync('rsvg-convert', ['--format', format, '--width', String(size)], {
    input: art,
    maxBuffer: 32 * 1024 * 1024,
  });
}

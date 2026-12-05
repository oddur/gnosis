import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

/**
 * The side-stripe ban (DESIGN.md, No side-stripe indicators): no row, card, line or box marks its state, status or
 * selection with a thin coloured bar down one edge. That covers one-sided borders, edge-only inset shadows, and
 * gradient rails, in CSS and in CSS written inside TS, TSX and Astro files. Selection and current rows use a full tint
 * (with an even ring), status uses words and icons, code gutters tint the whole line-number cell.
 *
 * 1px neutral dividers between panes and columns are structure, not indicators: those the patterns below catch are
 * listed in ALLOWED, each with its reason. An entry that no longer matches anything fails, so the list stays honest.
 */
const root = path.resolve(__dirname, '..');
const DIRS = ['src', 'components', 'lib', 'site/src'];
const SKIP = new Set(['src/assets']);
const EXTENSIONS = /\.(css|tsx?|mjs|astro)$/;

/** Each pattern finds one shape of side stripe. */
const PATTERNS: { name: string; pattern: RegExp }[] = [
  // box-shadow: inset 3px 0 0 <colour> (or -3px for the right edge): a bar drawn by an edge-only inset shadow.
  { name: 'edge inset shadow', pattern: /inset\s+-?(?:[1-9]\d*(?:\.\d+)?|0?\.\d+)(?:px|rem|em)\s+0(?:px)?\s+0(?:px)?/ },
  // border-left: 2px …, border-inline-start-width: 3px, and the right-hand and end-side equivalents.
  {
    name: 'one-sided border of 2px or more',
    pattern: /border-(?:left|right|inline-start|inline-end)(?:-width)?\s*:\s*(?:[2-9]|[1-9]\d+)(?:\.\d+)?px/,
  },
  // A one-sided border's colour set on its own, which is how a transparent rule turns into a coloured bar.
  { name: 'one-sided border colour', pattern: /border-(?:left|right|inline-start|inline-end)-color\s*:/ },
  // Tailwind: border-l-2, border-s-4, border-l-[3px], and an arbitrary inset shadow on one edge.
  { name: 'Tailwind one-sided border', pattern: /\bborder-[lrse]-(?:[2-9]|\[)/ },
  { name: 'Tailwind edge inset shadow', pattern: /shadow-\[inset_-?[1-9]\d*px_0/ },
  // A rail painted as a thin, tall background layer: background-size: 2px 100% (or a calc() height).
  { name: 'background rail', pattern: /background-size\s*:\s*[1-4]px\s+(?:100%|calc\()/ },
  // A rail painted as a gradient: linear-gradient(to right, <colour> 0 2px, transparent 2px).
  {
    name: 'gradient rail',
    pattern: /linear-gradient\(\s*to (?:right|left)\s*,[^;]*?\s0\s+[1-9]\d*px\s*,\s*transparent\s+[1-9]\d*px/,
  },
];

/** Matches the patterns may make that are not indicators: where, what, and why. */
const ALLOWED: { file: string; line: string; reason: string }[] = [
  {
    file: 'src/globals.css',
    line: 'border-left-color: oklch(0.7 0.02 65 / 24%);',
    reason:
      'Education notes: the dark theme’s colour for the 1px muted margin rule, a neutral divider beside an aside.',
  },
  {
    file: 'src/globals.css',
    line: 'border-right-color: oklch(0.65 0.012 65 / 10%);',
    reason: 'Newspaper article grid: the dark theme’s colour for the 1px neutral column divider.',
  },
  {
    file: 'src/globals.css',
    line: '.timeline-separator[data-tone=gap] { width:0; background:none; border-left:2px dashed',
    reason:
      'Feedback timeline: the dashed stretch of the connector line between nodes, drawn on a zero-width element away from any edge; a connector, not a row’s edge.',
  },
];

function* sources(dir: string): Generator<string> {
  const full = path.join(root, ...dir.split('/'));
  if (!fs.existsSync(full)) return;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (SKIP.has(rel) || entry.name === 'node_modules' || entry.name === 'dist') continue;
    if (entry.isDirectory()) yield* sources(rel);
    else if (EXTENSIONS.test(entry.name)) yield rel;
  }
}

/**
 * A bar drawn by a pseudo-element: a `::before` or `::after` pinned to the left or right edge (`left:0`, `right:0`, or an
 * `inset` whose left or right value is 0 while the other is auto) and at most 4px wide.
 */
const BLOCK = /([^{}]*)\{([^{}]*)\}/g;
function pseudoBar(body: string) {
  const width = /(?:^|[;\s])width\s*:\s*([\d.]+)px/.exec(body);
  if (!width || Number(width[1]) > 4) return false;
  if (/(?:^|[;\s])(?:left|right|inset-inline-start|inset-inline-end)\s*:\s*0(?:px)?\s*(?:;|$)/.test(body)) return true;
  const inset = /(?:^|[;\s])inset\s*:\s*([^;]+)/.exec(body)?.[1].trim().split(/\s+/);
  return (
    !!inset &&
    inset.length === 4 &&
    ((inset[1] === 'auto' && /^0(px)?$/.test(inset[3])) || (inset[3] === 'auto' && /^0(px)?$/.test(inset[1])))
  );
}

/** Every side-stripe match: file, line number, the pattern's name, and the line. */
function findSideStripes(files: Iterable<[file: string, text: string]>) {
  const found: { file: string; line: number; name: string; text: string }[] = [];
  for (const [file, text] of files) {
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      for (const { name, pattern } of PATTERNS)
        if (pattern.test(line)) found.push({ file, line: i + 1, name, text: line.trim() });
    });
    for (const block of text.matchAll(BLOCK))
      if (/::?(?:before|after)\b/.test(block[1]) && pseudoBar(block[2])) {
        const at = text.slice(0, block.index + block[1].length).split('\n').length;
        found.push({ file, line: at, name: 'pseudo-element edge bar', text: lines[at - 1].trim() });
      }
  }
  return found;
}

const allowedEntry = (match: { file: string; text: string }) =>
  ALLOWED.find((entry) => entry.file === match.file && match.text.includes(entry.line));

void test('no source draws a side-stripe indicator (DESIGN.md, No side-stripe indicators)', () => {
  const files: [string, string][] = [];
  for (const dir of DIRS)
    for (const file of sources(dir)) files.push([file, fs.readFileSync(path.join(root, ...file.split('/')), 'utf8')]);
  assert.ok(files.length > 100, `the scan reads the sources (${files.length} files)`);
  const found = findSideStripes(files);
  const offenders = found
    .filter((match) => !allowedEntry(match))
    .map((m) => `${m.file}:${m.line}: ${m.name}: ${m.text.slice(0, 140)}`);
  assert.deepEqual(
    offenders,
    [],
    `Side-stripe indicators are banned. Use a full-row tint with an even ring, a status word or icon, or a tinted line-number cell (DESIGN.md):\n${offenders.join('\n')}`
  );
  const stale = ALLOWED.filter((entry) => !found.some((match) => allowedEntry(match) === entry)).map(
    (entry) => `${entry.file}: ${entry.line}`
  );
  assert.deepEqual(stale, [], `Allow-list entries that match nothing any more; remove them:\n${stale.join('\n')}`);
});

void test('the patterns catch each shape of stripe and pass the approved treatments', () => {
  const caught = (line: string) => findSideStripes([['x.css', line]]).length > 0;
  for (const line of [
    '.row[aria-current=true] { box-shadow:inset 2px 0 0 var(--primary); }',
    '.header { box-shadow: inset 3px 0 0 var(--file-status); }',
    '.end { box-shadow: inset -2px 0 0 var(--ring); }',
    '.nav a { border-left: 2px solid transparent; }',
    '.quote { border-inline-start: 3px solid var(--blue); }',
    '.removed { border-inline-start:2px solid var(--color-info); }',
    '.nav a[aria-current=page] { border-left-color: var(--blue); }',
    '<div className="border-l-2 border-primary">',
    '<div className="border-l-[3px] border-primary">',
    '<div className="shadow-[inset_2px_0_0_var(--ring)]">',
    'background-image: linear-gradient(to right, var(--code-ring) 0 2px, transparent 2px);',
    '.callout::before {\n  content: "";\n  position: absolute;\n  left: 0;\n  top: 0;\n  bottom: 0;\n  width: 2px;\n  background: var(--ring);\n}',
    ".handle::after { content:'';position:absolute;inset:0 auto 0 0;width:2px;background:var(--ring); }",
    '[data-column-number][data-scope-rail] { background-image: linear-gradient(red, red); background-size: 2px 100%; }',
    '[data-scope-rail=start] { background-size: 2px calc(100% - 0.5lh + 1px), 7px 2px; }',
  ])
    assert.ok(caught(line), `caught: ${line}`);
  for (const line of [
    '.row[aria-current=true] { background:var(--accent); box-shadow:inset 0 0 0 1px var(--ring); }',
    '.pane { border-left:1px solid var(--border); }',
    '.pane { border-left:0; }',
    '.box { border:1px solid var(--line); }',
    '.focus { outline:2px solid var(--ring); outline-offset:-2px; }',
    '<blockquote className="border-l border-border pl-4">',
    '.cell { background-image: linear-gradient(rgb(47 85 212 / 12%), rgb(47 85 212 / 12%)); }',
    '.underline { box-shadow: inset 0 -2px 0 var(--ring); }',
    ".split::after { content:'';position:absolute;inset:0 auto 0 50%;width:2px;translate:-50% 0;background:var(--ring); }",
    '.node::before { content:""; position:absolute; left:15.5px; top:24px; width:1px; background:var(--border); }',
    '.fill::after { content:""; position:absolute; inset:0; background:var(--accent); }',
    '[data-since-line] { background-size: 8px 8px, auto; }',
  ])
    assert.ok(!caught(line), `passed: ${line}`);
});

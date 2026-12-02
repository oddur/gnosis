#!/usr/bin/env node
// Fails when a test waits a fixed time: on a slow runner the wait is too short, and the check fails at random.
// Tests wait for a state instead: a condition the page reports, or `waitSettled` (AGENTS.md, "Tests wait for a state,
// never for time"). It scans tests/**/*.ts and *.tsx, outside tests/fixtures, for:
//
//   - a call to `sleep(…)`, or to a helper the file defines as a timer promise (`const pause = (ms) => new Promise(…)`,
//     also a multi-line `function`);
//   - an inline timer promise: `new Promise((r) => setTimeout(r, 300))` or `setTimeout(() => r(x), 300)`, also over
//     several lines and inside page code in a string;
//   - a call to `setTimeout` from node:timers/promises;
//   - an animation-frame wait: `new Promise((r) => requestAnimationFrame(r))` or nested `requestAnimationFrame` calls;
//   - `waitForTimeout(…)`.
//
// A line is allowed when it, or the line above it, carries `timing-ok: <reason>`. The reasons in use:
//
//   - `timing-ok: poll` on the interval of a loop that re-checks a condition until it holds, with a backstop, such as a
//     `wait(code)` helper's `await sleep(40)`. The interval is not what the test asserts on.
//   - `timing-ok: measure` on frame waits that a performance measurement counts (reported through tests/perf-budget.ts).
//
// Existing waits are being removed, so scripts/test-timing-baseline.json holds each file's count, which may only go down:
// the check fails when a file has more than its baseline, and a file without an entry may have none.
//
//   node scripts/check-test-timing.mjs            # check (npm run check:test-timing; npm test runs it too)
//   node scripts/check-test-timing.mjs --list     # every counted line
//   node scripts/check-test-timing.mjs --update   # lower the baseline to the current counts; never raises one
import console from 'node:console';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(self), '..');
export const BASELINE_FILE = 'scripts/test-timing-baseline.json';
/** This check's own unit test, whose samples are waits on purpose. */
const OWN_TEST = 'tests/check-test-timing.test.ts';

/** A comment that allows a timed wait on its line, or on the next line when it stands alone. */
const ALLOW = /timing-ok:\s*\w/;
/** An optional `globalThis.` or `window.` before a timer. */
const GLOBAL = String.raw`(?:(?:globalThis|window|self)\.)?`;
/** A promise executor's first parameter, `r` or `(resolve: () => void, reject)`; group 1 is its name. */
const EXECUTOR = String.raw`new Promise\s*(?:<[^>]*>)?\s*\(\s*(?:async\s*)?\(?\s*(\w+)\s*(?::[^,)]*)?(?:,\s*\w+\s*(?::[^,)]*)?)?\)?\s*=>\s*\{?\s*`;
/**
 * A timer promise, also over several lines: `new Promise((r) => setTimeout(r, 300))`,
 * `new Promise((resolve) => { setTimeout(() => resolve(value), ms); })`. Group 2 is the delay.
 */
const TIMER_PROMISE = new RegExp(
  `${EXECUTOR}${GLOBAL}setTimeout\\(\\s*(?:\\1|\\(\\s*\\)\\s*=>\\s*\\{?\\s*\\1\\([^()]*\\)\\s*;?\\s*\\}?)\\s*,\\s*([^)]*?)\\s*\\)`,
  'g'
);
/** `new Promise(r => requestAnimationFrame(r))` and `requestAnimationFrame(() => requestAnimationFrame(…))`. */
const FRAME_WAIT = new RegExp(
  `${EXECUTOR}${GLOBAL}requestAnimationFrame\\(\\s*\\1\\s*\\)|requestAnimationFrame\\(\\s*(?:\\(\\s*\\)|\\w+|\\(\\s*\\w+\\s*\\))\\s*=>\\s*\\{?\\s*${GLOBAL}requestAnimationFrame\\(`,
  'g'
);
const WAIT_FOR_TIMEOUT = /\bwaitForTimeout\(/g;
/**
 * What comes right before a timer promise that is a helper's whole body: `const pause = (ms) =>`,
 * `function sleep(ms: number) { return`. Groups: the name and parameters of an arrow function (1, 2 or 3), or of a
 * function declaration (4, 5).
 */
const HELPER_HEAD =
  /(?:\b(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:<[^>]*>)?\s*(?:\(([^)]*)\)|(\w+))\s*(?::[^=]+?)?=>\s*\{?|\bfunction\s+(\w+)\s*(?:<[^>]*>)?\(([^)]*)\)\s*(?::[^{]+)?\{)\s*(?:return\s+)?(?:await\s+)?$/;
/** `import { setTimeout as delay } from 'node:timers/promises'`, `import * as timers from 'timers/promises'`. */
const TIMERS_IMPORT = /import\s+([^;]+?)\s+from\s+['"](?:node:)?timers\/promises['"]/g;

const isComment = (line) => /^\s*(\/\/|\/?\*)/.test(line);
const escape = (name) => name.replace(/\$/g, '\\$');

/** The local names a file calls `setTimeout` from node:timers/promises by: `delay(` for a named import, `timers.setTimeout(`. */
function timersPromiseCalls(source) {
  const calls = [];
  for (const [, clause] of source.matchAll(TIMERS_IMPORT)) {
    const named = /\{([^}]*)\}/.exec(clause)?.[1];
    const local = named && /\bsetTimeout(?:\s+as\s+([\w$]+))?\b/.exec(named);
    if (local) calls.push(local[1] ?? 'setTimeout');
    const whole = /^(?:\*\s+as\s+)?([\w$]+)/.exec(clause.trim().replace(/^type\s+/, ''))?.[1];
    if (whole && !clause.trim().startsWith('{')) calls.push(`${whole}.setTimeout`);
  }
  return calls;
}

/**
 * The fixed-time waits in one file's source, as `{ line, kind, text }` (1-based lines). A helper whose whole body is a
 * timer promise with its parameter as the delay, such as `const sleep = (ms) => new Promise(…)`, is not a wait; its
 * calls are. Matches may span lines; a match counts on the line it starts on.
 */
export function timedWaits(source) {
  const lines = source.split(/\r?\n/);
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (index) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid] <= index) low = mid;
      else high = mid - 1;
    }
    return low;
  };

  const helpers = new Set(['sleep']);
  /** [start, end) of each helper's timer promise. */
  const helperSpans = [];
  for (const match of source.matchAll(TIMER_PROMISE)) {
    const head = HELPER_HEAD.exec(source.slice(Math.max(0, match.index - 300), match.index));
    if (!head) continue;
    const name = head[1] ?? head[4];
    const params = (head[2] ?? head[3] ?? head[5] ?? '')
      .split(',')
      .map((param) => /^\s*(?:\.\.\.)?([\w$]+)/.exec(param)?.[1])
      .filter(Boolean);
    const delay = match[2].match(/[A-Za-z_$][\w$]*/g) ?? [];
    if (!delay.some((word) => params.includes(word))) continue;
    helpers.add(name);
    helperSpans.push([match.index, match.index + match[0].length]);
  }
  const inHelper = (index) => helperSpans.some(([start, end]) => index >= start && index < end);
  const names = [...helpers].map(escape).join('|');
  const timerCalls = timersPromiseCalls(source).map((name) => name.split('.').map(escape).join('\\.'));
  /** @type {[string, RegExp][]} */
  const patterns = [
    ['sleep', new RegExp(`(?<![\\w.$])(?<!function\\s+)(?:${names})\\(`, 'g')],
    ['timer promise', TIMER_PROMISE],
    ['animation frames', FRAME_WAIT],
    ['waitForTimeout', WAIT_FOR_TIMEOUT],
    ...(timerCalls.length ? [['timers/promises', new RegExp(`(?<![\\w.$])(?:${timerCalls.join('|')})\\(`, 'g')]] : []),
  ];

  const waits = [];
  for (const [kind, pattern] of patterns)
    for (const match of source.matchAll(pattern)) {
      if (kind === 'timer promise' && inHelper(match.index)) continue;
      const index = lineOf(match.index);
      const line = lines[index];
      if (isComment(line)) continue;
      if (ALLOW.test(line) || (index > 0 && isComment(lines[index - 1]) && ALLOW.test(lines[index - 1]))) continue;
      waits.push({ line: index + 1, kind, text: line.trim() });
    }
  return waits.sort((a, b) => a.line - b.line);
}

/** Every test source file, relative to the repository root with `/`, sorted. */
export function testFiles(dir = path.join(root, 'tests')) {
  const files = [];
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      const relative = path.relative(root, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (relative !== 'tests/fixtures' && entry.name !== 'node_modules') walk(full);
      } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') && relative !== OWN_TEST)
        files.push(relative);
    }
  };
  walk(dir);
  return files.sort();
}

/** `{ file: [waits] }` for every test file with at least one wait. */
export function scanTests(files = testFiles()) {
  const found = {};
  for (const file of files) {
    const waits = timedWaits(fs.readFileSync(path.join(root, file), 'utf8'));
    if (waits.length) found[file] = waits;
  }
  return found;
}

/**
 * Compares the counts with the baseline. `over` lists each file with more waits than its baseline allows (a file
 * without an entry allows none); `lower` lists each file whose count went down, so the baseline can follow.
 */
export function compareWithBaseline(found, baseline) {
  const over = [];
  const lower = [];
  for (const [file, waits] of Object.entries(found)) {
    const allowed = baseline[file] ?? 0;
    if (waits.length > allowed) over.push({ file, count: waits.length, allowed, waits });
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const now = found[file]?.length ?? 0;
    if (now < allowed) lower.push({ file, count: now, allowed });
  }
  return { over, lower };
}

/** The baseline lowered to the current counts: no entry rises, and none is added. Files with no waits drop out. */
export function loweredBaseline(found, baseline) {
  const next = {};
  for (const [file, allowed] of Object.entries(baseline)) {
    const now = Math.min(found[file]?.length ?? 0, allowed);
    if (now > 0) next[file] = now;
  }
  return next;
}

export function readBaseline(file = path.join(root, BASELINE_FILE)) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}

const sortedJson = (counts) =>
  JSON.stringify(Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))), null, 2) + '\n';

function main() {
  const found = scanTests();
  const baselinePath = path.join(root, BASELINE_FILE);
  const baseline = readBaseline(baselinePath);
  if (process.argv.includes('--list')) {
    for (const [file, waits] of Object.entries(found))
      for (const wait of waits) console.log(`${file}:${wait.line}  ${wait.kind}  ${wait.text.slice(0, 160)}`);
  }
  if (process.argv.includes('--update')) {
    fs.writeFileSync(baselinePath, sortedJson(loweredBaseline(found, baseline)));
    console.log(`Lowered ${BASELINE_FILE} to the current counts.`);
  }
  const { over, lower } = compareWithBaseline(found, baseline);
  const total = Object.values(found).reduce((sum, waits) => sum + waits.length, 0);
  if (lower.length && !process.argv.includes('--update'))
    console.log(
      `${lower.length} files have fewer timed waits than ${BASELINE_FILE} allows; \`node scripts/check-test-timing.mjs --update\` lowers it.`
    );
  if (!over.length) {
    console.log(`Timed waits in tests: ${total}, none above the baseline.`);
    return;
  }
  console.error(
    'These tests wait a fixed time (sleep, a timer promise, animation frames or waitForTimeout). Wait for a condition\n' +
      'or `waitSettled` instead (AGENTS.md). A poll interval inside a loop that re-checks a condition is fine: mark it\n' +
      '`// timing-ok: poll`.\n'
  );
  for (const { file, count: n, allowed, waits } of over) {
    console.error(`${file}: ${n} timed waits, ${allowed} allowed by ${BASELINE_FILE}`);
    for (const wait of waits) console.error(`  ${file}:${wait.line}  ${wait.kind}  ${wait.text.slice(0, 160)}`);
  }
  process.exitCode = 1;
}

/** Whether node was asked to run this file, also through a symlinked path such as a linked node_modules. */
function isMain() {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(self);
  } catch {
    return false;
  }
}

if (isMain()) main();

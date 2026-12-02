#!/usr/bin/env node
// Fails when a test waits a fixed time: on a slow runner the wait is too short, and the check fails at random.
// Tests wait for a state instead: a condition the page reports, or `waitSettled` (AGENTS.md, "Tests wait for a state,
// never for time"). It scans tests/**/*.ts and *.tsx, outside tests/fixtures, for:
//
//   - a call to `sleep(…)`, or to a helper whose whole body is a timer promise or a frame wait
//     (`const pause = (ms) => new Promise(…)`, also a multi-line `function`); a fixed-delay helper's definition too;
//   - an inline timer promise: `new Promise((r) => setTimeout(r, 300))` or `setTimeout(() => r(x), 300)`, also over
//     several lines and inside page code in a string;
//   - a call to `setTimeout` from node:timers/promises;
//   - an animation-frame wait: `new Promise((r) => requestAnimationFrame(r))` or nested `requestAnimationFrame` calls;
//   - `waitForTimeout(…)`.
//
// A wait is allowed when a line it covers, or a comment line above it, carries `timing-ok: <reason>`. On a helper's
// definition, the mark allows the helper and its calls. The reasons in use:
//
//   - `timing-ok: poll` on the interval of a loop that re-checks a condition until it holds, with a backstop, such as a
//     `wait(code)` helper's `await sleep(40)`. The interval is not what the test asserts on.
//   - `timing-ok: measure` on frame waits that a performance measurement counts (reported through tests/perf-budget.ts).
//   - `timing-ok: latency` on a fake's simulated latency that no check waits on.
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
const EXECUTOR_AT_END = new RegExp(`${EXECUTOR}$`);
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
 * The fixed-time waits in one file's source, as `{ line, kind, text }` (1-based lines). Matches may span lines; a match
 * counts on the line it starts on, and `timing-ok` on any line it covers, or on a comment line above it, allows it.
 *
 * A helper whose whole body is one timer promise or frame wait (`const sleep = (ms) => new Promise(…)`,
 * `const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`) makes each of its
 * calls a wait. Its definition is not a wait when the delay is its parameter, and is one when the delay is fixed. A
 * helper whose definition is marked `timing-ok` (a fake's simulated latency) is allowed with all its calls.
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
  /** Whether `timing-ok` is on a line from `start` to `end`, or on a comment line right above it. */
  const allowed = (start, end) => {
    const first = lineOf(start);
    const last = lineOf(Math.max(start, end - 1));
    if (first > 0 && isComment(lines[first - 1]) && ALLOW.test(lines[first - 1])) return true;
    for (let i = first; i <= last; i++) if (ALLOW.test(lines[i])) return true;
    return false;
  };

  /** Each helper's name and the kind of wait its calls are. */
  const helpers = new Map([['sleep', 'sleep']]);
  /** [start, end) of each helper body that is not itself a wait: its delay is the helper's parameter. */
  const notWaits = [];
  for (const [kind, pattern] of [
    ['sleep', TIMER_PROMISE],
    ['animation frames', FRAME_WAIT],
  ])
    for (const match of source.matchAll(pattern)) {
      const from = Math.max(0, match.index - 300);
      // A nested frame wait matches inside its promise: `new Promise((r) => requestAnimationFrame(() => …`.
      const prefix = source.slice(from, match.index).replace(EXECUTOR_AT_END, '');
      const head = HELPER_HEAD.exec(prefix);
      if (!head) continue;
      const name = head[1] ?? head[4];
      const end = match.index + match[0].length;
      // A body in braces must end right after the promise; otherwise the helper does more than wait (a capture that
      // waits and then takes a screenshot), and only that wait counts.
      if (
        /\{\s*(?:return\s+)?(?:await\s+)?$/.test(head[0]) &&
        !/^\w*[\s);]*(?:\}[\s);]*)?\}/.test(source.slice(end, end + 80))
      )
        continue;
      if (allowed(from + head.index, end)) {
        helpers.delete(name);
        continue;
      }
      helpers.set(name, kind);
      if (kind !== 'sleep') continue;
      const params = (head[2] ?? head[3] ?? head[5] ?? '')
        .split(',')
        .map((param) => /^\s*(?:\.\.\.)?([\w$]+)/.exec(param)?.[1])
        .filter(Boolean);
      const delay = match[2].match(/[A-Za-z_$][\w$]*/g) ?? [];
      if (delay.some((word) => params.includes(word))) notWaits.push([match.index, end]);
    }
  const notWait = (index) => notWaits.some(([start, end]) => index >= start && index < end);
  const calls = (kind) =>
    [...helpers]
      .filter(([, of]) => of === kind)
      .map(([name]) => escape(name))
      .join('|');
  const call = (names) => new RegExp(`(?<![\\w.$])(?<!function\\s+)(?:${names})\\(`, 'g');
  const timerCalls = timersPromiseCalls(source).map((name) => name.split('.').map(escape).join('\\.'));
  /** @type {[string, RegExp][]} */
  const patterns = [
    // First, so `import { setTimeout as sleep }` counts once, as what it is.
    ...(timerCalls.length ? [['timers/promises', call(timerCalls.join('|'))]] : []),
    ...(calls('sleep') ? [['sleep', call(calls('sleep'))]] : []),
    ...(calls('animation frames') ? [['animation frames', call(calls('animation frames'))]] : []),
    ['timer promise', TIMER_PROMISE],
    ['animation frames', FRAME_WAIT],
    ['waitForTimeout', WAIT_FOR_TIMEOUT],
  ];

  const waits = [];
  const counted = new Set();
  for (const [kind, pattern] of patterns)
    for (const match of source.matchAll(pattern)) {
      if (counted.has(match.index) || notWait(match.index)) continue;
      const index = lineOf(match.index);
      if (isComment(lines[index]) || allowed(match.index, match.index + match[0].length)) continue;
      counted.add(match.index);
      waits.push({ line: index + 1, kind, text: lines[index].trim() });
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

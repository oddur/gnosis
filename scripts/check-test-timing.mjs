#!/usr/bin/env node
// Fails when a test waits a fixed time: on a slow runner the wait is too short, and the check fails at random.
// Tests wait for a state instead: a condition the page reports, or `waitSettled` (AGENTS.md, "Browser checks wait for
// the screen to settle"). It scans tests/**/*.ts and *.tsx, outside tests/fixtures, for:
//
//   - a call to `sleep(…)`, or to a helper the file defines as a timer promise (`const pause = (ms) => new Promise(…)`);
//   - an inline timer promise: `new Promise((r) => setTimeout(r, 300))`, also inside page code in a string;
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
/** A helper the file defines as a timer promise: `const pause = (ms) => new Promise((r) => setTimeout(r, ms))`. */
const HELPER =
  /(?:\b(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:<[^>]*>)?\s*(?:\([^)]*\)|\w+)\s*(?::[^=]+)?=>|\bfunction\s+(\w+)\s*\()[^\n]*?new Promise[^\n]*?setTimeout\(\s*\w+\s*,\s*[A-Za-z_]/;
/** `new Promise(r => setTimeout(r, …))`, `new Promise<void>((resolve) => { setTimeout(resolve, …) })`. */
const TIMER_PROMISE =
  /new Promise\s*(?:<[^>]*>)?\s*\(\s*\(?\s*(\w+)\s*(?::[^)]*)?\)?\s*=>\s*\{?\s*(?:(?:globalThis|window|self)\.)?setTimeout\(\s*\1\s*,/g;
/** `new Promise(r => requestAnimationFrame(r))` and `requestAnimationFrame(() => requestAnimationFrame(…))`. */
const FRAME_WAIT =
  /new Promise\s*(?:<[^>]*>)?\s*\(\s*\(?\s*(\w+)\s*(?::[^)]*)?\)?\s*=>\s*\{?\s*(?:(?:globalThis|window|self)\.)?requestAnimationFrame\(\s*\1\s*\)|requestAnimationFrame\(\s*(?:\(\s*\)|\w+|\(\s*\w+\s*\))\s*=>\s*\{?\s*(?:(?:globalThis|window|self)\.)?requestAnimationFrame\(/g;
const WAIT_FOR_TIMEOUT = /\bwaitForTimeout\(/g;

const count = (text, pattern) => [...text.matchAll(pattern)].length;
const isComment = (line) => /^\s*(\/\/|\/?\*)/.test(line);

/**
 * The fixed-time waits in one file's source, as `{ line, kind, text }` (1-based lines). Helper definitions are not
 * waits; their calls are.
 */
export function timedWaits(source) {
  const lines = source.split(/\r?\n/);
  const helpers = new Set(['sleep']);
  for (const line of lines) {
    const match = HELPER.exec(line);
    if (match) helpers.add(match[1] ?? match[2]);
  }
  const call = new RegExp(`(?<![\\w.$])(?:${[...helpers].join('|')})\\(`, 'g');
  const waits = [];
  lines.forEach((line, index) => {
    if (isComment(line)) return;
    if (ALLOW.test(line) || (index > 0 && isComment(lines[index - 1]) && ALLOW.test(lines[index - 1]))) return;
    const definition = HELPER.test(line);
    const found = [
      ['sleep', definition ? 0 : count(line, call)],
      ['timer promise', definition ? 0 : count(line, TIMER_PROMISE)],
      ['animation frames', count(line, FRAME_WAIT)],
      ['waitForTimeout', count(line, WAIT_FOR_TIMEOUT)],
    ];
    for (const [kind, n] of found) for (let i = 0; i < n; i++) waits.push({ line: index + 1, kind, text: line.trim() });
  });
  return waits;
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

if (process.argv[1] && path.resolve(process.argv[1]) === self) main();

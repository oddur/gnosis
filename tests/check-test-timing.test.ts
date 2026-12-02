import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compareWithBaseline,
  loweredBaseline,
  readBaseline,
  scanTests,
  testFiles,
  timedWaits,
} from '../scripts/check-test-timing.mjs';

const kinds = (source: string) =>
  timedWaits(source).map((wait: { line: number; kind: string }) => `${wait.line} ${wait.kind}`);

// Tests wait for a state, never for time (AGENTS.md). scripts/check-test-timing.mjs holds the line while the existing
// waits are removed: no file may get more than scripts/test-timing-baseline.json allows.
void test('no test file has more fixed-time waits than the baseline allows', () => {
  const { over } = compareWithBaseline(scanTests(), readBaseline());
  const listed = over.map(
    ({ file, count, allowed }: { file: string; count: number; allowed: number }) =>
      `${file}: ${count} (baseline ${allowed})`
  );
  assert.deepEqual(listed, [], 'Run `node scripts/check-test-timing.mjs` for the lines; wait on a condition instead.');
});

void test('sleeps, timer promises, frame waits and waitForTimeout count; helper definitions and comments do not', () => {
  const source = [
    'const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));',
    'const pause = (ms = 20) => new Promise<void>((resolve) => setTimeout(resolve, ms));',
    'await sleep(300);',
    'await pause();',
    'await new Promise((resolve) => setTimeout(resolve, 50));',
    "await js('new Promise(r=>setTimeout(r,300))');",
    "const frames = 'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))';",
    'await new Promise((r) => requestAnimationFrame(r));',
    'await page.waitForTimeout(100);',
    '// await sleep(100) in a comment',
    ' * sleep(5) in a doc comment',
    'setTimeout(() => done(), 10);',
    'Atomics.sleep(1);',
    'const timer = setTimeout(fail, 5000);',
  ].join('\n');
  assert.deepEqual(kinds(source), [
    '3 sleep',
    '4 sleep',
    '5 timer promise',
    '6 timer promise',
    '7 animation frames',
    '8 animation frames',
    '9 waitForTimeout',
  ]);
});

void test('a multi-line helper definition is a helper, and its calls count', () => {
  const source = [
    'function pause(ms: number): Promise<void> {',
    '  return new Promise((resolve) => {',
    '    setTimeout(resolve, ms);',
    '  });',
    '}',
    'const later = <T>(value: T, delay: number) =>',
    '  new Promise<T>((resolve) => setTimeout(() => resolve(value), delay));',
    'await pause(50);',
    'await later(1, 20);',
  ].join('\n');
  assert.deepEqual(kinds(source), ['8 sleep', '9 sleep']);
});

void test('a timer that calls the resolver, and a timer promise over several lines, count', () => {
  const source = [
    'await new Promise((resolve) => setTimeout(() => resolve(undefined), 50));',
    'await new Promise<void>((resolve) => {',
    '  setTimeout(() => {',
    '    resolve();',
    '  }, 100);',
    '});',
    'const network = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 5));',
  ].join('\n');
  assert.deepEqual(
    kinds(source),
    ['1 timer promise', '2 timer promise', '7 timer promise'],
    'a fixed delay is not a helper'
  );
});

void test('setTimeout from node:timers/promises counts, by any local name', () => {
  assert.deepEqual(kinds("import { setTimeout } from 'node:timers/promises';\nawait setTimeout(100);"), [
    '2 timers/promises',
  ]);
  assert.deepEqual(
    kinds(
      "import { setImmediate, setTimeout as delay } from 'timers/promises';\nawait delay(100);\nawait setImmediate();"
    ),
    ['2 timers/promises']
  );
  assert.deepEqual(kinds("import * as timers from 'node:timers/promises';\nawait timers.setTimeout(100);"), [
    '2 timers/promises',
  ]);
  assert.deepEqual(
    kinds("import { setImmediate } from 'node:timers/promises';\nawait setImmediate();\nsetTimeout(done, 5);"),
    []
  );
});

void test('a fixed-delay or frame helper counts its definition and every call; a helper that does more counts once', () => {
  const source = [
    'const settle = () => new Promise((resolve) => setTimeout(resolve, 400));',
    'const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));',
    'const capture = async (name: string) => {',
    '  await new Promise((r) => setTimeout(r, 250));',
    '  write(name, await page());',
    '};',
    'await settle();',
    'await frames();',
    "await capture('light');",
  ].join('\n');
  assert.deepEqual(kinds(source), [
    '1 timer promise',
    '2 animation frames',
    '4 timer promise',
    '7 sleep',
    '8 animation frames',
  ]);
});

void test('timing-ok on any line of a multi-line wait allows it; on a helper, it allows the helper and its calls', () => {
  const source = [
    'await new Promise<void>((resolve) => {',
    '  setTimeout(resolve, 100); // timing-ok: poll',
    '});',
    '// timing-ok: latency of the fake server',
    'const network = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 5));',
    'await network(1);',
  ].join('\n');
  assert.deepEqual(kinds(source), []);
});

void test('an import of setTimeout from node:timers/promises as sleep counts each call once', () => {
  assert.deepEqual(kinds("import { setTimeout as sleep } from 'node:timers/promises';\nawait sleep(100);"), [
    '2 timers/promises',
  ]);
});

void test('a poll interval marked timing-ok, on its line or the line above, does not count', () => {
  const source = [
    'const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));',
    'const wait = async (code: string) => {',
    '  for (let n = 0; n < 300; n++) {',
    '    if (await js(code)) return;',
    '    await sleep(40); // timing-ok: poll',
    '  }',
    '};',
    '// timing-ok: measure',
    "await js('new Promise(r=>requestAnimationFrame(r))');",
    'await sleep(40); // timing-ok:',
  ].join('\n');
  assert.deepEqual(kinds(source), ['10 sleep'], 'a marker needs a reason');
});

void test('the baseline only goes down: a rise or a new file fails, and --update never raises an entry', () => {
  const waits = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ line: i + 1, kind: 'sleep', text: 'await sleep(1);' }));
  const found = { 'tests/a.ts': waits(3), 'tests/b.ts': waits(1), 'tests/new.ts': waits(1) };
  const baseline = { 'tests/a.ts': 2, 'tests/b.ts': 4, 'tests/gone.ts': 2 };
  const { over, lower } = compareWithBaseline(found, baseline);
  assert.deepEqual(
    over.map(({ file, count, allowed }: { file: string; count: number; allowed: number }) => [file, count, allowed]),
    [
      ['tests/a.ts', 3, 2],
      ['tests/new.ts', 1, 0],
    ]
  );
  assert.deepEqual(
    lower.map(({ file, count }: { file: string; count: number }) => [file, count]),
    [
      ['tests/b.ts', 1],
      ['tests/gone.ts', 0],
    ]
  );
  assert.deepEqual(loweredBaseline(found, baseline), { 'tests/a.ts': 2, 'tests/b.ts': 1 });
});

void test('the scan covers test helpers and unit tests, and leaves out the fixtures', () => {
  const files = testFiles();
  assert.ok(files.includes('tests/workbench-ready.ts'));
  assert.ok(files.includes('tests/close-when-hidden.test.tsx'));
  assert.ok(!files.some((file: string) => file.startsWith('tests/fixtures/')));
});

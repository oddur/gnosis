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

void test('a single frame that resolves counts, in an arrow body or through a timer, and so does Promise(requestAnimationFrame)', () => {
  const source = [
    "await js('new Promise(r=>requestAnimationFrame(()=>r(true)))');",
    'await new Promise((resolve) => requestAnimationFrame(() => resolve()));',
    "const frame = () => js('new Promise(r=>requestAnimationFrame(()=>setTimeout(r,0)))');",
    'await new Promise(r=>requestAnimationFrame(()=>{first=performance.now();requestAnimationFrame(r)}));',
    'await new Promise(requestAnimationFrame);',
    'await new Promise(window.requestAnimationFrame);',
    'requestAnimationFrame(() => { for (const x of xs) draw(x); });',
    'new Promise((resolve) => { const id = requestAnimationFrame(() => paint()); resolve(id); });',
  ].join('\n');
  assert.deepEqual(kinds(source), [
    '1 animation frames',
    '2 animation frames',
    '3 animation frames',
    '4 animation frames',
    '5 animation frames',
    '6 animation frames',
  ]);
});

void test('a function that reschedules itself with requestAnimationFrame counts once, where it is defined', () => {
  const source = [
    'const tick = () => {',
    '  frame++;',
    '  requestAnimationFrame(tick);',
    '};',
    'requestAnimationFrame(tick);',
    "const check = () => document.querySelector('.page') ? resolve() : requestAnimationFrame(check); check();",
    'function sample() {',
    '  frames.push(read());',
    '  if (frames.length < 12) requestAnimationFrame(sample);',
    '} requestAnimationFrame(sample);',
    "await js('(()=>{let n=0;const t=()=>{if(++n===3)fire();else requestAnimationFrame(t)};requestAnimationFrame(t)})()');",
    'const typed = (): void => { requestAnimationFrame(typed); };',
    'setTimeout(typed, 0);',
    'const expression = async function () { await work(); requestAnimationFrame(expression); };',
    'expression();',
    'const nested = () => requestAnimationFrame(() => requestAnimationFrame(nested));',
    'nested();',
  ].join('\n');
  assert.deepEqual(kinds(source), [
    '1 frame loop',
    '6 frame loop',
    '7 frame loop',
    '11 frame loop',
    '12 frame loop',
    '14 frame loop',
    '16 frame loop',
  ]);
});

void test('a frame callback is not a loop unless it reschedules itself in its own body and is started', () => {
  const source = [
    'const draw = () => paint();',
    'requestAnimationFrame(draw);',
    'const later = () => { paint(); };',
    'requestAnimationFrame(later);',
    'const never = () => { requestAnimationFrame(never); };',
  ].join('\n');
  assert.deepEqual(kinds(source), [], 'a one-shot callback, a callback scheduled from outside, a loop never started');
});

void test('timing-ok above a frame loop that is started allows it', () => {
  const source = [
    '// timing-ok: measure',
    'const count = () => { n++; requestAnimationFrame(count); };',
    'requestAnimationFrame(count);',
    'const counted = () => { n++; requestAnimationFrame(counted); };',
    'requestAnimationFrame(counted);',
  ].join('\n');
  assert.deepEqual(kinds(source), ['4 frame loop']);
});

void test('a loop that waits until a value reads the same several times running counts', () => {
  const stable = (lines: string[]) => kinds(lines.join('\n'));
  assert.deepEqual(
    stable([
      'for (let same = 0, n = 0; same < 3 && n < 200; n++) {',
      '  const next = await js(layout);',
      '  same = next === last ? same + 1 : 0;',
      '  last = next;',
      '}',
    ]),
    ['3 stable polls']
  );
  assert.deepEqual(
    stable([
      'for (let i = 0, still = 0; i < 80 && still < 3; i++) {',
      '  const off = await js(step);',
      '  still = Math.abs(off) > 1 ? 0 : still + 1;',
      '}',
    ]),
    ['3 stable polls'],
    'a threshold on an offset read again each time'
  );
  assert.deepEqual(
    stable([
      'const now = read();',
      'if (now === last) {',
      '  if (++same >= 2) return value;',
      '} else {',
      '  last = now;',
      '}',
    ]),
    ['2 stable polls']
  );
  assert.deepEqual(
    stable(['const now = await read();', 'if (now && now === last) return JSON.parse(now);', 'last = now;']),
    ['2 stable polls']
  );
  assert.deepEqual(
    stable(['// timing-ok: poll (a fixed point, not a wait)', 'same = next === last ? same + 1 : 0;', 'last = next;']),
    []
  );
});

void test('near misses of a stable-polls loop do not count', () => {
  const none = (lines: string[], why: string) => assert.deepEqual(kinds(lines.join('\n')), [], why);
  none(['const now = await read();', 'if (now !== last) return;', 'last = now;'], 'a change ends it, not sameness');
  none(['if (key === last) break;'], 'no read assigned to the compared value: not a poll of a value');
  none(['index = index >= count - 1 ? 0 : index + 1;'], 'a counter that wraps around');
  none(['fails = ok ? 0 : fails + 1;'], 'a failure counter');
  none(['count = ok ? count + 1 : count;'], 'no restart');
  none(
    ['if (row.status !== before.at(i)?.status) changed++;', 'const moved = w !== before[0] || h !== before[1];'],
    'changes'
  );
});

void test('stable polls: optional chains, roots of member reads, and thresholds on values read any way', () => {
  const kindsOf = (lines: string[]) => kinds(lines.join('\n'));
  // An optional chain in the condition.
  assert.deepEqual(kindsOf(['const now = read();', 'same = now?.top === last?.top ? same + 1 : 0;', 'last = now;']), [
    '2 stable polls',
  ]);
  assert.deepEqual(kindsOf(['shown = row?.open ? shown + 1 : 0;']), [], 'an optional chain with no comparison');
  // Member reads compared by their roots: `last = now`.
  assert.deepEqual(kindsOf(['const now = read();', 'if (now.top === last.top) return;', 'last = now;']), [
    '2 stable polls',
  ]);
  assert.deepEqual(kindsOf(['if (box.top === box.bottom) return;', 'box = next;']), [], 'one root on both sides');
  assert.deepEqual(
    kindsOf(["const e = document.querySelector(':focus');", 'if (!e || e === document.body) return null;']),
    [],
    'assigned from a member of the other side, not the other side itself'
  );
  // A threshold on a value read without await, or destructured.
  assert.deepEqual(kindsOf(['const { off } = step();', 'still = Math.abs(off) > 1 ? 0 : still + 1;']), [
    '2 stable polls',
  ]);
  assert.deepEqual(kindsOf(['off = window.pinStep();', 'still = Math.abs(off) > 1 ? 0 : still + 1;']), [
    '2 stable polls',
  ]);
  assert.deepEqual(kindsOf(['still = Math.abs(limit) > 1 ? 0 : still + 1;']), [], 'a threshold on a value never read');
  assert.deepEqual(kindsOf(['i = i >= 5 ? 0 : i + 1;']), [], 'the counter itself, wrapping around');
});

void test('frame loops: wrapper reschedules, starts with arguments, and only starts after this definition', () => {
  const kindsOf = (lines: string[]) => kinds(lines.join('\n'));
  assert.deepEqual(kindsOf(['const tick = () => { n++; requestAnimationFrame(() => tick()); };', 'tick();']), [
    '1 frame loop',
  ]);
  assert.deepEqual(
    kindsOf([
      'const step = (t) => { draw(t); requestAnimationFrame((now) => step(now)); };',
      'step(performance.now());',
    ]),
    ['1 frame loop']
  );
  assert.deepEqual(
    kindsOf(['const draw = () => paint();', 'requestAnimationFrame(() => draw());']),
    [],
    'a wrapper around a one-shot callback'
  );
  assert.deepEqual(
    kindsOf(['const t = () => { requestAnimationFrame(t); };', 'const t = () => paint();', 't();']),
    [],
    'started only after the name was defined again'
  );
});

void test('a frame helper keeps its calls when a loop elsewhere has its name; a loop skips only its own reschedule', () => {
  assert.deepEqual(
    kinds(
      [
        'const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));',
        'await frames();',
        'const frames = () => { n++; requestAnimationFrame(frames); };',
        'requestAnimationFrame(frames);',
      ].join('\n')
    ),
    ['1 animation frames', '2 animation frames', '3 frame loop']
  );
  assert.deepEqual(
    kinds(
      [
        'const spin = async () => {',
        '  await new Promise((r) => requestAnimationFrame(r));',
        '  requestAnimationFrame(spin);',
        '};',
        'spin();',
      ].join('\n')
    ),
    ['1 frame loop', '2 animation frames'],
    'another frame wait in the body still counts'
  );
});

void test('a frame wait a loop reschedules with counts as the loop, once', () => {
  const source = [
    'const step = () => new Promise((r) => requestAnimationFrame(r));',
    'const spin = () => { work(); requestAnimationFrame(() => requestAnimationFrame(spin)); };',
    'spin();',
  ].join('\n');
  assert.deepEqual(kinds(source), ['1 animation frames', '2 frame loop']);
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

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  HANG_SECONDS,
  JOB_TIMEOUT_MINUTES,
  MAX_RERUNS,
  SUITE_CEILING_SECONDS,
  SuiteOutput,
  flakyAnnotation,
  flakySummaryMarkdown,
  isFailureLine,
  isProgressLine,
  jobBudgetSeconds,
  shouldRerun,
  suiteCeilingSeconds,
  watchdogVerdict,
} from '../scripts/run-browser-suites.mjs';
import { harnessCallLimitMs } from './timed-js';

// scripts/run-browser-suites.mjs stops a suite that makes no progress, not one that is slow (syntax-scope ran 281–302 s
// against a 300 s total limit and failed while it was still working).
void test('the watchdog stops a suite after HANG_SECONDS without progress, however long it has run', () => {
  const startedAt = 1_000_000;
  const at = (seconds: number) => startedAt + seconds * 1000;
  assert.equal(watchdogVerdict({ now: at(299), startedAt, lastProgressAt: startedAt }), undefined);
  assert.equal(watchdogVerdict({ now: at(300), startedAt, lastProgressAt: startedAt }), 'hang');
  // A suite that keeps making progress runs past any old total limit.
  assert.equal(watchdogVerdict({ now: at(600), startedAt, lastProgressAt: at(590) }), undefined);
  assert.equal(watchdogVerdict({ now: at(900), startedAt, lastProgressAt: at(899) }), undefined);
  assert.equal(
    watchdogVerdict({ now: at(SUITE_CEILING_SECONDS), startedAt, lastProgressAt: at(SUITE_CEILING_SECONDS) }),
    'ceiling'
  );
  assert.equal(watchdogVerdict({ now: at(10), startedAt, lastProgressAt: startedAt, hangSeconds: 10 }), 'hang');
});

void test('the watchdog outlasts a page call, so a hung call reports its page first, and the ceiling stays inside the job', () => {
  // The CI suites' page calls give up after 180 s with the page's state (tests/timed-js.ts).
  assert.equal(harnessCallLimitMs(900_000), 180_000);
  assert.equal(harnessCallLimitMs(Number.NaN), 180_000);
  assert.ok(harnessCallLimitMs(900_000) + 30_000 < HANG_SECONDS * 1000);
  // Only the hour-long local runs may make longer calls.
  assert.equal(harnessCallLimitMs(3_600_000), 3_585_000);
  // scripts/test-workbench.mjs stops at 900 s and says why before the runner's own ceiling; the shortest browser job
  // timeout is 30 minutes.
  const ceiling: number = SUITE_CEILING_SECONDS;
  assert.ok(ceiling > 900 && ceiling < (30 * 60) / 1.5);
});

void test('a suite may run 3× its measured duration, at least 5 minutes and at most the ceiling', () => {
  const durations = { short: 20, long: 286, huge: 400, zero: 0 };
  assert.equal(suiteCeilingSeconds('short', durations), 300);
  assert.equal(suiteCeilingSeconds('long', durations), 858);
  assert.equal(suiteCeilingSeconds('huge', durations), SUITE_CEILING_SECONDS);
  assert.equal(suiteCeilingSeconds('new', durations), SUITE_CEILING_SECONDS, 'an unmeasured suite gets the ceiling');
  assert.equal(suiteCeilingSeconds('zero', durations), SUITE_CEILING_SECONDS);
});

void test('only step and result lines, and page calls, count as progress; console noise does not', () => {
  for (const line of [
    '✔ the queue sorts (12ms)',
    'ok 3 - merges',
    'not ok 4 - x',
    'PASS: D2 in SlideView',
    'Sidebar passed: rail',
    'PR Checks browser checks passed',
    '▶ conflict flow',
  ])
    assert.ok(isProgressLine(line), line);
  for (const line of [
    'renderer: [vite] connecting...',
    'renderer: Uncaught SyntaxError: x',
    'Saved work could not be persisted',
    'heartbeat',
    '[perf] scroll: 10 ms (budget 50 ms)',
    'AssertionError [ERR_ASSERTION]: x',
    'Error: Timeout: !!document.querySelector(".x")',
    'retrying: 3 of 5 passed so far, waiting',
    '',
  ])
    assert.ok(!isProgressLine(line), line);
  const output = new SuiteOutput();
  assert.equal(
    output.push('renderer: noise\nmore noise\n'),
    false,
    'a deadlocked suite printing noise makes no progress'
  );
  assert.equal(output.push('✔ step'), false, 'a line counts once it ends');
  assert.equal(output.push(' one\n'), true);
});

void test('a failed or hung suite runs once more; a pass, a suite at the ceiling or a used-up rerun budget does not', () => {
  assert.equal(shouldRerun({ outcome: 1, seconds: 40, reruns: 0 }), true);
  assert.equal(shouldRerun({ outcome: 'hang', seconds: 320, reruns: 0 }), true);
  assert.equal(shouldRerun({ outcome: 0, seconds: 40, reruns: 0 }), false);
  assert.equal(shouldRerun({ outcome: 'ceiling', seconds: SUITE_CEILING_SECONDS, reruns: 0 }), false);
  // scripts/test-workbench.mjs stopping at its own ceiling exits 1, after about as long.
  assert.equal(shouldRerun({ outcome: 1, seconds: 905, reruns: 0 }), false);
  assert.equal(shouldRerun({ outcome: 1, seconds: 40, reruns: MAX_RERUNS }), false);
  assert.equal(shouldRerun({ outcome: 1, seconds: 40, reruns: 0, maxReruns: 0 }), false, '--no-rerun');
});

void test('a rerun that might not finish inside the job budget, with the suites still to run, is skipped', () => {
  const budgetSeconds = 24 * 60;
  assert.equal(shouldRerun({ outcome: 1, seconds: 100, reruns: 0, elapsedSeconds: 1200, budgetSeconds }), true);
  assert.equal(shouldRerun({ outcome: 1, seconds: 300, reruns: 0, elapsedSeconds: 1200, budgetSeconds }), false);
  // A hang took 300 s, but its rerun can take no longer than the suite's ceiling.
  assert.equal(
    shouldRerun({ outcome: 'hang', seconds: 400, reruns: 0, ceilingSeconds: 300, elapsedSeconds: 1100, budgetSeconds }),
    true
  );
  const ci = { CI: 'true' };
  assert.equal(jobBudgetSeconds({ platform: 'linux', shards: 8, env: ci }), 24 * 60);
  assert.equal(
    jobBudgetSeconds({ platform: 'darwin', shards: 2, env: ci }),
    29 * 60,
    'the pull-request macOS shards (the OS-sensitive suites) have 35 minutes'
  );
  assert.equal(jobBudgetSeconds({ platform: 'win32', shards: 3, env: ci }), 29 * 60);
  assert.equal(jobBudgetSeconds({ platform: 'darwin', shards: 4, env: { GITHUB_ACTIONS: 'true' } }), 29 * 60);
  assert.equal(
    jobBudgetSeconds({ platform: 'aix', shards: 3, env: ci }),
    24 * 60,
    'an unknown job gets the shortest timeout'
  );
  assert.equal(
    jobBudgetSeconds({ platform: 'darwin', shards: 2, env: { ...ci, GNOSIS_JOB_BUDGET_SECONDS: '3600' } }),
    3600
  );
  assert.equal(jobBudgetSeconds({ platform: 'linux', shards: 8, env: {} }), Infinity, 'a local run has no budget');
  assert.equal(jobBudgetSeconds({ platform: 'linux', shards: 8, env: { CI: 'false' } }), Infinity);
});

// A step cannot read its job's timeout-minutes, so the runner keeps a table that must follow the workflow.
void test('the job timeout table matches the browser jobs in checks.yml', () => {
  const workflow = readFileSync('.github/workflows/checks.yml', 'utf8');
  const jobs = new Map<string, number>();
  const linux = /name: Browser \(shard \$\{\{ matrix\.shard \}\}\/(\d+)\)[\s\S]*?timeout-minutes: (\d+)/.exec(workflow);
  assert.ok(linux, 'the Linux browser job');
  jobs.set(`linux ${linux[1]}`, Number(linux[2]));
  for (const [, os, shards, timeout] of workflow.matchAll(
    /"os":"(macos|windows)-latest"[^}]*?"shards":(\d+)[^}]*?"timeout":(\d+)/g
  ))
    jobs.set(`${os === 'macos' ? 'darwin' : 'win32'} ${shards}`, Number(timeout));
  assert.deepEqual(Object.fromEntries(jobs), JOB_TIMEOUT_MINUTES);
});

void test("a suite's output keeps its last lines across chunks, and its failure reads as the assertion", () => {
  const output = new SuiteOutput(3);
  output.push('one\r\ntw');
  output.push('o\nrenderer: Uncaught SyntaxError: Invalid left-hand side\n');
  output.push('Timed out loading http://x after 60s; loading it once more.\n');
  output.push(
    'Error: Timeout waiting\nAssertionError [ERR_ASSERTION]: open large file: 17 style recalculations\n    at test.cjs:927:29\nError: later\npart'
  );
  assert.deepEqual(output.tail(), ['    at test.cjs:927:29', 'Error: later', 'part']);
  assert.equal(output.failureSummary(), 'AssertionError [ERR_ASSERTION]: open large file: 17 style recalculations');
  const quiet = new SuiteOutput();
  quiet.push('Starting\nStill going\n\n');
  assert.equal(quiet.failureSummary(), 'Still going', 'without an error line, the last line printed');
  assert.equal(new SuiteOutput().failureSummary(), '(no output)');
  const errors = new SuiteOutput();
  errors.push('Error: a retried load failed\nError: Timeout: !!document.querySelector(".x")\n');
  assert.equal(
    errors.failureSummary(),
    'Error: Timeout: !!document.querySelector(".x")',
    'without an assertion, the last error'
  );
  errors.stopReason = 'Hung: it made no progress for 300s';
  assert.equal(
    errors.failureSummary(),
    'Hung: it made no progress for 300s. Last output: Error: Timeout: !!document.querySelector(".x")'
  );
  const streams = new SuiteOutput();
  streams.push('out ', 'stdout');
  streams.push('err line\n', 'stderr');
  streams.push('line\n', 'stdout');
  assert.deepEqual(streams.tail(), ['err line', 'out line'], 'stdout and stderr keep their own partial lines');
  assert.ok(isFailureLine("Error: Timeout: !!document.querySelector('[data-request-review]')"));
  assert.ok(isFailureLine('not ok 3 - merges'));
  assert.ok(!isFailureLine('renderer: Uncaught TypeError: x is undefined'), 'page console noise is not the failure');
  assert.ok(!isFailureLine('[perf] diff gaps: 209 ms (budget 400 ms)'));
});

void test('a flaky suite is reported as a warning annotation and in the job summary', () => {
  assert.equal(
    flakyAnnotation('syntax-scope', 'Error: 100% wrong\nsecond line'),
    '::warning title=Flaky suite::syntax-scope failed then passed: Error: 100%25 wrong%0Asecond line'
  );
  assert.equal(flakySummaryMarkdown([], '2/6'), '');
  const summary = flakySummaryMarkdown([{ key: 'chat', firstFailure: 'Error: a | b `c`' }], '2/6');
  assert.match(summary, /^### Flaky browser suites in shard 2\/6\n/);
  assert.match(summary, /\| `chat` \| Error: a \\\| b 'c' \|/);
});

#!/usr/bin/env node
// Runs the browser suites from `test:explainer`, `test:workbench` and `test:diagrams`, optionally one
// shard of them. The suite list comes from package.json, so nothing else needs updating when a suite
// is added. Every suite in the shard runs even after a failure; failures are listed at the end.
// A suite is stopped only when it makes no progress for HANG_SECONDS (or passes a generous ceiling), with its last output
// printed. A suite that fails or hangs runs once more: passing then, it is recorded as flaky (an annotation and a line in
// the job summary) and the job passes; failing twice, it fails. See "Hangs and flaky suites" in docs/continuous-integration.md.
//
//   node scripts/run-browser-suites.mjs                 # all suites
//   node scripts/run-browser-suites.mjs --shard 2/8     # one balanced eighth
//   node scripts/run-browser-suites.mjs --list --shard 2/8
//   node scripts/run-browser-suites.mjs --os-sensitive --shard 1/2 --weights scripts/browser-suite-durations-macos.json
//   node scripts/run-browser-suites.mjs --durations out.json   # also record measured seconds
//   node scripts/run-browser-suites.mjs --shard 1/4 --weights scripts/browser-suite-durations-macos.json
//   node scripts/run-browser-suites.mjs --perf          # suites with timing budgets, enforced (npm run test:perf)
//   node scripts/run-browser-suites.mjs --no-rerun      # a failed suite fails at once
//   node scripts/run-browser-suites.mjs --suite diff-gaps   # one suite, by its key (.github/workflows/suite.yml)
//
// Performance tests run locally only; see "Performance tests" in docs/continuous-integration.md. CI runs every suite,
// with timing assertions report-only; --perf picks the suites whose test file uses tests/perf-budget.ts.
import { spawn, spawnSync } from 'node:child_process';
import console from 'node:console';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { setTimeout, clearTimeout, setInterval, clearInterval } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { osSensitiveSuites } from './browser-suite-platforms.mjs';

const self = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(self), '..');
const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1] : undefined;
};

/** The npm scripts whose suites CI runs, in shards. */
export const CI_SCRIPTS = ['test:explainer', 'test:workbench', 'test:diagrams'];
/** Long suites that only run on a developer's machine, never in a CI shard (tests/fixtures/conflicts/README.md). */
export const LOCAL_SCRIPTS = ['test:conflict-gallery'];
/**
 * The measured seconds that balance the shards, per platform. The macOS and Windows jobs (and npm run test:native-local)
 * use their own file: a suite's share of the time differs a lot between the platforms.
 */
export const DURATION_FILES = {
  linux: 'scripts/browser-suite-durations.json',
  darwin: 'scripts/browser-suite-durations-macos.json',
  win32: 'scripts/browser-suite-durations-windows.json',
};
/** How many shards the Linux browser job in .github/workflows/checks.yml uses. */
export const LINUX_SHARDS = 8;
/**
 * How many shards the native browser jobs in .github/workflows/checks.yml use, per platform, for every suite. macOS runs
 * its 3 shards at once: 4 shards two at a time took two rounds of about 22 minutes, the longest path of a run on main.
 */
export const NATIVE_SHARDS = { darwin: 3, win32: 5 };
/**
 * The same on pull requests, which run only the OS-sensitive suites there (--os-sensitive,
 * scripts/browser-suite-platforms.mjs): two macOS runners for about half the time they used to hold them.
 */
export const NATIVE_PR_SHARDS = { darwin: 2, win32: 3 };
/** A `scripts/test-workbench.mjs --flag` suite flag. */
export const SUITE_FLAG = /--[a-z0-9-]+/;
const workbenchCommand = new RegExp(`scripts/test-workbench\\.mjs(?:\\s+(${SUITE_FLAG.source}))?\\s*$`);

/** Every browser suite CI runs (or the `list` scripts run) as `{ key, command }`, in package.json order. */
export function browserSuites(scripts, list = CI_SCRIPTS) {
  const suites = [];
  for (const script of list) {
    for (const part of String(scripts[script] ?? '').split('&&')) {
      const command = part.trim();
      if (!command) continue;
      const flag = workbenchCommand.exec(command)?.[1];
      const key = /test-workbench\.mjs/.test(command)
        ? (flag?.slice(2) ?? 'default')
        : /test-explainer\.mjs/.test(command)
          ? 'explainer'
          : command.replace(/^tsx --test tests\//, '').replace(/\.test\.ts$/, '') + '-unit';
      suites.push({ key, command });
    }
  }
  return suites;
}

/**
 * The CI suite named `name`: its key as `--list` prints it, or its `scripts/test-workbench.mjs` flag (`diff-gaps` or
 * `--diff-gaps`). Undefined for a name that is not a CI suite.
 */
export function findSuite(suites, name) {
  const key = String(name ?? '').trim().replace(/^--/, '');
  return suites.find((suite) => suite.key === key);
}

/**
 * Each `scripts/test-workbench.mjs` flag and the test file it builds, from both forms the runner uses:
 * `process.argv.includes('--x') ? 'tests/x.ts'` and `const x = process.argv.includes('--x')` with `x ? 'tests/x.ts'`.
 */
export function workbenchSuiteFiles(runner = fs.readFileSync(path.join(root, 'scripts/test-workbench.mjs'), 'utf8')) {
  /** @type {Map<string, string>} */
  const files = new Map();
  const flag = `'(${SUITE_FLAG.source})'`;
  for (const [, name, file] of runner.matchAll(new RegExp(`process\\.argv\\.includes\\(${flag}\\) \\? '(tests/[\\w-]+\\.ts)'`, 'g')))
    files.set(name, file);
  const includes = `process\\.argv\\.includes\\('${SUITE_FLAG.source}'\\)`;
  for (const [, variable, test] of runner.matchAll(new RegExp(`const (\\w+) = (${includes}(?: \\|\\| ${includes})*);`, 'g'))) {
    const file = new RegExp(`[:?(]\\s*${variable}\\s*\\?\\s*'(tests/[\\w-]+\\.ts)'`).exec(runner)?.[1];
    for (const [name] of test.matchAll(new RegExp(SUITE_FLAG.source, 'g'))) if (file && !files.has(name)) files.set(name, file);
  }
  // With no flag the runner builds its last entry point.
  const fallback = /:\s*'(tests\/[\w-]+\.ts)',\s*\]/.exec(runner)?.[1];
  if (fallback) files.set('default', fallback);
  return files;
}

/** The test file a suite runs, or undefined when it cannot be told from the scripts. */
export function suiteFile(suite, files = workbenchSuiteFiles()) {
  if (suite.key === 'explainer') {
    const source = fs.readFileSync(path.join(root, 'scripts/test-explainer.mjs'), 'utf8');
    return [...source.matchAll(/'(tests\/[\w-]+-browser\.ts)'/g)].at(-1)?.[1];
  }
  if (suite.key.endsWith('-unit')) return /tests\/[\w-]+\.test\.ts/.exec(suite.command)?.[0];
  return files.get(suite.key === 'default' ? 'default' : `--${suite.key}`);
}

/**
 * Whether a test file uses tests/perf-budget.ts: it imports or re-exports it (with or without `.ts`), directly or
 * through another local module it imports.
 */
export function usesPerfBudget(file, seen = new Set()) {
  const full = path.resolve(root, file);
  if (seen.has(full) || !fs.existsSync(full)) return false;
  seen.add(full);
  const source = fs.readFileSync(full, 'utf8');
  for (const [, specifier] of source.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    if (/(^|\/)perf-budget(\.ts)?$/.test(specifier)) return true;
    const target = path.resolve(path.dirname(full), specifier);
    const candidate = [target, `${target}.ts`, `${target}.tsx`].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    if (candidate && /\.(ts|tsx)$/.test(candidate) && usesPerfBudget(path.relative(root, candidate), seen)) return true;
  }
  return false;
}

/** The CI suites with timing or memory budgets: `npm run test:perf` runs these with the budgets enforced. */
export function perfSuites(scripts) {
  const files = workbenchSuiteFiles();
  return browserSuites(scripts).filter((suite) => {
    const file = suiteFile(suite, files);
    return file !== undefined && usesPerfBudget(file);
  });
}

/**
 * Greedy longest-first balancing over measured durations. Suites without a measurement get the
 * median, so a new suite lands in the lightest shard. The result is deterministic.
 */
export function shardSuites(suites, durations, index, count) {
  const known = suites
    .map((s) => durations[s.key])
    .filter((v) => typeof v === 'number')
    .sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 20;
  const weight = (s) => (typeof durations[s.key] === 'number' ? durations[s.key] : median);
  const shards = Array.from({ length: count }, () => ({ total: 0, suites: [] }));
  const ordered = suites
    .map((s, order) => ({ ...s, order }))
    .sort((a, b) => weight(b) - weight(a) || a.order - b.order);
  for (const suite of ordered) {
    const lightest = shards.reduce((best, shard, i) => (shard.total < shards[best].total ? i : best), 0);
    shards[lightest].total += weight(suite);
    shards[lightest].suites.push(suite);
  }
  // Keep package.json order inside a shard so related suites stay together.
  return shards[index - 1].suites.sort((a, b) => a.order - b.order);
}

/**
 * A suite is stopped as hung after this many seconds without progress. Progress is a call into a page returning
 * (tests/timed-js.ts touches the file in PROGRESS_FILE_VARIABLE when one does) or a line that reports a step or a
 * result (isProgressLine). Other output, such as page console noise, is not progress: a deadlocked suite can keep
 * printing it. The limit is longer than one page call's own limit (180 s), so a call that never returns fails first,
 * with the page's state. The longest quiet stretch in four CI runs on three platforms was 117 s (syntax-scope's
 * slowed-down scroll on Windows, one page call).
 */
export const HANG_SECONDS = 300;
/** No suite is stopped as too slow before this, however short its measured duration. */
export const CEILING_FLOOR_SECONDS = 300;
/** A suite may run this many times its measured duration before it is stopped as too slow. */
export const CEILING_FACTOR = 3;
/**
 * The longest any suite may run, and the ceiling of a suite with no measurement. scripts/test-workbench.mjs stops a
 * suite WORKBENCH_CEILING_SECONDS after it starts, and says why, so this is a little longer.
 */
export const SUITE_CEILING_SECONDS = 930;
/** A failed or hung suite runs once more, at most this many times per run: more failures than that are not flakes. */
export const MAX_RERUNS = 3;
/** How many of a suite's last output lines a hang prints. */
export const TAIL_LINES = 40;
/** The variable that names the file tests/timed-js.ts touches whenever a call into a page returns. */
export const PROGRESS_FILE_VARIABLE = 'GNOSIS_SUITE_PROGRESS_FILE';
/**
 * Each browser job's `timeout-minutes` in .github/workflows/checks.yml, by platform and shard count. A step cannot
 * read its job's timeout, so this table must follow the workflow: Linux 8 shards 30, Windows 5 shards 35, macOS 3 shards
 * (main) 45, and on pull requests (the OS-sensitive suites) Windows 3 shards 35 and macOS 2 shards 35.
 * tests/browser-suite-watchdog.test.ts checks it against the workflow.
 */
export const JOB_TIMEOUT_MINUTES = { 'linux 8': 30, 'win32 3': 35, 'win32 5': 35, 'darwin 2': 35, 'darwin 3': 45 };
/** Minutes of a job that go to checkout, npm ci and setup before the suites start. */
export const JOB_SETUP_MINUTES = 6;
/** Seconds the scripts/test-workbench.mjs ceiling allows a suite from its process start. */
export const WORKBENCH_CEILING_SECONDS = 900;

const flag = (value) => !!value && value !== '0' && value.toLowerCase() !== 'false';

/**
 * The seconds a shard's job may spend running suites: its timeout less setup. A rerun that might not finish inside it
 * is skipped, so the job still ends with its summary and durations. GNOSIS_JOB_BUDGET_SECONDS overrides it. Outside CI
 * there is no budget. A shard count not in the table gets the shortest timeout.
 *
 * @param {{ platform?: string, shards?: number, env?: Record<string, string | undefined> }} [options]
 */
export function jobBudgetSeconds({ platform = process.platform, shards, env = process.env } = {}) {
  const configured = Number(env.GNOSIS_JOB_BUDGET_SECONDS);
  if (env.GNOSIS_JOB_BUDGET_SECONDS && Number.isFinite(configured) && configured > 0) return configured;
  if (!flag(env.CI) && !flag(env.GITHUB_ACTIONS)) return Infinity;
  const minutes = JOB_TIMEOUT_MINUTES[`${platform} ${shards}`] ?? Math.min(...Object.values(JOB_TIMEOUT_MINUTES));
  return (minutes - JOB_SETUP_MINUTES) * 60;
}

/**
 * How long a suite may run before it is stopped as too slow, in seconds: 3× its measured duration and at least 5
 * minutes, up to SUITE_CEILING_SECONDS. One hung suite cannot use up its shard's job this way.
 */
export function suiteCeilingSeconds(key, durations) {
  const own = durations[key];
  if (typeof own !== 'number' || own <= 0) return SUITE_CEILING_SECONDS;
  return Math.min(SUITE_CEILING_SECONDS, Math.max(CEILING_FLOOR_SECONDS, Math.round(CEILING_FACTOR * own)));
}

/** Whether a line reads as an error: `Error: …`, `AssertionError [ERR_ASSERTION]: …`, `not ok …`. */
export function isFailureLine(line) {
  return /^\s*(?:Uncaught )?\w*Error(?: \[\w+\])?: \S/.test(line) || isAssertionLine(line);
}

/** Whether a line is a failed assertion: the clearest reason a suite failed. */
export function isAssertionLine(line) {
  return /^\s*AssertionError\b/.test(line) || /^\s*not ok\b/.test(line);
}

/**
 * Whether a line reports a step or a result of the suite: a test runner's `✔`, `✖`, `▶`, `ok N` or `not ok N` line, or a
 * suite's own result line, `PASS: …` or `<what> passed` (`Sidebar passed: …`, `PR Checks browser checks passed`).
 * Errors, measurements and page console lines are not: a stuck suite can keep printing those.
 */
export function isProgressLine(line) {
  return /^\s*(?:[✔✖▶] |(?:not )?ok \d+\b|PASS\b)/.test(line) || /^[A-Z][^:]{0,80}\bpassed(?:[.:]|$)/.test(line.trim());
}

/** A suite's output as it arrives: its last `limit` lines, and the lines that say why it failed. */
export class SuiteOutput {
  constructor(limit = TAIL_LINES) {
    this.limit = limit;
    this.lines = [];
    /** Each stream's line that has not ended yet. */
    this.partials = { stdout: '', stderr: '' };
    /** The first failed assertion. */
    this.assertion = undefined;
    /** The last error line. */
    this.lastError = undefined;
    /** Why the watchdog stopped the suite. */
    this.stopReason = undefined;
  }

  /** Adds text from one stream and returns whether it completed a line that reports progress. */
  push(text, stream = 'stdout') {
    const parts = ((this.partials[stream] ?? '') + text).split(/\r?\n/);
    this.partials[stream] = parts.pop() ?? '';
    let progress = false;
    for (const line of parts) {
      if (this.assertion === undefined && isAssertionLine(line)) this.assertion = line.trim();
      if (isFailureLine(line)) this.lastError = line.trim();
      progress ||= isProgressLine(line);
      this.lines.push(line);
    }
    if (this.lines.length > this.limit) this.lines.splice(0, this.lines.length - this.limit);
    return progress;
  }

  /** The last lines, including a line that has not ended yet. */
  tail() {
    const unfinished = Object.values(this.partials).filter(Boolean);
    return [...this.lines, ...unfinished].slice(-this.limit);
  }

  /**
   * One line that says why the suite failed: the first failed assertion, else the last error line, else the last line
   * printed. A suite the watchdog stopped says that first.
   */
  failureSummary() {
    const last = this.tail()
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1);
    const reason = this.assertion ?? this.lastError ?? last ?? '(no output)';
    return this.stopReason ? `${this.stopReason}. Last output: ${reason}` : reason;
  }
}

/**
 * The watchdog's verdict at `now`, all in ms: 'ceiling' after `ceilingSeconds` in all, 'hang' after `hangSeconds`
 * without progress, otherwise undefined.
 */
export function watchdogVerdict({ now, startedAt, lastProgressAt, hangSeconds = HANG_SECONDS, ceilingSeconds = SUITE_CEILING_SECONDS }) {
  if (now - startedAt >= ceilingSeconds * 1000) return 'ceiling';
  if (now - lastProgressAt >= hangSeconds * 1000) return 'hang';
  return undefined;
}

/**
 * Whether a suite's first attempt, which ended with `outcome` (an exit code, 'hang' or 'ceiling') after `seconds`,
 * runs once more. A failure or a hang does, while reruns are left and the rerun can finish inside the job's budget: it
 * may take as long as the attempt did or as its ceiling, whichever is less. A suite stopped as too slow, by this runner
 * or by scripts/test-workbench.mjs (WORKBENCH_CEILING_SECONDS), does not: it was slow, not flaky.
 */
export function shouldRerun({
  outcome,
  seconds,
  reruns,
  maxReruns = MAX_RERUNS,
  ceilingSeconds = SUITE_CEILING_SECONDS,
  elapsedSeconds = 0,
  budgetSeconds = Infinity,
}) {
  if (outcome === 0 || outcome === 'ceiling' || reruns >= maxReruns || seconds >= WORKBENCH_CEILING_SECONDS - 30) return false;
  return elapsedSeconds + Math.min(Math.max(seconds, 60), ceilingSeconds) <= budgetSeconds;
}

/** A GitHub Actions workflow command's message, with the characters it treats specially escaped. */
export const commandMessage = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** The warning annotation for a suite that failed, then passed when it ran again. */
export function flakyAnnotation(key, firstFailure) {
  return `::warning title=Flaky suite::${commandMessage(`${key} failed then passed: ${firstFailure}`)}`;
}

/** The job summary's section on flaky suites, from `[{ key, firstFailure }]`; empty without any. */
export function flakySummaryMarkdown(flaky, shard) {
  if (!flaky.length) return '';
  const cell = (text) => text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/`/g, "'").slice(0, 300);
  return [
    `### Flaky browser suites${shard ? ` in shard ${shard}` : ''}`,
    '',
    'These suites failed, then passed when they ran again, so the job passed. Each one is a flake to fix at its cause.',
    '',
    '| Suite | First failure |',
    '| --- | --- |',
    ...flaky.map(({ key, firstFailure }) => `| \`${key}\` | ${cell(firstFailure)} |`),
    '',
  ].join('\n');
}

/**
 * Stops a suite and everything it started. A plain kill stops only the shell, and Electron keeps running (#554).
 * Windows: taskkill ends the whole tree. macOS and Linux: the suite runs in its own process group, which is killed.
 */
function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    // The group already exited.
  }
}

/** The page call recorded in the progress file and how long before `now` it returned, or undefined. */
function lastPageCall(file, now) {
  try {
    const { mtimeMs } = fs.statSync(file);
    return `${fs.readFileSync(file, 'utf8').trim() || '(unknown)'} (${Math.round((now - mtimeMs) / 1000)}s ago)`;
  } catch {
    return undefined;
  }
}

/**
 * Runs one suite with its output passed through. Resolves `{ outcome, output }`: the exit code, or 'hang' / 'ceiling'
 * when the watchdog stopped it and killed its process tree. `limits` overrides the watchdog's limits and how often it looks.
 */
export function runSuite(command, env, onChild = () => {}, limits = {}) {
  const { hangSeconds = HANG_SECONDS, ceilingSeconds = SUITE_CEILING_SECONDS, checkMs = 5_000 } = limits;
  return new Promise((resolve) => {
    const progressFile = path.join(os.tmpdir(), `gnosis-suite-progress-${process.pid}-${Date.now()}`);
    const output = new SuiteOutput();
    // Detached on macOS and Linux makes the suite the leader of its own process group, so the group can be killed.
    const child = spawn(command, {
      cwd: root,
      env: { ...env, [PROGRESS_FILE_VARIABLE]: progressFile },
      shell: true,
      stdio: ['inherit', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    onChild(child);
    const startedAt = Date.now();
    let lastProgressAt = startedAt;
    let pageCallAt = 0;
    let stopped;
    let done = false;
    let grace;
    let drain;
    for (const [stream, target] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ])
    {
      // Decoded as UTF-8 across chunks, so a character split between two chunks stays whole.
      stream.setEncoding('utf8');
      stream.on('data', (text) => {
        target.write(text);
        if (output.push(text, stream === child.stderr ? 'stderr' : 'stdout')) lastProgressAt = Date.now();
      });
    }
    const finish = (code) => {
      // After the grace period, the late exit of the killed shell must not touch the next suite.
      if (done) return;
      done = true;
      clearInterval(watchdog);
      clearTimeout(grace);
      clearTimeout(drain);
      onChild(undefined);
      // A process the suite left behind may still hold the pipes; it must not keep this runner alive.
      child.stdout.destroy();
      child.stderr.destroy();
      fs.rmSync(progressFile, { force: true });
      resolve({ outcome: stopped ?? code, output });
    };
    const watchdog = setInterval(() => {
      const now = Date.now();
      try {
        const { mtimeMs } = fs.statSync(progressFile);
        if (mtimeMs > pageCallAt) {
          pageCallAt = mtimeMs;
          lastProgressAt = Math.max(lastProgressAt, now);
        }
      } catch {
        // No page call has returned yet.
      }
      const verdict = watchdogVerdict({ now, startedAt, lastProgressAt, hangSeconds, ceilingSeconds });
      if (!verdict || stopped) return;
      stopped = verdict;
      const why =
        verdict === 'hang'
          ? `made no progress for ${hangSeconds}s: no call into a page returned, and it printed no step or result`
          : `was still running after ${ceilingSeconds}s`;
      const call = lastPageCall(progressFile, now);
      console.log(
        [
          `\n✖ The suite ${why}. Killing its process tree.`,
          `  Last recorded page call that returned: ${call ?? 'none'}`,
          `  Its last ${output.tail().length} output lines:`,
          ...output.tail().map((line) => `  | ${line}`),
        ].join('\n')
      );
      output.stopReason = `${verdict === 'hang' ? 'Hung' : 'Stopped'}: it ${why}`;
      killTree(child);
      // A killed tree exits at once. If the shell still does not report an exit, move on anyway.
      // A shell that outlives its kill (taskkill failed on Windows) must not keep this runner alive after the last suite.
      grace = setTimeout(() => {
        child.unref();
        finish(1);
      }, 10_000);
    }, checkMs);
    // 'close' comes once the output is read to its end. A process the suite started and left running can hold the
    // pipes open, so the exit code counts after a short wait for the rest of the output.
    const exited = (status, signal) => status ?? (signal ? 1 : 0);
    child.on('close', (status, signal) => finish(exited(status, signal)));
    child.on('exit', (status, signal) => {
      // The suite has ended, so it can no longer hang; its result counts once the output is in.
      clearInterval(watchdog);
      drain = setTimeout(() => finish(exited(status, signal)), 5_000);
    });
    child.on('error', () => finish(1));
  });
}

async function main() {
  const scripts = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;
  const durations = JSON.parse(fs.readFileSync(path.resolve(root, argument('--weights') ?? DURATION_FILES.linux), 'utf8'));
  let all = browserSuites(scripts);
  // A pull request's macOS and Windows jobs run only the suites that can behave differently there; Linux runs all.
  if (process.argv.includes('--os-sensitive')) {
    all = osSensitiveSuites(all);
    if (!process.argv.includes('--list') && !argument('--verify'))
      console.log(`Running the ${all.length} OS-sensitive suites (scripts/browser-suite-platforms.mjs). Linux runs every suite.`);
  }
  const verify = argument('--verify');
  if (verify) {
    // Every suite must land in exactly one shard, or a CI shard silently skips it.
    const count = Number(verify);
    const seen = new Map();
    for (let i = 1; i <= count; i++)
      for (const s of shardSuites(all, durations, i, count)) seen.set(s.key, (seen.get(s.key) ?? 0) + 1);
    const missing = all.filter((s) => seen.get(s.key) !== 1).map((s) => s.key);
    const keys = new Set(all.map((s) => s.key));
    if (missing.length || keys.size !== all.length)
      throw new Error(`Shards do not cover each suite exactly once: ${missing.join(', ') || 'duplicate suite keys'}`);
    const unmeasured = all.filter((s) => typeof durations[s.key] !== 'number').map((s) => s.key);
    console.log(
      `${all.length} browser suites cover ${count} shards exactly once.${unmeasured.length ? ` Unmeasured (median weight): ${unmeasured.join(', ')}` : ''}`
    );
    return;
  }
  const only = argument('--suite');
  if (process.argv.includes('--suite')) {
    // One suite on demand (.github/workflows/suite.yml). An unknown name fails here, not by running every suite.
    const suite = findSuite(all, only);
    if (!suite) {
      const keys = all.map((entry) => entry.key).join(', ');
      console.error(`Unknown browser suite "${only ?? ''}". The CI suites: ${keys}`);
      process.exitCode = 2;
      return;
    }
    all = [suite];
  }
  if (process.argv.includes('--perf')) {
    // Timing assertions fail the run here, also in a container or on a runner (tests/perf-budget.ts).
    process.env.GNOSIS_PERF = '1';
    // Within the suites picked so far, so --os-sensitive --perf runs the timed OS-sensitive suites.
    const timed = new Set(perfSuites(scripts).map((suite) => suite.key));
    all = all.filter((suite) => timed.has(suite.key));
  }
  const shard = argument('--shard');
  let selected = all;
  if (shard) {
    const [index, count] = shard.split('/').map(Number);
    if (!(count >= 1 && index >= 1 && index <= count)) throw new Error(`Invalid --shard ${shard}; expected i/n`);
    selected = shardSuites(all, durations, index, count);
  }
  if (process.argv.includes('--list')) {
    for (const suite of selected) console.log(`${String(durations[suite.key] ?? '?').padStart(4)}s  ${suite.key}`);
    return;
  }
  // Windows names the variable `Path`; extend whichever spelling exists so the child sees one entry.
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const env = { ...process.env, [pathKey]: `${path.join(root, 'node_modules/.bin')}${path.delimiter}${process.env[pathKey] ?? ''}` };
  // An enforced timing run (--perf) exists to catch a regression, which a second try could hide.
  const maxReruns = process.argv.includes('--no-rerun') || process.argv.includes('--perf') ? 0 : MAX_RERUNS;
  const measured = {};
  /** @type {Map<string, string>} each suite's result line in the summary */
  const results = new Map();
  const failed = [];
  const flaky = [];
  let reruns = 0;
  const budget = jobBudgetSeconds({ shards: shard ? Number(shard.split('/')[1]) : undefined });
  const started = performance.now();
  // A detached suite does not get the terminal's Ctrl+C, so a stop is passed on to the suite that is running.
  let running;
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => {
      if (running) killTree(running);
      process.exit(signal === 'SIGTERM' ? 143 : 130);
    });
  const describe = (outcome) => (outcome === 'hang' ? 'hung' : outcome === 'ceiling' ? 'stopped at the ceiling' : 'failed');
  for (const [index, suite] of selected.entries()) {
    const ceiling = suiteCeilingSeconds(suite.key, durations);
    let firstFailure;
    for (let attempt = 1; ; attempt++) {
      console.log(`\n▶ ${suite.key}${attempt > 1 ? ' (run again)' : ''}: ${suite.command}`);
      const suiteStarted = performance.now();
      const { outcome, output } = await runSuite(suite.command, env, (child) => (running = child), { ceilingSeconds: ceiling });
      const seconds = Math.round((performance.now() - suiteStarted) / 1000);
      measured[suite.key] = seconds;
      if (outcome === 0) {
        if (firstFailure === undefined) {
          console.log(`✔ ${suite.key} (${seconds}s)`);
          results.set(suite.key, `✔ passed  ${String(seconds).padStart(5)}s  ${suite.key}`);
        } else {
          // Passing the second time keeps the job green, but the flake is recorded where it is seen.
          console.log(`⚠ ${suite.key} (${seconds}s) passed when run again: FLAKY`);
          console.log(flakyAnnotation(suite.key, firstFailure));
          flaky.push({ key: suite.key, firstFailure });
          results.set(suite.key, `⚠ flaky   ${String(seconds).padStart(5)}s  ${suite.key}: ${firstFailure}`);
        }
        break;
      }
      console.log(`✖ ${suite.key} (${seconds}s) ${describe(outcome)}`);
      // The suites still to run need their time too: their measured durations, or a minute each.
      const ahead = selected.slice(index + 1).reduce((sum, next) => sum + (durations[next.key] ?? 60), 0);
      const elapsedSeconds = (performance.now() - started) / 1000 + ahead;
      const rerun = { outcome, seconds, reruns, maxReruns, ceilingSeconds: ceiling, elapsedSeconds, budgetSeconds: budget };
      if (attempt === 1 && reruns < maxReruns && !shouldRerun(rerun) && shouldRerun({ ...rerun, budgetSeconds: Infinity }))
        console.log(`  Not running ${suite.key} again: with the suites still to run, it might not finish inside the job's ${budget}s.`);
      if (attempt === 1 && shouldRerun(rerun)) {
        firstFailure = output.failureSummary();
        reruns++;
        console.log(`  Running ${suite.key} once more to tell a flake from a failure: ${firstFailure}`);
        continue;
      }
      failed.push(suite.key);
      results.set(suite.key, `✖ ${describe(outcome).padEnd(7)} ${String(seconds).padStart(5)}s  ${suite.key}${attempt > 1 ? ' (twice)' : ''}`);
      break;
    }
  }
  const out = argument('--durations');
  if (out) fs.writeFileSync(out, JSON.stringify(measured, null, 2) + '\n');
  // Suite output runs to thousands of lines, so repeat each result in one place, slowest first.
  const minutes = ((performance.now() - started) / 60000).toFixed(1);
  console.log(`\nSummary${shard ? ` of shard ${shard}` : ''}: ${selected.length} suites in ${minutes} min`);
  for (const [key] of Object.entries(measured).sort((a, b) => b[1] - a[1])) console.log(`  ${results.get(key)}`);
  console.log(
    `\n${selected.length - failed.length}/${selected.length} browser suites passed${shard ? ` in shard ${shard}` : ''}.`
  );
  if (flaky.length) {
    console.log(`Flaky (failed, then passed): ${flaky.map((entry) => entry.key).join(', ')}`);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, flakySummaryMarkdown(flaky, shard));
  }
  if (failed.length) {
    console.log(`Failed: ${failed.join(', ')}`);
    process.exitCode = 1;
  }
}

/** Whether node was asked to run this file, also through a symlinked path such as a linked node_modules. */
function isMain() {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(self);
  } catch {
    return false;
  }
}

if (isMain()) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

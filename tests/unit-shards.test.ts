import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { DURATION_FILES, NATIVE_PR_SHARDS, NATIVE_SHARDS, browserSuites, shardSuites } from '../scripts/run-browser-suites.mjs';
import { shardRuns, unitShard, unitTestFiles, usesTestPart } from '../scripts/run-unit-tests.mjs';
import { inPart, testPart } from './support/test-part';

const scripts = (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts;
const workflow = readFileSync('.github/workflows/checks.yml', 'utf8');

// CI runs the Windows unit tests in shards (scripts/run-unit-tests.mjs). A file left out of every shard never runs there.
void test('the unit shards run every npm test file, and split the long ones by test', () => {
  const files = unitTestFiles(scripts);
  assert.ok(files.includes('tests/unit-shards.test.ts') && files.length > 100);
  assert.ok(usesTestPart('tests/conflict-resolution.test.ts'), 'the conflict-resolution tests run in parts');
  assert.ok(usesTestPart('tests/conflict-resolution-shallow.test.ts'), 'so does the file that imports them');
  assert.ok(!usesTestPart('tests/pr-state.test.ts'));
  const count = Number(/run-unit-tests\.mjs --shard \$\{\{ matrix\.shard \}\}\/(\d+)/.exec(workflow)?.[1]);
  assert.ok(count >= 2, 'checks.yml runs the unit shards');
  const runs = new Map<string, number>();
  for (let index = 1; index <= count; index++)
    for (const file of unitShard(files, index, count).files) runs.set(file, (runs.get(file) ?? 0) + 1);
  for (const file of files) assert.equal(runs.get(file), usesTestPart(file) ? count : 1, file);
});

// A test file missing from the `test` script never runs, locally or in CI (five did, unnoticed, until the test sweep).
void test('every unit test file on disk is in the npm test script', () => {
  const listed = new Set(unitTestFiles(scripts));
  // Any depth and any script extension: the script runs only top-level .ts(x) files, so anything else fails here.
  const onDisk = readdirSync('tests', { recursive: true, encoding: 'utf8' })
    .filter(name => /\.test\.[cm]?[jt]sx?$/.test(name))
    .map(name => `tests/${name.replaceAll('\\', '/')}`);
  assert.deepEqual(onDisk.filter(file => !listed.has(file)), []);
});

void test('the parts of a split file run each of its tests exactly once', () => {
  assert.equal(testPart(''), undefined);
  assert.deepEqual(testPart('2/3'), { index: 2, count: 3 });
  assert.throws(() => testPart('4/3'));
  for (const count of [1, 2, 3]) {
    for (let position = 0; position < 10; position++) {
      const parts = Array.from({ length: count }, (_, i) => i + 1).filter((index) =>
        inPart(position, { index, count })
      );
      assert.equal(parts.length, 1);
    }
  }
});

// The native browser jobs in checks.yml must use the shard counts NATIVE_SHARDS (main) and NATIVE_PR_SHARDS (pull
// requests) name, and balance by a duration file that measures every suite.
void test('the native browser jobs match NATIVE_SHARDS and NATIVE_PR_SHARDS and balance every suite by measured durations', () => {
  const suites = browserSuites(scripts);
  const include = /include: \$\{\{ fromJSON\(github\.event_name == 'pull_request' && '(\[.*?\])' \|\| '(\[.*?\])'\) \}\}/.exec(workflow);
  assert.ok(include, 'checks.yml picks the native matrix by event');
  type Row = { os: string; platform: string; shards: number; shard: number; timeout: number };
  const [pr, main] = [JSON.parse(include[1]) as Row[], JSON.parse(include[2]) as Row[]];
  for (const [rows, counts, label] of [
    [pr, NATIVE_PR_SHARDS, 'pull requests'],
    [main, NATIVE_SHARDS, 'main'],
  ] as const) {
    for (const [platform, name] of [
      ['darwin', 'macos'],
      ['win32', 'windows'],
    ] as const) {
      const count = counts[platform];
      assert.deepEqual(
        rows.filter((row) => row.platform === name).map((row) => [row.shards, row.shard]),
        Array.from({ length: count }, (_, i) => [count, i + 1]),
        `${name} shards on ${label} in checks.yml`
      );
      assert.ok(rows.filter((row) => row.platform === name).every((row) => row.timeout >= 30), `${name} timeouts`);
      assert.equal(DURATION_FILES[platform], `scripts/browser-suite-durations-${name}.json`);
      const durations = JSON.parse(readFileSync(DURATION_FILES[platform], 'utf8')) as Record<string, number>;
      const unmeasured = suites.filter((suite) => typeof durations[suite.key] !== 'number').map((suite) => suite.key);
      assert.deepEqual(unmeasured, [], `Measure these suites on ${name}: ${unmeasured.join(', ')}`);
      const shards = Array.from({ length: count }, (_, i) => shardSuites(suites, durations, i + 1, count).length);
      assert.equal(
        shards.reduce((sum, size) => sum + size, 0),
        suites.length
      );
    }
  }
});

type Job = { if?: string; strategy?: { matrix?: { os?: unknown } }; steps?: { id?: string; run?: string }[] };
const jobs = (parse(workflow) as { jobs: Record<string, Job> }).jobs;

// Pull requests run the light set; main, manual runs and the full-ci label run the full set. One output, `heavy`,
// gates every heavy job, and a gate without output (a failed `changes` job) runs them.
void test('checks.yml gates the heavy jobs on the one `heavy` output, and the native suites on `native`', () => {
  const on = (parse(workflow) as { on: { pull_request: { types: string[] }; workflow_dispatch?: unknown } }).on;
  assert.ok(on.pull_request.types.includes('labeled') && on.pull_request.types.includes('unlabeled'));
  assert.ok('workflow_dispatch' in on);
  for (const name of ['browser', 'unit-windows', 'package'])
    assert.match(jobs[name].if ?? '', /needs\.changes\.outputs\.heavy != 'false'/, name);
  assert.match(jobs['native-browser'].if ?? '', /needs\.changes\.outputs\.native != 'false'/);
  assert.equal(
    jobs.check.strategy?.matrix?.os,
    `\${{ fromJSON(needs.changes.outputs.heavy == 'false' && '["ubuntu-latest"]' || '["ubuntu-latest","macos-latest","windows-latest"]') }}`
  );
  assert.doesNotMatch(jobs.check.if ?? '', /heavy/, 'Check runs its Linux row in the light set');
  for (const name of ['extension', 'site']) assert.doesNotMatch(jobs[name].if ?? '', /heavy|native/, name);
});

/** Runs the `decide` step of the `changes` job with a fake `gh`, and returns its outputs. */
function decide(env: Record<string, string>, labels: string[] | 'fail') {
  const script = jobs.changes.steps?.find((step) => step.id === 'decide')?.run;
  assert.ok(script);
  const dir = mkdtempSync(path.join(tmpdir(), 'gnosis-decide-'));
  try {
    const gh = path.join(dir, 'gh');
    writeFileSync(gh, labels === 'fail' ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\nprintf '%s\\n' ${labels.map((l) => `'${l}'`).join(' ')}\n`);
    chmodSync(gh, 0o755);
    const output = path.join(dir, 'output');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-e', '-c', script], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH ?? ''}`,
        GITHUB_OUTPUT: output,
        REPO: 'o/r',
        PR: '1',
        ACTION: 'synchronize',
        LABEL: '',
        STATE: 'open',
        LISTED: 'success',
        SHARED: 'false',
        APP: 'true',
        APP_MARKDOWN: 'false',
        SITE: 'false',
        EXTENSION: 'false',
        ...env,
      },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return Object.fromEntries(
      readFileSync(output, 'utf8')
        .trim()
        .split('\n')
        .map((line) => line.split('=') as [string, string])
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

void test('the changes job runs the light set on a PR, and the full set on main, for full-ci, and when labels fail', { skip: process.platform === 'win32' }, () => {
  const pr = { EVENT: 'pull_request' };
  const all = { app: 'true', site: 'true', extension: 'true' };
  const none = { app: 'false', site: 'false', extension: 'false', heavy: 'false', native: 'false' };
  const label = (name: string, state = 'open') => ({ ...pr, ACTION: 'labeled', LABEL: name, STATE: state });
  assert.deepEqual(decide(label('bug'), ['bug', 'full-ci']), none, 'another label runs nothing');
  assert.deepEqual(decide({ ...label('bug'), ACTION: 'unlabeled' }, ['full-ci']), none);
  assert.deepEqual(decide(label('full-ci', 'closed'), ['full-ci']), none, 'nothing runs on a closed PR');
  assert.deepEqual(decide(label('full-ci'), ['full-ci']), { heavy: 'true', app: 'true', site: 'false', extension: 'false', native: 'true' });
  assert.deepEqual(decide({ ...label('native-ci'), ACTION: 'unlabeled' }, []), { heavy: 'false', app: 'true', site: 'false', extension: 'false', native: 'false' });
  assert.deepEqual(decide(pr, ['bug']), { heavy: 'false', app: 'true', site: 'false', extension: 'false', native: 'false' });
  assert.deepEqual(decide(pr, ['full-ci']), { heavy: 'true', app: 'true', site: 'false', extension: 'false', native: 'true' });
  assert.deepEqual(decide(pr, ['native-ci']), { heavy: 'false', ...all, native: 'true' });
  assert.deepEqual(decide(pr, 'fail'), { ...all, heavy: 'true', native: 'true' });
  assert.deepEqual(decide({ ...pr, SHARED: 'true' }, []), { heavy: 'false', ...all, native: 'false' });
  assert.deepEqual(decide({ ...pr, APP: 'false' }, ['full-ci']), { heavy: 'true', app: 'false', site: 'false', extension: 'false', native: 'false' });
  assert.deepEqual(decide({ ...pr, LISTED: 'failure' }, []), { heavy: 'false', ...all, native: 'false' });
  assert.deepEqual(decide({ EVENT: 'push', PR: '' }, 'fail'), { heavy: 'true', app: 'true', site: 'false', extension: 'false', native: 'true' });
  assert.deepEqual(decide({ EVENT: 'push', PR: '', APP: 'false', SITE: 'true' }, 'fail'), { heavy: 'true', app: 'false', site: 'true', extension: 'false', native: 'false' });
  assert.deepEqual(decide({ EVENT: 'workflow_dispatch', PR: '', LISTED: 'skipped' }, 'fail'), { heavy: 'true', ...all, native: 'true' });
});

/** Runs `tsx --test` on files with an environment, and returns how many tests passed and failed. */
function runFixture(files: string[], env: NodeJS.ProcessEnv) {
  const tsx = createRequire(import.meta.url).resolve('tsx/cli');
  // Without NODE_TEST_CONTEXT, which marks this process as a test file, the child runs its files as a top-level runner.
  const clean = { ...env };
  delete clean.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [tsx, '--test', ...files], { env: clean, encoding: 'utf8' });
  const count = (name: string) => Number(new RegExp(`^ℹ ${name} (\\d+)`, 'm').exec(result.stdout)?.[1] ?? NaN);
  return { pass: count('pass'), fail: count('fail'), output: result.stdout + result.stderr };
}

// GNOSIS_TEST_PART reaches only the process that runs the split files. A file that does not split, even one that
// imports the helpers, runs every test in every shard, also when the variable is already set around the runner.
void test('under a shard, a file that is not split runs in full and a split file runs its part', () => {
  const whole = 'tests/fixtures/test-part/whole.ts';
  const split = 'tests/fixtures/test-part/split.ts';
  const isSplit = (file: string) => file === split;
  let wholeShards = 0;
  for (const index of [1, 2]) {
    const runs = shardRuns([whole, split], index, 2, { ...process.env, GNOSIS_TEST_PART: '1/2' }, isSplit);
    const splitRun = runs.find((run) => run.files.includes(split));
    assert.ok(splitRun && !splitRun.files.includes(whole));
    assert.equal(splitRun.env.GNOSIS_TEST_PART, `${index}/2`);
    const splitResult = runFixture(splitRun.files, splitRun.env);
    assert.deepEqual([splitResult.pass, splitResult.fail], [2, 0], splitResult.output);
    const wholeRun = runs.find((run) => run.files.includes(whole));
    if (!wholeRun) continue;
    wholeShards++;
    assert.equal(wholeRun.env.GNOSIS_TEST_PART, undefined);
    const wholeResult = runFixture(wholeRun.files, wholeRun.env);
    assert.deepEqual([wholeResult.pass, wholeResult.fail], [4, 0], wholeResult.output);
  }
  assert.equal(wholeShards, 1, 'a file that is not split runs in one shard');
});

void test('a split file that uses describe fails with a message instead of running its tests in every part', () => {
  const result = runFixture(['tests/fixtures/test-part/describe.ts'], { ...process.env, GNOSIS_TEST_PART: '1/2' });
  assert.match(result.output, /describe is not supported in a file split by tests\/support\/test-part\.ts/);
});

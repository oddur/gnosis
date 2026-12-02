import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { waitUntil } from './wait-until';
import {
  exitWhenHeld as exitWhenHeldUntyped,
  removeDetached as removeDetachedUntyped,
  suiteExitCode,
} from '../scripts/electron-test-build.mjs';

const exitCode = suiteExitCode as (code: number | null, resultFile: string) => number;
const exitWhenHeld = exitWhenHeldUntyped as (
  ms?: number,
  options?: { exit?: (code: number) => void; resources?: () => string[] }
) => NodeJS.Timeout;
const runners = ['test-workbench.mjs', 'test-explainer.mjs', 'test-electron-smoke.mjs'];
const removeDetached = removeDetachedUntyped as (dir: string) => import('node:child_process').ChildProcess | undefined;

void test('a browser suite passes only when Electron exits 0 and the suite reported success', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-suite-result-'));
  const file = path.join(dir, 'result');
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.equal(exitCode(0, file), 1, 'Exit 0 with no recorded result, as after app.quit() or an automatic quit');
    fs.writeFileSync(file, '1');
    assert.equal(exitCode(0, file), 1, 'Exit 0 although the suite recorded a failure');
    assert.equal(exitCode(1, file), 1);
    assert.equal(exitCode(null, file), 1, 'Killed by a signal');
    fs.writeFileSync(file, '0');
    assert.equal(exitCode(0, file), 0);
    assert.equal(exitCode(1, file), 1, 'A crash after reporting success still fails');
  } finally {
    console.error = quiet;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('every Electron browser runner checks the reported suite result', () => {
  for (const runner of runners) {
    const source = fs.readFileSync(path.join('scripts', runner), 'utf8');
    assert.match(source, /suiteExitCode\(/, `${runner} must not trust Electron's exit code alone`);
    assert.match(source, /\[suiteResultVariable\]/, `${runner} must give the suite a result file`);
  }
});

void test('every Electron browser runner ends after its suite, without waiting on cleanup (#447)', () => {
  for (const runner of runners) {
    const source = fs.readFileSync(path.join('scripts', runner), 'utf8');
    assert.match(source, /removeDetached\(/, `${runner} must remove its directory in a detached process`);
    assert.doesNotMatch(source, /\brmSync\(|\.rm\(/, `${runner} must not wait on removing its directory`);
    assert.match(source, /exitWhenHeld\(/, `${runner} must end when something still holds it`);
  }
});

void test('a held runner ends with the decided code and names what held it', async () => {
  const errors: unknown[] = [];
  const quiet = console.error;
  console.error = (...args: unknown[]) => errors.push(args.join(' '));
  const previous = process.exitCode;
  process.exitCode = 1;
  try {
    const code = await new Promise<number>((resolve) => {
      // A ref'd timer stands in for whatever held the runner; the backstop's own timer is unref'd.
      const held = setTimeout(() => resolve(-1), 2_000);
      const timer = exitWhenHeld(10, {
        exit: (exitCode: number) => {
          clearTimeout(held);
          resolve(exitCode);
        },
        resources: () => ['TCPSocketWrap', 'Timeout'],
      });
      assert.equal(timer.hasRef(), false, 'A runner that ends by itself is not delayed');
    });
    assert.equal(code, 1);
    assert.match(String(errors[0]), /Still open \(2\): TCPSocketWrap, Timeout/);
  } finally {
    console.error = quiet;
    process.exitCode = previous;
  }
});

void test('a suite directory is removed by a detached process the runner does not wait on', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-suite-remove-'));
  fs.writeFileSync(path.join(dir, 'result'), '0');
  const child = removeDetached(dir);
  assert.ok(child, 'The removal started');
  await waitUntil(() => !fs.existsSync(dir), 'the detached process to remove the directory', () => fs.existsSync(dir) && fs.readdirSync(dir));
});

import { spawn } from 'node:child_process';
import console from 'node:console';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers';

const shim = path.resolve('tests/electron-test-shim.ts');

/** Routes test imports of 'electron' through the display-independent shim. */
export const electronTestShim = {
  name: 'electron-test-shim',
  setup(build) {
    build.onResolve({ filter: /^electron$/ }, (args) =>
      args.importer === shim ? { path: 'electron', external: true } : { path: shim }
    );
  },
};

/** Where tests/electron-test-shim.ts records the code a suite exited with. */
export const suiteResultVariable = 'GNOSIS_TEST_RESULT_FILE';

/**
 * Electron's own exit code is not enough: it is 0 when the app quits by itself or through app.quit().
 * A suite passes only when Electron exits 0 and the suite recorded success through the shim.
 */
export function suiteExitCode(code, resultFile) {
  if (code !== 0) return 1;
  const reported = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8') : null;
  if (reported === '0') return 0;
  console.error(
    reported === null
      ? 'Electron exited 0, but the suite never reported success. End it with app.exit(0), or app.exit(1) on failure.'
      : `Electron exited 0, but the suite reported exit code ${reported}.`
  );
  return 1;
}

/**
 * Removes a suite's temporary directory in a detached process, so the runner never waits on it. Helper processes of
 * an Electron that was ended may hold the profile on Windows, and a removal that waits on them, even off the main
 * thread, could hold the runner's exit (#447). Cleanup does not decide the result.
 */
export function removeDetached(dir, spawnProcess = spawn) {
  const script =
    "require('node:fs').rmSync(process.argv[1], { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })";
  const warn = (error) => console.warn(`Could not start removing ${dir}: ${error.message}`);
  try {
    const child = spawnProcess(process.execPath, ['-e', script, dir], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', warn);
    child.unref();
    return child;
  } catch (error) {
    warn(error);
    return undefined;
  }
}

/**
 * Ends a runner that has not exited by itself `ms` after its suite ended, with the exit code already decided. On
 * Windows CI a runner sometimes stayed alive after Electron had exited, until the suite's time limit (#447). The
 * timer is unref'd, so a runner that ends by itself is not delayed. It names what still held the runner.
 */
export function exitWhenHeld(
  ms = 5_000,
  { exit = process.exit, resources = () => process.getActiveResourcesInfo() } = {}
) {
  const timer = setTimeout(() => {
    const open = resources();
    console.error(
      `The runner had not exited ${ms / 1000}s after the suite ended; ending it. Still open (${open.length}): ${open.join(', ') || 'nothing named'}.`
    );
    exit(process.exitCode ?? 0);
  }, ms);
  timer.unref();
  return timer;
}

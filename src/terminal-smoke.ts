import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createChildProcessRegistry } from '../lib/child-processes';
import { createTerminalHostProcess } from './terminal-service';

/**
 * The packaged app's terminal check (scripts/check-packaged-terminal.mjs): node-pty is Gnosis's only native module, so
 * a packaging mistake (not unpacked, not rebuilt, not signed) shows only in the built app. With
 * `GNOSIS_TERMINAL_SMOKE=<result file>`, the app starts its terminal host, runs one command in a PTY in a temporary
 * folder, writes what it read to the result file and exits, before any window opens.
 */
export async function runTerminalSmoke(script: string, resultFile: string): Promise<number> {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-pty-smoke-')));
  const registry = createChildProcessRegistry();
  let output = '';
  let exitCode: number | null | undefined;
  let pid: number | undefined;
  const host = { ended: false };
  const complete = () => output.includes('gnosis-pty-42') && output.includes(path.basename(folder));
  const done = new Promise<void>((resolve) => {
    // ConPTY can deliver the last output just after the exit: give it a moment once the shell has exited.
    const settle = () => {
      if (complete()) resolve();
      else setTimeout(resolve, 2_000).unref();
    };
    const terminalHost = createTerminalHostProcess({
      script,
      registry,
      events: {
        spawned: (_id, value) => (pid = value),
        data: (_id, data) => {
          output += data;
          if (exitCode !== undefined && complete()) resolve();
        },
        exit: (_id, code) => {
          exitCode = code;
          settle();
        },
      },
      hostExited: () => {
        host.ended = true;
        resolve();
      },
    });
    // The number is computed by the shell, so the check never matches the command line echoed back.
    const windows = process.platform === 'win32';
    terminalHost.spawn('smoke', {
      file: windows ? 'powershell.exe' : '/bin/sh',
      args: windows
        ? ['-NoLogo', '-NoProfile', '-Command', "Write-Output ('gnosis-pty-' + (40 + 2)); (Get-Location).Path"]
        : ['-c', 'echo gnosis-pty-$((40 + 2)); pwd'],
      cwd: folder,
      env: Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
      ),
      cols: 80,
      rows: 24,
    });
  });
  // A hang is reported, not waited out: the check's own timeout would say less.
  const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 60_000).unref());
  const outcome = await Promise.race([done.then(() => 'done' as const), timeout]);
  const text = output.replace(/\r/g, '');
  const ok =
    outcome === 'done' &&
    !host.ended &&
    exitCode === 0 &&
    text.includes('gnosis-pty-42') &&
    text.includes(path.basename(folder));
  fs.writeFileSync(
    resultFile,
    JSON.stringify(
      {
        ok,
        outcome,
        exitCode,
        pid,
        hostEnded: host.ended,
        folder,
        output: text.slice(-4000),
        platform: process.platform,
        arch: process.arch,
      },
      null,
      2
    )
  );
  await Promise.race([registry.stop(), new Promise((resolve) => setTimeout(resolve, 3_000).unref())]);
  registry.kill();
  fs.rmSync(folder, { recursive: true, force: true });
  return ok ? 0 : 1;
}

import { execFile, execFileSync } from 'child_process';
import { spawn } from 'cross-spawn';
import { childProcesses } from '../child-processes';
import fs from 'fs';
import os from 'os';
import path from 'path';

const cache = new Map<string, string>();
const overrides = new Map<string, string>();

function cacheAndReturn(name: string, resolved: string): string {
  cache.set(name, resolved);
  return resolved;
}

export function setBinaryOverride(name: string, overridePath: string): void {
  if (overridePath) {
    overrides.set(name, overridePath);
  } else {
    overrides.delete(name);
  }
  cache.delete(name);
}

/**
 * Auto-detect the absolute path to a CLI binary, ignoring overrides and cache.
 * On macOS/Linux the user's login shell is invoked so that profile-managed
 * paths (Homebrew, Volta, nvm, etc.) are visible even when launched from Finder/Dock.
 */
export function detectBinaryPath(name: string, extraCandidates: string[] = []): string {
  if (process.platform === 'win32') {
    try {
      const raw = execFileSync('where.exe', [name], { encoding: 'utf-8', timeout: 5000 });
      const result = raw.trim().split('\n')[0].trim();
      if (result) return result;
    } catch {
      /* fall through */
    }
  } else {
    for (const shell of ['/bin/zsh', '/bin/bash']) {
      if (!fs.existsSync(shell)) continue;
      try {
        const result = execFileSync(shell, ['-lc', `which ${name}`], { encoding: 'utf-8', timeout: 5000 }).trim();
        if (result) return result;
      } catch {
        /* try next */
      }
    }
  }

  const home = os.homedir();
  const candidates = [
    `/usr/local/bin/${name}`,
    `/opt/homebrew/bin/${name}`,
    `${home}/.local/bin/${name}`,
    `${home}/.npm-global/bin/${name}`,
    `${home}/.nvm/current/bin/${name}`,
    ...extraCandidates,
  ];

  // Scan nvm versioned directories (newest first)
  const nvmVersionsDir = path.join(home, '.nvm', 'versions', 'node');
  if (fs.existsSync(nvmVersionsDir)) {
    try {
      const versions = fs
        .readdirSync(nvmVersionsDir)
        .filter((d) => d.startsWith('v'))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const v of versions) {
        candidates.push(path.join(nvmVersionsDir, v, 'bin', name));
      }
    } catch {
      /* ignore */
    }
  }

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      console.log(`[detect] ${name} → ${p}`);
      return p;
    }
  }

  console.log(`[detect] ${name} → fallback (not found)`);
  return name;
}

/**
 * Resolve the absolute path to a CLI binary. Checks user overrides first,
 * then cache, then falls back to auto-detection. Explicit setup checks can
 * refresh the cache after a tool is installed or moved, keeping custom paths.
 */
export function resolveBinaryPath(name: string, extraCandidates: string[] = [], refresh = false): string {
  const override = overrides.get(name);
  if (override) return override;

  const cached = cache.get(name);
  if (cached && !refresh) return cached;

  const detected = detectBinaryPath(name, extraCandidates);
  return cacheAndReturn(name, detected);
}

export function checkCliInstalled(name: string, extraCandidates: string[] = [], refresh = false) {
  const resolvedPath = resolveBinaryPath(name, extraCandidates, refresh);
  return { installed: path.isAbsolute(resolvedPath) && fs.existsSync(resolvedPath), resolvedPath };
}

// ── Shared CLI spawn helpers ────────────────────────────────────

export interface StreamingCliOptions {
  /** Absolute path to the CLI binary */
  binPath: string;
  /** CLI name for log prefix and error messages (e.g. "claude") */
  cliName: string;
  /** Arguments to pass to the CLI */
  args: string[];
  /** Content piped to stdin */
  stdinContent: string;
  /** Called for each streaming chunk */
  processLine: (line: string) => void;
  /** Environment overrides (merged with process.env) */
  env?: NodeJS.ProcessEnv;
  /** Working directory for the child process. When set, the CLI auto-discovers
   *  project-local config (.mcp.json, .claude/settings.json, skills) from here. */
  cwd?: string;
  /** Install instructions shown when CLI is not found */
  installHint: string;
  /** Custom error handler for non-zero exit codes. Return an Error or undefined to use default. */
  handleExitError?: (stderr: string) => Error | undefined;
  /** When aborted, kills the child process and rejects with a cancellation error. */
  signal?: AbortSignal;
  /** Disable persistent raw-response logging for ephemeral providers. */
  debugLog?: boolean;
}

/**
 * Spawn a CLI process with streaming stdout line-buffering, debug logging,
 * and ENOENT handling.
 */
function withBinDir(binPath: string, env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const binDir = path.dirname(binPath);
  const existing = env?.PATH ?? process.env.PATH ?? '';
  return { ...env, PATH: `${binDir}${path.delimiter}${existing}` };
}

/**
 * Stops a CLI run. npm installs CLIs as .cmd shims on Windows: the whole tree stops, including the Codex process
 * behind the shim.
 */
function stopCli(proc: { pid?: number; kill(): boolean }) {
  if (process.platform === 'win32' && proc.pid) {
    execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }, (err) => {
      if (err) proc.kill();
    });
  } else {
    proc.kill();
  }
}

/** Quick runs have no caller signal; quitting cancels them through `cancelCliRuns`. */
const quickRuns = new Set<() => void>();
/** Cancels every quick CLI run (streaming runs are cancelled through their callers' signals). */
export function cancelCliRuns(): void {
  for (const cancel of [...quickRuns]) cancel();
}

let refusal: string | undefined;
/** While Gnosis quits, a new CLI run is refused with `message`. `undefined` allows them again (you kept it open). */
export function refuseCliRuns(message: string | undefined): void {
  refusal = message;
}

export function spawnCliStreaming(opts: StreamingCliOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new Error('GNOSIS_CANCELLED'));
      return;
    }
    if (refusal) {
      reject(new Error(refusal));
      return;
    }
    const proc = spawn(opts.binPath, opts.args, {
      env: withBinDir(opts.binPath, opts.env),
      cwd: opts.cwd,
    });
    // Quitting stops it (lib/child-processes.ts). On Windows it may be a .cmd shim, so the tree is stopped.
    childProcesses.trackChild(proc, { tree: true });
    const tag = `[${opts.cliName}]`;

    const onAbort = () => stopCli(proc);
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    proc.on('error', (err: NodeJS.ErrnoException) => {
      opts.signal?.removeEventListener('abort', onAbort);
      if (err.code === 'ENOENT') {
        reject(new Error(`${opts.cliName} CLI not found at "${opts.binPath}". ${opts.installHint}`));
      } else {
        reject(err);
      }
    });

    const debugPath = path.join(os.tmpdir(), `gnosis-${opts.cliName}-last-response.txt`);
    const debugStream = opts.debugLog === false ? undefined : fs.createWriteStream(debugPath, { flags: 'w' });
    const startMs = Date.now();

    let lineBuffer = '';
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      const str = chunk.toString();
      debugStream?.write(str);
      lineBuffer += str;
      const newlineIdx = lineBuffer.lastIndexOf('\n');
      if (newlineIdx === -1) return;
      const completeLines = lineBuffer.slice(0, newlineIdx);
      lineBuffer = lineBuffer.slice(newlineIdx + 1);
      for (const line of completeLines.split('\n')) opts.processLine(line);
      const elapsed = ((Date.now() - startMs) / 1000).toFixed(1);
      console.log(`${tag} +${elapsed}s streaming...`);
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    proc.stdin.on('error', () => {
      // Ignore EPIPE — the process may exit before stdin write completes
    });
    proc.stdin.write(opts.stdinContent);
    proc.stdin.end();

    proc.on('close', (code: number | null) => {
      debugStream?.end();
      opts.signal?.removeEventListener('abort', onAbort);
      if (lineBuffer.trim()) opts.processLine(lineBuffer);
      if (opts.signal?.aborted) {
        reject(new Error('GNOSIS_CANCELLED'));
        return;
      }
      if (code === 0) {
        const elapsed = ((Date.now() - startMs) / 1000).toFixed(1);
        console.log(`${tag} CLI finished in ${elapsed}s${debugStream ? ` -> ${debugPath}` : ''}`);
        resolve();
      } else {
        console.error(`${tag} CLI exited with code ${String(code)}. stderr: ${stderr || '(empty)'}`);
        if (debugStream) console.error(`${tag} Raw stdout saved to: ${debugPath}`);
        const custom = opts.handleExitError?.(stderr);
        reject(custom ?? new Error(`${opts.cliName} CLI exited with code ${String(code)}: ${stderr.slice(0, 300)}`));
      }
    });
  });
}

export interface QuickCliOptions {
  binPath: string;
  cliName: string;
  args: string[];
  stdinContent: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  installHint: string;
  /** The error for a non-zero exit, from its stderr and stdout (a JSON result carries its own error). */
  handleExitError?: (stderr: string, stdout: string) => Error | undefined;
}

/**
 * Spawn a CLI process collecting all stdout as text. Used for non-streaming
 * calls like smart imports.
 */
export function spawnCliQuick(opts: QuickCliOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    if (refusal) {
      reject(new Error(refusal));
      return;
    }
    const proc = spawn(opts.binPath, opts.args, {
      env: withBinDir(opts.binPath, opts.env),
      cwd: opts.cwd,
    });
    childProcesses.trackChild(proc, { tree: true });
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      stopCli(proc);
    };
    quickRuns.add(cancel);

    proc.on('error', (err: NodeJS.ErrnoException) => {
      quickRuns.delete(cancel);
      if (err.code === 'ENOENT') {
        reject(new Error(`${opts.cliName} CLI not found at "${opts.binPath}". ${opts.installHint}`));
      } else {
        reject(err);
      }
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    proc.stdin.on('error', () => {
      // Ignore EPIPE — the process may exit before stdin write completes
    });
    proc.stdin.write(opts.stdinContent);
    proc.stdin.end();

    proc.on('close', (code: number | null) => {
      quickRuns.delete(cancel);
      if (cancelled) {
        reject(new Error('GNOSIS_CANCELLED'));
        return;
      }
      if (code === 0) {
        resolve(stdout.trim());
      } else {
        const custom = opts.handleExitError?.(stderr, stdout);
        reject(custom ?? new Error(`${opts.cliName} CLI exited with code ${String(code)}: ${stderr.slice(0, 300)}`));
      }
    });
  });
}

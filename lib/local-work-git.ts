import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { childProcesses } from './child-processes';

/**
 * Runs Git for Local work (main process only). It never prompts, takes no optional locks (so `git status` does not
 * rewrite the index under the reader's own Git), and reads the repository the command names, not one an inherited
 * GIT_DIR points at.
 */
export interface LocalGitOptions {
  timeout?: number;
  signal?: AbortSignal;
  maxBuffer?: number;
  /** Exit codes that still mean success, such as 1 for `git diff --no-index` when the files differ. */
  okCodes?: number[];
  encoding?: 'utf8' | 'buffer';
  /** Written to the command's standard input, which is then closed. */
  input?: string;
  /**
   * A fetch: keep SSH from waiting on a prompt nobody sees (BatchMode), unless the reader configured their own SSH
   * command (`GIT_SSH`, `GIT_SSH_COMMAND` or the repository's `core.sshCommand`, passed as `sshCommand`).
   */
  batchSsh?: { sshCommand?: string };
}
export type LocalGitRunner = (cwd: string, args: string[], options?: LocalGitOptions) => Promise<string>;

/** Whether a fetch may set `GIT_SSH_COMMAND` to BatchMode: never over the reader's own SSH setup. */
export function batchSshAllowed(env: NodeJS.ProcessEnv, sshCommand: string | undefined) {
  return !env.GIT_SSH_COMMAND && !env.GIT_SSH && !sshCommand?.trim();
}

export function localGitEnvironment(batchSsh?: { sshCommand?: string }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    SSH_ASKPASS_REQUIRE: 'never',
    LC_ALL: 'C',
  };
  // A fetch must not wait on a passphrase or host-key prompt nobody sees.
  if (batchSsh && batchSshAllowed(env, batchSsh.sshCommand)) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

export function runLocalGitBuffer(cwd: string, args: string[], options: LocalGitOptions = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      ['--no-optional-locks', '-c', 'core.quotePath=false', ...args],
      {
        cwd,
        encoding: 'buffer',
        env: localGitEnvironment(options.batchSsh),
        maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
        timeout: options.timeout,
        signal: options.signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        const code = typeof error.code === 'number' ? error.code : undefined;
        if (code !== undefined && options.okCodes?.includes(code)) {
          resolve(stdout);
          return;
        }
        const detail =
          error.code === 'ENOENT'
            ? existsSync(cwd)
              ? 'Git isn’t installed or isn’t on PATH.'
              : `Cannot open ${cwd}.`
            : error.killed
              ? 'Git took too long to answer.'
              : stderr.toString('utf8').trim().split('\n').at(-1);
        reject(Object.assign(new Error(detail || error.message), { code: error.code, killed: error.killed }));
      }
    );
    childProcesses.trackChild(child);
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}

export const runLocalGit: LocalGitRunner = async (cwd, args, options) =>
  (await runLocalGitBuffer(cwd, args, options)).toString('utf8');

/** At most `count` tasks at once, in the order they asked. */
export function createLimiter(count: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    // A finishing task hands its slot straight to the next waiter, so no new caller can take it in between.
    if (active >= count) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

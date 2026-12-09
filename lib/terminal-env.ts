/**
 * The worktree terminal's shell and environment (docs/terminal.md). Main picks both: the renderer only asks for "a
 * terminal for this worktree", and never sends a command, a folder or a variable.
 */

/** Gnosis's own variables, and Electron's and Vite's: none of them is the user's, and some change how a child runs. */
const DROPPED = /^(ELECTRON_|GNOSIS_|VITE_)/i;

/**
 * The user's login environment for a terminal: Gnosis's environment without `ELECTRON_*`, `GNOSIS_*` and `VITE_*`,
 * with `TERM_PROGRAM=gnosis` and `COLORTERM=truecolor`. Gnosis's harness variables (Settings › AI) are not in it: they
 * are added to its own AI runs only.
 */
export function terminalEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  { platform = process.platform, version }: { platform?: NodeJS.Platform; version?: string } = {}
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) if (value !== undefined && !DROPPED.test(key)) result[key] = value;
  if (platform !== 'win32') result.TERM = 'xterm-256color';
  result.COLORTERM = 'truecolor';
  result.TERM_PROGRAM = 'gnosis';
  if (version) result.TERM_PROGRAM_VERSION = version;
  else delete result.TERM_PROGRAM_VERSION;
  // An app opened from the Finder gets no locale, and a shell without one shows UTF-8 text as escapes.
  if (platform === 'darwin' && !result.LANG && !result.LC_ALL && !result.LC_CTYPE) result.LANG = 'en_US.UTF-8';
  return result;
}

/**
 * The user's shell, as a login shell: `$SHELL -l` on macOS and Linux (the account's shell when `$SHELL` is not an
 * absolute path), PowerShell on Windows.
 */
export function terminalShell(
  env: Readonly<Record<string, string | undefined>>,
  { platform = process.platform, accountShell }: { platform?: NodeJS.Platform; accountShell?: string | null } = {}
): { file: string; args: string[] } {
  if (platform === 'win32') return { file: 'powershell.exe', args: ['-NoLogo'] };
  const absolute = (value: string | null | undefined): value is string => !!value && value.startsWith('/');
  const file = absolute(env.SHELL)
    ? env.SHELL
    : absolute(accountShell)
      ? accountShell
      : platform === 'darwin'
        ? '/bin/zsh'
        : '/bin/sh';
  return { file, args: ['-l'] };
}

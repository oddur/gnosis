/**
 * Open terminal (docs/terminal.md): opens the user's own terminal app in a worktree, as Open in editor opens their
 * editor. Pure, so main, the renderer and tests share one list. Main finds which apps are installed, reads the saved
 * choice itself, and starts the app with an argument list, never a shell string.
 */
export const TERMINAL_APP_KINDS = [
  'ghostty',
  'iterm',
  'terminal',
  'warp',
  'windows-terminal',
  'x-terminal-emulator',
] as const;
export type TerminalAppKind = (typeof TERMINAL_APP_KINDS)[number];

export const TERMINAL_APP_NAMES: Record<TerminalAppKind, string> = {
  ghostty: 'Ghostty',
  iterm: 'iTerm',
  terminal: 'Terminal',
  warp: 'Warp',
  'windows-terminal': 'Windows Terminal',
  'x-terminal-emulator': 'Terminal',
};

export interface TerminalApp {
  kind: TerminalAppKind;
  name: string;
}

export type OpenTerminalAppResult =
  | { status: 'opened'; app: string }
  /** No choice saved, or the saved app is no longer installed: the picker shows these. */
  | { status: 'choose'; apps: TerminalApp[] }
  | { status: 'failed'; message: string };

/** Where each app is on this platform: the first path that exists is the one used. */
export function terminalAppCandidates(
  platform: NodeJS.Platform,
  { home, localAppData }: { home: string; localAppData?: string }
): { kind: TerminalAppKind; paths: string[] }[] {
  if (platform === 'darwin') {
    const app = (name: string, ...extra: string[]) => [
      `/Applications/${name}.app`,
      `${home}/Applications/${name}.app`,
      ...extra,
    ];
    return [
      { kind: 'ghostty', paths: app('Ghostty') },
      { kind: 'iterm', paths: app('iTerm') },
      {
        kind: 'terminal',
        paths: ['/System/Applications/Utilities/Terminal.app', '/Applications/Utilities/Terminal.app'],
      },
      { kind: 'warp', paths: app('Warp') },
    ];
  }
  if (platform === 'win32')
    return localAppData
      ? [{ kind: 'windows-terminal', paths: [`${localAppData}\\Microsoft\\WindowsApps\\wt.exe`] }]
      : [];
  return [
    { kind: 'ghostty', paths: ['/usr/bin/ghostty', '/usr/local/bin/ghostty', '/snap/bin/ghostty'] },
    { kind: 'x-terminal-emulator', paths: ['/usr/bin/x-terminal-emulator'] },
  ];
}

/** The program, arguments and folder that open `app` in `folder`. `folder` is an absolute path main checked. */
export function terminalAppLaunch(
  kind: TerminalAppKind,
  appPath: string,
  folder: string,
  platform: NodeJS.Platform
): { file: string; args: string[]; cwd?: string } {
  if (platform === 'darwin') return { file: '/usr/bin/open', args: ['-a', appPath, folder] };
  // wt.exe splits its own command line on `;` (one command per tab): `\;` keeps a `;` in the folder.
  if (kind === 'windows-terminal') return { file: appPath, args: ['-d', folder.replaceAll(';', '\\;')] };
  if (kind === 'ghostty') return { file: appPath, args: [`--working-directory=${folder}`], cwd: folder };
  return { file: appPath, args: [], cwd: folder };
}

/** The saved choice, if it is one Gnosis knows. */
export function terminalAppPreference(preferences: unknown): TerminalAppKind | undefined {
  const value =
    preferences && typeof preferences === 'object' ? (preferences as { terminalApp?: unknown }).terminalApp : undefined;
  return TERMINAL_APP_KINDS.includes(value as TerminalAppKind) ? (value as TerminalAppKind) : undefined;
}

/** "Refresh Changes while the terminal runs" (Settings › Integrations › Terminal): on unless false. */
export const terminalRefreshesChanges = (preferences: unknown) =>
  !(
    preferences &&
    typeof preferences === 'object' &&
    (preferences as { terminalRefresh?: unknown }).terminalRefresh === false
  );

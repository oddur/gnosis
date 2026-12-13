import { format } from 'node:util';
import { runResearchMcpServer, runResearchSearchHook } from '../lib/research-mcp-server';
import type { SingleInstance } from './single-instance';

/**
 * Research mode: the Gnosis executable started by Claude or Codex as the `gnosis_research` MCP server. The packaged
 * app cannot run as plain Node (the RunAsNode fuse is off, forge.config.ts), so the server runs in Electron's main
 * process instead: `src/single-instance-start.ts` checks for the flag before anything else, and this instance never
 * takes the single-instance lock, opens a window or reads saved data (main.ts's ready handler stops for an instance
 * that is not primary). It ends when its stdin closes.
 */
export const RESEARCH_MCP_FLAG = '--gnosis-research-mcp';
/**
 * The same headless mode as Claude's PreToolUse hook for WebSearch (lib/research-mcp-server.ts
 * `runResearchSearchHook`): it asks the main process whether a query may go out, prints the decision and exits.
 */
export const RESEARCH_HOOK_FLAG = '--gnosis-research-search-hook';

/** Variables that may hold a GitHub token in a CLI's environment. The server never needs one. */
const TOKEN_VARIABLES = [
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_PERSONAL_ACCESS_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
];

export interface ResearchModeApp {
  exit: (code: number) => void;
  commandLine?: { appendSwitch: (name: string, value?: string) => void };
  disableHardwareAcceleration: () => void;
  setActivationPolicy?: (policy: 'regular' | 'accessory' | 'prohibited') => void;
  dock?: { hide: () => void };
}

/**
 * Chromium switches that keep research mode as headless as Electron allows. No window is ever opened, and GPU work is
 * off. On Linux with no display at all, Chromium's headless Ozone platform lets the process start; with a display it
 * uses it (Codex passes DISPLAY and the session variables, src/research-service.ts). The limit: Electron still starts
 * its browser process, and on macOS it still registers with the window server (no Dock icon: the activation policy is
 * `prohibited`). A plain Node server would be lighter, but the packaged app cannot run as Node (RunAsNode is off).
 */
export function researchModeSwitches(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>
): [string, string?][] {
  const switches: [string, string?][] = [['disable-gpu']];
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) switches.push(['ozone-platform', 'headless']);
  return switches;
}

export function startResearchMcpMode(app: ResearchModeApp, mode: 'server' | 'hook' = 'server'): SingleInstance {
  // Stdout carries JSON-RPC: every log goes to stderr, from here on and from any module that loads after this one.
  const output = process.stdout;
  for (const level of ['log', 'info', 'debug', 'warn'] as const)
    console[level] = (...args: unknown[]) => void process.stderr.write(format(...args) + '\n');
  for (const name of TOKEN_VARIABLES) Reflect.deleteProperty(process.env, name);
  // No error dialog: this process has no interface. A failure is logged to stderr and the server exits.
  const crash = (error: unknown) => {
    process.stderr.write(`[research] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    app.exit(1);
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  try {
    for (const [name, value] of researchModeSwitches(process.platform, process.env))
      app.commandLine?.appendSwitch(name, value);
    app.disableHardwareAcceleration();
    // No Dock icon on macOS: this process has no interface.
    app.setActivationPolicy?.('prohibited');
    app.dock?.hide();
  } catch {
    /* Cosmetic. */
  }
  const run = mode === 'hook' ? runResearchSearchHook : runResearchMcpServer;
  void run({ input: process.stdin, output, env: process.env }).then(
    () => app.exit(0),
    (error: unknown) => {
      process.stderr.write(`[research] ${error instanceof Error ? error.message : String(error)}\n`);
      app.exit(1);
    }
  );
  return { primary: false, schemes: [], attach: () => {} };
}

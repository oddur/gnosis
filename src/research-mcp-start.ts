import { format } from 'node:util';
import { runResearchMcpServer } from '../lib/research-mcp-server';
import type { SingleInstance } from './single-instance';

/**
 * Research mode: the Gnosis executable started by Claude or Codex as the `gnosis_research` MCP server. The packaged
 * app cannot run as plain Node (the RunAsNode fuse is off, forge.config.ts), so the server runs in Electron's main
 * process instead: `src/single-instance-start.ts` checks for the flag before anything else, and this instance never
 * takes the single-instance lock, opens a window or reads saved data (main.ts's ready handler stops for an instance
 * that is not primary). It ends when its stdin closes.
 */
export const RESEARCH_MCP_FLAG = '--gnosis-research-mcp';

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
  disableHardwareAcceleration: () => void;
  setActivationPolicy?: (policy: 'regular' | 'accessory' | 'prohibited') => void;
  dock?: { hide: () => void };
}

export function startResearchMcpMode(app: ResearchModeApp): SingleInstance {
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
    app.disableHardwareAcceleration();
    // No Dock icon on macOS: this process has no interface.
    app.setActivationPolicy?.('prohibited');
    app.dock?.hide();
  } catch {
    /* Cosmetic. */
  }
  void runResearchMcpServer({ input: process.stdin, output, env: process.env }).then(
    () => app.exit(0),
    (error: unknown) => {
      process.stderr.write(`[research] ${error instanceof Error ? error.message : String(error)}\n`);
      app.exit(1);
    }
  );
  return { primary: false, schemes: [], attach: () => {} };
}

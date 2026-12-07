import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Octokit } from '@octokit/rest';
import type { Provider } from '../lib/models';
import type { ResearchToolArgs } from '../lib/provider';
import { createResearchBudget } from '../lib/research-mcp-server';
import { ResearchToolError, createResearchTools } from '../lib/research-tools';
import {
  RESEARCH_ENV,
  RESEARCH_SERVER_NAME,
  RESEARCH_TOOL_NAMES,
  isResearchToolName,
  type ResearchBudget,
  type ResearchChannelRequest,
  type ResearchChannelResponse,
  type ResearchRunSpec,
  type ResearchToolName,
} from '../lib/research-tools-types';
import type { SyntaxReference } from '../lib/syntax-scope';
import { createResearchGitHub } from './research-github';
import type { ResearchRepos } from './research-repo';

/**
 * Research runs in the main process. A run pins one PR, prepares its clone (src/research-repo.ts), and opens a local
 * channel the `gnosis_research` MCP server (lib/research-mcp-server.ts) asks for tool results over. The channel is a
 * Unix socket in a private temporary folder (a named pipe on Windows) and every request carries the run's random
 * token. Git and GitHub work happen here, with the token that never leaves this process.
 */

export type ResearchUnavailable = { status: 'unavailable'; reason: string };

/** A tool call as the main process saw it: its input, and the error or refusal the server was sent. */
export interface ResearchCallDetail {
  input: unknown;
  error?: string;
}

/** How a CLI starts the MCP server: the Gnosis executable in research mode (src/research-mcp-start.ts). */
export interface ResearchServerCommand {
  command: string;
  args: string[];
}

/** One run's channel, as researchToolConfig needs it. */
export interface ResearchChannel {
  /** The run's private temporary folder, removed on dispose. */
  directory: string;
  address: string;
  token: string;
  budget: ResearchBudget;
  server: ResearchServerCommand;
}

const CLAUDE_ALLOWED = `mcp__${RESEARCH_SERVER_NAME}__*`;

/**
 * The CLI arguments (and environment) that give a run the research tools and nothing else. Claude gets a private MCP
 * config file, strict MCP config, no built-in tools, and only this server's tools allowed. Codex gets the same server
 * in its per-run configuration; the token reaches it through the environment, not its arguments.
 */
export async function researchToolConfig(
  provider: Provider,
  channel: ResearchChannel,
  host: { platform: NodeJS.Platform; env: Record<string, string | undefined> } = {
    platform: process.platform,
    env: process.env,
  }
): Promise<{ status: 'ready'; tools: ResearchToolArgs }> {
  const env = {
    [RESEARCH_ENV.socket]: channel.address,
    [RESEARCH_ENV.token]: channel.token,
    [RESEARCH_ENV.budget]: JSON.stringify(channel.budget),
  };
  if (provider === 'claude') {
    const file = path.join(channel.directory, 'mcp-config.json');
    const config = {
      mcpServers: {
        [RESEARCH_SERVER_NAME]: { type: 'stdio', command: channel.server.command, args: channel.server.args, env },
      },
    };
    await fs.writeFile(file, JSON.stringify(config), { mode: 0o600 });
    return {
      status: 'ready',
      tools: {
        args: ['--mcp-config', file, '--strict-mcp-config', '--tools', '', '--allowedTools', CLAUDE_ALLOWED],
        env: {},
      },
    };
  }
  // Codex.
  const key = `mcp_servers.${RESEARCH_SERVER_NAME}`;
  const toml = (value: unknown) => JSON.stringify(value);
  return {
    status: 'ready',
    tools: {
      args: [
        '-c',
        `${key}.command=${toml(channel.server.command)}`,
        '-c',
        `${key}.args=${toml(channel.server.args)}`,
        // Codex passes an MCP server only the variables it names; their values stay out of its arguments. On Linux the
        // server (the Gnosis executable) also needs the display session Codex inherited.
        '-c',
        `${key}.env_vars=${toml([...Object.keys(env), ...linuxSessionVariables(host)])}`,
        '-c',
        `${key}.enabled_tools=${toml(RESEARCH_TOOL_NAMES)}`,
        '-c',
        `${key}.default_tools_approval_mode="approve"`,
        '-c',
        `${key}.startup_timeout_sec=30`,
        '-c',
        `${key}.tool_timeout_sec=${Math.ceil(channel.budget.wallMs / 1000)}`,
      ],
      env,
    },
  };
}

/** Display and session variables Electron needs on Linux, when they are set. */
export const LINUX_SESSION_VARIABLES = ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];
const linuxSessionVariables = (host: { platform: NodeJS.Platform; env: Record<string, string | undefined> }) =>
  host.platform === 'linux' ? LINUX_SESSION_VARIABLES.filter((name) => !!host.env[name]) : [];

/** A per-run channel address: a socket in the run's folder, or a named pipe on Windows. */
const channelAddress = (directory: string) =>
  process.platform === 'win32'
    ? `\\\\.\\pipe\\gnosis-research-${crypto.randomBytes(12).toString('hex')}`
    : path.join(directory, 'channel.sock');

const sameToken = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/**
 * Serves tool calls on a local channel. Requests with the wrong token are answered with an error and the connection
 * is closed. The main process keeps its own count of tool uses and the wall time, so a server that ignored the budget
 * still gets nothing past it.
 */
export async function openResearchChannel(options: {
  directory: string;
  token: string;
  budget: ResearchBudget;
  call: (tool: ResearchToolName, input: unknown) => Promise<unknown>;
  onCall?: (tool: ResearchToolName, outcome: 'ok' | 'error' | 'refused', detail: ResearchCallDetail) => void;
  /** Each result the server is sent, with the call's input (src/research-runner.ts collects revisions from them). */
  onResult?: (tool: ResearchToolName, input: unknown, result: unknown) => void;
  now?: () => number;
}) {
  const address = channelAddress(options.directory);
  const budget = createResearchBudget(options.budget, options.now);
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    const reply = (response: ResearchChannelResponse) => {
      if (!socket.destroyed) socket.write(JSON.stringify(response) + '\n');
    };
    const lines = readline.createInterface({ input: socket, crlfDelay: Infinity });
    lines.on('line', (line) => {
      let request: Partial<ResearchChannelRequest>;
      try {
        request = JSON.parse(line) as Partial<ResearchChannelRequest>;
      } catch {
        socket.destroy();
        return;
      }
      const id = typeof request.id === 'number' ? request.id : -1;
      if (typeof request.token !== 'string' || !sameToken(request.token, options.token)) {
        reply({ id, error: 'Refused: this channel belongs to another run.' });
        socket.end();
        return;
      }
      const tool = request.tool;
      if (!isResearchToolName(tool)) {
        reply({ id, error: `Unknown tool: ${String(tool)}` });
        return;
      }
      const refused = budget.charge(tool, request.input);
      if (refused) {
        options.onCall?.(tool, 'refused', { input: request.input, error: refused });
        reply({ id, error: refused });
        return;
      }
      const input = request.input ?? {};
      options.call(tool, input).then(
        (result) => {
          // The run's result bytes, counted here too: what the server sends the model is this JSON.
          const tooLarge = budget.take(Buffer.byteLength((JSON.stringify(result) as string | undefined) ?? ''));
          options.onCall?.(tool, tooLarge ? 'refused' : 'ok', { input, ...(tooLarge ? { error: tooLarge } : {}) });
          if (!tooLarge)
            try {
              options.onResult?.(tool, input, result);
            } catch (error) {
              console.warn('[research] A result observer failed.', error);
            }
          reply(tooLarge ? { id, error: tooLarge } : { id, result });
        },
        (error: unknown) => {
          const uncharged = error instanceof ResearchToolError && error.uncharged;
          if (uncharged) budget.refund(tool, input);
          const message =
            error instanceof ResearchToolError
              ? error.message
              : `The ${tool} tool failed: ${(error instanceof Error ? error.message : String(error)).slice(0, 500)}`;
          options.onCall?.(tool, 'error', { input, error: message });
          reply({ id, error: message, ...(uncharged ? { uncharged } : {}) });
        }
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(address, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    address,
    used: budget.used,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

export interface ResearchServiceDeps {
  repos: Pick<ResearchRepos, 'ensureResearchRepo'>;
  /** A GitHub client with the signed-in token. */
  github: () => Octokit;
  /** Tree-sitter references (the conflict-check worker's `references`). */
  references: (path: string, text: string, symbol: string) => Promise<SyntaxReference[] | undefined>;
  server: () => ResearchServerCommand;
  /** Where run folders go; os.tmpdir() by default. */
  temporary?: () => string;
}

export interface ResearchRun {
  status: 'ready';
  /** Pass to the provider's generate as `researchTools`. */
  tools: ResearchToolArgs;
  /** Tool uses and result bytes so far, as the main process counted them. */
  used: () => { toolUses: number; resultBytes: number; wallMs: number };
  /** Closes the channel, removes the run's files and lets the clone be evicted again. Safe to call twice. */
  dispose: () => Promise<void>;
}

export function createResearchService(deps: ResearchServiceDeps) {
  const runs = new Set<ResearchRun>();

  /**
   * Prepares a research run: the clone, the channel and the provider's arguments. Returns 'unavailable' with a reason
   * instead of throwing, so the explanation is written without research.
   */
  async function startRun(options: {
    spec: ResearchRunSpec;
    /**
     * The run's budget. A function is called once the clone is ready, so time spent preparing it does not count
     * against the run's wall time (the research step's deadline already passed it).
     */
    budget: ResearchBudget | (() => ResearchBudget);
    provider: Provider;
    signal?: AbortSignal;
    onCall?: (tool: ResearchToolName, outcome: 'ok' | 'error' | 'refused', detail: ResearchCallDetail) => void;
    onResult?: (tool: ResearchToolName, input: unknown, result: unknown) => void;
  }): Promise<ResearchRun | ResearchUnavailable> {
    const { spec } = options;
    const [owner, repo] = spec.repo.split('/');
    const clone = await deps.repos.ensureResearchRepo(owner, repo, spec.baseSha, spec.headSha, options.signal);
    if (clone.status !== 'ready') return clone;
    let directory: string | undefined;
    let channel: Awaited<ReturnType<typeof openResearchChannel>> | undefined;
    const cleanup = async () => {
      await channel?.close();
      if (directory) await fs.rm(directory, { recursive: true, force: true });
      clone.release();
    };
    try {
      directory = await fs.mkdtemp(path.join(deps.temporary?.() ?? os.tmpdir(), 'gnosis-research-'));
      await fs.chmod(directory, 0o700);
      const code = createResearchTools({ spec, git: clone.git, prefetch: clone.prefetch, references: deps.references });
      const github = createResearchGitHub({ client: deps.github, spec });
      const tools: Record<ResearchToolName, (input: unknown) => Promise<unknown>> = { ...code, ...github };
      const token = crypto.randomBytes(32).toString('hex');
      const budget = typeof options.budget === 'function' ? options.budget() : options.budget;
      channel = await openResearchChannel({
        directory,
        token,
        budget,
        call: (tool, input) => tools[tool](input),
        onCall: options.onCall,
        onResult: options.onResult,
      });
      const config = await researchToolConfig(options.provider, {
        directory,
        address: channel.address,
        token,
        budget,
        server: deps.server(),
      });
      const opened = channel;
      let disposed: Promise<void> | undefined;
      const run: ResearchRun = {
        status: 'ready',
        tools: config.tools,
        used: () => opened.used(),
        dispose: () => {
          disposed ??= cleanup().finally(() => runs.delete(run));
          return disposed;
        },
      };
      runs.add(run);
      return run;
    } catch (error) {
      await cleanup().catch(() => {});
      return {
        status: 'unavailable',
        reason: `Research could not start. ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`,
      };
    }
  }

  /** Ends every run (on quit). */
  async function dispose() {
    await Promise.all([...runs].map((run) => run.dispose()));
  }

  return { startRun, dispose };
}

export type ResearchService = ReturnType<typeof createResearchService>;

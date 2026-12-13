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
import { builtinModules } from 'node:module';
import { CLAUDE_WEB_SEARCH } from '../lib/research-mcp-server';
import { ResearchToolError, createResearchTools, type ResearchGit } from '../lib/research-tools';
import {
  RESEARCH_ENV,
  RESEARCH_REPO_TOOLS,
  RESEARCH_SERVER_NAME,
  hasWebBudget,
  isResearchToolName,
  type ResearchBudget,
  type ResearchChannelRequest,
  type ResearchChannelResponse,
  type ResearchRunSpec,
  type ResearchToolName,
  type WebFetchResult,
} from '../lib/research-tools-types';
import {
  createWebFilter,
  knownDocsHost,
  manifestCandidates,
  manifestDependencies,
  searchResultUrls,
  urlKey,
  type WebFilter,
} from '../lib/research-web-filter';
import type { SyntaxReference } from '../lib/syntax-scope';
import { createResearchGitHub } from './research-github';
import type { ResearchRepos } from './research-repo';
import { fetchWebPage, type WebFetchDeps } from './research-web';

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
  /** The same executable as Claude's WebSearch hook (RESEARCH_HOOK_FLAG). Without it, no run gets web lookups. */
  hookArgs?: string[];
}

/**
 * Which providers can run web lookups that Gnosis checks. Claude: its WebSearch tool, each query checked by a
 * PreToolUse hook before it runs, and pages through Gnosis's `web_fetch`. Codex's web search runs on OpenAI's side
 * with no hook Gnosis can put in front of it, so the public-names check could not hold: Codex gets no web lookups.
 */
export type WebLookupSupport = { available: true } | { available: false; reason: string };
export function webLookupSupport(provider: Provider): WebLookupSupport {
  return provider === 'claude'
    ? { available: true }
    : { available: false, reason: 'Codex’s web search cannot be checked by Gnosis before it runs' };
}

/** A shell word: single quotes on macOS and Linux, double quotes on Windows (Claude runs hooks in a shell). */
export function shellQuote(value: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Claude's settings for a web run: the WebSearch hook, and nothing else. */
export function claudeWebSettings(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform
) {
  return {
    hooks: {
      PreToolUse: [
        {
          matcher: CLAUDE_WEB_SEARCH,
          hooks: [
            {
              type: 'command',
              command: [command, ...args].map((word) => shellQuote(word, platform)).join(' '),
              timeout: 30,
            },
          ],
        },
      ],
    },
  };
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
    const hookArgs = channel.server.hookArgs;
    if (!hasWebBudget(channel.budget) || !channel.budget.webSearches || !hookArgs)
      return {
        status: 'ready',
        tools: {
          args: ['--mcp-config', file, '--strict-mcp-config', '--tools', '', '--allowedTools', CLAUDE_ALLOWED],
          env: {},
        },
      };
    // A web run: WebSearch is the only built-in tool, and it is not allowed up front. Each call runs the hook, which
    // allows it only when Gnosis checked the query; without that allow it would need a permission prompt, and nobody
    // answers one (`--permission-prompts none`), so it is denied. The hook reaches the channel through the environment.
    const settings = path.join(channel.directory, 'claude-settings.json');
    await fs.writeFile(settings, JSON.stringify(claudeWebSettings(channel.server.command, hookArgs, host.platform)), {
      mode: 0o600,
    });
    return {
      status: 'ready',
      tools: {
        args: [
          '--mcp-config',
          file,
          '--strict-mcp-config',
          '--tools',
          CLAUDE_WEB_SEARCH,
          '--allowedTools',
          CLAUDE_ALLOWED,
          '--settings',
          settings,
          '--permission-prompts',
          'none',
        ],
        env: { [RESEARCH_ENV.socket]: channel.address, [RESEARCH_ENV.token]: channel.token },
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
        `${key}.enabled_tools=${toml(RESEARCH_REPO_TOOLS)}`,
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
          const tooLarge = budget.take(Buffer.byteLength(JSON.stringify(result) ?? ''));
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
  /** How `web_fetch` reads a page; the network by default. Tests stub it. */
  fetchPage?: (url: string, signal?: AbortSignal) => Promise<WebFetchResult>;
  web?: WebFetchDeps;
  /** A GitHub client with the signed-in token. */
  github: () => Octokit;
  /** Tree-sitter references (the conflict-check worker's `references`). */
  references: (path: string, text: string, symbol: string) => Promise<SyntaxReference[] | undefined>;
  server: () => ResearchServerCommand;
  /** Where run folders go; os.tmpdir() by default. */
  temporary?: () => string;
}

/** What a run's web lookups did: every page read (the findings check quotes against them), searches and refusals. */
export interface ResearchWebLog {
  pages: { url: string; finalUrl: string; text: string }[];
  /** Queries the check let through. */
  searches: string[];
  /** Why each refused query or address was refused. */
  refused: string[];
}

export interface ResearchRun {
  status: 'ready';
  /** Pass to the provider's generate as `researchTools`. */
  tools: ResearchToolArgs;
  /** Tool uses and result bytes so far, as the main process counted them. */
  used: () => { toolUses: number; resultBytes: number; wallMs: number };
  /** Whether this run has web lookups, and what they did. */
  web: () => ResearchWebLog | undefined;
  /**
   * A WebSearch result's text, from the provider's stream: its addresses become ones `web_fetch` may read. Any other
   * address must be on a known documentation or registry host (lib/research-web-filter.ts `KNOWN_DOCS_HOSTS`).
   */
  searchResults: (text: string) => void;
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
    /**
     * Web lookups for this run, when its budget has web pages: what the model read before any tool (its message) and
     * the PR description, so the public-names filter knows the repository's words.
     */
    web?: { message: string; description?: string };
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
      const budgetNow = () => (typeof options.budget === 'function' ? options.budget() : options.budget);
      // Web lookups need the hook that checks each search: without it, or without the message, the run has none.
      const webOn = hasWebBudget(budgetNow()) && !!options.web && !!deps.server().hookArgs;
      const web =
        webOn && options.web
          ? await webTools({ spec, git: clone.git, deps, ...options.web, signal: options.signal })
          : undefined;
      // Read after the manifests are read for the web filter: preparing must not eat into the researcher's time.
      const asked = budgetNow();
      const budget: ResearchBudget = webOn
        ? asked
        : { toolUses: asked.toolUses, resultBytes: asked.resultBytes, wallMs: asked.wallMs };
      const noWeb = () => Promise.reject(new ResearchToolError('This run has no web lookups.'));
      const tools: Record<ResearchToolName, (input: unknown) => Promise<unknown>> = {
        ...code,
        ...github,
        web_fetch: web?.fetch ?? noWeb,
        web_search: web?.search ?? noWeb,
      };
      const token = crypto.randomBytes(32).toString('hex');
      channel = await openResearchChannel({
        directory,
        token,
        budget,
        call: async (tool, input) => {
          const result = await tools[tool](input);
          // Everything the model reads about the repository is the filter's corpus.
          if (tool !== 'web_fetch' && tool !== 'web_search')
            web?.filter.read(JSON.stringify(result) ?? '', { verbatim: true, paths: resultPaths(result) });
          return result;
        },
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
        web: () =>
          web
            ? { pages: [...web.log.pages], searches: [...web.log.searches], refused: [...web.log.refused] }
            : undefined,
        searchResults: (text) => web?.searchResults(text),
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

/** Every `path` a tool result names: the filter treats their names as the repository's. */
export function resultPaths(result: unknown, found: string[] = [], depth = 0): string[] {
  if (!result || typeof result !== 'object' || depth > 6 || found.length > 2000) return found;
  if (Array.isArray(result)) {
    for (const item of result) resultPaths(item, found, depth + 1);
    return found;
  }
  for (const [key, value] of Object.entries(result as Record<string, unknown>)) {
    const named = key === 'path' || key === 'scope' || key === 'unchecked';
    if (named && typeof value === 'string') found.push(value);
    else if (named && Array.isArray(value))
      found.push(...value.filter((item): item is string => typeof item === 'string'));
    else if (value && typeof value === 'object') resultPaths(value, found, depth + 1);
  }
  return found;
}

/** Built-in names that are public whatever the repository: Node's modules, JavaScript globals, errno and signal names. */
export function builtinPublicNames(): string[] {
  return [
    ...builtinModules.map((name) => name.replace(/^node:/, '')),
    ...Object.getOwnPropertyNames(globalThis).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name)),
    ...Object.keys(os.constants.errno),
    ...Object.keys(os.constants.signals),
  ];
}

const MANIFEST_BYTES = 256 * 1024;
/** Refused queries and addresses a call may make at no cost; after them, its web lookups are closed. */
export const WEB_REFUSAL_LIMIT = 3;

/** The dependency names the PR's manifests list at its base and head, read from the clone. */
export async function readManifestDependencies(git: ResearchGit, spec: ResearchRunSpec): Promise<string[]> {
  const owner = spec.repo.split('/')[0] ?? '';
  const names = new Set<string>();
  const candidates = manifestCandidates(spec.touchedPaths);
  for (const rev of new Set([spec.headSha, spec.baseSha])) {
    const listing = await git(['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', '-l', rev, '--', ...candidates], {
      allowed: [0, 128],
    });
    if (listing.code !== 0) continue;
    for (const entry of listing.stdout.toString('utf8').split('\0')) {
      const match = /^\d+ blob ([0-9a-f]{40,64})\s+(\d+)\t(.+)$/s.exec(entry);
      if (!match || Number(match[2]) > MANIFEST_BYTES) continue;
      const blob = await git(['cat-file', 'blob', match[1]], { allowed: [0, 128] });
      if (blob.code !== 0) continue;
      for (const name of manifestDependencies(match[3], blob.stdout.toString('utf8'), owner)) names.add(name);
    }
  }
  return [...names];
}

/**
 * A web run's two tools, behind the public-names filter (lib/research-web-filter.ts). `fetch` reads a page whose
 * address passes; `search` is what Claude's WebSearch hook asks before a query goes out. Both log what they did.
 */
async function webTools(options: {
  spec: ResearchRunSpec;
  git: ResearchGit;
  deps: Pick<ResearchServiceDeps, 'fetchPage' | 'web'>;
  message: string;
  description?: string;
  signal?: AbortSignal;
}): Promise<{
  filter: WebFilter;
  log: ResearchWebLog;
  searchResults: (text: string) => void;
  fetch: (input: unknown) => Promise<unknown>;
  search: (input: unknown) => Promise<unknown>;
}> {
  const dependencies = await readManifestDependencies(options.git, options.spec).catch(() => []);
  const filter = createWebFilter({
    repo: options.spec.repo,
    ...(options.spec.headRepo ? { headRepo: options.spec.headRepo } : {}),
    touchedPaths: options.spec.touchedPaths,
    dependencies,
    builtins: builtinPublicNames(),
    builtinModules,
  });
  filter.read(options.message);
  if (options.description) filter.read(options.description, { verbatim: true });
  const log: ResearchWebLog = { pages: [], searches: [], refused: [] };
  /**
   * A refusal the researcher reads, logged for Activity. The first WEB_REFUSAL_LIMIT cost nothing (no lookup, no
   * search or page), so a query that names the repository does not use up the quota; past them, web lookups are
   * closed for the call, so a model cannot loop on refused queries.
   */
  const refusal = (what: string, reason: string) => {
    log.refused.push(reason);
    return new ResearchToolError(
      `Refused: ${reason}. ${what} may carry public names only (package names, versions, public API names, error strings), never code, file paths or names from this repository.`,
      { uncharged: true }
    );
  };
  const closed = () =>
    log.refused.length >= WEB_REFUSAL_LIMIT
      ? new ResearchToolError(
          `Web lookups are closed for this call: ${WEB_REFUSAL_LIMIT} queries or addresses were refused. Answer from the code.`
        )
      : undefined;
  const fetchPage =
    options.deps.fetchPage ?? ((url: string, signal?: AbortSignal) => fetchWebPage(url, options.deps.web, signal));
  /** Addresses this call's own searches returned: a fetch outside the known hosts must be one of them. */
  const found = new Set<string>();
  return {
    filter,
    log,
    searchResults(text) {
      for (const url of searchResultUrls(text)) if (found.size < 500) found.add(url);
    },
    async fetch(input) {
      const url = (input as { url?: unknown } | null)?.url;
      if (typeof url !== 'string') throw new ResearchToolError('web_fetch needs a url.');
      const stop = closed();
      if (stop) throw stop;
      const verdict = filter.checkUrl(url);
      if (!verdict.ok) throw refusal('An address', verdict.reason);
      // An address the PR's text or the model made up could point at a server the PR's author reads.
      const key = urlKey(url);
      if (!knownDocsHost(new URL(url).hostname) && !(key && found.has(key)))
        throw refusal(
          'An address',
          'the address is not from this call’s search results or a known documentation site; search for it first'
        );
      const page = await fetchPage(url, options.signal);
      log.pages.push({ url, finalUrl: page.finalUrl, text: page.text });
      return page;
    },
    search(input) {
      const query = (input as { query?: unknown } | null)?.query;
      if (typeof query !== 'string') return Promise.reject(new ResearchToolError('A search needs a query.'));
      const stop = closed();
      if (stop) return Promise.reject(stop);
      const verdict = filter.checkQuery(query);
      if (!verdict.ok) return Promise.reject(refusal('A search query', verdict.reason));
      log.searches.push(query);
      return Promise.resolve({ allowed: true });
    },
  };
}

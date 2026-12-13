import net from 'node:net';
import readline from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import {
  RESEARCH_ENV,
  RESEARCH_SERVER_NAME,
  isResearchToolName,
  researchToolCost,
  researchToolDefinitions,
  type ResearchBudget,
  type ResearchChannelRequest,
  type ResearchChannelResponse,
  type ResearchToolName,
} from './research-tools-types';
import { ResearchToolError } from './research-tools';

/**
 * The `gnosis_research` MCP server: JSON-RPC 2.0 over stdio, one message per line, as MCP's stdio transport is. A
 * Claude or Codex run starts it; it serves the research tools by asking the main process over a local channel (a
 * Unix socket or a Windows named pipe, with a random per-run token). It holds no GitHub token and reads no files:
 * the main process does the Git and GitHub work, pinned to one PR. The server enforces the run's budget.
 */

/** MCP protocol versions this server speaks; it answers with the client's when it knows it. */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

type JsonRpcId = string | number | null;
interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string };
}

/**
 * A run's budget: tool uses, result bytes and wall time, and its web pages and searches. `charge` refuses a call that
 * would go over. A web lookup is a tool use too.
 */
export function createResearchBudget(budget: ResearchBudget, now: () => number = Date.now) {
  const started = now();
  let uses = 0;
  let bytes = 0;
  let pages = 0;
  let searches = 0;
  return {
    /** Takes a call's cost, or says why the budget refuses it. */
    charge(tool: ResearchToolName, input: unknown): string | undefined {
      if (now() - started >= budget.wallMs) return 'Research time is up. Write your findings now.';
      const cost = researchToolCost(tool, input);
      if (uses + cost > budget.toolUses)
        return `The research budget of ${budget.toolUses} tool uses is spent (${uses} used). Write your findings now.`;
      if (tool === 'web_fetch' && pages >= (budget.webPages ?? 0))
        return budget.webPages
          ? `The run's ${budget.webPages} web pages are read. Write your findings from what you have.`
          : 'This run has no web lookups.';
      if (tool === 'web_search' && searches >= (budget.webSearches ?? 0))
        return budget.webSearches
          ? `The run's ${budget.webSearches} web searches are spent. Read a page you found, or write your findings.`
          : 'This run has no web searches.';
      uses += cost;
      if (tool === 'web_fetch') pages++;
      if (tool === 'web_search') searches++;
      return undefined;
    },
    /**
     * Gives back a call's cost. Only for a refusal made before any work started (the blob-limit check before a
     * search): the main process marks those `uncharged`. A call that streamed output and then overflowed stays
     * charged, so the refund window is the check alone.
     */
    refund(tool: ResearchToolName, input: unknown) {
      uses = Math.max(0, uses - researchToolCost(tool, input));
      if (tool === 'web_fetch') pages = Math.max(0, pages - 1);
      if (tool === 'web_search') searches = Math.max(0, searches - 1);
    },
    /** Takes a result's size, or says why it does not fit what is left. */
    take(size: number): string | undefined {
      if (bytes + size > budget.resultBytes)
        return `This result (${size} bytes) is larger than what is left of the run's ${budget.resultBytes} result bytes. Ask for less: narrower paths or fewer lines.`;
      bytes += size;
      return undefined;
    },
    used: () => ({
      toolUses: uses,
      resultBytes: bytes,
      wallMs: now() - started,
      ...(budget.webPages ? { webPages: pages, webSearches: searches } : {}),
    }),
  };
}

/** Reads the budget the main process passed, or undefined when it is missing or malformed. */
export function parseResearchBudget(value: string | undefined): ResearchBudget | undefined {
  try {
    const parsed = JSON.parse(value ?? '') as Record<string, unknown>;
    const { toolUses, resultBytes, wallMs, webPages, webSearches } = parsed;
    const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
    const web = (n: unknown) => (positive(n) ? Math.floor(n) : 0);
    return positive(toolUses) && positive(resultBytes) && positive(wallMs)
      ? {
          toolUses,
          resultBytes,
          wallMs,
          ...(web(webPages) ? { webPages: web(webPages) } : {}),
          ...(web(webSearches) ? { webSearches: web(webSearches) } : {}),
        }
      : undefined;
  } catch {
    return undefined;
  }
}

const toolText = (text: string, isError = false) => ({ content: [{ type: 'text', text }], isError });

/** The JSON-RPC side of the server: one message in, its response (or nothing, for a notification) out. */
export function createResearchMcpHandler(deps: {
  call: (tool: ResearchToolName, input: unknown) => Promise<unknown>;
  budget: ReturnType<typeof createResearchBudget>;
  /** The run's web budget: with web pages, `web_fetch` is listed and callable. Without, the repository tools only. */
  web?: Pick<ResearchBudget, 'webPages'>;
}) {
  const definitions = researchToolDefinitions(deps.web ?? {});
  const listed = new Set<string>(definitions.map((tool) => tool.name));
  const respond = (id: JsonRpcId, result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });
  const error = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  });

  async function callTool(params: Record<string, unknown>) {
    const name = params.name;
    // Only the tools this run lists: `web_search` is the main process's check for the provider's search, never a tool.
    if (!isResearchToolName(name) || !listed.has(name)) return undefined;
    const input = params.arguments ?? {};
    const refused = deps.budget.charge(name, input);
    if (refused) return toolText(refused, true);
    let text: string;
    try {
      text = JSON.stringify(await deps.call(name, input));
    } catch (failure) {
      if (failure instanceof ResearchToolError && failure.uncharged) deps.budget.refund(name, input);
      return toolText(failure instanceof Error ? failure.message : String(failure), true);
    }
    const tooLarge = deps.budget.take(Buffer.byteLength(text));
    return tooLarge ? toolText(tooLarge, true) : toolText(text);
  }

  return async function handle(message: unknown): Promise<JsonRpcResponse | undefined> {
    if (!message || typeof message !== 'object' || Array.isArray(message))
      return error(null, -32600, 'Invalid request');
    const { id, method, params } = message as { id?: unknown; method?: unknown; params?: unknown };
    const hasId = typeof id === 'string' || typeof id === 'number';
    // A response or a notification (no id) needs no answer.
    if (typeof method !== 'string') return hasId ? error(id, -32600, 'Invalid request') : undefined;
    if (!hasId) return undefined;
    const args = params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
    switch (method) {
      case 'initialize': {
        const asked = args.protocolVersion;
        return respond(id, {
          protocolVersion:
            typeof asked === 'string' && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: RESEARCH_SERVER_NAME, version: '1.0.0' },
        });
      }
      case 'ping':
        return respond(id, {});
      case 'tools/list':
        return respond(id, {
          tools: definitions.map((tool) => ({
            ...tool,
            annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: tool.name === 'web_fetch' },
          })),
        });
      case 'tools/call': {
        const result = await callTool(args);
        return result ? respond(id, result) : error(id, -32602, `Unknown tool: ${String(args.name)}`);
      }
      default:
        return error(id, -32601, `Method not found: ${method}`);
    }
  };
}

/** The client end of the research channel: one connection, newline-delimited JSON, answers matched by id. */
export function connectResearchChannel(address: string, token: string) {
  const socket = net.createConnection(address);
  socket.setEncoding('utf8');
  let serial = 0;
  let closed: Error | undefined;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const lines = readline.createInterface({ input: socket });
  lines.on('line', (line) => {
    let response: ResearchChannelResponse;
    try {
      response = JSON.parse(line) as ResearchChannelResponse;
    } catch {
      return;
    }
    const waiting = pending.get(response.id);
    if (!waiting) return;
    pending.delete(response.id);
    if ('error' in response)
      waiting.reject(new ResearchToolError(response.error, { uncharged: response.uncharged === true }));
    else waiting.resolve(response.result);
  });
  const close = (reason: Error) => {
    closed ??= reason;
    for (const waiting of pending.values()) waiting.reject(closed);
    pending.clear();
  };
  socket.on('error', (failure) => close(new Error(`Gnosis is not answering research requests (${failure.message}).`)));
  socket.on('close', () => close(new Error('Gnosis closed the research channel.')));
  return {
    call(tool: ResearchToolName, input: unknown): Promise<unknown> {
      if (closed) return Promise.reject(closed);
      const id = ++serial;
      const request: ResearchChannelRequest = { id, token, tool, input };
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.write(JSON.stringify(request) + '\n');
      });
    },
    close: () => socket.destroy(),
  };
}

/**
 * Runs the server on `input` and `output` until `input` ends. The channel's address, token and the budget come from
 * the environment the main process set (RESEARCH_ENV).
 */
export async function runResearchMcpServer(options: {
  input: Readable;
  output: Writable;
  env: Record<string, string | undefined>;
  now?: () => number;
}): Promise<void> {
  const address = options.env[RESEARCH_ENV.socket];
  const token = options.env[RESEARCH_ENV.token];
  const budget = parseResearchBudget(options.env[RESEARCH_ENV.budget]);
  if (!address || !token || !budget) throw new Error('The research server was started without its channel or budget.');
  const channel = connectResearchChannel(address, token);
  const handle = createResearchMcpHandler({
    call: (tool, input) => channel.call(tool, input),
    budget: createResearchBudget(budget, options.now),
    web: budget,
  });
  const lines = readline.createInterface({ input: options.input, crlfDelay: Infinity });
  // A client that goes away (EPIPE on stdout, an error on stdin) ends the server quietly.
  let gone = false;
  const quit = () => {
    gone = true;
    lines.close();
  };
  options.output.on('error', quit);
  options.input.on('error', quit);
  const write = (response: JsonRpcResponse | undefined) => {
    if (response && !gone && !options.output.destroyed) options.output.write(JSON.stringify(response) + '\n');
  };
  const inFlight = new Set<Promise<void>>();
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        continue;
      }
      // Calls run side by side: a slow search does not hold up a ping.
      const task = handle(message).then(write, (failure: unknown) =>
        write({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32603, message: failure instanceof Error ? failure.message : String(failure) },
        })
      );
      inFlight.add(task);
      void task.finally(() => inFlight.delete(task));
    }
  } catch {
    // Stdin failed: the client is gone.
  }
  await Promise.all(inFlight);
  channel.close();
}

// ── The web search hook ─────────────────────────────────────────────────────

/** The decision a Claude PreToolUse hook prints: allow the call, or deny it with a reason the model reads. */
export function hookDecision(allow: boolean, reason: string) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: allow ? 'allow' : 'deny',
      permissionDecisionReason: reason,
    },
  };
}

/**
 * A WebSearch call's query, when its input is exactly `{query}`. Any other key (`allowed_domains`, `blocked_domains`,
 * or one a later Claude adds) would go out unchecked, so such a call has no query Gnosis allows.
 */
export function webSearchQuery(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const keys = Object.keys(input);
  const query = (input as { query?: unknown }).query;
  return keys.length === 1 && keys[0] === 'query' && typeof query === 'string' ? query : undefined;
}

/** The tool Claude's web search runs as. */
export const CLAUDE_WEB_SEARCH = 'WebSearch';

/**
 * Claude's PreToolUse hook for its WebSearch tool: the Gnosis executable started with RESEARCH_HOOK_FLAG
 * (src/research-mcp-start.ts). It reads the call from stdin and asks the main process, over the run's channel, whether
 * the query may go out (`web_search`: the public-names check and the run's search budget). It prints `allow` only when
 * the main process says so; anything else prints `deny`. If it prints nothing (it crashed), the call needs a permission
 * nobody can give (`--permission-prompts none`), so it is denied too: the hook fails closed either way.
 */
export async function runResearchSearchHook(options: {
  input: Readable;
  output: Writable;
  env: Record<string, string | undefined>;
}): Promise<void> {
  const write = (allow: boolean, reason: string) =>
    new Promise<void>((resolve) =>
      options.output.write(JSON.stringify(hookDecision(allow, reason)) + '\n', () => resolve())
    );
  let text = '';
  for await (const chunk of options.input) {
    text += typeof chunk === 'string' ? chunk : (chunk as Buffer).toString('utf8');
    if (text.length > 64 * 1024) return write(false, 'The search request is too large.');
  }
  let call: { tool_name?: unknown; tool_input?: unknown };
  try {
    call = JSON.parse(text) as typeof call;
  } catch {
    return write(false, 'Gnosis could not read the search request.');
  }
  const query = call.tool_name === CLAUDE_WEB_SEARCH ? webSearchQuery(call.tool_input) : undefined;
  if (query === undefined) return write(false, 'Gnosis allows only web searches with a query and nothing else here.');
  const address = options.env[RESEARCH_ENV.socket];
  const token = options.env[RESEARCH_ENV.token];
  if (!address || !token) return write(false, 'Gnosis cannot check this search, so it is refused.');
  const channel = connectResearchChannel(address, token);
  try {
    await channel.call('web_search', { query });
    await write(true, 'Gnosis checked the query: public names only.');
  } catch (error) {
    await write(false, error instanceof Error ? error.message : 'Gnosis refused the search.');
  } finally {
    channel.close();
  }
}

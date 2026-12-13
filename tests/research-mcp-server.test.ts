import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import {
  connectResearchChannel,
  createResearchBudget,
  createResearchMcpHandler,
  parseResearchBudget,
  runResearchMcpServer,
  runResearchSearchHook,
  webSearchQuery,
} from '../lib/research-mcp-server';
import { ResearchToolError } from '../lib/research-tools';
import {
  RESEARCH_ENV,
  RESEARCH_REPO_TOOLS,
  type ResearchBudget,
  type ResearchToolName,
} from '../lib/research-tools-types';
import { claudeWebSettings, openResearchChannel, researchToolConfig, shellQuote } from '../src/research-service';
import { researchModeSwitches } from '../src/research-mcp-start';

/**
 * The gnosis_research MCP server's JSON-RPC handling against a fake main process: a real channel whose tool calls a
 * test answers. No model and no Git.
 */

interface Response {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: { content?: { type: string; text: string }[]; isError?: boolean; [key: string]: unknown };
  error?: { code: number; message: string };
}

async function channelFixture(
  t: TestContext,
  budget: ResearchBudget,
  answer: (tool: ResearchToolName, input: unknown) => Promise<unknown>
) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-research-mcp-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const calls: [ResearchToolName, unknown][] = [];
  const channel = await openResearchChannel({
    directory,
    token: 'secret-token',
    budget,
    call: (tool, input) => {
      calls.push([tool, input]);
      return answer(tool, input);
    },
  });
  t.after(() => channel.close());
  return { directory, channel, calls };
}

/** The server on in-memory stdio. `request` sends a message and waits for the response with its id. */
function serve(t: TestContext, env: Record<string, string>, now?: () => number) {
  const input = new PassThrough();
  const output = new PassThrough();
  const responses = new Map<Response['id'], Response>();
  const waiting = new Map<Response['id'], (response: Response) => void>();
  readline.createInterface({ input: output }).on('line', (line) => {
    const response = JSON.parse(line) as Response;
    const resolve = waiting.get(response.id);
    if (resolve) {
      waiting.delete(response.id);
      resolve(response);
    } else responses.set(response.id, response);
  });
  const done = runResearchMcpServer({ input, output, env, now });
  t.after(async () => {
    input.end();
    await done;
  });
  const response = (id: Response['id']) =>
    new Promise<Response>((resolve) => {
      const ready = responses.get(id);
      if (ready) {
        responses.delete(id);
        resolve(ready);
      } else waiting.set(id, resolve);
    });
  return {
    send: (message: unknown) => input.write((typeof message === 'string' ? message : JSON.stringify(message)) + '\n'),
    request: (id: number, method: string, params?: unknown) => {
      input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      return response(id);
    },
    response,
    done,
    end: () => input.end(),
  };
}

const budget: ResearchBudget = { toolUses: 4, resultBytes: 10_000, wallMs: 60_000 };
const envFor = (address: string, value: ResearchBudget = budget, token = 'secret-token') => ({
  [RESEARCH_ENV.socket]: address,
  [RESEARCH_ENV.token]: token,
  [RESEARCH_ENV.budget]: JSON.stringify(value),
});
const toolResult = (response: Response) => {
  assert.ok(response.result?.content, JSON.stringify(response));
  return { text: response.result.content[0].text, isError: response.result.isError };
};

void test('the server speaks MCP: initialize, tools/list, tools/call, and JSON-RPC errors', async (t) => {
  const { channel, calls } = await channelFixture(t, budget, (tool, input) =>
    tool === 'read' ? Promise.reject(new ResearchToolError('No file "x" at abc.')) : Promise.resolve({ tool, input })
  );
  const server = serve(t, envFor(channel.address));
  const init = await server.request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  const info = init.result as { protocolVersion: string; serverInfo: unknown };
  assert.equal(info.protocolVersion, '2025-06-18');
  assert.deepEqual(info.serverInfo, { name: 'gnosis_research', version: '1.0.0' });
  // A notification has no response: the next one is for id 2.
  server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const list = await server.request(2, 'tools/list');
  const tools = list.result?.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [...RESEARCH_REPO_TOOLS]
  );
  assert.ok(tools.every((tool) => tool.annotations.readOnlyHint));

  const search = await server.request(3, 'tools/call', { name: 'search', arguments: { pattern: 'x', rev: 'head' } });
  assert.deepEqual(toolResult(search), {
    text: JSON.stringify({ tool: 'search', input: { pattern: 'x', rev: 'head' } }),
    isError: false,
  });
  assert.deepEqual(calls, [['search', { pattern: 'x', rev: 'head' }]]);

  const refused = await server.request(4, 'tools/call', { name: 'read', arguments: { path: 'x', rev: 'abc' } });
  assert.deepEqual(toolResult(refused), { text: 'No file "x" at abc.', isError: true });

  assert.equal((await server.request(5, 'tools/call', { name: 'Bash', arguments: {} })).error?.code, -32602);
  assert.equal((await server.request(6, 'resources/list')).error?.code, -32601);
  assert.deepEqual((await server.request(7, 'ping')).result, {});
  server.send('{not json');
  assert.equal((await server.response(null)).error?.code, -32700);
  server.end();
  await server.done;
});

void test('the server enforces the tool-use budget, and a whole-repository search costs more', async (t) => {
  const { channel } = await channelFixture(t, { ...budget, toolUses: 100 }, () => Promise.resolve({ ok: true }));
  const server = serve(t, envFor(channel.address));
  const call = (id: number, args: Record<string, unknown>) =>
    server.request(id, 'tools/call', { name: 'search', arguments: { pattern: 'x', rev: 'head', ...args } });
  assert.equal(toolResult(await call(1, { wholeRepo: true })).isError, false, '3 of 4 used');
  assert.equal(toolResult(await call(2, { wholeRepo: true })).isError, true, 'a second would need 3 more');
  assert.equal(toolResult(await call(3, {})).isError, false, '4 of 4');
  const spent = toolResult(await call(4, {}));
  assert.equal(spent.isError, true);
  assert.match(spent.text, /budget of 4 tool uses is spent/);
});

void test('the budget caps result bytes and wall time', async () => {
  let clock = 0;
  const tight = createResearchBudget({ toolUses: 10, resultBytes: 100, wallMs: 1000 }, () => clock);
  const handle = createResearchMcpHandler({
    call: (tool) => Promise.resolve(tool === 'read' ? { text: 'x'.repeat(200) } : { ok: true }),
    budget: tight,
  });
  const call = async (name: string) =>
    (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }))?.result as {
      content: { text: string }[];
      isError: boolean;
    };
  const large = await call('read');
  assert.equal(large.isError, true);
  assert.match(large.content[0].text, /larger than what is left/);
  assert.equal((await call('list')).isError, false);
  clock = 1000;
  const late = await call('list');
  assert.equal(late.isError, true);
  assert.match(late.content[0].text, /time is up/);
  assert.deepEqual(tight.used(), { toolUses: 2, resultBytes: 11, wallMs: 1000 });
  assert.equal(parseResearchBudget('{"toolUses":1,"resultBytes":0,"wallMs":5}'), undefined);
  assert.equal(parseResearchBudget(undefined), undefined);
});

void test('the channel refuses a wrong token, and the main process keeps its own budget', async (t) => {
  const { channel, calls } = await channelFixture(t, { ...budget, toolUses: 2 }, () => Promise.resolve('ok'));
  const stranger = connectResearchChannel(channel.address, 'wrong-token');
  await assert.rejects(stranger.call('list', {}), /belongs to another run/);
  stranger.close();
  assert.equal(calls.length, 0);
  // A client that skips the server's budget still gets nothing past the run's.
  const direct = connectResearchChannel(channel.address, 'secret-token');
  t.after(() => direct.close());
  assert.equal(await direct.call('list', {}), 'ok');
  assert.equal(await direct.call('list', {}), 'ok');
  await assert.rejects(direct.call('list', {}), /budget of 2 tool uses is spent/);
  await assert.rejects(direct.call('Bash' as ResearchToolName, {}), /Unknown tool/);
  assert.equal(calls.length, 2);
});

void test('a call refused for size costs no tool use, in the server and in the main process', async (t) => {
  const { channel } = await channelFixture(t, { ...budget, toolUses: 1 }, (tool) =>
    tool === 'search'
      ? Promise.reject(new ResearchToolError('Too many matches; narrow the pattern or paths.', { uncharged: true }))
      : Promise.resolve('ok')
  );
  const server = serve(t, envFor(channel.address, { ...budget, toolUses: 1 }));
  const search = await server.request(1, 'tools/call', { name: 'search', arguments: { pattern: '.', rev: 'head' } });
  assert.deepEqual(toolResult(search), { text: 'Too many matches; narrow the pattern or paths.', isError: true });
  // The one tool use is still there, on both sides.
  assert.deepEqual(toolResult(await server.request(2, 'tools/call', { name: 'list', arguments: {} })), {
    text: '"ok"',
    isError: false,
  });
  assert.equal(toolResult(await server.request(3, 'tools/call', { name: 'list', arguments: {} })).isError, true);
});

void test('the main process enforces the result-byte cap too', async (t) => {
  const { channel } = await channelFixture(t, { ...budget, resultBytes: 50 }, () => Promise.resolve('x'.repeat(40)));
  const direct = connectResearchChannel(channel.address, 'secret-token');
  t.after(() => direct.close());
  assert.equal(await direct.call('list', {}), 'x'.repeat(40));
  await assert.rejects(direct.call('list', {}), /larger than what is left/);
});

void test('a client that goes away ends the server quietly', async (t) => {
  const { channel } = await channelFixture(t, budget, () => Promise.resolve('ok'));
  const input = new PassThrough();
  const output = new PassThrough();
  const done = runResearchMcpServer({ input, output, env: envFor(channel.address) });
  output.destroy(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n');
  await done;
  const failing = new PassThrough();
  const ended = runResearchMcpServer({ input: failing, output: new PassThrough(), env: envFor(channel.address) });
  failing.destroy(new Error('read ECONNRESET'));
  await ended;
});

void test('a server started without its channel or budget fails instead of serving', async () => {
  await assert.rejects(
    runResearchMcpServer({ input: new PassThrough(), output: new PassThrough(), env: {} }),
    /without its channel or budget/
  );
});

void test('Claude and Codex get only the research server, and the token stays out of their arguments', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-research-config-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const channel = {
    directory,
    address: path.join(directory, 'channel.sock'),
    token: 'run-token-123',
    budget,
    server: { command: '/Applications/Gnosis.app/Contents/MacOS/gnosis', args: ['--gnosis-research-mcp'] },
  };
  const claude = await researchToolConfig('claude', channel);
  assert.equal(claude.status, 'ready');
  const file = path.join(directory, 'mcp-config.json');
  assert.deepEqual(claude.tools.args, [
    '--mcp-config',
    file,
    '--strict-mcp-config',
    '--tools',
    '',
    '--allowedTools',
    'mcp__gnosis_research__*',
  ]);
  const config = JSON.parse(await fs.readFile(file, 'utf8')) as {
    mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
  };
  assert.deepEqual(Object.keys(config.mcpServers), ['gnosis_research']);
  assert.deepEqual(Object.keys(config.mcpServers.gnosis_research.env).sort(), [
    RESEARCH_ENV.budget,
    RESEARCH_ENV.socket,
    RESEARCH_ENV.token,
  ]);
  if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);

  const codex = await researchToolConfig('codex', channel, { platform: 'darwin', env: { DISPLAY: ':0' } });
  assert.equal(codex.status, 'ready');
  const args = codex.tools.args.join(' ');
  assert.ok(!args.includes('run-token-123'), 'the token is not in Codex’s arguments');
  assert.ok(args.includes('mcp_servers.gnosis_research.command="/Applications/Gnosis.app/Contents/MacOS/gnosis"'));
  assert.ok(
    args.includes(
      'mcp_servers.gnosis_research.env_vars=["GNOSIS_RESEARCH_SOCKET","GNOSIS_RESEARCH_TOKEN","GNOSIS_RESEARCH_BUDGET"]'
    )
  );
  assert.ok(args.includes('mcp_servers.gnosis_research.default_tools_approval_mode="approve"'));
  assert.equal(codex.tools.env[RESEARCH_ENV.token], 'run-token-123');

  // On Linux the display and session variables that are set reach the server too, by name only.
  const linux = await researchToolConfig('codex', channel, {
    platform: 'linux',
    env: { DISPLAY: ':1', XDG_RUNTIME_DIR: '/run/user/1000', WAYLAND_DISPLAY: '' },
  });
  assert.ok(
    linux.tools.args.includes(
      'mcp_servers.gnosis_research.env_vars=["GNOSIS_RESEARCH_SOCKET","GNOSIS_RESEARCH_TOKEN","GNOSIS_RESEARCH_BUDGET","DISPLAY","XDG_RUNTIME_DIR"]'
    ),
    linux.tools.args.join(' ')
  );
  assert.ok(!linux.tools.args.join(' ').includes(':1'));
});

void test('research mode asks Chromium for as little as it can: no GPU, and headless Ozone on Linux without a display', () => {
  assert.deepEqual(researchModeSwitches('darwin', {}), [['disable-gpu']]);
  assert.deepEqual(researchModeSwitches('linux', { DISPLAY: ':0' }), [['disable-gpu']]);
  assert.deepEqual(researchModeSwitches('linux', {}), [['disable-gpu'], ['ozone-platform', 'headless']]);
});

const webBudget: ResearchBudget = { ...budget, toolUses: 10, webPages: 2, webSearches: 2 };

void test('a run with web pages lists web_fetch and caps its pages; web_search is never a tool', async (t) => {
  const { channel, calls } = await channelFixture(t, webBudget, (tool) => Promise.resolve({ tool }));
  const server = serve(t, envFor(channel.address, webBudget));
  const list = await server.request(1, 'tools/list');
  const names = ((list.result?.tools ?? []) as { name: string }[]).map((tool) => tool.name);
  assert.ok(names.includes('web_fetch'));
  assert.ok(!names.includes('web_search'));
  const fetch = (id: number) => server.request(id, 'tools/call', { name: 'web_fetch', arguments: { url: 'https://react.dev/' } });
  assert.equal(toolResult(await fetch(2)).isError, false);
  assert.equal(toolResult(await fetch(3)).isError, false);
  // Past the run's pages: refused before the main process is asked.
  assert.equal(toolResult(await fetch(4)).isError, true);
  assert.equal(calls.filter(([tool]) => tool === 'web_fetch').length, 2);
  // The search check is the hook's, through the channel only: the MCP server does not know it.
  const search = await server.request(5, 'tools/call', { name: 'web_search', arguments: { query: 'react' } });
  assert.ok(search.error);
  assert.ok(!calls.some(([tool]) => tool === 'web_search'));
});

void test('a run without web pages lists no web tool and refuses web_fetch', async (t) => {
  const { channel, calls } = await channelFixture(t, budget, (tool) => Promise.resolve({ tool }));
  const server = serve(t, envFor(channel.address));
  const list = await server.request(1, 'tools/list');
  assert.ok(!((list.result?.tools ?? []) as { name: string }[]).some((tool) => tool.name.startsWith('web_')));
  const fetch = await server.request(2, 'tools/call', { name: 'web_fetch', arguments: { url: 'https://react.dev/' } });
  assert.ok(fetch.error);
  assert.equal(calls.length, 0);
  assert.deepEqual(parseResearchBudget(JSON.stringify(budget)), budget);
  assert.deepEqual(parseResearchBudget(JSON.stringify(webBudget)), webBudget);
});

/** Runs the WebSearch hook on one call and returns the decision it printed. */
async function hook(env: Record<string, string>, call: unknown) {
  const input = new PassThrough();
  const output = new PassThrough();
  let printed = '';
  output.on('data', (chunk: Buffer) => (printed += chunk.toString('utf8')));
  input.end(typeof call === 'string' ? call : JSON.stringify(call));
  await runResearchSearchHook({ input, output, env });
  return (JSON.parse(printed) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } })
    .hookSpecificOutput;
}

void test('the WebSearch hook allows a query only when the main process does, and denies everything else', async (t) => {
  const { channel, calls } = await channelFixture(t, webBudget, (_tool, input) =>
    (input as { query: string }).query.includes('applyDiscount')
      ? Promise.reject(new ResearchToolError('Refused: "applyDiscount" names something in this repository.', { uncharged: true }))
      : Promise.resolve({ allowed: true })
  );
  const env = envFor(channel.address, webBudget);
  const search = (query: string) => ({ tool_name: 'WebSearch', tool_input: { query } });
  assert.equal((await hook(env, search('react 19 strict mode effects'))).permissionDecision, 'allow');
  const refused = await hook(env, search('applyDiscount react'));
  assert.equal(refused.permissionDecision, 'deny');
  assert.match(refused.permissionDecisionReason, /applyDiscount/);
  // A refused query costs nothing: the run's second search is still there. Then both are spent.
  assert.equal((await hook(env, search('react 19 effects'))).permissionDecision, 'allow');
  assert.equal((await hook(env, search('react 19 hooks'))).permissionDecision, 'deny');
  assert.deepEqual(
    calls.map(([tool]) => tool),
    ['web_search', 'web_search', 'web_search']
  );
  // Any input beside the query (domain filters, or a key a later Claude adds) is denied without asking.
  for (const extra of [{ allowed_domains: ['react.dev'] }, { blocked_domains: ['x.dev'] }, { other: 1 }])
    assert.equal(
      (await hook(env, { tool_name: 'WebSearch', tool_input: { query: 'react', ...extra } })).permissionDecision,
      'deny'
    );
  assert.equal(calls.length, 3);
  assert.equal(webSearchQuery({ query: 'react' }), 'react');
  assert.equal(webSearchQuery({ query: 'react', allowed_domains: [] }), undefined);
  // Another tool, a malformed call, or no channel: denied without asking.
  assert.equal((await hook(env, { tool_name: 'WebFetch', tool_input: { url: 'https://x.dev' } })).permissionDecision, 'deny');
  assert.equal((await hook(env, 'not json')).permissionDecision, 'deny');
  assert.equal((await hook({}, search('react'))).permissionDecision, 'deny');
  assert.equal((await hook(envFor(channel.address, webBudget, 'wrong-token'), search('react'))).permissionDecision, 'deny');
});

void test('a Claude web run gets WebSearch behind the hook, not allowed up front, with prompts answered by nobody', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-research-web-config-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const server = {
    command: '/Applications/Gnosis.app/Contents/MacOS/gnosis',
    args: ['--gnosis-research-mcp'],
    hookArgs: ['--gnosis-research-search-hook'],
  };
  const channel = { directory, address: path.join(directory, 'channel.sock'), token: 'run-token-123', budget: webBudget, server };
  const claude = await researchToolConfig('claude', channel, { platform: 'darwin', env: {} });
  const args = claude.tools.args;
  const flag = (name: string) => args[args.indexOf(name) + 1];
  assert.equal(flag('--tools'), 'WebSearch');
  assert.equal(flag('--allowedTools'), 'mcp__gnosis_research__*');
  assert.equal(flag('--permission-prompts'), 'none');
  const settings = JSON.parse(await fs.readFile(flag('--settings'), 'utf8')) as ReturnType<typeof claudeWebSettings>;
  const [entry] = settings.hooks.PreToolUse;
  assert.equal(entry.matcher, 'WebSearch');
  assert.ok(entry.hooks[0].command.includes('--gnosis-research-search-hook'));
  // The hook reaches the channel through the environment; the token is not in any argument.
  assert.equal(claude.tools.env[RESEARCH_ENV.token], 'run-token-123');
  assert.ok(!args.join(' ').includes('run-token-123'));
  if (process.platform !== 'win32') assert.equal((await fs.stat(flag('--settings'))).mode & 0o777, 0o600);

  // Without web pages in the budget, or without the hook command, the run has no built-in tool at all.
  for (const other of [{ ...channel, budget }, { ...channel, server: { command: server.command, args: server.args } }]) {
    const plain = await researchToolConfig('claude', other, { platform: 'darwin', env: {} });
    assert.equal(plain.tools.args[plain.tools.args.indexOf('--tools') + 1], '');
    assert.ok(!plain.tools.args.includes('--settings'));
  }
  // Codex never lists a web tool.
  const codex = await researchToolConfig('codex', channel, { platform: 'darwin', env: {} });
  assert.ok(!codex.tools.args.join(' ').includes('web_'));
});

void test('hook commands are quoted for the shell Claude runs them in', () => {
  assert.equal(shellQuote("/Apps/It's Gnosis/gnosis", 'darwin'), `'/Apps/It'\\''s Gnosis/gnosis'`);
  assert.equal(shellQuote('C:\\Program Files\\Gnosis.exe', 'win32'), '"C:\\\\Program Files\\\\Gnosis.exe"');
});

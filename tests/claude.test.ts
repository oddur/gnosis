import assert from 'node:assert/strict';
import path from 'node:path';
import { after, test } from 'node:test';
import { CLAUDE_MODELS } from '../lib/models';
import type { GenerateOptions } from '../lib/provider';
import { claudeProvider } from '../lib/providers/claude';
import { setBinaryOverride } from '../lib/providers/shared';

setBinaryOverride('claude', path.resolve('tests/fixtures/claude.mjs'));
after(() => setBinaryOverride('claude', ''));

void test('isolated Claude requests disable tools, MCP discovery, and settings sources', async () => {
  const result = JSON.parse(
    await claudeProvider.generate({
      model: 'claude-opus-5-5',
      thinking: true,
      content: 'Explain the supplied code.',
      systemPrompt: 'Return JSON.',
      isolated: true,
      allowedTools: ['Bash'],
      nonStrictMcp: true,
      mcpConfigPath: 'must-not-load.json',
    })
  ) as Invocation;
  assert.equal(result.args[result.args.indexOf('--tools') + 1], '');
  assert.ok(result.args.includes('--strict-mcp-config'));
  assert.equal(result.args[result.args.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
  assert.equal(result.args[result.args.indexOf('--setting-sources') + 1], '');
  assert.ok(!result.args.includes('--allowedTools') && !result.args.includes('must-not-load.json'));
});

void test('a research run gives Claude only the research server’s tools', async () => {
  const research = ['--mcp-config', '/tmp/run/mcp-config.json', '--strict-mcp-config', '--tools', '', '--allowedTools', 'mcp__gnosis_research__*'];
  const result = JSON.parse(
    await claudeProvider.generate({
      model: 'claude-opus-5-5',
      thinking: false,
      content: 'Research.',
      systemPrompt: 'Return JSON.',
      allowedTools: ['Bash'],
      mcpConfigPath: 'must-not-load.json',
      researchTools: { args: research, env: {} },
    })
  ) as Invocation;
  const at = result.args.indexOf('--mcp-config');
  assert.deepEqual(result.args.slice(at, at + research.length), research);
  assert.equal(result.args.filter((arg) => arg === '--tools').length, 1);
  assert.equal(result.args.filter((arg) => arg === '--allowedTools').length, 1);
  assert.ok(!result.args.includes('must-not-load.json') && !result.args.includes('Bash'));
});

const generateArgs = async (options: Partial<GenerateOptions>) =>
  (
    JSON.parse(
      await claudeProvider.generate({ model: 'claude-opus-5-5', thinking: false, content: 'Explain.', systemPrompt: 'Return JSON.', ...options })
    ) as Invocation
  ).args;
const NO_USER_MCP = ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'];
const hasNoUserMcp = (args: string[]) => {
  const at = args.indexOf('--strict-mcp-config');
  return at >= 0 && NO_USER_MCP.every((arg, i) => args[at + i] === arg);
};

void test('Claude requests without tools load no MCP servers from the user’s settings', async () => {
  const args = await generateArgs({});
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.ok(hasNoUserMcp(args));
  assert.ok(!args.includes('--setting-sources'));
});

void test('Claude smart imports load no tools and no MCP servers from the user’s settings', async () => {
  const quickModel = CLAUDE_MODELS.find((m) => m.quick);
  assert.ok(quickModel);
  const output = await claudeProvider.quick({ model: quickModel.id, systemPrompt: 'Find imports.', content: '+hello' });
  const { args } = JSON.parse(output) as Invocation;
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.ok(hasNoUserMcp(args));
});

void test('Claude requests with tools keep their own MCP setup', async () => {
  const local = await generateArgs({ nonStrictMcp: true, allowedTools: ['Read'] });
  assert.ok(!local.includes('--strict-mcp-config') && !local.includes('--mcp-config') && !local.includes('--tools'));
  assert.equal(local[local.indexOf('--allowedTools') + 1], 'Read');

  const explicit = await generateArgs({ mcpConfigPath: '/tmp/gnosis-mcp.json' });
  assert.equal(explicit[explicit.indexOf('--mcp-config') + 1], '/tmp/gnosis-mcp.json');
  assert.ok(explicit.includes('--strict-mcp-config') && !explicit.includes('{"mcpServers":{}}') && !explicit.includes('--tools'));

  const explicitLocal = await generateArgs({ mcpConfigPath: '/tmp/gnosis-mcp.json', nonStrictMcp: true });
  assert.equal(explicitLocal[explicitLocal.indexOf('--mcp-config') + 1], '/tmp/gnosis-mcp.json');
  assert.ok(!explicitLocal.includes('--strict-mcp-config'));

  const allowed = await generateArgs({ allowedTools: ['Read', 'Grep'] });
  assert.equal(allowed[allowed.indexOf('--allowedTools') + 1], 'Read,Grep');
  assert.ok(!allowed.includes('--strict-mcp-config') && !allowed.includes('--tools'));
});

interface Invocation {
  args: string[];
  input: string;
  effortOverride: string | null;
  thinkingBudget: string | null;
}

for (const thinking of [false, true]) {
  void test(`Claude reviews request ${thinking ? 'high' : 'low'} effort despite inherited settings`, async (t) => {
    const inheritedEffort = process.env.CLAUDE_CODE_EFFORT_LEVEL;
    const inheritedBudget = process.env.MAX_THINKING_TOKENS;
    t.after(() => {
      if (inheritedEffort === undefined) delete process.env.CLAUDE_CODE_EFFORT_LEVEL;
      else process.env.CLAUDE_CODE_EFFORT_LEVEL = inheritedEffort;
      if (inheritedBudget === undefined) delete process.env.MAX_THINKING_TOKENS;
      else process.env.MAX_THINKING_TOKENS = inheritedBudget;
    });
    process.env.CLAUDE_CODE_EFFORT_LEVEL = thinking ? 'low' : 'high';
    process.env.MAX_THINKING_TOKENS = '0';

    for (const { id: model } of CLAUDE_MODELS) {
      const output = await claudeProvider.generate({
        model,
        thinking,
        systemPrompt: 'Review the diff.',
        content: '+hello',
      });
      const invocation = JSON.parse(output) as Invocation;
      assert.equal(invocation.args[invocation.args.indexOf('--model') + 1], model);
      assert.equal(invocation.args[invocation.args.indexOf('--effort') + 1], thinking ? 'high' : 'low');
      assert.equal(invocation.effortOverride, null);
      assert.equal(invocation.thinkingBudget, null);
      assert.equal(invocation.input, '+hello');
    }
    assert.equal(process.env.CLAUDE_CODE_EFFORT_LEVEL, thinking ? 'low' : 'high');
    assert.equal(process.env.MAX_THINKING_TOKENS, '0');
  });
}

void test('Claude smart imports request low effort despite an inherited high effort level', async (t) => {
  const inheritedEffort = process.env.CLAUDE_CODE_EFFORT_LEVEL;
  t.after(() => {
    if (inheritedEffort === undefined) delete process.env.CLAUDE_CODE_EFFORT_LEVEL;
    else process.env.CLAUDE_CODE_EFFORT_LEVEL = inheritedEffort;
  });
  process.env.CLAUDE_CODE_EFFORT_LEVEL = 'high';
  const quickModel = CLAUDE_MODELS.find((m) => m.quick);
  assert.ok(quickModel);
  const model = quickModel.id;
  const output = await claudeProvider.quick({ model, systemPrompt: 'Find imports.', content: '+hello' });
  const invocation = JSON.parse(output) as Invocation;
  assert.equal(invocation.args[invocation.args.indexOf('--model') + 1], model);
  assert.equal(invocation.args[invocation.args.indexOf('--effort') + 1], 'low');
  assert.equal(invocation.effortOverride, null);
  assert.equal(invocation.thinkingBudget, null);
  assert.equal(invocation.input, '+hello');
});

void test('Claude receives screenshots as user image blocks alongside text', async () => {
  const base64 = Buffer.from('test png bytes').toString('base64');
  const output = JSON.parse(
    await claudeProvider.generate({
      model: 'claude-opus-5-5',
      thinking: true,
      isolated: true,
      systemPrompt: 'Critique the rendered picture.',
      content: 'Source and teaching goal.',
      images: [{ mediaType: 'image/png', base64 }],
    })
  ) as Invocation;
  assert.equal(output.args[output.args.indexOf('--input-format') + 1], 'stream-json');
  const message = JSON.parse(output.input) as { type: string; message: { content: unknown[] } };
  assert.equal(message.type, 'user');
  assert.deepEqual(message.message.content, [
    { type: 'text', text: 'Source and teaching goal.' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64 } },
  ]);
});

void test('explicit effort overrides the legacy thinking toggle for Claude', async () => {
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const) {
    const invocation = JSON.parse(await claudeProvider.generate({
      model: 'claude-opus-5-5', thinking: false, effort,
      content: 'Explain the code.', systemPrompt: 'Return JSON.',
    })) as Invocation;
    assert.equal(invocation.args[invocation.args.indexOf('--effort') + 1], effort === 'ultra' ? 'max' : effort);
  }
});

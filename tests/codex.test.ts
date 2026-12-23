import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { codexProvider, createCodexEventHandler } from '../lib/providers/codex';
import { setBinaryOverride } from '../lib/providers/shared';
import { effortLevels } from '../lib/effort';
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_FAST_CLAUDE_MODEL,
  modelLabel,
  normalizeModelSelection,
  RETIRED_CLAUDE_MODELS,
  RETIRED_CODEX_MODELS,
} from '../lib/models';

setBinaryOverride('codex', path.resolve('tests/fixtures/codex.mjs'));
after(() => setBinaryOverride('codex', ''));
const options = { model: 'gpt-6.2-sol' as const, systemPrompt: 'Return only JSON.', thinking: true };

void test('runs Codex with isolated context and returns only the final answer', async () => {
  const chunks: [string, boolean][] = [];
  const result = await codexProvider.generate({
    ...options,
    content: JSON.stringify({ mode: 'success', diff: '+hello' }),
    cwd: process.cwd(),
    allowedTools: ['Bash'],
    onChunk: (text, thinking) => chunks.push([text, thinking]),
  });
  const answer = JSON.parse(result) as { args: string[]; cwd: string; instructions: string; input: { diff: string } };
  assert.equal(answer.instructions, options.systemPrompt);
  assert.equal(answer.input.diff, '+hello');
  assert.equal(answer.args[0], 'exec');
  assert.ok(answer.args.includes('--ignore-user-config'));
  assert.ok(answer.args.includes('--ephemeral'));
  assert.equal(answer.args[answer.args.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(answer.args.includes('model_reasoning_effort="high"'));
  assert.ok(answer.args.includes('web_search="disabled"'));
  assert.ok(answer.args.includes('shell_tool'));
  assert.notEqual(answer.cwd, process.cwd());
  assert.equal(existsSync(answer.cwd), false, 'temporary prompt and output removed');
  assert.deepEqual(chunks, [
    ['Considering changes', true],
    ['Preparing the answer', false],
    [`\n\n${result}`, false],
  ]);
});

void test('a research run adds the research server to Codex’s configuration, before the prompt', async () => {
  const result = await codexProvider.generate({
    ...options,
    content: JSON.stringify({ mode: 'success', diff: '+hello' }),
    researchTools: { args: ['-c', 'mcp_servers.gnosis_research.command="/x"'], env: { GNOSIS_RESEARCH_TOKEN: 't' } },
  });
  const { args } = JSON.parse(result) as { args: string[] };
  const at = args.indexOf('mcp_servers.gnosis_research.command="/x"');
  assert.ok(at > 0 && args[at - 1] === '-c' && args.at(-1) === '-');
  assert.ok(args.includes('shell_tool'), 'the shell stays off');
});

void test('quick requests use low effort and parallel writers use separate directories', async () => {
  const results = await Promise.all(
    [1, 2].map((id) =>
      codexProvider.quick({
        ...options,
        content: JSON.stringify({ mode: 'success', id }),
      })
    )
  );
  const answers = results.map((r) => JSON.parse(r) as { cwd: string; args: string[]; input: { id: number } });
  assert.notEqual(answers[0].cwd, answers[1].cwd);
  assert.deepEqual(
    answers.map((r) => r.input.id),
    [1, 2]
  );
  assert.ok(answers[0].args.includes('model_reasoning_effort="low"'));
});

void test('preserves saved Terra selections and routes both reasoning modes to Codex', async () => {
  for (const thinking of [false, true]) {
    const selection = normalizeModelSelection('codex', 'gpt-6.1-terra', !thinking);
    assert.equal(selection.model, 'gpt-6.1-terra');
    const result = await codexProvider.generate({
      ...options,
      model: selection.model,
      thinking,
      content: JSON.stringify({ mode: 'success' }),
    });
    const { args } = JSON.parse(result) as { args: string[] };
    assert.equal(args[args.indexOf('--model') + 1], 'gpt-6.1-terra');
    assert.ok(args.includes(`model_reasoning_effort="${thinking ? 'high' : 'low'}"`));
  }
});

void test('reports authentication errors, terminal failures and missing final output', async () => {
  for (const [mode, expected] of [
    ['fail', /session has expired/],
    ['zero-exit-failure', /Model unavailable/],
    ['empty', /no final response/],
  ] as const) {
    await assert.rejects(codexProvider.generate({ ...options, content: JSON.stringify({ mode }) }), expected);
  }
});

void test('cancels running and already-aborted generations', async () => {
  const controller = new AbortController();
  await assert.rejects(
    codexProvider.generate({
      ...options,
      content: JSON.stringify({ mode: 'wait' }),
      signal: controller.signal,
      onChunk: () => controller.abort(),
    }),
    /GNOSIS_CANCELLED/
  );
  await assert.rejects(
    codexProvider.generate({
      ...options,
      content: '{}',
      signal: controller.signal,
    }),
    /GNOSIS_CANCELLED/
  );
});

void test('ignores diagnostics, unknown events and recovered stream errors', () => {
  const chunks: string[] = [];
  const events = createCodexEventHandler((text) => chunks.push(text));
  for (const line of ['not JSON', 'null', '{"type":"error","message":"retrying"}', '{"type":"turn.completed"}']) {
    events.processLine(line);
  }
  assert.equal(events.getFailure(), undefined);
  assert.deepEqual(chunks, []);
});

void test('Codex receives private image attachments and removes them after generation', async () => {
  const base64 = Buffer.from('test png bytes').toString('base64');
  const answer = JSON.parse(
    await codexProvider.generate({
      ...options,
      content: JSON.stringify({ mode: 'success' }),
      images: [{ mediaType: 'image/png', base64 }],
    })
  ) as { images: string[]; args: string[] };
  assert.deepEqual(answer.images, [base64]);
  const file = answer.args[answer.args.indexOf('--image') + 1];
  assert.equal(existsSync(file), false);
});

void test('Codex receives explicit effort and clamps Ultra for Luna', async () => {
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const) {
    const { args } = JSON.parse(await codexProvider.generate({
      ...options, thinking: false, effort, content: JSON.stringify({ mode: 'success' }),
    })) as { args: string[] };
    assert.ok(args.includes(`model_reasoning_effort="${effort}"`));
  }
  const { args } = JSON.parse(await codexProvider.generate({
    ...options, model: 'gpt-6-luna', effort: 'ultra', content: JSON.stringify({ mode: 'success' }),
  })) as { args: string[] };
  assert.ok(args.includes('model_reasoning_effort="max"'));
});

void test('saved model selections keep current models and move retired or mismatched IDs to their successor', () => {
  const claude = (model: string) => ({ provider: 'claude', model });
  const codex = (model: string) => ({ provider: 'codex', model });
  for (const [provider, saved, expected] of [
    // Current models are kept.
    ['codex', 'gpt-6-luna', codex('gpt-6-luna')],
    ['codex', 'gpt-6.1-terra', codex('gpt-6.1-terra')],
    // A model of the other provider falls back to the provider's default.
    ['codex', 'claude-opus-5-5', codex('gpt-6.2-sol')],
    ['claude', 'gpt-6.2-astra', claude('claude-opus-5-5')],
    // Unknown or missing selections get a default.
    ['gemini', 'removed', claude('claude-opus-5-5')],
    [undefined, undefined, claude('claude-opus-5-5')],
    // Retired models move within their family.
    ['claude', 'claude-fable-5', claude('claude-fable-5-2')],
    ['claude', 'claude-fable-5-1', claude('claude-fable-5-2')],
    ['claude', 'claude-opus-5', claude('claude-opus-5-5')],
    ['claude', 'claude-sonnet-5', claude('claude-sonnet-5-5')],
    ['claude', 'claude-haiku-4-5-20251001', claude('claude-haiku-5-5')],
    ['claude', 'claude-opus-4-6', claude('claude-opus-5-5')],
    ['claude', 'claude-opus-4-7', claude('claude-opus-5-5')],
    ['claude', 'claude-sonnet-4-6', claude('claude-sonnet-5-5')],
    ['codex', 'gpt-6.1-sol', codex('gpt-6.2-sol')],
    ['codex', 'gpt-6-astra', codex('gpt-6.2-astra')],
  ] as const) {
    assert.deepEqual(normalizeModelSelection(provider, saved), expected, `${provider} ${saved}`);
    // The successor itself is stable.
    assert.deepEqual(normalizeModelSelection(expected.provider, expected.model), expected);
  }
  // A proactive request for an unknown provider uses the proactive default.
  assert.deepEqual(normalizeModelSelection('gemini', 'removed', true), claude('claude-sonnet-5-5'));
  // A proactive request still upgrades a retired Claude model within its family.
  assert.deepEqual(normalizeModelSelection('claude', 'claude-opus-4-6', true), claude('claude-opus-5-5'));
});

void test('GPT-6.3 Astra is offered next to GPT-6.2 Astra and a saved choice of either is kept', () => {
  const ids = codexProvider.models.map((m) => m.id);
  assert.ok(ids.includes('gpt-6.3-astra'));
  assert.ok(ids.includes('gpt-6.2-astra'));
  assert.deepEqual(normalizeModelSelection('codex', 'gpt-6.3-astra'), { provider: 'codex', model: 'gpt-6.3-astra' });
  assert.deepEqual(normalizeModelSelection('codex', 'gpt-6.2-astra'), { provider: 'codex', model: 'gpt-6.2-astra' });
  assert.ok(!Object.hasOwn(RETIRED_CODEX_MODELS, 'gpt-6.2-astra'));
  assert.equal(effortLevels('codex', 'gpt-6.3-astra').at(-1), 'ultra');
});

void test('Opus 5.6 and Sonnet 5.6 are offered next to Opus 5.5 and Sonnet 5.5, and the defaults stay put', () => {
  const claude = (model: string) => ({ provider: 'claude', model });
  for (const [id, label] of [
    ['claude-opus-5-6', 'Opus 5.6'],
    ['claude-sonnet-5-6', 'Sonnet 5.6'],
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ] as const) {
    assert.deepEqual(normalizeModelSelection('claude', id), claude(id), `a saved ${id} is kept`);
    assert.equal(modelLabel('claude', id), label);
    assert.ok(!Object.hasOwn(RETIRED_CLAUDE_MODELS, id));
    assert.equal(effortLevels('claude', id).at(-1), 'max');
  }
  assert.equal(DEFAULT_CLAUDE_MODEL, 'claude-opus-5-5');
  assert.equal(DEFAULT_FAST_CLAUDE_MODEL, 'claude-sonnet-5-5');
});

void test('model labels cover current, retired and unknown ids', () => {
  assert.equal(modelLabel('codex', 'gpt-6.3-astra'), 'GPT-6.3 Astra');
  assert.equal(modelLabel('codex', 'gpt-6-astra'), RETIRED_CODEX_MODELS['gpt-6-astra'].label);
  assert.equal(modelLabel('claude', 'claude-opus-4-7'), RETIRED_CLAUDE_MODELS['claude-opus-4-7'].label);
  assert.equal(modelLabel('codex', 'no-such-model'), 'no-such-model');
});

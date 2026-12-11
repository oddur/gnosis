import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, mock, test } from 'node:test';
import { generateSlide } from '../lib/agent';
import {
  addUsage,
  claudeUsage,
  codexUsage,
  createRunUsage,
  formatTokens,
  legacyUsageRows,
  usageLine,
  usageTarget,
  type ModelUsage,
} from '../lib/model-usage';
import { beginModelCall, runUsageSettled, withoutRunUsage, withRunUsage } from '../lib/model-usage-scope';
import type { GenerateOptions } from '../lib/provider';
import { claudeProvider } from '../lib/providers/claude';
import { claudeJsonResult, createClaudeEventHandler, readClaudeJsonResult } from '../lib/providers/claude-events';
import { createCodexEventHandler } from '../lib/providers/codex';
import { setBinaryOverride } from '../lib/providers/shared';
import { findingsBlock, FINDINGS_WRITER_DIRECTIVE } from '../lib/research-prompt';

const lines = (file: string) => readFileSync(path.join('tests/fixtures', file), 'utf8').split('\n');
const claudeStream = (input: string[]) => {
  const events = createClaudeEventHandler({});
  for (const line of input) events.processLine(line);
  return events;
};

void test('Claude: the result event gives the whole call’s usage, with the cache counted as input', () => {
  const events = claudeStream(lines('claude-usage-stream.jsonl'));
  assert.equal(events.getText(), 'Reading the loop. Done.');
  // 200 uncached + 2000 written + 62000 read.
  assert.deepEqual(events.getUsage(), { input: 64_200, cacheRead: 62_000, cacheWrite: 2_000, output: 65 });
});

void test('Claude: without usage on the result, the messages’ stream events are summed', () => {
  const stream = lines('claude-usage-stream.jsonl').map((line) => {
    if (!line.includes('"type":"result"')) return line;
    const result = JSON.parse(line) as Record<string, unknown>;
    delete result.usage;
    return JSON.stringify(result);
  });
  // Message 1: 120 + 2000 + 30000 in, 40 out (the delta replaces the start's 1). Message 2: 80 + 0 + 32000 in, 25 out.
  assert.deepEqual(claudeStream(stream).getUsage(), {
    input: 64_200,
    cacheRead: 62_000,
    cacheWrite: 2_000,
    output: 65,
  });
});

void test('Claude: missing fields stay unknown, and a stream without usage reports none', () => {
  assert.deepEqual(claudeUsage({ input_tokens: 10, output_tokens: 3 }), { input: 10, output: 3 });
  assert.deepEqual(claudeUsage({ cache_read_input_tokens: 90 }), { cacheRead: 90 });
  assert.equal(claudeUsage({ service_tier: 'standard' }), undefined);
  assert.equal(claudeUsage(null), undefined);
  assert.equal(claudeUsage({ input_tokens: -1, output_tokens: 'many' }), undefined);
  // The existing tool-stream fixture: a result without usage and a message_start without cache fields.
  const toolStream = claudeStream(lines('claude-tool-stream.jsonl'));
  assert.deepEqual(toolStream.getUsage(), { input: 12, output: 1 });
  assert.equal(claudeStream(['{"type":"result","is_error":false,"result":"ok"}']).getUsage(), undefined);
});

void test('Claude: a failed call still reports the usage its result carried', () => {
  const events = claudeStream([
    JSON.stringify({
      type: 'result',
      is_error: true,
      result: 'Prompt is too long',
      usage: { input_tokens: 5, output_tokens: 0 },
    }),
  ]);
  assert.equal(events.getError(), 'Prompt is too long');
  assert.deepEqual(events.getUsage(), { input: 5, output: 0 });
});

void test('Claude JSON output: the real CLI’s result object, with its extra usage fields', () => {
  const stdout = readFileSync('tests/fixtures/claude-json-result.json', 'utf8');
  assert.deepEqual(readClaudeJsonResult(stdout), {
    text: '["src/retry.ts"]',
    usage: { input: 9 + 4210 + 18032, cacheRead: 18032, cacheWrite: 4210, output: 12 },
  });
});

void test('Claude JSON output: an error result throws its own message, never returns the envelope', () => {
  const failed = (result: Record<string, unknown>) => () =>
    readClaudeJsonResult(JSON.stringify({ type: 'result', ...result }));
  assert.throws(failed({ subtype: 'success', is_error: true, result: 'Credit balance is too low' }), /Credit balance/);
  assert.throws(failed({ subtype: 'error_max_turns', is_error: false }), /error_max_turns/);
  assert.throws(failed({ subtype: 'success', is_error: false }), /no answer/);
  assert.throws(() => readClaudeJsonResult(JSON.stringify([{ type: 'system' }])), /no result/);
  assert.deepEqual(
    claudeJsonResult(JSON.stringify({ type: 'result', is_error: true, result: 'x', usage: { input_tokens: 3 } }))
      ?.usage,
    {
      input: 3,
    }
  );
});

void test('Claude JSON output (quick calls): text and usage from the result, other output unchanged', () => {
  const result = {
    type: 'result',
    result: '["a.ts"]',
    usage: { input_tokens: 4, cache_read_input_tokens: 6, output_tokens: 2 },
  };
  assert.deepEqual(readClaudeJsonResult(JSON.stringify(result)), {
    text: '["a.ts"]',
    usage: { input: 10, cacheRead: 6, output: 2 },
  });
  assert.deepEqual(readClaudeJsonResult(JSON.stringify([{ type: 'system' }, result])).text, '["a.ts"]');
  assert.deepEqual(readClaudeJsonResult('["a.ts"]'), { text: '["a.ts"]' });
  assert.deepEqual(readClaudeJsonResult('plain text'), { text: 'plain text' });
  assert.deepEqual(readClaudeJsonResult(JSON.stringify({ type: 'result', result: 'ok' })), { text: 'ok' });
});

void test('Codex: the last turn.completed usage counts, never summed twice; cached input is part of the input', () => {
  const events = createCodexEventHandler();
  for (const line of lines('codex-usage-stream.jsonl')) events.processLine(line);
  assert.deepEqual(events.getUsage(), { input: 6_000, cacheRead: 4_992, cacheWrite: 512, output: 80 });
  // The tool-stream fixture reports no cache hits: zero, not unknown.
  const tools = createCodexEventHandler();
  for (const line of lines('codex-tool-stream.jsonl')) tools.processLine(line);
  assert.deepEqual(tools.getUsage(), { input: 2048, cacheRead: 0, output: 64 });
  // A turn without usage, or with only some fields.
  const bare = createCodexEventHandler();
  bare.processLine('{"type":"turn.completed"}');
  assert.equal(bare.getUsage(), undefined);
  assert.deepEqual(codexUsage({ input_tokens: 7 }), { input: 7 });
});

void test('the providers report usage to onUsage and to the run they are called in', async () => {
  setBinaryOverride('claude', path.resolve('tests/fixtures/claude.mjs'));
  after(() => setBinaryOverride('claude', ''));
  const run = createRunUsage();
  const seen: (ModelUsage | undefined)[] = [];
  await withRunUsage(run, async () => {
    await claudeProvider.generate({
      model: 'claude-opus-5-5',
      thinking: false,
      isolated: true,
      systemPrompt: 'Test',
      content: '{}',
      usageKind: 'writer',
      onUsage: (usage) => seen.push(usage),
    });
    const text = await claudeProvider.quick({
      model: 'claude-opus-5-5',
      systemPrompt: 'Test',
      content: '{}',
      usageKind: 'smart-imports',
    });
    // Quick still returns the answer's text, now read from the JSON result.
    assert.equal((JSON.parse(text) as { input: string }).input, '{}');
  });
  // Outside a run, nothing is counted.
  await claudeProvider.quick({ model: 'claude-opus-5-5', systemPrompt: 'Test', content: '{}' });
  const fixture = { input: 100, cacheRead: 70, cacheWrite: 20, output: 5 };
  assert.deepEqual(seen, [fixture]);
  const summary = run.summary();
  assert.equal(summary.total.calls, 2);
  assert.deepEqual(Object.keys(summary.byKind).sort(), ['smart-imports', 'writer']);
  assert.equal(summary.byKind.writer?.input, 100);
});

void test('a quick call that exits with an error result: its reason is the error, and its usage is counted', async () => {
  setBinaryOverride('claude', path.resolve('tests/fixtures/claude.mjs'));
  after(() => setBinaryOverride('claude', ''));
  const run = createRunUsage();
  await withRunUsage(run, () =>
    assert.rejects(
      claudeProvider.quick({
        model: 'claude-opus-5-5',
        systemPrompt: 'Test',
        content: 'quick-error',
        usageKind: 'smart-imports',
      }),
      /Credit balance is too low/
    )
  );
  assert.equal(run.summary().byKind['smart-imports']?.input, 100);
});

void test('concurrent runs keep their own calls', async () => {
  const a = createRunUsage();
  const b = createRunUsage();
  const call = (input: number) => {
    const report = beginModelCall({ usageKind: 'writer' });
    return Promise.resolve().then(() => report({ input }));
  };
  await Promise.all([withRunUsage(a, () => Promise.all([call(1), call(2)])), withRunUsage(b, () => call(10))]);
  beginModelCall({})({ input: 1000 });
  assert.equal(a.summary().total.input, 3);
  assert.equal(b.summary().total.input, 10);
});

void test('a run waits for calls still running (an aborted call reports as it exits), up to its cap', async () => {
  const run = createRunUsage();
  let finish!: () => void;
  withRunUsage(run, () => {
    const report = beginModelCall({ usageKind: 'symbol-notes' });
    finish = () => report({ input: 7 });
  });
  let settled = false;
  const waiting = run.settled().then(() => (settled = true));
  await Promise.resolve();
  assert.equal(settled, false, 'a running call holds the summary back');
  finish();
  await waiting;
  assert.equal(run.summary().byKind['symbol-notes']?.input, 7);
});

void test('a call that never reports: the cap ends the wait', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const stuck = createRunUsage();
    withRunUsage(stuck, () => beginModelCall({}));
    let done = false;
    const waiting = runUsageSettled(stuck, 5_000).then(() => (done = true));
    mock.timers.tick(4_999);
    await Promise.resolve();
    assert.equal(done, false);
    mock.timers.tick(1);
    await waiting;
    assert.equal(stuck.summary().total.calls, 0);
  } finally {
    mock.timers.reset();
  }
});

void test('side work started outside the run is neither counted nor waited for', async () => {
  const run = createRunUsage();
  await withRunUsage(run, async () => {
    withoutRunUsage(() => beginModelCall({ usageKind: 'schema' }));
    beginModelCall({ usageKind: 'writer' })({ input: 1 });
  });
  await run.settled();
  assert.deepEqual(Object.keys(run.summary().byKind), ['writer']);
});

void test('a run’s totals, per kind, and its cache share over the calls that reported both', () => {
  const run = createRunUsage();
  run.record('planner', { input: 100_000, cacheRead: 0, cacheWrite: 90_000, output: 2_000 });
  run.record('writer', { input: 150_000, cacheRead: 120_000, cacheWrite: 10_000, output: 3_000 });
  run.record('writer', { input: 150_000, cacheRead: 130_000, cacheWrite: 0, output: 2_500 });
  // Input without cache figures counts in the input, not in the share.
  run.record('grounding', { input: 12_000, output: 400 });
  run.record('grounding', undefined);
  const { total, byKind } = run.summary();
  assert.equal(total.calls, 5);
  assert.equal(total.unreported, 1);
  assert.equal(total.input, 412_000);
  assert.equal(total.cacheRead, 250_000);
  assert.equal(total.output, 7_900);
  assert.equal(total.cachedShare, 250_000 / 400_000);
  const line = usageLine(total) ?? '';
  assert.match(line, /412k/);
  assert.match(line, /63%/);
  assert.deepEqual(byKind.writer, {
    calls: 2,
    unreported: 0,
    input: 300_000,
    cacheRead: 250_000,
    cacheWrite: 10_000,
    output: 5_500,
    cachedShare: 250_000 / 300_000,
  });
  assert.deepEqual(byKind.grounding, { calls: 2, unreported: 1, input: 12_000, output: 400 });
});

void test('the Activity line: only input without cache figures, nothing without input', () => {
  const inputOnly = usageLine({ calls: 1, unreported: 0, input: 940 }) ?? '';
  assert.match(inputOnly, /940/);
  assert.doesNotMatch(inputOnly, /%/);
  assert.equal(usageLine({ calls: 1, unreported: 1 }), undefined);
  const none = usageLine({ calls: 1, unreported: 0, input: 1_250_000, cacheRead: 0, cachedShare: 0 }) ?? '';
  assert.match(none, /1\.3M/);
  assert.match(none, /0%/);
  assert.equal(formatTokens(12_000_000), '12M');
  assert.equal(formatTokens(1_959_000_000), '2B');
  assert.equal(formatTokens(1_460_000_000), '1.5B');
  assert.equal(formatTokens(9_960_000_000), '10B');
  assert.equal(formatTokens(999_600_000), '1B');
  assert.equal(formatTokens(999_400_000), '999M');
  assert.equal(formatTokens(24_000_000_000), '24B');
  assert.equal(formatTokens(1_000_000), '1M');
  assert.equal(formatTokens(999_500), '1M');
  assert.equal(formatTokens(999_499), '999k');
  assert.deepEqual(addUsage(undefined, { output: 1 }), { output: 1 });
  assert.deepEqual(addUsage({ input: 1 }, { output: 1 }), { input: 1, output: 1 });
});

void test('the old rolling log reads as imported summary rows, one per run and kind; junk is skipped', () => {
  const run = createRunUsage();
  run.record('writer', { input: 10, cacheRead: 5, output: 1 });
  run.record('planner', undefined);
  const rows = legacyUsageRows({
    runs: [
      { junk: true },
      { run: 'explanation', at: 'not a date', provider: 'claude', model: 'm', status: 'completed', byKind: {} },
      {
        run: 'explanation',
        at: '2026-12-11T00:00:00Z',
        provider: 'claude',
        model: 'claude-opus-5-5',
        status: 'completed',
        durationMs: 1000,
        ...run.summary(),
      },
      { run: 'cross-check', at: '2026-12-11T00:01:00Z', provider: 'codex', model: 'gpt', status: 'stopped', total: {}, byKind: { 'narrative-check': { calls: 2, unreported: 0, output: 7 } } },
    ],
  });
  const at = Date.parse('2026-12-11T00:00:00Z');
  assert.deepEqual(rows, [
    { at, provider: 'claude', model: 'claude-opus-5-5', feature: 'explanation', kind: 'writer', runId: `imported-${at}-2`, outcome: 'imported', input: 10, cacheRead: 5, output: 1 },
    // A kind whose calls reported nothing keeps every figure unknown, never 0.
    { at, provider: 'claude', model: 'claude-opus-5-5', feature: 'explanation', kind: 'planner', runId: `imported-${at}-2`, outcome: 'imported' },
    { at: at + 60_000, provider: 'codex', model: 'gpt', feature: 'cross-check', kind: 'narrative-check', runId: `imported-${at + 60_000}-3`, outcome: 'imported', output: 7 },
  ]);
  assert.deepEqual(legacyUsageRows(undefined), []);
  assert.deepEqual(legacyUsageRows({ runs: 'nope' }), []);
});

void test('a review url names its repository and PR, or its worktree; never anything else', () => {
  assert.deepEqual(usageTarget('https://github.com/acme/api/pull/42'), { repo: 'acme/api', prNumber: 42 });
  assert.deepEqual(usageTarget('https://github.com/acme/api/pull/42/files#diff'), { repo: 'acme/api', prNumber: 42 });
  assert.deepEqual(usageTarget('local:/Users/me/src/api.worktrees/fix#worktree'), { worktree: '/Users/me/src/api.worktrees/fix' });
  assert.deepEqual(usageTarget('local:/Users/me/src/api#main..fix'), { worktree: '/Users/me/src/api' });
  assert.deepEqual(usageTarget('https://example.com/x'), {});
  assert.deepEqual(usageTarget(undefined), {});
});

void test('two writers in one run send the same system prompt, with and without research findings', async () => {
  const calls: GenerateOptions[] = [];
  const generate = (options: GenerateOptions) => {
    calls.push(options);
    return Promise.resolve(
      JSON.stringify({ title: 'Retries', narrative: 'Retries stop after maxDeliver.', reviewChecks: [] })
    );
  };
  const findings = findingsBlock(
    [
      {
        id: 'F1',
        topicId: 'slide-1',
        claim: 'The retry loop stops after maxDeliver attempts.',
        kind: 'fact',
        citations: [{ repo: 'acme/app', path: 'src/retry.ts', rev: 'a'.repeat(40), startLine: 40, endLine: 44 }],
        checked: 'read the loop',
      },
    ],
    [{ id: 'F1', kind: 'fact', path: 'src/retry.ts', text: 'for (;;) {}' }]
  );
  assert.ok(findings.includes('<research_findings>'));
  const shared = {
    providerName: 'claude' as const,
    model: 'claude-opus-5-5' as const,
    instructions: 'Be brief.',
    shape: { primary: 'bugfix' as const, extras: [] },
    hasClaudeContext: true,
    generate,
  };
  await generateSlide({
    ...shared,
    topicContext: `<topic>Retries</topic>\n<diff_hunks>+retry()</diff_hunks>${findings}`,
  });
  await generateSlide({ ...shared, topicContext: '<topic>Config</topic>\n<diff_hunks>+timeout = 5</diff_hunks>' });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].systemPrompt, calls[1].systemPrompt, 'one system prompt for every writer in a run');
  assert.ok(!calls[0].systemPrompt.includes(FINDINGS_WRITER_DIRECTIVE));
  // The directive rides with the section that has findings, in its user message; the other section is unchanged.
  assert.ok(calls[0].content.includes(FINDINGS_WRITER_DIRECTIVE));
  assert.ok(!calls[1].content.includes(FINDINGS_WRITER_DIRECTIVE));
  assert.ok(calls[0].content.indexOf('</research_findings>') < calls[0].content.indexOf(FINDINGS_WRITER_DIRECTIVE));
  // After the context, right before the schema both writers end with (their common tail).
  const [a, b] = [calls[0].content, calls[1].content];
  let common = 0;
  while (common < Math.min(a.length, b.length) && a[a.length - 1 - common] === b[b.length - 1 - common]) common++;
  const schema = a.slice(a.length - common);
  assert.ok(schema.length > 0);
  assert.ok(a.endsWith(`${FINDINGS_WRITER_DIRECTIVE}${schema}`), 'the directive sits right before the schema');
  assert.deepEqual(
    calls.map((call) => call.usageKind),
    ['writer', 'writer']
  );
});

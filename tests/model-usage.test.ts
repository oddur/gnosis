import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { generateSlide } from '../lib/agent';
import {
  addUsage,
  appendUsageLog,
  claudeUsage,
  codexUsage,
  createRunUsage,
  formatTokens,
  usageDiagnostics,
  usageLine,
  USAGE_LOG_LIMIT,
  type ModelUsage,
  type UsageLogEntry,
} from '../lib/model-usage';
import { reportModelUsage, withRunUsage } from '../lib/model-usage-scope';
import type { GenerateOptions } from '../lib/provider';
import { claudeProvider } from '../lib/providers/claude';
import { createClaudeEventHandler, readClaudeJsonResult } from '../lib/providers/claude-events';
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

void test('Codex: turn.completed usage is summed over turns; cached input is part of the input', () => {
  const events = createCodexEventHandler();
  for (const line of lines('codex-usage-stream.jsonl')) events.processLine(line);
  assert.deepEqual(events.getUsage(), { input: 11_000, cacheRead: 8_576, output: 200 });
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

void test('concurrent runs keep their own calls', async () => {
  const a = createRunUsage();
  const b = createRunUsage();
  const call = (input: number) => Promise.resolve().then(() => reportModelUsage({ usageKind: 'writer' }, { input }));
  await Promise.all([withRunUsage(a, () => Promise.all([call(1), call(2)])), withRunUsage(b, () => call(10))]);
  reportModelUsage({}, { input: 1000 });
  assert.equal(a.summary().total.input, 3);
  assert.equal(b.summary().total.input, 10);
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
  assert.equal(usageLine(total), 'Input 412k tokens · 63% from cache');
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
  assert.equal(usageLine({ calls: 1, unreported: 0, input: 940 }), 'Input 940 tokens');
  assert.equal(usageLine({ calls: 1, unreported: 1 }), undefined);
  assert.equal(
    usageLine({ calls: 1, unreported: 0, input: 1_250_000, cacheRead: 0, cachedShare: 0 }),
    'Input 1.3M tokens · 0% from cache'
  );
  assert.equal(formatTokens(12_000_000), '12M');
  assert.equal(formatTokens(1_000_000), '1M');
  assert.deepEqual(addUsage(undefined, { output: 1 }), { output: 1 });
  assert.deepEqual(addUsage({ input: 1 }, { output: 1 }), { input: 1, output: 1 });
});

void test('the rolling log keeps the last runs, numbers only, and the diagnostics read it back', () => {
  const run = createRunUsage();
  run.record('writer', { input: 10, cacheRead: 5, output: 1 });
  const entry = (at: string): UsageLogEntry => ({
    at,
    provider: 'claude',
    model: 'claude-opus-5-5',
    status: 'completed',
    durationMs: 1000,
    ...run.summary(),
  });
  let log: unknown = [{ junk: true }];
  for (let i = 0; i < USAGE_LOG_LIMIT + 5; i++)
    log = appendUsageLog(log, entry(`2026-12-11T00:00:${String(i).padStart(2, '0')}Z`));
  assert.ok(Array.isArray(log));
  assert.equal(log.length, USAGE_LOG_LIMIT);
  assert.equal((log as UsageLogEntry[])[0].at, '2026-12-11T00:00:05Z');
  const report = usageDiagnostics({ runs: log });
  assert.equal(report.limit, USAGE_LOG_LIMIT);
  assert.equal(report.runs.length, USAGE_LOG_LIMIT);
  assert.deepEqual(Object.keys(report.runs[0]).sort(), [
    'at',
    'byKind',
    'durationMs',
    'model',
    'provider',
    'status',
    'total',
  ]);
  assert.deepEqual(report.runs[0].byKind.writer, {
    calls: 1,
    unreported: 0,
    input: 10,
    cacheRead: 5,
    output: 1,
    cachedShare: 0.5,
  });
  assert.deepEqual(usageDiagnostics(undefined), { limit: USAGE_LOG_LIMIT, runs: [] });
  assert.deepEqual(usageDiagnostics({ runs: 'nope' }).runs, []);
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
  assert.ok(calls[0].content.indexOf(FINDINGS_WRITER_DIRECTIVE) < calls[0].content.indexOf('Write the slide content'));
  assert.deepEqual(
    calls.map((call) => call.usageKind),
    ['writer', 'writer']
  );
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  appendTraceSteps,
  chatContextTrace,
  durationText,
  fileChatTrace,
  formatToolInput,
  parseChatTiming,
  settleTrace,
  toolResultStep,
  hunkLineRange,
  lineRangeText,
  parseChatTrace,
  slideChatTrace,
  toolCallStep,
  traceCountText,
  traceLabel,
  traceRows,
  type AgentToolCall,
  type ChatTraceStep,
} from '../lib/chat-trace';
import { createClaudeEventHandler } from '../lib/providers/claude';
import { createCodexEventHandler } from '../lib/providers/codex';

const lines = (file: string) => fs.readFileSync(path.resolve('tests/fixtures', file), 'utf8').split('\n');

void test('hunk headers become the line ranges a chip opens', () => {
  assert.deepEqual(hunkLineRange('@@ -38,6 +40,81 @@ function retry()'), {
    startLine: 40,
    endLine: 120,
    side: 'after',
  });
  assert.deepEqual(hunkLineRange('@@ -7 +7 @@'), { startLine: 7, endLine: 7, side: 'after' });
  assert.deepEqual(
    hunkLineRange('@@ -12,3 +11,0 @@'),
    { startLine: 12, endLine: 14, side: 'before' },
    'Deletions point at old lines'
  );
  assert.equal(hunkLineRange('not a hunk'), undefined);
  assert.equal(lineRangeText({ startLine: 40, endLine: 120 }), 'L40–120');
  assert.equal(lineRangeText({ startLine: 7, endLine: 7 }), 'L7');
});

void test('topic chat trace lists exactly the context the prompt contains', () => {
  const hunks = [
    { filePath: 'src/retry.ts', hunkHeader: '@@ -38,6 +40,81 @@' },
    { filePath: 'config/config.go', hunkHeader: '@@ -1,2 +1,3 @@' },
  ];
  const trace = slideChatTrace(
    {
      prDescription: 'Adds retries',
      summary: '',
      diffContent: 'non-empty',
      history: [
        { role: 'user', content: 'q' },
        { role: 'assistant', content: 'a' },
      ],
    },
    hunks,
    'await retry();'
  );
  assert.deepEqual(
    trace.steps.map((s) => [s.source, s.kind, s.label, lineRangeText(s)]),
    [
      ['context', 'selection', 'Selected code', ''],
      ['context', 'diff', 'retry.ts', 'L40–120'],
      ['context', 'diff', 'config.go', 'L1–3'],
      ['context', 'pr', 'PR description', ''],
      ['context', 'history', '2 earlier messages', ''],
    ]
  );
  assert.equal(trace.steps[1].path, 'src/retry.ts');
  assert.equal(trace.steps[0].path, undefined, 'Topic selections have no known location');
  assert.equal(traceLabel(trace), 'Context used', 'Assembled context is never labelled as AI reading');
  assert.equal(traceCountText(trace), '5 sources');
  const bare = slideChatTrace({ prDescription: ' ', summary: '', diffContent: '', history: [] }, hunks);
  assert.deepEqual(bare.steps, [], 'Hunks absent from the prompt are not claimed');
});

void test('file chat trace reflects sides, truncation and the located selection', () => {
  const trace = fileChatTrace({
    path: 'src/queue.ts',
    before: 'text',
    after: 'text',
    truncated: true,
    selection: 'After lines 52–40:\nreturn command.result;',
    description: '',
    historyCount: 1,
  });
  assert.deepEqual(
    trace.steps.map((s) => [s.kind, s.path, s.startLine, s.endLine, s.side]),
    [
      ['selection', 'src/queue.ts', 40, 52, 'after'],
      ['file', 'src/queue.ts', undefined, undefined, undefined],
      ['history', undefined, undefined, undefined, undefined],
    ]
  );
  assert.match(trace.steps[1].detail ?? '', /before and after \(first 120,000 characters/);
  assert.match(
    fileChatTrace({ path: 'a.png', before: 'image', after: 'text', truncated: false, description: '', historyCount: 0 })
      .steps[0].detail ?? '',
    /after only$/
  );
});

void test('recorded Claude stream-json tool_use blocks become ordered agent steps', () => {
  const calls: AgentToolCall[] = [];
  const names: string[] = [];
  const text: string[] = [];
  const events = createClaudeEventHandler({
    onChunk: (chunk, thinking) => !thinking && text.push(chunk),
    onToolUse: (name) => names.push(name),
    onToolCall: (call) => calls.push(call),
  });
  for (const line of lines('claude-tool-stream.jsonl')) events.processLine(line);
  assert.deepEqual(names, ['Read', 'Grep'], 'Partial block starts still report tool names');
  assert.deepEqual(
    calls.map((c) => c.id),
    ['toolu_01Read', 'toolu_02Grep', 'toolu_03Mcp'],
    'Each complete tool call is reported once, with input'
  );
  const steps = calls.map((call, i) => toolCallStep(call, i));
  assert.deepEqual(
    steps.map((s) => [s.source, s.kind, s.label, lineRangeText(s), s.path]),
    [
      ['agent', 'read', 'retry.ts', 'L40–120', 'src/retry.ts'],
      ['agent', 'search', '“maxDeliver”', '', undefined],
      ['agent', 'tool', 'github · get_file_contents', '', undefined],
    ]
  );
  assert.equal(events.getText(), 'Retries stop after maxDeliver attempts.', 'The result event stays authoritative');
  assert.equal(text.join(''), 'Let me check the retry loop.Retries stop after maxDeliver attempts.');
  const trace = {
    steps: [
      ...fileChatTrace({
        path: 'src/retry.ts',
        before: 'text',
        after: 'text',
        truncated: false,
        description: '',
        historyCount: 0,
      }).steps,
      ...steps,
    ],
  };
  assert.equal(traceLabel(trace), 'What the AI looked at');
  assert.equal(traceCountText(trace), '3 tool calls, 1 source');
});

void test('recorded Codex exec items become agent steps once, at start', () => {
  const calls: AgentToolCall[] = [];
  const events = createCodexEventHandler(undefined, (call) => calls.push(call));
  for (const line of lines('codex-tool-stream.jsonl')) events.processLine(line);
  assert.deepEqual(
    calls.map((c, i) => [toolCallStep(c, i).kind, toolCallStep(c, i).label]),
    [
      ['command', "bash -lc 'rg -n maxDeliver src'"],
      ['tool', 'github · get_file_contents'],
      ['web', '“NATS maxDeliver semantics”'],
      ['edit', 'retry.ts'],
    ]
  );
});

void test('agent paths outside the repository are not offered as PR files', () => {
  const step = toolCallStep({ id: '1', name: 'Read', input: { file_path: '/Users/me/repo/src/retry.ts' } });
  assert.equal(step.path, undefined);
  assert.equal(step.label, 'retry.ts');
  assert.equal(toolCallStep({ name: 'Unknown', input: {} }, 4).id, 'agent:4:Unknown', 'Unknown tools keep their name');
});

void test('traces merge without duplicates and survive a storage round trip', () => {
  const read = toolCallStep({ id: 'a', name: 'Read', input: { file_path: 'x.ts', offset: 3, limit: 1 } });
  const first = appendTraceSteps(undefined, [read]);
  assert.equal(appendTraceSteps(first, [read]), first, 'Repeated events do not re-render');
  const stored = JSON.parse(JSON.stringify(first)) as unknown;
  // A call still running when its answer was saved ended with the answer.
  assert.deepEqual(parseChatTrace(stored), { steps: [{ ...first.steps[0], status: 'done' }] });
  assert.deepEqual(
    parseChatTrace({
      steps: [
        { id: 'bad', source: 'agent', kind: 'teleport', label: 'x' },
        { id: 'ok', source: 'context', kind: 'file', label: 'a.ts', startLine: -3, side: 'middle' },
      ],
    }),
    { steps: [{ id: 'ok', source: 'context', kind: 'file', label: 'a.ts' }] }
  );
  assert.equal(parseChatTrace({ steps: [] }), undefined);
  assert.equal(parseChatTrace('nope'), undefined);
});

void test('tool calls carry their input and run until their result arrives', () => {
  const read = toolCallStep({ id: 'r1', name: 'Read', input: { file_path: 'src/queue.ts', offset: 40, limit: 12 } });
  assert.equal(read.status, 'running');
  assert.equal(read.input, 'file_path: src/queue.ts\noffset: 40\nlimit: 12');
  assert.equal(formatToolInput({ pattern: 'retry', glob: undefined, flags: ['-n'] }), 'pattern: retry\nflags: ["-n"]');
  assert.equal(formatToolInput({}), undefined);
  // Context arrives at 0 ms, the call 400 ms after the question, its result 1.6 s after that.
  let trace = appendTraceSteps(undefined, [read], 400);
  assert.equal(trace.steps[0].at, 400);
  trace = appendTraceSteps(
    trace,
    [toolResultStep({ id: 'r1', output: '40\texport async function retry()\n\n' })],
    2000
  );
  assert.deepEqual(
    { output: trace.steps[0].output, status: trace.steps[0].status, duration: trace.steps[0].duration },
    { output: '40\texport async function retry()', status: 'done', duration: 1600 }
  );
  assert.equal(
    appendTraceSteps(trace, [toolResultStep({ id: 'r1', output: '40\texport async function retry()' })], 3000),
    trace,
    'A repeated result changes nothing'
  );
  assert.equal(
    appendTraceSteps(trace, [toolResultStep({ id: 'never-called', output: 'x' })], 3000),
    trace,
    'A result for a call never reported is not guessed into a step'
  );
  const failed = appendTraceSteps(trace, [toolResultStep({ id: 'r1', output: 'ENOENT', isError: true })], 2500);
  assert.equal(failed.steps[0].status, 'error');
  assert.equal(toolResultStep({ id: 'x', output: 'y'.repeat(5000) }).output?.length, 1200, 'Output is clipped');
});

void test('an answer that ends settles its running calls', () => {
  const trace = appendTraceSteps(undefined, [toolCallStep({ id: 'b', name: 'Bash', input: { command: 'ls' } })], 10);
  assert.equal(settleTrace(trace)?.steps[0].status, 'done');
  assert.equal(settleTrace(trace, 'error')?.steps[0].status, 'error');
  const settled = settleTrace(trace);
  assert.equal(settleTrace(settled), settled, 'A settled trace is returned as it is');
});

void test('trace timing reads as seconds and is validated from storage', () => {
  assert.equal(durationText(40), '0.1s');
  assert.equal(durationText(1234), '1.2s');
  assert.equal(durationText(12400), '12s');
  assert.equal(durationText(124000), '2m 4s');
  assert.equal(durationText(-1), '');
  assert.deepEqual(parseChatTiming({ sentAt: 1000, firstTextAt: 1800, doneAt: 4000 }), {
    sentAt: 1000,
    firstTextAt: 1800,
    doneAt: 4000,
  });
  assert.deepEqual(parseChatTiming({ sentAt: 1000, firstTextAt: 500, doneAt: 'later' }), { sentAt: 1000 });
  assert.equal(parseChatTiming({ firstTextAt: 5 }), undefined);
});

void test('Claude and Codex streams report tool results for the trace', () => {
  const results: unknown[] = [];
  const claude = createClaudeEventHandler({ onToolResult: (r) => results.push(r) });
  for (const line of lines('claude-tool-stream.jsonl')) claude.processLine(line);
  assert.deepEqual(results, [
    { id: 'toolu_01Read', output: '40\texport async function retry(...)', isError: false },
    { id: 'toolu_02Grep', output: 'src/config.go\nsrc/retry.ts', isError: false },
  ]);
  const codexResults: unknown[] = [];
  const codex = createCodexEventHandler(undefined, undefined, (r) => codexResults.push(r));
  codex.processLine(
    JSON.stringify({
      type: 'item.started',
      item: { id: 'c1', type: 'command_execution', command: 'ls', status: 'in_progress' },
    })
  );
  codex.processLine(
    JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'c1',
        type: 'command_execution',
        command: 'ls',
        aggregated_output: 'a.ts',
        exit_code: 2,
        status: 'failed',
      },
    })
  );
  assert.deepEqual(codexResults, [{ id: 'c1', output: 'a.ts', isError: true }]);
});

void test('repeated context folds into one row with a count, in order of first appearance', () => {
  const diff = (id: string, path: string, startLine: number, endLine: number): ChatTraceStep => ({
    id,
    source: 'context',
    kind: 'diff',
    label: path.slice(path.lastIndexOf('/') + 1),
    path,
    startLine,
    endLine,
    side: 'after',
  });
  const steps: ChatTraceStep[] = [
    diff('a', 'src/domains.rs', 1, 129),
    diff('b', 'src/catalog.rs', 1, 251),
    diff('c', 'src/domains.rs', 1, 129),
    // Same file, other lines: its own row.
    diff('d', 'src/domains.rs', 130, 140),
    diff('e', 'src/catalog.rs', 1, 251),
    diff('f', 'src/domains.rs', 1, 129),
    // The same file sent whole is another kind of source.
    { id: 'g', source: 'context', kind: 'file', label: 'domains.rs', path: 'src/domains.rs' },
    // Agent calls stay one row each, even for the same file and lines.
    { id: 'agent:1', source: 'agent', kind: 'read', label: 'domains.rs', path: 'src/domains.rs', status: 'done' },
    { id: 'agent:2', source: 'agent', kind: 'read', label: 'domains.rs', path: 'src/domains.rs', status: 'done' },
  ];
  assert.deepEqual(
    traceRows(steps).map((r) => [r.step.id, r.count]),
    [
      ['a', 3],
      ['b', 2],
      ['d', 1],
      ['g', 1],
      ['agent:1', 1],
      ['agent:2', 1],
    ]
  );
  // The header counts what the list shows: distinct sources, not every repeat.
  assert.equal(traceCountText({ steps }), '2 tool calls, 4 sources');
  assert.deepEqual(traceRows([]), []);
});

void test('only fully identical context steps fold: distinct items on one path keep their own rows', () => {
  const definition = (index: number, detail: string): ChatTraceStep => ({
    id: `context:definition:${index}:src/foo.ts`,
    source: 'context',
    kind: 'file',
    label: 'foo.ts',
    path: 'src/foo.ts',
    detail,
  });
  const distinct = [
    definition(0, 'Defines parseFoo · 1.2k tokens'),
    definition(1, 'Defines FooOptions · 300 tokens'),
    definition(2, 'Defines renderFoo · 2k tokens'),
  ];
  assert.deepEqual(
    traceRows(distinct).map((r) => [r.step.detail, r.count]),
    [
      ['Defines parseFoo · 1.2k tokens', 1],
      ['Defines FooOptions · 300 tokens', 1],
      ['Defines renderFoo · 2k tokens', 1],
    ]
  );
  assert.equal(traceCountText({ steps: distinct }), '3 sources');
  // The same item sent three times (ids and times differ) folds into one row ×3.
  const same = [0, 1, 2].map((index) => ({ ...definition(index, 'Defines parseFoo · 1.2k tokens'), at: index * 10 }));
  assert.deepEqual(
    traceRows(same).map((r) => [r.step.id, r.count]),
    [['context:definition:0:src/foo.ts', 3]]
  );
  assert.equal(traceCountText({ steps: same }), '1 source');
});

void test('definitions of one file with the same reason and size keep their own rows by their lines', () => {
  const definition = (start: number, end: number) => ({
    kind: 'source' as const,
    path: 'src/foo.ts',
    reason: 'the source of `parse`, which the change touches',
    tokens: 300,
    lines: { start, end },
  });
  const trace = chatContextTrace({ items: [definition(10, 20), definition(40, 50)], leftOut: [], budget: 64000 }, 0);
  assert.deepEqual(
    traceRows(trace.steps).map((r) => [r.step.startLine, r.step.endLine, r.count]),
    [
      [10, 20, 1],
      [40, 50, 1],
    ]
  );
  assert.equal(traceCountText(trace), '2 sources');
  // The same definition sent twice still folds.
  const twice = chatContextTrace({ items: [definition(10, 20), definition(10, 20)], leftOut: [], budget: 64000 }, 0);
  assert.deepEqual(
    traceRows(twice.steps).map((r) => r.count),
    [2]
  );
});

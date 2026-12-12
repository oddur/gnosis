#!/usr/bin/env node
import { text } from 'node:stream/consumers';
import process from 'node:process';

const args = process.argv.slice(2);
const stdin = await text(process.stdin);
// Symbol notes (lib/symbol-notes-generate.ts): a note for each symbol, the second skipped, as `--json-schema` answers
// (the StructuredOutput call and the result's structured_output) or as plain JSON text without the flag.
if (stdin.includes('<symbol id=')) {
  const schema = args.includes('--json-schema');
  if (schema && stdin.includes('no-schema-flag')) {
    process.stderr.write("error: unknown option '--json-schema'\n");
    process.exit(1);
  }
  // A structured run that fails after a StructuredOutput call: the error result, not the call, is the answer.
  if (schema && stdin.includes('schema-error')) {
    process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'partial', name: 'StructuredOutput', input: { notes: [] } }] } }) + '\n');
    process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'Structured output failed validation' }) + '\n');
    process.exit(1);
  }
  const how = schema ? 'schema' : 'plain';
  const notes = [...stdin.matchAll(/<symbol id="(s\d+)"[^>]*change="(\w+)"/g)].map(([, id, change], index) =>
    index === 1
      ? { id, skip: true, does: null, changed: null }
      : { id, skip: false, does: `Does ${id} (${how}).`, changed: change === 'added' ? null : `Changed ${id}.` }
  );
  const emit = (event) => process.stdout.write(JSON.stringify(event) + '\n');
  if (schema) {
    emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'answer', name: 'StructuredOutput', input: { notes } }] } });
    emit({ type: 'result', is_error: false, result: '', ...(stdin.includes('tool-only') ? {} : { structured_output: { notes } }) });
  } else emit({ type: 'result', is_error: false, result: `Here are the notes:\n\`\`\`json\n${JSON.stringify({ notes })}\n\`\`\`` });
  process.exit(0);
}
const result = JSON.stringify({
  testEnvironment: { override: process.env.GNOSIS_TEST_OVERRIDE ?? null, inherited: process.env.GNOSIS_TEST_INHERITED ?? null, onlyClaude: process.env.GNOSIS_TEST_CLAUDE ?? null, onlyCodex: process.env.GNOSIS_TEST_CODEX ?? null },
  args,
  input: stdin,
  effortOverride: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? null,
  thinkingBudget: process.env.MAX_THINKING_TOKENS ?? null,
});
// The CLI's usage on its result, as the provider reads it (lib/model-usage.ts).
const usage = { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 70, output_tokens: 5 };
const format = args[args.indexOf('--output-format') + 1];
if (format === 'stream-json') {
  process.stdout.write(JSON.stringify({ type: 'result', result, is_error: false, usage }) + '\n');
} else if (format === 'json' && stdin.includes('quick-error')) {
  // A failed call: the CLI exits non-zero, and its result on stdout says why.
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Credit balance is too low', usage }));
  process.exit(1);
} else if (format === 'json') {
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result, is_error: false, usage }));
} else {
  process.stdout.write(result);
}

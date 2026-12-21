#!/usr/bin/env node
import fs from 'node:fs';
import { text } from 'node:stream/consumers';
import process from 'node:process';
import { setInterval, setTimeout } from 'node:timers';

const stdin = await text(process.stdin);
const args = process.argv.slice(2);
const output = args[args.indexOf('--output-last-message') + 1];
// Symbol notes (lib/symbol-notes-generate.ts): a note for each symbol, the second skipped, in the final message file.
// With --output-schema, the schema must be the one written beside the prompt; an older Codex rejects the flag.
if (stdin.includes('<symbol id=')) {
  const schemaAt = args.indexOf('--output-schema');
  if (schemaAt >= 0 && stdin.includes('no-schema-flag')) {
    process.stderr.write("error: unexpected argument '--output-schema' found\n");
    process.exit(2);
  }
  const schema = schemaAt >= 0 ? JSON.parse(fs.readFileSync(args[schemaAt + 1], 'utf8')) : undefined;
  const how = schema?.properties?.notes ? 'schema' : 'plain';
  const notes = [...stdin.matchAll(/<symbol id="(s\d+)"[^>]*change="(\w+)"/g)].map(([, id, change], index) =>
    index === 1
      ? { id, skip: true, does: null, changed: null }
      : { id, skip: false, does: `Does ${id} (${how}).`, changed: change === 'added' ? null : `Changed ${id}.` }
  );
  fs.writeFileSync(output, JSON.stringify({ notes }));
  process.exit(0);
}
const input = JSON.parse(stdin);
const instructionArg = args.find((arg) => arg.startsWith('model_instructions_file='));
const instructions = fs.readFileSync(JSON.parse(instructionArg.split('=').slice(1).join('=')), 'utf8');
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\n');
if (input.mode === 'fail') {
  emit({ type: 'turn.failed', error: { message: 'Your Codex session has expired. Run codex login.' } });
  process.exit(1);
}
if (input.mode === 'zero-exit-failure') {
  emit({ type: 'turn.failed', error: { message: 'Model unavailable' } });
} else if (input.mode === 'empty') {
  emit({ type: 'turn.completed' });
} else if (input.mode === 'wait') {
  emit({ type: 'item.completed', item: { id: 'wait', type: 'agent_message', text: 'started' } });
  setInterval(() => {}, 1000);
} else {
  emit({ type: 'item.completed', item: { id: 'thinking', type: 'reasoning', text: 'Considering changes' } });
  const commentary = {
    type: 'item.completed',
    item: { id: 'commentary', type: 'agent_message', text: 'Preparing the answer' },
  };
  emit(commentary);
  emit(commentary);
  const answer = JSON.stringify({
    testEnvironment: {
      override: process.env.GNOSIS_TEST_OVERRIDE ?? null,
      inherited: process.env.GNOSIS_TEST_INHERITED ?? null,
      onlyClaude: process.env.GNOSIS_TEST_CLAUDE ?? null,
      onlyCodex: process.env.GNOSIS_TEST_CODEX ?? null,
    },
    images: args.flatMap((arg, i) => (arg === '--image' ? [fs.readFileSync(args[i + 1]).toString('base64')] : [])),
    args,
    cwd: process.cwd(),
    instructions,
    input,
  });
  fs.writeFileSync(output, answer);
  // Emit the last event across chunks, without a trailing newline.
  const event = JSON.stringify({ type: 'item.completed', item: { id: 'final', type: 'agent_message', text: answer } });
  process.stdout.write(event.slice(0, 20));
  setTimeout(() => process.stdout.write(event.slice(20)), 10);
}

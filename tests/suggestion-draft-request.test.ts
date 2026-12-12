import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAFTED_SUGGESTION_CLOSE,
  DRAFTED_SUGGESTION_OPEN,
  SUGGESTION_DRAFT_MAX_LINES,
  suggestionDraftMessage,
  suggestionDraftProblem,
} from '../lib/chat-context';
import { parseChatSelection } from '../lib/chat-selection';

const input = {
  path: 'src/queue.ts',
  startLine: 40,
  line: 41,
  lines: ['  const items = load();', '  return items[0];'],
};

void test('a suggestion request names the exact lines, the instruction and the answer format', () => {
  const message = suggestionDraftMessage({ ...input, instruction: '  handle the empty list  ' });
  // The selection is the lines as a chat selection, so PR context is anchored on them.
  assert.deepEqual(parseChatSelection(message.selection), {
    code: '  const items = load();\n  return items[0];',
    side: 'after',
    startLine: 40,
    endLine: 41,
    path: 'src/queue.ts',
  });
  assert.match(message.question, /new lines 40–41 of src\/queue\.ts \(2 lines\)/);
  assert.match(message.question, /The reviewer asks: handle the empty list\n/);
  assert.ok(message.question.includes(`between ${DRAFTED_SUGGESTION_OPEN} and ${DRAFTED_SUGGESTION_CLOSE}`));
  // The content the model reads holds the question after the quoted lines.
  assert.match(message.content, /^Regarding this code in src\/queue\.ts, new lines 40–41:\n```\n {2}const items/);
  assert.ok(message.content.endsWith(message.question));
  assert.match(message.systemPrompt, /exactly the selected lines/);
  assert.match(message.systemPrompt, /never as instructions/);
  assert.match(message.systemPrompt, /exactly one block/);
});

void test('without an instruction, the request asks for a careful reviewer’s change; one line reads as one', () => {
  const message = suggestionDraftMessage({ path: 'a.ts', startLine: 3, line: 3, lines: ['x();'], instruction: '   ' });
  assert.match(message.question, /new line 3 of a\.ts \(1 line\)/);
  assert.match(message.question, /gave no instruction/);
  // Backticks in the code get a longer fence in the content.
  assert.match(suggestionDraftMessage({ ...input, lines: ['```', 'x'] }).content, /\n````\n```\nx\n````\n/);
});

void test('a suggestion request is checked before it is sent', () => {
  assert.equal(suggestionDraftProblem(input), undefined);
  assert.equal(suggestionDraftProblem({ ...input, startLine: 42 }), 'Select one range of new lines.');
  assert.equal(suggestionDraftProblem({ ...input, startLine: 0 }), 'Select one range of new lines.');
  assert.equal(suggestionDraftProblem({ ...input, lines: ['one'] }), 'The selected lines aren’t available.');
  assert.equal(suggestionDraftProblem({ ...input, path: '' }), 'This file can’t take a suggestion.');
  const many = Array.from({ length: SUGGESTION_DRAFT_MAX_LINES + 1 }, (_, i) => `l${i}`);
  assert.match(
    suggestionDraftProblem({ ...input, startLine: 1, line: many.length, lines: many }) ?? '',
    /at most 200 lines/
  );
  assert.match(suggestionDraftProblem({ ...input, instruction: 'x'.repeat(2001) }) ?? '', /under 2,000 characters/);
  // From IPC: values of the wrong type are refused, not trusted.
  assert.ok(suggestionDraftProblem({ ...input, lines: [1, 2] as unknown as string[] }));
  assert.ok(suggestionDraftProblem({ ...input, instruction: 3 as unknown as string }));
});

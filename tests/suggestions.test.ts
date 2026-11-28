import test from 'node:test';
import assert from 'node:assert/strict';
import {
  answerSuggestion,
  applySuggestions,
  chatAnswerSuggestion,
  draftedLinesCurrent,
  parseDraftedSuggestion,
  replaceSuggestion,
  selectionFitsLines,
  hasSuggestion,
  draftSuggestionTarget,
  hunkTargetLines,
  insertSuggestion,
  parseSuggestions,
  suggestionBody,
  suggestionDiff,
  suggestionFence,
  suggestionRangeProblem,
  threadSuggestionTarget,
} from '../lib/suggestions';

void test('parses each suggestion block of a comment, with its fence and lines', () => {
  const body = [
    'Two options:',
    '```suggestion',
    'return retry();',
    '```',
    'or',
    '````suggestion',
    '```ts',
    'inner();',
    '```',
    '````',
  ].join('\n');
  const blocks = parseSuggestions(body);
  assert.deepEqual(
    blocks.map((b) => ({ lines: b.lines, fence: b.fence, start: b.start, end: b.end, closed: b.closed })),
    [
      { lines: ['return retry();'], fence: '```', start: 1, end: 3, closed: true },
      { lines: ['```ts', 'inner();', '```'], fence: '````', start: 5, end: 9, closed: true },
    ]
  );
  assert.equal(hasSuggestion(body), true);
  assert.equal(hasSuggestion('```ts\nx\n```'), false);
});

void test('an empty block deletes the lines; a longer fence hides a suggestion shown as code', () => {
  assert.deepEqual(parseSuggestions('```suggestion\n```').map((b) => b.lines), [[]]);
  // A suggestion quoted inside another code block is not one.
  assert.deepEqual(parseSuggestions('````md\n```suggestion\nx\n```\n````'), []);
  // A closing fence must be at least as long as the opening one.
  assert.deepEqual(parseSuggestions('````suggestion\na\n```\nb\n````').map((b) => b.lines), [['a', '```', 'b']]);
  // Tildes, CRLF bodies, and an unclosed block running to the end.
  assert.deepEqual(parseSuggestions('~~~suggestion\r\nx\r\n~~~\r\n').map((b) => b.lines), [['x']]);
  // The info string is `suggestion` exactly, as the renderer's language-suggestion class is.
  assert.deepEqual(parseSuggestions('```Suggestion\nx\n```'), []);
  // A tilde fence's info string may hold a backtick: a suggestion quoted inside it is not one.
  assert.deepEqual(parseSuggestions('~~~md `quoted`\n```suggestion\nx\n```\n~~~'), []);
  assert.deepEqual(parseSuggestions('~~~suggestion `x`\ny\n~~~').map((b) => b.lines), [['y']]);
  assert.deepEqual(parseSuggestions('```suggestion\nx\n').map((b) => [b.lines, b.closed]), [[['x'], false]]);
  // Fences indented up to three spaces; the content loses as much indentation.
  assert.deepEqual(parseSuggestions('  ```suggestion\n    a\n  ```').map((b) => b.lines), [['  a']]);
  assert.deepEqual(parseSuggestions('    ```suggestion\n    a\n    ```'), [], 'four spaces is an indented code block');
});

void test('a suggestion body holds the original lines, inside a fence they cannot close', () => {
  assert.equal(suggestionBody(['const a = 1;', '']), '```suggestion\nconst a = 1;\n\n```');
  assert.equal(suggestionBody([]), '```suggestion\n```');
  assert.equal(suggestionFence(['```ts', 'x']), '````');
  const body = suggestionBody(['````', 'x']);
  assert.ok(body.startsWith('`````suggestion\n'));
  assert.deepEqual(parseSuggestions(body).map((b) => b.lines), [['````', 'x']], 'it reads back as the same lines');
});

void test('a suggestion goes on new lines inside the diff, in one range', () => {
  const lines = new Set(['3:RIGHT', '4:RIGHT', '3:LEFT', '6:RIGHT']);
  assert.equal(suggestionRangeProblem({ side: 'RIGHT', startLine: 3, line: 4 }, lines), undefined);
  assert.match(suggestionRangeProblem({ side: 'LEFT', line: 3 }, lines) ?? '', /new side/);
  assert.match(suggestionRangeProblem({ side: 'RIGHT', startSide: 'LEFT', startLine: 3, line: 4 }, lines) ?? '', /new side/);
  assert.match(suggestionRangeProblem({ side: 'RIGHT', startLine: 4, line: 6 }, lines) ?? '', /outside the current diff/);
  assert.match(suggestionRangeProblem({ side: 'RIGHT', line: 9 }, lines) ?? '', /outside/);
  assert.match(suggestionRangeProblem({ side: 'RIGHT', startLine: 5, line: 4 }, lines) ?? '', /one range/);
  assert.ok(suggestionRangeProblem({ side: 'RIGHT', line: 3 }, undefined));
});

void test('a thread’s hunk gives the lines it was written on, and fails closed when it cannot vouch for them', () => {
  const hunk = '@@ -10,4 +10,5 @@ function run() {\n context\n-old\n+new one\r\n+new two\n kept';
  assert.deepEqual(hunkTargetLines(hunk, 11, 13), ['new one', 'new two', 'kept']);
  assert.deepEqual(hunkTargetLines(hunk, 13, 13), ['kept']);
  // The hunk must end on the comment's line: otherwise its numbering cannot be trusted.
  assert.equal(hunkTargetLines(hunk, 11, 12), undefined);
  assert.equal(hunkTargetLines(hunk, 9, 13), undefined, 'a start before the hunk');
  assert.equal(hunkTargetLines('@@ -1,2 +1,1 @@\n keep\n-gone', 1, 1), undefined, 'the last row is a deleted line');
  assert.equal(hunkTargetLines(undefined, 1, 1), undefined);
  assert.equal(hunkTargetLines('not a hunk', 1, 1), undefined);
  assert.equal(hunkTargetLines('@@ -1 +1 @@\n+a\n@@ -5 +5 @@\n+b', 5, 5), undefined, 'two hunks');
  assert.deepEqual(hunkTargetLines('@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file', 1, 1), ['b']);
});

void test('the rendered diff keeps unchanged lines and numbers each row', () => {
  assert.deepEqual(suggestionDiff(['a', 'b', 'c'], ['a', 'B', 'c'], 10), [
    { kind: 'context', text: 'a', line: 10 },
    { kind: 'removed', text: 'b', line: 11 },
    { kind: 'added', text: 'B', line: 11 },
    { kind: 'context', text: 'c', line: 12 },
  ]);
  assert.deepEqual(suggestionDiff(['x\r'], [], 4), [{ kind: 'removed', text: 'x', line: 4 }]);
  assert.deepEqual(suggestionDiff(['x'], ['x']), [{ kind: 'context', text: 'x', line: 1 }]);
});

void test('applying keeps CRLF endings and the final newline', () => {
  const file = 'one\r\ntwo\r\nthree\r\n';
  assert.deepEqual(applySuggestions(file, [{ startLine: 2, line: 2, lines: ['TWO', 'two and a half'] }]), {
    ok: true,
    text: 'one\r\nTWO\r\ntwo and a half\r\nthree\r\n',
  });
  assert.deepEqual(applySuggestions(file, [{ startLine: 3, line: 3, lines: ['3', '4'] }]), {
    ok: true,
    text: 'one\r\ntwo\r\n3\r\n4\r\n',
  });
  // Mixed endings: each replaced line keeps the ending of the line it replaces.
  assert.deepEqual(applySuggestions('a\nb\r\nc\n', [{ startLine: 2, line: 2, lines: ['B'] }]), { ok: true, text: 'a\nB\r\nc\n' });
});

void test('applying keeps a file without a final newline without one', () => {
  const file = 'one\ntwo';
  assert.deepEqual(applySuggestions(file, [{ startLine: 2, line: 2, lines: ['2', '3'] }]), { ok: true, text: 'one\n2\n3' });
  assert.deepEqual(applySuggestions(file, [{ startLine: 2, line: 2, lines: [] }]), { ok: true, text: 'one' });
  assert.deepEqual(applySuggestions(file, [{ startLine: 1, line: 1, lines: ['ONE'] }]), { ok: true, text: 'ONE\ntwo' });
  assert.deepEqual(applySuggestions('a\r\nb', [{ startLine: 2, line: 2, lines: ['b', 'c'] }]), { ok: true, text: 'a\r\nb\r\nc' });
  assert.deepEqual(applySuggestions('a\n', [{ startLine: 1, line: 1, lines: [] }]), { ok: true, text: '' });
});

void test('several edits apply bottom-up, and overlapping ones apply none', () => {
  const file = '1\n2\n3\n4\n5\n';
  assert.deepEqual(
    applySuggestions(file, [
      { startLine: 1, line: 1, lines: ['one', 'one more'] },
      { startLine: 4, line: 5, lines: ['four-five'] },
      { startLine: 3, line: 3, lines: [] },
    ]),
    { ok: true, text: 'one\none more\n2\nfour-five\n' }
  );
  const overlap = applySuggestions(file, [
    { startLine: 2, line: 3, lines: ['x'] },
    { startLine: 3, line: 4, lines: ['y'] },
  ]);
  assert.equal(overlap.ok, false);
  assert.equal(overlap.reason, 'overlap');
  assert.deepEqual(overlap.edits, [0, 1]);
  const out = applySuggestions(file, [{ startLine: 5, line: 6, lines: ['x'] }]);
  assert.equal(!out.ok && out.reason, 'out-of-range');
  const invalid = applySuggestions(file, [{ startLine: 3, line: 2, lines: ['x'] }]);
  assert.equal(!invalid.ok && invalid.reason, 'invalid');
});

void test('an edit whose lines changed since it was written applies nothing', () => {
  const file = 'a\r\nb\r\nc\r\n';
  assert.deepEqual(applySuggestions(file, [{ startLine: 2, line: 2, lines: ['B'], expected: ['b'] }]), {
    ok: true,
    text: 'a\r\nB\r\nc\r\n',
  });
  const changed = applySuggestions(file, [
    { startLine: 1, line: 1, lines: ['A'], expected: ['a'] },
    { startLine: 2, line: 2, lines: ['B'], expected: ['was b'] },
  ]);
  assert.equal(!changed.ok && changed.reason, 'changed');
  assert.deepEqual(!changed.ok && changed.edits, [1]);
});

void test('inserting a suggestion puts the caret at the end of its last line', () => {
  const empty = insertSuggestion('', ['a', 'b']);
  assert.equal(empty.text, '```suggestion\na\nb\n```\n');
  assert.equal(empty.text.slice(0, empty.caret), '```suggestion\na\nb');
  const after = insertSuggestion('Try this:', ['x']);
  assert.equal(after.text, 'Try this:\n\n```suggestion\nx\n```\n');
  assert.equal(after.text.slice(after.caret), '\n```\n');
  const between = insertSuggestion('one\n\ntwo', ['x'], 5);
  assert.equal(between.text, 'one\n\n```suggestion\nx\n```\ntwo');
  assert.equal(between.inserted, '```suggestion\nx\n```\n');
});

void test('a thread’s target lines come from its comment’s original lines, on the new side only', () => {
  const comment = { diffHunk: '@@ -1,2 +1,3 @@\n a\n+b\n+c', originalLine: 3, originalStartLine: 2 };
  assert.deepEqual(threadSuggestionTarget({ diffSide: 'RIGHT', startDiffSide: 'RIGHT' }, comment), ['b', 'c']);
  assert.equal(threadSuggestionTarget({ diffSide: 'RIGHT', startDiffSide: 'LEFT' }, comment), undefined);
  assert.equal(threadSuggestionTarget({ diffSide: 'LEFT' }, comment), undefined);
  assert.equal(threadSuggestionTarget({ diffSide: 'RIGHT' }, { ...comment, originalLine: null }), undefined, 'an older saved discussion');
  assert.deepEqual(threadSuggestionTarget({ diffSide: 'RIGHT', startDiffSide: null }, { ...comment, originalStartLine: null }), ['c']);
});

void test('a draft’s target lines are the lines saved with it, or a one-line snippet, never a guess', () => {
  assert.deepEqual(draftSuggestionTarget({ side: 'RIGHT', line: 4, startLine: 3, targetLines: ['a', 'b'] }), ['a', 'b']);
  assert.equal(draftSuggestionTarget({ side: 'RIGHT', line: 4, startLine: 2, targetLines: ['a', 'b'] }), undefined);
  assert.equal(draftSuggestionTarget({ side: 'LEFT', line: 4, targetLines: ['a'] }), undefined);
  assert.deepEqual(draftSuggestionTarget({ side: 'RIGHT', line: 4, codeSnippet: 'x' }), ['x']);
  assert.equal(draftSuggestionTarget({ side: 'RIGHT', line: 4, codeSnippet: '' }), undefined, 'an empty snippet is not an empty line');
  assert.equal(draftSuggestionTarget({ side: 'RIGHT', line: 5, startLine: 4, codeSnippet: 'x' }), undefined);
});

void test('a drafted suggestion is the one block between the replacement tags, verbatim', () => {
  assert.deepEqual(parseDraftedSuggestion('Guards the empty list.\n<replacement>\nif (!items.length) return [];\nreturn items;\n</replacement>\n'), {
    ok: true,
    lines: ['if (!items.length) return [];', 'return items;'],
  });
  // Fences inside the block are the replacement's own text, of any length.
  assert.deepEqual(parseDraftedSuggestion('<replacement>\n```ts\nx();\n````\n</replacement>'), {
    ok: true,
    lines: ['```ts', 'x();', '````'],
  });
  // CRLF answers lose their carriage returns; indentation stays; tags may be indented.
  assert.deepEqual(parseDraftedSuggestion('Done.\r\n  <replacement>\r\n    a();\r\n\r\n  </replacement>\r\n'), {
    ok: true,
    lines: ['    a();', ''],
  });
  // An empty block deletes the lines.
  assert.deepEqual(parseDraftedSuggestion('<replacement>\n</replacement>'), { ok: true, lines: [] });
});

void test('a drafted suggestion fails closed: no block, several, or one cut off', () => {
  const reason = (answer: string) => {
    const result = parseDraftedSuggestion(answer);
    return result.ok ? 'ok' : result.reason;
  };
  assert.equal(reason('I would leave this as it is.'), 'missing');
  assert.equal(reason('```ts\nx();\n```'), 'missing', 'a fenced block is not the replacement');
  assert.equal(reason('<replacement>\na\n</replacement>\nor\n<replacement>\nb\n</replacement>'), 'several');
  assert.equal(reason('<replacement>\na\n<replacement>\nb\n</replacement>'), 'several');
  assert.equal(reason('<replacement>\na();'), 'unclosed');
  assert.equal(reason('</replacement>\na\n<replacement>'), 'unclosed');
  // A tag inside a line of code is text, not a tag.
  assert.equal(reason('<replacement>\nconst s = "<replacement>";\n</replacement>'), 'ok');
});

void test('a chat answer offers a suggestion only with exactly one closed suggestion block', () => {
  assert.deepEqual(chatAnswerSuggestion('Try:\n```suggestion\nreturn retry();\n```\nThat keeps the backoff.'), ['return retry();']);
  assert.deepEqual(chatAnswerSuggestion('````suggestion\n```js\nx\n```\n````'), ['```js', 'x', '```']);
  assert.equal(chatAnswerSuggestion('```ts\nreturn retry();\n```'), undefined);
  assert.equal(chatAnswerSuggestion('```suggestion\na\n```\n```suggestion\nb\n```'), undefined);
  assert.equal(chatAnswerSuggestion('```suggestion\na\n'), undefined, 'an unclosed block may be cut off');
});

void test('a quoted selection fits its lines only when it holds them whole', () => {
  const lines = ['  const items = load();', '  if (!items) return;', '  return items.map(f);'];
  // Leading indentation may be left out; nothing else.
  assert.equal(selectionFitsLines('const items = load();\n  if (!items) return;\n  return items.map(f);', lines), true);
  assert.equal(selectionFitsLines('const items = load();  \n  if (!items) return;\r\n  return items.map(f);', lines), true, 'trailing spaces');
  assert.equal(selectionFitsLines('const items = load();\nif (!items) return;\n  return items.map(f);', lines), false, 'only the first line may lose indentation');
  assert.equal(selectionFitsLines(lines.join('\r\n'), lines), true);
  assert.equal(selectionFitsLines('items = load();\n  if (!items) return;\n  return items.map(f);', lines), false, 'part of a line');
  assert.equal(selectionFitsLines('const items = load();\n  if (!items) return;\n  return items', lines), false, 'cut short');
  assert.equal(selectionFitsLines('load()', [lines[0]]), false);
  assert.equal(selectionFitsLines('const items = load();\n  if (!items) throw;\n  return items.map(f);', lines), false, 'changed');
  assert.equal(selectionFitsLines('const items = load();\n  if (!items) return;', lines), false, 'a line count differs');
  assert.equal(selectionFitsLines('', []), false);
  assert.equal(draftedLinesCurrent(['a', 'b\r'], ['a', 'b']), true);
  assert.equal(draftedLinesCurrent(['a', 'b'], ['a', 'c']), false);
  assert.equal(draftedLinesCurrent(['a'], undefined), false);
  assert.equal(draftedLinesCurrent(['a'], ['a', 'b']), false);
});

void test('Use as suggestion needs a finished answer to a question about new lines of the file', () => {
  const question = { role: 'user' as const, content: 'Handle empty?', selection: 'After lines 4–5 of src/a.ts:\nx\ny' };
  const answer = { role: 'assistant' as const, content: 'Yes:\n```suggestion\nx ?? []\ny\n```' };
  assert.deepEqual(answerSuggestion([question, answer], 1, 'src/a.ts'), { startLine: 4, line: 5, code: 'x\ny', lines: ['x ?? []', 'y'] });
  assert.equal(answerSuggestion([question, answer], 1, 'src/b.ts'), undefined, 'another file');
  assert.equal(answerSuggestion([{ ...question, selection: 'Before line 4 of src/a.ts:\nx' }, answer], 1, 'src/a.ts'), undefined);
  assert.equal(answerSuggestion([{ ...question, selection: 'x' }, answer], 1, 'src/a.ts'), undefined, 'no location');
  assert.equal(answerSuggestion([{ ...question, selection: undefined }, answer], 1, 'src/a.ts'), undefined);
  assert.equal(answerSuggestion([question, { ...answer, isStreaming: true }], 1, 'src/a.ts'), undefined);
  assert.equal(answerSuggestion([question, { ...answer, error: 'cut' }], 1, 'src/a.ts'), undefined);
  assert.equal(answerSuggestion([question, { ...answer, content: 'No change needed.' }], 1, 'src/a.ts'), undefined);
});

void test('a newer draft replaces the suggestion block already in the text, keeping the rest', () => {
  const text = 'Nit:\n\n```suggestion\nold();\n```\n\nThanks';
  const next = replaceSuggestion(text, ['a();', 'b();']);
  assert.equal(next.text, 'Nit:\n\n```suggestion\na();\nb();\n```\n\nThanks');
  assert.equal(next.text.slice(0, next.caret), 'Nit:\n\n```suggestion\na();\nb();');
  const first = replaceSuggestion('```suggestion\nx\n```', ['y']);
  assert.deepEqual([first.text, first.text.slice(0, first.caret)], ['```suggestion\ny\n```', '```suggestion\ny']);
  // An empty block: the caret at the start of the closing fence.
  const empty = replaceSuggestion('```suggestion\nx\n```', []);
  assert.deepEqual([empty.text, empty.text.slice(0, empty.caret)], ['```suggestion\n```', '```suggestion\n']);
  // Without a block, one is added at the end.
  assert.equal(replaceSuggestion('Hi', ['z']).text, 'Hi\n\n```suggestion\nz\n```\n');
});

/* eslint-disable @typescript-eslint/require-await -- Async test doubles. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStorage } from '../src/app-data-store';
import { createStagedEditStore } from '../src/staged-edit-store';
import {
  carryEdit,
  editCommitHeadline,
  editDiff,
  editsSummary,
  openedEdit,
  preserveFormat,
  reapplyEdit,
  readStagedEdit,
  validateStagedEditSave,
  STAGED_EDIT_LIMIT,
  type StagedEdit,
} from '../lib/staged-edits';
import { commitMessage } from '../lib/suggestion-commit';

const PR = 'https://github.com/o/r/pull/7';
const HEAD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const edit = (path: string, overrides: Partial<StagedEdit> = {}): StagedEdit => ({
  path,
  headSha: HEAD,
  base: 'one\ntwo\nthree\n',
  text: 'one\n2\nthree\n',
  savedAt: 1,
  ...overrides,
});

void test('staged edits are saved per account and PR, survive a restart, and are discarded on request', () => {
  const saved = new Map<string, string>();
  const store = createStagedEditStore(createMemoryStorage(saved));
  store.save('author', PR, edit('a.ts'));
  store.save('author', PR, edit('b.ts'));
  store.save('author', `${PR}0`, edit('c.ts'));
  assert.deepEqual(store.list('author', PR).map((e) => e.path), ['a.ts', 'b.ts']);
  assert.deepEqual(store.list('other', PR), [], 'Another account never sees them');
  // A restart: a new store over the same saved data.
  const again = createStagedEditStore(createMemoryStorage(saved));
  assert.deepEqual(again.list('author', PR).map((e) => [e.path, e.headSha, e.text]), [
    ['a.ts', HEAD, 'one\n2\nthree\n'],
    ['b.ts', HEAD, 'one\n2\nthree\n'],
  ]);
  // Saving again replaces the file's edit; saving the file's own text removes it.
  again.save('author', PR, edit('a.ts', { text: 'ONE\ntwo\nthree\n', savedAt: 2 }));
  assert.equal(again.list('author', PR).find((e) => e.path === 'a.ts')?.text, 'ONE\ntwo\nthree\n');
  again.save('author', PR, edit('b.ts', { text: 'one\ntwo\nthree\n' }));
  assert.deepEqual(again.list('author', PR).map((e) => e.path), ['a.ts']);
  again.discard('author', PR, ['a.ts']);
  assert.deepEqual(again.list('author', PR), []);
  assert.equal([...saved.keys()].filter((k) => k.includes('/pull/7') && !k.endsWith('70')).length, 0, 'An empty PR leaves no state');
  assert.deepEqual(again.list('author', `${PR}0`).map((e) => e.path), ['c.ts']);
  again.discard('author', `${PR}0`);
  assert.deepEqual(again.list('author', `${PR}0`), []);
});

void test('the store fails closed on saved edits it cannot read, and holds a bounded number of files', () => {
  const saved = new Map<string, string>();
  saved.set(
    `staged-edits:author:${PR}`,
    JSON.stringify({
      account: 'author',
      prUrl: PR,
      edits: [edit('ok.ts'), { ...edit('bad.ts'), headSha: 'nope' }, { ...edit('../x.ts') }, { ...edit('same.ts'), text: edit('same.ts').base }],
    })
  );
  saved.set(`staged-edits:other:${PR}`, JSON.stringify({ account: 'author', prUrl: PR, edits: [edit('x.ts')] }));
  const store = createStagedEditStore(createMemoryStorage(saved));
  assert.deepEqual(store.list('author', PR).map((e) => e.path), ['ok.ts']);
  assert.deepEqual(store.list('other', PR), [], 'A state under another account’s name that says otherwise is not read');
  assert.equal(readStagedEdit(null), undefined);
  const full = createStagedEditStore(createMemoryStorage());
  for (let i = 0; i < STAGED_EDIT_LIMIT; i++) full.save('author', PR, edit(`f${i}.ts`));
  assert.throws(() => full.save('author', PR, edit('one-more.ts')), /at most 20 files/);
  full.save('author', PR, edit('f0.ts', { text: 'changed again\n' }));
  assert.throws(() => full.save('', PR, edit('a.ts')), /Connect GitHub/);
});

void test('when the head moves: an unchanged file keeps its edit on the new head, a changed one keeps the text, marked', async () => {
  const unchanged = carryEdit(edit('a.ts'), NEW, 'one\ntwo\nthree\n');
  assert.equal(unchanged.headSha, NEW);
  assert.equal(unchanged.stale, undefined);
  const changed = carryEdit(edit('a.ts'), NEW, 'one\nTWO\nthree\n');
  assert.equal(changed.stale, true);
  assert.equal(changed.headSha, HEAD, 'Pinned to the head it was made on');
  assert.equal(changed.text, 'one\n2\nthree\n', 'Your text is kept');
  assert.equal(carryEdit(edit('a.ts'), NEW, undefined).stale, true, 'A file gone from the new head');
  // A stale edit whose file is back as it was moves to that head.
  assert.equal(carryEdit(changed, NEW, 'one\ntwo\nthree\n').stale, undefined);

  const store = createStagedEditStore(createMemoryStorage());
  store.save('author', PR, edit('same.ts'));
  store.save('author', PR, edit('moved.ts'));
  store.save('author', PR, edit('gone.ts'));
  store.save('author', PR, edit('offline.ts'));
  const reads: string[] = [];
  const at = { 'same.ts': 'one\ntwo\nthree\n', 'moved.ts': 'zero\none\ntwo\nthree\n' } as Record<string, string>;
  const carried = await store.carry('author', PR, NEW, async (path) => {
    reads.push(path);
    if (path === 'offline.ts') throw new Error('Network error');
    return at[path];
  });
  assert.deepEqual(carried.map((e) => [e.path, e.headSha === NEW, !!e.stale]), [
    ['same.ts', true, false],
    ['moved.ts', false, true],
    ['gone.ts', false, true],
    // A read that failed (not a file that's gone) keeps the edit as it was: it's checked again next time.
    ['offline.ts', false, false],
  ]);
  assert.deepEqual(store.list('author', PR), carried, 'Saved');
  store.discard('author', PR, ['offline.ts']);
  reads.length = 0;
  await store.carry('author', PR, NEW, async (path) => {
    reads.push(path);
    return at[path];
  });
  assert.deepEqual(reads, ['moved.ts', 'gone.ts'], 'Only edits on another head, or stale ones, are read again');
  // An edit saved again while the reads ran keeps its newer state.
  const racing = createStagedEditStore(createMemoryStorage());
  racing.save('author', PR, edit('a.ts'));
  const result = await racing.carry('author', PR, NEW, async () => {
    racing.save('author', PR, edit('a.ts', { text: 'newer\n', savedAt: 5 }));
    return 'changed\n';
  });
  assert.equal(result[0].text, 'newer\n');
  assert.equal(result[0].stale, undefined);
});

void test('re-applying a stale edit lands only where its lines still read the same', () => {
  const stale = edit('a.ts', { base: 'a\nb\nc\nd\ne\nf\ng\nh\n', text: 'a\nb\nc\nd\ne\nf\nG\nh\n' });
  assert.equal(reapplyEdit(stale, 'new\na\nb\nc\nd\ne\nf\ng\nh\n'), 'new\na\nb\nc\nd\ne\nf\nG\nh\n');
  assert.equal(reapplyEdit(stale, 'a\nb\nc\nd\ne\nf\nCHANGED\nh\n'), undefined);
});

void test('the edited text keeps the file’s line endings, final newline and byte order mark outside the edited lines', () => {
  // An editor that hands back LF for a CRLF file: only the changed line differs from the original bytes.
  assert.equal(preserveFormat('one\r\ntwo\r\nthree\r\n', 'one\nTWO\nthree\n'), 'one\r\nTWO\r\nthree\r\n');
  // Mixed endings: each kept line keeps its own; an added line takes the usual one.
  assert.equal(preserveFormat('a\r\nb\nc\r\n', 'a\nb\nnew\nc\n'), 'a\r\nb\nnew\r\nc\r\n');
  // No final newline stays none; a line added after the last line gives it an ending.
  assert.equal(preserveFormat('a\nb', 'a\nB'), 'a\nB');
  assert.equal(preserveFormat('a\nb', 'a\nb\nc'), 'a\nb\nc');
  assert.equal(preserveFormat('a\r\nb', 'a\nb\nc'), 'a\r\nb\r\nc');
  // The byte order mark stays, whether the editor kept it or not.
  assert.equal(preserveFormat('\uFEFFa\nb\n', 'a\nB\n'), '\uFEFFa\nB\n');
  assert.equal(preserveFormat('\uFEFFa\nb\n', '\uFEFFa\nB\n'), '\uFEFFa\nB\n');
  // Deleting the final newline works, in the file's own style otherwise.
  assert.equal(preserveFormat('a\r\nb\r\n', 'a\nb'), 'a\r\nb');
  assert.equal(preserveFormat('', 'new\n'), 'new\n');
  assert.equal(preserveFormat('a\n', ''), '');
});

void test('an edit’s diff is small hunks of the changed lines with context', () => {
  const base = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  const text = base.replace('line 2\n', 'line two\n').replace('line 18\n', 'line 18\nadded\n');
  const diff = editDiff(base, text, 2);
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 1);
  assert.equal(diff.hunks.length, 2);
  assert.deepEqual(diff.hunks[0], {
    oldStart: 1,
    newStart: 1,
    rows: [
      { kind: 'context', text: 'line 1', line: 1 },
      { kind: 'removed', text: 'line 2', line: 2 },
      { kind: 'added', text: 'line two', line: 2 },
      { kind: 'context', text: 'line 3', line: 3 },
      { kind: 'context', text: 'line 4', line: 4 },
    ],
  });
  assert.equal(diff.hunks[1].oldStart, 17);
  assert.deepEqual(diff.hunks[1].rows.map((r) => r.kind), ['context', 'context', 'added', 'context', 'context']);
  assert.deepEqual(editDiff('a\r\nb\r\n', 'a\r\nB\r\n').hunks[0].rows.map((r) => r.text), ['a', 'b', 'B'], 'CR is not shown');
});

void test('messages, summaries and the save request', () => {
  assert.equal(editsSummary(3), 'Edits in 3 files');
  assert.equal(editsSummary(1), 'Edit in 1 file');
  assert.equal(editCommitHeadline(['src/queue.ts']), 'Update queue.ts');
  assert.equal(editCommitHeadline(['a', 'b']), 'Update 2 files');
  assert.equal(commitMessage([], ['src/queue.ts']), 'Update queue.ts');
  assert.equal(commitMessage([{ login: 'r', databaseId: 9 }], []), 'Apply suggestion from @r\n\nCo-authored-by: r <9+r@users.noreply.github.com>');
  assert.equal(
    commitMessage([{ login: 'r', databaseId: 9 }], ['a.ts']),
    'Apply suggestions from code review\n\nCo-authored-by: r <9+r@users.noreply.github.com>'
  );
  validateStagedEditSave({ prUrl: PR, path: 'a.ts', headSha: HEAD, text: 'x' });
  assert.throws(() => validateStagedEditSave({ prUrl: PR, path: '/etc/passwd', headSha: HEAD, text: 'x' }), /can’t edit a file on this path/);
  assert.throws(() => validateStagedEditSave({ prUrl: PR, path: 'a.ts', headSha: 'abc', text: 'x' }), /head commit/);
  assert.throws(() => validateStagedEditSave({ prUrl: PR, path: 'a.ts', headSha: HEAD, text: 'a\0b' }), /NUL/);
});

void test('an edit made on another head never opens as if based on the new head', () => {
  const base = 'one\ntwo\nthree\n';
  assert.deepEqual(openedEdit(undefined, NEW, base), { headSha: NEW, base, text: base });
  assert.equal(openedEdit(edit('a.ts', { headSha: NEW, base }), NEW, base).text, 'one\n2\nthree\n', 'On this head: as it is');
  // On an older head and not marked stale (a read failed while carrying): re-applied to the new head's file.
  const newer = 'zero\none\ntwo\nthree\n';
  const old = openedEdit(edit('a.ts'), NEW, newer);
  assert.equal(old.text, 'zero\none\n2\nthree\n');
  assert.equal(old.reapplied, true);
  assert.equal(old.previous, 'one\n2\nthree\n');
  // Where it can't be re-applied, the new version opens, never your old text.
  const clash = openedEdit(edit('a.ts'), NEW, 'one\nTWO\nthree\n');
  assert.equal(clash.text, 'one\nTWO\nthree\n');
  assert.equal(clash.reapplied, false);
});

void test('byte changes the rows can’t show are named beside them', () => {
  const noNewline = editDiff('a\nb\n', 'a\nb');
  assert.deepEqual([noNewline.hunks.length, noNewline.notes], [0, ['Removes the final newline.']]);
  assert.deepEqual(editDiff('a\nb', 'a\nb\n').notes, ['Adds a final newline.']);
  assert.deepEqual(editDiff('a\r\nb\r\n', 'a\nb\n').notes, ['Changes line endings.']);
  assert.deepEqual(editDiff('\uFEFFa\n', 'a\n').notes, ['Removes the byte order mark.']);
  assert.deepEqual(editDiff('a\nb\n', 'a\nB\n').notes, [], 'A visible change needs no note');
  assert.deepEqual(editDiff('a\n', 'a\n').notes, []);
});

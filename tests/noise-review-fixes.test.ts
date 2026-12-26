import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { toggledNoise, noiseFilterOf } from '../lib/review-diff';
import { DEFAULT_SWITCHES, NO_SWITCHES, savedSwitches } from '../lib/noise-switches';
import { noteRepositorySwitches, repositorySwitchesNow, resetSessionSwitches, sessionSwitches, setSessionSwitches } from '../lib/noise-session';
import { keepDiff, keptDiff, keptNoiseRevision, onKeptNoise, resetKeptDiffs } from '../lib/diff-file-memory';
import { readingInputs, readingLoad, type ReadingListFile } from '../lib/reading-load';
import { movedKey, SET_ASIDE_FOLDER } from '../lib/set-aside-keys';
import type { MoveMark } from '../lib/moved-symbols-core';

void describe('w in a repository with its own switches', () => {
  const repository = { 'diff.hide.generated': true, 'diff.hide.comments': true };
  const appearance = { hide: savedSwitches(DEFAULT_SWITCHES) };
  void test('w decides from what the reader sees, and turns the repository’s switches off for the session', () => {
    const off = toggledNoise(appearance, repository);
    assert.equal(off.on, false);
    assert.deepEqual(off.repository, { 'diff.hide.generated': false, 'diff.hide.comments': false }, 'The repository’s switches, for the session');
    assert.equal(off.own.hide['diff.hide.generated'], false, 'The reader’s own value stays theirs');
    assert.equal(off.own.hide['diff.hide.comments'], false);
    assert.equal(noiseFilterOf(off.own, off.repository).generated, false, 'Nothing set aside after w');
    const back = toggledNoise(off.own, off.repository, off.remember);
    assert.equal(back.on, true);
    assert.deepEqual(back.repository, repository, 'The next w brings the repository’s switches back');
  });
  void test('a repository with only switches off still counts as on when the reader’s are on', () => {
    const result = toggledNoise(appearance, { 'diff.hide.whitespace': false });
    assert.equal(result.on, false);
    assert.deepEqual(result.repository, { 'diff.hide.whitespace': false });
  });
  void test('with no repository switches, w changes only the reader’s own', () => {
    const result = toggledNoise({ hide: savedSwitches(NO_SWITCHES) });
    assert.equal(result.repository, undefined);
    assert.equal(result.on, true);
  });
  void test('the session store comes before the repository’s saved switches, for this session only', () => {
    resetSessionSwitches();
    noteRepositorySwitches('Acme/App', repository);
    assert.deepEqual(repositorySwitchesNow('acme/app'), repository);
    setSessionSwitches('acme/app', { 'diff.hide.generated': false });
    assert.deepEqual(repositorySwitchesNow('Acme/App'), { 'diff.hide.generated': false });
    assert.deepEqual(sessionSwitches('ACME/APP'), { 'diff.hide.generated': false });
    resetSessionSwitches();
    assert.equal(sessionSwitches('acme/app'), undefined);
  });
});

void describe('what the reader opened', () => {
  const files: ReadingListFile[] = [{ key: 'a.ts', fileKey: 'rev:a.ts', path: 'a.ts', additions: 4, deletions: 2 }];
  const blocks = [{ oldStart: 1, oldCount: 2, newStart: 1, newCount: 2, kind: 'whitespace' as const, switches: ['whitespace' as const] }];
  const mark = { side: 'after', start: 3, end: 4, edits: { changed: [], kept: [3, 4] } } as unknown as MoveMark;
  const stores = { blocks: () => blocks, marks: () => [mark], opened: keptDiff };
  void test('Show takes a block off the PR’s Hidden list, and the count goes up', () => {
    resetKeptDiffs();
    const before = readingLoad(readingInputs(files, stores), DEFAULT_SWITCHES);
    assert.deepEqual(before.entries.map((entry) => entry.category), ['whitespace', 'moves']);
    let told = 0;
    const stop = onKeptNoise(() => told++);
    const revision = keptNoiseRevision();
    keepDiff('rev:a.ts', { noise: new Set(['1,1']) });
    stop();
    assert.equal(told, 1, 'The count is told to read again');
    assert.notEqual(keptNoiseRevision(), revision);
    const after = readingLoad(readingInputs(files, stores), DEFAULT_SWITCHES);
    assert.deepEqual(after.entries.map((entry) => entry.category), ['moves'], 'The shown block is gone');
    assert.equal(after.toRead, before.toRead + 4);
  });
  void test('moved code shown stays shown for the session, though its diff unmounts', () => {
    resetKeptDiffs();
    keepDiff('rev:a.ts', { moves: true });
    // A diff that mounts again reads what an earlier mount kept (components/useDiffFileModel.tsx `seed`).
    assert.equal(keptDiff('rev:a.ts')?.moves, true);
    keepDiff('rev:a.ts', { reveals: {} });
    assert.equal(keptDiff('rev:a.ts')?.moves, true, 'Other openings keep it');
    assert.deepEqual(readingLoad(readingInputs(files, stores), DEFAULT_SWITCHES).hidden.moves, 0, 'The count reads it too');
  });
});

void describe('a selected file that moves aside', () => {
  void test('the selection follows its key into and out of the set-aside folder', () => {
    const aside = `${SET_ASIDE_FOLDER}/package-lock.json`;
    assert.equal(movedKey('package-lock.json', ['src/a.ts', aside]), aside);
    assert.equal(movedKey(aside, ['src/a.ts', 'package-lock.json']), 'package-lock.json');
    assert.equal(movedKey('src/a.ts', ['src/a.ts', aside]), undefined, 'A key still there stays');
    assert.equal(movedKey('gone.ts', ['src/a.ts']), undefined);
  });
});

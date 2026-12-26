import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { toggledNoise, noiseFilterOf } from '../lib/review-diff';
import { DEFAULT_SWITCHES, NO_SWITCHES, savedSwitches } from '../lib/noise-switches';
import { noteRepositorySwitches, repositorySwitchesNow, resetSessionSwitches, sessionSwitches, setSessionSwitches, toggleNoise } from '../lib/noise-session';
import { keepDiff, keptDiff, keptNoiseRevision, onKeptNoise, resetKeptDiffs } from '../lib/diff-file-memory';
import { readingInputs, readingLoad, type ReadingListFile } from '../lib/reading-load';
import { movedKey, selectedEntry, SET_ASIDE_FOLDER } from '../lib/set-aside-keys';
import type { MoveMark } from '../lib/moved-symbols-core';

void describe('w in a repository with its own switches', () => {
  const repository = { 'diff.hide.generated': true, 'diff.hide.comments': true };
  const appearance = { hide: savedSwitches(DEFAULT_SWITCHES) };
  void test('w decides from what the reader sees, and turns the repository’s switches off for the session', () => {
    const off = toggledNoise(appearance, { saved: repository });
    assert.equal(off.on, false);
    assert.deepEqual(off.session, { 'diff.hide.generated': false, 'diff.hide.comments': false }, 'The repository’s switches, for the session');
    assert.deepEqual(off.rememberOwn, DEFAULT_SWITCHES, 'Only the reader’s own switches are remembered');
    assert.deepEqual(off.rememberRepository, repository);
    assert.equal(off.own.hide['diff.hide.comments'], false);
    assert.equal(noiseFilterOf(off.own, off.session ?? undefined).generated, false, 'Nothing set aside after w');
    const back = toggledNoise(off.own, { saved: repository, session: off.session ?? undefined, remembered: off.rememberRepository }, off.rememberOwn);
    assert.equal(back.on, true);
    assert.deepEqual(back.session, repository, 'The next w brings the repository’s switches back');
    assert.equal(back.own.hide['diff.hide.comments'], false, 'The reader’s own comments switch stays theirs');
  });
  void test('with no repository switches, w changes only the reader’s own', () => {
    const result = toggledNoise({ hide: savedSwitches(NO_SWITCHES) });
    assert.equal(result.session, undefined);
    assert.equal(result.on, true);
  });
  void test('w in repo A, which hides comments, then in repo B, which sets nothing, leaves the reader’s comments switch as it was', () => {
    resetSessionSwitches();
    noteRepositorySwitches('acme/a', { 'diff.hide.comments': true });
    noteRepositorySwitches('acme/b', undefined);
    let own: { hide: Record<string, boolean> } = { hide: savedSwitches(DEFAULT_SWITCHES) };
    const inA = toggleNoise(own, 'acme/a');
    assert.equal(inA.on, false);
    own = inA.own;
    assert.deepEqual(sessionSwitches('acme/a'), { 'diff.hide.comments': false });
    const inB = toggleNoise(own, 'acme/b');
    assert.equal(inB.on, true);
    assert.equal(inB.own.hide['diff.hide.comments'], false, 'Repo A’s comments switch never becomes the reader’s own');
    assert.equal(noiseFilterOf(inB.own).comments, false);
    assert.equal(sessionSwitches('acme/b'), undefined, 'Repo B has no switches of its own');
    // Back in repo A, w brings its own switches back.
    const backInA = toggleNoise(inB.own, 'acme/a');
    assert.equal(backInA.on, false, 'Noise is on for the reader, so w turns everything off here');
    const again = toggleNoise(backInA.own, 'acme/a');
    assert.deepEqual(sessionSwitches('acme/a'), { 'diff.hide.comments': true }, 'Repo A’s switches come back');
    assert.equal(again.own.hide['diff.hide.comments'], false);
  });
  void test('the session store comes before the repository’s saved switches, for this session only', () => {
    resetSessionSwitches();
    noteRepositorySwitches('Acme/App', repository);
    assert.deepEqual(repositorySwitchesNow('acme/app'), repository);
    setSessionSwitches('acme/app', { 'diff.hide.generated': false });
    assert.deepEqual(repositorySwitchesNow('Acme/App'), { 'diff.hide.generated': false });
    setSessionSwitches('acme/app', null);
    assert.deepEqual(repositorySwitchesNow('acme/app'), repository, 'Dropped: the saved switches apply again');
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
  void test('a selected lockfile stays selected when it moves aside and back, not the first file', () => {
    const before = [{ key: 'package-lock.json' }, { key: 'src/a.ts' }, { key: 'src/b.ts' }];
    const after = [{ key: 'src/a.ts' }, { key: 'src/b.ts' }, { key: `${SET_ASIDE_FOLDER}/package-lock.json` }];
    assert.deepEqual(selectedEntry(before, before, 'package-lock.json').entry, { key: 'package-lock.json' });
    const moved = selectedEntry(after, after, 'package-lock.json');
    assert.deepEqual(moved, { key: `${SET_ASIDE_FOLDER}/package-lock.json`, entry: { key: `${SET_ASIDE_FOLDER}/package-lock.json` } });
    assert.deepEqual(selectedEntry(before, before, `${SET_ASIDE_FOLDER}/package-lock.json`).entry, { key: 'package-lock.json' }, 'And back');
    assert.deepEqual(selectedEntry(after.slice(0, 2), after, 'src/a.ts').entry, { key: 'src/a.ts' });
    assert.deepEqual(selectedEntry([{ key: 'src/b.ts' }], after, 'src/a.ts').entry, { key: 'src/b.ts' }, 'A hidden file falls to the next visible one');
  });
});

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readingLoad, readingSentence } from '../lib/reading-load';
import { setAsideSummary, SET_ASIDE_FOLDER } from '../lib/set-aside-keys';
import { DEFAULT_SWITCHES, NO_SWITCHES } from '../lib/noise-switches';
import type { NoiseBlock } from '../lib/semantic-noise';

const block = (oldStart: number, oldCount: number, newStart: number, newCount: number, kind: NoiseBlock['kind'], switches?: NoiseBlock['switches']): NoiseBlock => ({
  oldStart,
  oldCount,
  newStart,
  newCount,
  kind,
  ...(switches ? { switches } : {}),
});

void describe('lines to read', () => {
  const files = [
    {
      key: 'a.ts',
      path: 'a.ts',
      additions: 10,
      deletions: 6,
      blocks: [block(1, 2, 1, 3, 'whitespace', ['line-breaks']), block(10, 1, 11, 1, 'comments', ['comments']), block(20, 3, 21, 7, 'code')],
    },
    { key: 'b.ts', path: 'b.ts', additions: 5, deletions: 0, moved: new Set(['a1', 'a2', 'a3']) },
    { key: 'package-lock.json', path: 'package-lock.json', additions: 300, deletions: 200, setAside: 'Known lockfile: package-lock.json' },
    { key: 'yarn.lock', path: 'yarn.lock', additions: 20, deletions: 0, setAside: 'Known lockfile: yarn.lock', keptOpen: ['Adds a package: x'] },
    { key: 'c.ts', path: 'c.ts', additions: 4, deletions: 4 },
  ];
  void test('nothing hidden: every changed line is read', () => {
    const load = readingLoad(files, NO_SWITCHES);
    assert.equal(load.changed, 16 + 5 + 500 + 20 + 8);
    assert.equal(load.toRead, load.changed);
    assert.deepEqual(load.entries, []);
    assert.equal(load.compared, 1);
    assert.equal(load.kept.length, 1, 'A file kept open is listed whatever the switches');
  });
  void test('the defaults hide line breaks and dim moves; lockfiles stay until the reader sets them aside', () => {
    const load = readingLoad(files, DEFAULT_SWITCHES);
    assert.equal(load.hidden['line-breaks'], 5);
    assert.equal(load.hidden.moves, 3);
    assert.equal(load.hidden.comments, 0, 'Comments show by default');
    assert.equal(load.hidden.generated, 0);
    assert.equal(load.toRead, load.changed - 8);
  });
  void test('every switch on: set-aside files leave the count, a kept-open lockfile stays', () => {
    const all = { ...NO_SWITCHES, whitespace: true, 'line-breaks': true, quotes: true, commas: true, semicolons: true, comments: true, imports: true, moves: true, generated: true };
    const load = readingLoad(files, all);
    assert.equal(load.hidden.generated, 500);
    assert.equal(load.hidden.comments, 2);
    assert.equal(load.toRead, load.changed - 5 - 2 - 3 - 500);
    assert.deepEqual(
      load.entries.map((entry) => [entry.path, entry.category, entry.lines]),
      [
        ['a.ts', 'line-breaks', 5],
        ['a.ts', 'comments', 2],
        ['b.ts', 'moves', 3],
        ['package-lock.json', 'generated', 500],
      ]
    );
    assert.equal(load.entries[0].line, 1);
    assert.equal(load.entries[0].block, '1,1');
  });
  void test('a block the reader opened is read again', () => {
    const load = readingLoad([{ ...files[0], shown: new Set(['1,1']) }], DEFAULT_SWITCHES);
    assert.equal(load.hidden['line-breaks'], 0);
    assert.equal(load.toRead, 16);
  });
  void test('a moved line inside a hidden block counts once', () => {
    const load = readingLoad([{ ...files[0], moved: new Set(['a1', 'a2']) }], DEFAULT_SWITCHES);
    assert.equal(load.hidden.moves, 0);
    assert.equal(load.toRead, 16 - 5);
  });
  void test('the sentence', () => {
    assert.equal(readingSentence({ toRead: 412, changed: 1280 }), 'You read 412 of 1,280 changed lines.');
    assert.equal(readingSentence({ toRead: 1, changed: 1 }), 'You read 1 of 1 changed line.');
  });
});

void describe('dependency bumps and the set-aside folder', () => {
  void test('a lockfile’s folded blocks are one entry under its summary; a block it keeps is read', () => {
    const lock = {
      key: 'package-lock.json',
      path: 'package-lock.json',
      additions: 9,
      deletions: 6,
      dependencyLine: 'react 18.2.0 → 18.3.1',
      blocks: [block(5, 3, 5, 3, 'dependency', ['dependencies']), block(20, 3, 20, 3, 'dependency', ['dependencies']), block(40, 0, 40, 3, 'code')],
    };
    const load = readingLoad([lock], DEFAULT_SWITCHES);
    assert.equal(load.hidden.dependencies, 12);
    assert.equal(load.toRead, 3, 'The kept block (a security change) is read');
    assert.equal(load.entries.length, 1, 'One entry for the lockfile');
    assert.equal(load.entries[0].category, 'dependencies');
    assert.match(load.entries[0].label, /react 18\.2\.0 → 18\.3\.1/, 'It carries the summary');
    assert.deepEqual(load.entries[0].blocks, ['5,5', '20,20']);
    assert.equal(readingLoad([lock], { ...DEFAULT_SWITCHES, dependencies: false }).toRead, 15, 'Off: every line is read');
  });
  void test('the folder says what it holds', () => {
    const inside = (path: string) => `${SET_ASIDE_FOLDER}/${path}`;
    assert.equal(setAsideSummary([inside('package-lock.json'), inside('web/yarn.lock'), inside('src/gen/api.pb.go'), 'src/a.ts']), '1 generated · 2 lockfiles');
    assert.equal(setAsideSummary([inside('Cargo.lock')]), '1 lockfile');
    assert.equal(setAsideSummary(['src/a.ts']), '');
  });
});

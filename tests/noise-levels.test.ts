import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  DEFAULT_SWITCHES,
  NOISE_SWITCHES,
  NO_SWITCHES,
  legacySwitches,
  noiseSwitchesOf,
  ownSwitchesAfter,
  savedSwitches,
  type NoiseSwitches,
} from '../lib/noise-switches';
import {
  LEVEL_SWITCHES,
  NOISE_LEVELS,
  levelOf,
  levelOfSwitch,
  levelPosition,
  levelSwitches,
  repositoryLevel,
  repositoryLevelSwitches,
  steppedLevel,
} from '../lib/noise-levels';
import { toggledNoise } from '../lib/review-diff';

const on = (switches: NoiseSwitches) => NOISE_SWITCHES.filter((info) => switches[info.id]).map((info) => info.id);

void describe('noise levels', () => {
  void test('five levels, None to Max', () => {
    assert.deepEqual(
      NOISE_LEVELS.map((level) => level.id),
      ['none', 'light', 'standard', 'more', 'max']
    );
    for (const level of NOISE_LEVELS)
      assert.ok(level.label && level.description && !level.description.includes('\n'), level.id);
  });
  void test('Standard is the defaults, so a reader who never chose sees no change', () => {
    assert.deepEqual(LEVEL_SWITCHES.standard, DEFAULT_SWITCHES);
    assert.equal(levelOf(DEFAULT_SWITCHES), 'standard');
    assert.equal(levelOf(noiseSwitchesOf(undefined)), 'standard');
  });
  void test('None hides nothing and Max turns every switch on', () => {
    assert.deepEqual(LEVEL_SWITCHES.none, NO_SWITCHES);
    assert.ok(NOISE_SWITCHES.every((info) => LEVEL_SWITCHES.max[info.id]));
  });
  void test('Light is spaces and line breaks only', () => {
    assert.deepEqual(on(LEVEL_SWITCHES.light), ['whitespace', 'line-breaks', 'moves']);
  });
  void test('the levels are monotonic: each holds the one before it, and adds to it', () => {
    for (let i = 1; i < NOISE_LEVELS.length; i++) {
      const before = LEVEL_SWITCHES[NOISE_LEVELS[i - 1].id],
        after = LEVEL_SWITCHES[NOISE_LEVELS[i].id];
      for (const info of NOISE_SWITCHES)
        if (before[info.id]) assert.ok(after[info.id], `${NOISE_LEVELS[i].id} keeps ${info.id}`);
      assert.ok(on(after).length > on(before).length, `${NOISE_LEVELS[i].id} adds a switch`);
    }
  });
  void test('every switch has a lowest level that turns it on', () => {
    for (const info of NOISE_SWITCHES) {
      const level = levelOfSwitch(info.id);
      const index = NOISE_LEVELS.findIndex((l) => l.id === level);
      assert.ok(LEVEL_SWITCHES[level][info.id], `${info.id} on at ${level}`);
      if (index > 0)
        assert.equal(LEVEL_SWITCHES[NOISE_LEVELS[index - 1].id][info.id], false, `${info.id} off below ${level}`);
    }
    assert.equal(levelOfSwitch('renames'), 'max');
    assert.equal(levelOfSwitch('import-order'), 'max');
    assert.equal(levelOfSwitch('comments'), 'more');
    assert.equal(levelOfSwitch('generated'), 'more');
  });
  void test('level to switches and back', () => {
    for (const level of NOISE_LEVELS) {
      assert.equal(levelOf(levelSwitches(level.id)), level.id);
      assert.equal(
        levelOf(noiseSwitchesOf({ hide: savedSwitches(levelSwitches(level.id)) })),
        level.id,
        `${level.id} read back from saved keys`
      );
    }
  });
  void test('moved code does not change the level: it only dims', () => {
    assert.equal(levelOf({ ...LEVEL_SWITCHES.standard, moves: false }), 'standard');
    assert.equal(levelOf({ ...NO_SWITCHES, moves: true }), 'none');
  });
  void test('one switch off a level is Custom, with its thumb past the level it holds', () => {
    const custom = { ...LEVEL_SWITCHES.standard, comments: true };
    assert.equal(levelOf(custom), 'custom');
    assert.equal(levelPosition(custom), 2.5);
    assert.equal(steppedLevel(levelPosition(custom), 1), 'more');
    assert.equal(steppedLevel(levelPosition(custom), -1), 'standard');
    const fewer = { ...LEVEL_SWITCHES.standard, dependencies: false };
    assert.equal(levelOf(fewer), 'custom');
    assert.equal(levelPosition(fewer), 1.5);
    assert.equal(levelPosition({ ...NO_SWITCHES, renames: true }), 0.5);
  });
  void test('the arrows step between levels and stop at the ends', () => {
    assert.equal(steppedLevel(2, 1), 'more');
    assert.equal(steppedLevel(2, -1), 'light');
    assert.equal(steppedLevel(4, 1), 'max');
    assert.equal(steppedLevel(0, -1), 'none');
  });

  void test('migration: saved switches that equal a level show it; others show Custom, unchanged', () => {
    // The older toggles, never saved as switches.
    // Whitespace alone kept sorted imports and dependency bumps on: no level, so Custom.
    assert.equal(levelOf(legacySwitches({ hideWhitespace: true, hideFormatting: false })), 'custom');
    assert.equal(levelOf(legacySwitches({})), 'standard');
    assert.equal(levelOf(legacySwitches({ hideComments: true })), 'custom');
    // Switches saved one by one, before levels existed.
    const saved = { 'diff.hide.comments': true, 'diff.hide.imports': true, 'diff.hide.generated': true };
    assert.equal(levelOf(noiseSwitchesOf({ hide: saved })), 'more');
    const custom = { 'diff.hide.renames': true };
    const read = noiseSwitchesOf({ hide: custom });
    assert.equal(levelOf(read), 'custom');
    // Reading the level changes nothing: the switches are what they were.
    assert.deepEqual(read, { ...DEFAULT_SWITCHES, renames: true });
  });

  void test('a repository’s level comes before the reader’s', () => {
    const own = { hide: savedSwitches(LEVEL_SWITCHES.light) };
    const repository = repositoryLevelSwitches('max');
    assert.equal(levelOf(noiseSwitchesOf(own, repository)), 'max');
    assert.equal(levelOf(noiseSwitchesOf(own)), 'light');
    // A repository that sets a few switches makes the reader's level Custom there, not the reader's own.
    assert.equal(levelOf(noiseSwitchesOf(own, { 'diff.hide.comments': true })), 'custom');
    // The slider sets the reader's own: the switches the repository sets keep the reader's value.
    assert.equal(levelOf(noiseSwitchesOf({ hide: ownSwitchesAfter(LEVEL_SWITCHES.more, own, repository) })), 'light');
    assert.equal(levelOf(noiseSwitchesOf({ hide: ownSwitchesAfter(LEVEL_SWITCHES.more, own) })), 'more');
    assert.equal(
      levelOf(noiseSwitchesOf({ hide: ownSwitchesAfter(LEVEL_SWITCHES.more, own, { 'diff.hide.comments': false }) })),
      'custom'
    );
  });
  void test('a repository’s level as Settings › Repositories reads it', () => {
    assert.equal(repositoryLevel(undefined), undefined);
    assert.equal(repositoryLevel({}), undefined);
    for (const level of NOISE_LEVELS) assert.equal(repositoryLevel(repositoryLevelSwitches(level.id)), level.id);
    assert.equal(repositoryLevel({ 'diff.hide.comments': true }), 'custom');
    assert.equal(repositoryLevel({ ...repositoryLevelSwitches('standard'), 'diff.hide.renames': true }), 'custom');
    const { ['diff.hide.moved']: _moved, ...withoutMoves } = repositoryLevelSwitches('more');
    assert.equal(repositoryLevel(withoutMoves), 'more');
  });

  void test('`w` reads as None, and the next `w` brings the level back', () => {
    for (const level of NOISE_LEVELS.filter((l) => l.id !== 'none')) {
      const appearance = { hide: savedSwitches(levelSwitches(level.id)) };
      const off = toggledNoise(appearance, {}, undefined);
      assert.equal(off.on, false);
      assert.equal(levelOf(noiseSwitchesOf(off.own)), 'none', `${level.id}: w shows everything`);
      const back = toggledNoise(off.own, {}, off.rememberOwn);
      assert.equal(levelOf(noiseSwitchesOf(back.own)), level.id, `${level.id}: w brings it back`);
    }
  });
  void test('`w` with a repository level: None for the session, then the repository’s level again', () => {
    const appearance = { hide: savedSwitches(LEVEL_SWITCHES.light) };
    const saved = repositoryLevelSwitches('max');
    const off = toggledNoise(appearance, { saved }, undefined);
    assert.ok(off.session);
    assert.equal(levelOf(noiseSwitchesOf(off.own, off.session ?? undefined)), 'none');
    const back = toggledNoise(
      off.own,
      { saved, session: off.session ?? undefined, remembered: off.rememberRepository },
      off.rememberOwn
    );
    assert.equal(levelOf(noiseSwitchesOf(back.own, back.session === null ? saved : (back.session ?? saved))), 'max');
  });
});

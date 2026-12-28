import {
  NOISE_SWITCHES,
  NO_SWITCHES,
  type NoiseSwitch,
  type NoiseSwitches,
  type SavedNoiseSwitches,
} from './noise-switches';

/**
 * Noise levels: five presets of the noise switches (lib/noise-switches.ts), from None to Max, so a reader sets them in
 * one move. Each level holds the one before it and adds the switches whose folds are a little more likely to hide
 * something a reviewer wants:
 *
 * - Light: spaces, indentation and line breaks, the layout that can never change what a program does (the classifier
 *   proves the tokens and tree are the same).
 * - Standard: the defaults. Quote style, trailing commas, semicolons, sorted imports where order never matters, and
 *   lockfile lines a summary covers: all still proven to keep the program, but each folds text a reader may have an
 *   opinion on.
 * - More: comment-only changes, added imports, and lockfiles and generated files set aside. The program stays the
 *   same, but these are things a reviewer often reads on purpose: a comment can be wrong, an import can pull in more
 *   than it seems, and a set-aside file is out of sight.
 * - Max: import order in JS, TS and Python (a module can run code when it is imported) and renamed names (matched by
 *   text), the two folds that can hide a real change.
 *
 * Moved code only dims, so it hides nothing: None turns it off, every other level on, and a set of switches matches a
 * level whatever it is (so `w`, which keeps it, reads as None). Syntax tokens are not a noise switch at all.
 *
 * The switches stay the saved state: a level is read from them, so a reader's saved switches show as the level they
 * equal, or as Custom, and nothing they hide changes until they move the slider.
 */
export type NoiseLevel = 'none' | 'light' | 'standard' | 'more' | 'max';
export type NoiseLevelOrCustom = NoiseLevel | 'custom';

export interface NoiseLevelInfo {
  id: NoiseLevel;
  label: string;
  /** One plain line for the current level. */
  description: string;
  /** The switches this level turns on beyond the one before it. */
  adds: readonly NoiseSwitch[];
}

export const NOISE_LEVELS: readonly NoiseLevelInfo[] = [
  { id: 'none', label: 'None', description: 'Every change shows.', adds: [] },
  {
    id: 'light',
    label: 'Light',
    description: 'Hides spaces, indentation and line breaks: layout that never changes the code.',
    adds: ['whitespace', 'line-breaks', 'moves'],
  },
  {
    id: 'standard',
    label: 'Standard',
    description:
      'Also hides quote style, trailing commas, semicolons, sorted imports and dependency bumps. The default.',
    adds: ['quotes', 'commas', 'semicolons', 'reorder', 'dependencies'],
  },
  {
    id: 'more',
    label: 'More',
    description: 'Also hides comment-only changes and added imports, and sets lockfiles and generated files aside.',
    adds: ['comments', 'imports', 'generated'],
  },
  {
    id: 'max',
    label: 'Max',
    description: 'Also hides import order in JS, TS and Python, and renamed names. These folds can hide a real change.',
    adds: ['import-order', 'renames'],
  },
];
export const CUSTOM_LEVEL = { id: 'custom' as const, label: 'Custom', description: 'Your own choice of switches.' };

/** The switches each level turns on. */
export const LEVEL_SWITCHES: Readonly<Record<NoiseLevel, NoiseSwitches>> = (() => {
  const result = {} as Record<NoiseLevel, NoiseSwitches>;
  let on: NoiseSwitches = NO_SWITCHES;
  for (const level of NOISE_LEVELS) {
    on = { ...on, ...Object.fromEntries(level.adds.map((id) => [id, true])) };
    result[level.id] = on;
  }
  return result;
})();

export const levelSwitches = (level: NoiseLevel): NoiseSwitches => LEVEL_SWITCHES[level];
export const levelIndex = (level: NoiseLevel) => NOISE_LEVELS.findIndex((info) => info.id === level);
export const levelInfo = (level: NoiseLevelOrCustom) =>
  level === 'custom' ? CUSTOM_LEVEL : NOISE_LEVELS[levelIndex(level)];
/** The lowest level that turns a switch on. */
export const levelOfSwitch = (id: NoiseSwitch): NoiseLevel =>
  NOISE_LEVELS.find((info) => info.adds.includes(id))?.id ?? 'max';

/** The switches a level is told by: every one but Moved code, which only dims. */
const HIDING = NOISE_SWITCHES.map((info) => info.id).filter((id) => id !== 'moves');
const contains = (outer: NoiseSwitches, inner: NoiseSwitches) => HIDING.every((id) => !inner[id] || outer[id]);

/** The level a set of switches equals, or Custom. Moved code does not count. */
export function levelOf(switches: NoiseSwitches): NoiseLevelOrCustom {
  return (
    NOISE_LEVELS.find((info) => HIDING.every((id) => LEVEL_SWITCHES[info.id][id] === switches[id]))?.id ?? 'custom'
  );
}

/**
 * Where the slider's thumb sits: a level's index, or for Custom half a step past the highest level it holds in full
 * ("Standard, and some"). The arrows go from there: up to the next level, down to the one it holds.
 */
export function levelPosition(switches: NoiseSwitches): number {
  const level = levelOf(switches);
  if (level !== 'custom') return levelIndex(level);
  let held = 0;
  NOISE_LEVELS.forEach((info, i) => {
    if (contains(switches, LEVEL_SWITCHES[info.id])) held = i;
  });
  return Math.min(held + 0.5, NOISE_LEVELS.length - 1);
}

/** The level one step up or down from a position; Custom's half step goes to the level on that side. */
export function steppedLevel(position: number, step: 1 | -1): NoiseLevel {
  const index = step > 0 ? Math.floor(position) + 1 : Math.ceil(position) - 1;
  return NOISE_LEVELS[Math.max(0, Math.min(NOISE_LEVELS.length - 1, index))].id;
}

/**
 * A repository's level in Settings › Repositories: undefined when it sets no switch (the reader's own apply), the level
 * when it sets every switch to one, else Custom. Moved code may be set or not.
 */
export function repositoryLevel(saved: SavedNoiseSwitches | undefined): NoiseLevelOrCustom | undefined {
  const set = NOISE_SWITCHES.filter((info) => typeof saved?.[info.key] === 'boolean');
  if (!set.length) return undefined;
  if (NOISE_SWITCHES.some((info) => info.id !== 'moves' && typeof saved?.[info.key] !== 'boolean')) return 'custom';
  const switches = Object.fromEntries(
    NOISE_SWITCHES.map((info) => [info.id, saved?.[info.key] === true])
  ) as unknown as NoiseSwitches;
  return levelOf(switches);
}

/** A level's switches as a repository saves them: every key set. */
export const repositoryLevelSwitches = (level: NoiseLevel): Record<string, boolean> =>
  Object.fromEntries(NOISE_SWITCHES.map((info) => [info.key, LEVEL_SWITCHES[level][info.id]]));

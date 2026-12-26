import { contentHasDiffMarkers, parseDiffLines } from './diff-lines';
import type { DiffHunk, FileMetadata } from './types';
import { noiseFilterOn } from './semantic-noise';
import { DEFAULT_SWITCHES, NOISE_SWITCHES, NO_SWITCHES, noiseSwitchesOf, ownSwitchesAfter, savedSwitches, type LegacyQuietToggles, type NoiseSwitches, type SavedNoiseSwitches } from './noise-switches';

export interface DiffAppearance {
  contextLines?: number;
  indicators: 'bars' | 'classic' | 'none';
  inline: 'word-alt' | 'word-line' | 'word' | 'char' | 'none';
  backgrounds: boolean;
  wrap: boolean;
  lineNumbers: boolean;
  /**
   * The noise switches (lib/noise-switches.ts), by setting key (`diff.hide.whitespace`…). A key not saved takes its
   * value from the older toggles below, then the default.
   */
  hide?: SavedNoiseSwitches;
  /** Before the switches: kept only so a reader's older choice carries over (lib/noise-switches.ts `legacySwitches`). */
  hideWhitespace?: boolean;
  hideFormatting?: boolean;
  hideComments?: boolean;
  hideImports?: boolean;
  /**
   * Marks the lines changed since the reader viewed the file in an earlier revision (lib/since-viewed.ts). Undefined
   * is on.
   */
  sinceViewed?: boolean;
}
export const DEFAULT_DIFF_APPEARANCE: DiffAppearance = {
  contextLines: 3,
  indicators: 'classic',
  inline: 'word-alt',
  backgrounds: true,
  wrap: false,
  lineNumbers: true,
  sinceViewed: true,
};

/**
 * What a diff hides as noise (lib/noise-switches.ts): each switch from the repository's setting, else the reader's,
 * else the older toggles, else the default. Spaces, line breaks and formatting are hidden by default: the classifier
 * proves them exact per grammar (lib/semantic-noise.ts, scripts/noise-audit.ts). Comments and imports show by default.
 * Moved code is dimmed; lockfiles and generated files stay where they are until the reader sets them aside.
 */
export function noiseFilterOf(appearance?: QuietToggles, repository?: SavedNoiseSwitches): NoiseSwitches {
  return noiseSwitchesOf(appearance, repository);
}

/** Appearance that hides nothing, for exports and excerpts: moved code still dims, as it always did. */
export const SHOW_EVERY_CHANGE: SavedNoiseSwitches = savedSwitches({ ...NO_SWITCHES, moves: true });

export function diffContextLines(appearance?: DiffAppearance): number {
  const count = appearance?.contextLines;
  return typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= 50 ? count : 3;
}

/** Saved reviews contain selected/expanded hunks, not complete files. Recount
 * their actual lines, preserving source coordinates and authoritative status. */
export function prepareReviewHunk(hunk: DiffHunk, status?: FileMetadata['status']) {
  const match = hunk.hunkHeader.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
  if (!match || !hunk.content) return null;
  const added = status === 'added' || (!status && match[1] === '0' && match[2] === '0');
  const deleted = status === 'deleted' || (!status && match[3] === '0' && match[4] === '0');
  const content = hunk.content
    .split('\n')
    .filter((l) => !l.startsWith('\\ No newline at end of file'))
    .join('\n');
  const normalized = contentHasDiffMarkers(content)
    ? content
    : content
        .replace(/\n$/, '')
        .split('\n')
        .map((line) => (added ? '+' : deleted ? '-' : ' ') + line)
        .join('\n');
  const lines = parseDiffLines(hunk.hunkHeader, normalized).map((line) => {
    if (added && line.type !== 'remove') return { ...line, type: 'add' as const, baseLineNumber: null };
    if (deleted && line.type !== 'add')
      return {
        ...line,
        type: 'remove' as const,
        side: 'LEFT' as const,
        lineNumber: line.baseLineNumber ?? line.lineNumber,
        headLineNumber: null,
      };
    return line;
  });
  if (
    !lines.length ||
    (added && lines.some((l) => l.type === 'remove')) ||
    (deleted && lines.some((l) => l.type === 'add'))
  )
    return null;
  const oldCount = lines.filter((l) => l.type !== 'add').length;
  const newCount = lines.filter((l) => l.type !== 'remove').length;
  const header = `@@ -${added ? 0 : match[1]},${oldCount} +${deleted ? 0 : match[3]},${newCount} @@`;
  const patch = `diff --git a/source b/source\n${added ? 'new file mode 100644\n' : deleted ? 'deleted file mode 100644\n' : ''}--- ${added ? '/dev/null' : 'a/source'}\n+++ ${deleted ? '/dev/null' : 'b/source'}\n${header}\n${lines.map((l) => (l.type === 'add' ? '+' : l.type === 'remove' ? '-' : ' ') + l.text).join('\n')}\n`;
  return { patch, lines, singleSide: added || deleted };
}

/**
 * A topic's file status: the known one, else, when every saved hunk adds (or deletes) the whole file, an added (or
 * deleted) file, shown as Changes shows one: unified, and whole.
 */
export function reviewFileStatus(knownStatus: FileMetadata['status'] | undefined, hunks: readonly DiffHunk[]): FileMetadata['status'] | undefined {
  if (knownStatus || !hunks.length) return knownStatus;
  const prepared = hunks.map((hunk) => prepareReviewHunk(hunk));
  if (!prepared.every((p) => p?.singleSide)) return undefined;
  return prepared.every((p) => p?.lines.every((line) => line.type === 'add')) ? 'added' : 'deleted';
}

/** Height of one Pierre code row, from --leading-code (1.25rem). */
export const CODE_LINE_HEIGHT = 20;
/** A hunk longer than this renders as several diffs, so off-screen slices can skip style and layout (lib/diff-gaps.ts). */
export const HUNK_SLICE_LIMIT = 300;
export const HUNK_SLICE_SIZE = 200;

export type QuietToggles = LegacyQuietToggles & { hide?: SavedNoiseSwitches };
/**
 * The switches after `w` (lib/quiet-changes.ts): all that hide lines off when any is on; else the reader's last
 * choice, or the defaults. Moved code keeps its setting: it only dims.
 */
export function toggledQuietChanges(appearance: QuietToggles, last?: NoiseSwitches): QuietToggles {
  const filter = noiseFilterOf(appearance);
  if (noiseFilterOn(filter)) return { hide: savedSwitches({ ...NO_SWITCHES, moves: filter.moves }) };
  return { hide: savedSwitches(last ?? { ...DEFAULT_SWITCHES, moves: filter.moves }) };
}

/** What `w` does: the reader's own switches to save, a repository's switches for the session, and whether noise hides. */
export interface NoiseToggle {
  own: { hide: Record<string, boolean> };
  /** The repository's own switches for the session, when it sets any (lib/noise-session.ts). */
  repository?: SavedNoiseSwitches;
  /** Noise hides after the toggle. */
  on: boolean;
  /** The switches as they were, when this toggle hid nothing: the next `w` brings them back. */
  remember?: NoiseSwitches;
}
/**
 * `w` with what the reader sees: their own switches and the repository's (`repository`, this session's or saved). All
 * that hide lines go off when any is on, else back to `last` or the defaults; moved code keeps its setting. A switch the
 * repository sets changes for the session only, never in its saved settings, nor in the reader's own.
 */
export function toggledNoise(appearance: QuietToggles, repository?: SavedNoiseSwitches, last?: NoiseSwitches): NoiseToggle {
  const filter = noiseFilterOf(appearance, repository);
  const wasOn = noiseFilterOn(filter);
  const next: NoiseSwitches = wasOn ? { ...NO_SWITCHES, moves: filter.moves } : (last ?? { ...DEFAULT_SWITCHES, moves: filter.moves });
  const set = NOISE_SWITCHES.filter((info) => typeof repository?.[info.key] === 'boolean');
  return {
    own: { hide: ownSwitchesAfter(next, appearance, repository) },
    repository: set.length ? Object.fromEntries(set.map((info) => [info.key, next[info.id]])) : undefined,
    on: noiseFilterOn(next),
    remember: wasOn ? filter : undefined,
  };
}

import { contentHasDiffMarkers, parseDiffLines } from './diff-lines';
import type { DiffHunk, FileMetadata } from './types';
import { noiseFilterOn } from './semantic-noise';
import { DEFAULT_SWITCHES, NOISE_SWITCHES, NO_SWITCHES, noiseSwitchesOf, savedSwitches, type LegacyQuietToggles, type NoiseSwitches, type SavedNoiseSwitches } from './noise-switches';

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
  /**
   * Marks the changed syntax tokens inside changed lines, across lines (lib/token-diff.ts), where Gnosis reads the
   * language; other lines keep `inline`. Undefined is on; off with `inline: 'none'`.
   */
  syntaxTokens?: boolean;
}
export const DEFAULT_DIFF_APPEARANCE: DiffAppearance = {
  contextLines: 3,
  indicators: 'classic',
  inline: 'word-alt',
  backgrounds: true,
  wrap: false,
  lineNumbers: true,
  sinceViewed: true,
  syntaxTokens: true,
};

/** Set on a diff's options: mark changed syntax tokens (components/ChangesDiff.tsx reads it). */
export const SYNTAX_TOKENS = 'gnosisSyntaxTokens';
/** Whether a diff marks changed syntax tokens, for its options. */
export const syntaxTokensOption = (appearance: Pick<DiffAppearance, 'inline' | 'syntaxTokens'>) =>
  ({ [SYNTAX_TOKENS]: appearance.inline !== 'none' && appearance.syntaxTokens !== false }) as object;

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

/** A repository's switches as `w` reads them (lib/noise-session.ts). */
export interface RepositoryNoise {
  /** Saved in Settings › Repositories. */
  saved?: SavedNoiseSwitches;
  /** Set by `w` for this session. */
  session?: SavedNoiseSwitches;
  /** What this session had before the `w` that turned them off: the next `w` brings it back. */
  remembered?: SavedNoiseSwitches;
}
/** What `w` does: the reader's own switches to save, and the repository's part, kept apart. */
export interface NoiseToggle {
  own: { hide: Record<string, boolean> };
  /**
   * The repository's switches for the session: a value to set, `null` to drop this session's and use its saved ones
   * again, or undefined to leave them.
   */
  session?: SavedNoiseSwitches | null;
  /** Noise hides after the toggle. */
  on: boolean;
  /** The reader's own switches before a `w` that turned noise off: the next `w` brings them back. */
  rememberOwn?: NoiseSwitches;
  /** The repository's switches before that `w`, kept per repository. */
  rememberRepository?: SavedNoiseSwitches;
}
/**
 * `w` with what the reader sees: their own switches and the repository's (this session's, else saved). All that hide
 * lines go off when any is on; otherwise each part comes back as it was, the reader's own from `lastOwn` (or the
 * defaults) and the repository's from what it remembered. Moved code keeps its setting. The reader's own switches are
 * read and saved alone, so a repository's choice never becomes the reader's everywhere; the repository's part changes
 * for the session only.
 */
export function toggledNoise(appearance: QuietToggles, repository: RepositoryNoise = {}, lastOwn?: NoiseSwitches): NoiseToggle {
  const own = noiseSwitchesOf(appearance);
  const current = repository.session ?? repository.saved;
  const wasOn = noiseFilterOn(noiseFilterOf(appearance, current));
  const set = NOISE_SWITCHES.filter((info) => typeof current?.[info.key] === 'boolean');
  let nextOwn: NoiseSwitches;
  let session: SavedNoiseSwitches | null | undefined;
  if (wasOn) {
    nextOwn = { ...NO_SWITCHES, moves: own.moves };
    session = set.length ? Object.fromEntries(set.map((info) => [info.key, info.id === 'moves' ? !!current?.[info.key] : false])) : undefined;
  } else {
    nextOwn = lastOwn ?? { ...DEFAULT_SWITCHES, moves: own.moves };
    session = repository.session ? (repository.remembered ?? null) : undefined;
  }
  const after = session === null ? repository.saved : (session ?? current);
  const saved = savedSwitches(nextOwn);
  return {
    own: { hide: saved },
    session,
    on: noiseFilterOn(noiseFilterOf({ hide: saved }, after)),
    rememberOwn: wasOn ? own : undefined,
    // A repository whose switches are all off already keeps what it remembered: the next `w` brings that back.
    rememberRepository: wasOn && set.some((info) => current?.[info.key] === true) ? current : undefined,
  };
}

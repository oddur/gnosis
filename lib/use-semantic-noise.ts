import { useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react';
import { useRepositorySettings } from './use-repository-settings';
import { repositoryKey } from './repository-settings';
import { noteRepositorySwitches, useSessionSwitches } from './noise-session';
import { BLOCK_SWITCHES, switchesSignature, type BlockSwitch, type QuietClass } from './noise-switches';
import { syntaxLanguage } from './syntax-scope';
import type { RowHunk } from './explanation-noise';
import { noiseFilterOf, type QuietToggles } from './review-diff';
import { comparisonKey, noiseKey, onNoise, peekFileNoise, peekNoise, readNoise } from './syntax-scope-client';
import { blockKey, fileNoise, noiseLabel, noSwitchLines, sumLines, type NoiseBlock, type NoiseFilter, type SwitchLines } from './semantic-noise';
import type { SyntaxPriority } from './syntax-parse-queue';
import type { GapHunk } from './diff-gaps';
import { whenSettled } from './use-syntax-contents';
import { settledSubscription } from './settled-subscription';
import { withRenameSites, type RenameSite } from './rename-sites';
import { onMoves } from './moved-symbols-store';

const NO_KINDS: ReadonlyMap<string, QuietClass> = new Map();

/** A PR's repository, `owner/name`, from its GitHub URL; undefined for anything else. */
export function repositoryOfUrl(url: string | undefined): string | undefined {
  const match = url && /^https:\/\/github\.com\/([^/]+\/[^/]+)\//.exec(url);
  return match ? match[1] : undefined;
}

/**
 * What the reader hides (Diff appearance), with the PR's repository's own switches first (Settings › Repositories), kept
 * while the switches are the same.
 */
export function useNoiseFilter(appearance?: QuietToggles, url?: string): NoiseFilter {
  const repo = repositoryOfUrl(url);
  const saved = useRepositorySettings().settings[repo ? repositoryKey(repo) : '']?.noiseSwitches;
  if (repo) noteRepositorySwitches(repo, saved);
  // `w` can change a repository's own switches for the session (lib/noise-session.ts).
  const repository = useSessionSwitches(repo) ?? saved;
  const filter = noiseFilterOf(appearance, repository);
  const signature = switchesSignature(filter);
  return useMemo(() => filter, [signature]);
}

/**
 * A file's formatting-only and comment-only changes (#396), compared in the worker from text the view already has: the
 * new side and its hunks. Only asked for while the reader hides some noise. The result keeps each change block's kind
 * by where it starts (`blockKey`); until it lands, and for a file it cannot compare, every block shows.
 */
export function useSemanticNoise({
  fileKey,
  url,
  path,
  after,
  hunks,
  enabled,
  priority,
  whole,
  imports,
  renames,
}: {
  fileKey: string;
  url: string;
  path: string;
  after?: string;
  hunks?: GapHunk[];
  enabled: boolean;
  /** Where the file is, as the view last saw it (lib/syntax-parse-queue.ts); a move raises a waiting comparison. */
  priority: RefObject<SyntaxPriority>;
  /** The hunks are the file's whole diff, not an Explanation topic's few. */
  whole: boolean;
  /**
   * A modified file's path and patch hunks, and its old text for a topic's few hunks: patch hunks that only widen
   * imports compare as such.
   */
  imports?: { path: string; patch: readonly RowHunk[]; before?: string };
  /** The file's rename sites (lib/rename-sites.ts): code blocks that only rename fold as their own kind. */
  renames?: readonly RenameSite[];
}): { blocks?: readonly NoiseBlock[]; kinds: ReadonlyMap<string, QuietClass>; key?: string; pending: boolean } {
  const language = enabled && after !== undefined && hunks?.length ? syntaxLanguage(path) : undefined;
  const base = language && hunks ? noiseKey(fileKey, hunks) : undefined;
  const key = useMemo(
    () => (base && hunks ? comparisonKey({ fileKey, hunks, whole, imports }) : undefined),
    [base, imports?.patch, imports?.before]
  );
  const [state, setState] = useState<{ key: string; blocks?: NoiseBlock[] }>();
  useEffect(() => {
    if (!key || !language || after === undefined || !hunks) return;
    let cancelled = false;
    let show = () => {};
    void readNoise({ fileKey, url, path, language, text: after, hunks, priority: priority.current, whole, imports })
      .catch(() => undefined)
      .then((blocks) => {
        // A comparison that lands while the reader scrolls renders once the scroll stops: it may fold hunks.
        if (!cancelled) show = whenSettled(() => setState({ key, blocks }));
      });
    return () => {
      cancelled = true;
      show();
    };
  }, [key, after]);
  const settled = !!key && state?.key === key;
  // A topic's comparison with imports replaces the one without, once its old side is read: until it lands, the first shows.
  const compared = !key ? undefined : settled ? state.blocks : (peekNoise(key) ?? (base && base !== key ? peekNoise(base) : undefined));
  const blocks = withRenameSites(compared, renames);
  const kinds = useMemo((): ReadonlyMap<string, QuietClass> => (blocks ? new Map(blocks.map((block) => [blockKey(block), block])) : NO_KINDS), [blocks]);
  return { blocks, kinds, key, pending: !!key && !settled && !blocks };
}


/** One file of a list as the filter sees it, once compared. */
export interface QuietFile {
  /** Every change is hidden: the file's label, such as "Line breaks only", or "Reformatted". */
  label?: string;
  /** Hidden lines, and lines that show. */
  hidden: number;
  shown: number;
  /** Hidden lines by switch. */
  lines: SwitchLines;
  /** Lines each switch would hide, on or off (lib/semantic-noise.ts `FileNoise.could`). */
  could: SwitchLines;
  /** Lines a safety rule kept open. */
  kept: number;
}
/** A list of files as the filter sees it: each compared file, and the totals over them. */
export interface QuietSummary {
  files: ReadonlyMap<string, QuietFile>;
  /** Files compared so far. */
  compared: number;
  /** Files whose every change is hidden. */
  quiet: number;
  /** Files with some hidden lines. */
  touched: number;
  lines: SwitchLines;
  could: SwitchLines;
  /** Lines that show, in compared files. */
  shown: number;
  kept: number;
}
/**
 * Comparisons as they land, told once the view is still: while the reader scrolls, files compared one after another
 * would each make every list of files go through its files again, in the frames of the scroll.
 */
// Moves bring rename sites (lib/rename-sites.ts), which a file's comparison then reads as their own kind.
const settledNoise = settledSubscription((listener) => {
  const stopNoise = onNoise(listener);
  const stopMoves = onMoves(listener);
  return () => {
    stopNoise();
    stopMoves();
  };
}, whenSettled);
const EMPTY: QuietSummary = { files: new Map(), compared: 0, quiet: 0, touched: 0, lines: noSwitchLines(), could: noSwitchLines(), shown: 0, kept: 0 };
const SEP = '\u0000';
const lineList = (lines: SwitchLines) => BLOCK_SWITCHES.map((id) => lines[id]).join(',');
const readLines = (text: string): SwitchLines => {
  const values = text.split(',').map(Number);
  const lines = noSwitchLines();
  BLOCK_SWITCHES.forEach((id: BlockSwitch, i) => (lines[id] = values[i] || 0));
  return lines;
};

/**
 * A list of files as the filter sees it, for views that list files: the file tree, the progress, the hidden-lines
 * summary. The store's snapshot is a string of the compared files, so a comparison of another view's file renders
 * nothing here, and a new comparison of one of these files renders once.
 */
export function useQuietSummary(
  /** Each file's key in the list, and its revision key (`changeFileKey`), which comparisons are kept under. */
  files: readonly { key: string; fileKey: string }[],
  filter: NoiseFilter
): QuietSummary {
  const snapshot = () => {
    const rows: string[] = [];
    for (const entry of files) {
      const blocks = peekFileNoise(entry.fileKey);
      if (!blocks) continue;
      const noise = fileNoise(blocks, filter);
      const label = noise.all ? (noise.reformatted ? 'Reformatted' : noiseLabel(noise.kinds)) : '';
      rows.push([entry.key, label, lineList(noise.lines), lineList(noise.could), noise.shown, noise.kept].join(SEP));
    }
    return rows.join('\n');
  };
  const rowsText = useSyncExternalStore(settledNoise, snapshot);
  return useMemo(() => {
    if (!rowsText) return EMPTY;
    const map = new Map<string, QuietFile>();
    const summary = { compared: 0, quiet: 0, touched: 0, lines: noSwitchLines(), could: noSwitchLines(), shown: 0, kept: 0 };
    for (const row of rowsText.split('\n')) {
      const [key, label, linesText, couldText, shown, kept] = row.split(SEP);
      const lines = readLines(linesText),
        could = readLines(couldText);
      const hiddenLines = sumLines(lines);
      map.set(key, { label: label || undefined, hidden: hiddenLines, shown: Number(shown), lines, could, kept: Number(kept) });
      summary.compared++;
      if (label) summary.quiet++;
      if (hiddenLines) summary.touched++;
      for (const id of BLOCK_SWITCHES) {
        summary.lines[id] += lines[id];
        summary.could[id] += could[id];
      }
      summary.shown += Number(shown);
      summary.kept += Number(kept);
    }
    return { files: map, ...summary };
  }, [rowsText]);
}

import { useMemo, useSyncExternalStore } from 'react';
import { noiseRevision, onNoise, peekFileNoise } from './syntax-scope-client';
import { movesRevision, onMoves, peekFileMoves } from './moved-symbols-store';
import { movedLineKeys } from './moved-symbols-view';
import { settledSubscription } from './settled-subscription';
import { whenSettled } from './use-syntax-contents';
import { readingLoad, type ReadingFile, type ReadingLoad } from './reading-load';
import { switchesSignature, type NoiseSwitches } from './noise-switches';

/** A file of a view's list, for its lines to read. */
export interface ReadingListFile extends Omit<ReadingFile, 'blocks' | 'moved'> {
  /** Its revision key (`changeFileKey`): comparisons and moves are kept under it. */
  fileKey: string;
}

// Comparisons and moves as they land, told once the view is still (lib/use-semantic-noise.ts `useQuietSummary`).
const subscribe = settledSubscription((listener) => {
  const stopNoise = onNoise(listener);
  const stopMoves = onMoves(listener);
  return () => {
    stopNoise();
    stopMoves();
  };
}, whenSettled);
const snapshot = () => `${noiseRevision()}:${movesRevision()}`;

/**
 * The lines to read in a view's files, and its Hidden list (lib/reading-load.ts), as comparisons and moves land. Files
 * not compared yet count every line.
 */
export function useReadingLoad(files: readonly ReadingListFile[], switches: NoiseSwitches): ReadingLoad {
  const revision = useSyncExternalStore(subscribe, snapshot);
  const signature = switchesSignature(switches);
  return useMemo(
    () =>
      readingLoad(
        files.map(({ fileKey, ...file }) => {
          const marks = peekFileMoves(fileKey)?.marks;
          return { ...file, blocks: peekFileNoise(fileKey), moved: marks?.length ? movedLineKeys(marks) : undefined };
        }),
        switches
      ),
    [files, signature, revision]
  );
}

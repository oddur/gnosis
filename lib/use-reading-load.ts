import { useMemo, useSyncExternalStore } from 'react';
import { noiseRevision, onNoise, peekFileNoise } from './syntax-scope-client';
import { movesRevision, onMoves, peekFileMoves } from './moved-symbols-store';
import { settledSubscription } from './settled-subscription';
import { whenSettled } from './use-syntax-contents';
import { readingInputs, readingLoad, type ReadingListFile, type ReadingLoad, type ReadingStores } from './reading-load';
import { switchesSignature, type NoiseSwitches } from './noise-switches';
import { keptDiff, keptNoiseRevision, onKeptNoise } from './diff-file-memory';

export type { ReadingListFile } from './reading-load';

// Comparisons and moves as they land, told once the view is still (lib/use-semantic-noise.ts `useQuietSummary`).
const subscribe = settledSubscription((listener) => {
  const stopNoise = onNoise(listener);
  const stopMoves = onMoves(listener);
  const stopShown = onKeptNoise(listener);
  return () => {
    stopNoise();
    stopMoves();
    stopShown();
  };
}, whenSettled);
const snapshot = () => `${noiseRevision()}:${movesRevision()}:${keptNoiseRevision()}`;

/**
 * The lines to read in a view's files, and its Hidden list (lib/reading-load.ts), as comparisons and moves land. Files
 * not compared yet count every line.
 */
export function useReadingLoad(files: readonly ReadingListFile[], switches: NoiseSwitches): ReadingLoad {
  const revision = useSyncExternalStore(subscribe, snapshot);
  const signature = switchesSignature(switches);
  return useMemo(() => readingLoad(readingInputs(files, STORES), switches), [files, signature, revision]);
}

const STORES: ReadingStores = { blocks: peekFileNoise, marks: (key) => peekFileMoves(key)?.marks, opened: keptDiff };

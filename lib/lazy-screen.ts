import { lazyComponent, type AnyComponent, type LazyScreen } from './lazy-component';
import { preferencesReady } from './startup-preferences';
import { loadChangePreview } from './inspection-cache';

export { lazyComponent, type LazyScreen } from './lazy-component';

let diffs: Promise<void> | undefined;
/**
 * Pierre permits one highlighter backend per thread, so configure it once, before any diff mounts.
 * Patch previews load too, so the first inspection can show them at once.
 */
function prepareDiffs() {
  diffs ??= Promise.all([preferencesReady(), import('./diff-highlighter'), loadChangePreview()]).then(
    ([preferences, module]) => module.initializeDiffHighlighter(preferences)
  );
  return diffs;
}

/**
 * A screen loaded on first use. Screens that can show diffs must load through here: the loader
 * configures the diff highlighter with the startup preferences before the screen resolves.
 */
export function lazyScreen<C extends AnyComponent>(loader: () => Promise<C>): LazyScreen<C> {
  return lazyComponent(() => Promise.all([loader(), prepareDiffs()]).then(([component]) => component));
}

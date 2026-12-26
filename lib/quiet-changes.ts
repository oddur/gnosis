import { useEffect, useMemo } from 'react';
import { DEFAULT_DIFF_APPEARANCE, toggledNoise, type QuietToggles } from './review-diff';
import { repositorySwitchesNow, setSessionSwitches } from './noise-session';
import type { NoiseSwitches } from './noise-switches';
import { publishDiffAppearance, currentDiffAppearance } from './use-diff-appearance';
import { keepDiffLineInView } from './diff-layout';
import { useKeyboardShortcuts } from './use-keyboard-shortcuts';
import { activeWorkspaceRoot, hasVisibleModal } from './workspace-navigation';
import { useCommandCenter, type AppCommand } from './command-center';
import { workspaceSections } from './interface-icons';
import { toast } from '../components/ui/toast';

/**
 * Quiet changes (#396), across every diff: the toggles of Diff appearance, and `w`, which shows or hides them all
 * at once. `w` is free in every view's keymap today and in the one #406 proposes for diffs; it reads as "whitespace".
 */
export const QUIET_CHANGES_KEY = 'w';

/** What `w` turned off, so the next `w` brings back the reader's own choice rather than the defaults. */
let remembered: NoiseSwitches | undefined;

/**
 * Keeps the reader's line where it is while quiet changes collapse or open above it: the file diff that holds the top
 * of the view keeps its first visible line in place (lib/diff-layout.ts).
 */
export function anchorReader() {
  for (const scroller of activeWorkspaceRoot().querySelectorAll<HTMLElement>('.commit-diff-stream, [data-diff-scroller]')) {
    if (!scroller.checkVisibility()) continue;
    const top = scroller.getBoundingClientRect().top;
    const file = [...scroller.querySelectorAll<HTMLElement>('.changes-diff')].find((element) => {
      const box = element.getBoundingClientRect();
      return box.top < top && box.bottom > top;
    });
    if (file) keepDiffLineInView(file);
  }
}

/** Saves the toggles with the rest of Diff appearance, and shows them in every open diff at once. */
export function saveQuietChanges(next: QuietToggles) {
  const appearance = currentDiffAppearance();
  anchorReader();
  publishDiffAppearance({ ...appearance, ...next });
  void window.electronAPI
    .loadPreferences()
    .then((preferences) =>
      window.electronAPI.savePreferences({ ...preferences, diffAppearance: { ...DEFAULT_DIFF_APPEARANCE, ...preferences.diffAppearance, ...appearance, ...next } })
    )
    .catch(() => toast.add({ title: 'Could not save what to hide', description: 'Open diffs use them until you close Gnosis.' }));
}

/** The diff view on screen in the active tab: views mark their root with `data-diff-layout`. */
const diffOnScreen = () =>
  [...activeWorkspaceRoot().querySelectorAll<HTMLElement>('[data-diff-layout]')].some((element) => element.checkVisibility());

/** The repository of the diff view on screen: Changes marks its root with `data-noise-repo`. */
const repositoryOnScreen = () =>
  [...activeWorkspaceRoot().querySelectorAll<HTMLElement>('[data-diff-layout][data-noise-repo]')].find((element) => element.checkVisibility())?.dataset
    .noiseRepo;

function toggle() {
  const appearance = currentDiffAppearance();
  const repo = repositoryOnScreen();
  const result = toggledNoise(appearance, repo ? repositorySwitchesNow(repo) : undefined, remembered);
  if (result.remember) remembered = result.remember;
  if (repo && result.repository) setSessionSwitches(repo, result.repository);
  saveQuietChanges(result.own);
  const words = `Press ${QUIET_CHANGES_KEY} to ${result.on ? 'show' : 'hide'} them.`;
  toast.add({
    title: result.on ? 'Noise hidden' : 'Every change shown',
    description: repo && result.repository ? `${words} This also covers the switches ${repo} sets, until you quit Gnosis.` : words,
  });
}

/** `w` wherever a diff is on screen, and the same in the command palette. */
export function useQuietChangesShortcut() {
  const center = useCommandCenter();
  const shortcuts = useMemo(
    () => ({
      [QUIET_CHANGES_KEY]: (event: KeyboardEvent) => {
        if (event.repeat || hasVisibleModal() || !diffOnScreen()) return false;
        toggle();
      },
    }),
    []
  );
  // Changes stops keys from bubbling out of its workspace, so listen before it.
  useKeyboardShortcuts(shortcuts, { capture: true });
  useEffect(
    () =>
      center?.register('quiet-changes', (): AppCommand[] =>
        diffOnScreen()
          ? [
              {
                id: 'quiet-changes:toggle',
                icon: workspaceSections.changes.icon,
                label: 'Show or hide noise',
                hint: QUIET_CHANGES_KEY,
                group: 'Diff',
                keywords: 'whitespace spaces line breaks quotes trailing commas semicolons formatting comments imports moved generated lockfiles noise quiet hide filter',
                perform: toggle,
              },
            ]
          : []
      ),
    [center]
  );
}

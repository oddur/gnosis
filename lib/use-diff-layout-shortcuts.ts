import { useEffect, useMemo } from 'react';
import { DIFF_LAYOUT_KEYS, diffLayoutShortcutMap, nextDiffLayout, type DiffLayoutView } from './diff-layout';
import { DIFF_LAYOUT_EVENT } from './use-diff-layout';
import { useKeyboardShortcuts } from './use-keyboard-shortcuts';
import { activeWorkspaceRoot, hasVisibleModal } from './workspace-navigation';
import { useCommandCenter, type AppCommand } from './command-center';
import { workspaceSections } from './interface-icons';
import { ONLY_CHANGED_KEY, SINCE_VIEWED_KEYS, sinceStops, stepSinceViewed } from './since-viewed-nav';

/** The diff view on screen in the active tab, if any. Views mark their root with `data-diff-layout`. */
function visibleView(): DiffLayoutView | undefined {
  const element = [...activeWorkspaceRoot().querySelectorAll<HTMLElement>('[data-diff-layout]')].find((element) =>
    element.checkVisibility()
  );
  if (!element) return undefined;
  return {
    layout: element.dataset.diffLayout === 'split' ? 'split' : 'unified',
    choose: (layout) => element.dispatchEvent(new CustomEvent(DIFF_LAYOUT_EVENT, { detail: layout })),
  };
}

/** Our dialogs are Radix dialogs, which do not set aria-modal, so also look for their content. Focus normally
 * sits inside an open dialog, which already blocks shortcuts; this covers focus left on the page behind it. */
function modalOpen() {
  return (
    hasVisibleModal() ||
    [...document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"]')].some((element) =>
      element.checkVisibility()
    )
  );
}

/**
 * Presses "Only what changed" in the first hunk on screen that has it, below the view's pinned headers: the hunk the
 * reader is at. False when no diff on screen shows changes since the review.
 */
export function toggleOnlyChanged(root: ParentNode, top = 96): boolean {
  for (const button of root.querySelectorAll<HTMLElement>('[data-since-review-only]')) {
    if (!button.checkVisibility()) continue;
    const box = (button.closest('.diff-hunk') ?? button).getBoundingClientRect();
    if (box.bottom <= top || box.top >= window.innerHeight) continue;
    button.click();
    return true;
  }
  return false;
}

/**
 * `d`, `u` and `s` wherever a diff is on screen, and matching commands in the command palette; `y` and Shift+Y go to
 * the next and previous lines changed since the reader viewed the file (lib/since-viewed-nav.ts); `o` switches the
 * hunk being read to only what changed since the review, and back.
 */
export function useDiffLayoutShortcuts() {
  const center = useCommandCenter();
  const shortcuts = useMemo(() => {
    const since = (direction: 1 | -1) => (event: KeyboardEvent) => {
      if (event.repeat || modalOpen()) return false;
      return stepSinceViewed(activeWorkspaceRoot(), direction) ? undefined : false;
    };
    return {
      ...diffLayoutShortcutMap(visibleView, modalOpen),
      [SINCE_VIEWED_KEYS.next]: since(1),
      [SINCE_VIEWED_KEYS.previous]: since(-1),
      [ONLY_CHANGED_KEY]: (event: KeyboardEvent) => (event.repeat || modalOpen() || !toggleOnlyChanged(activeWorkspaceRoot()) ? false : undefined),
    };
  }, []);
  // Changes stops keys from bubbling out of its workspace, so listen before it.
  useKeyboardShortcuts(shortcuts, { capture: true });
  useEffect(
    () =>
      center?.register('diff-layout', (): AppCommand[] => {
        const view = visibleView();
        if (!view) return [];
        const command = (key: string, label: string, keywords: string): AppCommand => ({
          id: `diff-layout:${key}`,
          icon: workspaceSections.changes.icon,
          label,
          hint: key,
          group: 'Diff',
          keywords,
          perform: () => {
            const layout = nextDiffLayout(key, view.layout);
            if (layout) view.choose(layout);
          },
        });
        return [
          command(
            DIFF_LAYOUT_KEYS.toggle,
            'Switch between split and unified diff',
            'toggle diff layout split unified side by side inline'
          ),
          command(DIFF_LAYOUT_KEYS.unified, 'Switch to unified diff', 'diff layout combine inline'),
          command(DIFF_LAYOUT_KEYS.split, 'Switch to split diff', 'diff layout side by side'),
          // Only while a diff on screen has lines changed since the reader viewed it.
          ...(sinceStops(activeWorkspaceRoot()).length ? (['next', 'previous'] as const) : []).map(
            (which): AppCommand => ({
              id: `since-viewed:${which}`,
              icon: workspaceSections.changes.icon,
              label:
                which === 'next'
                  ? 'Go to the next change since you viewed'
                  : 'Go to the previous change since you viewed',
              hint: which === 'next' ? SINCE_VIEWED_KEYS.next : 'Shift Y',
              group: 'Diff',
              keywords: 'since viewed updated changed new push interdiff',
              perform: () => void stepSinceViewed(activeWorkspaceRoot(), which === 'next' ? 1 : -1),
            })
          ),
        ];
      }),
    [center]
  );
}

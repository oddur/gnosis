/**
 * A key typed in a worktree terminal (components/TerminalDrawer.tsx) belongs to its shell: Control-W deletes a word,
 * Control-K cuts to the end of the line, Option-arrows move by word. The page's own key handlers skip it, except ⌘
 * shortcuts, which a shell never receives on macOS. The drawer toggle (⌃`) is checked before this.
 */
export const typedInTerminal = (event: Pick<KeyboardEvent, 'metaKey' | 'target'>) =>
  !event.metaKey && event.target instanceof Element && !!event.target.closest('[data-terminal-id]');

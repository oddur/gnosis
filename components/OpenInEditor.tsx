import { useMemo, useState, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { SquareArrowOutUpRight } from 'lucide-react';
import { Button } from './ui/button';
import { isBeforeDiffLine } from '../lib/diff-lines';
import { reviewCodeSelection } from './ReviewDiff';
import { openInEditor, useOpenInEditorLabel, type EditorTarget } from '../lib/open-in-editor';

/** A file header's **Open in <editor>**: a quiet icon button, named for the editor and the line it opens. */
export function OpenInEditorButton({ target }: { target: EditorTarget }) {
  const label = useOpenInEditorLabel();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="changes-file-editor"
      aria-label={label}
      title={`${label} at line ${target.line}`}
      data-open-in-editor=""
      onClick={() => void openInEditor(target)}
    >
      <SquareArrowOutUpRight size={14} aria-hidden="true" />
    </Button>
  );
}

/** A thread's **Open in <editor>**, in its actions row. */
export function OpenInEditorThreadAction({ target, large }: { target: EditorTarget; large?: boolean }) {
  const label = useOpenInEditorLabel();
  return large ? (
    <Button size="sm" variant="outline" onClick={() => void openInEditor(target)} data-open-in-editor="">
      {label}
    </Button>
  ) : (
    <button type="button" onClick={() => void openInEditor(target)} data-open-in-editor="">
      {label}
    </button>
  );
}

/**
 * The diff row a context-menu click landed on: the new-side line it opens, or that it is a deleted line. Rows live in
 * the diff's shadow root, so this reads the composed path. A context row in a split diff's old column opens its new-side
 * line (`data-alt-line`). Clicks in a comment, a field or a button are not on a line.
 */
export function diffLineAt(event: Event): { line: number; deleted: boolean } | undefined {
  for (const node of event.composedPath()) {
    if (!(node instanceof HTMLElement)) continue;
    if (node.matches('textarea, input, button, a, [contenteditable], [data-line-annotation], [data-annotation-slot]'))
      return undefined;
    // A code row carries `data-line`; its gutter cell `data-column-number`.
    const own = node.dataset.line ?? node.dataset.columnNumber ?? node.dataset.lineNumber;
    if (own === undefined) continue;
    if (node.dataset.lineType === 'change-deletion') return { line: Number(own), deleted: true };
    const line = Number(isBeforeDiffLine(node) ? node.dataset.altLine : own);
    return Number.isInteger(line) && line > 0 ? { line, deleted: false } : undefined;
  }
  return undefined;
}

/** Whether the reader has code selected (in the diff's shadow root or the page): then the menu is theirs, not ours. */
function hasSelection(container: HTMLElement) {
  const selection = reviewCodeSelection(container);
  return !!selection && !selection.isCollapsed;
}

/**
 * A diff line's context menu (#405 phase 2): right-clicking a line offers **Open in <editor>** at that line, at the
 * pointer. Only a right-click on a line with nothing selected opens it; any other right-click is left alone. Deleted
 * lines are not in the PR's head, so the item says so instead.
 */
export function EditorLineMenu({
  target,
  children,
}: {
  /** Absent where the file cannot open (a deleted file, a commit view, a combined stack view). */
  target: ((line: number) => EditorTarget) | undefined;
  children: ReactNode;
}) {
  const label = useOpenInEditorLabel();
  const [menu, setMenu] = useState<{ line: number; deleted: boolean; x: number; y: number }>();
  const anchor = useMemo(
    () =>
      menu && {
        getBoundingClientRect: () => DOMRect.fromRect({ x: menu.x, y: menu.y, width: 0, height: 0 }),
      },
    [menu]
  );
  return (
    <>
      <div
        className="changes-code-menu"
        onContextMenu={(event) => {
          if (!target || hasSelection(event.currentTarget)) return;
          const at = diffLineAt(event.nativeEvent);
          if (!at) return;
          event.preventDefault();
          setMenu({ ...at, x: event.clientX, y: event.clientY });
        }}
      >
        {children}
      </div>
      <Menu.Root open={!!menu} onOpenChange={(open) => !open && setMenu(undefined)}>
        <Menu.Portal>
          <Menu.Positioner className="entry-menu-positioner" anchor={anchor} side="bottom" align="start" collisionPadding={12}>
            <Menu.Popup className="entry-menu">
              {menu?.deleted ? (
                <Menu.Item className="entry-menu-item" disabled>
                  <SquareArrowOutUpRight size={15} aria-hidden="true" />
                  {label} · deleted lines are not in the PR
                </Menu.Item>
              ) : (
                <Menu.Item className="entry-menu-item" onClick={() => menu && target && void openInEditor(target(menu.line))}>
                  <SquareArrowOutUpRight size={15} aria-hidden="true" />
                  {label} at line {menu?.line}
                </Menu.Item>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </>
  );
}

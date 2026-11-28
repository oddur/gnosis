import { useRef, useState, type ReactNode } from 'react';
import { SquareArrowOutUpRight } from 'lucide-react';
import { Button } from './ui/button';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu';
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
 * The diff row a context-menu click landed on: its own line and whether it is a deleted (old-side) line. Rows live in
 * the diff's shadow root, so this reads the composed path. Clicks in a comment, a field or a button are not on a line.
 */
export function diffLineAt(event: Event): { line: number; deleted: boolean } | undefined {
  for (const node of event.composedPath()) {
    if (!(node instanceof HTMLElement)) continue;
    if (node.matches('textarea, input, button, a, [contenteditable], [data-line-annotation], [data-annotation-slot]'))
      return undefined;
    const type = node.dataset.lineType ?? '';
    const own = node.dataset.line ?? node.dataset.lineNumber;
    if (own === undefined) continue;
    const deleted = type === 'change-deletion' || (!type.startsWith('change-addition') && !!node.closest('[data-deletions]'));
    const line = Number(own);
    return Number.isInteger(line) && line > 0 ? { line, deleted } : undefined;
  }
  return undefined;
}

/**
 * A diff's line context menu (#405 phase 2): right-clicking a line offers **Open in <editor>** at that line. Deleted
 * lines are not in the PR's head, so the item says so instead. Clicks off the code keep their own behaviour.
 */
export function EditorLineMenu({
  target,
  children,
}: {
  /** Absent where the file cannot open (a deleted file, a combined stack view): the menu stays closed. */
  target: ((line: number) => EditorTarget) | undefined;
  children: ReactNode;
}) {
  const label = useOpenInEditorLabel();
  const [row, setRow] = useState<{ line: number; deleted: boolean }>();
  const [open, setOpen] = useState(false);
  const at = useRef<{ line: number; deleted: boolean }>(undefined);
  return (
    // Controlled, so a right-click off the code opens nothing; menus inside the diff (an author badge) stop it first.
    <ContextMenu
      open={open}
      onOpenChange={(next) => {
        if (next && (!target || !at.current)) return;
        if (next) setRow(at.current);
        setOpen(next);
      }}
    >
      <ContextMenuTrigger
        className="changes-code-menu"
        onContextMenuCapture={(event) => {
          at.current = diffLineAt(event.nativeEvent);
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        {row?.deleted ? (
          <ContextMenuItem className="entry-menu-item" disabled>
            <SquareArrowOutUpRight size={15} aria-hidden="true" />
            {label} · deleted lines are not in the PR
          </ContextMenuItem>
        ) : (
          <ContextMenuItem className="entry-menu-item" onClick={() => row && target && void openInEditor(target(row.line))}>
            <SquareArrowOutUpRight size={15} aria-hidden="true" />
            {label} at line {row?.line}
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

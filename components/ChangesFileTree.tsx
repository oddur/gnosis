import { TreeViewedMenu } from './TreeViewedMenu';
import { DIFF_STAT_COLORS } from './DiffStats';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileTree, useFileTree, useFileTreeSelection } from '@pierre/trees/react';
import { selectedTreeFiles } from '../lib/tree-viewed-files';
import { createContextMenuReplay } from '../lib/tree-context-menu-replay';
import { rowLabel, type SymbolProgress } from '../lib/tree-symbol-review';
/** Items that changed since the reader viewed them (lib/symbol-carry.ts): the panel's info ink, apart from the diff's. */
export const CHANGED_COLOR = 'var(--color-info)';
import { prepareFileTreeInput, type GitStatusEntry } from '@pierre/trees';
import { treeCompare } from '../lib/tree-file-order';
import { SET_ASIDE_FOLDER, setAsideSummary } from '../lib/set-aside-keys';
// Lucide MessageSquare (ISC), used inside Pierre's shadow-DOM text decoration.
const commentIcon = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/></svg>')}")`;
export const decorationCSS = `
  [data-item-section="content"] { flex: 1 1 auto; font-size:var(--type-control); }
  [data-item-section="decoration"] { font-size:var(--type-caption); font-variant-numeric:tabular-nums; }
  [data-item-section="decoration"] > [title^="Viewed"] { color:var(--muted-foreground); }
  [role="treeitem"]:has([data-item-section="decoration"] > [title^="Viewed"]) [data-item-section="content"] { color:var(--muted-foreground); }
  [data-item-section="decoration"] { flex: 0 0 auto; }
  [data-item-section="decoration"] > span { display: inline-flex; align-items: center; gap: 4px; }
`;
// The comment icon goes on a file row's comment count only. Pierre's decoration parts carry no attributes, so the
// count is found by its row's tooltip, which alone names "GitHub comment(s)" or "Comments unavailable": a symbol row's
// "Enter to comment" must not draw it.
const COMMENT_COUNT = `[data-item-section="decoration"] > span:is([title*="GitHub comment" i], [title*="Comments unavailable" i]) > span:last-child`;
export const commentDecorationCSS = `
  ${COMMENT_COUNT} { display: inline-flex; align-items: center; gap: 4px; margin-inline-start: 4px; font-variant-numeric: tabular-nums; }
  ${COMMENT_COUNT}::before { content: ""; width: 12px; height: 12px; flex-shrink: 0; background: currentColor; mask: ${commentIcon} center / contain no-repeat; }
`;
/**
 * What "Quiet" means, said where the word shows (#690): the tree's tooltips and the Hide quiet changes control. A quiet
 * change cannot change behaviour: whitespace, formatting, comments or import order only.
 */
export const QUIET_MEANS = 'quiet: every change is whitespace, formatting, comments or imports, so behaviour cannot change';
/** The tree's short word for a quiet file's label (#396); a file of mixed kinds is "Quiet". */
export const TREE_WORDS: Record<string, string> = {
  'Spaces only': 'Spaces',
  'Line breaks only': 'Spaces',
  'Spaces and line breaks': 'Spaces',
  'Quote style only': 'Format',
  'Trailing commas only': 'Format',
  'Semicolons only': 'Format',
  Reformatted: 'Format',
  'Comments only': 'Comments',
  'Imports only': 'Imports',
};
export interface ChangeTreeEntry {
  key: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  viewed: boolean;
  additions: number;
  deletions: number;
  commentCount?: number;
  commentError?: boolean;
  /** Every change is noise the reader hides (#396): "Formatting only", "Comments only" or "Formatting and comments". */
  quiet?: string;
}
/**
 * A file row's counts, quiet word and comments, at the row's end (Pierre's decoration lane). With the tree's symbol
 * rows, `symbols` is how many of the file's changed symbols are Viewed, once they are known: from the first one viewed
 * it takes the counts' place (lib/tree-symbol-review.ts).
 */
export function fileRowDecoration(
  entry: ChangeTreeEntry,
  showComments: boolean,
  symbols?: SymbolProgress,
  /** Items that changed since the reader viewed them (lib/symbol-carry.ts): "2 changed" before the progress. */
  changed = 0
) {
  const progress = entry.viewed ? undefined : rowLabel(symbols, changed);
  const reviewing = progress && progress.kind !== 'none' ? progress : undefined;
  const changes = entry.viewed ? 'Viewed' : (reviewing?.text ?? `+${entry.additions} −${entry.deletions}`);
  // A file whose every change is quiet says so in a short word, muted, in place of its counts: the tree is narrow,
  // and the full label and the counts stay in the tooltip and the file's header.
  const quiet = !entry.viewed && !reviewing && entry.quiet ? (TREE_WORDS[entry.quiet] ?? 'Quiet') : undefined;
  const count = entry.commentCount;
  // Files with comments get a count, and files whose comments could not be read get a dash. Nothing is
  // shown while comments load: a placeholder would be removed again for most files once they arrive,
  // shifting every row's stats and file name.
  const unavailable = count === undefined && !!entry.commentError;
  const showCommentCount = showComments && (!!count || unavailable);
  const comments = unavailable
    ? 'Comments unavailable'
    : `${count} GitHub ${count === 1 ? 'comment' : 'comments'}, in unresolved threads on the current diff`;
  return {
    text: `${quiet ?? changes}${showCommentCount ? ` · ${count ?? '—'}` : ''}`,
    parts: [
      ...(entry.viewed
        ? [{ text: 'Viewed' }]
        : reviewing
          ? // Changed since viewed, in the info colour; every symbol viewed, a muted check, the outline's "All viewed".
            [
              reviewing.kind === 'changed'
                ? { text: reviewing.text, color: CHANGED_COLOR }
                : reviewing.kind === 'all'
                  ? { text: reviewing.text, color: 'var(--muted-foreground)' }
                  : { text: reviewing.text },
            ]
          : quiet
          ? [{ text: quiet, color: 'var(--muted-foreground)' }]
          : [
              { text: `+${entry.additions}`, color: DIFF_STAT_COLORS.added },
              { text: `−${entry.deletions}`, color: DIFF_STAT_COLORS.removed },
            ]),
      ...(showCommentCount
        ? [
            {
              text: count === undefined ? '—' : String(count),
              color: count ? 'var(--accent-foreground)' : undefined,
            },
          ]
        : []),
    ],
    title: `${reviewing?.kind === 'changed' ? `${reviewing.text} since you viewed them. ` : ''}${entry.viewed ? 'Viewed' : `${entry.additions} additions, ${entry.deletions} deletions`}${symbols && reviewing && symbols.total ? `. ${symbols.viewed} of ${symbols.total} changed symbols viewed${reviewing.kind === 'all' ? '; right-click to mark the file as viewed' : ''}` : ''}${quiet ? `. ${entry.quiet}: ${QUIET_MEANS}` : ''}${showCommentCount ? `. ${comments}` : ''}`,
  };
}
export function ChangesFileTree({
  entries,
  selected,
  query,
  onSelect,
  onPreview,
  onSetViewed,
  showComments = true,
  revealSelected = false,
}: {
  showComments?: boolean;
  revealSelected?: boolean;
  entries: ChangeTreeEntry[];
  selected: string;
  query: string;
  onSelect: (path: string) => void;
  onPreview?: (path: string) => void;
  onSetViewed?: (paths: string[], viewed: boolean) => Promise<boolean>;
}) {
  const current = useRef({ entries, onSelect });
  current.current = { entries, onSelect };
  // Decorations change as comments and Viewed progress arrive. Only prepare the
  // path structure when paths change, not when metadata or selection changes.
  const paths = JSON.stringify(entries.map((e) => e.key));
  const prepared = useMemo(
    // The tree's own order, with lockfiles and generated files set aside last (lib/tree-file-order.ts).
    () => prepareFileTreeInput(JSON.parse(paths) as string[], { flattenEmptyDirectories: true, sort: treeCompare }),
    [paths]
  );
  const [contextMenuReplay] = useState(createContextMenuReplay);
  useEffect(() => () => contextMenuReplay.dispose(), [contextMenuReplay]);
  const { model } = useFileTree({
    preparedInput: prepared,
    sort: treeCompare,
    initialExpansion: 'open',
    composition: { contextMenu: { triggerMode: 'right-click' } },
    search: false,
    unsafeCSS: decorationCSS + (showComments ? commentDecorationCSS : ''),
    fileTreeSearchMode: 'hide-non-matches',
    renderRowDecoration: ({ item }) => {
      // The set-aside folder says what it holds: "4 generated · 2 lockfiles".
      if (item.path.replace(/\/$/, '') === SET_ASIDE_FOLDER) {
        const text = setAsideSummary(current.current.entries.map((e) => e.key));
        return text ? { text, parts: [{ text, color: 'var(--muted-foreground)' }], title: `Set aside at the end: ${text}. Each file says why.` } : null;
      }
      const entry = current.current.entries.find((e) => e.key === item.path);
      return entry ? fileRowDecoration(entry, showComments) : null;
    },
  });
  const selectedPaths = useFileTreeSelection(model);
  const [matchingPaths, setMatchingPaths] = useState<ReadonlySet<string>>();
  const selectOnly = (path?: string) => {
    for (const key of model.getSelectedPaths()) if (key !== path) model.getItem(key)?.deselect();
    if (path) model.getItem(path)?.select();
  };
  const rowPath = (event: Event) => {
    const row = event.composedPath().find(node => node instanceof Element && node.hasAttribute('data-item-path'));
    return row instanceof Element ? row.getAttribute('data-item-path') : null;
  };
  // Showing the Changes tab again runs effects again; the tree is reset only when its paths or files changed (#352).
  const synced = useRef<unknown[]>([]);
  useEffect(() => {
    if (synced.current[0] === model && synced.current[1] === prepared && synced.current[2] === entries) return;
    synced.current = [model, prepared, entries];
    // Resetting with the prepared input also refreshes Pierre's row decorations.
    model.resetPaths({ preparedInput: prepared });
    model.setGitStatus(
      entries.map((e) => ({
        path: e.key,
        status: ({ added: 'added', modified: 'modified', deleted: 'deleted', renamed: 'renamed' } as const)[e.status],
      })) as GitStatusEntry[]
    );
  }, [model, prepared, entries]);
  useEffect(() => {
    model.setSearch(query || null);
    const matching = query.trim() ? new Set(model.getSearchMatchingPaths()) : undefined;
    setMatchingPaths(matching);
    if (matching) {
      const files = new Set(selectedTreeFiles(current.current.entries, model.getSelectedPaths(), matching).map(entry => entry.key));
      for (const path of model.getSelectedPaths()) {
        if (!files.has(path) && ![...files].some(file => path.endsWith('/') && file.startsWith(path)))
          model.getItem(path)?.deselect();
      }
    }
  }, [model, query, prepared]);
  const revealed = useRef<{ model: typeof model; path: string } | null>(null);
  useEffect(() => {
    const item = model.getItem(selected);
    // The scrolling diff identifies the current file; it must not expand a user's bulk selection.
    if (model.getSelectedPaths().length <= 1) {
      for (const path of model.getSelectedPaths()) if (path !== selected) model.getItem(path)?.deselect();
      item?.select();
    }
    if (!item || !revealSelected || model.getSelectedPaths().length > 1) {
      revealed.current = null;
      return;
    }
    // An inventory or decoration update must not undo manual tree scrolling.
    // Reveal only a new selection (or the first time that selection is available).
    if (revealed.current?.model !== model || revealed.current.path !== selected) {
      model.scrollToPath(selected, { focus: false, offset: 'nearest' });
      revealed.current = { model, path: selected };
    }
  }, [model, selected, prepared, revealSelected]);
  const activate = () => {
    const item = model.getFocusedItem();
    if (item && !item.isDirectory()) current.current.onSelect(item.getPath());
  };
  const selectedFiles = selectedTreeFiles(entries, selectedPaths, matchingPaths);
  return <div className="file-tree-selection-workspace">
    {/* A multiple selection floats over the tree's foot, so selecting moves no row; the range tip is in the menu. */}
    {selectedPaths.length > 1 && <div className="file-tree-selection-status">
      <span role="status">{selectedFiles.length} files selected</span>
      <button type="button" onClick={() => { selectOnly(); model.getFocusedItem()?.focus(); }} aria-label="Clear file selection">Clear</button>
    </div>}
    <FileTree
      model={model}
      renderContextMenu={onSetViewed ? (item, context) => (
        <TreeViewedMenu
          item={item}
          context={context}
          entries={entries}
          matchingPaths={query.trim() ? new Set(model.getSearchMatchingPaths()) : undefined}
          selectedPaths={model.getSelectedPaths()}
          onSetViewed={onSetViewed}
        />
      ) : undefined}
      className="changes-file-tree"
      aria-label="Changed files"
      onClick={event => {
        if (!event.shiftKey && !event.metaKey && !event.ctrlKey && rowPath(event.nativeEvent)) activate();
      }}
      onContextMenuCapture={event => {
        // Pierre drops a right-click while the tree scrolls; this one opens the menu once the scroll ends.
        contextMenuReplay.capture(event.nativeEvent);
        const path = rowPath(event.nativeEvent);
        if (path && !model.getSelectedPaths().includes(path)) selectOnly(path);
      }}
      onPointerOver={(event) => {
        const row = event.nativeEvent
          .composedPath()
          .find((node) => node instanceof Element && node.hasAttribute('data-item-path'));
        if (row instanceof Element) {
          const path = row.getAttribute('data-item-path');
          if (path) onPreview?.(path);
        }
      }}
      onFocusCapture={() => {
        const item = model.getFocusedItem();
        if (item && !item.isDirectory()) onPreview?.(item.getPath());
      }}
      onKeyUp={() => {
        const item = model.getFocusedItem();
        if (item && !item.isDirectory()) onPreview?.(item.getPath());
      }}
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.composedPath().some(node => node instanceof Element && node.closest('[data-file-tree-context-menu-root]'))) return;
        if (event.key === 'Escape' && model.getSelectedPaths().length > 1) {
          event.preventDefault(); event.stopPropagation(); selectOnly(); return;
        }
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          const path = model.getFocusedPath();
          if (path && !model.getSelectedPaths().includes(path)) selectOnly(path);
        }
        // V marks the file Viewed, or not, as its header's checkbox does; the same key as in the symbol tree.
        if ((event.key === 'v' || event.key === 'V') && !event.metaKey && !event.ctrlKey && !event.altKey && model.getFocusedItem()?.isDirectory() === false) {
          const entry = current.current.entries.find((e) => e.key === model.getFocusedPath());
          if (entry && onSetViewed) {
            event.preventDefault();
            event.stopPropagation();
            void onSetViewed([entry.key], !entry.viewed);
          }
          return;
        }
        if (event.key === 'Enter' && model.getFocusedItem()?.isDirectory() === false) {
          event.preventDefault();
          event.stopPropagation();
          activate();
        }
      }}
    />
  </div>;
}

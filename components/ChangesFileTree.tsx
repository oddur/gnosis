import { DIFF_STAT_COLORS } from './DiffStats';
import { useEffect, useMemo, useRef } from 'react';
import { FileTree, useFileTree } from '@pierre/trees/react';
import { prepareFileTreeInput, type GitStatusEntry } from '@pierre/trees';
// Lucide MessageSquare (ISC), used inside Pierre's shadow-DOM text decoration.
const commentIcon = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/></svg>')}")`;
const decorationCSS = `
  [data-item-section="content"] { flex: 1 1 auto; }
  [data-item-section="decoration"] { flex: 0 0 auto; }
  [data-item-section="decoration"] > span { display: inline-flex; align-items: center; gap: 4px; }
`;
const commentDecorationCSS = `
  [data-item-section="decoration"] > span > span:last-child { display: inline-flex; align-items: center; gap: 4px; margin-inline-start: 4px; font-variant-numeric: tabular-nums; }
  [data-item-section="decoration"] > span > span:last-child::before { content: ""; width: 12px; height: 12px; flex-shrink: 0; background: currentColor; mask: ${commentIcon} center / contain no-repeat; }
`;
export interface ChangeTreeEntry {
  key: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  viewed: boolean;
  additions: number;
  deletions: number;
  commentCount?: number;
  commentError?: boolean;
}
export function ChangesFileTree({
  entries,
  selected,
  query,
  onSelect,
  onPreview,
  showComments = true,
  revealSelected = false,
}: {
  showComments?: boolean;
  revealSelected?: boolean | 'center';
  entries: ChangeTreeEntry[];
  selected: string;
  query: string;
  onSelect: (path: string) => void;
  onPreview?: (path: string) => void;
}) {
  const current = useRef({ entries, onSelect });
  current.current = { entries, onSelect };
  const prepared = useMemo(
    () =>
      prepareFileTreeInput(
        entries.map((e) => e.key),
        { flattenEmptyDirectories: true }
      ),
    [entries]
  );
  const { model } = useFileTree({
    preparedInput: prepared,
    initialExpansion: 'open',
    search: false,
    unsafeCSS: decorationCSS + (showComments ? commentDecorationCSS : ''),
    fileTreeSearchMode: 'hide-non-matches',
    renderRowDecoration: ({ item }) => {
      const entry = current.current.entries.find((e) => e.key === item.path);
      if (!entry) return null;
      const changes = entry.viewed ? 'Viewed' : `+${entry.additions} −${entry.deletions}`;
      const count = entry.commentCount;
      const comments =
        count === undefined
          ? entry.commentError
            ? 'Comments unavailable'
            : 'Loading comments…'
          : `${count} GitHub ${count === 1 ? 'comment' : 'comments'}, including replies and resolved threads`;
      return {
        text: showComments ? `${changes} · ${count ?? '—'}` : changes,
        parts: [
          ...(entry.viewed
            ? [{ text: 'Viewed' }]
            : [
                { text: `+${entry.additions}`, color: DIFF_STAT_COLORS.added },
                { text: `−${entry.deletions}`, color: DIFF_STAT_COLORS.removed },
              ]),
          ...(showComments
            ? [
                {
                  text: count === undefined ? '—' : String(count),
                  color: 'var(--foreground)',
                },
              ]
            : []),
        ],
        title: `${entry.viewed ? 'Viewed' : `${entry.additions} additions, ${entry.deletions} deletions`}${showComments ? `. ${comments}` : ''}`,
      };
    },
  });
  useEffect(() => {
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
  }, [model, query]);
  useEffect(() => {
    // Pierre's select() adds to the selection, but inspection has one active file.
    for (const previous of model.getSelectedPaths()) {
      if (previous !== selected) model.getItem(previous)?.deselect();
    }
    const item = model.getItem(selected);
    if (!item) return;
    item.select();
    if (!revealSelected) return;
    const frame = requestAnimationFrame(() => {
      model.scrollToPath(selected, { focus: false, offset: revealSelected === 'center' ? 'center' : 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [model, selected, prepared, revealSelected]);
  const activate = () => {
    const item = model.getFocusedItem();
    if (item && !item.isDirectory()) current.current.onSelect(item.getPath());
  };
  return (
    <FileTree
      model={model}
      className="changes-file-tree"
      aria-label="Changed files"
      onClick={activate}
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
        if (event.key === 'Enter' && model.getFocusedItem()?.isDirectory() === false) {
          event.preventDefault();
          event.stopPropagation();
          activate();
        }
      }}
    />
  );
}

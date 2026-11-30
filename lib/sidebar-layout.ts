/**
 * The workspace sidebar's layout (components/QueueSidebar.tsx). It is part of the app frame on every page:
 * queue pages (the review queue, the Overview, saved views and tools) and subject pages (a PR, a stack, a worktree,
 * a saved review). Each kind of page remembers its own expanded or collapsed state, saved on this computer.
 */
export const SIDEBAR_LAYOUT_KEY = 'gnosis-sidebar-layout:v1';

export type SidebarSection = 'reviews' | 'local' | 'views' | 'tools';
const SECTIONS: readonly SidebarSection[] = ['reviews', 'local', 'views', 'tools'];

/** Queue pages show lists; subject pages show one PR, stack, worktree or saved review. */
export type SidebarPage = 'queue' | 'subject';

export interface SidebarLayout {
  /** Queue pages: folded to the icon rail. Expanded by default. */
  collapsed: boolean;
  /** Subject pages: folded to the icon rail, so diffs keep their width. Collapsed by default. */
  subjectCollapsed: boolean;
  /** Groups the reader folded. */
  closed: SidebarSection[];
}

export const DEFAULT_SIDEBAR_LAYOUT: SidebarLayout = { collapsed: false, subjectCollapsed: true, closed: [] };

/** Reads a saved layout. Earlier versions saved only `collapsed` and `closed`; subject pages then start collapsed. */
export function parseSidebarLayout(raw: string | null): SidebarLayout {
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<Record<keyof SidebarLayout, unknown>> | null;
    if (!value || typeof value !== 'object') return { ...DEFAULT_SIDEBAR_LAYOUT, closed: [] };
    return {
      collapsed: value.collapsed === true,
      subjectCollapsed: value.subjectCollapsed !== false,
      closed: Array.isArray(value.closed)
        ? SECTIONS.filter((section) => (value.closed as unknown[]).includes(section))
        : [],
    };
  } catch {
    return { ...DEFAULT_SIDEBAR_LAYOUT, closed: [] };
  }
}

export function sidebarCollapsed(layout: SidebarLayout, page: SidebarPage): boolean {
  return page === 'subject' ? layout.subjectCollapsed : layout.collapsed;
}

export function withSidebarCollapsed(layout: SidebarLayout, page: SidebarPage, collapsed: boolean): SidebarLayout {
  return page === 'subject' ? { ...layout, subjectCollapsed: collapsed } : { ...layout, collapsed };
}

export function withSectionToggled(layout: SidebarLayout, section: SidebarSection): SidebarLayout {
  return {
    ...layout,
    closed: layout.closed.includes(section)
      ? layout.closed.filter((key) => key !== section)
      : [...layout.closed, section],
  };
}

/**
 * How the sidebar shows:
 * - `rail`: the 52px icon rail, in the page's flow.
 * - `push`: expanded in the flow; the page narrows. Queue pages.
 * - `overlay`: expanded over the page, which keeps the rail's width, so the diff and explanation widths stay put
 *   while the reader looks. Subject pages. It closes when the reader chooses a destination or presses Escape.
 * A narrow window (below 850px) always shows the rail; the toggle opens the sidebar in a popover instead.
 */
export type SidebarMode = 'rail' | 'push' | 'overlay';

export function sidebarMode(layout: SidebarLayout, page: SidebarPage, narrow: boolean): SidebarMode {
  if (narrow || sidebarCollapsed(layout, page)) return 'rail';
  return page === 'subject' ? 'overlay' : 'push';
}

/**
 * Whether the Local work section is on screen, which is when its 60 s status poll runs: its group is open and the
 * sidebar is expanded (pushed or over the page), or a popover shows it (the narrow layout's, or the rail's Local work
 * picker). The collapsed rail shows only an icon, so it does not poll.
 */
export function localWorkShown(
  layout: SidebarLayout,
  mode: SidebarMode,
  popovers: { navigation: boolean; localWork: boolean }
): boolean {
  if (popovers.localWork) return true;
  if (layout.closed.includes('local')) return false;
  return mode !== 'rail' || popovers.navigation;
}

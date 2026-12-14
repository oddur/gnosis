import type { QueueFilters } from './queue-filters';
import type { QueueItem } from './workbench';

export type HistoryDirection = -1 | 1;
/** `conflicts` is the Conflicts view (#445 item 8): a PR's tab only while Resolve conflicts is open. */
export type WorkspaceTab = 'summary' | 'changes' | 'commits' | 'explanation' | 'checks' | 'brief' | 'feedback' | 'conflicts' | 'worktree';
/**
 * Feedback became part of the Conversation page (`summary`, #418). Saved tabs, history, deep links and notifications
 * may still name `feedback`; they open Conversation, with their thread or filter carried separately.
 */
export const conversationTab = (tab: WorkspaceTab): WorkspaceTab => (tab === 'feedback' ? 'summary' : tab);
export interface HomeLocation {
  account: string;
  filters: QueueFilters;
  savedView: boolean;
  savedQuery: string;
  savedFilter?: import('./saved-library').SavedFilter;
  savedRepo?: string;
  savedVersion?: string;
  viewId: string | null;
  viewName?: string;
  muted: boolean;
  /** Tools › Snoozed is open. Absent in locations saved before snoozing existed. */
  snoozed?: boolean;
  /** The Overview is open (#390). Absent in locations saved before it existed. */
  overview?: boolean;
  /** Triage is open (lib/triage.ts). Absent unless it is. */
  triage?: boolean;
  item: QueueItem | null;
  tab: WorkspaceTab;
  /**
   * The open PR's Changes shows its linked worktree (docs/local-work.md, phase 3): the local branch or the uncommitted
   * work. Absent: the PR as GitHub has it.
   */
  localScope?: 'branch' | 'uncommitted';
  selected: string | null;
  scroll: number;
}
export type AppLocation = { page: 'home'; home: HomeLocation } | { page: 'review'; reviewId: string };

export function locationKey(location: AppLocation): string {
  if (location.page === 'review') return `review:${location.reviewId}`;
  const h = location.home;
  // Filter edits and queue selection update the current visit, not browser history.
  return JSON.stringify([
    h.account,
    h.item?.subject.id ?? null,
    h.item ? h.tab : null,
    h.savedView,
    h.muted,
    !!h.snoozed,
    !!h.overview,
    !!h.triage,
    h.viewId,
    h.filters.attention,
    h.filters.kind,
    h.filters.starredOnly,
    h.filters.involvement === 'response',
  ]);
}

/** Window-local history holds metadata only, never review contents or diffs. */
export function createNavigationHistory<T>(key: (value: T) => string, limit = 100) {
  let entries: T[] = [];
  let index = -1;
  // Back and Forward controls subscribe; the version changes whenever either could change.
  let version = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    version++;
    listeners.forEach((listener) => listener());
  };
  return {
    record(value: T) {
      if (index >= 0 && key(entries[index]) === key(value)) {
        entries[index] = value;
        return;
      }
      entries = entries.slice(0, index + 1);
      entries.push(value);
      if (entries.length > limit) entries.shift();
      index = entries.length - 1;
      changed();
    },
    move(direction: HistoryDirection): T | undefined {
      const next = index + direction;
      if (next < 0 || next >= entries.length) return;
      index = next;
      changed();
      return entries[index];
    },
    canMove: (direction: HistoryDirection) => index + direction >= 0 && index + direction < entries.length,
    current: () => entries[index] as T | undefined,
    restore(value: T) {
      const previous = entries.indexOf(value);
      if (previous >= 0 && previous !== index) {
        index = previous;
        changed();
      }
    },
    clear() {
      entries = [];
      index = -1;
      changed();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
  };
}

export function historyKeyDirection(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'altKey' | 'ctrlKey' | 'shiftKey'>,
  platform: string
): HistoryDirection | undefined {
  if (event.key === 'BrowserBack') return -1;
  if (event.key === 'BrowserForward') return 1;
  if (event.shiftKey) return;
  if (platform === 'darwin' && event.metaKey && !event.ctrlKey && !event.altKey) {
    if (event.key === '[' || event.code === 'BracketLeft') return -1;
    if (event.key === ']' || event.code === 'BracketRight') return 1;
  }
  if (platform !== 'darwin' && event.altKey && !event.ctrlKey && !event.metaKey) {
    if (event.key === 'ArrowLeft') return -1;
    if (event.key === 'ArrowRight') return 1;
  }
}

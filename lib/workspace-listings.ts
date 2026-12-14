import { groupSavedReviews, matchingSaved, savedLibrary, type SavedFilter } from './saved-library';
import { DEFAULT_QUEUE_FILTERS, normalizeQueueFilters, matchesQueueFilters, type QueueFilters } from './queue-filters';
import type { MergeStates } from './merge-conflicts';
import { isMutedReview } from './muted-prs';
import type { HomeLocation } from './navigation-history';
import type { ReviewHistoryEntry } from './types';
import type { WorkbenchQueue } from './workbench';
import type { WorkspaceTabEntry } from './workspace-tabs';
import type { SearchDestination } from './command-search';

type Listing = { kind: 'queue' | 'saved' | 'muted' | 'snoozed' | 'overview' | 'triage'; filters: QueueFilters; query: string; savedFilter?: SavedFilter; savedRepo?: string };
export type WorkspaceListingRequest = Listing | { destination: Extract<SearchDestination, { kind: 'home' }> };
export interface WorkspaceListingCount {
  count: number;
  unread: boolean;
}
const fromHome = (home: Pick<HomeLocation, 'savedView' | 'muted' | 'snoozed' | 'overview' | 'triage' | 'filters' | 'savedQuery' | 'savedFilter' | 'savedRepo'>): Listing => ({
  kind: home.triage ? 'triage' : home.overview ? 'overview' : home.muted ? 'muted' : home.snoozed ? 'snoozed' : home.savedView ? 'saved' : 'queue',
  filters: home.filters,
  query: home.savedQuery,
  ...(home.savedView ? { savedFilter: home.savedFilter, savedRepo: home.savedRepo } : {}),
});
/** Only listing metadata: scroll updates must not recalculate every background filter. */
export function workspaceListingRequest(tab: WorkspaceTabEntry): WorkspaceListingRequest | undefined {
  if (tab.section === 'settings') return;
  const request = listingRequest(tab);
  // A home tab that names no list shows what the window chose for it: the Overview or the queue (lib/home-tab.ts).
  if (request && 'destination' in request && tab.homeDefault === 'overview') {
    const d = request.destination;
    if (!d.section && !d.repo && !d.viewId) return { destination: { ...d, section: 'overview' } };
  }
  return request;
}
function listingRequest(tab: WorkspaceTabEntry): WorkspaceListingRequest | undefined {
  if (tab.location)
    return tab.location.page === 'home' && !tab.location.home.item ? fromHome(tab.location.home) : undefined;
  const initial = tab.initial;
  if (!initial) return { destination: { kind: 'home' } };
  if (initial.kind === 'location')
    return initial.location.page === 'home' && !initial.location.home.item
      ? fromHome(initial.location.home)
      : undefined;
  if (initial.kind === 'restore') {
    const saved = initial.saved;
    if (saved.reviewId || saved.home?.subjectId || saved.destination?.url) return;
    if (saved.home) return fromHome(saved.home);
    return { destination: saved.destination ?? { kind: 'home' } };
  }
  if (initial.kind === 'home' && !initial.subject && !initial.url)
    return { destination: { kind: 'home', section: initial.section, repo: initial.repo, viewId: initial.viewId } };
}
/** The tab shows the Overview, or will when it is first shown. */
export function isOverviewTab(tab: WorkspaceTabEntry): boolean {
  const request = workspaceListingRequest(tab);
  if (!request) return false;
  return 'kind' in request ? request.kind === 'overview' : request.destination.section === 'overview';
}
function resolveListing(request: WorkspaceListingRequest, queue: WorkbenchQueue): Listing | undefined {
  if ('kind' in request) return request;
  const target = request.destination;
  let filters = normalizeQueueFilters(queue.filters);
  if (target.viewId) {
    const view = queue.savedViews?.views.find((view) => view.id === target.viewId);
    return view ? { kind: 'queue', filters: view.draft, query: '' } : undefined;
  }
  if (target.repo) filters = normalizeQueueFilters({ repo: target.repo });
  else if (target.section && target.section !== 'saved' && target.section !== 'muted' && target.section !== 'snoozed' && target.section !== 'triage') {
    filters = {
      ...filters,
      involvement:
        target.section === 'response' ? 'response' : filters.involvement === 'response' ? 'all' : filters.involvement,
      starredOnly: target.section === 'starred',
      attention: target.section === 'updated' || target.section === 'requested' ? target.section : 'all',
      kind: target.section === 'stacks' ? 'stack' : 'all',
    };
  }
  return {
    kind: target.section === 'overview' ? 'overview' : target.section === 'triage' ? 'triage' : target.section === 'saved' ? 'saved' : target.section === 'muted' ? 'muted' : target.section === 'snoozed' ? 'snoozed' : 'queue',
    filters,
    query: '',
  };
}
export function countWorkspaceListing(
  request: WorkspaceListingRequest,
  queue: WorkbenchQueue,
  history: ReviewHistoryEntry[],
  login: string,
  now = Date.now(),
  /** Loaded merge states, for listings with the merge filter. */
  merge?: MergeStates,
  /**
   * Triage's open steps for today (lib/triage-store.ts, `triageCount`): the one count of work to do, so the Overview
   * and Triage tabs and the sidebar's Triage badge always agree. Undefined until a page has counted today's steps.
   */
  openSteps?: number,
  openedVersion: (subject: string) => string | undefined = () => undefined
): WorkspaceListingCount | undefined {
  const listing = resolveListing(request, queue);
  if (!listing) return;
  // The Overview and Triage count the same work: Triage's open steps, as the sidebar's Triage badge shows them. With
  // none, or before a page has counted them, the title has no count.
  if (listing.kind === 'overview' || listing.kind === 'triage') return openSteps ? { count: openSteps, unread: false } : undefined;
  // Lists count what they show: one per row, a stack once, as the sidebar and the list's "N of M items" do.
  const urls = new Set<string>();
  const unread = new Set<string>();
  const isUnread = (url: string, fallback = false) => {
    const state = queue.readStates?.[url];
    return state ? state.unread.length > 0 : fallback;
  };
  const add = (url: string, fallback = false) => {
    urls.add(url);
    if (isUnread(url, fallback)) unread.add(url);
  };
  if (listing.kind === 'muted') {
    for (const entry of queue.mutedPrs ?? []) add(entry.member.url);
  } else if (listing.kind === 'snoozed') {
    for (const entry of queue.snoozedPrs ?? []) add(entry.member.url);
  } else if (listing.kind === 'saved') {
    const muted = new Set(queue.mutedPrs?.map((entry) => entry.member.url));
    const groups = groupSavedReviews(history.filter(entry => !isMutedReview(entry, muted)));
    const stars = new Set(queue.starredPrs?.map(one => one.member.url));
    const library = savedLibrary(groups, [...queue.items, ...(queue.starredItems ?? [])], stars, openedVersion);
    for (const entry of matchingSaved(library.rows, listing.savedFilter ?? 'All', listing.savedRepo ?? 'all', listing.query).values()) {
      urls.add(entry.id);
      const members = entry.snapshot?.subject.members.map((member) => member.url) ?? [entry.prUrl];
      if (members.some((url) => isUnread(url, entry.unread))) unread.add(entry.id);
    }
  } else {
    const filters = listing.filters;
    for (const item of filters.starredOnly ? (queue.starredItems ?? []) : queue.items) {
      const unreadUrls = item.subject.members
        .filter((member) => isUnread(member.url, item.unreadUrls?.includes(member.url)))
        .map((member) => member.url);
      if (!matchesQueueFilters({ ...item, unreadUrls }, filters, now, login, merge)) continue;
      // Keep stack-level criteria, but a row counts only when one of its PRs matches every PR filter; it is unread
      // when one of those PRs is.
      const matching = item.subject.members.filter((member) =>
        matchesQueueFilters(
          { ...item, unreadUrls, subject: { ...item.subject, members: [member] } },
          { ...filters, explanation: 'all' },
          now,
          login,
          merge
        )
      );
      if (!matching.length) continue;
      urls.add(item.subject.id);
      if (matching.some((member) => unreadUrls.includes(member.url))) unread.add(item.subject.id);
    }
  }
  return { count: urls.size, unread: unread.size > 0 };
}
/** A list the sidebar or the Review queue's views name, by its section. */
export type QueueSection = 'all' | 'starred' | 'requested' | 'response' | 'updated' | 'stacks' | 'other';
/**
 * A section's total rows (#690): what its sidebar badge and its view button show, and the M of the list's "N of M
 * items". Transient filters (search, repositories, unread, involvement, the Filters panel) never change it; a stack
 * counts once. The section's own criteria are the only filters applied.
 */
export function sectionTotal(section: QueueSection, queue: WorkbenchQueue, login: string, now = Date.now(), merge?: MergeStates): number {
  const filters: QueueFilters = {
    ...DEFAULT_QUEUE_FILTERS,
    starredOnly: section === 'starred',
    attention: section === 'requested' || section === 'updated' || section === 'other' ? section : 'all',
    involvement: section === 'response' ? 'response' : 'all',
    kind: section === 'stacks' ? 'stack' : 'all',
  };
  return countWorkspaceListing({ kind: 'queue', filters, query: '' }, queue, [], login, now, merge)?.count ?? 0;
}
export function workspaceTabTitle(tab: WorkspaceTabEntry, listing?: WorkspaceListingCount) {
  return listing ? `${tab.title} (${listing.count})` : tab.title;
}

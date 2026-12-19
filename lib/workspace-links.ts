import { parseGitHubUrl, prUrl, type DeepLinkTarget } from './deep-link';
import { routeDeepLink } from './deep-link-routing';
import type { WorkspaceTarget, WorkspaceTabsState } from './workspace-tabs';
import type { WorkbenchQueue } from './workbench';

type Click = Pick<MouseEvent, 'type' | 'currentTarget' | 'defaultPrevented' | 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'preventDefault' | 'stopPropagation'>;
type Open = (target: WorkspaceTarget, background: boolean) => void;

function opensTab(event: Click) {
  if (event.defaultPrevented || event.altKey) return false;
  return event.type === 'auxclick' ? event.button === 1 : event.button === 0 && (event.metaKey || event.ctrlKey);
}

function follow(event: Click, open: Open, target: WorkspaceTarget) {
  event.preventDefault();
  event.stopPropagation();
  open(target, !event.shiftKey);
}

/** For controls with a richer destination than a URL, such as a search hit inside an explanation. */
export function tabLink(
  tabs: { open: Open } | null,
  target: WorkspaceTarget | (() => WorkspaceTarget) | undefined,
  onOpen?: () => void
) {
  if (!tabs || !target) return {};
  const capture = (event: Click) => {
    if (!opensTab(event)) return;
    // A disabled control opens nothing, as the document listener below decides for links.
    const control = event.currentTarget as { matches?: (selector: string) => boolean } | null;
    if (control?.matches?.(':disabled,[aria-disabled="true"]')) return;
    follow(event, tabs.open, typeof target === 'function' ? target() : target);
    onOpen?.();
  };
  return { onClickCapture: capture, onAuxClickCapture: capture };
}

/**
 * Where a new tab for `target` lands: the place a plain click opens through `openTarget`, with its tab, thread, check
 * and focus (first unviewed file or merge action). A GitHub URL keeps only the PR and tab.
 */
export function linkDestination(target: DeepLinkTarget, queue: Pick<WorkbenchQueue, 'items' | 'starredItems' | 'stacks'>): WorkspaceTarget {
  return routeDeepLink(target, { tabs: [], active: '' }, queue).destination;
}

/**
 * Capture before Markdown, badge copy and PR preview handlers, including in portals.
 * Only explicit PR controls and supported GitHub links opt in. Normal clicks stay with
 * their original handlers. Ignore the route's reuse decision: this gesture always asks
 * for a separate tab, even for the PR already on screen.
 */
export function listenForWorkspaceLinks(
  doc: Document,
  open: Open,
  state: () => WorkspaceTabsState,
  queue: () => Pick<WorkbenchQueue, 'items' | 'starredItems' | 'stacks'>
) {
  const capture = (event: MouseEvent) => {
    if (!opensTab(event) || !doc.defaultView || !(event.target instanceof doc.defaultView.Element)) return;
    const link = event.target.closest<HTMLElement>('a[href],button[data-pr-link]');
    if (!link || link.matches(':disabled,[aria-disabled="true"],[download]')) return;
    const href = link.getAttribute('href') ?? link.dataset.prLink;
    if (!href) return;
    const target = parseGitHubUrl(href);
    if (target?.kind !== 'pr' && target?.kind !== 'queue' && target?.kind !== 'conflicts') return;
    if (target.kind === 'pr') {
      if (link.hasAttribute('data-pr-stack')) target.scope = 'stack';
      if (link.hasAttribute('data-pr-notes')) target.tab = 'notes';
      if (link.hasAttribute('data-pr-unviewed')) target.focus = 'unviewed-file';
    }
    const { destination } = routeDeepLink(target, state(), queue());
    if (target.kind === 'pr' && link.dataset.prFile && destination.kind === 'home' && destination.open) {
      destination.open.file = { url: prUrl(target.pr), path: link.dataset.prFile };
    }
    follow(event, open, destination);
  };
  doc.addEventListener('click', capture, true);
  doc.addEventListener('auxclick', capture, true);
  return () => {
    doc.removeEventListener('click', capture, true);
    doc.removeEventListener('auxclick', capture, true);
  };
}

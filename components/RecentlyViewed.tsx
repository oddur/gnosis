import { useWorkspaceNavigation } from '../lib/workspace-navigation';
import { tabLink } from '../lib/workspace-links';
import { createContext, useContext, useState, useSyncExternalStore } from 'react';
import { Search, Trash2, X } from 'lucide-react';
import { recentDescription, searchRecent } from '../lib/recently-viewed';
import { Popover } from 'radix-ui';
import { WorkspaceIcon } from './WorkspaceIcon';
import { SubjectIcon } from './SubjectIcon';
import { WorkbenchIcon } from './WorkbenchIcon';
import type { RecentlyViewedStore, RecentVisit } from '../lib/recently-viewed';
import { PrStateIcon } from './PrStateIcon';
import { useIntent } from '../lib/use-predictions';
import { openIntent, reviewIntent } from '../lib/navigation-graph';

interface HistoryContext {
  store: RecentlyViewedStore;
  open: (visit: RecentVisit) => Promise<void>;
}
export const RecentlyViewedContext = createContext<HistoryContext | null>(null);
export function RecentlyViewed() {
  const context = useContext(RecentlyViewedContext);
  return context ? <HistoryMenu {...context} /> : null;
}
function HistoryMenu({ store, open }: HistoryContext) {
  const tabs = useWorkspaceNavigation();
  const { entries, error } = useSyncExternalStore(store.subscribe, store.snapshot);
  const [visible, setVisible] = useState(false);
  const [failure, setFailure] = useState('');
  const [pending, setPending] = useState(false);
  const [query, setQuery] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const matches = searchRecent(entries, query);
  const intent = useIntent('recently-viewed');
  return (
    <Popover.Root
      open={visible}
      onOpenChange={(next) => {
        setVisible(next);
        if (next) { setFailure(''); setQuery(''); setConfirmClear(false); }
        else intent.leave();
      }}
    >
      <Popover.Trigger asChild>
        <button
          className="workbench-icon recent-history-trigger"
          aria-label="Recently viewed"
          title="Recently viewed"
          disabled={pending}
        >
          <WorkbenchIcon name="history" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="recent-history-menu"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
              event.preventDefault();
              event.currentTarget.querySelector<HTMLButtonElement>('.recent-history-item')?.click();
            }
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('input,button:not([disabled])')];
            const index = controls.indexOf(document.activeElement as HTMLElement);
            controls[(index + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) % controls.length]?.focus();
          }}
          onOpenAutoFocus={event => {
            const input = (event.target as HTMLElement).querySelector('input');
            if (input) { event.preventDefault(); input.focus(); }
          }}
          aria-label="Recently viewed"
        >
          <div className="recent-history-heading">
            <strong>Recently viewed</strong>
            <Popover.Close className="workbench-icon" aria-label="Close recently viewed"><X size={15} /></Popover.Close>
          </div>
          {!!entries.length && <label className="queue-search">
            <Search size={15} /><input type="search" aria-label="Search recent pages" placeholder="Search recent pages…"
              value={query} onChange={event => setQuery(event.target.value)} />
          </label>}
          {matches.length ? (
            <div className="recent-history-list">
              {matches.map((entry) => {
                const home = entry.location.page === 'home' ? entry.location.home : undefined;
                const subject = home?.item?.subject;
                const member = subject?.members[0];
                return (
                  <button
                    key={entry.id}
                    {...intent.handlers(subject ? openIntent(subject.id, subject.members)
                      : entry.location.page === 'review' ? reviewIntent(entry.location.reviewId) : null)}
                    className="recent-history-item"
                    {...tabLink(pending ? null : tabs, { kind: 'location', location: entry.location }, () => setVisible(false))}
                    title={[entry.label, entry.title, entry.detail].filter(Boolean).join(' · ')}
                    onClick={(event) => {
                      event.preventDefault();
                      if (pending) return;
                      setPending(true);
                      void open(entry)
                        .then(() => setVisible(false))
                        .catch((e: unknown) => setFailure(e instanceof Error ? e.message : String(e)))
                        .finally(() => setPending(false));
                    }}
                  >
                    {subject?.kind === 'stack' ? (
                      <SubjectIcon kind="stack" />
                    ) : member ? (
                      <PrStateIcon pr={member} size={17} className="queue-pr-icon" />
                    ) : entry.location.page === 'review' ? (
                      <WorkspaceIcon tab="explanation" />
                    ) : (
                      <WorkbenchIcon name={home?.viewId ? 'savedView' : 'queue'} />
                    )}
                    <span className="recent-history-copy">
                      <span className="recent-history-name">{entry.title}</span>
                      <span className="recent-history-detail">{recentDescription(entry)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="recent-history-empty">{entries.length ? 'No matching pages' : 'PRs, stacks, and views you open will appear here.'}</p>
          )}
          {(error || failure) && (
            <p className="recent-history-error" role="alert">
              {failure || error}
            </p>
          )}
          {error && (
            <button className="recent-history-action" onClick={() => store.retry()}>Retry saving history</button>
          )}
          {!!entries.length && <div className="recent-history-footer">
            {confirmClear ? <>
              <p>Clear recent pages? Saved reviews will stay in your library.</p>
              <button className="recent-history-action" onClick={() => setConfirmClear(false)}>Cancel</button>
              <button className="recent-history-action text-destructive" onClick={() => {
                setQuery('');
                setConfirmClear(false);
                store.clear();
              }}>Clear history</button>
            </> : <button className="recent-history-action" onClick={() => setConfirmClear(true)}>
              <Trash2 size={14} /> Clear recently viewed
            </button>}
          </div>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

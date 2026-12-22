import { useWorkspaceNavigation } from '../lib/workspace-navigation';
import { tabLink } from '../lib/workspace-links';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  GitPullRequestDraft,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { Preferences, PrSearchResult, PrStatus } from '../lib/types';
import type { Provider } from '../lib/models';
import type { ReviewMember } from '../lib/workbench';
import {
  filterPickerPRs,
  pickerPRs,
  pullRequestLink,
  repositoryChoices,
  type PickerPR,
  type PickerRole,
} from '../lib/open-review';
import { timeAgo } from '../lib/utils';
import { repositoryKey } from '../lib/repository-settings';
import { useRepositorySettings } from '../lib/use-repository-settings';
import { RepositoryMark } from './RepositoryAppearance';
import { LocalReviewForm } from './LocalReviewForm';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import './OpenReviewDialog.css';

const tasks = {
  pr: { name: 'Open PR', title: 'Open a pull request', icon: GitPullRequest },
  repos: { name: 'Repositories', title: 'Choose repositories', icon: BookOpen },
  local: { name: 'Local diff', title: 'Review local changes', icon: FolderGit2 },
};
export type ReviewTask = keyof typeof tasks;

interface Props {
  task: ReviewTask;
  onTask: (task?: ReviewTask) => void;
  members: ReviewMember[];
  statuses: Partial<Record<string, PrStatus>>;
  repositories: string[];
  onApply: (repos: string[]) => void;
  authenticated: boolean;
  onAccount: () => void;
  initialUrl: string;
  inputRef: RefObject<HTMLInputElement | null>;
  opening: boolean;
  error: string;
  clearError: () => void;
  onOpen: (url: string) => void;
  prefs: Preferences;
  settingsOpen: boolean;
  onSetup: () => void;
  onLocal: (url: string, tools: boolean, provider?: Provider) => void;
}

function Repo({ name }: { name: string }) {
  const { settings } = useRepositorySettings();
  return <RepositoryMark repo={name} settings={settings[repositoryKey(name)]} />;
}

function Details({ pr, status }: { pr: PickerPR; status?: PrStatus }) {
  const m = pr.member;
  const checks =
    status && !status.stale && status.headSha && status.headSha === m?.headSha && !status.ciError
      ? status.ciConclusion
      : undefined;
  return (
    <>
      <div className="or-scope">
        <Repo name={pr.repo} /> #{pr.number}
      </div>
      <h3>{pr.title}</h3>
      {m?.description && <p className="or-description">{m.description}</p>}
      {m && (
        <div className="or-branches">
          <GitBranch size={14} />
          <code>{m.baseBranch}</code>
          <ArrowLeft size={13} />
          <code>{m.headBranch}</code>
        </div>
      )}
      <dl>
        <dt>Author</dt>
        <dd>@{pr.author}</dd>
        <dt>Status</dt>
        <dd>{m?.merged ? 'Merged' : m?.state === 'closed' ? 'Closed' : pr.isDraft ? 'Draft' : 'Open'}</dd>
        <dt>Review</dt>
        <dd>
          {
            { author: 'By me', assigned: 'Assigned to me', 'review-requested': 'Requested', watched: 'Watching' }[
              pr.role
            ]
          }
        </dd>
        <dt>Checks</dt>
        <dd>
          {checks
            ? { success: 'Passed', failure: 'Failed', pending: 'Pending', neutral: 'Neutral' }[checks]
            : 'Not loaded'}
        </dd>
        {m?.changedFileCount != null && (
          <>
            <dt>Changes</dt>
            <dd>
              {m.changedFileCount} {m.changedFileCount === 1 ? 'file' : 'files'}
              {m.additions != null && m.deletions != null && (
                <span className="or-stats">
                  <span>+{m.additions}</span> −{m.deletions}
                </span>
              )}
            </dd>
          </>
        )}
      </dl>
      <p>Opening the overview won’t run AI or submit a review.</p>
    </>
  );
}

export function OpenReviewDialog(props: Props) {
  const { task, onTask, members, opening, authenticated, inputRef } = props;
  const [query, setQuery] = useState(props.initialUrl);
  const [role, setRole] = useState<PickerRole>('All');
  const [repo, setRepo] = useState('');
  const [activeUrl, setActiveUrl] = useState('');
  const [repoQuery, setRepoQuery] = useState('');
  const [original] = useState(() => [...new Set(props.repositories.map((r) => r.toLowerCase()))]);
  const [chosen, setChosen] = useState(original);
  const [onlySelected, setOnlySelected] = useState(false);
  const [repoKey, setRepoKey] = useState('');
  const [personal, setPersonal] = useState<PrSearchResult[]>([]);
  const [search, setSearch] = useState<'idle' | 'loading' | 'error'>('idle');
  const tabs = useWorkspaceNavigation();
  const [retry, setRetry] = useState(0);
  const [visitedLocal, setVisitedLocal] = useState(task === 'local');
  const pr = task === 'pr';
  const local = task === 'local';
  const close = () => {
    if (!opening) onTask();
  };
  const { title, icon: Icon } = tasks[task];
  const list = useRef<HTMLDivElement>(null);
  const [visitedPR, setVisitedPR] = useState(pr);
  useEffect(() => {
    if (!visitedPR || !authenticated) return;
    let active = true;
    setSearch('loading');
    void window.electronAPI.searchPullRequests().then(
      (result) => {
        if (active) {
          setPersonal(result ?? []);
          setSearch('idle');
        }
      },
      () => {
        if (active) setSearch('error');
      }
    );
    return () => {
      active = false;
    };
  }, [visitedPR, authenticated, retry]);

  const queue = useMemo(() => pickerPRs(members, []), [members]);
  const all = useMemo(() => (personal.length ? pickerPRs(members, personal) : queue), [members, personal, queue]);
  const repos = useMemo(() => [...new Set(all.map((item) => item.repo))].sort(), [all]);
  const filtered = useMemo(() => filterPickerPRs(all, query, role, repo), [all, query, role, repo]);
  const choices = useMemo(
    () => repositoryChoices(queue, chosen, repoQuery).filter((r) => !onlySelected || r.selected),
    [queue, chosen, repoQuery, onlySelected]
  );
  const link = pullRequestLink(query);
  const invalid = /^https?:/i.test(query.trim()) && !link;
  const selected = filtered.find((item) => item.url === activeUrl) ?? filtered[0];
  const current = choices.find((item) => item.key === repoKey) ?? choices[0];
  const linkProps = (url?: string) => tabLink(opening ? null : tabs, url ? { kind: 'home', url } : undefined, close);
  const target = invalid ? undefined : (link?.url ?? selected?.url);
  const toggle = (key: string) => {
    setRepoKey(key);
    setChosen((prev) => (prev.includes(key) ? prev.filter((r) => r !== key) : [...prev, key]));
  };
  const updateQuery = (text: string) => {
    props.clearError();
    if (pr) {
      setQuery(text);
      setActiveUrl('');
    } else {
      setRepoQuery(text);
      setRepoKey('');
    }
  };
  const reset = () => {
    updateQuery('');
    if (pr) {
      setRole('All');
      setRepo('');
    } else setOnlySelected(false);
    inputRef.current?.focus();
  };
  useEffect(() => {
    if (!local) inputRef.current?.focus();
    else document.getElementById('local-repo-path')?.focus();
  }, [task, inputRef, local]);
  const active = pr ? selected?.url : current?.key;
  useEffect(() => {
    list.current?.querySelector('.or-row.active')?.scrollIntoView({ block: 'nearest' });
  }, [active, task, query, repoQuery, role, repo, onlySelected]);

  function navigate(e: KeyboardEvent<HTMLInputElement>) {
    if (opening || e.nativeEvent.isComposing) return;
    if (!pr && e.key === 'Enter') {
      e.preventDefault();
      if (current) toggle(current.key);
      return;
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const keys = pr ? filtered.map((item) => item.url) : choices.map((item) => item.key);
    if (!keys.length) return;
    const i = keys.indexOf(active ?? '') + (e.key === 'ArrowUp' ? -1 : 1);
    (pr ? setActiveUrl : setRepoKey)(keys[Math.min(keys.length - 1, Math.max(i, 0))]);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="open-review"
        showCloseButton={false}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (inputRef.current ?? document.getElementById('local-repo-path'))?.focus();
        }}
      >
        <header className="or-header">
          <DialogTitle>
            <Icon size={16} />
            {title}
          </DialogTitle>
          <DialogDescription className="sr-only">
            Open a PR, filter the queue by repository or compare local Git refs.
          </DialogDescription>
          <div className="or-tabs">
            {(Object.keys(tasks) as ReviewTask[]).map((key) => {
              const TabIcon = tasks[key].icon;
              return (
                <button
                  type="button"
                  key={key}
                  aria-pressed={key === task}
                  disabled={opening}
                  onClick={() => {
                    if (key === 'local') setVisitedLocal(true);
                    if (key === 'pr') setVisitedPR(true);
                    onTask(key);
                  }}
                >
                  <TabIcon size={14} />
                  {tasks[key].name}
                </button>
              );
            })}
          </div>
          <button type="button" className="or-icon" aria-label="Close" disabled={opening} onClick={close}>
            <X size={15} />
          </button>
        </header>
        {visitedLocal && (
          <LocalReviewForm
            open={local}
            onClose={close}
            onSubmit={props.onLocal}
            onSetup={props.onSetup}
            prefs={props.prefs}
            settingsOpen={props.settingsOpen}
          />
        )}
        {!local && (
          <form
            className={pr ? 'or-form queue-url' : 'or-form'}
            onSubmit={(e) => {
              e.preventDefault();
              if (pr) {
                if (target && !opening) props.onOpen(target);
              } else if (chosen.length <= 100) props.onApply(chosen);
            }}
          >
            <div className="or-body">
              <div className="or-choices">
                <div className="or-search">
                  <Search size={16} />
                  <input
                    ref={inputRef}
                    readOnly={opening}
                    spellCheck={false}
                    value={pr ? query : repoQuery}
                    aria-label={pr ? 'Pull request URL' : 'Search repositories'}
                    placeholder={
                      pr ? 'Paste a PR URL, or search by title, author or #' : 'Search or enter owner/repository'
                    }
                    onChange={(e) => updateQuery(e.target.value)}
                    onKeyDown={navigate}
                    aria-invalid={pr && !!(invalid || props.error)}
                    aria-describedby={pr && props.error ? 'open-review-error' : undefined}
                  />
                  {(pr ? query : repoQuery) && (
                    <button
                      className="or-icon"
                      type="button"
                      aria-label="Clear search"
                      disabled={opening}
                      onClick={() => {
                        updateQuery('');
                        inputRef.current?.focus();
                      }}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                <div className="or-tools">
                  {pr ? (
                    <>
                      {(['All', 'Requested', 'By me'] as const).map((value) => (
                        <button
                          type="button"
                          key={value}
                          aria-pressed={role === value}
                          onClick={() => {
                            setRole(value);
                            setActiveUrl('');
                            inputRef.current?.focus();
                          }}
                        >
                          {value}
                        </button>
                      ))}
                      <select
                        aria-label="Limit PRs to repository"
                        value={repo}
                        onChange={(e) => {
                          setRepo(e.target.value);
                          setActiveUrl('');
                        }}
                      >
                        <option value="">All repos</option>
                        {repos.map((name) => (
                          <option key={name}>{name}</option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <>
                      <button type="button" aria-pressed={!onlySelected} onClick={() => setOnlySelected(false)}>
                        All repositories
                      </button>
                      <button type="button" aria-pressed={onlySelected} onClick={() => setOnlySelected(true)}>
                        Selected · {chosen.length}
                      </button>
                      <button
                        type="button"
                        className="ml-auto"
                        onClick={() => {
                          setChosen(original);
                          reset();
                        }}
                      >
                        Reset
                      </button>
                    </>
                  )}
                </div>
                <div className="or-list" ref={list}>
                  {pr && props.error && (
                    <div role="alert" id="open-review-error">
                      {props.error}{' '}
                      <button type="button" onClick={props.onAccount}>
                        Check GitHub access
                      </button>
                    </div>
                  )}
                  {pr && !link && !invalid && (!authenticated || search === 'error') && (
                    <p role="status">
                      {authenticated ? 'GitHub search failed. ' : 'Sign in to search GitHub. '}
                      <button type="button" onClick={authenticated ? () => setRetry((n) => n + 1) : props.onAccount}>
                        {authenticated ? 'Retry search' : 'Sign in'}
                      </button>
                    </p>
                  )}
                  {pr && invalid ? (
                    <p role="alert">Use a GitHub pull request link like https://github.com/owner/repo/pull/123.</p>
                  ) : pr && link && !selected ? (
                    <p>Press Enter to load this pull request from GitHub.</p>
                  ) : (pr ? !filtered.length : !choices.length) ? (
                    <p role="status">
                      {pr && search === 'loading' ? (
                        'Finding your pull requests…'
                      ) : (
                        <>
                          No matches.{' '}
                          <button type="button" onClick={reset}>
                            Clear filters
                          </button>
                        </>
                      )}
                    </p>
                  ) : pr ? (
                    filtered.map((item) => {
                      const RowIcon = item.isDraft ? GitPullRequestDraft : GitPullRequest;
                      return (
                        <button
                          type="button"
                          key={item.url}
                          {...linkProps(item.url)}
                          aria-pressed={item === selected}
                          className={`or-row${item === selected ? ' active' : ''}`}
                          disabled={opening}
                          onClick={() => {
                            setActiveUrl(item.url);
                            inputRef.current?.focus();
                          }}
                          onDoubleClick={() => props.onOpen(item.url)}
                        >
                          <RowIcon size={16} />
                          <span>
                            <strong>{item.title}</strong>
                            <small>
                              {item.repo} #{item.number} · @{item.author}
                              {item.role === 'review-requested' && ' · Requested'}
                            </small>
                          </span>
                          <small>
                            {item.isDraft && 'Draft · '}
                            {timeAgo(item.updatedAt)}
                          </small>
                        </button>
                      );
                    })
                  ) : (
                    choices.map((item) => (
                      <button
                        type="button"
                        key={item.key}
                        aria-pressed={item.selected}
                        className={`or-row${current === item ? ' active' : ''}`}
                        onClick={() => {
                          toggle(item.key);
                          inputRef.current?.focus();
                        }}
                      >
                        <span className="or-check">{item.selected && <Check size={13} />}</span>
                        <span>
                          <Repo name={item.name} />
                          <small>
                            {item.count} {item.count === 1 ? 'PR' : 'PRs'} in queue
                          </small>
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
              <div className="or-preview" aria-live="polite">
                {pr ? (
                  selected && !invalid ? (
                    <Details pr={selected} status={props.statuses[selected.url]} />
                  ) : link ? (
                    <>
                      <div className="or-scope">
                        <Repo name={link.repo} /> #{link.number}
                      </div>
                      <h3>Open by URL</h3>
                      <p>Gnosis will fetch the overview when you open this PR.</p>
                    </>
                  ) : (
                    <p>Select a pull request or paste a GitHub URL to open its overview.</p>
                  )
                ) : (
                  <>
                    <div className="or-selected">
                      <h3>{chosen.length} selected</h3>
                      {!!chosen.length && (
                        <button type="button" onClick={() => setChosen([])}>
                          Clear all
                        </button>
                      )}
                    </div>
                    <div className="or-tags">
                      {chosen.map((name) => (
                        <div key={name}>
                          <Repo name={name} />
                          <button
                            className="or-icon"
                            type="button"
                            aria-label={`Remove ${name}`}
                            onClick={() => toggle(name)}
                          >
                            <X size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                    <dl>
                      <dt>PRs in scope</dt>
                      <dd>
                        {queue.filter((item) => !chosen.length || chosen.includes(item.repo.toLowerCase())).length}
                      </dd>
                      <dt>Added</dt>
                      <dd>{chosen.filter((key) => !original.includes(key)).length}</dd>
                      <dt>Removed</dt>
                      <dd>{original.filter((key) => !chosen.includes(key)).length}</dd>
                    </dl>
                    <p>
                      {chosen.length > 100
                        ? 'Choose up to 100 repositories.'
                        : 'This filters your queue. Clear the selection to show all repositories.'}
                    </p>
                  </>
                )}
              </div>
            </div>
            <footer className="or-footer">
              <span>
                {pr ? (
                  <>
                    {search === 'loading' && !link && <RefreshCw size={13} className="animate-spin" />} <kbd>↑</kbd>
                    <kbd>↓</kbd> Select <kbd>↵</kbd> Open
                  </>
                ) : chosen.length ? (
                  `${chosen.length} selected`
                ) : (
                  'All repositories'
                )}
              </span>
              <Button type="button" variant="ghost" size="sm" disabled={opening} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" size="sm" {...linkProps(pr ? target : undefined)} disabled={pr ? opening || !target : chosen.length > 100}>
                {pr ? (opening ? 'Opening…' : 'Open this PR') : 'Apply'}
              </Button>
            </footer>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

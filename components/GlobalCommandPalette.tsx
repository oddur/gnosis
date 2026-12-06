import { LoadingIndicator } from './LoadingState';
import { SourceBadges } from './EntityBadge';
import { GitHubAuthor } from './GitHubAuthor';
import { subjectIcons, workbenchIcons, workspaceSections } from '../lib/interface-icons';
import { FileTypeIcon } from './FileTypeIcon';
import { commandRecents as recentIds, rememberCommandDestination as remember } from '../lib/command-recents';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useIntent } from '../lib/use-predictions';
import { destinationIntent } from '../lib/navigation-graph';
import { destinationKey } from '../lib/navigation-predictor';
import {
  ArrowRight,
  ChevronRight,
  Command as CommandIcon,
  FileCode2,
  GitPullRequest,
  Loader2,
  Search,
  ExternalLink,
} from 'lucide-react';
import { Command, CommandInput, CommandList, CommandGroup, CommandItem } from './ui/command';
import { toast } from './ui/toast';
import { commandRunner, createAfterClose, focusUnclaimed } from '../lib/after-close';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './ui/dialog';
import { Button } from './ui/button';
import type { AppCommand } from '../lib/command-center';
import type { SearchDestination, SearchDocument, SearchHit } from '../lib/command-search';
import type { LocalSearchResponse } from '../src/command-search-service';
import type { PrSearchResult } from '../lib/types';
import { PrStateIcon } from './PrStateIcon';

const icons = {
  pr: subjectIcons.pr,
  stack: subjectIcons.stack,
  briefing: workbenchIcons.briefing,
  topic: workspaceSections.explanation.icon,
  file: FileCode2,
  insight: workbenchIcons.insight,
  comment: workbenchIcons.chat,
  explainer: workbenchIcons.diagram,
  view: workbenchIcons.savedView,
  repository: subjectIcons.repository,
} satisfies Record<SearchDocument['kind'], typeof GitPullRequest>;
/** Each kind in words, as the rest of the app writes it: "PR", never the CSS-capitalised "Pr" (#690). */
const KIND_LABEL = {
  pr: 'PR',
  stack: 'Stack',
  briefing: 'Briefing',
  topic: 'Topic',
  file: 'File',
  insight: 'Insight',
  comment: 'Comment',
  explainer: 'Interactive diagram',
  view: 'Saved view',
  repository: 'Repository',
} satisfies Record<SearchDocument['kind'], string>;
const HistoryIcon = workbenchIcons.history;
function CommandActionIcon({ command, size = 16 }: { command: AppCommand; size?: number }) {
  const Icon = command.icon ?? CommandIcon;
  return <Icon size={size} aria-hidden="true" />;
}
function Highlight({ text, query }: { text: string; query: string }) {
  const tokens = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!tokens.length) return <>{text}</>;
  const expression = new RegExp(`(${tokens.join('|')})`, 'ig');
  return <>{text.split(expression).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}</>;
}
export function GlobalCommandPalette({
  open,
  onClose,
  commands,
  navigate,
}: {
  open: boolean;
  onClose: () => void;
  commands: AppCommand[];
  navigate: (destination: SearchDestination) => Promise<void>;
}) {
  const [query, setQuery] = useState(''),
    [value, setValue] = useState(''),
    [result, setResult] = useState<LocalSearchResponse | null>(null);
  const [pending, setPending] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [localSearchFailed, setLocalSearchFailed] = useState(false);
  const [includeBots, setIncludeBots] = useState(false),
    [expanded, setExpanded] = useState(new Set<string>());
  const [remote, setRemote] = useState<PrSearchResult[] | null>(null),
    [remotePending, setRemotePending] = useState(false);
  const selectionTouched = useRef(false);
  const actionPending = useRef(false);
  /** A command that runs after the palette closes (`AppCommand.afterClose`); a failure shows as a toast. */
  const afterClose = useMemo(
    () => createAfterClose((message) => toast.add({ title: 'Command failed', description: message, type: 'error' })),
    []
  );
  /** The open dialog element: the after-close command belongs to it, so a late close of an earlier one never runs it. */
  const content = useRef<HTMLDivElement>(null);
  const runCommand = commandRunner({
    busy: () => actionPending.current,
    run: (perform) => void run(perform),
    afterClose: {
      set: (perform) => {
        if (content.current) afterClose.set(content.current, perform);
        // No dialog element to wait for: run it once the close has rendered, rather than lose it.
        else setTimeout(() => void afterClose.now(perform), 0);
      },
    },
    close: onClose,
  });
  // Opening again drops a command that has not run yet: it never runs on a later close or behind this opening.
  useEffect(() => {
    if (open) afterClose.opened();
    else afterClose.closed();
  }, [open, afterClose]);
  const remoteInFlight = useRef(false);
  const sequence = useRef(0),
    remoteSequence = useRef(0),
    account = useRef('local'),
    opener = useRef<HTMLElement | null>(null),
    input = useRef<HTMLInputElement>(null);
  const commandOnly = query.trimStart().startsWith('>'),
    term = commandOnly ? query.trimStart().slice(1).trim() : query.trim();
  useEffect(() => {
    if (open) {
      // A quick reopen finds focus on the page or in the closing palette: keep the opener from before.
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body && !active.closest('.global-command-dialog')) opener.current = active;
      requestAnimationFrame(() => input.current?.focus());
      selectionTouched.current = false;
      setQuery('');
      setError('');
      setRemote(null);
      setValue('');
      setExpanded(new Set());
      setIncludeBots(false);
    }
    return () => {
      remoteSequence.current++;
    };
  }, [open]);
  useEffect(() => {
    remoteSequence.current++;
    remoteInFlight.current = false;
    setRemote(null);
    setRemotePending(false);
  }, [open, term, commandOnly]);
  useEffect(() => {
    if (!open) return;
    const id = ++sequence.current;
    setError('');
    setLocalSearchFailed(false);
    if (commandOnly) {
      setPending(false);
      return;
    }
    setPending(true);
    const timer = setTimeout(
      () => {
        void window.electronAPI
          .commandSearch(term, includeBots, recentIds(account.current))
          .then(async (data) => {
            if (id !== sequence.current) return;
            if (account.current !== data.account) {
              account.current = data.account;
              setIncludeBots(false);
              if (!term && recentIds(data.account).length)
                data = await window.electronAPI.commandSearch('', includeBots, recentIds(data.account));
            }
            if (id !== sequence.current) return;
            setResult(data);
            setPending(false);
          })
          .catch((e: unknown) => {
            if (id === sequence.current) {
              setError(e instanceof Error ? e.message : String(e));
              setPending(false);
              setResult(null);
              setLocalSearchFailed(true);
            }
          });
      },
      term ? 70 : 0
    );
    return () => {
      clearTimeout(timer);
      sequence.current++;
    };
  }, [open, term, commandOnly, includeBots, searchAttempt]);
  const filteredCommands = useMemo(
    () =>
      commands
        .filter(
          (c) =>
            !term ||
            term
              .toLowerCase()
              .split(/\s+/)
              .every((t) => `${c.label} ${c.keywords ?? ''}`.toLowerCase().includes(t))
        )
        .slice(0, commandOnly || term ? 30 : 6),
    [commands, term, commandOnly]
  );
  const groups = useMemo(() => {
    const groups = new Map<string, SearchHit[]>();
    for (const hit of !commandOnly && !pending ? (result?.hits ?? []) : []) {
      const group = groups.get(hit.document.groupId) ?? [];
      group.push(hit);
      groups.set(hit.document.groupId, group);
    }
    return [...groups.entries()].slice(0, term ? 120 : 4);
  }, [result, pending, commandOnly, term]);
  const visible = groups.flatMap(([id, hits]) => (expanded.has(id) ? hits : hits.slice(0, 1)));
  const selected =
      visible.find((h) => h.document.id === value) ??
      (value.startsWith('expand:') ? groups.find(([id]) => `expand:${id}` === value)?.[1][0] : undefined),
    selectedCommand = filteredCommands.find((c) => c.id === value);
  const remoteRows = remote?.filter(
    (r) => includeBots || !result?.ignoreBots || !r.author.toLowerCase().startsWith('dependabot')
  );
  const selectedRemote = remoteRows?.find((r) => `remote:${r.url}` === value);
  // The highlighted PR, stack or review is a likely next destination once the selection rests for 150 ms.
  const intent = useIntent('palette');
  const selectedIntent = open && selected ? destinationIntent(selected.document.destination) : null;
  const selectedIntentKey = selectedIntent ? destinationKey(selectedIntent.destination) : '';
  useEffect(() => {
    intent.enter(selectedIntent);
  }, [selectedIntentKey]);
  useEffect(() => {
    const ids = [
      ...visible.map((h) => h.document.id),
      ...groups.filter(([, hits]) => hits.length > 1).map(([id]) => `expand:${id}`),
      ...filteredCommands.map((c) => c.id),
      ...(remoteRows ?? []).map((r) => `remote:${r.url}`),
    ];
    if (!selectionTouched.current || !ids.includes(value)) setValue(ids[0] ?? '');
  }, [visible.map((h) => h.document.id).join('|'), filteredCommands, remote, value]);
  async function run(action: () => void | Promise<void>, doc?: SearchDocument) {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
      if (doc) remember(account.current, doc.id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }
  async function searchGitHub() {
    if (remoteInFlight.current) return;
    remoteInFlight.current = true;
    const id = ++remoteSequence.current;
    setRemotePending(true);
    setError('');
    try {
      const rows = await window.electronAPI.commandGitHubSearch(term);
      if (id === remoteSequence.current) setRemote(rows);
    } catch (e) {
      if (id === remoteSequence.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (id === remoteSequence.current) {
        remoteInFlight.current = false;
        setRemotePending(false);
      }
    }
  }
  const isPrUrl = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+(?:[/?#].*)?$/.test(term);
  const openSelected = () =>
    selected
      ? void run(() => navigate(selected.document.destination), selected.document)
      : selectedCommand
        ? runCommand(selectedCommand)
        : selectedRemote
          ? void run(() => navigate({ kind: 'home', url: selectedRemote.url }))
          : undefined;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent
        ref={content}
        className="global-command-dialog command-palette"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // Radix calls this in a timer after the dialog unmounts: by then the reader may have opened something else
          // (a people picker focuses its search field). Focus goes back only while nothing holds it.
          if (
            focusUnclaimed(document) &&
            !document.querySelector('[role=dialog][data-state=open]') &&
            opener.current?.isConnected &&
            !opener.current.closest('[hidden]')
          )
            opener.current.focus();
          // The element that closed: its own command runs, never one chosen in a later opening.
          void afterClose.run(event.currentTarget);
        }}
      >
        <DialogTitle className="sr-only">Search and navigate Gnosis</DialogTitle>
        <DialogDescription className="sr-only">
          Search local PRs, stacks, code, and explanations. Use arrows to choose and Enter to open. Type greater-than
          for commands.
        </DialogDescription>
        <Command
          shouldFilter={false}
          value={value}
          onValueChange={setValue}
          loop
          className="global-command"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) selectionTouched.current = true;
            if (event.key === 'ArrowRight' && selectionTouched.current && selected) {
              const g = selected.document.groupId;
              if ((groups.find(([id]) => id === g)?.[1].length ?? 0) > 1) {
                event.preventDefault();
                setExpanded((prev) => new Set([...prev, g]));
              }
            }
          }}
        >
          <div className="global-command-search">
            <CommandInput
              ref={input}
              value={query}
              onValueChange={(next) => {
                selectionTouched.current = false;
                setQuery(next);
                setValue('');
                setExpanded(new Set());
              }}
              placeholder="Search PRs, code, explanations…"
              aria-label="Search Gnosis"
              maxLength={1000}
            />
            <kbd className="kbd">Esc</kbd>
          </div>
          <div className="global-command-scope">
            <span className="sr-only" role="status">
              {commandOnly
                ? `${filteredCommands.length} commands`
                : pending
                  ? 'Searching local content'
                  : term
                    ? `${result?.total ?? 0} local matches`
                    : 'Recent destinations and commands'}
            </span>
            <span>
              <Search size={13} />
              {commandOnly ? 'Commands' : remote ? 'Local + GitHub results' : 'All local content'}
              {term &&
                !pending &&
                !commandOnly &&
                result &&
                ` · ${result.total} matches${result.total > 120 ? ' · best 120 shown' : ''}`}
              {pending && <Loader2 size={13} className="animate-spin" />}
            </span>
            {!commandOnly && result?.ignoreBots && (
              <label>
                <input type="checkbox" checked={includeBots} onChange={(e) => setIncludeBots(e.target.checked)} />
                Include Dependabot
              </label>
            )}
            {!query && (
              <span className="global-command-tip">
                Type <kbd>&gt;</kbd> for commands
              </span>
            )}
          </div>
          <div className="global-command-body">
            <CommandList
              className="global-command-results"
              label="Search results"
              onPointerMove={() => {
                selectionTouched.current = true;
              }}
              aria-busy={pending || busy}
            >
              {groups.length > 0 && (
                <CommandGroup heading={term ? 'Matching work' : 'Recent & available work'}>
                  {groups.map(([groupId, hits]) => (
                    <div key={groupId} className="global-command-result-group">
                      {(expanded.has(groupId) ? hits : hits.slice(0, 1)).map(({ document: doc, snippet }) => {
                        const Icon = icons[doc.kind];
                        return (
                          <CommandItem
                            key={doc.id}
                            value={doc.id}
                            disabled={busy}
                            onSelect={() => void run(() => navigate(doc.destination), doc)}
                          >
                            {doc.kind === 'file' && doc.destination.kind === 'review' && doc.destination.filePath
                              ? <FileTypeIcon filePath={doc.destination.filePath} />
                              : doc.kind === 'pr'
                                ? <PrStateIcon pr={{ state: doc.state, url: doc.sourceUrl }} size={16} decorative />
                                : <Icon size={16} aria-hidden="true" />}
                            <span className="global-command-result-copy">
                              <strong>
                                <Highlight text={doc.title} query={term} />
                              </strong>
                              <span>
                                {doc.kind !== 'pr' && doc.kind !== 'stack' ? `${doc.groupTitle} · ` : ''}
                                <SourceBadges source={doc.source} title={doc.kind === 'pr' ? doc.title : undefined} />
                              </span>
                              {term && snippet && (
                                <small>
                                  <Highlight text={snippet.slice(0, 120)} query={term} />
                                </small>
                              )}
                            </span>
                            <span className="global-command-kind">{doc.kind === 'pr' ? doc.state : KIND_LABEL[doc.kind]}</span>
                          </CommandItem>
                        );
                      })}
                      {hits.length > 1 && (
                        <CommandItem
                          value={`expand:${groupId}`}
                          disabled={busy}
                          onSelect={() =>
                            setExpanded((prev) => {
                              const next = new Set(prev);
                              if (next.has(groupId)) next.delete(groupId);
                              else next.add(groupId);
                              return next;
                            })
                          }
                          className="global-command-more"
                        >
                          <ChevronRight size={13} />
                          {expanded.has(groupId)
                            ? 'Show fewer'
                            : `${hits.length - 1} more ${hits.length === 2 ? 'match' : 'matches'} in ${hits[0].document.groupTitle}`}
                        </CommandItem>
                      )}
                    </div>
                  ))}
                </CommandGroup>
              )}
              {pending && !commandOnly && (
                <CommandItem disabled value="loading" className="global-command-empty">
                  <LoadingIndicator>Searching this computer…</LoadingIndicator>
                </CommandItem>
              )}
              {!pending && !groups.length && !filteredCommands.length && !remote?.length && (
                <CommandItem disabled value="no-results" className="global-command-empty">
                  <Search size={22} />
                  <strong>{term ? 'No local matches' : 'Your work will appear here'}</strong>
                  <p>
                    {term
                      ? 'Try a PR number, filename, author, or a few words from the change.'
                      : 'Open a PR or save a review to make it searchable.'}
                  </p>
                </CommandItem>
              )}
              {filteredCommands.length > 0 && (
                <CommandGroup heading={commandOnly ? 'Commands' : term ? 'Actions & navigation' : 'Useful here'}>
                  {filteredCommands.map((command) => (
                    <CommandItem
                      key={command.id}
                      value={command.id}
                      disabled={busy}
                      onSelect={() => runCommand(command)}
                    >
                      <CommandActionIcon command={command} />
                      <span className="global-command-result-copy">
                        <strong>{command.label}</strong>
                      </span>
                      {command.hint && <kbd className="kbd">{command.hint}</kbd>}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {remote && (
                <CommandGroup heading="From GitHub">
                  {remoteRows?.map((row) => (
                    <CommandItem
                      key={row.url}
                      value={`remote:${row.url}`}
                      disabled={busy}
                      onSelect={() => void run(() => navigate({ kind: 'home', url: row.url }))}
                    >
                      <PrStateIcon pr={{ state: row.state, merged: row.merged, isDraft: row.isDraft, url: row.url, updatedAt: row.updatedAt }} size={16} />
                      <span className="global-command-result-copy">
                        <strong>{row.title}</strong>
                        <span>
                          <SourceBadges source={`${row.repoOwner}/${row.repoName} #${row.number}`} title={row.title} /> <GitHubAuthor login={row.author} />
                        </span>
                      </span>
                    </CommandItem>
                  ))}
                  {!remoteRows?.length && (
                    <p className="global-command-empty">
                      {remote.length
                        ? 'Matching Dependabot PRs are hidden. Select “Include Dependabot” to show them.'
                        : 'No matching PRs on GitHub.'}
                    </p>
                  )}
                </CommandGroup>
              )}
            </CommandList>
            <aside className="global-command-preview" aria-label="Result preview">
              {selected ? (
                <>
                  <div className="global-command-preview-meta">
                    <span>{KIND_LABEL[selected.document.kind]}</span>
                    <span>{selected.document.state}</span>
                  </div>
                  <h2>{selected.document.title}</h2>
                  <p className="global-command-source"><SourceBadges source={selected.document.source} title={selected.document.kind === 'pr' ? selected.document.title : undefined} /></p>
                  <div className="global-command-match" tabIndex={0}>
                    {selected.codeSnippet ? (
                      <>
                        {selected.proseSnippet && (
                          <p>
                            <Highlight text={selected.proseSnippet} query={term} />
                          </p>
                        )}
                        <pre className="global-command-code">
                          <code>
                            <Highlight text={selected.codeSnippet} query={term} />
                          </code>
                        </pre>
                      </>
                    ) : (
                      <Highlight text={selected.snippet || selected.document.groupTitle} query={term} />
                    )}
                  </div>
                  <div className="global-command-preview-actions">
                    <Button size="sm" disabled={busy} onClick={openSelected}>
                      Open{' '}
                      {selected.document.destination.kind === 'home' || ['pr', 'stack'].includes(selected.document.kind)
                        ? 'summary'
                        : 'match'}
                      <ArrowRight size={14} />
                    </Button>
                    {selected.document.reviewId && ['pr', 'stack', 'briefing'].includes(selected.document.kind) && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () => navigate({ kind: 'review', reviewId: selected.document.reviewId as string }),
                            selected.document
                          )
                        }
                      >
                        Resume review
                      </Button>
                    )}
                  </div>
                </>
              ) : selectedCommand ? (
                <>
                  <CommandActionIcon command={selectedCommand} size={22} />
                  <h2>{selectedCommand.label}</h2>
                  <p className="global-command-match" tabIndex={0}>
                    {selectedCommand.group ?? 'Navigate Gnosis'}
                    {selectedCommand.hint ? ` · ${selectedCommand.hint}` : ''}
                  </p>
                  <Button size="sm" disabled={busy} onClick={openSelected}>
                    Run action
                    <ArrowRight size={14} />
                  </Button>
                </>
              ) : selectedRemote ? (
                <>
                  <PrStateIcon pr={{ state: selectedRemote.state, merged: selectedRemote.merged, isDraft: selectedRemote.isDraft, url: selectedRemote.url, updatedAt: selectedRemote.updatedAt }} size={22} />
                  <h2>{selectedRemote.title}</h2>
                  <p>
                    <SourceBadges source={`${selectedRemote.repoOwner}/${selectedRemote.repoName} #${selectedRemote.number}`} title={selectedRemote.title} />
                  </p>
                  <Button size="sm" disabled={busy} onClick={openSelected}>
                    Open PR overview
                  </Button>
                </>
              ) : (
                <>
                  <HistoryIcon size={24} aria-hidden="true" />
                  <h2>Your next destination</h2>
                  <p className="global-command-match" tabIndex={0}>
                    Find a change, understand a match, or pick up where you left off.
                  </p>
                </>
              )}
            </aside>
          </div>
          {error && (
            <div className="global-command-error" role="alert">
              <span>{error}</span>
              {localSearchFailed && (
                <button
                  type="button"
                  className="ml-3 underline underline-offset-2"
                  onClick={() => setSearchAttempt((n) => n + 1)}
                >
                  Retry local search
                </button>
              )}
            </div>
          )}
          {!!result?.warnings.length && (
            <details className="global-command-warning">
              <summary>
                {result.warnings.length} saved {result.warnings.length === 1 ? 'review could' : 'reviews could'} not be
                indexed
              </summary>
              {result.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </details>
          )}
          <div className="global-command-footer">
            <span>
              {busy && <Loader2 size={13} className="animate-spin" />}
              <kbd>↑ ↓</kbd> choose <kbd>↵</kbd> open
            </span>
            {term && !commandOnly && (
              <Button
                size="sm"
                variant="ghost"
                disabled={remotePending || busy}
                onClick={() => (isPrUrl ? void run(() => navigate({ kind: 'home', url: term })) : void searchGitHub())}
              >
                {remotePending ? <Loader2 size={13} className="animate-spin" /> : <ExternalLink size={13} />}{' '}
                {isPrUrl ? 'Open PR URL' : 'Search GitHub…'}
              </Button>
            )}
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

import { useWorkspaceNavigation } from '../lib/workspace-navigation';
import { tabLink } from '../lib/workspace-links';
import { paletteExcerpt, paletteFilters, paletteSections, type PaletteFilter } from '../lib/command-palette';
import { sourceForPath } from '../lib/workbench';
import { loadExplanation } from '../lib/explanation-workspace';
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
  Globe,
  X,
} from 'lucide-react';
import { Command, CommandInput, CommandList, CommandGroup, CommandItem } from './ui/command';
import { toast } from './ui/toast';
import { commandRunner, createAfterClose, focusUnclaimed } from '../lib/after-close';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './ui/dialog';
import { Button } from './ui/button';
import type { AppCommand } from '../lib/command-center';
import type { SearchDestination, SearchDocument } from '../lib/command-search';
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
/** Wait for the same rest as navigation intent. Loading joins the existing saved-review
 * request. Unmounting the keyed preview drops late results without changing the new selection. */
function SavedExcerpt({ target, term }: { target: Extract<SearchDestination, { kind: 'review' }>; term: string }) {
  const [excerpt, setExcerpt] = useState<{ lines: ReturnType<typeof paletteExcerpt>; path: string }>();
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      void loadExplanation(target.reviewId)
        .then((review) => {
          if (current && target.filePath)
            setExcerpt({
              lines: paletteExcerpt(review, target),
              path: sourceForPath(review, target.filePath).path,
            });
        })
        .catch(() => {
          // The text match still works when the saved review is unavailable.
        });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [target]);
  if (!excerpt?.lines.length) return null;
  return (
    <div className="global-command-code">
      <div className="global-command-path">
        <FileCode2 size={13} aria-hidden="true" />
        {excerpt.path}
      </div>
      <pre aria-label="Saved change">
        <code>
          {excerpt.lines.map((line, i) => (
            <span key={i} className="global-command-line" data-change={line.marker}>
              <span aria-hidden="true">{line.number}</span>
              {line.marker}
              <Highlight text={line.text} query={term} />
              {'\n'}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}

/** Large stacks stay on one row. The preview can disclose all their copyable PR badges. */
function ResultSource({ doc, preview = false }: { doc: SearchDocument; preview?: boolean }) {
  const sources = doc.source.split(' · ');
  if (sources.length === 1)
    return <SourceBadges source={doc.source} title={doc.kind === 'pr' ? doc.title : undefined} />;
  const label = `${sources.length} PRs`;
  return preview ? (
    <details className="global-command-sources">
      <summary>{label}</summary>
      <SourceBadges source={doc.source} />
    </details>
  ) : (
    <span title={doc.source}>{label}</span>
  );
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
  const tabs = useWorkspaceNavigation();
  const [query, setQuery] = useState(''),
    [value, setValue] = useState(''),
    [result, setResult] = useState<LocalSearchResponse | null>(null);
  const [filter, setFilter] = useState<PaletteFilter>('All');
  const [pending, setPending] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  // A result opened in a new tab is remembered as a recent destination, as Enter or a click remembers it.
  const link = (target: SearchDestination, doc?: SearchDocument) =>
    tabLink(busy ? null : tabs, target, () => {
      if (doc) remember(account.current, doc.id);
      onClose();
    });
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [localSearchError, setLocalSearchError] = useState('');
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
      setFilter('All');
      setResult(null);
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
    setLocalSearchError('');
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
              setLocalSearchError(`Local search failed. ${e instanceof Error ? e.message : String(e)}`);
              setPending(false);
              setResult(null);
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
  const searching = !!term && !commandOnly;
  const showAll = filter === 'All' || !searching;
  const filteredCommands = useMemo(
    () =>
      !showAll
        ? []
        : commands
            .filter(
              (c) =>
                !term ||
                term
                  .toLowerCase()
                  .split(/\s+/)
                  .every((t) => `${c.label} ${c.keywords ?? ''}`.toLowerCase().includes(t))
            )
            .slice(0, commandOnly || term ? 30 : 6),
    [commands, term, commandOnly, showAll]
  );
  const { counts, sections } = useMemo(
    () => paletteSections(!commandOnly && !pending ? (result?.hits ?? []) : [], filter, !term),
    [result, pending, commandOnly, term, filter]
  );
  const groups = sections.flatMap((section) => section.groups);
  const visible = groups.flatMap(({ id, matches }) => (expanded.has(id) ? matches : matches.slice(0, 1)));
  const selected =
      visible.find((h) => h.document.id === value) ??
      (value.startsWith('expand:') ? groups.find(({ id }) => `expand:${id}` === value)?.matches[0] : undefined),
    selectedCommand = filteredCommands.find((c) => c.id === value);
  const related =
    selected && searching && ['pr', 'stack'].includes(selected.document.kind)
      ? visible.filter((hit) => hit.document.groupId === selected.document.groupId && hit !== selected).slice(0, 3)
      : [];
  const resumeId =
    selected?.document.reviewId && ['pr', 'stack', 'briefing'].includes(selected.document.kind)
      ? selected.document.reviewId
      : undefined;
  const resume = resumeId && (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      {...link({ kind: 'review', reviewId: resumeId }, selected?.document)}
      onClick={() => void run(() => navigate({ kind: 'review', reviewId: resumeId }), selected?.document)}
    >
      Resume review
    </Button>
  );
  const showRemote = searching && (showAll || filter === 'PRs');
  const remoteRows = !showRemote
    ? undefined
    : remote?.filter((r) => includeBots || !result?.ignoreBots || !r.author.toLowerCase().startsWith('dependabot'));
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
      ...groups.filter(({ matches }) => matches.length > 1).map(({ id }) => `expand:${id}`),
      ...filteredCommands.map((c) => c.id),
      ...(remoteRows ?? []).map((r) => `remote:${r.url}`),
    ];
    if (!selectionTouched.current || !ids.includes(value)) setValue(ids[0] ?? '');
  }, [visible.map((h) => h.document.id).join('|'), filteredCommands, remote, value, showRemote, includeBots]);
  function toggleGroup(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function changeQuery(next: string) {
    selectionTouched.current = false;
    setQuery(next);
    setValue('');
    setFilter('All');
    setExpanded(new Set());
  }
  function chooseFilter(next: PaletteFilter) {
    selectionTouched.current = false;
    setFilter(next);
    setValue('');
    setExpanded(new Set());
    input.current?.focus();
  }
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
      setError(`Couldn’t complete this action. ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }
  async function searchGitHub() {
    if (remoteInFlight.current) return;
    if (!showRemote) chooseFilter('All');
    remoteInFlight.current = true;
    const id = ++remoteSequence.current;
    setRemotePending(true);
    setError('');
    try {
      const rows = await window.electronAPI.commandGitHubSearch(term);
      if (id === remoteSequence.current) {
        setRemote(rows);
        const first = rows.find(
          (row) => includeBots || !result?.ignoreBots || !row.author.toLowerCase().startsWith('dependabot')
        );
        if (first) {
          selectionTouched.current = true;
          setValue(`remote:${first.url}`);
          input.current?.focus();
        }
      }
    } catch (e) {
      if (id === remoteSequence.current) setError(`GitHub search failed. ${e instanceof Error ? e.message : String(e)}`);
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
        data-searching={searching || undefined}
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
          onKeyDownCapture={(event) => {
            // cmdk also handles Enter on nested buttons. Let native controls own their keys.
            if (event.target !== input.current && event.key !== 'Escape') event.stopPropagation();
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) selectionTouched.current = true;
            if (event.key === 'ArrowRight' && selectionTouched.current && selected) {
              const group = groups.find((g) => g.matches.includes(selected));
              if (group && group.matches.length > 1) {
                event.preventDefault();
                setExpanded((prev) => new Set([...prev, group.id]));
              }
            }
          }}
        >
          <div className="global-command-search">
            <CommandInput
              ref={input}
              value={query}
              onValueChange={changeQuery}
              placeholder="Search PRs, code, explanations…"
              aria-label="Search Gnosis"
              maxLength={1000}
            />
            {query && (
              <button
                type="button"
                className="workbench-icon"
                aria-label="Clear search"
                disabled={busy}
                onClick={() => {
                  changeQuery('');
                  input.current?.focus();
                }}
              >
                <X size={14} />
              </button>
            )}
            <button type="button" className="kbd" aria-label="Close search" disabled={busy} onClick={onClose}>
              Esc
            </button>
          </div>
          <div className="global-command-scope">
            <span className="sr-only" role="status">
              {commandOnly
                ? `${filteredCommands.length} commands`
                : pending
                  ? 'Searching local content'
                  : searching
                    ? `${counts[filter]} local matches in ${filter}`
                    : 'Recent destinations and commands'}
            </span>
            {searching ? (
              <div className="global-command-filters" role="group" aria-label="Filter local results">
                {paletteFilters.map((name) => (
                  <button
                    type="button"
                    key={name}
                    aria-pressed={name === filter}
                    disabled={busy}
                    title={name === 'PRs' ? 'PRs and stacks' : name}
                    onClick={() => chooseFilter(name)}
                  >
                    {name} <span>{pending ? '…' : counts[name]}</span>
                  </button>
                ))}
              </div>
            ) : (
              <span>{commandOnly ? 'Commands' : 'Recent & available work'}</span>
            )}
            {pending && <Loader2 size={13} className="animate-spin" aria-label="Searching" />}
            {!commandOnly && result?.ignoreBots && (
              <label>
                <input type="checkbox" checked={includeBots} onChange={(e) => setIncludeBots(e.target.checked)} />
                Include Dependabot
              </label>
            )}
          </div>
          <div className="global-command-body">
            <CommandList
              className="global-command-results"
              label="Search results"
              onPointerMove={() => {
                selectionTouched.current = true;
              }}
              aria-busy={pending || remotePending || busy}
            >
              {searching && !pending && result && result.total > counts.All && (
                <p className="global-command-limit">
                  Filtering the best {counts.All} of {result.total} local matches
                </p>
              )}
              {sections.map((section) => (
                <CommandGroup key={section.name} value={section.name} heading={searching ? section.name : undefined}>
                  {section.groups.map(({ id: groupId, matches: hits }) => (
                    <div key={groupId} className="global-command-result-group">
                      {(expanded.has(groupId) ? hits : hits.slice(0, 1)).map(({ document: doc }) => {
                        const Icon = icons[doc.kind];
                        return (
                          <CommandItem
                            key={doc.id}
                            {...link(doc.destination, doc)}
                            value={doc.id}
                            title={doc.title}
                            disabled={busy}
                            onSelect={() => void run(() => navigate(doc.destination), doc)}
                          >
                            {doc.kind === 'file' && doc.destination.kind === 'review' && doc.destination.filePath ? (
                              <FileTypeIcon filePath={doc.destination.filePath} />
                            ) : doc.kind === 'pr' ? (
                              <PrStateIcon pr={{ state: doc.state, url: doc.sourceUrl }} size={16} decorative />
                            ) : (
                              <Icon size={16} aria-hidden="true" />
                            )}
                            <span className="global-command-result-copy">
                              <strong>
                                <Highlight text={doc.title} query={term} />
                              </strong>
                              <span>
                                <ResultSource doc={doc} />
                              </span>
                            </span>
                            <span className="global-command-kind">
                              {doc.kind === 'pr' ? (doc.state ?? 'PR') : KIND_LABEL[doc.kind]}
                            </span>
                          </CommandItem>
                        );
                      })}
                      {hits.length > 1 && (
                        <CommandItem
                          value={`expand:${groupId}`}
                          disabled={busy}
                          onSelect={() => toggleGroup(groupId)}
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
              ))}
              {pending && !commandOnly && (
                <CommandItem disabled value="loading" className="global-command-empty">
                  <LoadingIndicator>Searching this computer…</LoadingIndicator>
                </CommandItem>
              )}
              {!pending && !localSearchError && !groups.length && !filteredCommands.length && !(showRemote && (remotePending || remote)) && (
                <CommandItem disabled value="no-results" className="global-command-empty">
                  <Search size={22} />
                  <strong>
                    {commandOnly ? 'No matching commands' : term ? 'No local matches' : 'Your work will appear here'}
                  </strong>
                  <p>
                    {commandOnly
                      ? 'Try a different command name.'
                      : !showAll
                        ? 'Select All to search every category.'
                        : term
                          ? 'Try a PR number, filename, author, or a few words from the change.'
                          : 'Open a PR or save a review to make it searchable.'}
                  </p>
                </CommandItem>
              )}
              {filteredCommands.length > 0 && (
                <CommandGroup
                  value="palette-actions"
                  heading={commandOnly ? undefined : term ? 'Actions & navigation' : 'Useful here'}
                >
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
              {showRemote && remote && (
                <CommandGroup heading="From GitHub">
                  {remoteRows?.map((row) => (
                    <CommandItem
                      key={row.url}
                      {...link({ kind: 'home', url: row.url })}
                      value={`remote:${row.url}`}
                      disabled={busy}
                      onSelect={() => void run(() => navigate({ kind: 'home', url: row.url }))}
                    >
                      <PrStateIcon
                        pr={{
                          state: row.state,
                          merged: row.merged,
                          isDraft: row.isDraft,
                          url: row.url,
                          updatedAt: row.updatedAt,
                        }}
                        size={16}
                      />
                      <span className="global-command-result-copy">
                        <strong>{row.title}</strong>
                        <span>
                          <SourceBadges source={`${row.repoOwner}/${row.repoName} #${row.number}`} title={row.title} />{' '}
                          <GitHubAuthor login={row.author} />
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
            {searching && (
              <aside className="global-command-preview" aria-label="Result preview" key={value}>
                {selected ? (
                  <>
                    <div className="global-command-preview-meta">
                      <span>{KIND_LABEL[selected.document.kind]}</span>
                      <div className="global-command-source">
                        <ResultSource doc={selected.document} preview />
                      </div>
                      <span>{selected.document.state}</span>
                    </div>
                    <h2 title={selected.document.title}>
                      <Highlight text={selected.document.title} query={term} />
                    </h2>
                    <div className="global-command-match" tabIndex={0}>
                      {selected.document.author && <p className="global-command-author">{selected.document.author}</p>}
                      <Highlight
                        text={
                          selected.proseSnippet ||
                          selected.document.preview ||
                          (selected.snippet !== selected.document.title && selected.snippet) ||
                          selected.document.groupTitle
                        }
                        query={term}
                      />
                      {selected.codeSnippet ? (
                        <pre className="global-command-code">
                          <code>
                            <Highlight text={selected.codeSnippet} query={term} />
                          </code>
                        </pre>
                      ) : (
                        selected.document.destination.kind === 'review' &&
                        selected.document.destination.filePath && (
                          <SavedExcerpt target={selected.document.destination} term={term} />
                        )
                      )}
                      {related.map(({ document: doc }) => {
                        const Icon = icons[doc.kind];
                        return (
                          <button
                            key={doc.id}
                            {...link(doc.destination, doc)}
                            type="button"
                            className="global-command-related"
                            disabled={busy}
                            onClick={() => {
                              selectionTouched.current = true;
                              setValue(doc.id);
                              input.current?.focus();
                            }}
                          >
                            <Icon size={14} aria-hidden="true" />
                            <span>{doc.title}</span>
                            <ChevronRight size={14} aria-hidden="true" />
                          </button>
                        );
                      })}
                    </div>
                    <div className="global-command-preview-actions">
                      <Button size="sm" disabled={busy} {...link(selected.document.destination, selected.document)} onClick={openSelected}>
                        Open{' '}
                        {selected.document.destination.kind === 'home' ||
                        ['pr', 'stack'].includes(selected.document.kind)
                          ? 'summary'
                          : 'match'}
                        <ArrowRight size={14} />
                      </Button>
                      {resume}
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
                    <PrStateIcon
                      pr={{
                        state: selectedRemote.state,
                        merged: selectedRemote.merged,
                        isDraft: selectedRemote.isDraft,
                        url: selectedRemote.url,
                        updatedAt: selectedRemote.updatedAt,
                      }}
                      size={22}
                    />
                    <h2>{selectedRemote.title}</h2>
                    <p>
                      <SourceBadges
                        source={`${selectedRemote.repoOwner}/${selectedRemote.repoName} #${selectedRemote.number}`}
                        title={selectedRemote.title}
                      />
                    </p>
                    <Button size="sm" disabled={busy} {...link({ kind: 'home', url: selectedRemote.url })} onClick={openSelected}>
                      Open PR
                    </Button>
                  </>
                ) : null}
              </aside>
            )}
          </div>
          {localSearchError && (
            <div className="global-command-error" role="alert">
              <span>{localSearchError}</span>
              <button
                type="button"
                className="ml-3 underline underline-offset-2"
                onClick={() => setSearchAttempt((n) => n + 1)}
              >
                Retry local search
              </button>
            </div>
          )}
          {error && <div className="global-command-error" role="alert">{error}</div>}
          {!commandOnly && !!result?.warnings.length && (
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
            {!searching ? (
              commandOnly ? (
                <button
                  type="button"
                  onClick={() => {
                    changeQuery('');
                    input.current?.focus();
                  }}
                >
                  All local content
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    changeQuery('>');
                    input.current?.focus();
                  }}
                >
                  Type <kbd>&gt;</kbd> for commands
                </button>
              )
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={remotePending || busy}
                {...(isPrUrl && !remotePending ? link({ kind: 'home', url: term }) : {})}
                onClick={() => (isPrUrl ? void run(() => navigate({ kind: 'home', url: term })) : void searchGitHub())}
              >
                {remotePending ? <Loader2 size={13} className="animate-spin" /> : <Globe size={13} />}{' '}
                {isPrUrl ? 'Open PR URL' : remotePending ? 'Searching GitHub…' : 'Search GitHub…'}
              </Button>
            )}
            {!searching && resume}
            <span>
              {busy && <Loader2 size={13} className="animate-spin" />}
              <span className="global-command-move">
                <kbd>↑ ↓</kbd> Move
              </span>
              <button
                type="button"
                disabled={busy || !value}
                onClick={() => {
                  if (value.startsWith('expand:')) toggleGroup(value.slice('expand:'.length));
                  else openSelected();
                }}
              >
                <kbd>↵</kbd> {selectedCommand ? 'Run action' : value.startsWith('expand:') ? 'Toggle' : 'Open'}
              </button>
            </span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

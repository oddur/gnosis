import type { ExplanationSetupFocus } from './ExplanationSetupDialog';
import { Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, FolderGit2, GitBranch, RefreshCw, SquareTerminal } from 'lucide-react';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { LoadingState } from './LoadingState';
import { SymbolLinkProvider } from './SymbolLink';
import { symbolLinkFile, type SymbolLinkTarget } from '../lib/symbol-links';
import { PrChangesView } from './PrChangesView';
import { WorkspaceIcon } from './WorkspaceIcon';
import { worktreeLabel, worktreeStates, worktreeSummary, type LocalWorkSnapshot } from '../lib/local-work';
import {
  chooseBase,
  describeBase,
  localSubject,
  openPrForBranch,
  sameBase,
  validBase,
  type LocalBase,
  type LocalChanges,
  type LocalScope,
  type LocalWorkBases,
} from '../lib/local-work-base';
import { registerSharedChangeProgress } from '../lib/file-view-progress';
import type { QueueItem, ReviewMember, ReviewSubject } from '../lib/workbench';
import type { GenerateReviewRequest, Preferences, ReviewGuide } from '../lib/types';
import type { LocalWorkTarget } from './LocalWorkNav';
import { PrExplanation } from '../src/lazy-screens';
import { useReviewHistory } from '../lib/workbench-store';
import { loadExplanation } from '../lib/explanation-workspace';
import { worktreeUrl } from '../lib/local-url';
import { changedSince, explainedFiles } from '../lib/local-explanation';
import type { ChangesInitialFile } from './PrChangesView';
import { toast } from './ui/toast';
import { LocalCommitsView } from './LocalCommitsView';
import { sharedViewedKeys, type PrScope } from '../lib/local-pr-link';
import { forgetInspection, inspectionData, inspectionFiles } from '../lib/inspection-cache';
import { currentChanges } from '../lib/moved-symbols-plan';
import { loadLocalViewed } from '../lib/local-viewed';
import { codeIntelligenceSettings } from '../lib/code-intelligence';
import { fileRevisionKey } from '../lib/pr-changes';
import { useMovesPrefetch, type SyntaxFile } from '../lib/use-syntax-contents';
import { lazyComponent } from '../lib/lazy-component';
import { OpenTerminalAppButton } from './OpenTerminalApp';
import { WorktreeSyncBar } from './WorktreeSyncBar';
import { requestWorktreeRemoval, worktreePrFor } from '../lib/pr-worktree';
import { reviewCodeSelection } from './ReviewDiff';
import { createQuietRefresh } from '../lib/terminal-refresh';
import { terminalRefreshesChanges } from '../lib/terminal-apps';
import {
  drawerState,
  isTerminalToggle,
  onWorktreeActivity,
  readDrawerLayout,
  setDrawerState,
  writeDrawerLayout,
} from '../lib/terminal-client';

/** The worktree terminal's drawer (docs/terminal.md), with xterm.js: loaded when it first opens. */
const TerminalDrawer = lazyComponent(() => import('./TerminalDrawer').then((module) => module.default));
/** While the reader scrolled Changes this recently, a refresh from the terminal waits. */
const READER_SCROLL_MS = 1_000;

/** What the Explain action sends to the Explain dialog: the worktree's Branch scope, and Update's previous explanation. */
export type LocalExplainRequest = (
  subject: ReviewSubject,
  localWork: NonNullable<GenerateReviewRequest['localWork']>,
  previousReviewId?: string,
  /** Opens the dialog with this option focused: "Change" on the shape line. */
  focus?: ExplanationSetupFocus
) => Promise<boolean>;
/** How often an open worktree checks whether its changes on disk moved, while the window is visible. */
const DISK_CHECK_MS = 60_000;
const message = (reason: unknown) =>
  (reason instanceof Error ? reason.message : String(reason)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  );

/** The reader's scope and base override for one worktree, on this computer. */
interface Saved {
  scope?: LocalScope;
  base?: LocalBase;
}
const savedKey = (path: string) => `gnosis-local-work-compare:v1:${path}`;
function readSaved(path: string): Saved {
  try {
    const value = JSON.parse(localStorage.getItem(savedKey(path)) ?? '{}') as Saved;
    return {
      ...(value.scope === 'branch' || value.scope === 'uncommitted' ? { scope: value.scope } : {}),
      ...(validBase(value.base) ? { base: validBase(value.base) } : {}),
    };
  } catch {
    return {};
  }
}
function writeSaved(path: string, value: Saved) {
  try {
    localStorage.setItem(savedKey(path), JSON.stringify(value));
  } catch {
    /* Kept for this visit. */
  }
}

/**
 * One worktree opened from Local work as a `local` review subject (docs/local-work.md, phase 2). Changes renders
 * through the same components as a PR's. Branch scope compares the base with the working tree, untracked files
 * included; Uncommitted compares HEAD with it. Changes on disk never re-render under the reader: a notice offers
 * Refresh.
 */
export function LocalWorkspace({
  target,
  snapshot,
  origin,
  knownPrs,
  prsLoaded = true,
  preferences,
  onBack,
  embedded,
  onExplain,
  onShowActivity,
}: {
  /**
   * Opens the Explain dialog (docs/local-work.md, items 6 and 7). Only a standalone worktree offers it: embedded in a
   * PR, the PR's own Explanation tab applies, and the local scopes show Changes only.
   */
  onExplain?: LocalExplainRequest;
  onShowActivity?: () => void;
  target: LocalWorkTarget;
  snapshot: LocalWorkSnapshot | undefined;
  origin: string;
  /** The PRs the workbench knows, to find this branch's open PR and its base. */
  knownPrs: readonly ReviewMember[];
  /** The queue has loaded, so `knownPrs` is complete enough to pin the PR base. */
  prsLoaded?: boolean;
  preferences: Preferences | null;
  onBack: () => void;
  /**
   * Phase 3: the worktree inside its open PR's Changes tab. The PR's workspace holds the header and tabs; this shows
   * the local scope the PR's scope switch chose, and switches back to the PR.
   */
  embedded?: { pr: ReviewMember; scope: LocalScope; onScope: (scope: PrScope) => void };
}) {
  const repo = snapshot?.repos.find((entry) => entry.repo.toLowerCase() === target.repo.toLowerCase());
  const worktree = repo?.worktrees.find((entry) => entry.path === target.path);
  const branch = worktree?.branch ?? worktree?.status?.branch;
  const [saved, setSaved] = useState(() => readSaved(target.path));
  const scope = embedded?.scope ?? saved.scope ?? 'branch';
  const [bases, setBases] = useState<LocalWorkBases>();
  const [basesRead, setBasesRead] = useState(false);
  // The branch's open PR, once the base menu knows where the branch pushes (a stranger's fork never matches).
  const livePr = embedded
    ? embedded.pr
    : basesRead
      ? openPrForBranch(knownPrs, target.repo, branch, bases?.upstreamRepo)
      : undefined;
  const liveBase = livePr ? chooseBase(livePr) : undefined;
  // The PR base is pinned once per visit: a queue update never moves the diff under the reader; a change is offered.
  const [pinned, setPinned] = useState<LocalBase | null>();
  // Pin once the queue has loaded: before, a PR the queue will show is not known yet. A queue that never loads (not
  // signed in) waits no more than a few seconds.
  const [queueWaitOver, setQueueWaitOver] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setQueueWaitOver(true), 4_000);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (basesRead && pinned === undefined && (prsLoaded || queueWaitOver)) setPinned(liveBase ?? null);
  }, [basesRead, prsLoaded, queueWaitOver, liveBase?.kind === 'pr' ? liveBase.url : '']);
  const prKey = (value: LocalBase | null | undefined) =>
    value?.kind === 'pr' ? `${value.url}\u0000${value.branch}` : '';
  const prMoved = scope === 'branch' && pinned !== undefined && !saved.base && prKey(liveBase) !== prKey(pinned);
  const prBase = pinned?.kind === 'pr' ? pinned : undefined;
  const base: LocalBase = saved.base ?? prBase ?? { kind: 'default' };
  const [changes, setChanges] = useState<LocalChanges>();
  const [loadedKey, setLoadedKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [onDisk, setOnDisk] = useState(false);
  const request = useRef(0);
  const ready = pinned !== undefined;
  const requestKey = JSON.stringify([target.repo, target.path, scope, base]);

  function save(next: Saved) {
    setSaved(next);
    writeSaved(target.path, next);
  }
  async function load() {
    const id = ++request.current;
    const key = requestKey;
    setLoading(true);
    setError('');
    // Another scope or base: the old diff must not stay on screen under the new choice.
    if (key !== loadedKey) setChanges(undefined);
    try {
      const value = await window.electronAPI.getLocalWorkChanges({ repo: target.repo, path: target.path, scope, base });
      if (id !== request.current) return;
      // The versions of these files the reader viewed before (lib/local-viewed.ts), before the files show: carry-over
      // and the since-viewed lines look for them once, as a PR's earlier revisions.
      await loadLocalViewed(value.url);
      if (id !== request.current) return;
      // The revision is stable across edits: drop the contents read for the previous list before showing this one.
      forgetInspection([value.url]);
      // Viewed keys on each file's content: register the aliases before the files show. Inside its PR, a file that
      // reads exactly as the PR shows it keeps the PR's mark, when the PR's file list is at hand.
      // Only the PR's current revision: the cache's latest entry for its url may be an older head.
      const prChanges = embedded && currentChanges(embedded.pr, inspectionData.peekChanges);
      registerSharedChangeProgress(value, sharedViewedKeys(value, prChanges || undefined));
      if (embedded && !prChanges)
        void inspectionData
          .readChanges(embedded.pr, false, true)
          .then((read) => {
            if (id === request.current)
              registerSharedChangeProgress(
                value,
                sharedViewedKeys(
                  value,
                  currentChanges(embedded.pr, () => read)
                )
              );
          })
          .catch(() => {});
      setChanges(value);
      setLoadedKey(key);
      // A list read while the tree moved shows "Changes on disk" at once.
      setOnDisk(!!value.local.moved);
    } catch (reason) {
      if (id === request.current) setError(message(reason));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (ready) void load();
  }, [requestKey, ready]);
  useEffect(() => {
    let alive = true;
    void window.electronAPI
      .getLocalWorkBases(target.repo, target.path)
      .then((value) => {
        if (alive) setBases(value);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setBasesRead(true);
      });
    return () => {
      alive = false;
    };
  }, [target.repo, target.path, changes?.local.head]);
  // Changes on disk: checked on focus and every minute while visible, never re-rendered under the reader.
  const state = changes?.local.state;
  useEffect(() => {
    if (!state) return;
    let alive = true;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      void window.electronAPI
        .getLocalWorkState(target.repo, target.path)
        .then((now) => {
          if (alive && now !== state) setOnDisk(true);
        })
        .catch(() => {});
    };
    const timer = setInterval(check, DISK_CHECK_MS);
    window.addEventListener('focus', check);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [state, target.repo, target.path]);

  // Live Changes refresh (docs/terminal.md): once this worktree's terminals go quiet, the cheap state check runs, at
  // most every 5 s. A real change re-reads Changes, which keeps the reader's place; while the reader scrolls, selects
  // or types in Changes, it waits and shows "Changes on disk" instead. The Explanation only recounts; it never
  // regenerates by itself.
  const changesPanel = useRef<HTMLDivElement>(null);
  const readerActivity = useRef({ scrolled: -Infinity, pressed: false });
  useEffect(() => {
    const panel = changesPanel.current;
    if (!panel) return;
    const scrolled = () => (readerActivity.current.scrolled = performance.now());
    const down = () => (readerActivity.current.pressed = true);
    const up = () => (readerActivity.current.pressed = false);
    panel.addEventListener('scroll', scrolled, { capture: true, passive: true });
    panel.addEventListener('wheel', scrolled, { passive: true });
    panel.addEventListener('pointerdown', down);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      panel.removeEventListener('scroll', scrolled, { capture: true });
      panel.removeEventListener('wheel', scrolled);
      panel.removeEventListener('pointerdown', down);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);
  const readerBusy = () => {
    const panel = changesPanel.current;
    if (!panel || panel.hidden) return false;
    if (readerActivity.current.pressed || performance.now() - readerActivity.current.scrolled < READER_SCROLL_MS) return true;
    const focused = document.activeElement;
    if (
      focused instanceof HTMLElement &&
      panel.contains(focused) &&
      focused.matches('textarea, input, select, [contenteditable]:not([contenteditable="false"])')
    )
      return true;
    // A selection in a diff (its shadow root) or in the page, inside Changes.
    const selection = reviewCodeSelection(panel);
    if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
    return selection !== window.getSelection() || panel.contains(selection.getRangeAt(0).commonAncestorContainer);
  };
  const terminalRefresh = useRef(() => {});
  const loadingNow = useRef(loading);
  loadingNow.current = loading;
  /** A change found while Changes was loading: checked again once the load ends, so it is never lost. */
  const refreshAfterLoad = useRef(false);
  terminalRefresh.current = () => {
    if (!state || !terminalRefreshesChanges(preferences)) return;
    void window.electronAPI
      .getLocalWorkState(target.repo, target.path)
      .then((now) => {
        if (now === state) return;
        setStaleCheck((n) => n + 1);
        if (loadingNow.current) refreshAfterLoad.current = true;
        else if (readerBusy()) setOnDisk(true);
        else void load();
      })
      .catch(() => {});
  };
  useEffect(() => {
    if (loading || !refreshAfterLoad.current) return;
    refreshAfterLoad.current = false;
    terminalRefresh.current();
  }, [loading]);
  useEffect(() => {
    const refresh = createQuietRefresh(() => terminalRefresh.current());
    const off = onWorktreeActivity(target.path, () => refresh.output());
    return () => {
      off();
      refresh.dispose();
    };
  }, [target.path, !!embedded]);

  // The terminal drawer (docs/terminal.md): ⌃` toggles it. Its shells live in main, so closing it stops nothing.
  const page = useRef<HTMLElement>(null);
  const terminalButton = useRef<HTMLButtonElement>(null);
  const [terminalOpen, setTerminalOpen] = useState(() => drawerState(target.path).open);
  const [terminalLayout, setTerminalLayout] = useState(readDrawerLayout);
  const terminalFocus = useRef<{ opened: boolean; back?: HTMLElement | null; restore: boolean }>({
    opened: false,
    restore: false,
  });
  const showTerminal = (open: boolean) => {
    if (open) terminalFocus.current = { opened: true, back: document.activeElement as HTMLElement | null, restore: false };
    else terminalFocus.current = { ...terminalFocus.current, opened: false, restore: true };
    setTerminalOpen(open);
    setDrawerState(target.path, { ...drawerState(target.path), open });
  };
  const toggleTerminal = useRef(() => {});
  toggleTerminal.current = () => showTerminal(!terminalOpen);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!isTerminalToggle(event) || event.repeat) return;
      // Only the worktree on screen, and not under a dialog.
      if (!page.current?.checkVisibility() || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      toggleTerminal.current();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [!!embedded]);
  // Open terminal drawer (Open in worktree's notice and PR link) while this worktree is already on screen.
  const openTerminal = useRef(() => {});
  openTerminal.current = () => {
    if (!terminalOpen) showTerminal(true);
  };
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: unknown }>).detail;
      if (detail?.path === target.path) openTerminal.current();
    };
    window.addEventListener('gnosis-worktree-terminal', open);
    return () => window.removeEventListener('gnosis-worktree-terminal', open);
  }, [!!embedded, target.path]);
  // Closed: focus goes back where it was before the drawer opened, or to the Terminal button.
  useEffect(() => {
    if (terminalOpen || !terminalFocus.current.restore) return;
    const back = terminalFocus.current.back;
    terminalFocus.current = { opened: false, restore: false };
    (back?.isConnected && back !== document.body ? back : terminalButton.current)?.focus({ preventScroll: true });
  }, [terminalOpen]);
  const terminalHeight = (height: number, commit: boolean) => {
    const next = { ...terminalLayout, height };
    setTerminalLayout(next);
    if (commit) writeDrawerLayout(next);
  };

  // Only a list read for the current scope and base is shown.
  const shown = loadedKey === requestKey ? changes : undefined;
  // Moved and renamed symbols (#398), as a PR workspace tracks them for its members (lib/use-pr-moves.ts). A worktree
  // file keeps its key when edited, so each listing tracks under its own owner, and a refresh tracks the new contents.
  const movesId = useId();
  const codeSettings = useMemo(() => codeIntelligenceSettings(preferences), [preferences]);
  const moveFiles = useMemo(
    (): SyntaxFile[] =>
      shown && preferences
        ? shown.files.map((file) => ({
            key: fileRevisionKey(shown.url, file.path, shown.metadata.baseSha, shown.metadata.headSha),
            snapshot: shown,
            file,
          }))
        : [],
    [shown, !!preferences]
  );
  useMovesPrefetch(`${movesId}:${shown?.local.state ?? ''}:${shown?.fetchedAt ?? 0}`, moveFiles, codeSettings);
  const subject = useMemo(() => (shown ? localSubject(shown) : undefined), [shown]);

  // Explanation (item 6): on demand only, for the Branch scope. The newest explanation's saved worktree state is
  // compared with the worktree's; when it moved, the banner counts the files whose change differs.
  const [tab, setTab] = useState<'changes' | 'commits' | 'explanation'>('changes');
  const [explanationVisited, setExplanationVisited] = useState(false);
  const [commitsVisited, setCommitsVisited] = useState(false);
  // A file opened from the explanation. It resolves against the first Branch listing for the explanation's base, and is
  // passed to Changes only with that listing, so a later refresh does not jump back to it.
  const [jump, setJump] = useState<{
    target: ChangesInitialFile;
    headSha?: string;
    base: LocalBase;
    snapshot?: LocalChanges;
    file?: ChangesInitialFile;
  }>();
  const url = worktreeUrl(target.path);
  // The queue ranks PRs for the renderer's file cache, and a worktree is not in it: while it shows, its files stay
  // ahead of the PRs being prepared in the background, which would otherwise evict them as they land.
  useEffect(() => inspectionFiles.hold(url), [url]);
  const history = useReviewHistory();
  const entries = useMemo(
    () => history.filter((entry) => entry.prUrl === url).sort((a, b) => b.savedAt.localeCompare(a.savedAt)),
    [history, url]
  );
  const completedId = entries.find((entry) => !entry.status || entry.status === 'completed')?.id;
  const [explained, setExplained] = useState<ReviewGuide>();
  useEffect(() => {
    let alive = true;
    if (!completedId) setExplained(undefined);
    else
      void loadExplanation(completedId)
        .then((value) => {
          if (alive) setExplained(value);
        })
        .catch(() => {});
    return () => {
      alive = false;
    };
  }, [completedId]);
  const [changedFiles, setChangedFiles] = useState(0);
  const [staleCheck, setStaleCheck] = useState(0);
  const explainedLocal = explained?.reviewId === completedId ? explained?.local : undefined;
  useEffect(() => {
    if (!jump || jump.snapshot || !shown || shown.local.scope !== 'branch' || !sameBase(shown.local.base, jump.base))
      return;
    // Lines belong to the listing the explanation read: the same head and base, and no file changed since.
    const current = !!jump.headSha && shown.metadata.headSha === jump.headSha && changedFiles === 0;
    setJump({
      ...jump,
      snapshot: shown,
      file: current ? { ...jump.target, headSha: jump.headSha } : { url: jump.target.url, path: jump.target.path },
    });
  }, [jump, shown, changedFiles]);
  const explanationFile = jump?.snapshot && jump.snapshot === shown ? jump.file : undefined;
  // A symbol link (components/SymbolLink.tsx) names an item of the listing shown, which published it: it applies to that
  // listing only, and once. Changes takes it in the commit that passes it (a child's effects run first), and it is
  // cleared right after, so a refresh or another scope does not go there again.
  const [symbolJump, setSymbolJump] = useState<{ snapshot: typeof shown; file: ChangesInitialFile }>();
  useEffect(() => {
    if (symbolJump) setSymbolJump(undefined);
  }, [symbolJump]);
  const symbolFile = symbolJump && symbolJump.snapshot === shown ? symbolJump.file : undefined;
  const initialFile = symbolFile ?? explanationFile;
  useEffect(() => {
    if (!explainedLocal) {
      setChangedFiles(0);
      return;
    }
    let alive = true;
    void (async () => {
      const now = await window.electronAPI.getLocalWorkState(target.repo, target.path);
      if (now === explainedLocal.state) return 0;
      // The open Branch view already holds the current inventory for the explanation's base.
      const current =
        changes &&
        changes.local.scope === 'branch' &&
        changes.local.state === now &&
        sameBase(changes.local.base, explainedLocal.base)
          ? changes
          : await window.electronAPI.getLocalWorkChanges({
              repo: target.repo,
              path: target.path,
              scope: 'branch',
              base: explainedLocal.base,
            });
      return changedSince(explainedLocal.files, explainedFiles(current.files));
    })()
      .then((count) => {
        if (alive) setChangedFiles(count);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [explainedLocal, changes?.local.state, staleCheck, target.repo, target.path]);
  useEffect(() => {
    if (tab !== 'explanation' || !explainedLocal) return;
    const check = () => {
      if (document.visibilityState === 'visible') setStaleCheck((n) => n + 1);
    };
    const timer = setInterval(check, DISK_CHECK_MS);
    window.addEventListener('focus', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [tab, explainedLocal]);
  // The Explanation tab does not depend on the current Changes listing: while it loads or fails, the last listing's
  // subject or the saved explanation's stands in.
  const lastSubject = useRef<ReviewSubject>(undefined);
  if (subject) lastSubject.current = subject;
  const explanationSubject = subject ?? lastSubject.current ?? explained?.snapshot?.subject;
  const explanationItem = useMemo<QueueItem | undefined>(
    () => (explanationSubject ? { subject: explanationSubject, review: entries.at(0), attention: 'other' } : undefined),
    [explanationSubject, entries]
  );
  function openTab(next: 'changes' | 'commits' | 'explanation') {
    setTab(next);
    if (next === 'explanation') setExplanationVisited(true);
    if (next === 'commits') setCommitsVisited(true);
  }
  function explain(previousReviewId?: string, focus?: ExplanationSetupFocus) {
    const subject = explanationSubject;
    if (!subject || !onExplain) return;
    // Update keeps the sections whose code did not change; a first explanation (or a retry of one) writes them all.
    const update = !!previousReviewId && !!completedId;
    void onExplain(
      subject,
      { repo: target.repo, path: target.path, base, ...(update ? { update: true } : {}) },
      update ? completedId : undefined,
      focus
    );
  }
  const heading = useRef<HTMLHeadingElement>(null);
  // The reader lands on the worktree's name, as a PR's workspace lands on its title.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const label = worktree
    ? worktreeLabel(worktree)
    : (changes?.metadata.title ?? target.path.split(/[\\/]/).pop() ?? target.path);
  const summary = worktree ? worktreeSummary(worktree) : '';
  const states = worktree ? worktreeStates(worktree) : [];
  const defaultBranch = bases?.defaultBranch ?? repo?.defaultBranch;
  const parent = bases?.parent;
  const suggestParent = scope === 'branch' && parent && !saved.base && base.kind !== 'pr';
  const pr = prBase;
  const choose = (next: LocalBase | undefined) => {
    if (embedded) {
      save({ ...saved, base: next });
      embedded.onScope('branch');
    } else save({ ...saved, scope: 'branch', base: next });
  };

  // In a PR's Worktree tab the scope is the tab's (kept in the PR tab's location); on its own page, the worktree's.
  const chooseScope = (next: LocalScope) => (embedded ? embedded.onScope(next) : save({ ...saved, scope: next }));
  const scopeSwitch = (
    <div className="stack-changes-switch" role="group" aria-label="Compare">
      <Button
        size="sm"
        variant={scope === 'branch' ? 'secondary' : 'ghost'}
        aria-pressed={scope === 'branch'}
        data-local-scope="branch"
        title="Everything on this branch since its base, uncommitted work included"
        onClick={() => chooseScope('branch')}
      >
        {embedded ? 'Local branch' : 'Branch'}
      </Button>
      <Button
        size="sm"
        variant={scope === 'uncommitted' ? 'secondary' : 'ghost'}
        aria-pressed={scope === 'uncommitted'}
        data-local-scope="uncommitted"
        title="Changes since the last commit"
        onClick={() => chooseScope('uncommitted')}
      >
        Uncommitted
      </Button>
    </div>
  );
  const baseMenu =
    scope === 'branch' ? (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className="local-base-trigger"
              title="The commit these changes start from"
            >
              <span className="local-base-prefix">Base</span>
              <span className="local-base-name">{shown?.local.baseLabel ?? describeBase(base, defaultBranch)}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </Button>
          }
        />
        <DropdownMenuContent className="local-base-menu" align="start">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Compare against</DropdownMenuLabel>
            {pr && (
              <DropdownMenuItem onClick={() => choose(undefined)} data-checked={!saved.base || undefined}>
                {describeBase(pr)}
                <span className="local-base-detail">PR base</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onClick={() => choose(pr ? { kind: 'default' } : undefined)}
              data-checked={(pr ? !!saved.base && saved.base.kind === 'default' : !saved.base) || undefined}
            >
              {defaultBranch ?? 'Default branch'}
              <span className="local-base-detail">Default branch</span>
            </DropdownMenuItem>
            {parent && (
              <DropdownMenuItem
                onClick={() => choose({ kind: 'branch', ref: parent.branch })}
                data-checked={(saved.base && sameBase(saved.base, { kind: 'branch', ref: parent.branch })) || undefined}
              >
                {parent.branch}
                <span className="local-base-detail">Local branch this one builds on</span>
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={!bases?.commits.length}>Compare commits…</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="local-base-menu local-base-commits">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Show changes after</DropdownMenuLabel>
                {bases?.commits.map((commit) => (
                  <DropdownMenuItem
                    key={commit.sha}
                    onClick={() =>
                      choose({ kind: 'commit', sha: commit.sha, label: `after ${commit.sha.slice(0, 7)}` })
                    }
                  >
                    <code>{commit.sha.slice(0, 7)}</code>
                    <span className="local-base-subject">{commit.subject}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;
  const toolbar = (
    <>
      {scopeSwitch}
      {baseMenu}
      {suggestParent && (
        <Button
          variant="ghost"
          size="sm"
          className="local-base-suggestion"
          onClick={() => choose({ kind: 'branch', ref: parent.branch })}
        >
          Compare against {parent.branch}?
        </Button>
      )}
      {embedded ? (
        <span
          className="local-comments-off"
          title="Local lines aren’t on GitHub, so comments and suggestions are off here. Comment in the PR’s Changes tab."
        >
          Comments: in the PR’s Changes
        </span>
      ) : (
        <span
          className="local-comments-off"
          title="Local lines aren’t on GitHub, so comments, suggestions and reviews are for PRs. Push the branch and open a PR to comment."
        >
          Comments: PRs only
        </span>
      )}
    </>
  );
  const prMovedNotice = prMoved && (
    <div className="changes-notice" role="status">
      <span>
        {liveBase?.kind === 'pr'
          ? `This branch’s PR now targets ${liveBase.branch} (PR #${liveBase.number}).`
          : 'This branch no longer has an open PR.'}
      </span>
      <button onClick={() => setPinned(liveBase ?? null)}>
        {liveBase?.kind === 'pr' ? 'Compare against it' : 'Compare against the default branch'}
      </button>
    </div>
  );
  const notices = (onDisk || prMoved || (!!shown && !!error) || !!shown?.local.warnings.length) && (
    <div className="local-workspace-notices">
      {onDisk && (
        <div className="changes-notice local-on-disk" role="status">
          <span>
            <strong>Changes on disk</strong> These files changed since you opened them.
          </span>
          <button disabled={loading} onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" className={loading ? 'animate-spin' : undefined} />
            Refresh
          </button>
        </div>
      )}
      {shown && error && (
        <div className="changes-notice" role="alert">
          <span>
            <strong>Couldn’t refresh</strong> {error} Showing the changes as they were.
          </span>
        </div>
      )}
      {prMovedNotice}
      {shown?.local.warnings.map((warning) => (
        <p className="changes-notice" role="status" key={warning}>
          {warning}
        </p>
      ))}
    </div>
  );
  const body = (
    <div
      ref={changesPanel}
      className="pr-changes-tab local-workspace-changes"
      {...(embedded
        ? {}
        : {
            role: 'tabpanel',
            id: 'local-panel-changes',
            'aria-labelledby': 'local-tab-changes',
            hidden: tab !== 'changes',
          })}
    >
      {shown && subject && preferences ? (
        <PrChangesView
          key={`${subject.id}:${shown.local.scope}:${JSON.stringify(shown.local.base)}`}
          subject={subject}
          preferences={preferences}
          local={{ snapshot: shown }}
          toolbar={toolbar}
          initialFile={embedded ? symbolFile : initialFile}
        />
      ) : error ? (
        <div className="changes-empty" role="alert">
          <strong>Can’t read this worktree</strong>
          <p>{error}</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      ) : loading || !ready || (shown && !preferences) ? (
        <LoadingState title="Reading local changes…" />
      ) : null}
    </div>
  );
  // Symbol links in this worktree's Changes, embedded in a PR view too: the worktree's own scope owns what its Changes
  // publishes (components/SymbolLink.tsx).
  const openSymbol = (link: SymbolLinkTarget) => {
    // The explanation's file, if one is waiting, gives way: it would apply again once this is cleared.
    setJump(undefined);
    setSymbolJump({ snapshot: shown, file: symbolLinkFile(link) });
    openTab('changes');
  };
  // Open in worktree's PR link (docs/local-work.md): new commits on the PR, Pull, or a diverged branch.
  const syncBar =
    livePr && livePr.state === 'open' && !livePr.merged && !worktree?.detached ? (
      <WorktreeSyncBar repo={target.repo} path={target.path} pr={worktreePrFor(livePr)} checkedAt={repo?.checkedAt} />
    ) : null;
  const drawer = terminalOpen && (
    <Suspense fallback={<LoadingState title="Opening the terminal…" />}>
      <TerminalDrawer
        repo={target.repo}
        folder={target.path}
        height={terminalLayout.height}
        expanded={terminalLayout.expanded}
        autoFocus={terminalFocus.current.opened}
        onHeight={terminalHeight}
        onExpand={(expanded) => {
          const next = { ...terminalLayout, expanded };
          setTerminalLayout(next);
          writeDrawerLayout(next);
        }}
        onClose={() => showTerminal(false)}
      />
    </Suspense>
  );
  const terminalToggle = (
    <Button
      ref={terminalButton}
      variant={terminalOpen ? 'secondary' : 'ghost'}
      size="sm"
      aria-pressed={terminalOpen}
      aria-keyshortcuts="Control+`"
      title={terminalOpen ? 'Hide the terminal (⌃`). Its shells keep running.' : 'A shell in this worktree (⌃`)'}
      data-terminal-toggle=""
      onClick={() => showTerminal(!terminalOpen)}
    >
      <SquareTerminal size={14} aria-hidden="true" />
      Terminal
    </Button>
  );
  // The PR's Worktree tab (docs/local-work.md, "Open in worktree"): the worktree's own view inside its PR. The same
  // Changes, terminal drawer, sync line and live refresh as its standalone page; the shells are the worktree's, so the
  // same ones show here and there.
  if (embedded)
    return (
      <SymbolLinkProvider scope={subject?.id ?? url} open={openSymbol}>
        <div
          ref={page as unknown as React.RefObject<HTMLDivElement>}
          className="pr-local-scope pr-worktree-tab"
          data-pr-local-scope={scope}
          data-pr-worktree={target.path}
          data-terminal-expanded={(terminalOpen && terminalLayout.expanded) || undefined}
        >
          <div className="pr-worktree-bar">
            <span className="local-workspace-path" title={target.path}>
              {target.path}
            </span>
            {(summary || states.length > 0) && <span className="pr-worktree-summary">{[summary, ...states].filter(Boolean).join(' · ')}</span>}
            <span className="pr-worktree-bar-actions">
              <Button
                variant="ghost"
                size="sm"
                data-worktree-open-editor=""
                onClick={() =>
                  void window.electronAPI.openWorktreeInEditor(target.repo, target.path).then((answer) => {
                    if (answer.status !== 'opened')
                      toast.add({ type: 'error', title: 'Could not open the editor', description: 'message' in answer ? answer.message : '' });
                  })
                }
              >
                Open in editor
              </Button>
              <OpenTerminalAppButton repo={target.repo} folder={target.path} preferences={preferences} />
              {terminalToggle}
              {worktree && !worktree.main && (
                <Button
                  variant="ghost"
                  size="sm"
                  data-worktree-remove-start=""
                  title="Remove this worktree’s folder. Gnosis checks for work that isn’t on GitHub first."
                  onClick={() =>
                    requestWorktreeRemoval({
                      repo: target.repo,
                      path: target.path,
                      ...(branch ? { branch } : {}),
                      ...(embedded.pr.headSha ? { prHeadSha: embedded.pr.headSha } : {}),
                    })
                  }
                >
                  Remove worktree…
                </Button>
              )}
            </span>
          </div>
          {syncBar}
          {notices}
          {body}
          {drawer}
        </div>
      </SymbolLinkProvider>
    );

  return (
    <SymbolLinkProvider scope={subject?.id ?? url} open={openSymbol}>
    <main
      ref={page}
      className="pr-summary-page showing-changes local-workspace"
      data-local-workspace={target.path}
      data-terminal-expanded={(terminalOpen && terminalLayout.expanded) || undefined}
    >
      <div className="pr-summary-toolbar">
        <div className="pr-summary-toolbar-inner">
          <Button variant="ghost" size="sm" className="local-workspace-back" onClick={onBack}>
            <ChevronLeft size={15} aria-hidden="true" />
            {origin}
          </Button>
        </div>
      </div>
      <header className="pr-overview-heading">
        <div className="pr-heading-row">
          <div className="pr-title-with-star">
            <h1 ref={heading} tabIndex={-1} title={label}>
              <GitBranch size={18} aria-hidden="true" className="subject-icon" />
              <span className="pr-title-text">{label}</span>
            </h1>
          </div>
          <div className="pr-heading-meta">
            <span className="pr-summary-context">
              <span className="local-workspace-repo">
                <FolderGit2 size={14} aria-hidden="true" />
                {target.repo}
              </span>
              {pr && <span>PR #{pr.number}</span>}
              <span className="local-workspace-path" title={target.path}>
                {target.path}
              </span>
              <span>{[summary || 'Up to date', ...states].join(' · ')}</span>
            </span>
          </div>
          <div className="local-workspace-actions">
            <OpenTerminalAppButton repo={target.repo} folder={target.path} preferences={preferences} />
            {terminalToggle}
            {worktree && !worktree.main && (
              <Button
                variant="ghost"
                size="sm"
                data-worktree-remove-start=""
                title="Remove this worktree’s folder. Gnosis checks for work that isn’t on GitHub first."
                onClick={() => requestWorktreeRemoval({ repo: target.repo, path: target.path, ...(branch ? { branch } : {}) })}
              >
                Remove worktree…
              </Button>
            )}
          </div>
        </div>
      </header>
      <div className="pr-workspace-navigation">
        <div className="pr-overview-tabs" role="tablist" aria-label="Local work">
          <button
            role="tab"
            id="local-tab-changes"
            aria-controls="local-panel-changes"
            aria-selected={tab === 'changes'}
            data-state={tab === 'changes' ? 'active' : 'inactive'}
            className="local-workspace-tab"
            onClick={() => openTab('changes')}
          >
            <WorkspaceIcon tab="changes" />
            <span>Changes</span>
          </button>
          <button
            role="tab"
            id="local-tab-commits"
            aria-controls="local-panel-commits"
            aria-selected={tab === 'commits'}
            data-state={tab === 'commits' ? 'active' : 'inactive'}
            className="local-workspace-tab"
            onClick={() => openTab('commits')}
          >
            <WorkspaceIcon tab="commits" />
            <span>Commits</span>
          </button>
          {onExplain && (
            <button
              role="tab"
              id="local-tab-explanation"
              aria-controls="local-panel-explanation"
              aria-selected={tab === 'explanation'}
              data-state={tab === 'explanation' ? 'active' : 'inactive'}
              className="local-workspace-tab"
              onClick={() => openTab('explanation')}
            >
              <WorkspaceIcon tab="explanation" />
              <span>Explanation</span>
            </button>
          )}
        </div>
      </div>
      {/* Commits shows its own: its list, not Changes', is what a refresh there reads again. */}
      {syncBar}
      {tab !== 'commits' ? notices : prMovedNotice && <div className="local-workspace-notices">{prMovedNotice}</div>}
      {commitsVisited && (
        <div
          className="pr-changes-tab local-workspace-commits"
          role="tabpanel"
          id="local-panel-commits"
          aria-labelledby="local-tab-commits"
          hidden={tab !== 'commits'}
        >
          {explanationSubject && preferences && ready ? (
            <LocalCommitsView
              target={target}
              base={base}
              subject={explanationSubject}
              preferences={preferences}
              active={tab === 'commits'}
              onOpenCurrentFile={(fileUrl, path) => {
                // The file as the branch has it now: Changes, Branch scope, with the same base.
                setJump({ target: { url: fileUrl, path }, base });
                if (scope !== 'branch') save({ ...saved, scope: 'branch' });
                openTab('changes');
              }}
            />
          ) : error ? (
            <div className="changes-empty" role="alert">
              <strong>Can’t read this worktree</strong>
              <p>{error}</p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                Try again
              </Button>
            </div>
          ) : (
            <LoadingState title="Reading local changes…" />
          )}
        </div>
      )}
      {explanationVisited && !explanationItem && tab === 'explanation' && (
        <div className="changes-empty" role={error ? 'alert' : 'status'}>
          {error ? (
            <>
              <strong>Can’t read this worktree</strong>
              <p>{error}</p>
            </>
          ) : (
            <LoadingState title="Reading local changes…" />
          )}
        </div>
      )}
      {explanationVisited && explanationItem && (
        <div
          className="pr-changes-tab local-workspace-explanation"
          role="tabpanel"
          id="local-panel-explanation"
          aria-labelledby="local-tab-explanation"
          hidden={tab !== 'explanation'}
        >
          <Suspense fallback={<LoadingState title="Opening explanation…" />}>
            <PrExplanation
              item={explanationItem}
              entries={entries}
              preferences={preferences}
              active={tab === 'explanation'}
              starting={false}
              error=""
              local={{ changedFiles, reviewId: completedId }}
              onGenerate={explain}
              onShowActivity={onShowActivity ?? (() => {})}
              onBack={onBack}
              onOpenChanges={() => openTab('changes')}
              onOpenChangesFile={(file) => {
                // The worktree's Changes has no Dependencies view: the full graph is a PR's.
                if (file.dependencies) {
                  openTab('changes');
                  return;
                }
                // Changes follows the explanation's comparison: Branch scope with its base.
                const target = explainedLocal?.base ?? base;
                setJump({
                  target: { url: file.url, path: file.path, line: file.line, endLine: file.endLine, side: file.side },
                  headSha: file.headSha,
                  base: target,
                });
                if (scope !== 'branch' || !sameBase(base, target)) save({ ...saved, scope: 'branch', base: target });
                openTab('changes');
              }}
            />
          </Suspense>
        </div>
      )}
      {body}
      {drawer}
    </main>
    </SymbolLinkProvider>
  );
}

import { useState, useCallback, useEffect, useRef } from 'react';
import { FolderOpen, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface Props {
  supportsTools?: boolean;
  onSetup?: () => void;
  providerStatus: 'checking' | 'ready' | 'missing' | 'failed';
  onCheck: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with a synthetic `local:…#base..head` URL and the tool-mode flag
   *  on success. `localTools` is true when the reviewer opted in to run
   *  project-local skills / MCP servers / tests during the review. */
  onSubmit: (localUrl: string, opts: { localTools: boolean }) => Promise<boolean>;
}

const LAST_REPO_PATH_KEY = 'gnosis-local-repo-last-path';

function buildUrl(repoPath: string, baseRef: string, headRef: string): string {
  return `local:${repoPath}#${baseRef}..${headRef}`;
}

// Read last path lazily — localStorage access inside the component body,
// not top-level, so SSR / test environments without `window` don't break.
function loadLastRepoPath(): string {
  try {
    return localStorage.getItem(LAST_REPO_PATH_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveLastRepoPath(p: string): void {
  try {
    localStorage.setItem(LAST_REPO_PATH_KEY, p);
  } catch {
    /* quota / disabled — fine */
  }
}

export function LocalRepoDialog({
  supportsTools = true,
  providerStatus,
  onCheck,
  onSetup,
  open,
  onOpenChange,
  onSubmit,
}: Props) {
  const providerReady = providerStatus === 'ready';
  const [repoPath, setRepoPath] = useState('');
  const [baseRef, setBaseRef] = useState('HEAD~1');
  const [headRef, setHeadRef] = useState('HEAD');
  const [localTools, setLocalTools] = useState(false);
  const [validating, setValidating] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const session = useRef(0);
  const submitPending = useRef(false);
  const browsePending = useRef(false);
  const [error, setError] = useState<{ title: string; hint: string; detail?: string } | null>(null);
  const [refs, setRefs] = useState<{ branches: string[]; tags: string[] }>({ branches: [], tags: [] });
  const [loadingRefs, setLoadingRefs] = useState(false);
  const [preview, setPreview] = useState<{ changedFileCount: number; mergeBase: string | null } | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Restore the path only. Permission to run project code lasts for one review.
  useEffect(() => {
    session.current++;
    submitPending.current = false;
    browsePending.current = false;
    setValidating(false);
    setBrowsing(false);
    if (!open) return;
    setError(null);
    const last = loadLastRepoPath();
    if (last) setRepoPath(last);
    setLocalTools(false);
    return () => {
      session.current++;
    };
  }, [open]);

  // Fetch branches + tags whenever the repo path changes (debounced).
  useEffect(() => {
    const trimmed = repoPath.trim();
    setRefs({ branches: [], tags: [] });
    setLoadingRefs(false);
    if (!open || !trimmed) return;
    let cancelled = false;
    setLoadingRefs(true);
    const timer = setTimeout(() => {
      window.electronAPI
        .listRepoRefs(trimmed)
        .then((result) => {
          if (cancelled) return;
          setRefs({ branches: result.branches, tags: result.tags });
          const { defaultBase, defaultHead } = result;
          if (submitPending.current) return;
          if (defaultBase) setBaseRef((current) => (current === 'HEAD~1' || !current ? defaultBase : current));
          if (defaultHead) setHeadRef((current) => (current === 'HEAD' || !current ? defaultHead : current));
        })
        .catch(() => {
          if (!cancelled) setRefs({ branches: [], tags: [] });
        })
        .finally(() => {
          if (!cancelled) setLoadingRefs(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, repoPath]);

  // Preview the diff whenever all three inputs are populated — gives the user
  // early warning if the picked base produces a runaway file count (e.g. a
  // stale local main → huge merge-base gap).
  useEffect(() => {
    const rp = repoPath.trim();
    const br = baseRef.trim();
    const hr = headRef.trim();
    setPreview(null);
    setLoadingPreview(false);
    if (!open || !rp || !br || !hr || br === hr) return;
    let cancelled = false;
    setLoadingPreview(true);
    const timer = setTimeout(() => {
      window.electronAPI
        .validateLocalRepo(rp, br, hr)
        .then((result) => {
          if (cancelled) return;
          if (result.ok) {
            setPreview({ changedFileCount: result.changedFileCount, mergeBase: result.mergeBase });
          } else {
            setPreview(null);
          }
        })
        .catch(() => {
          if (!cancelled) setPreview(null);
        })
        .finally(() => {
          if (!cancelled) setLoadingPreview(false);
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, repoPath, baseRef, headRef]);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      session.current++;
      submitPending.current = false;
      browsePending.current = false;
      setValidating(false);
      setBrowsing(false);
    }
    onOpenChange(next);
  };

  const handleBrowse = useCallback(async () => {
    if (!open || browsePending.current || submitPending.current) return;
    const current = session.current;
    browsePending.current = true;
    setBrowsing(true);
    setError(null);
    try {
      const dir = await window.electronAPI.pickRepoDir();
      if (current === session.current && dir) {
        setLocalTools(false);
        setRepoPath(dir);
      }
    } catch {
      if (current === session.current)
        setError({
          title: 'Could not open the folder picker.',
          hint: 'Try Browse again, or enter the repository path directly.',
        });
    } finally {
      if (current === session.current) {
        browsePending.current = false;
        setBrowsing(false);
      }
    }
  }, [open]);

  const handleSubmit = useCallback(
    async (e: React.SyntheticEvent) => {
      e.preventDefault();
      if (!open || !providerReady || submitPending.current || browsePending.current) return;
      const rp = repoPath.trim();
      const br = baseRef.trim();
      const hr = headRef.trim();
      if (!rp || !br || !hr) return;

      // Client-side short-circuit: identical refs. Saves a round trip and
      // surfaces the same message that main.ts would return anyway.
      if (br === hr) {
        setError({
          title: 'Base and head are the same.',
          hint: 'Pick two different commits to compare.',
        });
        return;
      }

      const current = session.current;
      submitPending.current = true;
      setValidating(true);
      setError(null);
      let starting = false;
      try {
        const result = await window.electronAPI.validateLocalRepo(rp, br, hr);
        if (current !== session.current) return;
        if (!result.ok) {
          setError(explainValidationFailure(result, rp));
          return;
        }
        saveLastRepoPath(rp);
        starting = true;
        const started = await onSubmit(buildUrl(rp, br, hr), { localTools: supportsTools && localTools });
        if (current === session.current && started) onOpenChange(false);
      } catch (cause) {
        if (current === session.current)
          setError(
            starting
              ? {
                  title: 'Could not start this review.',
                  hint: cause instanceof Error ? cause.message : String(cause),
                }
              : {
                  title: 'Could not validate this repository.',
                  hint: 'Your inputs are kept. Check the repository path and refs, then try Begin review again.',
                  detail: cause instanceof Error ? cause.message : undefined,
                }
          );
      } finally {
        if (current === session.current) {
          submitPending.current = false;
          setValidating(false);
        }
      }
    },
    [open, providerReady, repoPath, baseRef, headRef, localTools, supportsTools, onSubmit, onOpenChange]
  );

  const inputClass =
    'min-w-0 w-full bg-transparent border-0 border-b border-border px-0 py-2 text-base placeholder:text-muted-foreground/60 focus:outline-none focus:border-[var(--ring)] transition-colors';

  const refOptions = [...new Set([...refs.branches, ...refs.tags])];

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Review a local Git diff</DialogTitle>
          <DialogDescription>
            Compare branches, tags or commits. For the latest commit, compare <code>HEAD~1</code> with <code>HEAD</code>.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {!providerReady && (
            <p className="text-sm" role="status">
              {providerStatus === 'checking' ? (
                'Checking AI setup…'
              ) : (
                <>
                  {providerStatus === 'failed'
                    ? 'Could not check AI setup.'
                    : 'Set up your AI tool to start a review. You can preview the file count now.'}
                  <Button type="button" size="sm" variant="link" onClick={onSetup}>
                    AI setup
                  </Button>
                  <Button type="button" size="sm" variant="link" onClick={onCheck}>
                    Check again
                  </Button>
                </>
              )}
            </p>
          )}
          <div className="flex flex-col gap-1">
            <label className="slide-meta text-foreground/70" htmlFor="local-repo-path">
              Repository
            </label>
            <div className="flex items-center gap-3">
              <input
                id="local-repo-path"
                type="text"
                placeholder="/absolute/path/to/repo"
                value={repoPath}
                onChange={(e) => {
                  setLocalTools(false);
                  setRepoPath(e.target.value);
                  setError(null);
                }}
                disabled={validating || browsing}
                className={inputClass}
                aria-describedby="local-repo-status"
                required
                autoFocus
              />
              <button
                type="button"
                onClick={() => void handleBrowse()}
                disabled={validating || browsing}
                className="slide-meta shrink-0 whitespace-nowrap hover:text-foreground transition-colors flex items-center gap-1 pb-1"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {browsing ? 'Choosing…' : 'Browse'}
              </button>
            </div>
          </div>

          {/* Shared datalist — both inputs point at it so a single list of
              branches + tags drives autocomplete on both fields. */}
          <datalist id="local-ref-suggestions">
            {refOptions.map((ref) => (
              <option key={ref} value={ref} />
            ))}
          </datalist>

          <div className="grid grid-cols-2 gap-4">
            <div className="flex flex-col gap-1">
              <label className="slide-meta text-foreground/70" htmlFor="local-base-ref">
                Base
              </label>
              <input
                id="local-base-ref"
                type="text"
                list="local-ref-suggestions"
                placeholder="HEAD~1"
                value={baseRef}
                onChange={(e) => {
                  setBaseRef(e.target.value);
                  setError(null);
                }}
                disabled={validating || browsing}
                className={inputClass}
                required
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="slide-meta text-foreground/70" htmlFor="local-head-ref">
                Head
              </label>
              <input
                id="local-head-ref"
                type="text"
                list="local-ref-suggestions"
                placeholder="HEAD"
                value={headRef}
                onChange={(e) => {
                  setHeadRef(e.target.value);
                  setError(null);
                }}
                disabled={validating || browsing}
                className={inputClass}
                required
              />
            </div>
          </div>

          {/* Fixed-height status row — reserves space so loading → empty
              doesn't shift layout. Doubles as the error surface and diff
              preview. Errors take priority; otherwise show the file count
              so the user can catch a bad base before kicking off the review. */}
          <div id="local-repo-status" className="min-h-[2.5rem] slide-meta" aria-live="polite">
            {error ? (
              <div className="text-destructive">
                <p className="text-sm font-medium">{error.title}</p>
                <p className="text-sm break-words mt-0.5">{error.hint}</p>
                {error.detail && (
                  <p className="text-xs font-mono text-muted-foreground break-words mt-1">{error.detail}</p>
                )}
              </div>
            ) : loadingRefs ? (
              <span className="text-muted-foreground">Reading branches…</span>
            ) : preview ? (
              <DiffPreview count={preview.changedFileCount} mergeBase={preview.mergeBase} loading={loadingPreview} />
            ) : loadingPreview ? (
              <span className="text-muted-foreground">Checking diff…</span>
            ) : null}
          </div>

          {/* Tool-mode opt-in. Off by default because running project-local
              scripts is a trust boundary — it executes code from whichever
              branch is checked out. */}
          <label htmlFor="local-tools" className="flex items-start gap-3 cursor-pointer select-none group">
            <input
              id="local-tools"
              type="checkbox"
              checked={supportsTools && localTools}
              disabled={!supportsTools || !repoPath.trim() || validating || browsing}
              onChange={(e) => setLocalTools(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-border bg-transparent accent-[var(--ring)] cursor-pointer"
            />
            <div className="flex flex-col gap-0.5">
              <span className="text-sm text-foreground/90 group-hover:text-foreground transition-colors">
                Run project tools during review (Claude only)
              </span>
              <span className="slide-meta leading-relaxed">
                Lets Claude run tests, read the whole tree, and use the repo's own MCP servers and skills. Only enable
                for repos you trust.
                {repoPath.trim() && <span className="block break-all">This review only · {repoPath.trim()}</span>}
              </span>
            </div>
          </label>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                !providerReady || validating || browsing || !repoPath.trim() || !baseRef.trim() || !headRef.trim()
              }
              className="gap-2"
            >
              {validating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Validating…
                </>
              ) : (
                'Begin review'
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// File count above which the diff is almost certainly too big to be
// useful — typically a stale base or a long-lived feature branch that
// hasn't been rebased. Surfaced as a gentle warning, not a hard block.
const LARGE_DIFF_THRESHOLD = 500;

interface DiffPreviewProps {
  count: number;
  mergeBase: string | null;
  loading: boolean;
}

function DiffPreview({ count, mergeBase, loading }: DiffPreviewProps) {
  if (count === 0) {
    return (
      <span className="text-muted-foreground">No changed files in this range. Pick a different base or head.</span>
    );
  }
  const huge = count >= LARGE_DIFF_THRESHOLD;
  return (
    <div className={huge ? 'text-destructive' : 'text-muted-foreground'}>
      <p>
        {count.toLocaleString()} file{count === 1 ? '' : 's'} will be reviewed
        {mergeBase && (
          <>
            {' '}
            from merge-base <span className="font-mono">{mergeBase.slice(0, 7)}</span>
          </>
        )}
        {loading && '…'}
      </p>
      {huge && (
        <p className="text-sm mt-0.5">
          That's a lot — often means the base branch is stale. Try <code>git fetch</code> and pick{' '}
          <code>origin/main</code>, or choose a more recent base.
        </p>
      )}
    </div>
  );
}

// Map main-process validation failures onto user-facing copy. The main
// process classifies the failure; this is just the humanizer.
function explainValidationFailure(
  result: Exclude<Awaited<ReturnType<typeof window.electronAPI.validateLocalRepo>>, { ok: true }>,
  repoPath: string
): { title: string; hint: string; detail?: string } {
  switch (result.reason) {
    case 'not-a-repo':
      return {
        title: `Not a git repository`,
        hint: `${repoPath} doesn't contain a .git directory. Pick a different folder, or run "git init" there first.`,
      };
    case 'unknown-ref':
      return {
        title: `Couldn't find "${result.ref ?? '?'}"`,
        hint: `Any branch, tag, SHA, or HEAD~n works. Check spelling and try again.`,
      };
    case 'same-refs':
      return {
        title: 'Base and head are the same.',
        hint: 'Pick two different commits to compare.',
      };
    case 'other':
    default:
      return {
        title: "Couldn't open that repo",
        hint: 'Something went wrong resolving the commits. The raw git message is below.',
        detail: result.message,
      };
  }
}

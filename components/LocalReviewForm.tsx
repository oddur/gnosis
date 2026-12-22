import { LoadingIndicator } from './LoadingState';
import { useState, useCallback, useEffect, useRef } from 'react';
import { ArrowLeft, ArrowRightLeft, FileText, FolderGit2, FolderOpen, GitBranch, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Preferences, ValidateLocalRepoResult } from '../lib/types';
import { PROVIDERS, PROVIDER_IDS, type Provider } from '../lib/models';
import { useProviderStatus } from './useProviderStatus';

interface Props {
  open: boolean;
  onClose: () => void;
  onSetup: () => void;
  settingsOpen: boolean;
  prefs: Preferences;
  onSubmit: (url: string, tools: boolean, provider?: Provider) => void;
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

export function LocalReviewForm({ open, onClose, onSubmit, onSetup, settingsOpen, prefs }: Props) {
  const [repoPath, setRepoPath] = useState(loadLastRepoPath);
  const [choice, setChoice] = useState<Provider>();
  const provider =
    choice ?? prefs.localExplanationPreferences?.[`local:${repoPath.trim()}`]?.provider ?? prefs.provider;
  const supportsTools = provider === 'claude';
  const { status: providerStatus, retry: onCheck } = useProviderStatus(provider, open && !settingsOpen);
  const edited = useRef({ base: false, head: false });
  const [baseRef, setBaseRef] = useState('HEAD~1');
  const [headRef, setHeadRef] = useState('HEAD');
  const [localTools, setLocalTools] = useState(false);
  const [validating, setValidating] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const session = useRef(0);
  const submitPending = useRef(false);
  const browsePending = useRef(false);
  const [error, setError] = useState<{ title: string; hint: string; detail?: string } | null>(null);
  const [refs, setRefs] = useState<{
    branches: string[];
    tags: string[];
    defaultBase?: string | null;
    defaultHead?: string | null;
  }>({ branches: [], tags: [] });
  const [loadingRefs, setLoadingRefs] = useState(false);
  const [preview, setPreview] = useState<Extract<ValidateLocalRepoResult, { ok: true }> | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Restore the path only. Permission to run project tools belongs to this review.
  useEffect(() => {
    session.current++;
    submitPending.current = false;
    browsePending.current = false;
    setValidating(false);
    setBrowsing(false);
    if (!open) return;
    setError(null);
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
          setRefs(result);
          const { defaultBase, defaultHead } = result;
          if (submitPending.current) return;
          if (!edited.current.base) setBaseRef(defaultBase || 'HEAD~1');
          if (!edited.current.head) setHeadRef(defaultHead || 'HEAD');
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
    setError(null);
    setLoadingPreview(false);
    if (!open || !rp || !br || !hr || br === hr || loadingRefs) return;
    let cancelled = false;
    setLoadingPreview(true);
    const timer = setTimeout(() => {
      window.electronAPI
        .validateLocalRepo(rp, br, hr)
        .then((result) => {
          if (cancelled || submitPending.current) return;
          if (result.ok) {
            setPreview(result);
          } else {
            setError(explainValidationFailure(result, rp));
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
  }, [open, repoPath, baseRef, headRef, loadingRefs]);

  const setRange = (base: string, head: string) => {
    edited.current = { base: true, head: true };
    setBaseRef(base);
    setHeadRef(head);
    setError(null);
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
      if (!open || submitPending.current || browsePending.current) return;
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
      try {
        const result = await window.electronAPI.validateLocalRepo(rp, br, hr);
        if (current !== session.current) return;
        if (!result.ok) {
          setError(explainValidationFailure(result, rp));
          return;
        }
        if (result.changedFileCount === 0) {
          setPreview(result);
          return;
        }
        saveLastRepoPath(rp);
        onSubmit(buildUrl(rp, br, hr), supportsTools && localTools, choice);
      } catch (cause) {
        if (current === session.current)
          setError({
            title: 'Could not validate this repository.',
            hint: 'Your inputs are kept. Check the repository path and refs, then try Begin review again.',
            detail: cause instanceof Error ? cause.message : undefined,
          });
      } finally {
        if (current === session.current) {
          submitPending.current = false;
          setValidating(false);
        }
      }
    },
    [open, repoPath, baseRef, headRef, localTools, supportsTools, onSubmit, choice]
  );

  // One field style for all three (#690): the app's boxed field on the card surface, with the shared focus ring,
  // rather than underlines that turned into a box only on focus.
  const inputClass =
    'min-w-0 w-full h-9 rounded-md border border-input bg-card px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)] transition-colors';

  const refOptions = [...new Set([...refs.branches, ...refs.tags])];

  return (
    <form className="or-form" hidden={!open} onSubmit={handleSubmit}>
      <div className="or-body">
        <div className="or-local">
          {(providerStatus === 'missing' || providerStatus === 'failed') && (
            <p className="text-sm" role="status">
              {providerStatus === 'failed'
                ? 'Could not check the selected AI tool.'
                : 'This AI tool is missing. Choose another here or in the next step.'}
              <Button type="button" size="sm" variant="link" onClick={onSetup}>
                AI setup
              </Button>
              <Button type="button" size="sm" variant="link" onClick={onCheck}>
                Check again
              </Button>
            </p>
          )}
          <div className="flex flex-col gap-1">
            <label className="slide-meta text-foreground/70" htmlFor="local-repo-path">
              Repository
            </label>
            <div className="flex items-center gap-2">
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
              />
              <button
                type="button"
                onClick={() => void handleBrowse()}
                disabled={validating || browsing}
                className="shrink-0 whitespace-nowrap h-9 px-3 rounded-md border border-input bg-background text-sm text-foreground hover:bg-accent hover:text-accent-foreground transition-colors flex items-center gap-1.5 disabled:opacity-50"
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

          <div className="or-refs">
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
                  edited.current.base = true;
                  setBaseRef(e.target.value);
                  setError(null);
                }}
                disabled={validating || browsing}
                className={inputClass}
                required
              />
            </div>
            <button
              type="button"
              className="or-icon"
              aria-label="Swap base and head"
              disabled={validating || browsing}
              onClick={() => setRange(headRef, baseRef)}
            >
              <ArrowRightLeft size={15} />
            </button>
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
                  edited.current.head = true;
                  setHeadRef(e.target.value);
                  setError(null);
                }}
                disabled={validating || browsing}
                className={inputClass}
                required
              />
            </div>
          </div>

          <fieldset className="or-shortcuts" disabled={validating || browsing}>
            <button type="button" onClick={() => setRange('HEAD~1', 'HEAD')}>
              Last commit
            </button>
            <button type="button" onClick={() => setRange(refs.defaultBase ?? 'HEAD~1', refs.defaultHead ?? 'HEAD')}>
              Current branch
            </button>
            {refs.defaultBase && (
              <button type="button" onClick={() => setRange(refs.defaultBase ?? baseRef, headRef)}>
                Use {refs.defaultBase}
              </button>
            )}
          </fieldset>
          <div id="local-repo-status" className="min-h-[1.25rem] slide-meta" aria-live="polite">
            {error ? (
              <div className="text-destructive">
                <p className="text-sm font-medium">{error.title}</p>
                <p className="text-sm break-words mt-0.5">{error.hint}</p>
                {error.detail && (
                  <p className="text-xs font-mono text-muted-foreground break-words mt-1">{error.detail}</p>
                )}
              </div>
            ) : baseRef.trim() && baseRef.trim() === headRef.trim() ? (
              <span>Pick two different commits to compare.</span>
            ) : loadingRefs ? (
              <LoadingIndicator>Reading branches…</LoadingIndicator>
            ) : preview ? (
              <DiffPreview count={preview.changedFileCount} mergeBase={preview.mergeBase} loading={loadingPreview} />
            ) : loadingPreview ? (
              <LoadingIndicator>Checking diff…</LoadingIndicator>
            ) : null}
          </div>

          <label className="or-provider">
            AI tool
            <select
              value={provider}
              disabled={validating || browsing}
              onChange={(e) => {
                setChoice(e.target.value as Provider);
                setLocalTools(false);
              }}
            >
              {PROVIDER_IDS.map((id) => (
                <option key={id} value={id}>
                  {PROVIDERS[id].label}
                </option>
              ))}
            </select>
          </label>
          {/* Tool-mode opt-in. Off by default because running project-local
              scripts is a trust boundary — it executes code from whichever
              branch is checked out. */}
          <label htmlFor="local-tools" className="flex items-start gap-3 cursor-pointer select-none group">
            <input
              id="local-tools"
              type="checkbox"
              checked={supportsTools && localTools}
              disabled={!supportsTools || validating || browsing}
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
              </span>
            </div>
          </label>
        </div>
        <div className="or-preview">
          <div className="or-scope">
            <FolderGit2 size={15} />
            {repoPath.trim().split(/[\\/]/).filter(Boolean).at(-1) || 'Local repository'}
          </div>
          <h3>
            {preview
              ? `${preview.changedFileCount.toLocaleString()} changed file${preview.changedFileCount === 1 ? '' : 's'}`
              : 'Compare Git refs'}
          </h3>
          <div className="or-branches">
            <GitBranch size={14} />
            <code>{baseRef}</code>
            <ArrowLeft size={13} />
            <code>{headRef}</code>
          </div>
          <dl>
            <dt>Merge base</dt>
            <dd>
              <code>{preview?.mergeBase?.slice(0, 7) ?? '—'}</code>
            </dd>
            <dt>AI tool</dt>
            <dd>{PROVIDERS[provider].label}</dd>
            <dt>Project tools</dt>
            <dd>{supportsTools && localTools ? 'Allowed' : 'Off'}</dd>
          </dl>
          {preview?.files?.length ? (
            <>
              <strong>Changed files</strong>
              {preview.files.map((file) => (
                <div key={file.path} className="or-file" title={file.path}>
                  <FileText size={13} />
                  <code>{file.path}</code>
                  <span className="or-stats">
                    <span>+{file.additions}</span> −{file.deletions}
                  </span>
                </div>
              ))}
              {preview.changedFileCount > preview.files.length && (
                <p>
                  Showing {preview.files.length} of {preview.changedFileCount} files
                </p>
              )}
            </>
          ) : (
            <p>Compare branches, tags or commits. You can choose files and adjust model settings in the next step.</p>
          )}
        </div>
      </div>
      <footer className="or-footer">
        <span>Project tools {supportsTools && localTools ? 'enabled' : 'off'}</span>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={
            validating ||
            browsing ||
            !repoPath.trim() ||
            !baseRef.trim() ||
            !headRef.trim() ||
            baseRef.trim() === headRef.trim() ||
            preview?.changedFileCount === 0
          }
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
      </footer>
    </form>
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

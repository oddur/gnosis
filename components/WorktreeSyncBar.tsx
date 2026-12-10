import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, SquareTerminal } from 'lucide-react';
import { Button } from './ui/button';
import { toast } from './ui/toast';
import { registerSettled } from '../lib/test-settled';
import { isForkPr, requestWorktreeTerminal, syncLabel, type WorktreePr, type WorktreeSync } from '../lib/pr-worktree';

const message = (reason: unknown) =>
  (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/**
 * Keeping in step (docs/local-work.md, "Open in worktree"): the PR link's line under its local scopes. "PR has N new
 * commits · Pull" fast-forwards (main runs `git merge --ff-only` to the commit shown, only when nothing uncommitted would
 * conflict; otherwise Pull is off with the reason). "Diverged: X here, Y on GitHub" points to the terminal: Gnosis never
 * merges, rebases or pushes. The PR's branch is fetched on the Local work rule: on open and focus at most every 10
 * minutes, and on the reader's Refresh; a Local work pass recounts without fetching.
 */
export function WorktreeSyncBar({
  repo,
  path,
  pr,
  checkedAt,
}: {
  repo: string;
  path: string;
  pr: WorktreePr;
  /** The Local work pass the counts follow: a new pass recounts, without a fetch. */
  checkedAt?: number;
}) {
  const [sync, setSync] = useState<WorktreeSync>();
  const [pulling, setPulling] = useState(false);
  const [error, setError] = useState('');
  const [canAddFork, setCanAddFork] = useState(false);
  const [addingFork, setAddingFork] = useState(false);
  const request = useRef(0);
  const settled = useRef(false);
  const prKey = JSON.stringify(pr);
  const read = (reason: 'open' | 'focus' | 'poll' | 'manual') => {
    const id = ++request.current;
    void window.electronAPI
      .getWorktreeSync(repo, path, pr, reason)
      .then(
        (next) => {
          if (id !== request.current) return;
          setSync(next);
          setError('');
        },
        (reason: unknown) => {
          if (id === request.current) setError(message(reason));
        }
      )
      .finally(() => {
        if (id === request.current) settled.current = true;
      });
  };
  useEffect(() => {
    settled.current = false;
    read('open');
    const focus = () => read('focus');
    window.addEventListener('focus', focus);
    // Browser checks read the line once its first answer is in (lib/test-settled.ts).
    const unregister = registerSettled('worktree-sync', () => settled.current || 'waiting for the first comparison');
    return () => {
      window.removeEventListener('focus', focus);
      unregister();
    };
  }, [repo, path, prKey]);
  const firstPass = useRef(true);
  useEffect(() => {
    if (firstPass.current) {
      firstPass.current = false;
      return;
    }
    read('poll');
  }, [checkedAt]);
  // "Add fork remote" only where GitHub says the author allows maintainer edits.
  useEffect(() => {
    setCanAddFork(false);
    if (!sync?.forkWithoutRemote || !isForkPr(pr)) return;
    let live = true;
    void window.electronAPI
      .getPrActionState(pr.url)
      .then((state) => {
        if (live) setCanAddFork(state.maintainerCanModify === true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [sync?.forkWithoutRemote, pr.url]);

  const label = sync ? syncLabel(sync) : '';
  const target = { repo, path };
  if (!label && !sync?.fetchError && !canAddFork && !error) return null;
  return (
    <div className="changes-notice worktree-sync" role="status" data-worktree-sync={sync?.state ?? 'unknown'}>
      {label && <span className="worktree-sync-label">{label}</span>}
      {sync?.state === 'behind' && (
        <Button
          size="xs"
          variant="outline"
          disabled={!sync.canPull || pulling}
          title={sync.canPull ? `Fast-forward to ${sync.targetRef ?? 'the PR’s branch'}. Nothing is pushed.` : sync.reason}
          data-worktree-pull=""
          onClick={() => {
            if (!sync.target) return;
            setPulling(true);
            void window.electronAPI
              .pullWorktree(repo, path, pr, sync.target)
              .then(
                (next) => {
                  setSync(next);
                  toast.add({ type: 'success', title: 'Pulled the PR’s new commits' });
                },
                (reason: unknown) => toast.add({ type: 'error', title: 'Could not pull', description: message(reason) })
              )
              .finally(() => setPulling(false));
          }}
        >
          <ArrowDownToLine aria-hidden="true" />
          {pulling ? 'Pulling…' : 'Pull'}
        </Button>
      )}
      {sync?.state === 'behind' && !sync.canPull && sync.reason && <span className="worktree-sync-reason">{sync.reason}</span>}
      {sync?.state === 'diverged' && (
        <span className="worktree-sync-reason">
          Gnosis doesn’t merge or rebase for you. In the terminal, run <code>git pull --rebase</code> or{' '}
          <code>git merge {sync.targetRef ?? 'the PR’s branch'}</code>.
        </span>
      )}
      {(sync?.state === 'diverged' || (sync?.state === 'behind' && !sync.canPull)) && (
        <Button size="xs" variant="ghost" data-worktree-open-drawer="" onClick={() => requestWorktreeTerminal(target)}>
          <SquareTerminal aria-hidden="true" />
          Open terminal drawer
        </Button>
      )}
      {sync?.fetchError && (
        <button type="button" title={sync.fetchError} onClick={() => read('manual')}>
          Couldn’t fetch the PR’s branch · Retry
        </button>
      )}
      {canAddFork && (
        <Button
          size="xs"
          variant="ghost"
          disabled={addingFork}
          title="The author allows edits from maintainers: add the fork as a remote, so you can push this branch from your terminal."
          onClick={() => {
            setAddingFork(true);
            void window.electronAPI
              .addWorktreeForkRemote(repo, path, pr)
              .then(
                ({ remote }) => {
                  toast.add({ type: 'success', title: `Added the fork as remote ${remote}`, description: 'The branch now tracks it. Gnosis never pushes.' });
                  read('poll');
                },
                (reason: unknown) => toast.add({ type: 'error', title: 'Could not add the fork', description: message(reason) })
              )
              .finally(() => setAddingFork(false));
          }}
        >
          Add fork remote
        </Button>
      )}
      {error && <span className="worktree-sync-reason">Couldn’t compare with GitHub: {error}</span>}
    </div>
  );
}

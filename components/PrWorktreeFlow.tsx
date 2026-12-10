import { useEffect, useState } from 'react';
import { FolderGit2, FolderPlus } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { toast } from './ui/toast';
import { LoadingIndicator } from './LoadingState';
import { useTerminalAppOpener } from './OpenTerminalApp';
import { requestWorktreeTerminal, type OpenWorktreeResult, type WorktreePr } from '../lib/pr-worktree';
import { publishFlow, setFlowOpened, startPrWorktree, useFlowState, flowMessage as message } from '../lib/pr-worktree-flow';

/**
 * Open in worktree's dialogs and notice (docs/local-work.md): progress while main checks out the branch, "Link an existing
 * clone…" or "Clone it…" when the repository has no linked clone, a remote picker when no remote matches, and the notice
 * once the worktree is ready, with Open in editor · Open in terminal · Open terminal drawer. Mounted once.
 */
export function PrWorktreeFlow({
  onOpened,
}: {
  /** The worktree is listed: switch the PR's Changes to Local branch. */
  onOpened: (result: Extract<OpenWorktreeResult, { status: 'opened' }>, pr: WorktreePr) => void;
}) {
  const current = useFlowState();
  const terminalApp = useTerminalAppOpener();
  const [linking, setLinking] = useState(false);
  useEffect(() => {
    return setFlowOpened((result, pr) => {
      onOpened(result, pr);
      void notice(result, pr);
    });
  });
  useEffect(() => {
    if (current?.kind !== 'cloning') return;
    const off: unknown = window.electronAPI.onCloneProgress((progress) => {
      publishFlow((now) => (now?.kind === 'cloning' && progress.repo === now.repo ? { ...now, progress: progress.text } : now));
    });
    return typeof off === 'function' ? (off as () => void) : undefined;
  }, [current?.kind]);

  async function notice(result: Extract<OpenWorktreeResult, { status: 'opened' }>, pr: WorktreePr) {
    const target = { repo: result.repo, path: result.path };
    // The saved setup command runs in the worktree's terminal, visibly, never before it was saved (and confirmed).
    let setup = '';
    if (result.created && result.setupCommand) {
      try {
        const terminal = await window.electronAPI.runWorktreeSetup(result.repo, result.path);
        if (terminal) setup = `Running ${result.setupCommand} in the terminal drawer.`;
      } catch (error) {
        setup = `Setup did not start: ${message(error)}`;
      }
    }
    const copied = result.copied.length ? `Copied ${result.copied.join(', ')}.` : '';
    const skipped = result.skipped.length
      ? `Not copied: ${result.skipped.map((entry) => `${entry.path} (${entry.reason})`).join(', ')}.`
      : '';
    toast.add({
      type: 'success',
      title: result.created ? `Worktree ready · ${result.branch}` : `PR #${pr.number} is in ${result.path}`,
      description: [result.created ? result.path : '', copied, skipped, setup].filter(Boolean).join(' '),
      timeout: 20_000,
      actionProps: {
        children: 'Open in editor',
        onClick: () =>
          void window.electronAPI.openWorktreeInEditor(result.repo, result.path).then(
            (answer) => {
              if (answer.status !== 'opened')
                toast.add({ type: 'error', title: 'Could not open the editor', description: 'message' in answer ? answer.message : '' });
            },
            (error: unknown) => toast.add({ type: 'error', title: 'Could not open the editor', description: message(error) })
          ),
      },
      data: {
        actions: [
          { label: 'Open in terminal', onClick: () => void terminalApp.open(target.repo, target.path) },
          { label: 'Open terminal drawer', onClick: () => requestWorktreeTerminal(target) },
        ],
      },
    });
  }

  const close = () => publishFlow(undefined);
  const busy = current?.kind === 'working' || current?.kind === 'cloning' || linking;
  return (
    <>
      {terminalApp.chooser}
      <Dialog open={!!current} onOpenChange={(next) => !next && !busy && close()}>
        <DialogContent className="pr-worktree-dialog" showCloseButton={!busy} data-pr-worktree-dialog={current?.kind}>
          {current?.kind === 'working' && (
            <>
              <DialogHeader>
                <DialogTitle>Open PR #{current.pr.number} in a worktree</DialogTitle>
                <DialogDescription>Gnosis fetches the PR’s branch and checks it out in a new folder. Nothing is pushed.</DialogDescription>
              </DialogHeader>
              <LoadingIndicator>{current.text}</LoadingIndicator>
            </>
          )}
          {current?.kind === 'no-clone' && (
            <>
              <DialogHeader>
                <DialogTitle>Link a clone of {current.repo}</DialogTitle>
                <DialogDescription>
                  A worktree is made from a clone on your computer. Link the clone you have, or let Gnosis clone the repository.
                  Gnosis never uses its own hidden research clone for this.
                </DialogDescription>
              </DialogHeader>
              {current.error && (
                <p role="alert" className="pr-worktree-error">
                  {current.error}
                </p>
              )}
              <DialogFooter>
                <Button variant="ghost" disabled={busy} onClick={close}>
                  Cancel
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  data-pr-worktree-clone=""
                  onClick={() => {
                    const { pr, repo } = current;
                    publishFlow({ kind: 'cloning', pr, repo });
                    void window.electronAPI
                      .cloneForWorktree(repo)
                      .then((answer) => {
                        if (answer.status === 'cloned') return startPrWorktree(pr);
                        publishFlow({ kind: 'no-clone', pr, repo, ...(answer.status === 'failed' ? { error: answer.message } : {}) });
                      })
                      .catch((error: unknown) => publishFlow({ kind: 'no-clone', pr, repo, error: message(error) }));
                  }}
                >
                  <FolderPlus aria-hidden="true" />
                  Clone it…
                </Button>
                <Button
                  autoFocus
                  disabled={busy}
                  data-pr-worktree-link=""
                  onClick={() => {
                    const { pr, repo } = current;
                    setLinking(true);
                    void (async () => {
                      try {
                        const directory = await window.electronAPI.pickRepoDir();
                        if (!directory) return;
                        // Main checks that a remote of the folder points at this repository, as Settings does.
                        await window.electronAPI.connectLocalClone(repo, directory);
                        setLinking(false);
                        await startPrWorktree(pr);
                      } catch (error) {
                        publishFlow({ kind: 'no-clone', pr, repo, error: message(error) });
                      } finally {
                        setLinking(false);
                      }
                    })();
                  }}
                >
                  <FolderGit2 aria-hidden="true" />
                  Link an existing clone…
                </Button>
              </DialogFooter>
            </>
          )}
          {current?.kind === 'cloning' && (
            <>
              <DialogHeader>
                <DialogTitle>Cloning {current.repo}</DialogTitle>
                <DialogDescription>Then Gnosis links the clone and opens PR #{current.pr.number} in a worktree.</DialogDescription>
              </DialogHeader>
              <p className="pr-worktree-progress" aria-live="polite">
                {current.progress ?? 'Starting git clone…'}
              </p>
              <DialogFooter>
                <Button variant="ghost" onClick={() => void window.electronAPI.cancelCloneForWorktree()}>
                  Stop cloning
                </Button>
              </DialogFooter>
            </>
          )}
          {current?.kind === 'choose-remote' && (
            <>
              <DialogHeader>
                <DialogTitle>Which remote is {current.repo}?</DialogTitle>
                <DialogDescription>
                  No remote of your clone points at {current.repo} on GitHub. Choose the one to fetch PR #{current.pr.number} from.
                </DialogDescription>
              </DialogHeader>
              {current.remotes.length ? (
                <div className="pr-worktree-remotes" role="group" aria-label="Remotes">
                  {current.remotes.map((remote, index) => (
                    <Button
                      key={remote.name}
                      variant="outline"
                      autoFocus={index === 0}
                      data-pr-worktree-remote={remote.name}
                      onClick={() => void startPrWorktree(current.pr, remote.name)}
                    >
                      <span>{remote.name}</span>
                      <code>{remote.url}</code>
                    </Button>
                  ))}
                </div>
              ) : (
                <p className="pr-worktree-error">This clone has no remotes. Add one in Git, then try again.</p>
              )}
              <DialogFooter>
                <Button variant="ghost" onClick={close}>
                  Cancel
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

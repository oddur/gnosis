import { useEffect, useRef, useState } from 'react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { toast } from './ui/toast';
import { LoadingIndicator } from './LoadingState';
import { removalLosses, type WorktreeRemoval } from '../lib/pr-worktree';

const message = (reason: unknown) =>
  (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

type Step =
  | { kind: 'checking'; repo: string; path: string }
  | { kind: 'confirm'; removal: WorktreeRemoval }
  | { kind: 'blocked'; removal: WorktreeRemoval; changed?: boolean }
  | { kind: 'discard'; removal: WorktreeRemoval }
  | { kind: 'removing'; removal: WorktreeRemoval }
  | { kind: 'branch'; repo: string; path: string; branch: string; prHeadSha?: string; error?: string }
  | { kind: 'refused'; repo: string; path: string; message: string };

/** What removing would lose, in lists the reader can check. */
export function RemovalLosses({ removal }: { removal: WorktreeRemoval }) {
  const more = (shown: number, total: number) => (total > shown ? <li className="worktree-removal-more">and {total - shown} more</li> : null);
  return (
    <div className="worktree-removal-losses" data-worktree-removal-losses="">
      {removal.counts.uncommitted > 0 && (
        <section>
          <h3>{plural(removal.counts.uncommitted, 'uncommitted change')}</h3>
          <ul>
            {removal.uncommitted.map((file) => (
              <li key={file}>
                <code>{file}</code>
              </li>
            ))}
            {more(removal.uncommitted.length, removal.counts.uncommitted)}
          </ul>
        </section>
      )}
      {removal.counts.untracked > 0 && (
        <section>
          <h3>{plural(removal.counts.untracked, 'untracked file')}</h3>
          <ul>
            {removal.untracked.map((file) => (
              <li key={file}>
                <code>{file}</code>
              </li>
            ))}
            {more(removal.untracked.length, removal.counts.untracked)}
          </ul>
        </section>
      )}
      {removal.counts.unpushed > 0 && (
        <section>
          <h3>{plural(removal.counts.unpushed, 'unpushed commit')}</h3>
          <ul>
            {removal.unpushed.map((commit) => (
              <li key={commit.sha}>
                <code>{commit.sha.slice(0, 7)}</code> {commit.subject}
              </li>
            ))}
            {more(removal.unpushed.length, removal.counts.unpushed)}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * Remove worktree… (docs/local-work.md, "Open in worktree"). Main checks what would be lost first. A clean worktree is
 * removed after one confirmation; anything uncommitted, untracked or unpushed is listed, and "Remove anyway" needs a
 * second confirmation that names the count. The main checkout is never offered. After the removal, deleting the branch
 * is offered; main deletes it only when every commit is on a remote. Mounted once; opened by `requestWorktreeRemoval`.
 */
export function WorktreeRemoveDialog() {
  const [step, setStep] = useState<Step>();
  // The PR's head, when the removal came from a merged or closed PR: main counts commits up to it as pushed.
  const prHead = useRef<string | undefined>(undefined);
  const check = async (repo: string, path: string, changed?: boolean, confirmed?: boolean) => {
    setStep({ kind: 'checking', repo, path });
    try {
      const removal = await window.electronAPI.getWorktreeRemoval(repo, path, prHead.current);
      if (removal.refusal) setStep({ kind: 'refused', repo, path, message: removal.refusal });
      else if (removalLosses(removal)) setStep({ kind: 'blocked', removal, changed });
      else if (confirmed) await remove(removal, false);
      else setStep({ kind: 'confirm', removal });
    } catch (error) {
      setStep({ kind: 'refused', repo, path, message: message(error) });
    }
  };
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ repo?: unknown; path?: unknown; confirmed?: unknown; prHeadSha?: unknown }>).detail;
      prHead.current = typeof detail?.prHeadSha === 'string' ? detail.prHeadSha : undefined;
      if (typeof detail?.repo === 'string' && typeof detail.path === 'string')
        void check(detail.repo, detail.path, false, detail.confirmed === true);
    };
    window.addEventListener('gnosis-remove-worktree', open);
    return () => window.removeEventListener('gnosis-remove-worktree', open);
  }, []);
  const remove = async (removal: WorktreeRemoval, force: boolean) => {
    setStep({ kind: 'removing', removal });
    try {
      const result = await window.electronAPI.removeWorktree(removal.repo, removal.path, {
        ...(force ? { force, token: removal.token } : {}),
        ...(prHead.current ? { prHeadSha: prHead.current } : {}),
      });
      if (result.status === 'blocked') {
        // Something changed since the reader looked: show what is there now.
        setStep({ kind: 'blocked', removal: result.removal, changed: true });
        return;
      }
      if (result.status === 'failed') {
        setStep({ kind: 'refused', repo: removal.repo, path: removal.path, message: result.message });
        return;
      }
      toast.add({ type: 'success', title: `Removed worktree ${folderName(removal.path)}` });
      if (result.branch)
        setStep({ kind: 'branch', repo: removal.repo, path: removal.path, branch: result.branch, ...(prHead.current ? { prHeadSha: prHead.current } : {}) });
      else setStep(undefined);
    } catch (error) {
      setStep({ kind: 'refused', repo: removal.repo, path: removal.path, message: message(error) });
    }
  };
  const busy = step?.kind === 'checking' || step?.kind === 'removing';
  const name = step && 'removal' in step ? folderName(step.removal.path) : step ? folderName(step.path) : '';
  return (
    <Dialog open={!!step} onOpenChange={(next) => !next && !busy && setStep(undefined)}>
      <DialogContent className="worktree-remove-dialog" showCloseButton={!busy} data-worktree-remove={step?.kind}>
        {(step?.kind === 'checking' || step?.kind === 'removing') && (
          <>
            <DialogHeader>
              <DialogTitle>Remove worktree {name}</DialogTitle>
              <DialogDescription>{step.kind === 'checking' ? 'Checking what the worktree holds…' : 'Removing…'}</DialogDescription>
            </DialogHeader>
            <LoadingIndicator>{step.kind === 'checking' ? 'Checking…' : 'Removing…'}</LoadingIndicator>
          </>
        )}
        {step?.kind === 'confirm' && (
          <>
            <DialogHeader>
              <DialogTitle>Remove worktree {name}?</DialogTitle>
              <DialogDescription>
                Nothing is uncommitted or unpushed. Gnosis runs <code>git worktree remove</code>; ignored files in the folder,
                such as build output, go with it. Running terminals in it close.
              </DialogDescription>
            </DialogHeader>
            <p className="worktree-remove-path">{step.removal.path}</p>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setStep(undefined)}>
                Cancel
              </Button>
              <Button autoFocus data-worktree-remove-confirm="" onClick={() => void remove(step.removal, false)}>
                Remove worktree
              </Button>
            </DialogFooter>
          </>
        )}
        {step?.kind === 'blocked' && (
          <>
            <DialogHeader>
              <DialogTitle>{name} has work that isn’t on GitHub</DialogTitle>
              <DialogDescription>
                {step.changed ? 'The worktree changed since you looked. ' : ''}Removing it would lose what is listed here. Commit
                and push it from the terminal first, or remove the worktree anyway.
              </DialogDescription>
            </DialogHeader>
            <RemovalLosses removal={step.removal} />
            <DialogFooter>
              <Button variant="ghost" onClick={() => void check(step.removal.repo, step.removal.path)}>
                Check again
              </Button>
              <Button autoFocus variant="outline" onClick={() => setStep(undefined)}>
                Keep worktree
              </Button>
              <Button variant="destructive" data-worktree-remove-anyway="" onClick={() => setStep({ kind: 'discard', removal: step.removal })}>
                Remove anyway (discard {plural(removalLosses(step.removal), 'change')})
              </Button>
            </DialogFooter>
          </>
        )}
        {step?.kind === 'discard' && (
          <>
            <DialogHeader>
              <DialogTitle>Discard {plural(removalLosses(step.removal), 'change')} for good?</DialogTitle>
              <DialogDescription>
                The uncommitted changes and untracked files are deleted with the folder. Unpushed commits stay only on the branch
                until it is deleted. This can’t be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button autoFocus variant="outline" onClick={() => setStep({ kind: 'blocked', removal: step.removal })}>
                Back
              </Button>
              <Button variant="destructive" data-worktree-remove-discard="" onClick={() => void remove(step.removal, true)}>
                Discard and remove
              </Button>
            </DialogFooter>
          </>
        )}
        {step?.kind === 'branch' && (
          <>
            <DialogHeader>
              <DialogTitle>Delete the branch {step.branch} too?</DialogTitle>
              <DialogDescription>
                Gnosis deletes it only when every commit on it is on a remote. Otherwise it stays.
              </DialogDescription>
            </DialogHeader>
            {step.error && (
              <p role="alert" className="pr-worktree-error">
                {step.error}
              </p>
            )}
            <DialogFooter>
              <Button autoFocus variant="outline" onClick={() => setStep(undefined)}>
                Keep branch
              </Button>
              {!step.error && (
                <Button
                  data-worktree-delete-branch=""
                  onClick={() =>
                    void window.electronAPI.deleteWorktreeBranch(step.repo, step.branch, step.prHeadSha).then(
                      (answer) => {
                        if (answer.status === 'deleted') {
                          toast.add({ type: 'success', title: `Deleted branch ${step.branch}` });
                          setStep(undefined);
                        } else setStep({ ...step, error: answer.message });
                      },
                      (error: unknown) => setStep({ ...step, error: message(error) })
                    )
                  }
                >
                  Delete branch
                </Button>
              )}
            </DialogFooter>
          </>
        )}
        {step?.kind === 'refused' && (
          <>
            <DialogHeader>
              <DialogTitle>Can’t remove {name}</DialogTitle>
              <DialogDescription>{step.message}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button autoFocus onClick={() => setStep(undefined)}>
                Close
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export interface CleanupCandidate {
  repo: string;
  path: string;
  branch?: string;
  pr: { url: string; number: number; title?: string; state: 'merged' | 'closed'; headSha?: string };
  /** Clean and pushed, from the last Local work pass. Main checks again before it removes anything. */
  ready: boolean;
}

/**
 * Clean up merged… (docs/local-work.md): worktrees whose PR merged or closed, as a checklist. Only clean, pushed ones
 * can be ticked; each is removed through the same checks as Remove worktree…, never forced. Their branches go too when
 * every commit is on a remote. Nothing happens until the reader confirms.
 */
export function CleanupMergedDialog({
  candidates,
  loading,
  onClose,
}: {
  candidates: CleanupCandidate[];
  loading: boolean;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<Set<string>>(() => new Set());
  const [deleteBranches, setDeleteBranches] = useState(true);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    setChosen(new Set(candidates.filter((candidate) => candidate.ready).map((candidate) => candidate.path)));
  }, [candidates]);
  const run = async () => {
    setBusy(true);
    const next = new Map<string, string>();
    for (const candidate of candidates.filter((entry) => chosen.has(entry.path))) {
      try {
        const head = candidate.pr.headSha;
        const result = await window.electronAPI.removeWorktree(candidate.repo, candidate.path, head ? { prHeadSha: head } : {});
        if (result.status === 'removed') {
          let note = 'Removed';
          if (deleteBranches && result.branch) {
            const branch = await window.electronAPI.deleteWorktreeBranch(candidate.repo, result.branch, head).catch((error: unknown) => ({ status: 'kept' as const, message: message(error) }));
            note = branch.status === 'deleted' ? 'Removed with its branch' : `Removed. ${branch.message}`;
          }
          next.set(candidate.path, note);
        } else if (result.status === 'blocked') next.set(candidate.path, 'Kept: it has work that isn’t on GitHub now');
        else next.set(candidate.path, `Kept: ${result.message}`);
      } catch (error) {
        next.set(candidate.path, `Kept: ${message(error)}`);
      }
      setResults(new Map(next));
    }
    setBusy(false);
    setChosen(new Set());
  };
  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="worktree-cleanup-dialog" showCloseButton={!busy} data-worktree-cleanup="">
        <DialogHeader>
          <DialogTitle>Clean up merged worktrees</DialogTitle>
          <DialogDescription>
            Worktrees whose PR merged or closed. Only clean, pushed ones can be removed here; use Remove worktree… for the rest.
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <LoadingIndicator>Checking PRs…</LoadingIndicator>
        ) : !candidates.length ? (
          <p className="worktree-cleanup-empty">No worktree has a merged or closed PR.</p>
        ) : (
          <ul className="worktree-cleanup-list">
            {candidates.map((candidate) => (
              <li key={candidate.path}>
                <label data-worktree-cleanup-item={candidate.path}>
                  <input
                    type="checkbox"
                    checked={chosen.has(candidate.path)}
                    disabled={!candidate.ready || busy || results.has(candidate.path)}
                    onChange={(event) => {
                      const next = new Set(chosen);
                      if (event.target.checked) next.add(candidate.path);
                      else next.delete(candidate.path);
                      setChosen(next);
                    }}
                  />
                  <span className="worktree-cleanup-name">
                    <span>{folderName(candidate.path)}</span>
                    <span className="worktree-cleanup-detail">
                      PR #{candidate.pr.number} {candidate.pr.state}
                      {candidate.ready ? '' : ' · has work that isn’t on GitHub'}
                      {results.get(candidate.path) ? ` · ${results.get(candidate.path)}` : ''}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {candidates.length > 0 && (
          <label className="worktree-cleanup-branches">
            <input type="checkbox" checked={deleteBranches} disabled={busy} onChange={(event) => setDeleteBranches(event.target.checked)} />
            Also delete their branches, when every commit is on a remote
          </label>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {results.size ? 'Done' : 'Cancel'}
          </Button>
          <Button disabled={busy || !chosen.size} data-worktree-cleanup-run="" onClick={() => void run()}>
            {busy ? 'Removing…' : `Remove ${plural(chosen.size, 'worktree')}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

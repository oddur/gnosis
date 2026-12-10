import { useContext, useState } from 'react';
import { FolderGit2, FolderMinus } from 'lucide-react';
import { Button } from './ui/button';
import { LocalPrLinksContext } from './LocalPrBadge';
import { shortcutLabel } from './PrActions';
import { useLocalWork } from '../lib/use-local-work';
import { worktreeForPr } from '../lib/local-pr-link';
import { cleanAndPushed, requestWorktreeRemoval, stackTopMember, worktreePrFor } from '../lib/pr-worktree';
import { requestPrWorktree } from '../lib/pr-worktree-flow';
import { isLocalUrl } from '../lib/local-url';
import type { ReviewSubject } from '../lib/workbench';

/**
 * The PR header's Open in worktree (docs/local-work.md): "Open in worktree", or "Go to worktree" when the PR's branch is
 * checked out in a linked clone. A stack offers its top PR. After a merge or close, a clean and pushed worktree offers
 * "PR merged · Remove worktree", which removes it in one click (main checks again first; nothing is removed by itself).
 */
export function PrWorktreeHeaderAction({ subject }: { subject: Pick<ReviewSubject, 'kind' | 'members' | 'edges'> }) {
  const links = useContext(LocalPrLinksContext);
  const snapshot = useLocalWork(false);
  const [removing, setRemoving] = useState(false);
  const member = subject.kind === 'stack' ? stackTopMember(subject.members, subject.edges) : subject.members[0];
  if (!member || subject.kind === 'local' || isLocalUrl(member.url)) return null;
  const open = member.state === 'open' && !member.merged;
  if (!open) {
    if (subject.kind === 'stack') return null;
    const held = worktreeForPr(snapshot, member);
    if (!held || !cleanAndPushed(held.worktree, member.headSha)) return null;
    return (
      <Button
        variant="ghost"
        size="sm"
        className="pr-worktree-action"
        data-pr-worktree-merged=""
        disabled={removing}
        title={`${held.worktree.path} has nothing uncommitted or unpushed`}
        onClick={() => {
          setRemoving(true);
          requestWorktreeRemoval({
            repo: held.repo,
            path: held.worktree.path,
            ...(held.worktree.branch ? { branch: held.worktree.branch } : {}),
            confirmed: true,
            ...(member.headSha ? { prHeadSha: member.headSha } : {}),
          });
          setRemoving(false);
        }}
      >
        <FolderMinus aria-hidden="true" />
        {member.merged ? 'PR merged' : 'PR closed'} · Remove worktree
      </Button>
    );
  }
  const linked = !!links?.links.get(member.url);
  const label = linked ? 'Go to worktree' : 'Open in worktree';
  return (
    <Button
      variant="ghost"
      size="sm"
      className="pr-worktree-action"
      data-pr-worktree-action={linked ? 'go' : 'open'}
      title={`${label}${subject.kind === 'stack' ? ` (the top PR, #${member.number})` : ''}: work on the PR’s branch in its own folder (${shortcutLabel('W')})`}
      onClick={() => requestPrWorktree(worktreePrFor(member))}
    >
      <FolderGit2 aria-hidden="true" />
      <span>{label}</span>
    </Button>
  );
}

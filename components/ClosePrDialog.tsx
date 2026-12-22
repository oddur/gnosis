/**
 * Close PR's confirmation (#390): the PR, an optional comment for the people on it, and a danger-styled Close PR. It
 * reads GitHub's state fresh and refuses with `closeBlockedReason`. The Overview's To decide rows, its guided session
 * and the PR header's ⋯ menu and command palette all open this one dialog; the caller sends the confirmed request.
 */
import { useEffect, useId, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { closeBlockedReason, closeConfirmation, closeRequest, type PrActionState } from '../lib/pr-actions';
import { writeErrorDetail } from '../lib/write-failures';
import type { ReviewMember } from '../lib/workbench';

export function ClosePrDialog({ member, initialComment = '', onClose, onConfirm }: {
  member: ReviewMember | null;
  /** The comment to start with, such as the one a refused close kept for Retry. */
  initialComment?: string;
  onClose: () => void;
  /** The confirmed request. The page closes the dialog, hides the PR and sends it. */
  onConfirm: (request: ReturnType<typeof closeRequest>, member: ReviewMember) => void;
}) {
  const [state, setState] = useState<PrActionState>();
  const [error, setError] = useState('');
  const [comment, setComment] = useState('');
  const commentId = useId();
  useEffect(() => {
    setState(undefined);
    setError('');
    setComment(initialComment);
    if (!member) return;
    let cancelled = false;
    // Permissions and the current revision, read fresh, as Merge does.
    window.electronAPI.getPrActionState(member.url, true).then(
      (value) => { if (!cancelled) setState(value); },
      (cause: unknown) => { if (!cancelled) setError(writeErrorDetail(cause)); }
    );
    return () => { cancelled = true; };
  }, [member, initialComment]);
  const words = member ? closeConfirmation(member) : undefined;
  const blocked = state ? closeBlockedReason(state) : undefined;
  return (
    <Dialog open={!!member} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="pr-action-dialog" data-overview-dialog="close">
        <DialogHeader>
          <DialogTitle>{words?.title}</DialogTitle>
          <DialogDescription>{words?.body}</DialogDescription>
        </DialogHeader>
        <label className="overview-close-comment" htmlFor={commentId}>
          <span>Comment (optional)</span>
          <textarea id={commentId} rows={3} value={comment} maxLength={65000} placeholder="Why it is closing, for the people on the PR"
            onChange={(event) => setComment(event.target.value)} />
        </label>
        {!state && !error && (
          <p className="pr-action-note" role="status"><Loader2 size={16} className="motion-safe:animate-spin" />Checking GitHub…</p>
        )}
        {(blocked || error) && <p className="pr-action-error" role="alert">{blocked ?? error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={!state || !!blocked} data-overview-confirm
            onClick={() => { if (state && member) onConfirm(closeRequest(state, comment), member); }}>
            {words?.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

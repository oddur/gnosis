/**
 * The Overview's two GitHub writes (#390), each behind a confirmation like Merge: Nudge re-requests a reviewer's
 * review on your PRs, and Close PR closes one without merging, with an optional comment (`ClosePrDialog`, shared with
 * the PR header). Main refreshes after each write (`lib/github-write-refresh.ts`); the page hides a closing PR at once
 * and brings it back if GitHub refuses.
 */
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { nudgeConfirmation, nudgeRequests, type PersonGroup } from '../lib/morning';
import { writeErrorDetail } from '../lib/write-failures';

export function NudgeDialog({ group, onClose, onDone }: {
  group: PersonGroup | null;
  onClose: () => void;
  /** After GitHub answered: the PRs it accepted, and the first refusal. */
  onDone: (result: { sent: string[]; error?: string }) => void;
}) {
  const [busy, setBusy] = useState(false);
  const words = group ? nudgeConfirmation(group) : undefined;
  const submit = async () => {
    if (!group) return;
    setBusy(true);
    const sent: string[] = [];
    let error: string | undefined;
    // One at a time, so a refusal stops the rest and nothing is sent twice.
    for (const request of nudgeRequests(group)) {
      try {
        await window.electronAPI.feedbackAction(request);
        sent.push(request.prUrl);
      } catch (cause) {
        error = writeErrorDetail(cause);
        break;
      }
    }
    setBusy(false);
    onDone({ sent, error });
  };
  return (
    <Dialog open={!!group} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent showCloseButton={!busy} className="pr-action-dialog" data-overview-dialog="nudge"
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
        onPointerDownOutside={(event) => { if (busy) event.preventDefault(); }}>
        <DialogHeader>
          <DialogTitle>{words?.title}</DialogTitle>
          <DialogDescription>{words?.body}</DialogDescription>
        </DialogHeader>
        {group?.nudge && (
          <ul className="pr-action-members">
            {group.nudge.members.map((member) => (
              <li key={member.url}>
                <span>{member.repo} #{member.number}</span>
                <span className="pr-action-note">{member.title}</span>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy} onClick={() => void submit()} data-overview-confirm>
            {busy ? (<><Loader2 size={14} className="motion-safe:animate-spin" />Sending…</>) : words?.action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

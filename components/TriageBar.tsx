import { useRef } from 'react';
import { ArrowLeft, ArrowRight, CircleCheck } from 'lucide-react';
import { Button } from './ui/button';
import { WorkbenchIcon } from './WorkbenchIcon';
import { nextOpen } from '../lib/triage';
import { requestSession, useSessionState } from '../lib/session-store';
import { useKeyboardShortcuts } from '../lib/use-keyboard-shortcuts';

/**
 * The Triage bar on a PR Triage opened, in the same tab: "Triage · 3 of 9", the way back to the PR's step with the
 * selection kept, and on to the next open step. Once the PR is finished here (a review submitted, or every change
 * viewed), Next is the bar's one filled action, so moving on is one press. Shown only on the PR Triage opened last.
 *
 * Keys: [ goes back, ] on. The PR page's own keys leave them free: J and K move between PRs, the tabs have letters,
 * and history is ⌘[ and ⌘] (Alt+← and Alt+→ off the Mac), all with a modifier or a letter. Only the bar of the tab in
 * front answers, and never while typing or in a dialog.
 */
export function TriageBar({ urls, onLeave }: { urls: readonly string[]; onLeave: () => void }) {
  const session = useSessionState();
  const bar = useRef<HTMLElement>(null);
  const index = session?.opened && urls.includes(session.opened) ? session.steps.findIndex((step) => step.url === session.opened) : -1;
  const shown = !!session && index >= 0;
  const go = (request: 'back' | 'next') => {
    if (!session || index < 0) return false;
    if (requestSession(request, session.steps[index].url)) onLeave();
  };
  useKeyboardShortcuts(
    {
      '[': () => go('back'),
      ']': () => go('next'),
      // Layouts that type [ and ] with Option (Icelandic, German, Nordic on the Mac).
      'alt+[': () => go('back'),
      'alt+]': () => go('next'),
    },
    { enabled: shown, scope: bar }
  );
  if (!session || index < 0) return null;
  const step = session.steps[index];
  const finished = session.finished.has(step.url);
  const following = session.steps.find((each) => each.id === nextOpen(session.steps.map((s) => (s.id === step.id ? { ...s, open: false } : s)), step.id));
  return (
    <nav ref={bar} className="session-bar" aria-label="Triage" data-session-bar data-triage-bar data-finished={finished || undefined}>
      <Button size="xs" variant="ghost" onClick={() => go('back')} title="Back to Triage, on this PR's step · [" aria-keyshortcuts="[">
        <ArrowLeft size={13} aria-hidden="true" />
        Back
        <kbd>[</kbd>
      </Button>
      <span className="session-bar-position">
        <WorkbenchIcon name="triage" size={13} />
        Triage · {index + 1} of {session.steps.length}
      </span>
      {finished && (
        <span className="session-bar-done" role="status">
          <CircleCheck size={14} aria-hidden="true" />
          Done here
        </span>
      )}
      <span className="session-bar-next">
        {following ? (
          <>
            <span className="session-bar-next-label">Next</span>
            <span className="session-bar-next-title">#{following.number} {following.title}</span>
          </>
        ) : (
          <span className="session-bar-next-label">Nothing else open</span>
        )}
      </span>
      <Button size="xs" variant={finished ? 'default' : 'outline'} onClick={() => go('next')} title={following ? `Back to Triage, on #${following.number} · ]` : 'Back to Triage · ]'} aria-keyshortcuts="]">
        Next
        <ArrowRight size={13} aria-hidden="true" />
        <kbd>]</kbd>
      </Button>
    </nav>
  );
}

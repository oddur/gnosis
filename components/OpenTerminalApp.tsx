import { useState } from 'react';
import { SquareArrowOutUpRight } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { toast } from './ui/toast';
import {
  TERMINAL_APP_NAMES,
  terminalAppPreference,
  type TerminalApp,
  type TerminalAppKind,
} from '../lib/terminal-apps';
import type { Preferences } from '../lib/types';

/** "Open in Ghostty", or "Open in terminal" before an app is chosen. */
export const openTerminalAppLabel = (preferences: Preferences | null | undefined) => {
  const kind = terminalAppPreference(preferences);
  return kind ? `Open in ${TERMINAL_APP_NAMES[kind]}` : 'Open in terminal';
};

/**
 * Opens the reader's terminal app in a listed worktree, with the picker when no app is saved yet. `chooser` renders the
 * picker; mount it once beside whatever calls `open`. Used by the Open in terminal button and Open in worktree's notice.
 */
export function useTerminalAppOpener() {
  const [choices, setChoices] = useState<TerminalApp[]>();
  const [target, setTarget] = useState<{ repo: string; folder: string }>();
  const [busy, setBusy] = useState(false);
  const open = async (repo: string, folder: string, choose?: TerminalAppKind) => {
    setBusy(true);
    setTarget({ repo, folder });
    try {
      const result = await window.electronAPI.openTerminalApp(repo, folder, choose);
      if (result.status === 'choose') setChoices(result.apps);
      else {
        setChoices(undefined);
        if (result.status === 'failed')
          toast.add({ type: 'error', title: 'Could not open a terminal', description: result.message });
      }
    } catch (error) {
      toast.add({
        type: 'error',
        title: 'Could not open a terminal',
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  };
  const chooser = (
    <Dialog open={!!choices} onOpenChange={(next) => !next && !busy && setChoices(undefined)}>
      <DialogContent className="open-terminal-app-dialog" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{choices?.length ? 'Open the worktree in which terminal?' : 'No terminal app found'}</DialogTitle>
          <DialogDescription>
            {choices?.length
              ? 'Gnosis remembers your choice. Change it in Settings › Integrations.'
              : 'Gnosis looks for Ghostty, iTerm, Terminal, Warp, Windows Terminal and x-terminal-emulator. Use the terminal at the bottom of the worktree instead (⌃`).'}
          </DialogDescription>
        </DialogHeader>
        {!!choices?.length && (
          <div className="open-terminal-app-choices" role="group" aria-label="Installed terminal apps">
            {choices.map((app, index) => (
              <Button
                key={app.kind}
                variant="outline"
                autoFocus={index === 0}
                disabled={busy}
                data-terminal-app={app.kind}
                onClick={() => target && void open(target.repo, target.folder, app.kind)}
              >
                {app.name}
              </Button>
            ))}
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={() => setChoices(undefined)}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { open, chooser, busy };
}

/**
 * Open terminal (docs/terminal.md): the worktree in the reader's own terminal app, as Open in editor opens a file in
 * their editor. Main reads the saved app; with none saved, or one no longer installed, a picker lists the installed
 * apps, and the choice is kept. Shown for every worktree Gnosis lists, standalone and inside its PR.
 */
export function OpenTerminalAppButton({
  repo,
  folder,
  preferences,
}: {
  repo: string;
  folder: string;
  preferences: Preferences | null | undefined;
}) {
  const { open, chooser, busy } = useTerminalAppOpener();
  const label = openTerminalAppLabel(preferences);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="open-terminal-app"
        title={`${label}, in this worktree’s folder`}
        data-open-terminal-app=""
        disabled={busy}
        onClick={() => void open(repo, folder)}
      >
        <SquareArrowOutUpRight size={14} aria-hidden="true" />
        {label}
      </Button>
      {chooser}
    </>
  );
}

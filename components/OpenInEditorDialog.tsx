import { useEffect, useState } from 'react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { toast } from './ui/toast';
import { useRepositorySettings } from '../lib/use-repository-settings';
import {
  checkoutCommand,
  dismissEditorPrompt,
  openInEditor,
  openInEditorLabel,
  useEditorPreference,
  useEditorPrompt,
} from '../lib/open-in-editor';

const short = (sha: string) => sha.slice(0, 7);

/**
 * What Open in editor says when it did not open the file (#405 phase 2): the clone is not at the PR's head, or there is
 * no linked clone. Mounted once, beside the repository settings it links to. A failure to launch is a toast.
 */
export function OpenInEditorDialog() {
  const prompt = useEditorPrompt();
  const preference = useEditorPreference();
  const { configure } = useRepositorySettings();
  const [copied, setCopied] = useState(false);
  const [opening, setOpening] = useState(false);
  useEffect(() => setCopied(false), [prompt]);
  useEffect(() => {
    if (prompt?.kind !== 'error') return;
    toast.add({ type: 'error', title: `Could not open ${prompt.target.path}`, description: prompt.message });
    dismissEditorPrompt();
  }, [prompt]);
  const open = !!prompt && prompt.kind !== 'error';
  const label = openInEditorLabel(preference);
  const command = prompt ? checkoutCommand(prompt.target.prUrl) : '';
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !opening && dismissEditorPrompt()}>
      <DialogContent className="open-in-editor-dialog" showCloseButton={!opening}>
        {prompt?.kind === 'not-at-head' && (
          <>
            <DialogHeader>
              <DialogTitle>Your clone is not at this PR</DialogTitle>
              <DialogDescription>
                {prompt.branch ? (
                  <>
                    Your clone is on <code>{prompt.branch}</code>.
                  </>
                ) : (
                  <>
                    Your clone is at <code>{short(prompt.cloneHead)}</code>.
                  </>
                )}{' '}
                This PR’s head is <code>{short(prompt.target.headSha)}</code>. The file may differ from the one you are
                reviewing.
              </DialogDescription>
            </DialogHeader>
            <p className="open-in-editor-hint" aria-live="polite">
              {copied ? (
                <>
                  Copied <code>{command}</code>. Run it in your clone, then open the file again.
                </>
              ) : (
                <>
                  To check out the PR, run <code>{command}</code> in your clone.
                </>
              )}
            </p>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() =>
                  void navigator.clipboard.writeText(command).then(
                    () => setCopied(true),
                    () => toast.add({ type: 'error', title: 'Could not copy the command', description: command })
                  )
                }
              >
                Copy checkout command
              </Button>
              <Button
                autoFocus
                disabled={opening}
                onClick={() => {
                  setOpening(true);
                  void openInEditor(prompt.target, true).finally(() => setOpening(false));
                }}
              >
                Open anyway
              </Button>
            </DialogFooter>
          </>
        )}
        {prompt?.kind === 'no-clone' && (
          <>
            <DialogHeader>
              <DialogTitle>Link a local clone first</DialogTitle>
              <DialogDescription>
                {label} opens files from your clone of <code>{prompt.repo}</code>. Link one in Repository settings ›
                Local clone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={dismissEditorPrompt}>
                Cancel
              </Button>
              {configure && (
                <Button
                  autoFocus
                  onClick={() => {
                    dismissEditorPrompt();
                    configure(prompt.repo);
                  }}
                >
                  Open repository settings
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

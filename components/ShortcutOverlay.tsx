import { QUIET_CHANGES_KEY } from '../lib/quiet-changes';
import { useRef } from 'react';
import { DIFF_LAYOUT_KEYS } from '../lib/diff-layout';
import { conflictShortcuts, hasGlyph, spokenKeys } from '../lib/conflict-shortcuts';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { isMac } from '../lib/platform';

interface Props {
  open: boolean;
  onClose: () => void;
}

interface Shortcut {
  keys: string;
  label: string;
}

interface ShortcutGroup {
  heading: string;
  shortcuts: Shortcut[];
}

/** Built on use, so the platform's modifier is read when the overlay shows, not at import. */
const shortcutGroups = (): ShortcutGroup[] => [
  {
    heading: 'Reading',
    shortcuts: [
      { keys: '←  →', label: 'Previous / next section' },
      { keys: 'j  k', label: 'Next / previous section (vim)' },
      { keys: 'g g', label: 'Jump to change overview' },
      { keys: 'G', label: 'Jump to last section' },
      { keys: '1 – 9', label: 'Jump to section by number' },
      { keys: 'n  ⇧ N', label: 'Next / previous section changed since your review' },
    ],
  },
  {
    heading: 'Reviewing',
    shortcuts: [
      { keys: 'c', label: 'Open or focus chat for current section or file' },
      { keys: 'v', label: 'Mark the section viewed and go to the next one; in a file block, mark the file and go to the next unread one' },
      { keys: '⇧ V', label: 'Undo the last v and go back to its section' },
      { keys: DIFF_LAYOUT_KEYS.toggle, label: 'Switch between split and unified diff' },
      { keys: DIFF_LAYOUT_KEYS.unified, label: 'Switch to unified diff' },
      { keys: DIFF_LAYOUT_KEYS.split, label: 'Switch to split diff' },
      { keys: QUIET_CHANGES_KEY, label: 'Show or hide quiet changes (whitespace, formatting, comments)' },
      { keys: 'o', label: 'Show only what changed since your review in the hunk you are reading, or the whole hunk again' },
      { keys: isMac() ? '⌘ ⇧ G' : 'Ctrl Shift G', label: 'Regenerate the explanation with different settings' },
    ],
  },
  {
    // The PR header's actions (#542). Each opens its confirmation or menu; nothing merges or updates without a click or Enter.
    heading: 'PR actions',
    shortcuts: [
      { keys: isMac() ? '⌘ ⇧ M' : 'Ctrl Shift M', label: 'Open the merge confirmation' },
      { keys: isMac() ? '⌘ ⇧ U' : 'Ctrl Shift U', label: 'Open the Update menu' },
      { keys: isMac() ? '⌘ ⇧ V' : 'Ctrl Shift V', label: 'Review PR, reply to feedback, or request review' },
    ],
  },
  { heading: 'Resolving conflicts', shortcuts: conflictShortcuts() },
  {
    heading: 'Review controls',
    shortcuts: [
      { keys: isMac() ? '⌘ K' : 'Ctrl K', label: 'Open command palette' },
      { keys: isMac() ? '⌘ ,' : 'Ctrl ,', label: 'Open Settings' },
      { keys: isMac() ? '⌘ F' : 'Ctrl F', label: 'Find on this screen' },
      { keys: isMac() ? '⌘ G  ⌘ ⇧ G' : 'Enter  Shift Enter', label: 'Next / previous match, while Find is open' },
      { keys: '?', label: 'Show this cheatsheet' },
      { keys: 'Esc', label: 'Dismiss dialog or overlay' },
    ],
  },
];

export function ShortcutOverlay({ open, onClose }: Props) {
  const previouslyFocused = useRef<HTMLElement | null>(null);

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogContent
        className="shortcut-dialog sm:max-w-2xl"
        onOpenAutoFocus={() => {
          previouslyFocused.current = document.activeElement as HTMLElement | null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          previouslyFocused.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>
            Use these while reviewing. Reading and reviewing shortcuts pause when you type or open a dialog.
          </DialogDescription>
        </DialogHeader>
        <div className="shortcut-groups">
          {shortcutGroups().map((group) => (
            <section key={group.heading}>
              <h3>{group.heading}</h3>
              <dl>
                {group.shortcuts.map((shortcut) => (
                  <div key={shortcut.keys + shortcut.label}>
                    <dt>{shortcut.label}</dt>
                    <dd>
                      {!hasGlyph(shortcut.keys) ? (
                        <kbd className="kbd">{shortcut.keys}</kbd>
                      ) : (
                        <>
                          <kbd className="kbd" aria-hidden="true">
                            {shortcut.keys}
                          </kbd>
                          <span className="sr-only">{spokenKeys(shortcut.keys)}</span>
                        </>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

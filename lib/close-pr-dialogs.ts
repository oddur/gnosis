/**
 * The PR headers that can open Close PR's confirmation, by the PR's URL as the header shows it. A failed close's Retry
 * and a reopen's Undo outlive the header that started them: they open the dialog of the header showing the PR now,
 * if there is one.
 */
const openers = new Map<string, (comment?: string) => void>();

/** The header showing `url` can open its close dialog. Returns the cleanup. */
export function registerCloseDialog(url: string, open: (comment?: string) => void): () => void {
  openers.set(url, open);
  return () => {
    if (openers.get(url) === open) openers.delete(url);
  };
}

/** Opens the close dialog of the header showing `url`, with `comment` filled in. False when no header shows it. */
export function openCloseDialog(url: string, comment?: string): boolean {
  const open = openers.get(url);
  if (!open) return false;
  open(comment);
  return true;
}

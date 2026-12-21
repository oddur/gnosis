import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { LoadingIndicator } from './LoadingState';
import type { SharedLinkRow, SharedLinksList } from '../src/share-service';

export interface SharedLinksActions {
  list: () => Promise<SharedLinksList>;
  /** Copies the link's full URL to the clipboard in the main process (the answer carries no key); throws without one. */
  copy: (id: string) => Promise<void>;
  /**
   * With `deleteComment`, the PR comment that posted the link too; with `deleteArtifact`, the PR artifact that links to
   * it. `commentError` or `artifactError` when only that part failed.
   */
  delete: (id: string, options?: { deleteComment?: boolean; deleteArtifact?: boolean }) => Promise<{ commentError?: string; artifactError?: string }>;
  signOut: () => Promise<void>;
}

export const defaultSharedLinksActions: SharedLinksActions = {
  list: () => window.electronAPI.shareLinks(),
  copy: (id) => window.electronAPI.shareCopyLink(id),
  delete: (id, options) => window.electronAPI.shareDeleteLink(id, options),
  signOut: () => window.electronAPI.shareSignOut(),
};

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
const day = (ms: number) => new Date(ms).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });

function details(row: SharedLinkRow): string {
  const parts = [row.repos.join(', ')];
  if (row.createdAt !== null) parts.push(`Created ${day(row.createdAt)}`);
  parts.push(row.expired ? 'Expired' : row.expiresAt === null ? 'No expiry' : `Expires ${day(row.expiresAt)}`);
  if (row.views !== null) parts.push(row.views === 1 ? '1 view' : `${row.views} views`);
  return parts.filter(Boolean).join(' · ');
}

/**
 * Settings › Shared links: the links made with Share link. Titles come from this device, since gnosis.to never sees
 * them; view counts come from gnosis.to when signed in. Copy link rebuilds the link from the key this device kept, and
 * says so when the key isn't here. Delete takes the link down on gnosis.to, after a confirmation.
 */
export function SharedLinksSettings({ actions = defaultSharedLinksActions }: { actions?: SharedLinksActions }) {
  const latest = useRef(actions);
  latest.current = actions;
  const [list, setList] = useState<SharedLinksList>();
  const [readError, setReadError] = useState('');
  const [copied, setCopied] = useState<string>();
  const [confirming, setConfirming] = useState<string>();
  const [busy, setBusy] = useState<string>();
  // For a link a PR comment posted: delete the comment too (on by default).
  const [alsoComment, setAlsoComment] = useState(true);
  const [alsoArtifact, setAlsoArtifact] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<{ id?: string; text: string }>();
  const read = useCallback(() => {
    setReadError('');
    // A window without the share API (a preview fixture) reads as a failed list, not a crash.
    Promise.resolve()
      .then(() => latest.current.list())
      .then(setList, (e: unknown) => setReadError(message(e)));
  }, []);
  useEffect(read, [read]);
  // "Copied" for a moment, then Copy link again.
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(undefined), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy(row: SharedLinkRow) {
    setError(undefined);
    try {
      await latest.current.copy(row.id);
      setCopied(row.id);
    } catch (e) {
      setError({ id: row.id, text: message(e) });
    }
  }
  async function remove(row: SharedLinkRow) {
    setBusy(row.id);
    setError(undefined);
    try {
      const options = { ...(row.hasComment ? { deleteComment: alsoComment } : {}), ...(row.hasArtifact ? { deleteArtifact: alsoArtifact } : {}) };
      const result = await latest.current.delete(row.id, Object.keys(options).length ? options : undefined);
      setNotice([result.commentError, result.artifactError].filter(Boolean).join(' '));
      setConfirming((open) => (open === row.id ? undefined : open));
      setList((current) => current && { ...current, rows: current.rows.filter((item) => item.id !== row.id) });
      // Read again: the sign-in line and the other rows follow what gnosis.to says now.
      read();
    } catch (e) {
      setError({ id: row.id, text: message(e) });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="shared-links" data-testid="shared-links" data-state={list ? 'ready' : readError ? 'failed' : 'loading'}>
      <div>
        <h2>Shared links</h2>
        <p className="settings-description">Links made with Share link in an explanation’s menu. Titles are kept on this computer; gnosis.to can’t read them.</p>
      </div>
      {list && (
        <p className="shared-links-account" data-shared-links-account={list.signedIn ? 'signed-in' : 'signed-out'}>
          {list.signedIn ? (
            <>
              Signed in to gnosis.to as <strong>{list.login}</strong>
              <button
                type="button"
                className="workbench-help-link"
                data-shared-links-sign-out=""
                onClick={() => void latest.current.signOut().then(read, (e: unknown) => setError({ text: message(e) }))}
              >
                Sign out
              </button>
            </>
          ) : (
            'Not signed in to gnosis.to. Sign in from Share link to see view counts.'
          )}
        </p>
      )}
      {readError ? (
        <p className="explanation-export-error" role="alert">
          {readError}{' '}
          <button type="button" className="workbench-help-link" onClick={read}>
            Try again
          </button>
        </p>
      ) : !list ? (
        <LoadingIndicator announce={false}>Loading shared links…</LoadingIndicator>
      ) : (
        <>
          {list.localError && (
            <p className="explanation-export-error" role="alert" data-shared-links-local-error="">
              {list.localError} Showing the links gnosis.to lists.
            </p>
          )}
          {list.error && (
            <p className="explanation-export-hint" role="status" data-shared-links-remote-error="">
              {list.error} Showing the links on this computer.
            </p>
          )}
          {list.rows.length === 0 ? (
            <p className="settings-description" data-shared-links-empty="">
              No shared links yet.
            </p>
          ) : (
            <ul className="shared-links-list">
              {list.rows.map((row) => (
                <li key={row.id} className="shared-links-row" data-shared-link={row.id}>
                  <div className="shared-links-text">
                    <span className="shared-links-title">{row.title}</span>
                    <span className="shared-links-details">{details(row)}</span>
                    {row.notFound && (
                      <span className="shared-links-details" data-shared-link-not-found="">
                        Not found on gnosis.to
                      </span>
                    )}
                    {!row.hasKey && (
                      <span className="shared-links-details" data-shared-link-no-key="">
                        Link key not on this device
                      </span>
                    )}
                    {error?.id === row.id && (
                      <span className="explanation-export-error" role="alert">
                        {error.text}
                      </span>
                    )}
                  </div>
                  {confirming === row.id ? (
                    <div className="shared-links-actions" role="group" aria-label={`Delete ${row.title}?`}>
                      <span className="shared-links-details">People with the link can no longer open it.</span>
                      {row.hasComment && (
                        <label className="shared-links-details shared-links-also">
                          <input type="checkbox" checked={alsoComment} disabled={busy === row.id} data-shared-link-delete-comment="" onChange={(event) => setAlsoComment(event.currentTarget.checked)} />
                          Also delete the PR comment with this link
                        </label>
                      )}
                      {row.hasArtifact && (
                        <label className="shared-links-details shared-links-also">
                          <input type="checkbox" checked={alsoArtifact} disabled={busy === row.id} data-shared-link-delete-artifact="" onChange={(event) => setAlsoArtifact(event.currentTarget.checked)} />
                          Also delete the PR artifact with this link
                        </label>
                      )}
                      {row.hasArtifact && !alsoArtifact && (
                        <span className="shared-links-details" data-shared-link-artifact-kept="">
                          The PR artifact stays on GitHub, and its link stops working.
                        </span>
                      )}
                      <Button size="sm" variant="destructive" disabled={busy === row.id} data-shared-link-confirm-delete="" onClick={() => void remove(row)}>
                        {busy === row.id ? 'Deleting…' : 'Delete link'}
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy === row.id} onClick={() => setConfirming(undefined)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div className="shared-links-actions">
                      <Button size="sm" variant="outline" disabled={!row.hasKey || row.expired} data-shared-link-copy="" onClick={() => void copy(row)}>
                        {copied === row.id ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                        {copied === row.id ? 'Copied' : 'Copy link'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!!busy}
                        data-shared-link-delete=""
                        aria-label={`Delete ${row.title}`}
                        onClick={() => {
                          setAlsoComment(true);
                          setAlsoArtifact(true);
                          setConfirming(row.id);
                        }}
                      >
                        <Trash2 aria-hidden="true" />
                        Delete
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {notice && (
        <p className="explanation-export-error" role="alert" data-shared-links-notice="">
          {notice}
        </p>
      )}
      {error && !error.id && (
        <p className="explanation-export-error" role="alert">
          {error.text}
        </p>
      )}
    </div>
  );
}

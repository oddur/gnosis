import { useEffect, useId, useState } from 'react';
import { Button } from './ui/button';
import type { LocalCloneStatus } from '../lib/local-clone';
import { MAX_SETUP_COMMAND, MAX_SETUP_FILES, validSetupFile } from '../lib/pr-worktree';

const message = (reason: unknown) =>
  (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** `<parent>/<clone>.worktrees`, as main computes it, for display. */
export function defaultWorktreeFolder(clonePath: string): string {
  const trimmed = clonePath.replace(/[\\/]+$/, '');
  const separator = trimmed.includes('\\') && !trimmed.includes('/') ? '\\' : '/';
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return `${trimmed.slice(0, cut)}${separator}${trimmed.slice(cut + 1)}.worktrees`;
}

/**
 * Settings › Repositories › Worktrees (docs/local-work.md, "Open in worktree"): where new worktrees go, the files copied
 * into each from the main checkout, and a setup command run in its terminal drawer. Both start empty. The lockfile
 * suggests a command, but nothing runs until it is saved, and main asks once before it runs a command it has not seen.
 */
export function WorktreeSettings({
  clone,
  onSaved,
}: {
  clone: LocalCloneStatus;
  onSaved: (clones: LocalCloneStatus[]) => void;
}) {
  const id = useId();
  const [files, setFiles] = useState((clone.setupFiles ?? []).join('\n'));
  const [command, setCommand] = useState(clone.setupCommand ?? '');
  const [suggestion, setSuggestion] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setFiles((clone.setupFiles ?? []).join('\n'));
    setCommand(clone.setupCommand ?? '');
  }, [clone.repo, clone.setupCommand, (clone.setupFiles ?? []).join('\n')]);
  useEffect(() => {
    let live = true;
    void window.electronAPI
      .getWorktreeSetup(clone.repo)
      .then((answer) => {
        if (live) setSuggestion(answer.suggestion);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [clone.repo, clone.path]);
  const save = async (change: { worktreeFolder?: string | null; setupFiles?: string[]; setupCommand?: string }) => {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const worktreeFolder = change.worktreeFolder === null ? undefined : (change.worktreeFolder ?? clone.worktreeFolder);
      const next = await window.electronAPI.saveWorktreeSetup(clone.repo, {
        ...(worktreeFolder ? { worktreeFolder } : {}),
        setupFiles: change.setupFiles ?? clone.setupFiles ?? [],
        setupCommand: change.setupCommand ?? clone.setupCommand ?? '',
      });
      onSaved(next);
      setSaved(true);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  };
  const fileList = files
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const dirty = fileList.join('\n') !== (clone.setupFiles ?? []).join('\n') || command.trim() !== (clone.setupCommand ?? '');
  return (
    <section className="worktree-settings" aria-labelledby={id} data-worktree-settings>
      <div className="repository-editor-heading">
        <h4 id={id}>Worktrees</h4>
        <p>Open in worktree checks a PR out in its own folder of this clone. Gnosis never pushes.</p>
      </div>
      <div className="worktree-settings-field">
        <span className="worktree-settings-label">Worktree folder</span>
        <p className="settings-description break-all" data-worktree-folder>
          {clone.worktreeFolder ?? defaultWorktreeFolder(clone.path)}
          {!clone.worktreeFolder && ' (default)'}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              void window.electronAPI.pickWorktreeFolder().then((folder) => {
                if (folder) void save({ worktreeFolder: folder });
              })
            }
          >
            Choose folder…
          </Button>
          {clone.worktreeFolder && (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void save({ worktreeFolder: null })}>
              Use default
            </Button>
          )}
        </div>
      </div>
      <label className="worktree-settings-field">
        <span className="worktree-settings-label">Files to copy</span>
        <span className="settings-description">
          One path per line, from the main checkout into each new worktree, such as <code>.env</code>. Copied, never linked,
          and never over a file the branch has. At most {MAX_SETUP_FILES}.
        </span>
        <textarea
          className="worktree-settings-input"
          rows={3}
          value={files}
          spellCheck={false}
          placeholder=".env"
          disabled={busy}
          onChange={(event) => setFiles(event.target.value)}
          data-worktree-setup-files
        />
      </label>
      <label className="worktree-settings-field">
        <span className="worktree-settings-label">Setup command</span>
        <span className="settings-description">
          Runs in the new worktree’s terminal drawer, where you can watch it. Gnosis asks once before it runs a command.
        </span>
        <input
          className="worktree-settings-input"
          value={command}
          maxLength={MAX_SETUP_COMMAND}
          spellCheck={false}
          placeholder={suggestion ?? 'npm ci'}
          disabled={busy}
          onChange={(event) => setCommand(event.target.value)}
          data-worktree-setup-command
        />
      </label>
      {suggestion && command.trim() !== suggestion && (
        <p className="settings-description">
          This clone’s lockfile suggests <code>{suggestion}</code>.{' '}
          <button type="button" className="worktree-settings-suggest" disabled={busy} onClick={() => setCommand(suggestion)}>
            Use it
          </button>{' '}
          Nothing runs until you save.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || !dirty}
          data-worktree-setup-save
          onClick={() => {
            // Main keeps only relative paths inside the clone, at most 20: say which entries it would drop, and save none.
            const rejected = fileList.filter((file) => !validSetupFile(file.replace(/\\/g, '/')));
            if (rejected.length) setError(`These aren’t paths inside the clone: ${rejected.join(', ')}. Remove them to save.`);
            else if (fileList.length > MAX_SETUP_FILES) setError(`At most ${MAX_SETUP_FILES} files. Remove ${fileList.length - MAX_SETUP_FILES} to save.`);
            else void save({ setupFiles: fileList, setupCommand: command.trim() });
          }}
        >
          {busy ? 'Saving…' : 'Save setup'}
        </Button>
        {saved && !dirty && <span className="settings-description" role="status">Saved</span>}
      </div>
      {error && (
        <p role="alert" className="text-sm text-[var(--color-danger)] break-words">
          {error}
        </p>
      )}
    </section>
  );
}

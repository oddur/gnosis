import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react';
import type { SelectedLineRange } from '@pierre/diffs';
import { FilePen, PencilLine, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { toast } from './ui/toast';
import { LoadingState } from './LoadingState';
import { EditDiffView } from './SuggestionDiff';
import { useCommandScope } from '../lib/command-center';
import { editDiff, STAGED_EDIT_STALE, type StagedEdit, type StagedEditOpened } from '../lib/staged-edits';
import { stagedEdits, useStagedEdits } from '../lib/staged-edits-client';
import { usePushAccess, useSuggestionScope, type SuggestionScope } from '../lib/suggestion-batch';
import type { PrFileContents } from '../lib/pr-changes';

/**
 * Quick edits (#405, phase 6) in a Changes file: Edit file in its header and Edit here on a selection of new lines,
 * with push access only. Either opens the file at the PR's head in the conflict workspace's editor, loaded lazily so the
 * startup bundle stays as it is, at that line. Saving stages the edit on this computer: nothing is pushed. A staged
 * edit shows above the PR's diff as "Your uncommitted edit"; the batch bar (components/SuggestionApply.tsx) reviews
 * and commits it, with any suggestions, in one commit.
 */
const FileEditor = lazy(() => import('./ConflictFileEdit').then((module) => ({ default: module.FileEditor })));

type EditorState =
  | { line: number; kind: 'loading' }
  | { line: number; kind: 'ready'; opened: StagedEditOpened; saving?: boolean; error?: string }
  | { line: number; kind: 'failed'; message: string };

const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    ''
  );

/** Why this file can't be edited here, from what Changes knows; main checks the file itself when it opens. */
function fileProblem(status: string, contents: PrFileContents | undefined) {
  if (status === 'deleted') return 'This file is deleted in the PR, so there’s nothing to edit.';
  if (contents?.lfs || contents?.after.kind === 'lfs')
    return 'This file is stored in Git LFS. Edit it on GitHub or in your editor.';
  if (contents?.after.kind === 'image') return 'This is a binary file. Edit it in your editor.';
  return undefined;
}

export function useQuickEdit({
  prUrl,
  headSha,
  path,
  status,
  contents,
  range,
  theme,
  enabled,
  commandKey,
  active,
}: {
  prUrl: string;
  /** The head the reader sees: the editor opens on it, and main refuses any other. */
  headSha: string;
  path: string;
  status: string;
  contents: PrFileContents | undefined;
  range: SelectedLineRange | null;
  theme: string;
  /** The PR's own diff: not a single commit, a comparison or a stack's combined view. */
  enabled: boolean;
  commandKey: string;
  /** This is the file you're in (focused, or with lines selected): only then does the palette list its actions. */
  active: boolean;
}): { actions: ReactNode; pane: ReactNode } {
  const scope = useSuggestionScope(enabled ? prUrl : undefined);
  const access = usePushAccess(scope);
  const edits = useStagedEdits(scope, headSha);
  const staged = edits.find((edit) => edit.path === path);
  const [editor, setEditor] = useState<EditorState>();
  const [discarding, setDiscarding] = useState(false);
  // Shown only to someone who can commit, or expects to and is told why not (as Apply is).
  const shown = enabled && !!scope && !!access && (access.canPush || access.explain);
  const problem = !access?.canPush
    ? (access?.reason ?? 'You can’t commit to this PR’s branch.')
    : fileProblem(status, contents);
  const hereLine =
    range && range.side !== 'deletions' && (!range.endSide || range.endSide === range.side)
      ? Math.min(range.start, range.end)
      : undefined;
  const hereProblem =
    problem ??
    (!range
      ? 'Select new lines to edit there.'
      : hereLine === undefined
        ? 'Select new lines, not deleted ones, to edit there.'
        : undefined);

  function open(line: number) {
    if (!scope || problem) return;
    setEditor({ line, kind: 'loading' });
    window.electronAPI
      .openStagedEdit({ prUrl, path, headSha })
      .then((opened) =>
        setEditor((current) =>
          current?.kind === 'loading' && current.line === line ? { line, kind: 'ready', opened } : current
        )
      )
      .catch((error: unknown) =>
        setEditor((current) =>
          current?.kind === 'loading' && current.line === line
            ? { line, kind: 'failed', message: messageOf(error) }
            : current
        )
      );
  }
  async function save(text: string) {
    if (!scope || editor?.kind !== 'ready' || editor.saving) return;
    const opened = editor.opened;
    setEditor({ ...editor, saving: true, error: undefined });
    try {
      const list = await stagedEdits.save(scope, { path, headSha: opened.headSha, text });
      setEditor(undefined);
      toast.add({
        title: list.some((edit) => edit.path === path)
          ? `Staged your edit to ${path}`
          : `Your edit to ${path} matches the file`,
        description: list.some((edit) => edit.path === path)
          ? 'Nothing is pushed. Review and commit it from the bar above the files.'
          : 'Nothing is staged for it.',
      });
    } catch (error) {
      setEditor((current) =>
        current?.kind === 'ready' ? { ...current, saving: false, error: messageOf(error) } : current
      );
    }
  }

  useCommandScope(
    `quick-edit:${commandKey}`,
    shown && active && !editor
      ? [
          {
            id: `quick-edit-file:${commandKey}`,
            icon: FilePen,
            label: staged ? (staged.stale ? 'Re-apply your edit' : 'Edit file again') : 'Edit file',
            keywords: 'quick edit file change commit push branch',
            group: path,
            afterClose: true,
            perform: () => {
              if (problem) toast.add({ title: 'Can’t edit this file here', description: problem });
              else open(1);
            },
          },
          ...(range
            ? [
                {
                  id: `quick-edit-here:${commandKey}`,
                  icon: PencilLine,
                  label: 'Edit here',
                  keywords: 'quick edit selected lines change commit',
                  group: path,
                  afterClose: true,
                  perform: () => {
                    if (hereProblem || hereLine === undefined)
                      toast.add({ title: 'Can’t edit here', description: hereProblem });
                    else open(hereLine);
                  },
                },
              ]
            : []),
          ...(staged
            ? [
                {
                  id: `quick-edit-discard:${commandKey}`,
                  icon: Trash2,
                  label: 'Discard edit…',
                  keywords: 'quick edit discard uncommitted staged',
                  group: path,
                  afterClose: true,
                  perform: () => setDiscarding(true),
                },
              ]
            : []),
        ]
      : []
  );

  const actions = shown ? (
    <>
      <Button
        variant="ghost"
        size="sm"
        data-quick-edit-file=""
        // aria-disabled, not disabled: the reason stays in its tooltip and the button keeps its place in the tab order.
        aria-disabled={problem || editor ? true : undefined}
        data-unavailable={problem ? '' : undefined}
        title={problem ?? 'Edit this file at the PR’s head. Saving stages the edit; nothing is pushed.'}
        onClick={() => !editor && open(1)}
      >
        <FilePen size={14} aria-hidden="true" />{' '}
        <span className="changes-file-action-label">{staged ? 'Edit again' : 'Edit file'}</span>
      </Button>
      {range && (
        <Button
          variant="ghost"
          size="sm"
          data-quick-edit-here=""
          aria-disabled={hereProblem || editor ? true : undefined}
          data-unavailable={hereProblem ? '' : undefined}
          title={hereProblem ?? 'Edit this file at the selected line'}
          onClick={() => !editor && hereLine !== undefined && !hereProblem && open(hereLine)}
        >
          <PencilLine size={14} aria-hidden="true" /> <span className="changes-file-action-label">Edit here</span>
        </Button>
      )}
    </>
  ) : null;

  const pane = (
    <>
      {editor && scope && (
        <QuickEditPane
          path={path}
          theme={theme}
          state={editor}
          onSave={(text) => void save(text)}
          onCancel={() => setEditor(undefined)}
        />
      )}
      {staged && !editor && scope && (
        <StagedEditView
          edit={staged}
          disabled={!access?.canPush}
          onEdit={() => open(1)}
          onDiscard={() => setDiscarding(true)}
        />
      )}
      {discarding && scope && <DiscardEditsDialog scope={scope} paths={[path]} onClose={() => setDiscarding(false)} />}
    </>
  );
  return { actions, pane };
}

function QuickEditPane({
  path,
  theme,
  state,
  onSave,
  onCancel,
}: {
  path: string;
  theme: string;
  state: EditorState;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  if (state.kind === 'loading')
    return (
      <div className="quick-edit-pane" data-quick-edit-pane="loading">
        <LoadingState compact title="Reading the file at the PR’s head…" />
      </div>
    );
  if (state.kind === 'failed')
    return (
      <div className="quick-edit-pane quick-edit-refusal" role="alert" data-quick-edit-pane="failed">
        <p>{state.message}</p>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Close
        </Button>
      </div>
    );
  const { opened } = state;
  const notice =
    opened.previous === undefined ? undefined : (
      <div
        className="quick-edit-notice"
        role="status"
        data-quick-edit-reapply={opened.reapplied ? 'applied' : 'failed'}
      >
        <p>
          {opened.reapplied
            ? 'The file changed in the PR. Your edit is applied to the new version below. Check it, then stage it.'
            : 'The file changed in the PR where you edited it, so your edit couldn’t be applied again. The editor shows the new version.'}
        </p>
        {!opened.reapplied && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void navigator.clipboard.writeText(opened.previous ?? '').then(
                () => toast.add({ title: 'Copied your earlier edit' }),
                () => toast.add({ title: 'Couldn’t copy your edit', type: 'error' })
              )
            }
          >
            Copy your earlier edit
          </Button>
        )}
      </div>
    );
  return (
    <div className="quick-edit-pane" data-quick-edit-pane="ready">
      <Suspense fallback={<LoadingState compact title="Opening the editor…" />}>
        <FileEditor
          key={`${path}:${opened.headSha}`}
          name={path}
          initial={opened.text}
          changedFrom={opened.previous !== undefined && opened.reapplied ? opened.base : undefined}
          line={state.line}
          theme={theme}
          disabled={!!state.saving}
          title={`Edit ${path}`}
          description={
            <>
              At <code>{opened.headSha.slice(0, 7)}</code>, the PR’s head. Saving stages your edit on this computer;
              nothing is pushed until you review and commit it. Escape cancels,{' '}
              {/Macintosh|Mac OS X/i.test(navigator.userAgent) ? '⌘' : 'Ctrl+'}Enter stages.
            </>
          }
          saveLabel={state.saving ? 'Staging…' : 'Stage edit'}
          notice={
            <>
              {notice}
              {state.error && (
                <p className="quick-edit-refusal" role="alert">
                  {state.error} Your text is still here.
                </p>
              )}
            </>
          }
          onSave={onSave}
          onCancel={onCancel}
        />
      </Suspense>
    </div>
  );
}

/** "Your uncommitted edit": your change to this file, apart from the PR's own diff below it. */
function StagedEditView({
  edit,
  disabled,
  onEdit,
  onDiscard,
}: {
  edit: StagedEdit;
  disabled: boolean;
  onEdit: () => void;
  onDiscard: () => void;
}) {
  const diff = useMemo(() => editDiff(edit.base, edit.text), [edit.base, edit.text]);
  return (
    <section
      className="quick-edit-staged"
      aria-label={`Your uncommitted edit to ${edit.path}`}
      data-staged-edit={edit.stale ? 'stale' : 'current'}
    >
      <header>
        <FilePen size={13} aria-hidden="true" />
        <span>
          <strong>Your uncommitted edit</strong>
          <span className="quick-edit-stats">
            {' '}
            · <ins>+{diff.added}</ins> <del>−{diff.removed}</del>
          </span>
          {' · '}
          {edit.stale ? STAGED_EDIT_STALE : 'Only on this computer until you commit it.'}
        </span>
        <Button size="sm" variant="ghost" disabled={disabled} data-staged-edit-open="" onClick={onEdit}>
          {edit.stale ? <RotateCcw aria-hidden="true" /> : <PencilLine aria-hidden="true" />}
          {edit.stale ? 'Re-apply…' : 'Edit again'}
        </Button>
        <Button size="sm" variant="ghost" data-staged-edit-discard="" onClick={onDiscard}>
          <Trash2 aria-hidden="true" />
          Discard edit…
        </Button>
      </header>
      <EditDiffView diff={diff} />
    </section>
  );
}

/** Discard edits asks first: your text is deleted, and there is no undo. Cancel has focus, so no single key discards. */
export function DiscardEditsDialog({
  scope,
  paths,
  onClose,
}: {
  scope: SuggestionScope;
  /** Without paths, every edit on the PR. */
  paths?: string[];
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const count = paths?.length ?? stagedEdits.get(scope).length;
  async function discard() {
    setBusy(true);
    setError('');
    try {
      await stagedEdits.discard(scope, paths);
      onClose();
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="review-submit-dialog quick-edit-discard-dialog" showCloseButton={!busy}>
        <DialogHeader className="review-submit-header">
          <DialogTitle>{count === 1 ? 'Discard your edit?' : `Discard your edits in ${count} files?`}</DialogTitle>
          <DialogDescription>
            {paths?.length === 1 ? (
              <code>{paths[0]}</code>
            ) : count === 1 ? (
              'Your uncommitted edit on this PR'
            ) : (
              'Every uncommitted edit on this PR'
            )}{' '}
            goes back to the PR’s version. Your text is deleted from this computer, and this can’t be undone.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p className="quick-edit-refusal" role="alert">
            {error}
          </p>
        )}
        <DialogFooter className="review-submit-footer">
          <span />
          <div>
            <Button variant="ghost" size="sm" autoFocus disabled={busy} onClick={onClose}>
              Keep editing
            </Button>
            <Button
              size="sm"
              variant="destructive"
              data-staged-edit-discard-confirm=""
              disabled={busy}
              onClick={() => void discard()}
            >
              {busy ? 'Discarding…' : count === 1 ? 'Discard edit' : 'Discard edits'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

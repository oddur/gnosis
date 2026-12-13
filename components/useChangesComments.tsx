import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSuggestionKey } from '../lib/use-suggestion-draft';
import { markSessionFinished } from '../lib/session-store';
import type { DiffLineAnnotation, SelectedLineRange } from '@pierre/diffs';
import type { PrChanges } from '../lib/pr-changes';
import type { GitHubReviewThread as Thread } from '../lib/review-threads';
import { useChangesReviewDrafts, type ChangesReviewDraft } from '../lib/changes-review-drafts';
import { briefAppliesTo, briefLines, useAgentBrief, type AgentBriefComment, type AgentBriefPin } from '../lib/agent-brief';
import { toast } from './ui/toast';
import { ReviewDraftBoundary, useSessionDraft, useSessionDraftId, writeSessionDraft } from '../lib/session-drafts';
import { optimisticWrite } from '../lib/write-failures';
import { GitHubReviewThread } from './GitHubReviewThread';
import { ChangesCommentComposer } from './ChangesCommentComposer';
import { ChangesDraftComment } from './ChangesDraftComment';
import { SubmitReviewDialog } from './SubmitReviewDialog';
import { Button } from './ui/button';
import { WorkbenchIcon } from './WorkbenchIcon';
import { applySuggestions, draftSuggestionTarget, hasSuggestion, parseSuggestions, type SuggestionSource } from '../lib/suggestions';
import { usePushAccess, useSuggestionScope } from '../lib/suggestion-batch';
import { stagedEdits } from '../lib/staged-edits-client';
import { commentPlaceOf } from '../lib/review-comment';

type Location = { line: number; startLine?: number; side: 'LEFT' | 'RIGHT'; startSide?: 'LEFT' };
/** An open composer: its lines, and whether Suggest change opened it (#405), so it starts with a suggestion. */
type ComposerLocation = Location & { suggest?: true };
const placeOf = (composer: ComposerLocation): Location => {
  const where = { ...composer };
  delete where.suggest;
  return where;
};
interface Annotation {
  threads: Thread[];
  drafts: ChangesReviewDraft[];
  brief: AgentBriefComment[];
  composer?: ComposerLocation;
}
/** Where a comment goes when it is added to the agent brief of the subject under review. */
export interface ChangesBriefTarget {
  subjectId: string;
  pin: AgentBriefPin;
  code: (location: Location) => Pick<AgentBriefComment, 'code' | 'codeLinesOmitted'>;
  onOpen?: () => void;
}
export function useChangesComments({
  brief,
  snapshot,
  path,
  activeKey,
  inline,
  replaceThread,
  refresh,
  enabled = true,
  renderThreadOverride,
  onOpenFeedback,
  onSubmitted,
  onOpenChanges,
  suggestionSource,
}: {
  brief?: ChangesBriefTarget;
  /**
   * The new-side lines at a location, for a suggestion on them (#405), or why they cannot take one. Absent where the
   * file's lines are not at hand: suggestions are then not offered.
   */
  suggestionSource?: (location: Location) => SuggestionSource;
  enabled?: boolean;
  renderThreadOverride?: (thread: Thread) => ReactNode;
  onOpenFeedback?: (url: string, threadId: string) => void;
  onOpenChanges?: (filePath: string) => void;
  onSubmitted?: (url: string, event: string) => void;
  snapshot?: PrChanges;
  path?: string;
  activeKey: string;
  inline: Thread[];
  replaceThread: (url: string, thread: Thread) => void;
  refresh: (url: string) => Promise<void>;
}) {
  const [account, setAccount] = useState('');
  const [authError, setAuthError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void window.electronAPI
      .getAuthState()
      .then((auth) => {
        if (!cancelled) {
          setAccount(auth.authenticated ? (auth.login ?? '') : '');
          if (!auth.authenticated) setAuthError('Connect GitHub to comment.');
        }
      })
      .catch(() => {
        if (!cancelled) setAuthError('Could not check your GitHub account. Reopen Changes to try again.');
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  const url = snapshot?.url ?? '';
  const { drafts, update } = useChangesReviewDrafts(account, url);
  const agentBrief = useAgentBrief(brief?.subjectId ?? '');
  const [composer, setComposer] = useSessionDraft<ComposerLocation | null>(`changes-composer:${account}:${activeKey}`, null);
  const composerId = useSessionDraftId(`changes-composer:${account}:${activeKey}`);
  const [reviewOpen, setReviewOpen] = useState(false),
    [draftsOpen, setDraftsOpen] = useState(false),
    [error, setError] = useState('');
  const [target, setTarget] = useState<PrChanges>();
  const submitting = useRef(false);
  // Drafts in a review being submitted. Main already shows them as sending threads, so they leave the diff at once.
  const [submittingIds, setSubmittingIds] = useState<ReadonlySet<string>>(() => new Set());
  const writable = enabled && !!account && snapshot?.metadata.state === 'open' && !snapshot.metadata.merged;
  const current = (d: ChangesReviewDraft) =>
    d.headSha === snapshot?.metadata.headSha &&
    d.baseSha === snapshot.metadata.baseSha &&
    d.baseBranch === snapshot.metadata.baseBranch;
  const stale = drafts.filter((d) => !current(d));
  async function change(fn: (list: ChangesReviewDraft[]) => ChangesReviewDraft[]) {
    try {
      await update(fn);
      setError('');
    } catch {
      setError('Could not save your drafts on this computer. Free some disk space and try again.');
      throw new Error('Could not save your drafts.');
    }
  }
  const remove = async (id: string) => {
    try {
      await change((list) => list.filter((d) => d.id !== id));
    } catch {
      /* shown above */
    }
  };
  const edit = (id: string, body: string) => change((list) => list.map((d) => (d.id === id ? { ...d, body } : d)));
  /**
   * Commit instead (#405, section 4): a draft suggestion becomes a staged quick edit of its file (components/QuickEdit.tsx)
   * and the comment draft goes. Only with push access, on the head the draft was written on, for one closed suggestion
   * whose lines are known; the edit is staged, never pushed, until you review and commit it from the bar.
   */
  const suggestionDrafts = enabled && !!account && !snapshot?.comparison && !snapshot?.stackComparison && drafts.some((d) => hasSuggestion(d.body));
  const draftScope = useSuggestionScope(suggestionDrafts ? url : undefined);
  const draftAccess = usePushAccess(draftScope);
  const commitInsteadShown = (d: ChangesReviewDraft) =>
    !!draftScope && !!draftAccess && (draftAccess.canPush || draftAccess.explain) && hasSuggestion(d.body);
  const commitInsteadProblem = (d: ChangesReviewDraft): string | undefined => {
    if (!draftAccess?.canPush) return draftAccess?.reason ?? 'You can’t commit to this PR’s branch.';
    if (!current(d)) return 'This draft is on an earlier version of the PR.';
    const blocks = parseSuggestions(d.body);
    if (blocks.length !== 1) return 'Only a draft with one suggestion can become an edit.';
    if (!blocks[0].closed) return 'The suggestion block isn’t closed, so where it ends isn’t certain.';
    if (!draftSuggestionTarget(d)) return 'The lines it was written against aren’t known, so it can’t be checked.';
    return undefined;
  };
  const commitInstead = async (d: ChangesReviewDraft) => {
    const target = draftSuggestionTarget(d);
    if (!draftScope || !snapshot || !target || commitInsteadProblem(d)) return;
    const cleaned = (failure: unknown) =>
      (failure instanceof Error ? failure.message : String(failure)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
    try {
      const opened = await window.electronAPI.openStagedEdit({ prUrl: url, path: d.filePath, headSha: snapshot.metadata.headSha });
      // The draft's lines are the head's: on your edited text they may be other lines, so it never applies there.
      if (opened.previous !== undefined || opened.text !== opened.base)
        throw new Error('This file has your uncommitted edit. Commit or discard it first, or edit it directly.');
      const applied = applySuggestions(opened.base, [
        { startLine: d.startLine ?? d.line, line: d.line, lines: parseSuggestions(d.body)[0].lines, expected: target },
      ]);
      if (!applied.ok)
        throw new Error(applied.reason === 'changed' ? 'The lines changed since you wrote the suggestion.' : applied.message);
      await stagedEdits.save(draftScope, { path: d.filePath, headSha: opened.headSha, text: applied.text });
    } catch (failure) {
      toast.add({
        title: 'Couldn’t turn the suggestion into an edit',
        description: `${cleaned(failure)} Your draft is kept.`,
        type: 'error',
      });
      return;
    }
    try {
      await change((list) => list.filter((x) => x.id !== d.id));
      toast.add({ title: `Staged as an edit to ${d.filePath}`, description: 'The comment draft is gone. Nothing is pushed until you review and commit it.' });
    } catch {
      toast.add({
        title: 'Staged your edit, but couldn’t remove the comment draft',
        description: `The edit to ${d.filePath} is staged. Remove the draft yourself so it isn’t also posted with your review.`,
        type: 'error',
      });
    }
  };
  const draftActions = (d: ChangesReviewDraft) =>
    commitInsteadShown(d) ? { onCommitInstead: () => commitInstead(d), commitInsteadProblem: commitInsteadProblem(d) } : {};
  const changeBrief = async (fn: (list: AgentBriefComment[]) => AgentBriefComment[]) => {
    try {
      await agentBrief.update(fn);
      setError('');
    } catch {
      setError('Could not save your local notes on this computer. Free some disk space and try again.');
      throw new Error('Could not save your local notes.');
    }
  };
  // A docked discussion can belong to a different PR than the active file. Bind every action
  // to the thread's own snapshot, even after scrolling into the next PR in a stack.
  const renderSourceThread = (thread: Thread, source: PrChanges | undefined) => {
    const sourceUrl = source?.url ?? '';
    return (
      <ReviewDraftBoundary key={thread.id} value={`feedback:${account}`}>
        <GitHubReviewThread
          onOpenFeedback={onOpenFeedback ? () => onOpenFeedback(sourceUrl, thread.id) : undefined}
          thread={thread}
          // Not in a comparison view, which offers no suggestions (its diff is not the PR's), and only where the batch bar
          // shows too: not in single-commit views, which turn comments off.
          prUrl={enabled && account && sourceUrl && !source?.comparison && !source?.stackComparison ? sourceUrl : undefined}
          onAction={
            account && sourceUrl
              ? async (action, body) => {
                  const next = await window.electronAPI.reviewThreadAction({
                    prUrl: sourceUrl,
                    threadId: thread.id,
                    action,
                    body,
                  });
                  replaceThread(sourceUrl, next);
                }
              : undefined
          }
          onCommentAction={
            account && sourceUrl
              ? async (commentId, action, body) => {
                  const next = await window.electronAPI.reviewCommentAction({
                    prUrl: sourceUrl,
                    threadId: thread.id,
                    commentId,
                    action,
                    body,
                  });
                  replaceThread(sourceUrl, next);
                }
              : undefined
          }
        />
      </ReviewDraftBoundary>
    );
  };
  const renderThread = (thread: Thread) => renderThreadOverride ? renderThreadOverride(thread) : renderSourceThread(thread, snapshot);
  const annotations: DiffLineAnnotation<Annotation>[] = [];
  const location = (line: number, side: Location['side']) => {
    const name = side === 'LEFT' ? 'deletions' : 'additions';
    let a = annotations.find((a) => a.lineNumber === line && a.side === name);
    if (!a) {
      a = { lineNumber: line, side: name, metadata: { threads: [], drafts: [], brief: [] } };
      annotations.push(a);
    }
    return a.metadata;
  };
  inline.forEach((t) => t.line !== null && location(t.line, t.diffSide).threads.push(t));
  drafts.filter((d) => current(d) && d.filePath === path && !submittingIds.has(d.id)).forEach((d) => location(d.line, d.side).drafts.push(d));
  if (brief)
    agentBrief.comments
      .filter((c) => briefAppliesTo(c, brief.pin))
      .forEach((c) => location(c.line, c.side).brief.push(c));
  if (composer) location(composer.line, composer.side).composer = composer;
  const canComment = writable || !!brief;
  /**
   * Opens the composer for every view of this file: the draft is shared by its key, but its setter only updates this
   * hook's own state. Enter on the item under review begins it from Changes (PrChangesView), and the file's diff, which
   * draws the composer, must see it too.
   */
  const openComposer = (where: ComposerLocation) => {
    setComposer(where);
    writeSessionDraft(composerId, where);
  };
  /** Where a comment on the selected lines goes. Dragging across a changed block gives a two-sided local note. */
  const locationOf = (range: SelectedLineRange): Location => commentPlaceOf(range);
  /**
   * Why the selected lines cannot take a suggestion (#405), or undefined when they can: a GitHub comment on new lines
   * of the current diff, in one range (lib/suggestions.ts `suggestionRangeProblem`).
   */
  const suggestionProblem = (range: SelectedLineRange | null | undefined): string | undefined => {
    if (!range) return 'Select new lines in the diff to suggest a change.';
    if (!writable) return 'Connect GitHub and open a current, open PR to suggest a change.';
    if (!suggestionSource) return 'Suggestions aren’t available in this view.';
    return suggestionSource(locationOf(range)).problem;
  };
  function begin(range: SelectedLineRange, { suggest = false }: { suggest?: boolean } = {}) {
    if (!canComment) return;
    if (suggest && suggestionProblem(range)) return;
    if (range.endSide && range.endSide !== range.side && !brief) {
      setError('Select lines on one side of the diff to comment.');
      return;
    }
    // Dragging across a changed block is natural. Only GitHub requires a single side.
    setError('');
    openComposer({ ...locationOf(range), ...(suggest ? { suggest: true as const } : {}) });
  }
  /** The composer's draft key at a location: its text, and a chat-drafted suggestion for it (#405), are kept by it. */
  const suggestionKey = useSuggestionKey();
  const composerKey = (where: Location) =>
    `${account}:${activeKey}:${where.startSide ?? ''}:${where.side}:${where.startLine ?? ''}:${where.line}`;
  /**
   * Opens the composer on the selected lines for a chat-drafted suggestion (#405, phase 5), and returns its key and the
   * lines the suggestion replaces; or why the lines cannot take one. The composer starts without a suggestion: the
   * drafted one goes in when it arrives, if the lines still read the same.
   */
  function beginDrafted(range: SelectedLineRange): { key: string; where: Location; lines: readonly string[] } | { problem: string } {
    const problem = canComment ? suggestionProblem(range) : 'Connect GitHub and open a current, open PR to suggest a change.';
    if (problem) return { problem };
    const where = locationOf(range);
    const lines = suggestionSource?.(where).lines;
    if (!lines) return { problem: 'These lines can’t take a suggestion.' };
    setError('');
    openComposer(where);
    // Scoped as the composer scopes it (components/DraftedSuggestion.tsx): this tab, this PR.
    return { key: suggestionKey(composerKey(where)), where, lines };
  }
  const renderAnnotation = ({ metadata }: DiffLineAnnotation<Annotation>) => (
    <>
      {metadata.threads.map(renderThread)}
      {metadata.drafts.map((d) => (
        <div className="changes-pending-comment" key={d.id}>
          <span>Pending review · Only you can see this</span>
          <ChangesDraftComment comment={d} onRemove={remove} onEdit={edit} suggestionTarget={draftSuggestionTarget(d)} {...draftActions(d)} />
        </div>
      ))}
      {metadata.brief.map((c) => (
        <div className="changes-pending-comment" key={c.id}>
          <span>
            Local note · Only you can see this
            {brief?.onOpen && (
              <button type="button" className="changes-brief-link" onClick={brief.onOpen}>
                Open local notes
              </button>
            )}
          </span>
          <ChangesDraftComment
            noun="note"
            comment={c}
            onRemove={async (id) => {
              await agentBrief.remove(new Set([id]));
              const notification = toast.add({
                title: 'Local note deleted',
                description: 'Undo is also available in Local notes until you close Gnosis.',
                actionProps: {
                  children: 'Undo deletion',
                  onClick: () => {
                    toast.update(notification, { actionProps: { children: 'Restoring…', disabled: true } });
                    void agentBrief.restore(new Set([id])).then(() => toast.close(notification)).catch(() => {
                      toast.update(notification, { title: 'Could not restore notes', description: 'Open Local notes and try Undo deletion again.', type: 'error' });
                    });
                  },
                },
              });
            }}
            onEdit={(id, body) => changeBrief((list) => list.map((d) => (d.id === id ? { ...d, body } : d)))}
          />
        </div>
      ))}
      {metadata.composer && path && (snapshot || brief) && (
        <ChangesCommentComposer
          key={`${activeKey}:${metadata.composer.startSide ?? ''}:${metadata.composer.side}:${metadata.composer.startLine ?? ''}:${metadata.composer.line}`}
          draftKey={composerKey(metadata.composer)}
          label={`Comment on ${briefLines(metadata.composer)} · ${brief?.pin.view === 'combined' ? 'Combined stack' : `PR #${(url || (brief?.pin.url ?? '')).split('/').pop()}`}`}
          onCancel={() => setComposer(null)}
          suggestionSource={suggestionSource?.(metadata.composer)}
          suggest={metadata.composer.suggest}
          onSuggested={() => {
            openComposer(placeOf(metadata.composer as ComposerLocation));
          }}
          note={
            writable && metadata.composer.startSide
              ? 'GitHub comments need lines from one side of the diff, so save this selection as a local note.'
              : undefined
          }
          failureKey={`review-comment:${url}:${path}:${metadata.composer.side}:${metadata.composer.startLine ?? ''}:${metadata.composer.line}`}
          onSave={
            writable && !metadata.composer.startSide
              ? async (body, now, restore) => {
                  const where = placeOf(metadata.composer as ComposerLocation);
                  const req = {
                    prUrl: url,
                    headSha: snapshot.metadata.headSha,
                    baseSha: snapshot.metadata.baseSha,
                    baseBranch: snapshot.metadata.baseBranch,
                    path,
                    body,
                    ...where,
                  };
                  // The lines it is on, as they read at this head, so a suggestion in the draft renders as a diff.
                  const targetLines = suggestionSource?.(where).lines;
                  if (now) {
                    // The comment shows at once as a sending thread. On failure the composer reopens with the text.
                    void optimisticWrite({
                      key: `review-comment:${url}:${path}:${where.side}:${where.startLine ?? ''}:${where.line}`,
                      action: 'review-comment',
                      body,
                      write: async () => {
                        await window.electronAPI.createReviewComment(req);
                        void refresh(url);
                      },
                      restore: (text) => {
                        restore(text);
                        // By id: the reader may have moved to another file since. The composer is back when they return.
                        writeSessionDraft(composerId, where);
                      },
                    });
                  } else
                    await change((list) => [
                      ...list,
                      {
                        id: crypto.randomUUID(),
                        filePath: path,
                        hunkHeader: '',
                        codeSnippet: '',
                        slideIndex: 0,
                        ...req,
                        ...(targetLines ? { targetLines: [...targetLines] } : {}),
                      },
                    ]);
                }
              : undefined
          }
          onAddToBrief={
            brief
              ? async (body) => {
                  const where = placeOf(metadata.composer as ComposerLocation);
                  const comment: AgentBriefComment = {
                    ...brief.pin,
                    ...where,
                    ...brief.code(where),
                    id: crypto.randomUUID(),
                    createdAt: new Date().toISOString(),
                    body,
                  };
                  await changeBrief((list) => [...list, comment]);
                }
              : undefined
          }
        />
      )}
    </>
  );
  // Keep submission bound to the captured PR even if the file/stack selection changes.
  const targetDrafts = target && target.url === url ? drafts : [];
  return {
    ready: !!account || !!authError,
    openReview: () => {
      if (stale.length) {
        setDraftsOpen(true);
        return;
      }
      if (!writable) {
        setError('Connect GitHub and open a current, open PR to submit a review.');
        return;
      }
      setTarget(snapshot);
      setReviewOpen(true);
    },
    feedback: error ? (
      <p className="changes-notice" role="alert">
        {error}
      </p>
    ) : null,
    draftCount: drafts.length,
    /** For the PR header's Drafts and Review PR (#542), which act on this PR's drafts. */
    header: {
      draftCount: drafts.length,
      draftsDisabled: !account || !snapshot,
      reviewBlocked: stale.length
        ? 'Some drafts refer to an earlier version. Open Pending comments to copy or remove them first.'
        : !writable
          ? 'Connect GitHub and open a current, open PR to submit a review.'
          : undefined,
      toggleDrafts: () => setDraftsOpen((open) => !open),
      openReview: () => {
        if (stale.length) setDraftsOpen(true);
        if (stale.length || !writable) return;
        setTarget(snapshot);
        setReviewOpen(true);
      },
    },
    annotations,
    renderAnnotation,
    renderThread,
    renderSourceThread,
    account,
    begin,
    beginDrafted,
    suggestionProblem,
    writable,
    canComment,
    composer,
    controls: (
      <>
        <Button variant="outline" size="sm" disabled={!account || !snapshot} onClick={() => setDraftsOpen((v) => !v)}>
          Drafts{drafts.length ? ` (${drafts.length})` : ''}
        </Button>
        <Button
          size="sm"
          disabled={!writable || !!stale.length}
          onClick={() => {
            setTarget(snapshot);
            setReviewOpen(true);
          }}
        >
          <WorkbenchIcon name="review" />
          <span>
            Review<span className="toolbar-label-extra-narrow"> PR #{url.split('/').pop() ?? ''}</span>
            {drafts.length ? ` (${drafts.length})` : ''}
          </span>
        </Button>
      </>
    ),
    panel: (
      <>
        {(error || authError) && (
          <p className="changes-notice" role="alert">
            {error || authError}
          </p>
        )}
        {!!stale.length && (
          <p className="changes-notice" role="status">
            {stale.length} draft{stale.length === 1 ? ' refers' : 's refer'} to an earlier version. Open Drafts to copy
            or remove them before reviewing this version.
            <button onClick={() => setDraftsOpen(true)}>Show drafts</button>
            {onOpenChanges && <button onClick={() => onOpenChanges(stale[0].filePath)}>Open Changes to reposition</button>}
          </p>
        )}
        {draftsOpen && (
          <section className="changes-drafts" aria-label="Pending review comments">
            <header>
              <h3>Pending review · PR #{url.split('/').pop()}</h3>
              <Button variant="ghost" size="sm" onClick={() => setDraftsOpen(false)}>
                Close drafts
              </Button>
            </header>
            {!drafts.length && (
              <p>No draft comments yet. Use the + beside a line or select lines and choose Comment.</p>
            )}
            {drafts.map((d) => (
              <div key={d.id}>
                <p>
                  {d.filePath} · {d.side === 'LEFT' ? 'Old' : 'New'}{' '}
                  {d.startLine ? `lines ${d.startLine}–${d.line}` : `line ${d.line}`}
                  {!current(d) ? ' · Earlier version — copy your text before removing' : ''}
                </p>
                <ChangesDraftComment comment={d} onRemove={remove} onEdit={edit} suggestionTarget={draftSuggestionTarget(d)} {...draftActions(d)} />
              </div>
            ))}
          </section>
        )}
        {reviewOpen && target && target.url === url && (
          <ReviewDraftBoundary value={`pending-review:${account}:${url}`}>
            <SubmitReviewDialog
              key={`${url}:${target.metadata.headSha}:${target.metadata.baseSha}`}
              open
              onOpenChange={setReviewOpen}
              comments={targetDrafts}
              onEditComment={edit}
              onRemoveComment={id => change(list => list.filter(d => d.id !== id))}
              prUrl={url}
              prTitle={target.metadata.title}
              headSha={target.metadata.headSha}
              isOwnPr={snapshot?.metadata.author === account}
              onSubmit={async (event, body) => {
                if (submitting.current) throw new Error('Review submission is already in progress.');
                submitting.current = true;
                try {
                  if (
                    targetDrafts.some(
                      (d) =>
                        d.headSha !== target.metadata.headSha ||
                        d.baseSha !== target.metadata.baseSha ||
                        d.baseBranch !== target.metadata.baseBranch
                    )
                  )
                    throw new Error('Remove drafts from earlier versions before submitting.');
                  const ids = new Set(targetDrafts.map((d) => d.id));
                  setSubmittingIds(ids);
                  const result = await window.electronAPI.submitReview({
                    prUrl: url,
                    headSha: target.metadata.headSha,
                    baseSha: target.metadata.baseSha,
                    baseBranch: target.metadata.baseBranch,
                    event,
                    body,
                    comments: targetDrafts.map((d) => ({
                      path: d.filePath,
                      line: d.line,
                      startLine: d.startLine,
                      side: d.side,
                      body: d.body,
                    })),
                  });
                  // Once GitHub succeeds, a refresh failure must never offer a duplicate submission.
                  try {
                    await change((list) => list.filter((d) => !ids.has(d.id)));
                  } catch {
                    setError(
                      'Review posted. Could not remove the local drafts; remove them before starting another review.'
                    );
                  }
                  // A review submitted on a PR the guided session opened: the session offers the next PR (#596).
                  // Before the caller's callback, so a callback that throws cannot keep the bar from saying so.
                  markSessionFinished(url);
                  onSubmitted?.(url, event);
                  void refresh(url);
                  return result;
                } finally {
                  submitting.current = false;
                  setSubmittingIds(new Set());
                }
              }}
            />
          </ReviewDraftBoundary>
        )}
      </>
    ),
  };
}

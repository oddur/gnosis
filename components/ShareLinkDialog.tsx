import { DeliveryHeader, DeliveryPreview, type DeliveryOptions } from './ExplanationDelivery';
import { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Loader2, Paperclip, TriangleAlert } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { LoadingIndicator } from './LoadingState';
import { CODE_OPTIONS, ChoiceSwitch, explanationRepos } from './ExplanationExportDialog';
import { sharePrivacyWarnings, type ExplanationExportInfo, type ExplanationSnapshot, type SnapshotCode } from '../lib/explanation-snapshot';
import type { ShareExpiryDays } from '../lib/share-client';
import { prOfUrl, sameRepo, shareCommentHint } from '../lib/share-comment';
import type { ReviewGuide } from '../lib/types';
import { attachHint, attachableHead, type AttachFailure, type AttachedArtifact, type AttachResult, type ArtifactStats } from '../lib/pr-artifact-attach';
import { GitHubScopePrompt } from './GitHubScopePrompt';
import { explanationModelLabel } from '../lib/explanation-options';
import type { AttachOptions, ShareLinkOptions, ShareLinkResult, ShareSignInPrompt, ShareStatus, ShareWebSignIn } from '../src/share-service';

/** The docs on sharing: what gnosis.to stores, and why it asks GitHub who you are. */
export const SHARE_DOCS_URL = 'https://gnosis.to/docs/explanations/#share-an-explanation-as-a-link';

export interface ShareLinkActions {
  /** The snapshot for the open scope, as Export as HTML builds it; no model calls. */
  build: (code: SnapshotCode) => Promise<ExplanationSnapshot>;
  /** Which repositories are private (src/explanation-export.ts). */
  info: (repos: string[]) => Promise<ExplanationExportInfo>;
  status: () => Promise<ShareStatus>;
  /** How Sign in with GitHub runs: `web` when this build and gnosis.to can do the browser sign-in, else `code`. */
  signInMethod: () => Promise<'web' | 'code'>;
  /** Sign in with GitHub: main opens the system browser; the sign-in comes back as gnosis://share-signin. */
  beginWebSignIn: () => Promise<ShareWebSignIn>;
  completeWebSignIn: (id: string) => Promise<ShareStatus>;
  /** Use a code instead: GitHub's device flow. */
  beginSignIn: () => Promise<ShareSignInPrompt>;
  completeSignIn: (id: string) => Promise<ShareStatus>;
  cancelSignIn: (id?: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Forgets a saved sign-in that can't be read (src/share-service.ts `resetSignIn`). */
  resetSignIn: () => Promise<void>;
  /** Posts a made link as a comment on the PR (src/share-service.ts `postLinkComment`). */
  postComment: (linkId: string, prUrl: string, options?: { retry?: boolean }) => Promise<{ commentId: number }>;
  /** The last "Post the link as a comment" choice for a repository, and saving it. Only the choice is kept. */
  commentChoice: (repo: string) => Promise<boolean>;
  saveCommentChoice: (repo: string, on: boolean) => Promise<void>;
  /** Encrypts and uploads the snapshot (src/share-service.ts); the link once gnosis.to confirmed it. */
  create: (snapshot: ExplanationSnapshot, options: ShareLinkOptions, repos: string[]) => Promise<ShareLinkResult>;
  openExternal: (url: string) => Promise<void>;
  /** Attach to PR (src/share-service.ts `attachArtifact`): the summary as the PR's artifact, linking to `linkId`. */
  attach?: (linkId: string, prUrl: string, snapshot: ExplanationSnapshot, options: AttachOptions) => Promise<AttachResult>;
  /** The artifact this device last attached to the PR, for "Update the attached explanation". */
  attached?: (prUrl: string) => Promise<AttachedArtifact | null>;
}

/** Attach to PR's step: the confirmation, the write, and its answer. */
type AttachStep =
  | { step: 'confirm' }
  | { step: 'attaching'; making: boolean }
  | { step: 'done'; result: AttachedArtifact & { created: boolean } }
  | { step: 'failed'; failure: Omit<AttachFailure, 'ok'> };

/** The PR's size for the artifact's state line, from the changed-files list. */
const changeStats = (files: ReviewGuide['changedFiles']): ArtifactStats | undefined =>
  files?.length
    ? { files: files.length, additions: files.reduce((sum, file) => sum + (file.additions ?? 0), 0), deletions: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0) }
    : undefined;

type Expiry = 'none' | '7' | '30' | '90';
const EXPIRY_OPTIONS: { value: Expiry; label: string }[] = [
  { value: 'none', label: 'No expiry' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
];
const expiryDays = (value: Expiry): ShareExpiryDays => (value === 'none' ? null : (Number(value) as ShareExpiryDays));

/**
 * A link that finished after its dialog was closed from outside, and whether its comment was asked for: shown at the
 * next opening for that explanation, which then posts the comment (or shows its failure, with Retry).
 */
const finished = new Map<string, { result: ShareLinkResult; postComment: boolean; source?: string }>();

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');

/**
 * Share link (the explanation's menu, beside Export as HTML): an encrypted link on gnosis.to.
 *
 * The first time, the user signs in to gnosis.to with GitHub, no scopes: in the browser, which returns to Gnosis (one
 * click after the first approval), or with a code to enter on GitHub when the browser can't return. Then: Code, expiry,
 * and preview text, which is off by default (link previews then say "Gnosis explanation · private"). The private-repo
 * warning matches the export dialog's. Create link encrypts the snapshot under a new key in the main process and
 * uploads it; the link shows only once gnosis.to confirmed it. The key is in the link's fragment, which never reaches
 * the server.
 */
export function ShareLinkDialog({
  open,
  onOpenChange,
  review,
  version = '',
  sessionOpen = open,
  initialCode = 'diffs',
  onSwitch,
  actions,
}: DeliveryOptions & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  review: Pick<ReviewGuide, 'prUrl' | 'snapshot' | 'reviewId' | 'changedFiles' | 'generatedWith' | 'explanationOptions'>;
  /** Changes whenever what the snapshot would hold changes. */
  version?: string;
  actions: ShareLinkActions;
}) {
  const latest = useRef(actions);
  latest.current = actions;
  const id = useId();
  const [status, setStatus] = useState<ShareStatus>();
  const [prompt, setPrompt] = useState<ShareSignInPrompt>();
  const [waiting, setWaiting] = useState<ShareWebSignIn>();
  const [signingIn, setSigningIn] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const [selection, setCode] = useState<SnapshotCode>();
  const code = selection ?? initialCode;
  const [expiry, setExpiry] = useState<Expiry>('none');
  const [preview, setPreview] = useState(false);
  const [previewTitle, setPreviewTitle] = useState('');
  const [previewSummary, setPreviewSummary] = useState('');
  // The snapshot, for the explanation, version and code it was built from.
  const [built, setBuilt] = useState<{ key: string; snapshot?: ExplanationSnapshot; error?: string }>();
  const prefilled = useRef(false);
  // "Post the link as a comment on the PR": off unless chosen; a public repository needs a second confirmation.
  const [postComment, setPostComment] = useState(false);
  const [confirmPublic, setConfirmPublic] = useState(false);
  const [comment, setComment] = useState<{ state: 'posting' | 'posted' | 'failed'; error?: string }>();
  // The saved choice loads once per opening; a click before it lands wins, and Create waits for it.
  const [choiceLoaded, setChoiceLoaded] = useState(false);
  const touched = useRef(false);
  const pr = prOfUrl(review.prUrl);
  const prRepo = pr?.repo ?? '';
  const [info, setInfo] = useState<ExplanationExportInfo>();
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<ShareLinkResult>();
  // What the made link holds (`linkSource`): Attach to PR makes a new link when the explanation changed since.
  const [createdFrom, setCreatedFrom] = useState<string>();
  const [linkCopied, setLinkCopied] = useState(false);
  const [error, setError] = useState('');
  const [attach, setAttach] = useState<AttachStep>();
  const [attachPublic, setAttachPublic] = useState(false);
  // Each Attach is a run; Cancel starts none and ends the one in progress.
  const attachRun = useRef(0);
  // The artifact this device attached to the PR before, if any: Attach then reads "Update the attached explanation".
  const [attachedBefore, setAttachedBefore] = useState<AttachedArtifact | null>();
  // Each opening is a session: an answer that comes after the dialog closed or reopened is dropped.
  const session = useRef(0);
  const flow = useRef<string | undefined>(undefined);
  const repos = explanationRepos(review);
  const repoKey = repos.join(' ');

  const cancelFlow = () => {
    if (flow.current) void latest.current.cancelSignIn(flow.current).catch(() => {});
    flow.current = undefined;
    setPrompt(undefined);
    setWaiting(undefined);
    setSigningIn(false);
    setCodeCopied(false);
  };

  // Keep the draft and expiry across destinations, never across reviews or sessions.
  useEffect(() => {
    prefilled.current = false;
    setPreview(false);
    setPreviewTitle('');
    setPreviewSummary('');
    setExpiry('none');
  }, [sessionOpen, review.reviewId]);
  // Opening, closing or another explanation: a new session, with no sign-in in progress and nothing of the last
  // explanation. A new version of the same explanation keeps the dialog's state: a link being made, or made, stays.
  useEffect(() => {
    const at = ++session.current;
    cancelFlow();
    setError('');
    setCreated(undefined);
    setCreatedFrom(undefined);
    setComment(undefined);
    setPostComment(false);
    setConfirmPublic(false);
    setChoiceLoaded(false);
    touched.current = false;
    setLinkCopied(false);
    setBuilt(undefined);
    setAttach(undefined);
    setAttachPublic(false);
    setAttachedBefore(undefined);
    if (!open) {
      setStatus(undefined);
      setCode(undefined);
      return;
    }
    const done = finished.get(review.reviewId ?? '');
    if (done) {
      finished.delete(review.reviewId ?? '');
      setCreated(done.result);
      setCreatedFrom(done.source);
      if (done.postComment) void post(done.result, at);
    }
    latest.current.status().then(
      (next) => at === session.current && setStatus(next),
      () => at === session.current && setStatus({ signedIn: false, login: null })
    );
    if (pr && latest.current.attached)
      latest.current.attached(review.prUrl).then(
        (found) => at === session.current && setAttachedBefore(found),
        () => at === session.current && setAttachedBefore(null)
      );
  }, [open, review.reviewId]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setInfo(undefined);
    latest.current.info(repos).then(
      (next) => !cancelled && setInfo(next),
      () => !cancelled && setInfo({ readerBytes: 0, repos: repos.map((repo) => ({ repo, private: null })) })
    );
    return () => {
      cancelled = true;
    };
  }, [open, repoKey]);
  // The snapshot builds once signed in, for the chosen code.
  const signedIn = !!status?.signedIn;
  const buildKey = `${review.reviewId}\u0000${version}\u0000${code}`;
  useEffect(() => {
    if (!open || !signedIn) return;
    let cancelled = false;
    const key = buildKey;
    setBuilt((current) => (current?.key === key ? current : { key }));
    latest.current.build(code).then(
      (snapshot) => {
        if (cancelled) return;
        setBuilt({ key, snapshot });
        // Once per opening: a title the user cleared stays cleared when the snapshot builds again.
        if (!prefilled.current) {
          prefilled.current = true;
          setPreviewTitle(snapshot.meta.title);
        }
      },
      (e: unknown) => !cancelled && setBuilt({ key, error: message(e) })
    );
    return () => {
      cancelled = true;
    };
  }, [open, signedIn, code, review.reviewId, version]);

  /** Sign in with GitHub: in the browser when it can return to Gnosis, otherwise with a code. */
  async function signIn() {
    const at = session.current;
    setError('');
    setSigningIn(true);
    const method = await latest.current.signInMethod().catch(() => 'code' as const);
    if (at !== session.current) return;
    await (method === 'web' ? signInWithBrowser() : signInWithCode());
  }

  /** The browser sign-in: waits until GitHub sends the user back to Gnosis, Cancel, or 10 minutes (the service's). */
  async function signInWithBrowser() {
    const at = session.current;
    let id: string | undefined;
    setError('');
    setSigningIn(true);
    try {
      const next = await latest.current.beginWebSignIn();
      if (at !== session.current) return void latest.current.cancelSignIn(next.id).catch(() => {});
      id = next.id;
      flow.current = id;
      setWaiting(next);
      setSigningIn(false);
      const result = await latest.current.completeWebSignIn(id);
      if (at !== session.current || flow.current !== id) return;
      flow.current = undefined;
      setWaiting(undefined);
      setStatus(result);
    } catch (e) {
      // Cancelled, or replaced by Use a code instead: that step already set the dialog.
      if (at !== session.current || (id !== undefined && flow.current !== id)) return;
      flow.current = undefined;
      setWaiting(undefined);
      setSigningIn(false);
      setError(message(e));
    }
  }

  /** Use a code instead: ends a browser sign-in in progress, then GitHub's device flow. */
  async function signInWithCode() {
    if (flow.current) void latest.current.cancelSignIn(flow.current).catch(() => {});
    flow.current = undefined;
    setWaiting(undefined);
    const at = session.current;
    setError('');
    setSigningIn(true);
    try {
      const next = await latest.current.beginSignIn();
      if (at !== session.current) return void latest.current.cancelSignIn(next.id).catch(() => {});
      flow.current = next.id;
      setPrompt(next);
      const result = await latest.current.completeSignIn(next.id);
      if (at !== session.current || flow.current !== next.id) return;
      flow.current = undefined;
      setPrompt(undefined);
      setStatus(result);
    } catch (e) {
      if (at === session.current) {
        flow.current = undefined;
        setPrompt(undefined);
        setError(message(e));
      }
    } finally {
      // Always: a sign-in that ended after the dialog closed must not leave the button busy when it opens again.
      setSigningIn(false);
    }
  }

  async function signOut() {
    const at = session.current;
    setError('');
    try {
      await latest.current.signOut();
    } catch (e) {
      if (at === session.current) setError(message(e));
    }
    if (at === session.current) setStatus({ signedIn: false, login: null });
  }

  // Only a snapshot of this explanation, version and code: never a stale one.
  const snapshot = built?.key === buildKey ? built.snapshot : undefined;
  // What a link made now would hold: the explanation, its version and code, and its sections' stable ids.
  const linkSource = snapshot ? `${buildKey}\u0000${snapshot.sections.map((section) => section.stableId ?? '').join(',')}` : undefined;
  // The made link, only while it holds what the summary would describe: never a new summary with an old link.
  const freshLink = created && createdFrom !== undefined && createdFrom === linkSource ? created : undefined;
  const buildError = built?.key === buildKey ? built.error : undefined;
  const answers = new Map(info?.repos.map((answer) => [answer.repo, answer.private]));
  const warnings = info ? sharePrivacyWarnings(repos.map((repo) => ({ repo, private: answers.get(repo) ?? null })), code) : [];
  const titleText = previewTitle.replace(/\s+/g, ' ').trim();
  const previewValid = !preview || (titleText.length > 0 && Array.from(titleText).length <= 200 && Array.from(previewSummary.trim()).length <= 300);
  // Create waits for the privacy check: its warning must be read first.
  // The comment option's warning, from the PR's repository's privacy; it shows once the check is done.
  const commentHint = pr && info ? shareCommentHint(info.repos.find((answer) => sameRepo(answer.repo, pr.repo))?.private ?? null) : undefined;
  const commentReady =
    (!pr || !commentHint || commentHint.confirm || choiceLoaded) && (!postComment || (!!commentHint && (!commentHint.confirm || confirmPublic)));
  const ready = signedIn && !!snapshot && !!info && !creating && previewValid && commentReady;
  // Attach to PR: one GitHub PR at a known commit, once the privacy check says what the confirmation must say.
  const attachable = !!pr && !!actions.attach && !!attachableHead(snapshot);
  const prPrivate = pr && info ? (info.repos.find((answer) => sameRepo(answer.repo, pr.repo))?.private ?? null) : undefined;
  const attachCopy = prPrivate === undefined ? undefined : attachHint(prPrivate);
  const attachLabel = attachedBefore ? 'Update the attached explanation' : 'Attach to PR';
  const canAttach = attachable && signedIn && !!info && !creating && previewValid && attach === undefined;

  // The last choice for this repository, once its privacy is known. One that needs a confirmation starts off.
  useEffect(() => {
    if (!open || !prRepo || !commentHint || commentHint.confirm) return;
    let cancelled = false;
    latest.current.commentChoice(prRepo).then(
      (on) => {
        if (cancelled) return;
        if (!touched.current) setPostComment(on);
        setChoiceLoaded(true);
      },
      () => !cancelled && setChoiceLoaded(true)
    );
    return () => {
      cancelled = true;
    };
  }, [open, prRepo, commentHint?.confirm]);

  /** Posts the made link as a PR comment. Separate from the link: a failure leaves the link, with Retry. */
  async function post(result: ShareLinkResult, at: number, retry = false) {
    if (!pr || at !== session.current) return;
    setComment({ state: 'posting' });
    try {
      await latest.current.postComment(result.id, review.prUrl, retry ? { retry: true } : undefined);
      if (at === session.current) setComment({ state: 'posted' });
    } catch (e) {
      if (at === session.current) setComment({ state: 'failed', error: message(e) });
    }
  }

  /** The link's options, from the dialog's choices. */
  const linkOptions = (comment: boolean): ShareLinkOptions => ({
    expiresInDays: expiryDays(expiry),
    preview: preview ? { title: titleText, ...(previewSummary.trim() ? { summary: previewSummary.replace(/\s+/g, ' ').trim() } : {}) } : null,
    comment,
  });

  /**
   * Attach to PR: the link first if this opening has none (with the dialog's choices, and no comment), then the
   * artifact. A failure keeps the link, so it can still be copied or posted as a comment.
   */
  async function attachToPr(allowOlder = false) {
    const attachAction = latest.current.attach;
    if (!snapshot || !attachAction) return;
    const at = session.current;
    // Cancel ends this run: its answers are dropped, though a link it made is kept.
    const run = ++attachRun.current;
    const current = () => at === session.current && run === attachRun.current;
    setError('');
    const source = linkSource;
    let link = freshLink;
    setAttach({ step: 'attaching', making: !link });
    try {
      if (!link) {
        setCreating(true);
        try {
          link = await latest.current.create(snapshot, linkOptions(false), repos);
        } finally {
          setCreating(false);
        }
        if (at !== session.current) {
          finished.set(review.reviewId ?? '', { result: link, postComment: false, source });
          return;
        }
        // A new link replaces the one shown: the comment state was about that one.
        setCreated(link);
        setCreatedFrom(source);
        setComment(undefined);
        if (run !== attachRun.current) return;
        setAttach({ step: 'attaching', making: false });
      }
      const stats = changeStats(review.changedFiles);
      const model = explanationModelLabel(review.generatedWith ?? review.explanationOptions);
      const result = await attachAction(link.id, review.prUrl, snapshot, { allowOlder, ...(stats ? { stats } : {}), ...(model ? { model } : {}) });
      if (!current()) return;
      if (result.ok) {
        setAttach({ step: 'done', result });
        setAttachedBefore(result);
      } else {
        const { ok: _ok, ...failure } = result;
        setAttach({ step: 'failed', failure });
      }
    } catch (e) {
      if (!current()) return;
      setAttach({ step: 'failed', failure: { code: 'failed', message: message(e) } });
      if (!link) void latest.current.status().then((next) => at === session.current && setStatus(next), () => {});
    }
  }

  async function create() {
    if (!snapshot || !ready) return;
    const at = session.current;
    setCreating(true);
    setError('');
    const source = linkSource;
    try {
      const options = linkOptions(postComment && commentReady);
      const result = await latest.current.create(snapshot, options, repos);
      // Closed from outside meanwhile: kept for the next opening of this explanation, so the link isn't lost.
      if (at === session.current) {
        setCreated(result);
        setCreatedFrom(source);
      } else finished.set(review.reviewId ?? '', { result, postComment: postComment && commentReady });
      // Only after gnosis.to confirmed the link, and only while this dialog still shows it.
      if (postComment && commentReady && at === session.current) void post(result, at);
    } catch (e) {
      if (at !== session.current) return;
      setError(message(e));
      // A refused session reads as signed out: the next step is to sign in again.
      void latest.current.status().then((next) => at === session.current && setStatus(next), () => {});
    } finally {
      setCreating(false);
    }
  }

  if (attach && attachCopy)
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="share-link-dialog sm:max-w-md" data-share-attach-step={attach.step} data-share-attach-created={attach.step === 'done' ? String(attach.result.created) : undefined}>
          <DialogHeader>
            <DialogTitle>{attach.step === 'done' ? (attach.result.created ? 'Attached to the PR' : 'Updated the attached explanation') : attachLabel}</DialogTitle>
            <DialogDescription>
              {attach.step === 'done'
                ? `The PR’s Artifacts tab shows it as “Gnosis explanation”, for commit ${attach.result.headSha.slice(0, 7)}.`
                : 'Gnosis adds a summary of this explanation to the PR on GitHub, with a link to the full explanation.'}
            </DialogDescription>
          </DialogHeader>
          {attach.step !== 'done' &&
            (attachCopy.confirm ? (
              <p className="explanation-export-warning" role="note" data-share-attach-public="">
                <TriangleAlert size={16} aria-hidden="true" />
                <span>{attachCopy.text}</span>
              </p>
            ) : (
              <p className="explanation-export-hint" data-share-attach-hint="">
                {attachCopy.text}
              </p>
            ))}
          {attach.step === 'confirm' && attachCopy.confirm && (
            <label className="explanation-export-kept">
              <input type="checkbox" checked={attachPublic} data-share-attach-confirm="" onChange={(event) => setAttachPublic(event.currentTarget.checked)} />
              <span>Attach it anyway</span>
            </label>
          )}
          {attach.step === 'confirm' && (
            <p className="explanation-export-hint" data-share-attach-about="">
              {freshLink
                ? 'It links to the link you made. '
                : `Gnosis makes the link first, with your choices: code ${code === 'none' ? 'omitted' : 'included'}, ${expiry === 'none' ? 'no expiry' : `expires in ${expiry} days`}. `}
              Only people who turned on GitHub’s Pull Request Artifacts preview see the Artifacts tab.
            </p>
          )}
          {created && attach.step !== 'confirm' && (
            <div className="share-link-result">
              <input readOnly className="share-link-url" value={created.url} aria-label="Shared link" data-share-url="" onFocus={(event) => event.currentTarget.select()} />
              <Button
                size="sm"
                variant="outline"
                data-share-copy=""
                onClick={() => {
                  setError('');
                  void navigator.clipboard.writeText(created.url).then(
                    () => setLinkCopied(true),
                    () => setError('Couldn’t copy the link. Select it and copy it yourself.')
                  );
                }}
              >
                {linkCopied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {linkCopied ? 'Copied' : 'Copy'}
              </Button>
            </div>
          )}
          {attach.step === 'attaching' && (
            <p className="explanation-export-hint" role="status" data-share-attach-progress="">
              <LoadingIndicator announce={false}>{attach.making ? 'Making the link…' : 'Attaching to the PR…'}</LoadingIndicator>
            </p>
          )}
          {attach.step === 'failed' && (
            <>
              <p className="explanation-export-error" role="alert" data-share-attach-error={attach.failure.code}>
                {attach.failure.message}
              </p>
              {attach.failure.code === 'forbidden' && <GitHubScopePrompt />}
            </>
          )}
          {comment && (
            <p className={comment.state === 'failed' ? 'explanation-export-error' : 'explanation-export-hint'} role="status" data-share-comment={comment.state}>
              {comment.state === 'posting' ? 'Posting the comment on the PR…' : comment.state === 'posted' ? 'Posted the link as a comment on the PR.' : `Couldn’t post the comment${comment.error ? `: ${comment.error}` : '.'}`}
            </p>
          )}
          {error && (
            <p className="explanation-export-error" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            {attach.step === 'attaching' && (
              <Button
                variant="outline"
                data-share-attach-cancel=""
                onClick={() => {
                  attachRun.current++;
                  setAttach(undefined);
                }}
              >
                Cancel
              </Button>
            )}
            {attach.step === 'confirm' && (
              <>
                <Button variant="outline" data-share-attach-back="" onClick={() => setAttach(undefined)}>
                  Back
                </Button>
                <Button data-share-attach-go="" disabled={!snapshot || (attachCopy.confirm && !attachPublic)} onClick={() => void attachToPr()}>
                  <Paperclip aria-hidden="true" />
                  {attachedBefore ? 'Update' : 'Attach'}
                </Button>
              </>
            )}
            {attach.step === 'failed' && (
              <>
                {created && !comment && (
                  <Button variant="outline" data-share-attach-comment="" onClick={() => void post(created, session.current)}>
                    Post the link as a comment
                  </Button>
                )}
                <Button variant="outline" data-share-attach-back="" onClick={() => setAttach(undefined)}>
                  Back
                </Button>
                {attach.failure.code === 'moved' ? (
                  <Button data-share-attach-older="" onClick={() => void attachToPr(true)}>
                    Attach for the explained commit
                  </Button>
                ) : (
                  attach.failure.code !== 'closed' && (
                    <Button data-share-attach-retry="" onClick={() => void attachToPr()}>
                      Try again
                    </Button>
                  )
                )}
              </>
            )}
            {attach.step === 'done' && (
              <>
                <Button variant="outline" data-share-attach-open="" onClick={() => void latest.current.openExternal(attach.result.url).catch((e: unknown) => setError(message(e)))}>
                  Open on GitHub <ExternalLink size={14} aria-hidden="true" />
                </Button>
                <Button autoFocus data-share-close="" onClick={() => onOpenChange(false)}>
                  Done
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );

  if (created)
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="share-link-dialog sm:max-w-md" data-share-done="">
          <DialogHeader>
            <DialogTitle>Link created</DialogTitle>
            <DialogDescription>Anyone with this link can read the explanation.</DialogDescription>
          </DialogHeader>
          <div className="share-link-result">
            <input
              readOnly
              className="share-link-url"
              value={created.url}
              aria-label="Shared link"
              data-share-url=""
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button
              size="sm"
              variant="outline"
              autoFocus
              data-share-copy=""
              onClick={() => {
                setError('');
                void navigator.clipboard.writeText(created.url).then(
                  () => setLinkCopied(true),
                  () => setError('Couldn’t copy the link. Select it and copy it yourself.')
                );
              }}
            >
              {linkCopied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {linkCopied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <p className="explanation-export-hint" data-share-encrypted="">
            Encrypted. Only this link can open it, so anyone you send it to can read it.
          </p>
          {created.notice && (
            <p className="explanation-export-warning" role="note" data-share-notice="">
              <TriangleAlert size={16} aria-hidden="true" />
              <span>{created.notice}</span>
            </p>
          )}
          {comment && (
            <p className={comment.state === 'failed' ? 'explanation-export-error' : 'explanation-export-hint'} role="status" data-share-comment={comment.state}>
              {comment.state === 'posting' ? (
                'Posting the comment on the PR…'
              ) : comment.state === 'posted' ? (
                'Posted the link as a comment on the PR.'
              ) : (
                <>
                  Couldn’t post the comment{comment.error ? `: ${comment.error}` : '.'}{' '}
                  <button type="button" className="workbench-help-link" data-share-comment-retry="" onClick={() => void post(created, session.current, true)}>
                    Retry
                  </button>
                </>
              )}
            </p>
          )}
          {created.expiresAt !== null && (
            <p className="explanation-export-hint" data-share-expires={created.expiresAt}>
              Expires {new Date(created.expiresAt).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })}.
            </p>
          )}
          {error && (
            <p className="explanation-export-error" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            {attachable && attachCopy && (
              <Button variant="outline" disabled={!snapshot} data-share-attach={attachedBefore ? 'update' : 'attach'} onClick={() => setAttach({ step: 'confirm' })}>
                <Paperclip aria-hidden="true" />
                {attachLabel}
              </Button>
            )}
            <Button onClick={() => onOpenChange(false)} data-share-close="">
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );

  return (
    <Dialog open={open} onOpenChange={(next) => !creating && onOpenChange(next)}>
      <DialogContent className="share-link-dialog delivery-dialog" showCloseButton={!creating} data-share-state={!status ? 'loading' : prompt ? 'code' : waiting ? 'waiting' : signedIn ? 'signed-in' : status.error ? 'locked' : 'signed-out'}>
        <DeliveryHeader mode="link" snapshot={snapshot} disabled={creating || signingIn}
          switchTo={onSwitch && (() => { cancelFlow(); onSwitch(code); })} />
        <div className="delivery-body">
          <div className="delivery-form">
            {!status ? (
              <LoadingIndicator announce={false}>Checking sign-in…</LoadingIndicator>
            ) : prompt ? (
              <div className="github-device-prompt" data-share-device="">
                <p>Copy this code, open GitHub, then enter it to sign in to gnosis.to:</p>
                <code aria-label="GitHub sign-in code" data-share-user-code="">
                  {prompt.userCode}
                </code>
                <div className="github-auth-actions">
                  <Button size="sm" data-share-open-github="" onClick={() => void latest.current.openExternal(prompt.verificationUri).catch((e: unknown) => setError(message(e)))}>
                    Open GitHub <ExternalLink size={14} aria-hidden="true" />
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    data-share-copy-code=""
                    onClick={() => {
                      void navigator.clipboard.writeText(prompt.userCode).then(
                        () => setCodeCopied(true),
                        () => setError('Couldn’t copy the code. Select it and copy it yourself.')
                      );
                    }}
                  >
                    {codeCopied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                    {codeCopied ? 'Copied' : 'Copy code'}
                  </Button>
                </div>
                <p role="status">
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" /> Waiting for you to approve on GitHub.
                </p>
                <p className="github-auth-hint">
                  Code expires at {new Date(prompt.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
                </p>
              </div>
            ) : waiting ? (
              <div className="github-device-prompt" data-share-waiting="">
                <p role="status">
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" /> Waiting for GitHub…
                </p>
                <p className="github-auth-hint">Approve in your browser. Gnosis opens again when you’re done.</p>
                <div className="github-auth-actions share-link-signin-actions">
                  <Button size="sm" variant="outline" data-share-cancel-sign-in="" onClick={cancelFlow}>
                    Cancel sign-in
                  </Button>
                  <button type="button" className="workbench-help-link" data-share-use-code="" onClick={() => void signInWithCode()}>
                    Use a code instead
                  </button>
                </div>
              </div>
            ) : !signedIn && status.error ? (
              <div className="share-link-signin" data-share-locked="">
                <p className="explanation-export-error" role="alert">
                  {status.error}
                </p>
                <p className="explanation-export-hint">Reset forgets the saved gnosis.to sign-in on this computer, so you can sign in again. Your links stay.</p>
                <Button
                  variant="outline"
                  className="justify-self-start"
                  data-share-reset=""
                  onClick={() =>
                    void latest.current.resetSignIn().then(
                      () => setStatus({ signedIn: false, login: null }),
                      (e: unknown) => setError(message(e))
                    )
                  }
                >
                  Reset gnosis.to sign-in
                </Button>
              </div>
            ) : !signedIn ? (
              <div className="share-link-signin" data-share-signed-out="">
                <div className="explanation-export-hint share-link-why" data-share-why="">
                  <p>gnosis.to asks GitHub only who you are, with no access to your repositories or code. It uses that to keep your links under your account and to limit abuse.</p>
                  <p>
                    Gnosis encrypts the explanation on this computer, and only the link can decrypt it: anyone with the link can read it, and gnosis.to can’t recover a lost one.{' '}
                    <button type="button" className="workbench-help-link" data-share-learn-more="" onClick={() => void latest.current.openExternal(SHARE_DOCS_URL).catch((e: unknown) => setError(message(e)))}>
                      Learn more
                    </button>
                  </p>
                </div>
                <div className="github-auth-actions share-link-signin-actions">
                  <Button disabled={signingIn} data-share-sign-in="" onClick={() => void signIn()}>
                    {signingIn ? 'Starting…' : 'Sign in with GitHub'}
                  </Button>
                  <button type="button" className="workbench-help-link" disabled={signingIn} data-share-use-code="" onClick={() => void signInWithCode()}>
                    Use a code instead
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="explanation-export-fields">
                  <span id={`${id}-code`} className="explanation-diagrams-label">
                    Code
                  </span>
                  <ChoiceSwitch options={CODE_OPTIONS} value={code} onChange={setCode} labelledBy={`${id}-code`} attribute="data-code" disabled={creating} />
                  <span id={`${id}-expiry`} className="explanation-diagrams-label">
                    Expires
                  </span>
                  <ChoiceSwitch options={EXPIRY_OPTIONS} value={expiry} onChange={setExpiry} labelledBy={`${id}-expiry`} attribute="data-share-expiry" disabled={creating} />
                </div>
                <div className="explanation-export-encrypt">
                  <label className="explanation-export-encrypt-toggle">
                    <input type="checkbox" checked={preview} disabled={creating} data-share-preview="" onChange={(event) => setPreview(event.currentTarget.checked)} />
                    <span>Show title in link previews</span>
                  </label>
                  {/* Reserve the same two lines in both states. Never show the PR title in a private preview. */}
                  <div className="explanation-export-own">
                    <label htmlFor={`${id}-title`}>Title</label>
                    <input id={`${id}-title`} value={preview ? previewTitle : ''} maxLength={200} disabled={!preview || creating}
                      placeholder={preview ? 'Required' : 'Gnosis explanation · private'} aria-invalid={preview && !titleText || undefined}
                      data-share-preview-title="" onChange={event => setPreviewTitle(event.currentTarget.value)} />
                    <label htmlFor={`${id}-summary`}>Summary</label>
                    <input id={`${id}-summary`} value={preview ? previewSummary : ''} maxLength={300} disabled={!preview || creating}
                      placeholder={preview ? 'Optional, one line' : 'Hidden'} data-share-preview-summary=""
                      onChange={event => setPreviewSummary(event.currentTarget.value)} />
                    <p className="explanation-export-hint">When enabled, gnosis.to stores the title and summary unencrypted so chat apps can show them.</p>
                  </div>
                </div>
                {pr && commentHint && (
                  <div className="explanation-export-encrypt" data-share-comment-option="">
                    <label className="explanation-export-encrypt-toggle">
                      <input
                        type="checkbox"
                        checked={postComment}
                        disabled={creating}
                        data-share-post-comment=""
                        onChange={(event) => {
                          const on = event.currentTarget.checked;
                          touched.current = true;
                          setPostComment(on);
                          setConfirmPublic(false);
                          void latest.current.saveCommentChoice(pr.repo, on).catch(() => {});
                        }}
                      />
                      <span>Post the link as a comment on the PR</span>
                    </label>
                    {commentHint.confirm ? (
                      <p className="explanation-export-warning" role="note" data-share-comment-public="">
                        <TriangleAlert size={16} aria-hidden="true" />
                        <span>{commentHint.text}</span>
                      </p>
                    ) : (
                      <p className="explanation-export-hint" data-share-comment-hint="">
                        {commentHint.text}
                      </p>
                    )}
                    {postComment && commentHint.confirm && (
                      <label className="explanation-export-kept">
                        <input type="checkbox" checked={confirmPublic} disabled={creating} data-share-comment-confirm="" onChange={(event) => setConfirmPublic(event.currentTarget.checked)} />
                        <span>Post it anyway</span>
                      </label>
                    )}
                  </div>
                )}
                {buildError && (
                  <p className="explanation-export-error" role="alert">
                    {buildError}
                  </p>
                )}
                {!info ? (
                  <p className="explanation-export-check" data-export-privacy="pending">
                    <LoadingIndicator announce={false}>Checking whether the repository is private…</LoadingIndicator>
                  </p>
                ) : (
                  warnings.map((warning) => (
                    <p key={warning} className="explanation-export-warning" role="note" data-share-private="">
                      <TriangleAlert size={16} aria-hidden="true" />
                      <span>{warning}</span>
                    </p>
                  ))
                )}
                <p className="share-link-account" data-share-account="">
                  Signed in as <strong>{status.login}</strong>
                  <button type="button" className="workbench-help-link" disabled={creating} data-share-sign-out="" onClick={() => void signOut()}>
                    Sign out
                  </button>
                </p>
                {attachedBefore && (
                  <p className="explanation-export-hint" data-share-attached={attachedBefore.headSha}>
                    You attached this explanation to the PR for commit <code>{attachedBefore.headSha.slice(0, 7)}</code>.{' '}
                    <button type="button" className="workbench-help-link" data-share-attached-open="" onClick={() => void latest.current.openExternal(attachedBefore.url).catch((e: unknown) => setError(message(e)))}>
                      Open on GitHub
                    </button>
                  </p>
                )}
                {status.plaintext && (
                  <p className="explanation-export-hint" data-share-plaintext="">
                    Saved without keychain encryption (unsigned build).
                  </p>
                )}
              </>
            )}
            {error && (
              <p className="explanation-export-error" role="alert" data-share-error="">
                {error}
              </p>
            )}
          </div>
          {signedIn && !prompt && !waiting && <DeliveryPreview snapshot={snapshot} code={code} preview={{
            mode: 'link', title: preview ? titleText : undefined, summary: preview ? previewSummary.trim() : undefined,
            expiry: EXPIRY_OPTIONS.find(option => option.value === expiry)?.label ?? '', post: pr ? postComment : undefined,
          }} />}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={creating}
            onClick={() => {
              cancelFlow();
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          {signedIn && !prompt && !waiting && attachable && (
            <Button variant="outline" disabled={!canAttach} data-share-attach={attachedBefore ? 'update' : 'attach'} onClick={() => setAttach({ step: 'confirm' })}>
              <Paperclip aria-hidden="true" />
              {attachLabel}
            </Button>
          )}
          {signedIn && !prompt && (
            <Button onClick={() => void create()} disabled={!ready} data-share-create="">
              {creating ? 'Creating…' : !snapshot && !buildError ? 'Preparing…' : postComment ? 'Create link and post' : 'Create link'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

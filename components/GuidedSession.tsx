import { Fragment, lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { AlarmClock, ArrowUpRight, FileCode, GitPullRequest, ChevronDown, ChevronLeft, ChevronRight, Bot, Check, CircleAlert, CircleCheck, Clock3, ExternalLink, GitBranch, Hourglass, MessageSquare, MessageSquareDiff, MessagesSquare, ScanSearch, ShieldCheck, SkipForward, TextSearch, VolumeX } from 'lucide-react';
import { useTriageComposer } from '../lib/use-triage-composer';
import { writeErrorDetail } from '../lib/write-failures';
import { stackDependencyOrder } from '../lib/stack-overview';
import type { TriageFile } from '../lib/triage-preview';
import { Button } from './ui/button';
import { LoadingIndicator } from './LoadingState';
import { toast } from './ui/toast';
import { DropdownMenu } from 'radix-ui';
import { conflictHeaderLine } from '../lib/conflict-header';
import { presetDetail, snoozePresets, type SnoozeOn } from '../lib/snooze';
import { openConflictWorkspace } from '../lib/open-conflict-workspace';
import { useConflictHeader } from '../lib/use-conflict-header';
import { decideEvidence, mergeBlockers, plainText, showsDepth, stepDigest, stepFacts, suggestDepth, wholeUpdate, type Blocker, type Depth, type DepthContext, type DigestLine, type Park, type ParkResult, type SessionStep, type StepOutcome } from '../lib/guided-session';
import type { KeptStep, TriageAct } from '../lib/triage';
import type { QueueSignals } from '../lib/queue-signals';
import type { SinceEvent } from '../lib/since-log';
import type { WaitingReply } from '../lib/use-morning';

const TriageDiff = lazy(() => import('./TriageDiff'));

/** Where a step's button takes the reader: the PR's review, its summary, its conflicts, or GitHub (its checks page). */
/** `update`: Changes at the first file not viewed since, the nearest Gnosis has to a since-your-review diff. */
export type SessionOpen = 'review' | 'summary' | 'update' | 'conflicts' | 'github' | 'github-checks';
/** What the PR is about, under its title: the generated summary, or the start of its description. */
export interface StepAbout {
  text: string;
  generated: boolean;
}

export interface GuidedSessionProps {
  /** The selected step: as the page has it now, or as it was when it left the page. Undefined: nothing selected. */
  step: SessionStep | undefined;
  /** The selected step's row when Gnosis has nothing more of it: it left the page before the app started. */
  kept?: KeptStep;
  /** The step left the page: merged, closed, snoozed, muted, or moved on elsewhere. */
  gone: boolean;
  /** What happened to the step today (lib/triage.ts, `shownOutcome`). Undefined: open. */
  outcome: StepOutcome | undefined;
  /** What the step's own write came to, as its card says it once the PR left the list: "Closed #305.", "Merged #301.". */
  note?: string;
  /** The reader opened the step's PR from Triage (O, D, Open PR, Deep review). */
  read: boolean;
  /** The step is parked while a slow action runs (a rerun, a branch update). */
  park?: Park;
  /** What a parked step's action came to, once it resolved. */
  result?: ParkResult;
  /** The list beside the card: j, k and the arrows move it, and the card follows. */
  list: ReactNode;
  /** What shows when no step is selected: Triage's done summary. */
  done: ReactNode;
  /** What the depth rules read beyond the step: its paths, its author's association. */
  depthContext: (step: SessionStep) => DepthContext;
  previews: readonly TriageFile[];
  stack: readonly SessionStep['member'][];
  onOpenMember: (url: string) => void;
  /** The PR's changed files by kind of work, "44 impl · 7 tests · 2 build" (lib/file-categories.ts); undefined unread. */
  changeMix?: (step: SessionStep) => readonly string[] | undefined;
  login: string;
  now: number;
  statusOf: (member: { url: string }) => QueueSignals | undefined;
  since: readonly SinceEvent[];
  rereviewLines: Readonly<Partial<Record<string, number>>>;
  replies: Readonly<Partial<Record<string, WaitingReply>>>;
  about: (step: SessionStep) => StepAbout | undefined;
  /** The step's in-place action as the Overview row draws it (Merge, Rerun), or undefined. */
  renderAction: (step: SessionStep) => ReactNode | undefined;
  /**
   * Snooze the step's PRs until `choice`, or through the picker's custom date (`custom`). `snoozed` runs once they
   * are, so Triage moves on. False when nothing can be snoozed (a merged or closed PR).
   */
  snooze?: (step: SessionStep, choice: SnoozeChoice | 'custom', snoozed: () => void) => boolean;
  /** Mute the step's PRs: they leave every list until unmuted. Resolves true once saved. */
  mute?: (step: SessionStep) => Promise<boolean>;
  /**
   * A step's other ways forward: a decision's Close PR (`data-session-close`, C) and Remind (`data-session-remind`, R),
   * which nudges the reviewer it waits on.
   */
  renderSecondary?: (step: SessionStep) => ReactNode | undefined;
  /** Update branch and Mark ready, through the PR header's actions and their confirmations. */
  renderPrAction: (step: SessionStep, kind: 'update-branch' | 'mark-ready') => ReactNode;
  /** The PR's icon and repository label, as the Overview rows draw them. */
  renderIdentity: (step: SessionStep) => ReactNode;
  reply: (step: SessionStep, threadId: string, body: string, resolve: boolean) => Promise<boolean>;
  /** Submit a review from the step: an approval (the body optional), or a request for changes (the body required). */
  approve: (step: SessionStep, body: string, event?: 'APPROVE' | 'REQUEST_CHANGES') => Promise<void>;
  onOpen: (step: SessionStep, where: SessionOpen, path?: string) => void;
  /** Open a kept step's PR, the one Gnosis has only its row of. */
  onOpenKept?: (kept: KeptStep) => void;
  /** j, k, ↑, ↓ (and ← → as aliases): the step before or after in the list. */
  onMove: (direction: 1 | -1) => void;
  /** After an action: on to the next open step after this one. */
  onAdvance: (id: string) => void;
  onOutcome: (id: string, outcome: StepOutcome, act?: TriageAct) => void;
}

const TONE_ICON: Readonly<Record<DigestLine['tone'], typeof CircleAlert>> = { danger: CircleAlert, success: CircleCheck, attention: MessageSquare, neutral: GitBranch };
const BLOCKER_ICON: Readonly<Record<Blocker['action']['kind'], typeof CircleAlert>> = {
  'rerun-failed': CircleAlert,
  'update-branch': GitBranch,
  'resolve-conflicts': CircleAlert,
  review: ScanSearch,
  reply: MessageSquare,
  'show-threads': MessagesSquare,
  'mark-ready': GitBranch,
  'approve-workflows': ShieldCheck,
  wait: Clock3,
  'open-on-github': CircleAlert,
};
const OWNER_LABEL: Readonly<Record<Blocker['owner'], string | undefined>> = { me: undefined, anyone: undefined, author: 'Waiting on the author', reviewer: 'Waiting on a reviewer', maintainer: 'Needs a maintainer' };
const PRIMARY = '[data-session-primary]';
/** What owns the keyboard while it is open: a dialog, a popover, a menu. */
const OWNS_FOCUS = '[role=dialog], [role=alertdialog], [role=menu], [role=listbox]';

/**
 * Focus comes home to Triage: whenever a dialog, popover, menu or form the card opened closes or unmounts, the
 * keyboard would fall to the page's body and Triage's keys would stop. Then the root takes it back. Only while Triage
 * shows, nothing else owns the keyboard, and focus is nowhere.
 */
function useFocusHome(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let frame = 0;
    const home = () => {
      const element = root.current;
      if (!element?.isConnected || !element.checkVisibility()) return;
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      if (document.querySelector(OWNS_FOCUS)) return;
      element.focus({ preventScroll: true });
    };
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(home);
    };
    const observer = new MutationObserver(later);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('focusout', later, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('focusout', later, true);
    };
  }, [root]);
}

/** Put off or let go: the PR leaves the list, but it did not move. */
const setAside = (outcome: StepOutcome | undefined) => outcome === 'snoozed' || outcome === 'muted';
/** Open, or only opened: Skip marks it skipped. */
const unhandled = (outcome: StepOutcome | undefined) => outcome === undefined || outcome === 'opened';

/**
 * Triage's card and keys (the guided session, #596): one PR at a time, so each can be moved on without leaving it.
 * The card says what the PR is (its summary), what is new since you last looked, and what blocks the merge, each with
 * the action that clears it: reply to the comment waiting on you, approve a small update, merge, rerun, update the
 * branch. The full PR is always one click away. j and k (↑ ↓, and ← → as aliases) move the list and the card
 * follows; Enter takes the primary action; O opens the PR on Conversation and D on Changes; S skips, Z snoozes and M
 * mutes. After an action the selection moves to the next open step.
 */
export function GuidedSession(props: GuidedSessionProps) {
  const { step: current, kept, gone, outcome, snooze, mute, onMove, onAdvance, onOutcome, onOpen } = props;
  const root = useRef<HTMLElement>(null);
  const id = current?.id ?? kept?.id;
  const composer = useTriageComposer(
    props.login,
    current?.member.url,
    current?.member.headSha,
    current && props.replies[current.member.url]?.threadId
  );
  useEffect(() => {
    // The card follows the selection, and so does the keyboard, unless something inside the card has it.
    const active = document.activeElement;
    if (!active || active === document.body || active === root.current || !root.current?.contains(active) || active.closest('[data-triage-list]')) root.current?.focus({ preventScroll: true });
  }, [id]);
  useFocusHome(root);
  const advance = () => {
    if (id) onAdvance(id);
  };
  const skip = () => {
    if (!current) return;
    if (unhandled(outcome)) onOutcome(current.id, 'skipped');
    onAdvance(current.id);
  };
  // Snoozed: off the list until the time picked, so Triage goes on to the next open step. Z and the split button's
  // main part snooze until tomorrow morning; its menu has the other times.
  const snoozeStep = (choice: SnoozeChoice | 'custom' = defaultSnooze()) => {
    if (!current || gone || !snooze) return;
    const step = current;
    snooze(step, choice, () => {
      onOutcome(step.id, 'snoozed');
      onAdvance(step.id);
    });
  };
  // Muted: no longer followed, so it leaves every list and Triage goes on. The toast has its Undo.
  const [muting, setMuting] = useState(false);
  const muteStep = () => {
    // Your own PR is not one you stop following.
    if (!current || gone || !mute || muting || current.member.author.toLowerCase() === props.login.toLowerCase()) return;
    const step = current;
    setMuting(true);
    void mute(step)
      .then((saved) => {
        if (!saved) return;
        onOutcome(step.id, 'muted');
        onAdvance(step.id);
      })
      .finally(() => setMuting(false));
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
    // Keys typed into the reply or the approval comment are theirs, as are a menu's or a dialog's the card opened.
    if ((event.target as Element).closest('input, textarea, [role=menu], [role=dialog], [role=listbox]')) return;
    const key = event.key;
    // j and k move the list from anywhere in Triage. The arrows do on the root and on a list line a click left the
    // keyboard on; elsewhere a control keeps them (a menu trigger opens on ↓, a split button's parts).
    const onList = event.target === root.current || !!(event.target as Element).closest('[data-triage-row]');
    if (key === 'j' || ((key === 'ArrowDown' || key === 'ArrowRight') && onList)) onMove(1);
    else if (key === 'k' || ((key === 'ArrowUp' || key === 'ArrowLeft') && onList)) onMove(-1);
    else if (key.startsWith('Arrow')) return;
    // Holding a shortcut must not act on successive PRs after auto-advance.
    else if (event.repeat) {
      if (key === 'Enter') event.preventDefault();
      return;
    } else if (!current) {
      if (key === 'o' && kept && props.onOpenKept) props.onOpenKept(kept);
      else return;
    } else if (key === 's') skip();
    else if (key === 'z') snoozeStep();
    else if (key === 'm') muteStep();
    else if (key === 'd' || key === 'o') {
      if (!outcome) onOutcome(current.id, 'opened');
      onOpen(current, key === 'd' ? 'review' : 'summary');
    } else if (key === 'a') root.current?.querySelector<HTMLButtonElement>('[data-session-approve-now]')?.click();
    else if (key === 'x') root.current?.querySelector<HTMLButtonElement>('[data-session-changes]')?.click();
    else if (key === 'c') root.current?.querySelector<HTMLButtonElement>('[data-session-close]')?.click();
    else if (key === 'r') root.current?.querySelector<HTMLButtonElement>('[data-session-remind]')?.click();
    // On the root, or on a list line a click left the keyboard on: never on another control, such as the strip or Show all.
    else if (key === 'Enter' && onList) {
      // The primary action: a reply box takes the keyboard, a button is pressed.
      const card = event.currentTarget.querySelector('[data-triage-card]');
      const target = card?.querySelector<HTMLElement>(`textarea${PRIMARY}, ${PRIMARY} button, button${PRIMARY}`);
      if (target instanceof HTMLTextAreaElement) target.focus();
      else target?.click();
    } else return;
    event.preventDefault();
  };
  return (
    <section ref={root} className="triage-body" aria-label="Triage" tabIndex={-1} onKeyDown={onKeyDown} data-guided-session>
      {props.list}
      <div className="triage-card" data-triage-card>
        {current ? (
          <StepCard
            key={JSON.stringify([props.login, current.id, current.member.headSha])}
            {...props}
            composer={composer}
            step={current}
            skip={skip}
            snoozeStep={snooze ? snoozeStep : undefined}
            muteStep={mute ? muteStep : undefined}
            muting={muting}
            next={advance}
          />
        ) : kept ? (
          <KeptCard kept={kept} outcome={outcome} note={props.note} onOpen={props.onOpenKept} />
        ) : (
          props.done
        )}
      </div>
    </section>
  );
}

/** A step Gnosis has only its row of: it left the page before the app started. What happened, and the way to the PR. */
function KeptCard({ kept, outcome, note, onOpen }: { kept: KeptStep; outcome: StepOutcome | undefined; note?: string; onOpen?: (kept: KeptStep) => void }) {
  return (
    <article className="guided-step" aria-labelledby={`step-${kept.id}-title`} data-session-step={kept.id} data-kind={kept.kind} data-kept>
      <div className="guided-step-identity">
        <p className="guided-step-ref">
          <span className="guided-step-id">
            <span className="guided-step-repo" title={kept.repo}>{kept.repo}</span>
            <span className="guided-step-number">#{kept.number}</span>
          </span>
        </p>
        <h2 id={`step-${kept.id}-title`} className="guided-step-title">{kept.title}</h2>
      </div>
      <p className="guided-step-status" data-tone={setAside(outcome) ? 'neutral' : 'success'} role="status">
        {outcome === 'snoozed' ? <AlarmClock size={14} aria-hidden="true" /> : outcome === 'muted' ? <VolumeX size={14} aria-hidden="true" /> : <CircleCheck size={14} aria-hidden="true" />}
        {outcome === 'snoozed' ? 'Snoozed: off your list until the time you picked.' : outcome === 'muted' ? 'Muted: you no longer follow it. Unmute it from Muted PRs.' : (note ?? 'Moved on: it left your list.')}
      </p>
      {onOpen && (
        <div className="guided-step-actions">
          <div className="guided-step-buttons">
            <Button size="sm" variant="outline" data-pr-link={kept.url} onClick={() => onOpen(kept)} title={`Open #${kept.number} · O`}>
              Open PR
              <kbd>O</kbd>
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}

/** The heading over what is new: since when, in a few words. */
function newHeading(lead: string): string {
  if (lead === 'Your PR.') return 'On your PR';
  if (lead === "You haven't reviewed this PR.") return 'New to you';
  if (lead === 'Updated since your review:') return 'Since your review';
  const match = /^You (.+?) (just now|.+ ago|yesterday)\. Since then:$/.exec(lead);
  return match ? `Since you ${match[1]} ${match[2]}` : lead;
}

/** The review form under the card: an approval with an optional comment, or a request for changes with a required one. */
type ReviewForm = 'approve' | 'changes';

function TriageChanges({ files, member, onOpen }: {
  files: readonly TriageFile[];
  member: SessionStep['member'];
  onOpen: (path: string) => void;
}) {
  const [selected, setSelected] = useState(() => files.find((file) => file.excerpt)?.path ?? files[0].path);
  const index = Math.max(0, files.findIndex((file) => file.path === selected));
  const { path, excerpt } = files[index];
  const move = (delta: number) => setSelected(files[(index + delta + files.length) % files.length].path);
  const open = () => onOpen(path);
  return (
    <section className="guided-step-block triage-changes">
      <h3 className="guided-step-heading">
        Changes
        <button type="button" data-pr-link={`${member.url}/files`} data-pr-file={path} onClick={open} title={`Open ${path} in Changes`}>Open Changes <ArrowUpRight size={14} aria-hidden="true" /></button>
      </h3>
      <div className="triage-preview" data-triage-preview>
        <div className="triage-file-bar" onKeyDown={(event) => {
          if (files.length < 2 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          move(event.key === 'ArrowLeft' ? -1 : 1);
        }}>
          <button type="button" className="triage-file-path" data-pr-link={`${member.url}/files`} data-pr-file={path} onClick={open} title={`Open ${path} in Changes`}>
            <FileCode size={14} aria-hidden="true" /><span dir="rtl"><bdi>{path}</bdi></span>
          </button>
          {files.length > 1 && (
            <>
              <button type="button" className="workbench-icon" data-file-step="previous" aria-label="Previous file" title="Previous file (←)" onClick={() => move(-1)}><ChevronLeft size={15} /></button>
              <span className="triage-file-count" aria-live="polite" aria-atomic="true">
                <span className="sr-only">{path}, file </span>{index + 1} of {files.length}
              </span>
              <button type="button" className="workbench-icon" data-file-step="next" aria-label="Next file" title="Next file (→)" onClick={() => move(1)}><ChevronRight size={15} /></button>
            </>
          )}
        </div>
        {excerpt ? (
          <Suspense fallback={<LoadingIndicator>Loading file preview…</LoadingIndicator>}>
            <TriageDiff key={path} hunk={excerpt} revision={`${member.url}@${member.baseSha}..${member.headSha}`} />
          </Suspense>
        ) : <p className="triage-no-preview">No preview available. Choose Open Changes to inspect this file.</p>}
      </div>
    </section>
  );
}

function StepCard(props: GuidedSessionProps & { composer: ReturnType<typeof useTriageComposer>; step: SessionStep; skip: () => void; snoozeStep?: (choice?: SnoozeChoice | 'custom') => void; muteStep?: () => void; muting?: boolean; next: () => void }) {
  const { step, gone, outcome, read, park: parkedNow, result: settled, skip, snoozeStep, muteStep, muting, next, login, now, statusOf, since, rereviewLines, replies, depthContext, changeMix, about, renderAction, renderSecondary, renderPrAction, renderIdentity, reply, approve, onOpen, onOutcome } = props;
  const signals = statusOf(step.member);
  const lines = rereviewLines[step.member.url];
  const waiting = replies[step.member.url];
  const digest = stepDigest({ step, signals, login, now, since, rereviewLines: lines, reply: waiting });
  const [approved, setApproved] = useState(false);
  // Your approval clears the review it was waiting on at once; the next status read confirms the rest.
  const blockers = mergeBlockers(step.member, signals, login).filter((blocker) => !(approved && blocker.action.kind === 'review' && blocker.owner === 'me'));
  const suggested = suggestDepth(step, lines, depthContext(step));
  const depth: Depth = suggested.depth;
  const summary = about(step);
  const context = depthContext(step);
  const mix = changeMix?.(step);
  const facts = stepFacts({ member: step.member, signals, since: step.next?.since ?? step.decide?.since ?? step.row.since, now, login, ...(context.paths ? { paths: context.paths } : {}) });
  const evidence = step.kind === 'decide' ? decideEvidence(step.member, step.decide?.reason, now) : undefined;
  // A parked step's action runs on GitHub: nothing more to do here until it resolves.
  const park = outcome === 'parked' ? parkedNow : undefined;
  const moved = gone || outcome === 'done' || !!park;
  const { busy, error, draft, edit, submit } = props.composer;
  const replyText = draft('reply').text ?? '';
  const resolveToo = !!waiting?.canResolve && !!draft('reply').resolve;
  const [approving, setApproving] = useState<ReviewForm>();
  const note = approving ? draft(approving).text ?? '' : '';
  const [result, setResult] = useState<string>();
  const [receipt, setReceipt] = useState<{ thread: string; text: string; resolved: boolean }>();
  const sent = receipt && receipt.thread === waiting?.threadId ? receipt.text : undefined;
  const card = useRef<HTMLElement>(null);
  // After a reply or an approval, the keyboard goes back to Triage, so j and Enter go on at once.
  const backToSession = () => card.current?.closest<HTMLElement>('[data-guided-session]')?.focus({ preventScroll: true });
  const own = step.member.author.toLowerCase() === login.toLowerCase();
  // Approve from the step: any PR that is not yours, until you have approved it here.
  const canApprove = !own && !moved && !approved;
  // The card's own advice holds: on a PR worth a deep review that you have not opened from here, A and Approve open
  // the approval form, so approving unread code takes a second, deliberate press. A summary-depth step approves at once.
  const unread = depth === 'deep' && !read;
  const closeForm = () => {
    setApproving(undefined);
    backToSession();
  };
  const replyHere = !!waiting?.threadId && !moved && !sent;
  const full = (where: 'review' | 'summary' | 'update', path?: string) => {
    if (!outcome) onOutcome(step.id, 'opened');
    onOpen(step, where, path);
  };
  const write = async (what: 'reply' | ReviewForm, run: () => Promise<string | undefined>) => {
    const completed = await submit(what, run, (reason) => {
      const action = what === 'reply' ? 'reply' : what === 'changes' ? 'request for changes' : 'approval';
      return `Couldn’t confirm the ${action}. ${writeErrorDetail(reason)} Your text is kept. Check the PR before retrying.`;
    });
    if (!completed) return;
    const done = completed.value;
    setResult(done);
    onOutcome(step.id, 'done', what === 'reply' ? 'replied' : what === 'changes' ? 'changes' : 'approved');
    if (done) toast.add({ type: 'success', title: done });
    requestAnimationFrame(() => {
      if (!card.current) return;
      backToSession();
      next();
    });
  };
  const sendReply = () => {
    const threadId = waiting?.threadId;
    const text = replyText.trim();
    if (!waiting || !threadId || !text || busy) return;
    void write('reply', async () => {
      const resolved = await reply(step, threadId, text, resolveToo);
      setReceipt({ thread: threadId, text, resolved });
      if (resolveToo && !resolved) return undefined;
      return resolved ? `Replied to ${waiting.author} and resolved the thread.` : `Replied to ${waiting.author}.`;
    });
  };
  const sendApproval = () => {
    if (busy || !canApprove) return;
    void write('approve', async () => {
      await approve(step, approving === 'approve' ? note.trim() : '');
      setApproved(true);
      return `Approved #${step.member.number}.`;
    });
  };
  // Request changes: the same review write, with the comment GitHub requires.
  const sendChanges = () => {
    if (busy || !canApprove || !note.trim()) return;
    void write('changes', async () => {
      await approve(step, note.trim(), 'REQUEST_CHANGES');
      setApproved(true);
      return `Requested changes on #${step.member.number}.`;
    });
  };
  const confirmApproval = unread || !!approving || !!draft('approve').text;
  const sendForm = () => (approving === 'changes' ? sendChanges() : sendApproval());
  const inline = renderAction(step);
  // The one primary action: what moves this PR on from here. A waiting reply's box is the primary when there is one;
  // otherwise the step's own action (Merge, Rerun), else the depth Gnosis suggests.
  const openButton = (where: 'summary' | 'review', filled: boolean) => (
    <Button size="sm" variant={filled ? 'default' : 'outline'} data-session-primary={filled || undefined} data-pr-link={where === 'review' ? `${step.member.url}/files` : step.member.url} onClick={() => full(where)}
      title={where === 'review' ? `Review all changes in #${step.member.number} · D` : `Open Conversation for #${step.member.number} · O`}>
      {where === 'review' ? 'Deep review' : 'Open PR'}
      <kbd>{where === 'review' ? 'D' : 'O'}</kbd>
    </Button>
  );
  // A re-review's question is what the update changed: its primary opens Changes where the new work starts.
  const update = step.kind === 'rereview' && !moved && !inline;
  const primary: ReactNode = moved ? (
    <Button size="sm" data-session-primary onClick={next}>
      Next open step
      <kbd>↵</kbd>
    </Button>
  ) : inline ? (
    <span data-session-primary className="guided-step-primary">{inline}</span>
  ) : update ? (
    <Button size="sm" data-session-primary data-session-update data-pr-link={`${step.member.url}/files`} data-pr-unviewed onClick={() => full('update')}
      title={`Open #${step.member.number} on Changes at the first file not viewed since your review · ↵`}>
      <ScanSearch size={14} aria-hidden="true" />
      {wholeUpdate(step.member, lines) ? 'Re-review' : `Review the update${lines !== undefined && lines > 0 ? ` · ${lines} line${lines === 1 ? '' : 's'}` : ''}`}
      <kbd>↵</kbd>
    </Button>
  ) : null;
  const suggestedOpen = !moved && !inline && !replyHere && !update;
  // On a review a summary is enough for, Approve is the primary: one press, A.
  const approveFills = canApprove && (step.kind === 'review' || step.kind === 'rereview');
  const approvePrimary = suggestedOpen && depth === 'summary' && approveFills;
  // On a PR worth a deep review, the recommended action leads (#690): Deep review comes first and filled, before
  // Approve…, so the card's advice and its first button agree.
  const deepLeads = !primary && suggestedOpen && depth === 'deep';
  const secondary = renderSecondary?.(step);
  const blockerAction = (blocker: Blocker): ReactNode => {
    if (moved) return null;
    switch (blocker.action.kind) {
      case 'rerun-failed':
        // A failing fix's Rerun is the step's primary action; elsewhere the checks are one click away.
        return step.kind === 'fix' ? null : <Button size="xs" variant="outline" data-pr-link={step.member.url} onClick={() => full('summary')}>Show checks</Button>;
      case 'resolve-conflicts':
        return <ResolveConflicts member={step.member} onOpened={() => { if (!outcome) onOutcome(step.id, 'opened'); }} />;
      case 'update-branch':
        return renderPrAction(step, 'update-branch');
      case 'mark-ready':
        return blocker.owner === 'me' ? renderPrAction(step, 'mark-ready') : null;
      case 'show-threads':
        return replyHere ? null : <Button size="xs" variant="outline" data-pr-link={step.member.url} onClick={() => full('summary')}>Show threads</Button>;
      case 'approve-workflows':
        // Approve and run from Gnosis is #595; until then, GitHub's checks page, where the button is.
        return (
          <Button size="xs" variant="outline" onClick={() => onOpen(step, 'github-checks')} title="Approve and run the held workflow runs on GitHub">
            Approve on GitHub
            <ExternalLink size={12} aria-hidden="true" />
          </Button>
        );
      case 'open-on-github':
        return (
          <Button size="xs" variant="outline" onClick={() => onOpen(step, 'github')}>
            Open merge box
            <ExternalLink size={12} aria-hidden="true" />
          </Button>
        );
      case 'review':
      case 'reply':
      case 'wait':
        return null;
    }
  };
  // The waiting reply shows once, as its thread with the reply box; the other lines list the rest of what is new.
  const others = digest.lines.filter((line) => line.quote === undefined);
  return (
    <article ref={card} className="guided-step" aria-labelledby={`step-${step.id}-title`} data-session-step={step.id} data-kind={step.kind}>
      <div className="guided-step-scroll">
        <div className="guided-step-identity">
          <p className="guided-step-ref">
            {renderIdentity(step)}
            <span className="guided-step-by">
              <span className="guided-step-author" title={own ? undefined : step.member.author}>{own ? 'your PR' : step.member.author}</span>
              <span className="guided-step-size"><span className="guided-step-add">+{step.member.additions ?? 0}</span> <span className="guided-step-del">−{step.member.deletions ?? 0}</span></span>
            </span>
            <button type="button" className="workbench-icon" aria-label="Open PR summary" title="Open PR · O" data-pr-link={step.member.url} onClick={() => full('summary')}>
              <ArrowUpRight size={16} aria-hidden="true" />
            </button>
          </p>
          <h2 id={`step-${step.id}-title`} className="guided-step-title">{step.title}</h2>
          {/* Its own line under the title, wrapping between kinds of work, never inside one: a long mix stays in the card. */}
          {mix?.length ? (
            <p className="guided-step-mix" data-session-mix title={`Changed files by kind of work: ${mix.join(' · ')}`}>
              {/* The dot keeps to the kind before it (a no-break space), so a wrapped line ends with it; copied text reads as one line. */}
              {mix.map((part, i) => (
                <Fragment key={part}>
                  <span>{part}</span>
                  {i < mix.length - 1 && '\u00a0· '}
                </Fragment>
              ))}
            </p>
          ) : null}
          <ul className="guided-step-facts" aria-label="Facts" data-session-facts>
            {facts.map((fact) => (
              <li key={fact.key} data-fact={fact.key} data-tone={fact.tone} data-unknown={fact.unknown || undefined} title={fact.title}>
                {fact.key === 'checks' && !fact.unknown && (fact.tone === 'danger' ? <CircleAlert size={12} aria-hidden="true" /> : fact.tone === 'success' ? <CircleCheck size={12} aria-hidden="true" /> : <Clock3 size={12} aria-hidden="true" />)}
                {fact.text}
              </li>
            ))}
          </ul>
        </div>
        {summary && (
          <details className="guided-briefing" open>
            <summary className="guided-step-heading">
              {summary.generated ? <><Bot size={13} aria-hidden="true" /> Briefing</> : 'Description'}
              <ChevronDown size={14} aria-hidden="true" />
            </summary>
            <p className="guided-step-about" data-generated={summary.generated || undefined}>{summary.text}</p>
          </details>
        )}
        {gone && (
          <p className="guided-step-status" data-tone={setAside(outcome) ? 'neutral' : 'success'} role="status">
            {outcome === 'snoozed' ? <AlarmClock size={14} aria-hidden="true" /> : outcome === 'muted' ? <VolumeX size={14} aria-hidden="true" /> : <CircleCheck size={14} aria-hidden="true" />}
            {outcome === 'snoozed' ? 'Snoozed: off your list until the time you picked.' : outcome === 'muted' ? 'Muted: you no longer follow it. Unmute it from Muted PRs.' : (props.note ?? 'Moved on: it left your list.')}
          </p>
        )}
        {park && !gone && (
          <p className="guided-step-status" data-tone="neutral" role="status" data-session-parked={park.action}>
            <Hourglass size={14} aria-hidden="true" />
            {park.action === 'rerun-failed' ? 'Rerun requested.' : 'Branch update requested.'} Triage went on; this PR is open again here when{' '}
            {park.action === 'rerun-failed' ? 'the checks finish' : 'the new head’s checks finish'}.
          </p>
        )}
        {settled && !park && !gone && (
          <p className="guided-step-status" data-tone={settled.tone} role="status" data-session-result={settled.outcome}>
            {settled.tone === 'success' ? <CircleCheck size={14} aria-hidden="true" /> : <CircleAlert size={14} aria-hidden="true" />}
            {settled.text}
          </p>
        )}
        <div className="guided-step-block" data-inline={(!waiting && others.length === 1) || undefined}>
          <h3 className="guided-step-heading">{newHeading(digest.lead)}</h3>
          {others.length === 0 && !waiting ? (
            <p className="guided-step-quiet">{step.kind === 'rereview' ? 'New commits since your review. Gnosis can’t tell yet what they change.' : 'Nothing new that Gnosis can see.'}</p>
          ) : (
            others.length > 0 && (
              <ul className="guided-step-digest">
                {others.map((line) => {
                  const Icon = TONE_ICON[line.tone];
                  return (
                    <li key={line.text} data-tone={line.tone}>
                      <Icon size={14} aria-hidden="true" />
                      <span>{line.text}</span>
                    </li>
                  );
                })}
              </ul>
            )
          )}
          {waiting && (
            <div className="guided-step-thread" data-session-thread>
              <p className="guided-step-said">
                <MessageSquare size={14} aria-hidden="true" />
                <span>
                  <strong>{waiting.author}</strong>{sent ? ' wrote' : ' is waiting on your reply'}
                  <q className="guided-step-quote">{plainText(waiting.text)}</q>
                  {waiting.path && <code className="guided-step-where" data-session-where>{waiting.path}{waiting.line ? `:${waiting.line}` : ''}</code>}
                </span>
              </p>
              {sent && (
                <p className="guided-step-said" data-sent role="status">
                  <CircleCheck size={14} aria-hidden="true" />
                  <span>
                    <strong>You replied</strong>
                    {receipt?.resolved ? ' and resolved the thread' : ''}
                    <q className="guided-step-quote">{sent}</q>
                  </span>
                </p>
              )}
              {replyHere && (
                <div className="guided-step-compose">
                  <textarea
                    key={waiting.threadId}
                    data-session-primary={!inline || undefined}
                    aria-label={`Reply to ${waiting.author}`}
                    placeholder={`Reply to ${waiting.author}…`}
                    rows={2}
                    value={replyText}
                    disabled={busy === 'reply'}
                    onChange={(event) => edit('reply', { text: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.repeat) return;
                      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault();
                        sendReply();
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        event.currentTarget.closest<HTMLElement>('[data-guided-session]')?.focus();
                      }
                    }}
                  />
                  <div className="guided-step-compose-actions">
                    <Button size="sm" disabled={!replyText.trim() || !!busy} onClick={sendReply}>
                      {busy === 'reply' ? 'Sending…' : 'Reply'}
                      <kbd>⌘↵</kbd>
                    </Button>
                    {waiting.canResolve && (
                      <label className="guided-step-check">
                        <input type="checkbox" checked={resolveToo} disabled={!!busy} onChange={(event) => edit('reply', { resolve: event.target.checked })} />
                        and resolve the thread
                      </label>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        {evidence && !gone && (
          <div className="guided-step-block" data-session-evidence>
            <h3 className="guided-step-heading">Stuck for over a week</h3>
            <ul className="guided-step-digest">
              {evidence.lines.map((text) => (
                <li key={text} data-tone="neutral">
                  <Clock3 size={14} aria-hidden="true" />
                  <span>{text}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!gone && <div className="guided-step-block" data-inline={(blockers.length === 1 && blockers[0].action.kind === 'review') || undefined}>
          <h3 className="guided-step-heading">{blockers.length ? 'Blocking the merge' : signals?.readiness ? 'Nothing blocks the merge' : 'Merge status'}</h3>
          {blockers.length > 0 ? (
            <ul className="guided-step-blockers">
              {blockers.map((blocker) => {
                const Icon = BLOCKER_ICON[blocker.action.kind];
                const owner = OWNER_LABEL[blocker.owner];
                const action = blockerAction(blocker);
                return (
                  <li key={blocker.cause} data-blocker={blocker.action.kind}>
                    <Icon size={14} aria-hidden="true" />
                    <span className="guided-step-cause">{blocker.cause}</span>
                    {owner && <span className="guided-step-owner">{owner}</span>}
                    {action && <span className="guided-step-fix">{action}</span>}
                  </li>
                );
              })}
            </ul>
          ) : (
            !signals?.readiness && <p className="guided-step-quiet">Not read yet. Gnosis reads it in the background.</p>
          )}
        </div>}
        {!moved && showsDepth(step.kind) && (
          <p className="guided-step-depth" data-depth={depth}>
            {depth === 'deep' ? <ScanSearch size={14} aria-hidden="true" /> : <TextSearch size={14} aria-hidden="true" />}
            <span>
              <strong>{depth === 'deep' ? 'Worth a deep review.' : 'A summary is enough.'}</strong> {suggested.reason}
            </span>
          </p>
        )}
        {!gone && props.stack.length > 1 && (
          <section className="guided-step-block triage-stack">
            <h3 className="guided-step-heading">{stackDependencyOrder(step.row.item.subject).linear ? 'Merge order' : 'Stack'}<span>{props.stack.length} PRs</span></h3>
            <ol>
              {props.stack.map((member) => (
                <li key={member.url}>
                  <button type="button" aria-current={member.url === step.member.url || undefined}
                    title={`Open #${member.number} · ${member.title}`}
                    data-pr-link={member.url} onClick={() => member.url === step.member.url ? full('summary') : props.onOpenMember(member.url)}>
                    <GitPullRequest size={14} aria-hidden="true" />
                    <span>#{member.number}</span>
                    <span>{member.title}</span>
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ol>
          </section>
        )}
        {!gone && props.previews.length > 0 && (
          <TriageChanges key={`${step.member.url}@${step.member.baseSha}..${step.member.headSha}`}
            files={props.previews} member={step.member} onOpen={(path) => full('review', path)} />
        )}
        {approving && !moved && (
          <div className="guided-step-block guided-step-approve" data-session-approve>
            <label className="guided-step-heading" htmlFor={`approve-${step.id}`}>{approving === 'changes' ? `Request changes on #${step.member.number}` : `Approve #${step.member.number}`}</label>
            {unread && approving === 'approve' && <p className="guided-step-quiet" data-session-unread>You haven’t opened this PR yet. Approve only if you’ve read it elsewhere.</p>}
            <textarea
              key={approving}
              id={`approve-${step.id}`}
              data-session-primary
              placeholder={approving === 'changes' ? 'What should change? (required)' : 'Add a comment (optional)'}
              aria-required={approving === 'changes' || undefined}
              rows={2}
              value={note}
              disabled={!!busy}
              autoFocus
              onChange={(event) => edit(approving, { text: event.target.value })}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.repeat) return;
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  sendForm();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  closeForm();
                }
              }}
            />
            <div className="guided-step-compose-actions">
              {approving === 'changes' ? (
                <Button size="sm" disabled={!!busy || !note.trim()} onClick={sendChanges} data-session-send-changes>
                  <MessageSquareDiff size={14} aria-hidden="true" />
                  {busy === 'changes' ? 'Sending…' : 'Request changes'}
                  <kbd>⌘↵</kbd>
                </Button>
              ) : (
                <Button size="sm" disabled={!!busy} onClick={sendApproval}>
                  <Check size={14} aria-hidden="true" />
                  {busy === 'approve' ? 'Approving…' : 'Approve'}
                  <kbd>⌘↵</kbd>
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={closeForm}>Cancel</Button>
            </div>
          </div>
        )}
      </div>
      <div className="guided-step-actions">
        {error && (
          <p className="guided-step-status" data-tone="danger" role="alert">
            <CircleAlert size={14} aria-hidden="true" />
            {error}
          </p>
        )}
        {result && busy === undefined && !sent && (
          <p className="guided-step-done" role="status">
            <CircleCheck size={14} aria-hidden="true" />
            {result}
          </p>
        )}
        <div className="guided-step-buttons">
          {/* Move it: the primary, and at most one more way forward. */}
          {(primary || deepLeads || canApprove || (!moved && secondary)) && (
            <span className="guided-step-group" data-group="move" role="group" aria-label="Review actions">
              {primary ?? (deepLeads && openButton('review', true))}
              {canApprove && (
                <>
                  <span className="pr-action-split session-approve-split">
                    <Button size="sm" variant={approvePrimary ? 'default' : 'outline'}
                      data-session-approve-now data-session-primary={approvePrimary || undefined}
                      disabled={!!busy} onClick={confirmApproval ? () => setApproving('approve') : sendApproval}
                      title={unread ? `Approve #${step.member.number}… You haven’t opened it yet · A` : confirmApproval ? 'Review approval comment… · A' : `Approve #${step.member.number} now · A`}>
                      <Check size={14} aria-hidden="true" />
                      {busy === 'approve' ? 'Approving…' : confirmApproval ? 'Approve…' : 'Approve'}
                      <kbd>A</kbd>
                    </Button>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <Button size="icon-sm" variant={approvePrimary ? 'default' : 'outline'} className="pr-action-chevron" aria-label="Approve with a comment…" title="Approve with a comment…" disabled={!!busy}>
                          <ChevronDown size={14} aria-hidden="true" />
                        </Button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content className="pr-update-menu pr-method-menu" align="start" sideOffset={5}>
                          <DropdownMenu.Item onSelect={() => setApproving('approve')}>Approve with a comment…</DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  </span>
                  <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setApproving('changes')} title={`Request changes on #${step.member.number}, with a comment · X`} data-session-changes>
                    <MessageSquareDiff size={14} aria-hidden="true" />
                    Request changes…
                    <kbd>X</kbd>
                  </Button>
                </>
              )}
              {!moved && !canApprove && secondary}
            </span>
          )}
          {/* Read: the PR itself, at either depth. */}
          {!moved && (
            <span className="guided-step-group" data-group="read" role="group" aria-label="Read">
              {openButton('summary', suggestedOpen && depth === 'summary' && !approveFills)}
              {!deepLeads && openButton('review', false)}
            </span>
          )}
          {moved && (
            <span className="guided-step-group" data-group="read" role="group" aria-label="Read">
              {openButton('summary', false)}
              {openButton('review', false)}
            </span>
          )}
          {/* Put off: quieter, after a divider. */}
          {!moved && (
            <span className="guided-step-group" data-group="later" role="group" aria-label="Snooze, mute or skip">
              {snoozeStep && <SnoozeSplit number={step.member.number} own={own} onSnooze={snoozeStep} />}
              {muteStep && !own && (
                <Button size="sm" variant="ghost" onClick={muteStep} disabled={muting} title={`Mute #${step.member.number}: stop following it · M`} data-session-mute>
                  <VolumeX size={14} aria-hidden="true" />
                  {muting ? 'Muting…' : 'Mute'}
                  <kbd>M</kbd>
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={skip} title="Skip for now · S">
                <SkipForward size={14} aria-hidden="true" />
                Skip
                <kbd>S</kbd>
              </Button>
            </span>
          )}
          {outcome === 'opened' && !moved && <span className="guided-step-note" role="status">Opened. Its Triage bar brings you back here.</span>}
        </div>
      </div>
    </article>
  );
}

/**
 * Resolve conflicts straight from the step: the PR header's button (components/PrActions.tsx), opening the conflict
 * workspace in one press. When Gnosis prepared the merge in the background, it says so: "Review and push…".
 */
function ResolveConflicts({ member, onOpened }: { member: SessionStep['member']; onOpened: () => void }) {
  const line = useConflictHeader(member.url, member.headSha, true);
  return (
    <Button size="xs" variant="outline" title={line ? conflictHeaderLine(line) : `Resolve the conflicts of #${member.number}`}
      onClick={() => { onOpened(); openConflictWorkspace(member.url); }} data-session-conflicts>
      {line?.state === 'ready' && line.merged ? 'Review and push…' : 'Resolve conflicts…'}
    </Button>
  );
}

/** A snooze the session saves itself: until a time, or until new activity or checks. */
export type SnoozeChoice = { until?: number; on: SnoozeOn[] };
/** Z and the split button's main part: tomorrow morning, the picker's own default. */
function defaultSnooze(): SnoozeChoice {
  const tomorrow = snoozePresets(Date.now()).find((preset) => preset.id === 'tomorrow');
  return tomorrow ? { until: tomorrow.until, on: [] } : { on: ['activity'] };
}

/**
 * Snooze as a split button, as Merge is: the main part snoozes until tomorrow morning in one press, the chevron lists
 * the picker's other times. Custom… opens the picker for a date.
 */
function SnoozeSplit({ number, own, onSnooze }: { number: number; own: boolean; onSnooze: (choice?: SnoozeChoice | 'custom') => void }) {
  const [now, setNow] = useState(() => Date.now());
  const presets = snoozePresets(now);
  const tomorrow = presets.find((preset) => preset.id === 'tomorrow');
  return (
    <span className="pr-action-split session-snooze-split">
      <Button size="sm" variant="ghost" onClick={() => onSnooze()} data-session-snooze
        title={`Snooze #${number} ${tomorrow ? `until ${presetDetail(tomorrow.until, now)}` : 'until new activity'} · Z`}>
        <AlarmClock size={14} aria-hidden="true" />
        Snooze
        <kbd>Z</kbd>
      </Button>
      <DropdownMenu.Root onOpenChange={(open) => open && setNow(Date.now())}>
        <DropdownMenu.Trigger asChild>
          <Button size="icon-sm" variant="ghost" className="pr-action-chevron" aria-label="Snooze until…" title="Snooze until…">
            <ChevronDown size={14} aria-hidden="true" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="pr-update-menu pr-method-menu session-snooze-menu" align="end" sideOffset={5}>
            <DropdownMenu.Label className="pr-method-menu-label">Snooze #{number} until</DropdownMenu.Label>
            {presets.map((preset) => (
              <DropdownMenu.Item key={preset.id} onSelect={() => onSnooze({ until: preset.until, on: [] })}>
                <span>{preset.label}</span>
                <span className="session-snooze-when">{presetDetail(preset.until, now)}</span>
              </DropdownMenu.Item>
            ))}
            <DropdownMenu.Separator className="session-snooze-separator" />
            <DropdownMenu.Item onSelect={() => onSnooze({ on: ['activity'] })}>New activity</DropdownMenu.Item>
            {own && <DropdownMenu.Item onSelect={() => onSnooze({ on: ['checks'] })}>Checks finish</DropdownMenu.Item>}
            <DropdownMenu.Separator className="session-snooze-separator" />
            <DropdownMenu.Item onSelect={() => onSnooze('custom')}>Custom…</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </span>
  );
}

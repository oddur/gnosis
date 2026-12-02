import crypto from 'node:crypto';
import path from 'node:path';
import { settleInOrder } from '../lib/bounded';
import fs from 'node:fs/promises';
import {
  CONFLICT_FILE_LIMIT,
  SAVE_REFUSALS,
  STALE_DRAFT,
  UNDO_LATER,
  UNREADABLE_DRAFT,
  draftProblem,
  revisionConflicts,
  hasConflictMarkers,
  restoreWholeEdit,
  validateConflictRequest,
  wholeEditSnapshot,
  wholeFileFrom,
  type ConflictFile,
  type ConflictProposal,
  type ConflictSession,
  type ConflictRequest,
  type ConflictReply,
  type ConflictTypeCheck,
  type TypeErrorMark,
  type BaseMove,
} from '../lib/conflict-resolution';
import {
  BASE_KEEPS_MOVING,
  BASE_MOVE_ROUNDS,
  HEAD_MOVED,
  RETARGETED,
  blockProposals,
  blockResolutions,
  carryFile,
  heldProposals,
  conflictKeys,
  markersLeft,
  relabelMarkers,
  revisionChange,
  withProposals,
  withResult,
  withoutEarlierConflicts,
} from '../lib/conflict-carry';
import { conflictCount, parseConflicts } from '../lib/conflict-blocks';
import { holdsResolverLines } from '../lib/conflict-diff';
import {
  MODEL_SYSTEM_PROMPT,
  checkReplacement,
  conflictProbe,
  createLimiter,
  MODEL_CONFLICTS_PER_SESSION,
  hasSecretText,
  isSecretPath,
  modelTargets,
  modelContent,
  modelInput,
  modelProposal,
  parseModelReply,
  spliceModelProposal,
  validateModelRequest,
  type ConflictModelOutcome,
  type ConflictModelReply,
  type ConflictModelRequest,
} from '../lib/conflict-model';
import { withUnions } from '../lib/conflict-union';
import { mayHaveMove } from '../lib/conflict-moved';
import {
  acceptableConflicts,
  typeCheckKey,
  typeErrorOf,
  unchosenConflicts,
  waitingHint,
  namedChoices,
  startsOver,
  withTypeError,
  withoutUnchosen,
  type Verdict,
} from '../lib/conflict-verify';
import { offerSuggestion } from '../lib/conflict-offer';
import {
  FROM_FORK,
  TYPE_CHECK_DELAY,
  TYPE_CHECK_TIMEOUT,
  TypeCheckSkipped,
  TypeCheckUnchecked,
  removeLeftovers,
  typeCheckMerge,
  type RunScript,
} from './conflict-type-check';
import { inspectLocalClone } from '../lib/local-clone';
import { verdictKey } from '../lib/conflict-verdict-key';
import { hasUnion } from '../lib/conflict-flow';
import {
  carryStatsBlocks,
  countOpened,
  countPushed,
  markChoice,
  type ConflictChoice,
  type ConflictStatsEvent,
} from '../lib/conflict-stats';
import { withoutUnconfirmed } from './conflict-checks';
import { UNDO_CLOSED, UNDO_MOVED, UNDO_OFF, UNDO_RESTACKED, UNDO_UNAVAILABLE, undoTarget, type PushedUpdate } from '../lib/conflict-undo';
import type { SyntaxDefinition, SyntaxLanguage } from '../lib/syntax-scope';
import type { StateStorage } from './app-data-store';
import type { PrActionState } from '../lib/pr-actions';
import { hasMergeConflicts } from '../lib/merge-conflicts';
import { runConflictProcess } from './conflict-process';
import { createConflictMemory } from './conflict-rerere';
import {
  cascadeOutcomes,
  carryList,
  prepareRestack,
  publishRestack,
  removeRestackWorktree,
  restackWorktreePath,
} from './conflict-restack';
import type { CascadePreview } from '../lib/conflict-cascade';
import {
  SHARED_LAYOUT_FILE,
  STORES_DIRECTORY,
  conflictStoreDirectory,
  conflictStoreRefPrefix,
  conflictStoreRemote,
  createStoreLocks,
  localCloneObjectDirectory,
  readSharedLayout,
  type SharedLayout,
} from './conflict-object-store';

/** A save waits this long for another request on the PR to finish. */
const SAVE_WAIT = 30_000;
const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
/** Requests that change a file's draft: its checks and the type check run again (#445 item 24, #503). */
const changesDraft = (
  request: ConflictRequest
): request is Extract<ConflictRequest, { kind: 'resolve' | 'save' | 'model' | 'edit-file' | 'undo-edit-file' }> =>
  ['resolve', 'save', 'model', 'edit-file', 'undo-edit-file'].includes(request.kind);
/**
 * A file's saved draft, named (`ConflictFile.revision`): its conflicts, then its draft, review flag, proposals, choices
 * and edits, and the state before a whole-file edit (#503).
 * Exact, so a save from another view's draft of the file is never taken for this one.
 */
const fileRevision = (f: ConflictFile) =>
  `${hash(`${f.path}\0${f.original}`).slice(0, 16)}.${hash(
    JSON.stringify([
      f.path,
      f.original,
      f.result,
      f.resolved,
      f.proposals ?? null,
      f.picks ?? null,
      f.edits ?? null,
      f.wholeEdit ?? null,
    ])
  ).slice(0, 32)}`;
const oid = (value: string) => /^[a-f0-9]{40,64}$/.test(value);
const repoName = (value: string) => /^[\w.-]+\/[\w.-]+$/.test(value);
/** Why background work stopped: a request of yours came for the same PR. */
export const BACKGROUND_YIELDED = 'Background preparation stopped for your request.';
/** Thrown when you can't push to the PR branch, before anything is prepared. */
export const NO_PERMISSION = 'You need permission to update this open PR branch.';
/** Background drafts kept, newest first, and the age after which one leaves (src/conflict-precompute.ts). */
const BACKGROUND_DRAFTS = 8;
/**
 * The reopen pass's total time (#450): structural merge for files of a draft that never had it. The saved draft shows
 * once it is over; what it doesn't reach waits for the next reopen, and Suggest tries any file at once.
 */
const REOPEN_STRUCTURAL_BUDGET = 2000;
/** Less time than this left in the reopen pass: a file doesn't start. */
const REOPEN_MIN_START = 250;
/** A file the reopen pass starts within this long of its start had the pass's whole time. */
const REOPEN_START_SLACK = 100;
const BACKGROUND_AGE = 7 * 24 * 60 * 60 * 1000;
interface Context {
  account: string;
  token: string;
}
interface Deps {
  /** `names` lists saved states, so startup cleanup can tell which cache directories a saved session needs. */
  storage: Pick<StateStorage, 'read' | 'write' | 'flush'> & { names?: () => string[] };
  directory: () => string;
  context: () => Context;
  read: (url: string) => Promise<PrActionState>;
  /** `read` for many PRs at once, one promise per URL in order. */
  readMany?: (urls: string[]) => Promise<PrActionState>[];
  mergiraf: () => string;
  /**
   * Milliseconds for structural merge while preparing, for one retry, and for all retries together: 5000, 10000 and
   * 30000. Tests change them.
   */
  structuralTimeouts?: [number, number, number];
  /** The reopen pass's total time (#450); REOPEN_STRUCTURAL_BUDGET by default. */
  reopenStructuralBudget?: number;
  /**
   * Structural merge's clock and runner: `Date.now` and the Mergiraf binary by default. `run` merges one file within
   * `budget` milliseconds and returns what Mergiraf printed. Tests pass a fake clock and runner, so budgets and
   * timeouts never depend on how fast the machine is.
   */
  structuralMerge?: {
    now?: () => number;
    run?: (file: ConflictFile, budget: number, signal: AbortSignal) => Promise<string>;
  };
  suggest: (
    context: { session: ConflictSession; file: ConflictFile; instructions: string },
    signal: AbortSignal
  ) => Promise<{ contents?: string; explanation: string }>;
  /** The merge base GitHub reports for `base...head` in `repo`. Without it, conflicts use the full-history path. */
  mergeBase?: (repo: string, base: string, head: string) => Promise<string | undefined>;
  /** The checkout linked to a repository in Settings, if any. Its objects are read, never written. */
  localClone?: (repo: string) => string | undefined;
  /** Tests use local bare remotes. Production only constructs github.com URLs. */
  remote?: (repo: string) => string;
  dependents?: (url: string) => string[];
  /**
   * Checks one file's proposals (src/conflict-checks.ts). The verdict is saved with the file, so its buckets are known
   * before any dialog opens. Without it, the renderer checks them. Undefined: the check could not run, so nothing is
   * saved and the next open checks again.
   */
  verify?: (file: ConflictFile, disabled: SyntaxLanguage[], signal?: AbortSignal) => Promise<Verdict | undefined>;
  /**
   * The 'moved' proposal for a file whose conflicts structural merge left open (lib/conflict-moved.ts), found in the
   * checks' worker. Undefined: nothing safe to propose, or the worker could not run it.
   */
  moved?: (
    file: ConflictFile,
    disabled: SyntaxLanguage[],
    signal?: AbortSignal
  ) => Promise<ConflictProposal | undefined>;
  /** The languages that are off in Settings › Code intelligence: a saved verdict counts only for the same ones. */
  disabledLanguages?: () => SyntaxLanguage[];
  /**
   * The selected model, asked about one conflict at a time (#445 items 6 and 7). Without it, nothing is asked. `paused`
   * is the provider's pause notice, such as "Claude is paused until 14:00.", while model work must wait; `pauseFrom`
   * records the pause a failure shows, and returns its notice.
   */
  model?: {
    label: () => string;
    paused: () => { notice: string; until: number } | undefined;
    generate: (request: { systemPrompt: string; content: string }, signal: AbortSignal) => Promise<string>;
    pauseFrom: (error: unknown) => { notice: string; until: number } | undefined;
    /** Milliseconds one request may take: 180000. Tests change it. */
    timeoutMs?: number;
    /** Requests at once (MODEL_CONCURRENCY). Tests change it. */
    concurrency?: number;
  };
  /** Tree-sitter definitions of a text, for the conflict's enclosing definition. Undefined: none known. */
  definitions?: (path: string, text: string, disabled: SyntaxLanguage[]) => Promise<SyntaxDefinition[] | undefined>;
  /** Background drafts kept (BACKGROUND_DRAFTS). Tests change it. */
  backgroundDrafts?: number;
  /** Settings › Diagnostics › Conflict resolution stats (src/conflict-stats-store.ts). Counts only; it never throws. */
  stats?: {
    record(events: readonly ConflictStatsEvent[]): void;
    /** The stats' epoch (lib/conflict-stats.ts `ConflictStats.epoch`). Throws while saved data is loading. */
    epoch?(): number;
  };
  /**
   * Repository settings' "Allow undoing a conflict update with a force push", for the PR's repository. Without it, or
   * false, Undo this update is refused (#445 item 25).
   */
  allowUndo?: (repo: string) => boolean;
  /**
   * The linked clone of a repository whose type check is on in Settings › Local clones (#445 item 24). Undefined: the
   * check is off, the default, and never runs.
   */
  typeCheckClone?: (repo: string) => string | undefined;
  /** Whether the clone still has a GitHub remote for the repository (lib/local-clone.ts `inspectLocalClone`). */
  cloneMatches?: (clone: string, repo: string) => Promise<boolean>;
  /** Runs the clone's compiler: an Electron utility process in the app, Node in tests. */
  runScript?: RunScript;
  /** Milliseconds for the type check (TYPE_CHECK_TIMEOUT). Tests change it. */
  typeCheckTimeout?: number;
  /** Milliseconds after the last change to a draft before it is type checked again. Tests change it. */
  typeCheckDelay?: number;
  /** Runs `callback` after `ms` and returns a function that cancels it. Tests pass one they step by hand. */
  typeCheckTimer?: (callback: () => void, ms: number) => () => void;
  /** Milliseconds a save waits for another request on the PR before it fails as busy (SAVE_WAIT). Tests change it. */
  saveWait?: number;
  /** A PR's type check status changed (`typeCheck`). */
  typeCheckChanged?: (id: string) => void;
}
/** Node runs the compiler: the test runner's own binary. The app passes an Electron utility process instead. */
const nodeScript: RunScript = async (script, args, options) => {
  const result = await runConflictProcess(process.execPath, [script, ...args], options);
  return { code: result.code, stdout: result.stdout.toString('utf8'), stderr: result.stderr };
};
async function cloneHasRemote(clone: string, repo: string) {
  const real = (directory: string) => fs.realpath(directory).catch(() => directory);
  const entries = await inspectLocalClone(clone).catch(() => []);
  const root = await real(clone);
  for (const entry of entries)
    if (entry.repo.toLowerCase() === repo.toLowerCase() && (await real(entry.path)) === root) return true;
  return false;
}
/** A single scope hash leaves room for Git's internal worktree paths on Windows. */
export async function conflictSessionDirectory(root: string, account: string, id: string): Promise<string> {
  const legacy = path.join(root, hash(account), id);
  try {
    await fs.access(legacy);
    return legacy;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return path.join(root, 'sessions', hash(JSON.stringify([account, id])));
}

export function createConflictResolutionService(deps: Deps) {
  const memory = createConflictMemory(() => path.join(deps.directory(), 'resolution-memory'));
  const memoryScope = (session: Pick<ConflictSession, 'account' | 'headRepo'>) =>
    `${session.account.toLowerCase()}:${session.headRepo.toLowerCase()}`;
  const busy = new Set<string>();
  /** Waiting for a PR's lock to be free (`freed`): told when its holder lets go (`release`). */
  const waiters = new Map<string, (() => void)[]>();
  /**
   * Requests of yours on their way to the PR's lock, by draft key: they stop background work first (`yieldToYou`).
   * Meanwhile the lock is not free for background work that waits (`freed`), so it never takes the lock ahead of you.
   */
  const yours = new Map<string, number>();
  function wakeWaiters(key: string) {
    const waiting = waiters.get(key) ?? [];
    waiters.delete(key);
    for (const wake of waiting) wake();
  }
  function release(key: string) {
    busy.delete(key);
    // Type check demotions that came, or were cleared, after the holder's last write are saved now (#445 item 24).
    const queued = pendingTypeErrors.get(key);
    if (queued) saveTypeErrors(key, queued);
    // Choices made while the holder had the draft are counted now, with their flags, after its last write.
    if (pendingChoices.has(key)) saveChoices(key);
    wakeWaiters(key);
  }
  /** Your request has the lock, or gave up on it: background work that waits may go once nobody holds it. */
  function yourTurnEnded(key: string) {
    const left = (yours.get(key) ?? 1) - 1;
    if (left > 0) yours.set(key, left);
    else yours.delete(key);
    if (!left && !busy.has(key)) wakeWaiters(key);
  }
  /**
   * Resolves once nobody holds the PR's lock and, for background work (`background`), no request of yours waits for
   * it. A request of yours waits only for the holder. `signal` stops the wait.
   */
  async function freed(key: string, signal: AbortSignal, background = true) {
    while (busy.has(key) || (background && yours.has(key))) {
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          signal.removeEventListener('abort', stop);
          resolve();
        };
        // A stopped wait leaves the list at once: aborted waits never pile up.
        const stop = () => {
          const left = (waiters.get(key) ?? []).filter((waiting) => waiting !== wake);
          if (left.length) waiters.set(key, left);
          else waiters.delete(key);
          reject(signal.reason instanceof Error ? signal.reason : new Error('Stopped.'));
        };
        signal.addEventListener('abort', stop, { once: true });
        waiters.set(key, [...(waiters.get(key) ?? []), wake]);
      });
    }
  }
  /** Background work that holds a PR's lock (a run or a drop). A request of yours stops it and waits: it never fails on it. */
  const backgroundWork = new Map<string, { controller: AbortController; done: Promise<unknown> }>();
  /** Takes the PR's lock for background work, which yields to you (`yieldToYou`). `signal` still stops it too. */
  function asBackground<T>(key: string, signal: AbortSignal | undefined, task: (signal: AbortSignal) => Promise<T>) {
    const controller = new AbortController();
    const forward = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', forward, { once: true });
    busy.add(key);
    const done = (async () => {
      try {
        return await task(controller.signal);
      } catch (error) {
        // Stopped for a request of yours: say so, whatever the step that stopped reported.
        const reason: unknown = controller.signal.reason;
        throw reason instanceof Error && reason.message === BACKGROUND_YIELDED ? reason : error;
      } finally {
        release(key);
        backgroundWork.delete(key);
        signal?.removeEventListener('abort', forward);
      }
    })();
    backgroundWork.set(key, { controller, done });
    return done;
  }
  /** Stops background work on the PR and waits for it to let go of the lock. */
  async function yieldToYou(key: string) {
    for (let work = backgroundWork.get(key); work; work = backgroundWork.get(key)) {
      work.controller.abort(new Error(BACKGROUND_YIELDED));
      await work.done.catch(() => {});
    }
  }
  const withStore = createStoreLocks();
  /** A count never stops the action it counts: a failure is logged and counts nothing. */
  function uncounted<T>(count: () => T): T | undefined {
    try {
      return count();
    } catch (error) {
      console.warn('[conflicts] Could not count:', error instanceof Error ? error.message : String(error));
      return undefined;
    }
  }
  const storageKey = (account: string, id: string) => `conflict-draft:${account}:${id}`;
  /**
   * Your reviewed paused restack files, for carrying your choices (src/conflict-restack.ts). Kept beside the draft, not
   * in it: it stays in the main process, and survives a preparation that fails.
   */
  const carryKey = (account: string, id: string) => `conflict-restack-carry:${account}:${id}`;
  /** Saved as `{ files }`: a saved state is an object. A bare array is a carry saved before that. */
  const readCarry = (account: string, id: string): ConflictFile[] => {
    const saved = deps.storage.read(carryKey(account, id)) as { files?: ConflictFile[] } | ConflictFile[] | null | undefined;
    return (Array.isArray(saved) ? saved : saved?.files) ?? [];
  };
  const writeCarry = (account: string, id: string, files: ConflictFile[]) => {
    if (files.length || readCarry(account, id).length)
      deps.storage.write(carryKey(account, id), files.length ? { files } : null);
  };
  const directory = (account: string, id: string) => conflictSessionDirectory(deps.directory(), account, id);
  /** Model requests by conflict (`modelKey`), and the checked replies waiting for the workspace to use them. */
  const modelRequests = new Map<string, AbortController>();
  const modelResults = new Map<
    string,
    { fingerprint: string; reply: Extract<ConflictModelReply, { status: 'resolved' }>; text: string; by: string }
  >();
  const modelKey = (account: string, request: ConflictModelRequest) =>
    JSON.stringify([account, request.id, request.path, request.index]);
  let limiter: ReturnType<typeof createLimiter> | undefined;
  const modelQueue = (cap?: number) => (limiter ??= createLimiter(cap));
  /**
   * What each prepared draft was told, by conflict: each conflict is asked about once per draft (its PR head and base),
   * at most MODEL_CONFLICTS_PER_SESSION of them, so reopening the view never asks again. Only an answer counts: a
   * proposal or a question. A cancelled, paused or failed request (a timeout, a network error) can be asked again.
   */
  const modelAsked = new Map<string, Map<string, ConflictModelOutcome>>();
  /** Conflicts with a request running or waiting, per draft: they count toward the cap too. */
  const modelPending = new Map<string, Set<string>>();
  const draftKey = (account: string, session: ConflictSession) =>
    JSON.stringify([account, session.id, session.headSha, session.baseSha]);
  /** Tree-sitter definitions per file text, for every conflict of a file in one batch. */
  const definitionCache = new Map<string, Promise<SyntaxDefinition[] | undefined>>();
  const definitionsFor = (file: string, text: string) => {
    const key = `${file}\u0000${hash(text)}`;
    let found = definitionCache.get(key);
    if (!found) {
      found = (deps.definitions?.(file, text, deps.disabledLanguages?.() ?? []) ?? Promise.resolve(undefined)).catch(
        () => undefined
      );
      if (definitionCache.size >= 32) definitionCache.delete(definitionCache.keys().next().value as string);
      definitionCache.set(key, found);
    }
    return found;
  };
  const SECRET_FILE = 'This file may hold secrets, so Gnosis doesn’t send it to a model.';
  /**
   * Why a conflict may not go to a model, or have a model proposal put in, in the saved draft; undefined when it may.
   * The renderer's own checks are not relied on.
   */
  const modelRefusal = (session: ConflictSession, file: ConflictFile | undefined, index: number) => {
    if (!file || file.unsupported) return 'This file can’t be resolved here.';
    if (isSecretPath(file.path) || hasSecretText(file.path)) return SECRET_FILE;
    if (session.status !== 'editing' || session.stale) return 'This draft is closed.';
    if (file.wholeFile) return 'This file has a whole-file proposal. Use it or decide the conflicts yourself.';
    const probe = conflictProbe(file.original, index);
    if (!probe) return 'This conflict changed.';
    if (!modelTargets(file).includes(index))
      return file.proposals?.[index] ? 'This conflict already has a proposal to check.' : 'You already decided this conflict.';
    if ([probe.block.ours, probe.block.theirs, probe.block.base ?? ''].some(hasSecretText))
      return 'This conflict looks like it holds a key or a token, so Gnosis doesn’t send it to a model.';
    return undefined;
  };
  /**
   * The saved verdict, only when it was made for this draft (its key); else nothing counts as Merged. The type check's
   * demotion saved on the file counts too: a Merged proposal it demoted waits for a choice.
   */
  const savedVerdict = (file: ConflictFile, contents: string) => {
    const key = verdictKey({ ...file, result: contents }, deps.disabledLanguages?.() ?? []);
    return withTypeError(file.verdict?.key === key ? file.verdict.verdict : undefined, typeErrorOf(file, undefined));
  };
  /** A file marked reviewed has an explicit choice for every conflict in Check (fail closed): none is accepted by default. */
  const unchosenOf = (
    file: ConflictFile,
    request: { contents: string; picks?: ConflictFile['picks']; edits?: ConflictFile['edits'] }
  ) =>
    unchosenConflicts(
      file,
      request.contents,
      savedVerdict(file, request.contents),
      request.picks ?? file.picks,
      request.edits ?? file.edits
    );
  /**
   * Undo of a whole-file edit (#533): a model proposal that waits for a conflict the restored draft has decided (your
   * Keep or edit from before the edit) is kept on the conflict's card, never put in the draft, so Undo doesn't drop it.
   * A conflict still open takes it as always (`model`). Only where the restored draft splits into its conflicts: there a
   * proposal beside your choice changes nothing you decided.
   */
  const keepModelOffers = (account: string, session: ConflictSession, file: ConflictFile) => {
    if (file.wholeFile || isSecretPath(file.path) || hasSecretText(file.path)) return;
    const segments = parseConflicts(file.original);
    if (!blockResolutions(segments, file.result)) return;
    const open = new Set(modelTargets(file));
    const proposals = segments.flatMap((s) => (s.kind === 'conflict' ? [file.proposals?.[s.index] ?? null] : []));
    let kept = false;
    for (const s of segments) {
      if (s.kind !== 'conflict' || open.has(s.index) || proposals[s.index]) continue;
      const target = modelKey(account, { id: session.id, path: file.path, index: s.index });
      const waiting = modelResults.get(target);
      if (!waiting || waiting.fingerprint !== hash(s.block.raw)) continue;
      modelResults.delete(target);
      proposals[s.index] = modelProposal(waiting.reply, waiting.text, waiting.by);
      kept = true;
    }
    if (kept) file.proposals = proposals;
  };
  const assertChosen = (
    file: ConflictFile,
    request: { contents: string; picks?: ConflictFile['picks']; edits?: ConflictFile['edits'] }
  ) => {
    const waiting = unchosenOf(file, request);
    if (waiting.length) throw new Error(waitingHint(file, request.contents, waiting.length));
  };
  /**
   * Undo and re-choice made while a request held the draft (`countChoice`). Each is counted and flagged on the draft
   * only once the lock is free (`release`), after the holder's last write, so a flag is never lost to a write that
   * didn't have it, and a choice that never got its flag never counted.
   */
  const pendingChoices = new Map<string, Omit<ConflictChoice, 'id'>[]>();
  const statsEpoch = () => deps.stats?.epoch?.() ?? 0;
  /** Counts the choices and saves their flags on the draft, while nobody holds its lock. Never throws. */
  /** `extra`: a choice made while nobody holds the lock, counted with any still waiting. */
  function saveChoices(key: string, extra: readonly Omit<ConflictChoice, 'id'>[] = []) {
    const choices = [...(pendingChoices.get(key) ?? []), ...extra];
    pendingChoices.delete(key);
    uncounted(() => {
      const ctx = deps.context();
      const saved = ctx.account && key.startsWith(storageKey(ctx.account, ''))
        ? (deps.storage.read(key) as ConflictSession | undefined)
        : undefined;
      if (!saved) return;
      const epoch = statsEpoch();
      const events = choices.flatMap((choice) => markChoice(saved, choice, epoch) ?? []);
      if (!events.length) return;
      write(key, saved);
      deps.stats?.record(events);
    });
  }
  function withTypeErrors(key: string, session: ConflictSession) {
    const typed = pendingTypeErrors.get(key);
    if (typed) applyTypeErrors(session, typed);
    pendingTypeErrors.delete(key);
    return session;
  }
  /** Drafts whose problem was logged: the header reads them often, and once is enough. */
  const unreadableLogged = new Set<string>();
  /**
   * The saved draft, or its `problem` when this build can't use it (`draftProblem`): then nothing of it is read, so it
   * never shows as reviewed or pushed. The field that failed is logged once, with no file content.
   */
  function readDraft(account: string, id: string): { saved?: ConflictSession; problem?: string } {
    const key = storageKey(account, id);
    const stored = deps.storage.read(key);
    if (stored === undefined || stored === null) return {};
    const problem = draftProblem(stored, account, id);
    if (!problem) return { saved: stored as ConflictSession };
    if (!unreadableLogged.has(key)) {
      unreadableLogged.add(key);
      const published = (stored as { status?: unknown }).status === 'published';
      console.warn(
        `[conflicts] A saved draft couldn’t be read: its ${problem} is missing or invalid.${
          published ? ' Start over drops its undo point and its list of dependent PRs to restack.' : ''
        }`
      );
    }
    return { problem };
  }
  /** `pushed` per draft and head: a draft can be megabytes, so it is read once per change (#445 item 25). */
  const pushedCache = new Map<string, { headSha: string; value: PushedUpdate | undefined }>();
  /** Every draft write goes through here, so `pushed` never answers from an older draft. */
  function write(key: string, value: unknown) {
    pushedCache.delete(key);
    deps.storage.write(key, value);
  }
  /** A file's new type errors from a finished type check (lib/conflict-resolution.ts `TypeErrorMark`). */
  type TypedFile = TypeErrorMark & { path: string };
  /**
   * A finished run's demotions, with the fingerprint of the whole draft it checked (`typeCheckFingerprint`). Without a
   * fingerprint (the check turned off), every file's demotion goes.
   */
  interface TypedResult {
    files: readonly TypedFile[];
    fingerprint?: string;
  }
  /**
   * A type check's demotions that came while a request held the draft: saved with its next write, as choices are. Each
   * entry is a whole run's list, so it replaces the one before; an empty list clears them (a pass, or the check off).
   */
  const pendingTypeErrors = new Map<string, TypedResult>();
  /**
   * The type check's demotions as an overlay on the files (`typeError`): the files with new errors get theirs, every
   * other file loses its own. The checks' saved verdict is never changed; the view applies the overlay while the check
   * is on. Only for the whole draft the run checked: when any file changed since, the result is dropped, and the
   * demotions saved on the files stand.
   */
  function applyTypeErrors(session: ConflictSession, { files, fingerprint }: TypedResult) {
    let changed = false;
    if (session.status !== 'editing') return changed;
    if (fingerprint !== undefined && fingerprint !== typeCheckFingerprint(session)) return changed;
    for (const file of session.files) {
      const typed = files.find((x) => x.path === file.path && x.key === typeCheckKey(file));
      const mark: TypeErrorMark | undefined = typed && { key: typed.key, note: typed.note };
      if (mark && JSON.stringify(file.typeError) !== JSON.stringify(mark)) {
        file.typeError = mark;
        // A demotion that lands after Mark reviewed reopens the file: its demoted conflicts wait for a choice again.
        if (file.resolved && unchosenOf(file, { contents: file.result }).length) file.resolved = false;
        changed = true;
      } else if (!typed && file.typeError) {
        delete file.typeError;
        changed = true;
      }
    }
    return changed;
  }
  /** Saves a run's demotions on the draft now, or with the next write while a request holds it. */
  function saveTypeErrors(key: string, result: TypedResult, match?: (saved: ConflictSession) => boolean) {
    if (busy.has(key)) {
      pendingTypeErrors.set(key, result);
      return;
    }
    pendingTypeErrors.delete(key);
    const saved = deps.storage.read(key) as ConflictSession | undefined;
    if (saved && (!match || match(saved)) && applyTypeErrors(saved, result)) {
      // A demotion can reopen a reviewed file: its revision moves, so a save from before it is refused.
      write(key, stamped(saved));
      // Nothing waits for it; a save that fails is logged, and stays queued for the next one.
      deps.storage.flush().catch((error: unknown) => console.warn('[conflicts] Could not save type check results.', error));
    }
  }
  /** Each PR's type check (#445 item 24), by draft key: its status, and what it checked. Kept while the app runs. */
  interface TypeCheckRun {
    status: ConflictTypeCheck;
    fingerprint: string;
    controller: AbortController;
    /** The repository and the clone it runs with: a result counts only while Settings still links that clone. */
    repo: string;
    clone: string;
    done: Promise<void>;
  }
  const typeChecks = new Map<string, TypeCheckRun>();
  /** A changed draft's type check, waiting for the changes to stop (`typeCheckDelay`), by draft key. */
  const typeCheckLater = new Map<string, () => void>();
  const typeCheckTimer =
    deps.typeCheckTimer ??
    ((callback: () => void, ms: number) => {
      const timer = setTimeout(callback, ms);
      timer.unref();
      return () => clearTimeout(timer);
    });
  /**
   * The draft changed (#445 item 24): a run in flight for an earlier draft stops at once, and the status reads waiting.
   * The draft is checked again once the changes stop (`typeCheckDelay`), so autosave doesn't start a run each time.
   * Meanwhile the demotions saved on its files stay. A check you stopped stays stopped until the next open.
   */
  function draftChanged(ctx: Context, session: ConflictSession) {
    const key = storageKey(ctx.account, session.id);
    const run = typeChecks.get(key);
    const fingerprint = typeCheckFingerprint(session);
    if (run?.status.state === 'cancelled' || run?.fingerprint === fingerprint) return;
    run?.controller.abort();
    const clone = deps.typeCheckClone?.(session.baseRepo);
    if (clone)
      typeChecks.set(key, {
        status: { state: 'waiting' },
        fingerprint,
        controller: new AbortController(),
        repo: session.baseRepo,
        clone,
        done: Promise.resolve(),
      });
    else typeChecks.delete(key);
    if (run || clone) deps.typeCheckChanged?.(session.id);
    typeCheckLater.get(key)?.();
    const cancel = typeCheckTimer(() => {
      typeCheckLater.delete(key);
      if (deps.context().account !== ctx.account) return;
      const saved = deps.storage.read(key) as ConflictSession | undefined;
      if (saved?.id !== session.id || typeChecks.get(key)?.status.state === 'cancelled') return;
      startTypeCheck(ctx, saved);
    }, deps.typeCheckDelay ?? TYPE_CHECK_DELAY);
    typeCheckLater.set(key, cancel);
  }
  const typeCheckFingerprint = (session: ConflictSession) =>
    hash(JSON.stringify([session.headSha, session.baseSha, session.tree, session.files.map((f) => [f.path, typeCheckKey(f)])]));
  /**
   * Stops a PR's type check and forgets it, before its folder goes (a new preparation, Discard). Waits a moment for it
   * to let go of its worktree; a result that comes later is dropped.
   */
  async function stopTypeCheck(key: string, id: string) {
    typeCheckLater.get(key)?.();
    typeCheckLater.delete(key);
    const run = typeChecks.get(key);
    if (!run) return;
    typeChecks.delete(key);
    run.controller.abort();
    deps.typeCheckChanged?.(id);
    await Promise.race([run.done, new Promise((resolve) => setTimeout(resolve, 5000).unref())]);
  }
  /**
   * Starts the type check of a prepared draft in the background, if the repository opted in: never for a fork, never
   * when the clone's remote is another repository. The same draft keeps a result it has; a skipped or stopped check
   * runs again, since its reason may be gone.
   */
  function startTypeCheck(ctx: Context, session: ConflictSession) {
    const key = storageKey(ctx.account, session.id);
    typeCheckLater.get(key)?.();
    typeCheckLater.delete(key);
    const clone =
      session.status === 'editing' && session.preparation === 'conflicts' && !session.stale
        ? deps.typeCheckClone?.(session.baseRepo)
        : undefined;
    const fingerprint = typeCheckFingerprint(session);
    const previous = typeChecks.get(key);
    if (
      previous &&
      previous.fingerprint === fingerprint &&
      previous.clone === clone &&
      ['running', 'passed', 'errors'].includes(previous.status.state)
    ) {
      // Start over made new files for the same proposals: they get the errors again with the next write.
      if (previous.status.state === 'errors' && previous.status.files.length)
        pendingTypeErrors.set(key, { files: previous.status.files, fingerprint });
      return;
    }
    previous?.controller.abort();
    if (!clone) {
      if (previous) {
        typeChecks.delete(key);
        deps.typeCheckChanged?.(session.id);
      }
      // The check is off: its demotions go with the next write.
      if (session.files.some((f) => f.typeError)) pendingTypeErrors.set(key, { files: [] });
      return;
    }
    // The draft as it was prepared: the reply that carries `session` goes on without waiting for the check.
    const snapshot = structuredClone(session);
    const controller = new AbortController();
    const entry: TypeCheckRun = {
      status: { state: 'running' },
      fingerprint,
      controller,
      repo: session.baseRepo,
      clone,
      done: Promise.resolve(),
    };
    typeChecks.set(key, entry);
    deps.typeCheckChanged?.(session.id);
    const finish = (status: ConflictTypeCheck) => {
      // A newer run, a stopped one, or a clone that is no longer linked with the check on: the result is dropped.
      if (typeChecks.get(key) !== entry) return;
      if (deps.typeCheckClone?.(entry.repo) !== entry.clone) {
        typeChecks.delete(key);
        deps.typeCheckChanged?.(session.id);
        return;
      }
      entry.status = status;
      // A finished run decides each file: its new errors demote it, and a file without any is clear again.
      // Only for the whole draft it checked (`fingerprint`).
      if (status.state === 'errors' || status.state === 'passed')
        saveTypeErrors(
          key,
          { files: status.state === 'errors' ? status.files : [], fingerprint: entry.fingerprint },
          (saved) => saved.id === session.id && saved.headSha === session.headSha
        );
      deps.typeCheckChanged?.(session.id);
    };
    entry.done = (async (): Promise<ConflictTypeCheck> => {
      if (session.headRepo.toLowerCase() !== session.baseRepo.toLowerCase())
        return { state: 'skipped', reason: FROM_FORK };
      if (!(await (deps.cloneMatches ?? cloneHasRemote)(clone, session.baseRepo)))
        return { state: 'skipped', reason: `your clone has no remote for ${session.baseRepo}` };
      controller.signal.throwIfAborted();
      const dir = await directory(ctx.account, session.id);
      return typeCheckMerge({
        session: snapshot,
        clone,
        directory: dir,
        git: (args, signal, cwd) => git(ctx, session.id, args, signal, undefined, [0], { cwd }),
        // Cleanup needs no network and no account: it runs even after the account changed.
        local: (args, signal) => runGit(dir, args, signal, { lazyFetch: false }),
        run: deps.runScript ?? nodeScript,
        signal: controller.signal,
        timeout: deps.typeCheckTimeout ?? TYPE_CHECK_TIMEOUT,
      });
    })().then(finish, (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (controller.signal.aborted) finish({ state: 'cancelled' });
      else if (error instanceof TypeCheckUnchecked) finish({ state: 'unchecked', reason: message });
      else if (error instanceof TypeCheckSkipped) finish({ state: 'skipped', reason: message });
      else finish({ state: 'skipped', reason: `couldn’t run: ${message.slice(0, 200)}` });
    });
  }
  /**
   * Why a save can't go on from the draft as it is now; undefined when it can. Another writer (an open in another view,
   * its checks, a save of another file) may have moved the draft on since the save's version: the save goes on while
   * the file it edits is the one it started from (`base`), and is refused when that file changed. Nothing is
   * overwritten.
   */
  function saveRefusal(
    request: Extract<ConflictRequest, { kind: 'save' | 'edit-file' | 'undo-edit-file' | 'accept-edit-file' }>,
    session: ConflictSession
  ) {
    if (session.status === 'published') return SAVE_REFUSALS.pushed;
    if (request.version > session.version) return STALE_DRAFT;
    const file = session.files.find((f) => f.path === request.path);
    if (!file) return SAVE_REFUSALS.left;
    const revision = fileRevision(file);
    if (revision === request.base) return undefined;
    return revisionConflicts(revision) === revisionConflicts(request.base)
      ? SAVE_REFUSALS.changed
      : SAVE_REFUSALS.conflicts;
  }
  /** Names each file's saved draft (`fileRevision`) before a write that may change one. */
  function stamped(session: ConflictSession) {
    for (const f of session.files) f.revision = fileRevision(f);
    return session;
  }
  async function persist(session: ConflictSession) {
    const key = storageKey(session.account, session.id);
    write(key, stamped(withTypeErrors(key, session)));
    await deps.storage.flush();
  }
  function sessionFor(ctx: Context, id: string): ConflictSession {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid conflict session.');
    const value = deps.storage.read(storageKey(ctx.account, id)) as ConflictSession | undefined;
    if (!value || value.account !== ctx.account || value.id !== id)
      throw new Error('Open this PR’s conflict workspace again.');
    return structuredClone(value);
  }
  function assertAccount(ctx: Context) {
    const current = deps.context();
    if (current.account !== ctx.account || current.token !== ctx.token)
      throw new Error('GitHub account changed. Reopen the conflict workspace.');
  }
  const remote = (repo: string) => {
    if (!repoName(repo)) throw new Error('Invalid GitHub repository.');
    return deps.remote?.(repo) ?? `https://github.com/${repo}.git`;
  };
  /** Git with an isolated configuration. `token` adds GitHub credentials for network commands. */
  async function runGit(
    cwd: string,
    args: string[],
    signal: AbortSignal,
    options: { token?: string; input?: string | Buffer; allowed?: number[]; lazyFetch?: boolean } = {}
  ) {
    // Isolate user/system Git config: no credential helper, hooks or custom merge driver can execute.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const env: NodeJS.ProcessEnv = {
      ...inherited,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      ...(options.lazyFetch === false ? { GIT_NO_LAZY_FETCH: '1' } : {}),
      ...(options.token
        ? {
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
            GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${options.token}`).toString('base64')}`,
          }
        : {}),
    };
    const result = await runConflictProcess(
      'git',
      [
        '--literal-pathspecs',
        '-c',
        'core.longpaths=true',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'credential.helper=',
        '-c',
        'protocol.ext.allow=never',
        '-c',
        `protocol.file.allow=${deps.remote ? 'always' : 'never'}`,
        ...args,
      ],
      { cwd, env, input: options.input, signal, timeout: 180_000 }
    );
    if (!(options.allowed ?? [0]).includes(result.code)) {
      let safe = result.stderr.replace(/AUTHORIZATION:[^\r\n]*/gi, '[redacted]');
      if (options.token) safe = safe.replaceAll(options.token, '[redacted]');
      throw new Error(`Git could not complete this operation. ${safe.slice(0, 1500)}`);
    }
    return result;
  }
  async function git(
    ctx: Context,
    id: string,
    args: string[],
    signal: AbortSignal,
    input?: string | Buffer,
    allowed = [0],
    options: { cwd?: string; lazyFetch?: boolean } = {}
  ) {
    assertAccount(ctx);
    return runGit(options.cwd ?? (await directory(ctx.account, id)), args, signal, {
      token: ctx.token,
      input,
      allowed,
      lazyFetch: options.lazyFetch,
    });
  }
  async function current(session: ConflictSession, ctx: Context) {
    const state = await deps.read(session.url);
    assertAccount(ctx);
    if (state.account !== ctx.account || state.state !== 'OPEN' || state.archived || !state.canUpdateBranch)
      throw new Error('You cannot update this PR branch with the connected account.');
    // New commits on the PR are someone else's work: block. New base commits alone are merged again at publish.
    const change = revisionChange(session, state);
    if (change === 'head-moved') throw new Error(HEAD_MOVED);
    if (change === 'retargeted') throw new Error(RETARGETED);
    return { state, change };
  }
  async function blob(ctx: Context, id: string, sha: string, signal: AbortSignal) {
    if (!oid(sha)) throw new Error('Invalid Git object.');
    const size = Number((await git(ctx, id, ['cat-file', '-s', sha], signal)).stdout.toString());
    if (size > CONFLICT_FILE_LIMIT)
      throw new Error('File exceeds the 1 MB conflict editor limit. Resolve it with a local merge tool.');
    const data = (await git(ctx, id, ['cat-file', 'blob', sha], signal)).stdout;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    if (text.includes('\0')) throw new Error('Binary files require a local merge tool.');
    return text;
  }
  interface MergeSpec {
    headRepo: string;
    baseRepo: string;
    headSha: string;
    baseSha: string;
    headBranch: string;
    baseBranch: string;
  }
  interface Prepared {
    merge: { code: number; stdout: Buffer };
    tree: string;
    parts: string[];
    /** Set when the cache is shallow: Git has the three commits, not the history between them. */
    mergeBase?: string;
  }
  /**
   * Git labels the common ancestor's conflict lines with the `--merge-base` argument. Without one it uses an
   * abbreviation whose length grows with the repository, so a shallow cache would label them differently.
   */
  const ancestorLabel = (sha: string) => sha.slice(0, 12);
  const exists = (file: string) =>
    fs.stat(file).then(
      () => true,
      () => false
    );
  const accountChanged = (error: unknown) =>
    error instanceof Error && error.message.startsWith('GitHub account changed');
  function parseMerge(merge: { code: number; stdout: Buffer }) {
    const parts = merge.stdout.toString('utf8').split('\0');
    const tree = (parts.shift() ?? '').trim();
    if (!oid(tree)) throw new Error('Resolve conflicts needs Git 2.40 or newer. Install a newer Git, then try again.');
    return { merge, tree, parts };
  }
  /** Starts a session from an empty directory. A legacy-path directory moves to the current layout. */
  async function resetSession(ctx: Context, id: string) {
    // A type check of the draft this preparation replaces stops first: its folder is about to go (#445 item 24).
    await stopTypeCheck(storageKey(ctx.account, id), id);
    const dir = await directory(ctx.account, id);
    await dropStoreRefs(ctx.account, id, dir);
    await fs.rm(dir, { recursive: true, force: true });
    const next = await directory(ctx.account, id);
    await fs.mkdir(next, { recursive: true, mode: 0o700 });
    return next;
  }
  async function dropStoreRefs(account: string, id: string, dir: string) {
    const layout = await readSharedLayout(dir);
    if (!layout) return;
    const store = path.resolve(deps.directory(), layout.store);
    if (!store.startsWith(path.join(deps.directory(), STORES_DIRECTORY) + path.sep) || !(await exists(store))) return;
    await withStore(store, async () => {
      const prefix = conflictStoreRefPrefix(account, id);
      const refs = (
        await runGit(store, ['for-each-ref', '--format=%(refname)', prefix], new AbortController().signal)
      ).stdout
        .toString('utf8')
        .split('\n')
        .filter(Boolean);
      if (refs.length)
        await runGit(store, ['update-ref', '--stdin'], new AbortController().signal, {
          input: refs.map((ref) => `delete ${ref}\n`).join(''),
        });
    });
  }
  /** Today's path: the whole history of both commits, without blobs. Used when the shallow path cannot run. */
  async function prepareFull(
    ctx: Context,
    id: string,
    spec: MergeSpec,
    signal: AbortSignal,
    report: (text: string) => void
  ): Promise<Prepared> {
    await resetSession(ctx, id);
    await git(ctx, id, ['init', '--bare', '.'], signal);
    report('Fetching the PR and base history into a private Git cache.');
    for (const [name, repo, sha] of [
      ['pr', spec.headRepo, spec.headSha],
      ['base', spec.baseRepo, spec.baseSha],
    ]) {
      await git(ctx, id, ['config', `remote.${name}.url`, remote(repo)], signal);
      await git(ctx, id, ['config', `remote.${name}.promisor`, 'true'], signal);
      await git(ctx, id, ['config', `remote.${name}.partialclonefilter`, 'blob:none'], signal);
      await git(ctx, id, ['fetch', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', name, sha], signal);
    }
    report('Finding conflicts. Your checkout is not modified.');
    // With one merge base, name it as the shallow path does, so both paths write identical conflict markers.
    const bases = (
      await git(ctx, id, ['merge-base', '--all', spec.headSha, spec.baseSha], signal, undefined, [0, 1])
    ).stdout
      .toString('utf8')
      .split('\n')
      .filter(oid);
    return parseMerge(
      await git(
        ctx,
        id,
        [
          '-c',
          'merge.conflictStyle=diff3',
          'merge-tree',
          '--write-tree',
          '--messages',
          '-z',
          ...(bases.length === 1 ? [`--merge-base=${ancestorLabel(bases[0])}`] : []),
          spec.headSha,
          spec.baseSha,
        ],
        signal,
        undefined,
        [0, 1]
      )
    );
  }
  /**
   * The fast path. GitHub names the merge base, so the cache needs three commits and their trees, not their history.
   * They come from a store shared by every PR in the repository, or from a linked local clone. The session repository
   * borrows those objects through alternates and lists the commits as shallow, so nothing walks past them.
   */
  async function prepareShallow(
    ctx: Context,
    id: string,
    spec: MergeSpec,
    signal: AbortSignal,
    report: (text: string) => void
  ): Promise<Prepared | undefined> {
    if (!deps.mergeBase) return;
    report('Finding the merge base on GitHub.');
    const mergeBase = await deps.mergeBase(spec.baseRepo, spec.baseSha, spec.headSha).catch((error: unknown) => {
      signal.throwIfAborted();
      console.warn('[conflicts] Could not read the merge base; fetching history instead.', error);
      return undefined;
    });
    signal.throwIfAborted();
    if (!mergeBase || !oid(mergeBase)) return;
    const dir = await resetSession(ctx, id);
    const store = conflictStoreDirectory(deps.directory(), ctx.account, spec.baseRepo);
    // Written first, so a failure part way still lets the reset drop this session's store refs.
    const layout: SharedLayout = { version: 1, store: path.relative(deps.directory(), store), mergeBase };
    await fs.writeFile(path.join(dir, SHARED_LAYOUT_FILE), JSON.stringify(layout), { mode: 0o600 });
    const clones = [
      ...new Set(
        (
          await Promise.all(
            [spec.baseRepo, spec.headRepo].map((repo) => localCloneObjectDirectory(deps.localClone?.(repo)))
          )
        ).filter((value): value is string => !!value)
      ),
    ];
    const wanted = [
      { repo: spec.headRepo, sha: spec.headSha, name: 'head' },
      { repo: spec.baseRepo, sha: spec.baseSha, name: 'base' },
      { repo: spec.baseRepo, sha: mergeBase, name: 'merge-base' },
    ];
    const commits = [...new Set(wanted.map((item) => item.sha))];
    await git(ctx, id, ['init', '--bare', '.'], signal);
    for (const [key, value] of [
      // Restack and rebase run `gc --auto`. A repack would need the borrowed objects and missing blobs.
      ['gc.auto', '0'],
      ['maintenance.auto', 'false'],
      // Store refs of other sessions are shallow there, so they must not count as complete history here.
      ['core.alternateRefsPrefixes', 'refs/gnosis-none/'],
    ])
      await git(ctx, id, ['config', key, value], signal);
    const alternates = path.join(dir, 'objects', 'info', 'alternates');
    // No promisor remote is configured yet, so a presence check cannot fetch a missing commit and its history.
    const present = async (sha: string) =>
      (await git(ctx, id, ['cat-file', '-e', `${sha}^{tree}`], signal, undefined, [0, 1, 128], { lazyFetch: false }))
        .code === 0;
    await withStore(store, async () => {
      await fs.mkdir(store, { recursive: true, mode: 0o700 });
      if (!(await exists(path.join(store, 'HEAD')))) {
        await git(ctx, id, ['init', '--bare', '.'], signal, undefined, [0], { cwd: store });
        for (const [key, value] of [
          ['gc.auto', '0'],
          ['maintenance.auto', 'false'],
          ['fetch.writeCommitGraph', 'false'],
        ])
          await git(ctx, id, ['config', key, value], signal, undefined, [0], { cwd: store });
      }
      await fs.writeFile(alternates, path.join(store, 'objects') + '\n', { mode: 0o600 });
      const stored = new Set<string>();
      for (const sha of commits) if (await present(sha)) stored.add(sha);
      if (clones.length) {
        await fs.writeFile(alternates, [path.join(store, 'objects'), ...clones].join('\n') + '\n', { mode: 0o600 });
        if (commits.some((sha) => !stored.has(sha))) report('Reading objects from your local clone.');
      }
      const missing: typeof wanted = [];
      for (const item of wanted)
        if (!missing.some((other) => other.sha === item.sha) && !stored.has(item.sha) && !(await present(item.sha)))
          missing.push(item);
      if (missing.length) {
        report(`Fetching ${missing.length} commit${missing.length === 1 ? '' : 's'} from GitHub.`);
        for (const repo of new Set(missing.map((item) => item.repo))) {
          const name = conflictStoreRemote(repo);
          for (const [key, value] of [
            [`remote.${name}.url`, remote(repo)],
            [`remote.${name}.promisor`, 'true'],
            [`remote.${name}.partialclonefilter`, 'blob:none'],
          ])
            await git(ctx, id, ['config', key, value], signal, undefined, [0], { cwd: store });
          await git(
            ctx,
            id,
            [
              'fetch',
              '--no-tags',
              '--no-write-fetch-head',
              '--recurse-submodules=no',
              '--depth=1',
              '--filter=blob:none',
              name,
              ...missing.filter((item) => item.repo === repo).map((item) => item.sha),
            ],
            signal,
            undefined,
            [0],
            { cwd: store }
          );
        }
        for (const item of missing) {
          if (!(await present(item.sha))) throw new Error(`GitHub did not send ${item.sha}.`);
          stored.add(item.sha);
        }
      }
      // Replace this session's refs, so the store keeps exactly the commits it borrows.
      const prefix = conflictStoreRefPrefix(ctx.account, id);
      const old = (
        await git(ctx, id, ['for-each-ref', '--format=%(refname)', prefix], signal, undefined, [0], { cwd: store })
      ).stdout
        .toString('utf8')
        .split('\n')
        .filter(Boolean);
      const kept = wanted.filter((item) => stored.has(item.sha));
      const updates = [
        ...old.filter((ref) => !kept.some((item) => ref === prefix + item.name)).map((ref) => `delete ${ref}\n`),
        ...kept.map((item) => `update ${prefix}${item.name} ${item.sha}\n`),
      ];
      if (updates.length) await git(ctx, id, ['update-ref', '--stdin'], signal, updates.join(''), [0], { cwd: store });
    });
    await fs.writeFile(path.join(dir, 'shallow'), [...commits].sort().join('\n') + '\n', { mode: 0o600 });
    // File versions arrive on demand, as in the full path. Git batches them: one request for rename candidates and
    // one for content merges. Fetching them in one request beforehand measured no faster on klanggames/seed.
    for (const [name, repo] of [
      ['pr', spec.headRepo],
      ['base', spec.baseRepo],
    ]) {
      await git(ctx, id, ['config', `remote.${name}.url`, remote(repo)], signal);
      await git(ctx, id, ['config', `remote.${name}.promisor`, 'true'], signal);
      await git(ctx, id, ['config', `remote.${name}.partialclonefilter`, 'blob:none'], signal);
    }
    report('Finding conflicts. Your checkout is not modified.');
    const prepared = parseMerge(
      await git(
        ctx,
        id,
        [
          '-c',
          'merge.conflictStyle=diff3',
          'merge-tree',
          '--write-tree',
          '--messages',
          '-z',
          `--merge-base=${ancestorLabel(mergeBase)}`,
          spec.headSha,
          spec.baseSha,
        ],
        signal,
        undefined,
        [0, 1]
      )
    );
    return { ...prepared, mergeBase };
  }
  /**
   * Both preparation paths run `git merge-tree --merge-base`, which needs Git 2.40. Older Git stops with a usage dump,
   * so say what to do before starting. A failed check runs again next time, after the user updates Git.
   */
  let gitVersion: Promise<void> | undefined;
  function checkGitVersion() {
    gitVersion ??= runGit(deps.directory(), ['--version'], new AbortController().signal)
      .then(({ stdout }) => {
        const match = /(\d+)\.(\d+)(?:\.\d+)?/.exec(stdout.toString('utf8'));
        if (match && (Number(match[1]) < 2 || (Number(match[1]) === 2 && Number(match[2]) < 40)))
          throw new Error(
            `Resolve conflicts needs Git 2.40 or newer; you have ${match[0]}. Install a newer Git, then try again.`
          );
      })
      .catch((error: unknown) => {
        gitVersion = undefined;
        throw error;
      });
    return gitVersion;
  }
  async function prepare(
    ctx: Context,
    id: string,
    spec: MergeSpec,
    signal: AbortSignal,
    report: (text: string) => void
  ): Promise<Prepared> {
    await fs.mkdir(deps.directory(), { recursive: true, mode: 0o700 });
    await checkGitVersion();
    for (const branch of [spec.headBranch, spec.baseBranch])
      await runGit(deps.directory(), ['check-ref-format', `refs/heads/${branch}`], signal);
    try {
      const prepared = await prepareShallow(ctx, id, spec, signal, report);
      if (prepared) return prepared;
    } catch (error) {
      signal.throwIfAborted();
      if (accountChanged(error)) throw error;
      console.warn('[conflicts] The shallow cache failed; fetching history instead.', error);
    }
    return prepareFull(ctx, id, spec, signal, report);
  }
  /** The conflicted files of a prepared merge, with their three versions and Git's conflict text. */
  async function conflictFiles(ctx: Context, id: string, prepared: Prepared, signal: AbortSignal) {
    const { merge, tree, parts } = prepared;
    const stages = new Map<string, Partial<Record<string, { mode: string; sha: string }>>>();
    for (const entry of parts) {
      if (!entry) break;
      const match = /^(\d+) ([a-f0-9]+) ([123])\t([\s\S]+)$/.exec(entry);
      if (!match) throw new Error('Git returned an unsupported conflict format.');
      const file = stages.get(match[4]) ?? {};
      file[match[3]] = { mode: match[1], sha: match[2] };
      stages.set(match[4], file);
    }
    // Git emits conflicts which cannot be represented by text markers (rename, directory, mode, etc.).
    const unsupportedPaths = new Set<string>();
    let messageIndex = parts.indexOf('') + 1;
    while (messageIndex > 0 && messageIndex < parts.length && parts[messageIndex]) {
      const count = Number(parts[messageIndex++]);
      if (!Number.isInteger(count) || count < 1 || count > 1000) throw new Error('Unsupported Git conflict messages.');
      const paths = parts.slice(messageIndex, messageIndex + count);
      messageIndex += count;
      const type = parts[messageIndex++];
      messageIndex++;
      if (type.startsWith('CONFLICT') && type !== 'CONFLICT (contents)') paths.forEach((p) => unsupportedPaths.add(p));
    }
    for (const p of unsupportedPaths) if (!stages.has(p)) stages.set(p, {});
    if (stages.size > 100)
      throw new Error('This PR has more than 100 conflicted files. Resolve it with a local merge tool.');
    const files: ConflictFile[] = [];
    let bytes = 0;
    for (const [filePath, stage] of stages) {
      signal.throwIfAborted();
      const file: ConflictFile = {
        path: filePath,
        mode: stage['2']?.mode ?? '',
        base: '',
        ours: '',
        theirs: '',
        original: '',
        result: '',
        resolved: false,
        source: 'manual',
      };
      try {
        if (unsupportedPaths.has(filePath))
          throw new Error('This conflict needs a local merge tool (rename, deletion, or repository structure).');
        const ancestor = stage['1'],
          ours = stage['2'],
          theirs = stage['3'];
        if (
          !ancestor ||
          !ours ||
          !theirs ||
          ![ancestor, ours, theirs].every((s) => /^100(644|755)$/.test(s.mode)) ||
          new Set([ancestor, ours, theirs].map((s) => s.mode)).size > 1
        )
          throw new Error(
            'This is a rename, deletion, binary, or file-mode conflict. Resolve it with a local merge tool.'
          );
        const listing = (await git(ctx, id, ['ls-tree', '-z', tree, '--', filePath], signal)).stdout.toString('utf8');
        const match = /^(100(?:644|755)) blob ([a-f0-9]+)\t/.exec(listing);
        if (!match) throw new Error('This file cannot be resolved as a text conflict.');
        file.mode = match[1];
        [file.base, file.ours, file.theirs, file.original] = await Promise.all(
          [ancestor.sha, ours.sha, theirs.sha, match[2]].map((sha) => blob(ctx, id, sha, signal))
        );
        bytes += [file.base, file.ours, file.theirs, file.original].reduce(
          (total, text) => total + Buffer.byteLength(text),
          0
        );
        if (bytes > 12 * 1024 * 1024) throw new Error('The conflict session exceeds the text limit.');
        if (!hasConflictMarkers(file.original))
          throw new Error('This conflict requires file-level resolution in a local merge tool.');
        file.result = file.original;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Error && error.message.startsWith('Git could not')) throw error;
        file.unsupported = error instanceof Error ? error.message : String(error);
        file.base = file.ours = file.theirs = file.original = file.result = '';
      }
      files.push(file);
    }
    if (merge.code === 1 && !files.length)
      throw new Error('Git reported a repository-level conflict. Resolve it with a local merge tool.');
    return files;
  }
  /** Applies resolutions remembered from earlier publications in this repository. They still need review. */
  async function remember(ctx: Context, headRepo: string, files: ConflictFile[], signal: AbortSignal) {
    const remembered = await memory.apply(memoryScope({ account: ctx.account, headRepo }), files, signal);
    for (const file of files) {
      const contents = remembered.get(file.path);
      if (contents !== undefined) {
        const proposals = blockProposals(file.original, contents, 'rerere');
        file.result = proposals ? withProposals(file.original, proposals) : contents;
        if (proposals) file.proposals = proposals;
        file.source = 'rerere';
        // The remembered resolution as replayed: the baseline its lines neither side had are marked from (#445 item 10).
        file.resolverText = file.result;
        file.explanation =
          'Git reused a resolution you previously reviewed in this repository. Check it in this PR context before marking the file reviewed.';
      }
    }
    return files;
  }
  /**
   * Checks each file's proposals that have no verdict for their current fingerprint, one file at a time. A file without
   * proposals drops its verdict. True when any verdict changed.
   */
  async function check(files: ConflictFile[], signal: AbortSignal, report: (text: string) => void = () => {}) {
    let changed = false;
    const disabled = deps.disabledLanguages?.() ?? [];
    const due: { file: ConflictFile; key: string }[] = [];
    // Without the checks (a build without them) nothing is verified, but the strip below still runs: fail closed.
    for (const file of deps.verify ? files : []) {
      if (file.unsupported || (!file.proposals && !file.wholeFile)) {
        if (file.verdict) changed = true;
        delete file.verdict;
        continue;
      }
      // A copy: proposalKey remembers its answer per object, and these files change in place.
      const key = verdictKey({ ...file }, disabled);
      if (file.verdict?.key !== key) due.push({ file, key });
    }
    if (due.length) report(`Checking ${due.length} ${due.length === 1 ? 'file' : 'files'}.`);
    for (const { file, key } of due) {
      if (!deps.verify) break;
      signal.throwIfAborted();
      // A cancelled request stops its check in the worker (#464), and nothing of the file changes for it.
      let verdict = await deps.verify(file, disabled, signal);
      signal.throwIfAborted();
      // A same-change proposal its check didn't Merge is taken back, a check that couldn't run included
      // (src/conflict-checks.ts). The rest are checked again once, only after a check that ran; else the dialog checks.
      const back = withoutUnconfirmed(file, verdict);
      if (back) {
        Object.assign(file, back);
        // Nothing proposed for the file any more: the move rule gets its turn, as after structural merge.
        if (!file.proposals) await proposeMoves([file], signal);
        verdict =
          (verdict && file.proposals) || wholeFileFrom(file, 'moved') ? await deps.verify(file, disabled, signal) : undefined;
        signal.throwIfAborted();
      }
      if (verdict) file.verdict = { key: back ? verdictKey({ ...file }, disabled) : key, verdict };
      else delete file.verdict;
      changed = true;
    }
    // Fail closed: a proposal nobody chose stays in the draft only when the checks Merged it. Every other one is taken
    // out of the draft, with the conflict's markers back, and stays offered on its card (Use the proposal). Its verdict
    // is the same either way: the checks read an unchosen conflict as its proposal.
    for (const file of files) {
      if (file.unsupported) continue;
      // Only a verdict made for this draft counts; a stale one Merges nothing.
      const current = file.verdict?.key === verdictKey({ ...file }, disabled) ? file.verdict.verdict : undefined;
      const held = withoutUnchosen(file, current);
      if (held === undefined) continue;
      file.result = held;
      file.resolved = false;
      if (file.verdict) file.verdict = { ...file.verdict, key: verdictKey({ ...file }, disabled) };
      changed = true;
    }
    return changed;
  }
  /** Structural merge of one file's three versions. Exit code 1 means some conflicts remain in the output. */
  async function mergiraf(
    ctx: Context,
    id: string,
    branches: { head: string; base: string },
    file: ConflictFile,
    signal: AbortSignal,
    timeout = 10_000
  ) {
    const parent = await directory(ctx.account, id);
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    const temp = await fs.mkdtemp(path.join(parent, 'mergiraf-'));
    try {
      const names = ['base', 'ours', 'theirs'].map((name) => path.join(temp, name));
      await Promise.all(
        names.map((name, i) => fs.writeFile(name, [file.base, file.ours, file.theirs][i], { mode: 0o600 }))
      );
      const result = await runConflictProcess(
        deps.mergiraf(),
        [
          'merge',
          ...names,
          `--path-name=${file.path}`,
          '--timeout',
          String(timeout),
          '--base-name',
          'Common ancestor',
          `--left-name=${branches.head}`,
          `--right-name=${branches.base}`,
        ],
        { cwd: temp, signal, timeout: timeout * 2 }
      );
      if (result.code > 1) throw new Error('Structural merge couldn’t combine this file. Choose each conflict yourself, or ask the model.');
      const output = new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
      if (Buffer.byteLength(output) > CONFLICT_FILE_LIMIT) throw new Error('The proposed result is too large.');
      return output;
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }
  /** Structural merge's clock (`deps.structuralMerge`). */
  const structuralNow = () => (deps.structuralMerge?.now ?? Date.now)();
  /** Structural merge on one file: the Mergiraf binary, or the runner tests pass (`deps.structuralMerge`). */
  function runStructural(
    ctx: Context,
    id: string,
    branches: { head: string; base: string },
    file: ConflictFile,
    signal: AbortSignal,
    budget: number
  ) {
    const runner = deps.structuralMerge?.run;
    return runner ? runner(file, budget, signal) : mergiraf(ctx, id, branches, file, signal, budget);
  }
  /**
   * Runs structural merge on every text conflict that your earlier resolutions did not settle, a few files at a time.
   * Each conflict it resolves becomes a proposal. A result that also changes lines outside the conflicts is kept whole,
   * for you to check. A file that runs out of time gets one more try on its own, with the Suggest budget. Any file it
   * still fails on stays as Git wrote it, with a note that says why.
   */
  async function mergeStructurally(
    ctx: Context,
    id: string,
    branches: { head: string; base: string },
    files: ConflictFile[],
    signal: AbortSignal,
    report: (text: string) => void,
    /** Store what it proposes beside the draft, without applying it: the draft may be your own. */
    keepDraft = false,
    /**
     * The whole pass's time, for the reopen pass (#450): no retry, and a file it can't start in time is left for the next
     * reopen or an explicit Suggest.
     */
    total?: number
  ) {
    const queue = files.filter((file) => !file.unsupported && file.source !== 'rerere');
    if (!queue.length) return files;
    const now = structuralNow;
    const runner = deps.structuralMerge?.run;
    const run = (file: ConflictFile, budget: number) => runStructural(ctx, id, branches, file, signal, budget);
    // The move rule runs after structural merge, on what it leaves. A move proposal the file already has is set aside
    // meanwhile, and comes back when structural merge proposes nothing: the file's three versions are the same, so the
    // rule would find the same move again. Kept also when the rule couldn't run this time (a timeout, a crash).
    const moves = new Map<ConflictFile, ConflictProposal>();
    for (const file of queue) {
      const moved = wholeFileFrom(file, 'moved');
      if (moved) {
        moves.set(file, moved);
        delete file.wholeFile;
      }
    }
    /**
     * The move rule on one file structural merge is done with. A kept proposal comes back only while the rule would
     * still run on the file: this build has it, and its language is on in Settings (`mayHaveMove`). Otherwise it goes.
     */
    async function afterStructural(file: ConflictFile) {
      const kept = moves.get(file);
      if (!kept) await proposeMoves([file], signal);
      else if (deps.moved && !moveTaken(file) && mayHaveMove(file, deps.disabledLanguages?.() ?? []))
        file.wholeFile = kept;
    }
    // A development build without `npm run prepare:mergiraf` has no binary: the conflicts stay as Git wrote them.
    if (!runner && !(await exists(deps.mergiraf()))) {
      for (const file of queue) {
        file.structuralNote = 'Structural merge isn’t available in this build.';
        await afterStructural(file);
      }
      return files;
    }
    report(`Combining both sides’ changes in ${queue.length} ${queue.length === 1 ? 'file' : 'files'}.`);
    /** Keeps what structural merge proposed for one file. False when it ran out of time. */
    const propose = async (file: ConflictFile, budget: number) => {
      // A note from an earlier try (no binary, out of time) gives way to this one. A file the pass never reaches keeps
      // its note, and with it "Try structural merge again".
      delete file.structuralNote;
      const started = now();
      let output: string;
      try {
        output = await run(file, budget);
      } catch (error) {
        signal.throwIfAborted();
        console.warn(`[conflicts] Structural merge skipped ${file.path}.`, error);
        if (error instanceof Error && error.message.startsWith('The operation timed out')) return false;
        file.structuralNote = 'Structural merge couldn’t combine this file.';
        file.structuralRan = true;
        return true;
      }
      // Out of time, Mergiraf falls back to Git's line merge and says nothing: whatever it printed is not its merge.
      if (now() - started >= budget) return false;
      const merged = blockProposals(file.original, output, 'mergiraf');
      const whole = !merged && !hasConflictMarkers(output);
      // Where it left a conflict open and both sides only added lines there, both additions (lib/conflict-union.ts).
      const proposals = whole ? undefined : withUnions(file.path, file.original, merged);
      if (proposals) {
        file.proposals = proposals;
        if (!keepDraft) {
          file.result = withProposals(file.original, proposals);
          file.source = 'mergiraf';
        }
      } else if (whole) file.wholeFile = { source: 'mergiraf', text: output };
      // Only a file with no proposal at all gets the note: "Try structural merge again" never replaces unions.
      else file.structuralNote = 'Structural merge couldn’t combine this file.';
      file.structuralRan = true;
      return true;
    };
    const [first, retry, cap] = deps.structuralTimeouts ?? [5000, 10_000, 30_000];
    /**
     * The most time each file was given. Only a file that had the whole first-try budget counts as run (#450): `first`,
     * or the reopen pass's whole time when that is shorter. One started near the pass's end doesn't.
     */
    const tried = new Map<ConflictFile, number>();
    /**
     * Four files at a time. A file that runs out of time, or gets no time, goes on `late`; each other one goes to
     * `done`, which runs the move rule on it.
     */
    const pool = async (
      files: ConflictFile[],
      budget: () => number,
      late: ConflictFile[],
      done: (file: ConflictFile) => Promise<void>
    ) => {
      const work = async () => {
        for (let file = files.shift(); file; file = files.shift()) {
          const time = budget();
          if (time > 0) tried.set(file, Math.max(time, tried.get(file) ?? 0));
          if (time <= 0 || !(await propose(file, time))) late.push(file);
          else await done(file);
        }
      };
      await Promise.all([work(), work(), work(), work()]);
    };
    const end = total === undefined ? Infinity : now() + total;
    /** The first try's budget: `first`, or what is left of the reopen pass. Too little left to merge a file is none. */
    const firstBudget = () => {
      const left = end - now();
      return left < Math.min(first, REOPEN_MIN_START) ? 0 : Math.min(first, left);
    };
    // A reopen pass's first four files start a moment after it does: they count as having its whole time.
    const whole = total === undefined ? first : Math.min(first, total) - REOPEN_START_SLACK;
    const late: ConflictFile[] = [];
    // The pool takes files off the list it is given. Each file has its own first budget: the move rule runs as each
    // finishes.
    await pool([...queue], firstBudget, late, afterStructural);
    // One more try each with the Suggest budget, within a total limit, so many slow files cannot hold up opening. The
    // move rule waits until the pool is done, so its time never comes out of that shared limit. The reopen pass has no
    // retry: what it can't finish waits for the next reopen or for Suggest.
    const failed: ConflictFile[] = [];
    const retried: ConflictFile[] = [];
    if (total === undefined) {
      const deadline = now() + cap;
      await pool(late, () => Math.min(retry, deadline - now()), failed, (file) => {
        retried.push(file);
        return Promise.resolve();
      });
    } else failed.push(...late);
    for (const file of failed) {
      // Never tried, or cut short by the reopen pass's end: no note, and the next reopen tries it again.
      if ((tried.get(file) ?? 0) < whole) continue;
      console.warn(`[conflicts] Structural merge timed out on ${file.path}.`);
      file.structuralNote = 'Structural merge timed out.';
      // It ran: a reopen doesn't wait for it again. "Try structural merge again" does, with the Suggest budget.
      file.structuralRan = true;
    }
    for (const file of [...retried, ...failed]) await afterStructural(file);
    return files;
  }
  /**
   * Where structural merge proposed nothing for a file, one side may have moved or renamed a function the other edited
   * (lib/conflict-moved.ts). The proposal is a whole file, never Merged, kept beside the draft as structural merge's
   * whole-file proposals are. It is only ever an extra: a file with per-conflict proposals, a whole-file proposal or a
   * changed draft gets none, and nothing of the file is changed but `wholeFile`. Its note ("Structural merge timed
   * out.") stays, and so does "Try structural merge again".
   */
  /** Something else already stands for the file: a proposal, or a draft that is not Git's conflict. */
  const moveTaken = (file: ConflictFile) => !!file.wholeFile || !!file.proposals || file.result !== file.original;
  async function proposeMoves(files: ConflictFile[], signal: AbortSignal) {
    if (!deps.moved) return;
    const disabled = deps.disabledLanguages?.() ?? [];
    for (const file of files) {
      signal.throwIfAborted();
      if (moveTaken(file) || file.source === 'rerere' || !mayHaveMove(file, disabled)) continue;
      const proposal = await deps.moved(file, disabled, signal);
      signal.throwIfAborted();
      if (proposal?.source !== 'moved' || hasConflictMarkers(proposal.text)) continue;
      // The file may have changed while the worker read it.
      if (!moveTaken(file)) file.wholeFile = proposal;
    }
  }
  async function preparation(
    ctx: Context,
    id: string,
    prepared: Prepared,
    files: ConflictFile[],
    revisions: { headSha: string; baseSha: string },
    signal: AbortSignal
  ): Promise<ConflictSession['preparation']> {
    if (files.length) return 'conflicts';
    // A shallow cache has no history to walk, but the merge base answers the same question.
    const containsBase = prepared.mergeBase
      ? prepared.mergeBase === revisions.baseSha
      : (
          await git(
            ctx,
            id,
            ['merge-base', '--is-ancestor', revisions.baseSha, revisions.headSha],
            signal,
            undefined,
            [0, 1]
          )
        ).code === 0;
    return containsBase ? 'up-to-date' : 'clean-merge';
  }
  /** A three-way merge of plain text. Undefined when the two edits overlap. */
  async function mergeText(dir: string, ours: string, base: string, theirs: string, signal: AbortSignal) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = await fs.mkdtemp(path.join(dir, 'carry-'));
    try {
      const names = ['ours', 'base', 'theirs'];
      await Promise.all(
        names.map((name, i) => fs.writeFile(path.join(temp, name), [ours, base, theirs][i], { mode: 0o600 }))
      );
      const result = await runGit(temp, ['merge-file', '-p', ...names], signal, {
        allowed: Array.from({ length: 256 }, (_, i) => i),
      });
      if (result.code !== 0) return undefined;
      return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
    } catch (error) {
      signal.throwIfAborted();
      console.warn('[conflicts] Could not carry a resolution as text.', error);
      return undefined;
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }
  /**
   * Moves the user's resolutions onto a fresh merge. Blocks whose conflict text is unchanged reuse the user's result.
   * When the user also edited lines around the blocks, a text merge keeps those edits. Files that no longer conflict
   * drop out: Git merged them cleanly.
   */
  async function carryFiles(
    dir: string,
    previous: ConflictFile[],
    files: ConflictFile[],
    keepReview: boolean,
    signal: AbortSignal
  ) {
    const byPath = new Map(previous.map((file) => [file.path, file]));
    const carried: ConflictFile[] = [];
    const reopened: string[] = [];
    let conflicts = 0;
    for (const next of files) {
      signal.throwIfAborted();
      const old = byPath.get(next.path);
      let result = carryFile(old, next, keepReview);
      // A text merge can't tell a model's proposal from your text: a draft with one starts again from the fresh merge.
      const modelText = !!old?.proposals?.some((proposal) => proposal?.source === 'model');
      if (
        !result.mapped &&
        old &&
        !modelText &&
        !old.unsupported &&
        !next.unsupported &&
        !markersLeft(old, old.result)
      ) {
        const merged = await mergeText(
          dir,
          old.result,
          relabelMarkers(old.original, next.original),
          next.original,
          signal
        );
        if (merged !== undefined) {
          const open = conflictCount(merged);
          result = {
            // A text merge of the whole file: its blocks no longer line up with the fresh proposals.
            file: { ...withResult(old, next, merged, keepReview && open === 0 && old.resolved), proposals: undefined },
            reused: conflictCount(next.original) - open,
            open,
            mapped: true,
          };
        }
      }
      // Nothing carried over: keep the fresh merge, with any remembered resolution.
      const stale = result.file.modelStale;
      // Nothing carried: a conflict the earlier draft had too gets no fresh proposal put in (#528).
      const fresh = old && !old.unsupported && !next.unsupported ? withoutEarlierConflicts(old, next) : undefined;
      const file = result.reused
        ? result.file
        : {
            ...next,
            ...(fresh !== undefined ? { result: fresh } : {}),
            resolved: false,
            ...(stale ? { modelStale: stale } : {}),
          };
      carried.push(file);
      if (!file.resolved) {
        reopened.push(file.path);
        conflicts += file.unsupported ? 1 : Math.max(result.reused ? result.open : conflictCount(next.original), 1);
      }
    }
    // The move rule ran on the fresh merge, before your draft came back: a draft you changed gets no move proposal it
    // didn't have (proposeMoves), the same rule as at preparation.
    for (const file of carried) {
      const moved = wholeFileFrom(file, 'moved');
      const had = byPath.get(file.path);
      if (moved && file.result !== file.original && (!had || wholeFileFrom(had, 'moved')?.text !== moved.text))
        delete file.wholeFile;
    }
    return { files: carried, reopened, conflicts };
  }
  /**
   * The base branch moved but the PR did not. Merge the new base commit again, reuse the user's resolutions, and stop
   * once a fresh read of the PR shows the same base. A base that keeps moving fails after a few rounds.
   */
  async function followBase(
    ctx: Context,
    session: ConflictSession,
    state: PrActionState,
    signal: AbortSignal,
    report: (text: string) => void
  ): Promise<BaseMove> {
    const from = session.baseSha;
    const previous = session.files;
    let live = state;
    for (let round = 0; round < BASE_MOVE_ROUNDS; round++) {
      if (!oid(live.baseSha)) throw new Error('GitHub has not returned the branch revisions yet.');
      report(`${session.baseBranch} moved. Merging its latest commit and reusing your resolutions.`);
      const spec: MergeSpec = {
        headRepo: session.headRepo,
        baseRepo: session.baseRepo,
        headSha: session.headSha,
        baseSha: live.baseSha,
        headBranch: session.headBranch,
        baseBranch: session.baseBranch,
      };
      const prepared = await prepare(ctx, session.id, spec, signal, report);
      const fresh = await conflictFiles(ctx, session.id, prepared, signal);
      // A file whose conflicts are the same as before keeps its proposals. Every other file gets them again, so a
      // conflict the carry cannot reuse takes the fresh proposal and the draft and its proposals describe the same
      // blocks.
      const before = new Map(previous.map((file) => [file.path, file]));
      const changed = fresh.filter((file) => {
        const old = before.get(file.path);
        if (!old || old.unsupported || file.unsupported || conflictKeys(old.original) !== conflictKeys(file.original))
          return true;
        // A whole-file proposal covers every line, and a note describes one run on these versions: both carry only
        // when the file's three versions are the same. Otherwise structural merge runs again.
        if (old.wholeFile || old.structuralNote) {
          if (old.base !== file.base || old.ours !== file.ours || old.theirs !== file.theirs) return true;
          file.wholeFile = old.wholeFile;
          file.structuralNote = old.structuralNote;
        }
        file.structuralRan = old.structuralRan;
        if (old.proposals) {
          file.proposals = old.proposals;
          // Only the proposals the old draft held. One stored beside it (the reopen pass, or a reset after a
          // suggestion) was never applied, and a base move doesn't apply it either (#451).
          const held = heldProposals(parseConflicts(old.original), old.result, old.proposals);
          file.result = withProposals(file.original, held ?? []);
          file.source = old.source;
        }
        return false;
      });
      await remember(ctx, session.headRepo, changed, signal);
      await mergeStructurally(
        ctx,
        session.id,
        { head: session.headBranch, base: session.baseBranch },
        changed,
        signal,
        report
      );
      // Each conflict that is the same as before keeps its counted block, flags included (lib/conflict-stats.ts).
      const epoch = uncounted(statsEpoch);
      if (epoch !== undefined) for (const file of fresh) carryStatsBlocks(file, before.get(file.path), epoch);
      const carried = await carryFiles(await directory(ctx.account, session.id), previous, fresh, true, signal);
      session.baseSha = live.baseSha;
      session.tree = prepared.tree;
      session.files = carried.files;
      await check(session.files, signal, report);
      session.preparation = await preparation(ctx, session.id, prepared, carried.files, session, signal);
      live = (await current(session, ctx)).state;
      if (live.baseSha === session.baseSha)
        return { from, to: session.baseSha, conflicts: carried.conflicts, files: carried.reopened };
    }
    throw new Error(BASE_KEEPS_MOVING);
  }
  async function open(
    ctx: Context,
    url: string,
    restart: boolean,
    keep: boolean,
    signal: AbortSignal,
    report: (text: string) => void,
    /** Prepared in the background (src/conflict-precompute.ts): hears the number of conflicted files once known. */
    background?: (files: number) => void,
    /**
     * Hears the saved draft the open read, before anything replaces it: not a copy, so only to read the files' stats
     * blocks (`countOpened`).
     */
    read?: (saved: ConflictSession | undefined) => void
  ) {
    const state = await deps.read(url);
    signal.throwIfAborted();
    assertAccount(ctx);
    if (
      state.account !== ctx.account ||
      !state.headRepo ||
      !state.canUpdateBranch ||
      state.archived ||
      state.state !== 'OPEN'
    )
      throw new Error(NO_PERMISSION);
    if (!oid(state.headSha) || !oid(state.baseSha))
      throw new Error('GitHub has not returned the branch revisions yet.');
    const id = hash(url);
    const { saved, problem } = readDraft(ctx.account, id);
    // A draft this build can't use is never read further. Start over prepares the merge again and replaces it.
    if (problem && (!restart || background)) throw new Error(UNREADABLE_DRAFT);
    read?.(saved);
    // A pending undo (#445 item 25) is settled only when you open the PR, from the remote. Background work never
    // replaces or settles it.
    if (saved?.status === 'published' && saved.undoing) {
      if (background) return saved;
      const settled = await settleUndo(ctx, saved, signal);
      // Landed: the remote is at the previous head even while GitHub's read still shows the merge commit.
      if (settled === 'landed') return { ...saved, stale: false };
      // Unsettled: the draft stays as it is until you start over from the current head (below) or discard it.
      if (settled !== 'not-landed' && !restart) return { ...saved, undoUnsettled: settled };
    }
    // Starting over from an unsettled undo: its draft is yours to carry onto the fresh preparation. Nothing is pushed.
    const unsettled = !!restart && saved?.status === 'published' && !!saved.undoing;
    // A background draft counts only for the revisions it was prepared on. Your own draft, or a push still to restack,
    // is never replaced in the background.
    const current = !!saved && revisionChange(saved, state) === 'none';
    if (background && saved && (saved.background ? current : saved.status !== 'published' || !!saved.restack))
      return saved;
    if (background || (saved?.background && !current)) {
      restart = true;
      keep = false;
    }
    // Recover a successful atomic restack push whose response or local persistence was interrupted, before anything
    // decides what to show, so the history below says truthfully whether dependent PRs were restacked.
    let recovered = false;
    const pendingRestack = saved?.status === 'published' ? saved.restack : undefined;
    if (pendingRestack?.status === 'prepared') {
      const urls = pendingRestack.branches.map((branch) => branch.url);
      const states = await settleInOrder(deps.readMany ? deps.readMany(urls) : urls.map((u) => deps.read(u)));
      assertAccount(ctx);
      recovered =
        states.length > 0 &&
        states.every(
          (value, index) =>
            value.account === ctx.account &&
            value.headRepo === pendingRestack.branches[index].repo &&
            value.headBranch === pendingRestack.branches[index].branch &&
            value.headSha === pendingRestack.branches[index].newSha
        );
      if (recovered) pendingRestack.status = 'published';
    }
    const published = !restart && saved?.status === 'published' ? saved : undefined;
    // GitHub reports conflicts again (main moved): prepare afresh, whatever state a restack is in. The push stays history.
    const conflictsAgain = !!published && hasMergeConflicts(state);
    if (
      published?.restack &&
      !conflictsAgain &&
      published.restack.status !== 'published' &&
      (published.commitSha !== state.headSha || published.headBranch !== state.headBranch || published.headRepo !== state.headRepo)
    ) {
      return { ...published, stale: true };
    }
    const dependents = deps.dependents?.(url) ?? [];
    // Dependent PRs that a push left to restack: the published screen offers that next.
    const leftToRestack = (pushed: ConflictSession) =>
      pushed.restack?.status === 'published'
        ? []
        : pushed.restack?.branches.length
          ? pushed.restack.branches.map((branch) => branch.url)
          : dependents;
    const restackPending =
      !!published && (published.restack ? published.restack.status !== 'published' : !!dependents.length);
    const pushedHead = !!published && !conflictsAgain && published.commitSha === state.headSha;
    // A push finished in an earlier session is history, not a result to show again: the published record, or the
    // `lastPush` of a preparation made while GitHub was still computing. Clean now: say so, with the push as history.
    // Still computing: prepare afresh below so Git answers, keeping the push in `lastPush`.
    const history: ConflictSession['lastPush'] =
      pushedHead && !restackPending && !recovered && published?.commitSha
        ? { commitSha: published.commitSha, headSha: published.headSha }
        : !restart && saved?.status === 'editing' && !saved.files.length
          ? saved.lastPush
          : undefined;
    if (saved && history?.commitSha === state.headSha && state.mergeable === 'MERGEABLE' && !hasMergeConflicts(state))
      return { ...saved, dependents, reopened: true, lastPush: history };
    // The push, or the restack push just recovered, is this session's result: show it.
    if (
      !restart &&
      !conflictsAgain &&
      (!pushedHead || restackPending || recovered) &&
      saved?.commitSha === state.headSha
    ) {
      saved.status = 'published';
      saved.dependents = dependents;
      await persist(saved);
      return saved;
    }
    // New base commits alone leave the draft usable: preview and publish merge them again.
    if (saved?.status === 'editing' && !restart && saved.files.length > 0) {
      const change = revisionChange(saved, state);
      if (change === 'head-moved' || change === 'retargeted') return { ...saved, stale: true, staleReason: change };
      // Files that structural merge never gave a result (a draft from an older build, no binary, out of time) get the
      // pass on reopen, while the draft is still Git's conflict. It never changes the draft: what it finds is stored
      // beside it. A Suggest result or your own edit is left alone.
      const untried = saved.files.filter(
        (f) =>
          !f.structuralRan &&
          !f.resolved &&
          f.source === 'manual' &&
          f.result === f.original &&
          !f.proposals &&
          // A move rule's proposal is not structural merge's: structural merge still gets its pass.
          !wholeFileFrom(f, 'mergiraf')
      );
      if (untried.length)
        await mergeStructurally(
          ctx,
          id,
          { head: saved.headBranch, base: saved.baseBranch },
          untried,
          signal,
          report,
          true,
          deps.reopenStructuralBudget ?? REOPEN_STRUCTURAL_BUDGET
        );
      // A draft saved before the main process checked proposals, or by a build without the checks, gets them now.
      if ((await check(saved.files, signal, report)) || untried.length) {
        signal.throwIfAborted();
        assertAccount(ctx);
        saved.version++;
        await persist(saved);
      }
      return { ...saved, stale: false };
    }
    const prepared = await prepare(
      ctx,
      id,
      {
        headRepo: state.headRepo,
        baseRepo: state.repository,
        headSha: state.headSha,
        baseSha: state.baseSha,
        headBranch: state.headBranch,
        baseBranch: state.baseBranch,
      },
      signal,
      report
    );
    const found = await conflictFiles(ctx, id, prepared, signal);
    background?.(found.length);
    let files = await mergeStructurally(
      ctx,
      id,
      { head: state.headBranch, base: state.baseBranch },
      await remember(ctx, state.headRepo, found, signal),
      signal,
      report
    );
    const { tree } = prepared;
    // Load latest changes keeps the resolutions whose conflicts did not change. New PR commits need a fresh review.
    if (keep && (saved?.status === 'editing' || unsettled) && saved?.files.length)
      files = (
        await carryFiles(
          await directory(ctx.account, id),
          saved.files,
          files,
          ['none', 'base-moved'].includes(revisionChange(saved, state)),
          signal
        )
      ).files;
    await check(files, signal, report);
    const session: ConflictSession = {
      id,
      account: ctx.account,
      url,
      title: state.title,
      headRepo: state.headRepo,
      baseRepo: state.repository,
      headBranch: state.headBranch,
      baseBranch: state.baseBranch,
      headSha: state.headSha,
      baseSha: state.baseSha,
      tree,
      files,
      version: (saved?.version ?? 0) + 1,
      status: 'editing',
      dependents,
      preparation: await preparation(ctx, id, prepared, files, state, signal),
      ...(background ? { background: Date.now() } : {}),
    };
    // The push a fresh preparation replaces, while it is still the PR head: its commit, undo point and restack.
    const unrestacked = saved?.status === 'published' ? leftToRestack(saved) : [];
    const lastPush: ConflictSession['lastPush'] =
      saved?.status === 'published' && saved.commitSha
        ? { commitSha: saved.commitSha, headSha: saved.headSha, ...(unrestacked.length ? { unrestacked } : {}) }
        : saved?.lastPush;
    // Kept while it is the PR head, and after someone pushed on top while dependent PRs still wait for a restack.
    if (lastPush && (lastPush.commitSha === state.headSha || lastPush.unrestacked?.length)) session.lastPush = lastPush;
    signal.throwIfAborted();
    assertAccount(ctx);
    // A new merge for the PR: choices carried from an earlier restack no longer belong to it.
    writeCarry(ctx.account, id, []);
    await persist(session);
    return session;
  }
  /** Startup cleanup removes full-history caches of saved drafts. The merge is rebuilt here when it is needed. */
  async function restoreMerge(
    ctx: Context,
    session: ConflictSession,
    signal: AbortSignal,
    report: (text: string) => void
  ) {
    const dir = await directory(ctx.account, session.id);
    if (await exists(path.join(dir, 'HEAD'))) {
      const checks = await Promise.all(
        [session.tree, `${session.headSha}^{tree}`, `${session.baseSha}^{tree}`].map((object) =>
          git(ctx, session.id, ['cat-file', '-e', object], signal, undefined, [0, 1, 128], { lazyFetch: false })
        )
      );
      if (checks.every((result) => result.code === 0)) return;
    }
    report('Restoring this PR’s private Git cache.');
    const spec: MergeSpec = {
      headRepo: session.headRepo,
      baseRepo: session.baseRepo,
      headSha: session.headSha,
      baseSha: session.baseSha,
      headBranch: session.headBranch,
      baseBranch: session.baseBranch,
    };
    let prepared = await prepare(ctx, session.id, spec, signal, report);
    // Git computes its own merge bases on the full path; with several of them the result can differ.
    if (prepared.tree !== session.tree && prepared.mergeBase)
      prepared = await prepareFull(ctx, session.id, spec, signal, report);
    if (prepared.tree !== session.tree)
      throw new Error('The saved resolution no longer matches its revisions. Reopen the workspace and start again.');
  }
  /**
   * The PR's private cache, set up again after startup cleanup removed it: a bare repository with the PR and base
   * repositories as promisor remotes, so trees arrive without their blobs.
   */
  async function ensureCache(ctx: Context, session: ConflictSession, signal: AbortSignal) {
    const dir = await directory(ctx.account, session.id);
    if (!(await exists(path.join(dir, 'HEAD')))) {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await git(ctx, session.id, ['init', '--bare', '.'], signal);
      for (const [name, repo] of [
        ['pr', session.headRepo],
        ['base', session.baseRepo],
      ]) {
        await git(ctx, session.id, ['config', `remote.${name}.url`, remote(repo)], signal);
        await git(ctx, session.id, ['config', `remote.${name}.promisor`, 'true'], signal);
        await git(ctx, session.id, ['config', `remote.${name}.partialclonefilter`, 'blob:none'], signal);
      }
    }
    return dir;
  }
  /**
   * The PR branch's commit on the remote now: GitHub's PR read can lag a push. `dir` is the cache `ensureCache` set up.
   * Only the line for exactly `refs/heads/<branch>` counts: ls-remote matches the pattern as a ref suffix too.
   */
  async function liveHead(ctx: Context, session: ConflictSession, dir: string, signal: AbortSignal) {
    const ref = `refs/heads/${session.headBranch}`;
    const output = (
      await git(ctx, session.id, ['ls-remote', remote(session.headRepo), ref], signal, undefined, [0], { cwd: dir })
    ).stdout.toString();
    for (const line of output.split('\n')) {
      const [sha, name] = line.trim().split(/\s+/);
      if (name === ref) return sha;
    }
    return '';
  }
  /**
   * An undo whose reply or status write was lost (#445 item 25), settled from the remote, never from GitHub's lagging
   * PR read: at the previous head it landed, at the merge commit it never did. Anywhere else, or if the remote can't be
   * read, the draft stays as it is with `undoing` set, and the workspace says which of the two it was.
   */
  async function settleUndo(
    ctx: Context,
    session: ConflictSession,
    signal: AbortSignal
  ): Promise<'landed' | 'not-landed' | NonNullable<ConflictSession['undoUnsettled']>> {
    let live: string;
    try {
      live = await liveHead(ctx, session, await ensureCache(ctx, session, signal), signal);
    } catch (error) {
      if (signal.aborted || accountChanged(error)) throw error;
      console.warn('[conflicts] Could not read the branch to settle an undo.', error);
      return 'unread';
    }
    if (live === session.headSha) await undone(ctx, session);
    else if (live === session.commitSha) delete session.undoing;
    else return 'elsewhere';
    session.version++;
    await persist(session);
    return session.status === 'editing' ? 'landed' : 'not-landed';
  }
  /**
   * Restack walks history. A shallow or removed cache fetches it first, as the full path always did. `tip` is the
   * commit whose history is fetched: the pushed merge commit, or, for a dry run before the push, the PR head.
   */
  async function restoreHistory(
    ctx: Context,
    session: ConflictSession,
    signal: AbortSignal,
    report: (text: string) => void,
    tip = session.commitSha
  ) {
    if (!tip || !oid(tip)) return;
    const dir = await ensureCache(ctx, session, signal);
    const shallow = await exists(path.join(dir, 'shallow'));
    const present =
      (
        await git(
          ctx,
          session.id,
          ['cat-file', '-e', `${tip}^{commit}`],
          signal,
          undefined,
          [0, 1, 128],
          {
            lazyFetch: false,
          }
        )
      ).code === 0;
    if (present && !shallow) return;
    report('Fetching the PR history for its dependent PRs.');
    await git(
      ctx,
      session.id,
      [
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        '--filter=blob:none',
        ...(shallow ? ['--unshallow'] : []),
        'pr',
        tip,
      ],
      signal
    );
  }
  /** A published draft goes back to editing with its files and choices; its push and restack plan are gone. */
  async function undone(ctx: Context, session: ConflictSession) {
    const plan = session.restack;
    session.status = 'editing';
    delete session.commitSha;
    delete session.undoing;
    delete session.restack;
    delete session.lastPush;
    delete session.reopened;
    writeCarry(ctx.account, session.id, []);
    if (plan?.status === 'blocked')
      await abandonWorktree(ctx, session.id, plan.token).catch((error: unknown) =>
        console.warn('[conflicts] Could not remove a paused restack worktree.', error)
      );
  }
  /**
   * Undo this update (#445 item 25): push the PR's previous head back over the merge commit. Only while the merge
   * commit is still the head, read live from GitHub and from the remote, and the push's lease checks it once more.
   */
  async function undoPublish(
    ctx: Context,
    session: ConflictSession,
    signal: AbortSignal,
    report: (text: string) => void
  ) {
    const { commitSha, headSha } = session;
    if (session.status !== 'published' || !commitSha || !oid(commitSha) || !oid(headSha)) throw new Error(UNDO_UNAVAILABLE);
    // A restack plan of any state builds on the merge commit: moving it back would strand the dependent PRs.
    if (session.restack) throw new Error(UNDO_RESTACKED);
    if (deps.allowUndo?.(session.baseRepo) !== true) throw new Error(UNDO_OFF);
    report('Checking that the merge commit is still the PR head.');
    // The pushed commits must be here, so the push sends nothing: the remote already has the previous head. Startup
    // cleanup may have removed this PR's cache since the push.
    const dir = await ensureCache(ctx, session, signal);
    const present = async (sha: string) =>
      (await git(ctx, session.id, ['cat-file', '-e', `${sha}^{commit}`], signal, undefined, [0, 1, 128], { lazyFetch: false }))
        .code === 0;
    if (!(await present(commitSha)) || !(await present(headSha)))
      await git(
        ctx,
        session.id,
        ['fetch', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', '--depth=2', 'pr', commitSha],
        signal
      );
    // The remote's branch is the only head check: GitHub's PR read can lag a push either way.
    const live = await liveHead(ctx, session, dir, signal);
    // A retry after a lost reply: the earlier undo landed. Finish it rather than call it someone else's push.
    if (session.undoing && live === headSha) {
      await undone(ctx, session);
      return;
    }
    // The PR's state first: a merged or closed PR, or a deleted branch, is not "someone pushed".
    const state = await deps.read(session.url);
    signal.throwIfAborted();
    assertAccount(ctx);
    if (state.state !== 'OPEN' || live === '') throw new Error(UNDO_CLOSED);
    if (live !== commitSha) throw new Error(UNDO_MOVED);
    if (state.account !== ctx.account || state.archived || !state.canUpdateBranch)
      throw new Error('You cannot update this PR branch with the connected account. Nothing was changed.');
    // GitHub answers for the PR's identity and open state only.
    if (state.headRepo !== session.headRepo || state.headBranch !== session.headBranch) throw new Error(UNDO_MOVED);
    assertAccount(ctx);
    // Saved before the network write, so a reopen can finish an undo whose reply was lost. The version stays: a
    // refused undo leaves the draft as the renderer has it.
    session.undoing = true;
    await persist(session);
    report(`Moving ${session.headBranch} back to its previous commit.`);
    // Git exits 1 when the remote refused the ref: nothing changed. Any other failure (the connection, a timeout)
    // throws with `undoing` saved, and the next open reads the branch to settle it.
    const push = await git(
      ctx,
      session.id,
      [
        'push',
        '--porcelain',
        `--force-with-lease=refs/heads/${session.headBranch}:${commitSha}`,
        remote(session.headRepo),
        `${headSha}:refs/heads/${session.headBranch}`,
      ],
      signal,
      undefined,
      [0, 1]
    );
    if (push.code !== 0) {
      delete session.undoing;
      await persist(session);
      // The lease's refusal is in the porcelain status, not in Git's error output.
      if (/\[rejected\] \(stale info\)|\(fetch first\)/.test(push.stdout.toString('utf8'))) throw new Error(UNDO_MOVED);
      let output = push.stderr.replace(/AUTHORIZATION:[^\r\n]*/gi, '[redacted]');
      if (ctx.token) output = output.replaceAll(ctx.token, '[redacted]');
      throw new Error(`Git could not complete this operation. ${output.slice(0, 1500)}`);
    }
    await undone(ctx, session);
  }
  function assertReviewed(session: ConflictSession) {
    if (session.preparation === 'up-to-date')
      throw new Error('The PR already contains the base branch. No update is needed.');
    if (session.files.some((f) => !f.resolved || f.unsupported || markersLeft(f, f.result)))
      throw new Error('Resolve and mark every file reviewed before publishing.');
    // The same guard as Mark reviewed, at the last moment: a conflict in Check without a choice is never pushed.
    for (const file of session.files) assertChosen(file, { contents: file.result });
  }
  async function resultTree(
    ctx: Context,
    session: ConflictSession,
    signal: AbortSignal,
    report: (text: string) => void
  ) {
    assertReviewed(session);
    await restoreMerge(ctx, session, signal, report);
    await git(ctx, session.id, ['read-tree', session.tree], signal);
    for (const file of session.files) {
      const sha = (await git(ctx, session.id, ['hash-object', '-w', '--stdin'], signal, file.result)).stdout
        .toString()
        .trim();
      await git(ctx, session.id, ['update-index', '-z', '--index-info'], signal, `${file.mode} ${sha}\t${file.path}\0`);
    }
    return (await git(ctx, session.id, ['write-tree'], signal)).stdout.toString().trim();
  }
  /** The merge commit a push makes, or a dry run before it: the tree, with the PR head and the base commit as parents. */
  async function mergeCommit(ctx: Context, session: ConflictSession, tree: string, message: string, signal: AbortSignal) {
    return (
      await git(
        ctx,
        session.id,
        [
          '-c',
          `user.name=${ctx.account}`,
          '-c',
          `user.email=${ctx.account}@users.noreply.github.com`,
          'commit-tree',
          tree,
          '-p',
          session.headSha,
          '-p',
          session.baseSha,
        ],
        signal,
        message
      )
    ).stdout
      .toString()
      .trim();
  }
  /** What a restack, or its dry run, needs from the service. */
  async function restackDepsFor(ctx: Context, id: string, signal: AbortSignal, report: (text: string) => void) {
    return {
      git: (args: string[], input?: string, allowed?: number[], overrideSignal?: AbortSignal) =>
        git(ctx, id, args, overrideSignal ?? signal, input, allowed),
      read: deps.read,
      readMany: deps.readMany,
      directory: await directory(ctx.account, id),
      remote,
      signal,
      report,
      // The main merge's pipeline for each paused commit (#445 item 21): the same steps, not a copy of them.
      propose: async (files: ConflictFile[], branches: { head: string; base: string }, keepDraft: boolean) => {
        await mergeStructurally(ctx, id, branches, files, signal, report, keepDraft);
      },
      check: async (files: ConflictFile[]) => {
        await check(files, signal, report);
      },
    };
  }
  let maintenance: Promise<unknown> = Promise.resolve();
  /**
   * Removes cache directories that no saved session needs, and store refs that no remaining session borrows. A store
   * without refs is removed whole. Full-history caches of drafts and published PRs go too: drafts rebuild their merge
   * from the shared store when they publish, and restacks fetch history again. Paused or prepared restacks keep theirs.
   */
  /** Background drafts beyond the newest `keep`, or older than a week, of every account: each with its account. */
  function staleBackground(keep: number) {
    const drafts: { name: string; account: string; id: string; at: number }[] = [];
    for (const name of deps.storage.names?.() ?? []) {
      const match = /^conflict-draft:(.*):([a-f0-9]{64})$/.exec(name);
      const saved = match ? (deps.storage.read(name) as ConflictSession | null | undefined) : undefined;
      if (match && saved?.background && !busy.has(name))
        drafts.push({ name, account: match[1], id: match[2], at: saved.background });
    }
    drafts.sort((a, b) => b.at - a.at);
    return drafts.filter((draft, i) => i >= keep || Date.now() - draft.at > BACKGROUND_AGE);
  }
  /** Removes a paused restack's private worktree (`removeRestackWorktree`). */
  async function abandonWorktree(ctx: Context, id: string, token: string) {
    const worktree = await restackWorktreePath(await directory(ctx.account, id), token);
    const signal = AbortSignal.timeout(30_000);
    await removeRestackWorktree((args, input, allowed) => git(ctx, id, args, signal, input, allowed), worktree, signal);
  }
  /** Every `restack-*` worktree but the paused restack's own: its rerere state is cleared, then it is removed. */
  async function removeLeftoverWorktrees(dir: string, saved: ConflictSession) {
    const token = saved.restack?.status === 'blocked' ? saved.restack.token : undefined;
    const own = token ? new Set([`restack-${token}`, `restack-${token.slice(0, 16)}`]) : new Set<string>();
    const signal = AbortSignal.timeout(30_000);
    const local = (args: string[], input?: string, allowed?: number[]) => runGit(dir, args, signal, { input, allowed });
    let removedAny = false;
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      if (!/^restack-[a-f0-9]+$/.test(name) || own.has(name)) continue;
      const worktree = path.join(dir, name);
      await removeRestackWorktree(local, worktree, signal);
      await fs.rm(worktree, { recursive: true, force: true });
      removedAny = true;
    }
    if (removedAny) await runGit(dir, ['worktree', 'prune'], signal, { allowed: [0, 128] }).catch(() => {});
  }
  /** Removes a draft and its cache, as Discard does. */
  async function drop(account: string, id: string) {
    write(storageKey(account, id), null);
    writeCarry(account, id, []);
    await deps.storage.flush();
    const dir = await directory(account, id);
    await dropStoreRefs(account, id, dir);
    await fs.rm(dir, { recursive: true, force: true });
  }
  /** Drops a background draft under the PR's lock, so no run or open interleaves. Skipped while the PR is busy. */
  async function dropBackground(account: string, id: string) {
    const key = storageKey(account, id);
    if (busy.has(key) || yours.has(key) || !(deps.storage.read(key) as ConflictSession | undefined)?.background) return;
    // A request of yours that comes meanwhile waits for the drop to finish; it is short.
    await asBackground(key, undefined, () => drop(account, id));
  }
  async function cleanUp(): Promise<{ removed: string[] }> {
    const removed: string[] = [];
    if (!deps.storage.names) return { removed };
    // Their caches go below, with every other directory no saved session needs.
    const stale = staleBackground(deps.backgroundDrafts ?? BACKGROUND_DRAFTS);
    for (const { name } of stale) write(name, null);
    let dropped = 0;
    // Carried restack choices outlive nothing: only a pushed resolution whose restack is still to push keeps them.
    for (const name of deps.storage.names()) {
      const match = /^conflict-restack-carry:(.*):([a-f0-9]{64})$/.exec(name);
      if (!match || busy.has(storageKey(match[1], match[2]))) continue;
      const saved = deps.storage.read(storageKey(match[1], match[2])) as ConflictSession | null | undefined;
      if (saved?.status !== 'published' || saved.restack?.status === 'published') {
        write(name, null);
        dropped++;
      }
    }
    if (stale.length || dropped) await deps.storage.flush();
    const root = deps.directory();
    if (!(await exists(root))) return { removed };
    const keep = new Set<string>();
    const borrowed = new Map<string, Set<string>>();
    const busyDirectories = async () =>
      new Set(
        await Promise.all(
          [...busy].map(async (key) => {
            const [, account, id] = /^conflict-draft:(.*):([a-f0-9]{64})$/.exec(key) ?? [];
            return account && id ? directory(account, id) : '';
          })
        )
      );
    for (const name of deps.storage.names()) {
      const match = /^conflict-draft:(.*):([a-f0-9]{64})$/.exec(name);
      if (!match) continue;
      const saved = deps.storage.read(name) as ConflictSession | null | undefined;
      if (!saved || saved.account !== match[1] || saved.id !== match[2]) continue;
      const dir = await directory(saved.account, saved.id);
      const layout = await readSharedLayout(dir);
      const restacking = saved.restack?.status === 'prepared' || saved.restack?.status === 'blocked';
      if (!restacking && (saved.status !== 'editing' || !layout)) continue;
      keep.add(dir);
      if (layout) {
        const store = path.resolve(root, layout.store);
        borrowed.set(store, (borrowed.get(store) ?? new Set()).add(conflictStoreRefPrefix(saved.account, saved.id)));
      }
    }
    // A dry run's worktree and memory copy left by a quit (#445 item 22): a paused restack keeps its own worktree.
    for (const name of deps.storage.names()) {
      const match = /^conflict-draft:(.*):([a-f0-9]{64})$/.exec(name);
      if (!match || busy.has(name)) continue;
      const saved = deps.storage.read(name) as ConflictSession | null | undefined;
      if (!saved || saved.account !== match[1] || saved.id !== match[2]) continue;
      const dir = await directory(saved.account, saved.id);
      if (!keep.has(dir)) continue;
      await removeLeftoverWorktrees(dir, saved).catch((error: unknown) =>
        console.warn('[conflicts] Could not remove a leftover restack worktree.', error)
      );
      await memory.repair(memoryScope(saved), dir).catch((error: unknown) =>
        console.warn('[conflicts] Could not restore the resolution memory.', error)
      );
    }
    const candidates: string[] = [];
    const names = async (dir: string) =>
      (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => /^[a-f0-9]{64}$/.test(n));
    for (const name of await names(path.join(root, 'sessions'))) candidates.push(path.join(root, 'sessions', name));
    // Legacy layout: <account hash>/<PR hash>.
    for (const account of await names(root))
      for (const name of await names(path.join(root, account))) candidates.push(path.join(root, account, name));
    for (const dir of candidates) {
      if (keep.has(dir) || (await busyDirectories()).has(dir)) continue;
      await fs.rm(dir, { recursive: true, force: true });
      removed.push(dir);
    }
    for (const account of await names(root)) await fs.rmdir(path.join(root, account)).catch(() => {});
    const signal = new AbortController().signal;
    // Type check folders a quit or a crash left in the caches that stay (#445 item 24): the link to the clone's
    // node_modules first, then the folder and its worktree entries. Never while a type check runs.
    if (![...typeChecks.values()].some((run) => run.status.state === 'running'))
      for (const dir of keep)
        if (!(await busyDirectories()).has(dir))
          await removeLeftovers(dir, (args) => runGit(dir, args, signal, { lazyFetch: false })).catch((error: unknown) =>
            console.warn('[conflicts] Could not remove a type check folder.', error)
          );
    for (const name of await names(path.join(root, STORES_DIRECTORY))) {
      const store = path.join(root, STORES_DIRECTORY, name);
      await withStore(store, async () => {
        // A session that started since the scan may have just added refs; keep those of every busy session too.
        const live = new Set(borrowed.get(store));
        for (const key of busy) {
          const [, account, id] = /^conflict-draft:(.*):([a-f0-9]{64})$/.exec(key) ?? [];
          if (account && id) live.add(conflictStoreRefPrefix(account, id));
        }
        const refs = (await runGit(store, ['for-each-ref', '--format=%(refname)', 'refs/gnosis/'], signal)).stdout
          .toString('utf8')
          .split('\n')
          .filter(Boolean);
        const stale = refs.filter((ref) => ![...live].some((prefix) => ref.startsWith(prefix)));
        if (stale.length === refs.length && !live.size) {
          await fs.rm(store, { recursive: true, force: true });
          removed.push(store);
        } else if (stale.length)
          await runGit(store, ['update-ref', '--stdin'], signal, {
            input: stale.map((ref) => `delete ${ref}\n`).join(''),
          });
      });
    }
    return { removed };
  }
  return {
    /**
     * Prepares a PR's conflicts in the background: fetch, merge, earlier resolutions, structural merge and the checks,
     * saved as a background draft. Leaves your own draft alone. Undefined while another operation runs for the PR.
     */
    async prepareInBackground(url: string, signal: AbortSignal, files: (count: number) => void = () => {}) {
      const ctx = deps.context();
      if (!ctx.token || !ctx.account) throw new Error('Connect GitHub before resolving conflicts.');
      const key = storageKey(ctx.account, hash(url));
      // Your draft, or a push still to restack: nothing to do, before any work. open() keeps the full rule.
      const saved = deps.storage.read(key) as ConflictSession | undefined;
      if (saved && !saved.background && (saved.status === 'editing' || saved.restack || saved.undoing)) return saved;
      if (busy.has(key) || yours.has(key)) return undefined;
      return asBackground(key, signal, async (yielding) => {
        await maintenance;
        return open(ctx, url, false, false, yielding, () => {}, files);
      });
    },
    /**
     * The cascade preview (#445 item 22): replays the dependent PRs onto the merge commit this draft would push, as the
     * restack after the push would, and says what each would need. A dry run: the merge commit is made locally and
     * never pushed, the private worktree is removed, no ref or branch changes, and no resolution is remembered. It runs
     * as background work, so any request of yours stops it. Undefined while another operation runs for the PR.
     */
    async previewCascade(id: string, version: number, signal: AbortSignal): Promise<CascadePreview | undefined> {
      const ctx = deps.context();
      if (!ctx.token || !ctx.account) throw new Error('Connect GitHub before resolving conflicts.');
      if (!/^[a-f0-9]{64}$/.test(id) || !Number.isSafeInteger(version)) throw new Error('Invalid conflict session.');
      const key = storageKey(ctx.account, id);
      // Another operation holds the PR, or a request of yours is on its way: wait until both are done, then try once.
      await freed(key, signal);
      if (busy.has(key)) return undefined;
      return asBackground(key, signal, async (yielding) => {
        await maintenance;
        const session = sessionFor(ctx, id);
        if (session.version !== version)
          throw new Error(STALE_DRAFT);
        if (session.status !== 'editing') throw new Error('This resolution has already been published.');
        const urls = deps.dependents?.(session.url) ?? [];
        if (!urls.length) return { version, url: session.url, prs: [] };
        const quiet = () => {};
        const tree = await resultTree(ctx, session, yielding, quiet);
        // The merge commit the push would make, with the same tree and parents. Only an object: no ref names it.
        const rootSha = await mergeCommit(ctx, session, tree, 'Preview the cascade\n', yielding);
        await restoreHistory(ctx, session, yielding, quiet, session.headSha);
        const restackDeps = await restackDepsFor(ctx, id, yielding, quiet);
        // Your choices so far carry to the same conflicts, as in the restack. Read, never written.
        const carry = carryList(readCarry(ctx.account, id));
        // A private copy of the resolution memory: the shared lock is held only while it is copied, so your opens and
        // pushes on other PRs of the repository never wait for the replay.
        const restore = await memory.snapshot(memoryScope(session), restackDeps.directory, yielding);
        try {
          const plan = await prepareRestack(session, urls, { ...restackDeps, carry, dryRun: rootSha });
          return { version, url: session.url, prs: cascadeOutcomes(plan, urls) };
        } finally {
          await restore();
        }
      });
    },
    /** The saved draft's version, while it is being edited: the cascade preview restarts only current drafts. */
    /**
     * The saved draft as it is now, while it is being edited, with each file's revision: the view reads it when the type
     * check changed a file without a request of yours (#517). No network, nothing written.
     */
    savedDraft(id: string): ConflictSession | undefined {
      const ctx = deps.context();
      if (!ctx.account || !/^[a-f0-9]{64}$/.test(id)) return undefined;
      const saved = deps.storage.read(storageKey(ctx.account, id)) as ConflictSession | undefined;
      return saved?.status === 'editing' && saved.account === ctx.account ? stamped(structuredClone(saved)) : undefined;
    },
    draftVersion(id: string) {
      const ctx = deps.context();
      if (!ctx.account) return undefined;
      const saved = deps.storage.read(storageKey(ctx.account, id)) as ConflictSession | undefined;
      return saved?.status === 'editing' ? saved.version : undefined;
    },
    /** The saved draft for this PR head, while it is being edited: a background one or yours. */
    draft(url: string, headSha: string) {
      const ctx = deps.context();
      if (!ctx.account) return undefined;
      const { saved } = readDraft(ctx.account, hash(url));
      return saved?.status === 'editing' && saved.headSha === headSha && saved.files.length ? saved : undefined;
    },
    /**
     * Your pushed update while its merge commit is this PR head: the PR header offers Undo this update for it. A push
     * whose dependent PRs were restacked onto it has none.
     */
    pushed(url: string, headSha: string) {
      const ctx = deps.context();
      if (!ctx.account) return undefined;
      const key = storageKey(ctx.account, hash(url));
      const known = pushedCache.get(key);
      if (known?.headSha === headSha) return known.value;
      const { saved } = readDraft(ctx.account, hash(url));
      const value = saved && saved.commitSha === headSha ? undoTarget(saved) : undefined;
      pushedCache.delete(key);
      pushedCache.set(key, { headSha, value });
      // Bounded like the header lines: the oldest PRs go first.
      for (const old of pushedCache.keys()) {
        if (pushedCache.size <= 200) break;
        pushedCache.delete(old);
      }
      return value;
    },
    /** Removes a background draft (the PR moved or merges cleanly now). Your own draft is never removed. */
    async forgetBackground(url: string) {
      const account = deps.context().account;
      if (account) await dropBackground(account, hash(url));
    },
    /** Keeps the newest background drafts, of every account, and removes the others with their caches. */
    /**
     * An Undo or a different option in the workspace (lib/conflict-stats.ts `markChoice`): counted once per conflict,
     * with the flag saved on the draft. Never throws, and nothing waits for it.
     */
    countChoice(choice: ConflictChoice) {
      if (!deps.stats) return;
      const account = deps.context().account;
      if (!account) return;
      const key = storageKey(account, choice.id);
      // A request holds the draft and will write its own copy: the choice waits for the lock (`release`).
      if (busy.has(key)) pendingChoices.set(key, [...(pendingChoices.get(key) ?? []), choice]);
      else saveChoices(key, [choice]);
    },
    /** The PR's type check (#445 item 24), for the connected account. Undefined: off, or not run for this draft. */
    typeCheck(id: string): ConflictTypeCheck | undefined {
      const ctx = deps.context();
      return ctx.account ? typeChecks.get(storageKey(ctx.account, id))?.status : undefined;
    },
    /**
     * The type check as the conflict dialog and the PR header both read it (lib/conflict-verify.ts `typeErrorOf`): its
     * run's status; null when the repository's check is off; undefined when it is on but hasn't run since the app started.
     */
    typeCheckStatus(id: string, repo?: string): ConflictTypeCheck | null | undefined {
      const ctx = deps.context();
      const status = ctx.account ? typeChecks.get(storageKey(ctx.account, id))?.status : undefined;
      if (status) return status;
      repo ??= ctx.account
        ? (deps.storage.read(storageKey(ctx.account, id)) as ConflictSession | undefined)?.baseRepo
        : undefined;
      return repo && deps.typeCheckClone?.(repo) ? undefined : null;
    },
    /** Stops a running type check. Nothing it found is applied. */
    cancelTypeCheck(id: string) {
      const ctx = deps.context();
      if (!ctx.account) return;
      const key = storageKey(ctx.account, id);
      const run = typeChecks.get(key);
      run?.controller.abort();
      // Waiting for your changes: nothing runs yet, so it is stopped here.
      if (run?.status.state === 'waiting') {
        typeCheckLater.get(key)?.();
        typeCheckLater.delete(key);
        run.status = { state: 'cancelled' };
        deps.typeCheckChanged?.(id);
      }
    },
    /**
     * Settings › Local clones changed: a type check whose clone is no longer linked with the check on, or is another
     * folder now, stops at once, and nothing it finds is used.
     */
    typeCheckSettingsChanged() {
      for (const [key, run] of [...typeChecks])
        if (deps.typeCheckClone?.(run.repo) !== run.clone) {
          typeChecks.delete(key);
          run.controller.abort();
          const id = /([a-f0-9]{64})$/.exec(key)?.[1];
          if (id) deps.typeCheckChanged?.(id);
        }
      // Turned off: every draft of a repository without the check loses its demotions, queued ones included.
      for (const name of deps.storage.names?.() ?? []) {
        if (!name.startsWith('conflict-draft:')) continue;
        const saved = deps.storage.read(name) as ConflictSession | null | undefined;
        if (saved && !deps.typeCheckClone?.(saved.baseRepo) && (saved.files.some((f) => f.typeError) || pendingTypeErrors.has(name))) {
          saveTypeErrors(name, { files: [] });
          deps.typeCheckChanged?.(saved.id);
        }
      }
    },
    async trimBackground(keep = deps.backgroundDrafts ?? BACKGROUND_DRAFTS) {
      for (const { account, id } of staleBackground(keep)) await dropBackground(account, id);
    },
    /** Run once after saved data loads. Conflict requests wait for it. */
    maintain() {
      const task = cleanUp();
      maintenance = task.catch((error: unknown) => console.warn('[conflicts] Cache cleanup failed.', error));
      return task;
    },
    /**
     * Asks the selected model about one open conflict (#445 item 6), at most `concurrency` requests at once across every
     * PR (item 7). Nothing is sent for a file that may hold secrets, while the provider is paused, or for a conflict that
     * changed. The reply is read strictly; a replacement that passes waits here until the workspace puts it in the
     * draft with a `model` request, which checks it. The draft is not changed here, so you can decide by hand meanwhile.
     * `cancelModel`, or `signal`, stops the request.
     */
    async askModel(request: ConflictModelRequest, signal?: AbortSignal): Promise<ConflictModelOutcome> {
      validateModelRequest(request);
      const model = deps.model;
      if (!model) return { status: 'skipped', reason: 'No model is set up.' };
      const ctx = deps.context();
      if (!ctx.token || !ctx.account) throw new Error('Connect GitHub before resolving conflicts.');
      const session = sessionFor(ctx, request.id);
      const file = session.files.find((f) => f.path === request.path);
      const refused = modelRefusal(session, file, request.index);
      const probe = file && conflictProbe(file.original, request.index);
      if (refused || !file || !probe) return { status: 'skipped', reason: refused ?? 'This conflict changed.' };
      const target = modelKey(ctx.account, request);
      const fingerprint = hash(probe.block.raw);
      // Asked once per draft: an earlier answer is the answer, without a request.
      const draft = draftKey(ctx.account, session);
      const asked = modelAsked.get(draft) ?? new Map<string, ConflictModelOutcome>();
      modelAsked.set(draft, asked);
      const conflict = JSON.stringify([request.path, fingerprint]);
      const earlier = asked.get(conflict);
      if (earlier && (earlier.status !== 'proposal' || modelResults.has(target))) return earlier;
      const pending = modelPending.get(draft) ?? new Set<string>();
      modelPending.set(draft, pending);
      // Requests running or waiting count toward the cap, at request time and again when the request starts.
      const capped = () =>
        !asked.has(conflict) &&
        asked.size + [...pending].filter((other) => other !== conflict).length >= MODEL_CONFLICTS_PER_SESSION;
      const CAPPED: ConflictModelOutcome = {
        status: 'skipped',
        reason: `Gnosis asks about at most ${MODEL_CONFLICTS_PER_SESSION} conflicts in one PR.`,
      };
      if (capped()) return CAPPED;
      pending.add(conflict);
      modelRequests.get(target)?.abort(new Error('Asked again.'));
      modelResults.delete(target);
      const controller = new AbortController();
      modelRequests.set(target, controller);
      const forward = () => controller.abort(signal?.reason);
      signal?.addEventListener('abort', forward, { once: true });
      try {
        const outcome = await modelQueue(model.concurrency).run(controller.signal, async (live): Promise<ConflictModelOutcome> => {
          if (capped()) return CAPPED;
          // A pause that started while this request waited skips it too.
          const pause = model.paused();
          if (pause) return { status: 'paused', ...pause };
          const definitions = await definitionsFor(file.path, probe.text);
          live.throwIfAborted();
          const built = modelInput(session, file, request.index, definitions);
          if ('reason' in built) return { status: 'skipped', reason: built.reason };
          const timeout = AbortSignal.timeout(model.timeoutMs ?? 180_000);
          let raw: string;
          try {
            raw = await model.generate(
              { systemPrompt: MODEL_SYSTEM_PROMPT, content: modelContent(built.input) },
              AbortSignal.any([live, timeout])
            );
          } catch (error) {
            live.throwIfAborted();
            if (timeout.aborted) return { status: 'failed', reason: `${model.label()} didn’t answer in time.` };
            const paused = model.pauseFrom(error);
            if (paused) return { status: 'paused', ...paused };
            console.warn('[conflicts] The model request failed.', error instanceof Error ? error.message : error);
            return { status: 'failed', reason: `${model.label()} couldn’t propose a resolution.` };
          }
          live.throwIfAborted();
          const reply = parseModelReply(raw);
          if (!reply)
            return { status: 'failed', reason: `${model.label()}’s reply couldn’t be read, so it wasn’t used.` };
          if (reply.status === 'question') return { status: 'question', question: reply.question };
          const checked = checkReplacement(probe.block, reply.replacement, built.input.scope);
          if ('reason' in checked) return { status: 'failed', reason: `${checked.reason} It wasn’t used.` };
          modelResults.set(target, { fingerprint, reply, text: checked.text, by: model.label() });
          return { status: 'proposal' };
        });
        if (outcome.status === 'proposal' || outcome.status === 'question') asked.set(conflict, outcome);
        return outcome;
      } catch (error) {
        if (controller.signal.aborted) return { status: 'cancelled' };
        throw error;
      } finally {
        signal?.removeEventListener('abort', forward);
        if (modelRequests.get(target) === controller) {
          modelRequests.delete(target);
          pending.delete(conflict);
        }
      }
    },
    /** Stops the model request for one conflict, waiting or running, and drops a proposal not used yet. */
    cancelModel(request: ConflictModelRequest) {
      validateModelRequest(request);
      const ctx = deps.context();
      const target = modelKey(ctx.account, request);
      modelRequests.get(target)?.abort(new Error('Cancelled.'));
      modelRequests.delete(target);
      // A proposal not used yet is dropped, so the conflict may be asked about again.
      if (modelResults.delete(target)) {
        const session = deps.storage.read(storageKey(ctx.account, request.id)) as ConflictSession | undefined;
        const block = session?.files.find((f) => f.path === request.path);
        const probe = block && conflictProbe(block.original, request.index);
        if (session && probe)
          modelAsked.get(draftKey(ctx.account, session))?.delete(JSON.stringify([request.path, hash(probe.block.raw)]));
      }
    },
    async run(
      request: ConflictRequest,
      signal: AbortSignal,
      report: (text: string) => void = () => {}
    ): Promise<ConflictReply> {
      validateConflictRequest(request);
      signal.throwIfAborted();
      const ctx = deps.context();
      if (!ctx.token || !ctx.account) throw new Error('Connect GitHub before resolving conflicts.');
      const id = request.kind === 'open' ? hash(request.url) : request.id;
      const key = storageKey(ctx.account, id);
      // Background work on this PR stops for you; only another request of yours makes this one wait.
      // A background run that took the lock while this waited gives way too, and background work waiting for the lock
      // stays back meanwhile (`yours`). A save waits for the request before it (an open from another view of the PR,
      // say) and then goes on from the draft that request left.
      yours.set(key, (yours.get(key) ?? 0) + 1);
      try {
        for (;;) {
          do await yieldToYou(key);
          while (backgroundWork.has(key));
          if (!busy.has(key) || request.kind !== 'save') break;
          // Bounded: a save behind a long request fails as busy, and the view's autosave tries again later.
          const waited = AbortSignal.any([signal, AbortSignal.timeout(deps.saveWait ?? SAVE_WAIT)]);
          await freed(key, waited, false).catch((error: unknown) => {
            if (signal.aborted) throw error;
          });
          if (waited.aborted && !signal.aborted) break;
        }
        if (busy.has(key)) throw new Error('A conflict operation is already running for this PR.');
        busy.add(key);
      } finally {
        yourTurnEnded(key);
      }
      try {
        // Cleanup checks `busy` before each removal; a request that starts later waits for it to finish.
        await maintenance;
        if (request.kind === 'open') {
          // The draft before a fresh merge replaces it, as the open read it: Load latest reuses its counted conflicts.
          let before: ConflictSession | undefined;
          const session = await open(
            ctx,
            request.url,
            !!request.restart,
            !!request.keep,
            signal,
            report,
            undefined,
            deps.stats && request.restart ? (saved) => (before = saved) : undefined
          );
          // A draft prepared in the background becomes yours once you open it: it is no longer replaced or evicted.
          const stored = deps.storage.read(key) as ConflictSession | undefined;
          // The conflicts you see now count as shown, once per conflict (lib/conflict-stats.ts).
          const counted =
            deps.stats && stored?.id === session.id && stored.version === session.version && !session.stale
              ? uncounted(() =>
                  countOpened(
                    before,
                    stored,
                    { restart: !!request.restart, keep: !!request.keep },
                    deps.disabledLanguages?.() ?? [],
                    statsEpoch()
                  )
                )
              : undefined;
          if (stored?.background) {
            delete stored.background;
            await persist(stored);
          } else if (stored && counted?.changed) {
            // Saved with the next write; the open never waits for it.
            write(key, stamped(withTypeErrors(key, stored)));
          }
          if (stored && counted?.changed) session.files = stored.files;
          if (counted) deps.stats?.record(counted.events);
          delete session.background;
          // The opt-in type check runs after the open, never before it returns (#445 item 24).
          startTypeCheck(ctx, session);
          return { session };
        }
        const session = sessionFor(ctx, id);
        // A save that names its file's revision is checked against the file; any other request against the version.
        const refused =
          (request.kind === 'save' ||
            request.kind === 'edit-file' ||
            request.kind === 'undo-edit-file' ||
            request.kind === 'accept-edit-file') &&
          request.base !== undefined
            ? saveRefusal(request, session)
            : request.version !== session.version
              ? STALE_DRAFT
              : undefined;
        if (refused) throw new Error(refused);
        if (
          request.kind === 'restack-prepare' ||
          request.kind === 'restack-publish' ||
          request.kind === 'restack-save' ||
          request.kind === 'restack-continue'
        ) {
          if (session.status !== 'published')
            throw new Error('Publish this PR’s conflict resolution before restacking its dependents.');
          const restackDeps = await restackDepsFor(ctx, id, signal, report);
          if (request.kind === 'restack-prepare') {
            // Your reviewed choices so far, and the paused plan's this one replaces, carry to the same conflicts.
            const previous = session.restack;
            const carry = carryList([
              ...readCarry(ctx.account, id),
              ...(previous?.blocked?.files.filter((file) => file.resolved) ?? []),
            ]);
            writeCarry(ctx.account, id, carry);
            // A failed preparation must not leave an older plan publishable. A paused one is kept, with its worktree,
            // until the new plan is ready, and comes back if preparing fails.
            session.restack = undefined;
            await persist(session);
            try {
              await restoreHistory(ctx, session, signal, report);
              session.dependents = deps.dependents?.(session.url) ?? [];
              await memory.record(memoryScope(session), session.files, signal);
              const repo = await directory(ctx.account, id);
              session.restack = await memory.withRepository(memoryScope(session), repo, () =>
                prepareRestack(session, session.dependents ?? [], { ...restackDeps, carry })
              );
            } catch (error) {
              if (previous?.status === 'blocked') {
                session.restack = previous;
                await persist(session);
              }
              throw error;
            } finally {
              writeCarry(ctx.account, id, carry);
            }
            // The new plan is saved before the paused one's worktree goes, and a failed removal loses neither: startup
            // cleanup removes the directory with the session's cache once nothing needs it.
            if (previous?.status === 'blocked') {
              assertAccount(ctx);
              session.version++;
              await persist(session);
              await abandonWorktree(ctx, id, previous.token).catch((error: unknown) =>
                console.warn('[conflicts] Could not remove a paused restack worktree.', error)
              );
            }
          } else if (request.kind === 'restack-save') {
            const file = session.restack?.blocked?.files.find((file) => file.path === request.path);
            if (
              session.restack?.status !== 'blocked' ||
              !file ||
              file.unsupported ||
              Buffer.byteLength(request.contents) > CONFLICT_FILE_LIMIT
            )
              throw new Error('This paused file cannot be edited.');
            if (request.resolved && markersLeft(file, request.contents))
              throw new Error('Remove the remaining conflict markers first.');
            if (request.resolved) assertChosen(file, request);
            file.result = request.contents;
            file.resolved = request.resolved;
            if (request.picks) file.picks = request.picks.some(Boolean) ? request.picks : undefined;
            if (request.edits) file.edits = request.edits.some(Boolean) ? request.edits : undefined;
            // As for a save: the checks read the draft with your choices, and take back a proposal nobody chose that
            // they no longer Merge beside them.
            await check([file], signal, report);
            if (file.resolved && file.result !== request.contents) file.resolved = false;
          } else if (request.kind === 'restack-continue') {
            if (session.restack?.status !== 'blocked') throw new Error('No restack is paused.');
            await memory.record(memoryScope(session), session.restack.blocked?.files ?? [], signal);
            const carry = readCarry(ctx.account, id);
            try {
              const repo = await directory(ctx.account, id);
              session.restack = await memory.withRepository(memoryScope(session), repo, () =>
                prepareRestack(session, session.dependents ?? [], { ...restackDeps, carry }, true)
              );
            } finally {
              writeCarry(ctx.account, id, carry);
            }
          } else {
            // Every update that needs its tick has it. An update whose replay the checks merged whole needs none.
            const urls = session.restack?.branches.map((branch) => branch.url) ?? [];
            if (
              !session.restack ||
              session.restack.branches.some(
                (branch) => branch.review !== false && !request.reviewed.includes(branch.url)
              ) ||
              new Set(request.reviewed).size !== request.reviewed.length ||
              request.reviewed.some((url) => !urls.includes(url))
            )
              throw new Error('Review every dependent PR update before pushing.');
            await publishRestack(session, request.previewToken, restackDeps);
            writeCarry(ctx.account, id, []);
          }
          assertAccount(ctx);
          session.version++;
          await persist(session);
          return { session };
        }
        if (request.kind === 'undo-publish') {
          await undoPublish(ctx, session, signal, report);
          session.version++;
          await persist(session);
          return { session };
        }
        // A draft whose undo is unsettled can be discarded: that only removes it here.
        if (request.kind === 'discard' && session.undoing) {
          await drop(ctx.account, id);
          return { session };
        }
        if (session.status !== 'editing')
          throw new Error(
            request.kind === 'save' ? SAVE_REFUSALS.pushed : 'This resolution has already been published. Refresh the PR.'
          );
        let baseMoved: BaseMove | undefined;
        if (request.kind === 'discard') {
          await stopTypeCheck(key, id);
          await drop(ctx.account, id);
          return { session };
        }
        if (request.kind === 'save') {
          const file = session.files.find((f) => f.path === request.path);
          if (
            !file ||
            file.unsupported ||
            typeof request.contents !== 'string' ||
            Buffer.byteLength(request.contents) > CONFLICT_FILE_LIMIT
          )
            throw new Error('This file cannot be saved in the conflict editor.');
          if (request.resolved && markersLeft(file, request.contents))
            throw new Error('Remove the remaining conflict markers first.');
          // Your whole-file edit (#503) lasts through a Keep or an edit after it, with its Undo (#533). Only your Reset
          // file or Start from Git's conflict (`reset`, with that draft) ends it: the conflicts are told apart again,
          // before any check of them. A draft whose text only looks like one is still your edit.
          if (file.wholeEdit && request.reset && startsOver(file, request.contents)) delete file.wholeEdit;
          else if (file.wholeEdit && request.contents !== file.result) {
            file.wholeEdit.later = true;
            // Accept my edit was for the draft you chose it on: a changed draft waits for you again.
            delete file.wholeEdit.accepted;
          }
          if (request.resolved) assertChosen(file, request);
          if (file.result !== request.contents) {
            file.source = 'manual';
            file.explanation = undefined;
          }
          // Reset file, Start from Git's conflict, or a draft that no longer holds any line the resolver wrote: its text
          // is no longer the baseline, so a line you type next is never marked as Gnosis's (#445 item 10).
          if (
            file.resolverText !== undefined &&
            (request.contents === file.original ||
              (file.proposals && request.contents === withProposals(file.original, file.proposals)) ||
              !holdsResolverLines(file.resolverText, file.ours, file.theirs, request.contents))
          )
            delete file.resolverText;
          file.result = request.contents;
          file.resolved = request.resolved;
          if (request.picks) file.picks = request.picks.some(Boolean) ? request.picks : undefined;
          if (request.edits) file.edits = request.edits.some(Boolean) ? request.edits : undefined;
        } else if (request.kind === 'edit-file' || request.kind === 'undo-edit-file') {
          const file = session.files.find((f) => f.path === request.path);
          if (!file || file.unsupported) throw new Error('This file cannot be edited in the conflict editor.');
          // An edit back to the file as it was before your first whole-file edit is its Undo: no decision of yours.
          const undo = request.kind === 'undo-edit-file' || request.contents === file.wholeEdit?.result;
          if (undo) {
            // Undo of Edit whole file: the file as it was before your first whole-file edit, Keeps and edits included.
            if (!file.wholeEdit) throw new Error('This file has no whole-file edit to undo.');
            // A later edit goes too: only after you chose Undo again (UNDO_LATER).
            if (request.kind === 'undo-edit-file' && file.wholeEdit.later && !request.confirmed) throw new Error(UNDO_LATER);
            restoreWholeEdit(file, file.wholeEdit);
            keepModelOffers(ctx.account, session, file);
            // Reviewed only while nothing in the restored draft waits for a choice, as Mark reviewed requires.
            if (file.resolved && unchosenOf(file, { contents: file.result }).length) file.resolved = false;
          } else {
            if (Buffer.byteLength(request.contents) > CONFLICT_FILE_LIMIT)
              throw new Error('This file is too large for the conflict editor.');
            // Fail closed: an edit that changes nothing is no decision of yours.
            if (request.contents === file.result) throw new Error('Nothing in the file changed, so nothing was saved.');
            // The state before your first whole-file edit, from this draft, never from the renderer. A later edit says
            // so, and Undo asks before it discards it.
            if (file.wholeEdit) {
              file.wholeEdit.later = true;
              delete file.wholeEdit.accepted;
            } else file.wholeEdit = wholeEditSnapshot({ ...file, ...namedChoices(file, file.result) });
            // A line you type is never marked as the resolver's; the resolver's lines you left keep their mark.
            if (
              file.resolverText !== undefined &&
              !holdsResolverLines(file.resolverText, file.ours, file.theirs, request.contents)
            )
              delete file.resolverText;
            // The whole file is yours: your Keeps and edits per conflict are part of it now (Undo restores them).
            file.result = request.contents;
            file.resolved = false;
            file.source = 'manual';
            file.explanation = undefined;
            file.picks = file.edits = undefined;
          }
        } else if (request.kind === 'accept-edit-file') {
          // Accept my edit (#533): the proposals your whole-file edit left in place in a draft that can't be split into
          // its conflicts become yours as they are, by your explicit choice. Nothing else does that, and the draft
          // doesn't change. It still needs Mark reviewed.
          const file = session.files.find((f) => f.path === request.path);
          if (!file || file.unsupported) throw new Error('This file cannot be edited in the conflict editor.');
          if (!file.wholeEdit) throw new Error('This file has no whole-file edit to accept.');
          const accepted = acceptableConflicts(file, file.result, savedVerdict(file, file.result));
          if (!accepted.length)
            throw new Error('Nothing your edit left waits for Accept my edit. Choose for each conflict on its card.');
          file.wholeEdit.accepted = [...new Set([...(file.wholeEdit.accepted ?? []), ...accepted])].sort((a, b) => a - b);
        } else if (request.kind === 'model') {
          // The model's proposal for one conflict, into that conflict's span only, while it is still open. The checks
          // below run on it; a model proposal is never Merged (lib/conflict-verify.ts).
          const file = session.files.find((f) => f.path === request.path);
          const target = modelKey(ctx.account, request);
          const waiting = modelResults.get(target);
          modelResults.delete(target);
          const segment = file
            ? parseConflicts(file.original).find((s) => s.kind === 'conflict' && s.index === request.index)
            : undefined;
          if (!file || !waiting || segment?.kind !== 'conflict' || hash(segment.block.raw) !== waiting.fingerprint)
            throw new Error('This conflict changed, so the proposal wasn’t used.');
          // The saved draft, not the renderer, says whether the conflict may still take it.
          const refused = modelRefusal(session, file, request.index);
          if (refused) throw new Error(`${refused.replace(/\.$/, '')}, so the proposal wasn’t used.`);
          const spliced = spliceModelProposal(file, request.index, modelProposal(waiting.reply, waiting.text, waiting.by));
          if (!spliced)
            throw new Error(
              file.proposals?.[request.index]
                ? 'This conflict already has a proposal to check, so the new one wasn’t used.'
                : 'You already decided this conflict, so the proposal wasn’t used.'
            );
          // Fail closed: the proposal is offered on the conflict's card, never written into the draft. The conflict keeps
          // its markers until you choose (Use the proposal, a Keep or an edit). spliceModelProposal checked that it fits
          // this conflict's span alone.
          file.proposals = spliced.proposals;
        } else if (request.kind === 'resolve') {
          if (!['mergiraf', 'agent', 'whole-file'].includes(request.engine) || (request.instructions?.length ?? 0) > 10000)
            throw new Error('Invalid resolution request.');
          const files = session.files.filter((f) => !f.unsupported && f.path === request.path);
          if (!files.length) throw new Error('Select an unresolved text file.');
          // A result that replaces your whole-file edit (#503) ends it: its Undo no longer applies.
          const drafts = new Map(files.map((f) => [f, f.result]));
          for (const file of files) {
            if (request.engine === 'whole-file') {
              // "Use this result": the whole-file proposal preparation kept, structural merge's or the move rule's.
              const proposal = file.wholeFile;
              if (!proposal || hasConflictMarkers(proposal.text)) throw new Error('This file has no whole-file proposal.');
              if (proposal.text !== file.result) file.picks = file.edits = undefined;
              file.result = proposal.text;
              file.resolverText = proposal.text;
              file.explanation =
                proposal.source === 'moved'
                  ? 'You used Gnosis’s rule for moved code: it applies one side’s edit where the other side moved the code. Review it before marking the file reviewed.'
                  : proposal.source === 'model'
                    ? `You used ${proposal.by ?? 'the model'}’s result for the whole file. Review it before marking the file reviewed.`
                    : 'You used structural merge’s result for the whole file. Review it before marking the file reviewed.';
              file.source = proposal.source === 'mergiraf' ? 'mergiraf' : proposal.source === 'model' ? 'agent' : 'manual';
              // The draft no longer derives from the per-conflict proposals. The whole-file proposal stays, so Reset
              // file returns to Git's conflicts and the proposal is offered again; so is "Try structural merge again".
              delete file.proposals;
              file.resolved = false;
              continue;
            }
            report(`Proposing a resolution for ${file.path}.`);
            if (request.engine === 'agent') {
              // Every text this request sends is checked, not only the path.
              if (
                isSecretPath(file.path) ||
                [session.title, file.base, file.ours, file.theirs, file.result, request.instructions ?? ''].some(hasSecretText)
              )
                throw new Error(SECRET_FILE);
              if (file.base.length + file.ours.length + file.theirs.length > 220_000)
                throw new Error('This file is too large for agent context. Use the manual editor.');
              const result = await deps.suggest({ session, file, instructions: request.instructions ?? '' }, signal);
              let note = '';
              if (result.contents !== undefined) {
                if (typeof result.contents !== 'string' || Buffer.byteLength(result.contents) > CONFLICT_FILE_LIMIT)
                  throw new Error('The agent returned an invalid file.');
                note = offerSuggestion(file, result.contents, 'model');
              }
              file.explanation = [result.explanation, note].filter(Boolean).join(' ');
              continue;
            } else {
              // Structural merge already ran and left these conflicts open: a retry would throw the unions away, and
              // the dialog never offers one (canRetryStructural). Refused here too (#462).
              if (hasUnion(file))
                throw new Error('Structural merge already ran on this file. Resolve its conflicts here.');
              // Preparation already ran Mergiraf on these three versions and kept its whole-file result. Otherwise it
              // runs again on request, with the full budget, not the first try's. A move rule's proposal is not
              // Mergiraf's result: "Try structural merge again" runs Mergiraf.
              let output = wholeFileFrom(file, 'mergiraf')?.text;
              if (output === undefined) {
                const budget = Math.max(...(deps.structuralTimeouts ?? [5000, 10_000, 30_000]).slice(1));
                const started = structuralNow();
                try {
                  output = await runStructural(
                    ctx,
                    id,
                    { head: session.headBranch, base: session.baseBranch },
                    file,
                    signal,
                    budget
                  );
                } catch (error) {
                  signal.throwIfAborted();
                  if (!(error instanceof Error && error.message.startsWith('The operation timed out'))) throw error;
                }
                // Out of time, Mergiraf falls back to Git's line merge and says nothing, as in mergeStructurally: that
                // output is not its merge. The draft stays as it was, and the note says so.
                if (output === undefined || structuralNow() - started >= budget) {
                  file.structuralNote = 'Structural merge timed out again.';
                  // An older suggestion's words would read as this run's.
                  file.explanation = undefined;
                  continue;
                }
              }
              const note = offerSuggestion(file, output, 'mergiraf');
              file.explanation = [
                hasConflictMarkers(output)
                  ? 'Structural merge left conflicts that need your input.'
                  : 'Structural merge proposed a result. Choose for each conflict before you mark the file reviewed.',
                note,
              ]
                .filter(Boolean)
                .join(' ');
              delete file.structuralNote;
            }
          }
          for (const [file, draft] of drafts) if (file.wholeEdit && file.result !== draft) delete file.wholeEdit;
        } else {
          const digestOf = (tree: string) =>
            hash(`${session.id}:${session.version}:${tree}:${session.headSha}:${session.baseSha}`);
          /** Merges new base commits again. With new conflicts, the user resolves them before anything is pushed. */
          const follow = async (state: PrActionState) => {
            const moved = await followBase(ctx, session, state, signal, report);
            session.version++;
            await persist(session);
            return moved;
          };
          if (request.kind === 'preview') {
            assertReviewed(session);
            const { state, change } = await current(session, ctx);
            const baseMoved = change === 'base-moved' ? await follow(state) : undefined;
            if (baseMoved?.conflicts) return { session, baseMoved };
            const tree = await resultTree(ctx, session, signal, report);
            const patch = (
              await git(ctx, id, ['diff', '--no-ext-diff', '--no-textconv', '--binary', session.headSha, tree], signal)
            ).stdout.toString('utf8');
            const validation = await git(
              ctx,
              id,
              ['diff', '--check', session.headSha, tree],
              signal,
              undefined,
              [0, 2]
            );
            const { parsePatchFiles } = await import('@pierre/diffs');
            return {
              session,
              ...(baseMoved ? { baseMoved } : {}),
              preview: {
                patch,
                token: digestOf(tree),
                validation: validation.stdout.toString('utf8'),
                files: parsePatchFiles(patch).flatMap((p) => p.files),
              },
            };
          }
          // The token proves the user reviewed this draft, so it is checked against the draft as previewed.
          let tree = await resultTree(ctx, session, signal, report);
          if (
            request.previewToken !== digestOf(tree) ||
            typeof request.message !== 'string' ||
            !request.message.trim() ||
            request.message.length > 2000
          )
            throw new Error('Review the complete resolution and enter a commit message before publishing.');
          report('Checking revisions before updating the PR branch.');
          const { state, change } = await current(session, ctx);
          if (change === 'base-moved') {
            // The user's resolutions are unchanged; only commits from the base branch are added to the merge.
            baseMoved = await follow(state);
            if (baseMoved.conflicts) return { session, baseMoved };
            tree = await resultTree(ctx, session, signal, report);
          }
          await memory.record(memoryScope(session), session.files, signal);
          const sha = await mergeCommit(ctx, session, tree, request.message.trim() + '\n', signal);
          assertAccount(ctx);
          // Record the proposed commit before the network write, so reopen can recover an interrupted response.
          session.commitSha = sha;
          await persist(session);
          // A lease checks the exact original head. The new commit has that head as its first parent.
          await git(
            ctx,
            id,
            [
              'push',
              '--porcelain',
              `--force-with-lease=refs/heads/${session.headBranch}:${session.headSha}`,
              remote(session.headRepo),
              `${sha}:refs/heads/${session.headBranch}`,
            ],
            signal
          );
          session.status = 'published';
          session.commitSha = sha;
          if (deps.stats) deps.stats.record(uncounted(() => countPushed(session, statsEpoch())) ?? []);
        }
        if (session.status !== 'published') {
          // Only the file a request changed: Suggest drops its proposals, and a save changes the draft the per-conflict
          // checks read (proposalKey includes it). Checks of an unchanged key are skipped.
          if (changesDraft(request))
            await check(
              session.files.filter((f) => !request.path || f.path === request.path),
              signal,
              report
            );
          signal.throwIfAborted();
          assertAccount(ctx);
        }
        session.version++;
        await persist(session);
        // A changed draft is type checked again once the changes stop (#445 item 24).
        if (changesDraft(request)) draftChanged(ctx, session);
        return { session, ...(baseMoved ? { baseMoved } : {}) };
      } finally {
        release(key);
      }
    },
  };
}

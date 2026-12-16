import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { validateExplanationSnapshot } from '../lib/explanation-snapshot';
import { encryptPayload, exportShareKey, generateShareKey, shareLinkUrl } from '../lib/share-crypto';
import {
  SHARE_EXPIRY_DAYS,
  SHARE_MAX_VERSION_BYTES,
  ShareApiError,
  type ShareClient,
  type ShareDevicePoll,
  type ShareExpiryDays,
  type ShareLinkPreview,
  type ShareSession,
} from '../lib/share-client';
import type { ShareSignInError, ShareSignInReturn } from '../lib/deep-link';
import type { SecureEncryption } from './secure-json-store';
import { SecureStoreLockedError, createSecureJsonStore } from './secure-json-store';
import { prOfUrl, sameRepo, shareCommentBody } from '../lib/share-comment';
import type { TrackUsage } from './usage-events';
import {
  attachableHead,
  explanationArtifactMarkdown,
  type ArtifactExplained,
  type ArtifactStats,
  type AttachedArtifact,
  type AttachFailure,
  type AttachResult,
} from '../lib/pr-artifact-attach';

/**
 * Share link (the explanation's menu) in the main process: the gnosis.to sign-in, and making a link.
 *
 * - **Sign-in:** GitHub through the Worker, with no scopes. First choice is the browser flow
 *   (share/worker/src/web-signin.ts): a PKCE verifier and a `state` that live only in this process's memory, the system
 *   browser, and `gnosis://share-signin` back with a one-time code that only the verifier redeems. The device flow (a
 *   code to enter on GitHub) stays as "Use a code instead". The Worker's session (access and refresh tokens) is kept
 *   encrypted with the system keychain (safeStorage), as the GitHub token is, and never goes to the renderer, its
 *   preferences or the logs. The app's GitHub token is never sent.
 * - **A link:** the snapshot is checked, encrypted under a new random key (lib/share-crypto.ts), and uploaded. The key
 *   goes only into the link's fragment and into this device's encrypted list of links, with the link's delete token,
 *   title and repositories, so the Settings list can rebuild the link and delete it after sign-out. The server sees
 *   only ciphertext, and the preview text only when the user opts in.
 * - **Fail closed:** the link is shown only after the Worker confirmed it and the key was saved here. If the key can't
 *   be saved, the new link is deleted again.
 */

export interface ShareStatus {
  signedIn: boolean;
  login: string | null;
  /** Why the saved sign-in can't be read; Reset forgets it. */
  error?: string;
  /** The sign-in and links are kept without keychain encryption (an unsigned build's own files; src/secure-json-store.ts). */
  plaintext?: boolean;
}

export interface ShareSignInPrompt {
  id: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
}

/** A browser sign-in in progress: the dialog waits on it until GitHub sends the user back, or it times out. */
export interface ShareWebSignIn {
  id: string;
  expiresAt: number;
}

export interface ShareLinkOptions {
  /**
   * Whether the dialog will post the link as a PR comment. Only for the anonymous `share_link_created` event; the
   * comment itself is posted separately (`postLinkComment`).
   */
  comment?: boolean;
  expiresInDays: ShareExpiryDays;
  preview: ShareLinkPreview | null;
}

/** One link this device made: what rebuilds its URL and deletes it. Stored encrypted only. */
export interface StoredShareLink {
  id: string;
  key: string;
  deleteToken: string;
  title: string;
  repos: string[];
  createdAt: number;
  expiresAt: number | null;
  /** The gnosis.to account (GitHub user id) that made it: its list tells whether the link still exists. */
  owner?: number;
  /** The PR comment that posted this link, if one did: Delete offers to delete it too. */
  comment?: ShareLinkComment;
}

/**
 * The PR artifact (Attach to PR) this device last wrote on a PR, and the link it points to. Kept apart from the links,
 * so it outlives a deleted link: the dialog still offers to update the artifact.
 */
export interface StoredArtifact extends AttachedArtifact {
  repo: string;
  pr: number;
  linkId: string;
}

/** A PR artifact to delete: its PR and number. */
export interface ShareLinkArtifact {
  repo: string;
  pr: number;
  number: number;
}

function parseArtifacts(value: unknown): StoredArtifact[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is StoredArtifact => {
    const a = item as Partial<StoredArtifact> | null;
    return !!a && typeof a.repo === 'string' && typeof a.pr === 'number' && typeof a.number === 'number' && typeof a.url === 'string' && typeof a.headSha === 'string' && typeof a.linkId === 'string';
  });
}

/** Attach to PR's options from the renderer, checked as untrusted input. */
export interface AttachOptions {
  /** The user chose to attach for the explained commit although the PR moved since. */
  allowOlder?: boolean;
  stats?: ArtifactStats;
  /** The model the explanation was written with, for the state line. */
  model?: string;
}

function checkAttachOptions(value: unknown): AttachOptions {
  const options = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const raw = options.stats as Record<string, unknown> | undefined;
  const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  const stats = raw && count(raw.files) && count(raw.additions) && count(raw.deletions) ? { files: raw.files as number, additions: raw.additions as number, deletions: raw.deletions as number } : undefined;
  const model = typeof options.model === 'string' ? options.model.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  return { allowOlder: options.allowOlder === true, ...(stats ? { stats } : {}), ...(model ? { model } : {}) };
}

/** A PR comment that holds a link: its PR (`owner/name` and number) and GitHub's comment id. */
export interface ShareLinkComment {
  repo: string;
  pr: number;
  id: number;
}

/** One row of Settings › Shared links. No key: Copy link asks for the URL on its own. */
export interface SharedLinkRow {
  id: string;
  title: string;
  repos: string[];
  createdAt: number | null;
  expiresAt: number | null;
  expired: boolean;
  /** The owner-only view count, when gnosis.to gave the list. */
  views: number | null;
  /** Whether this device has the link's key, so its full URL can be rebuilt. */
  hasKey: boolean;
  /** Whether a PR comment posted this link (Delete can delete it too). */
  hasComment: boolean;
  /** Whether a PR artifact (Attach to PR) links to it (Delete can delete it too). */
  hasArtifact?: boolean;
  /** This account's link that gnosis.to's list doesn't have: kept, with its key, until a delete says it's gone. */
  notFound?: boolean;
}

export interface SharedLinksList {
  signedIn: boolean;
  login: string | null;
  rows: SharedLinkRow[];
  /** Why this device's list of links can't be read (the keychain refused it); the rows are then gnosis.to's only. */
  localError?: string;
  /** Why gnosis.to's list could not be read; the rows are then this device's only. */
  error?: string;
}

export interface ShareLinkResult {
  id: string;
  url: string;
  expiresAt: number | null;
  /** Once: older links' keys couldn't be read on this device, and were set aside. */
  notice?: string;
}

const PREVIEW_TITLE_MAX = 200;
const PREVIEW_SUMMARY_MAX = 300;
/** A link this young may not be in gnosis.to's list yet, so a missing one isn't flagged. */
const NOT_LISTED_GRACE_MS = 10 * 60 * 1000;
/** The longest wait between sign-in polls while gnosis.to can't be reached. */
const MAX_POLL_BACKOFF_MS = 60_000;
/** How long a browser sign-in waits for GitHub to send the user back (the Worker keeps it as long). */
export const WEB_SIGNIN_MS = 10 * 60_000;
/** An access token this close to expiry is refreshed before use. */
const REFRESH_MARGIN_MS = 60_000;

/** Compares two states in time that depends only on their length. */
function sameState(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index++) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

/** What the dialog says when gnosis.to sends a browser sign-in back with an error. */
const RETURN_MESSAGES: Record<ShareSignInError, string> = {
  denied: 'The sign-in was cancelled on GitHub.',
  expired: 'The sign-in took too long. Start again.',
  rate_limited: 'Too many sign-ins from this network in the last hour. Try again later.',
  misconfigured: 'gnosis.to can’t sign in with the browser right now. Use a code instead.',
  github_error: 'GitHub didn’t finish the sign-in. Try again, or use a code instead.',
  failed: 'The sign-in didn’t finish. Try again, or use a code instead.',
};

const signInAgain = () => new ShareApiError('unauthorized', 'Sign in to gnosis.to again.');

/** The link options from the renderer, checked as untrusted input. Preview text must be one line and in bounds. */
export function checkShareOptions(value: unknown): ShareLinkOptions {
  const options = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const days = options.expiresInDays ?? null;
  if (days !== null && !SHARE_EXPIRY_DAYS.includes(days as never)) throw new Error('Choose an expiry of 7, 30 or 90 days, or none.');
  const raw = options.preview;
  if (raw === undefined || raw === null) return { expiresInDays: days as ShareExpiryDays, preview: null };
  const preview = raw as Record<string, unknown>;
  const title = typeof preview.title === 'string' ? preview.title.replace(/\s+/g, ' ').trim() : '';
  const summary = typeof preview.summary === 'string' ? preview.summary.replace(/\s+/g, ' ').trim() : '';
  if (!title || Array.from(title).length > PREVIEW_TITLE_MAX) throw new Error(`The preview title needs 1 to ${PREVIEW_TITLE_MAX} characters.`);
  if (Array.from(summary).length > PREVIEW_SUMMARY_MAX) throw new Error(`The preview summary can have up to ${PREVIEW_SUMMARY_MAX} characters.`);
  return { expiresInDays: days as ShareExpiryDays, preview: summary ? { title, summary } : { title } };
}

function parseSession(value: unknown): ShareSession | null {
  if (value === null || typeof value !== 'object') return null;
  const session = value as ShareSession;
  return typeof session.accessToken === 'string' &&
    typeof session.refreshToken === 'string' &&
    typeof session.accessTokenExpiresAt === 'number' &&
    typeof session.account?.login === 'string'
    ? session
    : null;
}

function parseLinks(value: unknown): StoredShareLink[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (link): link is StoredShareLink =>
      typeof link === 'object' &&
      link !== null &&
      typeof (link as StoredShareLink).id === 'string' &&
      typeof (link as StoredShareLink).key === 'string' &&
      typeof (link as StoredShareLink).deleteToken === 'string'
  );
}

export function createShareService(deps: {
  client: ShareClient;
  /** The Worker origin links are made on (the client's). */
  linkOrigin: string;
  encryption: SecureEncryption;
  sessionFile: string;
  linksFile: string;
  /** Where the attached PR artifacts are remembered; next to `linksFile` by default. */
  artifactsFile?: string;
  /** This Gnosis's version, written into the snapshot here rather than trusted from the renderer. */
  version: string;
  /** Opens the system browser (shell.openExternal), for the browser sign-in. */
  openBrowser?: (url: string) => Promise<void>;
  /** Posts a top-level PR comment through the app's comment path; GitHub's id for it. */
  postComment?: (prUrl: string, body: string) => Promise<{ commentId?: number }>;
  /** The id of the signed-in user's top-level comment on the PR whose text contains `needle`, if there is one. */
  findComment?: (prUrl: string, needle: string) => Promise<number | undefined>;
  /** Copies text to the system clipboard (main process), so no IPC answer carries a link's key. */
  copyText?: (text: string) => void;
  /** Deletes a PR comment through the app's GitHub client. */
  deleteComment?: (comment: ShareLinkComment) => Promise<void>;
  /** Writes the PR's "Gnosis explanation" artifact through the app's GitHub client (src/pr-artifact-publish.ts). */
  publishArtifact?: (input: { prUrl: string; body: string; explained: ArtifactExplained; allowOlder?: boolean; known?: boolean }) => Promise<({ ok: true; created: boolean } & AttachedArtifact) | AttachFailure>;
  /** Deletes a PR artifact by number through the app's GitHub client. */
  deleteArtifact?: (artifact: ShareLinkArtifact) => Promise<void>;
  /** Anonymous usage events (src/usage-events.ts); the app's tracker sends them only while analytics is on. */
  track?: TrackUsage;
  now?: () => number;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}) {
  const now = deps.now ?? Date.now;
  const track: TrackUsage = deps.track ?? (() => {});
  const wait = deps.wait ?? ((ms, signal) => delay(ms, undefined, { signal }));
  const sessions = createSecureJsonStore<ShareSession | null>(deps.sessionFile, deps.encryption, {
    empty: () => null,
    parse: parseSession,
    what: 'gnosis.to sign-in',
  });
  const links = createSecureJsonStore<StoredShareLink[]>(deps.linksFile, deps.encryption, {
    empty: () => [],
    parse: parseLinks,
    what: 'shared links',
  });
  const artifacts = createSecureJsonStore<StoredArtifact[]>(deps.artifactsFile ?? deps.linksFile.replace(/(\.enc)?$/, '-artifacts.enc'), deps.encryption, {
    empty: () => [],
    parse: parseArtifacts,
    what: 'attached PR artifacts',
  });
  /**
   * The remembered artifacts. A file the keychain can't open (or decrypt) is set aside and logged, as the links' list
   * is, so Attach and Update keep working; only the "Update" labels of older attaches are lost. Other read errors read as
   * none.
   */
  async function loadArtifacts(): Promise<StoredArtifact[]> {
    try {
      return await artifacts.load();
    } catch (error) {
      if (!(error instanceof SecureStoreLockedError)) return [];
      console.warn('[share] The attached PR artifacts list could not be read; setting it aside.');
      await artifacts.setAside().catch(() => {});
      return [];
    }
  }
  /** Changes the remembered artifacts; a failure is logged, never thrown: the artifact itself is on GitHub. */
  async function changeArtifacts(change: (list: StoredArtifact[]) => StoredArtifact[]): Promise<void> {
    await loadArtifacts();
    await artifacts.update(change).catch((error: unknown) => console.warn(`[share] Couldn’t save the attached PR artifacts: ${error instanceof Error ? error.message : String(error)}`));
  }
  const artifactOf = (list: StoredArtifact[], repo: string, pr: number) => list.find((item) => sameRepo(item.repo, repo) && item.pr === pr);

  const plaintext = () => !!deps.encryption.allowPlaintext;

  let flow: { id: string; controller: AbortController; deviceCode: string; expiresAt: number; interval: number; completion?: Promise<ShareStatus> } | undefined;
  /** The browser sign-in: its verifier and state never leave this process, except the verifier to gnosis.to once. */
  let web:
    | {
        id: string;
        state: string;
        verifier: string;
        expiresAt: number;
        controller: AbortController;
        returned: boolean;
        arrive: (link: ShareSignInReturn) => void;
        arrived: Promise<ShareSignInReturn>;
        completion?: Promise<ShareStatus>;
      }
    | undefined;
  let refreshing: Promise<ShareSession> | undefined;

  function cancel(id?: string) {
    if (flow && (!id || flow.id === id)) {
      flow.controller.abort();
      flow = undefined;
    }
    if (web && (!id || web.id === id)) {
      web.controller.abort();
      web = undefined;
    }
  }
  const signedIn = (login: string): ShareStatus => ({ signedIn: true, login, ...(plaintext() ? { plaintext: true } : {}) });

  /**
   * A pair refreshed while it could not be saved: used until a save works, so a new pair is never lost (the old
   * refresh token is spent once gnosis.to issued it).
   */
  let unsaved: ShareSession | undefined;
  const stored = async (): Promise<ShareSession | null> => unsaved ?? (await sessions.load());
  const save = async (next: ShareSession) => {
    unsaved = next;
    await sessions.update(() => next, { readCurrent: false });
    if (unsaved === next) unsaved = undefined;
  };
  const forget = async () => {
    unsaved = undefined;
    await sessions.clear();
  };

  /** A usable access token: the saved one, or a new pair from the refresh token. */
  async function session(): Promise<ShareSession> {
    const current = await stored();
    if (!current) throw signInAgain();
    if (current.accessTokenExpiresAt - REFRESH_MARGIN_MS > now()) return current;
    return refresh(current);
  }
  /**
   * A new pair for `refused`, one refresh at a time. If another call already replaced the pair, that one is used. A
   * refused refresh signs out only if its refresh token is still the stored one.
   */
  function refresh(refused: ShareSession): Promise<ShareSession> {
    refreshing ??= (async () => {
      const latest = await stored().catch(() => null);
      if (latest && latest.accessToken !== refused.accessToken && latest.accessTokenExpiresAt - REFRESH_MARGIN_MS > now()) return latest;
      const from = latest ?? refused;
      let next: ShareSession;
      try {
        next = await deps.client.refresh(from.refreshToken);
      } catch (error) {
        // The refresh token is spent or revoked: the user signs in again, unless another pair replaced it meanwhile.
        if (error instanceof ShareApiError && error.status === 401) {
          const after = await stored().catch(() => null);
          if (!after || after.refreshToken === from.refreshToken) await forget();
          throw signInAgain();
        }
        throw error;
      }
      // Kept in memory if the save fails, so the new pair still works this session.
      await save(next).catch(() => {});
      return next;
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  }
  /** Runs an authenticated call, refreshing once if the access token was refused. */
  async function authed<T>(run: (accessToken: string) => Promise<T>): Promise<T> {
    const current = await session();
    try {
      return await run(current.accessToken);
    } catch (error) {
      if (!(error instanceof ShareApiError) || error.status !== 401) throw error;
    }
    try {
      return await run((await refresh(current)).accessToken);
    } catch (error) {
      // Refused even with a new pair: the account's sessions ended. The UI reads signed out.
      if (error instanceof ShareApiError && error.status === 401) {
        await forget().catch(() => {});
        throw signInAgain();
      }
      throw error;
    }
  }

  return {
    /** Signed in or not, or why the saved sign-in can't be read (the keychain refused it). */
    async status(): Promise<ShareStatus> {
      try {
        const current = await stored();
        return { signedIn: !!current, login: current?.account.login ?? null, ...(plaintext() ? { plaintext: true } : {}) };
      } catch (error) {
        return { signedIn: false, login: null, error: error instanceof Error ? error.message : String(error) };
      }
    },

    /** Forgets a saved sign-in that can't be read, so the user can sign in again. Links and their keys stay. */
    async resetSignIn(): Promise<void> {
      cancel();
      await forget();
    },

    async beginSignIn(): Promise<ShareSignInPrompt> {
      cancel();
      const controller = new AbortController();
      const id = randomUUID();
      const start = await deps.client.startDevice(controller.signal);
      if (controller.signal.aborted) throw new Error('The sign-in was cancelled.');
      const expiresAt = now() + Math.min(start.expiresIn, 1800) * 1000;
      flow = { id, controller, deviceCode: start.deviceCode, expiresAt, interval: Math.max(5, start.interval) * 1000 };
      return { id, userCode: start.userCode, verificationUri: start.verificationUri, expiresAt };
    },

    /** Polls until the user approves on GitHub; saves the session. One poll loop per sign-in, however often asked. */
    completeSignIn(id: string): Promise<ShareStatus> {
      const active = flow;
      if (!active || active.id !== id) return Promise.reject(new Error('This sign-in is no longer active. Start again.'));
      active.completion ??= (async () => {
        const cancelled = () => active.controller.signal.aborted || flow !== active;
        try {
          while (now() < active.expiresAt) {
            await wait(Math.min(active.interval, Math.max(0, active.expiresAt - now())), active.controller.signal);
            if (cancelled()) throw new Error('The sign-in was cancelled.');
            if (now() >= active.expiresAt) break;
            let poll: ShareDevicePoll;
            try {
              poll = await deps.client.pollDevice(active.deviceCode, active.controller.signal);
            } catch (error) {
              if (cancelled()) throw error;
              // gnosis.to asked to wait: as long as it said, or longer than before.
              if (error instanceof ShareApiError && error.code === 'rate_limited') {
                active.interval = Math.max(active.interval + 5000, error.retryAfterMs ?? 0);
                continue;
              }
              // A dropped connection or a server error: keep trying, less often, until the code expires.
              if (error instanceof ShareApiError && (error.code === 'network' || error.status >= 500)) {
                active.interval = Math.min(active.interval * 2, MAX_POLL_BACKOFF_MS);
                continue;
              }
              throw error;
            }
            if (cancelled()) throw new Error('The sign-in was cancelled.');
            if (poll.status === 'pending') {
              active.interval = Math.max(active.interval, poll.interval * 1000);
              continue;
            }
            if (poll.status === 'slow_down') {
              active.interval = Math.max(active.interval + 5000, poll.interval * 1000);
              continue;
            }
            if (poll.status !== 'signed_in') continue;
            const signed = poll.session;
            // A saved sign-in the keychain no longer opens is replaced, not read. Nothing is kept in memory if the
            // save fails: the sign-in failed.
            await sessions.update(() => signed, { readCurrent: false });
            // Cancelled while it saved: the user said no, so the new sign-in is not kept.
            if (cancelled()) {
              await forget().catch(() => {});
              throw new Error('The sign-in was cancelled.');
            }
            track({ name: 'share_signin', props: { method: 'code' } });
            return signedIn(signed.account.login);
          }
          throw new ShareApiError('expired', 'The sign-in code expired. Start again.');
        } catch (error) {
          if (active.controller.signal.aborted) throw new Error('The sign-in was cancelled.');
          throw error;
        } finally {
          if (flow === active) flow = undefined;
        }
      })();
      return active.completion;
    },

    /**
     * How Sign in with GitHub runs: in the browser when this build can open one and receive gnosis:// (packaged), and
     * gnosis.to has its client secret; otherwise with a code. Asked each time, so a secret set later takes effect.
     */
    async signInMethod(): Promise<'web' | 'code'> {
      if (!deps.openBrowser) return 'code';
      try {
        return (await deps.client.signInMethods()).web ? 'web' : 'code';
      } catch {
        // gnosis.to can't say: the code flow reports its own errors.
        return 'code';
      }
    },

    /**
     * Starts the browser sign-in: a new PKCE pair and state, then the system browser at gnosis.to, which sends the user
     * to GitHub and back to `gnosis://share-signin`. After the first approval GitHub returns at once.
     */
    async beginWebSignIn(): Promise<ShareWebSignIn> {
      cancel();
      if (!deps.openBrowser) throw new Error('This build can’t open the browser to sign in. Use a code instead.');
      const verifier = randomBytes(32).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      let arrive: (link: ShareSignInReturn) => void = () => {};
      const arrived = new Promise<ShareSignInReturn>((resolve) => (arrive = resolve));
      const active = {
        id: randomUUID(),
        state: randomBytes(32).toString('base64url'),
        verifier,
        expiresAt: now() + WEB_SIGNIN_MS,
        controller: new AbortController(),
        returned: false,
        arrive,
        arrived,
      };
      // Pending before the browser opens, so a quick return finds it.
      web = active;
      try {
        await deps.openBrowser(deps.client.webSignInUrl(challenge, active.state));
      } catch (error) {
        if (web === active) web = undefined;
        throw error;
      }
      return { id: active.id, expiresAt: active.expiresAt };
    },

    /**
     * A `gnosis://share-signin` link from the OS. Used only when its state matches the pending browser sign-in, and only
     * once; anything else is ignored. True when it was used.
     */
    receiveWebSignIn(link: ShareSignInReturn): boolean {
      const active = web;
      if (!active || active.returned || now() >= active.expiresAt || !sameState(link.state, active.state)) return false;
      active.returned = true;
      active.arrive(link);
      return true;
    },

    /** Waits for the browser sign-in to come back, then trades its code for a session and saves it. 10 minutes at most. */
    completeWebSignIn(id: string): Promise<ShareStatus> {
      const active = web;
      if (!active || active.id !== id) return Promise.reject(new Error('This sign-in is no longer active. Start again.'));
      active.completion ??= (async () => {
        const signal = active.controller.signal;
        const timer = new AbortController();
        const cancelledError = () => new Error('The sign-in was cancelled.');
        try {
          if (signal.aborted) throw cancelledError();
          const cancelled = new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(cancelledError()), { once: true }));
          const timedOut = wait(Math.max(0, active.expiresAt - now()), AbortSignal.any([signal, timer.signal])).then(() => {
            throw new ShareApiError('expired', 'GitHub didn’t send you back to Gnosis within 10 minutes. Try again, or use a code instead.');
          });
          const link = await Promise.race([active.arrived, cancelled, timedOut]);
          timer.abort();
          if ('error' in link) throw new ShareApiError(link.error, RETURN_MESSAGES[link.error]);
          const session = await deps.client.exchangeWebCode(link.code, active.verifier, signal);
          if (signal.aborted || web !== active) throw cancelledError();
          // As the device flow: a saved sign-in the keychain no longer opens is replaced, not read.
          await sessions.update(() => session, { readCurrent: false });
          // Cancelled while it saved: the user said no, so the new sign-in is not kept.
          if (signal.aborted || web !== active) {
            await forget().catch(() => {});
            throw cancelledError();
          }
          track({ name: 'share_signin', props: { method: 'browser' } });
          return signedIn(session.account.login);
        } catch (error) {
          if (signal.aborted) throw cancelledError();
          throw error;
        } finally {
          timer.abort();
          if (web === active) web = undefined;
        }
      })();
      return active.completion;
    },

    cancelSignIn: cancel,

    /** Ends every session of the account on gnosis.to (best effort) and forgets it here. Links and their keys stay. */
    async signOut(): Promise<void> {
      cancel();
      // With a fresh access token, so gnosis.to ends every session of the account; forgotten here whatever it says.
      try {
        if (await stored().catch(() => null)) await authed((token) => deps.client.signOut(token));
      } catch {
        // Offline or refused: the session is still forgotten here.
      } finally {
        await forget();
      }
    },

    async createLink(value: unknown, rawOptions: unknown, repos: readonly string[]): Promise<ShareLinkResult> {
      const options = checkShareOptions(rawOptions);
      const checked = validateExplanationSnapshot(value);
      if (!checked.ok) throw new Error(`The explanation could not be shared: ${checked.error}.`);
      const snapshot = { ...checked.snapshot, meta: { ...checked.snapshot.meta, gnosisVersion: deps.version } };
      const key = await generateShareKey();
      const envelope = await encryptPayload(snapshot, key);
      const bytes = Buffer.byteLength(JSON.stringify(envelope));
      if (bytes > SHARE_MAX_VERSION_BYTES)
        throw new ShareApiError('too_large', `This explanation is ${Math.ceil(bytes / 1024 / 1024)} MB encrypted, and a link holds up to 10 MB. Try sharing it without code.`);
      const keyText = await exportShareKey(key);
      // The list the key goes into must open before anything is uploaded. One the keychain can't open is set aside,
      // not deleted, and a new one starts, so sharing works again; the user is told once.
      let notice: string | undefined;
      try {
        await links.load();
      } catch (error) {
        if (!(error instanceof SecureStoreLockedError)) throw error;
        await links.setAside();
        notice = 'The keys of links made before couldn’t be read on this computer, so they were set aside. New links work as usual.';
      }
      const created = await authed((token) => deps.client.createLink(token, { envelope, expiresInDays: options.expiresInDays, preview: options.preview }));
      const owner = (await stored().catch(() => null))?.account.id;
      const record: StoredShareLink = {
        id: created.id,
        key: keyText,
        deleteToken: created.deleteToken,
        title: snapshot.meta.title,
        repos: [...new Set(repos.filter((repo) => typeof repo === 'string'))].slice(0, 50),
        createdAt: now(),
        expiresAt: created.expiresAt,
        ...(owner === undefined ? {} : { owner }),
      };
      try {
        await links.update((current) => [...current.filter((link) => link.id !== record.id), record]);
      } catch (error) {
        // Without its key here the link could never be listed or copied again: take it down rather than keep it.
        await deps.client.deleteLink(created.id, { deleteToken: created.deleteToken }).catch(() => {});
        throw error;
      }
      track({
        name: 'share_link_created',
        props: {
          expiry: options.expiresInDays ?? 'never',
          preview: options.preview !== null,
          commentRequested: typeof rawOptions === 'object' && rawOptions !== null && (rawOptions as { comment?: unknown }).comment === true,
        },
      });
      return { id: created.id, url: shareLinkUrl(deps.linkOrigin, created.id, keyText), expiresAt: created.expiresAt, ...(notice ? { notice } : {}) };
    },

    /** The links this device made, with their keys. Main process only. */
    storedLinks: () => links.load(),

    /**
     * Settings › Shared links: the account's links from gnosis.to when signed in, with titles and keys from this
     * device, and the links this device made that gnosis.to did not list (signed out, or made with another account).
     */
    async listLinks(): Promise<SharedLinksList> {
      // A list the keychain can't open: gnosis.to's links still show, and can still be deleted.
      let local: StoredShareLink[] = [];
      let localError: string | undefined;
      try {
        local = await links.load();
      } catch (e) {
        if (!(e instanceof SecureStoreLockedError)) throw e;
        localError = e.message;
      }
      const current: ShareSession | null = await stored().catch(() => null);
      let remote: Awaited<ReturnType<ShareClient['listLinks']>> | undefined;
      let error: string | undefined;
      if (current) {
        try {
          remote = await authed((token) => deps.client.listLinks(token));
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
      }
      const linked = new Set((await loadArtifacts()).map((item) => item.linkId));
      const byId = new Map(local.map((link) => [link.id, link]));
      const rows: SharedLinkRow[] = (remote ?? []).map((link) => {
        const mine = byId.get(link.id);
        byId.delete(link.id);
        return {
          id: link.id,
          title: mine?.title ?? link.previewTitle ?? 'Untitled link',
          repos: mine?.repos ?? [],
          createdAt: link.createdAt ?? mine?.createdAt ?? null,
          expiresAt: link.expiresAt,
          expired: link.expired,
          views: link.views,
          hasKey: !!mine,
          hasComment: !!mine?.comment,
          ...(linked.has(link.id) ? { hasArtifact: true } : {}),
        };
      });
      // gnosis.to listed this account's links. One of them it doesn't list is marked, never forgotten: only a delete's
      // own "gone" forgets a link. A link made in the last 10 minutes may not be listed yet.
      const account = current?.account.id;
      const notListed = new Set<string>();
      if (remote && account !== undefined) {
        for (const link of byId.values()) if (link.owner === account && now() - link.createdAt > NOT_LISTED_GRACE_MS) notListed.add(link.id);
        // Links listed for this account that this device kept without an owner (made before it was recorded).
        const listed = new Set(remote.map((link) => link.id));
        const unowned = local.filter((link) => link.owner === undefined && listed.has(link.id)).map((link) => link.id);
        if (unowned.length) await links.update((list) => list.map((link) => (unowned.includes(link.id) ? { ...link, owner: account } : link))).catch(() => {});
      }
      for (const link of byId.values())
        rows.push({
          id: link.id,
          title: link.title,
          repos: link.repos,
          createdAt: link.createdAt,
          expiresAt: link.expiresAt,
          expired: link.expiresAt !== null && link.expiresAt <= now(),
          views: null,
          hasKey: true,
          hasComment: !!link.comment,
          ...(linked.has(link.id) ? { hasArtifact: true } : {}),
          ...(notListed.has(link.id) ? { notFound: true } : {}),
        });
      rows.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      // A refused refresh signed the user out while listing.
      const after: ShareSession | null = current ? await stored().catch(() => null) : null;
      return { signedIn: !!after, login: after?.account.login ?? null, rows, ...(localError ? { localError } : {}), ...(error ? { error } : {}) };
    },

    /**
     * Copies a link's full URL to the clipboard, here in the main process: no IPC answer carries the key. It is on the
     * system clipboard afterwards, as any copied link is.
     */
    async copyLink(id: string): Promise<void> {
      if (!deps.copyText) throw new Error('The clipboard is not available.');
      deps.copyText(await this.linkUrl(id));
    },

    /**
     * Posts a made link as a comment on the PR, with the full link, and keeps the comment's id with the link so Delete
     * can delete it too. Only for a link this device made, so never before gnosis.to confirmed the upload.
     */
    async postLinkComment(id: string, prUrl: string, options: { retry?: boolean } = {}): Promise<{ commentId: number }> {
      const pr = prOfUrl(prUrl);
      if (!pr) throw new Error('This explanation is not of a GitHub PR.');
      const link = (await links.load()).find((item) => item.id === id);
      if (!link) throw new Error('The link key is not on this device.');
      // Only on a PR of the explanation's own repositories.
      if (!link.repos.some((repo) => sameRepo(repo, pr.repo))) throw new Error('This link is not of this PR’s repository.');
      // Posted already: never twice.
      if (link.comment && sameRepo(link.comment.repo, pr.repo) && link.comment.pr === pr.number) return { commentId: link.comment.id };
      if (!deps.postComment) throw new Error('GitHub is not available.');
      const keep = async (commentId: number) => {
        // Said, not swallowed: without the id, Delete can't offer to delete the comment. Retry finds and keeps it.
        try {
          await links.update((list) => list.map((item) => (item.id === id ? { ...item, comment: { repo: pr.repo, pr: pr.number, id: commentId } } : item)));
        } catch (error) {
          throw new Error(`The comment was posted, but Gnosis couldn’t keep its id: ${error instanceof Error ? error.message : String(error)}`);
        }
        // Once per comment: a retry that adopts the comment counts it only if the first try didn't get this far.
        track({ name: 'share_comment_posted' });
        return { commentId };
      };
      // A retry after a failure that may have posted anyway: your comment on the PR with this link is adopted. If
      // that can't be checked, the retry fails rather than risk a second comment.
      if (options.retry) {
        if (!deps.findComment) throw new Error('Gnosis can’t check the PR’s comments.');
        let found: number | undefined;
        try {
          found = await deps.findComment(prUrl, `/e/${link.id}#`);
        } catch (error) {
          throw new Error(`Couldn’t check whether the comment was already posted: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (found) return keep(found);
      }
      const { commentId } = await deps.postComment(prUrl, shareCommentBody(shareLinkUrl(deps.linkOrigin, link.id, link.key)));
      if (!commentId) throw new Error('GitHub didn’t confirm the comment.');
      return keep(commentId);
    },

    /**
     * Attach to PR: the explanation's summary as the PR's "Gnosis explanation" artifact, with this device's link to it
     * (key included). Only for a link of this PR's repository, and a snapshot of this one PR with its full head commit.
     * The artifact is remembered with the link, so the dialog can offer to update it.
     */
    async attachArtifact(id: string, prUrl: string, value: unknown, rawOptions: unknown): Promise<AttachResult> {
      const options = checkAttachOptions(rawOptions);
      const pr = prOfUrl(prUrl);
      if (!pr) throw new Error('This explanation is not of a GitHub PR.');
      const checked = validateExplanationSnapshot(value);
      if (!checked.ok) throw new Error(`The explanation could not be attached: ${checked.error}.`);
      const snapshot = checked.snapshot;
      const head = attachableHead(snapshot);
      const of = snapshot.meta.prs[0];
      if (!head || !of || !sameRepo(of.repo, pr.repo) || of.number !== pr.number) throw new Error('Only an explanation of this one PR, at a known commit, can be attached.');
      const link = (await links.load()).find((item) => item.id === id);
      if (!link) throw new Error('The link key is not on this device.');
      if (!link.repos.some((repo) => sameRepo(repo, pr.repo))) throw new Error('This link is not of this PR’s repository.');
      if (!deps.publishArtifact) throw new Error('GitHub is not available.');
      const body = explanationArtifactMarkdown(snapshot, { origin: deps.linkOrigin, id: link.id, key: link.key }, { ...(options.stats ? { stats: options.stats } : {}), ...(options.model ? { model: options.model } : {}) });
      const known = !!artifactOf(await loadArtifacts(), pr.repo, pr.number);
      const result = await deps.publishArtifact({ prUrl, body, explained: { headSha: head }, allowOlder: options.allowOlder, known });
      if (!result.ok) return result;
      const record: StoredArtifact = { repo: pr.repo, pr: pr.number, number: result.number, url: result.url, headSha: result.headSha, attachedAt: result.attachedAt, linkId: link.id };
      // One per PR: the newest attach replaces the one before. Not kept is only a lost "Update" label.
      await changeArtifacts((list) => [...list.filter((item) => !(sameRepo(item.repo, pr.repo) && item.pr === pr.number)), record].slice(-500));
      return result;
    },

    /** The artifact this device last attached to the PR, if any: the dialog offers to update it. */
    async attachedArtifact(prUrl: string): Promise<AttachedArtifact | null> {
      const pr = prOfUrl(prUrl);
      if (!pr) return null;
      const found = artifactOf(await loadArtifacts(), pr.repo, pr.number);
      return found ? { number: found.number, url: found.url, headSha: found.headSha, attachedAt: found.attachedAt } : null;
    },

    /** A link's full URL, rebuilt from the key this device kept. */
    async linkUrl(id: string): Promise<string> {
      const link = (await links.load()).find((item) => item.id === id);
      if (!link) throw new Error('The link key is not on this device.');
      return shareLinkUrl(deps.linkOrigin, link.id, link.key);
    },

    /**
     * Deletes a link and every version of it on gnosis.to, then forgets it here: with the session when signed in,
     * else (or for a link of another account) with the delete token this device kept. A link gnosis.to no longer has
     * is forgotten too. With `deleteComment`, the PR comment that posted it goes too, after the link; if only that
     * fails, the link stays deleted and the answer says so.
     */
    async deleteLink(id: string, options: { deleteComment?: boolean; deleteArtifact?: boolean } = {}): Promise<{ commentError?: string; artifactError?: string }> {
      // A list the keychain can't open: the link is deleted with the session, and nothing local is changed.
      const local: StoredShareLink[] | null = await links.load().catch((e: unknown) => {
        if (e instanceof SecureStoreLockedError) return null;
        throw e;
      });
      const mine = local?.find((item) => item.id === id);
      const current: ShareSession | null = await stored().catch(() => null);
      const gone = (error: unknown) => error instanceof ShareApiError && ['not_found', 'deleted', 'expired', 'removed'].includes(error.code);
      // False when gnosis.to no longer had the link: only a real delete counts for the usage event.
      let removed = true;
      // With the delete token this device kept: it works signed out, for another account's link, and when the
      // session has lapsed. Only its "gone" lets a link be forgotten here.
      const withToken = async (token: string) => {
        try {
          await deps.client.deleteLink(id, { deleteToken: token });
        } catch (error) {
          if (!gone(error)) throw error;
          removed = false;
        }
      };
      if (current) {
        try {
          await authed((token) => deps.client.deleteLink(id, { accessToken: token }));
        } catch (error) {
          const fallback = error instanceof ShareApiError && ['forbidden', 'not_found', 'unauthorized'].includes(error.code);
          if (mine && fallback) await withToken(mine.deleteToken);
          else if (!gone(error)) throw error;
          else removed = false;
        }
      } else if (mine) await withToken(mine.deleteToken);
      else throw new ShareApiError('unauthorized', 'Sign in to gnosis.to to delete this link.');
      if (mine) await links.update((list) => list.filter((item) => item.id !== id));
      const deleted = (withComment: boolean) => {
        if (removed) track({ name: 'share_link_deleted', props: { withComment } });
      };
      // The PR artifact that links here: deleted by number when asked, and then forgotten. Kept, it is remembered, so
      // the dialog still offers to update it with a new link.
      let artifactError: string | undefined;
      const artifact = options.deleteArtifact ? (await loadArtifacts()).find((item) => item.linkId === id) : undefined;
      if (artifact) {
        try {
          if (!deps.deleteArtifact) throw new Error('GitHub is not available.');
          await deps.deleteArtifact({ repo: artifact.repo, pr: artifact.pr, number: artifact.number });
          await changeArtifacts((list) => list.filter((item) => !(item.linkId === id && item.number === artifact.number)));
        } catch (error) {
          artifactError = `The link was deleted, but the PR artifact couldn’t be: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      const withArtifact = artifactError ? { artifactError } : {};
      if (!options.deleteComment || !mine?.comment) {
        deleted(false);
        return withArtifact;
      }
      try {
        if (!deps.deleteComment) throw new Error('GitHub is not available.');
        await deps.deleteComment(mine.comment);
        deleted(true);
        return withArtifact;
      } catch (error) {
        deleted(false);
        return { ...withArtifact, commentError: `The link was deleted, but the PR comment couldn’t be: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
}

export type ShareService = ReturnType<typeof createShareService>;

/** The renderer's calls. Every argument is untrusted; the session and the keys of other links never cross. */
export function registerShareLinks(ipcMain: Electron.IpcMain, service: () => ShareService) {
  ipcMain.handle('share-status', () => service().status());
  ipcMain.handle('share-sign-in-begin', () => service().beginSignIn());
  ipcMain.handle('share-sign-in-complete', (_event, id: unknown) => service().completeSignIn(String(id)));
  ipcMain.handle('share-sign-in-method', () => service().signInMethod());
  ipcMain.handle('share-web-sign-in-begin', () => service().beginWebSignIn());
  ipcMain.handle('share-web-sign-in-complete', (_event, id: unknown) => service().completeWebSignIn(String(id)));
  ipcMain.handle('share-sign-in-cancel', (_event, id: unknown) => service().cancelSignIn(typeof id === 'string' ? id : undefined));
  ipcMain.handle('share-sign-out', () => service().signOut());
  ipcMain.handle('share-reset-sign-in', () => service().resetSignIn());
  ipcMain.handle('share-links-list', () => service().listLinks());
  ipcMain.handle('share-link-copy', (_event, id: unknown) => service().copyLink(String(id)));
  ipcMain.handle('share-link-comment', (_event, id: unknown, prUrl: unknown, options: unknown) =>
    service().postLinkComment(String(id), String(prUrl), { retry: typeof options === 'object' && options !== null && (options as { retry?: unknown }).retry === true })
  );
  ipcMain.handle('share-link-delete', (_event, id: unknown, options: unknown) =>
    service().deleteLink(String(id), {
      deleteComment: typeof options === 'object' && options !== null && (options as { deleteComment?: unknown }).deleteComment === true,
      deleteArtifact: typeof options === 'object' && options !== null && (options as { deleteArtifact?: unknown }).deleteArtifact === true,
    })
  );
  ipcMain.handle('share-attach-artifact', (_event, id: unknown, prUrl: unknown, snapshot: unknown, options: unknown) =>
    service().attachArtifact(String(id), String(prUrl), snapshot, options)
  );
  ipcMain.handle('share-attached-artifact', (_event, prUrl: unknown) => service().attachedArtifact(String(prUrl)));
  ipcMain.handle('share-create-link', (_event, snapshot: unknown, options: unknown, repos: unknown) =>
    service().createLink(snapshot, options, Array.isArray(repos) ? repos.filter((repo): repo is string => typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo)) : [])
  );
}

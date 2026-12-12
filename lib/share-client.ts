import type { ShareEnvelope } from './share-crypto';

/**
 * The gnosis.to share API (share/worker/README.md), as the app's main process calls it. Plain fetch, no state: the
 * service (src/share-service.ts) keeps the session and the links. Nothing here logs a token, a key or a body.
 */

/** The Worker's origin. Only tests and development builds may point the app elsewhere (src/main.ts). */
export const SHARE_ORIGIN = 'https://gnosis.to';
/** The Worker's limit on one stored version: the envelope JSON. */
export const SHARE_MAX_VERSION_BYTES = 10 * 1024 * 1024;
/** The expiry choices the Worker accepts; null keeps the link until it is deleted. */
export const SHARE_EXPIRY_DAYS = [7, 30, 90] as const;
export type ShareExpiryDays = (typeof SHARE_EXPIRY_DAYS)[number] | null;
/** The verification page the device flow must send the user to; anything else is refused. */
export const GITHUB_DEVICE_PAGE = 'https://github.com/login/device';

/** A failed call: the Worker's stable `error` code (or `network`, `bad_response`), and a message fit to show. */
export class ShareApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
    /** For `rate_limited`: how long gnosis.to asked to wait (Retry-After). */
    readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = 'ShareApiError';
  }
}

export interface ShareSession {
  accessToken: string;
  /** Milliseconds since the epoch. */
  accessTokenExpiresAt: number;
  refreshToken: string;
  account: { id: number; login: string };
}

export interface ShareDeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type ShareDevicePoll = { status: 'pending' | 'slow_down'; interval: number } | { status: 'signed_in'; session: ShareSession };

export interface ShareLinkPreview {
  title: string;
  summary?: string;
}

export interface ShareRemoteLink {
  id: string;
  createdAt: number | null;
  expiresAt: number | null;
  expired: boolean;
  previewTitle: string | null;
  /** Total blob fetches: the owner-only view count. */
  views: number | null;
}

export interface ShareCreated {
  id: string;
  deleteToken: string;
  /** Milliseconds since the epoch, or null when the link has no expiry. */
  expiresAt: number | null;
}

const MESSAGES: Record<string, string> = {
  too_large: 'This explanation is too large to share: a link holds up to 10 MB. Try sharing it without code.',
  quota_exceeded: 'Your shared links use all of your 1 GB. Delete some links, then try again.',
  rate_limited: 'Too many links in the last hour. Try again later.',
  unauthorized: 'Sign in to gnosis.to again.',
  banned: 'This account can’t share links.',
  denied: 'The sign-in was cancelled on GitHub.',
  expired: 'The sign-in code expired. Start again.',
  invalid_code: 'The sign-in expired or was already used. Start again.',
  not_found: 'This link no longer exists.',
  forbidden: 'This link belongs to another gnosis.to account.',
  deleted: 'This link was already deleted.',
  removed: 'This link was taken down after a report.',
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const ID = /^[A-Za-z0-9]{22}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

function parseSession(value: unknown): ShareSession {
  if (!isObject(value)) throw new ShareApiError('bad_response', 'gnosis.to sent an answer Gnosis can’t read.');
  const { accessToken, accessTokenExpiresAt, refreshToken, account } = value;
  const expires = typeof accessTokenExpiresAt === 'string' ? Date.parse(accessTokenExpiresAt) : NaN;
  if (
    typeof accessToken !== 'string' ||
    typeof refreshToken !== 'string' ||
    !Number.isFinite(expires) ||
    !isObject(account) ||
    typeof account.id !== 'number' ||
    typeof account.login !== 'string'
  )
    throw new ShareApiError('bad_response', 'gnosis.to sent an answer Gnosis can’t read.');
  return { accessToken, accessTokenExpiresAt: expires, refreshToken, account: { id: account.id, login: account.login } };
}

export function createShareClient(options: { origin?: string; fetch?: typeof fetch; timeoutMs?: number } = {}) {
  const origin = (options.origin ?? SHARE_ORIGIN).replace(/\/+$/, '');
  const fetcher = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 60_000;

  async function call(
    method: string,
    path: string,
    init: { token?: string; json?: unknown; headers?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number; network?: string } = {}
  ): Promise<{ status: number; body: unknown }> {
    const limit = init.timeoutMs ?? timeoutMs;
    const headers: Record<string, string> = { Accept: 'application/json', ...init.headers };
    if (init.token) headers.Authorization = `Bearer ${init.token}`;
    if (init.json !== undefined) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await fetcher(`${origin}${path}`, {
        method,
        headers,
        body: init.json === undefined ? undefined : JSON.stringify(init.json),
        signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(limit)]) : AbortSignal.timeout(limit),
        redirect: 'error',
      });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new ShareApiError('network', init.network ?? 'Couldn’t reach gnosis.to. Check your connection and try again.');
    }
    const text = await response.text().catch(() => '');
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        body = null;
      }
    }
    if (response.ok) return { status: response.status, body };
    const code = isObject(body) && typeof body.error === 'string' ? body.error : response.status === 413 ? 'too_large' : 'server_error';
    const message = MESSAGES[code] ?? (response.status >= 500 ? 'gnosis.to had a problem. Try again shortly.' : 'gnosis.to refused the request.');
    const retry = Number(response.headers.get('retry-after'));
    throw new ShareApiError(code, message, response.status, Number.isFinite(retry) && retry > 0 ? retry * 1000 : undefined);
  }

  return {
    origin,
    async startDevice(signal?: AbortSignal): Promise<ShareDeviceStart> {
      const { body } = await call('POST', '/api/auth/device', { signal });
      if (!isObject(body)) throw new ShareApiError('bad_response', 'gnosis.to sent an answer Gnosis can’t read.');
      const { deviceCode, userCode, verificationUri, expiresIn, interval } = body;
      if (
        typeof deviceCode !== 'string' ||
        typeof userCode !== 'string' ||
        verificationUri !== GITHUB_DEVICE_PAGE ||
        typeof expiresIn !== 'number' ||
        !(expiresIn > 0)
      )
        throw new ShareApiError('bad_response', 'gnosis.to sent an incomplete sign-in code. Try again.');
      return { deviceCode, userCode, verificationUri, expiresIn, interval: typeof interval === 'number' && interval > 0 ? interval : 5 };
    },
    async pollDevice(deviceCode: string, signal?: AbortSignal): Promise<ShareDevicePoll> {
      const { status, body } = await call('POST', '/api/auth/device/token', { json: { deviceCode }, signal });
      if (status === 202 && isObject(body) && (body.status === 'pending' || body.status === 'slow_down'))
        return { status: body.status, interval: typeof body.interval === 'number' && body.interval > 0 ? body.interval : 5 };
      if (status === 200 && isObject(body) && body.status === 'signed_in') return { status: 'signed_in', session: parseSession(body) };
      throw new ShareApiError('bad_response', 'gnosis.to sent an answer Gnosis can’t read.');
    },
    /** Whether gnosis.to can do the browser sign-in (it needs its client secret). */
    async signInMethods(signal?: AbortSignal): Promise<{ web: boolean }> {
      const { body } = await call('GET', '/api/auth/methods', { signal, timeoutMs: 10_000 });
      return { web: isObject(body) && body.web === true };
    },
    /**
     * The page the system browser opens for the browser sign-in (share/worker/src/web-signin.ts). It returns only to
     * `gnosis://share-signin`; `redirect` names that, it is not an address.
     */
    webSignInUrl(challenge: string, state: string): string {
      return `${origin}/api/auth/web/start?${new URLSearchParams({ challenge, state, redirect: 'gnosis' })}`;
    },
    /** Trades the one-time code from `gnosis://share-signin` and the PKCE verifier for a session. */
    async exchangeWebCode(code: string, verifier: string, signal?: AbortSignal): Promise<ShareSession> {
      const { status, body } = await call('POST', '/api/auth/web/exchange', { json: { code, verifier }, signal });
      if (status === 200 && isObject(body) && body.status === 'signed_in') return parseSession(body);
      throw new ShareApiError('bad_response', 'gnosis.to sent an answer Gnosis can’t read.');
    },
    async refresh(refreshToken: string): Promise<ShareSession> {
      return parseSession((await call('POST', '/api/auth/refresh', { json: { refreshToken } })).body);
    },
    async signOut(accessToken: string): Promise<void> {
      await call('POST', '/api/auth/sign-out', { token: accessToken });
    },
    async createLink(
      accessToken: string,
      input: { envelope: ShareEnvelope; expiresInDays: ShareExpiryDays; preview: ShareLinkPreview | null }
    ): Promise<ShareCreated> {
      // A large upload on a slow connection gets longer: at least 50 KB/s on top of the usual minute.
      const bytes = input.envelope.ct.length + input.envelope.iv.length;
      const { status, body } = await call('POST', '/api/links', {
        token: accessToken,
        json: input,
        timeoutMs: timeoutMs + Math.ceil(bytes / 50_000) * 1000,
        // The body may have reached gnosis.to before the connection failed. Without its key here, nobody can read it.
        network: 'Gnosis couldn’t confirm the upload, so no link was made. If gnosis.to stored it, nobody can read it without the key. Try again.',
      });
      if (status !== 201 || !isObject(body) || typeof body.id !== 'string' || !ID.test(body.id) || typeof body.deleteToken !== 'string' || !TOKEN.test(body.deleteToken))
        throw new ShareApiError('bad_response', 'gnosis.to didn’t confirm the link. No link was made.');
      const expiresAt = typeof body.expiresAt === 'string' ? Date.parse(body.expiresAt) : null;
      return { id: body.id, deleteToken: body.deleteToken, expiresAt: expiresAt !== null && Number.isFinite(expiresAt) ? expiresAt : null };
    },
    /** The account's links, as gnosis.to knows them: no keys and no plaintext but the opted-in preview. */
    async listLinks(accessToken: string): Promise<ShareRemoteLink[]> {
      const { body } = await call('GET', '/api/me/links', { token: accessToken });
      if (!isObject(body) || !Array.isArray(body.links)) throw new ShareApiError('bad_response', 'gnosis.to sent an answer Gnosis can’t read.');
      const time = (value: unknown) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null);
      return body.links.filter(isObject).flatMap((link) => {
        if (typeof link.id !== 'string' || !ID.test(link.id)) return [];
        const preview = isObject(link.preview) && typeof link.preview.title === 'string' ? link.preview.title : null;
        return [
          {
            id: link.id,
            createdAt: time(link.createdAt),
            expiresAt: time(link.expiresAt),
            expired: link.expired === true,
            previewTitle: preview,
            views: Number.isSafeInteger(link.views) && (link.views as number) >= 0 ? (link.views as number) : null,
          },
        ];
      });
    },
    /** Deletes a link with the owner's session, or with its delete token (which works after sign-out). */
    async deleteLink(id: string, auth: { accessToken?: string; deleteToken?: string }): Promise<void> {
      if (!ID.test(id)) throw new ShareApiError('bad_request', 'This is not a gnosis.to link.');
      await call('DELETE', `/api/links/${id}`, {
        token: auth.accessToken,
        headers: !auth.accessToken && auth.deleteToken ? { 'X-Delete-Token': auth.deleteToken } : undefined,
      });
    },
  };
}

export type ShareClient = ReturnType<typeof createShareClient>;

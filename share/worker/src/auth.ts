import { LIMITS, type Context, type Env } from './env';
import { HttpError, base64Url, fromBase64UrlText, json, readJson } from './http';
import { clientKey, rateLimit } from './limits';

/**
 * Sign-in with GitHub, no scopes, through the Worker. The app uses the browser flow (src/web-signin.ts) and keeps this
 * device flow as its fallback, "Use a code instead":
 *
 *   1. POST /api/auth/device         → the Worker asks GitHub for a device code; the app shows the user code.
 *   2. POST /api/auth/device/token   → the app polls; once the user approves, the Worker gets a GitHub token, reads the
 *                                      user's id with GET /user, revokes the token (when the client secret is set) and
 *                                      forgets it, and answers with its own session tokens.
 *   3. POST /api/auth/refresh        → a new pair from the refresh token.
 *
 * Session tokens are `gs1.<payload>.<hmac>`: HMAC-SHA-256 under SESSION_SECRET over a small JSON payload. An access
 * token lasts an hour, a refresh token 30 days. Each carries the account's session epoch; raising it (sign out
 * everywhere, account deletion, a ban) ends every session at once. The GitHub token is never stored or logged.
 */

const GITHUB_DEVICE_CODE = 'https://github.com/login/device/code';
const GITHUB_USER = 'https://api.github.com/user';
export const GITHUB_ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token';
export const USER_AGENT = 'gnosis-share-worker';

type TokenType = 'access' | 'refresh';
interface TokenPayload {
  sub: number;
  typ: TokenType;
  ep: number;
  /** Expiry, seconds since epoch. */
  exp: number;
}

export interface Account {
  id: number;
  login: string;
  session_epoch: number;
  banned: number;
  bytes_used: number;
  deleted_at: number | null;
}

const encoder = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey>>();

function hmacKey(env: Env): Promise<CryptoKey> {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32)
    throw new HttpError(500, 'misconfigured', 'The server is not configured.');
  let key = keys.get(env.SESSION_SECRET);
  if (!key) {
    key = crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, [
      'sign',
      'verify',
    ]);
    keys.set(env.SESSION_SECRET, key);
  }
  return key;
}

export async function signToken(env: Env, payload: TokenPayload): Promise<string> {
  const body = base64Url(encoder.encode(JSON.stringify(payload)));
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(env), encoder.encode(`gs1.${body}`));
  return `gs1.${body}.${base64Url(new Uint8Array(mac))}`;
}

/** The token's payload when its signature holds, it has not expired, and it is of the type asked for. */
export async function verifyToken(ctx: Context, token: string, type: TokenType): Promise<TokenPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'gs1' || token.length > 1024) return null;
  const mac = fromBase64UrlText(parts[2]);
  const body = fromBase64UrlText(parts[1]);
  if (!mac || !body) return null;
  // subtle.verify compares in constant time.
  const valid = await crypto.subtle.verify('HMAC', await hmacKey(ctx.env), mac, encoder.encode(`gs1.${parts[1]}`));
  if (!valid) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  const { sub, typ, ep, exp } = (payload ?? {}) as Partial<TokenPayload>;
  if (typeof sub !== 'number' || typeof ep !== 'number' || typeof exp !== 'number' || typ !== type) return null;
  if (!Number.isSafeInteger(sub) || !Number.isSafeInteger(ep)) return null;
  if (exp * 1000 <= ctx.now()) return null;
  return { sub, typ, ep, exp };
}

export async function issueSession(ctx: Context, account: Pick<Account, 'id' | 'login' | 'session_epoch'>) {
  const now = Math.floor(ctx.now() / 1000);
  const base = { sub: account.id, ep: account.session_epoch };
  const accessExpires = now + LIMITS.accessTokenSeconds;
  return {
    accessToken: await signToken(ctx.env, { ...base, typ: 'access', exp: accessExpires }),
    accessTokenExpiresAt: new Date(accessExpires * 1000).toISOString(),
    refreshToken: await signToken(ctx.env, { ...base, typ: 'refresh', exp: now + LIMITS.refreshTokenSeconds }),
    account: { id: account.id, login: account.login },
  };
}

export const loadAccount = (ctx: Context, id: number) =>
  ctx.env.DB.prepare('SELECT id, login, session_epoch, banned, bytes_used, deleted_at FROM accounts WHERE id = ?')
    .bind(id)
    .first<Account>();

/** The signed-in account from `Authorization: Bearer <access token>`, or a 401 (403 when banned). */
/**
 * `allowBanned`: a banned account may still delete itself and its links (DELETE /api/me), and nothing else.
 */
export async function authenticate(ctx: Context, request: Request, allowBanned = false): Promise<Account> {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header);
  const payload = match ? await verifyToken(ctx, match[1], 'access') : null;
  if (!payload) throw new HttpError(401, 'unauthorized', 'Sign in to gnosis.to.', { 'WWW-Authenticate': 'Bearer' });
  const account = await loadAccount(ctx, payload.sub);
  // A deleted account's row stays with its epoch raised, so no token from before the deletion matches again.
  if (!account || account.deleted_at !== null || account.session_epoch !== payload.ep)
    throw new HttpError(401, 'unauthorized', 'Sign in to gnosis.to.', { 'WWW-Authenticate': 'Bearer' });
  if (account.banned && !allowBanned) throw new HttpError(403, 'banned', 'This account can’t share links.');
  return account;
}

export async function github(ctx: Context, url: string, init: RequestInit): Promise<Response> {
  try {
    return await ctx.fetch(url, init);
  } catch {
    throw new HttpError(502, 'github_unavailable', 'GitHub could not be reached.');
  }
}

export const form = (values: Record<string, string>) => new URLSearchParams(values).toString();

export async function startDeviceFlow(ctx: Context, request: Request): Promise<Response> {
  await rateLimit(ctx, await clientKey(ctx, request, 'signin'), LIMITS.signInsPerHour);
  if (!ctx.env.GITHUB_CLIENT_ID) throw new HttpError(500, 'misconfigured', 'The server is not configured.');
  const response = await github(ctx, GITHUB_DEVICE_CODE, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
    },
    // No scopes: the token can read only public profile data, and the Worker reads only the user id.
    body: form({ client_id: ctx.env.GITHUB_CLIENT_ID, scope: '' }),
  });
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !data || typeof data.device_code !== 'string' || typeof data.user_code !== 'string')
    throw new HttpError(502, 'github_error', 'GitHub did not start the sign-in.');
  return json({
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri:
      typeof data.verification_uri === 'string' ? data.verification_uri : 'https://github.com/login/device',
    expiresIn: typeof data.expires_in === 'number' ? data.expires_in : 900,
    interval: typeof data.interval === 'number' ? data.interval : 5,
  });
}

export async function finishDeviceFlow(ctx: Context, request: Request): Promise<Response> {
  const body = await readJson(request, LIMITS.smallBodyBytes);
  const deviceCode = body.deviceCode;
  if (typeof deviceCode !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(deviceCode))
    throw new HttpError(400, 'bad_request', 'deviceCode is required.');
  const response = await github(ctx, GITHUB_ACCESS_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
    },
    body: form({
      client_id: ctx.env.GITHUB_CLIENT_ID,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }),
  });
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!data) throw new HttpError(502, 'github_error', 'GitHub did not answer the sign-in.');
  const interval = typeof data.interval === 'number' ? data.interval : undefined;
  switch (data.error) {
    case undefined:
      break;
    case 'authorization_pending':
      return json({ status: 'pending', interval }, 202);
    case 'slow_down':
      return json({ status: 'slow_down', interval }, 202);
    case 'expired_token':
      throw new HttpError(410, 'expired', 'The sign-in code expired. Start again.');
    case 'access_denied':
      throw new HttpError(403, 'denied', 'The sign-in was cancelled on GitHub.');
    default:
      throw new HttpError(400, 'github_error', 'GitHub refused the sign-in.');
  }
  const token = data.access_token;
  if (typeof token !== 'string' || !token)
    throw new HttpError(502, 'github_error', 'GitHub did not answer the sign-in.');

  const account = await saveAccount(ctx, await githubUser(ctx, token));
  return json({ status: 'signed_in', ...(await issueSession(ctx, account)) });
}

export interface GitHubUser {
  id: number;
  login: string;
}

/**
 * Reads who signed in with a GitHub token, then revokes the token (when the client secret is set) and forgets it. Both
 * sign-ins use it: the device flow and the browser flow (src/web-signin.ts).
 */
export async function githubUser(ctx: Context, token: string): Promise<GitHubUser> {
  let user = null as { id?: unknown; login?: unknown } | null;
  try {
    const userResponse = await github(ctx, GITHUB_USER, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT },
    });
    if (userResponse.ok) user = (await userResponse.json().catch(() => null)) as typeof user;
  } finally {
    await revokeGitHubToken(ctx, token);
  }
  const id = user?.id;
  const login = user?.login;
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    typeof login !== 'string' ||
    !/^[A-Za-z0-9-]{1,39}$/.test(login)
  )
    throw new HttpError(502, 'github_error', 'GitHub did not say who signed in.');
  return { id, login };
}

/** Saves the account that signed in, restoring a deleted one. A banned account is refused. */
export async function saveAccount(ctx: Context, { id, login }: GitHubUser): Promise<Account> {
  const account = await ctx.env.DB.prepare(
    `INSERT INTO accounts (id, login, created_at) VALUES (?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET login = excluded.login, deleted_at = NULL
     RETURNING id, login, session_epoch, banned, bytes_used, deleted_at`
  )
    .bind(id, login, ctx.now())
    .first<Account>();
  if (!account) throw new HttpError(500, 'internal', 'The account could not be saved.');
  if (account.banned) throw new HttpError(403, 'banned', 'This account can’t share links.');
  return account;
}

/** Best effort: the token has no scopes and is dropped anyway; revoking it also takes it off the user's GitHub list. */
async function revokeGitHubToken(ctx: Context, token: string): Promise<void> {
  const secret = ctx.env.GITHUB_CLIENT_SECRET;
  if (!secret) return;
  try {
    await ctx.fetch(`https://api.github.com/applications/${encodeURIComponent(ctx.env.GITHUB_CLIENT_ID)}/token`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Basic ${btoa(`${ctx.env.GITHUB_CLIENT_ID}:${secret}`)}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({ access_token: token }),
    });
  } catch {
    // Nothing to do: the token is not kept.
  }
}

export async function refreshSession(ctx: Context, request: Request): Promise<Response> {
  const body = await readJson(request, LIMITS.smallBodyBytes);
  const token = typeof body.refreshToken === 'string' ? body.refreshToken : '';
  const payload = token ? await verifyToken(ctx, token, 'refresh') : null;
  if (!payload) throw new HttpError(401, 'unauthorized', 'Sign in to gnosis.to again.');
  const account = await loadAccount(ctx, payload.sub);
  // A deleted account's row stays with its epoch raised, so no token from before the deletion matches again.
  if (!account || account.deleted_at !== null || account.session_epoch !== payload.ep)
    throw new HttpError(401, 'unauthorized', 'Sign in to gnosis.to again.');
  if (account.banned) throw new HttpError(403, 'banned', 'This account can’t share links.');
  return json(await issueSession(ctx, account));
}

/** Ends every session of the account: each token was issued in an older epoch. */
export async function signOut(ctx: Context, request: Request): Promise<Response> {
  const account = await authenticate(ctx, request);
  await ctx.env.DB.prepare('UPDATE accounts SET session_epoch = session_epoch + 1 WHERE id = ?').bind(account.id).run();
  return new Response(null, { status: 204 });
}

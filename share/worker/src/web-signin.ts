import { FAVICON } from '../../../icon/brand/favicon';
import { GITHUB_ACCESS_TOKEN_URL, USER_AGENT, form, github, githubUser, issueSession, saveAccount } from './auth';
import { LIMITS, type Context } from './env';
import { BASE_HEADERS, HttpError, base64Url, escapeHtml, json, readJson, sha256Base64, sha256Base64Url } from './http';
import { clientKey, rateLimit } from './limits';

/**
 * Sign-in in the browser: GitHub's web flow with no scopes, handed back to the app with a one-time code bound to PKCE.
 * After the first approval GitHub sends the user straight back, so signing in again is one click.
 *
 *   1. GET  /api/auth/web/start?challenge&state&redirect=gnosis
 *        The app opens this in the system browser. `challenge` is the base64url SHA-256 of a verifier only the app's
 *        main process holds; `state` is the app's own check. The Worker stores both with a new nonce for 10 minutes
 *        and redirects to GitHub with the nonce as GitHub's `state`.
 *   2. GET  /api/auth/web/callback?code&state
 *        GitHub sends the user back. The Worker checks the nonce, exchanges GitHub's code (this needs the client
 *        secret), reads the user id, revokes the GitHub token and forgets it. It makes a handoff code that works once,
 *        for 10 minutes, and answers with a page that opens `gnosis://share-signin?code=<handoff>&state=<app state>`.
 *   3. POST /api/auth/web/exchange {code, verifier}
 *        The app checks `state`, then sends the code with its verifier. The Worker deletes the code as it reads it,
 *        checks the verifier against the challenge, and answers with the same session as the device flow.
 *
 * The return address is fixed: only `redirect=gnosis` is accepted, and the page only ever opens gnosis://share-signin.
 * No token is put in a URL: the handoff code is useless without the verifier. Only hashes of handoff codes are stored,
 * and nothing here logs a code, a state or a token.
 */

const GITHUB_AUTHORIZE = 'https://github.com/login/oauth/authorize';
/** The only place the browser sign-in returns to. */
export const APP_RETURN = 'gnosis://share-signin';

/** A PKCE S256 challenge: 32 bytes of SHA-256, base64url without padding. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** The app's state: random base64url. */
const APP_STATE = /^[A-Za-z0-9_-]{16,128}$/;
/** RFC 7636's verifier alphabet and length. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
/** Nonces and handoff codes: 32 random bytes, base64url. */
const RANDOM_32 = /^[A-Za-z0-9_-]{43}$/;
/** GitHub's authorization code. */
const GITHUB_CODE = /^[A-Za-z0-9_-]{1,200}$/;

const random32 = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

/** Compares two strings in time that depends only on their length. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index++) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

// ── The pages the browser shows ──

const STYLE =
  'body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2328;background:#fff}' +
  'main{max-width:28rem;margin:18vh auto 0;padding:0 1.5rem}h1{font-size:1.25rem;margin:0 0 .5rem}' +
  'p{margin:0 0 1rem;color:#59636e}a{color:#0969da;font-weight:600}' +
  '@media (prefers-color-scheme:dark){body{color:#f0f6fc;background:#0d1117}p{color:#9198a1}a{color:#4493f8}}';
/** Opens the return link once the page loads. The link itself is the fallback. */
const RETURN_SCRIPT = "location.replace(document.getElementById('return').href)";

/**
 * A sign-in page: the callback's "return to Gnosis" page, or why the sign-in failed. `default-src 'none'`, with only
 * the inline icon, the hashed style and, on the return page, one hashed script. Never cached, never sends a referrer.
 */
export async function signInPage(
  status: number,
  page: { title: string; text: string; returnUrl?: string }
): Promise<Response> {
  const scripts = page.returnUrl ? `; script-src 'sha256-${await sha256Base64(RETURN_SCRIPT)}'` : '';
  const csp = `default-src 'none'; style-src 'sha256-${await sha256Base64(STYLE)}'${scripts}; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  const link = page.returnUrl
    ? `<p><a id="return" href="${escapeHtml(page.returnUrl)}">Return to Gnosis</a></p><script>${RETURN_SCRIPT}</script>`
    : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">${FAVICON}<title>${escapeHtml(page.title)} · gnosis.to</title><style>${STYLE}</style></head><body><main><h1>${escapeHtml(page.title)}</h1><p>${escapeHtml(page.text)}</p>${link}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': csp,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'X-Robots-Tag': 'noindex',
    },
  });
}

/** The error codes the app is told on `gnosis://share-signin?error=…` (lib/deep-link.ts reads the same list). */
export const RETURN_ERRORS = ['denied', 'expired', 'rate_limited', 'misconfigured', 'github_error', 'failed'] as const;

/**
 * An error from a page step, as a page: the browser shows it, not JSON. Once the request names a valid app state, the
 * page also opens Gnosis with the error code, so the app stops waiting and says why at once.
 */
async function failedPage(caught: unknown, appState?: string): Promise<Response> {
  // Anything unexpected (D1 down, a bug) is `failed`, still as a page that lets the app stop waiting. Logged as the
  // router logs: the error's kind and message only.
  let error: HttpError;
  if (caught instanceof HttpError) error = caught;
  else {
    console.error('share sign-in error:', caught instanceof Error ? `${caught.name}: ${caught.message}` : 'unknown');
    error = new HttpError(500, 'failed', 'Something went wrong on gnosis.to.');
  }
  const code = error.code === 'github_unavailable' ? 'github_error' : error.code;
  const returned = (RETURN_ERRORS as readonly string[]).includes(code) ? code : 'failed';
  const next =
    returned === 'rate_limited'
      ? 'Try again later.'
      : returned === 'misconfigured'
        ? 'Use a code instead in Gnosis.'
        : 'Return to Gnosis and sign in again.';
  const response = await signInPage(error.status, {
    title: 'Sign-in didn’t finish',
    text: `${error.message} ${next}`,
    ...(appState ? { returnUrl: returnUrl({ error: returned, state: appState }) } : {}),
  });
  for (const [name, value] of Object.entries(error.headers)) response.headers.set(name, value);
  return response;
}

// ── 1. Start ──

/** Whether browser sign-in can work here: it needs the client secret. The app asks before it opens the browser. */
export function signInMethods(ctx: Context): Response {
  return json({ web: !!ctx.env.GITHUB_CLIENT_ID && !!ctx.env.GITHUB_CLIENT_SECRET });
}

export async function startWebSignIn(ctx: Context, request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const challenge = params.get('challenge') ?? '';
  const state = params.get('state') ?? '';
  // The return address is never taken from the request: `redirect` only names the one this Worker knows. An invalid
  // request gets no way back to the app.
  if (params.get('redirect') !== 'gnosis' || !CHALLENGE.test(challenge) || !APP_STATE.test(state))
    return failedPage(new HttpError(400, 'bad_request', 'This sign-in link is not valid.'));
  try {
    await rateLimit(ctx, await clientKey(ctx, request, 'web-signin'), LIMITS.signInsPerHour);
    if (!ctx.env.GITHUB_CLIENT_ID || !ctx.env.GITHUB_CLIENT_SECRET)
      throw new HttpError(500, 'misconfigured', 'gnosis.to is not set up for browser sign-in.');
    const nonce = random32();
    await ctx.env.DB.prepare('INSERT INTO web_signins (nonce, challenge, app_state, created_at) VALUES (?, ?, ?, ?)')
      .bind(nonce, challenge, state, ctx.now())
      .run();
    const authorize = new URL(GITHUB_AUTHORIZE);
    authorize.search = form({
      client_id: ctx.env.GITHUB_CLIENT_ID,
      redirect_uri: callbackUrl(ctx),
      state: nonce,
      // No scopes: the token can read only public profile data, and the Worker reads only the user id.
      scope: '',
    });
    return new Response(null, {
      status: 302,
      headers: { ...BASE_HEADERS, Location: authorize.href, 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return failedPage(error, state);
  }
}

const callbackUrl = (ctx: Context) => `${ctx.env.SHELL_ORIGIN.replace(/\/+$/, '')}/api/auth/web/callback`;

// ── 2. Callback ──

interface PendingRow {
  challenge: string;
  app_state: string;
}

export async function webSignInCallback(ctx: Context, request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const nonce = params.get('state') ?? '';
  let appState: string | undefined;
  try {
    if (!RANDOM_32.test(nonce)) throw new HttpError(400, 'bad_request', 'This sign-in link is not valid.');
    const handoff = random32();
    // Claims the sign-in: one callback per nonce, within 10 minutes of its start. A second visit finds it claimed.
    const pending = await ctx.env.DB.prepare(
      `UPDATE web_signins SET handoff_hash = ? WHERE nonce = ? AND handoff_hash IS NULL AND created_at > ?
       RETURNING challenge, app_state`
    )
      .bind(await sha256Base64Url(handoff), nonce, ctx.now() - LIMITS.webSignInMs)
      .first<PendingRow>();
    if (!pending) {
      // Late, or a second visit: the app hears "expired" if the sign-in is still known. An unknown nonce gets no return.
      const known = await ctx.env.DB.prepare('SELECT app_state, handoff_hash FROM web_signins WHERE nonce = ?')
        .bind(nonce)
        .first<{ app_state: string; handoff_hash: string | null }>();
      // Claimed already (a reload after it worked): nothing to tell the app, which has its code or is getting it.
      if (known?.handoff_hash)
        return await signInPage(200, {
          title: 'This sign-in link was already used',
          text: 'If Gnosis signed you in, you can close this tab. If not, return to Gnosis and sign in again.',
        });
      appState = known?.app_state;
      throw new HttpError(400, 'expired', 'This sign-in expired or was already used.');
    }
    appState = pending.app_state;
    const drop = () =>
      ctx.env.DB.prepare('DELETE FROM web_signins WHERE nonce = ?')
        .bind(nonce)
        .run()
        .catch(() => undefined);

    const githubError = params.get('error');
    const code = params.get('code') ?? '';
    if (githubError || !GITHUB_CODE.test(code)) {
      await drop();
      // Cancelled on GitHub: the app stops waiting at once, as it does for every failure from here on.
      if (githubError === 'access_denied')
        return await signInPage(200, {
          title: 'Sign-in cancelled',
          text: 'You cancelled the sign-in on GitHub.',
          returnUrl: returnUrl({ error: 'denied', state: pending.app_state }),
        });
      throw new HttpError(400, 'github_error', 'GitHub didn’t finish the sign-in.');
    }

    // Only who signed in is kept with the code. The account is saved (a deleted one restored, a banned one refused) at
    // the exchange, once the verifier matches.
    let user;
    try {
      user = await githubUser(ctx, await exchangeGitHubCode(ctx, code));
    } catch (error) {
      await drop();
      throw error;
    }
    await ctx.env.DB.prepare(
      'UPDATE web_signins SET github_id = ?, github_login = ?, handoff_expires_at = ? WHERE nonce = ?'
    )
      .bind(user.id, user.login, ctx.now() + LIMITS.handoffMs, nonce)
      .run();
    return await signInPage(200, {
      title: 'Signed in to gnosis.to',
      text: 'Gnosis should open now and finish signing in. You can close this tab.',
      returnUrl: returnUrl({ code: handoff, state: pending.app_state }),
    });
  } catch (error) {
    return failedPage(error, appState);
  }
}

function returnUrl(values: Record<string, string>): string {
  return `${APP_RETURN}?${form(values)}`;
}

async function exchangeGitHubCode(ctx: Context, code: string): Promise<string> {
  const secret = ctx.env.GITHUB_CLIENT_SECRET;
  if (!secret) throw new HttpError(500, 'misconfigured', 'gnosis.to is not set up for browser sign-in.');
  const response = await github(ctx, GITHUB_ACCESS_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
    },
    body: form({ client_id: ctx.env.GITHUB_CLIENT_ID, client_secret: secret, code, redirect_uri: callbackUrl(ctx) }),
  });
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const token = data?.access_token;
  if (!response.ok || typeof token !== 'string' || !token)
    throw new HttpError(502, 'github_error', 'GitHub didn’t finish the sign-in.');
  return token;
}

// ── 3. Exchange ──

export async function exchangeWebSignIn(ctx: Context, request: Request): Promise<Response> {
  await rateLimit(ctx, await clientKey(ctx, request, 'web-exchange'), LIMITS.exchangesPerHour);
  const body = await readJson(request, LIMITS.smallBodyBytes);
  const { code, verifier } = body;
  if (typeof code !== 'string' || !RANDOM_32.test(code) || typeof verifier !== 'string' || !VERIFIER.test(verifier))
    throw new HttpError(400, 'bad_request', 'code and verifier are required.');
  const refused = () => new HttpError(400, 'invalid_code', 'This sign-in expired or was already used. Start again.');
  // Deleted as it is read: a code works once, even if the verifier is wrong, and only within its 10 minutes.
  const row = await ctx.env.DB.prepare(
    `DELETE FROM web_signins WHERE handoff_hash = ? AND github_id IS NOT NULL AND handoff_expires_at > ?
     RETURNING challenge, github_id, github_login`
  )
    .bind(await sha256Base64Url(code), ctx.now())
    .first<{ challenge: string; github_id: number; github_login: string }>();
  if (!row || !sameText(await sha256Base64Url(verifier), row.challenge)) throw refused();
  // Only now, with the verifier checked: save the account, as the device flow does (refusing a banned one).
  const account = await saveAccount(ctx, { id: row.github_id, login: row.github_login });
  return json({ status: 'signed_in', ...(await issueSession(ctx, account)) });
}

/** Drops sign-ins past their lifetime: never returned from GitHub, or a handoff code never exchanged. */
export async function pruneWebSignIns(ctx: Context): Promise<void> {
  await ctx.env.DB.prepare('DELETE FROM web_signins WHERE created_at <= ?')
    .bind(ctx.now() - LIMITS.webSignInMs - LIMITS.handoffMs)
    .run();
}

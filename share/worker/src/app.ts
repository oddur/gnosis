import { finishDeviceFlow, refreshSession, signOut, startDeviceFlow } from './auth';
import type { Context } from './env';
import { HttpError, apiHeaders, corsHeaders, errorResponse } from './http';
import {
  addVersion,
  createLink,
  deleteAccount,
  deleteLink,
  getLink,
  getVersionBlob,
  listMyLinks,
  reportLink,
} from './links';
import { configOrigin, contentPage, shellPage } from './pages';
import { exchangeWebSignIn, signInMethods, startWebSignIn, webSignInCallback } from './web-signin';

type Handler = (ctx: Context, request: Request, params: string[]) => Promise<Response>;
interface Route {
  method: string;
  path: RegExp;
  handler: Handler;
}

const ID = '([^/]+)';
const route = (method: string, path: string, handler: Handler): Route => ({
  method,
  path: new RegExp(`^${path}$`),
  handler,
});

/** The page origin (gnosis.to): the shell page and the whole API. */
const SHELL_ROUTES: Route[] = [
  route('GET', `/e/${ID}`, (ctx, _request, [id]) => shellPage(ctx, id)),
  route('POST', '/api/auth/device', (ctx, request) => startDeviceFlow(ctx, request)),
  route('POST', '/api/auth/device/token', (ctx, request) => finishDeviceFlow(ctx, request)),
  route('GET', '/api/auth/methods', (ctx) => Promise.resolve(signInMethods(ctx))),
  route('GET', '/api/auth/web/start', (ctx, request) => startWebSignIn(ctx, request)),
  route('GET', '/api/auth/web/callback', (ctx, request) => webSignInCallback(ctx, request)),
  route('POST', '/api/auth/web/exchange', (ctx, request) => exchangeWebSignIn(ctx, request)),
  route('POST', '/api/auth/refresh', (ctx, request) => refreshSession(ctx, request)),
  route('POST', '/api/auth/sign-out', (ctx, request) => signOut(ctx, request)),
  route('POST', '/api/links', (ctx, request) => createLink(ctx, request)),
  route('GET', `/api/links/${ID}`, (ctx, _request, [id]) => getLink(ctx, id)),
  route('DELETE', `/api/links/${ID}`, (ctx, request, [id]) => deleteLink(ctx, request, id)),
  route('PUT', `/api/links/${ID}/versions`, (ctx, request, [id]) => addVersion(ctx, request, id)),
  route('GET', `/api/links/${ID}/versions/${ID}`, (ctx, _request, [id, n]) => getVersionBlob(ctx, id, n)),
  route('GET', '/api/me/links', (ctx, request) => listMyLinks(ctx, request)),
  route('DELETE', '/api/me', (ctx, request) => deleteAccount(ctx, request)),
  route('POST', `/api/report/${ID}`, (ctx, request, [id]) => reportLink(ctx, request, id)),
];

/** The content origin: the reader page and the read-only calls it makes. Nothing here can change a link. */
const CONTENT_ROUTES: Route[] = [
  route('GET', `/c/${ID}`, (ctx, _request, [id]) => contentPage(ctx, id)),
  route('GET', `/api/links/${ID}`, (ctx, _request, [id]) => getLink(ctx, id)),
  route('GET', `/api/links/${ID}/versions/${ID}`, (ctx, _request, [id, n]) => getVersionBlob(ctx, id, n)),
  route('POST', `/api/report/${ID}`, (ctx, request, [id]) => reportLink(ctx, request, id)),
];

function match(routes: Route[], method: string, pathname: string) {
  let allowed = false;
  for (const item of routes) {
    const found = item.path.exec(pathname);
    if (!found) continue;
    if (item.method === method) return { route: item, params: found.slice(1) };
    allowed = true;
  }
  return allowed ? 'method' : null;
}

function withHeaders(response: Response, headers: Record<string, string>): Response {
  if (!Object.keys(headers).length) return response;
  const copy = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) copy.headers.set(name, value);
  return copy;
}

export async function handle(ctx: Context, request: Request): Promise<Response> {
  const url = new URL(request.url);
  let routes: Route[];
  try {
    const contentOrigin = configOrigin(ctx.env.CONTENT_ORIGIN, 'CONTENT_ORIGIN');
    const shellOrigin = configOrigin(ctx.env.SHELL_ORIGIN, 'SHELL_ORIGIN');
    if (contentOrigin === shellOrigin) throw new Error('CONTENT_ORIGIN must differ from SHELL_ORIGIN.');
    if (!ctx.env.SESSION_SECRET || ctx.env.SESSION_SECRET.length < 32)
      throw new Error('SESSION_SECRET must be at least 32 characters.');
    routes = url.origin === contentOrigin ? CONTENT_ROUTES : url.origin === shellOrigin ? SHELL_ROUTES : [];
  } catch (error) {
    console.error('share worker misconfigured:', error instanceof Error ? error.message : 'unknown');
    return errorResponse(new HttpError(500, 'misconfigured', 'The server is not configured.'));
  }
  const isApi = url.pathname.startsWith('/api/');
  const cors = isApi && routes === SHELL_ROUTES ? corsHeaders(ctx.env, request) : {};
  if (request.method === 'OPTIONS' && isApi)
    return new Response(null, { status: Object.keys(cors).length ? 204 : 403, headers: apiHeaders(cors) });

  const found = match(routes, request.method, url.pathname);
  try {
    if (found === null) throw new HttpError(404, 'not_found', 'Not found.');
    if (found === 'method') throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
    return withHeaders(await found.route.handler(ctx, request, found.params.map(decodeSegment)), cors);
  } catch (error) {
    if (error instanceof HttpError) return withHeaders(errorResponse(error), cors);
    // Only the error's kind and message: never the request, its headers or its body.
    console.error('share worker error:', error instanceof Error ? `${error.name}: ${error.message}` : 'unknown');
    return withHeaders(errorResponse(new HttpError(500, 'internal', 'Something went wrong.')), cors);
  }
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return '';
  }
}

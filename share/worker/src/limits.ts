import type { Context } from './env';
import { HttpError, base64Url } from './http';

const HOUR = 60 * 60 * 1000;

/**
 * Counts one action against `key` in the current hour and refuses it past `limit` (429 with Retry-After). Fixed
 * windows in D1: one upsert per action. The scheduled cleanup drops past windows.
 */
export async function rateLimit(ctx: Context, key: string, limit: number): Promise<void> {
  const now = ctx.now();
  const window = Math.floor(now / HOUR);
  const row = await ctx.env.DB.prepare(
    `INSERT INTO rate_limits (key, window, count) VALUES (?, ?, 1)
     ON CONFLICT (key, window) DO UPDATE SET count = count + 1
     RETURNING count`
  )
    .bind(key, window)
    .first<{ count: number }>();
  if ((row?.count ?? 0) > limit) {
    const retry = Math.max(1, Math.ceil(((window + 1) * HOUR - now) / 1000));
    throw new HttpError(429, 'rate_limited', 'Too many requests. Try again later.', { 'Retry-After': String(retry) });
  }
}

/**
 * A key for a client's address that does not store the address: an HMAC under the session secret. Only the rate-limit
 * counters use it, and the cleanup drops them after the hour.
 */
export async function clientKey(ctx: Context, request: Request, purpose: string): Promise<string> {
  const address = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(ctx.env.SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`client:${address}`));
  return `${purpose}:${base64Url(new Uint8Array(mac).slice(0, 16))}`;
}

/** Drops counters from windows before the current one. */
export async function pruneRateLimits(ctx: Context): Promise<void> {
  await ctx.env.DB.prepare('DELETE FROM rate_limits WHERE window < ?')
    .bind(Math.floor(ctx.now() / HOUR))
    .run();
}

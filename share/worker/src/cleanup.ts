import type { Context } from './env';
import { purgeLink, type LinkRow } from './links';
import { pruneRateLimits } from './limits';

/**
 * The cron trigger (wrangler.toml): deletes the blobs of links past their expiry and drops old rate-limit counters.
 * Readers never depend on it: an expired link already reads as expired (src/links.ts `isExpired`).
 */
export async function cleanup(ctx: Context, maxLinks = 500): Promise<{ expired: number }> {
  let expired = 0;
  while (expired < maxLinks) {
    const { results } = await ctx.env.DB.prepare(
      'SELECT * FROM links WHERE deleted_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 50'
    )
      .bind(ctx.now())
      .all<LinkRow>();
    if (!results.length) break;
    for (const link of results) await purgeLink(ctx, link, 'expired');
    expired += results.length;
  }
  await pruneRateLimits(ctx);
  return { expired };
}

import type { Context } from './env';
import { SWEEP_BATCH, purgeLink, sweepBlobs, type LinkRow } from './links';
import { pruneRateLimits } from './limits';

/**
 * The cron trigger (wrangler.toml), hourly. Each run does a bounded amount of work, within a Worker's subrequest
 * limit, and the next run carries on:
 *
 *   1. drops old rate-limit counters;
 *   2. purges links past their expiry (readers already see them as expired: src/links.ts `goneReason`);
 *   3. sweeps blobs left behind by a purge, a prune or an account deletion whose R2 delete did not finish.
 *
 * One link's failure is counted and skipped; it stays due and the next run tries it again.
 */
export async function cleanup(
  ctx: Context,
  budget = SWEEP_BATCH
): Promise<{ expired: number; swept: number; failed: number }> {
  let failed = 0;
  try {
    await pruneRateLimits(ctx);
  } catch {
    failed++;
  }
  let expired = 0;
  const { results: due } = await ctx.env.DB.prepare(
    'SELECT * FROM links WHERE deleted_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ? LIMIT ?'
  )
    .bind(ctx.now(), budget)
    .all<LinkRow>();
  for (const link of due) {
    try {
      await purgeLink(ctx, link, 'expired');
      expired++;
    } catch {
      failed++;
    }
  }
  let swept = 0;
  const room = budget - due.length;
  if (room > 0) {
    const { results: pending } = await ctx.env.DB.prepare('SELECT id FROM links WHERE blobs_pending = 1 LIMIT ?')
      .bind(room)
      .all<{ id: string }>();
    for (const link of pending) {
      if (await sweepBlobs(ctx, link.id)) swept++;
      else failed++;
    }
  }
  if (failed) console.error(`share cleanup: ${failed} item(s) failed; the next run retries them`);
  return { expired, swept, failed };
}

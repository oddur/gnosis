import { Budget, OPS, subrequestLimit, sweepBatch, type Context } from './env';
import { IN_FLIGHT_MS, purgeLink, sweepBlobs, type LinkRow } from './links';
import { pruneRateLimits } from './limits';
import { pruneWebSignIns } from './web-signin';

/**
 * The cron trigger (wrangler.toml), hourly. Each run cleans at most SWEEP_BATCH links and stays under
 * SUBREQUEST_LIMIT (OPS counts each step's D1 and R2 calls); the next run carries on:
 *
 *   1. drops old rate-limit counters and browser sign-ins past their lifetime;
 *   2. purges links past their expiry, and creates abandoned part way (src/links.ts `createLink`), with at most half
 *      the batch, so sweeps always get a share;
 *   3. sweeps blobs left behind by a purge, a prune, a failed write or an account deletion, with the rest.
 *
 * Both lists go oldest attempt first, and every attempt is recorded, so a link that keeps failing moves to the back and
 * cannot starve the others.
 */
export async function cleanup(ctx: Context): Promise<{ expired: number; swept: number; failed: number }> {
  const budget = new Budget(subrequestLimit(ctx.env));
  const batch = sweepBatch(ctx.env);
  const now = ctx.now();
  let failed = 0;
  budget.take(2);
  try {
    await pruneRateLimits(ctx);
  } catch {
    failed++;
  }
  try {
    await pruneWebSignIns(ctx);
  } catch {
    failed++;
  }

  let expired = 0;
  let tried = 0;
  // Two selects: this one and the sweeps' below.
  const purgeRoom = Math.min(Math.ceil(batch / 2), Math.floor((budget.left - 2) / OPS.purge));
  if (purgeRoom > 0 && budget.take(1)) {
    const { results: due } = await ctx.env.DB.prepare(
      `SELECT * FROM links WHERE deleted_at IS NULL
         AND ((expires_at IS NOT NULL AND expires_at <= ?) OR (ready = 0 AND created_at <= ?))
       ORDER BY sweep_attempted_at, id LIMIT ?`
    )
      .bind(now, now - IN_FLIGHT_MS, purgeRoom)
      .all<LinkRow>();
    for (const link of due) {
      if (!budget.take(OPS.purge)) break;
      tried++;
      try {
        await purgeLink(ctx, link, link.ready ? 'expired' : 'owner');
        expired++;
      } catch {
        failed++;
        await ctx.env.DB.prepare('UPDATE links SET sweep_attempted_at = ? WHERE id = ?')
          .bind(now, link.id)
          .run()
          .catch(() => undefined);
      }
    }
  }

  let swept = 0;
  const sweepRoom = batch - tried;
  if (sweepRoom > 0 && budget.take(1)) {
    const { results: pending } = await ctx.env.DB.prepare(
      'SELECT id FROM links WHERE blobs_pending = 1 ORDER BY sweep_attempted_at, id LIMIT ?'
    )
      .bind(sweepRoom)
      .all<{ id: string }>();
    for (const link of pending) {
      if (!budget.take(OPS.sweep)) break;
      if (await sweepBlobs(ctx, link.id)) swept++;
      else failed++;
    }
  }
  if (failed) console.error(`share cleanup: ${failed} item(s) failed; later runs retry them`);
  return { expired, swept, failed };
}

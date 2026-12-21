import { authenticate, type Account } from './auth';
import { Budget, LIMITS, OPS, subrequestLimit, sweepBatch, writesPerHour, type Context, type D1Result } from './env';
import { HttpError, apiHeaders, json, readJson, sha256Base64Url } from './http';
import { LINK_ID, newLinkId, newSecret } from './ids';
import { clientKey, rateLimit } from './limits';
import { trackView, usageEnabled, viewClaimKey } from './usage';

/**
 * Links and their versions. D1 holds the records; R2 holds each version's envelope at `links/<id>/<n>`. The server
 * never sees a key or plaintext: an envelope is `{v:1, iv, ct}` (lib/share-crypto.ts), checked for shape and size only.
 */

export interface LinkRow {
  id: string;
  owner_id: number | null;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
  deleted_at: number | null;
  deleted_reason: string | null;
  preview_title: string | null;
  preview_summary: string | null;
  view_count: number;
  delete_token_hash: string | null;
  ready: number;
  blobs_pending: number;
  sweep_generation: number;
  sweep_attempted_at: number | null;
}

interface VersionRow {
  n: number;
  size: number;
  created_at: number;
}

export interface Preview {
  title: string;
  summary: string | null;
}

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const blobKey = (id: string, n: number) => `links/${id}/${n}`;
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export function checkLinkId(id: string): string {
  if (!LINK_ID.test(id)) throw new HttpError(404, 'not_found', 'No such link.');
  return id;
}

export const loadLink = (ctx: Context, id: string) =>
  ctx.env.DB.prepare('SELECT * FROM links WHERE id = ?').bind(id).first<LinkRow>();

const loadVersions = async (ctx: Context, id: string) =>
  (
    await ctx.env.DB.prepare('SELECT n, size, created_at FROM versions WHERE link_id = ? ORDER BY n')
      .bind(id)
      .all<VersionRow>()
  ).results;

export const isExpired = (ctx: Context, link: LinkRow) => link.expires_at !== null && link.expires_at <= ctx.now();
export const isLive = (ctx: Context, link: LinkRow) =>
  link.ready === 1 && link.deleted_at === null && !isExpired(ctx, link);

/** Why a link is gone, with the code and message every endpoint uses for it. */
const GONE = {
  owner: { code: 'deleted', message: 'This link was deleted by its owner.' },
  expired: { code: 'expired', message: 'This link has expired.' },
  removed: { code: 'removed', message: 'This link was removed.' },
} as const;
type GoneReason = keyof typeof GONE;

/** Null for a live link; otherwise why it is gone. An expired link reads as expired before the cron purges it. */
function goneReason(ctx: Context, link: LinkRow): GoneReason | null {
  if (link.deleted_at === null) return isExpired(ctx, link) ? 'expired' : null;
  const reason = link.deleted_reason;
  return reason === 'expired' || reason === 'removed' ? reason : 'owner';
}

const notFound = () => new HttpError(404, 'not_found', 'No such link.');
const goneHttp = (reason: GoneReason) => new HttpError(410, GONE[reason].code, GONE[reason].message);

/** A link readers can open: 404 when there is none (or its create never finished), 410 when it is gone. */
async function liveLink(ctx: Context, id: string): Promise<LinkRow> {
  const link = await loadLink(ctx, checkLinkId(id));
  if (!link?.ready) throw notFound();
  const reason = goneReason(ctx, link);
  if (reason) throw goneHttp(reason);
  return link;
}

/** The error for a write that found its link gone part way, read from the link's row now. */
async function goneError(ctx: Context, id: string): Promise<HttpError> {
  const link = await loadLink(ctx, id).catch(() => null);
  if (!link?.ready) return notFound();
  return goneHttp(goneReason(ctx, link) ?? 'owner');
}

/** Whether a version's row was saved: true, false, or null when D1 could not say. */
async function versionSaved(ctx: Context, id: string, n: number): Promise<boolean | null> {
  try {
    return (
      (await ctx.env.DB.prepare('SELECT 1 AS found FROM versions WHERE link_id = ? AND n = ?').bind(id, n).first()) !==
      null
    );
  } catch {
    return null;
  }
}

/**
 * Sets an account's usage from its live links' kept versions. Recounting in the same batch as each write, rather than
 * adding and subtracting, keeps it right when writes race.
 */
const recountBytes = (ctx: Context, ownerId: number) =>
  ctx.env.DB.prepare(
    `UPDATE accounts SET bytes_used = (
       SELECT COALESCE(SUM(v.size), 0) FROM versions v JOIN links l ON l.id = v.link_id
       WHERE l.owner_id = accounts.id AND l.deleted_at IS NULL)
     WHERE id = ?`
  ).bind(ownerId);

/** Deletes R2 objects; false when R2 failed. */
async function deleteBlobs(ctx: Context, keys: string[]): Promise<boolean> {
  try {
    if (keys.length) await ctx.env.BLOBS.delete(keys);
    return true;
  } catch {
    return false;
  }
}

/** Sets `blobs_pending` and raises the generation, so a sweep already running will not clear it. Best effort. */
async function flagBlobs(ctx: Context, id: string): Promise<void> {
  await ctx.env.DB.prepare('UPDATE links SET blobs_pending = 1, sweep_generation = sweep_generation + 1 WHERE id = ?')
    .bind(id)
    .run()
    .catch(() => undefined);
}

/**
 * A blob with no version row that is younger than this may belong to a write still in flight; a sweep leaves it for a
 * later run. A create that has not finished after this long is abandoned, and the cron purges it.
 */
export const IN_FLIGHT_MS = 10 * 60 * 1000;

/**
 * Deletes a link's blobs that no version row keeps: all of them once the link is gone; for a live link, pruned ones
 * (older than its oldest kept version) and strays older than IN_FLIGHT_MS, never a newer upload whose row is still
 * being written. Then it clears `blobs_pending`, but only if nothing raised `sweep_generation` since it read the link
 * and it left nothing waiting. It always records the attempt, so the cron moves on to other links. Uses OPS.sweep
 * subrequests. False when R2 or D1 failed; the flag stays and the cron tries again.
 */
export async function sweepBlobs(ctx: Context, id: string): Promise<boolean> {
  const now = ctx.now();
  try {
    const link = await loadLink(ctx, id);
    if (!link) return true;
    const gone = link.deleted_at !== null;
    const kept = gone ? [] : await loadVersions(ctx, id);
    const keep = new Set(kept.map((version) => version.n));
    const oldest = kept.length ? kept[0].n : -Infinity;
    let waiting = false;
    let cursor: string | undefined;
    do {
      const page = await ctx.env.BLOBS.list({ prefix: `links/${id}/`, cursor, limit: 1000 });
      const stale: string[] = [];
      for (const object of page.objects) {
        const n = Number(object.key.split('/').pop());
        if (keep.has(n)) continue;
        if (gone || n < oldest || object.uploaded.getTime() <= now - IN_FLIGHT_MS) stale.push(object.key);
        else waiting = true;
      }
      if (stale.length) await ctx.env.BLOBS.delete(stale);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    await ctx.env.DB.prepare(
      `UPDATE links SET sweep_attempted_at = ?,
         blobs_pending = CASE WHEN sweep_generation = ? AND ? = 0 THEN 0 ELSE blobs_pending END
       WHERE id = ?`
    )
      .bind(now, link.sweep_generation, waiting ? 1 : 0, id)
      .run();
    return true;
  } catch {
    await ctx.env.DB.prepare('UPDATE links SET sweep_attempted_at = ? WHERE id = ?')
      .bind(now, id)
      .run()
      .catch(() => undefined);
    return false;
  }
}

async function ownedLink(ctx: Context, account: Account, id: string): Promise<LinkRow> {
  const link = await liveLink(ctx, id);
  if (link.owner_id !== account.id) throw new HttpError(403, 'forbidden', 'Only the link’s owner can change it.');
  return link;
}

// ── Input ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const ENVELOPE_KEYS = new Set(['v', 'iv', 'ct']);

/** The envelope as the bytes R2 stores: re-serialized from its three fields, so nothing else is kept. */
export function storedEnvelope(value: unknown): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new HttpError(400, 'bad_envelope', 'envelope must be {v, iv, ct}.');
  const { v, iv, ct } = value as Record<string, unknown>;
  if (Object.keys(value).some((key) => !ENVELOPE_KEYS.has(key)))
    throw new HttpError(400, 'bad_envelope', 'envelope has unknown fields.');
  if (v !== 1) throw new HttpError(400, 'bad_envelope', 'Unsupported envelope version.');
  // A 96-bit IV is 16 base64url characters; a ciphertext holds at least GCM's 16-byte tag (22 characters).
  if (typeof iv !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(iv))
    throw new HttpError(400, 'bad_envelope', 'Invalid iv.');
  if (typeof ct !== 'string' || ct.length < 22 || ct.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(ct))
    throw new HttpError(400, 'bad_envelope', 'Invalid ct.');
  const stored = JSON.stringify({ v, iv, ct });
  if (stored.length > LIMITS.versionBytes) throw new HttpError(413, 'too_large', 'A version can be at most 10 MB.');
  return stored;
}

// One line of plain text: no control characters (so no line breaks), and no bidi overrides.
const ONE_LINE = /^[^\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]*$/u;

/** Link-preview text. `undefined` leaves it as it is, `null` clears it. */
export function parsePreview(value: unknown): Preview | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value))
    throw new HttpError(400, 'bad_preview', 'preview must be {title, summary} or null.');
  const { title, summary, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length) throw new HttpError(400, 'bad_preview', 'preview has unknown fields.');
  if (typeof title !== 'string' || !title.trim() || title.length > LIMITS.previewTitle || !ONE_LINE.test(title))
    throw new HttpError(
      400,
      'bad_preview',
      `preview.title must be one line of 1 to ${LIMITS.previewTitle} characters.`
    );
  if (
    summary !== undefined &&
    summary !== null &&
    (typeof summary !== 'string' || summary.length > LIMITS.previewSummary || !ONE_LINE.test(summary))
  )
    throw new HttpError(
      400,
      'bad_preview',
      `preview.summary must be one line of at most ${LIMITS.previewSummary} characters.`
    );
  const trimmed = typeof summary === 'string' ? summary.trim() : '';
  return { title: title.trim(), summary: trimmed || null };
}

function parseExpiry(ctx: Context, value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !LIMITS.expiryDays.includes(value))
    throw new HttpError(400, 'bad_expiry', 'expiresInDays must be 7, 30, 90 or null.');
  return ctx.now() + value * DAY;
}

const requestLimit = LIMITS.versionBytes + LIMITS.requestOverheadBytes;

// ── Owner actions ────────────────────────────────────────────────────────────────────────────────────────────────────

async function countWrite(ctx: Context, account: Account) {
  await rateLimit(ctx, `write:${account.id}`, writesPerHour(ctx.env));
}

function checkQuota(account: Account, adding: number, freeing = 0) {
  if (account.bytes_used - freeing + adding > LIMITS.accountBytes)
    throw new HttpError(413, 'quota_exceeded', 'Your shared links use the 1 GB limit. Delete some to share more.');
}

/**
 * POST /api/links `{envelope, expiresInDays?, preview?}` → 201 `{id, version, deleteToken, expiresAt}`.
 *
 * The row goes first, not ready and flagged, then the blob, then the version with the row made ready. A create that
 * fails part way leaves a row the cron finds (as abandoned, after IN_FLIGHT_MS) with its blob.
 */
export async function createLink(ctx: Context, request: Request): Promise<Response> {
  const account = await authenticate(ctx, request);
  await countWrite(ctx, account);
  const body = await readJson(request, requestLimit);
  const stored = storedEnvelope(body.envelope);
  const preview = parsePreview(body.preview) ?? null;
  const expiresAt = parseExpiry(ctx, body.expiresInDays);
  checkQuota(account, stored.length);

  const id = newLinkId();
  const deleteToken = newSecret();
  const now = ctx.now();
  const key = blobKey(id, 1);
  const created = () => json({ id, version: 1, deleteToken, expiresAt: iso(expiresAt) }, 201);
  // Only for an account that still exists: a create racing DELETE /api/me makes nothing.
  const placed = await ctx.env.DB.prepare(
    `INSERT INTO links (id, owner_id, created_at, updated_at, expires_at, preview_title, preview_summary, next_version,
       delete_token_hash, ready, blobs_pending, sweep_generation)
     SELECT ?, ?, ?, ?, ?, ?, ?, 2, ?, 0, 1, 1 WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND deleted_at IS NULL)`
  )
    .bind(
      id,
      account.id,
      now,
      now,
      expiresAt,
      preview?.title ?? null,
      preview?.summary ?? null,
      await sha256Base64Url(deleteToken),
      account.id
    )
    .run();
  if (placed.meta.changes === 0) throw new HttpError(401, 'unauthorized', 'Sign in to gnosis.to.');
  await ctx.env.BLOBS.put(key, stored, { httpMetadata: { contentType: 'application/json' } });
  let results: D1Result[];
  try {
    results = await ctx.env.DB.batch([
      ctx.env.DB.prepare(
        `INSERT INTO versions (link_id, n, size, created_at)
         SELECT ?, 1, ?, ? WHERE EXISTS (SELECT 1 FROM links WHERE id = ? AND deleted_at IS NULL)`
      ).bind(id, stored.length, now, id),
      // Nothing but this request touches a row that is not ready, unless the cron or an account deletion purged it.
      ctx.env.DB.prepare(
        `UPDATE links SET ready = 1, blobs_pending = CASE WHEN sweep_generation = 1 THEN 0 ELSE blobs_pending END
         WHERE id = ? AND deleted_at IS NULL`
      ).bind(id),
      recountBytes(ctx, account.id),
    ]);
  } catch (error) {
    // D1 can fail after it committed: the version saved means the link is made, and its blob must stay.
    const saved = await versionSaved(ctx, id, 1);
    if (saved) return created();
    if (saved === false) await deleteBlobs(ctx, [key]);
    throw error;
  }
  if (results[0].meta.changes === 0) {
    await deleteBlobs(ctx, [key]);
    throw new HttpError(401, 'unauthorized', 'Sign in to gnosis.to.');
  }
  return created();
}

/**
 * PUT /api/links/:id/versions `{envelope, preview?}` → 201 `{version, pruned}`. Keeps the newest 20 versions: adding
 * the 21st deletes the oldest. `preview` replaces the preview text (null clears it; leaving it out keeps it). 409 when
 * newer versions added at the same time already pushed this one out of the 20.
 */
export async function addVersion(ctx: Context, request: Request, id: string): Promise<Response> {
  const account = await authenticate(ctx, request);
  await countWrite(ctx, account);
  await ownedLink(ctx, account, id);
  const body = await readJson(request, requestLimit);
  const stored = storedEnvelope(body.envelope);
  const preview = parsePreview(body.preview);

  // The quota check estimates what pruning frees; the batch below prunes and recounts from the rows themselves.
  const versions = await loadVersions(ctx, id);
  const freed = versions
    .slice(0, Math.max(0, versions.length - (LIMITS.versions - 1)))
    .reduce((sum, version) => sum + version.size, 0);
  checkQuota(account, stored.length, freed);

  const now = ctx.now();
  // Flagged from here: until this request finishes, R2 may hold a blob (its own, or pruned ones) with no row.
  const allocated = await ctx.env.DB.prepare(
    `UPDATE links SET next_version = next_version + 1, updated_at = ?, blobs_pending = 1,
       sweep_generation = sweep_generation + 1
     WHERE id = ? AND owner_id = ? AND deleted_at IS NULL AND ready = 1
     RETURNING next_version - 1 AS n, sweep_generation AS generation`
  )
    .bind(now, id, account.id)
    .first<{ n: number; generation: number }>();
  if (!allocated) throw await goneError(ctx, id);
  const { n, generation } = allocated;
  const key = blobKey(id, n);
  await ctx.env.BLOBS.put(key, stored, { httpMetadata: { contentType: 'application/json' } });

  const statements = [
    // Only while the link lives: a version racing a delete adds nothing.
    ctx.env.DB.prepare(
      `INSERT INTO versions (link_id, n, size, created_at)
       SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM links WHERE id = ? AND deleted_at IS NULL)`
    ).bind(id, n, stored.length, now, id),
    // Keeps the newest 20 rows, whatever other writes did in between.
    ctx.env.DB.prepare(
      `DELETE FROM versions WHERE link_id = ?
         AND n NOT IN (SELECT n FROM versions WHERE link_id = ? ORDER BY n DESC LIMIT ?)
       RETURNING n`
    ).bind(id, id, LIMITS.versions),
    recountBytes(ctx, account.id),
  ];
  if (preview !== undefined)
    statements.push(
      ctx.env.DB.prepare(
        'UPDATE links SET preview_title = ?, preview_summary = ? WHERE id = ? AND deleted_at IS NULL'
      ).bind(preview?.title ?? null, preview?.summary ?? null, id)
    );
  let results: D1Result[];
  try {
    results = await ctx.env.DB.batch(statements);
  } catch (error) {
    // D1 can fail after it committed: the version saved means its blob must stay. What it pruned, the cron sweeps.
    const saved = await versionSaved(ctx, id, n);
    if (saved) return json({ version: n, pruned: [] }, 201);
    if (saved === false) await deleteBlobs(ctx, [key]);
    throw error;
  }
  if (results[0].meta.changes === 0) {
    await deleteBlobs(ctx, [key]);
    throw await goneError(ctx, id);
  }
  const pruned = (results[1].results as { n: number }[]).map((row) => row.n).sort((a, b) => a - b);
  // The records went first, so no kept version ever points at a missing blob. The flag set at allocation is cleared
  // only if no other write raised the generation since; a failed delete raises it again for the cron.
  if (
    await deleteBlobs(
      ctx,
      pruned.map((number) => blobKey(id, number))
    )
  )
    await ctx.env.DB.prepare('UPDATE links SET blobs_pending = 0 WHERE id = ? AND sweep_generation = ?')
      .bind(id, generation)
      .run()
      .catch(() => undefined);
  else await flagBlobs(ctx, id);
  if (pruned.includes(n))
    throw new HttpError(409, 'version_pruned', 'Newer versions were added at the same time, so this one is not kept.');
  return json({ version: n, pruned }, 201);
}

/**
 * Deletes every version and leaves a tombstone: no owner, no preview, no delete token, and the reason, so the link reads
 * "deleted by its owner" (or "expired") instead of not found. The tombstone is written only if the link is still live,
 * so of two racing purges one does the work. Its blobs go after the records; if R2 fails, `blobs_pending` stays set and
 * the cron sweeps them.
 */
export async function purgeLink(ctx: Context, link: LinkRow, reason: GoneReason): Promise<void> {
  const statements = [
    ctx.env.DB.prepare(
      `UPDATE links SET owner_id = NULL, preview_title = NULL, preview_summary = NULL, delete_token_hash = NULL,
         deleted_at = ?, deleted_reason = ?, blobs_pending = 1, sweep_generation = sweep_generation + 1
       WHERE id = ? AND deleted_at IS NULL`
    ).bind(ctx.now(), reason, link.id),
    ctx.env.DB.prepare('DELETE FROM versions WHERE link_id = ?').bind(link.id),
  ];
  // A recount, so it is right whether or not this purge wrote the tombstone; with no owner there is nothing to count.
  if (link.owner_id !== null) statements.push(recountBytes(ctx, link.owner_id));
  const results = await ctx.env.DB.batch(statements);
  if (results[0].meta.changes === 0) return;
  await sweepBlobs(ctx, link.id);
}

/**
 * DELETE /api/links/:id → 204. The owner's session, or the link's delete token in `X-Delete-Token` (returned when the
 * link was made, so a link can be deleted after signing out).
 */
export async function deleteLink(ctx: Context, request: Request, id: string): Promise<Response> {
  const deleteToken = request.headers.get('X-Delete-Token');
  let link: LinkRow;
  if (deleteToken !== null && !request.headers.has('Authorization')) {
    await rateLimit(ctx, await clientKey(ctx, request, 'delete'), writesPerHour(ctx.env));
    link = await liveOrExpired(ctx, id);
    if (
      !link.delete_token_hash ||
      !/^[A-Za-z0-9_-]{43}$/.test(deleteToken) ||
      (await sha256Base64Url(deleteToken)) !== link.delete_token_hash
    )
      throw new HttpError(403, 'forbidden', 'Only the link’s owner can delete it.');
  } else {
    const account = await authenticate(ctx, request);
    await countWrite(ctx, account);
    link = await liveOrExpired(ctx, id);
    if (link.owner_id !== account.id) throw new HttpError(403, 'forbidden', 'Only the link’s owner can delete it.');
  }
  await purgeLink(ctx, link, 'owner');
  return new Response(null, { status: 204, headers: apiHeaders() });
}

/** An owner may delete a link that has expired but not yet been cleaned up. */
async function liveOrExpired(ctx: Context, id: string): Promise<LinkRow> {
  const link = await loadLink(ctx, checkLinkId(id));
  if (!link?.ready) throw notFound();
  if (link.deleted_at !== null) throw goneHttp(goneReason(ctx, link) ?? 'owner');
  return link;
}

/** GET /api/me/links: the account's live links, for Settings → Shared links. Only the owner sees view counts. */
export async function listMyLinks(ctx: Context, request: Request): Promise<Response> {
  const account = await authenticate(ctx, request);
  const { results } = await ctx.env.DB.prepare(
    `SELECT l.id, l.created_at, l.updated_at, l.expires_at, l.preview_title, l.preview_summary, l.view_count,
       COUNT(v.n) AS versions, COALESCE(SUM(v.size), 0) AS bytes, MAX(v.n) AS latest
     FROM links l LEFT JOIN versions v ON v.link_id = l.id
     WHERE l.owner_id = ? AND l.deleted_at IS NULL AND l.ready = 1
     GROUP BY l.id ORDER BY l.updated_at DESC`
  )
    .bind(account.id)
    .all<LinkRow & { versions: number; bytes: number; latest: number | null }>();
  return json({
    account: { id: account.id, login: account.login },
    bytesUsed: account.bytes_used,
    bytesLimit: LIMITS.accountBytes,
    links: results.map((link) => ({
      id: link.id,
      createdAt: iso(link.created_at),
      updatedAt: iso(link.updated_at),
      expiresAt: iso(link.expires_at),
      expired: isExpired(ctx, link),
      preview: link.preview_title === null ? null : { title: link.preview_title, summary: link.preview_summary },
      versions: link.versions,
      latest: link.latest,
      bytes: link.bytes,
      views: link.view_count,
    })),
  });
}

/**
 * DELETE /api/me: deletes every link of the account, then the account. All the records go in one batch; as many links'
 * blobs as SWEEP_BATCH and the subrequest limit allow go now, and the cron sweeps the rest (`blobs_pending`). The
 * account row stays as a tombstone with its login cleared and its session epoch raised, so no token issued before now
 * works again, even if the same GitHub user signs in anew. A banned account may do this too; the ban stays.
 */
export async function deleteAccount(ctx: Context, request: Request): Promise<Response> {
  const account = await authenticate(ctx, request, true);
  // This request's own subrequests: the session check, the select and the batch.
  const budget = new Budget(subrequestLimit(ctx.env) - 3);
  const now = ctx.now();
  const { results: links } = await ctx.env.DB.prepare('SELECT id FROM links WHERE owner_id = ? AND deleted_at IS NULL')
    .bind(account.id)
    .all<{ id: string }>();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      'DELETE FROM versions WHERE link_id IN (SELECT id FROM links WHERE owner_id = ? AND deleted_at IS NULL)'
    ).bind(account.id),
    ctx.env.DB.prepare(
      `UPDATE links SET owner_id = NULL, preview_title = NULL, preview_summary = NULL, delete_token_hash = NULL,
         deleted_at = ?, deleted_reason = 'owner', blobs_pending = 1, sweep_generation = sweep_generation + 1
       WHERE owner_id = ? AND deleted_at IS NULL`
    ).bind(now, account.id),
    ctx.env.DB.prepare(
      `UPDATE accounts SET login = '', bytes_used = 0, deleted_at = ?, session_epoch = session_epoch + 1 WHERE id = ?`
    ).bind(now, account.id),
  ]);
  for (const link of links.slice(0, sweepBatch(ctx.env))) {
    if (!budget.take(OPS.sweep)) break;
    await sweepBlobs(ctx, link.id);
  }
  return new Response(null, { status: 204, headers: apiHeaders() });
}

// ── Readers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

function linkMetadata(link: LinkRow, versions: VersionRow[]) {
  return {
    id: link.id,
    createdAt: iso(link.created_at),
    updatedAt: iso(link.updated_at),
    expiresAt: iso(link.expires_at),
    deleted: false,
    latest: versions.at(-1)?.n ?? null,
    versions: versions.map((version) => ({ n: version.n, size: version.size, createdAt: iso(version.created_at) })),
    // Only text the owner opted in to; null otherwise.
    preview: link.preview_title === null ? null : { title: link.preview_title, summary: link.preview_summary },
  };
}

/** GET /api/links/:id → the versions, expiry and opt-in preview; 410 `{deleted: true, reason}` once gone. */
export async function getLink(ctx: Context, id: string): Promise<Response> {
  const link = await loadLink(ctx, checkLinkId(id));
  if (!link?.ready) throw notFound();
  const reason = goneReason(ctx, link);
  if (reason)
    return json({ id: link.id, deleted: true, reason, error: GONE[reason].code, message: GONE[reason].message }, 410);
  return json(linkMetadata(link, await loadVersions(ctx, id)));
}

/** GET /api/links/:id/versions/:n → the envelope. Each fetch adds one to the link's view count; nothing else is kept. */
export async function getVersionBlob(ctx: Context, id: string, nText: string): Promise<Response> {
  if (!/^[1-9]\d{0,8}$/.test(nText)) throw new HttpError(404, 'not_found', 'No such version.');
  const link = await liveLink(ctx, id);
  const n = Number(nText);
  const version = await ctx.env.DB.prepare(
    'SELECT n, (SELECT MAX(n) FROM versions WHERE link_id = ?) AS latest FROM versions WHERE link_id = ? AND n = ?'
  )
    .bind(link.id, link.id, n)
    .first<{ n: number; latest: number }>();
  if (!version) throw new HttpError(404, 'not_found', 'No such version. It may have been replaced by newer ones.');
  const object = await ctx.env.BLOBS.get(blobKey(link.id, n));
  if (!object) throw new HttpError(404, 'not_found', 'No such version.');
  const count = ctx.env.DB.prepare('UPDATE links SET view_count = view_count + 1 WHERE id = ? RETURNING view_count').bind(link.id);
  if (!usageEnabled(ctx.env)) await count.run();
  else {
    // One batch (one subrequest): the owner's count, and a claim on this link's usage event for the hour. The claim is
    // a rate-limit row, keyed by a hash of the link id, that the hourly cleanup drops. It returns a row only when this
    // view made it, so a script that loops on this call sends at most one event per link per hour.
    const [counted, claimed] = await ctx.env.DB.batch([
      count,
      ctx.env.DB.prepare(
        'INSERT INTO rate_limits (key, window, count) VALUES (?, ?, 1) ON CONFLICT (key, window) DO NOTHING RETURNING count'
      ).bind(await viewClaimKey(ctx, link.id), Math.floor(ctx.now() / HOUR)),
    ]);
    // Anonymous usage statistics, from this server after the response: never anything about the reader or the link.
    if (claimed.results.length)
      trackView(ctx, {
        version: n === version.latest ? 'latest' : 'pinned',
        first: (counted.results[0] as { view_count?: number } | undefined)?.view_count === 1,
      });
  }
  return new Response(object.body, {
    headers: apiHeaders({ 'Content-Type': 'application/json', 'Content-Length': String(object.size) }),
  });
}

/** POST /api/report/:id `{reason}` → 202. Kept for review; it changes nothing on its own (README: takedowns). */
export async function reportLink(ctx: Context, request: Request, id: string): Promise<Response> {
  await rateLimit(ctx, await clientKey(ctx, request, 'report'), LIMITS.reportsPerHour);
  const body = await readJson(request, LIMITS.smallBodyBytes);
  const reason = body.reason;
  if (typeof reason !== 'string' || !reason.trim() || reason.length > LIMITS.reportReason)
    throw new HttpError(400, 'bad_request', `reason must be 1 to ${LIMITS.reportReason} characters.`);
  const link = await loadLink(ctx, checkLinkId(id));
  if (!link?.ready) throw notFound();
  await ctx.env.DB.prepare('INSERT INTO reports (link_id, reason, created_at) VALUES (?, ?, ?)')
    .bind(link.id, reason.trim(), ctx.now())
    .run();
  return json({ received: true }, 202);
}

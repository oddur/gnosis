import { authenticate, type Account } from './auth';
import { LIMITS, writesPerHour, type Context } from './env';
import { HttpError, apiHeaders, json, readJson, sha256Base64Url } from './http';
import { LINK_ID, newLinkId, newSecret } from './ids';
import { clientKey, rateLimit } from './limits';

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
export const isLive = (ctx: Context, link: LinkRow) => link.deleted_at === null && !isExpired(ctx, link);

/** A link readers can open: 404 when there is none, 410 when it was deleted or has expired. */
async function liveLink(ctx: Context, id: string): Promise<LinkRow> {
  const link = await loadLink(ctx, checkLinkId(id));
  if (!link) throw new HttpError(404, 'not_found', 'No such link.');
  if (link.deleted_at !== null)
    throw new HttpError(
      410,
      'deleted',
      link.deleted_reason === 'expired' ? 'This link has expired.' : 'This link was deleted by its owner.'
    );
  if (isExpired(ctx, link)) throw new HttpError(410, 'expired', 'This link has expired.');
  return link;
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

/** POST /api/links `{envelope, expiresInDays?, preview?}` → 201 `{id, version, deleteToken, expiresAt}`. */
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
  await ctx.env.BLOBS.put(blobKey(id, 1), stored, { httpMetadata: { contentType: 'application/json' } });
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `INSERT INTO links (id, owner_id, created_at, updated_at, expires_at, preview_title, preview_summary, next_version, delete_token_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, 2, ?)`
    ).bind(
      id,
      account.id,
      now,
      now,
      expiresAt,
      preview?.title ?? null,
      preview?.summary ?? null,
      await sha256Base64Url(deleteToken)
    ),
    ctx.env.DB.prepare('INSERT INTO versions (link_id, n, size, created_at) VALUES (?, 1, ?, ?)').bind(
      id,
      stored.length,
      now
    ),
    ctx.env.DB.prepare('UPDATE accounts SET bytes_used = bytes_used + ? WHERE id = ?').bind(stored.length, account.id),
  ]);
  return json({ id, version: 1, deleteToken, expiresAt: iso(expiresAt) }, 201);
}

/**
 * PUT /api/links/:id/versions `{envelope, preview?}` → 201 `{version, pruned}`. Keeps the newest 20 versions: adding
 * the 21st deletes the oldest. `preview` replaces the preview text (null clears it; leaving it out keeps it).
 */
export async function addVersion(ctx: Context, request: Request, id: string): Promise<Response> {
  const account = await authenticate(ctx, request);
  await countWrite(ctx, account);
  await ownedLink(ctx, account, id);
  const body = await readJson(request, requestLimit);
  const stored = storedEnvelope(body.envelope);
  const preview = parsePreview(body.preview);

  const versions = await loadVersions(ctx, id);
  const pruned = versions.slice(0, Math.max(0, versions.length - (LIMITS.versions - 1)));
  const freed = pruned.reduce((sum, version) => sum + version.size, 0);
  checkQuota(account, stored.length, freed);

  const now = ctx.now();
  const allocated = await ctx.env.DB.prepare(
    `UPDATE links SET next_version = next_version + 1, updated_at = ?
     WHERE id = ? AND owner_id = ? AND deleted_at IS NULL
     RETURNING next_version - 1 AS n`
  )
    .bind(now, id, account.id)
    .first<{ n: number }>();
  if (!allocated) throw new HttpError(410, 'deleted', 'This link was deleted.');
  const n = allocated.n;
  await ctx.env.BLOBS.put(blobKey(id, n), stored, { httpMetadata: { contentType: 'application/json' } });

  const statements = [
    ctx.env.DB.prepare('INSERT INTO versions (link_id, n, size, created_at) VALUES (?, ?, ?, ?)').bind(
      id,
      n,
      stored.length,
      now
    ),
    ctx.env.DB.prepare('UPDATE accounts SET bytes_used = bytes_used + ? WHERE id = ?').bind(
      stored.length - freed,
      account.id
    ),
    ...pruned.map((version) =>
      ctx.env.DB.prepare('DELETE FROM versions WHERE link_id = ? AND n = ?').bind(id, version.n)
    ),
  ];
  if (preview !== undefined)
    statements.push(
      ctx.env.DB.prepare('UPDATE links SET preview_title = ?, preview_summary = ? WHERE id = ?').bind(
        preview?.title ?? null,
        preview?.summary ?? null,
        id
      )
    );
  await ctx.env.DB.batch(statements);
  // The records go first, so no kept version ever points at a missing blob.
  if (pruned.length) await ctx.env.BLOBS.delete(pruned.map((version) => blobKey(id, version.n)));
  return json({ version: n, pruned: pruned.map((version) => version.n) }, 201);
}

/**
 * Deletes every version's blob and leaves a tombstone: no owner, no preview, no delete token, and the reason, so the
 * link reads "deleted by its owner" (or "expired") instead of not found.
 */
export async function purgeLink(ctx: Context, link: LinkRow, reason: 'owner' | 'expired' | 'removed'): Promise<void> {
  const versions = await loadVersions(ctx, link.id);
  const bytes = versions.reduce((sum, version) => sum + version.size, 0);
  const statements = [
    ctx.env.DB.prepare(
      `UPDATE links SET owner_id = NULL, preview_title = NULL, preview_summary = NULL, delete_token_hash = NULL,
         deleted_at = ?, deleted_reason = ? WHERE id = ?`
    ).bind(ctx.now(), reason, link.id),
    ctx.env.DB.prepare('DELETE FROM versions WHERE link_id = ?').bind(link.id),
  ];
  if (link.owner_id !== null && bytes)
    statements.push(
      ctx.env.DB.prepare('UPDATE accounts SET bytes_used = MAX(0, bytes_used - ?) WHERE id = ?').bind(
        bytes,
        link.owner_id
      )
    );
  await ctx.env.DB.batch(statements);
  // Every object under the link's prefix, so a blob whose record was never written goes too.
  let cursor: string | undefined;
  do {
    const page = await ctx.env.BLOBS.list({ prefix: `links/${link.id}/`, cursor, limit: 1000 });
    if (page.objects.length) await ctx.env.BLOBS.delete(page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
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
  if (!link) throw new HttpError(404, 'not_found', 'No such link.');
  if (link.deleted_at !== null) throw new HttpError(410, 'deleted', 'This link was already deleted.');
  return link;
}

/** GET /api/me/links: the account's live links, for Settings → Shared links. Only the owner sees view counts. */
export async function listMyLinks(ctx: Context, request: Request): Promise<Response> {
  const account = await authenticate(ctx, request);
  const { results } = await ctx.env.DB.prepare(
    `SELECT l.id, l.created_at, l.updated_at, l.expires_at, l.preview_title, l.preview_summary, l.view_count,
       COUNT(v.n) AS versions, COALESCE(SUM(v.size), 0) AS bytes, MAX(v.n) AS latest
     FROM links l LEFT JOIN versions v ON v.link_id = l.id
     WHERE l.owner_id = ? AND l.deleted_at IS NULL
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

/** DELETE /api/me: deletes every link of the account, then the account. Every session ends with it. */
export async function deleteAccount(ctx: Context, request: Request): Promise<Response> {
  const account = await authenticate(ctx, request);
  for (;;) {
    const { results } = await ctx.env.DB.prepare(
      'SELECT * FROM links WHERE owner_id = ? AND deleted_at IS NULL LIMIT 50'
    )
      .bind(account.id)
      .all<LinkRow>();
    if (!results.length) break;
    for (const link of results) await purgeLink(ctx, link, 'owner');
  }
  await ctx.env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(account.id).run();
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
  if (!link) throw new HttpError(404, 'not_found', 'No such link.');
  if (link.deleted_at !== null || isExpired(ctx, link)) {
    const reason = link.deleted_at === null ? 'expired' : (link.deleted_reason ?? 'owner');
    return json({ id: link.id, deleted: true, reason }, 410);
  }
  return json(linkMetadata(link, await loadVersions(ctx, id)));
}

/** GET /api/links/:id/versions/:n → the envelope. Each fetch adds one to the link's view count; nothing else is kept. */
export async function getVersionBlob(ctx: Context, id: string, nText: string): Promise<Response> {
  if (!/^[1-9]\d{0,8}$/.test(nText)) throw new HttpError(404, 'not_found', 'No such version.');
  const link = await liveLink(ctx, id);
  const n = Number(nText);
  const version = await ctx.env.DB.prepare('SELECT n FROM versions WHERE link_id = ? AND n = ?')
    .bind(link.id, n)
    .first();
  if (!version) throw new HttpError(404, 'not_found', 'No such version. It may have been replaced by newer ones.');
  const object = await ctx.env.BLOBS.get(blobKey(link.id, n));
  if (!object) throw new HttpError(404, 'not_found', 'No such version.');
  await ctx.env.DB.prepare('UPDATE links SET view_count = view_count + 1 WHERE id = ?').bind(link.id).run();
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
  if (!link) throw new HttpError(404, 'not_found', 'No such link.');
  await ctx.env.DB.prepare('INSERT INTO reports (link_id, reason, created_at) VALUES (?, ?, ?)')
    .bind(link.id, reason.trim(), ctx.now())
    .run();
  return json({ received: true }, 202);
}

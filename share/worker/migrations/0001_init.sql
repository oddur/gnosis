-- Share links: accounts, links, versions, reports and rate-limit counters.
-- Apply with `npx wrangler d1 migrations apply gnosis-share --remote` (see README.md). The tests load this file too.

-- One row per GitHub user who signed in. Only the numeric GitHub id and the login are kept; no token.
-- Deleting an account keeps the row as a tombstone (login cleared, epoch raised), so a token issued before the deletion
-- never works again, even after the same GitHub user signs in anew.
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,               -- GitHub user id
  login TEXT NOT NULL,
  created_at INTEGER NOT NULL,          -- ms since epoch
  -- Raised to end every session at once (account deletion, a ban). Tokens carry the epoch they were issued in.
  session_epoch INTEGER NOT NULL DEFAULT 0,
  banned INTEGER NOT NULL DEFAULT 0,
  -- Bytes of every kept version of every live link, for the 1 GB limit.
  bytes_used INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER
);

-- A link. A deleted or expired link keeps its row without owner data (a tombstone), so readers see why it is gone.
CREATE TABLE links (
  id TEXT PRIMARY KEY,                  -- 22 base62 characters, 128 random bits
  owner_id INTEGER,                     -- NULL once deleted
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER,                   -- NULL: until deleted
  deleted_at INTEGER,
  deleted_reason TEXT,                  -- 'owner' | 'expired' | 'removed'
  -- Opt-in link-preview text. NULL unless the owner chose "Show title in link previews".
  preview_title TEXT,
  preview_summary TEXT,
  view_count INTEGER NOT NULL DEFAULT 0, -- blob fetches; no per-reader data
  next_version INTEGER NOT NULL DEFAULT 1,
  delete_token_hash TEXT,               -- SHA-256 of the delete token, base64url
  -- 0 from the moment a create writes this row until its first version is saved. Readers see no such link; the cron
  -- purges one left at 0 (a create that failed half way) after ABANDONED_AFTER.
  ready INTEGER NOT NULL DEFAULT 1,
  -- 1 while R2 may hold blobs with no version row: a write in flight, or a purge or prune whose R2 delete has not
  -- finished. The cron sweeps.
  blobs_pending INTEGER NOT NULL DEFAULT 0,
  -- Raised by every step that sets blobs_pending. A sweep clears the flag only if this is what it read at its start,
  -- so a blob flagged during the sweep is never forgotten.
  sweep_generation INTEGER NOT NULL DEFAULT 0,
  -- When the cron last tried this link (purge or sweep). It works oldest first, so a link that keeps failing goes to
  -- the back and cannot starve the rest.
  sweep_attempted_at INTEGER
);
CREATE INDEX links_owner ON links (owner_id);
CREATE INDEX links_blobs_pending ON links (sweep_attempted_at) WHERE blobs_pending = 1;
CREATE INDEX links_expiry ON links (expires_at) WHERE deleted_at IS NULL AND expires_at IS NOT NULL;
CREATE INDEX links_unready ON links (created_at) WHERE deleted_at IS NULL AND ready = 0;

-- A kept version. Its ciphertext is the R2 object `links/<link_id>/<n>`.
CREATE TABLE versions (
  link_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (link_id, n)
);

CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Fixed-window counters. `key` is `write:<account>`, or a keyed hash of a client address; never the address itself.
CREATE TABLE rate_limits (
  key TEXT NOT NULL,
  window INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, window)
);

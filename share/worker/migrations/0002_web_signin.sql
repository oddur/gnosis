-- Browser sign-in (src/web-signin.ts): GitHub's web flow, handed back to the app with a one-time code bound to PKCE.
-- One row per sign-in started. `nonce` is the state the Worker sends to GitHub. Once GitHub returns, the row holds the
-- hash of the handoff code the app exchanges, never the code itself. A row is deleted when its code is exchanged, and
-- the hourly cleanup drops rows past their lifetime. No GitHub token or session token is ever stored here.
CREATE TABLE web_signins (
  nonce TEXT PRIMARY KEY,               -- 43 base64url characters (256 random bits), sent to GitHub as `state`
  challenge TEXT NOT NULL,              -- the app's PKCE challenge: base64url SHA-256 of its verifier
  app_state TEXT NOT NULL,              -- the app's state, sent back to it with the handoff code
  created_at INTEGER NOT NULL,          -- ms since epoch; GitHub must return within 10 minutes
  handoff_hash TEXT,                    -- SHA-256 of the handoff code, base64url; set once, by the callback
  handoff_expires_at INTEGER,           -- the code works for 10 minutes
  github_id INTEGER,                    -- who signed in, set with the code; the account is saved only at the exchange,
  github_login TEXT                     -- after the verifier matches
);
CREATE UNIQUE INDEX web_signins_handoff ON web_signins (handoff_hash) WHERE handoff_hash IS NOT NULL;
CREATE INDEX web_signins_created ON web_signins (created_at);

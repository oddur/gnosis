# gnosis.to share links (Cloudflare Worker)

This Worker serves end-to-end encrypted explanation links: `https://gnosis.to/e/<id>#key=…`. The design is in
`~/.local/share/gnosis-tools/share-design.md`. It is not part of the Electron build. It has its own `package.json` and
lockfile, and the root `tsconfig.json` excludes this folder.

- The app encrypts a snapshot with `lib/share-crypto.ts`: the JSON is gzipped, then sealed with AES-256-GCM under a
  random key and a random 96-bit IV. The key goes only into the URL fragment, which browsers never send to a server.
- The Worker stores only the envelope `{v:1, iv, ct}` (R2) and a small record per link (D1).
- A reader opens `gnosis.to/e/<id>`. That page frames `<content origin>/c/<id>` in a sandbox and passes it the fragment
  by `postMessage`. The frame fetches the envelope from its own origin, decrypts it, and renders it.

## Layout

| Path | What |
| --- | --- |
| `src/index.ts` | The Worker's entry: `fetch` and the cron's `scheduled`. |
| `src/app.ts` | The router. The shell origin serves `/e/*` and the API. The content origin serves `/c/*` and the read-only calls. |
| `src/auth.ts` | GitHub device-flow sign-in and the Worker's session tokens. |
| `src/web-signin.ts` | Browser sign-in: GitHub's web flow, handed back to the app with a one-time code bound to PKCE. |
| `src/links.ts` | Links, versions, limits, delete, the owner's list, reports. |
| `src/pages.ts` | The shell page and the content page, with their headers. |
| `src/page-html.ts` | The two pages' HTML and CSPs, as pure functions. The app's browser check serves the same pages. |
| `src/client/content.ts` | The content page's script. `scripts/build-client.mjs` bundles it with `lib/share-crypto.ts`. |
| `src/generated/` | Built by `scripts/build-client.mjs` (git-ignored): the content script, and the app's reader template from `vite.reader.config.ts`. |
| `src/usage.ts` | The anonymous `share_view` event to Aptabase, sent after a counted view (see Usage statistics). |
| `src/cleanup.ts` | The hourly cleanup: expired links and old rate-limit counters. |
| `migrations/` | The D1 schema. |
| `test/` | Handler tests under Node: D1 is `node:sqlite` running the real migration, R2 is a Map, GitHub is a fake fetch. |

## Develop and test

```sh
npm ci              # at the repository root: the reader builds with the app's packages
cd share/worker
npm ci
npm test            # builds the content script and the reader, then runs test/*.test.ts (no network, no Cloudflare account)
npm run typecheck
```

`GNOSIS_READER_TEMPLATE=<path>` uses a reader template that is already built instead of building one. CI runs these in
the `Share Worker` job when `share/` or the reader's files change, and on every push to main that changes the app.

`lib/share-crypto.ts` has its own tests in the app: `tests/share-crypto.test.ts`, run by the root `npm test`.

## Deploy (after the checklist)

Do these steps once, after gnosis.to is on Cloudflare and the GitHub OAuth app exists. Steps 1–4 are done for the live
deployment: `wrangler.toml` holds its database id, content origin and client id.

1. Sign in: `npx wrangler login`.
2. Create the database, then copy the `database_id` it prints into `wrangler.toml`:
   ```sh
   npx wrangler d1 create gnosis-share
   npx wrangler d1 migrations apply gnosis-share --remote
   ```
3. Create the private bucket. Do not give it public access or a custom domain:
   ```sh
   npx wrangler r2 bucket create gnosis-share-blobs
   ```
4. Set these in `wrangler.toml`. They hold the live deployment's values. A separate deployment replaces all of them, plus `SHELL_ORIGIN` and the two
   gnosis.to routes; the app's link base (`https://gnosis.to`) is fixed in `lib/share-crypto.ts`. Deploy only from main.
   - `database_id`: printed by step 2.
   - `GITHUB_CLIENT_ID`: the OAuth app's client id. The app must have **Enable Device Flow** turned on, and its
     **Authorization callback URL** must be `https://gnosis.to/api/auth/web/callback` (`<SHELL_ORIGIN>/api/auth/web/callback`).
     It needs no scopes.
   - `CONTENT_ORIGIN`, and the third `routes` entry (a Worker custom domain, so the deploy creates its DNS record and
     certificate; delete any existing DNS record for that host first): the content origin, `https://share.gnosis.to`.
     It must differ from gnosis.to. It is another origin on the same site, which is an accepted trade-off. The reader
     renders sharer-controlled content (sanitized explanation HTML and generated SVG), so a sanitizer bypass would run
     script on share.gnosis.to. That script would count as same-site to gnosis.to, which is harmless only while nothing
     on gnosis.to sets cookies (the API takes bearer tokens from the app). Keep Bot Fight Mode and challenges off for the gnosis.to zone, since they set cookies on
     `.gnosis.to`. If gnosis.to ever needs cookies, move the content origin to its own registrable domain.
5. Set the secrets:
   ```sh
   openssl rand -base64 48 | npx wrangler secret put SESSION_SECRET
   npx wrangler secret put GITHUB_CLIENT_SECRET   # the OAuth app's client secret: browser sign-in needs it
   ```
6. Deploy from a checkout with the app's packages installed (`npm ci` at the root), so the build can inline the reader:
   `npx wrangler deploy`. The routes take only `gnosis.to/e/*`, `gnosis.to/api/*` and share.gnosis.to. GitHub Pages
   keeps serving the rest of gnosis.to.
7. Check:
   - `curl -i https://gnosis.to/e/0000000000000000000000` returns the shell page with "Gnosis explanation · private".
   - `curl -i https://share.gnosis.to/api/links/0000000000000000000000` returns `404 not_found`.

The cron trigger (`17 * * * *`) is set by the deploy. Changing `SESSION_SECRET` signs every user out.

### Bindings and settings

| Name | Kind | What |
| --- | --- | --- |
| `DB` | D1 | Accounts, links, versions, reports, rate-limit counters. |
| `BLOBS` | R2 | One object per version: `links/<id>/<n>`, the envelope JSON. |
| `SHELL_ORIGIN` | var | `https://gnosis.to` |
| `CONTENT_ORIGIN` | var | The reader's origin: `https://share.gnosis.to`. |
| `GITHUB_CLIENT_ID` | var | The OAuth app's client id. |
| `ALLOWED_ORIGINS` | var | Browser origins allowed to call the API (CORS), comma-separated. Empty by default, because the app calls from its main process. |
| `WRITES_PER_HOUR` | var | Writes per account per hour. Default 60. |
| `SWEEP_BATCH` | var | Links one cron run, or one `DELETE /api/me`, cleans up. Default 10. |
| `SUBREQUEST_LIMIT` | var | D1 queries and R2 calls one invocation may make. Default 50, the free plan's limit. On the Workers paid plan, set it to `1000` and raise `SWEEP_BATCH` (for example to `100`). |
| `APTABASE_APP_KEY` | var | The "Gnosis Share" Aptabase app's key for anonymous view counts (below), such as `A-EU-…`. Separate from the desktop app's. Empty: no events are sent. |
| `SESSION_SECRET` | secret | At least 32 characters. It signs session tokens and keys the client-address hashes for rate limits. |
| `GITHUB_CLIENT_SECRET` | secret | Exchanges GitHub's code in the browser sign-in, and revokes each sign-in's GitHub token: revocation needs it, in both flows. Without it, browser sign-in fails closed, only the device flow works, and its GitHub tokens are dropped without being revoked. |

### Takedowns

Reports go to the `reports` table. Nothing changes on its own. To review and act:

```sh
npx wrangler d1 execute gnosis-share --remote --command "SELECT * FROM reports ORDER BY created_at DESC LIMIT 20"
# Ban an account (ends its sessions, refuses sign-in):
npx wrangler d1 execute gnosis-share --remote --command "UPDATE accounts SET banned = 1, session_epoch = session_epoch + 1 WHERE id = <github id>"
```

To remove one link, delete its R2 objects (`links/<id>/`). Then mark the row `deleted_at = <ms>, deleted_reason = 'removed'`
and clear `owner_id` and the preview fields. An admin endpoint for this can come later.

## API

The app uses the API from its main process on `https://gnosis.to`. Bodies are JSON (`Content-Type: application/json`).
Errors are `{error, message}`. `error` is a stable code: `unauthorized`, `forbidden`, `not_found`, `deleted`,
`expired`, `too_large`, `quota_exceeded`, `rate_limited` (with `Retry-After`), `bad_envelope`, `bad_preview`,
`bad_expiry`, `bad_request`. Authenticated calls send `Authorization: Bearer <accessToken>`.

### Sign-in (GitHub, no scopes)

The app signs in in the browser first. The device flow stays as its fallback, "Use a code instead", for when the
browser can't return to the app (for example a development build without the `gnosis://` handler).

**Browser sign-in.** The app first asks `GET /api/auth/methods` → `{web: boolean}`: `web` is true when the client
secret is set. When it is false, or in a development build (which can't receive `gnosis://`), Sign in with GitHub runs
the device flow. Otherwise the app makes a PKCE verifier (kept in its main process only), its S256 challenge, and a random
`state`, then opens the system browser:

| Step | Call | What happens |
| --- | --- | --- |
| 1 | `GET /api/auth/web/start?challenge=<S256>&state=<app state>&redirect=gnosis` | Checks the inputs (`challenge`: 43 base64url characters; `state`: 16–128; `redirect` must be `gnosis`), stores them with a new nonce for 10 minutes, and redirects (`302`) to GitHub's authorize page with `scope=` and the nonce as `state`. |
| 2 | `GET /api/auth/web/callback?code&state` (GitHub) | Claims the nonce (once, within 10 minutes), exchanges GitHub's code with the client secret, reads the user id and login, revokes the GitHub token, and makes a handoff code that works once for 10 minutes (the PKCE verifier binds it). It keeps only the id and login with the code; no account is saved yet. Answers with a page that opens `gnosis://share-signin?code=<handoff>&state=<app state>`, with a "Return to Gnosis" link. |
| 3 | `POST /api/auth/web/exchange` `{code, verifier}` | The app checks `state` first. The Worker deletes the code as it reads it, checks `base64url(SHA-256(verifier))` against the challenge, then saves the account as the device flow does (restoring a deleted one, refusing a banned one with `403 banned`), and answers `200 {status: "signed_in", accessToken, accessTokenExpiresAt, refreshToken, account}`, as the device flow does. `400 invalid_code`: unknown, used, expired, or a wrong verifier (which also spends the code). |

- Once a start request is valid, every failure page also opens `gnosis://share-signin?error=<code>&state=<app state>`,
  so the app stops waiting and says why: `denied`, `expired`, `rate_limited`, `misconfigured`, `github_error` or
  `failed`. An invalid start, or a callback with an unknown nonce, gets no way back to the app.
- The return address is fixed: `redirect` names it, it is not a URL, and anything but `gnosis` is refused.
- No token goes into a URL. The handoff code is useless without the verifier, and the Worker stores only its hash.
- The callback page has `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and the CSP `default-src 'none'`
  with only its own style and its one script by hash, `base-uri 'none'`, `form-action 'none'`, `frame-ancestors 'none'`.
  Errors in steps 1 and 2 are pages too, not JSON.
- Rate limits per client address: 30 starts and 30 exchanges an hour. The hourly cleanup drops sign-ins past their
  lifetime.

**Device flow.**

| Call | Body | Answer |
| --- | --- | --- |
| `POST /api/auth/device` | none | `{deviceCode, userCode, verificationUri, expiresIn, interval}`. Show `userCode` and open `verificationUri`. |
| `POST /api/auth/device/token` | `{deviceCode}` | `202 {status: "pending" \| "slow_down", interval}`: poll again after `interval` seconds. `200 {status: "signed_in", accessToken, accessTokenExpiresAt, refreshToken, account: {id, login}}`. `403 denied`, `410 expired`. |
| `POST /api/auth/refresh` | `{refreshToken}` | The same session fields as a new pair. `401`: sign in again. |
| `POST /api/auth/sign-out` | none (authenticated) | `204`. Ends every session of the account. |

The Worker reads the user's id with `GET /user`, revokes the GitHub token if `GITHUB_CLIENT_SECRET` is set, and then
forgets the token. It stores only the numeric GitHub id and the login. The app's own GitHub token is never sent.
Access tokens last 1 hour. Refresh tokens last 30 days.

### Links

| Call | Body | Answer |
| --- | --- | --- |
| `POST /api/links` | `{envelope, expiresInDays?: 7 \| 30 \| 90 \| null, preview?: {title, summary?} \| null}` | `201 {id, version: 1, deleteToken, expiresAt}` |
| `PUT /api/links/:id/versions` (owner) | `{envelope, preview?}` | `201 {version, pruned: [n…]}`. Leave out `preview` to keep it. Send `null` to clear it. |
| `GET /api/links/:id` | none | `200 {id, createdAt, updatedAt, expiresAt, deleted: false, latest, versions: [{n, size, createdAt}], preview}` or `410 {id, deleted: true, reason: "owner" \| "expired" \| "removed", error, message}`. The error codes are `deleted`, `expired` and `removed`, the same as the blob call returns. |
| `GET /api/links/:id/versions/:n` | none | `200`: the envelope JSON. Each fetch counts one view. |
| `DELETE /api/links/:id` (owner, or `X-Delete-Token: <deleteToken>`) | none | `204`. Deletes every version. The link then reads "deleted by its owner". |
| `GET /api/me/links` | none | `{account, bytesUsed, bytesLimit, links: [{id, createdAt, updatedAt, expiresAt, expired, preview, versions, latest, bytes, views}]}` |
| `DELETE /api/me` | none | `204`. Deletes every link, then the account. The account row stays as a tombstone with its login cleared and its session epoch raised, so no older token works again, even after the same user signs in anew. |
| `POST /api/report/:id` | `{reason}` (1–2000 characters) | `202 {received: true}` |

- `envelope` is `{v: 1, iv, ct}` from `encryptPayload` in `lib/share-crypto.ts`. The server checks only its shape and
  size.
- `preview` is opt-in link-preview text. `title` is 1–200 characters and `summary` is up to 300. Both must be one line.
  Only this text is ever unencrypted.
- Ids are 22 base62 characters (about 131 random bits).
- The commit, the title and everything else the viewer shows (vN, commit, "updated 2h ago") come from inside the
  encrypted snapshot or from `versions[].createdAt`.
- The Settings list gets titles from `preview` when there is one. Otherwise the app keeps them locally by link id.
- Keep the `deleteToken`. With it, a link can be deleted after you sign out.

### Limits

- **10 MB per version:** the stored envelope. A `Content-Length` over the limit is refused before anything is read. A
  body without one is counted as it streams.
- **The last 20 versions:** adding the 21st deletes the oldest, from D1 first and then from R2.
- **1 GB per account:** every kept version of every live link. The versions that an update prunes count toward the room.
- **Writes:** 60 per account per hour (`WRITES_PER_HOUR`).
- **Per client address:** 30 sign-in starts of each kind, 30 browser sign-in exchanges and 10 reports per hour. The address is stored only as a keyed hash in an
  hourly counter, and the cleanup drops it.
- **Expiry:** none (until deleted), or 7, 30 or 90 days. A read checks it at once, so an expired link returns `410`. The
  hourly cron deletes the expired link's blobs and leaves a tombstone.
- **Races and failures:**
  - Usage is recounted from the version rows in the same batch as each write. Pruning keeps the newest 20 rows in SQL.
    A version that 20 newer ones, added at the same time, push out gets `409 version_pruned`.
  - A create writes its link row first (not ready, flagged), then the blob, then the version. A create that fails part
    way leaves a row that readers never see; the cron purges it, with its blob, after 10 minutes.
  - Every write that may leave a blob without a row sets `blobs_pending` and raises `sweep_generation`. A sweep clears
    the flag only if the generation is the one it read, so a blob flagged during a sweep is not forgotten.
  - If D1 fails after a batch, the Worker checks whether the version row was saved. It keeps the blob if so and
    deletes it if not.
  - The cron works oldest attempt first (`sweep_attempted_at`), so a link that keeps failing cannot starve the others.
    It gives at most half of `SWEEP_BATCH` to purges and the rest to sweeps. It stops before `SUBREQUEST_LIMIT`; each
    sweep counts as 5 subrequests and each purge as 6.
- **Banned accounts** can still call `DELETE /api/me`. The ban stays on the tombstone.

## Pages and security headers

- **`GET /e/:id` (gnosis.to):**
  - The shell. The CSP is `default-src 'none'`, the one inline script and style by hash,
    `frame-src <content origin>`, `frame-ancestors 'none'`, `form-action 'none'`, `base-uri 'none'`.
  - Other headers: `X-Frame-Options: DENY`, `COOP: same-origin`, `Referrer-Policy: no-referrer`, `noindex`.
  - Open Graph tags come only from opted-in preview text on a live link. Otherwise the page says
    "Gnosis explanation · private". The page looks the same for an unknown id.
  - The frame's sandbox is `allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox`.
    `allow-same-origin` gives the frame its own origin, share.gnosis.to, never gnosis.to.
  - The fragment goes to the frame by `postMessage`, to that exact origin, after the frame says it is ready.
- **`GET /c/:id` (content origin):**
  - The reader: the exported file's reader (`src/explanation-reader.tsx`), then the content script, which decrypts
    the snapshot and hands it to the reader. It renders with the same view and checks as an HTML export.
  - The CSP is `default-src 'none'`, its two scripts and the illustration frames' script by hash, and `connect-src`
    only for this link's metadata, blobs and report URL. It also has `frame-ancestors <shell origin>`,
    `frame-src 'none'` and `form-action 'none'`.
  - It accepts messages only from the shell's origin and its parent window.
  - The key stays in the content script. The reader gets only its own fragment keys (`s`, `sid`, `line`, `path`) and
    keeps them in the frame's URL; the content script merges its changes into the shell's fragment, key kept.
- **API:** `Cache-Control: no-store`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox`,
  `nosniff`, `CORP: same-origin`, and HSTS. There are no CORS headers unless the origin is in `ALLOWED_ORIGINS`. The
  content origin serves only the read calls and reports.
- **Logs:** only an error's name and message. No request bodies, headers, tokens or keys.

## Usage statistics

Each counted view (an envelope fetch, `GET /api/links/:id/versions/:n`) adds one to the link's `view_count`, which
only the owner's list shows. When `APTABASE_APP_KEY` is set, the Worker also sends an anonymous `share_view` event to
Aptabase (`src/usage.ts`), after the response with `waitUntil`, at most once per link per hour:

- `POST https://<region>.aptabase.com/api/v0/event` (the region from the key: `A-EU-…` is `eu`), with headers `App-Key`
  and `Content-Type` only, and the body `{timestamp, sessionId, eventName: "share_view", systemProps, props}`.
- `props` is `{version: "latest" | "pinned", first: boolean}`: whether the reader opened the newest version, and whether
  this was the link's first view.
- `sessionId` is a new random UUID per event, so no two views can be tied together.
- At most one per link per hour: the view count's batch also inserts a `view-event:<hash>` row for the hour into
  `rate_limits`, and only the view that inserts it sends. The hash is an HMAC of the link id under `SESSION_SECRET`, as
  for client addresses, so the table never holds a link id. The hourly cleanup drops the row. With events off (an
  empty key, or one of no known region), nothing is inserted.
- `first` is best effort. The link's first view always makes the claim, but if that send fails, the first-view event
  is lost: the claim is not released.
- The event carries no information about the reader: no link id, IP address, user agent, referrer or header. Aptabase
  may record the approximate region of the gnosis.to server (the Cloudflare location) that handled the view. The
  reader's browser sends nothing to an analytics service, and the pages set no cookies.
- A failure is logged by its name and message, and never changes the response.

The events go to their own Aptabase app, "Gnosis Share", not the desktop app's: each view is its own Aptabase session,
and in the desktop app's dashboard views would inflate its session and user counts.
`APTABASE_APP_KEY` in `wrangler.toml` holds that app's key. Set it to `""` to send no events.

## Not done yet

- **The app's UI:** Share link, Shared links in Settings, Update link, and the "commits behind" prompt.

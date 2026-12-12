/**
 * The Worker's bindings and settings (wrangler.toml), and the small part of the D1 and R2 APIs it uses. The binding
 * types are written out here rather than taken from @cloudflare/workers-types, so the tests can pass in fakes
 * (test/fakes.ts) and the code type-checks next to Node's types.
 */

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  meta: { changes: number };
}

export interface D1PreparedStatement {
  bind(...values: (string | number | null)[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  /** Runs the statements in one transaction: all of them or none. */
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

export interface R2ObjectBody {
  size: number;
  body: ReadableStream<Uint8Array>;
}

export interface R2Bucket {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{
    objects: { key: string; size: number; uploaded: Date }[];
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface Env {
  DB: D1Database;
  BLOBS: R2Bucket;
  /** The page origin: `https://gnosis.to`. The shell page and the API answer here. */
  SHELL_ORIGIN: string;
  /** The content origin, another origin than SHELL_ORIGIN: `https://share.gnosis.to`. The reader page answers here. */
  CONTENT_ORIGIN: string;
  /** Secret. Signs session tokens (HMAC-SHA-256). At least 32 random bytes. */
  SESSION_SECRET: string;
  /** The GitHub OAuth app's client id (device flow enabled; callback URL `<SHELL_ORIGIN>/api/auth/web/callback`). */
  GITHUB_CLIENT_ID: string;
  /**
   * Secret. The browser sign-in (src/web-signin.ts) exchanges GitHub's code with it, and the Worker revokes each
   * sign-in's GitHub token with it as soon as it has read the user id. Without it only the device flow works.
   */
  GITHUB_CLIENT_SECRET?: string;
  /** Origins allowed to call the API from a browser, comma-separated. Empty: no CORS (the app calls from its main process). */
  ALLOWED_ORIGINS?: string;
  /** Writes (create, update, delete) per account per hour. Default 60. */
  WRITES_PER_HOUR?: string;
  /** Links one cron run or one DELETE /api/me cleans up. Default 10. */
  SWEEP_BATCH?: string;
  /** Subrequests (D1 queries and R2 calls) one invocation may make. Default 50, the free plan's; 1000 on a paid plan. */
  SUBREQUEST_LIMIT?: string;
  /**
   * The Aptabase app key the anonymous `share_view` events go to (src/usage.ts), such as `A-EU-…`. Empty: no events.
   */
  APTABASE_APP_KEY?: string;
}

/** What a request handler needs besides the request: bindings, the clock and GitHub (both replaced in tests). */
export interface Context {
  env: Env;
  now: () => number;
  fetch: typeof fetch;
  /** Keeps work going after the response (the request's `ctx.waitUntil`). Absent: the work runs unawaited. */
  waitUntil?: (promise: Promise<unknown>) => void;
}

export const LIMITS = {
  /** One version's stored envelope, compressed and encrypted. */
  versionBytes: 10 * 1024 * 1024,
  /** Room for the JSON around the envelope in a create or update request. */
  requestOverheadBytes: 16 * 1024,
  /** Versions kept per link; older ones are deleted when a new one is added. */
  versions: 20,
  /** Every kept version of every link an account owns. */
  accountBytes: 1024 * 1024 * 1024,
  /** The lifetimes a link can have, in days; null keeps it until its owner deletes it. */
  expiryDays: [7, 30, 90] as readonly number[],
  previewTitle: 200,
  previewSummary: 300,
  reportReason: 2000,
  /** Small JSON bodies: sign-in, refresh, report. */
  smallBodyBytes: 8 * 1024,
  accessTokenSeconds: 60 * 60,
  refreshTokenSeconds: 30 * 24 * 60 * 60,
  /** Per client address per hour: starting a sign-in (each flow counts on its own), and reports. */
  signInsPerHour: 30,
  /** Per client address per hour: handoff codes exchanged by the browser sign-in (src/web-signin.ts). */
  exchangesPerHour: 30,
  /** The browser sign-in: GitHub must send the user back within 10 minutes, and the app's code works for 10 (PKCE binds it). */
  webSignInMs: 10 * 60 * 1000,
  handoffMs: 10 * 60 * 1000,
  reportsPerHour: 10,
} as const;

const positive = (text: string | undefined, fallback: number) => {
  const value = Number(text);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
export const sweepBatch = (env: Env) => positive(env.SWEEP_BATCH, 10);
export const subrequestLimit = (env: Env) => positive(env.SUBREQUEST_LIMIT, 50);

/**
 * Subrequests each cleanup step makes, counted from the code (src/links.ts): a sweep reads the link and its versions,
 * lists and deletes in R2 (one page: a link has at most 20 versions and a few strays), and clears its flag; a purge
 * adds its batch. Work stops before an invocation would pass SUBREQUEST_LIMIT.
 */
export const OPS = { sweep: 5, purge: 6 } as const;

/** What is left of an invocation's subrequests. */
export class Budget {
  constructor(public left: number) {}
  take(count: number): boolean {
    if (count > this.left) return false;
    this.left -= count;
    return true;
  }
}

export const writesPerHour = (env: Env) => {
  const value = Number(env.WRITES_PER_HOUR);
  return Number.isInteger(value) && value > 0 ? value : 60;
};

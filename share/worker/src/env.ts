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
    objects: { key: string; size: number }[];
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface Env {
  DB: D1Database;
  BLOBS: R2Bucket;
  /** The page origin: `https://gnosis.to`. The shell page and the API answer here. */
  SHELL_ORIGIN: string;
  /** The content origin, another registrable domain: `https://gnosisusercontent.com`. The reader page answers here. */
  CONTENT_ORIGIN: string;
  /** Secret. Signs session tokens (HMAC-SHA-256). At least 32 random bytes. */
  SESSION_SECRET: string;
  /** The GitHub OAuth app's client id (device flow enabled). */
  GITHUB_CLIENT_ID: string;
  /** Secret, optional. When set, the Worker revokes each sign-in's GitHub token as soon as it has read the user id. */
  GITHUB_CLIENT_SECRET?: string;
  /** Origins allowed to call the API from a browser, comma-separated. Empty: no CORS (the app calls from its main process). */
  ALLOWED_ORIGINS?: string;
  /** Writes (create, update, delete) per account per hour. Default 60. */
  WRITES_PER_HOUR?: string;
}

/** What a request handler needs besides the request: bindings, the clock and GitHub (both replaced in tests). */
export interface Context {
  env: Env;
  now: () => number;
  fetch: typeof fetch;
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
  /** Per client address per hour: starting a sign-in, and reports. */
  signInsPerHour: 30,
  reportsPerHour: 10,
} as const;

export const writesPerHour = (env: Env) => {
  const value = Number(env.WRITES_PER_HOUR);
  return Number.isInteger(value) && value > 0 ? value : 60;
};

import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { handle } from '../src/app';
import type { Context, D1Database, D1PreparedStatement, D1Result, Env, R2Bucket, R2ObjectBody } from '../src/env';

/**
 * Fakes for the Worker's bindings, so its handlers run under Node without a network or a Cloudflare account:
 *
 *   - D1: node:sqlite running the real migrations (migrations/*.sql, in order), so every query is real SQLite SQL.
 *   - R2: a Map of keys to bytes.
 *   - GitHub: a fetch that plays the device flow and GET /user, and records every call.
 */

/** Calls an invocation makes to D1 and R2: each counts as one subrequest. */
export const calls = { d1: 0, r2: 0 };

class FakeStatement implements D1PreparedStatement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    private readonly values: SQLInputValue[] = []
  ) {}
  bind(...values: (string | number | null)[]) {
    return new FakeStatement(this.db, this.sql, values);
  }
  rows(): Record<string, unknown>[] {
    return this.db
      .prepare(this.sql)
      .all(...this.values)
      .map((row) => ({ ...row }));
  }
  runSync(): D1Result {
    if (/\bRETURNING\b/i.test(this.sql)) {
      const results = this.rows();
      return { results, meta: { changes: results.length } };
    }
    const result = this.db.prepare(this.sql).run(...this.values);
    return { results: [], meta: { changes: Number(result.changes) } };
  }
  first<T>() {
    calls.d1++;
    return Promise.resolve((this.rows()[0] as T | undefined) ?? null);
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- D1's own signature
  all<T>() {
    calls.d1++;
    return Promise.resolve({ results: this.rows() as T[], meta: { changes: 0 } });
  }
  run() {
    calls.d1++;
    return Promise.resolve(this.runSync());
  }
}

export class FakeD1 implements D1Database {
  readonly db = new DatabaseSync(':memory:');
  /** Fails the next batch, as a D1 outage would. */
  failNextBatch = false;
  /** Commits the next batch, then fails it: D1 lost the answer, not the write. */
  failAfterNextBatch = false;
  constructor() {
    const folder = new URL('../migrations/', import.meta.url);
    for (const file of readdirSync(folder)
      .filter((name) => name.endsWith('.sql'))
      .sort())
      this.db.exec(readFileSync(new URL(file, folder), 'utf8'));
  }
  prepare(query: string) {
    return new FakeStatement(this.db, query);
  }
  batch(statements: D1PreparedStatement[]) {
    calls.d1++;
    if (this.failNextBatch) {
      this.failNextBatch = false;
      return Promise.reject(new Error('D1 is unavailable'));
    }
    this.db.exec('BEGIN');
    try {
      const results = statements.map((statement) => (statement as FakeStatement).runSync());
      this.db.exec('COMMIT');
      if (this.failAfterNextBatch) {
        this.failAfterNextBatch = false;
        return Promise.reject(new Error('D1 connection lost'));
      }
      return Promise.resolve(results);
    } catch (error) {
      this.db.exec('ROLLBACK');
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
  /** Every row of every table, as text: for checking that something is not stored anywhere. */
  dump(): string {
    const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    return JSON.stringify(tables.map(({ name }) => this.db.prepare(`SELECT * FROM ${name}`).all()));
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- a typed row for assertions
  row<T>(sql: string, ...values: SQLInputValue[]): T | undefined {
    const row = this.db.prepare(sql).get(...values);
    return row === undefined ? undefined : ({ ...row } as T);
  }
}

export class FakeR2 implements R2Bucket {
  readonly objects = new Map<string, Uint8Array>();
  /** When each object was written; an object set directly in a test counts as written long ago. */
  readonly uploaded = new Map<string, number>();
  /** Runs once, at the start of the next list: lets a test run another request mid-sweep. */
  beforeNextList: (() => Promise<unknown>) | null = null;
  /** Every list and delete under these prefixes fails. */
  readonly broken = new Set<string>();
  constructor(private readonly now: () => number = () => 0) {}
  /** Runs once, after the next put writes: lets a test run another request at that point (a race). */
  afterNextPut: (() => Promise<unknown>) | null = null;
  /** How many of the next deletes fail, as an R2 outage would. */
  failDeletes = 0;
  async put(key: string, value: ArrayBuffer | Uint8Array | string) {
    calls.r2++;
    const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
    this.objects.set(key, bytes);
    this.uploaded.set(key, this.now());
    const hook = this.afterNextPut;
    this.afterNextPut = null;
    if (hook) await hook();
    return { key, size: bytes.length };
  }
  get(key: string): Promise<R2ObjectBody | null> {
    calls.r2++;
    const bytes = this.objects.get(key);
    if (!bytes) return Promise.resolve(null);
    return Promise.resolve({ size: bytes.length, body: new Blob([new Uint8Array(bytes)]).stream() });
  }
  delete(keys: string | string[]) {
    calls.r2++;
    const list = Array.isArray(keys) ? keys : [keys];
    if (list.some((key) => [...this.broken].some((prefix) => key.startsWith(prefix))))
      return Promise.reject(new Error('R2 is unavailable'));
    if (this.failDeletes > 0) {
      this.failDeletes--;
      return Promise.reject(new Error('R2 is unavailable'));
    }
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
    return Promise.resolve();
  }
  async list({ prefix, cursor, limit = 1000 }: { prefix: string; cursor?: string; limit?: number }) {
    calls.r2++;
    const hook = this.beforeNextList;
    this.beforeNextList = null;
    if (hook) await hook();
    if (this.broken.has(prefix)) throw new Error('R2 is unavailable');
    const keys = [...this.objects.keys()].filter((key) => key.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const page = keys.slice(start, start + limit);
    const truncated = start + limit < keys.length;
    return {
      objects: page.map((key) => ({
        key,
        size: this.objects.get(key)?.length ?? 0,
        uploaded: new Date(this.uploaded.get(key) ?? 0),
      })),
      truncated,
      cursor: truncated ? String(start + limit) : undefined,
    };
  }
  keys(prefix = '') {
    return [...this.objects.keys()].filter((key) => key.startsWith(prefix)).sort();
  }
}

/**
 * GitHub's device flow, its web flow's code exchange, and GET /user. `approve(deviceCode, user)` makes the next poll
 * for that code succeed; `authorizeWeb(user)` gives the code GitHub would put on the callback URL.
 */
export class FakeGitHub {
  readonly calls: { url: string; method: string; body: string; authorization: string | null }[] = [];
  private readonly approved = new Map<string, { id: number; login: string }>();
  private readonly webCodes = new Map<string, { id: number; login: string }>();
  private readonly tokens = new Map<string, { id: number; login: string }>();
  readonly revoked: string[] = [];
  private next = 0;
  denied = new Set<string>();

  approve(deviceCode: string, user: { id: number; login: string }) {
    this.approved.set(deviceCode, user);
  }

  /** The user approved on github.com/login/oauth/authorize: the code GitHub sends back, good once. */
  authorizeWeb(user: { id: number; login: string }): string {
    const code = `web${++this.next}`;
    this.webCodes.set(code, user);
    return code;
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : '';
    const headers = new Headers(init?.headers);
    this.calls.push({ url, method, body, authorization: headers.get('Authorization') });
    const reply = (value: unknown, status = 200) =>
      Promise.resolve(new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } }));
    if (url === 'https://github.com/login/device/code') {
      const code = `device-${++this.next}`;
      return reply({
        device_code: code,
        user_code: `ABCD-${this.next}`,
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      });
    }
    if (url === 'https://github.com/login/oauth/access_token' && new URLSearchParams(body).has('code')) {
      const params = new URLSearchParams(body);
      if (params.get('client_secret') !== 'test-client-secret') return reply({ error: 'incorrect_client_credentials' });
      if (params.get('redirect_uri') !== `${SHELL}/api/auth/web/callback`)
        return reply({ error: 'redirect_uri_mismatch' });
      const code = params.get('code') ?? '';
      const user = this.webCodes.get(code);
      if (!user) return reply({ error: 'bad_verification_code' });
      this.webCodes.delete(code);
      const token = `gho_secret_${code}_${++this.next}`;
      this.tokens.set(token, user);
      return reply({ access_token: token, token_type: 'bearer', scope: '' });
    }
    if (url === 'https://github.com/login/oauth/access_token') {
      const code = new URLSearchParams(body).get('device_code') ?? '';
      if (this.denied.has(code)) return reply({ error: 'access_denied' });
      const user = this.approved.get(code);
      if (!user) return reply({ error: 'authorization_pending', interval: 5 });
      this.approved.delete(code);
      const token = `gho_secret_${code}_${++this.next}`;
      this.tokens.set(token, user);
      return reply({ access_token: token, token_type: 'bearer', scope: '' });
    }
    if (url === 'https://api.github.com/user') {
      const user = this.tokens.get(headers.get('Authorization')?.replace(/^Bearer /, '') ?? '');
      return user
        ? reply({ id: user.id, login: user.login, name: 'Someone' })
        : reply({ message: 'Bad credentials' }, 401);
    }
    if (/^https:\/\/api\.github\.com\/applications\/[^/]+\/token$/.test(url) && method === 'DELETE') {
      this.revoked.push((JSON.parse(body) as { access_token: string }).access_token);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    throw new Error(`Unexpected request to ${url}`);
  };

  /** Every GitHub token handed out. */
  issuedTokens() {
    return [...this.tokens.keys()];
  }
}

export const SHELL = 'https://gnosis.test';
export const CONTENT = 'https://content.gnosis-test.example';

/** Aptabase's ingestion API: records each event the Worker sends, and fails on request. No network. */
export class FakeAptabase {
  readonly calls: { url: string; method: string; headers: Headers; body: string }[] = [];
  /** `reject`: the fetch fails (network); `status`: Aptabase answers 500. */
  fail: 'reject' | 'status' | null = null;
  handles(url: string) {
    return /^https:\/\/(eu|us)\.aptabase\.com\//.test(url);
  }
  fetch(url: string, init?: RequestInit): Promise<Response> {
    this.calls.push({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? init.body : '' });
    if (this.fail === 'reject') return Promise.reject(new TypeError('fetch failed'));
    return Promise.resolve(new Response('{}', { status: this.fail === 'status' ? 500 : 200 }));
  }
}

export interface Harness {
  ctx: Context;
  db: FakeD1;
  r2: FakeR2;
  github: FakeGitHub;
  aptabase: FakeAptabase;
  clock: { now: number };
  /** Waits for the work handed to `waitUntil` so far. */
  settle(): Promise<void>;
  call(method: string, path: string, options?: CallOptions): Promise<Response>;
  signIn(user?: { id: number; login: string }): Promise<Session>;
}

export interface Session {
  accessToken: string;
  refreshToken: string;
  account: { id: number; login: string };
}

export interface CallOptions {
  token?: string;
  json?: unknown;
  body?: BodyInit;
  headers?: Record<string, string>;
  origin?: string;
}

export function harness(env: Partial<Env> = {}): Harness {
  const db = new FakeD1();
  const github = new FakeGitHub();
  const clock = { now: Date.UTC(2026, 11, 7, 12) };
  const r2 = new FakeR2(() => clock.now);
  const aptabase = new FakeAptabase();
  const pending: Promise<unknown>[] = [];
  const ctx: Context = {
    env: {
      DB: db,
      BLOBS: r2,
      SHELL_ORIGIN: SHELL,
      CONTENT_ORIGIN: CONTENT,
      SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789',
      GITHUB_CLIENT_ID: 'Iv1.testclient',
      GITHUB_CLIENT_SECRET: 'test-client-secret',
      WRITES_PER_HOUR: '1000',
      ...env,
    },
    now: () => clock.now,
    fetch: (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      return aptabase.handles(url) ? aptabase.fetch(url, init) : github.fetch(input, init);
    },
    waitUntil: (promise) => void pending.push(promise),
  };
  const settle = async () => {
    while (pending.length) await Promise.allSettled(pending.splice(0));
  };
  const call = (method: string, path: string, options: CallOptions = {}) => {
    const headers = new Headers(options.headers);
    if (options.token) headers.set('Authorization', `Bearer ${options.token}`);
    let body = options.body;
    if (options.json !== undefined) {
      body = JSON.stringify(options.json);
      headers.set('Content-Type', 'application/json');
    }
    if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', '203.0.113.7');
    const init: RequestInit & { duplex?: 'half' } = { method, headers, body };
    if (body instanceof ReadableStream) init.duplex = 'half';
    return handle(ctx, new Request(`${options.origin ?? SHELL}${path}`, init));
  };
  const signIn = async (user = { id: 1001, login: 'octo' }): Promise<Session> => {
    const start = (await (await call('POST', '/api/auth/device')).json()) as { deviceCode: string };
    github.approve(start.deviceCode, user);
    const response = await call('POST', '/api/auth/device/token', { json: { deviceCode: start.deviceCode } });
    if (response.status !== 200) throw new Error(`sign-in failed: ${response.status}`);
    return (await response.json()) as Session;
  };
  return { ctx, db, r2, github, aptabase, clock, settle, call, signIn };
}

/** An envelope of the right shape with a ciphertext of `ctLength` base64url characters. The server never decrypts. */
export const envelope = (ctLength = 64, fill = 'A') => ({ v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: fill.repeat(ctLength) });
export const storedSize = (ctLength: number) => JSON.stringify(envelope(ctLength)).length;

import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import {
  fileName,
  isMigrationPath,
  isRollbackMigration,
  migrationFolder,
  type DialectGuess,
  type MigrationReport,
  type SchemaReport,
  type SchemaReportRequest,
} from '../lib/schema-diff';
import { confidentPostgres, detectDialect, HINT_FILES, hintPaths } from '../lib/schema-dialect-detect';
import {
  collectPrior,
  MODEL_CALL_CAP,
  mentioningFiles,
  modelReports,
  NEEDS_PROVIDER,
  POSTGRES_ONLY,
  quietReport,
  reportStatus,
  touchedTables,
  type ChangedTexts,
  type FolderListingEntry,
  type PriorFile,
} from '../lib/schema-report';
import { MODEL_EXTRACTION_VERSION, type ModelExtraction } from '../lib/schema-dialects/model';
import type { MigrationOps } from '../lib/schema-ops';

/**
 * The schema diff's main-process service (docs: site "Schema diff"). For each folder of changed migrations it reads the
 * earlier migrations at the base (capped, lib/schema-report.ts), detects the dialect (lib/schema-dialect-detect.ts),
 * and asks the right reader:
 * - a confidently Postgres folder: Postgres's parser in a worker (src/pg-schema-worker.ts). Exact, and no model call.
 * - any other folder: one model call per file (lib/schema-dialects/model.ts), verified in code, cached by blob, provider
 *   and model, at most MODEL_CALL_CAP calls per PR. Without a provider, or when the reader did not allow model calls
 *   and nothing is cached, the report is one quiet line: never a partial guess.
 */

/** Where the service reads a PR's files: the base and head revisions of one repository or worktree. */
export interface SchemaSources {
  /** Identity of the base revision, for caches: `owner/repo@sha` or the worktree's path and base. */
  key: string;
  /** Files directly in a folder at the base; undefined when it cannot be listed. */
  list(folder: string): Promise<(FolderListingEntry[] & { truncated?: boolean }) | undefined>;
  /** A file at the base; null when absent or unreadable. */
  readBase(path: string, sha?: string): Promise<string | null>;
  /** A file at the head (the working tree, for a worktree). */
  readHead(path: string): Promise<string | null>;
}

/** The Postgres reader: in a worker in the app, in process in tests. */
export interface PostgresAnalyzer {
  postgres(input: PostgresFolderInput): Promise<MigrationReport[]>;
}

export interface PostgresFolderInput {
  prior: PriorFile[];
  priorKnown: boolean;
  changed: ChangedTexts[];
  notes: string[];
  guess: DialectGuess;
}

/** The model reader, with the explanation's or Settings' provider and model. */
export interface SchemaModel {
  /** Why no call can be made now (no provider, a usage pause); undefined when one can. */
  problem(): string | undefined;
  /** The provider and model, for the cache key. */
  identity(): string;
  /** Its display name, for the line that offers to read with it. */
  label(): string;
  extract(path: string, text: string, signal?: AbortSignal): Promise<ModelExtraction>;
}

/** Cached model extractions, by blob, provider and model (src/schema-extraction-cache.ts). */
export interface ExtractionCache {
  get(key: string): Promise<ModelExtraction | undefined>;
  set(key: string, value: ModelExtraction): Promise<void>;
}

export interface SchemaReportOptions {
  model?: SchemaModel;
  /** Model calls may be made (the reader asked, or an explanation is being written). Else only cached extractions. */
  allowModel?: boolean;
  signal?: AbortSignal;
}

/** What one report cost, for Activity: "Read schema changes · N files · M model calls (K cached)". */
export interface SchemaReadStats {
  files: number;
  calls: number;
  cached: number;
}

/** Git's blob SHA of a text, so extractions are shared across PRs and revisions that hold the same file. */
const blobOf = (text: string) => {
  const bytes = Buffer.from(text);
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
};

const NEEDS_MODEL_PREFIX = 'Read this migration with';
const ROLLBACK = 'A rollback migration: the schema view does not replay it.';
/** Model calls at once. */
const MODEL_PARALLEL = 3;

/**
 * Maps with at most `limit` calls running, results in input order. The first failure rejects, aborts the signal the
 * calls share, and no worker takes another item.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, map: (item: T, signal: AbortSignal) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  const stop = new AbortController();
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length && !stop.signal.aborted) {
        const i = next++;
        try {
          out[i] = await map(items[i], stop.signal);
        } catch (error) {
          stop.abort();
          throw error;
        }
      }
    })
  );
  return out;
}

export function createSchemaDiffService(deps: {
  analyzer: PostgresAnalyzer;
  cache?: ExtractionCache;
  /** Called once per report that read with the model. */
  onModelRead?: (stats: SchemaReadStats, request: SchemaReportRequest) => void;
}) {
  // Reads of the base are immutable by revision: one map per base, the last few bases kept.
  const reads = new Map<string, Map<string, Promise<string | null>>>();
  const listings = new Map<string, Promise<FolderListingEntry[] | undefined>>();
  const reports = new Map<string, Promise<SchemaReport>>();
  const keep = <K, V>(map: Map<K, V>, max: number) => {
    while (map.size > max) map.delete(map.keys().next().value as K);
  };
  const baseReads = (sources: SchemaSources) => {
    let map = reads.get(sources.key);
    if (!map) {
      map = new Map();
      reads.set(sources.key, map);
      keep(reads, 4);
    }
    return map;
  };
  const readBase = (sources: SchemaSources, path: string, sha?: string) => {
    const map = baseReads(sources);
    let read = map.get(path);
    if (!read) {
      read = sources.readBase(path, sha).catch(() => null);
      map.set(path, read);
    }
    return read;
  };
  const list = (sources: SchemaSources, folder: string) => {
    const key = `${sources.key}\0${folder}`;
    let listing = listings.get(key);
    if (!listing) {
      listing = sources.list(folder).catch(() => undefined);
      listings.set(key, listing);
      keep(listings, 64);
    }
    return listing;
  };

  /** Repository hints for a folder whose SQL does not say: hint files in the folders above it and the root. */
  async function hints(sources: SchemaSources, folder: string) {
    const out: { path: string; text: string }[] = [];
    const wanted = new Set(hintPaths(folder));
    const top = new Set(HINT_FILES.filter((file) => !file.includes('/')));
    // Only the folders a top-level hint file would sit in: one listing each, then reads of the files that exist.
    const dirs = [...new Set([...wanted].filter((path) => top.has(fileName(path))).map(migrationFolder))];
    for (const dir of dirs) {
      const entries = await list(sources, dir);
      for (const entry of entries ?? []) {
        if (!top.has(fileName(entry.path)) || !wanted.has(entry.path) || out.length >= 6) continue;
        const text = await readBase(sources, entry.path, entry.sha);
        if (text) out.push({ path: entry.path, text: text.slice(0, 50_000) });
      }
    }
    return out;
  }

  async function folderReports(
    sources: SchemaSources,
    folder: string,
    files: SchemaReportRequest['files'],
    options: SchemaReportOptions,
    budget: { calls: number; cached: number; modelFiles: number }
  ): Promise<MigrationReport[]> {
    const rollbacks = files.filter((file) => isRollbackMigration(file.path)).map((file) => quietReport(file.path, reportStatus(file.status), ROLLBACK));
    files = files.filter((file) => !isRollbackMigration(file.path));
    if (!files.length) return rollbacks;
    return [...rollbacks, ...(await forwardReports(sources, folder, files, options, budget))];
  }

  async function forwardReports(
    sources: SchemaSources,
    folder: string,
    files: SchemaReportRequest['files'],
    options: SchemaReportOptions,
    budget: { calls: number; cached: number; modelFiles: number }
  ): Promise<MigrationReport[]> {
    const changed: ChangedTexts[] = await Promise.all(
      files.map(async (file) => {
        const status = reportStatus(file.status);
        return {
          path: file.path,
          ...(file.previousPath ? { previousPath: file.previousPath } : {}),
          status,
          before: status === 'added' ? null : await readBase(sources, file.previousPath ?? file.path),
          after: status === 'removed' ? null : await sources.readHead(file.path).catch(() => null),
        };
      })
    );
    const listing = await list(sources, folder);
    const prior = await collectPrior(listing, files, (entry) => readBase(sources, entry.path, entry.sha));
    const sql = [...prior.files.slice(-60).map((file) => file.text), ...changed.flatMap((file) => [file.before ?? '', file.after ?? ''])];
    let guess = detectDialect({ sql });
    if (guess.confidence !== 'high') guess = detectDialect({ sql, hints: await hints(sources, folder) });
    const quiet = (message: string, extra: Partial<MigrationReport> = {}) =>
      changed.map((file) => quietReport(file.path, file.status, message, guess, extra));
    if (confidentPostgres(guess)) {
      return deps.analyzer.postgres({ prior: prior.files, priorKnown: prior.known, changed, notes: prior.notes, guess });
    }
    // Postgres signals alongside another engine's: never parsed as Postgres, and not guessed by a model either.
    if (guess.dialect === 'postgres') return quiet(POSTGRES_ONLY);
    const model = options.model;
    const problem = model?.problem();
    // No model configured is a setting, not a passing state: no Retry. A pause passes.
    if (!model) return quiet(NEEDS_PROVIDER);
    if (problem) return quiet(NEEDS_PROVIDER, { retryable: true });
    budget.modelFiles += changed.length;
    const identity = model.identity();
    /** One file's extraction: cached, or a call while the budget lasts. Undefined past the cap or without consent. */
    const extract = async (path: string, text: string, required: boolean, batch?: AbortSignal): Promise<MigrationOps | undefined> => {
      const key = createHash('sha256').update(`v${MODEL_EXTRACTION_VERSION}\0${identity}\0${blobOf(text)}`).digest('hex');
      const saved = await deps.cache?.get(key);
      if (saved) {
        budget.cached++;
        return { ...saved.ops, path };
      }
      if (!options.allowModel || budget.calls >= MODEL_CALL_CAP) {
        if (required) throw new ModelGate(options.allowModel ? 'cap' : 'consent');
        return undefined;
      }
      budget.calls++;
      const signals = [options.signal, batch].filter((one): one is AbortSignal => !!one);
      const extraction = await model.extract(path, text, signals.length > 1 ? AbortSignal.any(signals) : signals[0]);
      await deps.cache?.set(key, extraction);
      return extraction.ops;
    };
    try {
      const reads = await mapLimit(changed, MODEL_PARALLEL, async (file, batch) => ({
        file,
        before: file.before !== null ? await extract(file.previousPath ?? file.path, file.before, true, batch) : undefined,
        after: file.after !== null ? await extract(file.path, file.after, true, batch) : undefined,
      }));
      // The cheap filter: only earlier files that name a touched table are read by the model.
      const touched = touchedTables(reads.flatMap((read) => [read.before, read.after].filter((ops): ops is MigrationOps => !!ops)));
      const candidates = mentioningFiles(prior.files, touched);
      const read = await mapLimit(candidates, MODEL_PARALLEL, (file, batch) => extract(file.path, file.text, false, batch));
      const priorOps = read.filter((ops): ops is MigrationOps => !!ops);
      const skipped = read.length - priorOps.length;
      const notes = [...prior.notes];
      if (skipped) notes.push(`Prior state partly unknown: ${skipped} earlier ${skipped === 1 ? 'migration was' : 'migrations were'} not read (model call cap).`);
      return modelReports({
        prior: priorOps,
        priorKnown: prior.known && !skipped,
        changed: reads.map((read) => ({ path: read.file.path, status: read.file.status, ...(read.before ? { before: read.before } : {}), ...(read.after ? { after: read.after } : {}) })),
        notes,
        guess,
      });
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof ModelGate)
        return error.reason === 'consent'
          ? quiet(`${NEEDS_MODEL_PREFIX} ${model.label()} to see its schema changes.`, { needsModel: true })
          : quiet('Schema view reached its model call limit for this PR.');
      console.warn('[schema] The model reader failed:', error instanceof Error ? error.message : error);
      // A pause or a failed call passes: never cached, and the line offers Retry.
      return quiet(NEEDS_PROVIDER, { retryable: true });
    }
  }

  return {
    /** The schema diff of every changed migration in the request, by folder. Cached per request and model. */
    report(request: SchemaReportRequest, sources: SchemaSources, options: SchemaReportOptions = {}): Promise<SchemaReport> {
      const files = request.files.filter((file) => isMigrationPath(file.path) || (!!file.previousPath && isMigrationPath(file.previousPath)));
      const key = JSON.stringify([sources.key, request.headSha, files, options.model?.identity() ?? '', !!options.allowModel]);
      const cached = reports.get(key);
      if (cached) return cached;
      const work = (async () => {
        const folders = new Map<string, typeof files>();
        for (const file of files) {
          const folder = migrationFolder(file.path);
          folders.set(folder, [...(folders.get(folder) ?? []), file]);
        }
        const budget = { calls: 0, cached: 0, modelFiles: 0 };
        const out: MigrationReport[] = [];
        for (const [folder, inFolder] of folders) out.push(...(await folderReports(sources, folder, inFolder, options, budget)));
        if (budget.calls || budget.cached) deps.onModelRead?.({ files: budget.modelFiles, calls: budget.calls, cached: budget.cached }, request);
        const order = new Map(files.map((file, i) => [file.path, i]));
        return { files: out.sort((a, b) => (order.get(a.path) ?? 0) - (order.get(b.path) ?? 0)) };
      })();
      reports.set(key, work);
      keep(reports, 32);
      // A failed or consent-gated report is asked again next time.
      void work.then(
        (report) => {
          if (report.files.some((file) => file.needsModel || file.retryable)) reports.delete(key);
        },
        () => reports.delete(key)
      );
      return work;
    },
  };
}

/**
 * Runs `run` for at most `budgetMs`: undefined once the budget passes or on any failure, and its signal aborts then,
 * or when `outer` does. The explanation's writers wait for the schema read only this long (src/main.ts).
 */
export function withinBudget<T>(run: (signal: AbortSignal) => Promise<T>, budgetMs: number, outer: AbortSignal): Promise<T | undefined> {
  return new Promise((resolve) => {
    const stop = new AbortController();
    const cancel = () => {
      stop.abort();
      resolve(undefined);
    };
    if (outer.aborted) {
      cancel();
      return;
    }
    outer.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, budgetMs);
    let work: Promise<T>;
    try {
      work = run(stop.signal);
    } catch {
      work = Promise.reject(new Error('The schema read failed to start.'));
    }
    work
      .then(resolve, (error: unknown) => {
        if (!stop.signal.aborted) console.warn('[schema] The schema read failed:', error instanceof Error ? error.message : error);
        resolve(undefined);
      })
      .finally(() => {
        clearTimeout(timer);
        outer.removeEventListener('abort', cancel);
      });
  });
}

class ModelGate extends Error {
  constructor(readonly reason: 'consent' | 'cap') {
    super(reason);
  }
}

// ── The worker client ───────────────────────────────────────────────────────────────────────────────────────────────

export interface PgSchemaWorkerRequest {
  id: number;
  input: PostgresFolderInput;
}
export type PgSchemaWorkerResponse = { id: number; reports: MigrationReport[] } | { id: number; error: string };

/**
 * The Postgres reader's worker (src/pg-schema-worker.ts): Postgres's parser (WebAssembly) parses off the main thread.
 * A request that times out or a worker that fails rejects; the worker stops after a quiet minute.
 */
export function createPgSchemaWorker(script: string, wasm: () => string, timeoutMs = 30_000, idleMs = 60_000): PostgresAnalyzer & { dispose(): Promise<void> } {
  let worker: Worker | undefined;
  let serial = 0;
  let disposed = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const waiting = new Map<number, { resolve: (reports: MigrationReport[]) => void; reject: (error: Error) => void }>();
  const terminate = async () => {
    const previous = worker;
    worker = undefined;
    previous?.removeAllListeners();
    await previous?.terminate().catch(() => {});
  };
  const fail = (error: Error) => {
    for (const job of waiting.values()) job.reject(error);
    waiting.clear();
    return terminate();
  };
  const scheduleIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (!waiting.size) void terminate();
    }, idleMs);
    idle.unref();
  };
  const start = () => {
    if (worker) return worker;
    const started = new Worker(script, { workerData: { wasm: wasm() } });
    started.on('message', (message: PgSchemaWorkerResponse) => {
      const job = waiting.get(message.id);
      waiting.delete(message.id);
      if ('error' in message) job?.reject(new Error(message.error));
      else job?.resolve(message.reports);
    });
    started.on('error', (error) => {
      console.warn('[schema] The Postgres reader failed.', error);
      if (worker === started) void fail(error instanceof Error ? error : new Error(String(error)));
    });
    started.on('exit', () => {
      if (worker === started) void fail(new Error('The Postgres reader stopped.'));
    });
    started.unref();
    worker = started;
    return started;
  };
  return {
    postgres: (input) =>
      new Promise<MigrationReport[]>((resolve, reject) => {
        if (disposed) {
          reject(new Error('Schema view is closing.'));
          return;
        }
        clearTimeout(idle);
        const id = ++serial;
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error('Reading the migrations took too long.'));
          scheduleIdle();
        }, timeoutMs);
        waiting.set(id, {
          resolve: (reports) => {
            clearTimeout(timer);
            resolve(reports);
            scheduleIdle();
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
            scheduleIdle();
          },
        });
        try {
          start().postMessage({ id, input } satisfies PgSchemaWorkerRequest);
        } catch (error) {
          waiting.delete(id);
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
          scheduleIdle();
        }
      }),
    dispose: () => {
      disposed = true;
      clearTimeout(idle);
      return fail(new Error('Schema view is closing.'));
    },
  };
}

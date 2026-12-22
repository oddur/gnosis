import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
// Before libpg-query, which starts a load from beside the script as it is imported.
import { restoreConsole } from './pg-schema-worker-quiet';
import { loadModule, parseSync, scanSync } from 'libpg-query';
import { createPostgresDialect } from '../lib/schema-dialects/postgres';
import { postgresReports } from '../lib/schema-report';
import type { MigrationOps } from '../lib/schema-ops';
import type { PgSchemaWorkerRequest, PgSchemaWorkerResponse } from './schema-diff-service';

/**
 * The schema diff's Postgres reader, off the main thread (src/schema-diff-service.ts). It loads Postgres's parser
 * (libpg-query's WebAssembly) from the bytes the main process points at, so the package needs no file layout of its
 * own, and caches each file's operations by its contents: a folder's earlier migrations parse once per session.
 */
const port = parentPort;
if (!port) throw new Error('The Postgres reader must run in a worker.');
const { wasm } = workerData as { wasm: string };
const ready = loadModule({ wasm: fs.readFileSync(wasm) }).finally(restoreConsole);
const dialect = createPostgresDialect({ parseSync, scanSync });
const cache = new Map<string, MigrationOps>();
const CACHE_FILES = 4_000;
const cached = {
  read(path: string, text: string): MigrationOps {
    const key = createHash('sha1').update(text).digest('hex');
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return { ...hit, path };
    }
    const ops = dialect.read(path, text);
    cache.set(key, ops);
    if (cache.size > CACHE_FILES) cache.delete(cache.keys().next().value as string);
    return ops;
  },
};
port.on('message', (message: PgSchemaWorkerRequest) => {
  void ready
    .then(() => postgresReports(cached, message.input))
    .then(
      (reports) => port.postMessage({ id: message.id, reports } satisfies PgSchemaWorkerResponse),
      (error: unknown) => port.postMessage({ id: message.id, error: error instanceof Error ? error.message : String(error) } satisfies PgSchemaWorkerResponse)
    );
});

/**
 * The synthetic migrations as a PR (tests/fixtures/pg-migrations): base files, the PR's new files, and a stub model
 * with canned answers for the MySQL folder. `fixtureReport` runs the real service on them, in process; the saved
 * report.json is its output (scripts/schema-report-fixture.ts), and tests/schema-diff.test.ts checks they agree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createSchemaDiffService, type SchemaModel, type SchemaSources } from '../../../src/schema-diff-service';
import { createPostgresDialect } from '../../../lib/schema-dialects/postgres';
import { verifyExtraction } from '../../../lib/schema-dialects/model';
import { postgresReports } from '../../../lib/schema-report';
import type { SchemaReport, SchemaReportRequest } from '../../../lib/schema-diff';
import type { PgParser } from '../../../lib/pg-parse';

const root = __dirname;
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

/** Repository path → fixture file, at the base and at the head. */
export const BASE: Record<string, string> = {
  'services/wallet/migrations/Ledger/2026-01-10-00001-CreateWallet.sql': 'services/wallet/migrations/Ledger/2026-01-10-00001-CreateWallet.sql',
  'services/wallet/migrations/Ledger/2026-02-03-00001-AddRanges.sql': 'services/wallet/migrations/Ledger/2026-02-03-00001-AddRanges.sql',
  'services/wallet/migrations/Ledger/2026-03-15-00001-Backfill.sql': 'services/wallet/migrations/Ledger/2026-03-15-00001-Backfill.sql',
  'services/shop/db/migrations/20260101_create_orders.sql': 'mysql/db/migrations/20260101_create_orders.sql',
};
export const HEAD: Record<string, string> = {
  'services/wallet/migrations/Ledger/2026-10-05-00001-SealRanges.sql': 'pr/2026-10-05-00001-SealRanges.sql',
  'services/shop/db/migrations/20261005_order_totals.sql': 'mysql/pr/20261005_order_totals.sql',
  'services/billing/migrations/V12__add_invoice_due.sql': 'sqlserver/pr/V12__add_invoice_due.sql',
};

export const fixtureRequest: SchemaReportRequest = {
  url: 'https://github.com/acme/wallet/pull/7',
  baseRepo: 'acme/wallet',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  files: Object.keys(HEAD).map((file) => ({ path: file, status: 'added' })),
};

export const fixtureSources = (base = BASE, head = HEAD): SchemaSources => ({
  key: 'acme/wallet@base',
  list: (folder) => {
    const prefix = folder ? `${folder}/` : '';
    const entries = Object.keys(base).filter((file) => file.startsWith(prefix) && !file.slice(prefix.length).includes('/'));
    return Promise.resolve(entries.length || Object.keys(head).some((file) => file.startsWith(prefix)) ? entries.map((file) => ({ path: file })) : undefined);
  },
  readBase: (file) => Promise.resolve(base[file] ? read(base[file]) : null),
  readHead: (file) => Promise.resolve(head[file] ? read(head[file]) : null),
});

const answers = JSON.parse(read('mysql/answers.json')) as Record<string, unknown>;

/** A stub model: canned answers by file name, verified like a real one. Counts its calls. */
export function stubModel(options: { problem?: string } = {}): SchemaModel & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    problem: () => options.problem,
    identity: () => 'stub:test-model',
    label: () => 'Test model',
    extract: (file, text) => {
      calls.push(file);
      const answer = answers[file.slice(file.lastIndexOf('/') + 1)];
      if (!answer) return Promise.reject(new Error('The stub has no answer for this file.'));
      return Promise.resolve(verifyExtraction(file, text, answer));
    },
  };
}

export async function loadParser(): Promise<PgParser> {
  const pg = (await import('libpg-query')) as unknown as PgParser & { loadModule(): Promise<void> };
  await pg.loadModule();
  return pg;
}

/** The fixture PR's report, from the real service with an in-process Postgres reader and the stub model. */
export async function fixtureReport(): Promise<SchemaReport> {
  const parser = await loadParser();
  const dialect = createPostgresDialect(parser);
  const service = createSchemaDiffService({ analyzer: { postgres: (input) => Promise.resolve(postgresReports(dialect, input)) } });
  return service.report(fixtureRequest, fixtureSources(), { model: stubModel(), allowModel: true });
}

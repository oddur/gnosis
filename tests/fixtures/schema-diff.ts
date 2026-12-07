import type { ReviewGuide } from '../../lib/types';
import type { SchemaReport, SchemaReportRequest } from '../../lib/schema-diff';
import report from './pg-migrations/report.json';
import sealRanges from './pg-migrations/pr/2026-10-05-00001-SealRanges.sql?raw';
import orderTotals from './pg-migrations/mysql/pr/20261005_order_totals.sql?raw';
import invoiceDue from './pg-migrations/sqlserver/pr/V12__add_invoice_due.sql?raw';

/**
 * The schema diff in the workbench fixture (`?schema-diff`, tests/schema-diff-browser.ts): a Postgres migration and a
 * MySQL one in Changes, and the first explanation section showing the Postgres migration with its schema card. The
 * report is the analyzer's output for tests/fixtures/pg-migrations (lib/pg-schema.ts), saved as JSON.
 */
const fixtureReport = report as SchemaReport;
/** The Postgres migration, the MySQL one (read by the stub model) and the SQL Server one (no reader: a quiet line). */
export const schemaMigrationPath = 'services/wallet/migrations/Ledger/2026-10-05-00001-SealRanges.sql';
const contents: Record<string, string> = {
  [schemaMigrationPath]: sealRanges,
  'services/shop/db/migrations/20261005_order_totals.sql': orderTotals,
  'services/billing/migrations/V12__add_invoice_due.sql': invoiceDue,
};
/** The new migration's text: the SQL the report was made from (tests/fixtures/pg-migrations/fixture-report.ts). */
export const schemaMigrationSql = sealRanges;

export const schemaDiffFiles = fixtureReport.files.map((file) => ({
  path: file.path,
  status: 'added' as const,
  additions: contents[file.path].split('\n').length,
  deletions: 0,
  changeId: `schema-${file.path}`,
}));

export function schemaDiffContents(path: string) {
  const text = contents[path] as string | undefined;
  return text === undefined ? undefined : { before: { kind: 'absent' as const }, after: { kind: 'text' as const, content: text } };
}

/** The fixture's answer to `schemaReport`: the saved report's files the request asks for. */
export function schemaReportFor(request: SchemaReportRequest): SchemaReport {
  const paths = new Set(request.files.map((file) => file.path));
  return { files: fixtureReport.files.filter((file) => paths.has(file.path)) };
}

/** The first section explains the Postgres migration: its schema card sits above the code. */
export function withSchemaFixture(review: ReviewGuide, prefix: string): Partial<ReviewGuide> {
  const path = prefix + schemaMigrationPath;
  const lines = schemaMigrationSql.split('\n');
  return {
    changedFiles: [{ filename: path, status: 'added', additions: lines.length, deletions: 0 }],
    slides: [
      {
        ...review.slides[0],
        title: 'Seal ledger ranges',
        narrative: 'The migration adds `wallet.seal_range` and links each entry to the range that sealed it.',
        affectedFiles: [path],
        fileSummaries: [{ filePath: path, summary: 'Adds seal ranges and links entries to them.' }],
        inlineExplanations: [],
        diffHunks: [
          {
            filePath: path,
            language: 'sql',
            renderedHtml: '',
            hunkHeader: `@@ -0,0 +1,${lines.length} @@`,
            content: lines.map((line) => `+${line}`).join('\n'),
          },
        ],
        reviewChecks: [],
        explainer: undefined,
        explainerIdea: undefined,
        mermaidDiagram: undefined,
        d2Diagram: undefined,
      },
      ...review.slides.slice(1),
    ],
  };
}

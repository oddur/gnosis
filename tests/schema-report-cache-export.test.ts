import test from 'node:test';
import assert from 'node:assert/strict';
import { clearSchemaReports, exportSchemaReport, loadSchemaReport, readSchemaWithModel } from '../lib/schema-report-cache';
import type { SchemaReport, SchemaReportRequest } from '../lib/schema-diff';

/**
 * An export's schema reads (lib/schema-report-cache.ts `exportSchemaReport`) stay apart from the tab's: an export never
 * takes over the tab's read, which may call a model with the reader's consent, nor the tab an export's; and an export
 * read that outlasts its budget is let go, so a hung read never holds up a later export.
 */

const request: SchemaReportRequest = { url: 'https://github.com/klang/engine/pull/121', baseSha: 'b1b1', headSha: '4f2c', files: [{ path: 'db/migrations/1.sql', status: 'added' }] };

/** The app's IPC, recording each read; none of them answers. */
function hungIpc() {
  const calls: SchemaReportRequest[] = [];
  (globalThis as unknown as { window: unknown }).window = {
    electronAPI: {
      schemaReport: (asked: SchemaReportRequest) => {
        calls.push(asked);
        return new Promise<SchemaReport>(() => {});
      },
    },
  };
  return calls;
}

void test("an export's read never shares a promise with the tab's, in either direction", () => {
  clearSchemaReports();
  const calls = hungIpc();
  // The tab's read, with the reader's consent to a model, is on its way: the export asks for its own, without one.
  readSchemaWithModel(request);
  const tab = loadSchemaReport(request);
  const exported = exportSchemaReport(request);
  assert.notEqual(exported, tab);
  assert.deepEqual(
    calls.map((call) => call.allowModel),
    [true, false]
  );
  // And the other way: an export's read on its way is not the tab's.
  clearSchemaReports();
  const first = exportSchemaReport(request);
  const tabAfter = loadSchemaReport(request);
  assert.notEqual(tabAfter, first);
  assert.equal(calls.length, 4);
  // Another export shares the export's read.
  assert.equal(exportSchemaReport(request), first);
  assert.equal(calls.length, 4);
});

void test("a hung export read is let go when its budget runs out, so a later export asks again", (t) => {
  clearSchemaReports();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = hungIpc();
  const first = exportSchemaReport(request, 1000);
  t.mock.timers.tick(999);
  assert.equal(exportSchemaReport(request, 1000), first, 'shared within the budget');
  t.mock.timers.tick(1);
  assert.notEqual(exportSchemaReport(request, 1000), first, 'asked again after it');
  assert.equal(calls.length, 2);
  // The tab is not held up by it either.
  void loadSchemaReport(request);
  assert.equal(calls.length, 3);
});

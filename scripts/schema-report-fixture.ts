/**
 * Writes tests/fixtures/pg-migrations/report.json: the schema diff of the synthetic wallet migrations, for the browser
 * fixture and the cards' component test. tests/schema-diff.test.ts checks the file matches what the code produces.
 *
 *   npx tsx scripts/schema-report-fixture.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fixtureReport } from '../tests/fixtures/pg-migrations/fixture-report';

const out = path.resolve(__dirname, '../tests/fixtures/pg-migrations/report.json');
void fixtureReport().then((report) => {
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Wrote ${path.relative(process.cwd(), out)}`);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { OS_AGNOSTIC_SUITES, OS_SENSITIVE_SUITES, osSensitiveSuites } from '../scripts/browser-suite-platforms.mjs';
import {
  LOCAL_SCRIPTS,
  browserSuites,
  findSuite,
  perfSuites,
  suiteFile,
  usesPerfBudget,
  workbenchSuiteFiles,
} from '../scripts/run-browser-suites.mjs';

const scripts = (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts;
const files = workbenchSuiteFiles();
const suites = browserSuites(scripts);

// Every browser suite that scripts/test-workbench.mjs knows about must be run by CI, through
// test:explainer, test:workbench or test:diagrams. A suite left out silently never runs. Long local-only suites, such as
// the conflict gallery, are listed in LOCAL_SCRIPTS instead.
void test('every workbench browser suite is registered in an npm script CI runs', () => {
  const registered = new Set([...suites, ...browserSuites(scripts, LOCAL_SCRIPTS)].map((suite) => `--${suite.key}`));
  const missing = [...files.keys()].filter((flag) => flag !== 'default' && !registered.has(flag));
  assert.deepEqual(missing, [], `Add these suites to test:workbench: ${missing.join(', ')}`);
});

// npm run test:perf picks the suites with budgets from their test files, so each CI suite must name one.
// Performance tests run locally only; see "Performance tests" in docs/continuous-integration.md.
void test('every CI browser suite maps to its test file, so test:perf can find the timed ones', () => {
  const unknown = suites.filter((suite) => !suiteFile(suite, files)).map((suite) => suite.key);
  assert.deepEqual(unknown, [], `scripts/run-browser-suites.mjs cannot tell which file these suites run: ${unknown.join(', ')}`);
  assert.equal(suiteFile({ key: 'default', command: 'node scripts/test-workbench.mjs' }, files), 'tests/workbench-browser.ts');
  assert.equal(suiteFile({ key: 'explainer', command: 'node scripts/test-explainer.mjs' }, files), 'tests/explainer-browser.ts');
  const timed = perfSuites(scripts).map((suite) => suite.key);
  for (const key of ['interaction-perf', 'comment-typing', 'diff-gaps', 'syntax-scope']) assert.ok(timed.includes(key), `${key} has budgets`);
  assert.ok(!timed.includes('default') && !timed.includes('explainer'), 'Suites without budgets are not timed');
});

void test('a test file uses the perf budgets through any import form, a re-export or a local helper', () => {
  assert.equal(usesPerfBudget('tests/file-kinds.test.ts'), true);
  assert.equal(usesPerfBudget('tests/fixtures/perf-budget-import.ts'), true, 'an import with the .ts extension');
  assert.equal(usesPerfBudget('tests/fixtures/perf-budget-reexport.ts'), true, 'a re-export');
  assert.equal(usesPerfBudget('tests/fixtures/perf-budget-helper.ts'), true, 'through a helper that re-exports it');
  assert.equal(usesPerfBudget('tests/workbench-browser.ts'), false);
});

// On a pull request, macOS and Windows run only the OS-sensitive suites (scripts/browser-suite-platforms.mjs). Every CI
// suite must say whether it is: a new suite goes into OS_SENSITIVE_SUITES with its reason, or into OS_AGNOSTIC_SUITES.
void test('every CI browser suite is classified as OS-sensitive, with a reason, or OS-agnostic', () => {
  const keys = suites.map((suite) => suite.key);
  const sensitive = Object.keys(OS_SENSITIVE_SUITES);
  const unclassified = keys.filter((key) => !sensitive.includes(key) && !OS_AGNOSTIC_SUITES.includes(key));
  assert.deepEqual(unclassified, [], `Add these suites to OS_SENSITIVE_SUITES or OS_AGNOSTIC_SUITES: ${unclassified.join(', ')}`);
  const both = sensitive.filter((key) => OS_AGNOSTIC_SUITES.includes(key));
  assert.deepEqual(both, [], `These suites are in both lists: ${both.join(', ')}`);
  const stale = [...sensitive, ...OS_AGNOSTIC_SUITES].filter((key) => !keys.includes(key));
  assert.deepEqual(stale, [], `These suites no longer exist: ${stale.join(', ')}`);
  assert.equal(new Set(OS_AGNOSTIC_SUITES).size, OS_AGNOSTIC_SUITES.length, 'no suite is listed twice');
  for (const [key, reason] of Object.entries(OS_SENSITIVE_SUITES))
    assert.match(reason, /^[^\n]{10,140}$/, `${key} needs a one-line reason`);
});

void test('the OS-sensitive subset is the sensitive suites, and an unclassified suite runs everywhere', () => {
  assert.deepEqual(
    osSensitiveSuites(suites).map((suite) => suite.key),
    suites.map((suite) => suite.key).filter((key) => key in OS_SENSITIVE_SUITES)
  );
  const added = { key: 'brand-new', command: 'node scripts/test-workbench.mjs --brand-new' };
  assert.deepEqual(osSensitiveSuites([added, { key: 'sidebar', command: '' }]), [added]);
});

// .github/workflows/suite.yml runs one suite by name: its key or its test-workbench.mjs flag. An unknown name is no suite.
void test('findSuite takes a suite key or its flag, and nothing else', () => {
  const keyOf = (name: string) => (findSuite(suites, name) as { key: string } | undefined)?.key;
  assert.equal(keyOf('diff-gaps'), 'diff-gaps');
  assert.equal(keyOf('--diff-gaps'), 'diff-gaps');
  assert.equal(keyOf('explainer'), 'explainer');
  assert.equal(findSuite(suites, 'no-such-suite'), undefined);
  assert.equal(findSuite(suites, ''), undefined);
});

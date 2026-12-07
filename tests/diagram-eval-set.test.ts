import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { parseUnifiedDiff } from '../lib/diff-parse';
import {
  DIAGRAM_KINDS,
  diffFiles,
  isNoneScenario,
  loadScenarios,
  SCENARIO_DIR,
  validateScenario,
} from '../scripts/diagram-eval/scenarios';
import { checkDiff } from './support/check-diff';

// The diagram eval's scenarios (docs/diagram-evals.md) are checked here without a model call: `npm run
// eval:diagrams-v2` is what asks a model, and it is never run by tests.
const scenarios = loadScenarios();
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

void test('the scenario set has about twelve unique, labelled scenarios, one per kind of change', () => {
  assert.ok(scenarios.length >= 12, `about 12 scenarios, got ${scenarios.length}`);
  assert.equal(new Set(scenarios.map((scenario) => scenario.id)).size, scenarios.length, 'unique ids');
  assert.equal(
    new Set(scenarios.map((scenario) => scenario.change)).size,
    scenarios.length,
    'one scenario per kind of change'
  );
  const files = fs.readdirSync(SCENARIO_DIR).sort();
  assert.deepEqual(
    files,
    scenarios.flatMap((scenario) => [`${scenario.id}.diff`, `${scenario.id}.json`]).sort(),
    'every file belongs to a scenario'
  );
});

void test('every scenario has a well-formed LF diff of 2–6 files and 40–300 changed lines', () => {
  for (const scenario of scenarios) {
    const raw = fs.readFileSync(scenario.diffPath, 'utf8');
    assert.ok(!raw.includes('\r'), `${scenario.id}: LF line endings`);
    assert.ok(raw.endsWith('\n'), `${scenario.id}: ends with a newline`);
    const changed = checkDiff(raw, scenario.id);
    assert.ok(changed >= 40 && changed <= 300, `${scenario.id}: 40–300 changed lines, got ${changed}`);
    const files = diffFiles(raw);
    assert.ok(files.length >= 2 && files.length <= 6, `${scenario.id}: 2–6 files, got ${files.length}`);
    assert.ok(parseUnifiedDiff(raw).length > 0, `${scenario.id}: the planner's parser finds hunks`);
  }
});

void test('every label is grounded in its diff: topic files are changed, and must-include names appear', () => {
  for (const scenario of scenarios) {
    const files = diffFiles(scenario.diff);
    const text = normalize(scenario.diff);
    for (const place of scenario.places) {
      for (const file of place.files ?? [])
        assert.ok(files.includes(file), `${scenario.id}: ${place.hint} names ${file}, which the diff changes`);
      if (place.diagrams === 'none') continue;
      for (const diagram of place.diagrams)
        for (const name of diagram.mustInclude)
          assert.ok(text.includes(normalize(name)), `${scenario.id}: "${name}" appears in the diff`);
    }
  }
});

void test('the labels cover every kind, and at least two scenarios expect no diagram', () => {
  const expected = new Set(
    scenarios.flatMap((scenario) =>
      scenario.places.flatMap((place) =>
        place.diagrams === 'none' ? [] : place.diagrams.map((diagram) => diagram.kind)
      )
    )
  );
  for (const kind of DIAGRAM_KINDS) assert.ok(expected.has(kind), `some scenario expects a ${kind}`);
  assert.ok(scenarios.filter(isNoneScenario).length >= 2, 'at least two "none" scenarios');
  const nonePlaces = scenarios.flatMap((scenario) => scenario.places.filter((place) => place.diagrams === 'none'));
  assert.ok(nonePlaces.length >= 8, `"none" places outside the none scenarios too, got ${nonePlaces.length}`);
});

void test('scenario validation rejects malformed labels', () => {
  const good = JSON.parse(fs.readFileSync(`${SCENARIO_DIR}/cache-read-through.json`, 'utf8')) as Record<
    string,
    unknown
  > & { places: Array<Record<string, unknown>> };
  assert.doesNotThrow(() => validateScenario(good, 'good'));
  const variant = (change: (copy: typeof good) => void) => {
    const copy = structuredClone(good);
    change(copy);
    return () => validateScenario(copy, 'variant');
  };
  assert.throws(
    variant((copy) => (copy.id = 'Not Kebab')),
    /kebab-case/
  );
  assert.throws(
    variant((copy) => copy.places.reverse()),
    /overview/
  );
  assert.throws(
    variant((copy) => ((copy.places[1].diagrams as Array<Record<string, unknown>>)[0].kind = 'pie')),
    /"kind"/
  );
  assert.throws(
    variant((copy) => (copy.places[1].files = [])),
    /files/
  );
  assert.throws(
    variant((copy) => ((copy.places[1].diagrams as Array<Record<string, unknown>>)[0].mustInclude = [])),
    /mustInclude/
  );
  assert.throws(
    variant((copy) => (copy.places[1].diagrams = [])),
    /"none" or a list/
  );
  assert.throws(
    variant(
      (copy) =>
        (copy.places[0].diagrams = [
          ...(copy.places[0].diagrams as unknown[]),
          ...(copy.places[0].diagrams as unknown[]),
        ])
    ),
    /one diagram per kind/
  );
  assert.throws(
    variant((copy) => ((copy.places[1].diagrams as Array<Record<string, unknown>>)[0].acceptableKinds = ['sequence'])),
    /acceptableKinds/
  );
});

void test('the scenario set has nothing that looks like a secret or a real address', () => {
  for (const scenario of scenarios) {
    const text = scenario.diff + fs.readFileSync(`${SCENARIO_DIR}/${scenario.id}.json`, 'utf8');
    assert.doesNotMatch(text, /\b(sk|pk|ghp|gho|ghs|xox[bp])[-_][A-Za-z0-9]{16,}/, `${scenario.id}: no API key`);
    assert.doesNotMatch(text, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, `${scenario.id}: no private key`);
    for (const email of text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? [])
      assert.match(email, /@example\.com$/i, `${scenario.id}: only example.com addresses, got ${email}`);
    for (const url of text.match(/https?:\/\/[^\s'"`)]+/g) ?? [])
      assert.match(url, /^https?:\/\/([\w-]+\.)*example\.com\b/, `${scenario.id}: only example.com URLs, got ${url}`);
  }
});

void test('.gitattributes keeps the scenario diffs LF', () => {
  assert.match(fs.readFileSync('.gitattributes', 'utf8'), /^tests\/fixtures\/diagram-eval\/\*\.diff text eol=lf$/m);
});

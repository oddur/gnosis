import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseUnifiedDiff } from '../lib/diff-parse';
import { EXPLANATION_SHAPES, isShapeChoice, MAX_EXTRA_SHAPES } from '../lib/explanation-shape';
import { DEFAULT_SET, loadShapeEvalSet, SHAPE_EVAL_KINDS } from '../scripts/shape-eval-lib';

// The shipped shape eval set (docs/explanation-shapes.md) is checked here without a model call: `npm run eval:shapes`
// is what asks a model, and it is never run by tests.
const cases = loadShapeEvalSet(DEFAULT_SET);
const DIFF_DIR = path.join(path.dirname(DEFAULT_SET), 'shape-eval');

/**
 * Checks that a diff is a well-formed git diff: every file starts with `diff --git`, has its `---` and `+++` lines,
 * and every hunk's header counts match its lines. Returns the changed-line count.
 */
function checkDiff(text: string, where: string): number {
  const lines = text.replace(/\n$/, '').split('\n');
  assert.ok(lines[0].startsWith('diff --git a/'), `${where}: starts with a diff --git header`);
  let changed = 0;
  let i = 0;
  while (i < lines.length) {
    const header = /^diff --git a\/(\S+) b\/(\S+)$/.exec(lines[i]);
    assert.ok(header, `${where}: line ${i + 1} is a diff --git header: ${lines[i]}`);
    i++;
    while (i < lines.length && !lines[i].startsWith('--- ')) {
      assert.ok(/^(new file mode|deleted file mode|index |similarity index|rename (from|to) )/.test(lines[i]), `${where}: line ${i + 1}`);
      i++;
    }
    assert.ok(lines[i] === '--- /dev/null' || lines[i] === `--- a/${header[1]}`, `${where}: --- line for ${header[1]}`);
    assert.ok(lines[i + 1] === '+++ /dev/null' || lines[i + 1] === `+++ b/${header[2]}`, `${where}: +++ line for ${header[2]}`);
    i += 2;
    let hunks = 0;
    while (i < lines.length && !lines[i].startsWith('diff --git ')) {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(lines[i]);
      assert.ok(hunk, `${where}: line ${i + 1} is a hunk header: ${lines[i]}`);
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- an optional regex group is undefined when it doesn't match
      let oldLeft = Number(hunk[1] ?? 1),
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- an optional regex group is undefined when it doesn't match
        newLeft = Number(hunk[2] ?? 1),
        changes = 0;
      i++;
      while (oldLeft > 0 || newLeft > 0) {
        const line = lines[i] ?? '';
        assert.ok(/^[ +-]/.test(line), `${where}: line ${i + 1} belongs to the hunk above (counts ${oldLeft}/${newLeft} left)`);
        if (line[0] !== '+') oldLeft--;
        if (line[0] !== '-') newLeft--;
        if (line[0] !== ' ') changes++;
        i++;
      }
      assert.ok(oldLeft === 0 && newLeft === 0, `${where}: hunk counts match`);
      assert.ok(changes > 0, `${where}: a hunk before line ${i + 1} changes something`);
      changed += changes;
      hunks++;
    }
    assert.ok(hunks > 0, `${where}: ${header[2]} has a hunk`);
  }
  return changed;
}

void test('every case in the shape eval set is labelled, unique and has a well-formed diff of 10–200 changed lines', () => {
  assert.ok(cases.length >= 60, `about 60 cases, got ${cases.length}`);
  const ids = new Set<string>();
  for (const item of cases) {
    const id = item.id ?? '';
    assert.match(id, /^[a-z0-9]+(-[a-z0-9]+)*$/, `a kebab-case id: ${id}`);
    assert.ok(!ids.has(id), `${id}: unique`);
    ids.add(id);
    assert.ok(item.title?.trim(), `${id}: a title`);
    assert.ok(item.description?.trim(), `${id}: a description`);
    assert.ok(item.why?.trim() && !item.why.includes('\n'), `${id}: a one-line why`);
    assert.ok(item.kind && SHAPE_EVAL_KINDS.includes(item.kind), `${id}: a kind`);
    assert.equal(item.prUrl, undefined, `${id}: the shipped set is synthetic, so no PR URLs`);
    assert.equal(item.diffPath, path.join(DIFF_DIR, `${id}.diff`), `${id}: its diff is shape-eval/${id}.diff`);
    assert.ok(isShapeChoice(item.expectedPrimary), `${id}: a valid primary`);
    assert.ok((item.expectedExtras ?? []).length <= MAX_EXTRA_SHAPES, `${id}: at most ${MAX_EXTRA_SHAPES} extras`);

    // Diffs are LF on every checkout (.gitattributes); a CRLF copy would still parse the same.
    const diff = fs.readFileSync(item.diffPath, 'utf8').replace(/\r\n/g, '\n');
    const changed = checkDiff(diff, id);
    assert.ok(changed >= 10 && changed <= 200, `${id}: 10–200 changed lines, got ${changed}`);
    assert.ok(parseUnifiedDiff(diff).length > 0, `${id}: the planner's parser finds hunks`);
  }
  const files = fs.readdirSync(DIFF_DIR).filter((name) => name.endsWith('.diff'));
  assert.deepEqual(files.sort(), [...ids].map((id) => `${id}.diff`).sort(), 'every diff file belongs to a case');
});

void test('the shape eval set covers every shape at least twice, General, ambiguous cases, traps and no-extras cases', () => {
  const primaries = new Map<string, number>();
  for (const item of cases) primaries.set(item.expectedPrimary, (primaries.get(item.expectedPrimary) ?? 0) + 1);
  for (const shape of EXPLANATION_SHAPES) assert.ok((primaries.get(shape) ?? 0) >= 2, `${shape}: at least two cases`);
  assert.ok((primaries.get('general') ?? 0) >= 10, 'at least ten General cases');
  const kinds = (kind: string) => cases.filter((item) => item.kind === kind).length;
  assert.ok(kinds('ambiguous') >= 12, 'at least twelve ambiguous cases');
  assert.ok(kinds('trap') >= 6, 'at least six traps');
  // The hard cases (docs/explanation-shapes.md): a second shape passes only in a minor way, so no extra is expected.
  const noExtras = cases.filter((item) => item.noExtras);
  assert.ok(noExtras.length >= 4, `at least four no-extras cases, got ${noExtras.length}`);
  for (const item of noExtras) assert.ok(item.expectedPrimary !== 'general' && !item.expectedExtras?.length, `${item.id}: a shaped primary and no extras`);
  for (const item of cases.filter((c) => c.kind === 'ambiguous'))
    assert.ok(item.expectedExtras?.length || item.acceptablePrimary?.length, `${item.id}: an ambiguous case names its second reading`);
});

void test('the shape eval set has nothing that looks like a secret or a real address', () => {
  for (const item of cases) {
    const text = fs.readFileSync(item.diffPath ?? '', 'utf8') + JSON.stringify(item);
    assert.doesNotMatch(text, /\b(sk|pk|ghp|gho|ghs|xox[bp])[-_][A-Za-z0-9]{16,}/, `${item.id}: no API key`);
    assert.doesNotMatch(text, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, `${item.id}: no private key`);
    // From a word character, so a removed decorator line ("-@pytest.fixture") is not an address.
    for (const email of text.match(/\b[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? [])
      assert.match(email, /@example\.com$/i, `${item.id}: only example.com addresses, got ${email}`);
  }
});

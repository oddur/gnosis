import assert from 'node:assert/strict';

/**
 * Checks that a diff is a well-formed git diff: every file starts with `diff --git`, has its `---` and `+++` lines,
 * and every hunk's header counts match its lines. Returns the changed-line count.
 */
export function checkDiff(text: string, where: string): number {
  const lines = text.replace(/\n$/, '').split('\n');
  assert.ok(lines[0].startsWith('diff --git a/'), `${where}: starts with a diff --git header`);
  let changed = 0;
  let i = 0;
  while (i < lines.length) {
    const header = /^diff --git a\/(\S+) b\/(\S+)$/.exec(lines[i]);
    assert.ok(header, `${where}: line ${i + 1} is a diff --git header: ${lines[i]}`);
    i++;
    while (i < lines.length && !lines[i].startsWith('--- ')) {
      assert.ok(
        /^(new file mode|deleted file mode|index |similarity index|rename (from|to) )/.test(lines[i]),
        `${where}: line ${i + 1}`
      );
      i++;
    }
    assert.ok(lines[i] === '--- /dev/null' || lines[i] === `--- a/${header[1]}`, `${where}: --- line for ${header[1]}`);
    assert.ok(
      lines[i + 1] === '+++ /dev/null' || lines[i + 1] === `+++ b/${header[2]}`,
      `${where}: +++ line for ${header[2]}`
    );
    i += 2;
    let hunks = 0;
    while (i < lines.length && !lines[i].startsWith('diff --git ')) {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(lines[i]);
      assert.ok(hunk, `${where}: line ${i + 1} is a hunk header: ${lines[i]}`);
      // An omitted count is 1.
      let oldLeft = Number(hunk[1] || 1),
        newLeft = Number(hunk[2] || 1),
        changes = 0;
      i++;
      while (oldLeft > 0 || newLeft > 0) {
        const line = lines[i] ?? '';
        assert.ok(
          /^[ +-]/.test(line),
          `${where}: line ${i + 1} belongs to the hunk above (counts ${oldLeft}/${newLeft} left)`
        );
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

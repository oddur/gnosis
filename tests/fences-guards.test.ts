import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import * as TreeSitter from 'web-tree-sitter';
import { createSyntaxEngine, type SyntaxLanguage } from '../lib/syntax-scope';
import { normalizeLine } from '../lib/fences';

/**
 * Fences' guard detection (lib/fences-guards.ts) with the real tree-sitter runtime and the bundled grammars: which
 * removed lines are guards, per language, and what does not count.
 */
const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
const engine = createSyntaxEngine(TreeSitter, {
  runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
  grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
  tags: (name) => fs.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
});

/** The guards when the lines marked `-` at their start are removed; `+` lines are what the PR adds elsewhere. */
async function guards(language: SyntaxLanguage, marked: string, added: string[] = []) {
  const lines = marked.split('\n');
  const removed = lines.flatMap((line, i) => (line.startsWith('-') ? [i + 1] : []));
  const text = lines.map((line) => (line.startsWith('-') ? ' ' + line.slice(1) : line)).join('\n');
  const found = await engine.guards(language, text, removed, added.map(normalizeLine));
  return found.map((guard) => `${guard.kind}@${guard.start}-${guard.end}:${guard.anchor}`);
}

void test('TypeScript: a removed if, an early exit inside a condition, and a try/catch', async () => {
  const source = `function save(user) {
-  if (!user) {
-    return;
-  }
  for (const x of user.items) {
    if (x.skip) {
-      continue;
    }
  }
-  try {
-    write(user);
-  } catch (error) {
-    log(error);
-  }
  return user;
}`;
  assert.deepEqual(await guards('typescript', source), ['if@2-4:2', 'exit@7-7:7', 'try@10-14:12']);
  // TSX and JavaScript read the same.
  assert.deepEqual(await guards('tsx', source), ['if@2-4:2', 'exit@7-7:7', 'try@10-14:12']);
  assert.deepEqual(await guards('javascript', source), ['if@2-4:2', 'exit@7-7:7', 'try@10-14:12']);
});

void test('TypeScript: ordinary removed code, a partly removed guard, a moved guard and a removed function do not count', async () => {
  // A plain statement and a return outside any condition are not guards.
  assert.deepEqual(await guards('typescript', `function f(x) {\n-  log(x);\n-  return x;\n}`), []);
  // Only the condition line changes: the guard stays.
  assert.deepEqual(await guards('typescript', `function f(x) {\n-  if (!x) {\n    return;\n  }\n}`), []);
  // The same guard comes back elsewhere in the PR (reindented): moved, not removed.
  assert.deepEqual(await guards('typescript', `function f(x) {\n-  if (!x) return;\n}`, ['      if (!x)   return;']), []);
  // A function the PR removes whole takes its guards with it.
  assert.deepEqual(await guards('typescript', `const a = 1;\n-function f(x) {\n-  if (!x) return;\n-}\n`), []);
  // The outermost guard wins: a removed if holding a removed return is one candidate.
  assert.deepEqual(await guards('typescript', `function f(x) {\n-  if (!x) {\n-    if (y) return;\n-  }\n}`), ['if@2-4:2']);
});

void test('Python: if and elif, raise inside a condition, and try/except anchored on except', async () => {
  const source = `def load(path):
-    if not path:
-        return None
    if path.startswith("/"):
        pass
-    elif path == "-":
-        raise ValueError("stdin")
    for line in path:
        if line:
-            continue
-    try:
-        read(path)
-    except OSError:
-        pass
    return path`;
  assert.deepEqual(await guards('python', source), ['if@2-3:2', 'if@6-7:6', 'exit@10-10:10', 'try@11-14:13']);
});

void test('Go: if blocks and early exits in a condition', async () => {
  const source = `package m

func run(x int) error {
-	if x == 0 {
-		return nil
-	}
	for {
		if x > 1 {
-			break
		}
	}
	return nil
}`;
  assert.deepEqual(await guards('go', source), ['if@4-6:4', 'exit@9-9:9']);
});

void test('Rust: if expressions, let-else and early returns in a condition', async () => {
  const source = `fn run(x: Option<i32>) -> i32 {
-    if x.is_none() {
-        return 0;
-    }
-    let Some(y) = x else { return 1 };
    if y > 2 {
-        return y;
    }
    y
}`;
  assert.deepEqual(await guards('rust', source), ['if@2-4:2', 'if@5-5:5', 'exit@7-7:7']);
});

void test('Java and C#: if and try/catch', async () => {
  const java = `class A {
  void f(int x) {
-    if (x == 0) { return; }
-    try { a(); }
-    catch (Exception e) { log(e); }
  }
}`;
  assert.deepEqual(await guards('java', java), ['if@3-3:3', 'try@4-5:5']);
  const csharp = java.replace('Exception e', 'Exception e').replace('void f', 'void F');
  assert.deepEqual(await guards('csharp', csharp), ['if@3-3:3', 'try@4-5:5']);
});

void test('a break that leaves a switch is no guard; one inside a condition is', async () => {
  const source = `function f(x) {
  for (const y of x) {
    switch (y) {
      case 1:
        go();
-        break;
      case 2:
-        if (stop) break;
        go();
    }
  }
}`;
  assert.deepEqual(await guards('typescript', source), ['if@8-8:8']);
  const go = `package m

func f(x int) {
	for {
		switch x {
		case 1:
-			break
		}
	}
}`;
  assert.deepEqual(await guards('go', go), []);
});

void test('languages without guard rules, and no removed lines, find nothing', async () => {
  assert.deepEqual(await guards('json', `{\n-  "a": 1\n}`), []);
  assert.deepEqual(await guards('typescript', `function f(x) {\n  if (!x) return;\n}`), []);
});

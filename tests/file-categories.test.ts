import test from 'node:test';
import assert from 'node:assert/strict';
import { categorizeFiles, categoryLine, categoryParts, fileCategory } from '../lib/file-categories';
import { effectiveFileKinds, pathFileKinds } from '../lib/file-kinds';

void test('sorts each path into one category', () => {
  const cases: Record<string, string[]> = {
    generated: ['pnpm-lock.yaml', 'package-lock.json', 'devbox.lock', 'flake.lock', 'go.sum', 'dist/app.min.js', 'src/__generated__/schema.ts', 'api.pb.go', 'vendor/github.com/x/y.go', 'third_party/zlib/inflate.c', 'tests/__snapshots__/a.test.ts.snap'],
    agent: ['AGENTS.md', 'CLAUDE.md', 'packages/web/CLAUDE.md', '.claude/settings.json', '.claude/skills/review/SKILL.md', '.cursor/rules/style.mdc', '.cursorrules', '.github/copilot-instructions.md', '.github/prompts/release.prompt.md', 'skills/deploy/SKILL.md', 'prompts/briefing.md'],
    tests: ['tests/transport.test.ts', 'src/a.spec.tsx', 'pkg/x_test.go', '__tests__/helpers.ts', 'tests/fixtures/data.json'],
    build: ['package.json', 'packages/web/package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'requirements-dev.txt', '.github/workflows/ci.yml', '.github/dependabot.yml', '.gitlab-ci.yml', 'Dockerfile', 'docker/Dockerfile.dev', 'docker-compose.yml', 'Makefile', 'tsconfig.json', 'tsconfig.build.json', 'vite.config.ts', 'eslint.config.mjs', 'scripts/build-dmg.mjs', 'build.sh', 'electron-builder.yml', '.nvmrc', 'devbox.json'],
    docs: ['README.md', 'docs/architecture.md', 'docs/diagram.png', 'site/src/content/docs/stacks.mdx', 'CHANGELOG', 'LICENSE', 'notes.txt'],
    implementation: ['src/transport.ts', 'src/build/log-stream.ts', 'src/build.ts', 'components/StackRail.tsx', 'lib/scripts.ts', 'assets/flow.svg', 'src/globals.css', 'main.go'],
  };
  for (const [category, paths] of Object.entries(cases))
    for (const path of paths) assert.equal(fileCategory(path), category, path);
});

void test('the shared file kinds and the reader’s overrides decide generated and test files', () => {
  const kinds = pathFileKinds('src/schema.ts');
  assert.equal(fileCategory('src/schema.ts', { ...kinds, generated: { value: true, reason: 'Generated header' } }), 'generated');
  assert.equal(fileCategory('src/harness.ts', { ...kinds, test: { value: true, reason: 'Your override' } }), 'tests');
  // A Markdown file in a test folder is a test file, unless the reader says it is not.
  assert.equal(fileCategory('tests/fixtures/readme.md'), 'tests');
  assert.equal(fileCategory('tests/fixtures/readme.md', { ...pathFileKinds('tests/fixtures/readme.md'), test: { value: false, reason: 'Your override' } }), 'docs');
});

void test('groups files in the listed order with counts and line totals, leaving out empty categories', () => {
  const files = [
    { path: 'src/a.ts', additions: 10, deletions: 2 },
    { path: 'pnpm-lock.yaml', additions: 300, deletions: 120 },
    { path: 'tests/a.test.ts', additions: 5, deletions: 0 },
    { path: 'src/b.ts', additions: 1, deletions: 4 },
    { path: 'package.json', additions: 1, deletions: 1 },
  ];
  const summary = categorizeFiles(files);
  assert.equal(summary.files, 5);
  assert.deepEqual([summary.additions, summary.deletions], [317, 127]);
  assert.deepEqual(
    summary.groups.map((group) => [group.key, group.files.map((file) => file.path), group.additions, group.deletions]),
    [
      ['implementation', ['src/a.ts', 'src/b.ts'], 11, 6],
      ['tests', ['tests/a.test.ts'], 5, 0],
      ['build', ['package.json'], 1, 1],
      ['generated', ['pnpm-lock.yaml'], 300, 120],
    ]
  );
  assert.deepEqual(summary.groups.map((group) => group.label), ['Implementation', 'Tests', 'Build & dependencies', 'Generated & lockfiles']);
  assert.equal(categoryLine(summary), '2 implementation files · 1 test file · 1 build file · 1 generated file');
});

void test('uses the kinds the caller holds for each file', () => {
  const summary = categorizeFiles([{ path: 'src/api.ts', additions: 1, deletions: 0 }], (file) => ({
    ...pathFileKinds(file.path),
    generated: { value: true, reason: 'Generated header' },
  }));
  assert.deepEqual(summary.groups.map((group) => group.key), ['generated']);
});

void test('the triage line counts each category and is empty without files', () => {
  const many = Array.from({ length: 44 }, (_, i) => ({ path: `src/f${i}.ts`, additions: 1, deletions: 0 }));
  const tests = Array.from({ length: 7 }, (_, i) => ({ path: `tests/f${i}.test.ts`, additions: 1, deletions: 0 }));
  const build = [{ path: 'package.json', additions: 1, deletions: 0 }, { path: 'Dockerfile', additions: 1, deletions: 0 }];
  assert.equal(categoryLine(categorizeFiles([...many, ...tests, ...build])), '44 implementation files · 7 test files · 2 build files');
  assert.equal(categoryLine(categorizeFiles([])), '');
  assert.deepEqual(categoryParts(categorizeFiles([...many, ...tests, ...build])), ['44 implementation files', '7 test files', '2 build files']);
});

void test('doc-like names are Documentation only as prose; code with those names stays code', () => {
  for (const path of ['src/history.ts', 'Changes.tsx', 'app/security.py', 'license.go', 'notice.tsx', 'src/docs/DocsPage.tsx', 'docs/build.py'])
    assert.equal(fileCategory(path), 'implementation', path);
  for (const path of ['HISTORY.md', 'SECURITY.md', 'LICENSE.txt', 'NOTICE', 'docs/flow.svg', 'doc/overview.png', 'docs/guide.rst'])
    assert.equal(fileCategory(path), 'docs', path);
});

void test('the reader saying a lockfile or vendored file is not generated wins', () => {
  const notGenerated = (path: string) => effectiveFileKinds(pathFileKinds(path), { generated: false });
  assert.equal(fileCategory('flake.lock', notGenerated('flake.lock')), 'implementation');
  assert.equal(fileCategory('vendor/lib/a.go', notGenerated('vendor/lib/a.go')), 'implementation');
  assert.equal(fileCategory('pnpm-lock.yaml', notGenerated('pnpm-lock.yaml')), 'implementation');
  // Without an override they stay generated.
  assert.equal(fileCategory('flake.lock'), 'generated');
  assert.equal(fileCategory('vendor/lib/a.go'), 'generated');
});

void test('repository configuration is Build & dependencies', () => {
  for (const path of ['.gitignore', 'web/.gitignore', '.gitattributes', '.editorconfig', '.eslintignore', '.prettierignore', '.env.example', '.github/CODEOWNERS', 'CODEOWNERS', '.github/FUNDING.yml', '.gitmodules'])
    assert.equal(fileCategory(path), 'build', path);
});

void test('the reader saying a file is a test wins over the agent rules', () => {
  const marked = effectiveFileKinds(pathFileKinds('.claude/skills/review/SKILL.md'), { test: true });
  assert.equal(fileCategory('.claude/skills/review/SKILL.md', marked), 'tests');
  assert.equal(fileCategory('.claude/skills/review/SKILL.md'), 'agent');
});

void test('linguist-vendored and linguist-documentation decide the category, and a .lockfile is generated', () => {
  const kinds = pathFileKinds('lib/parser.c');
  assert.equal(fileCategory('lib/parser.c', { ...kinds, vendored: { value: true, reason: '.gitattributes: lib/** linguist-vendored' } }), 'generated');
  // Declared not vendored: a vendor/ folder the repository owns is code.
  assert.equal(fileCategory('vendor/ours/a.go', { ...pathFileKinds('vendor/ours/a.go'), vendored: { value: false, reason: '-linguist-vendored' } }), 'implementation');
  assert.equal(fileCategory('src/guide.ts', { ...pathFileKinds('src/guide.ts'), documentation: { value: true, reason: 'linguist-documentation' } }), 'docs');
  assert.equal(fileCategory('docs/build.md', { ...pathFileKinds('docs/build.md'), documentation: { value: false, reason: '-linguist-documentation' } }), 'implementation');
  assert.equal(fileCategory('gradle/dependencies.lockfile'), 'generated');
});

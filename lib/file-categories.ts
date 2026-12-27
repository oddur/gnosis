/**
 * What kind of work each changed file is, for Summary's "Files changed" list and Triage's one-line mix ("44
 * implementation files · 7 test files · 2 build files"). Pure: it reads paths and the shared file kinds (lib/file-kinds.ts), the same generated and test
 * signals Changes' Hide generated and Hide tests filters use, with the reader's overrides applied by the caller.
 *
 * One category per file, the first that matches, in this order:
 * 1. **Generated & lockfiles**: the shared generated signal (lockfiles, generated names and directories, a generated
 *    header when Changes has read one), any other `*.lock` or `*.lockfile`, and vendored code: by path, or by
 *    `linguist-vendored` in the base branch's `.gitattributes`. Nobody needs to read these.
 * 2. **Agent guidance**: AGENTS.md, CLAUDE.md and their kin, `.claude/`, `.cursor/` and other agent folders, skills
 *    and prompt files for agents.
 * 3. **Tests**: the shared test signal.
 * 4. **Build & dependencies**: package manifests, CI config, Dockerfiles, build files, tool configuration and repository
 *    configuration (.gitignore, .editorconfig, CODEOWNERS and the like).
 * 5. **Documentation**: Markdown and other prose files, README and LICENSE-style names, and pictures under `docs/`; or
 *    whatever `linguist-documentation` marks (and never what `-linguist-documentation` unmarks).
 * 6. **Implementation**: everything else.
 */
import { OVERRIDE_REASON, pathFileKinds, type FileKinds } from './file-kinds';

export type FileCategory = 'generated' | 'agent' | 'tests' | 'build' | 'docs' | 'implementation';

/** The categories in the order Summary lists them, with the words Triage counts each in (spelled out, #690). */
export const FILE_CATEGORIES: readonly { key: FileCategory; label: string; short: [one: string, many: string] }[] = [
  { key: 'implementation', label: 'Implementation', short: ['implementation file', 'implementation files'] },
  { key: 'tests', label: 'Tests', short: ['test file', 'test files'] },
  { key: 'agent', label: 'Agent guidance', short: ['agent guidance file', 'agent guidance files'] },
  { key: 'docs', label: 'Documentation', short: ['documentation file', 'documentation files'] },
  { key: 'build', label: 'Build & dependencies', short: ['build file', 'build files'] },
  { key: 'generated', label: 'Generated & lockfiles', short: ['generated file', 'generated files'] },
];

const AGENT_NAMES = new Set([
  'agents.md',
  'claude.md',
  'claude.local.md',
  'gemini.md',
  '.cursorrules',
  '.windsurfrules',
  '.clinerules',
  'copilot-instructions.md',
  'skill.md',
  '.mcp.json',
]);
/** Folders whose whole content guides coding agents. */
const AGENT_DIRECTORIES = new Set(['.claude', '.cursor', '.codex', '.agents', '.agent', '.windsurf', '.clinerules', '.gemini', '.github/instructions', '.github/prompts', '.github/chatmodes']);

const MANIFEST_NAMES = new Set([
  'package.json',
  'cargo.toml',
  'go.mod',
  'go.work',
  'pyproject.toml',
  'setup.py',
  'setup.cfg',
  'pipfile',
  'gemfile',
  'composer.json',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'gradle.properties',
  'package.swift',
  'podfile',
  'pubspec.yaml',
  'mix.exs',
  'deno.json',
  'deno.jsonc',
  'bunfig.toml',
  'pnpm-workspace.yaml',
  'lerna.json',
  'nx.json',
  'turbo.json',
  'devbox.json',
  'flake.nix',
  'default.nix',
  'shell.nix',
  '.npmrc',
  '.nvmrc',
  '.node-version',
  '.python-version',
  '.ruby-version',
  '.tool-versions',
  '.yarnrc.yml',
  'renovate.json',
  'makefile',
  'gnumakefile',
  'justfile',
  'taskfile.yml',
  'cmakelists.txt',
  'build.rs',
  'build.zig',
  'meson.build',
  'build.bazel',
  'workspace.bazel',
  'module.bazel',
  'jenkinsfile',
  '.gitlab-ci.yml',
  '.travis.yml',
  'azure-pipelines.yml',
  'bitbucket-pipelines.yml',
  'cloudbuild.yaml',
  'appveyor.yml',
  'dockerfile',
  'containerfile',
  '.dockerignore',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  'electron-builder.yml',
  'electron-builder.json',
  'forge.config.js',
  'forge.config.ts',
  // Repository configuration: kept with the build files rather than a bucket of its own.
  '.gitignore',
  '.gitattributes',
  '.gitmodules',
  '.mailmap',
  '.editorconfig',
  '.eslintignore',
  '.prettierignore',
  '.stylelintignore',
  '.npmignore',
  '.env.example',
  '.env.sample',
  '.env.template',
  'codeowners',
]);
const CI_DIRECTORIES = ['.github/workflows/', '.github/actions/', '.circleci/', '.buildkite/', '.gitlab/ci/'];
const DOC_EXTENSIONS = /\.(?:md|mdx|markdown|rst|adoc|asciidoc|txt|org)$/i;
const DOC_NAMES = /^(?:readme|changelog|changes|history|license|licence|copying|notice|contributing|code_of_conduct|security|authors|maintainers)(?:\.(?:md|mdx|markdown|txt|rst|adoc))?$/i;
/** What a docs folder holds besides prose: its pictures and diagrams. Code there stays code. */
const DOC_ASSETS = /\.(?:png|jpe?g|gif|svg|webp|avif|pdf|drawio|excalidraw|mmd|d2|puml)$/i;
const VENDORED = /(?:^|\/)(?:vendor|vendored|third[_-]party|node_modules|bower_components)\//i;

function isAgentGuidance(path: string, lower: string, name: string) {
  if (AGENT_NAMES.has(name)) return true;
  for (const directory of AGENT_DIRECTORIES) if (lower.startsWith(`${directory}/`) || lower.includes(`/${directory}/`)) return true;
  // Skills and prompts written for agents: a skills folder's Markdown, and prompt files.
  if (/(?:^|\/)skills\/.+\.md$/i.test(path)) return true;
  return /\.(?:prompt|instructions|chatmode)\.md$/i.test(name) || /(?:^|\/)prompts\/[^/]+\.(?:md|mdx|txt)$/i.test(path);
}

function isBuild(lower: string, name: string) {
  if (MANIFEST_NAMES.has(name)) return true;
  if (CI_DIRECTORIES.some((directory) => lower.startsWith(directory))) return true;
  if (lower.startsWith('.github/') && /^(?:dependabot|labeler|release-drafter|funding|stale|codecov)\.ya?ml$/.test(name)) return true;
  if (/^(?:dockerfile|containerfile)\..+$/.test(name) || name.endsWith('.dockerfile')) return true;
  if (/^requirements(?:[-_.][^/]*)?\.(?:txt|in)$/.test(name) || /\.(?:gemspec|csproj|fsproj|vbproj|sln|cmake|mk|bzl)$/.test(name)) return true;
  // tsconfig.json, tsconfig.build.json; vite.config.ts, eslint.config.mjs and other tool configuration.
  if (/^tsconfig(?:\.[^.]+)?\.json$/.test(name) || /\.config\.[cm]?[jt]s$/.test(name) || /^\.(?:eslintrc|prettierrc|babelrc|swcrc|browserslistrc)/.test(name)) return true;
  // Build scripts: scripts/build.sh, scripts/build-dmg.mjs, build.sh at the root; never src/build.ts.
  return /^(?:build|package|release|bundle)(?:[-_.][^/]*)?\.(?:sh|bash|mjs|cjs|js|ts|ps1|py)$/.test(name) && (/(?:^|\/)scripts?\//.test(lower) || !lower.includes('/'));
}

/** One file's category, from its path and its shared file kinds (with any override); kinds default to the path's. */
export function fileCategory(path: string, kinds: FileKinds = pathFileKinds(path)): FileCategory {
  const lower = path.toLowerCase();
  const name = lower.split('/').at(-1) ?? '';
  // The reader's "not generated" wins over the lockfile and vendored rules too.
  const notGenerated = kinds.generated.reason === OVERRIDE_REASON && !kinds.generated.value;
  // linguist-vendored in the base branch's .gitattributes counts as vendored code, and -linguist-vendored says it is not.
  const vendored = kinds.vendored ? kinds.vendored.value : VENDORED.test(path);
  if (kinds.generated.value || (!notGenerated && (name.endsWith('.lock') || name.endsWith('.lockb') || name.endsWith('.lockfile') || vendored))) return 'generated';
  // The reader's "this is a test" wins over the agent rules in the same way.
  const markedTest = kinds.test.reason === OVERRIDE_REASON && kinds.test.value;
  if (!markedTest && isAgentGuidance(path, lower, name)) return 'agent';
  if (kinds.test.value) return 'tests';
  if (isBuild(lower, name)) return 'build';
  // linguist-documentation decides either way when the repository says so.
  if (kinds.documentation) return kinds.documentation.value ? 'docs' : 'implementation';
  if (DOC_EXTENSIONS.test(name) || DOC_NAMES.test(name) || (/(?:^|\/)docs?\//.test(lower) && DOC_ASSETS.test(name))) return 'docs';
  return 'implementation';
}

export interface CategorizedFile {
  path: string;
  additions: number;
  deletions: number;
}
export interface FileCategoryGroup<F extends CategorizedFile = CategorizedFile> {
  key: FileCategory;
  label: string;
  files: F[];
  additions: number;
  deletions: number;
}
export interface FileCategorySummary<F extends CategorizedFile = CategorizedFile> {
  files: number;
  additions: number;
  deletions: number;
  /** Only the categories with files, in `FILE_CATEGORIES` order; files keep their list order within each. */
  groups: FileCategoryGroup<F>[];
}

/** The files by category, with each category's line totals. `kindsOf` supplies a file's kinds; else its path's. */
export function categorizeFiles<F extends CategorizedFile>(files: readonly F[], kindsOf?: (file: F) => FileKinds | undefined): FileCategorySummary<F> {
  const by = new Map<FileCategory, F[]>();
  for (const file of files) {
    const key = fileCategory(file.path, kindsOf?.(file) ?? pathFileKinds(file.path));
    const list = by.get(key);
    if (list) list.push(file);
    else by.set(key, [file]);
  }
  const sum = (list: readonly F[], field: 'additions' | 'deletions') => list.reduce((total, file) => total + (file[field] || 0), 0);
  return {
    files: files.length,
    additions: sum(files, 'additions'),
    deletions: sum(files, 'deletions'),
    groups: FILE_CATEGORIES.flatMap(({ key, label }) => {
      const list = by.get(key);
      return list?.length ? [{ key, label, files: list, additions: sum(list, 'additions'), deletions: sum(list, 'deletions') }] : [];
    }),
  };
}

/**
 * Triage's one line: "44 implementation files · 7 test files · 2 build files", empty categories left out; '' when
 * there are no files.
 */
export function categoryLine(summary: Pick<FileCategorySummary, 'groups'>): string {
  return categoryParts(summary).join(' · ');
}

/** The same line's parts, one per kind of work ("44 implementation files"), for a layout that wraps between them. */
export function categoryParts(summary: Pick<FileCategorySummary, 'groups'>): string[] {
  return summary.groups.map((group) => {
    const short = FILE_CATEGORIES.find((category) => category.key === group.key)?.short ?? [group.label, group.label];
    return `${group.files.length.toLocaleString()} ${group.files.length === 1 ? short[0] : short[1]}`;
  });
}

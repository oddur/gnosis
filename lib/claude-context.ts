import type { ProjectClaudeContext } from './types';

// Probing `.claude/` + `CLAUDE.md` conventions is identical whether the
// content lives in a GitHub repo or on the local filesystem — the only
// variable is HOW you read files and list directories. This module
// codifies the shared probe and takes a small IO interface so each
// DiffSource can plug in its own reader.

export interface ClaudeContextIO {
  /** Return file contents as UTF-8, or null when the path doesn't exist. */
  readFile(path: string): Promise<string | null>;
  /** List immediate children of `path`, filtered by `kind`. Return full
   *  child paths (relative to the repo root), not just basenames. */
  listDir(path: string, kind: 'file' | 'dir'): Promise<string[]>;
  /** Optional: `readFile` for many paths at once, answers in order. A reader with a cost per request batches here. */
  readFiles?(paths: readonly string[]): Promise<(string | null)[]>;
}

const CLAUDE_MD_MAX_CHARS = 8 * 1024;
const CLAUDE_ENTRY_SUMMARY_CHARS = 240;

export interface ProbeOptions {
  /** Skip the review-relevance filter and the CLAUDE.md truncation. Use this
   *  when the agent has filesystem access — every skill/command is reachable
   *  anyway, and hiding entries or truncating the CLAUDE.md just forces the
   *  agent to rediscover them via tools. */
  unfiltered?: boolean;
  /**
   * The paths the change touches. The guideline files of their directories (CLAUDE.md, its `@` imports, AGENTS.md),
   * the `.claude/rules` and the Copilot instructions whose globs match them join the root CLAUDE.md.
   */
  changedPaths?: readonly string[];
  /**
   * Where `io` reads. `base`: a PR's merge base, so the PR cannot change the rules it is explained by; the changed
   * guideline files are listed in `changedGuidelines`. `worktree` (the default): local work, read as it is on disk.
   */
  side?: 'base' | 'worktree';
}
const CLAUDE_PATHS = {
  md: 'CLAUDE.md',
  root: '.claude',
  commands: 'commands',
  agents: 'agents',
  skills: 'skills',
} as const;

// Prefers a front-matter `description:` field, then the first
// non-empty paragraph. Hard-truncated so a verbose file can't eat
// the context budget.
export function summariseClaudeEntry(content: string): string {
  const fmMatch = /^---\n([\s\S]*?)\n---\n?/.exec(content);
  let body = content;
  if (fmMatch) {
    body = content.slice(fmMatch[0].length);
    const descMatch = /^description:\s*(.+)$/m.exec(fmMatch[1]);
    if (descMatch) {
      return descMatch[1].trim().slice(0, CLAUDE_ENTRY_SUMMARY_CHARS);
    }
  }
  const firstPara = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .find((p) => p.length > 0 && !p.startsWith('#'));
  return (firstPara ?? body.trim()).replace(/\s+/g, ' ').slice(0, CLAUDE_ENTRY_SUMMARY_CHARS);
}

function entryName(p: string): string {
  const base = p.split('/').pop() ?? p;
  return base.replace(/\.md$/, '');
}

// Whitelist of review-signal keywords. Expressed as an array so
// adding / removing a term doesn't risk breaking regex escaping or
// accidental alternation boundaries.
const CLAUDE_REVIEW_KEYWORDS = [
  'review', 'audit', 'lint', 'security', 'accessib', 'convention', 'coding\\s*style',
  'style\\s*guide', 'architecture', 'refactor', 'critique', 'invariant', 'contract',
  'type\\s*safety', 'quality', 'design\\s*(system|pattern|principle|quality)', 'correctness',
  'harden', 'simplify', 'polish', 'distill', 'normalize', 'responsive', 'a11y', 'performance',
  'optim', 'vulnerab', 'best\\s*practice', 'anti[- ]?pattern', 'testing', 'test\\s*strategy',
  'naming\\s*convention', 'frontend', 'ui\\s+(design|component)', 'visual', 'typograph',
];
const CLAUDE_REVIEW_POSITIVE = new RegExp(`\\b(${CLAUDE_REVIEW_KEYWORDS.join('|')})\\b`);
const CLAUDE_REVIEW_HARD_NEGATIVE = /\bmcp\b|\bapi[- ]?key\b/;

export function isReviewRelevantClaudeEntry(name: string, content: string): boolean {
  // Scan name + first 2 KB only — summaries are up top, and a pass
  // match buried 20 KB into a body isn't a trustworthy signal.
  const lower = (name + ' ' + content.slice(0, 2000)).toLowerCase();
  if (CLAUDE_REVIEW_HARD_NEGATIVE.test(lower)) return false;
  return CLAUDE_REVIEW_POSITIVE.test(lower);
}

async function fetchSummarisedEntries(
  io: ClaudeContextIO,
  paths: string[],
  filter: (name: string, content: string) => boolean = () => true,
): Promise<{ included: { name: string; summary: string }[]; droppedCount: number }> {
  const included: { name: string; summary: string }[] = [];
  let droppedCount = 0;
  const concurrency = 5;
  for (let i = 0; i < paths.length; i += concurrency) {
    const batch = paths.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (p) => {
        const content = await io.readFile(p);
        if (!content) return;
        const name = entryName(p);
        if (!filter(name, content)) {
          droppedCount += 1;
          return;
        }
        included.push({ name, summary: summariseClaudeEntry(content) });
      }),
    );
  }
  included.sort((a, b) => a.name.localeCompare(b.name));
  return { included, droppedCount };
}

// ── Repository guidelines ─────────────────────────────────────
//
// The texts Gnosis gives a model as the repository's rules: CLAUDE.md with its `@` imports and AGENTS.md, in the root
// and in each directory of a changed path; `.claude/rules/**/*.md` (all of them, or those whose `paths:` globs match a
// changed path); `.github/copilot-instructions.md` and `.github/instructions/**/*.instructions.md` whose `applyTo`
// globs match. For a PR, the IO reads the merge base (`side: 'base'`), never the head.

const GUIDELINE_NAMES = ['CLAUDE.md', 'AGENTS.md'] as const;
/** Directories of changed paths looked in, the shallowest kept: a file nearer the root applies to more of the change. */
const MAX_GUIDELINE_DIRS = 40;
/** Claude Code follows imports five hops deep. */
const MAX_IMPORT_DEPTH = 5;
const MAX_LISTING_DEPTH = 3;

export interface GuidelineFile {
  path: string;
  text: string;
}

const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const depthOf = (dir: string) => (dir ? dir.split('/').length : 0);

/** Every directory holding a changed path, nearest first: the deepest first, the root last. */
export function guidelineDirs(changedPaths: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const path of changedPaths)
    for (let dir = dirOf(path); dir; dir = dirOf(dir)) dirs.add(dir);
  const kept = [...dirs].sort((a, b) => depthOf(a) - depthOf(b) || a.localeCompare(b)).slice(0, MAX_GUIDELINE_DIRS);
  return [...kept.sort((a, b) => depthOf(b) - depthOf(a) || a.localeCompare(b)), ''];
}

/** A repository-relative path, or null when it leaves the repository. */
function normalizeRepoPath(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.length ? out.join('/') : null;
}

/**
 * The files a CLAUDE.md imports with `@path`, resolved against its directory. Code spans and fenced blocks are not
 * imports, nor is a path outside the repository (`@~/…`, `/…`, too many `..`). A token needs a `/` or an extension,
 * so an `@mention` is not read as a file.
 */
export function claudeImports(text: string, fromPath: string): string[] {
  const prose = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const out: string[] = [];
  for (const [, raw] of prose.matchAll(/(?:^|\s)@([^\s`'"<>()[\]]+)/g)) {
    const token = raw.replace(/[.,;:!?]+$/, '');
    if (token.startsWith('~') || token.startsWith('/') || !/\/|\.\w+$/.test(token)) continue;
    const path = normalizeRepoPath(joinPath(dirOf(fromPath), token));
    if (path && !out.includes(path)) out.push(path);
  }
  return out;
}

/** A glob from `paths:` or `applyTo`, against a repository-relative path: `**` crosses directories, `*` does not. */
export function guidelineGlobMatches(glob: string, path: string): boolean {
  let pattern = glob.trim().replace(/^\.\//, '');
  if (!pattern) return false;
  if (pattern.endsWith('/')) pattern += '**';
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      i++;
      if (pattern[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = pattern.indexOf('}', i);
      if (end < 0) re += '\\{';
      else {
        re += `(?:${pattern.slice(i + 1, end).split(',').map((part) => part.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`;
        i = end;
      }
    } else re += c.replace(/[.+^$()|[\]\\}]/g, '\\$&');
  }
  return new RegExp(`^${re}$`).test(path);
}

/** The globs of a front-matter field: a YAML list, a `[a, b]` list or a comma-separated string. Undefined when absent. */
export function frontMatterGlobs(text: string, field: string): string[] | undefined {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!fm) return undefined;
  const lines = fm[1].split(/\r?\n/);
  const at = lines.findIndex((line) => new RegExp(`^${field}\\s*:`).test(line));
  if (at < 0) return undefined;
  const unquote = (value: string) => value.trim().replace(/^["']|["']$/g, '').trim();
  const inline = lines[at].slice(lines[at].indexOf(':') + 1).trim();
  const values: string[] = [];
  if (inline) values.push(...inline.replace(/^\[|\]$/g, '').split(','));
  else for (const line of lines.slice(at + 1)) {
    const item = /^\s*-\s*(.+)$/.exec(line);
    if (!item) break;
    values.push(item[1]);
  }
  return values.map(unquote).filter(Boolean);
}

/** True for a path whose text Gnosis gives a model as the repository's rules or conventions. */
export function isGuidelinePath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return (
    (GUIDELINE_NAMES as readonly string[]).includes(name) ||
    (path.startsWith('.claude/') && path.endsWith('.md')) ||
    path === '.github/copilot-instructions.md' ||
    (path.startsWith('.github/instructions/') && path.endsWith('.instructions.md'))
  );
}

async function readAll(io: ClaudeContextIO, paths: readonly string[]): Promise<(string | null)[]> {
  if (!paths.length) return [];
  if (io.readFiles) return io.readFiles(paths);
  return Promise.all(paths.map((path) => io.readFile(path)));
}

async function listFilesDeep(io: ClaudeContextIO, dir: string, depth = MAX_LISTING_DEPTH): Promise<string[]> {
  const [files, dirs] = await Promise.all([io.listDir(dir, 'file'), depth > 1 ? io.listDir(dir, 'dir') : Promise.resolve([])]);
  const nested = await Promise.all(dirs.map((child) => listFilesDeep(io, child, depth - 1)));
  return [...files, ...nested.flat()].sort();
}

/**
 * The guideline files for a change, in the order a model reads them: each directory's CLAUDE.md (then what it
 * imports) and AGENTS.md, nearest directory first and the root last; then the matching `.claude/rules`; then the
 * Copilot instructions. A file reached twice (CLAUDE.md importing AGENTS.md) is listed once, where it is first reached.
 */
export async function collectGuidelines(
  io: ClaudeContextIO,
  changedPaths: readonly string[],
  hasRules: boolean
): Promise<GuidelineFile[]> {
  const out: GuidelineFile[] = [];
  const seen = new Set<string>();
  const add = (path: string, text: string | null) => {
    // A symlinked CLAUDE.md reads as its AGENTS.md target: the same text once.
    if (seen.has(path) || !text?.trim() || out.some((file) => file.text === text)) return;
    seen.add(path);
    out.push({ path, text });
  };
  const candidates = guidelineDirs(changedPaths).flatMap((dir) => GUIDELINE_NAMES.map((name) => joinPath(dir, name)));
  const texts = await readAll(io, candidates);
  // Imports, one hop at a time, so each level is one batch.
  const imported = new Map<string, GuidelineFile[]>();
  let frontier = candidates.flatMap((path, i) => (path.endsWith('CLAUDE.md') && texts[i] ? [{ root: path, path, text: texts[i] }] : []));
  // An import of another candidate (CLAUDE.md importing AGENTS.md) takes the text already read.
  const known = new Map(candidates.map((path, i) => [path, texts[i]]));
  const reached = new Set(frontier.map((f) => f.path));
  for (let depth = 0; depth < MAX_IMPORT_DEPTH && frontier.length; depth++) {
    const next: { root: string; path: string }[] = [];
    for (const { root, path, text } of frontier)
      for (const p of claudeImports(text, path))
        if (!reached.has(p)) {
          reached.add(p);
          next.push({ root, path: p });
        }
    const unread = next.filter((n) => !known.has(n.path)).map((n) => n.path);
    const read = await readAll(io, unread);
    unread.forEach((path, i) => known.set(path, read[i]));
    frontier = [];
    next.forEach(({ root, path }) => {
      const text = known.get(path);
      if (!text) return;
      imported.set(root, [...(imported.get(root) ?? []), { path, text }]);
      frontier.push({ root, path, text });
    });
  }
  candidates.forEach((path, i) => {
    add(path, texts[i]);
    for (const file of imported.get(path) ?? []) add(file.path, file.text);
  });

  const scoped = async (paths: string[], field: string, unscoped: boolean) => {
    const read = await readAll(io, paths);
    paths.forEach((path, i) => {
      const text = read[i];
      if (!text) return;
      const globs = frontMatterGlobs(text, field);
      const applies = globs === undefined ? unscoped : changedPaths.some((p) => globs.some((g) => guidelineGlobMatches(g, p)));
      if (applies) add(path, text);
    });
  };
  // A rule without `paths:` applies everywhere, as in Claude Code.
  if (hasRules) await scoped((await listFilesDeep(io, '.claude/rules')).filter((p) => p.endsWith('.md')), 'paths', true);
  const [copilot] = await readAll(io, ['.github/copilot-instructions.md']);
  add('.github/copilot-instructions.md', copilot);
  // A Copilot instructions file without `applyTo` applies only when attached by hand, so never here.
  await scoped((await listFilesDeep(io, '.github/instructions')).filter((p) => p.endsWith('.instructions.md')), 'applyTo', false);
  return out;
}

/** Guideline text for the prompt. One root CLAUDE.md reads as it always has; more files are each labelled. */
export function guidelineText(files: readonly GuidelineFile[]): string | null {
  if (!files.length) return null;
  if (files.length === 1 && files[0].path === CLAUDE_PATHS.md) return files[0].text;
  const defuse = (text: string) => text.replace(/<\/(guideline|project_)/gi, '&lt;/$1');
  return [
    'Repository guidelines, nearest directory first. A nearer file takes precedence over a farther one.',
    ...files.map((file) => `<guideline path="${file.path.replace(/"/g, '&quot;')}">\n${defuse(file.text.trim())}\n</guideline>`),
  ].join('\n\n');
}

export async function probeClaudeContext(
  io: ClaudeContextIO,
  opts: ProbeOptions = {},
): Promise<ProjectClaudeContext | null> {
  const unfiltered = opts.unfiltered ?? false;
  const entryFilter = unfiltered ? undefined : isReviewRelevantClaudeEntry;
  // First pass: one listing of `.claude/` itself, then the guideline files. Skips the subdir requests on repos that
  // have no Claude setup.
  const claudeRootEntries = await io.listDir(CLAUDE_PATHS.root, 'dir');
  const hasCommands = claudeRootEntries.some((p) => p.endsWith(`/${CLAUDE_PATHS.commands}`));
  const hasAgents = claudeRootEntries.some((p) => p.endsWith(`/${CLAUDE_PATHS.agents}`));
  const hasSkills = claudeRootEntries.some((p) => p.endsWith(`/${CLAUDE_PATHS.skills}`));
  const hasRules = claudeRootEntries.some((p) => p.endsWith('/rules'));
  const hasRoot = hasCommands || hasAgents || hasSkills;

  const [guidelines, commandPaths, agentPaths, skillDirs] = await Promise.all([
    collectGuidelines(io, opts.changedPaths ?? [], hasRules),
    hasCommands
      ? io.listDir(`${CLAUDE_PATHS.root}/${CLAUDE_PATHS.commands}`, 'file').then((paths) => paths.filter((p) => p.endsWith('.md')))
      : Promise.resolve<string[]>([]),
    hasAgents
      ? io.listDir(`${CLAUDE_PATHS.root}/${CLAUDE_PATHS.agents}`, 'file').then((paths) => paths.filter((p) => p.endsWith('.md')))
      : Promise.resolve<string[]>([]),
    hasSkills
      ? io.listDir(`${CLAUDE_PATHS.root}/${CLAUDE_PATHS.skills}`, 'dir')
      : Promise.resolve<string[]>([]),
  ]);

  const claudeMdRaw = guidelineText(guidelines);
  const hasAny = !!claudeMdRaw || hasRoot;
  if (!hasAny) return null;

  let projectInstructions: string | null = null;
  let projectInstructionsBytes: number | undefined;
  if (claudeMdRaw) {
    projectInstructionsBytes = guidelines.reduce((sum, file) => sum + Buffer.byteLength(file.text, 'utf-8'), 0);
    // Unfiltered mode keeps the full CLAUDE.md — the agent will use the
    // guidance directly, and forcing it to Read() a truncated version back
    // wastes a tool call.
    projectInstructions =
      !unfiltered && claudeMdRaw.length > CLAUDE_MD_MAX_CHARS
        ? claudeMdRaw.slice(0, CLAUDE_MD_MAX_CHARS) + `\n\n… [truncated, original ${projectInstructionsBytes} bytes]`
        : claudeMdRaw;
  }
  // A PR's own edits to its guidelines are named, so the explanation can mention them; their text is never used.
  const changedGuidelines =
    opts.side === 'base'
      ? [...new Set((opts.changedPaths ?? []).filter((p) => isGuidelinePath(p) || guidelines.some((file) => file.path === p)))].sort()
      : [];

  const [cmdResult, agentResult, skillResult] = await Promise.all([
    fetchSummarisedEntries(io, commandPaths, entryFilter),
    fetchSummarisedEntries(io, agentPaths, entryFilter),
    fetchSummarisedEntries(
      io,
      skillDirs.map((d) => `${d}/SKILL.md`),
      entryFilter,
    ),
  ]);

  const totalDropped = cmdResult.droppedCount + agentResult.droppedCount + skillResult.droppedCount;
  if (totalDropped > 0) {
    console.log(
      `[claude-context] Filtered out ${totalDropped} non-review entries (commands: ${cmdResult.droppedCount}, agents: ${agentResult.droppedCount}, skills: ${skillResult.droppedCount})`,
    );
  }

  const postFilterHasAny =
    !!projectInstructions ||
    cmdResult.included.length > 0 ||
    agentResult.included.length > 0 ||
    skillResult.included.length > 0;
  if (!postFilterHasAny) return null;

  return {
    projectInstructions,
    projectInstructionsBytes,
    ...(guidelines.length ? { guidelineSources: guidelines.map((file) => file.path) } : {}),
    ...(changedGuidelines.length ? { changedGuidelines } : {}),
    commands: cmdResult.included,
    agents: agentResult.included,
    skills: skillResult.included,
  };
}

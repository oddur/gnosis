import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as TreeSitter from 'web-tree-sitter';
import { buildPlannerContext, buildTopicContext } from '../lib/context-builder';
import { buildIndexedHunks, formatHunkIndexForPrompt, type IndexedHunk } from '../lib/diff-parse';
import { parseDiffLines } from '../lib/diff-lines';
import { prAffectedSymbols } from '../lib/explanation-context';
import { explanationPublicApi, outlineFiles, readExplanationOutlines } from '../lib/explanation-outlines';
import { createSyntaxEngine, syntaxLanguage } from '../lib/syntax-scope';
import type { ChangedFile, PrMetadata, TopicPlan } from '../lib/types';
import { DEFAULT_SET, loadShapeEvalSet } from './shape-eval-lib';

/**
 * npm run eval:context-size        Compares the size of the writers' context before and after #399 (whole definitions
 *                                  and affected symbols in place of source windows) over the shape eval's cases
 *                                  (tests/fixtures/shape-eval.json), and the planner's with #397's public API block.
 *                                  No model calls. Options: --set <file>, --json, --show <case id>.
 * npm run eval:context-size -- --commits 40   The same over this repository's last 40 commits, with their real files.
 *
 * The cases are diffs only, so each file's two sides are rebuilt from its hunks: lines the diff shows sit at their line
 * numbers, and every other line is blank. "Before" then sends those rebuilt files (whole when small, as main does), and
 * "after" the definitions around each change. A real PR's files have code between the hunks, so its "before" is larger
 * and the saving there is larger too. Each file of a case is one writer's section, as a planner often groups them.
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
const engine = createSyntaxEngine(TreeSitter, {
  runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
  grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
  tags: (name) => fs.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
});

/** Each file's two sides, from the lines its hunks show; other lines are blank. */
function rebuild(hunks: readonly IndexedHunk[]) {
  const before: Record<string, string> = {},
    after: Record<string, string> = {};
  const sides = new Map<string, { before: string[]; after: string[]; status: string }>();
  for (const hunk of hunks) {
    const side = sides.get(hunk.filePath) ?? { before: [], after: [], status: hunk.fileStatus };
    sides.set(hunk.filePath, side);
    for (const line of parseDiffLines(hunk.hunkHeader, hunk.content)) {
      if (line.baseLineNumber != null) side.before[line.baseLineNumber - 1] = line.text;
      if (line.headLineNumber != null) side.after[line.headLineNumber - 1] = line.text;
    }
  }
  for (const [file, side] of sides) {
    if (side.status !== 'added') before[file] = Array.from(side.before as (string | undefined)[], (line) => line ?? '').join('\n') + '\n';
    if (side.status !== 'deleted') after[file] = Array.from(side.after as (string | undefined)[], (line) => line ?? '').join('\n') + '\n';
  }
  return { before, after };
}

const topic = (title: string, hunkIds: string[]): TopicPlan =>
  ({ title, slideType: 'core', importance: 'high', narrativeBrief: '', hunkIds, dependsOn: [], order: 1 }) as unknown as TopicPlan;

interface Case {
  name: string;
  title: string;
  description: string;
  diff: string;
  /** The files' real sides; rebuilt from the diff when absent. */
  files?: { before: Record<string, string>; after: Record<string, string> };
}

/** The shape eval's cases, or the last `count` commits of this repository with their files. */
async function loadCases(): Promise<Case[]> {
  const commits = option('--commits');
  if (!commits) {
    const cases: Case[] = [];
    for (const item of loadShapeEvalSet(option('--set') ?? DEFAULT_SET))
      if (item.diffPath)
        cases.push({
          name: item.id ?? item.diffPath,
          title: item.title ?? '',
          description: item.description ?? '',
          diff: (await fs.readFile(item.diffPath, 'utf8')).replace(/\r\n/g, '\n'),
        });
    return cases;
  }
  const run = (...command: string[]) => execFileSync('git', command, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const show = (spec: string) => {
    try {
      return run('show', spec);
    } catch {
      return undefined;
    }
  };
  const cases: Case[] = [];
  for (const sha of run('log', '--no-merges', `-n${Number(commits)}`, '--format=%H').trim().split('\n')) {
    // Code files only, as an explanation reads them; lockfiles and fixtures would dwarf the rest.
    const paths = run('diff', '--name-only', `${sha}^`, sha)
      .trim()
      .split('\n')
      .filter((file) => syntaxLanguage(file) && !/fixtures|lock/.test(file));
    if (!paths.length) continue;
    const diff = run('diff', `${sha}^`, sha, '--', ...paths);
    const before: Record<string, string> = {},
      after: Record<string, string> = {};
    for (const file of paths) {
      const old = show(`${sha}^:${file}`),
        now = show(`${sha}:${file}`);
      if (old !== undefined) before[file] = old;
      if (now !== undefined) after[file] = now;
    }
    cases.push({ name: sha.slice(0, 8), title: run('log', '-1', '--format=%s', sha).trim(), description: '', diff, files: { before, after } });
  }
  return cases;
}

async function main() {
  const cases = await loadCases();
  const rows: { name: string; before: number; after: number; plannerBefore: number; plannerAfter: number; files: number; parsed: number }[] = [];
  for (const item of cases) {
    const diff = item.diff;
    const { before, after } = item.files ?? rebuild(buildIndexedHunks(diff, {}, {}));
    const hunks = buildIndexedHunks(diff, before, after);
    const outlines = await readExplanationOutlines(outlineFiles(hunks), before, after, async (file, text) => {
      const language = syntaxLanguage(file);
      if (!language) return undefined;
      try {
        return (await engine.definitions(language, text)).definitions;
      } catch {
        return undefined;
      }
    });
    const symbols = prAffectedSymbols(hunks, outlines);
    const publicApi = explanationPublicApi(hunks, outlines);
    const map = new Map(hunks.map((hunk) => [hunk.id, hunk]));
    const files = outlineFiles(hunks).map(({ path: file }) => file);
    const topics = files.map((file) => topic(file, hunks.filter((hunk) => hunk.filePath === file).map((hunk) => hunk.id)));
    let old = 0,
      now = 0;
    for (const section of topics) {
      const build = (withOutlines: boolean) =>
        buildTopicContext(section, map, before, after, {}, item.title, item.description, '', topics, null, [], new Map(), undefined, undefined,
          withOutlines ? publicApi : [], withOutlines ? outlines : undefined, withOutlines ? symbols : []);
      const was = build(false),
        is = build(true);
      old += was.length;
      now += is.length;
      if (option('--show') === item.name) console.log(`=== ${section.title}: before ===\n${was}\n=== after ===\n${is}\n`);
    }
    const changed = new Map<string, ChangedFile>();
    for (const hunk of hunks) {
      const file = changed.get(hunk.filePath) ?? { filename: hunk.filePath, status: 'modified', additions: 0, deletions: 0 };
      file.additions += hunk.additions;
      file.deletions += hunk.deletions;
      changed.set(hunk.filePath, file);
    }
    const prData = { title: item.title, description: item.description, author: 'eval', baseBranch: 'main' } as PrMetadata;
    const index = formatHunkIndexForPrompt(hunks);
    const plannerBefore = buildPlannerContext(prData, [...changed.values()], index, '', null, hunks).length;
    const plannerAfter = buildPlannerContext(prData, [...changed.values()], index, '', null, hunks, [], publicApi).length;
    rows.push({ name: item.name, before: old, after: now, plannerBefore, plannerAfter, files: files.length, parsed: outlines.size });
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  const tokens = (chars: number) => Math.ceil(chars / 4);
  const pad = (text: string | number, width: number) => String(text).padStart(width);
  console.log(`${'case'.padEnd(42)}${pad('files', 6)}${pad('parsed', 7)}${pad('writers before', 16)}${pad('after', 9)}${pad('change', 8)}${pad('planner +', 11)}`);
  let before = 0,
    after = 0,
    plannerBefore = 0,
    plannerAfter = 0;
  for (const row of rows) {
    before += row.before;
    after += row.after;
    plannerBefore += row.plannerBefore;
    plannerAfter += row.plannerAfter;
    const change = row.before ? `${Math.round(((row.after - row.before) / row.before) * 100)}%` : '-';
    console.log(`${row.name.padEnd(42)}${pad(row.files, 6)}${pad(row.parsed, 7)}${pad(row.before, 16)}${pad(row.after, 9)}${pad(change, 8)}${pad(row.plannerAfter - row.plannerBefore, 11)}`);
  }
  console.log(
    `\nWriters, all ${rows.length} cases: ${before.toLocaleString()} → ${after.toLocaleString()} characters (~${tokens(before).toLocaleString()} → ~${tokens(after).toLocaleString()} tokens, ${Math.round(((after - before) / before) * 100)}%).`
  );
  console.log(
    `Planner: ${plannerBefore.toLocaleString()} → ${plannerAfter.toLocaleString()} characters (+${(plannerAfter - plannerBefore).toLocaleString()} for <public_api_changes>).`
  );
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

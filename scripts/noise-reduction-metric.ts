/**
 * Lines to read (lib/reading-load.ts) on a pinned set of public PRs, so a change to noise reduction can show what it
 * wins. Not part of CI. It reads public GitHub data only: each PR's file list and patches through `gh api`, and each
 * modified file's new side from raw.githubusercontent.com. It makes no model calls. Reads are cached on disk, so a run
 * after the first reads nothing again.
 *
 *   npx tsx scripts/noise-reduction-metric.ts            the table, in Markdown
 *   npx tsx scripts/noise-reduction-metric.ts --json     the numbers, as JSON
 *
 * Options: `--cache <dir>` (default ~/.cache/gnosis-noise-metric), `--pr owner/repo#n` to measure one PR instead,
 * `--verbose` to list each moved block and rename site on stderr.
 *
 * What it counts, per PR: changed lines, and the lines to read with every switch off, with the defaults, and with every
 * switch on. The classifier and the safety rules are the app's own (lib/semantic-noise.ts, lib/noise-safety.ts).
 * Moved code is read as the app reads it: each file of a language family fingerprinted (lib/moved-symbols.ts), the
 * family matched only when every file of it was read, then the block pass (lib/moved-blocks.ts) and rename sites
 * (lib/rename-sites.ts). "Symbols only" leaves the block pass and the rename sites out, as the app was before them.
 * Imports are read as the syntax worker reads them (lib/explanation-noise.ts, withImportBlocks): both sides' import nodes,
 * then added names from a module the file already imports, and imports that only changed order (lib/import-reorder.ts).
 * Lockfiles are read as Changes reads them (lib/dependency-summary.ts): a lockfile that parses folds under its summary,
 * and a block that holds a security change stays. "Before dependency bumps and sorted imports" leaves both out, and sets
 * lockfiles aside without the summary's checks, as the app was before them.
 *
 * The zero-miss check: every line a block move dims must read the same as the line it is paired with at the other
 * end, indentation relative to the block aside, and every folded rename site must differ, token by token, only by the
 * renamed names. A folded lockfile block must hold no line a security chip points to, add no package `name` (an
 * alias), add no source from a registry its removed lines or the ecosystem's default did not use, remove no Cargo
 * `source` without adding one, and hold no go.mod `=>`. A folded reorder
 * must leave the file's import statements the same as a multiset. A miss is printed, and the run exits 1.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { engineForBench } from './noise-audit-core';
import { syntaxLanguage } from '../lib/syntax-scope';
import { keptOpen, patchHunks, SENSITIVE_REASON, type NoiseBlock } from '../lib/semantic-noise';
import { sensitiveChange, setAsideOf } from '../lib/noise-safety';
import { dependencyBlocks, dependencyFormat, dependencySummary, setAsideWithDependencies } from '../lib/dependency-summary';
import { importCandidates, withImportBlocks } from '../lib/explanation-noise';
import { normalImport } from '../lib/import-reorder';
import { pathFileKinds } from '../lib/file-kinds';
import { readingLoad, type ReadingFile } from '../lib/reading-load';
import { DEFAULT_SWITCHES, NOISE_SWITCHES, NO_SWITCHES, type NoiseSwitches } from '../lib/noise-switches';
import { languageFamily, matchMoves, moveEdits, type MoveFile } from '../lib/moved-symbols';
import { movesFilePlan } from '../lib/moved-symbols-plan';
import { matchBlocks, type BlockMove } from '../lib/moved-blocks';
import { declarationRenames, patchBlocks, provenRenames, renameSites, withRenameSites, type Rename } from '../lib/rename-sites';
import { wholeFileText } from '../lib/syntax-contents';
import type { PrChangeFile } from '../lib/pr-changes';

/** The pinned set: formatter runs, a dependency update, a refactor and feature PRs, in four languages. */
export const PINNED_PRS = [
  'jborgese/metro-atl-transit-tracker#37',
  'Gisat/app-esaWorldCerealProcesses#260',
  'pyiron/structuretoolkit#594',
  'joshvera/spock#135',
  'yamstudio/budget#133',
  'astrapi69/adaptive-learner#4132',
  'oddur/gnosis#849',
  'oddur/gnosis#846',
  // Refactors: moved tests, a split component, a store moved into a worker.
  'oddur/gnosis#678',
  'oddur/gnosis#489',
  'oddur/gnosis#161',
  // Dependency bumps: a renderer upgrade, the TypeScript 7 move, a dependency update.
  'oddur/gnosis#470',
  'oddur/gnosis#743',
  'oddur/gnosis#751',
];

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const cacheDir = option('cache') ?? path.join(os.homedir(), '.cache', 'gnosis-noise-metric');
fs.mkdirSync(cacheDir, { recursive: true });

function cached<T>(key: string, read: () => T): T {
  const file = path.join(cacheDir, `${key.replace(/[^a-zA-Z0-9._-]+/g, '_')}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  const value = read();
  fs.writeFileSync(file, JSON.stringify(value));
  return value;
}
const gh = (endpoint: string, paginate = false) =>
  JSON.parse(execFileSync('gh', ['api', ...(paginate ? ['--paginate', '--slurp'] : []), endpoint], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })) as unknown;

interface PrFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

function raw(repo: string, sha: string, file: string): string | undefined {
  return cached(`raw:${repo}:${sha}:${file}`, () => {
    try {
      return execFileSync('curl', ['-sfL', '--max-time', '30', `https://raw.githubusercontent.com/${repo}/${sha}/${file.split('/').map(encodeURIComponent).join('/')}`], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch {
      return null;
    }
  }) ?? undefined;
}

/** A lockfile line that names where a package comes from, in npm, Yarn, Cargo and uv. */
const SOURCE_LINE = /"resolved": "([^"]+)"|^\s+resolved "([^"]+)"|resolution: "([^"]+)"|^source = "([^"]+)"|registry = "([^"]+)"|url = "([^"]+)"/;
const DEFAULT_SOURCES = ['https://registry.npmjs.org', 'https://registry.yarnpkg.com', 'registry+https://github.com/rust-lang/crates.io-index', 'sparse+https://index.crates.io', 'https://pypi.org/simple', 'https://files.pythonhosted.org'];
/** A source's registry: a tarball's base without the package path, a Yarn 2+ resolution's `npm:`, a file URL's origin. */
function sourceBase(text: string): string {
  if (/@npm:/.test(text)) return 'npm:';
  const clean = text.split(/[#?]/)[0];
  const at = clean.indexOf('/-/');
  if (at >= 0) {
    const parts = clean.slice(0, at).split('/');
    parts.pop();
    if (parts.at(-1)?.startsWith('@')) parts.pop();
    return parts.join('/');
  }
  if (/\.(?:whl|tar\.gz|zip)$/.test(clean)) return /^https?:\/\/[^/]+/.exec(clean)?.[0] ?? clean;
  return clean.replace(/\/+$/, '');
}
/** A hunk's change blocks with their old and new lines, as patchBlocks reads them. */
function changeBlocksOf(hunk: { oldStart: number; newStart: number; rows: { type: ' ' | '+' | '-'; text: string }[] }) {
  const out: { oldStart: number; newStart: number; old: string[]; now: string[] }[] = [];
  let oldLine = hunk.oldStart,
    newLine = hunk.newStart;
  let current: (typeof out)[number] | undefined;
  for (const row of hunk.rows) {
    if (row.type === ' ') {
      current = undefined;
      oldLine++;
      newLine++;
      continue;
    }
    if (!current) out.push((current = { oldStart: oldLine, newStart: newLine, old: [], now: [] }));
    if (row.type === '-') {
      current.old.push(row.text);
      oldLine++;
    } else {
      current.now.push(row.text);
      newLine++;
    }
  }
  return out;
}

const ALL_ON: NoiseSwitches = Object.fromEntries(NOISE_SWITCHES.map((info) => [info.id, true])) as unknown as NoiseSwitches;

/** The kept lines of a move on each side, as `a12` and `b7`, by file. */
function keptLines(into: Map<string, Set<string>>, move: Parameters<typeof moveEdits>[0] & { from: { file: string }; to: { file: string } }) {
  const edits = moveEdits(move);
  if (!edits) return;
  const add = (file: string, prefix: string, lines: readonly number[]) => {
    const set = into.get(file) ?? new Set<string>();
    for (const line of lines) set.add(`${prefix}${line}`);
    into.set(file, set);
  };
  add(move.to.file, 'a', edits.kept.after);
  add(move.from.file, 'b', edits.kept.before);
}

/** Zero-miss: a kept line pair of a block move must read the same, indentation relative to its block aside. */
function blockMisses(block: BlockMove, before: Map<string, string[]>, after: Map<string, string[]>): string[] {
  const edits = moveEdits(block);
  if (!edits) return [];
  const old = before.get(block.from.file) ?? [],
    now = after.get(block.to.file) ?? [];
  const misses: string[] = [];
  const indent = (line: string) => line.length - line.trimStart().length;
  const baseOld = indent(old[edits.kept.before[0] - 1] ?? ''),
    baseNew = indent(now[edits.kept.after[0] - 1] ?? '');
  edits.kept.before.forEach((line, i) => {
    const a = old[line - 1],
      b = now[edits.kept.after[i] - 1];
    if (a === undefined || b === undefined || a.trim() !== b.trim() || indent(a) - baseOld !== indent(b) - baseNew)
      misses.push(`${block.from.path}:${line} -> ${block.to.path}:${edits.kept.after[i]}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  });
  return misses;
}

/** Zero-miss: a folded rename site's lines differ token by token only where a renamed name was. */
function renameMisses(path: string, patch: string | undefined, site: { oldStart: number; newStart: number }, renames: readonly Rename[]): string[] {
  const block = patchBlocks(patch).find((b) => b.oldStart === site.oldStart && b.newStart === site.newStart);
  if (!block) return [`${path}: no block at ${site.oldStart},${site.newStart}`];
  const pairs = new Map(renames.map((r) => [r.from, r.to]));
  const tokens = (line: string) => line.match(/[A-Za-z0-9_$\u0080-\uFFFF]+|\S|\s+/g) ?? [];
  const misses: string[] = [];
  block.old.forEach((line, i) => {
    const a = tokens(line),
      b = tokens(block.now[i] ?? '');
    const ok = a.length === b.length && a.every((token, k) => token === b[k] || pairs.get(token) === b[k]);
    if (!ok) misses.push(`${path}:${block.newStart + i}: ${JSON.stringify(line)} vs ${JSON.stringify(block.now[i])}`);
  });
  return misses;
}

async function measure(spec: string) {
  const match = /^([^/]+\/[^#]+)#(\d+)$/.exec(spec);
  if (!match) throw Error(`Not owner/repo#n: ${spec}`);
  const [, repo, number] = match;
  const pr = cached(`pr:${repo}:${number}`, () => gh(`repos/${repo}/pulls/${number}`)) as { head: { sha: string; repo: { full_name: string } | null }; title: string };
  const pages = cached(`files:${repo}:${number}`, () => gh(`repos/${repo}/pulls/${number}/files?per_page=100`, true)) as PrFile[][];
  const files = pages.flat();
  const headRepo = pr.head.repo?.full_name ?? repo;
  const reading: ReadingFile[] = [];
  /** Each file as the app was before dependency bumps and sorted imports. */
  const prior: ReadingFile[] = [];
  const misses: string[] = [];
  let reorders = 0,
    lockfiles = 0,
    lockRisks = 0;
  const blocksByFile = new Map<string, NoiseBlock[]>();
  const moveFiles = new Map<string, MoveFile[]>();
  const unread = new Set<string>();
  const before = new Map<string, string[]>(),
    after = new Map<string, string[]>();
  const lines = (text: string) => {
    const all = text.split('\n');
    if (all.at(-1) === '') all.pop();
    return all;
  };
  for (const file of files) {
    const language = syntaxLanguage(file.filename);
    let blocks: NoiseBlock[] | undefined;
    let priorBlocks: NoiseBlock[] | undefined;
    let text: string | undefined;
    const hunks = patchHunks(file.patch);
    if ((file.status === 'modified' || file.status === 'renamed') && language && hunks) {
      text = raw(headRepo, pr.head.sha, file.filename);
      if (text !== undefined) {
        try {
          const result = await engineForBench.noise(language, text, hunks, false, importCandidates(file.filename, hunks) ? 'both' : false);
          priorBlocks = result.blocks;
          blocks = await withImportBlocks(engineForBench, language, { path: file.filename, patch: hunks }, result, text);
          // Zero-miss: a folded reorder leaves the same statements, as a multiset, on both sides.
          const folded = blocks.filter((block) => block.kind === 'import-order');
          if (folded.length) {
            reorders += folded.length;
            const statements = (nodes: { text: string }[] | undefined) => (nodes ?? []).map((node) => normalImport(node.text)).sort().join('\n');
            const old = result.imports?.before,
              now = result.imports?.after;
            if (!old || statements(old) !== statements(now)) misses.push(`${file.filename}: a reorder folded, but the imports differ`);
          }
        } catch {
          blocks = undefined;
        }
        const sensitive = sensitiveChange(file.filename, hunks.flatMap((hunk) => hunk.rows.filter((row) => row.type !== ' ').map((row) => row.text)));
        if (blocks && sensitive) blocks = keptOpen(blocks, SENSITIVE_REASON);
        if (priorBlocks && sensitive) priorBlocks = keptOpen(priorBlocks, SENSITIVE_REASON);
      }
    }
    if (blocks) blocksByFile.set(file.filename, blocks);
    // Moved code, as the app plans and reads it (lib/moved-symbols-plan.ts).
    const change: PrChangeFile = {
      path: file.filename,
      status: file.status === 'added' ? 'added' : file.status === 'removed' ? 'deleted' : 'modified',
      additions: file.additions,
      deletions: file.deletions,
      changeId: file.filename,
      patch: file.patch,
    };
    const plan = movesFilePlan({}, change, () => true);
    if (plan) {
      const family = languageFamily(plan.language);
      const input =
        change.status === 'added'
          ? (() => {
              const t = wholeFileText(file.patch ?? '', 'after');
              return t === undefined ? undefined : { mode: 'added' as const, text: t };
            })()
          : change.status === 'deleted'
            ? (() => {
                const t = wholeFileText(file.patch ?? '', 'before');
                return t === undefined ? undefined : { mode: 'deleted' as const, text: t };
              })()
            : text !== undefined && hunks
              ? { mode: 'modified' as const, text, hunks }
              : undefined;
      let ok = plan.readable && !!input;
      if (input) {
        try {
          const result = await engineForBench.symbols(plan.language, input);
          if (result.prints.capped) ok = false;
          else moveFiles.set(family, [...(moveFiles.get(family) ?? []), { file: file.filename, url: spec, headSha: pr.head.sha, path: file.filename, family, prints: result.prints }]);
          // Both sides' text, for the zero-miss check.
          if (input.mode === 'added') after.set(file.filename, lines(input.text));
          else if (input.mode === 'deleted') before.set(file.filename, lines(input.text));
          else {
            after.set(file.filename, lines(input.text));
            const runs = result.prints.changes?.runs ?? [];
            // The old side, rebuilt from the new one and the change blocks.
            const now = lines(input.text);
            const old: string[] = [];
            let next = 1;
            for (const run of runs) {
              for (; next < run.newStart; next++) old.push(now[next - 1]);
              old.push(...run.oldLines);
              next = run.newStart + run.newLines.length;
            }
            for (; next <= now.length; next++) old.push(now[next - 1]);
            before.set(file.filename, old);
          }
        } catch {
          ok = false;
        }
      }
      if (!ok) unread.add(family);
    }
    // Path signals only: the app also needs a header or minified signal on the base side, which the script does not read.
    const generated = pathFileKinds(file.filename).generated;
    const old = setAsideOf(file.filename, generated, file.patch);
    prior.push({ key: file.filename, path: file.filename, additions: file.additions, deletions: file.deletions, blocks: priorBlocks, setAside: old.reason, keptOpen: old.keptOpen });
    // A modified lockfile, as Changes reads it: its summary, the blocks that fold under it, and the ones it keeps.
    const summary = file.status === 'modified' && dependencyFormat(file.filename) ? dependencySummary(file.filename, file.patch) : undefined;
    const lockBlocks = summary && hunks ? dependencyBlocks(file.filename, file.patch, summary) : undefined;
    if (summary) {
      lockfiles++;
      lockRisks += summary.risks.length;
      if (args.includes('--verbose')) console.error(`${spec} lockfile ${file.filename}: ${summary.line}${summary.risks.length ? ` · ${summary.risks.map((r) => r.label).join(' · ')}` : ''}${lockBlocks ? '' : ' (no fold)'}`);
    }
    // Zero-miss: no folded lockfile block holds a line a chip points to.
    if (summary && lockBlocks)
      for (const block of lockBlocks) {
        if (block.kind !== 'dependency') continue;
        for (const risk of summary.risks) {
          const start = risk.side === 'after' ? block.newStart : block.oldStart,
            count = risk.side === 'after' ? block.newCount : block.oldCount;
          if (risk.line >= start && risk.line < start + count) misses.push(`${file.filename}:${risk.line}: "${risk.label}" folded`);
        }
      }
    // Zero-miss, read again from the raw lines: a folded block adds no package `name` (an alias), and every source it
    // adds comes from a registry its removed lines or the ecosystem's default already used.
    if (lockBlocks && hunks)
      for (const block of lockBlocks) {
        if (block.kind !== 'dependency') continue;
        const rows = hunks.flatMap((hunk) => changeBlocksOf(hunk)).find((b) => b.oldStart === block.oldStart && b.newStart === block.newStart);
        if (!rows) {
          misses.push(`${file.filename}:${block.newStart}: a folded block the check cannot find`);
          continue;
        }
        const bases = (lines: string[]) => lines.flatMap((line) => (SOURCE_LINE.exec(line) ? [sourceBase(SOURCE_LINE.exec(line)?.slice(1).find(Boolean) ?? '')] : []));
        const old = new Set([...bases(rows.old), ...DEFAULT_SOURCES]);
        // A removed Cargo `source` with none added (a path crate), or a go.mod replacement.
        if (rows.old.some((line) => /^source = "/.test(line)) && !rows.now.some((line) => /^source = "/.test(line)))
          misses.push(`${file.filename}:${block.newStart}: a folded block removes a source`);
        if ([...rows.old, ...rows.now].some((line) => line.includes('=>'))) misses.push(`${file.filename}:${block.newStart}: a folded block holds a replacement`);
        for (const line of rows.now) {
          if (/^\s{6,}"name":/.test(line)) misses.push(`${file.filename}:${block.newStart}: a folded block adds a name: ${line.trim()}`);
          for (const base of bases([line])) if (!old.has(base)) misses.push(`${file.filename}:${block.newStart}: a folded block adds a source: ${base}`);
        }
      }
    const aside = setAsideWithDependencies(file.filename, generated, file.patch, summary);
    reading.push({
      key: file.filename,
      path: file.filename,
      additions: file.additions,
      deletions: file.deletions,
      blocks: lockBlocks ?? blocks,
      setAside: aside.reason,
      keptOpen: aside.keptOpen,
      ...(lockBlocks && summary ? { dependencyLine: summary.line } : {}),
    });
  }
  // Each family matched once every file of it was read: symbols, then blocks, then rename sites.
  const symbolKept = new Map<string, Set<string>>(),
    allKept = new Map<string, Set<string>>();
  let blockCount = 0,
    siteCount = 0;
  const renamesByFamily = new Map<string, Rename[]>();
  for (const [family, list] of moveFiles) {
    if (unread.has(family)) continue;
    const symbols = matchMoves(list);
    const blocks = matchBlocks(list, symbols.moves);
    blockCount += blocks.blocks.length;
    for (const move of symbols.moves) {
      keptLines(symbolKept, move);
      keptLines(allKept, move);
    }
    for (const block of blocks.blocks) {
      if (args.includes('--verbose'))
        console.error(`${spec} block ${block.block}${block.exact ? '' : ' edited'}: ${block.from.path}:${block.from.start}-${block.from.end} -> ${block.to.path}:${block.to.start}-${block.to.end}${block.scopes ? ` (${block.scopes.from} -> ${block.scopes.to})` : ''}`);
      keptLines(allKept, block);
      misses.push(...blockMisses(block, before, after));
    }
    const patches = files.filter((f) => {
      const language = syntaxLanguage(f.filename);
      return language && languageFamily(language) === family;
    });
    renamesByFamily.set(
      family,
      provenRenames(
        symbols.moves.flatMap((move) => (move.renamed ? [{ from: move.from.name, to: move.to.name, files: [move.from.diffPath, move.to.diffPath] }] : [])),
        declarationRenames(patches.map((f) => ({ path: f.filename, patch: f.patch })))
      )
    );
  }
  const withMoves = (kept: Map<string, Set<string>>, renames: boolean, list = reading): ReadingFile[] =>
    list.map((file) => {
      const language = syntaxLanguage(file.path);
      const family = language ? languageFamily(language) : undefined;
      const known = renames && family ? (renamesByFamily.get(family) ?? []) : [];
      const patch = files.find((f) => f.filename === file.path)?.patch;
      const sites = known.length && file.blocks ? renameSites(file.path, patch, known) : [];
      return { ...file, blocks: file.blocks && withRenameSites(file.blocks, sites), moved: kept.get(file.path) };
    });
  const symbolsOnly = withMoves(symbolKept, false, prior);
  const everything = withMoves(allKept, true);
  for (const file of everything)
    for (const block of file.blocks ?? []) {
      if (block.kind !== 'rename') continue;
      siteCount++;
      if (args.includes('--verbose')) console.error(`${spec} rename site: ${file.path}:${block.newStart} ${JSON.stringify(block.renames)}`);
      const language = syntaxLanguage(file.path);
      misses.push(...renameMisses(file.path, files.find((f) => f.filename === file.path)?.patch, block, (language && renamesByFamily.get(languageFamily(language))) || []));
    }
  const priorMoves = withMoves(allKept, true, prior);
  const off = readingLoad(reading, NO_SWITCHES);
  const before0 = readingLoad(symbolsOnly, DEFAULT_SWITCHES);
  const defaults = readingLoad(everything, DEFAULT_SWITCHES);
  const priorDefaults = readingLoad(priorMoves, DEFAULT_SWITCHES);
  const all = readingLoad(everything, ALL_ON);
  return {
    pr: spec,
    title: pr.title,
    files: files.length,
    compared: all.compared,
    changed: off.changed,
    off: off.toRead,
    symbols: before0.toRead,
    prior: priorDefaults.toRead,
    defaults: defaults.toRead,
    reorders,
    lockfiles,
    lockRisks,
    blocks: blockCount,
    sites: siteCount,
    misses,
    all: all.toRead,
    hidden: all.hidden,
    kept: all.kept.length,
  };
}

const percent = (part: number, whole: number) => (whole ? `${Math.round((100 * (whole - part)) / whole)}%` : '0%');

async function main() {
  const one = option('pr');
  const results: Awaited<ReturnType<typeof measure>>[] = [];
  for (const spec of one ? [one] : PINNED_PRS) results.push(await measure(spec));
  if (args.includes('--json')) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  console.log(
    '| PR | Files (checked) | Changed lines | To read, all off | To read, defaults, symbol moves only | To read, defaults, before dependency bumps and sorted imports | To read, defaults | Moved blocks | Rename sites | Sorted-import blocks | Lockfiles (security chips) | To read, all on | Cut, all on | Misses |'
  );
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  const n = (value: number) => value.toLocaleString('en-US');
  for (const r of results)
    console.log(
      `| ${r.pr} | ${r.files} (${r.compared}) | ${n(r.changed)} | ${n(r.off)} | ${n(r.symbols)} (${percent(r.symbols, r.changed)}) | ${n(r.prior)} (${percent(r.prior, r.changed)}) | ${n(r.defaults)} (${percent(r.defaults, r.changed)}) | ${r.blocks} | ${r.sites} | ${r.reorders} | ${r.lockfiles} (${r.lockRisks}) | ${n(r.all)} | ${percent(r.all, r.changed)} | ${r.misses.length} |`
    );
  const sum = (key: 'changed' | 'off' | 'symbols' | 'prior' | 'defaults' | 'all' | 'blocks' | 'sites' | 'reorders' | 'lockfiles' | 'lockRisks') =>
    results.reduce((total, r) => total + r[key], 0);
  console.log(
    `| **All** | | ${n(sum('changed'))} | ${n(sum('off'))} | ${n(sum('symbols'))} (${percent(sum('symbols'), sum('changed'))}) | ${n(sum('prior'))} (${percent(sum('prior'), sum('changed'))}) | ${n(sum('defaults'))} (${percent(sum('defaults'), sum('changed'))}) | ${sum('blocks')} | ${sum('sites')} | ${sum('reorders')} | ${sum('lockfiles')} (${sum('lockRisks')}) | ${n(sum('all'))} | ${percent(sum('all'), sum('changed'))} | ${results.reduce((t, r) => t + r.misses.length, 0)} |`
  );
  const misses = results.flatMap((r) => r.misses.map((miss) => `${r.pr} ${miss}`));
  if (misses.length) {
    console.error(`Zero-miss check failed:\n${misses.join('\n')}`);
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

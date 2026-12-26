/**
 * Lines to read (lib/reading-load.ts) on a pinned set of public PRs, so a change to noise reduction can show what it
 * wins. Not part of CI. It reads public GitHub data only: each PR's file list and patches through `gh api`, and each
 * modified file's new side from raw.githubusercontent.com. It makes no model calls. Reads are cached on disk, so a run
 * after the first reads nothing again.
 *
 *   npx tsx scripts/noise-reduction-metric.ts            the table, in Markdown
 *   npx tsx scripts/noise-reduction-metric.ts --json     the numbers, as JSON
 *
 * Options: `--cache <dir>` (default ~/.cache/gnosis-noise-metric), `--pr owner/repo#n` to measure one PR instead.
 *
 * What it counts, per PR: changed lines, and the lines to read with every switch off, with the defaults, and with every
 * switch on. The classifier and the safety rules are the app's own (lib/semantic-noise.ts, lib/noise-safety.ts).
 * It does not count moved code (the matcher needs every file of a family; the app counts it) or added imports (they
 * need the old side's import nodes): its "every switch on" is a lower bound on what the app hides.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { engineForBench } from './noise-audit-core';
import { syntaxLanguage } from '../lib/syntax-scope';
import { keptOpen, patchHunks, SENSITIVE_REASON, type NoiseBlock } from '../lib/semantic-noise';
import { sensitiveChange, setAsideOf } from '../lib/noise-safety';
import { generatedHeader, minifiedText, pathFileKinds } from '../lib/file-kinds';
import { readingLoad, type ReadingFile } from '../lib/reading-load';
import { DEFAULT_SWITCHES, NOISE_SWITCHES, NO_SWITCHES, type NoiseSwitches } from '../lib/noise-switches';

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

const ALL_ON: NoiseSwitches = Object.fromEntries(NOISE_SWITCHES.map((info) => [info.id, true])) as unknown as NoiseSwitches;

async function measure(spec: string) {
  const match = /^([^/]+\/[^#]+)#(\d+)$/.exec(spec);
  if (!match) throw Error(`Not owner/repo#n: ${spec}`);
  const [, repo, number] = match;
  const pr = cached(`pr:${repo}:${number}`, () => gh(`repos/${repo}/pulls/${number}`)) as { head: { sha: string; repo: { full_name: string } | null }; title: string };
  const pages = cached(`files:${repo}:${number}`, () => gh(`repos/${repo}/pulls/${number}/files?per_page=100`, true)) as PrFile[][];
  const files = pages.flat();
  const headRepo = pr.head.repo?.full_name ?? repo;
  const reading: ReadingFile[] = [];
  for (const file of files) {
    const language = syntaxLanguage(file.filename);
    let blocks: NoiseBlock[] | undefined;
    let text: string | undefined;
    const hunks = patchHunks(file.patch);
    if (file.status === 'modified' && language && hunks) {
      text = raw(headRepo, pr.head.sha, file.filename);
      if (text !== undefined) {
        try {
          blocks = (await engineForBench.noise(language, text, hunks)).blocks;
        } catch {
          blocks = undefined;
        }
        const sensitive = sensitiveChange(file.filename, hunks.flatMap((hunk) => hunk.rows.filter((row) => row.type !== ' ').map((row) => row.text)));
        if (blocks && sensitive) blocks = keptOpen(blocks, SENSITIVE_REASON);
      }
    }
    const kinds = pathFileKinds(file.filename);
    const generated =
      !kinds.generated.value && text !== undefined && (generatedHeader(text) || minifiedText(text))
        ? { value: true, reason: minifiedText(text) ? 'Minified file' : 'Generated-code header' }
        : kinds.generated;
    const aside = setAsideOf(file.filename, generated, file.patch);
    reading.push({ key: file.filename, path: file.filename, additions: file.additions, deletions: file.deletions, blocks, setAside: aside.reason, keptOpen: aside.keptOpen });
  }
  const off = readingLoad(reading, NO_SWITCHES);
  const defaults = readingLoad(reading, DEFAULT_SWITCHES);
  const all = readingLoad(reading, ALL_ON);
  return {
    pr: spec,
    title: pr.title,
    files: files.length,
    compared: all.compared,
    changed: off.changed,
    off: off.toRead,
    defaults: defaults.toRead,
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
  console.log('| PR | Files (checked) | Changed lines | To read, all off | To read, defaults | To read, all on | Cut, all on |');
  console.log('|---|---|---|---|---|---|---|');
  for (const r of results)
    console.log(`| ${r.pr} | ${r.files} (${r.compared}) | ${r.changed.toLocaleString('en-US')} | ${r.off.toLocaleString('en-US')} | ${r.defaults.toLocaleString('en-US')} (${percent(r.defaults, r.changed)}) | ${r.all.toLocaleString('en-US')} | ${percent(r.all, r.changed)} |`);
  const sum = (key: 'changed' | 'off' | 'defaults' | 'all') => results.reduce((total, r) => total + r[key], 0);
  console.log(`| **All** | | ${sum('changed').toLocaleString('en-US')} | ${sum('off').toLocaleString('en-US')} | ${sum('defaults').toLocaleString('en-US')} (${percent(sum('defaults'), sum('changed'))}) | ${sum('all').toLocaleString('en-US')} | ${percent(sum('all'), sum('changed'))} |`);
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Octokit } from '@octokit/rest';
import * as TreeSitter from 'web-tree-sitter';
import { createSyntaxEngine, syntaxLanguage } from '../lib/syntax-scope';
import { detectFences } from '../lib/fences-pipeline';
import { gitHubFenceHistory } from '../lib/fences-github';
import { buildFencesRequest, type FenceOutcome, type FencesResult } from '../lib/fences';
import { guardLanguage } from '../lib/fences-guards';

/**
 * npm run fences:measure -- --repo <owner/name> [--limit 30] [--pr <n>] [--json]
 *
 * Runs Fences' detection (lib/fences-pipeline.ts) on the last N merged PRs of a repository, as the app would on each:
 * guard candidates among the removed lines, their origins and the cards that would show. Reports per PR and in total,
 * with every card, so the noise can be judged before Fences is on broadly. `--pr <n>` runs it on that one PR. GitHub API only (a token from GITHUB_TOKEN
 * or `gh auth token`); no model calls. Parsing runs here with the bundled grammars.
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  const repo = option('--repo');
  const limit = Math.max(1, Math.min(100, Number(option('--limit') ?? 30) || 30));
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    console.error('Usage: npm run fences:measure -- --repo <owner/name> [--limit 30] [--pr <n>] [--json]');
    process.exit(2);
  }
  const token = process.env.GITHUB_TOKEN || execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
  const client = new Octokit({ auth: token });
  const [owner, name] = repo.split('/');
  const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
  const engine = createSyntaxEngine(TreeSitter, {
    runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
    grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
    tags: (tag) => fs.readFile(path.join(assets, `${tag}-tags.scm`), 'utf8'),
  });
  const store = new Map<string, unknown>();
  const history = gitHubFenceHistory(client, repo, { get: (key) => store.get(key), set: (key, value) => store.set(key, value) });

  // The last merged PRs, newest merge first; or the one PR asked for, merged or not.
  const merged: { number: number; title: string; base: string; head: string; mergedAt: string }[] = [];
  const one = Number(option('--pr'));
  if (option('--pr') !== undefined) {
    if (!Number.isSafeInteger(one) || one < 1) {
      console.error('--pr takes a PR number.');
      process.exit(2);
    }
    const { data: pr } = await client.pulls.get({ owner, repo: name, pull_number: one });
    merged.push({ number: pr.number, title: pr.title, base: pr.base.sha, head: pr.head.sha, mergedAt: pr.merged_at ?? '' });
  }
  for (let page = 1; option('--pr') === undefined && merged.length < limit && page <= 10; page++) {
    const { data } = await client.pulls.list({ owner, repo: name, state: 'closed', sort: 'updated', direction: 'desc', per_page: 100, page });
    if (!data.length) break;
    for (const pr of data) if (pr.merged_at) merged.push({ number: pr.number, title: pr.title, base: pr.base.sha, head: pr.head.sha, mergedAt: pr.merged_at });
  }
  merged.sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  const prs = merged.slice(0, limit);

  const rows: { number: number; title: string; files: number; result: FencesResult; ms: number }[] = [];
  for (const pr of prs) {
    const started = Date.now();
    // The diff's old side is the merge base, as Changes diffs it.
    const { data: compare } = await client.repos.compareCommitsWithBasehead({ owner, repo: name, basehead: `${pr.base}...${pr.head}`, per_page: 1 });
    const baseSha = compare.merge_base_commit.sha;
    const files = await client.paginate(client.pulls.listFiles, { owner, repo: name, pull_number: pr.number, per_page: 100 });
    // The app's own request builder (lib/fences.ts), from GitHub's file list as Changes gets it.
    const request = buildFencesRequest(
      { url: `https://github.com/${repo}/pull/${pr.number}`, baseRepo: repo, baseSha, headSha: pr.head },
      files.map((file) => ({
        path: file.filename,
        ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
        status: file.status === 'removed' ? 'deleted' : file.status,
        additions: file.additions,
        deletions: file.deletions,
        ...(file.patch ? { patch: file.patch } : {}),
      })),
      (path) => {
        const language = syntaxLanguage(path);
        return !!language && guardLanguage(language);
      }
    );
    const result = await detectFences(
      request,
      {
        readBase: async (file) => {
          try {
            const { data } = await client.repos.getContent({ owner, repo: name, path: file, ref: baseSha, mediaType: { format: 'raw' } });
            return typeof data === 'string' ? data : null;
          } catch (error) {
            if ((error as { status?: number }).status === 404) return null;
            throw error;
          }
        },
        guards: async (file, text, removed, readded) => {
          const language = syntaxLanguage(file);
          return language ? engine.guards(language, text, removed, readded) : undefined;
        },
        ...history,
      },
      { repo }
    );
    rows.push({ number: pr.number, title: pr.title, files: files.length, result, ms: Date.now() - started });
    process.stderr.write(`#${pr.number}: ${result.candidates} candidates, ${result.origins} origins, ${result.cards.length} cards${result.partial ? ' (partial)' : result.capped ? ' (capped)' : ''}\n`);
  }

  if (args.includes('--json')) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  const outcomes = new Map<FenceOutcome, number>();
  for (const row of rows) for (const trail of row.result.trails ?? []) outcomes.set(trail.outcome, (outcomes.get(trail.outcome) ?? 0) + 1);
  console.log(`Fences on the last ${rows.length} merged PRs of ${repo}\n`);
  console.log('PR      cand  orig  cards  time   title');
  for (const row of rows)
    console.log(
      `#${String(row.number).padEnd(6)}${String(row.result.candidates).padStart(4)}${String(row.result.origins).padStart(6)}${String(row.result.cards.length).padStart(7)}${`${(row.ms / 1000).toFixed(1)}s`.padStart(7)}${row.result.partial ? '*' : row.result.capped ? '+' : ' '}  ${row.title.slice(0, 70)}`
    );
  const total = (pick: (r: FencesResult) => number) => rows.reduce((sum, row) => sum + pick(row.result), 0);
  console.log(`\nTotals: ${total((r) => r.candidates)} guard candidates, ${total((r) => r.origins)} origins found, ${total((r) => r.cards.length)} cards in ${rows.filter((r) => r.result.cards.length).length} of ${rows.length} PRs.`);
  console.log(`Outcomes: ${[...outcomes].map(([outcome, count]) => `${outcome} ${count}`).join(', ')}`);
  if (rows.some((row) => row.result.capped)) console.log('+ capped: more files or candidates than the caps.');
  if (rows.some((row) => row.result.partial)) console.log('* partial: the time limit was reached, or a read failed.');
  console.log('\nCards:');
  for (const row of rows)
    for (const card of row.result.cards)
      console.log(`- #${row.number} ${card.path}:${card.line} [${card.kind}] \`${card.guard.slice(0, 80)}\` ← #${card.origin.number} "${card.origin.title}" (${card.origin.reason})`);
  console.log('\nOrigins that were not fixes:');
  for (const row of rows)
    for (const trail of row.result.trails ?? [])
      if (trail.outcome === 'not-fix' && trail.pr) console.log(`- #${row.number} ${trail.path}:${trail.line} ← #${trail.pr.number} "${trail.pr.title}"`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import type { Octokit } from '@octokit/rest';
import * as TreeSitter from 'web-tree-sitter';
import { generateSlide } from '../lib/agent';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, type ModelId, type Provider } from '../lib/models';
import { getProvider } from '../lib/provider';
import { runTopicResearch } from '../lib/research-pipeline';
import { findingsBlock } from '../lib/research-prompt';
import { createSyntaxEngine, syntaxLanguage } from '../lib/syntax-scope';
import { createResearchRepos } from '../src/research-repo';
import { createResearchRunner } from '../src/research-runner';
import { createResearchService } from '../src/research-service';
import { writerTopicContext } from './grounding-eval-lib';
import {
  DEFAULT_RESEARCH_SET,
  formatResearchReport,
  loadResearchEvalSet,
  materializeResearchCase,
  scoreResearchProse,
  type ResearchEvalResult,
} from './research-eval-lib';

/**
 * npm run eval:research                    For each synthetic PR in tests/fixtures/research-eval.json, makes its
 *                                          repository, runs the research step with the real research tools (one
 *                                          researcher call), then one section writer with the checked findings, and
 *                                          scores the writer's text: the needed fact with a valid [F#], and 0
 *                                          ungrounded claims. Two real model calls per case, so it asks first.
 * npm run eval:research -- --yes           Runs without asking.
 * Options: --set <file>, --provider claude|codex, --model <id>, --effort <level>.
 * GitHub reads are off: the cases are local repositories, so the gh_* tools answer "not found".
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function confirm(count: number, provider: string, model: string): Promise<boolean> {
  console.log(
    `The research eval makes ${count * 2} real model calls (a researcher with up to 10 tool uses and a writer per case) with ${provider} ${model}, within your usage limits.`
  );
  if (args.includes('--yes')) return true;
  if (!process.stdin.isTTY) {
    console.log('Nothing was called. Add --yes to run it without a terminal.');
    return false;
  }
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('Run it? [y/N] ');
  prompt.close();
  return /^y(es)?$/i.test(answer.trim());
}

const notFound = () => Promise.reject(Object.assign(new Error('Not Found'), { status: 404 }));
/** No GitHub: GraphQL and every REST method (`rest.<namespace>.<method>`) answer "not found". */
const offline = {
  graphql: notFound,
  rest: new Proxy({}, { get: () => new Proxy({}, { get: () => notFound }) }),
} as unknown as Octokit;

async function main() {
  const set = option('--set') ?? DEFAULT_RESEARCH_SET;
  const provider = (option('--provider') ?? 'claude') as Provider;
  const model = (option('--model') ?? (provider === 'codex' ? DEFAULT_CODEX_MODEL : DEFAULT_CLAUDE_MODEL)) as ModelId;
  const effort = option('--effort') as import('../lib/effort').Effort | undefined;
  const cases = loadResearchEvalSet(set);
  if (!(await confirm(cases.length, provider, model))) return;

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-research-eval-'));
  const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
  const engine = createSyntaxEngine(TreeSitter, {
    runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
    grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
    tags: (name) => fs.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
  });
  const remotes = new Map<string, string>();
  const repos = createResearchRepos({
    directory: () => path.join(root, 'research'),
    context: () => ({ account: 'eval', token: '' }),
    remote: (repo) => remotes.get(repo) ?? 'file:///nowhere',
  });
  const service = createResearchService({
    repos,
    github: () => offline,
    references: async (file, text, symbol) => {
      const language = syntaxLanguage(file);
      return language ? engine.references(language, text, symbol) : undefined;
    },
    // The server under Node with tsx, by absolute paths: the CLI starts it in its own folder.
    server: () => ({
      command: process.execPath,
      args: ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(__dirname, 'research-mcp-stdio.ts')],
    }),
  });
  const runner = createResearchRunner({
    service,
    repos,
    github: () => offline,
    generate: (name) => (options) => getProvider(name).generate(options),
  });

  const results: ResearchEvalResult[] = [];
  try {
    for (const item of cases) {
      try {
        console.log(`[eval:research] ${item.id}`);
        const made = await materializeResearchCase(item, root);
        const repo = `eval/${item.id}`;
        remotes.set(repo, made.url);
        const outcome = await runTopicResearch({
          topics: [
            {
              id: 'slide-1',
              title: item.title,
              narrativeBrief: 'Explain what this change does.',
              files: made.touched,
              openQuestions: item.questions,
            },
          ],
          pr: {
            repo,
            baseSha: made.baseSha,
            headSha: made.headSha,
            title: item.title,
            description: item.description,
            number: 1,
            touchedPaths: made.touched,
          },
          deps: runner,
          model: { provider, model, effort },
        });
        const findings = outcome.findings.get('slide-1') ?? [];
        const lines = outcome.sources.get('slide-1') ?? [];
        const { context } = writerTopicContext(made.diff, item.title, item.description);
        const slide = await generateSlide({
          topicContext: context + findingsBlock(findings, lines),
          providerName: provider,
          model,
          effort,
        });
        const prose = [slide.title ? `## ${slide.title}` : '', slide.narrative, slide.details ?? '']
          .filter(Boolean)
          .join('\n\n');
        results.push({
          id: item.id,
          need: item.need,
          score: scoreResearchProse(prose, { context, findings: [...findings, ...outcome.openQuestions], lines }, item),
          research: {
            lookups: outcome.summary.lookups,
            kept: outcome.summary.kept,
            dropped: outcome.summary.dropped,
            skipped: outcome.summary.skipped,
          },
        });
      } catch (error) {
        results.push({ id: item.id, need: item.need, error: error instanceof Error ? error.message : String(error) });
      }
    }
  } finally {
    await service.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
  console.log(`\n${formatResearchReport(results)}`);
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

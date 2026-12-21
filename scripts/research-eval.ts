import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { generateSlide } from '../lib/agent';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, type ModelId, type Provider } from '../lib/models';
import { checkFindings, parseFindings, type RawFindings } from '../lib/research-findings';
import { createFindingsCache } from '../lib/research-cache';
import { runTopicResearch } from '../lib/research-pipeline';
import { findingsBlock } from '../lib/research-prompt';
import type { ResearchToolCall } from '../src/research-runner';
import { createOfflineResearch } from './research-offline';
import { writerTopicContext } from './grounding-eval-lib';
import {
  DEFAULT_RESEARCH_SET,
  explainResearchScore,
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
 *                                          ungrounded claims. Then it runs the research step again at the same
 *                                          commits, with the findings cache the first pass filled: that second pass
 *                                          must make 0 research calls. The report gives each case's calls and
 *                                          lookups. Two real model calls per case, so it asks first.
 * npm run eval:research -- --yes           Runs without asking.
 * Options: --set <file>, --provider claude|codex, --model <id>, --effort <level>.
 * GitHub reads are off: the cases are local repositories, so the gh_* tools answer "not found".
 * Each case's diagnostics go to .impeccable/research-eval/<timestamp>/<case>.json: the topic and its questions, the
 * researcher's raw answer, every tool call, each finding's citation verdict, the writer's context and raw answer, and
 * the scorer's verdict per check.
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function confirm(count: number, provider: string, model: string): Promise<boolean> {
  console.log(
    `The research eval makes ${count * 2} real model calls (a researcher with up to 10 tool uses and a writer per case; the cached second pass makes none) with ${provider} ${model}, within your usage limits.`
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

/** A tool result as the dump keeps it: whole when small, else its JSON cut to 2,000 characters. */
const truncated = (result: unknown) => {
  const text = (JSON.stringify(result) as string | undefined) ?? '';
  return text.length <= 2000 ? result : `${text.slice(0, 2000)}… (${text.length} characters)`;
};

async function main() {
  const set = option('--set') ?? DEFAULT_RESEARCH_SET;
  const provider = (option('--provider') ?? 'claude') as Provider;
  const model = (option('--model') ?? (provider === 'codex' ? DEFAULT_CODEX_MODEL : DEFAULT_CLAUDE_MODEL)) as ModelId;
  const effort = option('--effort') as import('../lib/effort').Effort | undefined;
  const cases = loadResearchEvalSet(set);
  if (!(await confirm(cases.length, provider, model))) return;

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-research-eval-'));
  // Per-case diagnostics (evals/README.md): what each step saw and decided, written beside the report.
  const traces = new Map<string, ResearchToolCall[]>();
  const raws: RawFindings[] = [];
  const research = createOfflineResearch({
    root,
    onToolCall: (topicId, call) => {
      const list = traces.get(topicId) ?? [];
      list.push({ ...call, ...(call.result !== undefined ? { result: truncated(call.result) } : {}) });
      traces.set(topicId, list);
    },
    onRaw: (raw) => raws.push(raw),
  });
  // The findings cache, in memory: the second pass of each case must be answered from it.
  const cache = createFindingsCache(undefined);
  let calls = 0;
  const deps = {
    ...research.deps,
    cache,
    runResearch: async (...args: Parameters<typeof research.deps.runResearch>) => {
      calls++;
      return research.deps.runResearch(...args);
    },
  };
  const folder = path.resolve(
    __dirname,
    '../.impeccable/research-eval',
    new Date().toISOString().replace(/[:.]/g, '-')
  );
  await fs.mkdir(folder, { recursive: true });

  const results: ResearchEvalResult[] = [];
  try {
    for (const item of cases) {
      traces.clear();
      raws.length = 0;
      const topic = {
        id: 'slide-1',
        title: item.title,
        narrativeBrief: 'Explain what this change does.',
        files: [] as string[],
        openQuestions: item.questions,
      };
      const dump: Record<string, unknown> = { id: item.id, need: item.need, provider, model, effort, topic };
      try {
        console.log(`[eval:research] ${item.id}`);
        const made = await materializeResearchCase(item, root);
        const repo = `eval/${item.id}`;
        research.setRemote(repo, made.url);
        topic.files = made.touched;
        const pr = {
          repo,
          baseSha: made.baseSha,
          headSha: made.headSha,
          title: item.title,
          description: item.description,
          number: 1,
          touchedPaths: made.touched,
        };
        dump.pr = pr;
        calls = 0;
        const outcome = await runTopicResearch({ topics: [topic], pr, deps, model: { provider, model, effort } });
        const firstCalls = calls;
        // The same research again: the cache must answer it, with no research call.
        calls = 0;
        const again = await runTopicResearch({ topics: [topic], pr, deps, model: { provider, model, effort } });
        const secondPass = { calls, lookups: again.summary.lookups, reused: again.summary.reused ?? 0 };
        dump.secondPass = { ...secondPass, summary: again.summary };
        // The citation check again, on the same answer, for each finding's verdict and reason. No model call.
        const raw = raws.at(0);
        let check: unknown;
        if (raw) {
          try {
            const parsed = parseFindings(raw.output, topic.id);
            const checked = await checkFindings(parsed.findings, { readAtRev: deps.readAtRev, pr, revs: raw.revs });
            check = { parsed: parsed.findings, rejectedWhileParsing: parsed.rejected, verdicts: checked.verdicts };
          } catch (error) {
            check = { parseError: error instanceof Error ? error.message : String(error) };
          }
        }
        dump.research = {
          summary: outcome.summary,
          rawOutput: raw?.output,
          lookups: raw?.lookups,
          revs: raw?.revs,
          callersChecked: raw?.callersChecked,
          toolCalls: traces.get(topic.id) ?? [],
          check,
          kept: outcome.findings.get(topic.id) ?? [],
          openQuestions: outcome.openQuestions,
        };
        const findings = outcome.findings.get(topic.id) ?? [];
        const lines = outcome.sources.get(topic.id) ?? [];
        const { context } = writerTopicContext(made.diff, item.title, item.description);
        const writerContext = context + findingsBlock(findings, lines);
        let rawProse = '';
        const slide = await generateSlide({
          topicContext: writerContext,
          providerName: provider,
          model,
          effort,
          onChunk: (chunk, thinking) => {
            if (!thinking) rawProse += chunk;
          },
        });
        const prose = [slide.title ? `## ${slide.title}` : '', slide.narrative, slide.details ?? '']
          .filter(Boolean)
          .join('\n\n');
        dump.writer = { context: writerContext, rawOutput: rawProse, slide, scoredProse: prose };
        const sources = { context, findings: [...findings, ...outcome.openQuestions], lines };
        dump.score = explainResearchScore(prose, sources, item);
        results.push({
          id: item.id,
          need: item.need,
          score: scoreResearchProse(prose, sources, item),
          research: {
            lookups: outcome.summary.lookups,
            kept: outcome.summary.kept,
            dropped: outcome.summary.dropped,
            skipped: outcome.summary.skipped,
            calls: firstCalls,
          },
          secondPass,
        });
      } catch (error) {
        dump.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
        results.push({ id: item.id, need: item.need, error: error instanceof Error ? error.message : String(error) });
      }
      await fs.writeFile(path.join(folder, `${item.id}.json`), JSON.stringify(dump, null, 2) + '\n');
    }
  } finally {
    await research.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
  console.log(`\n${formatResearchReport(results)}`);
  console.log(`\nPer-case diagnostics: ${folder}`);
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

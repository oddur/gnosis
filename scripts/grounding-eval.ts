import readline from 'node:readline/promises';
import { generateSlide } from '../lib/agent';
import { emptyExcerptStats, normalizeSectionExcerpts } from '../lib/explanation-excerpts';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, type ModelId, type Provider } from '../lib/models';
import {
  DEFAULT_GROUNDING_SET,
  formatGroundingReport,
  groundingCaseContext,
  loadGroundingEvalSet,
  passRemovals,
  scoreGroundingProse,
  type GroundingEvalResult,
} from './grounding-eval-lib';
import { formatProseStyleReport, type ProseStyleItem } from './prose-style-eval-lib';

/**
 * npm run eval:grounding                   Asks a section writer to explain each synthetic PR in
 *                                          tests/fixtures/grounding-eval.json, then scores the ungrounded claims in
 *                                          what it wrote (target 0). One real model call per case, so it asks first.
 * npm run eval:grounding -- --yes          Runs without asking.
 * Options: --set <file>, --provider claude|codex, --model <id>, --effort <level>.
 * The score reads the writer's own text, before the grounding pass removes anything: it measures how often a writer
 * reaches for a name or value its sources do not hold. It also prints the prose-style check of each narrative and its
 * details (scripts/prose-style-eval-lib.ts), and what the excerpt check keeps, trims and drops, with no extra call.
 * See evals/README.md.
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function confirm(count: number, provider: string, model: string): Promise<boolean> {
  console.log(
    `The grounding eval makes ${count} real model ${count === 1 ? 'call' : 'calls'} (one writer call per case, a second only when one fails to parse) with ${provider} ${model}, within your usage limits.`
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

async function main() {
  const set = option('--set') ?? DEFAULT_GROUNDING_SET;
  const provider = (option('--provider') ?? 'claude') as Provider;
  const model = (option('--model') ?? (provider === 'codex' ? DEFAULT_CODEX_MODEL : DEFAULT_CLAUDE_MODEL)) as ModelId;
  const effort = option('--effort') as import('../lib/effort').Effort | undefined;
  const cases = loadGroundingEvalSet(set);
  if (!(await confirm(cases.length, provider, model))) return;
  const results: GroundingEvalResult[] = [];
  const style: ProseStyleItem[] = [];
  for (const item of cases) {
    try {
      console.log(`[eval:grounding] ${item.id}`);
      const { context, diffHunks } = groundingCaseContext(item);
      const slide = await generateSlide({ topicContext: context, providerName: provider, model, effort });
      // The writer's excerpts, checked as the app checks them (lib/explanation-excerpt-relevance.ts), with no call.
      const excerpts = emptyExcerptStats();
      normalizeSectionExcerpts(slide, diffHunks, {}, { stats: excerpts });
      style.push({ id: item.id, text: [slide.title ? `## ${slide.title}` : '', slide.narrative].filter(Boolean).join('\n\n'), excerpts });
      if (slide.details?.trim()) style.push({ id: `${item.id} (details)`, text: slide.details });
      const prose = [slide.title ? `## ${slide.title}` : '', slide.narrative, slide.details ?? '']
        .filter(Boolean)
        .join('\n\n');
      results.push({
        id: item.id,
        trap: item.trap,
        score: scoreGroundingProse(prose, context, item.forbidden),
        pass: await passRemovals(prose, context, item.correct),
      });
    } catch (error) {
      results.push({ id: item.id, trap: item.trap, error: error instanceof Error ? error.message : String(error) });
    }
  }
  console.log(`\n${formatGroundingReport(results)}`);
  console.log(`\n${formatProseStyleReport(style)}`);
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

import readline from 'node:readline/promises';
import { getProvider } from '../lib/provider';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, type ModelId, type Provider } from '../lib/models';
import { extractWithModel } from '../lib/schema-dialects/model';
import { formatSchemaEvalReport, loadSchemaEvalSet, scoreExtraction, type SchemaEvalScore } from './schema-model-eval-lib';

/**
 * npm run eval:schema-model            Asks the schema diff's model reader (lib/schema-dialects/model.ts) to read each
 *                                      synthetic migration in tests/fixtures/schema-model-eval, verifies the answer in
 *                                      code as the app does, and scores the verified operations against the expected
 *                                      ones. One real model call per case (5), so it asks first.
 * npm run eval:schema-model -- --yes   Runs without asking.
 * Options: --provider claude|codex, --model <id>, --effort <level>.
 * Cost: 5 calls of about 1.5k tokens in and up to 1.5k out each, so a few cents and a minute or two. See
 * evals/README.md.
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

async function confirm(count: number, provider: string, model: string): Promise<boolean> {
  console.log(`The schema model eval makes ${count} real model ${count === 1 ? 'call' : 'calls'} with ${provider} ${model}, within your usage limits.`);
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
  const provider = (option('--provider') ?? 'claude') as Provider;
  const model = (option('--model') ?? (provider === 'codex' ? DEFAULT_CODEX_MODEL : DEFAULT_CLAUDE_MODEL)) as ModelId;
  const effort = option('--effort') as import('../lib/effort').Effort | undefined;
  const cases = loadSchemaEvalSet();
  if (!(await confirm(cases.length, provider, model))) return;
  const scores: (SchemaEvalScore | { id: string; error: string })[] = [];
  for (const item of cases) {
    try {
      console.log(`[eval:schema-model] ${item.id}`);
      const extraction = await extractWithModel(item.file, item.sql, { generate: (options) => getProvider(provider).generate(options), model, effort });
      scores.push(scoreExtraction(item, extraction));
    } catch (error) {
      scores.push({ id: item.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  console.log(`\n${formatSchemaEvalReport(scores)}`);
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

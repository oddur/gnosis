import { EFFORT_LEVELS, type Effort } from '../../lib/effort';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, type ModelId, type Provider } from '../../lib/models';
import { BASELINE_VARIANT } from './variants';

/**
 * npm run eval:comprehension -- [--yes] [--runs N] [--parallel N] [--cases a,b] [--variant <name|file.json>]
 *                               [--provider claude|codex] [--model <id>] [--effort <level>]
 * Parsed here, without side effects, so the tests can check it.
 */
export interface ComprehensionOptions {
  yes: boolean;
  runs: number;
  /** Case × run jobs at a time. */
  parallel: number;
  /** Case ids to run; every case when unset. */
  cases?: string[];
  variant: string;
  provider: Provider;
  model: ModelId;
  effort?: Effort;
  help: boolean;
}

export const DEFAULT_PARALLEL = 2;
const VALUED = new Set(['--runs', '--parallel', '--cases', '--variant', '--provider', '--model', '--effort']);
const FLAGS = new Set(['--yes', '--help', '-h']);

export const USAGE = `npm run eval:comprehension -- [--yes] [--runs N] [--parallel N] [--cases a,b] [--variant <name|file.json>]
                              [--provider claude|codex] [--model <id>] [--effort <level>]
  --yes        run without asking (prints the cost first either way)
  --runs N     explain and grade every case N times (default 1)
  --parallel N case runs at a time (default ${DEFAULT_PARALLEL})
  --cases a,b  only these case ids
  --variant    an overview directive variant from evals/comprehension-variants/, or a .json path (default baseline)`;

const whole = (name: string, value: string) => {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1)
    throw new Error(`${name} must be a whole number of at least 1`);
  return number;
};

/** The options from the CLI's arguments. Throws on an unknown option, a missing value or a bad number. */
export function parseComprehensionArgs(argv: readonly string[]): ComprehensionOptions {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    const eq = arg.indexOf('=');
    const name = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
    if (arg === '--research')
      throw new Error(
        '--research is not supported: the cases are diffs only, and research needs a repository. The eval runs with research off.'
      );
    if (FLAGS.has(name)) {
      flags.add(name);
      continue;
    }
    if (!VALUED.has(name)) throw new Error(`Unknown option ${arg}\n${USAGE}`);
    const value: string | undefined = eq > 0 && arg.startsWith('--') ? arg.slice(eq + 1) : argv.at(++index);
    if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`);
    values.set(name, value);
  }
  const providerName = values.get('--provider') ?? 'claude';
  if (providerName !== 'claude' && providerName !== 'codex') throw new Error('--provider must be claude or codex');
  const provider: Provider = providerName;
  const effort = values.get('--effort');
  if (effort !== undefined && !(EFFORT_LEVELS as readonly string[]).includes(effort))
    throw new Error(`--effort must be one of ${EFFORT_LEVELS.join(', ')}`);
  const cases = values
    .get('--cases')
    ?.split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  if (cases && !cases.length) throw new Error('--cases needs at least one case id');
  return {
    yes: flags.has('--yes'),
    help: flags.has('--help') || flags.has('-h'),
    runs: values.has('--runs') ? whole('--runs', values.get('--runs') as string) : 1,
    parallel: values.has('--parallel') ? whole('--parallel', values.get('--parallel') as string) : DEFAULT_PARALLEL,
    ...(cases ? { cases } : {}),
    variant: values.get('--variant') ?? BASELINE_VARIANT,
    provider,
    model: (values.get('--model') ?? (provider === 'codex' ? DEFAULT_CODEX_MODEL : DEFAULT_CLAUDE_MODEL)) as ModelId,
    ...(effort ? { effort: effort as Effort } : {}),
  };
}

/** The cases to run: all of them, or the ones named. Throws on an unknown id. */
export function selectCases<T extends { id: string }>(all: readonly T[], ids: readonly string[] | undefined): T[] {
  if (!ids) return [...all];
  const unknown = ids.filter((id) => !all.some((item) => item.id === id));
  if (unknown.length) throw new Error(`No case ${unknown.join(', ')}. Cases: ${all.map((item) => item.id).join(', ')}`);
  return all.filter((item) => ids.includes(item.id));
}

/**
 * Rough per-call sizes, in tokens, for the estimate: the system prompts dominate the inputs. Measured runs print the
 * real counts (characters / 4) at the end.
 */
export const CALL_TOKENS = {
  planner: { input: 10_000, output: 2_000 },
  writer: { input: 12_000, output: 2_000 },
  textEdit: { input: 8_000, output: 2_000 },
  rewrite: { input: 8_000, output: 1_000 },
  overview: { input: 4_000, output: 500 },
  reader: { input: 4_000, output: 800 },
  judge: { input: 3_000, output: 800 },
} as const;

/** The topics the estimate assumes for a case: one per two changed files, at least 1 and at most 4. */
export const MAX_TOPICS = 4;
export const estimatedTopics = (files: number) => Math.max(1, Math.min(Math.ceil(files / 2), MAX_TOPICS));

/**
 * A range, not a bound: it follows the estimated topic count T. A planner that makes more topics, or a reply that does
 * not parse and is retried, costs more than the typical high.
 */
export interface CaseCost {
  /** T topics and no grounding rewrite. */
  low: number;
  /** T topics and one grounding rewrite. */
  typical: number;
  /** T topics and a grounding rewrite for every section and the overview: the typical high, not a maximum. */
  high: number;
  typicalInputTokens: number;
  typicalOutputTokens: number;
}

/**
 * The calls one explanation of a case takes, from its estimated topic count T. Per case: planner 1, writers T, text
 * edit 1, grounding rewrites 0 to T + 1 (only for a section or overview that names ungrounded code), overview 1,
 * reader 1, judge 1.
 */
export function caseCost(files: number): CaseCost {
  const fixed = 5;
  const topics = estimatedTopics(files);
  const t = CALL_TOKENS;
  const sum = (key: 'input' | 'output') =>
    t.planner[key] +
    topics * t.writer[key] +
    t.textEdit[key] +
    t.rewrite[key] +
    t.overview[key] +
    t.reader[key] +
    t.judge[key];
  return {
    low: fixed + topics,
    typical: fixed + topics + 1,
    high: fixed + topics + topics + 1,
    typicalInputTokens: sum('input'),
    typicalOutputTokens: sum('output'),
  };
}

/** The whole run's estimate: every case's cost, times the runs. */
export function runCost(fileCounts: readonly number[], runs: number): CaseCost {
  const total: CaseCost = { low: 0, typical: 0, high: 0, typicalInputTokens: 0, typicalOutputTokens: 0 };
  for (const files of fileCounts) {
    const cost = caseCost(files);
    for (const key of Object.keys(total) as (keyof CaseCost)[]) total[key] += cost[key] * runs;
  }
  return total;
}

export function formatCost(cost: CaseCost, cases: number, runs: number, provider: string, model: string): string {
  const k = (tokens: number) => `${Math.round(tokens / 1000)}k`;
  return (
    `The comprehension eval explains ${cases} case${cases === 1 ? '' : 's'} × ${runs} run${runs === 1 ? '' : 's'} with ${provider} ${model}, within your usage limits.\n` +
    `Per case: planner 1 + writers (one per topic) + text edit 1 + grounding rewrites (0 to sections + 1) + overview 1 + reader 1 + judge 1.\n` +
    `About ${cost.typical} model calls (typical range ${cost.low}–${cost.high}; the typical high is not a maximum), about ${k(cost.typicalInputTokens)} input and ${k(cost.typicalOutputTokens)} output tokens.`
  );
}

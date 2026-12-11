import { EFFORT_LEVELS, type Effort } from '../../lib/effort';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, type ModelId, type Provider } from '../../lib/models';
import { CASE_SET_NAMES, type CaseSet } from './cases';
import { BASELINE_VARIANT } from './variants';

/**
 * npm run eval:comprehension -- [--yes] [--dry-run] [--brief] [--update] [--cross-file] [--research] [--set <set>] [--runs N]
 *                               [--parallel N] [--cases a,b] [--variant <name|file.json>] [--provider claude|codex]
 *                               [--model <id>] [--effort <level>]
 * Parsed here, without side effects, so the tests can check it.
 */
export interface ComprehensionOptions {
  yes: boolean;
  runs: number;
  /** Case × run jobs at a time. */
  parallel: number;
  /** The case set (cases.ts `CASE_SETS`): the default nine, or the context cases. */
  set: CaseSet;
  /** Case ids to run, from the set; every case in it when unset. */
  cases?: string[];
  variant: string;
  provider: Provider;
  model: ModelId;
  effort?: Effort;
  /** Research before writing, against a repository made for each case. */
  research: boolean;
  /** The Brief comparison (scripts/comprehension-eval/brief.ts): Brief only versus overview only, high-level questions. */
  brief: boolean;
  /**
   * The update comparison (scripts/comprehension-eval/update.ts), on the update set: each case's second push explained
   * whole, and as an update of the first push's explanation that keeps its unchanged sections.
   */
  update: boolean;
  /**
   * Diagrams in the explanation pipeline: `off` (the default, as the baselines ran) or `automatic`, the app's default,
   * which draws, checks and reviews each planned diagram. Update comparison only; both arms use it.
   */
  diagrams: 'off' | 'automatic';
  /**
   * The cross-file comparison (scripts/comprehension-eval/cross-file.ts), on the cross-file set and the update set's
   * large cases: each case explained with research, cross-file research off and on, read and judged.
   */
  crossFile: boolean;
  /** Print the cost estimate and the questions, and call nothing. */
  dryRun: boolean;
  help: boolean;
}

export const DEFAULT_PARALLEL = 2;
const VALUED = new Set(['--runs', '--parallel', '--set', '--cases', '--only', '--variant', '--provider', '--model', '--effort', '--diagrams']);
const FLAGS = new Set(['--yes', '--help', '-h', '--research', '--brief', '--update', '--cross-file', '--dry-run']);

export const USAGE = `npm run eval:comprehension -- [--yes] [--dry-run] [--brief] [--update] [--cross-file] [--research]
                              [--set default|context|update|cross-file] [--runs N] [--parallel N] [--cases a,b]
                              [--variant <name|file.json>] [--provider claude|codex] [--model <id>] [--effort <level>]
  --yes        run without asking (prints the cost first either way)
  --dry-run    print the cost estimate and what would run, and call nothing
  --brief      the Brief comparison: the reader answers the high-level questions from the Brief alone, then from the
               overview alone (default set only)
  --update     the update comparison on the update set: each case's second push explained whole, and as an update that
               keeps the first push's unchanged sections; prints accuracy, misleads, calls and input tokens per arm
  --cross-file the cross-file comparison on the cross-file set and the update set's two large cases: each case
               explained with research, cross-file research off and on; prints accuracy, misleads and not stated on
               cross-file and all questions, research calls and lookups, calls and input tokens per arm, and the bar
  --diagrams   off (default) or automatic: draw the explanation's diagrams as the app does (--update only)
  --set        the case set: default (the nine cases), context (answers outside the diff), update (two pushes) or
               cross-file (effects in other files, with --cross-file)
  --runs N     explain and grade every case N times (default 1)
  --parallel N case runs at a time (default ${DEFAULT_PARALLEL})
  --cases a,b  only these case ids, from the set (--only a,b is the same)
  --variant    a directive variant from evals/comprehension-variants/, or a .json path (default baseline)
  --research   research before writing, against a repository made for each case`;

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
  if (values.has('--cases') && values.has('--only')) throw new Error('Use --cases or --only, not both');
  const cases = (values.get('--cases') ?? values.get('--only'))
    ?.split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  if (cases && !cases.length) throw new Error('--cases needs at least one case id');
  const update = flags.has('--update');
  const crossFile = flags.has('--cross-file');
  const set = values.get('--set') ?? (update ? 'update' : crossFile ? 'cross-file' : 'default');
  if (!(CASE_SET_NAMES as readonly string[]).includes(set))
    throw new Error(`--set must be one of ${CASE_SET_NAMES.join(', ')}`);
  if (crossFile && set !== 'cross-file') throw new Error('--cross-file runs on the cross-file set');
  if (!crossFile && set === 'cross-file') throw new Error('The cross-file set runs with --cross-file');
  if (crossFile && (update || flags.has('--brief'))) throw new Error('--cross-file runs alone, without --brief or --update');
  if (flags.has('--brief') && set !== 'default') throw new Error('--brief runs on the default set: its impact questions are for those cases');
  if (update && set !== 'update') throw new Error('--update runs on the update set: its cases have two pushes');
  if (!update && set === 'update') throw new Error('The update set runs with --update');
  if (update && (flags.has('--brief') || flags.has('--research'))) throw new Error('--update runs alone, without --brief or --research');
  const diagrams = values.get('--diagrams') ?? 'off';
  if (diagrams !== 'off' && diagrams !== 'automatic') throw new Error('--diagrams must be off or automatic');
  if (diagrams === 'automatic' && !update) throw new Error('--diagrams automatic runs with --update');
  return {
    yes: flags.has('--yes'),
    brief: flags.has('--brief'),
    update,
    crossFile,
    diagrams,
    dryRun: flags.has('--dry-run'),
    help: flags.has('--help') || flags.has('-h'),
    // Both arms of the cross-file comparison research before writing.
    research: flags.has('--research') || crossFile,
    runs: values.has('--runs') ? whole('--runs', values.get('--runs') as string) : 1,
    parallel: values.has('--parallel') ? whole('--parallel', values.get('--parallel') as string) : DEFAULT_PARALLEL,
    set: set as CaseSet,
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
  /** A researcher with up to 10 tool uses: each turn resends the conversation (evals/README.md, research eval). */
  researcher: { input: 75_000, output: 3_000 },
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
 * reader 1, judge 1. With research, a researcher per topic with open questions: 0 to T, T typically.
 */
export function caseCost(files: number, research = false): CaseCost {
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
    t.judge[key] +
    (research ? topics * t.researcher[key] : 0);
  const researchers = research ? topics : 0;
  return {
    low: fixed + topics,
    typical: fixed + topics + 1 + researchers,
    high: fixed + topics + topics + 1 + researchers,
    typicalInputTokens: sum('input'),
    typicalOutputTokens: sum('output'),
  };
}

/** The whole run's estimate: every case's cost, times the runs. */
export function runCost(fileCounts: readonly number[], runs: number, research = false): CaseCost {
  const total: CaseCost = { low: 0, typical: 0, high: 0, typicalInputTokens: 0, typicalOutputTokens: 0 };
  for (const files of fileCounts) {
    const cost = caseCost(files, research);
    for (const key of Object.keys(total) as (keyof CaseCost)[]) total[key] += cost[key] * runs;
  }
  return total;
}

export function formatCost(
  cost: CaseCost,
  cases: number,
  runs: number,
  provider: string,
  model: string,
  research = false
): string {
  const k = (tokens: number) => `${Math.round(tokens / 1000)}k`;
  return (
    `The comprehension eval explains ${cases} case${cases === 1 ? '' : 's'} × ${runs} run${runs === 1 ? '' : 's'} with ${provider} ${model}, within your usage limits.\n` +
    `Per case: planner 1 + ${research ? 'researchers (one per topic with open questions, up to 10 lookups each) + ' : ''}writers (one per topic) + text edit 1 + grounding rewrites (0 to sections + 1) + overview 1 + reader 1 + judge 1.\n` +
    `About ${cost.typical} model calls (typical range ${cost.low}–${cost.high}; the typical high is not a maximum), about ${k(cost.typicalInputTokens)} input and ${k(cost.typicalOutputTokens)} output tokens.`
  );
}

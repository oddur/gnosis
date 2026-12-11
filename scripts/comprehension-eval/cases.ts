import fs from 'node:fs';
import path from 'node:path';
import { buildIndexedHunks } from '../../lib/diff-parse';

/**
 * The comprehension eval's cases (evals/README.md, "Comprehension"): synthetic PRs, each with the questions a reviewer
 * needs answered and their expected answers. A reader answers them from the explanation alone; a judge grades them.
 * One JSON file per case in tests/fixtures/comprehension-eval/. A case points at a diff that another eval's fixtures
 * already hold, by a path relative to the case file.
 */
export const DEFAULT_CASES_DIR = path.resolve(__dirname, '../../tests/fixtures/comprehension-eval');

/**
 * The case sets, by folder. `default` is the original nine, whose diffs show the old code a question asks about.
 * `context` holds cases whose key answers live outside the diff (a caller, a config file, the old mechanism), in the
 * case's research repository: they measure whether research helps. Its cases carry their own diffs in `diffs/`.
 * `update` holds two-revision cases for `--update` (section reuse after a push, lib/explanation-reuse.ts): each has the
 * diff of its first push (`previousDiffPath`) and of its second (`diffPath`), from the same base, and asks about the
 * second.
 * `cross-file` holds cases whose questions hinge on effects in other files (callers that break, implementers, readers
 * of a removed setting, untested behaviour), for `--cross-file`; that comparison adds the update set's two large
 * cases (`CROSS_FILE_UPDATE_CASES`), explained at their second push.
 */
export const CASE_SETS = {
  default: DEFAULT_CASES_DIR,
  context: path.join(DEFAULT_CASES_DIR, 'context'),
  update: path.join(DEFAULT_CASES_DIR, 'update'),
  'cross-file': path.join(DEFAULT_CASES_DIR, 'cross-file'),
} as const;
export type CaseSet = keyof typeof CASE_SETS;
export const CASE_SET_NAMES = Object.keys(CASE_SETS) as CaseSet[];

/** The update set's large cross-file cases, which the cross-file comparison runs too, at their second push. */
export const CROSS_FILE_UPDATE_CASES = ['order-pricing-review', 'subscription-renewals-review'] as const;

/** The cross-file comparison's cases: the cross-file set, then the update set's large cross-file cases. */
export function loadCrossFileCases(): ComprehensionCase[] {
  const update = loadComprehensionCases(CASE_SETS.update).filter((item) =>
    (CROSS_FILE_UPDATE_CASES as readonly string[]).includes(item.id)
  );
  return [...loadComprehensionCases(CASE_SETS['cross-file']), ...update];
}

/** A context-set case asks at least this many questions that only facts outside the diff answer. */
export const MIN_CONTEXT_QUESTIONS = 3;

/** What kind of change a case is. The set must cover the first seven. */
export const CHANGE_KINDS = [
  'bugfix',
  'concurrency',
  'api',
  'refactor',
  'feature-migration',
  'performance',
  'multi-file',
  'data-model',
  'config',
] as const;
export const REQUIRED_CHANGE_KINDS: readonly ChangeKind[] = CHANGE_KINDS.slice(0, 7);
export type ChangeKind = (typeof CHANGE_KINDS)[number];

/**
 * What a question asks. Every case asks each kind at least once:
 * - what: what changed and why;
 * - risk: what can break;
 * - where: which function or line to look at first;
 * - before-after: the behaviour before and after;
 * - edge: one condition or edge case;
 * - old-behaviour: what the old code does.
 */
export const QUESTION_KINDS = ['what', 'risk', 'where', 'before-after', 'edge', 'old-behaviour'] as const;
/**
 * Asked only in the Brief comparison (`--brief`), from tests/fixtures/comprehension-eval/brief/impact-questions.json:
 * - impact: what the change means for users, operators or other teams.
 */
export const BRIEF_ONLY_KINDS = ['impact'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number] | (typeof BRIEF_ONLY_KINDS)[number];
/** Every kind, in report order. */
export const ALL_QUESTION_KINDS: readonly QuestionKind[] = [...QUESTION_KINDS, ...BRIEF_ONLY_KINDS];
/**
 * The high-level kinds the Brief comparison asks (docs: The Brief, "Quality"): purpose (`what`), behaviour change
 * (`before-after`), impact and risk. The case's own questions of the first, second and fourth, and its impact
 * questions from the Brief file.
 */
export const HIGH_LEVEL_KINDS: readonly QuestionKind[] = ['what', 'before-after', 'impact', 'risk'];
export const BRIEF_QUESTIONS_FILE = path.join(DEFAULT_CASES_DIR, 'brief', 'impact-questions.json');

export const MIN_QUESTIONS = 6;
export const MAX_QUESTIONS = 8;

/** A fact a correct answer states: one string, or alternatives of which any one will do. */
export type KeyFact = string | string[];

export interface ComprehensionQuestion {
  id: string;
  kind: QuestionKind;
  question: string;
  /** The short answer the code supports. */
  expected: string;
  /** Other wordings or partial-credit answers the judge accepts as correct. */
  acceptable?: string[];
  /**
   * Facts a correct answer names, matched case-insensitively at word edges. When the judge says correct but the answer
   * names none of them, the verdict drops to partial. The expected answer must name every one.
   */
  keyFacts?: KeyFact[];
  /**
   * Patterns (regular expressions, case-insensitive) of the tempting wrong claim, such as an old value that only a
   * stale comment holds. A match is reported beside the judge's verdict; it does not change it.
   */
  wrongFacts?: string[];
  /**
   * The answer needs facts outside the diff: in the case's research repository (`research.files` or
   * `research.context`), and in neither the diff, the title nor the description. Every key fact of such a question is
   * one of those facts (repo.ts `outsideDiffProblems` checks it). The report splits accuracy by this flag.
   */
  needsContext?: boolean;
  /**
   * The answer hinges on a cross-file effect: a caller, an implementer, a reader of a key, a test, or a use of removed
   * code, in another file than the one the change is about. The cross-file comparison (`--cross-file`) reports these
   * questions apart.
   */
  crossFile?: boolean;
}

export interface ComprehensionCase {
  id: string;
  change: ChangeKind;
  /** Absolute after loading; relative to the case file in the JSON. */
  diffPath: string;
  title: string;
  description: string;
  questions: ComprehensionQuestion[];
  /** Research mode's repository (scripts/comprehension-eval/repo.ts). Invented content only. */
  research?: CaseResearch;
  /**
   * Update cases (`--update`): the diff of the PR's first push, absolute after loading. `diffPath` is the second push,
   * which the questions ask about.
   */
  previousDiffPath?: string;
  /** Update cases: what the second push does, such as `line-shift` or `rename`. */
  push?: string;
  /** Update cases: `large` for a PR of 6–8 sections, whose savings the report also shows on their own. */
  scale?: 'large';
}

export interface CaseResearch {
  /** The whole base text of a file the diff changes, when the hunks alone are not enough. */
  files?: Record<string, string>;
  /** Files outside the diff, in the base and unchanged in the head: callers, configuration, the old code. */
  context?: Record<string, string>;
}

const ID = /^[a-z0-9][a-z0-9-]*$/;

/** Words too common to show that an answer states a fact: a key fact of one of them matches almost any answer. */
export const STOP_FACTS = new Set(
  'the and now new old one two three four none null kept keeps unchanged error errors fail fails failed again once empty string default defaults needs both cause wait reason added date table fixed load legacy dropped zero repeat'.split(
    ' '
  )
);
export const MIN_FACT_LENGTH = 3;

/** Text as key facts are matched: lowercase, no backticks or quotes, single spaces. */
export const normalizeFactText = (text: string) =>
  text
    .toLowerCase()
    .replace(/[`"'“”‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Why a key fact's alternative is too weak to count, or undefined when it is specific enough. */
export function weakKeyFact(option: string): string | undefined {
  // Read as the answer check reads it (`namesFact`): without backticks or quotes, lowercase, single spaces.
  const text = normalizeFactText(option);
  // A number matches only at word edges, so `4` never matches `40`: a bare number is specific.
  if (/^\d+(?:[.,]\d+)*$/.test(text)) return undefined;
  if (text.length < MIN_FACT_LENGTH) return `"${option}" is shorter than ${MIN_FACT_LENGTH} characters`;
  if (STOP_FACTS.has(text)) return `"${option}" is a common word`;
  return undefined;
}

function checkFacts(where: string, facts: unknown): void {
  if (facts === undefined) return;
  if (!Array.isArray(facts)) throw new Error(`${where}: "keyFacts" must be a list`);
  for (const fact of facts) {
    const options: unknown[] = Array.isArray(fact) ? fact : [fact];
    if (!options.length || !options.every((option) => typeof option === 'string' && option.trim()))
      throw new Error(`${where}: a key fact is a non-empty string or a list of them`);
    for (const option of options as string[]) {
      const weak = weakKeyFact(option);
      if (weak) throw new Error(`${where}: a key fact matches almost any answer: ${weak}`);
    }
  }
}

const textFiles = (value: unknown) =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.entries(value).every(
    ([file, text]) => file && !file.startsWith('/') && !file.includes('..') && typeof text === 'string'
  );

function checkResearch(where: string, research: unknown): void {
  if (research === undefined) return;
  if (!research || typeof research !== 'object' || Array.isArray(research))
    throw new Error(`${where}: "research" must be an object`);
  const unknown = Object.keys(research).filter((key) => key !== 'files' && key !== 'context');
  if (unknown.length) throw new Error(`${where}: "research" has an unknown field ${unknown.join(', ')}`);
  for (const key of ['files', 'context'] as const) {
    const value = (research as CaseResearch)[key];
    if (value !== undefined && !textFiles(value))
      throw new Error(`${where}: "research.${key}" maps relative paths to file texts`);
  }
}

/** Reads and checks one case file. Throws with the file, case and field on anything malformed. */
export function loadComprehensionCase(file: string): ComprehensionCase {
  const item = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ComprehensionCase>;
  const where = `${file}${item.id ? ` (${item.id})` : ''}`;
  if (typeof item.id !== 'string' || !ID.test(item.id))
    throw new Error(`${where}: "id" must be lowercase words joined by -`);
  if (path.basename(file, '.json') !== item.id) throw new Error(`${where}: the file must be named <id>.json`);
  if (!CHANGE_KINDS.includes(item.change as ChangeKind))
    throw new Error(`${where}: "change" must be one of ${CHANGE_KINDS.join(', ')}`);
  for (const key of ['diffPath', 'title', 'description'] as const)
    if (typeof item[key] !== 'string' || !item[key].trim()) throw new Error(`${where}: "${key}" is required`);
  const diffPath = path.resolve(path.dirname(file), item.diffPath as string);
  if (!fs.existsSync(diffPath)) throw new Error(`${where}: no diff at ${diffPath}`);
  if (!Array.isArray(item.questions)) throw new Error(`${where}: "questions" must be a list`);
  if (item.questions.length < MIN_QUESTIONS || item.questions.length > MAX_QUESTIONS)
    throw new Error(`${where}: ask ${MIN_QUESTIONS}–${MAX_QUESTIONS} questions, not ${item.questions.length}`);
  const ids = new Set<string>();
  for (const [index, question] of item.questions.entries()) {
    const at = `${where}: question ${index + 1}${typeof question.id === 'string' ? ` (${question.id})` : ''}`;
    if (typeof question.id !== 'string' || !ID.test(question.id) || ids.has(question.id))
      throw new Error(`${at}: "id" must be unique`);
    ids.add(question.id);
    if (!(QUESTION_KINDS as readonly string[]).includes(question.kind))
      throw new Error(`${at}: "kind" must be one of ${QUESTION_KINDS.join(', ')}`);
    for (const key of ['question', 'expected'] as const)
      if (typeof question[key] !== 'string' || !question[key].trim()) throw new Error(`${at}: "${key}" is required`);
    if (
      question.acceptable !== undefined &&
      !(Array.isArray(question.acceptable) && question.acceptable.every((text) => typeof text === 'string'))
    )
      throw new Error(`${at}: "acceptable" must list strings`);
    checkFacts(at, question.keyFacts);
    if (question.needsContext !== undefined && typeof question.needsContext !== 'boolean')
      throw new Error(`${at}: "needsContext" must be true or false`);
    if (question.needsContext && !question.keyFacts?.length)
      throw new Error(`${at}: a question that needs context names its outside-diff facts as key facts`);
    if (question.crossFile !== undefined && typeof question.crossFile !== 'boolean')
      throw new Error(`${at}: "crossFile" must be true or false`);
    if (question.wrongFacts !== undefined) {
      if (!Array.isArray(question.wrongFacts) || !question.wrongFacts.every((pattern) => typeof pattern === 'string'))
        throw new Error(`${at}: "wrongFacts" must list patterns`);
      for (const pattern of question.wrongFacts) new RegExp(pattern, 'i');
    }
  }
  const missing = QUESTION_KINDS.filter((kind) => !item.questions?.some((question) => question.kind === kind));
  if (missing.length) throw new Error(`${where}: no question of kind ${missing.join(', ')}`);
  checkResearch(where, item.research);
  let previousDiffPath: string | undefined;
  if (item.previousDiffPath !== undefined) {
    if (typeof item.previousDiffPath !== 'string' || !item.previousDiffPath.trim()) throw new Error(`${where}: "previousDiffPath" must be a path`);
    previousDiffPath = path.resolve(path.dirname(file), item.previousDiffPath);
    if (!fs.existsSync(previousDiffPath)) throw new Error(`${where}: no diff at ${previousDiffPath}`);
    if (typeof item.push !== 'string' || !ID.test(item.push)) throw new Error(`${where}: an update case names its "push"`);
    if (item.scale !== undefined && item.scale !== 'large') throw new Error(`${where}: "scale" is "large" or absent`);
  }
  return { ...(item as ComprehensionCase), diffPath, ...(previousDiffPath ? { previousDiffPath } : {}) };
}

/** Every case in a folder, sorted by id. */
export function loadComprehensionCases(dir = DEFAULT_CASES_DIR): ComprehensionCase[] {
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort();
  if (!files.length) throw new Error(`${dir}: no case files`);
  return files.map((name) => loadComprehensionCase(path.join(dir, name)));
}

/** The case's diff, with Windows line ends made Unix. */
export function caseDiff(item: ComprehensionCase): string {
  return fs.readFileSync(item.diffPath, 'utf8').replace(/\r\n/g, '\n');
}

/** An update case's first push. Throws for a case without one. */
export function casePreviousDiff(item: ComprehensionCase): string {
  if (!item.previousDiffPath) throw new Error(`${item.id} is not an update case: it has no "previousDiffPath"`);
  return fs.readFileSync(item.previousDiffPath, 'utf8').replace(/\r\n/g, '\n');
}

/** How many hunks the case's diff parses into; the pipeline plans over them. */
export function caseHunkCount(item: ComprehensionCase): number {
  return buildIndexedHunks(caseDiff(item), {}, {}).length;
}

/**
 * The Brief comparison's extra questions (`BRIEF_QUESTIONS_FILE`): by case id, impact questions only, checked as a case's
 * questions are. Throws on anything malformed, an unknown case or an id a case already uses.
 */
export function loadBriefQuestions(
  cases: readonly ComprehensionCase[],
  file = BRIEF_QUESTIONS_FILE
): Map<string, ComprehensionQuestion[]> {
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${file}: not a JSON object`);
  const byCase = new Map<string, ComprehensionQuestion[]>();
  for (const [id, list] of Object.entries(value as Record<string, unknown>)) {
    const item = cases.find((entry) => entry.id === id);
    if (!item) continue;
    if (!Array.isArray(list) || !list.length) throw new Error(`${file} (${id}): list its questions`);
    const ids = new Set(item.questions.map((question) => question.id));
    const questions = list.map((raw: unknown, index) => {
      const question = raw as ComprehensionQuestion;
      const at = `${file} (${id}): question ${index + 1}`;
      if (!question || typeof question !== 'object') throw new Error(`${at}: not an object`);
      if (typeof question.id !== 'string' || !ID.test(question.id) || ids.has(question.id))
        throw new Error(`${at}: "id" must be unique within the case`);
      ids.add(question.id);
      if (!(BRIEF_ONLY_KINDS as readonly string[]).includes(question.kind))
        throw new Error(`${at}: "kind" must be one of ${BRIEF_ONLY_KINDS.join(', ')}`);
      for (const key of ['question', 'expected'] as const)
        if (typeof question[key] !== 'string' || !question[key].trim()) throw new Error(`${at}: "${key}" is required`);
      checkFacts(at, question.keyFacts);
      return question;
    });
    byCase.set(id, questions);
  }
  return byCase;
}

/** The Brief comparison's questions for a case: its own high-level ones, then its impact questions. */
export function briefQuestionSet(
  item: ComprehensionCase,
  extra: ReadonlyMap<string, readonly ComprehensionQuestion[]>
): ComprehensionQuestion[] {
  return [
    ...item.questions.filter((question) => HIGH_LEVEL_KINDS.includes(question.kind)),
    ...(extra.get(item.id) ?? []),
  ];
}

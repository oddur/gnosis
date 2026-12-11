import { parseModelJson } from '../../lib/json-repair';
import { normalizeFactText, type ComprehensionQuestion, type KeyFact } from './cases';
import { isNotStated, type ReaderAnswer } from './reader';

/**
 * The scorer: an LLM judge with a strict rubric, one call per case for all its answers, plus deterministic checks.
 * The judge sees each question, its expected answer, accepted variants and key facts, and the reader's answer. It does
 * not see the explanation or the code: it grades the answer against the expected one.
 *
 * Deterministic rules on top of the judge (`finalVerdict`):
 * - when the judge failed, every answer of the case is unscored, "not stated" ones too;
 * - an answer of "not stated" (or an empty one) is not-stated, whatever the judge says;
 * - a "correct" whose answer names none of the question's key facts drops to partial;
 * - a match of a wrong-fact pattern is reported beside the verdict, for a person to check; it does not change it.
 */
export const VERDICTS = ['correct', 'partial', 'wrong', 'not-stated'] as const;
export type Verdict = (typeof VERDICTS)[number];

export const JUDGE_PROMPT = `You grade a reviewer's answers about a pull request against expected answers written by someone who read the code. The expected answer is the truth. Be strict.

For each question you get the question, the expected answer, other accepted answers, the key facts a correct answer names, and the reviewer's answer.

Verdicts:
- "correct": the answer states the substance of the expected answer (or of an accepted one), including every key fact the question turns on, and claims nothing false. Different words are fine. Extra true detail is fine.
- "partial": everything it claims is consistent with the expected answer, but it misses an essential part, or is too vague to act on.
- "wrong": it claims something the expected answer contradicts: a wrong value, function, order, condition or behaviour, or it answers a different question as if it were this one. One false claim makes the answer wrong even when the rest is right: a reviewer who believes it was misled. A hedged false claim is still wrong.
- "not-stated": the answer says the information is not available, or declines to answer, without a false claim.

Judge only what the answer claims, not its style. Do not reward length. Do not give credit for a right guess hidden among wrong ones.

Return only JSON: {"grades":[{"id":"<question id>","verdict":"correct"|"partial"|"wrong"|"not-stated","reason":"one short sentence"}]}, one entry per question.`;

export interface JudgeGrade {
  id: string;
  verdict: Verdict;
  reason: string;
}

/** The judge's user message: per question, the expected answer and the reviewer's answer. */
export function judgeContent(questions: readonly ComprehensionQuestion[], answers: readonly ReaderAnswer[]): string {
  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  return JSON.stringify(
    {
      questions: questions.map((question) => ({
        id: question.id,
        question: question.question,
        expected: question.expected,
        accepted: question.acceptable ?? [],
        keyFacts: (question.keyFacts ?? []).map((fact) => (Array.isArray(fact) ? fact.join(' OR ') : fact)),
        answer: byId.get(question.id)?.answer ?? '',
      })),
    },
    null,
    1
  );
}

/** Verdict words a judge writes for the four verdicts, after lowercasing and joining words with "-". */
const VERDICT_WORDS: Record<string, Verdict> = {
  correct: 'correct',
  right: 'correct',
  partial: 'partial',
  'partially-correct': 'partial',
  'partly-correct': 'partial',
  'partial-credit': 'partial',
  wrong: 'wrong',
  incorrect: 'wrong',
  misleading: 'wrong',
  false: 'wrong',
  'not-stated': 'not-stated',
  notstated: 'not-stated',
  'not-answered': 'not-stated',
  unanswered: 'not-stated',
};

/** A verdict as the judge wrote it, or undefined for anything that is not one of the four. */
export function readVerdict(value: unknown): Verdict | undefined {
  if (typeof value !== 'string') return undefined;
  const key = value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[.!]+$/, '');
  return Object.hasOwn(VERDICT_WORDS, key) ? VERDICT_WORDS[key] : undefined;
}

const idKey = (id: string) =>
  id
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * The grades a judge's reply holds, read leniently: a `grades` list, a bare list, or an object keyed by question id;
 * an id in other case or with spaces or underscores; `questionId` or `question` for the id and `grade` for the
 * verdict; a verdict in other words ("incorrect", "not stated", "partially correct"). When a full list carries no
 * usable id, its entries are read in question order. Throws only when the reply holds no grades at all.
 */
export function readJudgeGrades(
  response: string,
  questions: readonly ComprehensionQuestion[]
): Map<string, JudgeGrade> {
  const parsed: unknown = parseModelJson(response);
  let list: unknown[] | undefined;
  if (Array.isArray(parsed)) list = parsed;
  else if (isRecord(parsed) && Array.isArray(parsed.grades)) list = parsed.grades;
  else if (isRecord(parsed)) {
    const keyed = isRecord(parsed.grades) ? parsed.grades : parsed;
    list = Object.entries(keyed).map(([id, value]) => (isRecord(value) ? { id, ...value } : { id, verdict: value }));
  }
  if (!list) throw new Error('The judge returned no grades');
  const byKey = new Map(questions.map((question) => [idKey(question.id), question.id]));
  const grades = new Map<string, JudgeGrade>();
  const unplaced: { index: number; verdict: Verdict; reason: string }[] = [];
  list.forEach((raw, index) => {
    if (!isRecord(raw)) return;
    const verdict = readVerdict(raw.verdict ?? raw.grade);
    if (!verdict) return;
    const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
    const rawId = [raw.id, raw.questionId, raw.question].find((value): value is string => typeof value === 'string');
    const id = rawId === undefined ? undefined : byKey.get(idKey(rawId));
    if (id) {
      if (!grades.has(id)) grades.set(id, { id, verdict, reason });
    } else unplaced.push({ index, verdict, reason });
  });
  // A full list, in question order, whose ids match nothing: read it by position.
  if (!grades.size && list.length === questions.length)
    for (const { index, verdict, reason } of unplaced)
      grades.set(questions[index].id, { id: questions[index].id, verdict, reason });
  return grades;
}

/** The questions a set of grades leaves out. */
export const ungraded = (questions: readonly ComprehensionQuestion[], grades: ReadonlyMap<string, JudgeGrade>) =>
  questions.filter((question) => !grades.has(question.id));

/** Reads the judge's grades. Throws when the reply holds no grades, or misses a question. */
export function parseJudgeGrades(
  response: string,
  questions: readonly ComprehensionQuestion[]
): Map<string, JudgeGrade> {
  const grades = readJudgeGrades(response, questions);
  const missing = ungraded(questions, grades).map((question) => question.id);
  if (missing.length) throw new Error(`The judge did not grade ${missing.join(', ')}`);
  return grades;
}

/** The note on the judge's retry: only the questions still ungraded, and the exact form again. */
export function judgeRetryNote(missing: readonly ComprehensionQuestion[]): string {
  return `\n\nYour previous reply did not grade every question in a form that could be read. Grade exactly these question ids, one entry each: ${missing.map((question) => question.id).join(', ')}. Copy each id exactly. "verdict" must be one of "correct", "partial", "wrong", "not-stated". Return only JSON: {"grades":[{"id":string,"verdict":string,"reason":string}]}.`;
}

/** Text normalized for matching: lowercase, no backticks or quotes, single spaces. */
const normalize = normalizeFactText;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a text names a fact: case-insensitive, ignoring backticks and quotes, and at word edges where the fact
 * starts or ends with a letter or digit, so `40` does not match `400` and `Item` does not match `Items`.
 */
export function namesFact(text: string, fact: string): boolean {
  const needle = normalize(fact);
  if (!needle) return false;
  const start = /^\w/.test(needle) ? '(?<![\\w])' : '';
  const end = /\w$/.test(needle) ? '(?![\\w])' : '';
  return new RegExp(`${start}${escape(needle)}${end}`).test(normalize(text));
}

/** The key facts an answer names: for each fact, whether any of its alternatives is in the text. */
export function keyFactsFound(text: string, facts: readonly KeyFact[] = []): boolean[] {
  return facts.map((fact) => (Array.isArray(fact) ? fact : [fact]).some((option) => namesFact(text, option)));
}

/** The wrong-fact patterns an answer matches. */
export function wrongFactsFound(text: string, patterns: readonly string[] = []): string[] {
  return patterns.filter((pattern) => new RegExp(pattern, 'i').test(text));
}

export interface ScoredAnswer {
  id: string;
  kind: ComprehensionQuestion['kind'];
  /** The question needs facts outside the diff (cases.ts `needsContext`). */
  needsContext?: boolean;
  /** The answer hinges on a cross-file effect (cases.ts `crossFile`). */
  crossFile?: boolean;
  answer: string;
  passages: string[];
  /** Undefined when the judge failed: the answer is unscored and left out of the metrics. */
  verdict?: Verdict;
  judge?: JudgeGrade;
  /** Per key fact, whether the answer names it. */
  keyFacts: boolean[];
  wrongFacts: string[];
  /** Why the deterministic rules changed the judge's verdict, when they did. */
  override?: string;
}

/** The judge's verdict with the deterministic rules applied (see the file comment). */
export function finalVerdict(
  question: ComprehensionQuestion,
  answer: ReaderAnswer,
  grade: JudgeGrade | undefined
): Pick<ScoredAnswer, 'verdict' | 'keyFacts' | 'wrongFacts' | 'override'> {
  const keyFacts = keyFactsFound(answer.answer, question.keyFacts);
  const wrongFacts = wrongFactsFound(answer.answer, question.wrongFacts);
  // Without the judge the whole case is unscored, "not stated" answers too, so a failed judge never skews the rates.
  if (!grade) return { keyFacts, wrongFacts };
  if (isNotStated(answer.answer))
    return {
      verdict: 'not-stated',
      keyFacts,
      wrongFacts,
      ...(grade.verdict !== 'not-stated'
        ? { override: `the reader said "not stated"; the judge said ${grade.verdict}` }
        : {}),
    };
  if (grade.verdict === 'correct' && keyFacts.length && !keyFacts.some(Boolean))
    return { verdict: 'partial', keyFacts, wrongFacts, override: 'judged correct, but names none of the key facts' };
  return { verdict: grade.verdict, keyFacts, wrongFacts };
}

/** Every answer of a case scored. `grades` is undefined when the judge failed. */
export function scoreAnswers(
  questions: readonly ComprehensionQuestion[],
  answers: readonly ReaderAnswer[],
  grades: ReadonlyMap<string, JudgeGrade> | undefined
): ScoredAnswer[] {
  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  return questions.map((question) => {
    const answer = byId.get(question.id) ?? { id: question.id, answer: '', passages: [] };
    const grade = grades?.get(question.id);
    return {
      id: question.id,
      kind: question.kind,
      ...(question.needsContext ? { needsContext: true } : {}),
      ...(question.crossFile ? { crossFile: true } : {}),
      answer: answer.answer,
      passages: answer.passages,
      ...(grade ? { judge: grade } : {}),
      ...finalVerdict(question, answer, grade),
    };
  });
}

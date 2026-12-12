import { parseModelJson } from '../../lib/json-repair';
import type { ComprehensionQuestion } from './cases';

/**
 * The reader: a model that answers a case's questions from the explanation's text alone, with no diff and no
 * repository (an isolated call, without tools). For each answer it names the passages it relied on, for the reading
 * cost. One call per case.
 */
export const NOT_STATED = 'not stated';

export const READER_PROMPT = `You are a code reviewer who has only an explanation of a pull request in front of you. You cannot see the diff, the code or the repository. Answer each question using only what the explanation says.

The explanation is Markdown cut into passages. Each passage starts with its id in brackets, such as [P3]. Code excerpts in it are real lines of the pull request.

Rules:
- Answer from the explanation only. Do not use general knowledge about how such code usually works, and do not guess.
- If the explanation does not say, answer exactly "${NOT_STATED}". Also answer "${NOT_STATED}" when you could only guess.
- You may combine facts the explanation states, and read what its code excerpts show.
- Keep each answer short: one to three sentences. Name the functions, values and conditions the explanation names.
- For each answer, list the ids of the passages you relied on, in reading order. List none for "${NOT_STATED}".

Return only JSON: {"answers":[{"id":"<question id>","answer":string,"passages":["P3"]}]}, one entry per question, in the order asked.`;

/** Added to the reader's message when its previous reply could not be read as JSON. */
export const READER_RETRY_NOTE = `\n\nYour previous reply was not valid JSON. Return only JSON in exactly this form: {"answers":[{"id":string,"answer":string,"passages":[string]}]}. Inside every string, escape double quotes as \\" and line breaks as \\n.`;

export interface ReaderAnswer {
  id: string;
  answer: string;
  passages: string[];
}

/** The reader's user message: the marked explanation, then the questions. */
export function readerContent(marked: string, questions: readonly ComprehensionQuestion[]): string {
  const list = questions.map((question) => `- ${question.id}: ${question.question}`).join('\n');
  return `<explanation>\n${marked}\n</explanation>\n\n<questions>\n${list}\n</questions>`;
}

/**
 * Reads the reader's JSON. A question it skipped reads as "not stated" with no passages; passage ids are kept as
 * written (P-numbers) and checked when the cost is computed. Throws when the reply holds no answers list.
 */
export function parseReaderAnswers(response: string, questions: readonly ComprehensionQuestion[]): ReaderAnswer[] {
  const parsed: unknown = parseModelJson(response);
  const list =
    parsed && typeof parsed === 'object' && Array.isArray((parsed as { answers?: unknown }).answers)
      ? (parsed as { answers: unknown[] }).answers
      : undefined;
  if (!list) throw new Error('The reader returned no "answers" list');
  const byId = new Map<string, ReaderAnswer>();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string' || byId.has(item.id)) continue;
    const passages = Array.isArray(item.passages)
      ? item.passages
          .filter((id): id is string => typeof id === 'string' && /^P\d+$/i.test(id.trim()))
          .map((id) => id.trim().toUpperCase())
      : [];
    byId.set(item.id, { id: item.id, answer: typeof item.answer === 'string' ? item.answer.trim() : '', passages });
  }
  return questions.map((question) => byId.get(question.id) ?? { id: question.id, answer: NOT_STATED, passages: [] });
}

/** Whether an answer says the explanation does not say (or is empty). */
export function isNotStated(answer: string): boolean {
  const text = answer
    .trim()
    .toLowerCase()
    .replace(/^["'`]+|["'`.]+$/g, '');
  return !text || text === NOT_STATED || /^not stated\b/.test(text);
}

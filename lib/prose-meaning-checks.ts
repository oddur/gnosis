/**
 * Deterministic meaning checks for model edits of finished explanation prose (the text check in
 * lib/review-refinement.ts and the grounding rewrite in lib/explanation-grounding-pass.ts). Rewording can quietly change
 * what a sentence claims: "should" becomes "must", an "unless" or "by default" goes, a "not" appears, "usually" becomes
 * "always", a number changes. These checks catch that and fail closed: the caller keeps the original text.
 *
 * Both steps may delete whole sentences, so the checks look only at sentences that were reworded, never at ones removed
 * outright. Alignment (`alignSentences`):
 * 1. Sentences are Markdown lines, list items, headings and table rows, split again at sentence ends. Each knows its
 *    paragraph (a blank-line block) and its place in it. Fenced blocks are left out: the steps keep them byte-for-byte.
 * 2. A sentence that is the same, byte for byte apart from spacing, on both sides is unchanged and set aside.
 * 3. Each remaining edited sentence links to the original sentence or sentences most like it, by shared content words
 *    (stemmed, stop words and the checked words left out; code spans count as words). Similarity is the shared share of
 *    the smaller sentence, so a sentence split in two still links both halves to its original. A link needs at least
 *    two shared words (or every word of a one-word sentence) and a similarity of 0.3. Ties link to every tied original.
 * 4. An original sentence not linked yet links to an edited sentence that holds at least 0.6 of its content words, and
 *    at least two (or all) of them that the originals already linked there lack: it was merged in. An original whose
 *    words the better match already covers was removed, so deleting a short sentence beside a reworded one passes.
 * 5. An edited sentence still unlinked, in a paragraph that lost an original sentence, links to the lost one at the same
 *    place in the paragraph, or the nearest ones: a rewording that shares no words is still a rewording. The paragraph
 *    is the original one its other sentences came from, else the one at the same index.
 * 6. Linked sentences form groups (connected components). Each group's edited side is checked against its original
 *    side. An original sentence in no group was removed; an edited sentence in no group is new.
 * Ambiguity resolves towards linking: linked sentences get the strict comparison, and a false link only keeps the
 * original text.
 *
 * Both production steps use `narrow`: they exist to correct and narrow claims. Per group:
 * - Negation (not, never, without, no, no longer, nothing, none, nobody, neither, nor, n't, "fails to") is one class.
 *   A group is negated when any of its sentences holds one, and that polarity never changes, in either mode:
 *   "expires" → "does not expire" and "Every entry is cached" → "Nothing is cached" flip the claim. The count and the
 *   words may change: "no" → "without", "not" → "none", and "without A or B" → "does not A. It does not B." keep it.
 *   A group linked by shared words (steps 3 and 4) may not end with fewer negated clauses either: "does not retry and
 *   does not log" → "does not retry and logs" is refused. Clauses split at commas, "and", "but", "or" and "nor", and a
 *   clause after "or" or "nor" carries the negation before it, so "neither A nor B" and "without A or B" count two. A
 *   sentence linked by position alone (step 5) keeps the polarity of the lost sentence it replaces.
 * - Modal words (should, must, can, may, will, might, could, would, shall, each with its negated form, and "need
 *   not"). `preserve`: the multiset is unchanged. `narrow`: a modal may get weaker, never stronger. Plain: an assertion
 *   with no modal and must, shall, will > should > can, could, may, might, would. Negated: an assertion with no modal
 *   and cannot, must not, shall not, will not > should not, could not, would not > may not, might not, need not. A
 *   sentence with no modal is an assertion, as strong as "must", so adding a weaker modal ("fails" → "may fail") passes.
 *   Dropping a modal from a kept sentence ("may fail" → "fails") strengthens it and is refused. One exception: a
 *   "could not" may become a new explicit past negation ("did not", "failed to", "was not able to"), one the original
 *   did not have, because the past inability already says it did not happen. A plain "could" stays: "could return" →
 *   "returned" is stronger.
 * - Hedges (usually, often, typically, generally, likely, probably, sometimes; "may" is the modal check's) and
 *   strengtheners (always, every, all, any, guaranteed). `preserve`: every count stays the same. `narrow`: no hedge may go, and a strengthener may be
 *   added only when the source prose uses it.
 * - Conditions (only, unless, if, when, except, "by default"). `preserve`: every count stays the same. `narrow`: none
 *   may go; if, when, unless and "by default" may be added; "only" and "except" only when the source prose uses them.
 *   If, when, whenever, "each time" and "every time" are one class, counted together: "if X" → "when X" passes.
 *   "before", "after", "once" and "then" are not in it: "when X" → "before X" changes when the claim holds.
 * - Numbers: each number on the edited side matches one on the original side, or appears in the sources on a line that
 *   shares a content word with the group. Swapping two numbers between claims is refused.
 * A new sentence may use a modal, condition, negation or strengthener word only when the original text or the prose of
 * the sources holds it: findings, context text, and comments or docs in the diff, not code. In narrow mode a condition
 * of the if-when class passes when they hold any word of that class; a negation needs its own word.
 * Across the whole edit: every number (integers, decimals, signs, durations and versions, normalised) must appear in the
 * original text, the added or unchanged diff lines, the context or the findings. Deleted lines hold stale values and do
 * not count. Numbers in code spans are left to the grounding check, which traces code values.
 *
 * Known gaps: the checks read words, not syntax. They don't see what a negation scopes over, nor a second negated clause
 * in a group that is already negated, nor negation carried by other words ("lacks", "excluded", "need not share" →
 * "can have different", which is refused), synonyms outside the lists ("rarely", "seldom", "most", "few", "certainly"),
 * numbers written as words ("three"), or "will" and "can" as nouns.
 * "May" the month is recognised only before a day number or after "in"; "no" is skipped only before a hyphen ("no-op")
 * or as an answer ("No."). A false refusal keeps the original text, so these lean towards keeping text.
 */

export type MeaningIssue = 'modal' | 'condition' | 'negation' | 'hedge' | 'number';
export interface MeaningProblem {
  issue: MeaningIssue;
  /** A short description for logs, such as "should → must". */
  detail: string;
}
/** `preserve`: the edit must keep meaning exactly. `narrow`: it may narrow a claim (both production steps). */
export type MeaningMode = 'preserve' | 'narrow';

const MODALS = ['should', 'must', 'can', 'may', 'will', 'might', 'could', 'would', 'shall'] as const;
const MODAL_SET = new Set<string>(MODALS);
const ASSERTION = 3;
const STRENGTH: Record<string, number> = {
  must: 3,
  shall: 3,
  will: 3,
  should: 2,
  can: 1,
  could: 1,
  may: 1,
  might: 1,
  would: 1,
};
const CONDITION_WORDS = ['unless', 'only', 'if', 'when', 'whenever', 'except'] as const;
const CONDITION_PHRASES = ['by default', 'each time', 'every time'] as const;
const CONDITIONS = [...CONDITION_WORDS, ...CONDITION_PHRASES] as const;
const CONDITION_SET = new Set<string>(CONDITION_WORDS);
/** Conditions with the same logic, counted as one: "if X" and "when X" read the same in this prose. */
const WHEN_CLASS = new Set<string>(['if', 'when', 'whenever', 'each time', 'every time']);
const NEGATIONS = new Set(['not', 'never', 'without', 'no', 'nothing', 'none', 'nobody', 'neither', 'nor']);
/** Negated modals' strengths: "cannot" and "must not" refuse outright; "may not" only hedges. */
const NEG_STRENGTH: Record<string, number> = {
  must: 3,
  can: 3,
  shall: 3,
  will: 3,
  should: 2,
  could: 2,
  would: 2,
  may: 1,
  might: 1,
  need: 1,
};
// "may" is a hedge too, but the modal check already guards it: it may not go, nor turn into "must", and "can" in its
// place is the same strength.
const HEDGES = new Set(['usually', 'often', 'typically', 'generally', 'likely', 'probably', 'sometimes']);
const STRENGTHENERS = ['always', 'every', 'all', 'any', 'guaranteed'] as const;
const STRENGTHENER_SET = new Set<string>(STRENGTHENERS);
/** Conditions that narrow a claim only when the source says so. */
const SOURCED_CONDITIONS = new Set(['only', 'except']);

const STOP_WORDS = new Set(
  'a about after again all also an and any are as at be been before being both but by did do does doing for from had has have having he her here hers him his how i in into is it its itself just me more most my of off on once or other our out over own same she so some such than that the their them then there these they this those through to too under until up very was we were what where which while who whom why with you your yet'.split(
    ' '
  )
);

interface Sentence {
  /** Spacing-normalised text, to spot unchanged sentences. */
  key: string;
  /** Prose words for the modal and condition checks: code spans, links and markers removed, lower case. */
  prose: string;
  /** Content words for alignment. */
  tokens: Set<string>;
  numbers: NumberToken[];
  paragraph: number;
  position: number;
}

const FENCE = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm;
/** Markdown that is not prose: term markers keep their shown text, links their text, references go. */
function plainMarkdown(text: string): string {
  return text
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, (_, id: string) => id.replace(/[-_]/g, ' '))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[(?:[FS]\d+(?:\s*,\s*[FS]?\d+)*)\]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[’‘]/g, "'");
}
const CODE_SPAN = /(`+)([^`]*?)\1/g;
const withoutCode = (text: string) => text.replace(CODE_SPAN, ' ');
/** The text of a Markdown section the checks read: no fences, code spans, markers or links. */
const proseOf = (markdown: string) =>
  withoutCode(plainMarkdown(markdown.replace(FENCE, '\n').replace(/^\s*\d+[.)]\s+/gm, '')));

function stem(word: string): string {
  for (const suffix of ['ing', 'ed', 'es', 's'])
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) return word.slice(0, -suffix.length);
  return word;
}

function contentTokens(line: string): Set<string> {
  const code = [...line.matchAll(CODE_SPAN)].map((match) => match[2].toLowerCase());
  const tokens = withoutCode(line)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(
      (word) =>
        word.length >= 3 &&
        !STOP_WORDS.has(word) &&
        !MODAL_SET.has(word) &&
        !CONDITION_SET.has(word) &&
        !NEGATIONS.has(word) &&
        !HEDGES.has(word) &&
        !STRENGTHENER_SET.has(word)
    )
    .map(stem);
  return new Set([...tokens, ...code.filter(Boolean)]);
}

function parseSentences(markdown: string): Sentence[] {
  const out: Sentence[] = [];
  let paragraph = 0;
  let position = 0;
  for (const raw of markdown.replace(FENCE, '\n\n').split('\n')) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, '')
      .replace(/\|/g, ' ')
      .trim();
    if (!line) {
      if (position) [paragraph, position] = [paragraph + 1, 0];
      continue;
    }
    for (const part of line.split(/(?<=[.!?][)"'\]*_]*)\s+(?=[A-Z0-9`"'([*_])/)) {
      if (!/[\p{L}\p{N}]/u.test(part)) continue;
      const plain = plainMarkdown(part.trim());
      out.push({
        key: part.replace(/\s+/g, ' ').trim(),
        prose: withoutCode(plain).toLowerCase(),
        tokens: contentTokens(plain),
        numbers: numbers(withoutCode(plain)),
        paragraph,
        position: position++,
      });
    }
  }
  return out;
}

/** Markdown lines (headings, list items, table rows, paragraphs), split again at sentence ends. Fenced blocks excluded. */
export function splitSentences(markdown: string): string[] {
  return parseSentences(markdown).map((s) => s.key);
}

/** Lower-case words with contractions expanded: "can't" and "cannot" read "can not", "shouldn't" reads "should not". */
function words(prose: string): string[] {
  return (
    prose
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      // Not negations: an answer ("No." or "No,") and a compound ("no-op").
      .replace(/(^\s*|[.!?]\s+)no(?=[.,!](?:\s|$))/g, '$1')
      .replace(/\bno-(?=[a-z])/g, 'no')
      // Not a modal: the month, before a day number or after "in".
      .replace(/\bin may\b/g, 'in maymonth')
      .replace(/\bmay(?=\s+\d)/g, 'maymonth')
      .replace(/\bfail(?:s|ed|ing)? to\b/g, 'not')
      .replace(/\bcan'?t\b|\bcannot\b/g, 'can not')
      .replace(/\bwon'?t\b/g, 'will not')
      .replace(/\bshan'?t\b/g, 'shall not')
      .replace(/\b([a-z]+)n't\b/g, '$1 not')
      .split(/[^a-z]+/)
      .filter(Boolean)
  );
}

/** Each modal in order, as "should" or "should not"; "need" counts only as "need not". */
function modals(prose: string): string[] {
  const list = words(prose);
  const out: string[] = [];
  list.forEach((word, index) => {
    const negated = list[index + 1] === 'not';
    if (MODAL_SET.has(word) || (word === 'need' && negated)) out.push(negated ? `${word} not` : word);
  });
  return out;
}

function conditionCounts(prose: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const word of words(prose)) if (CONDITION_SET.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  const spaced = words(prose).join(' ');
  for (const phrase of CONDITION_PHRASES) {
    const found = spaced.match(new RegExp(`\\b${phrase}\\b`, 'g'))?.length ?? 0;
    if (found) counts.set(phrase, found);
  }
  return counts;
}

const negationWords = (prose: string) => words(prose).filter((word) => NEGATIONS.has(word));
const hedgeWords = (prose: string) => words(prose).filter((word) => HEDGES.has(word));
/** "every time" is a condition ("whenever"), not a strengthener. */
const strengthenerWords = (prose: string) =>
  words(prose).filter(
    (word, index, list) => STRENGTHENER_SET.has(word) && !(word === 'every' && list[index + 1] === 'time')
  );
/**
 * Negated clauses in one sentence. Clauses split at commas, semicolons, colons, "and" and "but", and at "or" and "nor".
 * A clause after "or" or "nor" carries the negation before it: "without A or B" and "neither A nor B" are two negated
 * clauses, as are "does not A. It does not B.", so "does not retry and does not log" → "does not retry and logs" loses
 * one.
 */
function negatedClauses(prose: string): number {
  let count = 0;
  for (const sentence of prose.split(/[.!?]+(?=\s|$)/)) {
    let previous = false;
    for (const part of sentence
      .replace(/[,;:]|\b(?:and|but)\b/g, '|')
      .replace(/\b(?:or|nor)\b/g, '|~')
      .split('|')) {
      const negated: boolean = negationWords(part).length > 0 || (part.startsWith('~') && previous);
      if (negated && /[a-z]/.test(part)) count++;
      previous = negated;
    }
  }
  return count;
}
const total = (list: number[]) => list.reduce((sum, n) => sum + n, 0);
/** Explicit past negations that a past "could not" may become: "did not", "failed to", "was not able to". */
const pastNegations = (prose: string) =>
  prose.match(/\b(?:did(?:n't| not)|failed to|(?:was|were)(?:n't| not) able to)\b/g)?.length ?? 0;

function similarity(a: Set<string>, b: Set<string>): { shared: number; score: number } {
  let shared = 0;
  for (const token of a) if (b.has(token)) shared++;
  const smaller = Math.min(a.size, b.size);
  return { shared, score: smaller ? shared / smaller : 0 };
}

export interface SentenceGroup {
  original: number[];
  edited: number[];
}
/** Groups of reworded sentences, and the edited sentences that are new. Indices into `splitSentences` output. */
export function alignSentences(
  before: string,
  after: string
): { groups: SentenceGroup[]; added: number[]; removed: number[] } {
  const { groups, added, removed } = align(parseSentences(before), parseSentences(after));
  return { groups, added, removed };
}

interface Alignment {
  groups: SentenceGroup[];
  added: number[];
  removed: number[];
  /** The groups over shared-word links only (steps 3 and 4), and the links by position alone (step 5): [i, j]. */
  wordGroups: SentenceGroup[];
  positionLinks: [number, number][];
}
function align(a: Sentence[], b: Sentence[]): Alignment {
  // Unchanged sentences, one for one.
  const unchangedA = new Set<number>();
  const counterpart = new Map<number, number>();
  const byKey = new Map<string, number[]>();
  a.forEach((s, i) => byKey.set(s.key, [...(byKey.get(s.key) ?? []), i]));
  b.forEach((s, j) => {
    const match = byKey.get(s.key)?.shift();
    if (match === undefined) return;
    unchangedA.add(match);
    counterpart.set(j, match);
  });
  const openA = a.map((_, i) => i).filter((i) => !unchangedA.has(i));
  const openB = b.map((_, j) => j).filter((j) => !counterpart.has(j));
  const links: [number, number][] = [];
  const linkedA = new Set<number>();
  const linkedB = new Set<number>();
  const link = (i: number, j: number) => {
    links.push([i, j]);
    linkedA.add(i);
    linkedB.add(j);
  };
  for (const j of openB) {
    let best = 0;
    let tied: number[] = [];
    for (const i of openA) {
      const { shared, score } = similarity(a[i].tokens, b[j].tokens);
      const enough = shared > 0 && shared >= Math.min(2, a[i].tokens.size, b[j].tokens.size) && score >= 0.3;
      if (!enough) continue;
      if (score > best) [best, tied] = [score, [i]];
      else if (score === best) tied.push(i);
    }
    for (const i of tied) link(i, j);
  }
  const linkedTo = (j: number) => links.filter(([, k]) => k === j).map(([i]) => i);
  for (const i of openA) {
    if (linkedA.has(i) || !a[i].tokens.size) continue;
    for (const j of openB) {
      const { shared } = similarity(a[i].tokens, b[j].tokens);
      if (shared < Math.min(2, a[i].tokens.size) || shared / a[i].tokens.size < 0.6) continue;
      // Merged in only when it brings words the originals already linked here lack.
      const covered = new Set(linkedTo(j).flatMap((k) => [...a[k].tokens]));
      const novel = [...a[i].tokens].filter((token) => b[j].tokens.has(token) && !covered.has(token)).length;
      if (novel >= Math.min(2, a[i].tokens.size)) link(i, j);
    }
  }
  const wordLinks = links.length;
  // Step 5: an unlinked edited sentence in a paragraph that lost an original sentence takes its place.
  const votes = new Map<number, Map<number, number>>();
  const vote = (j: number, i: number) => {
    const tally = votes.get(b[j].paragraph) ?? new Map<number, number>();
    tally.set(a[i].paragraph, (tally.get(a[i].paragraph) ?? 0) + 1);
    votes.set(b[j].paragraph, tally);
  };
  for (const [j, i] of counterpart) vote(j, i);
  for (const [i, j] of links) vote(j, i);
  const lost = openA.filter((i) => !linkedA.has(i));
  for (const j of openB) {
    if (linkedB.has(j)) continue;
    const tally = votes.get(b[j].paragraph);
    const top = tally ? Math.max(...tally.values()) : 0;
    const paragraphs = tally ? [...tally].filter(([, count]) => count === top).map(([p]) => p) : [b[j].paragraph];
    const candidates = lost.filter((i) => paragraphs.includes(a[i].paragraph));
    if (!candidates.length) continue;
    const distance = (i: number) => Math.abs(a[i].position - b[j].position);
    const nearest = Math.min(...candidates.map(distance));
    for (const i of candidates) if (distance(i) === nearest) link(i, j);
  }
  const all = components(links, a.length, openA, openB);
  const byWords = components(links.slice(0, wordLinks), a.length, openA, openB);
  return { ...all, wordGroups: byWords.groups, positionLinks: links.slice(wordLinks) };
}

/** Connected components over the links: A indices as i, B indices as offset + j. */
function components(
  links: [number, number][],
  offset: number,
  openA: number[],
  openB: number[]
): { groups: SentenceGroup[]; added: number[]; removed: number[] } {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  for (const [i, j] of links) parent.set(find(i), find(offset + j));
  const linkedA = new Set(links.map(([i]) => i));
  const linkedB = new Set(links.map(([, j]) => j));
  const groups = new Map<number, SentenceGroup>();
  const group = (root: number) => {
    let g = groups.get(root);
    if (!g) groups.set(root, (g = { original: [], edited: [] }));
    return g;
  };
  for (const i of openA) if (linkedA.has(i)) group(find(i)).original.push(i);
  for (const j of openB) if (linkedB.has(j)) group(find(offset + j)).edited.push(j);
  return {
    groups: [...groups.values()],
    added: openB.filter((j) => !linkedB.has(j)),
    removed: openA.filter((i) => !linkedA.has(i)),
  };
}

const UNITS: [RegExp, number][] = [
  [/^(?:ms|msecs?|milliseconds?)$/, 1],
  [/^(?:s|secs?|seconds?)$/, 1000],
  [/^(?:m|mins?|minutes?)$/, 60_000],
  [/^(?:h|hrs?|hours?)$/, 3_600_000],
  [/^(?:d|days?)$/, 86_400_000],
  [/^(?:w|weeks?)$/, 604_800_000],
];
const NUMBER =
  /(?<![\p{L}\p{N}_.])(?:(?<=^|\s|\()([-−]))?(v?)(\d+(?:[_,]\d{3})*(?:\.\d+)*)(?:(\s?)(ms|msecs?|milliseconds?|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|weeks?|[smhdw]))?(?![\p{L}\p{N}_])/giu;
const VERSION_WORD = /\b(?:version|node|release|python|go|rust|api)\s*$/i;

function canonical(digits: string): string {
  const parts = digits.split('.');
  const integer = parts[0].replace(/^0+(?=\d)/, '');
  const fraction = (parts[1] ?? '').replace(/0+$/, '');
  return fraction ? `${integer}.${fraction}` : integer;
}

interface NumberToken {
  /** Normalised; a version keeps its raw digits. */
  value: string;
  /** The digits as written, separators removed. */
  raw: string;
  version: boolean;
  /** Milliseconds, for a duration. */
  ms?: string;
  /** "500s": a duration or a plural, so either reading is known. */
  plural?: boolean;
}
function numbers(text: string): NumberToken[] {
  const out: NumberToken[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const sign = match[1] ? '-' : '';
    const digits = match[3].replace(/[_,]/g, '');
    const version =
      match[2] !== '' ||
      digits.split('.').length > 2 ||
      VERSION_WORD.test(text.slice(Math.max(0, (match.index ?? 0) - 12), match.index));
    const raw = sign + digits;
    const value = version ? raw : sign + canonical(digits);
    const unit = match[5]?.toLowerCase();
    const factor = unit && !version ? UNITS.find(([pattern]) => pattern.test(unit))?.[1] : undefined;
    const token: NumberToken = { value, raw, version };
    if (factor) {
      token.ms = String(Math.round(Number(value) * factor * 1000) / 1000);
      if (unit === 's' && !match[4]) token.plural = true;
    }
    out.push(token);
  }
  return out;
}

/** What the sources hold, read once per edit call: the numbers they give, and the words their prose uses. */
export interface MeaningSources {
  values: Set<string>;
  durations: Set<string>;
  /** Modal, condition, negation, hedge and strengthener words their prose uses. */
  words: Set<string>;
  /** Each number's source lines, as their content words: a number supports a claim that shares a word with its line. */
  lines: Map<string, Set<string>[]>;
}
const emptySources = (): MeaningSources => ({
  values: new Set(),
  durations: new Set(),
  words: new Set(),
  lines: new Map(),
});

/** A number's keys in `values`: its value, its raw digits (not for a version) and its milliseconds. */
const knownKeys = (token: NumberToken) => [
  token.value,
  ...(token.version ? [] : [token.raw]),
  ...(token.ms ? [token.ms] : []),
];
/** The keys an edited number is known by. */
const lookupKeys = (token: NumberToken) =>
  token.ms ? [token.ms, ...(token.plural ? [token.value] : [])] : [token.value, ...(token.version ? [] : [token.raw])];

function addNumbers(known: MeaningSources, text: string, withLines = true) {
  for (const line of text.replace(/\[S\d+\]/g, ' ').split('\n')) {
    if (!/\d/.test(line)) continue;
    let tokens: Set<string> | undefined;
    for (const token of numbers(line)) {
      if (token.ms) known.durations.add(token.ms);
      for (const key of knownKeys(token)) {
        known.values.add(key);
        if (!withLines) continue;
        tokens ??= contentTokens(line);
        const list = known.lines.get(key) ?? [];
        if (list.length < 64) list.push(tokens);
        known.lines.set(key, list);
      }
    }
  }
}
function addWords(known: MeaningSources, prose: string) {
  const list = words(prose);
  for (const [index, word] of list.entries())
    if (
      !(word === 'every' && list[index + 1] === 'time') &&
      (MODAL_SET.has(word) ||
        CONDITION_SET.has(word) ||
        NEGATIONS.has(word) ||
        HEDGES.has(word) ||
        STRENGTHENER_SET.has(word))
    )
      known.words.add(word);
  const spaced = list.join(' ');
  for (const phrase of CONDITION_PHRASES) if (new RegExp(`\\b${phrase}\\b`).test(spaced)) known.words.add(phrase);
}

const DOC_FILE = /\.(?:md|mdx|markdown|txt|rst|adoc)\b/i;
/** A code line's comment, or nothing. */
function commentOf(line: string): string {
  const whole = /^\s*(?:\/\/+|\/\*+|\*+|#+|--|<!--)\s+(.*)$/.exec(line);
  if (whole) return whole[1];
  return /\s(?:\/\/|#)\s+(.*)$/.exec(line)?.[1] ?? '';
}

/** Diff text: deleted lines, hunk and file headers are skipped; doc files and comments are prose. */
function addDiff(known: MeaningSources, text: string, numbersToo: boolean) {
  let doc = false;
  for (const line of text.split('\n')) {
    if (/^(?:--- |\+\+\+ |diff --git )/.test(line)) {
      doc = DOC_FILE.test(line);
      continue;
    }
    if (line.startsWith('@@') || line.startsWith('-')) continue;
    const content = /^[+ ]/.test(line) ? line.slice(1) : line;
    if (numbersToo) addNumbers(known, content);
    addWords(known, doc ? content : commentOf(content));
  }
}

/** Code read beside the diff (file contents, a finding's cited lines): only comments are prose. */
function addCode(known: MeaningSources, text: string) {
  for (const line of text.split('\n')) addWords(known, commentOf(line));
}

/**
 * Top-level tagged sections in one pass: an opening tag starts a line, and its body runs to the next `</tag>`. Text
 * outside them, and an opening tag with no close, is untagged. Linear: a tag found unclosed is never searched again.
 */
function sections(text: string): { tag?: string; body: string }[] {
  const out: { tag?: string; body: string }[] = [];
  const open = /^<([a-z_]+)(?:\s[^>\n]*)?>/gm;
  const unclosed = new Set<string>();
  let at = 0;
  for (let match = open.exec(text); match; match = open.exec(text)) {
    const tag = match[1];
    const close = unclosed.has(tag) ? -1 : text.indexOf(`</${tag}>`, open.lastIndex);
    if (close < 0) {
      unclosed.add(tag);
      continue;
    }
    out.push({ body: text.slice(at, match.index) }, { tag, body: text.slice(open.lastIndex, close) });
    at = close + tag.length + 3;
    open.lastIndex = at;
  }
  out.push({ body: text.slice(at) });
  return out;
}
/**
 * Reads a step's evidence as the model was sent it. Numbers come from added and unchanged diff lines, context text and
 * the findings; the words a new sentence may use come from prose only: findings, context text, and comments or docs in
 * the diff. `<file_contents_before>` is stale and skipped. Untagged text is read as diff; inside `<context>` (the
 * grounding pass's context parts) untagged text is prose.
 */
export function meaningSources(evidence = ''): MeaningSources {
  const known = emptySources();
  readEvidence(known, evidence, 'diff');
  return known;
}
function readEvidence(known: MeaningSources, text: string, untagged: 'diff' | 'prose') {
  for (const { tag, body } of sections(text)) {
    if (tag === undefined) {
      if (untagged === 'diff') addDiff(known, body, true);
      else {
        addWords(known, body);
        addNumbers(known, body);
      }
    } else if (tag === 'context') readEvidence(known, body, 'prose');
    else if (tag === 'diff_hunks' || tag === 'full_diff') addDiff(known, body, true);
    else if (tag === 'file_contents_after' || tag === 'neighbor_files') addCode(known, body);
    else if (tag === 'research_findings' || tag === 'finding') {
      addNumbers(known, body);
      // A finding's claim and quoted web passages are prose; its cited lines are code.
      for (const line of body.split('\n')) {
        if (/^\s*(?:\[F\d+\]|")/.test(line)) addWords(known, line);
        else addCode(known, line);
      }
      // A finding with no cited path (`--- path`) is a claim: all prose.
      if (tag === 'finding' && !/^--- /m.test(body)) addWords(known, body);
    } else if (tag !== 'file_contents_before') {
      addWords(known, body);
      if (untagged === 'prose') addNumbers(known, body);
    }
  }
}

const tally = (list: string[]) => {
  const counts = new Map<string, number>();
  for (const item of list) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
};
const show = (before: string[], after: string[]) => `${before.join(', ') || 'none'} → ${after.join(', ') || 'none'}`;

function modalProblem(before: string[], after: string[], mode: MeaningMode, pastAfter = 0): string | undefined {
  if (mode === 'preserve') {
    const a = tally(before);
    const b = tally(after);
    for (const key of new Set([...a.keys(), ...b.keys()]))
      if ((a.get(key) ?? 0) !== (b.get(key) ?? 0)) return show(before, after);
    return undefined;
  }
  // Narrow: a "could not" the edit states as a new past negation ("did not", "failed to") is no longer a modal.
  let past = pastAfter;
  const kept = before.filter((modal) => !(modal === 'could not' && past > 0 && past--));
  if (kept.length < before.length) return modalProblem(kept, after, mode);
  // Per polarity: none dropped; added ones stand for assertions (strength 3), so the original side is padded with
  // them; then a matching where no modal gets stronger exists when the sorted strengths compare pairwise.
  for (const negated of [false, true]) {
    const pick = (list: string[]) =>
      list
        .filter((modal) => modal.endsWith(' not') === negated)
        .map((modal) => (negated ? NEG_STRENGTH : STRENGTH)[modal.split(' ')[0]])
        .sort((x, y) => y - x);
    const a = pick(before);
    const b = pick(after);
    if (b.length < a.length) return show(before, after);
    const padded = [...Array<number>(b.length - a.length).fill(ASSERTION), ...a];
    if (b.some((strength, index) => strength > padded[index])) return show(before, after);
  }
  return undefined;
}

function conditionProblem(
  before: Map<string, number>,
  after: Map<string, number>,
  mode: MeaningMode,
  sourceWords: Set<string>
): string | undefined {
  const sum = (counts: Map<string, number>) => [...WHEN_CLASS].reduce((n, word) => n + (counts.get(word) ?? 0), 0);
  for (const word of CONDITIONS) {
    // The if-when class is compared as one count, below, in narrow mode.
    if (mode === 'narrow' && WHEN_CLASS.has(word)) continue;
    const a = before.get(word) ?? 0;
    const b = after.get(word) ?? 0;
    if (b < a) return `lost "${word}"`;
    if (b > a && (mode === 'preserve' || (SOURCED_CONDITIONS.has(word) && !sourceWords.has(word))))
      return `added "${word}"`;
  }
  if (mode === 'narrow' && sum(after) < sum(before)) {
    const lost = [...WHEN_CLASS].find((word) => (after.get(word) ?? 0) < (before.get(word) ?? 0));
    return `lost "${lost}"`;
  }
  return undefined;
}

function hedgeProblem(proseA: string, proseB: string, mode: MeaningMode, sourceWords: Set<string>): string | undefined {
  const hedgesA = hedgeWords(proseA);
  const hedgesB = hedgeWords(proseB);
  const strongA = tally(strengthenerWords(proseA));
  const strongB = tally(strengthenerWords(proseB));
  if (mode === 'preserve') {
    const a = tally(hedgesA);
    const b = tally(hedgesB);
    for (const key of new Set([...a.keys(), ...b.keys()]))
      if ((a.get(key) ?? 0) !== (b.get(key) ?? 0)) return show(hedgesA, hedgesB);
    for (const key of new Set([...strongA.keys(), ...strongB.keys()]))
      if ((strongA.get(key) ?? 0) !== (strongB.get(key) ?? 0)) return `"${key}" count changed`;
    return undefined;
  }
  if (hedgesB.length < hedgesA.length) return show(hedgesA, hedgesB);
  for (const [word, count] of strongB)
    if (count > (strongA.get(word) ?? 0) && !sourceWords.has(word)) return `added "${word}"`;
  return undefined;
}

function sameNumber(edited: NumberToken, original: NumberToken): boolean {
  if (edited.ms)
    return (
      original.ms === edited.ms || original.value === edited.ms || (!!edited.plural && original.value === edited.value)
    );
  return (
    original.value === edited.value ||
    (!edited.version && !original.version && original.raw === edited.raw) ||
    original.ms === edited.value
  );
}

/** A number on the edited side that is not one of the group's own, nor on a source line about the same thing. */
function numberProblem(a: Sentence[], b: Sentence[], sources: MeaningSources): string | undefined {
  const own = a.flatMap((s) => s.numbers);
  const words = new Set([...a, ...b].flatMap((s) => [...s.tokens]));
  for (const token of b.flatMap((s) => s.numbers)) {
    const at = own.findIndex((original) => sameNumber(token, original));
    if (at >= 0) {
      own.splice(at, 1);
      continue;
    }
    const supported = lookupKeys(token).some((key) =>
      (sources.lines.get(key) ?? []).some((line) => [...line].some((word) => words.has(word)))
    );
    if (!supported) return `${token.value} moved from another claim`;
  }
  return undefined;
}

/**
 * Checks one edit of a text. Returns the first problem, or undefined when the edit keeps meaning. `sources` is what the
 * step's evidence holds (`meaningSources`), so a number or word the sources give is not new.
 */
export function checkProseMeaning(
  before: string,
  after: string,
  options: { sources?: MeaningSources; mode?: MeaningMode } = {}
): MeaningProblem | undefined {
  const mode = options.mode ?? 'preserve';
  const known = options.sources ?? emptySources();
  const original: MeaningSources = {
    values: new Set(known.values),
    durations: new Set(known.durations),
    words: new Set(known.words),
    lines: known.lines,
  };
  const beforeProse = proseOf(before);
  addNumbers(original, beforeProse, false);
  addWords(original, beforeProse);
  for (const token of numbers(proseOf(after))) {
    const isKnown = token.ms
      ? original.durations.has(token.ms) ||
        original.values.has(token.ms) ||
        (!!token.plural && original.values.has(token.value))
      : original.values.has(token.value) || (!token.version && original.values.has(token.raw));
    if (!isKnown) return { issue: 'number', detail: `new number ${token.value}` };
  }
  const a = parseSentences(before);
  const b = parseSentences(after);
  const { groups, added, wordGroups, positionLinks } = align(a, b);
  // Polarity, not counts: each group linked by shared words is negated or not on each side, and that never flips; nor
  // may it end with fewer negated clauses. A sentence that took a lost one's place by position alone keeps its polarity.
  for (const group of wordGroups) {
    const proseA = group.original.map((i) => a[i].prose);
    const proseB = group.edited.map((j) => b[j].prose);
    const negA = negationWords(proseA.join(' '));
    const negB = negationWords(proseB.join(' '));
    if (!negA.length !== !negB.length) return { issue: 'negation', detail: show(negA, negB) };
    const clausesA = total(proseA.map(negatedClauses));
    const clausesB = total(proseB.map(negatedClauses));
    if (clausesB < clausesA) return { issue: 'negation', detail: `negated clauses ${clausesA} → ${clausesB}` };
  }
  for (const [i, j] of positionLinks) {
    const negA = negationWords(a[i].prose);
    const negB = negationWords(b[j].prose);
    if (!negA.length !== !negB.length) return { issue: 'negation', detail: show(negA, negB) };
  }
  for (const group of groups) {
    const proseA = group.original.map((i) => a[i].prose).join(' ');
    const proseB = group.edited.map((j) => b[j].prose).join(' ');
    const past = Math.max(0, pastNegations(proseB) - pastNegations(proseA));
    const modal = modalProblem(modals(proseA), modals(proseB), mode, past);
    if (modal) return { issue: 'modal', detail: modal };
    const condition = conditionProblem(conditionCounts(proseA), conditionCounts(proseB), mode, known.words);
    if (condition) return { issue: 'condition', detail: condition };
    const hedge = hedgeProblem(proseA, proseB, mode, known.words);
    if (hedge) return { issue: 'hedge', detail: hedge };
    const number = numberProblem(
      group.original.map((i) => a[i]),
      group.edited.map((j) => b[j]),
      known
    );
    if (number) return { issue: 'number', detail: number };
  }
  for (const j of added) {
    const modal = modals(b[j].prose).find((word) => !original.words.has(word.split(' ')[0]));
    if (modal) return { issue: 'modal', detail: `new "${modal}"` };
    const anyWhen = mode === 'narrow' && [...WHEN_CLASS].some((word) => original.words.has(word));
    const condition = [...conditionCounts(b[j].prose).keys()].find(
      (word) => !original.words.has(word) && !(WHEN_CLASS.has(word) && anyWhen)
    );
    if (condition) return { issue: 'condition', detail: `new "${condition}"` };
    const negation = negationWords(b[j].prose).find((word) => !original.words.has(word));
    if (negation) return { issue: 'negation', detail: `new "${negation}"` };
    const strong = strengthenerWords(b[j].prose).find((word) => !original.words.has(word));
    if (strong) return { issue: 'hedge', detail: `new "${strong}"` };
  }
  return undefined;
}

/** The rejection reason a step reports; `meaningIssueOf` reads it back for counting. */
export function meaningRejection(problem: MeaningProblem): string {
  return `Edit changed meaning (${problem.issue}): ${problem.detail}`;
}
export function meaningIssueOf(reason: string): MeaningIssue | undefined {
  return /^Edit changed meaning \((modal|condition|negation|hedge|number)\)/.exec(reason)?.[1] as
    | MeaningIssue
    | undefined;
}

export type MeaningCounts = Partial<Record<MeaningIssue, number>>;
export const MEANING_ISSUES: readonly MeaningIssue[] = ['modal', 'condition', 'negation', 'hedge', 'number'];
export function addMeaningCounts(
  a: MeaningCounts | undefined,
  b: MeaningCounts | undefined
): MeaningCounts | undefined {
  if (!a && !b) return undefined;
  const out: MeaningCounts = { ...a };
  for (const [issue, count] of Object.entries(b ?? {}) as [MeaningIssue, number][])
    out[issue] = (out[issue] ?? 0) + count;
  return out;
}
export const meaningTotal = (counts: MeaningCounts | undefined) =>
  Object.values(counts ?? {}).reduce((sum, count) => sum + count, 0);

/**
 * Deterministic meaning checks for model edits of finished explanation prose (the text check in
 * lib/review-refinement.ts and the grounding rewrite in lib/explanation-grounding-pass.ts). Rewording can quietly change
 * what a sentence claims: "should" becomes "must", an "unless" or "by default" goes, a number changes. These checks catch
 * that and fail closed: the caller keeps the original text.
 *
 * Both steps may delete whole sentences, so the checks look only at sentences that were reworded, never at ones removed
 * outright. Alignment (`alignSentences`):
 * 1. Sentences are Markdown lines, list items, headings and table rows, split again at sentence ends. Fenced blocks are
 *    left out: the steps already keep them byte-for-byte.
 * 2. A sentence that is the same, byte for byte apart from spacing, on both sides is unchanged and set aside.
 * 3. Each remaining edited sentence links to the original sentence or sentences most like it, by shared content words
 *    (stemmed, stop words and the checked words left out; code spans count as words). Similarity is the shared share of
 *    the smaller sentence, so a sentence split in two still links both halves to its original. A link needs at least
 *    two shared words (or every word of a one-word sentence) and a similarity of 0.3. Ties link to every tied original.
 * 4. An original sentence not linked yet links to an edited sentence that holds at least 0.6 of its content words: its
 *    content survived, so it was merged or reworded, not removed.
 * 5. Linked sentences form groups (connected components). Each group's edited side is checked against its original
 *    side. An original sentence in no group was removed; an edited sentence in no group is new.
 * Ambiguity resolves towards linking: linked sentences get the strict comparison, and a false link only keeps the
 * original text.
 *
 * The checks, per group:
 * - Modal words (should, must, can, may, will, might, could, would, shall, each with its negated form). `preserve`: the
 *   multiset is unchanged. `narrow` (grounding): the same number with each polarity, and none stronger than the one it
 *   replaces (must, shall, will > should > can, could, may, might, would). Dropping a modal from a kept sentence is a
 *   strengthening ("may fail" → "fails"), so it is refused too.
 * - Condition words (unless, only, if, when, except, "by default", not, never, without): no count falls. One may be
 *   added: that narrows a claim.
 * A new sentence may use a modal or condition word only when the original text or the sources hold it.
 * Across the whole edit: every number (integers, decimals, durations and versions, normalised) must appear in the
 * original text or the sources. Numbers in code spans are left to the grounding check, which traces code values.
 */

export type MeaningIssue = 'modal' | 'condition' | 'number';
export interface MeaningProblem {
  issue: MeaningIssue;
  /** A short description for logs, such as "should → must". */
  detail: string;
}
/** `preserve`: the text check, which must keep meaning. `narrow`: the grounding rewrite, which may narrow a claim. */
export type MeaningMode = 'preserve' | 'narrow';

const MODALS = ['should', 'must', 'can', 'may', 'will', 'might', 'could', 'would', 'shall'] as const;
const MODAL_SET = new Set<string>(MODALS);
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
const CONDITION_WORDS = ['unless', 'only', 'if', 'when', 'except', 'not', 'never', 'without'] as const;
const CONDITIONS = [...CONDITION_WORDS, 'by default'] as const;
const CONDITION_SET = new Set<string>(CONDITION_WORDS);

const STOP_WORDS = new Set(
  'a about after again all also an and any are as at be been before being both but by did do does doing for from had has have having he her here hers him his how i in into is it its itself just me more most my no nor of off on once or other our out over own same she so some such than that the their them then there these they this those through to too under until up very was we were what where which while who whom why with you your yet'.split(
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

function stem(word: string): string {
  for (const suffix of ['ing', 'ed', 'es', 's'])
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) return word.slice(0, -suffix.length);
  return word;
}

function contentTokens(line: string): Set<string> {
  const code = [...line.matchAll(CODE_SPAN)].map((match) => match[2].toLowerCase());
  const words = withoutCode(line)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word) && !MODAL_SET.has(word) && !CONDITION_SET.has(word))
    .map(stem);
  return new Set([...words, ...code.filter(Boolean)]);
}

/** Markdown lines (headings, list items, table rows, paragraphs), split again at sentence ends. Fenced blocks excluded. */
export function splitSentences(markdown: string): string[] {
  const out: string[] = [];
  for (const raw of markdown.replace(FENCE, '\n').split('\n')) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, '')
      .replace(/\|/g, ' ')
      .trim();
    if (!line) continue;
    for (const part of line.split(/(?<=[.!?][)"'\]*_]*)\s+(?=[A-Z0-9`"'([*_])/))
      if (/[\p{L}\p{N}]/u.test(part)) out.push(part.trim());
  }
  return out;
}

function sentence(text: string): Sentence {
  const plain = plainMarkdown(text);
  return {
    key: text.replace(/\s+/g, ' ').trim(),
    prose: withoutCode(plain).toLowerCase(),
    tokens: contentTokens(plain),
  };
}

/** Lower-case words with contractions expanded: "can't" and "cannot" read "can not", "shouldn't" reads "should not". */
function words(prose: string): string[] {
  return prose
    .replace(/\bcan'?t\b|\bcannot\b/g, 'can not')
    .replace(/\bwon'?t\b/g, 'will not')
    .replace(/\bshan'?t\b/g, 'shall not')
    .replace(/\b([a-z]+)n't\b/g, '$1 not')
    .split(/[^a-z]+/)
    .filter(Boolean);
}

/** Each modal in order, as "should" or "should not". */
function modals(prose: string): string[] {
  const list = words(prose);
  const out: string[] = [];
  list.forEach((word, index) => {
    if (MODAL_SET.has(word)) out.push(list[index + 1] === 'not' ? `${word} not` : word);
  });
  return out;
}

function conditionCounts(prose: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const word of words(prose)) if (CONDITION_SET.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  const defaults = prose.match(/\bby default\b/g)?.length ?? 0;
  if (defaults) counts.set('by default', defaults);
  return counts;
}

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
  before: string[],
  after: string[]
): { groups: SentenceGroup[]; added: number[]; removed: number[] } {
  const a = before.map(sentence);
  const b = after.map(sentence);
  // Unchanged sentences, one for one.
  const unchangedA = new Set<number>();
  const unchangedB = new Set<number>();
  const byKey = new Map<string, number[]>();
  a.forEach((s, i) => byKey.set(s.key, [...(byKey.get(s.key) ?? []), i]));
  b.forEach((s, j) => {
    const match = byKey.get(s.key)?.shift();
    if (match === undefined) return;
    unchangedA.add(match);
    unchangedB.add(j);
  });
  const openA = a.map((_, i) => i).filter((i) => !unchangedA.has(i));
  const openB = b.map((_, j) => j).filter((j) => !unchangedB.has(j));
  const links: [number, number][] = [];
  const linkedA = new Set<number>();
  for (const j of openB) {
    let best = 0;
    let tied: number[] = [];
    for (const i of openA) {
      const { shared, score } = similarity(a[i].tokens, b[j].tokens);
      const enough = shared >= Math.min(2, a[i].tokens.size, b[j].tokens.size) && shared > 0 && score >= 0.3;
      if (!enough) continue;
      if (score > best) [best, tied] = [score, [i]];
      else if (score === best) tied.push(i);
    }
    for (const i of tied) {
      links.push([i, j]);
      linkedA.add(i);
    }
  }
  for (const i of openA) {
    if (linkedA.has(i) || !a[i].tokens.size) continue;
    for (const j of openB) {
      const { shared } = similarity(a[i].tokens, b[j].tokens);
      if (shared >= Math.min(2, a[i].tokens.size) && shared / a[i].tokens.size >= 0.6) links.push([i, j]);
    }
  }
  // Connected components over the links: A indices as i, B indices as a.length + j.
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  for (const [i, j] of links) parent.set(find(i), find(a.length + j));
  const groups = new Map<number, SentenceGroup>();
  const group = (root: number) => {
    let g = groups.get(root);
    if (!g) groups.set(root, (g = { original: [], edited: [] }));
    return g;
  };
  const inLink = new Set(links.flatMap(([i, j]) => [i, a.length + j]));
  for (const i of openA) if (inLink.has(i)) group(find(i)).original.push(i);
  for (const j of openB) if (inLink.has(a.length + j)) group(find(a.length + j)).edited.push(j);
  return {
    groups: [...groups.values()],
    added: openB.filter((j) => !inLink.has(a.length + j)),
    removed: openA.filter((i) => !inLink.has(i)),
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
  /(?<![\p{L}\p{N}_.])v?(\d+(?:[_,]\d{3})*(?:\.\d+)*)(?:\s?(ms|msecs?|milliseconds?|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|weeks?|[smhdw]))?(?![\p{L}\p{N}_])/giu;

function canonical(digits: string): string {
  const parts = digits.replace(/[_,]/g, '').split('.');
  const integer = parts[0].replace(/^0+(?=\d)/, '');
  if (parts.length > 2) return [integer, ...parts.slice(1)].join('.');
  const fraction = (parts[1] ?? '').replace(/0+$/, '');
  return fraction ? `${integer}.${fraction}` : integer;
}

interface NumberToken {
  value: string;
  /** Milliseconds, for a duration. */
  ms?: string;
}
function numbers(text: string): NumberToken[] {
  const out: NumberToken[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const value = canonical(match[1]);
    const unit = match[2]?.toLowerCase();
    const factor =
      unit && value.split('.').length <= 2 ? UNITS.find(([pattern]) => pattern.test(unit))?.[1] : undefined;
    out.push(factor ? { value, ms: String(Math.round(Number(value) * factor * 1000) / 1000) } : { value });
  }
  return out;
}

/** What the sources hold, read once per edit call: its numbers and words. */
export interface MeaningSources {
  values: Set<string>;
  durations: Set<string>;
  modals: Set<string>;
  conditions: Set<string>;
}
export function meaningSources(...texts: string[]): MeaningSources {
  const known: MeaningSources = { values: new Set(), durations: new Set(), modals: new Set(), conditions: new Set() };
  addKnown(known, texts.join('\n'), true);
  return known;
}
function addKnown(known: MeaningSources, text: string, raw: boolean) {
  const plain = raw ? text : withoutCode(plainMarkdown(text.replace(FENCE, '\n')));
  for (const token of numbers(plain)) {
    known.values.add(token.value);
    if (token.ms) {
      known.durations.add(token.ms);
      known.values.add(token.ms);
    }
  }
  const prose = plain.toLowerCase().replace(/[’‘]/g, "'");
  for (const modal of modals(prose)) known.modals.add(modal.split(' ')[0]);
  for (const word of conditionCounts(prose).keys()) known.conditions.add(word);
}

const tally = (list: string[]) => {
  const counts = new Map<string, number>();
  for (const item of list) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
};

function modalProblem(before: string[], after: string[], mode: MeaningMode): string | undefined {
  if (mode === 'preserve') {
    const a = tally(before);
    const b = tally(after);
    for (const key of new Set([...a.keys(), ...b.keys()]))
      if ((a.get(key) ?? 0) !== (b.get(key) ?? 0))
        return `${before.join(', ') || 'none'} → ${after.join(', ') || 'none'}`;
    return undefined;
  }
  // Narrow: per polarity, the same count, and a matching where no modal gets stronger (sorted pairwise comparison).
  for (const negated of [false, true]) {
    const pick = (list: string[]) =>
      list
        .filter((modal) => modal.endsWith(' not') === negated)
        .map((modal) => STRENGTH[modal.split(' ')[0]])
        .sort((x, y) => y - x);
    const a = pick(before);
    const b = pick(after);
    if (a.length !== b.length || b.some((strength, index) => strength > a[index]))
      return `${before.join(', ') || 'none'} → ${after.join(', ') || 'none'}`;
  }
  return undefined;
}

function conditionProblem(before: Map<string, number>, after: Map<string, number>): string | undefined {
  for (const word of CONDITIONS) if ((after.get(word) ?? 0) < (before.get(word) ?? 0)) return `lost "${word}"`;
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
  const known = options.sources ?? meaningSources();
  const original: MeaningSources = {
    values: new Set(known.values),
    durations: new Set(known.durations),
    modals: new Set(known.modals),
    conditions: new Set(known.conditions),
  };
  addKnown(original, before, false);
  for (const token of numbers(withoutCode(plainMarkdown(after.replace(FENCE, '\n'))))) {
    const isKnown = token.ms
      ? original.durations.has(token.ms) || original.values.has(token.ms)
      : original.values.has(token.value);
    if (!isKnown) return { issue: 'number', detail: `new number ${token.value}` };
  }
  const a = splitSentences(before).map(sentence);
  const b = splitSentences(after).map(sentence);
  const { groups, added } = alignSentences(
    a.map((s) => s.key),
    b.map((s) => s.key)
  );
  for (const group of groups) {
    const proseA = group.original.map((i) => a[i].prose).join(' ');
    const proseB = group.edited.map((j) => b[j].prose).join(' ');
    const modal = modalProblem(modals(proseA), modals(proseB), mode);
    if (modal) return { issue: 'modal', detail: modal };
    const condition = conditionProblem(conditionCounts(proseA), conditionCounts(proseB));
    if (condition) return { issue: 'condition', detail: condition };
  }
  for (const j of added) {
    const modal = modals(b[j].prose).find((word) => !original.modals.has(word.split(' ')[0]));
    if (modal) return { issue: 'modal', detail: `new "${modal}"` };
    const condition = [...conditionCounts(b[j].prose).keys()].find((word) => !original.conditions.has(word));
    if (condition) return { issue: 'condition', detail: `new "${condition}"` };
  }
  return undefined;
}

/** The rejection reason a step reports; `meaningIssueOf` reads it back for counting. */
export function meaningRejection(problem: MeaningProblem): string {
  return `Edit changed meaning (${problem.issue}): ${problem.detail}`;
}
export function meaningIssueOf(reason: string): MeaningIssue | undefined {
  return /^Edit changed meaning \((modal|condition|number)\)/.exec(reason)?.[1] as MeaningIssue | undefined;
}

export type MeaningCounts = Partial<Record<MeaningIssue, number>>;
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

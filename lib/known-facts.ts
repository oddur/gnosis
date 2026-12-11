import {
  codeSpans,
  creditsAuthor,
  FACT_PLACEHOLDER,
  marksExample,
  proseUnits,
  splitSentences,
  type FactSource,
} from './explanation-grounding';
import { pathFileKinds } from './file-kinds';
import { HUNK_TAGS, type HunkTag } from './hunk-tags';

/**
 * Known facts: what code already knows about a diff, so model prose never states a wrong count. Pure: no model calls,
 * no I/O. Three uses:
 * 1. The facts themselves, from data Gnosis already has (`computeKnownFacts`): files changed, added, removed and
 *    renamed, lines, test files (the shared test signal, lib/file-kinds.ts), modules or top-level folders, commits and
 *    the head SHA, code-class tag counts (lib/hunk-tags.ts) and sections.
 * 2. Placeholders: writers, the overview and the Brief may write `{{files_changed}}` from the fixed list in
 *    KNOWN_FACTS_DIRECTIVE instead of a number. Code fills them before the text is saved (`fillFactPlaceholders`). One
 *    code cannot fill stays, and the grounding pass removes its sentence (lib/explanation-grounding.ts), fail closed.
 * 3. A count check (`countClaims`, `checkCountClaims`): a bare count about the diff that is left in prose ("The PR
 *    changes 12 files") is compared with the facts. A mismatch is a grounding item: one rewrite, then the sentence
 *    goes. The grammar is narrow on purpose: a claim it cannot tie to the whole diff ("3 files in the fixture folder",
 *    "It reads 3 files") is left alone, and so is a domain count code cannot compute ("adds 3 endpoints").
 */

export interface KnownFactsInput {
  /** Every file the diff changes, as the PR reports them. */
  files: readonly {
    path: string;
    status: string;
    additions?: number;
    deletions?: number;
  }[];
  /** The files the explanation covers, when its filters leave some out: a count of either is right. */
  includedPaths?: readonly string[];
  /** Commits in the PR. Unknown for a working tree. */
  commits?: number;
  headSha?: string;
  /** The modules the dependency graph found, when there is one; top-level folders otherwise. */
  modules?: readonly string[];
  /** The primary code-class tag of every tagged hunk. */
  hunkTags?: readonly HunkTag[];
  /** Sections in the explanation. */
  sections?: number;
  /** Other section counts that are also right, such as the count with "Other changes". */
  sectionAlternatives?: readonly number[];
}

interface FileCounts {
  changed: number;
  added: number;
  removed: number;
  renamed: number;
  modified: number;
}

export interface KnownFacts {
  files: FileCounts;
  /** The same counts over the files the explanation covers, when that differs. */
  included?: FileCounts;
  lines: { added: number; removed: number };
  testFiles: { changed: number; added: number; removed: number };
  /** Modules from the dependency graph, else top-level folders. */
  modules: { names: string[]; source: 'graph' | 'folders' };
  /** Module or folder counts a writer can mean: top-level folders, with or without the root, every directory. */
  moduleCounts: number[];
  commits?: number;
  headSha?: string;
  /** Hunks per primary code-class tag; absent until the writers have tagged them. */
  tags?: Partial<Record<HunkTag, number>>;
  sections?: number;
  sectionCounts: number[];
}

const isAdded = (status: string) => status === 'added' || status === 'copied';
const isRemoved = (status: string) => status === 'deleted' || status === 'removed';

function fileCounts(files: readonly { status: string }[]): FileCounts {
  return {
    changed: files.length,
    added: files.filter((file) => isAdded(file.status)).length,
    removed: files.filter((file) => isRemoved(file.status)).length,
    renamed: files.filter((file) => file.status === 'renamed').length,
    modified: files.filter((file) => file.status === 'modified' || file.status === 'changed').length,
  };
}

const unique = (values: readonly number[]) => [...new Set(values)].sort((a, b) => a - b);

/** The facts, from the data at hand. Missing data leaves its fact unknown, never guessed. */
export function computeKnownFacts(input: KnownFactsInput): KnownFacts {
  const files = input.files;
  const tests = files.filter((file) => pathFileKinds(file.path).test.value);
  const included = input.includedPaths ? new Set(input.includedPaths) : undefined;
  const includedFiles = included ? files.filter((file) => included.has(file.path)) : files;
  const top = new Set(files.filter((file) => file.path.includes('/')).map((file) => file.path.split('/')[0]));
  const root = files.some((file) => !file.path.includes('/'));
  const dirs = new Set(
    files.map((file) => (file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : ''))
  );
  const graph = input.modules?.length ? [...new Set(input.modules)] : undefined;
  const tags: Partial<Record<HunkTag, number>> = {};
  for (const tag of input.hunkTags ?? []) tags[tag] = (tags[tag] ?? 0) + 1;
  const tagged = input.hunkTags ? { tags } : {};
  return {
    files: fileCounts(files),
    ...(included && includedFiles.length !== files.length ? { included: fileCounts(includedFiles) } : {}),
    lines: {
      added: files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
      removed: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
    },
    testFiles: {
      changed: tests.length,
      added: tests.filter((file) => isAdded(file.status)).length,
      removed: tests.filter((file) => isRemoved(file.status)).length,
    },
    modules: graph ? { names: graph, source: 'graph' } : { names: [...top].sort(), source: 'folders' },
    moduleCounts: unique([top.size, top.size + (root ? 1 : 0), dirs.size, ...(graph ? [graph.length] : [])]),
    ...(input.commits !== undefined && input.commits > 0 ? { commits: input.commits } : {}),
    ...(input.headSha && /^[0-9a-f]{7,64}$/i.test(input.headSha) ? { headSha: input.headSha } : {}),
    ...tagged,
    ...(input.sections !== undefined ? { sections: input.sections } : {}),
    sectionCounts: unique([
      ...(input.sections !== undefined ? [input.sections] : []),
      ...(input.sectionAlternatives ?? []),
    ]),
  };
}

// ── Placeholders ──────────────────────────────────────────────────────────────────

/** The fixed placeholder list: each name, and its value from the facts (undefined when code does not know it). */
const PLACEHOLDERS: Record<string, (facts: KnownFacts) => number | string | undefined> = {
  files_changed: (facts) => facts.files.changed,
  files_added: (facts) => facts.files.added,
  files_removed: (facts) => facts.files.removed,
  files_renamed: (facts) => facts.files.renamed,
  lines_added: (facts) => facts.lines.added,
  lines_removed: (facts) => facts.lines.removed,
  test_files_changed: (facts) => facts.testFiles.changed,
  test_files_added: (facts) => facts.testFiles.added,
  test_files_removed: (facts) => facts.testFiles.removed,
  modules_touched: (facts) => facts.modules.names.length,
  commits: (facts) => facts.commits,
  head_sha: (facts) => facts.headSha?.slice(0, 7),
  sections: (facts) => facts.sections,
  ...Object.fromEntries(
    HUNK_TAGS.map((tag) => [
      `hunks_tagged_${tag.id}`,
      (facts: KnownFacts) => (facts.tags ? (facts.tags[tag.id] ?? 0) : undefined),
    ])
  ),
};

/** Every placeholder name a prompt may use. */
export const FACT_PLACEHOLDER_NAMES: readonly string[] = Object.keys(PLACEHOLDERS);

/**
 * For the shared system prompts (lib/review-overview.ts REVIEW_PROSE_DIRECTIVE, lib/explanation-brief.ts): static
 * text, so prompt caching is kept. The tag placeholders are listed by pattern.
 */
export const KNOWN_FACTS_DIRECTIVE = `KNOWN FACTS — all prose fields
Code counts the diff. Never count files, test files, commits, modules or sections yourself, and never copy a commit SHA. Where such a number goes, write its placeholder, and code fills in the exact value: {{files_changed}}, {{files_added}}, {{files_removed}}, {{files_renamed}}, {{lines_added}}, {{lines_removed}}, {{test_files_changed}}, {{test_files_added}}, {{test_files_removed}}, {{modules_touched}} (top-level folders), {{commits}}, {{head_sha}}, {{sections}}, and {{hunks_tagged_<tag>}} for a code-class tag, such as {{hunks_tagged_security}}. For example: "The PR changes {{files_changed}} files." Use no other placeholder, and never put one in backticks.`;

/** A placeholder's value as prose shows it, or undefined when it is unknown. */
export function factValue(name: string, facts: KnownFacts | undefined): string | undefined {
  const value = facts ? PLACEHOLDERS[name]?.(facts) : undefined;
  return value === undefined ? undefined : String(value);
}

const SINGULAR: Record<string, string> = {
  files: 'file',
  tests: 'test',
  commits: 'commit',
  modules: 'module',
  folders: 'folder',
  sections: 'section',
  lines: 'line',
  hunks: 'hunk',
  directories: 'directory',
  packages: 'package',
};

/** Lines inside fenced code blocks: placeholders there are code, never filled. */
function fencedLines(lines: readonly string[]): boolean[] {
  const inside: boolean[] = [];
  let open: string | undefined;
  for (const line of lines) {
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (open) {
      inside.push(true);
      if (
        fence &&
        fence[1][0] === open[0] &&
        fence[1].length >= open.length &&
        !line.trim().slice(fence[1].length).trim()
      )
        open = undefined;
    } else if (fence) {
      inside.push(true);
      open = fence[1];
    } else inside.push(false);
  }
  return inside;
}

/**
 * The text with every placeholder code knows filled, outside fenced blocks and code spans. A placeholder that is a
 * whole code span (`` `{{files_changed}}` ``) is filled without the backticks: a count is prose, not code. "1 files"
 * reads "1 file". Unknown names and unknown values stay as written, for the grounding pass to remove.
 */
export function fillFactPlaceholders(text: string, facts: KnownFacts | undefined): { text: string; filled: number } {
  if (!text.includes('{{')) return { text, filled: 0 };
  let filled = 0;
  const lines = text.split('\n');
  const fenced = fencedLines(lines);
  const fillLine = (line: string) => {
    // A whole-span placeholder first, then the bare ones outside every other span.
    let out = line.replace(/`\{\{\s*([a-z][a-z0-9_]*)\s*\}\}`/g, (match, name: string) => {
      const value = factValue(name, facts);
      if (value === undefined) return match;
      filled++;
      return value;
    });
    const spans = codeSpans(out);
    let result = '';
    let at = 0;
    for (const span of [...spans, { start: out.length, end: out.length }]) {
      result += out.slice(at, span.start).replace(FACT_PLACEHOLDER, (match, name: string) => {
        const value = factValue(name, facts);
        if (value === undefined) return match;
        filled++;
        return `${value}\uE000`;
      });
      result += out.slice(span.start, span.end);
      at = span.end;
    }
    out = result.replace(/\b1\uE000(\s+)([a-z]+)\b/g, (match, space: string, word: string) =>
      SINGULAR[word] ? `1${space}${SINGULAR[word]}` : match.replace('\uE000', '')
    );
    return out.replace(/\uE000/g, '');
  };
  const out = lines.map((line, index) => (fenced[index] ? line : fillLine(line))).join('\n');
  return { text: out, filled };
}

// ── Count claims ──────────────────────────────────────────────────────────────────

export type ClaimKind = 'files' | 'test-files' | 'tests' | 'commits' | 'modules' | 'sections';
export type ClaimChange = 'changed' | 'added' | 'removed' | 'renamed';

export interface CountClaim {
  /** The phrase as written, such as "12 files". */
  text: string;
  value: number;
  kind: ClaimKind;
  change: ClaimChange;
}

const WORD_NUMBERS: Record<string, number> = {
  zero: 0,
  one: 1,
  'a single': 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};
const NUM = String.raw`(\d{1,5}|zero|one|a single|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)`;
const numberOf = (text: string): number | undefined => {
  const word = text.toLowerCase();
  return /^\d+$/.test(word) ? Number(word) : WORD_NUMBERS[word];
};

const SUBJECT = String.raw`(?:the|this|that)\s+(?:pull request|PR|change(?:set)?|diff|patch|branch)`;
const ADVERBS = String.raw`(?:\s+(?:also|only|just|now|then|mainly|mostly|largely|in total|altogether|overall|together))*`;
const VERBS: Record<string, ClaimChange> = {
  changes: 'changed',
  changed: 'changed',
  touches: 'changed',
  touched: 'changed',
  modifies: 'changed',
  modified: 'changed',
  edits: 'changed',
  edited: 'changed',
  updates: 'changed',
  updated: 'changed',
  affects: 'changed',
  affected: 'changed',
  spans: 'changed',
  spanned: 'changed',
  covers: 'changed',
  has: 'changed',
  contains: 'changed',
  includes: 'changed',
  'consists of': 'changed',
  'is made of': 'changed',
  'lands in': 'changed',
  'landed in': 'changed',
  adds: 'added',
  added: 'added',
  creates: 'added',
  created: 'added',
  introduces: 'added',
  introduced: 'added',
  removes: 'removed',
  removed: 'removed',
  deletes: 'removed',
  deleted: 'removed',
  drops: 'removed',
  dropped: 'removed',
  renames: 'renamed',
  renamed: 'renamed',
  moves: 'renamed',
  moved: 'renamed',
};
const VERB = `(${Object.keys(VERBS)
  .sort((a, b) => b.length - a.length)
  .map((verb) => verb.replace(/ /g, String.raw`\s+`))
  .join('|')})`;
const NOUN = String.raw`(test files?|test cases?|files?|tests?|commits?|modules?|folders?|directories|directory|packages?)`;
/** Words that may stand between the number and the noun and keep the claim about the whole diff. */
const FILE_WORDS = new Set([
  'new',
  'changed',
  'modified',
  'touched',
  'deleted',
  'removed',
  'renamed',
  'added',
  'separate',
  'different',
  'distinct',
  'test',
]);
const TEST_WORDS = new Set(['new', 'unit', 'integration', 'e2e', 'end-to-end', 'regression', 'added', 'more']);
const MODULE_WORDS = new Set(['top-level', 'separate', 'different', 'distinct']);
/** After the noun: a word that narrows the claim to part of the diff, unless it names the whole diff. */
const NARROWING =
  /^\s*(?:in|under|inside|within|from|of|that|which|where|with|for|named|matching|called|like|on|to|into|at|per|each|whose|outside|beyond|besides|except|other than|than)\b/i;
const WHOLE_DIFF =
  /^\s*(?:(?:in|across|of|to|by)\s+(?:this|the)\s+(?:PR|pull request|change(?:set)?|diff|patch|repository|repo|codebase|branch)|in total|in all)\b/i;

/** The claim grammar, built once. The global ones are read only with matchAll, which copies them. */
const SUBJECT_START = new RegExp(
  String.raw`(?:^|[,;:(—–]\s*(?:and\s+|but\s+|so\s+)?|\b(?:overall|in total|altogether|together|in all),?\s+)${SUBJECT}${ADVERBS}\s+`,
  'gi'
);
const VERBED = new RegExp(
  String.raw`^(${VERB}(?:\s+(?:across|in|into|a total of|exactly|all))?\s+)${NUM}((?:\s+[\w-]+){0,2}?)\s+${NOUN}\b`,
  'i'
);
const BARE = new RegExp(String.raw`^((?:across\s+|in\s+)?)${NUM}((?:\s+[\w-]+){0,2}?)\s+${NOUN}\b`, 'i');
const POSSESSIVE = new RegExp(
  String.raw`\b(?:the|this)\s+(?:PR|pull request|change|diff|branch)['’]s\s+${NUM}((?:\s+[\w-]+){0,2}?)\s+${NOUN}\b`,
  'gi'
);
const LEAD = new RegExp(
  String.raw`^\s*(?:(?:in total|overall|altogether|in all),?\s+)?${NUM}((?:\s+[\w-]+){0,2}?)\s+${NOUN}\s+(?:are\s+|were\s+)?(changed|modified|touched|added|created|removed|deleted|renamed)\b`,
  'i'
);
const COMMITS_LEAD = new RegExp(String.raw`^\s*(?:across|in)\s+${NUM}\s+(commits?)\b`, 'i');
const SECTIONS = new RegExp(
  String.raw`\b(?:the|this)\s+(?:explanation|walkthrough|review|guide|tour)${ADVERBS}\s+(?:has|contains|includes|covers|uses|is split into|is organized into|consists of|walks through|comes in)\s+${NUM}\s+(sections?)\b`,
  'gi'
);

/** Code spans and quoted text blanked out, the same length, so a quote or code never reads as a claim. */
function maskQuotes(sentence: string): string {
  let masked = sentence;
  for (const span of codeSpans(sentence))
    masked = masked.slice(0, span.start) + ' '.repeat(span.end - span.start) + masked.slice(span.end);
  return masked.replace(/"[^"\n]*"|“[^”\n]*”/g, (quote) => ' '.repeat(quote.length));
}

function nounClaim(
  noun: string,
  modifiers: readonly string[],
  change: ClaimChange
): { kind: ClaimKind; change: ClaimChange } | undefined {
  const n = noun.toLowerCase();
  const words = modifiers.map((word) => word.toLowerCase());
  if (/^test cases?$/.test(n) || /^tests?$/.test(n)) {
    if (!words.every((word) => TEST_WORDS.has(word))) return undefined;
    return { kind: 'tests', change: words.includes('new') || words.includes('added') ? 'added' : change };
  }
  if (/^(?:test )?files?$/.test(n)) {
    if (!words.every((word) => FILE_WORDS.has(word))) return undefined;
    const fileChange: ClaimChange = words.some((word) => word === 'new' || word === 'added')
      ? 'added'
      : words.some((word) => word === 'deleted' || word === 'removed')
        ? 'removed'
        : words.includes('renamed')
          ? 'renamed'
          : change;
    return { kind: n.startsWith('test') || words.includes('test') ? 'test-files' : 'files', change: fileChange };
  }
  if (/^commits?$/.test(n)) return words.length ? undefined : { kind: 'commits', change: 'changed' };
  // Modules, folders, directories and packages: only "touches N modules"; a count of new ones is not known.
  if (change !== 'changed' || !words.every((word) => MODULE_WORDS.has(word))) return undefined;
  return { kind: 'modules', change };
}

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean);

/** Whether the text right after a claim keeps it about the whole diff. */
const wholeAfter = (rest: string) => !NARROWING.test(rest) || WHOLE_DIFF.test(rest);

/**
 * The bare counts about the whole diff in one sentence, in a narrow grammar. Skipped: sentences that credit the author
 * or mark an example, code spans, quoted text, approximations, and any count narrowed to part of the diff by a word
 * before the noun ("3 Python files") or after it ("3 files in `fixtures/`"). Prefers missing a claim to a false one.
 */
export function countClaims(sentence: string): CountClaim[] {
  if (creditsAuthor(sentence) || marksExample(sentence)) return [];
  const text = maskQuotes(sentence);
  const claims: CountClaim[] = [];
  const add = (
    phrase: string,
    value: number | undefined,
    claim: { kind: ClaimKind; change: ClaimChange } | undefined
  ) => {
    if (value === undefined || !claim) return;
    claims.push({ text: phrase.trim(), value, ...claim });
  };
  // "The PR changes 12 files", "This change adds 2 test files and removes 1 file", "The diff touches 3 modules".
  for (const start of text.matchAll(SUBJECT_START)) {
    let at = start.index + start[0].length;
    let verbChange: ClaimChange | undefined;
    for (;;) {
      const rest = text.slice(at);
      // Group 1 is what comes before the number, so the phrase starts at the number.
      const verbed = VERBED.exec(rest);
      const bare = verbed || !verbChange ? undefined : BARE.exec(rest);
      if (verbed) verbChange = VERBS[verbed[2].toLowerCase().replace(/\s+/g, ' ')];
      const parts = verbed
        ? { lead: verbed[1], number: verbed[3], modifiers: verbed[4], noun: verbed[5], all: verbed[0] }
        : bare
          ? { lead: bare[1], number: bare[2], modifiers: bare[3], noun: bare[4], all: bare[0] }
          : undefined;
      if (!parts || !verbChange) break;
      const end = at + parts.all.length;
      if (wholeAfter(text.slice(end)))
        add(
          sentence.slice(at + parts.lead.length, end),
          numberOf(parts.number),
          nounClaim(parts.noun, words(parts.modifiers), verbChange)
        );
      at = end;
      // The next clause of the same subject: ", and adds 2 test files", " and 1 test file".
      const next = /^\s*(?:,\s*(?:and\s+)?|and\s+)(?:also\s+)?/i.exec(text.slice(at));
      if (!next) break;
      at += next[0].length;
    }
  }
  // "The PR's 3 commits", "this change's 12 files".
  for (const match of text.matchAll(POSSESSIVE)) {
    if (!wholeAfter(text.slice(match.index + match[0].length))) continue;
    add(
      phrase(sentence, match.index, match[0], match[1]),
      numberOf(match[1]),
      nounClaim(match[3], words(match[2]), 'changed')
    );
  }
  // "12 files changed", "Three test files were added." at the start of the sentence.
  const lead = LEAD.exec(text);
  if (lead && wholeAfter(text.slice(lead[0].length))) {
    const change = VERBS[lead[4].toLowerCase()] ?? 'changed';
    add(phrase(sentence, 0, lead[0], lead[1]), numberOf(lead[1]), nounClaim(lead[3], words(lead[2]), change));
  }
  // "Across 3 commits, …", "In 4 commits, …".
  const commitsLead = COMMITS_LEAD.exec(text);
  if (commitsLead)
    add(phrase(sentence, 0, commitsLead[0], commitsLead[1]), numberOf(commitsLead[1]), {
      kind: 'commits',
      change: 'changed',
    });
  // "This explanation has 4 sections", "The walkthrough is split into 3 sections".
  for (const match of text.matchAll(SECTIONS)) {
    if (!wholeAfter(text.slice(match.index + match[0].length))) continue;
    add(phrase(sentence, match.index, match[0], match[1]), numberOf(match[1]), { kind: 'sections', change: 'changed' });
  }
  return dedupe(claims);
}

/** The claim's phrase as written: from its number to the end of the match. */
function phrase(sentence: string, index: number, matched: string, number: string): string {
  const at = matched.toLowerCase().lastIndexOf(number.toLowerCase(), matched.length - 1);
  return sentence.slice(index + (at < 0 ? 0 : at), index + matched.length).trim();
}

function dedupe(claims: CountClaim[]): CountClaim[] {
  const seen = new Set<string>();
  return claims.filter((claim) => {
    const key = `${claim.kind}:${claim.change}:${claim.value}:${claim.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export type ClaimVerdict = { claim: CountClaim; correct: true } | { claim: CountClaim; correct: false; reason: string };

/** What code knows for one claim: the values that are right, and how to say the right one. Undefined: not checked. */
function expected(claim: CountClaim, facts: KnownFacts): { values: number[]; right: string } | undefined {
  const files = (pick: (counts: FileCounts) => number, word: string, placeholder: string) => {
    const values = unique([pick(facts.files), ...(facts.included ? [pick(facts.included)] : [])]);
    return {
      values,
      right: `code counted ${plural(pick(facts.files), word)}; write {{${placeholder}}} or leave the count out`,
    };
  };
  switch (claim.kind) {
    case 'files':
      if (claim.change === 'added') return files((c) => c.added, 'added file', 'files_added');
      if (claim.change === 'removed') return files((c) => c.removed, 'removed file', 'files_removed');
      if (claim.change === 'renamed') return files((c) => c.renamed, 'renamed file', 'files_renamed');
      return {
        values: unique(
          [facts.files, ...(facts.included ? [facts.included] : [])].flatMap((c) => [
            c.changed,
            c.modified,
            c.modified + c.renamed,
          ])
        ),
        right: `code counted ${plural(facts.files.changed, 'changed file')}; write {{files_changed}} or leave the count out`,
      };
    case 'test-files': {
      const { changed, added, removed } = facts.testFiles;
      const [value, placeholder, word] =
        claim.change === 'added'
          ? [added, 'test_files_added', 'added test file']
          : claim.change === 'removed'
            ? [removed, 'test_files_removed', 'removed test file']
            : [changed, 'test_files_changed', 'changed test file'];
      return {
        values: [value],
        right: `code counted ${plural(value, word)}; write {{${placeholder}}} or leave the count out`,
      };
    }
    case 'tests':
      // Test cases are not counted: only "N tests" with no test file touched at all is known to be wrong.
      if (facts.testFiles.changed > 0 || claim.value === 0) return undefined;
      return { values: [0], right: 'the diff touches no test files; leave the count out' };
    case 'commits':
      return facts.commits === undefined
        ? undefined
        : {
            values: [facts.commits],
            right: `the PR has ${plural(facts.commits, 'commit')}; write {{commits}} or leave the count out`,
          };
    case 'modules':
      return {
        values: facts.moduleCounts,
        right: `code counted ${plural(facts.modules.names.length, facts.modules.source === 'graph' ? 'module' : 'top-level folder')}; write {{modules_touched}} or leave the count out`,
      };
    case 'sections':
      return facts.sections === undefined
        ? undefined
        : {
            values: facts.sectionCounts,
            right: `the explanation has ${plural(facts.sections, 'section')}; write {{sections}} or leave the count out`,
          };
  }
}

/** Every count claim in one sentence that code can verify, with its verdict. Claims it cannot verify are left out. */
export function verifyCountClaims(sentence: string, facts: KnownFacts): ClaimVerdict[] {
  return countClaims(sentence).flatMap((claim): ClaimVerdict[] => {
    const known = expected(claim, facts);
    if (!known) return [];
    return known.values.includes(claim.value)
      ? [{ claim, correct: true }]
      : [{ claim, correct: false, reason: known.right }];
  });
}

/** The count claims in one sentence that disagree with the facts. */
export function checkCountClaims(sentence: string, facts: KnownFacts): { text: string; reason: string }[] {
  return verifyCountClaims(sentence, facts).flatMap((verdict) =>
    verdict.correct ? [] : [{ text: verdict.claim.text, reason: verdict.reason }]
  );
}

/** Every verifiable count claim in Markdown prose, sentence by sentence, outside fenced blocks: for the eval. */
export function verifyProseCounts(markdown: string, facts: KnownFacts): ClaimVerdict[] {
  return proseUnits(markdown).flatMap((unit) =>
    splitSentences(unit).flatMap((sentence) => verifyCountClaims(sentence, facts))
  );
}

/** The facts as the grounding pass takes them (lib/explanation-grounding.ts `GroundingSources.facts`). */
export function factSource(facts: KnownFacts): FactSource {
  return {
    fill: (text) => fillFactPlaceholders(text, facts),
    check: (sentence) => checkCountClaims(sentence, facts),
  };
}

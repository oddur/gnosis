import { FENCE_OPEN, fenceClosing, parseExcerptReference, resolveExcerptFence } from '../../lib/explanation-excerpts';
import { plainTermText, type SectionTerms } from '../../lib/explanation-terms';
import type { DiffHunk, ReviewCheck } from '../../lib/types';

/**
 * The explanation as the reader gets it: Markdown text in reading order (the overview, then each section's title,
 * narrative, details and checks), with each code excerpt replaced by the lines it names. Nothing else: no diff, no
 * repository, no diagrams. The text is cut into numbered passages so the reader can say which one answered a question;
 * the passage offsets give the reading cost.
 */

/** The explanation the pipeline produced, as the app saves it. */
export interface EvalExplanation {
  overview: string;
  sections: EvalSection[];
}

export interface EvalSection {
  title: string;
  narrative: string;
  details?: string;
  checks: ReviewCheck[];
  /** The section's own hunks: its excerpts resolve against them. */
  diffHunks: DiffHunk[];
  terms?: SectionTerms;
  /** Research mode: the section's checked findings, which its text cites as [F3]. */
  findings?: { id: string; claim: string; where: string[] }[];
}

/** Where a passage sits: the overview, or section N (1-based). */
export type PassagePlace = 'overview' | `section-${number}`;
export type PassagePart = 'overview' | 'title' | 'narrative' | 'details' | 'checks' | 'findings';

export interface Passage {
  /** P1, P2, … in reading order. */
  id: string;
  place: PassagePlace;
  part: PassagePart;
  /** Markdown, without the passage marker. */
  text: string;
  /** Words in the explanation before this passage. */
  wordsBefore: number;
  words: number;
}

export interface RenderedExplanation {
  passages: Passage[];
  /** The plain Markdown, without passage markers: what a reader of the app reads. */
  markdown: string;
  /** The Markdown with a `[P3]` marker before each passage: what the reader model gets. */
  marked: string;
  words: number;
}

/** The overview's first ~120 words: what a reader sees before scrolling. */
export const FIRST_SCREEN_WORDS = 120;

/** Words in Markdown or code: whitespace-separated tokens holding a letter or digit. */
export function countWords(text: string): number {
  return text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s+/;

/** The diff lines of an excerpt, with their +/- marks, in a diff fence headed by the reference. */
function excerptBlock(body: string, hunks: readonly DiffHunk[]): string | undefined {
  const excerpt = resolveExcerptFence(body, hunks);
  if (!excerpt) return undefined;
  const range = excerpt.end > excerpt.start ? `${excerpt.start}-${excerpt.end}` : `${excerpt.start}`;
  const label = `${excerpt.filePath} ${excerpt.side === 'before' ? 'old ' : ''}line${excerpt.end > excerpt.start ? 's' : ''} ${range}`;
  const lines = excerpt.hunks.flatMap((hunk) =>
    hunk.content.split('\n').filter((line) => line !== '\\ No newline at end of file')
  );
  return `${label}:\n\`\`\`diff\n${lines.join('\n')}\n\`\`\``;
}

/**
 * Markdown cut into blocks: paragraphs, headings, fenced blocks (kept whole) and list items. Excerpt fences are
 * replaced by their resolved lines, or dropped when they do not resolve, as the app drops them.
 */
export function markdownBlocks(markdown: string, hunks: readonly DiffHunk[] = []): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  const flush = () => {
    const text = current.join('\n').trim();
    if (text) blocks.push(text);
    current = [];
  };
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  // The fence rules of the app's excerpt pass (lib/explanation-excerpts.ts): an opener may sit in a quote or a list, and
  // a fence closes only on a bare fence of the same character, at least as long as its opener, after any quote prefix.
  const unquote = (line: string) => line.replace(/^(?:[ \t]*>)*/, '');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const open = FENCE_OPEN.exec(line);
    if (open) {
      flush();
      const [, , marker, info] = open;
      const closing = fenceClosing(marker);
      let close = index + 1;
      while (close < lines.length && !closing.test(lines[close])) close++;
      if (info === 'excerpt') {
        if (close >= lines.length) {
          // Never closed: the app drops the opener and its reference line, and keeps what follows as text.
          if (index + 1 < lines.length && parseExcerptReference(unquote(lines[index + 1]))) index++;
          continue;
        }
        const block = excerptBlock(
          lines
            .slice(index + 1, close)
            .map(unquote)
            .join('\n'),
          hunks
        );
        if (block) blocks.push(block);
      } else
        blocks.push(
          lines
            .slice(index, close + 1)
            .join('\n')
            .trim()
        );
      index = close;
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (/^#{1,6}\s/.test(line)) {
      flush();
      blocks.push(line.trim());
      continue;
    }
    // A new list item starts a new passage; its indented continuation lines stay with it.
    if (LIST_ITEM.test(line) && current.length) flush();
    current.push(line);
  }
  flush();
  return blocks;
}

const checkLine = (check: ReviewCheck) =>
  `- ${check.text.trim()}${check.filePath ? ` (${check.filePath}${check.startLine ? `:${check.startLine}` : ''})` : ''}`;

/** The explanation in reading order, as passages, plain Markdown and marked Markdown. Pure. */
export function renderExplanation(explanation: EvalExplanation): RenderedExplanation {
  const passages: Passage[] = [];
  let words = 0;
  const add = (place: PassagePlace, part: PassagePart, text: string) => {
    const count = countWords(text);
    passages.push({ id: `P${passages.length + 1}`, place, part, text, wordsBefore: words, words: count });
    words += count;
  };
  const prose = (text: string, terms?: SectionTerms) => plainTermText(text, terms);
  add('overview', 'title', '# Overview');
  for (const block of markdownBlocks(prose(explanation.overview))) add('overview', 'overview', block);
  explanation.sections.forEach((section, index) => {
    const place: PassagePlace = `section-${index + 1}`;
    add(place, 'title', `## ${index + 1}. ${section.title.trim() || `Section ${index + 1}`}`);
    for (const block of markdownBlocks(prose(section.narrative, section.terms), section.diffHunks))
      add(place, 'narrative', block);
    if (section.details?.trim()) {
      add(place, 'title', '### Details');
      for (const block of markdownBlocks(prose(section.details, section.terms), section.diffHunks))
        add(place, 'details', block);
    }
    // A malformed check (a model's text that is not a string) is skipped, never a crash.
    const checks = (section.checks as unknown[]).filter(
      (check): check is ReviewCheck =>
        !!check && typeof (check as { text?: unknown }).text === 'string' && !!(check as ReviewCheck).text.trim()
    );
    if (checks.length) {
      add(place, 'title', '### What to check');
      for (const check of checks) add(place, 'checks', checkLine(check));
    }
    // A finding the text cites opens as its claim and cited lines in the app: listed here, once each.
    const text = [section.narrative, section.details ?? ''].join('\n');
    const cited = (section.findings ?? []).filter((finding) =>
      new RegExp(`\\[[^\\]]*\\b${finding.id}\\b[^\\]]*\\]`).test(text)
    );
    if (cited.length) {
      add(place, 'title', '### Findings');
      for (const finding of cited)
        add(
          place,
          'findings',
          `- [${finding.id}] ${finding.claim}${finding.where.length ? ` (${finding.where.join('; ')})` : ''}`
        );
    }
  });
  return {
    passages,
    markdown: passages.map((passage) => passage.text).join('\n\n'),
    marked: passages.map((passage) => `[${passage.id}] ${passage.text}`).join('\n\n'),
    words,
  };
}

/** Whether a passage is on the first screen: in the overview, starting within its first FIRST_SCREEN_WORDS words. */
export function onFirstScreen(passage: Passage): boolean {
  return passage.place === 'overview' && passage.wordsBefore < FIRST_SCREEN_WORDS;
}

export interface ReadingCost {
  /** Words before the deepest passage the answer relied on: what a reader reads to reach it. */
  wordsBefore: number;
  /** Every passage it relied on is on the first screen. */
  firstScreen: boolean;
}

/**
 * The reading cost of an answer from the passages it cites. Unknown ids are ignored; undefined when none is known.
 * An answer that needs several passages costs the words before the last of them.
 */
export function readingCost(rendered: RenderedExplanation, cited: readonly string[]): ReadingCost | undefined {
  const byId = new Map(rendered.passages.map((passage) => [passage.id, passage]));
  const used = [...new Set(cited.map((id) => id.trim().toUpperCase()))].flatMap((id) => byId.get(id) ?? []);
  if (!used.length) return undefined;
  return {
    wordsBefore: Math.max(...used.map((passage) => passage.wordsBefore)),
    firstScreen: used.every(onFirstScreen),
  };
}

import { codeSpans, splitSentences } from './explanation-grounding';
import { findFences } from './markdown-fences';

/**
 * A deterministic check of the prose style (lib/prose-style.ts) on finished Markdown, with no model. It reads only
 * prose: fenced blocks are skipped and inline code is masked, so code never counts against the style. It reports:
 * - the share of bullet lines among the prose lines (headings, tables and rules are not prose lines);
 * - the sections (text between headings) that are only bullets, and whether each one is a real list;
 * - the sentences over 25 words, with backticked spans and numbers counted as one word;
 * - the banned modals (should, would, may, might, could), semicolons, and "e.g.", "i.e." and "etc.".
 * The explanation evals print it (scripts/prose-style-eval-lib.ts).
 */

export const MAX_SENTENCE_WORDS = 25;
export const BANNED_MODALS = ['should', 'would', 'may', 'might', 'could'] as const;

export interface BulletOnlySection {
  /** The section's heading; undefined for the text before the first heading. */
  heading?: string;
  items: number;
  /**
   * The section's items are a real list: a single item, a numbered list, or one-sentence items (after a bold lead-in
   * label such as "**Empty queue.**") where none continues the one before it with a reasoning connector ("So…",
   * "Then…", "As a result…"). Otherwise it is reasoning split into bullets.
   */
  listLike: boolean;
}

export interface ProseStyleReport {
  proseLines: number;
  bulletLines: number;
  /** bulletLines / proseLines, 0 when there is no prose. */
  bulletShare: number;
  /** Sections that hold at least one prose line. */
  sections: number;
  bulletOnlySections: BulletOnlySection[];
  sentences: number;
  longSentences: { sentence: string; words: number }[];
  bannedModals: { word: string; text: string }[];
  semicolons: string[];
  latinAbbreviations: { word: string; text: string }[];
}

const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/;
const ORDERED = /^\d/;
const TABLE = /^\s*\|/;
const QUOTE = /^\s*>\s?/;
/** A list item that leans on the one before it: reasoning, not a list. */
const CONTINUES = /^(?:so|then|therefore|thus|hence|as a result|because of this|this means|which means)\b/i;
/**
 * A bold lead-in that names the item and ends in "." or ":" (`**Cancelled context.** The loop…`): a label, not a
 * sentence of its own. Without the punctuation (`**So** reads…`) it is ordinary emphasis. A label of up to three words
 * always counts; up to six words, only when the text after it has more words; a longer one is a bold sentence.
 */
const LEAD_LABEL =
  /^(?:\*\*[^*\n]{1,80}?[.:]\*\*|__[^_\n]{1,80}?[.:]__|\*\*[^*\n]{1,80}?\*\*[.:]|__[^_\n]{1,80}?__[.:])\s+/;
function withoutLabel(text: string): string {
  const label = LEAD_LABEL.exec(text);
  if (!label) return text;
  const body = text.slice(label[0].length);
  const words = (part: string) =>
    part
      .replace(/[*_.:]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
  const labelWords = words(label[0]);
  return labelWords <= 3 || (labelWords <= 6 && labelWords < words(body)) ? body : text;
}
/** "May" as the month: before a day or year, or after in, of, until, since or by. */
const MONTH_AFTER = /^\s+\d{1,4}\b/;
const MONTH_BEFORE = /\b(?:in|of|until|since|by)\s+$/i;
const MODALS = new RegExp(`\\b(${BANNED_MODALS.join('|')})(?:n['’]t)?\\b`, 'gi');
const LATIN = /(?<![\w/.])(e\.g\.?|i\.e\.?|etc\b\.?)(?![\w/])/gi;

/** Prose as words: inline code, links, term markers and HTML reduced to their text, code to one word. */
export function plainProse(text: string): string {
  // Code spans as CommonMark pairs them (lib/explanation-grounding.ts): an unpaired backtick stays literal.
  let masked = text;
  for (const span of codeSpans(text).reverse())
    masked = `${masked.slice(0, span.start)} CODE ${masked.slice(span.end)}`;
  return masked
    .replace(
      /\[\[([a-z][a-z0-9-]*)(?:\|([^\]]*))?\]\]/g,
      (_, id: string, shown?: string) => shown ?? id.replace(/-/g, ' ')
    )
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/&(?:[a-z]+|#\d+|#x[0-9a-f]+);/gi, ' ');
}

/** A sentence's words: backticked spans and numbers count as one word each, as ASD-STE100 rule 8.6 counts them. */
export function sentenceWords(sentence: string): number {
  return plainProse(sentence)
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

interface Unit {
  text: string;
  kind: 'paragraph' | 'item' | 'heading' | 'table';
}
interface Section {
  heading?: string;
  proseLines: number;
  bulletLines: number;
  items: { text: string; ordered: boolean }[];
}

export function checkProseStyle(markdown: string): ProseStyleReport {
  const raw = markdown.replace(/\r\n?/g, '\n').split('\n');
  /** Fenced lines, with the indent of their fence's opener. */
  const inFence = new Map<number, number>();
  const mark = (fences: ReturnType<typeof findFences>, total: number) => {
    for (const fence of fences)
      for (let i = fence.start; i <= Math.min(fence.end, total - 1); i++) inFence.set(i, fence.indent.length);
  };
  // One quote level at a time: find the fences, then strip one `>` only outside them, and repeat. A fence's content
  // is blanked for the next pass, so a quoted fence inside a fence never opens one.
  let lines = raw;
  for (;;) {
    mark(
      findFences(lines).filter((fence) => !inFence.has(fence.start)),
      lines.length
    );
    const quoted = lines.some((line, index) => !inFence.has(index) && QUOTE.test(line));
    lines = lines.map((line, index) => (inFence.has(index) ? '' : line.replace(QUOTE, '')));
    if (!quoted) break;
  }

  const units: Unit[] = [];
  const sections: Section[] = [{ proseLines: 0, bulletLines: 0, items: [] }];
  let section = sections[0];
  let open: Unit | undefined;
  /** The open unit is a list item, and the list has not ended. */
  let inList = false;
  /** The column where the open item's content starts: a fence indented this far belongs to the item. */
  let itemColumn = 0;
  let afterBlank = false;
  const close = () => {
    if (open) units.push(open);
    open = undefined;
  };

  lines.forEach((line, index) => {
    const fenceIndent = inFence.get(index);
    if (fenceIndent !== undefined) {
      // A fence inside a list item keeps the item open: text indented after it still continues the item.
      if (!(inList && open?.kind === 'item' && fenceIndent >= itemColumn)) {
        close();
        inList = false;
      }
      // A fence ends lazy continuation: after it, only indented text continues the item.
      afterBlank = true;
      return;
    }
    if (!line.trim()) {
      if (open?.kind === 'paragraph') close();
      afterBlank = true;
      return;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      close();
      inList = false;
      // An empty heading ("##") has no text group.
      const title = (heading[2] as string | undefined) ?? '';
      section = { heading: title, proseLines: 0, bulletLines: 0, items: [] };
      sections.push(section);
      units.push({ text: title, kind: 'heading' });
    } else if (RULE.test(line)) {
      close();
      inList = false;
    } else if (TABLE.test(line)) {
      close();
      inList = false;
      if (!/^\s*\|?[\s:|-]+\|?\s*$/.test(line)) units.push({ text: line.replace(/\|/g, ' '), kind: 'table' });
    } else {
      const item = LIST_ITEM.exec(line);
      if (item) {
        close();
        inList = true;
        itemColumn = item[1].length + item[2].length + item[3].length;
        open = { text: item[4], kind: 'item' };
        section.items.push({ text: item[4], ordered: ORDERED.test(item[2]) });
        section.proseLines++;
        section.bulletLines++;
      } else if (inList && open?.kind === 'item' && (!afterBlank || /^\s{2,}/.test(line))) {
        // A continuation of the item: indented, or straight after it with no blank line.
        open.text += ` ${line.trim()}`;
        const last = section.items.at(-1);
        if (last) last.text = open.text;
        section.proseLines++;
        section.bulletLines++;
      } else {
        if (open?.kind !== 'paragraph') {
          close();
          inList = false;
          open = { text: line.trim(), kind: 'paragraph' };
        } else open.text += ` ${line.trim()}`;
        section.proseLines++;
      }
    }
    afterBlank = false;
  });
  close();

  const report: ProseStyleReport = {
    proseLines: 0,
    bulletLines: 0,
    bulletShare: 0,
    sections: 0,
    bulletOnlySections: [],
    sentences: 0,
    longSentences: [],
    bannedModals: [],
    semicolons: [],
    latinAbbreviations: [],
  };
  for (const part of sections) {
    report.proseLines += part.proseLines;
    report.bulletLines += part.bulletLines;
    if (!part.proseLines) continue;
    report.sections++;
    if (part.bulletLines === part.proseLines) {
      const items = part.items;
      const listLike =
        items.length === 1 ||
        items.every((item) => item.ordered) ||
        items.every((item) => {
          const text = item.text.trim();
          // A labelled edge case (`**Empty queue.** It returns at once.`) is one sentence after its label.
          const body = withoutLabel(text);
          return (
            splitSentences(body).length <= 1 &&
            [text, body].every(
              (part) =>
                !CONTINUES.test(
                  plainProse(part)
                    .trim()
                    .replace(/^[*_]+/, '')
                )
            )
          );
        });
      report.bulletOnlySections.push({
        ...(part.heading !== undefined ? { heading: part.heading } : {}),
        items: items.length,
        listLike,
      });
    }
  }
  report.bulletShare = report.proseLines ? report.bulletLines / report.proseLines : 0;

  for (const unit of units) {
    const plain = plainProse(unit.text);
    for (const sentence of splitSentences(plain)) {
      for (const match of sentence.matchAll(MODALS)) {
        if (
          match[0] === 'May' &&
          (MONTH_AFTER.test(sentence.slice(match.index + 3)) || MONTH_BEFORE.test(sentence.slice(0, match.index)))
        )
          continue;
        report.bannedModals.push({ word: match[0].toLowerCase(), text: unit.text });
      }
    }
    for (const match of plain.matchAll(LATIN))
      report.latinAbbreviations.push({ word: match[0].toLowerCase(), text: unit.text });
    if (plain.includes(';')) report.semicolons.push(unit.text);
    if (unit.kind !== 'paragraph' && unit.kind !== 'item') continue;
    for (const sentence of splitSentences(unit.text)) {
      report.sentences++;
      const words = sentenceWords(sentence);
      if (words > MAX_SENTENCE_WORDS) report.longSentences.push({ sentence, words });
    }
  }
  return report;
}

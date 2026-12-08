import type { ExcerptStats } from '../lib/explanation-excerpts';
import { checkProseStyle, MAX_SENTENCE_WORDS, type ProseStyleReport } from '../lib/prose-style-check';

/**
 * The prose-style lines the explanation evals print (evals/README.md): the grounding eval for section text, the shape
 * eval for the planner's overview. Informational: the style check (lib/prose-style-check.ts) runs on the model's own
 * text, with no model call, and the bar below says whether the run meets the style.
 */
export const PROSE_STYLE_BAR = {
  /** Bullet lines must stay under this share of the prose lines, over the whole run. */
  maxBulletShare: 0.4,
  /** Sections that are only bullets but are not a real list: reasoning split into bullets. */
  maxSplitReasoning: 0,
  maxBannedModals: 0,
  maxSemicolons: 0,
} as const;

export interface ProseStyleItem {
  id: string;
  text: string;
  /**
   * What the excerpt check (lib/explanation-excerpt-relevance.ts) did to the section's own excerpts, narrative and
   * details together: set on a section's narrative item only, so each section counts once.
   */
  excerpts?: ExcerptStats;
}

export interface ExcerptTotals {
  /** Sections the check ran on. */
  sections: number;
  /** Excerpt fences the writers wrote. */
  excerpts: number;
  perSection: number;
  /** Shares of the excerpts written: tied to their paragraph before trimming (rule a), trimmed, dropped. */
  tiedShare: number;
  trimmedShare: number;
  droppedShare: number;
}

export function excerptTotals(items: readonly ProseStyleItem[]): ExcerptTotals {
  const stats = items.flatMap((item) => (item.excerpts ? [item.excerpts] : []));
  const sum = (key: keyof ExcerptStats) => stats.reduce((total, s) => total + s[key], 0);
  const excerpts = sum('seen');
  const share = (n: number) => (excerpts ? n / excerpts : 0);
  return {
    sections: stats.length,
    excerpts,
    perSection: stats.length ? excerpts / stats.length : 0,
    tiedShare: share(sum('tied')),
    trimmedShare: share(sum('trimmed')),
    droppedShare: share(sum('dropped')),
  };
}

export interface ProseStyleTotals {
  texts: number;
  proseLines: number;
  bulletLines: number;
  bulletShare: number;
  bulletOnly: number;
  splitReasoning: number;
  sentences: number;
  longSentences: number;
  bannedModals: number;
  semicolons: number;
  latinAbbreviations: number;
}

export function proseStyleTotals(reports: readonly ProseStyleReport[]): ProseStyleTotals {
  const sum = (pick: (report: ProseStyleReport) => number) =>
    reports.reduce((total, report) => total + pick(report), 0);
  const proseLines = sum((r) => r.proseLines);
  const bulletLines = sum((r) => r.bulletLines);
  return {
    texts: reports.length,
    proseLines,
    bulletLines,
    bulletShare: proseLines ? bulletLines / proseLines : 0,
    bulletOnly: sum((r) => r.bulletOnlySections.length),
    splitReasoning: sum((r) => r.bulletOnlySections.filter((section) => !section.listLike).length),
    sentences: sum((r) => r.sentences),
    longSentences: sum((r) => r.longSentences.length),
    bannedModals: sum((r) => r.bannedModals.length),
    semicolons: sum((r) => r.semicolons.length),
    latinAbbreviations: sum((r) => r.latinAbbreviations.length),
  };
}

/** Whether the totals meet the bar, with the reasons they do not. */
export function proseStyleBar(totals: ProseStyleTotals): { pass: boolean; misses: string[] } {
  const bar = PROSE_STYLE_BAR;
  const misses = [
    totals.bulletShare >= bar.maxBulletShare &&
      `bullet share ${percent(totals.bulletShare)} ≥ ${percent(bar.maxBulletShare)}`,
    totals.splitReasoning > bar.maxSplitReasoning && `${totals.splitReasoning} all-bullet sections that are not a list`,
    totals.bannedModals > bar.maxBannedModals && `${totals.bannedModals} banned modals`,
    totals.semicolons > bar.maxSemicolons && `${totals.semicolons} semicolons`,
  ].filter((miss): miss is string => !!miss);
  return { pass: misses.length === 0, misses };
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** The report: one line per text, its findings, then the totals and the bar. */
export function formatProseStyleReport(items: readonly ProseStyleItem[]): string {
  const lines = ['PROSE STYLE (informational, lib/prose-style-check.ts)'];
  const reports = items.map((item) => {
    const report = checkProseStyle(item.text);
    const split = report.bulletOnlySections.filter((section) => !section.listLike).length;
    const e = item.excerpts;
    lines.push(
      `  ${item.id}: bullets ${report.bulletLines}/${report.proseLines} lines (${percent(report.bulletShare)}) · all-bullet sections ${report.bulletOnlySections.length} (${split} not a list) · long sentences ${report.longSentences.length}/${report.sentences} · modals ${report.bannedModals.length} · semicolons ${report.semicolons.length} · e.g./i.e./etc. ${report.latinAbbreviations.length}${e ? ` · excerpts ${e.seen} (tied ${e.tied}, trimmed ${e.trimmed}, dropped ${e.dropped})` : ''}`
    );
    for (const long of report.longSentences) lines.push(`      - ${long.words} words: ${long.sentence.slice(0, 200)}`);
    for (const modal of report.bannedModals) lines.push(`      - "${modal.word}" in: ${modal.text.slice(0, 200)}`);
    for (const text of report.semicolons) lines.push(`      - semicolon in: ${text.slice(0, 200)}`);
    for (const latin of report.latinAbbreviations)
      lines.push(`      - "${latin.word}" in: ${latin.text.slice(0, 200)}`);
    return report;
  });
  const totals = proseStyleTotals(reports);
  const bar = proseStyleBar(totals);
  lines.push(
    `  Total over ${totals.texts} texts: bullet share ${percent(totals.bulletShare)} (bar < ${percent(PROSE_STYLE_BAR.maxBulletShare)}) · all-bullet sections ${totals.bulletOnly}, not a list ${totals.splitReasoning} (bar 0) · banned modals ${totals.bannedModals} (bar 0) · semicolons ${totals.semicolons} (bar 0) · sentences over ${MAX_SENTENCE_WORDS} words ${totals.longSentences}/${totals.sentences} · e.g./i.e./etc. ${totals.latinAbbreviations}`,
    `  Style bar: ${bar.pass ? 'PASS' : `MISS (${bar.misses.join('; ')})`}`
  );
  const excerpts = excerptTotals(items);
  if (excerpts.sections)
    lines.push(
      `  Excerpts (lib/explanation-excerpt-relevance.ts) over ${excerpts.sections} sections: ${excerpts.excerpts} written, ${excerpts.perSection.toFixed(1)} per section · tied to their paragraph before trimming ${percent(excerpts.tiedShare)} · trimmed ${percent(excerpts.trimmedShare)} · dropped ${percent(excerpts.droppedShare)}`
    );
  return lines.join('\n');
}

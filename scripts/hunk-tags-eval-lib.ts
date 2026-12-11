import { buildIndexedHunks } from '../lib/diff-parse';
import { buildTopicContext } from '../lib/context-builder';
import { fileCategory } from '../lib/file-categories';
import {
  LOOK_CLOSELY_TAGS,
  SUPPORTING_TAGS,
  hunkTagInfo,
  mergeHunkTag,
  ruleHunkTag,
  type HunkTag,
  type HunkTagEntry,
  type WriterHunkTag,
} from '../lib/hunk-tags';
import type { TopicPlan } from '../lib/types';
import type { EvalFile, EvalHunk, HunkTagEvalCase, HunkTagTrap } from './hunk-tags-eval-set';

/**
 * The code-class tag eval's pieces (scripts/hunk-tags-eval.ts), pure so tests/hunk-tags-eval.test.ts checks them with
 * no model call: each case's unified diff and writer context, the labels by hunk ID, and the scores.
 */

/** One hunk's header and body, its counts read from its lines. */
function hunkText(hunk: EvalHunk, newStart: number, added: boolean): string {
  const oldCount = hunk.lines.filter((line) => line[0] !== '+').length;
  const newCount = hunk.lines.filter((line) => line[0] !== '-').length;
  const old = added ? '0,0' : `${hunk.oldStart},${oldCount}`;
  return [`@@ -${old} +${newStart},${newCount} @@`, ...hunk.lines].join('\n');
}

/** A file's diff: git's headers, then each hunk, its new start shifted by the lines the hunks above it add. */
function fileDiff(file: EvalFile): string {
  const added = file.status === 'added';
  const head = [
    `diff --git a/${file.path} b/${file.path}`,
    ...(added ? ['new file mode 100644', 'index 0000000..1111111', '--- /dev/null'] : ['index 1111111..2222222 100644', `--- a/${file.path}`]),
    `+++ b/${file.path}`,
  ];
  let shift = 0;
  const hunks = file.hunks.map((hunk) => {
    const newStart = added ? 1 : hunk.oldStart + shift;
    shift += hunk.lines.filter((line) => line[0] === '+').length - hunk.lines.filter((line) => line[0] === '-').length;
    return hunkText(hunk, newStart, added);
  });
  return [...head, ...hunks].join('\n');
}

/** A case's whole unified diff. */
export const caseDiff = (item: HunkTagEvalCase) => `${item.files.map(fileDiff).join('\n')}\n`;

export interface LabelledHunk {
  id: string;
  path: string;
  label: HunkTag;
  trap?: HunkTagTrap;
  why: string;
  /** The rules' tag for this hunk's file, which the writer's never overrides. */
  rule?: HunkTagEntry;
}

/**
 * A case as the writer reads it: one section over every hunk, with the PR's title and description, as the app builds
 * a section's context (lib/context-builder.ts); and each hunk's label by the ID the writer sees.
 */
export function hunkTagCaseContext(item: HunkTagEvalCase): { context: string; hunks: LabelledHunk[] } {
  const indexed = buildIndexedHunks(caseDiff(item), {}, {});
  const labels = item.files.flatMap((file) => file.hunks.map((hunk) => ({ path: file.path, hunk })));
  if (indexed.length !== labels.length) throw Error(`${item.id}: ${indexed.length} hunks parsed, ${labels.length} labelled`);
  const hunks = indexed.map((parsed, i) => {
    const { path, hunk } = labels[i];
    if (parsed.filePath !== path) throw Error(`${item.id}: hunk ${parsed.id} is in ${parsed.filePath}, labelled for ${path}`);
    const rule = ruleHunkTag({ category: fileCategory(path) });
    return { id: parsed.id, path, label: hunk.label, ...(hunk.trap ? { trap: hunk.trap } : {}), why: hunk.why, ...(rule ? { rule } : {}) };
  });
  const topic: TopicPlan = {
    title: item.title,
    slideType: 'feature',
    importance: 'important',
    hunkIds: indexed.map((hunk) => hunk.id),
    dependsOn: [],
    order: 0,
    narrativeBrief: 'Explain what this change does and what a reviewer should check.',
  };
  const context = buildTopicContext(topic, new Map(indexed.map((hunk) => [hunk.id, hunk])), {}, {}, {}, item.title, item.description, '', [topic]);
  return { context, hunks };
}

export interface HunkTagPrediction {
  id: string;
  label: HunkTag;
  trap?: HunkTagTrap;
  /** The tag the app would show: the rules', else the writer's; undefined when neither gave one. */
  predicted?: HunkTag;
  source?: HunkTagEntry['source'];
}

/** Each hunk's shown tag for one writer answer: the app's merge of the rules and the writer's cleaned tags. */
export function predictions(hunks: readonly LabelledHunk[], writer: Readonly<Record<string, WriterHunkTag>> | undefined): HunkTagPrediction[] {
  return hunks.map((hunk) => {
    const merged = mergeHunkTag(hunk.rule, writer?.[hunk.id]);
    return { id: hunk.id, label: hunk.label, ...(hunk.trap ? { trap: hunk.trap } : {}), ...(merged ? { predicted: merged.tag, source: merged.source } : {}) };
  });
}

const look = (tag: HunkTag | undefined) => !!tag && LOOK_CLOSELY_TAGS.includes(tag);
const supporting = (tag: HunkTag | undefined) => !!tag && SUPPORTING_TAGS.includes(tag);

export interface HunkTagScore {
  hunks: number;
  /** Hunks the writer had to tag (no rule tags them). */
  writerHunks: number;
  /** Hunks shown a "look closely" tag, and how many of those are the right one. */
  lookPredicted: number;
  lookCorrect: number;
  /** Hunks whose right tag is "look closely", and how many got it. */
  risky: number;
  riskyFound: number;
  /** Risky hunks shown a supporting tag (Refactor, Tests, Config & build, Chore), and those shown Chore. */
  riskySupporting: HunkTagPrediction[];
  riskyChore: HunkTagPrediction[];
  /** Hunks with no tag, of all hunks and of the writer's. */
  untagged: number;
  writerUntagged: number;
  /** Every tag shown that is not the label, with the label. */
  wrong: HunkTagPrediction[];
  traps: { trap: HunkTagTrap; right: number; total: number }[];
}

/** The scores over any number of predictions (several cases, several runs). */
export function scoreHunkTags(all: readonly (HunkTagPrediction & { writer: boolean })[]): HunkTagScore {
  const lookShown = all.filter((p) => look(p.predicted));
  const risky = all.filter((p) => look(p.label));
  const trapNames = [...new Set(all.flatMap((p) => (p.trap ? [p.trap] : [])))];
  return {
    hunks: all.length,
    writerHunks: all.filter((p) => p.writer).length,
    lookPredicted: lookShown.length,
    lookCorrect: lookShown.filter((p) => p.predicted === p.label).length,
    risky: risky.length,
    riskyFound: risky.filter((p) => p.predicted === p.label).length,
    riskySupporting: risky.filter((p) => supporting(p.predicted)),
    riskyChore: risky.filter((p) => p.predicted === 'chore'),
    untagged: all.filter((p) => !p.predicted).length,
    writerUntagged: all.filter((p) => p.writer && !p.predicted).length,
    wrong: all.filter((p) => p.predicted && p.predicted !== p.label),
    traps: trapNames.map((trap) => {
      const list = all.filter((p) => p.trap === trap);
      return { trap, right: list.filter((p) => p.predicted === p.label).length, total: list.length };
    }),
  };
}

/** The bar (design section 5): "look closely" precision at least 85%, and no risky hunk tagged Chore. */
export const LOOK_PRECISION_BAR = 0.85;
export function passesBar(score: HunkTagScore): boolean {
  const precision = score.lookPredicted ? score.lookCorrect / score.lookPredicted : 1;
  return precision >= LOOK_PRECISION_BAR && score.riskyChore.length === 0;
}

const percent = (part: number, whole: number) => (whole ? `${((100 * part) / whole).toFixed(1)}%` : 'n/a');
const name = (tag: HunkTag | undefined) => (tag ? hunkTagInfo(tag).label : '(none)');

/** The report: the three measures against the bar, the traps, and every wrong tag. */
export function formatHunkTagReport(score: HunkTagScore, runs: number, failures: string[] = []): string {
  const lines = [
    `Code-class tag eval: ${score.hunks} hunk answers over ${runs} ${runs === 1 ? 'run' : 'runs'} (${score.writerHunks} for the writer, the rest tagged by rules).`,
    `"Look closely" precision: ${percent(score.lookCorrect, score.lookPredicted)} (${score.lookCorrect} of ${score.lookPredicted} shown). Bar: ${Math.round(LOOK_PRECISION_BAR * 100)}%.`,
    `Risky hunks found: ${percent(score.riskyFound, score.risky)} (${score.riskyFound} of ${score.risky}).`,
    `Risky hunks given a supporting tag: ${score.riskySupporting.length}; tagged Chore: ${score.riskyChore.length}. Bar: 0 tagged Chore.`,
    `Untagged: ${percent(score.untagged, score.hunks)} of all hunks, ${percent(score.writerUntagged, score.writerHunks)} of the writer's.`,
    ...score.traps.map((trap) => `Trap ${trap.trap}: ${trap.right} of ${trap.total} right.`),
    passesBar(score) ? 'PASS: meets the bar.' : 'FAIL: below the bar.',
  ];
  if (score.riskySupporting.length)
    lines.push('', 'Risky hunks given a supporting tag:', ...score.riskySupporting.map((p) => `- ${p.id}: ${name(p.label)} shown as ${name(p.predicted)}`));
  if (score.wrong.length) lines.push('', 'Wrong tags:', ...score.wrong.map((p) => `- ${p.id}: ${name(p.label)} shown as ${name(p.predicted)} (${p.source ?? 'none'})`));
  if (failures.length) lines.push('', 'Failed calls (not scored):', ...failures.map((failure) => `- ${failure}`));
  return lines.join('\n');
}

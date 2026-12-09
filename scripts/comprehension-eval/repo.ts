import { buildIndexedHunks } from '../../lib/diff-parse';
import { caseDiff, weakKeyFact, type ComprehensionCase } from './cases';
import { namesFact } from './judge';

/**
 * A case's repository for research mode: a base commit and a head commit whose diff is the case's diff. The files the
 * diff changes are built from the diff itself, unless the case gives a file's whole base text: the old side of each
 * hunk sits at its line numbers, the lines between hunks are blank, and the head is the base with the hunks applied.
 * The case's `research.context` files (invented callers, configuration, the old code a question is about) are added
 * to the base and left as they are in the head. scripts/research-eval-lib.ts `materializeResearchCase` writes them.
 */
export interface CaseRepoFiles {
  base: Record<string, string>;
  /** The files the head commit changes or adds. */
  head: Record<string, string>;
}

interface ParsedHunk {
  oldStart: number;
  newStart: number;
  /** The diff lines with their ` `, `-` or `+` mark. */
  lines: string[];
}

const HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function parseHunks(diff: string) {
  const files = new Map<string, { status: string; hunks: ParsedHunk[] }>();
  for (const hunk of buildIndexedHunks(diff, {}, {})) {
    const header = HEADER.exec(hunk.hunkHeader);
    if (!header) throw new Error(`${hunk.filePath}: unreadable hunk header ${hunk.hunkHeader}`);
    const file = files.get(hunk.filePath) ?? { status: hunk.fileStatus, hunks: [] };
    file.hunks.push({
      oldStart: Number(header[1]),
      newStart: Number(header[2]),
      lines: hunk.content.split('\n').filter((line) => line && !line.startsWith('\\')),
    });
    files.set(hunk.filePath, file);
  }
  return files;
}

const side = (hunk: ParsedHunk, mark: '-' | '+') =>
  hunk.lines.filter((line) => line[0] === ' ' || line[0] === mark).map((line) => line.slice(1));

/** The base lines of a changed file from its hunks: each hunk's old side at its line numbers, blank lines between. */
export function baseFromHunks(hunks: readonly ParsedHunk[]): string[] {
  const lines: string[] = [];
  for (const hunk of [...hunks].sort((a, b) => a.oldStart - b.oldStart)) {
    if (lines.length > hunk.oldStart - 1) throw new Error('Hunks overlap');
    while (lines.length < hunk.oldStart - 1) lines.push('');
    lines.push(...side(hunk, '-'));
  }
  return lines;
}

/** The base with the hunks applied, checking that each hunk's old side is in the base at its line numbers. */
export function applyHunks(base: readonly string[], hunks: readonly ParsedHunk[], file = 'file'): string[] {
  const out: string[] = [];
  let next = 0;
  for (const hunk of [...hunks].sort((a, b) => a.oldStart - b.oldStart)) {
    const old = side(hunk, '-');
    // A hunk of a new file starts at line 0.
    const start = Math.max(0, hunk.oldStart - (old.length ? 1 : 0));
    if (start < next) throw new Error(`${file}: hunks overlap`);
    const found = base.slice(start, start + old.length);
    if (found.join('\n') !== old.join('\n'))
      throw new Error(`${file}: the base does not hold the old side of the hunk at line ${hunk.oldStart}`);
    out.push(...base.slice(next, start), ...side(hunk, '+'));
    if (out.length - side(hunk, '+').length !== hunk.newStart - (side(hunk, '+').length ? 1 : 0))
      throw new Error(`${file}: the hunk at line ${hunk.oldStart} lands at a different new line than ${hunk.newStart}`);
    next = start + old.length;
  }
  out.push(...base.slice(next));
  return out;
}

const text = (lines: readonly string[]) => (lines.length ? `${lines.join('\n')}\n` : '');

/** The base and head files of a case's repository. Throws when a given base text does not fit the diff. */
export function caseRepoFiles(item: ComprehensionCase): CaseRepoFiles {
  const given = item.research?.files ?? {};
  const base: Record<string, string> = { ...(item.research?.context ?? {}) };
  const head: Record<string, string> = {};
  const changed = parseHunks(caseDiff(item));
  for (const file of Object.keys(given))
    if (!changed.has(file)) throw new Error(`${item.id}: ${file} is not a file the diff changes`);
  for (const file of Object.keys(item.research?.context ?? {}))
    if (changed.has(file)) throw new Error(`${item.id}: the diff changes ${file}, so it cannot be a context file`);
  for (const [file, { status, hunks }] of changed) {
    if (status === 'deleted') throw new Error(`${item.id}: ${file}: deleted files are not supported`);
    const added = status === 'added';
    const before = added ? [] : file in given ? given[file].replace(/\n$/, '').split('\n') : baseFromHunks(hunks);
    if (!added) base[file] = text(before);
    head[file] = text(applyHunks(before, hunks, `${item.id}: ${file}`));
  }
  return { base, head };
}

/** Plain lowercase words: prose, not an identifier or a value that research could find. */
const PLAIN_WORDS = /^[a-z]+(?: [a-z]+)*$/;

/**
 * Why a case's needs-context questions do not need context, or [] when they do. For each such question, every
 * alternative of every key fact must be:
 * - an identifier or a value, not a common word or plain lowercase words such as "source" or "permanent errors";
 * - absent from what the writer and the reader see (the diff, the title, the description and the question itself),
 *   matched as answers are matched;
 * - in the case's repository: a base or head file, or its path.
 * So each fact is there for research to find, and the diff alone cannot give it.
 */
export function outsideDiffProblems(item: ComprehensionCase): string[] {
  const needing = item.questions.filter((entry) => entry.needsContext);
  if (!needing.length) return [];
  const { base, head } = caseRepoFiles(item);
  const repo = [...Object.entries(base), ...Object.entries(head)].flat().join('\n');
  const problems: string[] = [];
  for (const question of needing) {
    const shown = [caseDiff(item), item.title, item.description, question.question].join('\n');
    const at = `${item.id}/${question.id}`;
    for (const option of (question.keyFacts ?? []).flat()) {
      const name = JSON.stringify(option);
      if (weakKeyFact(option) || PLAIN_WORDS.test(option.trim()))
        problems.push(`${at}: ${name} is a common word, not an identifier or value from the repository`);
      if (namesFact(shown, option)) problems.push(`${at}: ${name} is in the diff`);
      if (!namesFact(repo, option)) problems.push(`${at}: ${name} is not in the base or head files`);
    }
  }
  return problems;
}

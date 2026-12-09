import { contextNewSideLines } from './decision-diagram';

/**
 * What a diagram's writer was given, read once for the state and class checks (lib/state-diagram.ts,
 * lib/class-diagram.ts): the new-side lines with their text, the lines the PR adds, the text of the lines it removes,
 * and all of that code as one text. It is read with contextNewSideLines, so every diagram kind agrees on which lines were given.
 */
export interface ContextSource {
  /** New-side line numbers by file (contextNewSideLines). */
  lines: Map<string, Set<number>>;
  /** A given new-side line's text, or undefined. */
  text: (filePath: string, line: number) => string | undefined;
  /** New-side lines a hunk adds (`+`), by file. */
  added: Map<string, Set<number>>;
  /** The text of the lines a hunk removes (`-`), by file. */
  removed: Map<string, string[]>;
  /** The code the writer was given, as text: every new-side line and every removed line. Not the prompt around it. */
  all: string;
}

export function readContextSource(context: string): ContextSource {
  const texts = new Map<string, Map<number, string>>();
  const added = new Map<string, Set<number>>();
  const removed = new Map<string, string[]>();
  const lines = contextNewSideLines(context, (row) => {
    if (row.change === 'removed') {
      removed.set(row.filePath, [...(removed.get(row.filePath) ?? []), row.text]);
      return;
    }
    if (row.line === undefined) return;
    let byLine: Map<number, string> | undefined = texts.get(row.filePath);
    if (!byLine) texts.set(row.filePath, (byLine = new Map<number, string>()));
    // A hunk's line wins over the same line in a whole file: it says whether the PR added it.
    if (!byLine.has(row.line) || row.change !== 'file') byLine.set(row.line, row.text);
    if (row.change === 'added') {
      let set = added.get(row.filePath);
      if (!set) added.set(row.filePath, (set = new Set()));
      set.add(row.line);
    }
  });
  // The code alone: the new-side lines and the removed ones, never the PR description, the plan or the old side.
  const all = [...[...texts.values()].flatMap((byLine) => [...byLine.values()]), ...[...removed.values()].flat()].join('\n');
  return { lines, text: (filePath, line) => texts.get(filePath)?.get(line), added, removed, all };
}

/** A name compared loosely: lower case, without separators, so `in_progress`, `in-progress` and `InProgress` match. */
export const normalName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

const TOKEN = /[A-Za-z_$][\w$]*(?:-[A-Za-z0-9_$]+)*/g;

/** The identifiers and words of a text, each compared loosely (normalName); `in-progress` also gives `in` and `progress`. */
export function nameTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of text.matchAll(TOKEN)) {
    tokens.add(normalName(match[0]));
    if (match[0].includes('-')) for (const part of match[0].split('-')) tokens.add(normalName(part));
  }
  tokens.delete('');
  return tokens;
}

/**
 * Whether a text names `name`: each part of a qualified name (`OrderStatus.Paid`, `fmt::Display`) is one of its tokens.
 * A name with spaces ("payment failed") is a phrase: found when its words appear in order in the raw text, joined by
 * nothing or anything but letters and digits ("payment failed", "payment_failed", "PaymentFailed"). Tokens alone cannot say
 * that, so a phrase is never found in a token set.
 */
export function mentions(text: string | Set<string>, name: string): boolean {
  const trimmed = name.trim().replace(/\(\)$/, '');
  if (!trimmed) return false;
  if (/\s/.test(trimmed)) {
    if (typeof text !== 'string') return false;
    const words = trimmed.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp(String.raw`(?<![A-Za-z0-9])${words.join(String.raw`[^A-Za-z0-9]*`)}(?![A-Za-z0-9])`, 'i').test(text);
  }
  const tokens = typeof text === 'string' ? nameTokens(text) : text;
  const parts = trimmed.split(/\.|::|#/).map(normalName).filter(Boolean);
  return parts.length > 0 && parts.every((part) => tokens.has(part));
}

/** The given new-side lines of one file within `radius` lines of `line`, joined, nearest first. */
export function windowText(source: ContextSource, filePath: string, line: number, radius: number): string {
  const rows: string[] = [];
  for (let offset = 0; offset <= radius; offset++)
    for (const at of offset ? [line - offset, line + offset] : [line]) {
      const text = source.text(filePath, at);
      if (text !== undefined) rows.push(text);
    }
  return rows.join('\n');
}

/** A definition from the explanation's outlines (tree-sitter, lib/explanation-outlines.ts): its kind, name and lines. */
export interface OutlineDefinition {
  kind: string;
  name: string;
  start: number;
  end: number;
}

/** The new-side definitions of a file, when the explanation read its outline; undefined otherwise. */
export type DefinitionsIn = (filePath: string) => readonly OutlineDefinition[] | undefined;

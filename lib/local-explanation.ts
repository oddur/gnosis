/**
 * Explanations of local work (docs/local-work.md, items 6 and 7). Pure and renderer-safe.
 *
 * - Privacy: untracked files that look like secrets are left out of an explanation by default, by name or by content.
 *   A file that cannot be checked is left out too (fail closed). The reader can include any file in the Explain dialog.
 * - Staleness: an explanation stores the worktree's state and each file's `changeId`. When the worktree moves, the
 *   banner counts the files whose change differs.
 * - Update: sections whose code did not change are kept as they are. Only the rest is planned and written again.
 */
import type { DiffHunk, Slide } from './types';
import type { LocalBase } from './local-work-base';

/** File names that hold secrets more often than not. Matched against the base name, case-insensitively. */
const SECRET_NAMES: { pattern: RegExp; label: string }[] = [
  { pattern: /^\.env(\..*)?$/i, label: '.env*' },
  { pattern: /\.pem$/i, label: '*.pem' },
  { pattern: /\.key$/i, label: '*.key' },
  { pattern: /^id_(rsa|dsa|ecdsa|ed25519)(\b|_|\.|$)/i, label: 'SSH key' },
  { pattern: /^credentials/i, label: 'credentials*' },
  { pattern: /\.p12$/i, label: '*.p12' },
  { pattern: /\.pfx$/i, label: '*.pfx' },
  { pattern: /\.(jks|keystore)$/i, label: 'keystore' },
  { pattern: /^\.(netrc|npmrc|pypirc|pgpass)$/i, label: 'credentials file' },
];

/** A small set of secret-scanner rules: patterns that are almost never anything but a live credential. */
const SECRET_CONTENT: { pattern: RegExp; label: string }[] = [
  { pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/, label: 'a private key' },
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, label: 'an AWS access key' },
  { pattern: /aws_secret_access_key\s*[:=]\s*["']?[A-Za-z0-9/+=]{40}\b/i, label: 'an AWS secret key' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, label: 'a GitHub token' },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/, label: 'a GitHub token' },
  { pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/, label: 'a Slack token' },
  { pattern: /\b[sr]k_live_[A-Za-z0-9]{20,}\b/, label: 'a Stripe live key' },
  { pattern: /\bAIza[0-9A-Za-z_-]{35}\b/, label: 'a Google API key' },
  { pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/, label: 'an Anthropic API key' },
  { pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{40,}/, label: 'an OpenAI API key' },
  { pattern: /\bnpm_[A-Za-z0-9]{36}\b/, label: 'an npm token' },
];

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Why a file name looks like a secret, or undefined. */
export function secretNameReason(path: string): string | undefined {
  const name = baseName(path);
  const hit = SECRET_NAMES.find((rule) => rule.pattern.test(name));
  return hit && `Secret-like file name (${hit.label})`;
}

/** Why a text looks like it holds a secret, or undefined. */
export function secretContentReason(text: string): string | undefined {
  const hit = SECRET_CONTENT.find((rule) => rule.pattern.test(text));
  return hit && `Looks like it contains ${hit.label}`;
}

/** What the classifier knows about one changed file. */
export interface PrivacyInput {
  path: string;
  /** Untracked (not in Git yet). Only these are checked. */
  untracked: boolean;
  /** The file's text: for an untracked file, its patch is the whole file. Undefined when it could not be read as text. */
  text?: string;
  /** The file is known to be empty, so there is nothing to check. */
  empty?: boolean;
}

export const UNCHECKED_REASON = 'Could not be checked for secrets (binary, large, or unreadable)';

/**
 * Why an explanation leaves this file out for privacy, or undefined to send it. Fail closed: an untracked file whose
 * text could not be read is left out with that reason.
 */
export function privacyReason(file: PrivacyInput): string | undefined {
  if (!file.untracked) return undefined;
  const name = secretNameReason(file.path);
  if (name) return name;
  if (file.empty) return undefined;
  if (file.text === undefined) return UNCHECKED_REASON;
  return secretContentReason(file.text);
}

/** One file of the comparison an explanation covers: the same key Viewed uses, so an edit changes it. */
export interface LocalExplainedFile {
  path: string;
  changeId: string;
}

/** A file an explanation left out, with the reason the Explain dialog showed. */
export interface LocalLeftOutFile {
  path: string;
  reason: string;
  privacy?: boolean;
}

/** What a local explanation covers, saved with it (`ReviewGuide.local`). */
export interface LocalExplanationInfo {
  repo: string;
  path: string;
  base: LocalBase;
  baseLabel: string;
  from: string;
  head?: string;
  branch?: string;
  /** `LocalChanges.local.state` when the explanation read the worktree: another value means files may have changed. */
  state: string;
  files: LocalExplainedFile[];
  /** Every file left out of the explanation, with its reason, for the "left out" note. */
  leftOut: LocalLeftOutFile[];
  /** Set by Update: how many sections were kept as they were, and how many were written again. */
  update?: { kept: number; written: number };
}

/** How many files changed since an explanation: changed, added or removed, renames counted once. */
export function changedSince(explained: readonly LocalExplainedFile[], current: readonly LocalExplainedFile[]): number {
  const before = new Map(explained.map((file) => [file.path, file.changeId]));
  const now = new Map(current.map((file) => [file.path, file.changeId]));
  let count = 0;
  for (const [path, id] of now) if (before.get(path) !== id) count++;
  for (const path of before.keys()) if (!now.has(path)) count++;
  return count;
}

/** The paths whose change is the same in both lists. */
export function unchangedPaths(
  explained: readonly LocalExplainedFile[],
  current: readonly LocalExplainedFile[]
): Set<string> {
  const before = new Map(explained.map((file) => [file.path, file.changeId]));
  return new Set(current.filter((file) => before.get(file.path) === file.changeId).map((file) => file.path));
}

const hunkKey = (hunk: Pick<DiffHunk, 'filePath' | 'hunkHeader' | 'content'>) =>
  JSON.stringify([hunk.filePath, hunk.hunkHeader, hunk.content]);

/**
 * Update: which sections of the previous explanation stay as they are, and which current hunks they already show.
 * A section stays only when every file it shows is unchanged and each of its hunks is still one current hunk, exactly.
 * Fail closed: "Other changes", sections that show slices (Focused sections) and sections that show nothing are written
 * again. Kept sections lose `shownIn`, which named sections of the old numbering.
 */
export function keptSections(
  slides: readonly Slide[],
  unchanged: ReadonlySet<string>,
  hunks: readonly { id: string; hunk: Pick<DiffHunk, 'filePath' | 'hunkHeader' | 'content'> }[]
): { kept: Slide[]; hunkIds: Set<string> } {
  const byKey = new Map<string, string>();
  for (const { id, hunk } of hunks) if (unchanged.has(hunk.filePath)) byKey.set(hunkKey(hunk), id);
  const kept: Slide[] = [];
  const hunkIds = new Set<string>();
  for (const slide of slides) {
    if (slide.id === 'other-changes' || slide.draftStatus || !slide.diffHunks.length) continue;
    if (slide.diffHunks.some((hunk) => hunk.sliceId || hunk.lineRanges || hunk.movedFrom)) continue;
    const ids = slide.diffHunks.flatMap((hunk) => {
      const id = unchanged.has(hunk.filePath) ? byKey.get(hunkKey(hunk)) : undefined;
      return id && !hunkIds.has(id) ? [id] : [];
    });
    if (ids.length !== slide.diffHunks.length || new Set(ids).size !== ids.length) continue;
    for (const id of ids) hunkIds.add(id);
    const copy: Slide = { ...slide };
    delete copy.shownIn;
    kept.push(copy);
  }
  return { kept, hunkIds };
}

/** Kept sections first, in their old order, then the new ones, numbered again from 1. */
export function numberSections(kept: readonly Slide[], written: readonly Slide[]): Slide[] {
  return [...kept, ...written].map((slide, index) => ({ ...slide, id: `slide-${index + 1}`, slideNumber: index + 1 }));
}

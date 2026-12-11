import { isWorktreeUrl } from './local-url';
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
import { sectionStableId } from './section-ids';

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
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  /** The file's patch. For a new file it is the whole file. Undefined when there is no text patch (binary, large). */
  patch?: string;
  /** The file is known to be empty, so there is nothing to check. */
  empty?: boolean;
}

export const UNCHECKED_REASON = 'Could not be checked for secrets (binary, large, or unreadable)';

/** The lines a patch adds, without the `+`. */
const addedLines = (patch: string) =>
  patch
    .split('\n')
    .filter((line) => line.startsWith('+'))
    .map((line) => line.slice(1))
    .join('\n');

/**
 * Why an explanation leaves this file out for privacy, or undefined to send it.
 * - A file new relative to the base (untracked, staged or committed on the branch) is checked by name and content.
 *   Fail closed: one without a text patch is left out as unchecked.
 * - A renamed file is checked by its new name. A renamed or modified file is checked by the lines it adds.
 */
export function privacyReason(file: PrivacyInput): string | undefined {
  if (file.status === 'deleted') return undefined;
  if (file.status === 'added' || file.status === 'renamed') {
    const name = secretNameReason(file.path);
    if (name) return name;
  }
  if (file.status === 'added') {
    if (file.empty) return undefined;
    if (file.patch === undefined) return UNCHECKED_REASON;
    return secretContentReason(file.patch);
  }
  // Fail closed, as for new files: a changed text file without a patch (binary, large, not UTF-8) can't be checked.
  if (file.patch === undefined) return UNCHECKED_REASON;
  const added = addedLines(file.patch);
  const hit = SECRET_CONTENT.find((rule) => rule.pattern.test(added));
  return hit && `Adds lines that look like ${hit.label}`;
}

/**
 * Chat about a worktree file (docs/local-work.md): the files whose diffs may go to the model, as an explanation would
 * send them unless the reader includes a flagged one. Nothing asks the reader here, so every flagged file stays out,
 * and a file that could not be pinned (no content hash) too. A new file without a patch is unchecked: left out.
 */
export function chatPrivacy<T extends PrivacyInput & { blobSha?: string }>(
  files: readonly T[]
): { files: T[]; withheld: Map<string, string> } {
  const withheld = new Map<string, string>();
  for (const file of files) {
    const reason =
      privacyReason(file) ?? (file.status !== 'deleted' && !file.blobSha ? 'Could not be read when listed' : undefined);
    if (reason) withheld.set(file.path, reason);
  }
  return { files: files.filter((file) => !withheld.has(file.path)), withheld };
}

/**
 * The files an explanation's chat may send from the listing it was written from: none the explanation left out (the
 * reader's exclusions and its privacy left-outs, by path or old path), and none that look like secrets.
 */
export function explanationChatFiles<T extends PrivacyInput & { blobSha?: string; previousPath?: string }>(
  files: readonly T[],
  excluded: readonly string[]
): T[] {
  const out = new Set(excluded);
  return chatPrivacy(files.filter((file) => !out.has(file.path) && !(file.previousPath && out.has(file.previousPath))))
    .files;
}

/**
 * Why chat must not send the worktree file asked about, or undefined. Chat sends the file's whole new text, not only
 * the lines it adds, so the secret rules run over all of it, as for a new file in Explain.
 */
export function chatFileReason(withheld: ReadonlyMap<string, string>, path: string, text: string | undefined) {
  return withheld.get(path) ?? (text === undefined ? undefined : secretContentReason(text));
}

/**
 * What a chat's context is cached under (lib/chat-context-definitions.ts): the PR revision, and for a worktree its
 * state too, since its revision key stays when a file is edited.
 */
export const chatContextKey = (snapshot: {
  url: string;
  comparisonBase: string;
  metadata: { headSha: string };
  local?: { state: string };
}) =>
  `${snapshot.url}:${snapshot.comparisonBase}:${snapshot.metadata.headSha}${snapshot.local ? `:${snapshot.local.state}` : ''}`;

/**
 * The worktree listing an explanation's chat may use as context: only the one it was written from (the same worktree
 * state). Otherwise none, and the topic's saved diff stands alone.
 */
export const explanationListing = <T extends { local: { state: string } }>(
  listing: T | undefined,
  state: string | undefined
) => (listing && state && listing.local.state === state ? listing : undefined);

/** One file of the comparison an explanation covers: the same key Viewed uses, so an edit changes it. */
export interface LocalExplainedFile {
  path: string;
  changeId: string;
  /** The old path of a rename. */
  previousPath?: string;
  /** The list could not hash this file, so its `changeId` is a one-off value that never compares equal. */
  unpinned?: boolean;
  /** The Git blob SHA of the bytes explained: its diff's since-viewed lines compare those bytes. */
  blobSha?: string;
}

/** The comparison's files as an explanation saves them. */
export function explainedFiles(
  files: readonly { path: string; changeId: string; previousPath?: string; status: string; blobSha?: string }[]
): LocalExplainedFile[] {
  return files.map((file) => ({
    path: file.path,
    changeId: file.changeId,
    ...(file.previousPath ? { previousPath: file.previousPath } : {}),
    ...(file.status !== 'deleted' && !file.blobSha ? { unpinned: true } : {}),
    ...(file.status !== 'deleted' && file.blobSha ? { blobSha: file.blobSha } : {}),
  }));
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

/**
 * How many files changed since an explanation: a file whose change differs, a new file and a file gone each count once.
 * A rename counts once: the new path pairs with its old path when the explanation listed only the old one. A file that
 * either side could not hash has no comparable change id: it counts only when it appears or disappears.
 */
export function changedSince(explained: readonly LocalExplainedFile[], current: readonly LocalExplainedFile[]): number {
  const before = new Map(explained.map((file) => [file.path, file]));
  const now = new Set(current.map((file) => file.path));
  const paired = new Set<string>();
  let count = 0;
  for (const file of current) {
    const old = before.get(file.path);
    if (old) {
      if (!old.unpinned && !file.unpinned && old.changeId !== file.changeId) count++;
    } else {
      if (file.previousPath && before.has(file.previousPath) && !now.has(file.previousPath))
        paired.add(file.previousPath);
      count++;
    }
  }
  for (const path of before.keys()) if (!now.has(path) && !paired.has(path)) count++;
  return count;
}

/** The paths whose change is the same in both lists. A file either side could not hash is never unchanged. */
export function unchangedPaths(
  explained: readonly LocalExplainedFile[],
  current: readonly LocalExplainedFile[]
): Set<string> {
  const before = new Map(explained.map((file) => [file.path, file]));
  return new Set(
    current
      .filter((file) => {
        const old = before.get(file.path);
        return !!old && !old.unpinned && !file.unpinned && old.changeId === file.changeId;
      })
      .map((file) => file.path)
  );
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
    // It keeps its stable id across versions (lib/section-ids.ts): one from its number for an explanation saved before ids.
    const copy: Slide = { ...slide, stableId: sectionStableId(slide) };
    delete copy.shownIn;
    kept.push(copy);
  }
  return { kept, hunkIds };
}

/** Kept sections first, in their old order, then the new ones, numbered again from 1. */
export function numberSections(kept: readonly Slide[], written: readonly Slide[]): Slide[] {
  return [...kept, ...written].map((slide, index) => ({ ...slide, id: `slide-${index + 1}`, slideNumber: index + 1 }));
}

/**
 * Whether a diff is a worktree explanation's topic pinned to the bytes it was written from (lib/review-threads.ts
 * `reviewDiffSource`), and so reads nothing once those bytes, or the listing it was written from, are gone: an edit,
 * a commit, or main dropping the listing. Such a topic then shows the lines it saved, as before pins, with no error.
 */
export const pinnedTopicLost = (
  request: { url: string; expectedBlobSha?: string } | undefined,
  partial: boolean,
  failed: { read?: boolean; structure?: boolean }
) =>
  !!request &&
  partial &&
  isWorktreeUrl(request.url) &&
  !!request.expectedBlobSha &&
  !!(failed.read || failed.structure);

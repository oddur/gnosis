import type { LfsPointer } from './git-lfs';
import type { CommitSelection } from './pr-commits';
import type { PrMetadata, Provider, ModelId } from './types';
export interface PrChangeFile {
  path: string;
  previousPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  changeId: string;
  patch?: string;
  /**
   * Each hunk's header context as a language-aware diff names it, when the patch came from a local clone whose plain
   * headers name less (lib/local-clone.ts). For symbol links only; not part of `changeId`.
   */
  hunkHeaders?: string[];
  /**
   * The changed definitions of a patch dropped to bound memory (lib/inspection-limits.ts `compactInventory`), read
   * before it went: symbol links count them as they would the patch's.
   */
  symbols?: readonly import('./patch-symbols').PatchDefinition[];
  /**
   * The after side's blob SHA, when GitHub gave one. Full from the JSON file lists; abbreviated (7 or more digits) from
   * a whole diff. Absent for deleted files and older snapshots.
   */
  blobSha?: string;
}
export interface PrChanges {
  stackComparison?: import('./stack-changes').StackComparison;
  /** Patches were omitted to bound inventory memory; all listed paths remain accessible. */
  patchesDeferred?: boolean;
  /** GitHub capped this inventory. Listed files remain usable, but this is not the whole change. */
  filesTruncated?: boolean;
  fileKinds?: Record<string, import('./file-kinds').FileKinds>;
  comparison?: CommitSelection;
  version: 1;
  url: string;
  metadata: PrMetadata;
  comparisonBase: string;
  files: PrChangeFile[];
  fetchedAt: number;
}
export interface PrFileRequest {
  stackComparison?: string;
  downloadLfs?: boolean;
  /** Read only the after side, to reveal context gaps between hunks (#299). Main answers with `after` and leaves
   * `before` absent. */
  afterOnly?: boolean;
  comparison?: CommitSelection;
  url: string;
  baseSha: string;
  headSha: string;
  path: string;
  /**
   * Local work: the working-tree content hash the caller's own list showed. Main refuses the read when the file on disk
   * hashes to anything else, whichever list it holds for this revision.
   */
  expectedBlobSha?: string;
}
export interface InspectionRevision {
  url: string;
  baseSha: string;
  headSha: string;
}
/**
 * How a read is scheduled: `false` for the reader's own request, `true` for queue preparation, `'view'` for a read the
 * view makes for a file on or near the screen (foreground, outside automatic pacing, never in an interactive slot:
 * hunk scopes, #393), or `{ predicted }` for a navigation prediction labelled by destination kind, such as
 * `pr-tab:changes`.
 */
export type InspectionMode = boolean | 'view' | { predicted: string };
/**
 * User reads outrank view reads and predictions, which outrank queue preparation. A pending read is reused only by a
 * lower or equal rank.
 */
export const inspectionRank = (mode: InspectionMode = false) => (mode === false ? 2 : mode === true ? 0 : 1);
export interface InspectionLoadOptions {
  requestId?: string;
  background?: boolean;
  /** A navigation prediction, labelled by destination kind. Foreground, never interactive, predicted budget. */
  predicted?: string;
  /** A view read: foreground, never interactive, charged to the user like hover intent. */
  view?: boolean;
  revision?: Pick<InspectionRevision, 'baseSha' | 'headSha'>;
  /**
   * Files whose contents did not match their patch at this revision (a diff's gaps went stale): the read lists the
   * PR's files again even when the revision's inventory is saved, and drops these files' saved contents.
   */
  recheck?: InspectionRecheck;
}
export interface InspectionRecheck {
  baseSha: string;
  headSha: string;
  paths: string[];
}
/** A recheck from the renderer, or undefined when it is not one: revision SHAs and at most 300 paths. */
export function validRecheck(value: unknown): InspectionRecheck | undefined {
  if (!value || typeof value !== 'object') return;
  const { baseSha, headSha, paths } = value as Partial<InspectionRecheck>;
  if (typeof baseSha !== 'string' || typeof headSha !== 'string' || !Array.isArray(paths)) return;
  const clean = paths.filter((path): path is string => typeof path === 'string' && !!path && path.length < 4096).slice(0, 300);
  return clean.length ? { baseSha, headSha, paths: clean } : undefined;
}
export type PrFileSide =
  | { kind: 'absent' }
  | { kind: 'text'; content: string }
  | { kind: 'image'; dataUrl: string }
  | { kind: 'lfs'; pointer: LfsPointer };
export interface PrFileContents {
  lfs?: boolean;
  before: PrFileSide;
  after: PrFileSide;
}
export interface FileChatMessage {
  role: 'user' | 'assistant';
  content: string;
}
export interface FileChatRequest extends PrFileRequest {
  requestId?: string;
  question: string;
  selection?: string;
  history: FileChatMessage[];
  provider: Provider;
  model: ModelId;
  effort?: import('./effort').Effort;
  /** Tokens of PR-wide context to send (lib/chat-pr-context.ts). */
  contextTokens?: number;
}
/**
 * Ask the model to draft a suggestion (#405, phase 5): replacement text for exactly the new-side lines
 * `startLine`..`line` of the file, as `lines` read at `headSha`. The answer comes back between the tags of
 * lib/suggestions.ts `parseDraftedSuggestion`, and only ever lands in the comment composer as an unsaved draft.
 */
export interface SuggestionDraftRequest extends PrFileRequest {
  requestId?: string;
  startLine: number;
  line: number;
  /** The lines as the reviewer selected them. The main process checks they still read so at the PR's head. */
  lines: string[];
  /** What to change, in the reviewer's words: optional. */
  instruction?: string;
  provider: Provider;
  model: ModelId;
  effort?: import('./effort').Effort;
  contextTokens?: number;
}
/** What a suggestion request returns: the replacement lines. An empty list deletes the selected lines. */
export interface SuggestionDraftResult {
  lines: string[];
}
export const changesRevision = (value: Pick<PrMetadata, 'baseSha' | 'headSha'>) => `${value.baseSha}:${value.headSha}`;
export const fileRevisionKey = (url: string, path: string, baseSha: string, headSha: string) =>
  JSON.stringify([url, path, baseSha, headSha]);
/** What a file revision's Viewed mark is kept under: every revision with the same change shares it. */
export const changeContentKey = (url: string, path: string, changeId: string) => JSON.stringify([url, path, changeId]);

/** Zero changed lines alone is not proof: binary replacements also report zero. */
export function isUnchangedMove(file: PrChangeFile, contents?: PrFileContents): boolean {
  if (file.status !== 'renamed' || !file.previousPath || file.additions || file.deletions || !contents) return false;
  const { before, after } = contents;
  if (before.kind === 'text' && after.kind === 'text') return before.content === after.content;
  if (before.kind === 'image' && after.kind === 'image') return before.dataUrl === after.dataUrl;
  if (before.kind === 'lfs' && after.kind === 'lfs')
    return before.pointer.oid === after.pointer.oid && before.pointer.size === after.pointer.size;
  return false;
}

import type { Root } from 'hast';
import type { GitHubMarkdownSource } from './github-markdown';
import type { MarkdownDiffStyle } from './markdown-block-diff';
export type MarkdownSide = 'before' | 'after';
export interface MarkdownLocation {
  side: MarkdownSide;
  start: number;
  end: number;
}
export interface MarkdownReviewRequest {
  before: string | null;
  after: string | null;
  beforeSource: GitHubMarkdownSource;
  afterSource: GitHubMarkdownSource;
  /** How changed blocks show their edits; `auto` when absent (lib/markdown-block-diff.ts). */
  diffStyle?: MarkdownDiffStyle;
}
export interface MarkdownReviewBlock {
  sourceGap?: boolean;
  id: string;
  change: 'unchanged' | 'added' | 'removed' | 'changed' | 'moved';
  tree: Root;
  before?: MarkdownLocation;
  after?: MarkdownLocation;
}
export interface MarkdownReview {
  /** Saved topic sections, rather than a complete document. */
  excerpt?: boolean;
  blocks: MarkdownReviewBlock[];
  clean: Root;
  deleted: boolean;
  sourceOnly: boolean;
}
export const isMarkdownFile = (path: string) => /\.(md|markdown|mdown|mkd)$/i.test(path);

import { explanationModelLabel } from './explanation-options';
import { isWorktreeUrl } from './local-url';
import type { ReviewGuide } from './types';

/**
 * What an explanation explains and how it was made, from data it saved: its head and base revisions, the model, and
 * when it was written (`generatedAt`; older explanations fall back to their snapshot's time). A value that is missing
 * or not what it claims to be is left out, never guessed.
 */
export interface ExplanationProvenance {
  /**
   * A worktree explanation (local work): its head is a hash Gnosis made of uncommitted files, not a commit, so it is
   * never shown; the line says it explains the working tree.
   */
  worktree?: boolean;
  head?: string;
  base?: string;
  model?: string;
  /** ISO time. */
  when?: string;
}

const sha = (value: unknown) => (typeof value === 'string' && /^[0-9a-f]{7,64}$/i.test(value) ? value : undefined);
const time = (value: unknown) =>
  typeof value === 'string' && value && Number.isFinite(Date.parse(value)) ? value : undefined;

export function explanationProvenance(
  review: Pick<ReviewGuide, 'prUrl' | 'headSha' | 'baseSha' | 'generatedWith' | 'explanationOptions' | 'generatedAt' | 'snapshot'>
): ExplanationProvenance {
  const worktree = isWorktreeUrl(review.prUrl);
  const head = worktree ? undefined : sha(review.headSha);
  const base = sha(review.baseSha);
  const generated = review.generatedWith;
  const model =
    explanationModelLabel(generated) ??
    (typeof generated?.model === 'string' && generated.model.trim() ? generated.model.trim() : undefined) ??
    explanationModelLabel(review.explanationOptions);
  const when = time(review.generatedAt) ?? time(review.snapshot?.capturedAt);
  return {
    ...(worktree ? { worktree } : {}),
    ...(head ? { head } : {}),
    ...(base ? { base } : {}), ...(model ? { model } : {}), ...(when ? { when } : {}) };
}

export const shortSha = (value: string) => value.slice(0, 7);

/** The line as plain text, for tests and accessible labels: "Explains head abc1234 against base def5678 · Model · when". */
export function provenanceText(provenance: ExplanationProvenance, formatWhen: (iso: string) => string): string {
  const parts: string[] = [];
  if (provenance.worktree)
    parts.push(`Explains the working tree${provenance.base ? ` against base ${shortSha(provenance.base)}` : ''}`);
  else if (provenance.head)
    parts.push(`Explains head ${shortSha(provenance.head)}${provenance.base ? ` against base ${shortSha(provenance.base)}` : ''}`);
  else if (provenance.base) parts.push(`Explains changes against base ${shortSha(provenance.base)}`);
  if (provenance.model) parts.push(provenance.model);
  if (provenance.when) parts.push(formatWhen(provenance.when));
  return parts.join(' · ');
}

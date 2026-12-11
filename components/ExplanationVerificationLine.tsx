import { useMemo } from 'react';
import { explanationVerificationNote } from '../lib/explanation-cant-tell';
import type { ReviewGuide } from '../lib/types';

/**
 * The verification note (lib/explanation-verification.ts): one quiet line at the overview's end. It names where claims
 * were removed, and leaves out what section 0's "Can't tell" items already say (lib/explanation-cant-tell.ts). None
 * when not saved.
 */
export function ExplanationVerificationLine({
  review,
  overviewShown,
}: {
  review: Pick<ReviewGuide, 'verification' | 'slides' | 'overviewGroundingRemoved'>;
  /** The overview's text shows here, so the line may name it as a place claims were removed from. */
  overviewShown: boolean;
}) {
  const note = useMemo(() => explanationVerificationNote(review, { overviewShown }), [review, overviewShown]);
  if (!note) return null;
  return <p className="explanation-verification">{note}</p>;
}

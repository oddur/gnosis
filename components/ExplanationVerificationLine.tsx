import { useMemo } from 'react';
import { readVerification, verificationNote } from '../lib/explanation-verification';
import type { ReviewGuide } from '../lib/types';

/** The verification note (lib/explanation-verification.ts): one quiet line at the overview's end. None when not saved. */
export function ExplanationVerificationLine({ review }: { review: Pick<ReviewGuide, 'verification'> }) {
  const note = useMemo(() => {
    const verification = readVerification(review.verification);
    return verification ? verificationNote(verification) : undefined;
  }, [review.verification]);
  if (!note) return null;
  return <p className="explanation-verification">{note}</p>;
}

import { createContext, useContext } from 'react';
import type { NarrativeCheck } from '../lib/narrative-review';

/** The section's cross-check notes (lib/narrative-review.ts), by the number its marks carry. */
export const NarrativeCheckContext = createContext<readonly NarrativeCheck[] | undefined>(undefined);

/**
 * A claim the optional cross-check could not confirm against the code: a quiet "Unconfirmed" label with what the code
 * shows. Fail closed: a mark without its note shows nothing.
 */
export function NarrativeCheckMark({ index }: { index: number }) {
  const checks = useContext(NarrativeCheckContext);
  const check = Number.isSafeInteger(index) ? checks?.[index] : undefined;
  if (!check || typeof check.note !== 'string' || !check.note.trim()) return null;
  return (
    <span className="narrative-check" role="note">
      <span className="narrative-check-label">Unconfirmed</span> {check.note}
    </span>
  );
}

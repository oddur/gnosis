import { useCallback, useEffect, useRef, useState } from 'react';

export type CopyState = 'idle' | 'copied' | 'failed';

/**
 * Clipboard write with a transient confirmation state, shared by every
 * copy affordance. Handles the two failure modes a bare
 * `writeText().then(...)` misses: the promise rejecting (in Electron,
 * NotAllowedError when the window loses focus — surfaced as `failed`
 * instead of silently doing nothing), and the reset timer outliving the
 * component or a rapid re-click (cleared on unmount and before each
 * re-arm, so state can't flicker or setState after unmount).
 */
export function useCopyToClipboard(resetMs = 1500): {
  state: CopyState;
  copy: (text: string) => void;
} {
  const [state, setState] = useState<CopyState>('idle');
  // The newest click owns the result, even if an earlier clipboard promise settles later.
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      attempt.current++;
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const flash = useCallback(
    (next: CopyState) => {
      setState(next);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState('idle'), resetMs);
    },
    [resetMs]
  );

  const copy = useCallback(
    (text: string) => {
      const id = ++attempt.current;
      if (timer.current) clearTimeout(timer.current);
      setState('idle');
      Promise.resolve()
        .then(() => navigator.clipboard.writeText(text))
        .then(
          () => { if (id === attempt.current) flash('copied'); },
          () => { if (id === attempt.current) flash('failed'); }
        );
    },
    [flash]
  );

  return { state, copy };
}

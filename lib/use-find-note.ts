import { useLayoutEffect, useRef } from 'react';
import { findStore } from './find-controller';

/**
 * A part of the screen says what find on this screen (lib/find-controller.ts) cannot search in it, while it is
 * mounted: a long list that mounts only the rows near its view, or the terminal's canvas. `note` is read when the bar
 * shows a result, so it costs nothing while no one searches; it returns nothing when everything is searched.
 */
export function useFindNote(note: () => string | undefined) {
  const latest = useRef(note);
  latest.current = note;
  useLayoutEffect(
    () =>
      findStore.register({
        notes: () => {
          const text = latest.current();
          return text ? [text] : [];
        },
      }),
    []
  );
}

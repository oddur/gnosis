/**
 * The Explanation's split between the prose column and the code column (components/ExplanationSplit.tsx). The reader
 * drags the separator between them; the prose column's share of the width is kept on this computer, for every PR, so
 * it follows the window as it resizes.
 *
 * The stylesheet does the layout from the share alone (`--explanation-text-share` in src/globals.css): it clamps the
 * prose column to the same bounds as `textWidth` here, so a window resize lays out once and runs no script. These
 * functions give the separator its pixel range and turn a dragged width back into a share.
 */
export const EXPLANATION_SPLIT_KEY = 'gnosis-explanation-split:v1';

/** Leave roughly two thirds for code until the reviewer moves the separator. */
export const DEFAULT_TEXT_SHARE = 0.34;
export const MIN_TEXT_SHARE = 0.25;
export const MAX_TEXT_SHARE = 0.7;
/** Below this the prose wraps a few words a line. */
export const MIN_TEXT_WIDTH = 280;
/** Below this a split diff cannot show its two sides. */
export const MIN_CODE_WIDTH = 360;
/** Arrow keys move the separator by this much; Shift moves it ten times as far. */
export const SPLIT_STEP = 16;

/**
 * What a section's grid shares between its columns, from the Explanation document's width: less the scrollbar
 * gutter (8px, kept by `scrollbar-gutter: stable`), the section's 24px padding on each side and the 32px gap.
 */
export const SPLIT_CHROME = 8 + 48 + 32;

export function availableWidth(documentWidth: number): number {
  return Math.max(0, documentWidth - SPLIT_CHROME);
}

/**
 * The width the separator keeps for its pixel range when the document is measured at `measured`. A resize does not
 * render it again: its ARIA values changing on every step of a window resize cost a style recalc per step wherever
 * Chromium keeps an accessibility tree (#661). It shows or hides at once, as the width reaches or leaves 0; it takes
 * the measured width when the reader reaches for it (components/ExplanationSplit.tsx).
 */
export function separatorWidth(shown: number, measured: number): number {
  return (shown > 0) === (measured > 0) ? shown : measured;
}

/** A share in range, or the default for anything that is not a number. */
export function clampShare(share: number): number {
  if (!Number.isFinite(share)) return DEFAULT_TEXT_SHARE;
  return Math.min(MAX_TEXT_SHARE, Math.max(MIN_TEXT_SHARE, share));
}

/**
 * The prose column's pixel range at this width. The pixel floors win over the shares; when the window is too narrow
 * for both floors the prose keeps its floor, as CSS `clamp()` does (the stacked layout takes over well before that).
 */
export function textWidthBounds(available: number): { min: number; max: number } {
  const min = Math.max(MIN_TEXT_WIDTH, available * MIN_TEXT_SHARE);
  const max = Math.min(available * MAX_TEXT_SHARE, available - MIN_CODE_WIDTH);
  return { min: Math.round(min), max: Math.round(Math.max(min, max)) };
}

/** The prose column's width for a share, as the stylesheet computes it. */
export function textWidth(share: number, available: number): number {
  const { min, max } = textWidthBounds(available);
  return Math.round(Math.min(max, Math.max(min, clampShare(share) * available)));
}

/** The share a dragged width stands for. */
export function shareFromWidth(width: number, available: number): number {
  if (!(available > 0)) return DEFAULT_TEXT_SHARE;
  return clampShare(Math.round((width / available) * 1000) / 1000);
}

/** Reads the saved share. Anything else, or nothing, is the default. */
export function parseTextShare(raw: string | null): number {
  if (raw === null || raw.trim() === '') return DEFAULT_TEXT_SHARE;
  return clampShare(Number(raw));
}

/** Storage may be missing or refuse access (a sandboxed page); the default split works without it. */
const appStorage = (): Storage | undefined => (typeof localStorage === 'undefined' ? undefined : localStorage);

export function readTextShare(storage?: Pick<Storage, 'getItem'>): number {
  try {
    return parseTextShare((storage ?? appStorage())?.getItem(EXPLANATION_SPLIT_KEY) ?? null);
  } catch {
    return DEFAULT_TEXT_SHARE;
  }
}

/** Keeps a share, or forgets it on reset, so the default can change later. */
export function writeTextShare(share: number | undefined, storage?: Pick<Storage, 'setItem' | 'removeItem'>) {
  try {
    const target = storage ?? appStorage();
    if (share === undefined) target?.removeItem(EXPLANATION_SPLIT_KEY);
    else target?.setItem(EXPLANATION_SPLIT_KEY, String(clampShare(share)));
  } catch {
    /* Optional: the default split still works. */
  }
}

/**
 * Every open Explanation follows the saved share: a split in this window hears a save here at once, and one in
 * another window hears it through the `storage` event. A split that follows the latest share never writes a stale one.
 */
type ShareListener = (share: number) => void;
const shareListeners = new Set<ShareListener>();

function emitTextShare(share: number) {
  for (const listener of [...shareListeners]) listener(share);
}

function onShareStorage(event: StorageEvent) {
  // A null key is storage cleared.
  if (event.key === EXPLANATION_SPLIT_KEY || event.key === null) emitTextShare(parseTextShare(event.newValue));
}

export function subscribeTextShare(listener: ShareListener): () => void {
  shareListeners.add(listener);
  const target = typeof window === 'undefined' ? undefined : window;
  if (shareListeners.size === 1) target?.addEventListener('storage', onShareStorage);
  return () => {
    if (!shareListeners.delete(listener)) return;
    if (shareListeners.size === 0) target?.removeEventListener('storage', onShareStorage);
  };
}

/** Keeps a share (or forgets it on reset) and tells every split in this window. */
export function saveTextShare(share: number | undefined, storage?: Pick<Storage, 'setItem' | 'removeItem'>) {
  writeTextShare(share, storage);
  emitTextShare(share === undefined ? DEFAULT_TEXT_SHARE : clampShare(share));
}

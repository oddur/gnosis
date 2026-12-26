/**
 * How long a jump to a line keeps trying (#447): a move note's link to another file, a chat trace chip, a pinned crumb,
 * a tree symbol row. A jump retries until its line has rendered and holds still in view. It ends sooner only for a
 * real reason: the reader scrolls, another jump starts, or its file leaves the diff. On a slow machine the file, its
 * slice or its highlighted lines can take seconds to render, so no short time or frame count ends it. This ceiling
 * only keeps a jump to a line that never renders (in a hunk the view keeps collapsed) from running on for good.
 */
export const JUMP_CEILING_MS = 15_000;

/** A jump with its line not yet rendered, or not yet still in view, after JUMP_CEILING_MS has given up. */
export const jumpOutOfTime = (elapsed: number) => elapsed >= JUMP_CEILING_MS;

/**
 * One frame of an eased jump to a place in a diff (ChangesDiff's `goTo`):
 * - `on`: still scrolling, or its place is not rendered yet (no place found): look again next frame;
 * - `landed`: on its place, exactly, two frames running;
 * - `best`: it reached a place but never an exact one that holds, for `settleFrames` frames once there (an estimated
 *   place, a place that keeps shifting): it lands there as best it can, as it always has;
 * - `over`: JUMP_CEILING_MS passed with no place found.
 */
export type JumpPhase = 'on' | 'landed' | 'best' | 'over';
export function jumpPhase({
  moving,
  still,
  placed,
  settleFrames,
  elapsed,
}: {
  moving: boolean;
  /** Frames running on its exact place. */
  still: number;
  /** Frames since it first stopped moving with a place found. */
  placed: number;
  settleFrames: number;
  elapsed: number;
}): JumpPhase {
  if (moving) return 'on';
  if (still >= 2) return 'landed';
  if (placed >= settleFrames) return 'best';
  if (placed === 0 && jumpOutOfTime(elapsed)) return 'over';
  return 'on';
}

/**
 * The line a jump to a range goes to, of the range's rendered lines: the first that shows (has a layout box). A line
 * rendered hidden (a quiet row, a collapsed part) is the answer only when none shows, as not `shown`: the jump waits
 * for a render that shows one rather than scrolling to nothing.
 */
export function firstShownLine<T extends { number: number }>(candidates: readonly T[], shows: (candidate: T) => boolean) {
  const sorted = [...candidates].sort((a, b) => a.number - b.number);
  const shown = sorted.find(shows);
  if (shown) return { ...shown, shown: true };
  return sorted.length ? { ...sorted[0], shown: false } : undefined;
}

/**
 * Whether a jump's line is in view: wholly inside the view, or, for a line taller than the view (a long wrapped line),
 * with its top in view, or filling the view.
 */
export function lineInView(line: { top: number; bottom: number }, view: { top: number; bottom: number }): boolean {
  if (line.bottom <= view.top || line.top >= view.bottom) return false;
  if (line.top >= view.top && line.bottom <= view.bottom) return true;
  const taller = line.bottom - line.top > view.bottom - view.top;
  return taller && (line.top >= view.top || (line.top <= view.top && line.bottom >= view.bottom));
}

/** While a jump waits for a line rendered but not shown, it looks again this often: CSS alone can show it. */
export const HIDDEN_LINE_LOOK_MS = 150;

/** What the reader does to scroll: any of these stops a jump from correcting the view (#417). */
export const READER_SCROLLS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
/** The keys that scroll the diff, and so stop a jump on its way; any other key (V, Enter, n) leaves it to land. */
export const JUMP_STOPPING_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
/** Whether an event of READER_SCROLLS is the reader's own scroll. */
export const readerScrolls = (event: Event) =>
  !(typeof KeyboardEvent !== 'undefined' && event instanceof KeyboardEvent && !JUMP_STOPPING_KEYS.has(event.key));

/** Where a jump's line was on the last frame it was read in view, and on how many frames running. */
export interface LineLook {
  top?: number;
  still: number;
  /** When (ms into the jump) it first held still in view with the layout above it still to change. */
  settleFrom?: number;
}
/**
 * The jump's line on this frame: its top, and whether it is in view. Undefined while it is not rendered. `settlingAbove`:
 * the layout between the view's top and the line is still to change (a diff not drawn yet, a row not placed again yet),
 * so the line will move down when it does (lib/diff-heights.ts `diffLayoutPendingAbove`).
 */
export type LineRead = { top: number; inView: boolean; settlingAbove?: boolean } | undefined;
/**
 * - `wait`: the line is not rendered yet; look again when the diff renders more.
 * - `scroll`: the line is rendered but out of view; scroll to it, then look again next frame.
 * - `hold`: in view, but it moved since the last frame (late rows above it), or the layout above it is still to change;
 *   look again next frame.
 * - `landed`: in view at the same place two frames running, with the layout above it at rest, or after holding for it
 *   SETTLE_HOLD_MS.
 * - `over`: JUMP_CEILING_MS passed first.
 */
export type LineAction = 'wait' | 'scroll' | 'hold' | 'landed' | 'over';

/** One look of a jump for its line (PrFileInspection's source jump): what to do next, and what to remember. */
export function lookForLine(look: LineLook, read: LineRead, elapsed: number): { action: LineAction; look: LineLook } {
  const { settleFrom } = look;
  if (read?.inView) {
    const same = look.top !== undefined && Math.abs(read.top - look.top) < 1;
    const still = same ? look.still + 1 : 1;
    if (still >= 2) {
      // Held for the layout above it for SETTLE_HOLD_MS at most, counted from the first frame it would have landed: a
      // diff that never draws must not keep the jump going, or have it pull the view back much later.
      const from = read.settlingAbove ? (settleFrom ?? elapsed) : settleFrom;
      if (!read.settlingAbove || elapsed - (from ?? elapsed) >= SETTLE_HOLD_MS) return { action: 'landed', look: { top: read.top, still, settleFrom: from } };
      if (jumpOutOfTime(elapsed)) return { action: 'over', look: { top: read.top, still, settleFrom: from } };
      return { action: 'hold', look: { top: read.top, still, settleFrom: from } };
    }
    if (jumpOutOfTime(elapsed)) return { action: 'over', look: { top: read.top, still, settleFrom } };
    return { action: 'hold', look: { top: read.top, still, settleFrom } };
  }
  if (jumpOutOfTime(elapsed)) return { action: 'over', look: { still: 0, settleFrom } };
  return { action: read ? 'scroll' : 'wait', look: { still: 0, settleFrom } };
}

/**
 * The stream holds a file's top in place after it scrolls to the file (CommitDiffStream), while rows above it measure:
 * STREAM_HOLD_MS from the request, and for at least STREAM_HOLD_MS after the row was first placed where it was asked.
 * A row a slow machine has not rendered keeps the hold until it is placed, up to JUMP_CEILING_MS in all. The reader's
 * own scroll, and another jump, end the hold at once (the stream drops it).
 */
export const STREAM_HOLD_MS = 1_500;
/** How long a line jump that holds still in view waits at most for the layout above it to come to rest. */
export const SETTLE_HOLD_MS = STREAM_HOLD_MS;
export interface StreamHold {
  /** When the stream was asked to go to the file. */
  asked: number;
  /** When it first placed the row (where asked, or as far as the stream scrolls). */
  placedAt?: number;
  /** Let go before its time (a Viewed tick): the file stays the stream's remembered place, but is not put back. */
  released?: boolean;
}
export function streamHolds(hold: StreamHold, now: number): boolean {
  if (hold.released) return false;
  if (jumpOutOfTime(now - hold.asked)) return false;
  if (hold.placedAt === undefined) return true;
  return now - hold.asked < STREAM_HOLD_MS || now - hold.placedAt < STREAM_HOLD_MS;
}

/**
 * Whether a pinned crumb's jump still waits for its reveal before it scrolls. `pending`: it asked for lines that have
 * not rendered yet. While a read the reveal needs is going (a topic's sides), it waits for that read, which ends in
 * lines or an error; after that, `maxFrames` frames at most for the lines to render, as a reveal the view cannot make
 * changes nothing. A read that never ends gives up at JUMP_CEILING_MS, as a jump's search for its line does.
 */
export function waitsForReveal({ pending, reading, framesWaited, maxFrames, elapsed }: { pending: boolean; reading: boolean; framesWaited: number; maxFrames: number; elapsed: number }): boolean {
  if (!pending || jumpOutOfTime(elapsed)) return false;
  return reading || framesWaited < maxFrames;
}

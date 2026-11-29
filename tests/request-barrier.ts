/**
 * Holds fake GitHub responses in groups of the given sizes. A group is released only once all its requests have
 * started, so a test proves requests run together by order, not by timing: requests that ran one after another
 * would never fill their group, and the test fails on its timeout. Requests after the last group pass straight on.
 */
export function requestBarrier(sizes: readonly number[]) {
  const groups = [...sizes];
  let waiting: (() => void)[] = [];
  return (): Promise<void> => {
    if (!groups.length) return Promise.resolve();
    const held = new Promise<void>((resolve) => waiting.push(resolve));
    if (waiting.length === groups[0]) {
      groups.shift();
      const released = waiting;
      waiting = [];
      for (const release of released) release();
    }
    return held;
  };
}

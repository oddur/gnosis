// The real timer and clock, taken when this module loads: before any test fakes `setTimeout` or `Date`. A wait under
// fake timers still polls, and its backstop still fires with the state.
const realSetTimeout = globalThis.setTimeout;
const realNow = performance.now.bind(performance);

/**
 * Polls `check` until it returns a value other than `undefined`, `false` or `null`, and returns it. The poll interval is
 * not part of what is tested. The backstop only catches a hang: it is long, so a slow runner never reaches it, and it
 * fails with `state()`, so the log alone explains what was waited on. It runs on real time, also under fake timers.
 */
export async function waitUntil<T>(
  check: () => T | false | null | undefined | Promise<T | false | null | undefined>,
  label: string,
  state: () => unknown = () => undefined,
  backstopMs = 30_000
): Promise<T> {
  const deadline = realNow() + backstopMs;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false && value !== null) return value;
    if (realNow() > deadline) throw new Error(`Timed out after ${backstopMs} ms waiting for ${label}. State: ${JSON.stringify(state())}`);
    await new Promise((resolve) => realSetTimeout(resolve, 5)); // timing-ok: poll
  }
}

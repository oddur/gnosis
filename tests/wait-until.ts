/**
 * Polls `check` until it returns a value other than `undefined`, `false` or `null`, and returns it. The poll interval is
 * not part of what is tested. The backstop only catches a hang: it is long, so a slow runner never reaches it, and it
 * fails with `state()`, so the log alone explains what was waited on.
 */
export async function waitUntil<T>(
  check: () => T | false | null | undefined | Promise<T | false | null | undefined>,
  label: string,
  state: () => unknown = () => undefined,
  backstopMs = 30_000
): Promise<T> {
  const deadline = Date.now() + backstopMs;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false && value !== null) return value;
    if (Date.now() > deadline) throw new Error(`Timed out after ${backstopMs} ms waiting for ${label}. State: ${JSON.stringify(state())}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

import type { WebContents, WebFrameMain } from 'electron';
import fs from 'node:fs';

/**
 * Time limits for the harness's calls into a page (#447).
 *
 * `webContents.executeJavaScript` waits until the main frame stops loading, sends the code to the page and then waits
 * for its answer. Nothing settles that wait when the document that got the code goes away first: the renderer crashes,
 * or a navigation disposes the frame. The suite then hung until the runner killed it, with no clue to the cause.
 *
 * Every test window's `executeJavaScript` goes through `limitPageCalls` (tests/electron-test-shim.ts), so each suite's
 * own `js` helper fails fast: within a few seconds when the page is gone, and after `HARNESS_CALL_LIMIT_MS` otherwise.
 * The error names the code, how long it waited, and the page's URL and state. `timedJs` sets a shorter limit for one call.
 */

/** The suite's own time limit, its last-resort ceiling, set by scripts/test-workbench.mjs. */
export const SUITE_LIMIT_VARIABLE = 'GNOSIS_SUITE_LIMIT_MS';

/**
 * The longest one call may take. Some checks run one long script on purpose: syntax-scope scrolls 200 frames at 1/6 CPU
 * in a single call, which took 75–117 s on a Windows runner, so the limit is 180 s. That is shorter than the 300 s
 * scripts/run-browser-suites.mjs waits for progress before it stops a suite as hung, so a call that never returns fails
 * with the page's state first. interaction-perf and header-stability used to get longer calls, but their longest
 * stretches without output were 108 s and 24 s in four CI runs on Linux, macOS and Windows (2026-11-30 to 12-02), and
 * one stretch can hold several calls. Only the local-only runs with an hour's limit (conflict-gallery, the structure
 * bench) do longer work in one call, and their calls may run until 15 s before that limit.
 */
export function harnessCallLimitMs(suiteLimitMs = Number(process.env[SUITE_LIMIT_VARIABLE])): number {
  if (!Number.isFinite(suiteLimitMs) || suiteLimitMs <= 0) return 180_000;
  const beforeKill = Math.max(suiteLimitMs - 15_000, 5_000);
  return suiteLimitMs >= 3_600_000 ? beforeKill : Math.min(180_000, beforeKill);
}

/**
 * Set by scripts/run-browser-suites.mjs: a file to touch whenever a call into a page returns. Many suites print nothing
 * until they pass, so their runner tells a slow suite from a hung one by this, and prints the last call on a hang.
 */
const progressFile = process.env.GNOSIS_SUITE_PROGRESS_FILE;
let progressNoted = 0;

/** Records that a call into the page returned, at most once a second. */
function noteProgress(code: string) {
  const now = Date.now();
  if (!progressFile || now - progressNoted < 1_000) return;
  progressNoted = now;
  try {
    fs.writeFileSync(progressFile, code.slice(0, 300));
  } catch {
    // Progress is a hint for the runner's watchdog; the suite goes on without it.
  }
}
export const HARNESS_CALL_LIMIT_MS = harnessCallLimitMs();
/** Once the page that got the code is gone, how long its answer may still take to arrive. */
const GONE_GRACE_MS = 2_000;

type Run = (code: string, userGesture?: boolean) => Promise<unknown>;

/** What happened to a page since it was first watched. */
interface PageWatch {
  /** Main-frame documents committed; the document that got a call is gone once this grows. */
  documents: number;
  /** Why calls sent now cannot be answered. A crashed renderer's reason lasts until the page loads again. */
  gone?: string;
  destroyed?: boolean;
  listeners: Set<() => void>;
}

/**
 * A call that gave up. One nobody awaits any more (a lost Promise.race, a call left running at the end of a suite) is
 * only logged by the shim, as such a call used to stay pending without failing anything.
 */
export class HarnessCallTimeout extends Error {
  override name = 'HarnessCallTimeout';
}

const untimed = new WeakMap<WebContents, Run>();
const watches = new WeakMap<WebContents, PageWatch>();

/** Routes every `executeJavaScript` on `contents` through the time limit. */
export function limitPageCalls(contents: WebContents, limitMs = HARNESS_CALL_LIMIT_MS): void {
  if (untimed.has(contents)) return;
  const run: Run = contents.executeJavaScript.bind(contents);
  untimed.set(contents, run);
  contents.executeJavaScript = ((code: string, userGesture?: boolean) =>
    timed(contents, run, code, userGesture, limitMs)) as typeof contents.executeJavaScript;
}

/** Runs `code` in the page and fails after `ms`, or soon after the page goes away, with what the page was doing. */
export function timedJs<T = unknown>(contents: WebContents, code: string, ms = HARNESS_CALL_LIMIT_MS): Promise<T> {
  const run = untimed.get(contents) ?? (contents.executeJavaScript.bind(contents) as Run);
  return timed(contents, run, code, false, ms) as Promise<T>;
}

function watch(contents: WebContents): PageWatch {
  let state = watches.get(contents);
  if (state) return state;
  const page: PageWatch = { documents: 0, listeners: new Set() };
  state = page;
  watches.set(contents, page);
  const notify = () => {
    for (const listener of [...page.listeners]) listener();
  };
  // Calls pending at a crash have already started their grace period; later calls go to the new renderer.
  const recovered = () => {
    if (!page.destroyed) page.gone = undefined;
  };
  contents.on('did-start-loading', recovered);
  contents.on('did-navigate', () => {
    recovered();
    page.documents++;
    notify();
  });
  contents.on('render-process-gone', (_event, details) => {
    page.gone ??= `the renderer process is gone (${details.reason}, exit code ${details.exitCode})`;
    notify();
  });
  contents.once('destroyed', () => {
    page.destroyed = true;
    page.gone = 'the page was destroyed';
    notify();
  });
  return page;
}

function timed(
  contents: WebContents,
  run: Run,
  code: string,
  userGesture: boolean | undefined,
  limitMs: number
): Promise<unknown> {
  if (contents.isDestroyed()) return run(code, userGesture);
  const page = watch(contents);
  const started = Date.now();
  // Electron sends the code at once when the page has loaded, and otherwise on the main frame's next did-stop-loading.
  const loaded = Boolean(contents.getURL()) && !contents.isLoadingMainFrame();
  const result = run(code, userGesture);
  // An answer that comes after this call gave up must not become an unhandled rejection (the shim fails on those).
  result.catch(() => {});
  let sentAt: number | undefined = loaded ? page.documents : undefined;
  // Electron's own did-stop-loading listener was added by run() above, so it sends the code before this one runs.
  const onStop = () => {
    sentAt = page.documents;
  };
  if (!loaded) contents.once('did-stop-loading', onStop);

  let grace: ReturnType<typeof setTimeout> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let check = () => {};
  const cleanup = () => {
    clearTimeout(limit);
    clearTimeout(grace);
    page.listeners.delete(check);
    if (!contents.isDestroyed()) contents.off('did-stop-loading', onStop);
  };
  const failure = new Promise<never>((_, reject) => {
    const fail = (why: string) => {
      cleanup();
      void describePage(contents).then((state) => {
        const waited = ((Date.now() - started) / 1000).toFixed(1);
        const phase = sentAt === undefined ? 'waiting for the page to stop loading' : 'waiting for the page to answer';
        reject(
          new HarnessCallTimeout(
            `executeJavaScript did not return after ${waited}s (${phase}): ${why}.\n  Code: ${code.slice(0, 300)}${code.length > 300 ? '…' : ''}\n  Page: ${state}`
          )
        );
      });
    };
    check = () => {
      if (grace) return;
      const why =
        page.gone ??
        (sentAt !== undefined && page.documents > sentAt ? 'the page navigated away before it answered' : undefined);
      if (why) grace = setTimeout(() => fail(why), GONE_GRACE_MS);
    };
    limit = setTimeout(() => fail(`it went past its ${limitMs / 1000}s limit`), limitMs);
  });
  page.listeners.add(check);
  check();
  // The page's own answer or error passes through as it is.
  return Promise.race([result, failure]).finally(() => {
    cleanup();
    noteProgress(code);
  });
}

/** The page's URL and load state, and its document's state when the frame still answers within 2 s. */
export async function describePage(contents: WebContents): Promise<string> {
  // A call that gave up must always reject, so reading a disposed page must not throw.
  try {
    return await readPage(contents);
  } catch (error) {
    return `page unreadable: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function readPage(contents: WebContents): Promise<string> {
  if (contents.isDestroyed()) return 'destroyed';
  const parts = [
    `url ${contents.getURL().slice(0, 200) || '(none)'}`,
    `loading ${contents.isLoading()}`,
    `main frame loading ${contents.isLoadingMainFrame()}`,
    `crashed ${contents.isCrashed()}`,
  ];
  let frame: WebFrameMain | undefined;
  try {
    frame = contents.mainFrame;
  } catch {
    // A disposed frame can throw when it is read.
  }
  if (!frame || frame.isDestroyed()) parts.push('main frame destroyed');
  else {
    if (frame.detached) parts.push('main frame detached');
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The frame answers while the page loads, unlike webContents.executeJavaScript; a disposed one may not answer at all.
    const state = await Promise.race([
      frame
        .executeJavaScript(
          'JSON.stringify({readyState: document.readyState, root: document.querySelector("#root")?.childElementCount ?? null, text: document.body?.innerText.slice(0, 300) ?? ""})'
        )
        .then(String, (error: unknown) => `unreadable: ${error instanceof Error ? error.message : String(error)}`),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve('the main frame did not answer within 2s'), 2_000);
      }),
    ]);
    clearTimeout(timer);
    parts.push(`document ${state}`);
  }
  return parts.join(', ');
}

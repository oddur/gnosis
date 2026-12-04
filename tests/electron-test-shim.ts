// Browser checks import 'electron' through this module (see scripts/electron-test-build.mjs).
// macOS clamps windows to the screen, so a 1280x1200 test window on a small CI display
// silently shrinks and size-dependent assertions time out. Allow every test window to
// exceed the display so layouts depend only on the sizes the tests ask for.
import * as electron from 'electron';
import fs from 'node:fs';
import { FIXTURE_CLOCK_OFFSET, shiftClock } from './fixture-clock';
import { HarnessCallTimeout, limitPageCalls } from './timed-js';

// The fixture PRs carry fixed dates, so the suites run at a fixed moment (tests/fixture-clock.ts). The runner passes
// the offset; fixture pages get the same one, so main and renderer agree on "now".
if (process.env[FIXTURE_CLOCK_OFFSET]) shiftClock(Number(process.env[FIXTURE_CLOCK_OFFSET]));

// A suite may preserve storage across reloads, but must not restore another suite's tabs.
if (process.env.GNOSIS_BROWSER_TEST_PROFILE) {
  electron.app.setPath('userData', process.env.GNOSIS_BROWSER_TEST_PROFILE);
}

// A suite passes only when it says so (#265). The runner reads the code a suite exits with from
// GNOSIS_TEST_RESULT_FILE and fails an Electron exit code of 0 that has no recorded success.
// That closes three ways a failing suite used to exit 0:
// - app.quit() exits 0 whatever process.exitCode says;
// - Electron quits by itself once the last window closes, which can win the race against a
//   suite's own app.exit(1) after `win.destroy(); await cleanup()`;
// - an exception or rejection outside the suite's try block is only logged.
const app = electron.app;
const resultFile = process.env.GNOSIS_TEST_RESULT_FILE;
let recorded: number | undefined;
const report = (code: number) => {
  // The first result stands: an error after a suite ended must not turn its recorded pass into a failure.
  if (recorded !== undefined) return;
  recorded = code;
  if (resultFile) fs.writeFileSync(resultFile, String(code));
};
const exit = app.exit.bind(app);
// An uncaught error in a page, including a syntax error in a suite's own injected script, used to show only in suites
// that forward renderer console messages, and never failed one (#654). Every suite logs it with a fixed prefix, and a
// suite that would pass fails instead, listing them, as it does for an uncaught error in its own process.
const uncaughtPrefix = 'UNCAUGHT-RENDERER:';
/**
 * Uncaught page errors a suite causes on purpose, by message, each with the reason. They are still logged. Empty: the
 * explainer's fail-closed checks feed it bad JavaScript, but its frame reports those errors to the app itself
 * (lib/explainer-document.ts), so they are not uncaught.
 */
const expectedUncaught: { message: RegExp; reason: string }[] = [];
/** Each page's current document, counted per main-frame navigation, so a document's errors can be told apart. */
const documents = new WeakMap<Electron.WebContents, number>();
const uncaught: { line: string; contents: Electron.WebContents; document: number }[] = [];
function noteUncaught(contents: Electron.WebContents, line: string) {
  console.log(`${uncaughtPrefix} ${line}`);
  if (!expectedUncaught.some(({ message }) => message.test(line)))
    uncaught.push({ line, contents, document: documents.get(contents) ?? 0 });
}
/**
 * tests/workbench-ready.ts gives up on a fixture load that stalled, throws that document away and loads the page
 * again; the check runs on the new document. A load that stalls on the dev server's modules (a request refused with
 * ERR_INSUFFICIENT_RESOURCES, say) fails a module import and reports it as an uncaught error before the stall is
 * seen. That error belongs to the abandoned load, not to the app, so it does not fail the suite. It stays logged.
 * Called through a global, so workbench-ready works outside this shim too.
 */
function discardAbandonedLoad(contents: Electron.WebContents) {
  const document = documents.get(contents) ?? 0;
  for (let index = uncaught.length - 1; index >= 0; index--) {
    const entry = uncaught[index];
    if (entry.contents !== contents || entry.document !== document) continue;
    console.log(`${uncaughtPrefix} (not counted: the load was abandoned and loaded again) ${entry.line}`);
    uncaught.splice(index, 1);
  }
}
(globalThis as Record<symbol, unknown>)[Symbol.for('gnosis.discard-abandoned-load')] = discardAbandonedLoad;
/**
 * Pages whose renderer process tests/workbench-ready.ts is about to end, so their next document starts in a process of
 * its own (freshRenderer). That exit is the harness's, not a crash, so it does not fail the suite.
 */
const expectedExits = new WeakSet<Electron.WebContents>();
/** Returns a function that takes the expectation back, for an exit that never came. */
(globalThis as Record<symbol, unknown>)[Symbol.for('gnosis.expect-renderer-exit')] = (contents: Electron.WebContents) => {
  expectedExits.add(contents);
  return () => expectedExits.delete(contents);
};
/** A passing exit fails when a page had an uncaught error. */
function failOnUncaught(code: number) {
  if (code !== 0 || recorded !== undefined || !uncaught.length) return code;
  // Written synchronously: the process ends soon after, and a Windows pipe could drop a buffered line.
  fs.writeSync(
    2,
    `The suite passed, but its pages had ${uncaught.length} uncaught error(s) (${uncaughtPrefix} lines); failing it:\n` +
      uncaught.map(({ line }) => `  ${line}\n`).join('')
  );
  return 1;
}
/**
 * Page console messages and crash events reach this process after the page sent them, so an error a page reported just
 * before the suite ended may not have arrived yet. One round trip to each live page lets what it sent before arrive
 * first. A page that does not answer (busy or closing) does not hold the exit: the backstop ends the wait.
 */
const flushPagesBackstopMs = 2_000;
async function flushPages() {
  const pages = electron.webContents
    .getAllWebContents()
    .filter((contents) => !contents.isDestroyed() && !contents.isCrashed());
  let backstop: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(pages.map((contents) => contents.executeJavaScript('0').catch(() => undefined))),
    // timing-ok: backstop (a hang backstop for a page that never answers; the round trips above are what it waits on)
    new Promise((resolve) => (backstop = setTimeout(resolve, flushPagesBackstopMs))),
  ]);
  clearTimeout(backstop);
}
// How long app.exit may take to close the windows before the process ends without them.
const exitGraceMs = 10_000;
let exiting = false;
let exitCode = 0;
let passing: Promise<void> | undefined;
app.exit = (code = 0) => {
  // A pass is decided once the pages' last messages are in; a failure, or an exit after the result, ends at once.
  if (code === 0 && recorded === undefined && !exiting) {
    passing ??= flushPages().then(() => endWith(failOnUncaught(0)));
    return;
  }
  endWith(code);
};
function endWith(code: number) {
  report(code);
  exitCode = recorded ?? code;
  if (!exiting) {
    exiting = true;
    // app.exit destroys every window and quits once the last one is gone. On Windows CI that quit sometimes never came:
    // comment-editor and harness-environment printed their pass line, and Electron then ran until the suite's time limit
    // (#447, #554). The result is recorded above, so the process ends without them.
    setTimeout(() => {
      const open = electron.BrowserWindow.getAllWindows().map((window) =>
        window.isDestroyed() || window.webContents.isDestroyed() ? 'destroyed' : window.webContents.getURL().slice(0, 200)
      );
      // Written synchronously: the process ends next, and a Windows pipe could drop a buffered line.
      fs.writeSync(
        2,
        `Electron had not exited ${exitGraceMs / 1000}s after app.exit(${exitCode}); ending the process. Windows still open: ${open.length ? open.join(', ') : 'none'}.\n`
      );
      // Electron maps process.exit to app.exit; Node's reallyExit ends the process directly.
      const { reallyExit } = process as unknown as { reallyExit?: (code: number) => never };
      if (typeof reallyExit === 'function') reallyExit.call(process, exitCode);
      else process.kill(process.pid, 'SIGKILL');
    }, exitGraceMs);
  }
  exit(exitCode);
}
const quit = app.quit.bind(app);
app.quit = () => {
  const code = Number(process.exitCode ?? 0);
  if (code) {
    app.exit(code);
    return;
  }
  void flushPages().then(() => {
    const checked = failOnUncaught(0);
    if (checked) app.exit(checked);
    else {
      report(0);
      quit();
    }
  });
};
// Suites end by calling app.exit() or app.quit(); one that forgets times out instead of passing.
app.on('window-all-closed', () => {});
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(event, (error: unknown) => {
    // After a suite recorded its result, a page call left running (a lost Promise.race, a call nobody awaited) used to
    // stay pending; now that it gives up, it is only logged. Before that, it fails the suite like any other error.
    if (error instanceof HarnessCallTimeout && recorded !== undefined) {
      console.warn(`A page call left running after the suite ended gave up: ${error.message}`);
      return;
    }
    console.error(`${event}:`, error);
    if (recorded !== undefined) fs.writeSync(2, `The suite had already recorded exit code ${recorded}; keeping it.\n`);
    app.exit(1);
  });
}

// Uncaught page errors and renderer crashes fail a passing suite (failOnUncaught above).
app.on('web-contents-created', (_event, contents) => {
  // A main-frame navigation commits a new document (did-navigate is not sent for in-page navigations).
  contents.on('did-navigate', (_navigated, url) => {
    endDocument(contents);
    documents.set(contents, (documents.get(contents) ?? 0) + 1);
    const pid = contents.getOSProcessId();
    processPids.set(contents, pid);
    processDocuments.set(pid, (processDocuments.get(pid) ?? 0) + 1);
    documentUrls.set(documentKey(contents), url);
    documentProcesses.set(documentKey(contents), { pid, nth: processDocuments.get(pid) ?? 0 });
  });
  contents.once('destroyed', () => endDocument(contents));
  contents.on('console-message', ({ level, message, sourceId, lineNumber }) => {
    if (level === 'error' && message.startsWith('Uncaught'))
      noteUncaught(contents, `${message} (${sourceId || 'injected script'}:${lineNumber})`);
  });
  contents.on('render-process-gone', (_gone, { reason, exitCode }) => {
    // The OS may give the ended process's ID to a new one (Windows does), which must start with no bookkeeping.
    const pid = processPids.get(contents);
    if (pid !== undefined) forgetProcess(pid);
    if (expectedExits.delete(contents)) return;
    // A window the suite closes ends its renderer cleanly; only a crash or kill is worth reporting.
    if (reason !== 'clean-exit') noteUncaught(contents, `renderer process gone (${reason}, exit code ${exitCode})`);
  });
});

/*
 * Request bookkeeping for a stalled fixture load (#663): a page load in explanation-options had its module requests
 * refused with net::ERR_INSUFFICIENT_RESOURCES, a per-renderer-process limit, so the stall report needs what the
 * process had in flight, from which page and document, across documents. Logging only. It uses the webRequest events
 * that only observe (no suite sets them), so a suite's own onBeforeRequest is untouched.
 */
interface TrackedRequest {
  url: string;
  type: string;
  at: number;
  pid: number;
  document: string;
}
const inFlight = new Map<number, TrackedRequest>();
/**
 * Requests by document (`<webContents id>#<document>`): all, scripts, failed, and answered from the HTTP cache. A cache
 * hit sends no headers, so it is not in `requests`, yet it still holds one of the process's loaders while it runs.
 */
const documentRequests = new Map<string, { requests: number; scripts: number; failed: number; cached: number }>();
const documentUrls = new Map<string, string>();
/** Each document's renderer process, and how many main-frame documents that process had committed with it. */
const documentProcesses = new Map<string, { pid: number; nth: number }>();
/** Each page's renderer process, as of its last main-frame document. */
const processPids = new WeakMap<Electron.WebContents, number>();
function forgetProcess(pid: number) {
  processDocuments.delete(pid);
  insufficient.delete(pid);
  for (const [id, request] of inFlight) if (request.pid === pid) inFlight.delete(id);
}
/** Main-frame documents each renderer process has loaded. */
const processDocuments = new Map<number, number>();
/** net::ERR_INSUFFICIENT_RESOURCES failures by renderer process. */
const insufficient = new Map<number, number>();
let logDocumentRequests = false;
const documentKey = (contents: Electron.WebContents) => `${contents.id}#${documents.get(contents) ?? 0}`;
function endDocument(contents: Electron.WebContents) {
  if (!logDocumentRequests) return;
  const key = documentKey(contents);
  const counts = documentRequests.get(key);
  if (!counts) return;
  const pending = [...inFlight.values()].filter((request) => request.document === key).length;
  const renderer = documentProcesses.get(key);
  const where = renderer ? ` in renderer process ${renderer.pid} (its document ${renderer.nth})` : '';
  console.log(
    `requests: document ${key} (${documentUrls.get(key) ?? 'unknown'})${where} made ${counts.requests} requests, ` +
      `${counts.scripts} scripts, ${counts.failed} failed, ${pending} still in flight as it ended; ` +
      `${counts.cached} more answered from the cache`
  );
}
function trackRequests(session: Electron.Session) {
  const owner = (webContentsId: number | undefined) =>
    webContentsId === undefined ? undefined : electron.webContents.fromId(webContentsId);
  session.webRequest.onSendHeaders((details) => {
    const contents = owner(details.webContentsId);
    if (!contents || contents.isDestroyed()) return;
    const document = documentKey(contents);
    const counts = documentRequests.get(document) ?? { requests: 0, scripts: 0, failed: 0, cached: 0 };
    counts.requests++;
    if (details.resourceType === 'script') counts.scripts++;
    documentRequests.set(document, counts);
    inFlight.set(details.id, {
      url: details.url,
      type: details.resourceType,
      at: Date.now(),
      pid: contents.getOSProcessId(),
      document,
    });
  });
  session.webRequest.onCompleted((details) => {
    if (!inFlight.delete(details.id) && details.fromCache) {
      const contents = owner(details.webContentsId);
      if (!contents || contents.isDestroyed()) return;
      const document = documentKey(contents);
      const counts = documentRequests.get(document) ?? { requests: 0, scripts: 0, failed: 0, cached: 0 };
      counts.cached++;
      documentRequests.set(document, counts);
    }
  });
  session.webRequest.onErrorOccurred((details) => {
    const request = inFlight.get(details.id);
    inFlight.delete(details.id);
    const contents = owner(details.webContentsId);
    const pid = request?.pid ?? (contents && !contents.isDestroyed() ? contents.getOSProcessId() : -1);
    const document = request?.document ?? (contents && !contents.isDestroyed() ? documentKey(contents) : undefined);
    const counts = document ? documentRequests.get(document) : undefined;
    if (counts) counts.failed++;
    if (details.error === 'net::ERR_INSUFFICIENT_RESOURCES') insufficient.set(pid, (insufficient.get(pid) ?? 0) + 1);
  });
}
app.on('session-created', trackRequests);
// The default session too, in case it was made before the listener above (one listener per event: a repeat replaces it).
void app.whenReady().then(() => trackRequests(electron.session.defaultSession));
/** What a page's renderer process has in flight, for tests/workbench-ready.ts's stall report. */
function requestReport(contents: Electron.WebContents) {
  if (contents.isDestroyed()) return 'Request bookkeeping: the page is gone.';
  const pid = contents.getOSProcessId();
  const now = Date.now();
  const mine = [...inFlight.values()].filter((request) => request.pid === pid);
  const groups = new Map<string, TrackedRequest[]>();
  for (const request of mine) groups.set(request.document, [...(groups.get(request.document) ?? []), request]);
  const lines = [
    `Request bookkeeping for renderer process ${pid} (page ${contents.id}, now document ${documentKey(contents)}):`,
    `  documents this process has loaded: ${processDocuments.get(pid) ?? 0}`,
    `  net::ERR_INSUFFICIENT_RESOURCES failures in this process: ${insufficient.get(pid) ?? 0}`,
    `  in flight: ${mine.length}`,
  ];
  for (const [document, requests] of groups) {
    const counts = documentRequests.get(document);
    lines.push(
      `  document ${document} (${documentUrls.get(document) ?? 'unknown'}): ${requests.length} in flight of ` +
        `${counts?.requests ?? 0} made (${counts?.scripts ?? 0} scripts, ${counts?.failed ?? 0} failed, ` +
        `${counts?.cached ?? 0} more from the cache)`
    );
    for (const request of requests.slice(0, 10))
      lines.push(`    ${request.type} ${((now - request.at) / 1000).toFixed(1)}s ${request.url.slice(0, 200)}`);
    if (requests.length > 10) lines.push(`    … ${requests.length - 10} more`);
  }
  return lines.join('\n');
}
const shared = globalThis as Record<symbol, unknown>;
shared[Symbol.for('gnosis.request-report')] = requestReport;
/** A suite turns on one line per finished document: how many requests and scripts it made (explanation-options). */
shared[Symbol.for('gnosis.log-document-requests')] = () => {
  logDocumentRequests = true;
};

// @ts-expect-error -- Electron's typings use `export =`; esbuild re-exports the CommonJS module at bundle time.
export * from 'electron';

// capturePage() asks the compositor (Viz) for a copy of the current surface. Under Xvfb that
// request occasionally fails with "UnknownVizError", for example while a resize swaps the surface,
// and a later request succeeds. Screenshots are evidence, not assertions, so retry those failures.
const transientCapture = /UnknownVizError|VizSentEmptyBitmap|EmbeddingTokenChanged|Frame Gone|Timeout/;

// GNOSIS_TEST_WORK_AREA=1024x677 opens every test window no larger than that work area, as the macOS and Windows CI
// runners' screens do, so their layouts can be reproduced on a larger display. Like the runners, a later setSize or
// setContentSize is not clamped. A content size leaves room for a 35px title bar (the macOS runner's content is 642px).
const workArea = /^(\d+)x(\d+)$/.exec(process.env.GNOSIS_TEST_WORK_AREA ?? '');

function openingSize(options: Electron.BrowserWindowConstructorOptions) {
  if (!workArea) return {};
  const frame = options.useContentSize ? 35 : 0;
  return {
    width: Math.min(options.width ?? 800, Number(workArea[1])),
    height: Math.min(options.height ?? 600, Number(workArea[2]) - frame),
  };
}

export class BrowserWindow extends electron.BrowserWindow {
  constructor(options: Electron.BrowserWindowConstructorOptions = {}) {
    super({ enableLargerThanScreen: true, ...options, ...openingSize(options) });
    const contents = this.webContents;
    // Each call into the page fails fast when the page is gone, rather than hanging the suite (tests/timed-js.ts).
    limitPageCalls(contents);
    const capturePage = contents.capturePage.bind(contents) as (...args: unknown[]) => Promise<Electron.NativeImage>;
    contents.capturePage = (async (...args: unknown[]) => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await capturePage(...args);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (attempt >= 3 || contents.isDestroyed() || !transientCapture.test(message)) throw error;
          console.warn(`capturePage failed (${message}); retrying`);
          // timing-ok: retry (a capture the display refused for a moment is tried again; no check waits on the pause)
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
    }) as typeof contents.capturePage;
  }
}
// Electron recognises browser windows by constructor name (`win.constructor.name === 'BrowserWindow'` in
// BrowserWindow.getAllWindows and fromId). esbuild renames this subclass (e.g. "BrowserWindow2"), which would hide
// every test window from those lookups, so keep the name Electron expects.
Object.defineProperty(BrowserWindow, 'name', { value: 'BrowserWindow' });

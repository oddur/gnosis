import type { BrowserWindow, WebContents } from 'electron';
import { AssertionError } from 'node:assert';
import { isDeepStrictEqual } from 'node:util';
import { describePage, timedJs } from './timed-js';

export { describePage, timedJs } from './timed-js';

/** One poll of a condition answers at once on a live page; a page that does not is gone or stalled. */
const pollLimitMs = 30_000;

/** Activity exposes actions and steps for one task at a time. */
export async function inspectActivity(contents: WebContents, id: string): Promise<void> {
  const row = `document.querySelector(${JSON.stringify(`.activity-task[data-task-id="${id}"]`)})`;
  await waitFor(contents, `!!${row}`);
  await timedJs(contents, `${row}.querySelector('.activity-toggle[aria-expanded=false]')?.click()`);
  await waitFor(contents, `!!${row}?.querySelector('.activity-inspection')`);
}

/** Dev-page compilation is separate from interaction latency; queue rows are virtualized. */
export async function waitForWorkbenchQueue(contents: WebContents, expectedItems = 7): Promise<void> {
  const ready = `Boolean(document.querySelector('.queue-item')) && Boolean(window.electronAPI) && window.electronAPI.workbenchQueue().then(queue => queue.items.length === ${expectedItems})`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await timedJs(contents, ready, pollLimitMs)) return;
    await new Promise((resolve) => setTimeout(resolve, 100)); // timing-ok: poll
  }
  const state: unknown = await timedJs(
    contents,
    `({readyState:document.readyState,rows:document.querySelectorAll('.queue-item').length,api:!!window.electronAPI,text:document.body.innerText.slice(0,4000)})`
  );
  throw new Error(`Workbench queue did not become ready: ${JSON.stringify(state)}`);
}

/**
 * Waits until the app says `key` has settled (lib/test-settled.ts). The check runs in the page each time it is asked,
 * so a scroll or click the test just made counts. Read layout after this, not after a sleep or a number of frames.
 */
export async function waitSettled(contents: WebContents, key: string, timeoutMs = 15_000): Promise<void> {
  const check = `window.__gnosisSettled ? window.__gnosisSettled.settled(${JSON.stringify(key)}) : null`;
  const deadline = Date.now() + timeoutMs;
  let reason: unknown;
  while (Date.now() < deadline) {
    reason = await timedJs(contents, check, pollLimitMs);
    if (reason === true) return;
    if (reason === null) throw new Error(`waitSettled('${key}'): the page did not install the settled registry`);
    await new Promise((resolve) => setTimeout(resolve, 20)); // timing-ok: poll
  }
  throw new Error(`'${key}' did not settle within ${timeoutMs / 1000}s: ${String(reason)}\n${await pageDump(contents)}`);
}

/** The settled keys of what moves a diff's layout: heights near the view, stream rows, pinned headers, jumps, holds. */
export const DIFF_LAYOUT_KEYS = ['diff-heights', 'diff-stream', 'diff-stream-anchor', 'pinned-headers', 'changes-jump', 'explanation-navigation', 'explanation-scroll'];

/**
 * A page expression: true when every key in `keys` the page has registered is settled in the same read, else the keys
 * that are not, with their reasons. A key in `required` must be registered: so must 'diff-heights' and 'diff-stream'
 * while the Changes stream shows, and 'diff-heights' while the Explanation document shows. A key nothing registered
 * never passes for one of them.
 */
export function diffLayoutExpression(keys: readonly string[] = DIFF_LAYOUT_KEYS, required: readonly string[] = []): string {
  return `(()=>{const r=window.__gnosisSettled;if(!r)return 'the page did not install the settled registry';
    const shown=s=>[...document.querySelectorAll(s)].some(e=>e.checkVisibility()&&e.clientHeight>0);
    const need=new Set(${JSON.stringify(required)});if(shown('.commit-diff-stream')){need.add('diff-heights');need.add('diff-stream')}if(shown('.explanation-document'))need.add('diff-heights');
    const open=[...new Set([...${JSON.stringify(keys)},...need])].filter(k=>r.checks.get(k)?.size||need.has(k)).map(k=>[k,r.checks.get(k)?.size?r.settled(k):'nothing registered']).filter(([,v])=>v!==true);
    return open.length?JSON.stringify(open):true})()`;
}

/**
 * Waits until the diff layout is settled (diffLayoutExpression): the diffs near the view have their real heights
 * (lib/diff-heights.ts) and nothing is moving them. Waiting on the keys one by one could pass a key that a later one
 * unsettles again. On the hang backstop it prints each key's reason. Returns whether the layout was still moving when
 * it was called: an aim made before it may have landed short through no fault of its own.
 */
export async function waitDiffLayout(
  contents: WebContents,
  keys: readonly string[] = DIFF_LAYOUT_KEYS,
  timeoutMs = 15_000,
  required: readonly string[] = []
): Promise<boolean> {
  const reasons = diffLayoutExpression(keys, required);
  if ((await timedJs(contents, reasons, pollLimitMs)) === true) return false;
  await waitFor(contents, `${reasons}===true`, {
    timeoutMs,
    label: `the diff layout to settle (${keys.join(', ')})`,
    dump: `{reasons:${reasons},history:${diffLayoutHistoryExpression(keys)}}`,
  });
  return true;
}

/**
 * A page expression for a timeout dump: for each key, whether it is settled now, since how long its answer has been
 * the same, how often the answer changed and its last few answers (lib/test-settled.ts records them as the checks
 * read them); the diff scrollers' places; and the last scroll positions and reader-line corrections, newest last.
 * Times are milliseconds before the dump. Read it to tell a key that never settled from one that keeps flipping, and
 * a scroll that keeps moving from one at rest.
 */
export function diffLayoutHistoryExpression(keys: readonly string[] = DIFF_LAYOUT_KEYS): string {
  return `(()=>{const r=window.__gnosisSettled;if(!r)return 'no settled registry';const now=performance.now();
    const ago=t=>Math.round(now-t)+'ms ago';const short=v=>v===true?'settled':String(v).slice(0,600);
    const keys=Object.fromEntries(${JSON.stringify(keys)}.map(k=>{const s=r.states?.get(k);
      return [k,s?{now:short(s.value),since:ago(s.since),changes:s.changes,recent:s.recent.map(e=>[ago(e.at),short(e.value)])}:(r.checks.get(k)?.size?'never read':'nothing registered')]}));
    const scrollers=[...document.querySelectorAll('.commit-diff-stream, .explanation-document, [data-diff-scroller]')].filter(e=>e.checkVisibility()&&e.clientHeight>0)
      .map(e=>{const b=e.getBoundingClientRect();return {name:e.className.split(' ').slice(0,2).join('.'),scrollTop:Math.round(e.scrollTop),scrollHeight:e.scrollHeight,clientHeight:e.clientHeight,box:[Math.round(b.top),Math.round(b.bottom)],innerHeight}});
    const log=(r.log??[]).slice(-30).map(n=>({ago:ago(n.at),...n,at:undefined}));
    return {keys,scrollers,log,visibility:document.visibilityState,focused:document.hasFocus()}})()`;
}

/**
 * Diagnostics for a timeout dump: logs each scroll call on a diff scroller (scrollTop, scrollTo, scrollBy, any
 * scrollIntoView) and each focus change, with the calling frames, into `window.__callLog`. Read it back with
 * `callLogExpression`. Install it right before the action under test; a reload drops it.
 */
export const installCallLogExpression = `(()=>{if(window.__callLog)return;const log=window.__callLog=[];
  const stack=()=>new Error().stack.split('\\n').slice(3,9).map(s=>s.trim().replace(/^at /,'').replace(/https?:\\/\\/[^/]+/g,'').replace(/\\?[^:)]*/g,'')).join(' < ');
  const name=e=>e?(e.localName+(e.className&&typeof e.className==='string'?'.'+e.className.split(' ').slice(0,2).join('.'):'')+(e.dataset?.lineNumber?'#L'+e.dataset.lineNumber:'')):String(e);
  const push=n=>{log.push({t:Math.round(performance.now()),...n});if(log.length>150)log.shift()};
  const scrollers='.commit-diff-stream, .explanation-document, [data-diff-scroller]';
  const d=Object.getOwnPropertyDescriptor(Element.prototype,'scrollTop');
  Object.defineProperty(Element.prototype,'scrollTop',{configurable:true,get(){return d.get.call(this)},set(v){if(this.matches(scrollers))push({kind:'scrollTop=',el:name(this),from:Math.round(d.get.call(this)),to:Math.round(v),stack:stack()});d.set.call(this,v)}});
  for(const m of ['scrollTo','scrollBy']){const o=Element.prototype[m];Element.prototype[m]=function(...a){if(this.matches(scrollers))push({kind:m,el:name(this),from:Math.round(d.get.call(this)),to:typeof a[0]==='object'?a[0]?.top:a[1],stack:stack()});return o.apply(this,a)}}
  const siv=Element.prototype.scrollIntoView;Element.prototype.scrollIntoView=function(...a){push({kind:'scrollIntoView',el:name(this),arg:JSON.stringify(a[0]??null),stack:stack()});return siv.apply(this,a)};
  document.addEventListener('focusin',e=>push({kind:'focus',el:name(e.composedPath()[0]),stack:stack()}),true);
  document.addEventListener('scroll',e=>{const el=e.target;if(el instanceof Element&&el.matches(scrollers))push({kind:'scrolled',el:name(el),top:Math.round(el.scrollTop)})},{capture:true,passive:true});
  window.addEventListener('blur',()=>push({kind:'window-blur'}));window.addEventListener('focus',()=>push({kind:'window-focus'}));
  document.addEventListener('visibilitychange',()=>push({kind:'visibility',state:document.visibilityState}));
  // Each file row's size in the Changes stream, where it starts in the scroller's content, and the scroller's place.
  const rows=new ResizeObserver(entries=>{for(const entry of entries){const row=entry.target,s=row.closest('.commit-diff-stream');if(!s)continue;
    push({kind:'row',file:row.dataset.file?.split(':').pop(),start:Math.round(row.getBoundingClientRect().top-s.getBoundingClientRect().top+d.get.call(s)),h:Math.round(entry.contentRect.height),scrollTop:Math.round(d.get.call(s)),scrollHeight:s.scrollHeight})}});
  const seen=new WeakSet();const watch=()=>{for(const row of document.querySelectorAll('.commit-stream-row'))if(!seen.has(row)){seen.add(row);rows.observe(row)}};
  watch();new MutationObserver(watch).observe(document.body,{childList:true,subtree:true});
})()`;

/** The call log `installCallLogExpression` keeps, compacted: runs of plain 'scrolled' entries keep their last. */
export const callLogExpression = `(()=>{const log=window.__callLog;if(!log)return 'no call log';const now=performance.now();
  return {platform:navigator.platform,visibility:document.visibilityState,focused:document.hasFocus(),
    log:log.filter((n,i)=>n.kind!=='scrolled'||log[i+1]?.kind!=='scrolled').map(n=>({ago:Math.round(now-n.t),...n,t:undefined}))}})()`;

const loadTimeoutMs = 60_000;

/** loadURL did not settle or could not connect, or the fixture never rendered after it did. */
class LoadStalled extends Error {}

/**
 * loadURL resolves before the fixture's top-level dynamic imports finish rendering.
 *
 * A page that never reaches its load event, cannot connect, or a fixture that never renders, is loaded once more.
 * On Windows CI the first load of a suite once stalled for over a minute with no script error,
 * while the same load normally takes a few seconds. The stalled attempt's diagnostics are printed
 * either way, so a stall that recovers still shows which requests were pending.
 */
export async function loadWorkbenchPage(
  window: BrowserWindow,
  url: string,
  options: {
    /**
     * Page expression that is true once the fixture has rendered. The default is a first child in `#root`; a fixture
     * that renders into a portal (a dialog, say) leaves `#root` empty and passes its own.
     */
    ready?: string;
  } = {}
): Promise<void> {
  const ready = options.ready ?? "document.querySelector('#root')?.firstElementChild";
  const diagnostics = await watchPage(window);
  try {
    try {
      // A fixture renders in a few seconds even on Windows CI. The first attempt gives up sooner, so a
      // stalled dev server leaves the retry time inside each suite's own timeout.
      await loadAndRender(window, url, ready, 30_000);
    } catch (error) {
      if (!(error instanceof LoadStalled)) throw error;
      console.warn(`${error.message}; loading it once more.\n${await diagnostics.report()}\n${requestReport(window)}`);
      diagnostics.mark('loading the page once more');
      await abandon(window.webContents);
      await loadAndRender(window, url, ready, 60_000);
    }
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${await diagnostics.report()}`);
  } finally {
    diagnostics.stop();
  }
}

/** The suite shim's record of the renderer process's requests (tests/electron-test-shim.ts), when it runs. */
function requestReport(window: BrowserWindow): string {
  const report = (globalThis as Record<symbol, unknown>)[Symbol.for('gnosis.request-report')];
  return typeof report === 'function' ? (report as (contents: WebContents) => string)(window.webContents) : '';
}

/**
 * Reloads a fixture page and waits until `ready` is true, with the same stalled-load retry as loadWorkbenchPage.
 *
 * A bare reload followed by a short wait once timed out on Windows CI with no explanation (#357). When the suite
 * already attached the debugger, its session is used to track requests, so a stall lists what was still pending.
 */
export async function reloadWorkbenchPage(window: BrowserWindow, ready: string): Promise<void> {
  const diagnostics = await watchPage(window, { shareDebugger: true });
  try {
    try {
      await reloadUntil(window, ready, 30_000);
    } catch (error) {
      if (!(error instanceof LoadStalled)) throw error;
      console.warn(`${error.message}; reloading once more.\n${await diagnostics.report()}\n${requestReport(window)}`);
      diagnostics.mark('reloading the page once more');
      await abandon(window.webContents);
      await reloadUntil(window, ready, 60_000);
    }
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${await diagnostics.report()}`);
  } finally {
    diagnostics.stop();
  }
}

async function reloadUntil(window: BrowserWindow, ready: string, timeoutMs: number): Promise<void> {
  const contents = window.webContents;
  // The old document can still answer for a moment after reload(); the marker tells the two apart.
  await timedJs(contents, 'window.__gnosisBeforeReload = true', pollLimitMs);
  contents.reload();
  const check = `!window.__gnosisBeforeReload && Boolean(${ready})`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // webContents.executeJavaScript waits while the page loads, which may be what stalled. The frame does not.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = await Promise.race([
      contents.mainFrame.executeJavaScript(check).catch(() => false),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), 5_000);
      }),
    ]);
    clearTimeout(timer);
    if (done) return;
    await new Promise((resolve) => setTimeout(resolve, 100)); // timing-ok: poll
  }
  throw new LoadStalled(
    `${ready} was not true ${timeoutMs / 1000}s after reloading ${contents.getURL().slice(0, 200)}`
  );
}

async function loadAndRender(window: BrowserWindow, url: string, ready: string, renderTimeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loading = window.loadURL(url);
  // A stalled load is abandoned; its later rejection must not become an unhandled rejection.
  loading.catch(() => {});
  try {
    await Promise.race([
      loading,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new LoadStalled(`Timed out loading ${url.slice(0, 200)} after ${loadTimeoutMs / 1000}s`)),
          loadTimeoutMs
        );
      }),
    ]);
  } catch (error) {
    // On Windows CI the connection to the suite's own dev server on 127.0.0.1 failed now and then, while the server
    // was listening: on the first load of moved-symbols (PR #566), and on a later load of syntax-scope after earlier
    // loads from the same server worked. It is a failed connection, not a fixture that does not render, so it is
    // tried once more like a stall. A server that is really down fails the second load too.
    if (!(error instanceof LoadStalled) && /ERR_CONNECTION_(FAILED|REFUSED|RESET|CLOSED)/.test(String(error)))
      throw new LoadStalled(`Could not connect to the dev server: ${(error as Error).message}`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (!new URL(url).pathname.startsWith('/tests/fixtures/')) return;
  const deadline = Date.now() + renderTimeoutMs;
  while (Date.now() < deadline) {
    // A page that stops answering while it renders is a stalled load too, and is loaded once more.
    const rendered = await timedJs(window.webContents, `Boolean(${ready})`, pollLimitMs).catch(
      (error: unknown) => {
        throw new LoadStalled(`The fixture stopped answering while it rendered: ${(error as Error).message}`);
      }
    );
    if (rendered) {
      // Screens load on first use. In production that is a local chunk; here the dev server compiles it,
      // which is separate from interaction latency. Fixtures without the app skip this.
      await timedJs(
        window.webContents,
        `import('/src/lazy-screens.ts').then(m => Promise.all([m.PrSummary.preload(), m.ReviewPage.preload(), m.SettingsDialog.preload()])).then(() => true, () => false)`
      );
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100)); // timing-ok: poll
  }
  // The load event can fire while the dev server still holds the fixture's module requests. On Windows CI
  // over a thousand stayed pending for a minute and the page never rendered, so this is retried as a stall.
  throw new LoadStalled(`Fixture did not render after loading ${url}: ${ready} stayed false`);
}

/**
 * Stops a stalled page before it loads again. Stopping cancels the module requests the dev server still holds, and the
 * page then reports "Failed to fetch dynamically imported module" as an uncaught error (noise-filter on Windows CI).
 * Suites count console errors, and that one is ours, not the app's, so the stalled page drops its errors first. The
 * page loaded next is a new document and reports its errors as usual.
 */
async function abandon(contents: WebContents): Promise<void> {
  const quiet = `window.addEventListener('error',e=>e.preventDefault(),true);window.addEventListener('unhandledrejection',e=>e.preventDefault(),true);true`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The frame answers while the page loads; a page that does not answer at all has nothing left to report.
  await Promise.race([
    contents.mainFrame.executeJavaScript(quiet).catch(() => false),
    new Promise((resolve) => {
      timer = setTimeout(resolve, 5_000);
    }),
  ]);
  clearTimeout(timer);
  // An uncaught error this load reported before it stalled (a module import the dev server's refused request failed)
  // is not the app's either: the suite shim stops counting it (tests/electron-test-shim.ts). The quiet call above was a
  // round trip, so the page's earlier errors have arrived.
  const discard = (globalThis as Record<symbol, unknown>)[Symbol.for('gnosis.discard-abandoned-load')];
  if (typeof discard === 'function') (discard as (contents: WebContents) => void)(contents);
  await stopLoading(contents);
}

/** A new loadURL while the stalled one is still loading would see that load's abort as its own failure. */
async function stopLoading(contents: WebContents): Promise<void> {
  contents.stop();
  for (let i = 0; i < 50 && contents.isLoading(); i++) await new Promise((resolve) => setTimeout(resolve, 100)); // timing-ok: poll
}

type CdpParams = {
  requestId?: string;
  type?: string;
  request?: { url: string };
  response?: { url: string; status: number };
  errorText?: string;
  canceled?: boolean;
  exceptionDetails?: { text?: string; url?: string; lineNumber?: number; exception?: { description?: string } };
};

const pageStateScript = `(()=>{
  const nav = performance.getEntriesByType('navigation')[0];
  const done = performance.getEntriesByType('resource');
  return {
    href: location.href,
    readyState: document.readyState,
    domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
    loadMs: nav ? Math.round(nav.loadEventEnd) : null,
    resourcesDone: done.length,
    lastResources: done.slice(-3).map(entry => entry.name.replace(location.origin, '')),
    root: document.querySelector('#root')?.innerHTML.slice(0, 500) ?? null,
    text: document.body?.innerText.slice(0, 1000) ?? '',
  };
})()`;

/**
 * Records what a page reports while it loads, so a load or render timeout explains itself: console
 * errors, uncaught errors and unhandled rejections, failed and still-pending requests, frame load
 * failures, renderer crashes and hangs, and how far the document got.
 */
async function watchPage(window: BrowserWindow, options: { shareDebugger?: boolean } = {}) {
  const contents = window.webContents;
  const started = Date.now();
  const events: string[] = [];
  const pending = new Map<string, { url: string; at: number }>();
  let ownsDebugger = false;
  // True once this watcher enabled CDP events, on its own session or on the suite's.
  let tracksRequests = false;
  let sharesDebugger = false;
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const mark = (line: string) => {
    events.push(`+${seconds(Date.now() - started)} ${line}`);
    if (events.length > 200) events.shift();
  };
  const onConsole = (details: { level: string; message: string; sourceId?: string; lineNumber?: number }) => {
    const { level, message } = details;
    if (level !== 'error' && level !== 'warning' && !message.includes('[vite]')) return;
    // With CDP, uncaught errors and rejections are recorded with their stack below.
    if (tracksRequests && message.startsWith('Uncaught')) return;
    const source = level === 'error' && details.sourceId ? ` (${details.sourceId}:${details.lineNumber ?? 0})` : '';
    mark(`console ${level}: ${message.slice(0, 1000)}${source}`);
  };
  const onGone = (_: unknown, details: { reason: string }) => mark(`renderer gone: ${details.reason}`);
  const onFail = (_: unknown, code: number, description: string, failedUrl: string, isMainFrame: boolean) =>
    mark(`${isMainFrame ? 'page' : 'frame'} load failed: ${description} (${code}) ${failedUrl}`);
  const onUnresponsive = () => mark('renderer unresponsive');
  const onResponsive = () => mark('renderer responsive again');
  // CDP reports errors and rejections the page never logs itself, and the outcome of every request.
  const onCdp = (_: unknown, method: string, params: CdpParams) => {
    const id = params.requestId;
    if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails;
      const where = details?.url ? ` at ${details.url}:${(details.lineNumber ?? 0) + 1}` : '';
      mark(`page error: ${(details?.exception?.description ?? details?.text ?? 'unknown').slice(0, 1000)}${where}`);
    } else if (method === 'Network.requestWillBeSent' && id && params.request && params.type !== 'Document') {
      // Documents are covered by the load state; an aborted navigation never reports them finished.
      pending.set(id, { url: params.request.url, at: Date.now() });
    } else if (method === 'Network.responseReceived' && params.response && params.response.status >= 400) {
      mark(`HTTP ${params.response.status} ${params.response.url}`);
    } else if (method === 'Network.loadingFinished' && id) {
      pending.delete(id);
    } else if (method === 'Network.loadingFailed' && id) {
      const request = pending.get(id);
      pending.delete(id);
      mark(
        `request failed: ${params.errorText ?? 'unknown'}${params.canceled ? ' (canceled)' : ''} ${request?.url ?? ''}`
      );
    }
  };
  contents.on('console-message', onConsole);
  contents.on('render-process-gone', onGone);
  contents.on('did-fail-load', onFail);
  window.on('unresponsive', onUnresponsive);
  window.on('responsive', onResponsive);
  contents.debugger.on('message', onCdp);
  // A suite that attached the debugger itself keeps its session; then only Electron's events are recorded,
  // unless the caller asked to share that session.
  if (!contents.debugger.isAttached() || options.shareDebugger) {
    try {
      if (contents.debugger.isAttached()) sharesDebugger = true;
      else {
        contents.debugger.attach('1.3');
        ownsDebugger = true;
      }
      tracksRequests = true;
      // A window that has never loaded a page may not answer until it navigates; do not wait for it then.
      const enabled = Promise.all([
        contents.debugger.sendCommand('Runtime.enable'),
        contents.debugger.sendCommand('Network.enable'),
      ]).catch((error: unknown) => mark(`CDP diagnostics unavailable: ${String(error)}`));
      await Promise.race([enabled, new Promise((resolve) => setTimeout(resolve, 1_000))]); // timing-ok: backstop
    } catch (error) {
      mark(`CDP diagnostics unavailable: ${(error as Error).message}`);
    }
  }

  const report = async () => {
    // webContents.executeJavaScript waits until loading stops, which may be what timed out. The frame does not.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const state: unknown = await Promise.race([
      contents.mainFrame.executeJavaScript(pageStateScript).catch((error: unknown) => `unreadable: ${String(error)}`),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve('unreadable: the page did not answer within 5s'), 5_000);
      }),
    ]);
    clearTimeout(timer);
    const now = Date.now();
    const waiting = [...pending.values()]
      .sort((a, b) => a.at - b.at)
      .slice(0, 15)
      .map((request) => `  ${request.url} (pending ${seconds(now - request.at)})`);
    return [
      `Page state after ${seconds(now - started)}: ${JSON.stringify(state)}`,
      `Loading: ${contents.isLoading()}, main frame loading: ${contents.isLoadingMainFrame()}, crashed: ${contents.isCrashed()}`,
      tracksRequests
        ? `Pending requests (${pending.size}):`
        : 'Pending requests: not tracked, the suite owns the debugger',
      ...(tracksRequests ? (waiting.length ? waiting : ['  (none)']) : []),
      'Page log:',
      ...(events.length ? events.slice(-40) : ['  (none)']),
    ].join('\n');
  };

  const stop = () => {
    if (contents.isDestroyed()) return;
    contents.off('console-message', onConsole);
    contents.off('render-process-gone', onGone);
    contents.off('did-fail-load', onFail);
    window.off('unresponsive', onUnresponsive);
    window.off('responsive', onResponsive);
    contents.debugger.off('message', onCdp);
    if (ownsDebugger && !contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
    // The suite's session stays attached; only the events this watcher turned on are turned off again.
    if (sharesDebugger && contents.debugger.isAttached()) {
      void contents.debugger.sendCommand('Network.disable').catch(() => {});
      void contents.debugger.sendCommand('Runtime.disable').catch(() => {});
    }
  };

  return { mark, report, stop };
}

const viewportNotes = new WeakSet<WebContents>();
/**
 * Lays the page out at exactly `width` × `height`, whatever the window. CI desktops clamp native windows to their
 * screen: on the Windows runners a 1280 or 1600px window opens narrower, so `win.setSize` never reaches its width and
 * the PR header collapses actions a check expects in its row. Chromium's viewport override is independent of the
 * screen (as tests/stack-layout-browser.ts does). The first call says when the window was clamped, and by what screen.
 */
export async function setViewport(window: BrowserWindow, width: number, height: number): Promise<void> {
  const contents = window.webContents;
  if (!contents.debugger.isAttached()) contents.debugger.attach('1.3');
  if (!viewportNotes.has(contents)) {
    viewportNotes.add(contents);
    const [innerWidth, innerHeight] = await timedJs<[number, number]>(contents, '[innerWidth, innerHeight]', pollLimitMs);
    const { screen } = await import('electron');
    const area = screen.getDisplayMatching(window.getBounds()).workAreaSize;
    if (innerWidth < width || innerHeight < height)
      console.log(`Viewport: the window lays out at ${innerWidth}×${innerHeight} on a ${area.width}×${area.height} work area; emulating ${width}×${height}.`);
  }
  await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await timedJs(contents, `innerWidth===${width} && innerHeight===${height}`, pollLimitMs)) return;
    await new Promise((resolve) => setTimeout(resolve, 50)); // timing-ok: poll
  }
  throw new Error(`The page did not lay out at ${width}×${height}\n${await pageDump(contents, '[innerWidth, innerHeight]')}`);
}

/** What the page shows when a wait gives up: its URL and load state, focus, open popups, and the start of its text. */
async function pageDump(contents: WebContents, extra?: string): Promise<string> {
  const read = extra ? `, extra: (() => { try { return ${extra}; } catch (error) { return String(error); } })()` : '';
  const state = `JSON.stringify({focus: document.activeElement ? document.activeElement.outerHTML.slice(0, 200) : null, popups: document.querySelectorAll('[role=dialog],[role=menu],[role=listbox],[data-open]').length, text: document.body ? document.body.innerText.slice(0, 1500) : ''${read}})`;
  const page = await timedJs<string>(contents, state, 5_000).catch((error: unknown) => `state unreadable: ${String(error)}`);
  return `${await describePage(contents)}\n${page}`;
}

/**
 * Polls `expression` in the page until it is truthy. The poll interval is not the check: a slow runner only polls
 * more times. When it does not become true within `timeoutMs` (a hang backstop), the error says what was waited on,
 * its last value and what the page showed, plus the page expression `dump` when given.
 */
export async function waitFor(
  contents: WebContents,
  expression: string,
  options: { timeoutMs?: number; label?: string; dump?: string } = {}
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    last = await timedJs(contents, expression, pollLimitMs);
    if (last) return;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 25)); // timing-ok: poll
  }
  throw new Error(
    `Timed out after ${timeoutMs / 1000}s waiting for ${options.label ?? expression} (last value ${JSON.stringify(last)})\n${await pageDump(contents, options.dump)}`
  );
}

/**
 * Polls `expression` until it deep-equals `expected`, for a read after an action whose effect lands a moment later.
 * On the hang backstop the assertion fails with the last value and a page dump. Only for values the action changes:
 * proving a value stays put needs a positive signal that the action was handled first.
 */
export async function waitForValue(
  contents: WebContents,
  expression: string,
  expected: unknown,
  message?: string,
  timeoutMs = 15_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    last = await timedJs(contents, expression, pollLimitMs);
    if (isDeepStrictEqual(last, expected)) return;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 25)); // timing-ok: poll
  }
  throw new AssertionError({
    message: `${message ? message + ': ' : ''}${expression} was ${JSON.stringify(last)} after ${timeoutMs / 1000}s, expected ${JSON.stringify(expected)}\n${await pageDump(contents)}`,
    actual: last,
    expected,
    operator: 'deepStrictEqual',
  });
}

/**
 * A page script for `Page.addScriptToEvaluateOnNewDocument` (enable the Page domain first), so a check can run a poll
 * instead of sleeping through its period. It records the page's intervals, and its pending timeouts of a second or
 * more. `window.__timerProbe.run(maxMs, {timeouts})` runs each interval due within `maxMs` once, as if that time had
 * passed. Timeouts run only when asked (`timeouts: true`), once each, and are cleared: most are UI timers (a copied
 * label's reset, a flush) rather than polls, so only a check about a poll built as a timeout chain opts in. It returns
 * what ran as `{kind, ms}`, so the check can assert that the poll it means ran.
 */
export const timerProbeSource = `(()=>{
  const timers=new Map();
  const setI=window.setInterval.bind(window),clearI=window.clearInterval.bind(window);
  const setT=window.setTimeout.bind(window),clearT=window.clearTimeout.bind(window);
  window.setInterval=(fn,ms,...args)=>{const id=setI(fn,ms,...args);if(typeof fn==='function')timers.set('i'+id,{kind:'interval',fn,ms:Number(ms)||0,args});return id;};
  window.setTimeout=(fn,ms,...args)=>{const delay=Number(ms)||0;if(typeof fn!=='function'||delay<1000)return setT(fn,ms,...args);
    const id=setT(()=>{timers.delete('t'+id);fn(...args);},delay);timers.set('t'+id,{kind:'timeout',fn,ms:delay,args,id});return id;};
  // Either clear function clears either kind of timer in the browser, so both forget both.
  window.clearInterval=(id)=>{timers.delete('i'+id);timers.delete('t'+id);clearI(id);};
  window.clearTimeout=(id)=>{timers.delete('i'+id);timers.delete('t'+id);clearT(id);};
  window.__timerProbe={run(maxMs,options={}){const ran=[];for(const [key,t] of [...timers]){
    if(t.ms>maxMs||(t.kind==='timeout'&&!options.timeouts))continue;
    if(t.kind==='timeout'){timers.delete(key);clearT(t.id);}
    ran.push({kind:t.kind,ms:t.ms});t.fn(...t.args);}return ran;}};
})()`;

/** How far a window's content may be from the size asked of setSize: the frame (Windows borders, a title bar). */
const frameSlackPx = 40;

/**
 * Resizes and zooms the window, then waits until the page lays out at it: first until Electron reports the new
 * content size (near the one asked for, or, where the screen clamps the window, a size that differs from the old one),
 * then until `innerWidth` (and `innerHeight` for a content size) is that size over the zoom. Everything is read again
 * on each poll, because a resize can land after the call returns.
 */
export async function resizeWindow(
  window: BrowserWindow,
  size: { width?: number; height?: number; content?: boolean; zoom?: number },
  timeoutMs = 15_000
): Promise<void> {
  const before = window.getContentSize();
  if (size.width !== undefined && size.height !== undefined) {
    if (size.content) window.setContentSize(size.width, size.height);
    else window.setSize(size.width, size.height);
  }
  if (size.zoom !== undefined) window.webContents.setZoomFactor(size.zoom);
  await waitForWindowSize(window, { ...size, before }, timeoutMs);
}

/**
 * After setSize, setContentSize or setZoomFactor: waits until the page lays out at the window's content size over its
 * zoom. With `width` (and `before`, the content size before the change), it first waits until Electron reports a
 * content size near that width, or a clamped one that differs from `before`. Heights are compared for content sizes
 * only: a window's outer height includes a title bar whose height differs by platform.
 */
export async function waitForWindowSize(
  window: BrowserWindow,
  options: { width?: number; height?: number; content?: boolean; before?: number[] } = {},
  timeoutMs = 15_000
): Promise<void> {
  const contents = window.webContents;
  const deadline = Date.now() + timeoutMs;
  const { screen } = await import('electron');
  const workAreaWidth = screen.getDisplayMatching(window.getBounds()).workAreaSize.width;
  let last: unknown;
  let state = '';
  for (;;) {
    const [width, height] = window.getContentSize();
    const zoom = contents.getZoomFactor();
    const requested = options.width;
    // Clamped: smaller than asked, and either changed from before, or already as wide as the screen allows.
    const clamped =
      requested !== undefined &&
      width < requested &&
      !!options.before &&
      (width !== options.before[0] || height !== options.before[1] || width >= workAreaWidth - frameSlackPx);
    const reported = requested === undefined || Math.abs(width - requested) <= frameSlackPx || clamped;
    const expected = [Math.round(width / zoom), Math.round(height / zoom)];
    const remaining = Math.max(1_000, deadline - Date.now());
    last = await timedJs<[number, number]>(contents, '[innerWidth, innerHeight]', Math.min(pollLimitMs, remaining));
    const [w, h] = last as [number, number];
    state = `content ${width}×${height} (asked ${requested ?? '-'}, before ${options.before?.join('×') ?? '-'}), zoom ${zoom}, page ${w}×${h}`;
    if (reported && Math.abs(w - expected[0]) <= 1 && (!options.content || Math.abs(h - expected[1]) <= 1)) return;
    if (Date.now() >= deadline) throw new Error(`The page did not lay out at the window's new size: ${state}\n${await pageDump(contents)}`);
    await new Promise((resolve) => setTimeout(resolve, 25)); // timing-ok: poll
  }
}

/**
 * True once fonts have loaded and no finite CSS animation or transition is running or about to start. Infinite ones
 * (spinners, pulses) never finish and do not count.
 */
export const stillExpression = `document.fonts.status === 'loaded' && document.getAnimations().every(a => !a.pending && (a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity))`;

/** Waits until the page is still (see stillExpression). Read moving layout after this, not after a sleep. */
export async function waitForStill(contents: WebContents, timeoutMs = 15_000): Promise<void> {
  await waitFor(contents, stillExpression, {
    timeoutMs,
    label: 'fonts to load and animations to finish',
    dump: `document.getAnimations().filter(a => a.playState === 'running' || a.pending).slice(0, 10).map(a => (a.animationName || a.transitionProperty || a.constructor.name) + ' on ' + String(a.effect?.target?.className || a.effect?.target?.tagName))`,
  });
}

/**
 * True when someone asked for screenshots: GNOSIS_SCREENSHOTS=1, or GNOSIS_SCREENSHOT_DIR set. CI sets neither and
 * keeps no screenshots, so there each suite's capture helper skips the capture and the PNG. A capture is never an
 * assertion and never the only wait: a step that needs the app in some state waits for that state itself.
 */
export function screenshotsEnabled(): boolean {
  return process.env.GNOSIS_SCREENSHOTS === '1' || !!process.env.GNOSIS_SCREENSHOT_DIR;
}

/**
 * Waits for the page to go still, as captureStill does before it captures. A page that never goes still (an endless
 * animation stillExpression does not know) is let through, with a warning that names what still ran. Capture helpers
 * call this in place of captureStill when screenshots are off, so the steps after them see the same page either way.
 */
export async function settleStill(window: BrowserWindow): Promise<void> {
  await waitForStill(window.webContents, 10_000).catch((error: unknown) =>
    console.warn(`The page did not go still before a capture: ${(error as Error).message.split('\n').slice(0, 3).join(' ')}`)
  );
}

/** Captures the page once it is still (see settleStill). Screenshots are evidence, not assertions. */
export async function captureStill(window: BrowserWindow): Promise<Electron.NativeImage> {
  await settleStill(window);
  return window.webContents.capturePage();
}

/**
 * Aims at a diff line until it is in place, as a reader's jump lands. `aim` moves toward the target and returns how far
 * off it was before moving (within a pixel: in place), whether the scroller is at either end, and what to print on a
 * failure. Before each aim, `settle` and waitDiffLayout wait for the diffs near the view to take their real heights.
 * Another aim is allowed only when the layout was still moving after the last one, read right after it and again after
 * `settle`: once the layout has
 * settled, a line that is still off its place moved without anything changing height, a layout shift to fix in the
 * app, and this fails with each aim's offset. At an end of the scroller, it settles and aims once more, then accepts
 * the place: a line the scroller cannot reach is as close as it gets.
 */
export async function aimDiffLine(
  contents: WebContents,
  label: string,
  aim: () => Promise<{ off: number; atEnd: boolean; detail?: unknown }>,
  settle: () => Promise<void> = async () => {}
): Promise<void> {
  const aims: { off: number; moving: boolean; detail?: unknown }[] = [];
  let moving = true;
  let atEndAims = 0;
  await settle();
  await waitDiffLayout(contents);
  for (;;) {
    const { off, atEnd, detail } = await aim();
    aims.push({ off: Math.round(off), moving, detail });
    if (Math.abs(off) <= 1) return;
    if (!moving)
      throw new Error(
        `${label} moved ${Math.round(off)}px off its place after the layout had settled (a layout shift). Aims: ${JSON.stringify(aims)}\nLayout history: ${JSON.stringify(await timedJs(contents, diffLayoutHistoryExpression(), pollLimitMs).catch((error: unknown) => String(error)))}`
      );
    // Moving if the layout was not at rest right after the aim, or after `settle`: read first, as movement that ends
    // while `settle` waits would otherwise read as rest, and fail the next aim as a shift.
    const movedFirst = await waitDiffLayout(contents);
    await settle();
    moving = (await waitDiffLayout(contents)) || movedFirst;
    if (atEnd) {
      if (atEndAims++) {
        await settle();
        return;
      }
      moving = true;
    }
    if (aims.length >= 10) throw new Error(`${label} never reached its place in ${aims.length} aims. Aims: ${JSON.stringify(aims)}`);
  }
}

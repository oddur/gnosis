import { loadWorkbenchPage, waitForWorkbenchQueue, waitSettled } from './workbench-ready';
import assert from 'node:assert/strict';
import { assertPerf } from './perf-budget';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { RENDERER_DISCUSSION_BYTES } from '../lib/inspection-limits';

/**
 * Renderer heap in a long session (#355). A reader opens 20 PRs with large diffs one after another, each in a workspace
 * tab, reads a few files in Changes, steps through the queue so neighbours are predicted, and closes old tabs as new
 * ones open. The JS heap is measured after a full garbage collection, before, during and after.
 *
 * Structural checks, free of GC timing, once every tab closes: only the queue tab stays mounted, no diff stays
 * rendered, live React fibers return near the baseline, and the inspection caches' own byte estimates stay within
 * their bounds (before #355 they reported about 85 MB here). Each PR also has a large discussion (about 3 MB by the
 * cache's estimate): with six tabs open the discussion cache stays within its byte bound, and once the tabs close it
 * holds none of their PRs.
 *
 * Heap checks, after garbage collection has settled (CI once kept 18 MB more after a single pass):
 * - with six large PRs open, the heap stays under a budget;
 * - once every tab closes, it returns near where it started (measured up to five times, 3 s apart, as the macOS
 *   runner once held 60 MB more for a moment with the same structure and cache bytes);
 * - dropping every PR from the caches (as 15 idle minutes do) frees less than a budget.
 * Byte budgets do not depend on the machine's speed, so they are not scaled like timing budgets (tests/perf-budget.ts);
 * they leave room for V8's own variation between runs.
 *
 * What stays cached after the tabs close is the queue's own preparation: a neighbour PR no tab opened, with all its
 * files, up to the file bound. Closing a tab does not drop it; 15 idle minutes do.
 *
 * GNOSIS_HEAP_SNAPSHOT_DIR=dir also writes heap snapshots at the peak and after the tabs close, for a closer look.
 */
const PRS = 20;
const KEEP_TABS = 6;
const FILES_PER_PR = 300;

/** Heap budgets in MB. Calibrated in Docker; see the numbers this suite prints. */
// Six hidden PR tabs stay mounted, with their Changes views; in this development build that is most of the peak. Each
// PR tab also kept a hidden copy of the queue behind its PR until #355: locally 170-180 MB over the baseline with it,
// about 104 MB without it (CI measured 140-162 MB with it).
const PEAK_OVER_BASELINE_MB = 140;
/**
 * The hard bound on the same peak, in CI too. Runs measured 95-142 MB over the baseline with six large PRs open; a tab
 * that kept what closed tabs held (24 PRs opened in turn) would be far over this, whatever the runner's load.
 */
const PEAK_LEAK_MB = 250;
const CLOSED_OVER_BASELINE_MB = 30;
// Measurements of the heap after the tabs close, 3 s apart, while it stays over the budget.
const CLOSED_TRIES = 5;
// Readings taken even when the first is within budget.
const CLOSED_MIN_TRIES = 3;
// The renderer's inspection caches hold at most about 24 MB of ASCII text by their bounds (lib/inspection-limits.ts);
// here they keep about 17 MB. Before #355 they kept about 45 MB.
const CACHED_AFTER_CLOSE_MB = 30;
// The caches' own estimates (two bytes a character): their bounds add up to 48 MiB, about 50 MB.
const CACHE_ESTIMATE_AFTER_CLOSE_MB = 51;
// The queue page's own fibers vary with the rows it shows (about +1,900 here); one leaked PR tab holds about 18,000.
const FIBERS_OVER_BASELINE = 5000;

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const errors: string[] = [];
  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error' && !message.includes('ResizeObserver')) errors.push(message);
  });
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw new Error(code.slice(0, 300) + ': ' + String(error));
    }) as Promise<T>;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wait = async (expression: string, tries = 400) => {
    for (let i = 0; i < tries; i++) {
      if (await js(expression)) return;
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await sleep(40);
    }
    const page = await js<string>("JSON.stringify({tabs:[...document.querySelectorAll('[role=tab]')].map(t=>t.textContent.trim()+':'+t.getAttribute('aria-selected')+':'+!!t.closest('[data-workspace-active=true]')),text:(document.querySelector('[data-workspace-active=true]')??document.body).innerText.slice(0,400)})");
    throw Error(`Timed out: ${expression}\n${errors.join('\n')}\n${page}`);
  };
  try {
    if (process.platform === 'darwin') app.show();
    // Without React's DevTools hook, which keeps the fibers of closed tabs (tests/fixtures/devtools-hook.ts).
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&no-devtools-hook`);
    const debug = win.webContents.debugger;
    debug.attach('1.3');
    // Predictions wait for a focused window; CI windows may never get focus.
    await debug.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await waitForWorkbenchQueue(win.webContents);

    /** Live React fibers, counted from one fiber's prototype. The object group is released so the count holds none. */
    const fibers = async () => {
      const objectGroup = 'renderer-heap';
      try {
        const proto = (await debug.sendCommand('Runtime.evaluate', {
          expression: "(()=>{const r=document.getElementById('root');const k=Object.keys(r).find(k=>k.startsWith('__reactContainer'));return Object.getPrototypeOf(r[k])})()",
          objectGroup,
        })) as { result: { objectId?: string } };
        if (!proto.result.objectId) return -1;
        const found = (await debug.sendCommand('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId, objectGroup })) as {
          objects: { objectId: string };
        };
        const length = (await debug.sendCommand('Runtime.callFunctionOn', {
          objectId: found.objects.objectId,
          functionDeclaration: 'function(){return this.length}',
          returnByValue: true,
          objectGroup,
        })) as { result: { value: number } };
        return length.result.value;
      } finally {
        await debug.sendCommand('Runtime.releaseObjectGroup', { objectGroup });
      }
    };
    /** Estimated bytes the inspection caches report, in MB. */
    const cachedMB = (caches: Record<string, unknown>) => {
      const inspection = caches.inspection as Record<string, { bytes?: number } | number>;
      const bytes = Object.values(inspection).reduce<number>((n, part) => n + (typeof part === 'object' ? (part.bytes ?? 0) : 0), 0);
      return Math.round(bytes / 1e5) / 10;
    };
    /**
     * The page's background work has stopped for now: predictions sent, no structure read queued or running, and the
     * queue's preparation started (so an empty activity means done, not not yet scheduled) and done or paused. Read before a measurement, so it counts what the work kept, not what it holds
     * while it runs.
     */
    const workDone = `(async()=>{const [{predictor},{syntaxContents},{inspectionData}]=await Promise.all([import('/lib/predictions.ts'),
        import('/lib/use-syntax-contents.ts'),import('/lib/inspection-cache.ts')]);
      const s=syntaxContents.stats();const a=inspectionData.activity();const p=inspectionData.preparation();
      return p.queued+p.completed>0&&predictor.idle()&&s.running===0&&s.queued===0&&(!a||a.status==='paused')})()`;
    /** What workDone reads, for a timeout: which part of the background work is still going. */
    const workState = `(async()=>{const [{predictor},{syntaxContents},{inspectionData}]=await Promise.all([import('/lib/predictions.ts'),
        import('/lib/use-syntax-contents.ts'),import('/lib/inspection-cache.ts')]);
      const wanted=predictor.wanted();
      return JSON.stringify({preparation:inspectionData.preparation(),activity:inspectionData.activity(),predictorIdle:predictor.idle(),
        wanted:wanted.length,wantedSample:wanted.slice(0,8).map(r=>JSON.stringify(r).slice(0,200)),summary:predictor.summary?.(),
        syntax:syntaxContents.stats()})})()`;
    /** Queue preparation's progress: PRs done, and the PR and stage it is on. */
    const workProgress = `(async()=>{const {inspectionData}=await import('/lib/inspection-cache.ts');const a=inspectionData.activity();
      return JSON.stringify([inspectionData.preparation().completed,a?.detail,a?.status])})()`;
    /**
     * Waits for workDone, and fails only when the work stops moving for as long as any other wait. Preparing the queue
     * reads 24 large PRs, about 600 file reads each, one after another, and how long that takes depends on the runner:
     * a macOS run timed out at 30 of 33 PRs, its activity last changed half a second before. A fixed total raced that.
     */
    const waitWorkDone = async () => {
      for (let seen = ''; ; ) {
        await wait(`(async()=>await ${workDone}||await ${workProgress}!==${JSON.stringify(seen)})()`).catch(async (error: unknown) => {
          throw Error(`${(error as Error).message}\nWork state: ${await js<string>(workState).catch(String)}`);
        });
        if (await js<boolean>(workDone)) return;
        seen = await js<string>(workProgress);
      }
    };
    /** The JS heap after a full garbage collection, in MB, live fibers, and what the renderer's caches report. */
    const measure = async () => {
      // Collect until the heap settles: just after tabs close, React's passive cleanup and weak callbacks free more on
      // later passes. On CI a single settled-looking pass still held about 18 MB that the next ones freed.
      const used = async () => {
        await debug.sendCommand('HeapProfiler.collectGarbage');
        return ((await debug.sendCommand('Runtime.getHeapUsage')) as { usedSize: number }).usedSize;
      };
      let heap = { usedSize: await used() };
      for (let pass = 0; pass < 8; pass++) {
        // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
        await sleep(400);
        const next = await used();
        const settled = heap.usedSize - next < 1e6;
        heap = { usedSize: Math.min(heap.usedSize, next) };
        if (settled) break;
      }
      const caches = await js<Record<string, unknown>>(
        `(async()=>(await (await import('/lib/diagnostics.ts')).collectRendererDiagnostics()).caches)()`
      );
      return { heapMB: Math.round(heap.usedSize / 1e5) / 10, fibers: await fibers(), caches };
    };
    /**
     * The lower of two readings of the same state: one reading can hold garbage a later one frees (see the closed
     * heap below), and a peak counts what the open tabs keep, not that noise.
     */
    const lowest = async () => {
      let low = await measure();
      for (let i = 1; i < 2; i++) {
        const next = await measure();
        if (next.heapMB < low.heapMB) low = next;
      }
      return low;
    };
    const snapshot = async (name: string) => {
      const dir = process.env.GNOSIS_HEAP_SNAPSHOT_DIR;
      if (!dir) return;
      // Chunks go straight to the file: the peak snapshot is longer than the longest string V8 allows.
      fs.mkdirSync(dir, { recursive: true });
      const file = fs.openSync(path.join(dir, `${name}.heapsnapshot`), 'w');
      const collect = (_event: unknown, method: string, params: { chunk?: string }) => {
        if (method === 'HeapProfiler.addHeapSnapshotChunk' && params.chunk) fs.writeSync(file, params.chunk);
      };
      debug.on('message', collect);
      try {
        await debug.sendCommand('HeapProfiler.enable');
        await debug.sendCommand('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
      } finally {
        debug.removeListener('message', collect);
        fs.closeSync(file);
      }
      await debug.sendCommand('HeapProfiler.disable');
    };

    // ── Fixtures: 24 PRs with large diffs ─────────────────────────
    // Each PR has 300 modified files with 40-line patches, about 1 MB of inventory, as in the export in #355, and one
    // 3,000-line file. Every read returns fresh objects, as IPC does.
    await js(String.raw`(async()=>{
      window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(selector,e.shadowRoot))];
      const lines=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join('\n');
      const line=(pr,file,k)=>'export const value'+k+' = computeSomething('+k+', "pr '+pr+' file '+file+'"); // keeps the line long enough';
      const before=(pr,file)=>lines(400,k=>line(pr,file,k));
      const patch=(pr,file)=>'@@ -100,40 +100,40 @@\n'+lines(40,k=>k%8===3?'-'+line(pr,file,100+k)+'\n+'+line(pr,file,100+k).replace('keeps','holds'):' '+line(pr,file,100+k));
      const huge=pr=>lines(3000,k=>'export function generated'+k+'(input: number): number { return input * '+k+' + '+pr+'; }');
      const prUrl=n=>'https://github.com/fixture/heap/pull/'+(30000+n);
      const prOf=url=>{const m=/\/heap\/pull\/(\d+)$/.exec(url);return m?Number(m[1])-30000:-1};
      const files=pr=>[{path:'src/a-generated/huge.ts',status:'added',additions:3000,deletions:0,changeId:'huge-'+pr},
        ...Array.from({length:${FILES_PER_PR}},(_,i)=>({path:'src/area'+(i%25)+'/module'+i+'.ts',status:'modified',additions:5,deletions:5,changeId:'c'+pr+'-'+i,patch:patch(pr,i)}))];
      const api=window.electronAPI;
      const changes=api.getPrChanges,commits=api.getPrCommits,read=api.getPrChangeFile,after=api.getPrChangeFileAfter,comparison=api.getCommitComparison;
      api.getPrChanges=async(url,...rest)=>{const s=await changes(url,...rest);const pr=prOf(url);return pr<0?s:{...s,files:files(pr),metadata:{...s.metadata,headSha:'heap-head-'+pr}}};
      api.getPrCommits=async(url,...rest)=>{const s=await commits(url,...rest);const pr=prOf(url);return pr<0?s:{...s,metadata:{...s.metadata,headSha:'heap-head-'+pr}}};
      api.getCommitComparison=async(selection,...rest)=>{const s=await comparison(selection,...rest);const pr=prOf(selection.url);return pr<0?s:{...s,files:files(pr)}};
      const contents=r=>{const pr=prOf(r.url);
        if(r.path==='src/a-generated/huge.ts')return {before:{kind:'absent'},after:{kind:'text',content:huge(pr)}};
        const i=Number(r.path.match(/module(\d+)/)?.[1]??0);
        return {before:{kind:'text',content:before(pr,i)},after:{kind:'text',content:before(pr,i).replaceAll('keeps','holds')}}};
      // A long-running discussion per PR: resolved, outdated threads on paths outside the diff, so nothing renders them
      // in Changes, but the discussion cache holds them all.
      const threadsRead=api.getReviewThreads,threadsCached=api.getCachedReviewThreads;
      const discussion=pr=>({headSha:'heap-head-'+pr,baseSha:'base',checkedAt:Date.now(),threads:Array.from({length:80},(_,i)=>({
        id:'heap-thread-'+pr+'-'+i,path:'docs/heap-notes-'+i+'.md',line:1,startLine:null,diffSide:'RIGHT',isResolved:true,isOutdated:true,
        viewerCanResolve:false,viewerCanUnresolve:false,comments:[{id:'heap-comment-'+pr+'-'+i,createdAt:'2026-01-01T00:00:00Z',url:'',author:null,
          body:('Heap PR '+pr+' thread '+i+' keeps a long review note about the worker. ').repeat(300)}]}))});
      api.getReviewThreads=async(url,...rest)=>prOf(url)<0?threadsRead(url,...rest):discussion(prOf(url));
      api.getCachedReviewThreads=async(url,...rest)=>prOf(url)<0?threadsCached?.(url,...rest):undefined;
      api.getPrChangeFile=async(r,...rest)=>prOf(r.url)<0?read(r,...rest):contents(r);
      api.getPrChangeFileAfter=async(r,...rest)=>prOf(r.url)<0?after(r,...rest):contents(r).after;
      const originalQueue=api.workbenchQueue;
      const original=await originalQueue();
      const template=original.items.find(i=>i.subject.kind==='pr')??original.items[0];
      const items=[...Array.from({length:24},(_,n)=>{
        const item=structuredClone(template);
        item.subject.id='heap-'+n;
        item.subject.members=[{...item.subject.members[0],title:'Heap PR '+n,number:30000+n,url:prUrl(n),headSha:'heap-head-'+n,
          description:('## Heap PR '+n+'\n\nThis change keeps **pending commands** ordered when the worker restarts.\n\n').repeat(20)}];
        item.subject.title='Heap PR '+n;
        item.attention='requested';
        return item;
      }),...original.items];
      api.workbenchQueue=async()=>structuredClone({...await originalQueue(),items});
      api.workbenchSnapshot=api.workbenchQueue;
      document.querySelector('.queue-toolbar button[aria-label]').click();
    })()`);
    await wait(`!!document.querySelector('[data-queue-total="${24 + 7}"]')`);
    await wait("document.querySelectorAll('.queue-item').length>5");
    await waitWorkDone();

    const tabs = "document.querySelectorAll('.workspace-tab-select')";
    /** The file shown in the active tab's Changes stream. */
    const shownFile = "document.querySelector('[data-workspace-active=true] .commit-stream-row[data-active=true] .changes-file-header h2')?.textContent??''";
    const prTab = (label: string) =>
      `[...document.querySelectorAll('[data-workspace-active=true] .pr-overview-tabs [role=tab]')].find(t=>t.textContent.trim().startsWith(${JSON.stringify(label)}))`;
    const press = (expression: string) =>
      js(`(()=>{const b=${expression};if(!b)throw Error('Missing target');b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`);
    const search = (text: string) =>
      js(`(()=>{const e=document.querySelector('[data-workspace-active=true] [aria-label="Search PRs and stacks"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    const toQueue = async () => {
      await js(`${tabs}[0].click()`);
      await wait(`!!document.querySelector('[data-workspace-active=true] .queue-list')`);
    };
    const closeTab = async (index: number) => {
      const before = await js<number>(`${tabs}.length`);
      await js(`document.querySelectorAll('.workspace-tab-close')[${index}].click()`);
      await wait(`${tabs}.length===${before - 1}`);
    };

    const baseline = await measure();
    const samples: Record<string, number> = { baseline: baseline.heapMB };
    let peak = baseline;
    for (let n = 0; n < PRS; n++) {
      // Find the PR, as a reader does, and open it in a tab of its own.
      await toQueue();
      await search(`Heap PR ${n}`);
      await wait(`[...document.querySelectorAll('[data-workspace-active=true] .queue-row-main')].some(b=>b.textContent.includes('Heap PR ${n}'))`);
      const before = await js<number>(`${tabs}.length`);
      await js(
        `[...document.querySelectorAll('[data-workspace-active=true] .queue-row-main')].find(b=>/Heap PR ${n}(?!\\d)/.test(b.textContent)).dispatchEvent(new MouseEvent('click',{bubbles:true,metaKey:true}))`
      );
      await wait(`${tabs}.length===${before + 1}`);
      await js(`${tabs}[${before}].click()`);
      await wait(`!!document.querySelector('[data-workspace-active=true] .pr-summary-page')`);
      await press(prTab('Changes'));
      await wait(`window.deepAll('[role=treeitem]').filter(e=>e.checkVisibility()).length>10`);
      await waitSettled(win.webContents, 'diff-stream');
      // Read the large file and a few others from the tree: each is shown before the next is chosen.
      for (const name of ['huge.ts', 'module1.ts', 'module26.ts', 'module51.ts']) {
        const clicked = await js<boolean>(
          `(()=>{const e=window.deepAll('[role=treeitem]').find(e=>e.checkVisibility()&&e.getAttribute('aria-label')===${JSON.stringify(name)});e?.click();return !!e})()`
        );
        if (clicked) {
          await wait(`(f=>f===${JSON.stringify(name)}||f.endsWith('/'+${JSON.stringify(name)}))(${shownFile})`);
          await waitSettled(win.webContents, 'diff-stream');
        }
      }
      await press(prTab('Summary'));
      await wait(`${prTab('Summary')}?.getAttribute('aria-selected')==='true'`);
      // Back in the queue, step over the next rows so their PRs are predicted as neighbours.
      await toQueue();
      await search('Heap PR');
      await wait("document.querySelectorAll('[data-workspace-active=true] .queue-row-main').length>3");
      await js("document.querySelectorAll('[data-workspace-active=true] .queue-row-main')[0].focus()");
      // Each row is rested on until its prediction fires (the 'queue-row-intent' settled key), as a reader who reads it.
      await js(`window.__keys??=0;if(!window.__keyListener){window.__keyListener=true;addEventListener('keyup',()=>window.__keys++,{capture:true})}void 0`);
      for (let k = 0; k < 3; k++) {
        const keys = await js<number>('window.__keys');
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'j' });
        win.webContents.sendInputEvent({ type: 'char', keyCode: 'j' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'j' });
        await wait(`window.__keys>${keys}`);
        await waitSettled(win.webContents, 'queue-row-intent');
      }
      await search('');
      // Keep the most recent tabs, as a reader closes old ones.
      if ((await js<number>(`${tabs}.length`)) > KEEP_TABS + 1) await closeTab(1);
      if (n % 5 === 4) {
        // Measured once the predictions and reads the steps started are done, so the sample counts what the open tabs
        // keep, not work still in flight.
        await waitWorkDone();
        const sample = await lowest();
        samples[`after ${n + 1} PRs`] = sample.heapMB;
        if (sample.heapMB > peak.heapMB) peak = sample;
      }
    }
    await waitWorkDone();
    const open = await lowest();
    samples['tabs open'] = open.heapMB;
    if (open.heapMB > peak.heapMB) peak = open;
    // A tab opened onto a PR keeps no queue behind it until the reader goes back to its queue (#355): only the queue
    // tab renders one.
    // The last tab's queue shows while its PR opens: wait for the count to settle, then read it.
    const queueCount = "[...document.querySelectorAll('.workspace-panel')].filter(p=>p.querySelector('.workbench-body')).length";
    await wait(`${queueCount}===1`).catch(() => undefined);
    const queues = await js<number>(queueCount);
    await snapshot('peak');
    for (let count = await js<number>(`${tabs}.length`); count > 1; count--) await closeTab(count - 1);
    await toQueue();
    // Closed tabs' discussions leave the cache with their inspection data (#355).
    const heapDiscussionsLeft = `(async()=>{const m=await import('/lib/review-discussion-cache.ts');
      return Array.from({length:24},(_,n)=>'https://github.com/fixture/heap/pull/'+(30000+n)).filter(u=>m.peekDiscussion(u)).length})()`;
    await wait(`${heapDiscussionsLeft}.then(n=>n===0)`);
    await waitWorkDone();
    // A heap over the budget is measured again a few times before it counts. On the macOS runner the same structure,
    // with the same cache bytes to the byte, once measured 77.9 MB and once 137.3 MB, and the extra was gone a
    // second later. Retained memory does not leave with time: a leaked tab or an unbounded cache still fails this and
    // the structural checks below.
    let closed = await measure();
    const closedTries = [closed.heapMB];
    // Always take the lowest of a few readings: garbage left in this one also inflates the cache check below, which
    // compares it with the heap after the idle sweep (one Linux run: 32.4 MB by heap, 25 MB by the caches' estimates).
    while (
      (closedTries.length < CLOSED_MIN_TRIES || closed.heapMB - baseline.heapMB >= CLOSED_OVER_BASELINE_MB) &&
      closedTries.length < CLOSED_TRIES
    ) {
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await sleep(3000);
      const again = await measure();
      closedTries.push(again.heapMB);
      if (again.heapMB < closed.heapMB) closed = again;
    }
    samples['tabs closed'] = closed.heapMB;
    if (closedTries.length > 1) console.log('Heap after the tabs closed, each try (MB):', JSON.stringify(closedTries));
    await snapshot('closed');
    // What the caches still hold: the PRs the queue tab showed and the neighbours predicted for it. Fifteen idle
    // minutes drop them.
    console.log(
      'PRs still cached after the tabs closed (files, inventories):',
      await js<string>(`(async()=>{const m=await import('/lib/inspection-cache.ts');const f=new Map(),i=new Map();
        m.inspectionFiles.lastUses(f);m.inspectionData.lastUses(i);
        const tab=[...document.querySelectorAll('[data-workspace-active=true] .queue-row-main[aria-current], [data-workspace-active=true] [data-queue-id][aria-selected=true]')].map(e=>e.textContent.slice(0,30));
        return JSON.stringify({files:[...f.keys()],inventories:[...i.keys()],selected:tab})})()`)
    );
    // The queue keeps predicting and preparing its neighbours, and warms their hunk scopes, at any time: one Windows
    // run measured the sweep while a prediction read one PR back (#403). Both are turned off here and their work in
    // flight is let finish, so the sweep is measured alone.
    await js(`(async()=>{const preferences=await window.electronAPI.loadPreferences();
      window.dispatchEvent(new CustomEvent('gnosis-preferences-changed',{detail:{...preferences,predictNavigation:false,prepareQueue:false}}))})()`);
    await wait(`(async()=>{const [{predictor},{syntaxContents},{inspectionData}]=await Promise.all([import('/lib/predictions.ts'),
        import('/lib/use-syntax-contents.ts'),import('/lib/inspection-cache.ts')]);
      const s=syntaxContents.stats();return predictor.idle()&&s.running===0&&s.queued===0&&!inspectionData.activity()})()`);
    // Read in the same task as the sweep, before anything else can run: every per-PR cache, the inspection caches and
    // those kept beside them (parsed definitions, the hunk-scope read queue's caps and failures), holds no PR.
    const { idle, left } = await js<{ idle: string[]; left: Record<string, unknown> }>(`(async()=>{
      const [inspection,definitions,{syntaxContents}]=await Promise.all([import('/lib/inspection-cache.ts'),import('/lib/syntax-scope-client.ts'),import('/lib/use-syntax-contents.ts')]);
      const idle=inspection.sweepIdleInspection(Date.now()+24*3600_000);
      const s=syntaxContents.stats();
      return {idle,left:{inspection:inspection.inspectionCacheStats().prs,definitions:definitions.definitionStats().prs,
        scopeReads:Object.keys(s.started).length+s.failed+s.queued}};
    })()`);
    const swept = await measure();
    samples['idle PRs dropped'] = swept.heapMB;

    console.log('Renderer heap after GC (MB):', JSON.stringify(samples));
    console.log('Live fibers:', JSON.stringify({ baseline: baseline.fibers, peak: peak.fibers, closed: closed.fibers }));
    console.log('Inspection cache estimates (MB):', JSON.stringify({ peak: cachedMB(peak.caches), closed: cachedMB(closed.caches) }));
    console.log('Caches at the peak:', JSON.stringify(peak.caches));
    console.log('Caches after the tabs closed:', JSON.stringify(closed.caches));
    console.log(`Idle sweep dropped ${idle.length} PRs:`, JSON.stringify(swept.caches));
    assert.deepEqual(errors, [], 'No renderer errors');
    // The peak with tabs open is a budget, measured mid-workload on a shared runner: reported in CI, enforced in perf
    // runs (tests/perf-budget.ts). What the heap returns to once the tabs close is about leaks, so that holds everywhere.
    assertPerf(`renderer heap: ${KEEP_TABS} large PRs open, over the baseline`, peak.heapMB - baseline.heapMB, PEAK_OVER_BASELINE_MB, {
      unit: 'MB',
      detail: JSON.stringify(samples),
    });
    assert.ok(
      peak.heapMB - baseline.heapMB < PEAK_LEAK_MB,
      `The heap with ${KEEP_TABS} large PRs open holds no more than open tabs need (${PEAK_LEAK_MB} MB over the baseline): ${JSON.stringify(samples)}`
    );
    assert.ok(
      closed.heapMB - baseline.heapMB < CLOSED_OVER_BASELINE_MB,
      `After the tabs close the heap returns within ${CLOSED_OVER_BASELINE_MB} MB of the baseline: ${JSON.stringify(samples)}`
    );
    assert.ok(
      closed.heapMB - swept.heapMB < CACHED_AFTER_CLOSE_MB,
      `After the tabs close the inspection caches hold less than ${CACHED_AFTER_CLOSE_MB} MB: ${JSON.stringify(samples)}`
    );
    assert.deepEqual(left, { inspection: 0, definitions: 0, scopeReads: 0 }, 'The idle sweep leaves no PR in any cache');
    // And with nothing reading them, work that was in flight does not bring them back.
    assert.equal((swept.caches.inspection as { prs: number }).prs, 0, 'Idle PRs stay out of every inspection cache');
    // Structural checks, free of GC timing: the closed tabs' trees are gone, and the caches' own byte counts stay
    // within their bounds. Before #355 the caches still reported about 85 MB here.
    const discussions = (caches: Record<string, unknown>) => caches.discussions as { entries: number; bytes: number };
    console.log('Discussions (tabs open, tabs closed):', JSON.stringify([discussions(open.caches), discussions(closed.caches)]));
    assert.ok(discussions(open.caches).entries >= 2, `The open tabs' discussions are cached: ${JSON.stringify(discussions(open.caches))}`);
    assert.ok(
      discussions(open.caches).bytes <= RENDERER_DISCUSSION_BYTES,
      `The discussion cache stays within its byte bound: ${JSON.stringify(discussions(open.caches))}`
    );
    assert.equal(await js<number>(heapDiscussionsLeft), 0, 'No closed tab keeps its discussion cached');
    assert.equal(queues, 1, `Only the queue tab renders a queue while ${KEEP_TABS} PR tabs are open: ${queues}`);
    assert.equal(closed.caches.mountedTabs, 1, 'Only the queue tab stays mounted');
    assert.equal(closed.caches.shadowDomNodes, 0, 'No diff stays rendered once its tab closes');
    assert.ok(
      closed.fibers - baseline.fibers < FIBERS_OVER_BASELINE,
      `Closed tabs leave no React trees: ${JSON.stringify({ baseline: baseline.fibers, peak: peak.fibers, closed: closed.fibers })}`
    );
    assert.ok(
      cachedMB(closed.caches) < CACHE_ESTIMATE_AFTER_CLOSE_MB,
      `The inspection caches report less than ${CACHE_ESTIMATE_AFTER_CLOSE_MB} MB after the tabs close: ${cachedMB(closed.caches)} MB`
    );
    console.log('Renderer heap checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});

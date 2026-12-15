import { clickControl } from './workbench-controls';
import { loadWorkbenchPage, waitForWorkbenchQueue, waitSettled } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';

/**
 * Switching to a saved view asks main once to read its first screenful of rows, and main's scheduler (the real one,
 * in the page) reads only the rows not read within 30 s. Resting on a saved view in the sidebar prepares its top rows
 * once; a quick pass over the sidebar prepares nothing.
 */
type Read = { urls: string[]; refresh: boolean };
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wait = async (code: string) => {
    for (let i = 0; i < 200; i++) {
      if (await js(code)) return;
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await sleep(50);
    }
    throw Error('Timed out: ' + code);
  };
  const click = async (label: string) => {
    await js(
      `(()=>{const b=[...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).find(b=>b.getBoundingClientRect().width&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}));if(!b)throw Error('Missing '+${JSON.stringify(label)});b.click()})()`
    );
  };
  const center = (selector: string) =>
    js<[number, number]>(
      `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]})()`
    );
  const move = (x: number, y: number) => {
    win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
  };
  const urlsOf = (titles: string[]) =>
    js<string[]>(
      `(async()=>{const q=await window.electronAPI.workbenchQueue();const m=q.items.flatMap(i=>i.subject.members);return ${JSON.stringify(titles)}.map(t=>m.find(x=>x.title===t).url)})()`
    );
  // The checks after it are that nothing more is asked or read. That is known, not waited out: no switch or rest is
  // pending in the page (the 'view-sync' settled key), and the scheduler has finished two ticks since, so any read it
  // was going to make has been made.
  const settle = async () => {
    await waitSettled(win.webContents, 'view-sync');
    const ticks = await js<number>('window.viewSync.ticks');
    await wait(`window.viewSync.ticks>=${ticks + 2}`);
  };
  /** Moves the pointer onto (x, y) and waits until the page has had the move, so what it starts is pending. */
  const moveTo = async (x: number, y: number) => {
    await js(`window.__moved=null;if(!window.__movedListener){window.__movedListener=true;addEventListener('pointermove',e=>{window.__moved=[e.clientX,e.clientY]},{capture:true})}void 0`);
    move(x, y);
    await wait(`!!window.__moved&&Math.abs(window.__moved[0]-${x})<1&&Math.abs(window.__moved[1]-${y})<1`).catch(async (error: unknown) => {
      const page = await js<string>(
        `JSON.stringify({viewport:[innerWidth,innerHeight],zoom:devicePixelRatio,lastMove:window.__moved,at:document.elementFromPoint(${x},${y})?.outerHTML.slice(0,160)??null})`
      );
      throw new Error(`${(error as Error).message}\nMoving to ${x},${y}; window content ${JSON.stringify(win.getContentSize())}; page ${page}`);
    });
  };
  const sorted = (list: string[]) => [...list].sort();
  try {
    if (process.platform === 'darwin') app.show();
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?github-sync&saved-view-sync`);
    await waitForWorkbenchQueue(win.webContents);
    const [reconnect, allocations] = await urlsOf([
      'Fix reconnect handling after transport shutdown',
      'Reduce allocations in snapshot serialization',
    ]);
    // Visible rows are read when they appear. The first view after loading asks for nothing more.
    await wait('window.viewSync.reads.some(r=>r.urls.length)');
    await settle();
    assert.deepEqual(await js('window.viewSync.requests'), [], 'The view shown at startup is left to startup and focus wake');

    // ── A section switch asks once for its top rows. They were just read, so nothing is read again. ──
    const startup = new Set((await js<Read[]>('window.viewSync.reads')).flatMap((read) => read.urls));
    // Changed since explanation is a view of the Review queue (#690).
    await js("document.querySelector('.queue-views [data-queue-view=updated]').click()");
    await wait('window.viewSync.requests.length===1');
    assert.deepEqual(await js<string[]>('window.viewSync.requests[0]').then(sorted), sorted([reconnect, allocations]));
    await settle();
    const early = (await js<Read[]>('window.viewSync.reads')).filter((read) => read.refresh).flatMap((read) => read.urls);
    if (early.some((url) => startup.has(url)))
      assert.fail(
        `Rows read within 30 s are skipped: ${JSON.stringify(early)}\nStartup reads ${JSON.stringify([...startup])}; timeline ${await js<string>('JSON.stringify(window.viewSync.log)')}`
      );

    // Save this section as a view, then go back to the whole queue.
    await click('Save view…');
    await wait("!!document.querySelector('.save-view-popover input')");
    await js(`(()=>{const input=document.querySelector('.save-view-popover input');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(input,'Updated work');input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await click('Save view');
    await wait("!!document.querySelector('.saved-view-link[aria-label=\"Updated work\"]')");
    await clickControl(win.webContents, 'queue');
    await wait("document.querySelector('h1')?.textContent.includes('Review queue')");
    await settle();

    // ── Activating the view after 30 s: one request, and one read of only the row that is stale. ──
    await js('window.viewSync.advance(31_000)');
    await js(`window.viewSync.fresh(${JSON.stringify(reconnect)})`);
    await wait(`window.viewSync.reads.some(r=>!r.refresh&&r.urls.includes(${JSON.stringify(reconnect)}))`);
    const before = await js<{ requests: number; reads: number }>(
      '({requests:window.viewSync.requests.length,reads:window.viewSync.reads.length})'
    );
    await js(`document.querySelector('.saved-view-link[aria-label="Updated work"]').click()`);
    await wait(`window.viewSync.requests.length===${before.requests + 1}`);
    assert.deepEqual(await js<string[]>('window.viewSync.requests.at(-1)').then(sorted), sorted([reconnect, allocations]));
    // The stale row's read is waited for; the pause after it is for a read that should not come.
    await wait(`window.viewSync.reads.slice(${before.reads}).some(r=>r.refresh&&r.urls.includes(${JSON.stringify(allocations)}))`).catch(() => {});
    await settle();
    const after = (await js<Read[]>('window.viewSync.reads')).slice(before.reads).filter((read) => read.refresh);
    assert.deepEqual(after, [{ urls: [allocations], refresh: true }], `One read, for only the stale top row; timeline ${await js<string>('JSON.stringify(window.viewSync.log)')}`);
    assert.equal(await js('window.viewSync.requests.length'), before.requests + 1, 'One request per switch');

    // ── Hover: resting on the view while another is shown prepares its top rows once; leaving cancels. ──
    await clickControl(win.webContents, 'queue');
    await wait("document.querySelector('h1')?.textContent.includes('Review queue')");
    await settle();
    const [x, y] = await center('.saved-view-link[aria-label="Updated work"]');
    const [qx, qy] = await center('.queue-toolbar h1');
    move(qx, qy);
    await wait("!!document.querySelector('.queue-toolbar h1:hover')");
    await js('window.viewSync.hovers.length=0');
    move(x, y);
    // Resting: the view prepares its rows once the pointer has stayed on it. A small move on it must not ask again;
    // the pause after it is the time a second request would have to show up in.
    await wait('window.viewSync.hovers.length>=1').catch(() => {});
    await moveTo(x + 1, y);
    await waitSettled(win.webContents, 'view-sync');
    const hovers = await js<string[][]>('window.viewSync.hovers');
    assert.equal(hovers.length, 1, `Resting prepares the top rows once: ${JSON.stringify(hovers)}`);
    assert.deepEqual(sorted(hovers[0]), sorted([reconnect, allocations]));
    move(qx, qy);
    await wait('window.viewSync.hovers.length===2');
    assert.deepEqual(await js('window.viewSync.hovers[1]'), [], 'Leaving cancels what has not started');

    // ── A quick sweep over the sidebar prepares nothing. ──
    await js('window.viewSync.hovers.length=0');
    // Each stop is scrolled into view and read where it is then: a window a small screen clamps (the Windows runner)
    // does not show the whole sidebar at once.
    const stopSelector = `[...document.querySelectorAll('.workbench-sidebar [data-sidebar-destination], .saved-view-link')]`;
    const stopCount = await js<number>(`${stopSelector}.length`);
    const stopAt = (i: number) =>
      js<[number, number] | null>(
        `(()=>{const e=${stopSelector}[${i}];if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);return x>=0&&y>=0&&x<innerWidth&&y<innerHeight?[x,y]:null})()`
      );
    // The rest timer is held (lib/use-view-sync.ts, __gnosisViewIntentClock), so each stop is entered, and waited for,
    // without the time a slow runner takes counting as a rest. Moving on drops the stop's rest; leaving drops the last.
    // Any rest still held is then run, so one that was not dropped shows in `hovers`.
    await js('window.__gnosisViewIntentClock={pending:new Set(),scheduled:0};void 0');
    for (let i = 0; i < stopCount; i++) {
      const stop = await stopAt(i);
      if (stop) await moveTo(stop[0], stop[1]);
    }
    const [lx, ly] = await center('.queue-toolbar h1');
    await moveTo(lx, ly);
    const sweep = await js<{ scheduled: number; pending: number }>(
      '(()=>{const c=window.__gnosisViewIntentClock;delete window.__gnosisViewIntentClock;const pending=c.pending.size;for(const run of [...c.pending])run();return {scheduled:c.scheduled,pending}})()'
    );
    assert.ok(sweep.scheduled >= 2, `The sweep entered the views it passed: ${JSON.stringify(sweep)}`);
    assert.equal(sweep.pending, 0, 'Moving on and leaving dropped every rest');
    await waitSettled(win.webContents, 'view-sync');
    assert.deepEqual(await js('window.viewSync.hovers'), [], 'A fast sweep prepares nothing');
    console.log('[saved-view-sync] passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});

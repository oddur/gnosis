import { loadWorkbenchPage, waitFor, waitForWorkbenchQueue } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) console.log(message);
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = (code: string) => waitFor(win.webContents, code);
  const click = async (label: string) => {
    const find = `[...document.querySelectorAll('button')].find(b=>b.checkVisibility()&&(b.textContent.trim()===${JSON.stringify(label)}||(b.getAttribute('role')==='tab'&&b.textContent.trim().startsWith(${JSON.stringify(label)}))||b.getAttribute('aria-label')===${JSON.stringify(label)}))`;
    await wait(`!!${find}`);
    await js(
      `(()=>{const button=${find};if(!button)throw Error('Missing '+${JSON.stringify(label)});button.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));button.click()})()`
    );
  };
  // Records the page's intervals from its first script on, so the check can run each one as if its period had passed,
  // rather than sleeping through a period and hoping a poll would have fired.
  // A window that has never loaded a page may not answer the debugger until it navigates.
  await win.loadURL('about:blank');
  win.webContents.debugger.attach('1.3');
  // Scripts for new documents run only while the Page domain is enabled.
  await win.webContents.debugger.sendCommand('Page.enable');
  await win.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
    source: `(()=>{const intervals=new Map();const set=window.setInterval.bind(window);const clear=window.clearInterval.bind(window);
window.setInterval=(fn,ms,...args)=>{const id=set(fn,ms,...args);if(typeof fn==='function')intervals.set(id,{fn,ms:Number(ms)||0,args});return id;};
window.clearInterval=(id)=>{intervals.delete(id);clear(id);};
window.__intervalProbe={run(maxMs){let ran=0;for(const {fn,ms,args} of [...intervals.values()])if(ms<=maxMs){fn(...args);ran++;}return ran;}};})()`,
  });
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary&file-filters&checks&github-sync`);
    await waitForWorkbenchQueue(win.webContents);
    await wait('window.syncFixture.subscriptions.size>0');
    const before = await js<{ queue: number; activity: number }>('({...window.syncFixture.counts})');
    // Every interval that would have fired within the old 4.5 s window fires now. A poll it starts reads the queue
    // before the push below lands, so once the pushed title shows, any poll would have been counted.
    assert.equal(await js('typeof window.__intervalProbe'), 'object', 'the interval probe is installed');
    await js('window.__intervalProbe.run(4500)');
    await js('window.syncFixture.rename()');
    await wait("document.body.textContent.includes('Updated through background sync')");
    assert.deepEqual(
      await js('({queue:window.syncFixture.counts.queue,activity:window.syncFixture.counts.activity})'),
      { queue: before.queue, activity: before.activity },
      'native views do not keep polling queue/activity, and the queue push reads the local snapshot only'
    );
    await js('window.syncFixture.activity()');
    await wait(`window.syncFixture.counts.activity>${before.activity}`);
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Updated through background sync')).click()"
    );
    await click('Open PR overview');
    await click('Changes');
    await wait("!!document.querySelector('.changes-file-tree')");
    await wait("[...window.syncFixture.subscriptions.values()].some(s=>s.kind==='metadata')");
    await js('window.syncFixture.revision()');
    await wait(
      "document.body.textContent.includes('New commits') || document.body.textContent.includes('New changes')"
    );
    assert.ok(
      await js("!!document.querySelector('.changes-file-tree')"),
      'revision notification keeps the current diff open'
    );
    await click('Checks');
    await wait("[...window.syncFixture.subscriptions.values()].some(s=>s.kind==='checks')");
    await js('window.syncFixture.checks()');
    await wait("document.body.textContent.includes('Live check completed')");
    console.log(
      'GitHub sync browser checks passed: no queue/activity polling, cache-only push updates, stable diff revision and live checks.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    // A failed page load can also make DOM diagnostics fail. Preserve the failing exit code.
    try { console.log(await js('document.body.innerText')); } catch { /* The renderer is unavailable. */ }
    app.exit(1);
  }
});

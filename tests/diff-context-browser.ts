import { clickControl } from './workbench-controls';
import { captureStill, loadWorkbenchPage, waitFor, waitForValue, waitForWorkbenchQueue, screenshotsEnabled, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = async <T = unknown>(s: string): Promise<T> => {
    try { return await win.webContents.executeJavaScript(s) as T; }
    catch (error) { throw new Error(`${s}: ${String(error)}`); }
  };
  const wait = (s: string) => waitFor(win.webContents, s);
  const click = async (label: string) => {
    const find = `[...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).find(e=>e.getBoundingClientRect().width&&(e.textContent.trim()===${JSON.stringify(label)}||e.getAttribute('aria-label')===${JSON.stringify(label)}))`;
    // The button can appear a moment after the click that shows it.
    await wait(`!!${find}`);
    await js(
      `(()=>{const e=${find};if(!e)throw Error('Missing '+${JSON.stringify(label)});e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`
    );
  };
  const contextField = 'document.querySelector(\'[aria-label="Show surrounding lines"]\')';
  const setContext = async (n: number) => {
    await click('Diff appearance');
    await wait(`!!${contextField}`);
    await js(
      `(()=>{const e=document.querySelector('[aria-label="Show surrounding lines"]');e.value='${n}';e.dispatchEvent(new Event('change',{bubbles:true}));})()`
    );
    await wait(`window.electronAPI.loadPreferences().then(p=>p.diffAppearance?.contextLines===${n})`);
    await js(
      `document.querySelector('[role=dialog]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`
    );
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary`);
    await waitForWorkbenchQueue(win.webContents);
    await js(
      `window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];window.contextCount=()=>window.deepAll('[data-line-type=context][data-column-number]',document.querySelector('[data-file*="src/worker.ts"] .changes-code')).length;void 0;`
    );
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()"
    );
    await clickControl(win.webContents, 'openPr');
    await clickControl(win.webContents, 'changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='worker.ts')");
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='worker.ts').click()");
    await wait('window.contextCount()===6');
    await setContext(1);
    await wait('window.contextCount()===2');
    // Changes shows at most the 3 lines of context GitHub's patch carries, and reads no file for more: gaps reveal
    // more lines on request (#299). The Explanation still uses the full setting.
    await js('window.fileReads=[];{const read=window.electronAPI.getPrChangeFile;window.electronAPI.getPrChangeFile=(r,...rest)=>{if(!rest[0])window.fileReads.push(r.path);return read(r,...rest)}};void 0');
    await setContext(10);
    await wait('window.contextCount()===6');
    await setContext(5);
    await wait('window.contextCount()===6');
    await clickControl(win.webContents, 'conversation');
    await clickControl(win.webContents, 'changes');
    await wait('window.contextCount()===6');
    assert.deepEqual(await js('window.fileReads.filter(p=>p.endsWith("worker.ts"))'), [], 'More context reads neither side');
    await clickControl(win.webContents, 'commits');
    await wait("!!document.querySelector('.changes-file-header')");
    await click('Diff appearance');
    await waitForValue(win.webContents, `${contextField}?.value`, '5');
    await js(
      `document.querySelector('[role=dialog]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`
    );
    await clickControl(win.webContents, 'queue');
    await js("document.querySelector('.queue-item:has(.queue-disclosure) .queue-row-main').click()");
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    await click('Diff appearance');
    await waitForValue(win.webContents, `${contextField}?.value`, '5');
    const dir = path.resolve('.impeccable/review/diff-context');
    fs.mkdirSync(dir, { recursive: true });
    if (process.platform === 'darwin') app.show();
    win.show();
    win.focus();
    if (screenshotsEnabled()) fs.writeFileSync(path.join(dir, 'appearance.png'), (await captureStill(win)).toPNG());
    else await settleStill(win);
    await click('Reset appearance');
    await wait("document.querySelector('[aria-label=\"Show surrounding lines\"]').value==='3'");
    console.log(
      'Diff context browser checks passed: exact counts, persistence across tabs, Commits/Explanation, reset.'
    );
  } catch (e) {
    console.error(e);
    console.log(
      await js(
        `({count:window.contextCount?.(),lines:window.deepAll('[data-line-type]',document.querySelector('[data-file*="src/worker.ts"] .changes-code')).map(e=>[e.tagName,e.getAttribute('data-line-type'),e.getAttribute('data-column-number')]).slice(0,50),text:document.querySelector('[data-file*="src/worker.ts"] .changes-code')?.textContent})`
      )
    );
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});

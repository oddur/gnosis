import { captureStill, loadWorkbenchPage, waitFor, waitForValue, waitForWorkbenchQueue, screenshotsEnabled, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { backgroundThrottling: false },
  });
  win.webContents.on('console-message', ({ message }) => { if (/error|failed/i.test(message)) console.error('Renderer:', message); });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = (expression: string, attempts = 200, dump?: string) =>
    waitFor(win.webContents, expression, { timeoutMs: Math.max(15_000, attempts * 50), dump });
  // The palette's state now: the query, whether the results are busy, and each result's value, selection and
  // disabled flag. `window.paletteHistory` holds how that state changed, so a timeout tells a lost query from a
  // search that never settles and from a selection cmdk dropped.
  const paletteState = `(()=>{const input=document.querySelector('.global-command-dialog input[role=combobox]');
    const results=document.querySelector('.global-command-results');
    return {query:input?input.value:null,busy:results?results.getAttribute('aria-busy'):null,
      items:[...document.querySelectorAll('.global-command-results [cmdk-item]')].slice(0,12).map(i=>(i.getAttribute('data-value')||'')+(i.getAttribute('aria-selected')==='true'?' selected':'')+(i.getAttribute('aria-disabled')==='true'?' disabled':''))}})()`;
  const paletteDump = `{now:${paletteState},history:window.paletteHistory}`;
  const expectMatch = (expression: string, pattern: RegExp, message?: string) =>
    wait(`${pattern}.test(String(${expression}))`).catch(async (error: unknown) => {
      assert.match(await js<string>(`String(${expression})`), pattern, message);
      throw error;
    });
  // Each caller waits for the state the key leads to.
  const key = (keyCode: string, modifiers: Electron.KeyboardInputEvent['modifiers'] = []) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    return Promise.resolve();
  };
  // `selected`: Enter or the preview acts on the first result. A query that only offers Search GitHub has none selected.
  const fill = async (value: string, selected = true) => {
    await js(
      `(()=>{const e=document.querySelector('.global-command-dialog input[role=combobox]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`
    );
    // The search for this query has answered (busy is set in the same commit as the new query), and the palette has
    // selected the first result, which the preview and Enter act on.
    await wait(
      `document.querySelector('.global-command-dialog input[role=combobox]').value===${JSON.stringify(value)}&&document.querySelector('.global-command-results')?.getAttribute('aria-busy')==='false'${selected ? "&&(!document.querySelector('.global-command-results [cmdk-item]')||!!document.querySelector('.global-command-results [cmdk-item][aria-selected=true]'))" : ''}`,
      200,
      paletteDump
    );
  };
  const open = async () => {
    await key('k', ['meta']);
    await wait("!!document.querySelector('.global-command-dialog')");
    await wait("document.querySelector('.global-command-results')?.getAttribute('aria-busy')==='false'", 200, paletteDump);
  };
  const click = (text: string) =>
    js(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)})?.click()`);
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.writeFileSync(path.join(os.tmpdir(), `gnosis-command-${name}.png`), (await captureStill(win)).toPNG());
  };
  try {
    const url = process.env.GNOSIS_WORKBENCH_URL;
    if (!url) throw Error('Missing fixture URL');
    await loadWorkbenchPage(win, url + '?polish');
    await waitForWorkbenchQueue(win.webContents);
    // Records each change of the palette's state with its time, for the timeout dump. React mirrors the controlled
    // query into the input's value attribute, so a reset that no input event announces is recorded too.
    await js(`(()=>{window.paletteHistory=[];const start=performance.now();const record=()=>{
      const state=${paletteState},key=JSON.stringify(state),history=window.paletteHistory;
      if(history.length&&JSON.stringify(history[history.length-1].state)===key)return;
      history.push({ms:Math.round(performance.now()-start),state});
      if(history.length>40)history.shift();};
      new MutationObserver(record).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['aria-busy','aria-selected','aria-disabled','data-value','value']});
      document.addEventListener('input',record,true);})()`);
    await js(
      `(()=>{window.remoteSearchCalls=0;const remote=window.electronAPI.commandGitHubSearch;window.electronAPI.commandGitHubSearch=(...args)=>{window.remoteSearchCalls++;return remote(...args)};document.querySelector('.queue-search input').focus();})()`
    );
    // A highlighted result that rests is a likely next destination: PRs are prepared like a resting queue row.
    await js(`(()=>{window.paletteIntents=[];window.electronAPI.prOpenIntent=targets=>{window.paletteIntents.push(targets&&targets.map(t=>t.url))};
      window.reviewLoads=[];const load=window.electronAPI.loadReview;window.electronAPI.loadReview=id=>{window.reviewLoads.push(id);return load(id)};})()`);
    await open();
    await waitForValue(win.webContents, 'document.activeElement.getAttribute("aria-label")', 'Search Gnosis');
    assert.equal(await js("!!document.querySelector('.global-command-preview')"), false, 'Recent destinations open in one column');
    await fill('#150');
    await expectMatch("document.querySelector('.global-command-preview h2')?.textContent", /Fix reconnect/);
    await wait("window.paletteIntents.some(urls=>urls&&urls.some(u=>u.endsWith('/pull/150')))");
    assert.equal(await js('window.remoteSearchCalls'), 0);
    await capture('search-light');
    await js("document.documentElement.classList.add('dark')");
    await capture('search-dark');
    await key('Enter');
    await wait("!!document.querySelector('.pr-summary-page')&&!document.querySelector('.global-command-dialog')");
    await open();
    await fill('> settings');
    await key('Enter');
    await wait("!!document.querySelector('.settings-tabs')&&!document.querySelector('.global-command-dialog')");
    await key('Escape');
    await wait("!document.querySelector('.settings-tabs')");
    await open();
    await js('window.reviewLoads=[]');
    await fill('command-queue.ts');
    // Resting on a saved review's file loads the review's document before Enter.
    await wait('window.reviewLoads.length>0');
    await wait("!!document.querySelector('.global-command-code .global-command-line')");
    await capture('file-preview');
    await expectMatch("document.querySelector('.global-command-preview h2')?.textContent", /command-queue/, 'Paths remain searchable');
    assert.ok(await js("document.querySelector('.global-command-code').textContent.includes('queue.acquire')"),
      'The selected review supplies an excerpt without putting diffs in the index');
    await click('Explanations 1');
    await wait("document.querySelector('.global-command-preview h2')?.textContent.endsWith(':4')");
    await click('Code 1');
    await wait("document.querySelector('.global-command-preview h2')?.textContent.endsWith('command-queue.ts')");
    assert.equal(await js('window.remoteSearchCalls'), 0, 'Filters and saved excerpts never search GitHub');
    assert.equal(await js("document.activeElement?.getAttribute('aria-label')"), 'Search Gnosis');
    await key('Enter');
    await wait("!!document.querySelector('.workbench-review .search-arrival')");
    await wait("window.__gnosisPredict.records().some(r=>r.kind==='review')");
    assert.equal(await js("window.__gnosisPredict.records().find(r=>r.kind==='review').outcome"), 'hit', 'The rested review opens from memory');
    assert.match(
      await js<string>("document.querySelector('.search-arrival').getAttribute('data-file-path')"),
      /command-queue/
    );
    // The palette switches diff layout wherever a diff is on screen.
    const layout = "document.querySelector('.workbench-review').dataset.diffLayout";
    const startLayout = await js<string>(layout);
    await open();
    await fill('> split and unified');
    await expectMatch("document.querySelector('.global-command-results').textContent", /Switch between split and unified diff\s*d/);
    await key('Enter');
    await wait(`${layout}==='${startLayout === 'split' ? 'unified' : 'split'}'`);
    await open();
    await fill('> split and unified');
    await key('Enter');
    await wait(`${layout}==='${startLayout}'`);
    await open();
    await fill('> ask about');
    await key('Enter');
    await wait("!!document.querySelector('.chat-sheet textarea')");
    await js(
      `(()=>{const e=document.querySelector('.chat-sheet textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Keep my unfinished question');e.dispatchEvent(new Event('input',{bubbles:true}));})()`
    );
    await open();
    await fill('> go to review queue');
    await key('Enter');
    await wait("!!document.querySelector('.app-titlebar .workspace-menu-trigger')&&!document.querySelector('.workbench-review')");
    await open();
    await fill('#120');
    await click('Resume review');
    await wait("!!document.querySelector('.workbench-review')&&!document.querySelector('.global-command-dialog')");
    await wait("!!document.querySelector('.chat-sheet textarea')");
    assert.equal(await js("document.querySelector('.chat-sheet textarea').value"), 'Keep my unfinished question');
    await open();
    await fill('zzzz-unavailable', false);
    assert.equal(await js('window.remoteSearchCalls'), 0);
    await click('Search GitHub…');
    await wait('window.remoteSearchCalls===1');
    await wait("document.querySelector('.global-command-results').textContent.includes('Remote queue improvement')");
    await capture('remote-results');
    await fill('something else', false);
    assert.equal(
      await js("document.querySelector('.global-command-results').textContent.includes('Remote queue improvement')"),
      false,
      'Remote results belong to the query that requested them'
    );
    // A result opened in a new tab (Cmd-click) is remembered as a recent destination, as Enter remembers it.
    const recents = "Object.keys(localStorage).filter(k=>k.startsWith('gnosis-command-recents:')).flatMap(k=>JSON.parse(localStorage.getItem(k)))";
    await js(`Object.keys(localStorage).filter(k=>k.startsWith('gnosis-command-recents:')).forEach(k=>localStorage.removeItem(k))`);
    const tabsBefore = await js<number>("document.querySelectorAll('.workspace-tab').length");
    await fill('#150');
    await js("document.querySelector('.global-command-results [cmdk-item][aria-selected=true]').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0,metaKey:true}))");
    await wait(`!document.querySelector('.global-command-dialog') && document.querySelectorAll('.workspace-tab').length===${tabsBefore + 1}`);
    await wait(`${recents}.some(id=>id.includes('150'))`);
    await open();
    win.setSize(900, 700);
    win.webContents.setZoomFactor(2);
    // The resize and the zoom reach the page asynchronously; on the Windows runner the check once ran before both had.
    const zoomed = `(()=>{const d=document.querySelector('.global-command-dialog'),r=d.getBoundingClientRect();
      return {fits:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&d.scrollWidth<=d.clientWidth+1,zoom:devicePixelRatio,
        viewport:[innerWidth,innerHeight],dialog:[r.left,r.top,r.right,r.bottom].map(Math.round),scroll:[d.scrollWidth,d.clientWidth]}})()`;
    await wait(`${zoomed}.fits`, 40).catch(() => {});
    await capture('zoom');
    const fit = await js<{ fits: boolean }>(zoomed);
    assert.ok(fit.fits, `At 200% zoom in a 900×700 window the command center fits: ${JSON.stringify(fit)}`);
    await key('Escape');
    await wait("!document.querySelector('.global-command-dialog')");
    win.webContents.setZoomFactor(1);
    win.destroy();
    console.log(
      'Command center passed: global shortcut in inputs, local search, summary/file/settings navigation, draft restoration, explicit remote search, themes and zoom.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture('failure');
    win.destroy();
    app.exit(1);
  }
});

import { captureStill, diffLayoutExpression, loadWorkbenchPage, waitDiffLayout, waitFor, waitForWorkbenchQueue, screenshotsEnabled, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';

/**
 * Open in editor (#405 phase 2), with main mocked: the fixture never launches an editor. Covers the file header, a
 * diff line's context menu, a review thread, the command palette, the two prompts and Settings › Integrations › Editor.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw new Error(code.slice(0, 200) + ': ' + String(error));
    }) as Promise<T>;
  const mock = (code: string) => js(`${code};null`);
  const wait = (expression: string) => waitFor(win.webContents, expression);
  const click = (label: string, scope = 'document') =>
    js(
      `(()=>{const b=[...${scope}.querySelectorAll('button,[role=tab],[role=option]')].filter(b=>b.checkVisibility({visibilityProperty:true})).find(b=>b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)});if(!b)throw Error('Missing '+${JSON.stringify(label)});b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
    );
  const lastCall = () => js<Record<string, unknown>>('structuredClone(window.editorCalls.at(-1))');
  const shots = path.resolve('.impeccable/review/open-in-editor');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary`);
    // Native window bounds include platform chrome; emulate one viewport on every platform.
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await waitForWorkbenchQueue(win.webContents);
    await mock(`window.editorCalls=[];window.editorAnswer=r=>({status:'no-clone',repo:r.repo});
      window.electronAPI.openInEditor=async r=>{window.editorCalls.push(r);return window.editorAnswer(r)};
      window.electronAPI.getReviewThreads=async()=>({headSha:'fixture-head',baseSha:'fixture-base',threads:[{id:'t-editor',path:'src/worker.ts',line:36,startLine:null,diffSide:'RIGHT',isResolved:false,isOutdated:false,viewerCanResolve:true,viewerCanUnresolve:false,comments:[{id:'c-editor',body:'Rename this value.',author:{login:'sam'},createdAt:'2026-11-19T10:00:00Z',url:'https://github.com/klang/engine/pull/150#discussion_r1',viewerCanUpdate:false,viewerCanDelete:false}]}]});
      window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(selector,e.shadowRoot))]`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open PR overview')");
    await click('Open PR overview');
    await wait("[...document.querySelectorAll('[role=tab],button')].some(b=>b.textContent.trim()==='Changes'&&b.checkVisibility())");
    await click('Changes');
    // The diff stream is virtualized: on a shorter window (Windows CI) a later file is not mounted until it is opened.
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='worker.ts')");
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='worker.ts').click()");
    await wait("document.querySelector('.commit-stream-row[data-file=\"src/worker.ts\"] [data-open-in-editor]')");

    // File header: named for the editor; deleted files have none.
    assert.equal(await js(`document.querySelector('.commit-stream-row[data-file="src/worker.ts"] [data-open-in-editor]').getAttribute('aria-label')`), 'Open in VS Code');
    assert.equal(await js(`document.querySelector('.commit-stream-row[data-file="src/old.ts"] [data-open-in-editor]')`), null, 'A deleted file is not in the head');
    await js(`document.querySelector('.commit-stream-row[data-file="src/worker.ts"] [data-open-in-editor]').click()`);
    await wait("document.querySelector('.open-in-editor-dialog')?.textContent.includes('Link a local clone first')");
    assert.deepEqual(await lastCall(), { repo: 'klang/engine', path: 'src/worker.ts', line: 36, headSha: 'head-0', force: false });
    await capture('no-clone');
    await click('Open repository settings');
    await wait("!!document.querySelector('[data-local-clone-settings]')");
    await click('Cancel', "document.querySelector('.repository-settings-dialog')");
    await wait("!document.querySelector('.repository-settings-dialog')");

    // A clone on another branch: say so first; Open anyway opens; the checkout command is offered.
    await mock(`window.editorAnswer=r=>r.force?{status:'opened',editor:'VS Code'}:{status:'not-at-head',repo:r.repo,branch:'main',cloneHead:'c'.repeat(40),headSha:r.headSha}`);
    await js(`document.querySelector('.commit-stream-row[data-file="src/worker.ts"] [data-open-in-editor]').click()`);
    await wait("document.querySelector('.open-in-editor-dialog')?.textContent.includes('Your clone is on main')");
    assert.match(await js<string>("document.querySelector('.open-in-editor-dialog').textContent"), /This PR’s head is head-0\..*gh pr checkout https:\/\/github\.com\/klang\/engine\/pull\/150/);
    await capture('not-at-head');
    await click('Open anyway');
    await wait('!document.querySelector(".open-in-editor-dialog")');
    assert.equal((await lastCall()).force, true);

    // A diff line's context menu opens at that line.
    // The file's header renders with its row, but Pierre fills the hunk's diff host a moment later (a worker
    // highlights it), so the line is waited for rather than read. Then it is brought into view and the layout settles
    // before the right-click reads where it is.
    const line36 = `(()=>{const row=document.querySelector('.commit-stream-row[data-file="src/worker.ts"]');return row?window.deepAll('[data-line-type="change-addition"][data-line="36"]',row)[0]:undefined})()`;
    await waitFor(win.webContents, `!!${line36}`, {
      label: 'line 36 of src/worker.ts to draw',
      dump: `(()=>{const row=document.querySelector('.commit-stream-row[data-file="src/worker.ts"]');if(!row)return {row:false,rows:[...document.querySelectorAll('.commit-stream-row')].map(r=>r.dataset.file+(r.hidden?' (hidden)':''))};
        const b=row.getBoundingClientRect();
        return {row:true,hidden:row.hidden,index:row.dataset.index,box:[Math.round(b.top),Math.round(b.bottom)],
          slices:[...row.querySelectorAll('.changes-slice')].map(s=>({slice:s.dataset.slice,mounted:s.hasAttribute('data-mounted'),drawn:s.hasAttribute('data-drawn')})),
          hosts:[...row.querySelectorAll('diffs-container')].map(h=>({shadow:!!h.shadowRoot,height:Math.round(h.getBoundingClientRect().height),lines:h.shadowRoot?[...new Set(window.deepAll('[data-line]',h.shadowRoot).map(e=>(e.dataset.lineType??'')+':'+e.dataset.line))]:[]})),
          layout:${diffLayoutExpression()}}})()`,
    });
    await js(`${line36}.scrollIntoView({block:'center'})`);
    await waitDiffLayout(win.webContents);
    await js(`(()=>{const line=${line36};const r=line.getBoundingClientRect();line.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,composed:true,cancelable:true,button:2,clientX:r.left+40,clientY:r.top+4}))})()`);
    await wait("document.querySelector('.entry-menu')?.textContent==='Open in VS Code at line 36'");
    await js("document.querySelector('.entry-menu .entry-menu-item').click()");
    await wait('window.editorCalls.length===4');
    assert.deepEqual(await lastCall(), { repo: 'klang/engine', path: 'src/worker.ts', line: 36, headSha: 'head-0', force: false });
    await click('Open anyway');
    await wait('!document.querySelector(".open-in-editor-dialog")');

    // A review thread in the diff.
    await click('Refresh comments');
    await wait("[...document.querySelectorAll('.github-thread button')].some(b=>b.textContent==='Open in VS Code')");
    await js("[...document.querySelectorAll('.github-thread button')].find(b=>b.textContent==='Open in VS Code').click()");
    await wait("document.querySelector('.open-in-editor-dialog')");
    assert.deepEqual(await lastCall(), { repo: 'klang/engine', path: 'src/worker.ts', line: 36, headSha: 'head-0', force: false });
    await click('Open anyway');
    await wait('!document.querySelector(".open-in-editor-dialog")');

    // The command palette lists it for the file in view.
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',metaKey:true,ctrlKey:true,bubbles:true}))");
    await wait("!!document.querySelector('[role=dialog] input')");
    await js("(()=>{const input=document.querySelector('[role=dialog] input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'open in vs code');input.dispatchEvent(new Event('input',{bubbles:true}))})()");
    await wait("[...document.querySelectorAll('[role=option]')].some(o=>o.textContent.startsWith('Open in VS Code: '))");
    const calls = await js<number>('window.editorCalls.length');
    await js("[...document.querySelectorAll('[role=option]')].find(o=>o.textContent.startsWith('Open in VS Code: ')).click()");
    await wait(`window.editorCalls.length===${calls + 1}`);
    await click('Open anyway');
    await wait('!document.querySelector(".open-in-editor-dialog")');

    // Settings › Integrations › Editor: choosing Zed renames the actions; a custom command needs {path}.
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:',',metaKey:true,ctrlKey:true,bubbles:true}))");
    await wait("[...document.querySelectorAll('[role=dialog] [role=tab]')].some(t=>t.textContent==='Integrations')");
    await click('Integrations');
    await wait("!!document.querySelector('[data-editor-settings]')");
    await click('Zed', "document.querySelector('[data-editor-settings]')");
    await wait("window.electronAPI.loadPreferences().then(p=>p.editor?.kind==='zed')");
    await click('Custom command', "document.querySelector('[data-editor-settings]')");
    await js("(()=>{const input=document.getElementById('editor-command');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'code -g');input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))})()");
    await wait("document.getElementById('editor-command-description')?.textContent==='Add {path} where the file’s path goes.'");
    await capture('settings');
    await click('Zed', "document.querySelector('[data-editor-settings]')");
    await wait("window.electronAPI.loadPreferences().then(p=>p.editor?.kind==='zed'&&p.editor.command==='code -g')");
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await wait("!document.querySelector('.settings-dialog')");
    await wait(`document.querySelector('.commit-stream-row[data-file="src/worker.ts"] [data-open-in-editor]')?.getAttribute('aria-label')==='Open in Zed'`);
    console.log('Open in editor browser checks passed. Captures:', shots);
  } catch (error) {
    console.error(error);
    await capture('failure').catch(() => {});
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});
